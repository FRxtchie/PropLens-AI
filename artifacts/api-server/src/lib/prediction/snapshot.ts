import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { createRequire } from "node:module";
import { pool } from "@workspace/db";
import { logger } from "../logger";
import { readActive } from "./activation";
import { WORKSPACE_ROOT } from "./config";
import { csvRow, isoDay, numCell } from "./csv";

/**
 * Prediction snapshot export (Phase 2).
 *
 * The supplied engine reads a directory of files (`proplens-model-data.jsonl.gz`, `games.csv`,
 * `snap_counts_*.csv`, `injuries_*.csv`, `depth_charts_*`) rather than PostgreSQL directly. This
 * module rebuilds that directory from the live database, so the engine is fed by the same data the
 * rest of PropLens serves, including the contextual tables imported in Phase 1.
 *
 * Two rules shape every decision here:
 *  1. Fidelity. Column names, value formats and table shapes match the supplied export exactly, so
 *     features are assembled from the same inputs the model was trained and calibrated on.
 *  2. No leakage. Only statistics from games that have already been played are exported, and the
 *     engine itself filters history to strictly earlier calendar days.
 */

export const MODEL_VERSION = "holdout-v1";
export const FIRST_SEASON = 2020;
export const LAST_SEASON = 2026;

export type FileRecord = { rows: number; bytes: number; sha256: string };

export type SnapshotManifest = {
  format: "proplens-prediction-snapshot-v1";
  modelVersion: string;
  createdAt: string;
  seasons: number[];
  snapshotId: string;
  files: Record<string, FileRecord>;
  source: {
    databaseExportedAt: string;
    latestCompletedGame: { id: string; season: number; week: number; date: string } | null;
    lastSuccessfulSyncAt: string | null;
    contextualImport: Record<string, string | null>;
  };
  validation: { ok: boolean; errors: string[]; warnings: string[] };
};

export type ExportResult = {
  snapshotId: string;
  dir: string;
  manifest: SnapshotManifest;
  seconds: number;
  rows: number;
};

/* ------------------------------------------------------------------ helpers */

// Serialisation lives in its own module so it can be tested without a database connection.
export { csvCell, csvRow, isoDay, numCell } from "./csv";

const seasonList = (seasons?: number[]): number[] => {
  const all = Array.from({ length: LAST_SEASON - FIRST_SEASON + 1 }, (_, i) => FIRST_SEASON + i);
  return seasons?.length ? all.filter((s) => seasons.includes(s)) : all;
};

/**
 * `pg` is a dependency of the database package rather than this one, so it is loaded through it.
 * Only the streaming `Query` constructor is used, described structurally to avoid a direct dependency.
 */
type RowQuery = {
  on(event: "row", handler: (row: Record<string, unknown>) => void): void;
  on(event: "end", handler: () => void): void;
  on(event: "error", handler: (err: Error) => void): void;
};
let QueryCtor: (new (text: string, values?: unknown[]) => unknown) | undefined;
function queryCtor(): new (text: string, values?: unknown[]) => unknown {
  if (!QueryCtor) {
    const candidates = ["lib/db/package.json", "node_modules/@workspace/db/package.json", "package.json"];
    let last: unknown;
    for (const rel of candidates) {
      try {
        QueryCtor = (createRequire(path.join(WORKSPACE_ROOT, rel))("pg") as { Query: new (text: string, values?: unknown[]) => unknown }).Query;
        break;
      } catch (err) { last = err; }
    }
    if (!QueryCtor) throw new Error(`Unable to load pg: ${last instanceof Error ? last.message : String(last)}`);
  }
  return QueryCtor;
}

type Emit = (chunk: string) => void;

/** Streams a query row-by-row so the largest table (833k depth-chart snapshots) never sits in memory. */
async function streamRows(sqlText: string, params: unknown[], onRow: (row: Record<string, unknown>) => void): Promise<number> {
  const client = await pool.connect();
  try {
    const query = new (queryCtor())(sqlText, params) as unknown as RowQuery;
    let n = 0;
    query.on("row", (row) => { n++; onRow(row); });
    await new Promise<void>((resolve, reject) => {
      query.on("end", resolve);
      query.on("error", reject);
      (client.query as unknown as (q: unknown) => void)(query);
    });
    return n;
  } finally {
    client.release();
  }
}

/** Writes a file (optionally gzipped) while hashing the *uncompressed* bytes for the manifest. */
async function writeStreamed(file: string, gzip: boolean, produce: (emit: Emit) => Promise<void>): Promise<FileRecord> {
  const hash = createHash("sha256");
  let bytes = 0;
  const emit: Emit = (chunk) => { bytes += Buffer.byteLength(chunk); hash.update(chunk); sink.write(chunk); };
  const out = createWriteStream(file);
  const sink = gzip ? createGzip({ level: 6 }) : out;
  if (gzip) sink.pipe(out);
  const done = new Promise<void>((resolve, reject) => {
    out.on("close", resolve);
    out.on("error", reject);
    sink.on("error", reject);
  });
  try {
    await produce(emit);
    await new Promise<void>((resolve, reject) => sink.end((err?: Error | null) => (err ? reject(err) : resolve())));
    await done;
    return { rows: 0, bytes, sha256: hash.digest("hex") };
  } catch (err) {
    sink.destroy();
    out.destroy();
    throw err;
  }
}

/* ------------------------------------------------------------------ export */

/** One JSON object per line, exactly the shape the engine's `prepare()` reads. */
async function writeModelData(dir: string, seasons: number[], referenceNow: Date): Promise<FileRecord> {
  const file = path.join(dir, "proplens-model-data.jsonl.gz");
  let rows = 0;
  const rec = await writeStreamed(file, true, async (emit) => {
    emit(JSON.stringify({
      type: "header",
      format: "proplens-model-data-v1",
      exported_at_utc: referenceNow.toISOString(),
      seasons,
      warning: "Game results, season outcomes, and actual participation must not be used as pregame model inputs. Roster records are not a weekly history.",
    }) + "\n");

    const staticTables: [string, string][] = [
      ["nfl_teams", "select abbr,name,nick,conference,division,color,logo from nfl_teams order by abbr"],
      ["nfl_players", "select id,name,position,position_group,rookie_season,last_season,latest_team,status from nfl_players order by id"],
    ];
    for (const [table, sqlText] of staticTables) {
      const n = await streamRows(sqlText, [], (row) => { emit(JSON.stringify({ type: "row", table, row }) + "\n"); rows++; });
      logger.info({ table, rows: n }, "prediction snapshot: exported table");
    }

    const perSeason: [string, string][] = [
      ["nfl_games", "select id,season,season_type,game_type,week,to_char(gameday,'YYYY-MM-DD') as gameday,gametime,away_team,home_team,away_score,home_score,overtime,location,away_rest,home_rest,div_game,away_qb,home_qb,away_coach,home_coach,referee,stadium from nfl_games where season=$1 order by gameday,gametime,id"],
      ["nfl_player_game_stats", "select game_id,player_id,season,week,season_type,team,opponent,position,stats from nfl_player_game_stats where season=$1 order by game_id,player_id"],
      ["nfl_team_game_stats", "select game_id,team,season,week,season_type,opponent,stats from nfl_team_game_stats where season=$1 order by game_id,team"],
      ["nfl_rosters", "select season,player_id,team,week,position,depth_position,jersey,status,name from nfl_rosters where season=$1 order by player_id"],
    ];
    for (const [table, sqlText] of perSeason) {
      let n = 0;
      for (const season of seasons) {
        n += await streamRows(sqlText, [season], (row) => {
          const out: Record<string, unknown> = { ...row };
          if (table === "nfl_games") out.gameday = isoDay(String(row.gameday));
          emit(JSON.stringify({ type: "row", table, row: out }) + "\n");
          rows++;
        });
      }
      logger.info({ table, rows: n }, "prediction snapshot: exported table");
    }

    const { rows: cov } = await pool.query(
      `select g.season, g.id as game_id, g.gameday, count(t.team)::int as team_stat_rows
         from nfl_games g left join nfl_team_game_stats t on t.game_id = g.id
        where g.home_score is not null and g.away_score is not null
        group by g.season,g.id,g.gameday having count(t.team) <> 2
        order by g.season,g.gameday,g.id`);
    const { rows: counts } = await pool.query(
      `select (select count(*)::int from nfl_teams) as nfl_teams,
              (select count(*)::int from nfl_players) as nfl_players,
              (select count(*)::int from nfl_games) as nfl_games,
              (select count(*)::int from nfl_player_game_stats) as nfl_player_game_stats,
              (select count(*)::int from nfl_team_game_stats) as nfl_team_game_stats,
              (select count(*)::int from nfl_rosters) as nfl_rosters`);
    emit(JSON.stringify({ type: "manifest", counts: counts[0], completed_games_without_two_team_rows: cov }) + "\n");
  });
  return { ...rec, rows };
}

/** Weekly schedule plus the market/venue context imported in Phase 1, in the engine's expected columns. */
async function writeGamesCsv(dir: string): Promise<FileRecord> {
  const file = path.join(dir, "games.csv");
  const header = csvRow(["game_id", "season", "game_type", "week", "gameday", "gametime", "away_team", "home_team", "away_rest", "home_rest", "spread_line", "total_line", "div_game", "roof", "temp", "wind"]);
  let rows = 0;
  const rec = await writeStreamed(file, false, async (emit) => {
    emit(header);
    rows = await streamRows(
      `select g.id as game_id, g.season, g.game_type, g.week, to_char(g.gameday,'YYYY-MM-DD') as gameday, g.gametime, g.away_team, g.home_team, g.away_rest, g.home_rest, g.div_game,
              c.spread_line, c.total_line, c.roof, c.temp, c.wind
         from nfl_games g left join nfl_game_context c on c.game_id = g.id
        where g.season between $1 and $2
        order by g.season, g.week, g.gameday, g.gametime, g.id`,
      [FIRST_SEASON, LAST_SEASON],
      (r) => {
        emit(csvRow([r.game_id, r.season, r.game_type, r.week, r.gameday, r.gametime,
          r.away_team, r.home_team, r.away_rest, r.home_rest, numCell(r.spread_line as number), numCell(r.total_line as number),
          r.div_game ? 1 : 0, r.roof, numCell(r.temp as number), numCell(r.wind as number)]));
      });
  });
  return { ...rec, rows };
}

/** Snap counts, re-emitted from the Phase 1 table the importer already validated. */
async function writeSnapCounts(dir: string, seasons: number[]): Promise<Record<string, FileRecord>> {
  const out: Record<string, FileRecord> = {};
  for (const season of seasons) {
    const name = `snap_counts_${season}.csv`;
    let rows = 0;
    const rec = await writeStreamed(path.join(dir, name), false, async (emit) => {
      emit(csvRow(["game_id", "pfr_game_id", "season", "game_type", "week", "player", "pfr_player_id", "position", "team", "opponent", "offense_snaps", "offense_pct", "defense_snaps", "defense_pct", "st_snaps", "st_pct"]));
      rows = await streamRows(
        `select game_id, pfr_game_id, season, game_type, week, player_name, pfr_player_id, position, team, opponent,
                offense_snaps, offense_pct, defense_snaps, defense_pct, st_snaps, st_pct
           from nfl_snap_counts where season=$1 order by game_id, pfr_player_id`, [season],
        (r) => emit(csvRow([r.game_id, r.pfr_game_id, r.season, r.game_type, r.week, r.player_name, r.pfr_player_id,
          r.position, r.team, r.opponent, r.offense_snaps, numCell(r.offense_pct as number), r.defense_snaps,
          numCell(r.defense_pct as number), r.st_snaps, numCell(r.st_pct as number)])));
    });
    out[name] = { ...rec, rows };
  }
  return out;
}

/** Injury reports. `date_modified` is preserved because the engine times reports against kickoff. */
async function writeInjuries(dir: string, seasons: number[]): Promise<Record<string, FileRecord>> {
  const out: Record<string, FileRecord> = {};
  for (const season of seasons) {
    const name = `injuries_${season}.csv`;
    let rows = 0;
    const rec = await writeStreamed(path.join(dir, name), false, async (emit) => {
      emit(csvRow(["season", "game_type", "team", "week", "gsis_id", "position", "full_name", "report_primary_injury", "report_secondary_injury", "report_status", "practice_primary_injury", "practice_secondary_injury", "practice_status", "date_modified"]));
      rows = await streamRows(
        `select season, game_type, team, week, player_id as gsis_id, position, full_name,
                report_primary_injury, report_secondary_injury, report_status,
                practice_primary_injury, practice_secondary_injury, practice_status, date_modified
           from nfl_injuries where season=$1 order by season, week, team, player_id`, [season],
        (r) => emit(csvRow([r.season, r.game_type, r.team, r.week, r.gsis_id, r.position, r.full_name,
          r.report_primary_injury, r.report_secondary_injury, r.report_status,
          r.practice_primary_injury, r.practice_secondary_injury, r.practice_status,
          r.date_modified ? new Date(r.date_modified as string).toISOString() : null])));
    });
    out[name] = { ...rec, rows };
  }
  return out;
}

/** Depth charts. 2020-2024 are week-keyed CSVs; 2025+ are daily snapshots shipped gzipped, as supplied. */
async function writeDepthCharts(dir: string, seasons: number[]): Promise<Record<string, FileRecord>> {
  const out: Record<string, FileRecord> = {};
  for (const season of seasons) {
    const gz = season >= 2025;
    const name = gz ? `depth_charts_${season}.csv.gz` : `depth_charts_${season}.csv`;
    let rows = 0;
    const rec = await writeStreamed(path.join(dir, name), gz, async (emit) => {
      if (gz) {
        emit(csvRow(["dt", "team", "gsis_id", "pos_grp", "pos_rank"]));
        rows = await streamRows(
          `select snapshot_at as dt, team, player_id as gsis_id, pos_group as pos_grp, pos_rank
             from nfl_depth_charts where season=$1 and source_format='daily_snapshot' order by snapshot_at, team, player_id`, [season],
          (r) => emit(csvRow([r.dt ? new Date(r.dt as string).toISOString() : null, r.team, r.gsis_id, r.pos_grp, r.pos_rank])));
      } else {
        emit(csvRow(["season", "club_code", "week", "game_type", "depth_team", "formation", "gsis_id"]));
        rows = await streamRows(
          `select season, team as club_code, week, game_type, depth_team, formation, player_id as gsis_id
             from nfl_depth_charts where season=$1 and source_format='weekly_csv' order by week, team, player_id, formation`, [season],
          (r) => emit(csvRow([r.season, r.club_code, r.week, r.game_type, r.depth_team, r.formation, r.gsis_id])));
      }
    });
    out[name] = { ...rec, rows };
  }
  return out;
}

/* ------------------------------------------------------------------ validation */

/**
 * Checks a staged snapshot before it can be activated. Every failure here is a reason to keep the
 * previous snapshot in place rather than serve projections from data we cannot stand behind.
 */
export async function validateSnapshot(dir: string, manifest: SnapshotManifest): Promise<{ ok: boolean; errors: string[]; warnings: string[] }> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const required = ["proplens-model-data.jsonl.gz", "games.csv"];
  for (const f of required) {
    if (!manifest.files[f]) errors.push(`missing required file ${f}`);
    else if (manifest.files[f].rows === 0) errors.push(`${f} is empty`);
  }
  for (let s = FIRST_SEASON; s <= LAST_SEASON; s++) {
    if (!manifest.files[`snap_counts_${s}.csv`]) warnings.push(`no snap counts for ${s}`);
    if (!manifest.files[`injuries_${s}.csv`]) warnings.push(`no injuries for ${s}`);
  }

  // Identifier coverage: every statistic row must belong to a known player and a known game.
  const { rows: orphanPlayers } = await pool.query(
    `select count(*)::int n from nfl_player_game_stats s left join nfl_players p on p.id = s.player_id where p.id is null`);
  if (orphanPlayers[0].n > 0) errors.push(`${orphanPlayers[0].n} player-game rows reference an unknown player`);
  const { rows: orphanGames } = await pool.query(
    `select count(*)::int n from nfl_player_game_stats s left join nfl_games g on g.id = s.game_id where g.id is null`);
  if (orphanGames[0].n > 0) errors.push(`${orphanGames[0].n} player-game rows reference an unknown game`);

  // Uniqueness: (game_id, player_id) and (game_id, team) are the natural keys the engine relies on.
  const { rows: dupPlayer } = await pool.query(
    `select count(*)::int n from (select game_id, player_id from nfl_player_game_stats group by 1,2 having count(*) > 1) d`);
  if (dupPlayer[0].n > 0) errors.push(`${dupPlayer[0].n} duplicate (game_id, player_id) rows`);
  const { rows: dupTeam } = await pool.query(
    `select count(*)::int n from (select game_id, team from nfl_team_game_stats group by 1,2 having count(*) > 1) d`);
  if (dupTeam[0].n > 0) errors.push(`${dupTeam[0].n} duplicate (game_id, team) rows`);

  // Schedule context: the engine asserts (season, week, game_type, team) is unique across the schedule.
  const { rows: dupTg } = await pool.query(
    `select count(*)::int n from (
       select season, week, game_type, team from (
         select season, week, game_type, home_team as team from nfl_games where season between $1 and $2
         union all select season, week, game_type, away_team as team from nfl_games where season between $1 and $2
       ) x group by 1,2,3,4 having count(*) > 1) d`, [FIRST_SEASON, LAST_SEASON]);
  if (dupTg[0].n > 0) errors.push(`${dupTg[0].n} duplicate (season, week, game_type, team) schedule keys`);

  // Leakage guard: a projection input must never be a game without a recorded result.
  const { rows: unplayed } = await pool.query(
    `select count(*)::int n from nfl_player_game_stats s join nfl_games g on g.id = s.game_id where g.home_score is null or g.away_score is null`);
  if (unplayed[0].n > 0) errors.push(`${unplayed[0].n} player-game rows belong to games with no recorded result (possible leakage)`);

  if (!manifest.source.lastSuccessfulSyncAt) warnings.push("no successful nflverse sync recorded; source freshness cannot be confirmed");
  for (const [name, at] of Object.entries(manifest.source.contextualImport)) {
    if (!at) warnings.push(`${name} has never been imported; freshness unknown`);
  }

  const ageHours = (Date.now() - Date.parse(manifest.source.databaseExportedAt)) / 36e5;
  if (ageHours > 48) warnings.push(`snapshot is ${ageHours.toFixed(1)}h old, beyond the 48h freshness guard`);

  void dir;
  return { ok: errors.length === 0, errors, warnings };
}

/* ------------------------------------------------------------------ orchestration */

export type ExportOptions = { root: string; seasons?: number[]; referenceNow?: Date };

export async function exportSnapshot(opts: ExportOptions): Promise<ExportResult> {
  const started = Date.now();
  const now = opts.referenceNow ?? new Date();
  const seasons = seasonList(opts.seasons);
  const snapshotId = now.toISOString().replace(/[:.]/g, "-").replace(/Z$/, "Z");
  const dir = path.join(opts.root, snapshotId);
  await mkdir(dir, { recursive: true });

  const files: Record<string, FileRecord> = {};
  files["proplens-model-data.jsonl.gz"] = await writeModelData(dir, seasons, now);
  files["games.csv"] = await writeGamesCsv(dir);
  Object.assign(files, await writeSnapCounts(dir, seasons));
  Object.assign(files, await writeInjuries(dir, seasons));
  Object.assign(files, await writeDepthCharts(dir, seasons));

  const [latest, sync, ctx] = await Promise.all([
    pool.query(`select id, season, week, to_char(gameday,'YYYY-MM-DD') as gameday from nfl_games where home_score is not null order by gameday desc, gametime desc limit 1`),
    pool.query(`select finished_at from nfl_sync_runs where status='success' order by finished_at desc limit 1`),
    pool.query(`select dataset_key, last_imported_at from nfl_context_datasets where dataset_key like 'snap_counts%' or dataset_key in ('games','injuries_2026','depth_charts_2026') order by dataset_key`),
  ]);

  const contextualImport: Record<string, string | null> = {};
  for (const r of ctx.rows as { dataset_key: string; last_imported_at: Date | null }[]) {
    contextualImport[r.dataset_key] = r.last_imported_at ? new Date(r.last_imported_at).toISOString() : null;
  }

  const manifest: SnapshotManifest = {
    format: "proplens-prediction-snapshot-v1",
    modelVersion: MODEL_VERSION,
    createdAt: now.toISOString(),
    seasons,
    snapshotId,
    files,
    source: {
      databaseExportedAt: new Date().toISOString(),
      latestCompletedGame: latest.rows[0]
        ? { id: latest.rows[0].id, season: latest.rows[0].season, week: latest.rows[0].week, date: String(latest.rows[0].gameday) }
        : null,
      lastSuccessfulSyncAt: sync.rows[0]?.finished_at ? new Date(sync.rows[0].finished_at).toISOString() : null,
      contextualImport,
    },
    validation: { ok: true, errors: [], warnings: [] },
  };

  const validation = await validateSnapshot(dir, manifest);
  manifest.validation = validation;
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));

  const rows = Object.values(files).reduce((a, f) => a + f.rows, 0);
  return { snapshotId, dir, manifest, seconds: Math.round((Date.now() - started) / 1000), rows };
}

/* ------------------------------------------------------------------ activation */

// Activation lives in its own module so the export CLI, the supervisor and the tests can share it
// without importing the database layer.
export { activateSnapshot, pruneSnapshots, readActive, snapshotDir, type ActivePointer } from "./activation";
