/**
 * Additive DDL for the Phase 4 sportsbook tables.
 *
 * Applied with CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS only, so it can never drop,
 * truncate or rewrite existing tables. It deliberately does not rely on drizzle-kit push against a
 * database that already holds production-shaped data. Columns mirror
 * `lib/db/src/schema/sportsbook.ts` exactly; a check in the Phase 4 report compares the two.
 */
export const SPORTSBOOK_SCHEMA_SQL: string[] = [
  `create table if not exists sb_sportsbooks (
    key text primary key,
    title text not null,
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now()
  )`,

  `create table if not exists sb_game_odds (
    id serial primary key,
    game_id text not null,
    bookmaker text not null,
    snapshot_type text not null,
    spread_home real,
    spread_away real,
    spread_home_odds integer,
    spread_away_odds integer,
    total_line real,
    total_over_odds integer,
    total_under_odds integer,
    ml_home integer,
    ml_away integer,
    captured_at timestamptz,
    provider_source text,
    retrieved_at timestamptz not null default now()
  )`,
  `create unique index if not exists sb_game_odds_key_idx on sb_game_odds (game_id, bookmaker, snapshot_type)`,
  `create index if not exists sb_game_odds_game_idx on sb_game_odds (game_id)`,

  `create table if not exists sb_game_consensus (
    game_id text primary key,
    season integer,
    week integer,
    away_team text,
    home_team text,
    kickoff timestamptz,
    spread_line real,
    total_line real,
    home_moneyline integer,
    away_moneyline integer,
    bookmaker_count integer,
    captured_at timestamptz,
    retrieved_at timestamptz not null default now()
  )`,

  `create table if not exists sb_prop_lines (
    id serial primary key,
    game_id text not null,
    gsis_id text not null,
    player_name text,
    prop text not null,
    market text not null,
    bookmaker text not null,
    snapshot_type text not null,
    line real,
    over_odds integer,
    under_odds integer,
    captured_at timestamptz,
    scheduled_start timestamptz,
    minutes_before_start real,
    provider_source text,
    retrieved_at timestamptz not null default now()
  )`,
  `create unique index if not exists sb_prop_lines_key_idx on sb_prop_lines (game_id, gsis_id, market, bookmaker, snapshot_type)`,
  `create index if not exists sb_prop_lines_game_idx on sb_prop_lines (game_id, prop)`,
  `create index if not exists sb_prop_lines_player_idx on sb_prop_lines (gsis_id, prop)`,

  `create table if not exists sb_prop_history (
    id serial primary key,
    gsis_id text not null,
    prop text not null,
    market text not null,
    game_id text not null,
    game_date date,
    line real,
    open_line real,
    over_odds integer,
    under_odds integer,
    books integer,
    provider_actual real,
    provider_result text,
    margin real,
    actual real,
    actual_source text,
    retrieved_at timestamptz not null default now()
  )`,
  `create unique index if not exists sb_prop_history_key_idx on sb_prop_history (gsis_id, market, game_id)`,
  `create index if not exists sb_prop_history_player_idx on sb_prop_history (gsis_id, prop)`,

  `create table if not exists sb_api_requests (
    id serial primary key,
    tool text not null,
    request_key text not null,
    params jsonb,
    estimate_only boolean not null default false,
    estimated_cost integer not null,
    credits_used integer,
    credits_remaining integer,
    http_status integer,
    status text not null,
    duration_ms integer,
    error text,
    started_at timestamptz not null default now(),
    finished_at timestamptz
  )`,
  `create index if not exists sb_api_requests_key_idx on sb_api_requests (request_key, started_at)`,
  `create index if not exists sb_api_requests_status_idx on sb_api_requests (status, started_at)`,

  `create table if not exists sb_credit_budget (
    id integer primary key,
    period_start timestamptz not null,
    monthly_cap integer not null,
    reserve integer not null,
    monthly_spent integer not null default 0,
    provider_remaining integer,
    provider_balance_checked_at timestamptz,
    dev_spent integer not null default 0,
    dev_ceiling integer not null default 30,
    blocked boolean not null default false,
    block_reason text,
    updated_at timestamptz not null default now()
  )`,

  `create table if not exists sb_cache_locks (
    lock_key text primary key,
    holder text not null,
    acquired_at timestamptz not null,
    expires_at timestamptz not null
  )`,
];
