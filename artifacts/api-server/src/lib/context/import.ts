import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { eq, inArray, sql } from "drizzle-orm";
import {
  db, pool, nflDepthChartsTable, nflGameContextTable, nflGamesTable, nflInjuriesTable, nflPlayerIdMapTable, nflPlayerPlayLedgerTable,
  nflContextDatasetsTable, nflContextImportRunsTable, nflRosterWeeklyTable, nflSnapCountsTable,
} from "@workspace/db";
import { logger } from "../logger";
import { parseCsvRecords } from "../nflverse/csv";
import { CONTEXT_SCHEMA_SQL } from "./schema-sql";
import { ledgerContentHash, planLedgerRow, type LedgerContent } from "./ledger-plan";
import {
  FIRST_SEASON, LAST_SEASON, LEDGER_STATS, inSeasonRange, parseDepthChartsSnapshot, parseDepthChartsWeekly, parseGameContext,
  parseInjuries, parseLedgerLine, parseRosterWeekly, parseSnapCounts, seasonFromName, ContextValidationError, type Parsed,
} from "./parsers";

export type ImportOptions = {
  trigger: "cli" | "manual" | "schedule" | "startup";
  dataDir: string;
  performanceDir: string;
  rosterCsvDir?: string;
  seasons?: number[];
  datasets?: string[];
  /** "incremental" writes only new/changed ledger rows and never deletes; "full" replaces the file's rows. */
  ledgerMode?: "full" | "incremental";
  force?: boolean;
  dryRun?: boolean;
};

export type UnitOutcome = {
  key: string; label: string; action: "imported" | "unchanged" | "dry-run" | "skipped" | "failed";
  rows?: number; excluded?: Record<string, number>; warnings?: string[]; error?: string;
};

export type ImportResult = {
  runId: number; status: "success" | "failed" | "skipped"; outcomes: UnitOutcome[];
  verification?: Record<string, unknown>; message?: string;
};

const CHUNK = 500;
const LOCK_KEY = 727_002;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function chunked<T>(rows: T[], fn: (batch: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += CHUNK) await fn(rows.slice(i, i + CHUNK));
}

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/** Two-tier dataset keys: `games`, `injuries_2020`, `depth_charts_2025`, ... One unit per source file. */
export function isCsv(name: string): { gz: boolean } | null {
  if (name.endsWith(".csv")) return { gz: false };
  if (name.endsWith(".csv.gz")) return { gz: true };
  return null;
}

export async function ensureSchema(): Promise<void> {
  for (const stmt of CONTEXT_SCHEMA_SQL) await db.execute(sql.raw(stmt));
}

type CsvUnit = {
  key: string;
  label: string;
  file: string; // basename, stored as source_file
  gz: boolean;
  buf: Buffer;
  parse: (buf: Buffer) => Promise<Parsed<unknown>> | Parsed<unknown>;
  write: (tx: Tx, rows: unknown[]) => Promise<void>;
};

/** Drizzle wraps the real PostgreSQL error in `cause`; surface that instead of the full query text. */
export function describeError(err: unknown): string {
  const e = err as { message?: string; cause?: { message?: string } } | undefined;
  if (e?.cause?.message) return `pg: ${e.cause.message}`;
  const msg = e?.message ?? String(err);
  return msg.length > 400 ? `${msg.slice(0, 400)}...` : msg;
}

async function existingMeta(key: string) {
  const [row] = await db.select().from(nflContextDatasetsTable).where(eq(nflContextDatasetsTable.datasetKey, key));
  return row;
}

/** Stage (parse + validate) fully before opening a write transaction, so a bad file never mutates data. */
async function runCsvUnit(unit: CsvUnit, force: boolean, dryRun: boolean): Promise<UnitOutcome> {
  const meta = await existingMeta(unit.key);
  const digest = sha256(unit.buf);
  const now = new Date();
  if (!force && !dryRun && meta?.status === "success" && meta.contentSha256 === digest && meta.lastImportedAt) {
    await db.update(nflContextDatasetsTable).set({ lastCheckedAt: now }).where(eq(nflContextDatasetsTable.datasetKey, unit.key));
    return { key: unit.key, label: unit.label, action: "unchanged", rows: meta.rowCount ?? undefined };
  }
  let parsed: Parsed<unknown>;
  try {
    parsed = await unit.parse(unit.buf);
  } catch (err) {
    const error = describeError(err);
    await db.insert(nflContextDatasetsTable).values({ datasetKey: unit.key, sourceFiles: unit.file, contentSha256: digest, status: "failed", detail: { error }, lastCheckedAt: now })
      .onConflictDoUpdate({ target: nflContextDatasetsTable.datasetKey, set: { status: "failed", detail: { error }, lastCheckedAt: now } });
    return { key: unit.key, label: unit.label, action: "failed", error };
  }
  // Refuse a large drop against a previously successful import.
  if (meta?.rowCount && parsed.rows.length < meta.rowCount * 0.9) {
    const error = `new file has ${parsed.rows.length} rows, previously ${meta.rowCount}; refusing a >10% drop`;
    return { key: unit.key, label: unit.label, action: "failed", error };
  }
  const excludedTotal = Object.values(parsed.excluded).reduce((a, b) => a + b, 0);
  if (dryRun) return { key: unit.key, label: unit.label, action: "dry-run", rows: parsed.rows.length, excluded: parsed.excluded, warnings: parsed.warnings };
  await db.transaction(async (tx) => {
    await unit.write(tx, parsed.rows);
    await tx.insert(nflContextDatasetsTable).values({
      datasetKey: unit.key, sourceFiles: unit.file, contentSha256: digest, rowCount: parsed.rows.length, excludedRows: excludedTotal,
      status: "success", detail: { warnings: parsed.warnings ?? [] }, lastCheckedAt: now, lastImportedAt: now,
    }).onConflictDoUpdate({
      target: nflContextDatasetsTable.datasetKey,
      set: { sourceFiles: unit.file, contentSha256: digest, rowCount: parsed.rows.length, excludedRows: excludedTotal, status: "success", detail: { warnings: parsed.warnings ?? [] }, lastCheckedAt: now, lastImportedAt: now },
    });
  });
  return { key: unit.key, label: unit.label, action: "imported", rows: parsed.rows.length, excluded: parsed.excluded, warnings: parsed.warnings };
}

/** Unresolved rows are kept, never dropped, so they can be reported and re-resolved later. */
function padSeasons(): number[] {
  const out: number[] = [];
  for (let s = FIRST_SEASON; s <= LAST_SEASON; s++) out.push(s);
  return out;
}

async function buildCsvUnits(opts: ImportOptions, warnings: string[]): Promise<CsvUnit[]> {
  const units: CsvUnit[] = [];
  const wanted = (s: number) => !opts.seasons?.length || opts.seasons.includes(s);
  const exists = async (p: string) => { try { return (await stat(p)).isFile(); } catch { return false; } };

  // 1. Game context (schedule snapshot with spread/total/weather/venue).
  const gamesPath = path.join(opts.dataDir, "games.csv");
  if (await exists(gamesPath)) {
    units.push({
      key: "games", label: "Game market + venue context", file: "games.csv", gz: false, buf: await readFile(gamesPath),
      parse: (b) => parseGameContext(parseCsvRecords(b, false), "games.csv"),
      write: async (tx, rows) => {
        await tx.delete(nflGameContextTable).where(eq(nflGameContextTable.sourceFile, "games.csv"));
        await chunked(rows as never[], (b) => tx.insert(nflGameContextTable).values(b));
      },
    });
  } else warnings.push(`missing ${gamesPath}`);

  // 2. Weekly roster history, converted from the supplied Parquet files.
  for (const season of padSeasons()) {
    if (!wanted(season)) continue;
    const parquet = path.join(opts.dataDir, `roster_weekly_${season}.parquet`);
    const csv = path.join(opts.rosterCsvDir ?? opts.dataDir, `roster_weekly_${season}.csv`);
    if (!(await exists(csv))) { if (!(await exists(parquet))) warnings.push(`missing roster source for ${season}`); continue; }
    const file = `roster_weekly_${season}.parquet`;
    units.push({
      key: `roster_weekly_${season}`, label: `Weekly roster ${season}`, file, gz: false,
      buf: await readFile(csv),
      parse: (b) => parseRosterWeekly(parseCsvRecords(b, false), season, file),
      write: async (tx, rows) => {
        await tx.delete(nflRosterWeeklyTable).where(eq(nflRosterWeeklyTable.sourceFile, file));
        await chunked(rows as never[], (b) => tx.insert(nflRosterWeeklyTable).values(b));
      },
    });
  }

  // 3. Injuries, one file per season.
  for (const season of padSeasons()) {
    if (!wanted(season)) continue;
    const name = `injuries_${season}.csv`;
    const p = path.join(opts.dataDir, name);
    const parsed = isCsv(name);
    if (!(await exists(p)) || !parsed) { warnings.push(`missing ${p}`); continue; }
    const buf = await readFile(p);
    units.push({
      key: `injuries_${season}`, label: `Injuries ${season}`, file: name, gz: parsed.gz, buf,
      parse: (b) => parseInjuries(parseCsvRecords(b, parsed.gz), name),
      write: async (tx, rows) => {
        await tx.delete(nflInjuriesTable).where(eq(nflInjuriesTable.sourceFile, name));
        await chunked(rows as never[], (b) => tx.insert(nflInjuriesTable).values(b));
      },
    });
  }

  // 4. Depth charts, handling both supplied formats.
  for (const season of padSeasons()) {
    if (!wanted(season)) continue;
    for (const name of [`depth_charts_${season}.csv`, `depth_charts_${season}.csv.gz`]) {
      const p = path.join(opts.dataDir, name);
      const info = isCsv(name);
      if (!info || !(await exists(p))) continue;
      const buf = await readFile(p);
      const snapshot = info.gz && season >= 2025;
      units.push({
        key: `depth_charts_${season}`, label: `Depth charts ${season}`, file: name, gz: info.gz, buf,
        parse: (b) => snapshot ? parseDepthChartsSnapshot(parseCsvRecords(b, info.gz), season, name) : parseDepthChartsWeekly(parseCsvRecords(b, info.gz), season, name),
        write: async (tx, rows) => {
          await tx.delete(nflDepthChartsTable).where(eq(nflDepthChartsTable.sourceFile, name));
          await chunked(rows as never[], (b) => tx.insert(nflDepthChartsTable).values(b));
        },
      });
      break;
    }
  }

  // 5. Snap counts, resolved through the validated crosswalk. The crosswalk is read at parse time,
  //    after the roster units above have been written, so this never depends on an empty table.
  for (const season of padSeasons()) {
    if (!wanted(season)) continue;
    const name = `snap_counts_${season}.csv`;
    const p = path.join(opts.dataDir, name);
    const info = isCsv(name);
    if (!info || !(await exists(p))) { warnings.push(`missing ${p}`); continue; }
    const buf = await readFile(p);
    units.push({
      key: `snap_counts_${season}`, label: `Snap counts ${season}`, file: name, gz: info.gz, buf,
      parse: async (b) => parseSnapCounts(parseCsvRecords(b, info.gz), name, await loadPfrCrosswalk()),
      write: async (tx, rows) => {
        await tx.delete(nflSnapCountsTable).where(eq(nflSnapCountsTable.sourceFile, name));
        await chunked(rows as never[], (b) => tx.insert(nflSnapCountsTable).values(b));
      },
    });
  }

  return units;
}

/** Crosswalk built from the imported roster history (the only source carrying both PFR and GSIS ids). */
async function loadPfrCrosswalk(): Promise<Map<string, string>> {
  const rows = await db.select({ pfrId: nflRosterWeeklyTable.pfrId, playerId: nflRosterWeeklyTable.playerId }).from(nflRosterWeeklyTable);
  const map = new Map<string, string>();
  for (const r of rows) if (r.pfrId && r.playerId) map.set(r.pfrId, r.playerId);
  return map;
}

/** Rebuild the crosswalk table from imported roster rows; conflicting ids are left unresolved. */
export async function rebuildIdMap(): Promise<{ mapped: number; ambiguous: number }> {
  const rows = await db.select({ pfrId: nflRosterWeeklyTable.pfrId, playerId: nflRosterWeeklyTable.playerId, name: nflRosterWeeklyTable.fullName, team: nflRosterWeeklyTable.team, season: nflRosterWeeklyTable.season })
    .from(nflRosterWeeklyTable);
  const best = new Map<string, { playerId: string; name: string | null; team: string | null; season: number }>();
  let ambiguous = 0;
  for (const r of rows) {
    if (!r.pfrId) continue;
    const prev = best.get(r.pfrId);
    if (prev && prev.playerId !== r.playerId) { ambiguous++; continue; }
    if (!prev || r.season >= prev.season) best.set(r.pfrId, { playerId: r.playerId, name: r.name, team: r.team, season: r.season });
  }
  const values = [...best.entries()].map(([pfrId, v]) => ({ pfrId, playerId: v.playerId, playerName: v.name, team: v.team, season: v.season, source: "nflverse-roster-weekly" }));
  await db.delete(nflPlayerIdMapTable);
  await chunked(values, (b) => db.insert(nflPlayerIdMapTable).values(b));
  return { mapped: values.length, ambiguous };
}

/** Authoritative season/week for a game id, so ledger rows never need a season column in the source. */
export async function loadGameIndex(): Promise<Map<string, { season: number; week: number | null; seasonType: string | null }>> {
  const rows = await db.select({ id: nflGamesTable.id, season: nflGamesTable.season, week: nflGamesTable.week, seasonType: nflGamesTable.seasonType }).from(nflGamesTable);
  return new Map(rows.map((r) => [r.id, { season: r.season, week: r.week, seasonType: r.seasonType }]));
}

/** `2026_12_CHI_DET` -> season 2026, week 12. Used only when a game id is absent from nfl_games. */
function seasonFromGameId(gameId: string): number | null {
  const m = /^(\d{4})_(\d{1,2})_/.exec(gameId);
  return m ? Number(m[1]) : null;
}

async function runLedger(opts: ImportOptions, force: boolean, dryRun: boolean): Promise<UnitOutcome> {
  const key = "play_ledger";
  const file = "player_game_play_ledger.jsonl.gz";
  const p = path.join(opts.performanceDir, file);
  const metaKey = { key, label: "Processed play ledger" };
  try {
    await stat(p);
  } catch {
    return { ...metaKey, action: "failed", error: `missing ${p}` };
  }
  const buf = await readFile(p);
  const digest = sha256(buf);
  const meta = await existingMeta(key);
  const now = new Date();
  if (!force && !dryRun && meta?.status === "success" && meta.contentSha256 === digest && meta.lastImportedAt) {
    await db.update(nflContextDatasetsTable).set({ lastCheckedAt: now }).where(eq(nflContextDatasetsTable.datasetKey, key));
    return { ...metaKey, action: "unchanged", rows: meta.rowCount ?? undefined };
  }
  if (dryRun) {
    let n = 0;
    for await (const _ of streamLedger(p)) n++;
    return { ...metaKey, action: "dry-run", rows: n, warnings: [`${n} ledger rows valid`] };
  }
  let rows = 0;
  let skippedNoSeason = 0;
  const games = await loadGameIndex();
  await db.transaction(async (tx) => {
    await tx.delete(nflPlayerPlayLedgerTable).where(eq(nflPlayerPlayLedgerTable.sourceFile, file));
    let batch: unknown[] = [];
    const flush = async () => { if (batch.length) { await tx.insert(nflPlayerPlayLedgerTable).values(batch as never[]); batch = []; } };
    for await (const row of streamLedger(p)) {
      const game = games.get(row.gameId);
      const season = game?.season ?? seasonFromGameId(row.gameId);
      if (season == null) { skippedNoSeason++; continue; }
      batch.push({
        ...row, season, week: game?.week ?? null, seasonType: game?.seasonType ?? null,
        sourceFile: file, reconciliationStatus: "pending",
      });
      rows++;
      if (batch.length >= CHUNK) await flush();
    }
    await flush();
    await tx.insert(nflContextDatasetsTable).values({
      datasetKey: key, sourceFiles: file, contentSha256: digest, rowCount: rows, excludedRows: skippedNoSeason, status: "success",
      detail: { warnings: [] }, lastCheckedAt: now, lastImportedAt: now,
    }).onConflictDoUpdate({
      target: nflContextDatasetsTable.datasetKey,
      set: { sourceFiles: file, contentSha256: digest, rowCount: rows, excludedRows: skippedNoSeason, status: "success", lastCheckedAt: now, lastImportedAt: now },
    });
  });
  const recon = await reconcileLedger(file);
  const supplied = await readSuppliedReconciliation(opts.performanceDir);
  await db.update(nflContextDatasetsTable).set({ detail: { reconciliation: recon, supplied } }).where(eq(nflContextDatasetsTable.datasetKey, key));
  const notes = [supplied.mismatchCount ? `${supplied.mismatchCount} supplied reconciliation mismatches retained and flagged` : null, skippedNoSeason ? `${skippedNoSeason} ledger rows skipped: no resolvable season` : null].filter(Boolean) as string[];
  return { ...metaKey, action: "imported", rows, excluded: skippedNoSeason ? { "unresolvable season": skippedNoSeason } : undefined, warnings: notes };
}

export async function* streamLedger(p: string) {
  const rl = createInterface({ input: createReadStream(p).pipe(createGunzip()), crlfDelay: Infinity });
  let line = 0;
  for await (const raw of rl) {
    line++;
    if (!raw.trim()) continue;
    try {
      yield parseLedgerLine(raw);
    } catch (err) {
      throw new ContextValidationError(`ledger line ${line}: ${describeError(err)}`);
    }
  }
}

/** Flag every ledger row whose frozen official values no longer match the current box score. */
async function reconcileLedger(sourceFile: string) {
  const matches = LEDGER_STATS.map((s) => `coalesce((l.official->>'${s}')::numeric, -987654321) = coalesce((s.stats->>'${s}')::numeric, -987654321)`).join(" and ");
  await db.execute(sql.raw(`
    update nfl_player_game_play_ledger l
    set official_matches_box = (s.game_id is not null and ${matches}),
        reconciliation_status = case when s.game_id is null then 'orphan' when (${matches}) then 'matched' else 'mismatch' end
    from nfl_player_game_stats s
    where s.game_id = l.game_id and s.player_id = l.player_id and l.source_file = '${sourceFile}'`));
  await db.execute(sql.raw(`
    update nfl_player_game_play_ledger set reconciliation_status = 'orphan', official_matches_box = false
    where source_file = '${sourceFile}' and reconciliation_status = 'pending'`));
  const res = await db.execute(sql.raw(`
    select reconciliation_status, count(*)::int as n,
      count(*) filter (where all_stats_valid = false)::int as invalid_stats
    from nfl_player_game_play_ledger where source_file = '${sourceFile}' group by 1 order by 1`));
  return res.rows;
}

async function readSuppliedReconciliation(performanceDir: string) {
  const read = async (name: string) => { try { return JSON.parse(await readFile(path.join(performanceDir, name), "utf8")); } catch { return null; } };
  const reconciliation = await read("reconciliation.json");
  const mismatches = await read("mismatches.json");
  const list = Array.isArray(mismatches) ? mismatches : [];
  return {
    reconciliation, mismatchCount: list.length,
    mismatchesByStat: list.reduce((acc: Record<string, number>, m: { stat?: string }) => { if (m?.stat) acc[m.stat] = (acc[m.stat] ?? 0) + 1; return acc; }, {}),
  };
}

/**
 * Incremental ledger refresh (Phase 8B, section 3).
 *
 * Unlike the full importer, this never deletes: it streams the supplied ledger, writes only rows that are
 * new or whose content changed, and leaves every existing historical row in place. Reconciliation is
 * re-derived afterwards, so a correction in the box score is reflected without a historical rebuild.
 * "We do not delete a row that disappeared upstream" is deliberate: an upstream omission is not treated
 * as proof the game never happened.
 */
export async function runLedgerIncremental(opts: ImportOptions): Promise<UnitOutcome> {
  const key = "play_ledger";
  const file = "player_game_play_ledger.jsonl.gz";
  const p = path.join(opts.performanceDir, file);
  const metaKey = { key, label: "Processed play ledger" };
  try { await stat(p); } catch { return { ...metaKey, action: "failed", error: `missing ${p}` }; }
  const before = Date.now();
  const games = await loadGameIndex();
  const existing = new Map<string, string | null>();
  const existingRes = await db.execute(sql`select game_id, player_id, content_sha256 from nfl_player_game_play_ledger where source_file = ${file}`);
  for (const r of existingRes.rows as { game_id: string; player_id: string; content_sha256: string | null }[]) {
    existing.set(`${r.game_id}|${r.player_id}`, r.content_sha256 ?? null);
  }
  let rows = 0, inserted = 0, updated = 0, unchanged = 0, skippedNoSeason = 0;
  let batch: unknown[] = [];
  await db.transaction(async (tx) => {
    const flush = async () => {
      if (!batch.length) return;
      await tx.insert(nflPlayerPlayLedgerTable).values(batch as never[]).onConflictDoUpdate({
        target: [nflPlayerPlayLedgerTable.gameId, nflPlayerPlayLedgerTable.playerId],
        set: {
          season: sql`excluded.season`, week: sql`excluded.week`, seasonType: sql`excluded.season_type`,
          official: sql`excluded.official`, valid: sql`excluded.valid`, plays: sql`excluded.plays`,
          playCount: sql`excluded.play_count`, allStatsValid: sql`excluded.all_stats_valid`,
          reconciliationStatus: "pending", contentSha256: sql`excluded.content_sha256`, sourceFile: sql`excluded.source_file`,
          importedAt: sql`now()`,
        },
      });
      batch = [];
    };
    for await (const row of streamLedger(p)) {
      const game = games.get(row.gameId);
      const season = game?.season ?? seasonFromGameId(row.gameId);
      if (season == null) { skippedNoSeason++; continue; }
      rows++;
      const content: LedgerContent = { gameId: row.gameId, playerId: row.playerId, official: row.official, valid: row.valid, plays: row.plays };
      const decision = planLedgerRow(existing, content);
      if (decision === "unchanged") { unchanged++; continue; }
      if (decision === "insert") inserted++; else updated++;
      batch.push({
        ...row, season, week: game?.week ?? null, seasonType: game?.seasonType ?? null,
        sourceFile: file, reconciliationStatus: "pending", contentSha256: ledgerContentHash(content),
      });
      if (batch.length >= CHUNK) await flush();
    }
    await flush();
  });
  const recon = await reconcileLedger(file);
  const supplied = await readSuppliedReconciliation(opts.performanceDir);
  await db.update(nflContextDatasetsTable).set({
    lastCheckedAt: new Date(),
    detail: { reconciliation: recon, supplied, incremental: { rows, inserted, updated, unchanged, skippedNoSeason, seconds: Math.round((Date.now() - before) / 1000) } },
  }).where(eq(nflContextDatasetsTable.datasetKey, key));
  const notes = [
    `${inserted} new ledger rows written, ${updated} corrected, ${unchanged} unchanged`,
    supplied.mismatchCount ? `${supplied.mismatchCount} supplied reconciliation mismatches retained and flagged` : null,
    skippedNoSeason ? `${skippedNoSeason} ledger rows skipped: no resolvable season` : null,
  ].filter(Boolean) as string[];
  return { ...metaKey, action: inserted || updated ? "imported" : "unchanged", rows, excluded: skippedNoSeason ? { "unresolvable season": skippedNoSeason } : undefined, warnings: notes };
}

/** Logical referential-integrity check; hard foreign keys are intentionally omitted (see schema notes). */
export async function verifyIntegrity() {
  const q = async (sqlText: string) => ((await db.execute(sql.raw(sqlText))).rows[0] ?? {}) as Record<string, number>;
  return {
    gameContextRows: await q("select count(*)::int as n from nfl_game_context"),
    gameContextOrphanGames: await q("select count(*)::int as n from nfl_game_context c left join nfl_games g on g.id = c.game_id where g.id is null"),
    injuryRows: await q("select count(*)::int as n from nfl_injuries"),
    injuryOrphanPlayers: await q("select count(*)::int as n from nfl_injuries i left join nfl_players p on p.id = i.player_id where p.id is null"),
    rosterWeeklyRows: await q("select count(*)::int as n from nfl_roster_weekly"),
    rosterWeeklyOrphanGames: await q("select count(*)::int as n from nfl_roster_weekly r left join nfl_teams t on t.abbr = r.team where t.abbr is null"),
    depthRows: await q("select count(*)::int as n from nfl_depth_charts"),
    depthOrphanPlayers: await q("select count(*)::int as n from nfl_depth_charts d left join nfl_players p on p.id = d.player_id where p.id is null"),
    snapRows: await q("select count(*)::int as n from nfl_snap_counts"),
    snapUnresolved: await q("select count(*)::int as n from nfl_snap_counts where resolution = 'unresolved'"),
    snapOrphanGames: await q("select count(*)::int as n from nfl_snap_counts s left join nfl_games g on g.id = s.game_id where g.id is null"),
    ledgerRows: await q("select count(*)::int as n from nfl_player_game_play_ledger"),
    ledgerMismatched: await q("select count(*)::int as n from nfl_player_game_play_ledger where reconciliation_status = 'mismatch'"),
    ledgerOrphans: await q("select count(*)::int as n from nfl_player_game_play_ledger where reconciliation_status = 'orphan'"),
    ledgerInvalidStats: await q("select count(*)::int as n from nfl_player_game_play_ledger where all_stats_valid = false"),
    idMapRows: await q("select count(*)::int as n from nfl_player_id_map"),
    idMapResolved: await q("select count(*)::int as n from nfl_player_id_map where player_id is not null"),
  };
}

export async function runContextImport(opts: ImportOptions): Promise<ImportResult> {
  const client = await pool.connect();
  let runId = 0;
  const outcomes: UnitOutcome[] = [];
  const warnings: string[] = [];
  try {
    const { rows } = await client.query("select pg_try_advisory_lock($1) as ok", [LOCK_KEY]);
    if (!rows[0].ok) return { runId: 0, status: "skipped", outcomes, message: "Another contextual import is already running" };
    if (!opts.dryRun) {
      await ensureSchema();
      await db.update(nflContextImportRunsTable).set({ status: "failed", finishedAt: new Date(), error: "Interrupted (process stopped before completion)" }).where(eq(nflContextImportRunsTable.status, "running"));
      const [run] = await db.insert(nflContextImportRunsTable).values({ trigger: opts.trigger, status: "running" }).returning({ id: nflContextImportRunsTable.id });
      runId = run!.id;
    }
    const csvUnits = await buildCsvUnits(opts, warnings);
    const selected = opts.datasets?.length ? csvUnits.filter((u) => opts.datasets!.includes(u.key)) : csvUnits;
    for (const unit of selected) {
      try {
        outcomes.push(await runCsvUnit(unit, !!opts.force, !!opts.dryRun));
      } catch (err) {
        const error = describeError(err);
        logger.error({ unit: unit.key, err: error }, "context dataset failed; previous data preserved");
        outcomes.push({ key: unit.key, label: unit.label, action: "failed", error });
      }
    }
    if (!opts.dryRun) {
      const map = await rebuildIdMap();
      warnings.push(`PFR->GSIS crosswalk: ${map.mapped} ids mapped, ${map.ambiguous} conflicting ids left unresolved`);
    }
    if (!opts.datasets?.length || opts.datasets.includes("play_ledger")) {
      try {
        outcomes.push(opts.ledgerMode === "incremental" ? await runLedgerIncremental(opts) : await runLedger(opts, !!opts.force, !!opts.dryRun));
      } catch (err) {
        const error = describeError(err);
        logger.error({ err: error }, "play ledger import failed; previous data preserved");
        outcomes.push({ key: "play_ledger", label: "Processed play ledger", action: "failed", error });
      }
    }
    const verification = opts.dryRun ? undefined : await verifyIntegrity();
    const failed = outcomes.filter((o) => o.action === "failed");
    const status = failed.length ? "failed" : "success";
    if (!opts.dryRun) {
      await db.update(nflContextImportRunsTable).set({
        status, finishedAt: new Date(), datasets: outcomes.map((o) => o.key).join(","),
        summary: { outcomes, warnings, verification }, error: failed.length ? failed.map((f) => `${f.key}: ${f.error}`).join(" | ").slice(0, 4000) : null,
      }).where(eq(nflContextImportRunsTable.id, runId));
    }
    return { runId, status, outcomes, verification, message: warnings.length ? warnings.join("; ") : undefined };
  } catch (err) {
    const error = describeError(err);
    logger.error({ err: error }, "context import crashed");
    if (runId) await db.update(nflContextImportRunsTable).set({ status: "failed", finishedAt: new Date(), error }).where(eq(nflContextImportRunsTable.id, runId));
    return { runId, status: "failed", outcomes, message: error };
  } finally {
    try { await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]); } finally { client.release(); }
  }
}

export { inSeasonRange, seasonFromName, padSeasons };
