import { pgTable, text, integer, real, boolean, jsonb, timestamp, serial, index, primaryKey } from "drizzle-orm/pg-core";

/**
 * Contextual historical datasets (Phase 1).
 *
 * These tables are additive: they never reference or overwrite the existing nflverse statistics
 * tables. They are intentionally NOT foreign-keyed to `nfl_games`/`nfl_players` because the existing
 * nflverse sync replaces `nfl_games` (delete + insert per season) on every run; a hard foreign key
 * would either block that sync or cascade-delete contextual history. Referential integrity is
 * validated logically at import time and re-checkable with the verification queries in the report.
 *
 * Missing values are stored as NULL. A numeric 0 is always a genuine reported zero, matching the
 * convention already used by the nflverse statistics tables.
 */

/** Game-level market (spread/moneyline/total) and venue/weather context. `spread_line` keeps the
 *  raw nflverse home-perspective sign: positive = home team favored, negative = home underdog. */
export const nflGameContextTable = pgTable("nfl_game_context", {
  gameId: text("game_id").primaryKey(),
  season: integer("season").notNull(),
  week: integer("week"),
  seasonType: text("season_type"),
  spreadLine: real("spread_line"),
  homeFavored: boolean("home_favored"),
  awayMoneyline: integer("away_moneyline"),
  homeMoneyline: integer("home_moneyline"),
  totalLine: real("total_line"),
  awaySpreadOdds: integer("away_spread_odds"),
  homeSpreadOdds: integer("home_spread_odds"),
  overOdds: integer("over_odds"),
  underOdds: integer("under_odds"),
  roof: text("roof"),
  surface: text("surface"),
  indoor: boolean("indoor"),
  temp: integer("temp"),
  wind: integer("wind"),
  /** Indoor games carry no meaningful outdoor weather; a flag lets consumers ignore leaked values. */
  weatherApplicable: boolean("weather_applicable"),
  sourceFile: text("source_file").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("nfl_game_context_season_idx").on(t.season, t.week)]);

/** PFR -> GSIS player identifier crosswalk, built only from sources carrying both ids. */
export const nflPlayerIdMapTable = pgTable("nfl_player_id_map", {
  pfrId: text("pfr_id").primaryKey(),
  playerId: text("player_id"), // gsis_id, NULL when unresolved/ambiguous
  playerName: text("player_name"),
  team: text("team"),
  season: integer("season"),
  source: text("source").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("nfl_player_id_map_player_idx").on(t.playerId)]);

/** Weekly injury reports with report vs practice status preserved separately. */
export const nflInjuriesTable = pgTable("nfl_injuries", {
  recordKey: text("record_key").primaryKey(),
  season: integer("season").notNull(),
  seasonType: text("season_type"),
  gameType: text("game_type"),
  team: text("team").notNull(),
  week: integer("week"),
  playerId: text("player_id"), // gsis_id
  position: text("position"),
  fullName: text("full_name"),
  reportPrimaryInjury: text("report_primary_injury"),
  reportSecondaryInjury: text("report_secondary_injury"),
  reportStatus: text("report_status"),
  practicePrimaryInjury: text("practice_primary_injury"),
  practiceSecondaryInjury: text("practice_secondary_injury"),
  practiceStatus: text("practice_status"),
  dateModified: timestamp("date_modified", { withTimezone: true }),
  sourceFile: text("source_file").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("nfl_injuries_season_idx").on(t.season, t.week, t.team), index("nfl_injuries_player_idx").on(t.playerId)]);

/** Weekly roster history: one row per player/team/week, keyed by the supplied natural key. */
export const nflRosterWeeklyTable = pgTable("nfl_roster_weekly", {
  season: integer("season").notNull(),
  week: integer("week").notNull(),
  team: text("team").notNull(),
  playerId: text("player_id").notNull(), // gsis_id
  pfrId: text("pfr_id"),
  fullName: text("full_name"),
  position: text("position"),
  depthChartPosition: text("depth_chart_position"),
  jersey: text("jersey"),
  status: text("status"),
  gameType: text("game_type"),
  college: text("college"),
  entryYear: integer("entry_year"),
  rookieYear: integer("rookie_year"),
  yearsExp: integer("years_exp"),
  draftClub: text("draft_club"),
  draftNumber: integer("draft_number"),
  sourceFile: text("source_file").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.season, t.week, t.team, t.playerId] }), index("nfl_roster_weekly_player_idx").on(t.playerId, t.season), index("nfl_roster_weekly_team_idx").on(t.season, t.team)]);

/** Historical depth charts. The 2020-2024 files are week-keyed; 2025-2026 are daily snapshots.
 *  Both formats are normalised into this one shape and keyed by a content hash so re-imports never
 *  duplicate a snapshot. */
export const nflDepthChartsTable = pgTable("nfl_depth_charts", {
  recordKey: text("record_key").primaryKey(),
  season: integer("season").notNull(),
  week: integer("week"),
  snapshotAt: timestamp("snapshot_at", { withTimezone: true }),
  gameType: text("game_type"),
  team: text("team").notNull(),
  playerId: text("player_id"), // gsis_id
  playerName: text("player_name"),
  jersey: text("jersey"),
  position: text("position"),
  depthPosition: text("depth_position"),
  depthTeam: text("depth_team"),
  formation: text("formation"),
  posGroup: text("pos_group"),
  posName: text("pos_name"),
  posAbbr: text("pos_abbr"),
  posRank: integer("pos_rank"),
  posSlot: integer("pos_slot"),
  eliasId: text("elias_id"),
  espnId: text("espn_id"),
  sourceFormat: text("source_format").notNull(),
  sourceFile: text("source_file").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("nfl_depth_charts_season_idx").on(t.season, t.week), index("nfl_depth_charts_player_idx").on(t.playerId, t.season), index("nfl_depth_charts_snapshot_idx").on(t.season, t.snapshotAt)]);

/** Snap counts. `playerId` is resolved through the validated PFR->GSIS crosswalk only; unresolved
 *  rows are kept with a NULL player id and reported, never guessed from a name. */
export const nflSnapCountsTable = pgTable("nfl_snap_counts", {
  gameId: text("game_id").notNull(),
  pfrPlayerId: text("pfr_player_id").notNull(),
  playerId: text("player_id"), // resolved gsis_id
  resolution: text("resolution").notNull(), // resolved | unresolved
  pfrGameId: text("pfr_game_id"),
  season: integer("season").notNull(),
  gameType: text("game_type"),
  week: integer("week"),
  playerName: text("player_name"),
  position: text("position"),
  team: text("team"),
  opponent: text("opponent"),
  offenseSnaps: integer("offense_snaps"),
  offensePct: real("offense_pct"),
  defenseSnaps: integer("defense_snaps"),
  defensePct: real("defense_pct"),
  stSnaps: integer("st_snaps"),
  stPct: real("st_pct"),
  sourceFile: text("source_file").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.gameId, t.pfrPlayerId] }), index("nfl_snap_counts_player_idx").on(t.playerId, t.season), index("nfl_snap_counts_season_idx").on(t.season, t.team)]);

/** Compact processed play ledger (supplied; never rebuilt here). Official values are preserved and
 *  flagged against the box score so mismatched rows stay blocked from adjustment calculations. */
export const nflPlayerPlayLedgerTable = pgTable("nfl_player_game_play_ledger", {
  gameId: text("game_id").notNull(),
  playerId: text("player_id").notNull(),
  season: integer("season").notNull(),
  week: integer("week"),
  seasonType: text("season_type"),
  official: jsonb("official").$type<Record<string, number>>().notNull(),
  valid: jsonb("valid").$type<Record<string, boolean>>().notNull(),
  plays: jsonb("plays").$type<unknown[]>().notNull(),
  playCount: integer("play_count").notNull(),
  allStatsValid: boolean("all_stats_valid").notNull(),
  officialMatchesBox: boolean("official_matches_box"),
  reconciliationStatus: text("reconciliation_status").notNull(), // matched | mismatch | orphan
  /** Content hash of the reconstructable fields, so an incremental refresh rewrites only changed rows. */
  contentSha256: text("content_sha256"),
  sourceFile: text("source_file").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.gameId, t.playerId] }), index("nfl_ledger_player_idx").on(t.playerId, t.season), index("nfl_ledger_status_idx").on(t.reconciliationStatus)]);

/** Per-dataset import metadata: source, content hash and freshness. Mirrors nfl_sync_files for the
 *  contextual datasets so a future scheduled job can skip unchanged files. */
export const nflContextDatasetsTable = pgTable("nfl_context_datasets", {
  datasetKey: text("dataset_key").primaryKey(),
  sourceFiles: text("source_files"),
  contentSha256: text("content_sha256"),
  rowCount: integer("row_count"),
  excludedRows: integer("excluded_rows"),
  seasons: text("seasons"),
  status: text("status").notNull(), // success | failed | partial
  detail: jsonb("detail").$type<Record<string, unknown>>(),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastImportedAt: timestamp("last_imported_at", { withTimezone: true }),
});

/** One row per contextual import run, so freshness and failures are auditable alongside nfl_sync_runs. */
export const nflContextImportRunsTable = pgTable("nfl_context_import_runs", {
  id: serial("id").primaryKey(),
  trigger: text("trigger").notNull(),
  status: text("status").notNull(), // running | success | failed
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  datasets: text("datasets"),
  summary: jsonb("summary").$type<Record<string, unknown>>(),
  error: text("error"),
});

export type NflGameContextRow = typeof nflGameContextTable.$inferSelect;
export type NflPlayerPlayLedgerRow = typeof nflPlayerPlayLedgerTable.$inferSelect;
