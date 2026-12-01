import type { HourlyPoint } from "./open-meteo";

/** Pure, dependency-free helpers for kickoff time, game windows, cadence and unit mapping. */

/** Forecasts are only meaningful close to kickoff; Open-Meteo's free tier reaches ~16 days out. */
export const FORECAST_HORIZON_DAYS = 16;
/** A game plus stoppages is about three and a half hours. */
export const GAME_WINDOW_HOURS = 3.5;

/** The UTC offset (minutes) of a zone at a given instant, so DST is handled exactly. */
export function tzOffsetMinutes(tz: string, date: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts = dtf.formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** Converts an Eastern wall-clock date + time (the schedule's own convention) to a UTC instant. */
export function easternToUtc(gameday: string, gametime: string | null | undefined): Date | null {
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(gameday);
  if (!md) return null;
  const tm = /^(\d{1,2}):(\d{2})/.exec(gametime ?? "");
  // A missing kickoff time is unknown; it is never fabricated as a default hour.
  if (!tm) return null;
  const hour = Number(tm[1]);
  const minute = Number(tm[2]);
  const naive = Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), hour, minute);
  let instant = naive;
  for (let i = 0; i < 2; i++) instant = naive - tzOffsetMinutes("America/New_York", new Date(instant)) * 60000;
  return new Date(instant);
}

export function gameWindow(kickoff: Date): { start: Date; end: Date } {
  return { start: kickoff, end: new Date(kickoff.getTime() + GAME_WINDOW_HOURS * 3600 * 1000) };
}

export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Freshness window (hours) for a stored forecast, by how close the game is to kickoff. */
export function cadenceHoursUntilKickoff(hoursOut: number): number | null {
  if (hoursOut < 48) return 1;
  if (hoursOut < 7 * 24) return 6;
  if (hoursOut <= FORECAST_HORIZON_DAYS * 24) return 24;
  return null;
}

/** Maps a picked hourly point to the stored forecast fields. Missing stays null, a real zero stays zero. */
export function hourlyToFields(hour: HourlyPoint | null) {
  return {
    temperatureF: hour?.temperatureF ?? null,
    windMph: hour?.windMph ?? null,
    windGustMph: hour?.windGustMph ?? null,
    precipitationProbability: hour?.precipitationProbability ?? null,
    precipitationIn: hour?.precipitationIn ?? null,
    humidityPct: hour?.humidityPct !== null && hour?.humidityPct !== undefined ? Math.round(hour.humidityPct) : null,
  };
}
