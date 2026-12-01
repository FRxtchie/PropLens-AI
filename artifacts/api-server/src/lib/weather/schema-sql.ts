/**
 * Additive DDL for the Stage B weather tables.
 *
 * Applied with `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` only, so it can never
 * drop, truncate or rewrite existing tables. Columns mirror `lib/db/src/schema/weather.ts` exactly.
 */
export const WEATHER_SCHEMA_SQL: string[] = [
  `create table if not exists w_stadiums (
    id text primary key,
    name text not null,
    city text not null,
    home_teams text,
    latitude real not null,
    longitude real not null,
    timezone text not null,
    roof text not null,
    indoor boolean not null,
    capacity integer,
    country text,
    aliases text,
    seeded_at timestamptz not null default now()
  )`,

  `create table if not exists w_game_stadiums (
    game_id text primary key,
    stadium_id text not null,
    kickoff_utc timestamptz,
    resolved_from text not null,
    source text not null,
    resolved_at timestamptz not null default now()
  )`,
  `create index if not exists w_game_stadiums_stadium_idx on w_game_stadiums (stadium_id)`,

  `create table if not exists w_forecasts (
    game_id text primary key,
    stadium_id text not null,
    kickoff_utc timestamptz not null,
    window_start_utc timestamptz not null,
    window_end_utc timestamptz not null,
    roof text not null,
    indoor boolean not null,
    condition text not null,
    temperature_f real,
    wind_mph real,
    wind_gust_mph real,
    precipitation_probability integer,
    precipitation_in real,
    humidity_pct integer,
    forecast_for_hour_utc timestamptz,
    source text not null,
    source_url text,
    fetched_at timestamptz not null,
    stale_after timestamptz,
    note text,
    raw jsonb
  )`,

  `create table if not exists w_forecast_archive (
    id serial primary key,
    game_id text not null,
    stadium_id text not null,
    kickoff_utc timestamptz,
    temperature_f real,
    wind_mph real,
    wind_gust_mph real,
    precipitation_probability integer,
    forecast_for_hour_utc timestamptz,
    source text not null,
    fetched_at timestamptz not null default now()
  )`,
  `create unique index if not exists w_forecast_archive_key_idx on w_forecast_archive (game_id, fetched_at)`,
  `create index if not exists w_forecast_archive_game_idx on w_forecast_archive (game_id)`,

  `create table if not exists w_observations (
    game_id text primary key,
    stadium_id text,
    season integer not null,
    week integer,
    kickoff_utc timestamptz,
    observed_hour_utc timestamptz,
    roof text,
    indoor boolean,
    temperature_f real,
    wind_mph real,
    precipitation_in real,
    provenance jsonb,
    source text not null,
    imported_at timestamptz not null default now()
  )`,
  `create index if not exists w_observations_season_idx on w_observations (season, week)`,
  `alter table if exists w_observations add column if not exists provenance jsonb`,

  // Historical pregame-forecast reconstruction: mark how an archive snapshot was issued and its lead time,
  // and keep it idempotent with a partial unique index on the game and the pregame hour it was taken for.
  `alter table if exists w_forecast_archive add column if not exists issue_kind text`,
  `alter table if exists w_forecast_archive add column if not exists lead_hours real`,
  `alter table if exists w_forecast_archive add column if not exists issued_at_utc timestamp with time zone`,
  `create unique index if not exists w_forecast_archive_hist_key_idx on w_forecast_archive (game_id, forecast_for_hour_utc) where issue_kind = 'historical-pregame'`,
];
