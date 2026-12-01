/**
 * Play-ledger generation driver (Phase 8C.1, section 1).
 *
 * Streams nflverse play-by-play from the local context cache for the requested seasons, reconstructs each
 * player-game ledger with the pure rules in ledger-build.ts, and writes the same three artefacts the
 * supplied methodology produced: `player_game_play_ledger.jsonl.gz`, `reconciliation.json` and
 * `mismatches.json`. The output then flows through the existing incremental importer and its safeguards,
 * so official box scores, reconciliation and history are preserved.
 *
 * The official box scores are read from the database (`nfl_player_game_stats`), never from the source
 * export, so a regenerated ledger reconciles against the same frozen values the Performance Lab uses. No
 * model inputs are touched.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createGzip } from "node:zlib";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { inArray } from "drizzle-orm";
import { db, nflPlayerGameStatsTable } from "@workspace/db";
import { parseCsvRecords, intOrNull, textOrNull } from "../nflverse/csv";
import {
  LEDGER_STAT_KEYS, applyPlay, buildLedgerRow, isPlayEligible, makeLedger, overtimeContributions, playsFor, sumsFor,
  type LedgerMismatch, type PlayInput,
} from "./ledger-build";

export type LedgerBuildResult = {
  status: "generated" | "skipped" | "failed";
  file: string | null;
  records: number;
  seasons: number[];
  rawPlayRows: number;
  completedGames: number;
  coveredGames: number;
  overtimeContributions: number;
  mismatches: number;
  reasons: string[];
};

const num = (v: string | undefined) => intOrNull(v) ?? 0;

/** Maps one play-by-play CSV record to the reduced shape the pure ledger rules use. */
export function playFromRecord(rec: Record<string, string>): PlayInput {
  return {
    gameId: textOrNull(rec.game_id) ?? "",
    playId: intOrNull(rec.play_id) ?? -1,
    quarter: intOrNull(rec.qtr),
    playType: textOrNull(rec.play_type),
    playDeleted: num(rec.play_deleted),
    twoPoint: num(rec.two_point_attempt),
    passAttempt: num(rec.pass_attempt),
    rushAttempt: num(rec.rush_attempt),
    sack: num(rec.sack),
    completePass: num(rec.complete_pass),
    passerId: textOrNull(rec.passer_player_id),
    receiverId: textOrNull(rec.receiver_player_id),
    rusherId: textOrNull(rec.rusher_player_id),
    passingYards: num(rec.passing_yards),
    receivingYards: num(rec.receiving_yards),
    rushingYards: num(rec.rushing_yards),
    lateralReceiverId: textOrNull(rec.lateral_receiver_player_id),
    lateralReceivingYards: num(rec.lateral_receiving_yards),
    lateralRusherId: textOrNull(rec.lateral_rusher_player_id),
    lateralRushingYards: num(rec.lateral_rushing_yards),
  };
}

type Box = { gameId: string; playerId: string; official: Record<string, number | null> };

/** Official box scores for the seasons, straight from the database (never rewritten by the model). */
async function loadBoxes(seasons: number[]): Promise<Box[]> {
  const rows = await db
    .select({ gameId: nflPlayerGameStatsTable.gameId, playerId: nflPlayerGameStatsTable.playerId, stats: nflPlayerGameStatsTable.stats })
    .from(nflPlayerGameStatsTable)
    .where(inArray(nflPlayerGameStatsTable.season, seasons));
  return rows.map((r) => {
    const stats = (r.stats ?? {}) as Record<string, unknown>;
    const official: Record<string, number | null> = {};
    for (const k of LEDGER_STAT_KEYS) {
      const v = stats[k];
      official[k] = typeof v === "number" ? v : v == null ? null : Number(v);
    }
    return { gameId: r.gameId, playerId: r.playerId, official };
  });
}

/** Writes the ledger, returning a structured result; never throws, so an update stage can record it. */
export async function generateLedger(opts: { pbpDir: string; outputDir: string; seasons: number[] }): Promise<LedgerBuildResult> {
  const base: LedgerBuildResult = {
    status: "skipped", file: null, records: 0, seasons: opts.seasons, rawPlayRows: 0,
    completedGames: 0, coveredGames: 0, overtimeContributions: 0, mismatches: 0, reasons: [],
  };
  const available: { season: number; file: string }[] = [];
  for (const season of opts.seasons) {
    const p = path.join(opts.pbpDir, `play_by_play_${season}.csv.gz`);
    try { if ((await stat(p)).isFile()) available.push({ season, file: p }); } catch { /* not cached */ }
  }
  if (!available.length) {
    base.reasons.push(`no play-by-play files found in ${opts.pbpDir}; existing ledger retained`);
    return base;
  }

  const boxes = await loadBoxes(opts.seasons);
  if (!boxes.length) {
    base.reasons.push("no official box scores for the requested seasons; the ledger reconciles against the database");
    return base;
  }
  const completedGames = new Set(boxes.map((b) => b.gameId));
  const led = makeLedger();
  const seen = new Set<string>();
  const coverage = new Set<string>();
  let rawPlayRows = 0;

  try {
    for (const { file } of available) {
      const recs = parseCsvRecords(await readFile(file), true);
      rawPlayRows += recs.length;
      for (const rec of recs) {
        const r = playFromRecord(rec);
        if (!r.gameId || r.playId < 0) continue;
        const key = `${r.gameId}|${r.playId}`;
        if (seen.has(key)) throw new Error(`duplicate play ${key}`);
        seen.add(key);
        coverage.add(r.gameId);
        if (isPlayEligible(r, completedGames)) applyPlay(led, r);
      }
    }
  } catch (err) {
    base.status = "failed";
    base.reasons.push(err instanceof Error ? err.message : String(err));
    return base;
  }

  // Mirror build_ledger.py's summary and mismatch collection exactly.
  const summary: Record<string, Record<string, number>> = Object.fromEntries(LEDGER_STAT_KEYS.map((k) => [k, {}]));
  const mismatches: LedgerMismatch[] = [];
  const lines: string[] = [];
  let overtime = 0;
  for (const box of boxes) {
    const plays = playsFor(led, box.gameId, box.playerId);
    const sums = sumsFor(plays);
    const row = buildLedgerRow({
      gameId: box.gameId, playerId: box.playerId, official: box.official, plays,
      gameCompleted: completedGames.has(box.gameId), gameCovered: coverage.has(box.gameId),
    });
    for (const k of LEDGER_STAT_KEYS) {
      const v = box.official[k];
      const bucket = (summary[k] ??= {});
      if (v === null) { bucket.missing = (bucket.missing ?? 0) + 1; continue; }
      if (v !== 0 || sums[k] !== 0) {
        bucket.nonzero_or_contribution = (bucket.nonzero_or_contribution ?? 0) + 1;
        if (row.valid[k]) bucket.matched = (bucket.matched ?? 0) + 1;
      }
      if (!row.valid[k]) {
        bucket.mismatch = (bucket.mismatch ?? 0) + 1;
        mismatches.push({ gameId: box.gameId, playerId: box.playerId, stat: k, official: v, reconstructed: sums[k] ?? 0 });
      }
    }
    overtime += overtimeContributions(plays);
    lines.push(JSON.stringify({ gameId: box.gameId, playerId: box.playerId, official: box.official, valid: row.valid, plays }));
  }

  await mkdir(opts.outputDir, { recursive: true });
  const file = path.join(opts.outputDir, "player_game_play_ledger.jsonl.gz");
  const tmp = `${file}.${process.pid}.partial`;
  await pipeline(Readable.from([lines.join("\n") + "\n"]), createGzip(), createWriteStream(tmp));
  await rename(tmp, file);
  const coveredGames = [...completedGames].filter((g) => coverage.has(g)).length;
  await writeFile(path.join(opts.outputDir, "reconciliation.json"), JSON.stringify({
    raw_play_rows: rawPlayRows, completed_games: completedGames.size, completed_games_covered: coveredGames,
    player_game_records: lines.length, player_play_contributions_in_overtime: overtime, stats: summary,
  }, null, 2));
  await writeFile(path.join(opts.outputDir, "mismatches.json"), JSON.stringify(mismatches, null, 2));

  return {
    status: "generated", file, records: lines.length, seasons: available.map((a) => a.season), rawPlayRows,
    completedGames: completedGames.size, coveredGames, overtimeContributions: overtime, mismatches: mismatches.length, reasons: [],
  };
}
