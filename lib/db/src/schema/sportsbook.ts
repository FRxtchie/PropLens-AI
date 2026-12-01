import { pgTable, text, integer, real, boolean, jsonb, timestamp, serial, date, index, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * Licensed sportsbook data (Phase 4).
 *
 * Additive only: nothing here references or overwrites the nflverse statistics tables, and the
 * tables are created with CREATE TABLE IF NOT EXISTS. Raw licensed provider rows are kept out of
 * Git; this schema keeps them in PostgreSQL so they can be joined to the app own statistics.
 *
 * Identifiers are the provider GSIS player id and the NFL game id. Player names are stored for
 * display only and are never used to join or match.
 */

/** Bookmaker directory, so a book appears once however often it quotes. */
export const sbSportsbooksTable = pgTable("sb_sportsbooks", {
  key: text("key").primaryKey(),
  title: text("title").notNull(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Game-level market lines per book and snapshot: spread, total and moneyline. */
export const sbGameOddsTable = pgTable("sb_game_odds", {
  id: serial("id").primaryKey(),
  gameId: text("game_id").notNull(),
  bookmaker: text("bookmaker").notNull(),
  snapshotType: text("snapshot_type").notNull(), // opening | latest | closing
  spreadHome: real("spread_home"),
  spreadAway: real("spread_away"),
  spreadHomeOdds: integer("spread_home_odds"),
  spreadAwayOdds: integer("spread_away_odds"),
  totalLine: real("total_line"),
  totalOverOdds: integer("total_over_odds"),
  totalUnderOdds: integer("total_under_odds"),
  mlHome: integer("ml_home"),
  mlAway: integer("ml_away"),
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  providerSource: text("provider_source"),
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sb_game_odds_key_idx").on(t.gameId, t.bookmaker, t.snapshotType),
  index("sb_game_odds_game_idx").on(t.gameId),
]);

/** Provider consensus for one game: the median across the books that posted it. */
export const sbGameConsensusTable = pgTable("sb_game_consensus", {
  gameId: text("game_id").primaryKey(),
  season: integer("season"),
  week: integer("week"),
  awayTeam: text("away_team"),
  homeTeam: text("home_team"),
  kickoff: timestamp("kickoff", { withTimezone: true }),
  spreadLine: real("spread_line"),
  totalLine: real("total_line"),
  homeMoneyline: integer("home_moneyline"),
  awayMoneyline: integer("away_moneyline"),
  bookmakerCount: integer("bookmaker_count"),
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row per game/player/market/book/snapshot. `prop` is the internal key, `market` the provider code. */
export const sbPropLinesTable = pgTable("sb_prop_lines", {
  id: serial("id").primaryKey(),
  gameId: text("game_id").notNull(),
  gsisId: text("gsis_id").notNull(),
  playerName: text("player_name"),
  prop: text("prop").notNull(), // rushing_yards, receiving_yards, passing_yards, receptions, carries, attempts
  market: text("market").notNull(), // player_rush_yds, ...
  bookmaker: text("bookmaker").notNull(),
  snapshotType: text("snapshot_type").notNull(), // opening | closing
  line: real("line"),
  overOdds: integer("over_odds"),
  underOdds: integer("under_odds"),
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  scheduledStart: timestamp("scheduled_start", { withTimezone: true }),
  minutesBeforeStart: real("minutes_before_start"),
  providerSource: text("provider_source"),
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sb_prop_lines_key_idx").on(t.gameId, t.gsisId, t.market, t.bookmaker, t.snapshotType),
  index("sb_prop_lines_game_idx").on(t.gameId, t.prop),
  index("sb_prop_lines_player_idx").on(t.gsisId, t.prop),
]);

/**
 * Historical consensus prop line for a completed game, joined to the app own actual statistic.
 *
 * `line` is the consensus median across books, so it is a research reference and not necessarily a
 * price any single sportsbook would have taken. `actualSource` records where the graded value came
 * from, and a game with no known actual is stored with a null actual rather than counted as a loss.
 */
export const sbPropHistoryTable = pgTable("sb_prop_history", {
  id: serial("id").primaryKey(),
  gsisId: text("gsis_id").notNull(),
  prop: text("prop").notNull(),
  market: text("market").notNull(),
  gameId: text("game_id").notNull(),
  gameDate: date("game_date", { mode: "string" }),
  line: real("line"),
  openLine: real("open_line"),
  overOdds: integer("over_odds"),
  underOdds: integer("under_odds"),
  books: integer("books"),
  providerActual: real("provider_actual"),
  providerResult: text("provider_result"),
  margin: real("margin"),
  actual: real("actual"), // from the app own nflverse statistics, never fetched again from the provider
  actualSource: text("actual_source"), // nflverse | none
  retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("sb_prop_history_key_idx").on(t.gsisId, t.market, t.gameId),
  index("sb_prop_history_player_idx").on(t.gsisId, t.prop),
]);

/** Every provider request, including the credits it consumed, so spend is auditable. */
export const sbApiRequestsTable = pgTable("sb_api_requests", {
  id: serial("id").primaryKey(),
  tool: text("tool").notNull(), // get_player_props, get_prop_history, get_odds, ...
  requestKey: text("request_key").notNull(),
  params: jsonb("params").$type<Record<string, unknown>>(),
  estimateOnly: boolean("estimate_only").notNull().default(false),
  estimatedCost: integer("estimated_cost").notNull(),
  creditsUsed: integer("credits_used"),
  creditsRemaining: integer("credits_remaining"),
  httpStatus: integer("http_status"),
  status: text("status").notNull(), // reserved | estimate | success | error | refused
  durationMs: integer("duration_ms"),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (t) => [index("sb_api_requests_key_idx").on(t.requestKey, t.startedAt), index("sb_api_requests_status_idx").on(t.status, t.startedAt)]);

/**
 * The single-row credit ledger.
 *
 * The provider balance is only ever written from a response header, never calculated. A missing or
 * unreadable balance sets `blocked`, which stops all spending until a human reviews it.
 */
export const sbCreditBudgetTable = pgTable("sb_credit_budget", {
  id: integer("id").primaryKey(), // always 1
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  monthlyCap: integer("monthly_cap").notNull(),
  reserve: integer("reserve").notNull(),
  monthlySpent: integer("monthly_spent").notNull().default(0),
  providerRemaining: integer("provider_remaining"),
  providerBalanceCheckedAt: timestamp("provider_balance_checked_at", { withTimezone: true }),
  devSpent: integer("dev_spent").notNull().default(0),
  devCeiling: integer("dev_ceiling").notNull().default(30),
  blocked: boolean("blocked").notNull().default(false),
  blockReason: text("block_reason"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Single-flight locks: one in-flight provider call per key, so concurrency cannot double-charge. */
export const sbCacheLocksTable = pgTable("sb_cache_locks", {
  lockKey: text("lock_key").primaryKey(),
  holder: text("holder").notNull(),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export type SbPropLineRow = typeof sbPropLinesTable.$inferSelect;
export type SbApiRequestRow = typeof sbApiRequestsTable.$inferSelect;
export type SbCreditBudgetRow = typeof sbCreditBudgetTable.$inferSelect;
export type SbPropHistoryRow = typeof sbPropHistoryTable.$inferSelect;
