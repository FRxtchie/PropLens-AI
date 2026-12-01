import { eq, inArray, isNull, and, desc, asc } from "drizzle-orm";
import { sql } from "drizzle-orm";
import {
  db, nflGamesTable, nflGameContextTable,
  wStadiumsTable, wGameStadiumsTable, wForecastsTable, wForecastArchiveTable, wObservationsTable,
} from "@workspace/db";
import { STADIUMS, resolveStadium, roofDescription, type Stadium } from "./stadiums";
import { OPEN_METEO_ATTRIBUTION, OpenMeteoClient, openMeteo, pickHour } from "./open-meteo";
import { WEATHER_SCHEMA_SQL } from "./schema-sql";
import { mergeObservation, observationComplete, VENUE, hourlyUsable, forecastMatchesBinding, pregameForecastIsPregame, pregameIssuanceCutoffUtc, PREVIOUS_RUNS_SINCE } from "./policy";
import { FORECAST_HORIZON_DAYS, easternToUtc, gameWindow, isoDate, hourlyToFields } from "./time";
import { logger } from "../logger";

/** Forecasts are only meaningful close to kickoff; Open-Meteo's free tier reaches ~16 days out. */
let schemaEnsured = false;

/** Applies the additive weather DDL once per process. Never destructive. */
export async function ensureWeatherSchema(): Promise<void> {
  if (schemaEnsured) return;
  for (const stmt of WEATHER_SCHEMA_SQL) await db.execute(sql.raw(stmt));
  schemaEnsured = true;
}

/** Idempotently loads the static stadium reference data. Safe to run on every update. */
export async function seedStadiums(): Promise<number> {
  await ensureWeatherSchema();
  for (const s of STADIUMS) {
    const row = {
      id: s.id, name: s.name, city: s.city, homeTeams: s.homeTeams.join(",") || null,
      latitude: s.latitude, longitude: s.longitude, timezone: s.timezone, roof: s.roof,
      indoor: s.roof === "indoor", capacity: s.capacity, country: s.country, aliases: s.aliases.join("|"),
    };
    await db.insert(wStadiumsTable).values(row).onConflictDoUpdate({ target: wStadiumsTable.id, set: { ...row, seededAt: new Date() } });
  }
  return STADIUMS.length;
}

// -------------------------------------------------------------------------------------
// Kickoff time, window and cadence helpers live in ./time so they stay dependency-free and testable.
// -------------------------------------------------------------------------------------

export { FORECAST_HORIZON_DAYS, GAME_WINDOW_HOURS, easternToUtc, gameWindow, isoDate, hourlyToFields, cadenceHoursUntilKickoff } from "./time";

// -------------------------------------------------------------------------------------------------
// Stadium resolution
// -------------------------------------------------------------------------------------------------

export type ResolvedGame = { gameId: string; season: number; week: number; homeTeam: string; awayTeam: string; stadium: Stadium | null; resolvedFrom: "stadium-name" | "home-team" | "unknown"; kickoffUtc: Date | null };

/** Resolves one game to its stadium and kickoff and records the binding idempotently. */
export async function resolveGameStadium(gameId: string): Promise<ResolvedGame | null> {
  await ensureWeatherSchema();
  const [g] = await db.select().from(nflGamesTable).where(eq(nflGamesTable.id, gameId)).limit(1);
  if (!g) return null;
  const { stadium, resolvedFrom } = resolveStadium({ stadium: g.stadium, homeTeam: g.homeTeam });
  const kickoffUtc = easternToUtc(g.gameday, g.gametime);
  if (stadium) {
    await db.insert(wGameStadiumsTable)
      .values({ gameId, stadiumId: stadium.id, kickoffUtc, resolvedFrom, source: "nflverse-schedule" })
      .onConflictDoUpdate({ target: wGameStadiumsTable.gameId, set: { stadiumId: stadium.id, kickoffUtc, resolvedFrom, resolvedAt: new Date() } });
  }
  return { gameId, season: g.season, week: g.week, homeTeam: g.homeTeam, awayTeam: g.awayTeam, stadium, resolvedFrom, kickoffUtc };
}

/** Resolves every not-yet-played game. Bounded by `max` so a run never scans unbounded history. */
export async function resolveUpcomingGameStadiums(max = 400): Promise<number> {
  await ensureWeatherSchema();
  const games = await db.select({ id: nflGamesTable.id }).from(nflGamesTable).where(isNull(nflGamesTable.homeScore)).orderBy(nflGamesTable.gameday).limit(max);
  let resolved = 0;
  for (const g of games) { if (await resolveGameStadium(g.id)) resolved++; }
  return resolved;
}

// -------------------------------------------------------------------------------------------------
// Forecast persistence and the honest display view
// -------------------------------------------------------------------------------------------------

export type WeatherCondition = "indoors" | "forecast" | "unavailable";

export type GameWeatherView = {
  gameId: string;
  stadiumId: string | null;
  stadiumName: string | null;
  city: string | null;
  timezone: string | null;
  roof: string | null;
  indoor: boolean | null;
  condition: WeatherCondition;
  kickoffUtc: string | null;
  temperatureF: number | null;
  windMph: number | null;
  windGustMph: number | null;
  precipitationProbability: number | null;
  precipitationIn: number | null;
  humidityPct: number | null;
  source: string | null;
  fetchedAt: string | null;
  stale: boolean;
  roofExplanation: string;
  note: string;
  attribution: string;
};

const unavailable = (gameId: string, note: string, extra: Partial<GameWeatherView> = {}): GameWeatherView => ({
  gameId, stadiumId: null, stadiumName: null, city: null, timezone: null, roof: null, indoor: null,
  condition: "unavailable", kickoffUtc: null, temperatureF: null, windMph: null, windGustMph: null,
  precipitationProbability: null, precipitationIn: null, humidityPct: null, source: null, fetchedAt: null,
  stale: false, roofExplanation: roofDescription("unknown"), note, attribution: OPEN_METEO_ATTRIBUTION, ...extra,
});

/** Builds the display view from stored data only. Never hits the network, never fabricates a number. */
export async function getWeatherView(gameId: string, opts: { now?: Date } = {}): Promise<GameWeatherView> {
  await ensureWeatherSchema();
  const now = opts.now ?? new Date();
  const [g] = await db.select().from(nflGamesTable).where(eq(nflGamesTable.id, gameId)).limit(1);
  if (!g) return unavailable(gameId, "No such game.");
  const { stadium, resolvedFrom } = resolveStadium({ stadium: g.stadium, homeTeam: g.homeTeam });
  const kickoffUtc = easternToUtc(g.gameday, g.gametime);
  const [forecast] = await db.select().from(wForecastsTable).where(eq(wForecastsTable.gameId, gameId)).limit(1);

  const base: Partial<GameWeatherView> = {
    stadiumId: stadium?.id ?? null,
    stadiumName: stadium?.name ?? g.stadium ?? null,
    city: stadium?.city ?? null,
    timezone: stadium?.timezone ?? null,
    roof: stadium?.roof ?? null,
    indoor: stadium ? stadium.roof === "indoor" : null,
    kickoffUtc: kickoffUtc ? kickoffUtc.toISOString() : null,
    roofExplanation: roofDescription(stadium?.roof ?? "unknown"),
  };

  if (stadium && stadium.roof === "indoor") {
    return { ...unavailable(gameId, "Indoors: the roof is closed year-round, so there is no outdoor weather to report.", base), condition: "indoors", indoor: true, roofExplanation: roofDescription("indoor") };
  }

  if (!forecast) {
    const when = stadium
      ? (resolvedFrom === "home-team" ? " the home team's venue" : " this venue")
      : " this venue";
    return unavailable(gameId, `No forecast has been stored for${when} yet. Forecasts are collected in the days before kickoff.`, base);
  }

  const stale = forecast.staleAfter !== null && forecast.staleAfter.getTime() < now.getTime();
  const values = {
    temperatureF: forecast.temperatureF,
    windMph: forecast.windMph,
    windGustMph: forecast.windGustMph,
    precipitationProbability: forecast.precipitationProbability,
    precipitationIn: forecast.precipitationIn,
    humidityPct: forecast.humidityPct,
    source: forecast.source,
    fetchedAt: forecast.fetchedAt.toISOString(),
    stale,
  };
  // A stored forecast is only current when it was collected for the stadium and kickoff the schedule now
  // resolves. A venue move, a changed kickoff or an unresolved venue makes it stale by binding even if it
  // is still inside its freshness window, so it is never presented as a current forecast.
  const bindingOk = forecastMatchesBinding(forecast, { stadiumId: stadium?.id ?? null, kickoffUtc });
  if (forecast.condition === "forecast" && !stale && bindingOk) {
    return { ...unavailable(gameId, forecast.note ?? "Live pregame forecast for this game's stadium and kickoff hour.", { ...base, ...values }), condition: "forecast" };
  }
  if (forecast.condition === "forecast" && !bindingOk) {
    const why = !stadium
      ? "This game's venue could not be resolved"
      : !kickoffUtc
        ? "This game's kickoff time is unknown"
        : "This game's venue or kickoff time changed";
    return unavailable(gameId, `${why}, so the stored forecast cannot be confirmed as current and is not shown. It will be replaced on the next refresh.`, base);
  }
  const note = forecast.note ?? (stale ? "The stored forecast is past its freshness window; it is shown as a last known value, not a current one." : "No current forecast is available for this game.");
  return { ...unavailable(gameId, note, { ...base, ...values }), condition: "unavailable", stale };
}



export type ForecastFetchResult = { status: "indoors" | "fetched" | "unavailable" | "skipped"; view: GameWeatherView };

/**
 * Fetches and stores a forecast for one game. Indoor venues store an "indoors" row without calling the
 * network. Outdoor/retractable games inside the horizon store the kickoff-hour values plus an immutable
 * archive snapshot; a failed fetch preserves any previous valid forecast rather than blanking it.
 */
export async function forecastGame(gameId: string, opts: { client?: OpenMeteoClient; now?: Date; staleAfterHours?: number } = {}): Promise<ForecastFetchResult | null> {
  const resolved = await resolveGameStadium(gameId);
  if (!resolved) return null;
  const client = opts.client ?? openMeteo;
  const now = opts.now ?? new Date();
  const { stadium, kickoffUtc } = resolved;
  if (!stadium) return { status: "unavailable", view: await getWeatherView(gameId, { now }) };

  if (stadium.roof === "indoor") {
    await db.insert(wForecastsTable).values({
      gameId, stadiumId: stadium.id, kickoffUtc: kickoffUtc ?? now, windowStartUtc: kickoffUtc ?? now, windowEndUtc: kickoffUtc ?? now,
      roof: stadium.roof, indoor: true, condition: "indoors", source: "n/a", fetchedAt: now,
      note: "Indoors: no outdoor weather applies.",
    }).onConflictDoUpdate({ target: wForecastsTable.gameId, set: { stadiumId: stadium.id, roof: stadium.roof, indoor: true, condition: "indoors", source: "n/a", fetchedAt: now, note: "Indoors: no outdoor weather applies." } });
    return { status: "indoors", view: await getWeatherView(gameId, { now }) };
  }

  if (!kickoffUtc) return { status: "unavailable", view: await getWeatherView(gameId, { now }) };
  const hoursOut = (kickoffUtc.getTime() - now.getTime()) / 3600000;
  // Never write a pregame forecast after kickoff; the last genuine snapshot is preserved untouched.
  if (hoursOut <= 0) return { status: "skipped", view: await getWeatherView(gameId, { now }) };
  if (hoursOut > FORECAST_HORIZON_DAYS * 24) {
    return { status: "skipped", view: await getWeatherView(gameId, { now }) };
  }

  const win = gameWindow(kickoffUtc);
  const day = isoDate(kickoffUtc);
  const res = await client.forecast({ latitude: stadium.latitude, longitude: stadium.longitude, startDate: day, endDate: day });

  const [existing] = await db.select().from(wForecastsTable).where(eq(wForecastsTable.gameId, gameId)).limit(1);

  if (!res.ok) {
    if (existing) {
      // Keep the last valid forecast (and its freshness window); only record that the fetch failed.
      await db.update(wForecastsTable).set({ note: `The most recent fetch failed (${res.reason}); showing the last stored forecast.` }).where(eq(wForecastsTable.gameId, gameId));
    } else {
      await db.insert(wForecastsTable).values({
        gameId, stadiumId: stadium.id, kickoffUtc, windowStartUtc: win.start, windowEndUtc: win.end,
        roof: stadium.roof, indoor: false, condition: "unavailable", source: "open-meteo", sourceUrl: res.url, fetchedAt: now,
        staleAfter: new Date(now.getTime() - 1000), note: `Weather service unavailable (${res.reason}). No weather value is shown rather than a guess.`,
      }).onConflictDoUpdate({ target: wForecastsTable.gameId, set: { condition: "unavailable", source: "open-meteo", fetchedAt: now, note: `Weather service unavailable (${res.reason}).` } });
    }
    return { status: "unavailable", view: await getWeatherView(gameId, { now }) };
  }

  const hour = pickHour(res.hours, Math.floor(win.start.getTime() / 1000));
  const fields = hourlyToFields(hour);
  // A 200 with no usable hour (an empty array, or an all-null matching hour) is not a forecast. Storing it
  // would overwrite a valid snapshot with nothing and mark it fresh, so treat it as unavailable instead.
  if (!hourlyUsable(fields)) {
    if (existing) {
      await db.update(wForecastsTable).set({ note: "The latest weather response contained no usable values; showing the last stored forecast." }).where(eq(wForecastsTable.gameId, gameId));
    } else {
      await db.insert(wForecastsTable).values({
        gameId, stadiumId: stadium.id, kickoffUtc, windowStartUtc: win.start, windowEndUtc: win.end,
        roof: stadium.roof, indoor: false, condition: "unavailable", source: "open-meteo", sourceUrl: res.url, fetchedAt: now,
        staleAfter: new Date(now.getTime() - 1000), note: "The weather service returned no usable values. No weather value is shown rather than a guess.",
      }).onConflictDoUpdate({ target: wForecastsTable.gameId, set: { condition: "unavailable", source: "open-meteo", sourceUrl: res.url, fetchedAt: now, staleAfter: new Date(now.getTime() - 1000), note: "The weather service returned no usable values." } });
    }
    return { status: "unavailable", view: await getWeatherView(gameId, { now }) };
  }
  const staleAfter = new Date(now.getTime() + (opts.staleAfterHours ?? 3) * 3600 * 1000);
  await db.insert(wForecastsTable).values({
    gameId, stadiumId: stadium.id, kickoffUtc, windowStartUtc: win.start, windowEndUtc: win.end,
    roof: stadium.roof, indoor: false, condition: "forecast",
    ...fields, forecastForHourUtc: hour ? new Date(hour.hourUtcSec * 1000) : null,
    source: "open-meteo", sourceUrl: res.url, fetchedAt: now, staleAfter,
    note: "Pregame forecast for the kickoff hour at this game's stadium.",
    raw: { temperature_unit: "fahrenheit", wind_speed_unit: "mph", attribution: OPEN_METEO_ATTRIBUTION },
  }).onConflictDoUpdate({ target: wForecastsTable.gameId, set: {
    stadiumId: stadium.id, kickoffUtc, windowStartUtc: win.start, windowEndUtc: win.end, roof: stadium.roof, indoor: false,
    condition: "forecast", ...fields, forecastForHourUtc: hour ? new Date(hour.hourUtcSec * 1000) : null,
    source: "open-meteo", sourceUrl: res.url, fetchedAt: now, staleAfter,
    note: "Pregame forecast for the kickoff hour at this game's stadium.",
  } });

  await db.insert(wForecastArchiveTable).values({
    gameId, stadiumId: stadium.id, kickoffUtc, temperatureF: fields.temperatureF, windMph: fields.windMph,
    windGustMph: fields.windGustMph, precipitationProbability: fields.precipitationProbability,
    forecastForHourUtc: hour ? new Date(hour.hourUtcSec * 1000) : null, source: "open-meteo", fetchedAt: now,
  }).onConflictDoNothing({ target: [wForecastArchiveTable.gameId, wForecastArchiveTable.fetchedAt] });

  return { status: "fetched", view: await getWeatherView(gameId, { now }) };
}

// -------------------------------------------------------------------------------------------------
// Historical observations: official nflverse game weather merged with Open-Meteo history, kept
// separate from pregame forecasts so a later observation never overwrites what was forecast.
// -------------------------------------------------------------------------------------------------

/** Merges official nflverse game-weather values into observations, preserving earlier archive fills. */
export async function importNflverseObservations(): Promise<number> {
  await ensureWeatherSchema();
  const rows = await db.select().from(nflGameContextTable);
  const games = rows.length ? await db.select({ id: nflGamesTable.id, season: nflGamesTable.season, week: nflGamesTable.week, gameday: nflGamesTable.gameday, gametime: nflGamesTable.gametime, stadium: nflGamesTable.stadium, homeTeam: nflGamesTable.homeTeam }).from(nflGamesTable).where(inArray(nflGamesTable.id, rows.map((r) => r.gameId))) : [];
  const byId = new Map(games.map((g) => [g.id, g]));
  const existingById = new Map((await db.select().from(wObservationsTable)).map((o) => [o.gameId, o]));
  let written = 0;
  for (const c of rows) {
    const g = byId.get(c.gameId);
    if (!g) continue;
    const { stadium } = resolveStadium({ stadium: g.stadium, homeTeam: g.homeTeam });
    const indoor = c.weatherApplicable === false ? true : c.indoor;
    const prev = existingById.get(c.gameId) ?? null;
    // An indoor game carries no outdoor weather; otherwise merge official values over any existing row.
    const merged = indoor === true
      ? { temperatureF: null, windMph: null, precipitationIn: null, source: VENUE, provenance: { temperatureF: null, windMph: null, precipitationIn: null } }
      : mergeObservation(prev, { temperatureF: c.weatherApplicable === true ? c.temp : null, windMph: c.weatherApplicable === true ? c.wind : null, precipitationIn: null }, null);
    const values = {
      gameId: c.gameId, stadiumId: stadium?.id ?? prev?.stadiumId ?? null, season: g.season, week: g.week,
      kickoffUtc: easternToUtc(g.gameday, g.gametime) ?? prev?.kickoffUtc ?? null, observedHourUtc: prev?.observedHourUtc ?? null,
      roof: c.roof ?? stadium?.roof ?? prev?.roof ?? null, indoor,
      temperatureF: merged.temperatureF, windMph: merged.windMph, precipitationIn: merged.precipitationIn,
      provenance: merged.provenance, source: merged.source,
    };
    await db.insert(wObservationsTable).values(values).onConflictDoUpdate({ target: wObservationsTable.gameId, set: { ...values, importedAt: new Date() } });
    written++;
  }
  return written;
}

/**
 * Fills missing observation fields for completed games from Open-Meteo's historical archive. Only games
 * already in the past are touched, only fields still empty are filled (so it never overwrites official
 * values), and never more than `max` per call. Indoor games are recorded as indoors without a request.
 */
export async function backfillArchiveObservations(opts: { client?: OpenMeteoClient; now?: Date; max?: number } = {}): Promise<{ filled: number; attempted: number }> {
  await ensureWeatherSchema();
  const client = opts.client ?? openMeteo;
  const now = opts.now ?? new Date();
  const max = opts.max ?? 60;
  const obsById = new Map((await db.select().from(wObservationsTable)).map((o) => [o.gameId, o]));
  const games = await db.select().from(nflGamesTable).where(and(inArray(nflGamesTable.season, [2020, 2021, 2022, 2023, 2024, 2025]), eq(nflGamesTable.seasonType, "REG"))).orderBy(desc(nflGamesTable.gameday)).limit(400);
  let filled = 0; let attempted = 0;
  for (const g of games) {
    if (attempted >= max) break;
    const prev = obsById.get(g.id) ?? null;
    const { stadium } = resolveStadium({ stadium: g.stadium, homeTeam: g.homeTeam });
    if (!stadium) continue;
    if (stadium.roof === "indoor") {
      if (!prev?.indoor) await db.insert(wObservationsTable).values({ gameId: g.id, stadiumId: stadium.id, season: g.season, week: g.week, kickoffUtc: easternToUtc(g.gameday, g.gametime), roof: stadium.roof, indoor: true, source: VENUE })
        .onConflictDoUpdate({ target: wObservationsTable.gameId, set: { stadiumId: stadium.id, indoor: true, roof: stadium.roof } });
      continue;
    }
    // Skip only when every field is already known; a single missing field still merits a fill.
    if (prev && observationComplete({ temperatureF: prev.temperatureF, windMph: prev.windMph, precipitationIn: prev.precipitationIn }, prev.indoor)) continue;
    const kickoff = easternToUtc(g.gameday, g.gametime) ?? prev?.kickoffUtc ?? null;
    if (!kickoff || kickoff.getTime() > now.getTime()) continue;
    attempted++;
    const day = isoDate(kickoff);
    const res = await client.archive({ latitude: stadium.latitude, longitude: stadium.longitude, startDate: day, endDate: day });
    if (!res.ok) continue;
    const hour = pickHour(res.hours, Math.floor(kickoff.getTime() / 1000));
    const fields = hourlyToFields(hour);
    const merged = mergeObservation(prev, null, { temperatureF: fields.temperatureF, windMph: fields.windMph, precipitationIn: fields.precipitationIn });
    await db.insert(wObservationsTable).values({ gameId: g.id, stadiumId: stadium.id, season: g.season, week: g.week, kickoffUtc: kickoff, observedHourUtc: hour ? new Date(hour.hourUtcSec * 1000) : null, roof: stadium.roof, indoor: false, temperatureF: merged.temperatureF, windMph: merged.windMph, precipitationIn: merged.precipitationIn, provenance: merged.provenance, source: merged.source })
      .onConflictDoUpdate({ target: wObservationsTable.gameId, set: { observedHourUtc: hour ? new Date(hour.hourUtcSec * 1000) : null, temperatureF: merged.temperatureF, windMph: merged.windMph, precipitationIn: merged.precipitationIn, provenance: merged.provenance, source: merged.source } });
    filled++;
  }
  return { filled, attempted };
}

/**
 * Binds completed games to their real stadium, idempotently and bounded by `max`. A game whose venue
 * string is unrecognised is left unbound and disclosed by weatherCoverage rather than guessed at.
 */
export async function resolveHistoricalGameStadiums(max = 200): Promise<{ attempted: number; resolved: number }> {
  await ensureWeatherSchema();
  const rows = await db.select({ id: nflGamesTable.id }).from(nflGamesTable)
    .leftJoin(wGameStadiumsTable, eq(wGameStadiumsTable.gameId, nflGamesTable.id))
    .where(and(sql`${nflGamesTable.homeScore} is not null`, isNull(wGameStadiumsTable.gameId)))
    .limit(max);
  let resolved = 0;
  for (const r of rows) { const g = await resolveGameStadium(r.id); if (g?.stadium) resolved++; }
  return { attempted: rows.length, resolved };
}

/**
 * Reconstructs, for completed outdoor/retractable games, the pregame forecast a model run made before
 * kickoff, from Open-Meteo's Previous Runs API. The stored value is the previous-day run's forecast for the
 * kickoff hour: its valid time is kickoff while its issuance time is a day earlier, so it is the kickoff-hour
 * conditions as they were forecast before the game and never anything carrying in-game information. Issuance
 * and valid times are stored separately (`issued_at_utc` and `forecast_for_hour_utc`). Already-reconstructed
 * games are excluded in the query, so repeated runs progress through history; `max` bounds requests per call.
 */
export async function backfillHistoricalPregameForecasts(opts: { client?: OpenMeteoClient; now?: Date; max?: number; leadDays?: number } = {}): Promise<{ filled: number; attempted: number; skipped: number }> {
  await ensureWeatherSchema();
  const client = opts.client ?? openMeteo;
  const now = opts.now ?? new Date();
  const leadDays = opts.leadDays ?? 1;
  const leadHours = leadDays * 24;
  const max = opts.max ?? 40;
  const games = await db.select({ id: nflGamesTable.id, gameday: nflGamesTable.gameday, gametime: nflGamesTable.gametime, stadium: nflGamesTable.stadium, homeTeam: nflGamesTable.homeTeam })
    .from(nflGamesTable)
    .leftJoin(wForecastArchiveTable, and(eq(wForecastArchiveTable.gameId, nflGamesTable.id), eq(wForecastArchiveTable.issueKind, "historical-pregame")))
    .where(and(inArray(nflGamesTable.season, [2020, 2021, 2022, 2023, 2024, 2025]), eq(nflGamesTable.seasonType, "REG"), sql`${nflGamesTable.homeScore} is not null`, sql`${nflGamesTable.gameday} >= ${PREVIOUS_RUNS_SINCE}`, isNull(wForecastArchiveTable.gameId)))
    .orderBy(asc(nflGamesTable.gameday))
    .limit(Math.max(max * 8, 400));
  let filled = 0; let attempted = 0; let skipped = 0;
  for (const g of games) {
    if (attempted >= max) break;
    const { stadium } = resolveStadium({ stadium: g.stadium, homeTeam: g.homeTeam });
    if (!stadium || stadium.roof === "indoor") continue;
    const kickoff = easternToUtc(g.gameday, g.gametime);
    if (!kickoff) continue;
    const issuedAt = pregameIssuanceCutoffUtc(kickoff, leadHours);
    // The day-1 run exists only once that instant has passed; until then there is nothing to reconstruct.
    if (issuedAt.getTime() > now.getTime()) continue;
    attempted++;
    const res = await client.previousRuns({ latitude: stadium.latitude, longitude: stadium.longitude, startDate: isoDate(kickoff), endDate: isoDate(kickoff), leadDays });
    if (!res.ok) continue;
    // The valid time is the kickoff hour, but only if the source actually answered for that date; an empty
    // or all-null response is not a reconstruction and must not be stored as one.
    const hour = pickHour(res.hours, Math.floor(kickoff.getTime() / 1000));
    const fields = hourlyToFields(hour);
    if (!hour || !pregameForecastIsPregame(issuedAt, leadHours, kickoff) || !hourlyUsable(fields)) { skipped++; continue; }
    await db.insert(wForecastArchiveTable).values({
      gameId: g.id, stadiumId: stadium.id, kickoffUtc: kickoff,
      temperatureF: fields.temperatureF, windMph: fields.windMph, windGustMph: fields.windGustMph,
      precipitationProbability: fields.precipitationProbability,
      forecastForHourUtc: new Date(hour.hourUtcSec * 1000),
      issuedAtUtc: issuedAt, source: `open-meteo-previous-day${leadDays}`, issueKind: "historical-pregame", leadHours, fetchedAt: now,
    }).onConflictDoNothing();
    filled++;
  }
  return { filled, attempted, skipped };
}

/** Reads the stored forecast row (no network) for the AI tool and internal callers. */
export async function storedForecast(gameId: string) {
  await ensureWeatherSchema();
  const [row] = await db.select().from(wForecastsTable).where(eq(wForecastsTable.gameId, gameId)).limit(1);
  return row ?? null;
}

/** Rows of best-available observed weather for a season, used by research insights. */
export async function observationRows(seasons: number[]) {
  await ensureWeatherSchema();
  if (!seasons.length) return [];
  return db.select().from(wObservationsTable).where(inArray(wObservationsTable.season, seasons));
}

/** True when the given date is stale relative to a freshness window in hours. */
export const isStale = (fetchedAt: Date | null, hours: number, now = new Date()): boolean => !fetchedAt || now.getTime() - fetchedAt.getTime() > hours * 3600 * 1000;

export { logger };
