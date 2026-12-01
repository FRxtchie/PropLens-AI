import { pgTable, text, integer, jsonb, timestamp, primaryKey, index, serial, boolean, date } from "drizzle-orm/pg-core";

/**
 * nflverse-backed NFL statistics.
 *
 * `stats` columns hold the unmodified source row (minus identifier columns). A missing key means the
 * source value was blank/NA; a numeric 0 is a genuine zero reported by the source.
 */
export const nflTeamsTable = pgTable("nfl_teams", {
  abbr: text("abbr").primaryKey(),
  name: text("name").notNull(),
  nick: text("nick").notNull(),
  conference: text("conference").notNull(),
  division: text("division").notNull(),
  color: text("color"),
  logo: text("logo"),
});

export const nflPlayersTable = pgTable("nfl_players", {
  id: text("id").primaryKey(), // gsis_id
  name: text("name").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  position: text("position"),
  positionGroup: text("position_group"),
  latestTeam: text("latest_team"),
  status: text("status"),
  headshot: text("headshot"),
  birthDate: text("birth_date"),
  college: text("college"),
  height: text("height"),
  weight: text("weight"),
  rookieSeason: integer("rookie_season"),
  lastSeason: integer("last_season"),
  jersey: text("jersey"),
  origin: text("origin").notNull().default("players"), // players | stats
}, (t) => [index("nfl_players_name_idx").on(t.name)]);

export const nflGamesTable = pgTable("nfl_games", {
  id: text("id").primaryKey(),
  season: integer("season").notNull(),
  seasonType: text("season_type").notNull(), // REG | POST
  gameType: text("game_type").notNull(), // REG, WC, DIV, CON, SB
  week: integer("week").notNull(),
  gameday: date("gameday", { mode: "string" }).notNull(),
  gametime: text("gametime"),
  awayTeam: text("away_team").notNull(),
  homeTeam: text("home_team").notNull(),
  awayScore: integer("away_score"),
  homeScore: integer("home_score"),
  overtime: boolean("overtime"),
  location: text("location"),
  awayRest: integer("away_rest"),
  homeRest: integer("home_rest"),
  divGame: boolean("div_game"),
  awayQb: text("away_qb"),
  homeQb: text("home_qb"),
  awayCoach: text("away_coach"),
  homeCoach: text("home_coach"),
  referee: text("referee"),
  stadium: text("stadium"),
}, (t) => [index("nfl_games_season_idx").on(t.season, t.seasonType, t.week)]);

export const nflPlayerGameStatsTable = pgTable("nfl_player_game_stats", {
  gameId: text("game_id").notNull(),
  playerId: text("player_id").notNull(),
  season: integer("season").notNull(),
  week: integer("week").notNull(),
  seasonType: text("season_type").notNull(),
  team: text("team").notNull(),
  opponent: text("opponent"),
  position: text("position"),
  stats: jsonb("stats").$type<Record<string, number | string>>().notNull(),
}, (t) => [
  primaryKey({ columns: [t.gameId, t.playerId] }),
  index("nfl_pgs_player_idx").on(t.playerId, t.season),
  index("nfl_pgs_season_idx").on(t.season, t.seasonType),
]);

export const nflPlayerSeasonStatsTable = pgTable("nfl_player_season_stats", {
  season: integer("season").notNull(),
  seasonType: text("season_type").notNull(),
  playerId: text("player_id").notNull(),
  team: text("team"),
  position: text("position"),
  sourceGames: integer("source_games"),
  stats: jsonb("stats").$type<Record<string, number | string>>().notNull(),
}, (t) => [primaryKey({ columns: [t.season, t.seasonType, t.playerId] }), index("nfl_pss_player_idx").on(t.playerId)]);

export const nflTeamGameStatsTable = pgTable("nfl_team_game_stats", {
  gameId: text("game_id").notNull(),
  team: text("team").notNull(),
  season: integer("season").notNull(),
  week: integer("week").notNull(),
  seasonType: text("season_type").notNull(),
  opponent: text("opponent").notNull(),
  stats: jsonb("stats").$type<Record<string, number | string>>().notNull(),
}, (t) => [primaryKey({ columns: [t.gameId, t.team] }), index("nfl_tgs_team_idx").on(t.team, t.season)]);

export const nflTeamSeasonStatsTable = pgTable("nfl_team_season_stats", {
  season: integer("season").notNull(),
  seasonType: text("season_type").notNull(),
  team: text("team").notNull(),
  sourceGames: integer("source_games"),
  stats: jsonb("stats").$type<Record<string, number | string>>().notNull(),
}, (t) => [primaryKey({ columns: [t.season, t.seasonType, t.team] })]);

export const nflRostersTable = pgTable("nfl_rosters", {
  season: integer("season").notNull(),
  playerId: text("player_id").notNull(),
  team: text("team").notNull(),
  week: integer("week"),
  position: text("position"),
  depthPosition: text("depth_position"),
  jersey: text("jersey"),
  status: text("status"),
  name: text("name").notNull(),
}, (t) => [primaryKey({ columns: [t.season, t.playerId] }), index("nfl_rosters_team_idx").on(t.season, t.team)]);

/** One row per source file: what we last saw upstream and what we last imported. */
export const nflSyncFilesTable = pgTable("nfl_sync_files", {
  fileKey: text("file_key").primaryKey(), // e.g. stats_player/stats_player_week_2026.csv.gz
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  sourceSize: integer("source_size"),
  sourceDigest: text("source_digest"),
  contentSha256: text("content_sha256"),
  rowCount: integer("row_count"),
  excludedRows: integer("excluded_rows"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  lastImportedAt: timestamp("last_imported_at", { withTimezone: true }),
});

export const nflSyncRunsTable = pgTable("nfl_sync_runs", {
  id: serial("id").primaryKey(),
  trigger: text("trigger").notNull(), // schedule | startup | manual | cli
  status: text("status").notNull(), // running | success | failed
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  seasons: text("seasons"),
  summary: jsonb("summary").$type<Record<string, unknown>>(),
  error: text("error"),
  latestGameId: text("latest_game_id"),
  latestGameDate: text("latest_game_date"),
});

export type NflGameRow = typeof nflGamesTable.$inferSelect;
