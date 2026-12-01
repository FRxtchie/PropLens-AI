/**
 * Pure weather policy: how observations merge and when a pregame forecast is refreshed or stale.
 * Dependency-free so it can be unit-tested without a database.
 */
import { FORECAST_HORIZON_DAYS } from "./time";

export const NFLVERSE = "nflverse";
export const ARCHIVE = "open-meteo-archive";
export const VENUE = "venue";

export type WeatherFields = { temperatureF: number | null; windMph: number | null; precipitationIn: number | null };
export type FieldProvenance = { temperatureF: string | null; windMph: string | null; precipitationIn: string | null };
export type ObservationMerge = WeatherFields & { source: string; provenance: FieldProvenance };

const emptyProvenance = (): FieldProvenance => ({ temperatureF: null, windMph: null, precipitationIn: null });

/**
 * Merges official nflverse values over any existing observation while preserving archive-derived values.
 * Official values always win where present; archive values only fill fields that are still empty. This is
 * what stops an ordinary update from erasing a previously backfilled precipitation or wind reading.
 */
export function mergeObservation(
  existing: (WeatherFields & { provenance?: FieldProvenance | null }) | null,
  official: WeatherFields | null,
  archive: WeatherFields | null,
): ObservationMerge {
  const out: WeatherFields = {
    temperatureF: existing?.temperatureF ?? null,
    windMph: existing?.windMph ?? null,
    precipitationIn: existing?.precipitationIn ?? null,
  };
  const prov: FieldProvenance = { ...emptyProvenance(), ...(existing?.provenance ?? {}) };
  const take = (field: keyof WeatherFields, value: number | null | undefined, source: string, onlyIfEmpty: boolean) => {
    if (value === null || value === undefined) return;
    if (onlyIfEmpty && out[field] !== null) return;
    out[field] = value;
    prov[field] = source;
  };
  if (official) {
    take("temperatureF", official.temperatureF, NFLVERSE, false);
    take("windMph", official.windMph, NFLVERSE, false);
    take("precipitationIn", official.precipitationIn, NFLVERSE, false);
  }
  if (archive) {
    take("temperatureF", archive.temperatureF, ARCHIVE, true);
    take("windMph", archive.windMph, ARCHIVE, true);
    take("precipitationIn", archive.precipitationIn, ARCHIVE, true);
  }
  const sources = [...new Set([prov.temperatureF, prov.windMph, prov.precipitationIn].filter((s): s is string => !!s))];
  return { ...out, provenance: prov, source: sources.length ? sources.join("+") : VENUE };
}

/** A pregame forecast may only be fetched before kickoff; after kickoff the last snapshot is preserved. */
export function shouldRefreshPregame(hoursOut: number): boolean {
  return Number.isFinite(hoursOut) && hoursOut > 0;
}

/**
 * How long a stored forecast stays usable for, by how close the game is. It is always longer than the
 * refresh cadence for that tier, so a forecast does not expire between normal refreshes.
 */
export function pregameStaleAfterHours(hoursOut: number): number {
  const cadence = hoursOut < 48 ? 1 : hoursOut < 7 * 24 ? 6 : hoursOut <= FORECAST_HORIZON_DAYS * 24 ? 24 : null;
  return cadence === null ? 3 : Math.max(3, cadence * 2);
}

/** True when every weather field is already known, so no archive fetch is worth making. */
export function observationComplete(fields: WeatherFields, indoor: boolean | null): boolean {
  if (indoor === true) return true;
  return fields.temperatureF !== null && fields.windMph !== null && fields.precipitationIn !== null;
}

export type HourlyFields = {
  temperatureF: number | null;
  windMph: number | null;
  windGustMph: number | null;
  precipitationProbability: number | null;
  precipitationIn: number | null;
  humidityPct: number | null;
};

/**
 * True when a provider hour carries at least one real value. An empty response or an all-null matching
 * hour is not a forecast: storing it would overwrite a valid snapshot with nothing and mark it fresh, so
 * callers treat it as unavailable and keep the last valid row.
 */
export function hourlyUsable(fields: HourlyFields | null | undefined): boolean {
  if (!fields) return false;
  return [fields.temperatureF, fields.windMph, fields.windGustMph, fields.precipitationProbability, fields.precipitationIn, fields.humidityPct]
    .some((v) => v !== null && v !== undefined);
}

/**
 * True only when a stored forecast was collected for the same stadium and kickoff the schedule now
 * resolves. A venue move, a changed or unknown kickoff, or an unresolved venue makes the stored forecast
 * stale by binding even when it is still inside its freshness window, so it is never shown as current.
 */
export function forecastMatchesBinding(
  forecast: { stadiumId: string | null; kickoffUtc: Date | null } | null | undefined,
  resolved: { stadiumId: string | null; kickoffUtc: Date | null },
  toleranceMs = 60_000,
): boolean {
  if (!forecast) return false;
  if (!resolved.stadiumId || !resolved.kickoffUtc) return false;
  if (forecast.stadiumId !== resolved.stadiumId) return false;
  if (!forecast.kickoffUtc) return false;
  return Math.abs(forecast.kickoffUtc.getTime() - resolved.kickoffUtc.getTime()) <= toleranceMs;
}

/** Fixed pregame lead (hours before kickoff) for a reconstructed historical snapshot: the day-1 model run. */
export const PREGAME_LEAD_HOURS = 24;

/**
 * Earliest date the Open-Meteo Previous Runs API covers with day-1 data (verified: the 2021 season onward;
 * its 2020 series is all null). Reconstructions are limited to games from this date so the backfill never
 * spins on dates the source cannot answer for.
 */
export const PREVIOUS_RUNS_SINCE = "2021-08-01";

/** The instant by which a pregame snapshot must have been issued: kickoff minus the lead time. */
export function pregameIssuanceCutoffUtc(kickoffUtc: Date, leadHours: number): Date {
  return new Date(kickoffUtc.getTime() - Math.round(leadHours * 3600 * 1000));
}

/**
 * True when a forecast's issuance plus its lead time is no later than kickoff. The leakage question is about
 * when the value was *issued*, not when it is valid: a kickoff-hour value taken from a run issued before the
 * game can hold no in-game information.
 */
export function pregameForecastIsPregame(issuedAtUtc: Date | null | undefined, leadHours: number, kickoffUtc: Date): boolean {
  if (!issuedAtUtc || !Number.isFinite(leadHours) || !Number.isFinite(issuedAtUtc.getTime())) return false;
  return issuedAtUtc.getTime() + Math.round(leadHours * 3600 * 1000) <= kickoffUtc.getTime();
}

/** Splits unbound completed games into a resolvable backlog and venues not in the reference at all. */
export function unboundBreakdown<T extends { games: number }>(venues: T[], isResolvable: (v: T) => boolean): { pendingResolvable: number; unresolvable: number; unbound: number } {
  let pendingResolvable = 0;
  let unresolvable = 0;
  for (const v of venues) (isResolvable(v) ? (pendingResolvable += v.games) : (unresolvable += v.games));
  return { pendingResolvable, unresolvable, unbound: pendingResolvable + unresolvable };
}

/** True when bound plus unbound completed games equals the completed-game total, so nothing is unaccounted for. */
export function coverageBalanced(c: { completedGames: number; bound: number; unbound: number }): boolean {
  return c.bound + c.unbound === c.completedGames;
}

/** Count, missing count and mean of a possibly-incomplete series. A real zero counts as a value. */
export function sampleSummary(values: readonly (number | null | undefined)[]): { count: number; missing: number; average: number | null } {
  const present = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return { count: present.length, missing: values.length - present.length, average: present.length ? present.reduce((a, b) => a + b, 0) / present.length : null };
}

/** An honest warning for a small or empty sample, or null when the sample is usable. */
export function smallSampleWarning(count: number, threshold = 10): string | null {
  if (count === 0) return "No matching values; no average is shown rather than a fabricated one.";
  if (count < threshold) return `Small sample: only ${count} matching value${count === 1 ? "" : "s"}; treat the average as indicative at best.`;
  return null;
}
