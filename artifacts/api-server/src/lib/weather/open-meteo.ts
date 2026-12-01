/**
 * Server-side Open-Meteo client: hourly forecasts and historical observations for a stadium.
 *
 * Everything here is server-only. The client is deliberately defensive: a request is cached, identical
 * in-flight requests are de-duplicated, calls are spaced out to respect the free tier, transient
 * failures are retried with backoff and every request is bounded by a timeout. When a call ultimately
 * fails it returns a structured failure instead of throwing, so callers can show an honest
 * "unavailable" state rather than a fabricated number.
 *
 * Units are requested explicitly as Fahrenheit, miles per hour and inches so they line up with the
 * nflverse weather fields already stored in nfl_game_context. Time is requested as UTC unix seconds so
 * kickoff-hour selection is unaffected by local daylight-saving changes.
 */

export const OPEN_METEO_ATTRIBUTION = "Weather data by Open-Meteo.com (CC BY 4.0)";
export const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const OPEN_METEO_ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
/**
 * Previous Runs API: the forecast a chosen earlier model run made for a given valid time. The
 * `*_previous_dayN` variables are the day-N-ago run's value for that same hour, which is exactly what a
 * fixed pregame lead time means. Unlike an archived forecast, this distinguishes when a value was issued
 * from when it is valid, so a kickoff-hour value taken from the day-1 run cannot contain in-game data.
 */
export const OPEN_METEO_PREVIOUS_RUNS_URL = "https://previous-runs-api.open-meteo.com/v1/forecast";

/** Base hourly variables; each is suffixed `_previous_dayN` for a Previous Runs request. */
export const HOURLY_VARS = ["temperature_2m", "relative_humidity_2m", "precipitation", "precipitation_probability", "wind_speed_10m", "wind_gusts_10m"];
/** The variable names carrying the day-`days`-ago model run, for a fixed pregame lead of `days` days. */
export function previousRunVars(days: number): string[] {
  return HOURLY_VARS.map((v) => `${v}_previous_day${days}`);
}

export type HourlyPoint = {
  hourUtcSec: number;
  temperatureF: number | null;
  windMph: number | null;
  windGustMph: number | null;
  precipitationProbability: number | null;
  precipitationIn: number | null;
  humidityPct: number | null;
};

export type OpenMeteoSuccess = {
  ok: true;
  hours: HourlyPoint[];
  timezone: string;
  utcOffsetSeconds: number | null;
  url: string;
};

export type OpenMeteoFailure = { ok: false; reason: string; url: string };
export type OpenMeteoResult = OpenMeteoSuccess | OpenMeteoFailure;

type FetchResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<FetchResponse>;

export type OpenMeteoOptions = {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  /** Minimum spacing between outbound requests, in milliseconds. */
  minIntervalMs?: number;
  forecastCacheTtlMs?: number;
  archiveCacheTtlMs?: number;
  /** Previous model runs are immutable once past, so they are cached far longer than live forecasts. */
  previousRunsCacheTtlMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: { warn: (o: unknown, m?: string) => void };
};

const FORECAST_VARS = ["temperature_2m", "relative_humidity_2m", "precipitation", "precipitation_probability", "wind_speed_10m", "wind_gusts_10m"];
// Historical archive has no forecast probability field.
const ARCHIVE_VARS = ["temperature_2m", "relative_humidity_2m", "precipitation", "wind_speed_10m", "wind_gusts_10m"];

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Extracts the requested hourly series from an Open-Meteo payload without assuming array lengths. `suffix` selects a Previous Runs variable set, e.g. `_previous_day1`. */
export function parseHourly(payload: unknown, suffix = ""): { timezone: string; utcOffsetSeconds: number | null; hours: HourlyPoint[] } | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const hourly = p.hourly;
  if (!hourly || typeof hourly !== "object") return null;
  const h = hourly as Record<string, unknown>;
  const times = Array.isArray(h.time) ? h.time : null;
  if (!times) return null;
  const at = (key: string, i: number): number | null => (Array.isArray(h[`${key}${suffix}`]) ? num((h[`${key}${suffix}`] as unknown[])[i]) : null);
  const hours: HourlyPoint[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const sec = typeof t === "number" ? t : typeof t === "string" ? Math.floor(new Date(`${t}Z`).getTime() / 1000) : NaN;
    if (!Number.isFinite(sec)) continue;
    hours.push({
      hourUtcSec: sec,
      temperatureF: at("temperature_2m", i),
      windMph: at("wind_speed_10m", i),
      windGustMph: at("wind_gusts_10m", i),
      precipitationProbability: at("precipitation_probability", i),
      precipitationIn: at("precipitation", i),
      humidityPct: at("relative_humidity_2m", i),
    });
  }
  hours.sort((a, b) => a.hourUtcSec - b.hourUtcSec);
  return { timezone: typeof p.timezone === "string" ? p.timezone : "UTC", utcOffsetSeconds: num(p.utc_offset_seconds), hours };
}

/** Builds a fully-specified Open-Meteo request URL (units fixed, times in UTC unix seconds). */
export function buildUrl(base: string, opts: { latitude: number; longitude: number; startDate: string; endDate: string; kind: "forecast" | "archive" | "previous-runs"; vars?: string[] }): string {
  const vars = opts.vars ?? (opts.kind === "archive" ? ARCHIVE_VARS : FORECAST_VARS);
  const params = new URLSearchParams({
    latitude: opts.latitude.toFixed(4),
    longitude: opts.longitude.toFixed(4),
    hourly: vars.join(","),
    timezone: "UTC",
    timeformat: "unixtime",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    precipitation_unit: "inch",
    start_date: opts.startDate,
    end_date: opts.endDate,
  });
  return `${base}?${params.toString()}`;
}

/** Chooses the hourly point whose hour contains the target instant (the game window start). */
export function pickHour(hours: HourlyPoint[], targetUtcSec: number): HourlyPoint | null {
  if (!hours.length) return null;
  let best: HourlyPoint | null = null;
  let bestDelta = Infinity;
  for (const h of hours) {
    const delta = Math.abs(h.hourUtcSec - targetUtcSec);
    if (delta < bestDelta) { bestDelta = delta; best = h; }
  }
  // Only accept a point within three hours of the target so a distant day is never silently used.
  return best && bestDelta <= 3 * 3600 ? best : null;
}

export class OpenMeteoClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly minIntervalMs: number;
  private readonly forecastTtl: number;
  private readonly archiveTtl: number;
  private readonly previousRunsTtl: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger?: { warn: (o: unknown, m?: string) => void };
  private readonly cache = new Map<string, { expires: number; value: OpenMeteoResult }>();
  private readonly inflight = new Map<string, Promise<OpenMeteoResult>>();
  private lastRequestAt = 0;

  constructor(opts: OpenMeteoOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.maxRetries = opts.maxRetries ?? 2;
    this.minIntervalMs = opts.minIntervalMs ?? 250;
    this.forecastTtl = opts.forecastCacheTtlMs ?? 30 * 60 * 1000;
    this.archiveTtl = opts.archiveCacheTtlMs ?? 24 * 60 * 60 * 1000;
    this.previousRunsTtl = opts.previousRunsCacheTtlMs ?? 7 * 24 * 60 * 60 * 1000;
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.logger = opts.logger;
  }

  /** Hourly forecast. `startDate`/`endDate` are inclusive YYYY-MM-DD in UTC. */
  forecast(o: { latitude: number; longitude: number; startDate: string; endDate: string }): Promise<OpenMeteoResult> {
    return this.request(buildUrl(OPEN_METEO_FORECAST_URL, { ...o, kind: "forecast" }), this.forecastTtl);
  }

  /** Historical hourly observations from the archive endpoint. */
  archive(o: { latitude: number; longitude: number; startDate: string; endDate: string }): Promise<OpenMeteoResult> {
    return this.request(buildUrl(OPEN_METEO_ARCHIVE_URL, { ...o, kind: "archive" }), this.archiveTtl);
  }

  /** The forecast a chosen earlier model run made for a valid time (Previous Runs API); immutable, cached for a week. */
  previousRuns(o: { latitude: number; longitude: number; startDate: string; endDate: string; leadDays: number }): Promise<OpenMeteoResult> {
    const suffix = `_previous_day${o.leadDays}`;
    return this.request(buildUrl(OPEN_METEO_PREVIOUS_RUNS_URL, { ...o, kind: "previous-runs", vars: previousRunVars(o.leadDays) }), this.previousRunsTtl, suffix);
  }

  private async request(url: string, ttl: number, suffix = ""): Promise<OpenMeteoResult> {
    const cached = this.cache.get(url);
    if (cached && cached.expires > this.now()) return cached.value;
    const existing = this.inflight.get(url);
    if (existing) return existing;
    const run = this.execute(url, ttl, suffix).finally(() => this.inflight.delete(url));
    this.inflight.set(url, run);
    return run;
  }

  private async execute(url: string, ttl: number, suffix = ""): Promise<OpenMeteoResult> {
    let lastReason = "request failed";
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const gap = this.minIntervalMs - (this.now() - this.lastRequestAt);
      if (gap > 0) await this.sleep(gap);
      this.lastRequestAt = this.now();
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
      try {
        const res = await this.fetchImpl(url, controller ? { signal: controller.signal } : undefined);
        if (!res.ok) {
          lastReason = `HTTP ${res.status}`;
          const retryable = res.status === 429 || res.status >= 500;
          if (!retryable) break;
        } else {
          const parsed = parseHourly(await res.json(), suffix);
          if (!parsed) { lastReason = "unexpected response shape"; break; }
          // Successful responses are cached; failures are not, so a later tick can retry.
          this.cache.set(url, { expires: this.now() + ttl, value: { ok: true, ...parsed, url } });
          return { ok: true, ...parsed, url };
        }
      } catch (err) {
        lastReason = err instanceof Error && err.name === "AbortError" ? `timeout after ${this.timeoutMs}ms` : err instanceof Error ? err.message : String(err);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (attempt < this.maxRetries) await this.sleep(300 * 2 ** attempt);
    }
    this.logger?.warn({ url, reason: lastReason }, "open-meteo request failed");
    return { ok: false, reason: lastReason, url };
  }
}

/** Shared singleton for the API server. Network access is lazy: constructed, never called, until used. */
export const openMeteo = new OpenMeteoClient();
