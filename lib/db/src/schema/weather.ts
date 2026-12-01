import { pgTable, text, integer, real, boolean, jsonb, timestamp, serial, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Weather infrastructure (Stage B).
 *
 * Additive only: nothing here references or overwrites the nflverse statistics or contextual tables.
 * Stadiums are static reference data seeded from verified coordinates; forecasts are per game (never
 * per player) so every player in a game shares one cached row. Observed weather and pregame forecasts
 * are kept in separate tables so a later observation can never overwrite what was forecast pregame.
 *
 * Missing values are NULL. A numeric 0 is a genuine reported zero (e.g. no precipitation).
 */

/** Reference stadium database. `roof` is outdoor | indoor | retractable; `indoor` is true only for a
 *  fixed indoor roof, and retractable venues stay `indoor = false` because their roof state varies. */
export const wStadiumsTable = pgTable("w_stadiums", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  homeTeams: text("home_teams"), // comma-separated team abbreviations that play home games here
  latitude: real("latitude").notNull(),
  longitude: real("longitude").notNull(),
  timezone: text("timezone").notNull(),
  roof: text("roof").notNull(),
  indoor: boolean("indoor").notNull(),
  capacity: integer("capacity"),
  country: text("country"),
  aliases: text("aliases"), // pipe-separated alternate names for matching nflverse schedule strings
  seededAt: timestamp("seeded_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Binds a scheduled game to its real stadium and resolved kickoff time (UTC). */
export const wGameStadiumsTable = pgTable("w_game_stadiums", {
  gameId: text("game_id").primaryKey(),
  stadiumId: text("stadium_id").notNull(),
  kickoffUtc: timestamp("kickoff_utc", { withTimezone: true }),
  resolvedFrom: text("resolved_from").notNull(), // stadium-name | home-team | unknown
  source: text("source").notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("w_game_stadiums_stadium_idx").on(t.stadiumId)]);

/** The current best forecast for one upcoming game, keyed to kickoff and the expected game window. */
export const wForecastsTable = pgTable("w_forecasts", {
  gameId: text("game_id").primaryKey(),
  stadiumId: text("stadium_id").notNull(),
  kickoffUtc: timestamp("kickoff_utc", { withTimezone: true }).notNull(),
  windowStartUtc: timestamp("window_start_utc", { withTimezone: true }).notNull(),
  windowEndUtc: timestamp("window_end_utc", { withTimezone: true }).notNull(),
  roof: text("roof").notNull(),
  indoor: boolean("indoor").notNull(),
  condition: text("condition").notNull(), // indoors | forecast | unavailable
  temperatureF: real("temperature_f"),
  windMph: real("wind_mph"),
  windGustMph: real("wind_gust_mph"),
  precipitationProbability: integer("precipitation_probability"),
  precipitationIn: real("precipitation_in"),
  humidityPct: integer("humidity_pct"),
  forecastForHourUtc: timestamp("forecast_for_hour_utc", { withTimezone: true }),
  source: text("source").notNull(),
  sourceUrl: text("source_url"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  staleAfter: timestamp("stale_after", { withTimezone: true }),
  note: text("note"),
  raw: jsonb("raw").$type<Record<string, unknown>>(),
});

/** Immutable history of every forecast snapshot, so earlier expectations are never lost. */
export const wForecastArchiveTable = pgTable("w_forecast_archive", {
  id: serial("id").primaryKey(),
  gameId: text("game_id").notNull(),
  stadiumId: text("stadium_id").notNull(),
  kickoffUtc: timestamp("kickoff_utc", { withTimezone: true }),
  temperatureF: real("temperature_f"),
  windMph: real("wind_mph"),
  windGustMph: real("wind_gust_mph"),
  precipitationProbability: integer("precipitation_probability"),
  forecastForHourUtc: timestamp("forecast_for_hour_utc", { withTimezone: true }),
  source: text("source").notNull(),
  /** 'live-pregame' for a forecast captured before kickoff; 'historical-pregame' for a reconstruction. */
  issueKind: text("issue_kind"),
  /** Lead time in hours before kickoff that a reconstructed snapshot was taken for. */
  leadHours: real("lead_hours"),
  /** When the model run that produced this snapshot was issued (distinct from its valid hour above). */
  issuedAtUtc: timestamp("issued_at_utc", { withTimezone: true }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("w_forecast_archive_key_idx").on(t.gameId, t.fetchedAt),
  index("w_forecast_archive_game_idx").on(t.gameId),
  uniqueIndex("w_forecast_archive_hist_key_idx").on(t.gameId, t.forecastForHourUtc).where(sql`issue_kind = 'historical-pregame'`),
]);

/** Observed weather for completed games (nflverse fields where present, else Open-Meteo history). */
export const wObservationsTable = pgTable("w_observations", {
  gameId: text("game_id").primaryKey(),
  stadiumId: text("stadium_id"),
  season: integer("season").notNull(),
  week: integer("week"),
  kickoffUtc: timestamp("kickoff_utc", { withTimezone: true }),
  observedHourUtc: timestamp("observed_hour_utc", { withTimezone: true }),
  roof: text("roof"),
  indoor: boolean("indoor"),
  temperatureF: real("temperature_f"),
  windMph: real("wind_mph"),
  precipitationIn: real("precipitation_in"),
  provenance: jsonb("provenance").$type<{ temperatureF: string | null; windMph: string | null; precipitationIn: string | null }>(),
  source: text("source").notNull(), // provenance string: nflverse, open-meteo-archive, venue or a combination
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("w_observations_season_idx").on(t.season, t.week)]);

export type WStadiumRow = typeof wStadiumsTable.$inferSelect;
export type WForecastRow = typeof wForecastsTable.$inferSelect;
export type WObservationRow = typeof wObservationsTable.$inferSelect;
