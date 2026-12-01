import test from "node:test";
import assert from "node:assert/strict";
import { resolveStadium, roofDescription, normalizeStadiumName, stadiumByTeam, stadiumById, STADIUMS } from "./stadiums";
import { parseHourly, buildUrl, pickHour, OpenMeteoClient, OPEN_METEO_FORECAST_URL, OPEN_METEO_ARCHIVE_URL, OPEN_METEO_PREVIOUS_RUNS_URL, OPEN_METEO_ATTRIBUTION, previousRunVars } from "./open-meteo";
import { easternToUtc, gameWindow, isoDate, cadenceHoursUntilKickoff, hourlyToFields, GAME_WINDOW_HOURS, FORECAST_HORIZON_DAYS } from "./time";
import { mergeObservation, shouldRefreshPregame, pregameStaleAfterHours, observationComplete, hourlyUsable, forecastMatchesBinding, pregameForecastIsPregame, pregameIssuanceCutoffUtc, unboundBreakdown, coverageBalanced, PREGAME_LEAD_HOURS, PREVIOUS_RUNS_SINCE, sampleSummary, smallSampleWarning, NFLVERSE, ARCHIVE } from "./policy";

// ---------------------------------------------------------------------------
// Stadium reference data and resolution
// ---------------------------------------------------------------------------

test("a schedule stadium string resolves to the real venue, including aliases", () => {
  assert.equal(resolveStadium({ stadium: "Lambeau Field", homeTeam: "GB" }).stadium?.id, "lambeau-field");
  assert.equal(resolveStadium({ stadium: "Heinz Field", homeTeam: "PIT" }).stadium?.id, "acrisure-stadium");
  assert.equal(resolveStadium({ stadium: "Estadio Azteca", homeTeam: "KC" }).stadium?.id, "estadio-azteca");
  assert.equal(resolveStadium({ stadium: "Wembley Stadium", homeTeam: "JAX" }).resolvedFrom, "stadium-name");
});

test("an unrecognised explicit venue is left unresolved; only a missing venue falls back to the home team", () => {
  const explicit = resolveStadium({ stadium: "Some New Arena", homeTeam: "SEA" });
  assert.equal(explicit.stadium, null);
  assert.equal(explicit.resolvedFrom, "unknown");
  const fallback = resolveStadium({ stadium: null, homeTeam: "SEA" });
  assert.equal(fallback.stadium?.id, "lumen-field");
  assert.equal(fallback.resolvedFrom, "home-team");
  assert.equal(resolveStadium({ stadium: "  ", homeTeam: "GB" }).stadium?.id, "lambeau-field");
  assert.equal(resolveStadium({ stadium: null, homeTeam: "XXX" }).stadium, null);
  assert.equal(resolveStadium({ stadium: null, homeTeam: "XXX" }).resolvedFrom, "unknown");
});

test("international and renamed venues from the real schedule resolve", () => {
  assert.equal(resolveStadium({ stadium: "Deutsche Bank Park", homeTeam: "NYG" }).stadium?.id, "deutsche-bank-park");
  assert.equal(resolveStadium({ stadium: "Huntington Bank Field", homeTeam: "CLE" }).stadium?.id, "cleveland-browns-stadium");
  assert.equal(resolveStadium({ stadium: "Bernabeu", homeTeam: "MIA" }).stadium?.id, "santiago-bernabeu");
  assert.equal(resolveStadium({ stadium: "TIAA Bank Stadium", homeTeam: "JAX" }).stadium?.id, "everbank-stadium");
  assert.equal(resolveStadium({ stadium: "Estadio Banorte", homeTeam: "SF" }).stadium?.id, "estadio-azteca");
});

test("shared venues serve both home teams and indoor roofs are flagged", () => {
  assert.equal(stadiumByTeam("NYG")?.id, "metlife-stadium");
  assert.equal(stadiumByTeam("NYJ")?.id, "metlife-stadium");
  assert.equal(stadiumById("sofi-stadium")?.roof, "indoor");
  assert.equal(stadiumById("att-stadium")?.roof, "retractable");
});

test("every venue has a valid coordinate and timezone, and coords are in range", () => {
  for (const s of STADIUMS) {
    assert.match(s.timezone, /^[A-Za-z]+(?:\/[A-Za-z_]+)+$/);
    assert.ok(s.latitude >= -90 && s.latitude <= 90, `${s.id} latitude`);
    assert.ok(s.longitude >= -180 && s.longitude <= 180, `${s.id} longitude`);
    assert.ok(["outdoor", "indoor", "retractable"].includes(s.roof), `${s.id} roof`);
  }
  const ids = new Set(STADIUMS.map((s) => s.id));
  assert.equal(ids.size, STADIUMS.length, "stadium ids must be unique");
});

test("normalisation ignores case and punctuation and roof wording is honest", () => {
  assert.equal(normalizeStadiumName("M&T Bank Stadium"), normalizeStadiumName("m t bank stadium"));
  assert.match(roofDescription("indoor"), /Indoors/);
  assert.match(roofDescription("retractable"), /depend/);
  assert.match(roofDescription("unknown"), /may or may not/);
});

// ---------------------------------------------------------------------------
// Open-Meteo parsing, URL building and hour selection
// ---------------------------------------------------------------------------

test("hourly payload parsing keeps order and preserves real zeroes and missing values", () => {
  const parsed = parseHourly({
    timezone: "UTC", utc_offset_seconds: 0,
    hourly: {
      time: [1700000000, 1699996400],
      temperature_2m: [40.1, null], wind_speed_10m: [0, 12], wind_gusts_10m: [5, 20],
      precipitation_probability: [0, null], precipitation: [0, 0.2], relative_humidity_2m: [80, 55],
    },
  });
  assert.ok(parsed);
  assert.equal(parsed!.hours[0].hourUtcSec, 1699996400, "hours are sorted ascending");
  assert.equal(parsed!.hours[0].temperatureF, null, "a missing value stays null, not zero");
  assert.equal(parsed!.hours[1].windMph, 0, "a real zero is kept as zero");
  assert.equal(parseHourly({ hourly: {} }), null);
  assert.equal(parseHourly(null), null);
});

test("URLs pin fahrenheit, mph, inches and UTC unix time", () => {
  const url = buildUrl(OPEN_METEO_FORECAST_URL, { latitude: 44.5, longitude: -88.06, startDate: "2026-11-29", endDate: "2026-11-29", kind: "forecast" });
  assert.match(url, /temperature_unit=fahrenheit/);
  assert.match(url, /wind_speed_unit=mph/);
  assert.match(url, /timezone=UTC/);
  assert.match(url, /timeformat=unixtime/);
  assert.match(url, /precipitation_probability/);
  const archive = buildUrl(OPEN_METEO_ARCHIVE_URL, { latitude: 1, longitude: 2, startDate: "2024-01-01", endDate: "2024-01-01", kind: "archive" });
  assert.doesNotMatch(archive, /precipitation_probability/, "the archive has no probability field");
});

test("pickHour chooses the nearest hour but refuses a distant one", () => {
  const hours = [
    { hourUtcSec: 1000, temperatureF: 1, windMph: null, windGustMph: null, precipitationProbability: null, precipitationIn: null, humidityPct: null },
    { hourUtcSec: 4600, temperatureF: 2, windMph: null, windGustMph: null, precipitationProbability: null, precipitationIn: null, humidityPct: null },
  ];
  assert.equal(pickHour(hours, 1200)?.temperatureF, 1);
  assert.equal(pickHour(hours, 4600)?.temperatureF, 2);
  assert.equal(pickHour(hours, 100000), null, "a point more than three hours away is rejected");
  assert.equal(pickHour([], 1), null);
});

test("client caches, de-duplicates in-flight calls and retries transient failures", async () => {
  let calls = 0;
  const okBody = { timezone: "UTC", utc_offset_seconds: 0, hourly: { time: [1000], temperature_2m: [50], wind_speed_10m: [3], wind_gusts_10m: [6], precipitation_probability: [10], precipitation: [0], relative_humidity_2m: [70] } };
  const fetchImpl = async (url: string) => {
    calls++;
    if (calls === 1) throw new Error("network");
    if (calls === 2) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => okBody };
  };
  const client = new OpenMeteoClient({ fetchImpl, maxRetries: 3, minIntervalMs: 0, sleep: async () => {}, now: () => 0 });
  const first = await client.forecast({ latitude: 1, longitude: 2, startDate: "2026-01-01", endDate: "2026-01-01" });
  assert.equal(first.ok, true);
  assert.equal(calls, 3, "two failures then a success");
  const again = await client.forecast({ latitude: 1, longitude: 2, startDate: "2026-01-01", endDate: "2026-01-01" });
  assert.equal(again.ok, true);
  assert.equal(calls, 3, "the second identical call is served from cache");
});

test("client returns a structured failure and never throws when the service is down", async () => {
  const client = new OpenMeteoClient({ fetchImpl: async () => { throw new Error("boom"); }, maxRetries: 1, minIntervalMs: 0, sleep: async () => {}, now: () => 0 });
  const res = await client.forecast({ latitude: 1, longitude: 2, startDate: "2026-01-01", endDate: "2026-01-01" });
  assert.equal(res.ok, false);
  assert.match((res as { reason: string }).reason, /boom/);
});

test("an unexpected payload shape is a failure, not an empty success", async () => {
  const client = new OpenMeteoClient({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) }), maxRetries: 0, minIntervalMs: 0, sleep: async () => {}, now: () => 0 });
  const res = await client.forecast({ latitude: 1, longitude: 2, startDate: "2026-01-01", endDate: "2026-01-01" });
  assert.equal(res.ok, false);
});

// ---------------------------------------------------------------------------
// Kickoff time, window and cadence
// ---------------------------------------------------------------------------

test("Eastern kickoff converts to UTC with the correct summer and winter offsets", () => {
  // 2026-11-29 is EST (UTC-5): 13:00 ET => 18:00 UTC.
  assert.equal(easternToUtc("2026-11-29", "13:00")?.toISOString(), "2026-11-29T18:00:00.000Z");
  // 2026-09-20 is EDT (UTC-4): 13:00 ET => 17:00 UTC.
  assert.equal(easternToUtc("2026-09-20", "13:00")?.toISOString(), "2026-09-20T17:00:00.000Z");
  assert.equal(easternToUtc("bad", "13:00"), null);
  assert.equal(easternToUtc("2026-11-29", null), null, "a missing kickoff time is unknown, never fabricated");
});

test("the game window runs from kickoff to three and a half hours later", () => {
  const kickoff = new Date("2026-11-29T18:00:00.000Z");
  const win = gameWindow(kickoff);
  assert.equal(win.start.getTime(), kickoff.getTime());
  assert.equal((win.end.getTime() - win.start.getTime()) / 3600000, GAME_WINDOW_HOURS);
  assert.equal(isoDate(kickoff), "2026-11-29");
});

test("refresh cadence is tighter the closer the game is, and stops beyond the horizon", () => {
  assert.equal(cadenceHoursUntilKickoff(6), 1);
  assert.equal(cadenceHoursUntilKickoff(72), 6);
  assert.equal(cadenceHoursUntilKickoff(24 * 10), 24);
  assert.equal(cadenceHoursUntilKickoff(FORECAST_HORIZON_DAYS * 24 + 1), null);
  assert.equal(cadenceHoursUntilKickoff(FORECAST_HORIZON_DAYS * 24), 24);
});

test("hourly mapping keeps zeroes and nulls distinct and rounds humidity", () => {
  assert.deepEqual(hourlyToFields(null), { temperatureF: null, windMph: null, windGustMph: null, precipitationProbability: null, precipitationIn: null, humidityPct: null });
  const f = hourlyToFields({ hourUtcSec: 1, temperatureF: 0, windMph: 0, windGustMph: null, precipitationProbability: 0, precipitationIn: 0, humidityPct: 71.6 });
  assert.equal(f.temperatureF, 0);
  assert.equal(f.windGustMph, null);
  assert.equal(f.humidityPct, 72);
});

test("the attribution string is present for display", () => {
  assert.match(OPEN_METEO_ATTRIBUTION, /Open-Meteo/);
});

test("repeated observation imports preserve earlier archive fills and record provenance", () => {
  const first = mergeObservation(null, { temperatureF: 30, windMph: 12, precipitationIn: null }, null);
  assert.equal(first.temperatureF, 30);
  assert.equal(first.provenance.temperatureF, NFLVERSE);
  assert.equal(first.precipitationIn, null);

  const backfilled = mergeObservation(first, null, { temperatureF: 99, windMph: 99, precipitationIn: 0.2 });
  assert.equal(backfilled.temperatureF, 30, "official temperature is never overwritten by the archive");
  assert.equal(backfilled.provenance.temperatureF, NFLVERSE);
  assert.equal(backfilled.precipitationIn, 0.2, "only the missing field is filled");
  assert.equal(backfilled.provenance.precipitationIn, ARCHIVE);

  const again = mergeObservation(backfilled, { temperatureF: 30, windMph: 12, precipitationIn: null }, null);
  assert.equal(again.precipitationIn, 0.2, "precipitation survives a repeated nflverse import");
  assert.equal(again.provenance.precipitationIn, ARCHIVE);
});

test("a real zero is a value, not a missing one", () => {
  const merged = mergeObservation(null, { temperatureF: 32, windMph: 0, precipitationIn: null }, null);
  assert.equal(merged.windMph, 0);
  assert.equal(merged.provenance.windMph, NFLVERSE);
  const filled = mergeObservation(merged, null, { temperatureF: null, windMph: 9, precipitationIn: null });
  assert.equal(filled.windMph, 0, "zero is kept and the archive cannot overwrite it");
});

test("pregame refreshes stop at kickoff and stale windows outlast the cadence", () => {
  assert.equal(shouldRefreshPregame(5), true);
  assert.equal(shouldRefreshPregame(0), false);
  assert.equal(shouldRefreshPregame(-3), false);
  assert.ok(pregameStaleAfterHours(6) > 1);
  assert.ok(pregameStaleAfterHours(72) > 6);
  assert.ok(pregameStaleAfterHours(24 * 10) > 24);
});

test("an observation is complete only when every field is known or the venue is indoors", () => {
  assert.equal(observationComplete({ temperatureF: 1, windMph: 2, precipitationIn: 0 }, false), true);
  assert.equal(observationComplete({ temperatureF: 1, windMph: null, precipitationIn: 0 }, false), false);
  assert.equal(observationComplete({ temperatureF: null, windMph: null, precipitationIn: null }, true), true);
});

// ---------------------------------------------------------------------------
// Forecast validity: unusable responses and binding changes
// ---------------------------------------------------------------------------

const EMPTY_FIELDS = { temperatureF: null, windMph: null, windGustMph: null, precipitationProbability: null, precipitationIn: null, humidityPct: null };

test("an empty or all-null provider hour is not a usable forecast", () => {
  assert.equal(hourlyUsable(null), false);
  assert.equal(hourlyUsable(undefined), false);
  assert.equal(hourlyUsable(EMPTY_FIELDS), false, "all-null must not overwrite a valid snapshot");
  assert.equal(hourlyUsable({ ...EMPTY_FIELDS, temperatureF: 40 }), true);
  assert.equal(hourlyUsable({ ...EMPTY_FIELDS, windMph: 0 }), true, "a real zero is still a value");
  assert.equal(hourlyUsable({ ...EMPTY_FIELDS, precipitationProbability: 0 }), true);
});

test("a stored forecast counts as current only when it matches the resolved stadium and kickoff", () => {
  const at18 = () => new Date("2026-11-29T18:00:00.000Z");
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: at18() }, { stadiumId: "lambeau-field", kickoffUtc: at18() }), true);
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: at18() }, { stadiumId: "metlife-stadium", kickoffUtc: at18() }), false, "a venue change invalidates the stored forecast");
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: at18() }, { stadiumId: "lambeau-field", kickoffUtc: new Date("2026-11-29T21:00:00.000Z") }), false, "a kickoff change invalidates it");
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: at18() }, { stadiumId: "lambeau-field", kickoffUtc: new Date("2026-11-29T18:00:30.000Z") }), true, "a sub-minute jitter is tolerated");
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: null }, { stadiumId: "lambeau-field", kickoffUtc: at18() }), false, "a forecast with no kickoff is never current");
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: at18() }, { stadiumId: null, kickoffUtc: at18() }), false, "an unresolved venue cannot confirm a forecast");
  assert.equal(forecastMatchesBinding({ stadiumId: "lambeau-field", kickoffUtc: at18() }, { stadiumId: "lambeau-field", kickoffUtc: null }), false, "an unknown kickoff cannot confirm a forecast");
  assert.equal(forecastMatchesBinding(null, { stadiumId: "lambeau-field", kickoffUtc: at18() }), false);
});

test("the previous-runs client requests the day-N variable set and caches the immutable run", async () => {
  const urls: string[] = [];
  const body = { timezone: "UTC", utc_offset_seconds: 0, hourly: { time: [1000], temperature_2m_previous_day1: [50], wind_speed_10m_previous_day1: [3], wind_gusts_10m_previous_day1: [6], precipitation_probability_previous_day1: [10], precipitation_previous_day1: [0], relative_humidity_2m_previous_day1: [70] } };
  const client = new OpenMeteoClient({ fetchImpl: async (url: string) => { urls.push(url); return { ok: true, status: 200, json: async () => body }; }, maxRetries: 0, minIntervalMs: 0, sleep: async () => {}, now: () => 0 });
  const o = { latitude: 44.5, longitude: -88.06, startDate: "2025-12-21", endDate: "2025-12-21", leadDays: 1 };
  const res = await client.previousRuns(o);
  if (!res.ok) throw new Error("previous-runs request failed: " + res.reason);
  assert.match(urls[0]!, /previous-runs-api\.open-meteo\.com/, "the previous-runs API is a distinct endpoint");
  assert.match(urls[0]!, /temperature_2m_previous_day1/);
  assert.equal(res.hours[0]!.temperatureF, 50, "the day-1 suffixed series is parsed");
  await client.previousRuns(o);
  assert.equal(urls.length, 1, "an immutable previous run is served from cache");
});

test("hourly parsing can read a suffixed previous-run variable set", () => {
  const parsed = parseHourly({ timezone: "UTC", utc_offset_seconds: 0, hourly: { time: [1000], temperature_2m_previous_day1: [42], wind_speed_10m_previous_day1: [5] } }, "_previous_day1");
  assert.ok(parsed);
  assert.equal(parsed!.hours[0]!.temperatureF, 42);
  assert.equal(parsed!.hours[0]!.windMph, 5);
  assert.equal(parsed!.hours[0]!.precipitationIn, null, "a variable absent from the payload is null, not zero");
});

test("previous-run variable names carry the day suffix", () => {
  assert.deepEqual(previousRunVars(1).slice(0, 2), ["temperature_2m_previous_day1", "relative_humidity_2m_previous_day1"]);
  assert.ok(previousRunVars(2).includes("wind_speed_10m_previous_day2"));
  assert.equal(buildUrl(OPEN_METEO_PREVIOUS_RUNS_URL, { latitude: 1, longitude: 2, startDate: "2025-12-21", endDate: "2025-12-21", kind: "previous-runs", vars: previousRunVars(1) }).includes("temperature_2m_previous_day1"), true);
  assert.match(PREVIOUS_RUNS_SINCE, /^\d{4}-\d{2}-\d{2}$/, "the verified coverage start is an ISO date");
});

// ---------------------------------------------------------------------------
// Historical pregame reconstruction: issuance time vs valid time
// ---------------------------------------------------------------------------

test("a pregame snapshot is only pregame when its run was issued before kickoff", () => {
  const kickoff = new Date("2026-11-29T18:00:00.000Z");
  const issued = pregameIssuanceCutoffUtc(kickoff, PREGAME_LEAD_HOURS);
  assert.equal(issued.toISOString(), "2026-11-28T18:00:00.000Z", "the day-1 run is issued 24 hours before kickoff");
  assert.equal(pregameForecastIsPregame(issued, PREGAME_LEAD_HOURS, kickoff), true);
  // An issuance at or after kickoff can hold in-game information and is rejected, even though its valid time may be kickoff.
  assert.equal(pregameForecastIsPregame(kickoff, PREGAME_LEAD_HOURS, kickoff), false);
  assert.equal(pregameForecastIsPregame(new Date("2026-11-30T00:00:00.000Z"), PREGAME_LEAD_HOURS, kickoff), false);
  assert.equal(pregameForecastIsPregame(null, PREGAME_LEAD_HOURS, kickoff), false);
  assert.equal(pregameForecastIsPregame(new Date("2026-11-28T00:00:00.000Z"), Number.NaN, kickoff), false);
});

// ---------------------------------------------------------------------------
// Coverage accounting invariants
// ---------------------------------------------------------------------------

test("unbound completed games split into a resolvable backlog and unresolvable venues that sum to the total", () => {
  const venues = [{ games: 5, resolvable: true }, { games: 3, resolvable: false }, { games: 2, resolvable: true }];
  assert.deepEqual(unboundBreakdown(venues, (v) => v.resolvable), { pendingResolvable: 7, unresolvable: 3, unbound: 10 });
  assert.equal(coverageBalanced({ completedGames: 100, bound: 90, unbound: 10 }), true);
  assert.equal(coverageBalanced({ completedGames: 100, bound: 90, unbound: 9 }), false, "a gap between bound and completed is not balanced");
});

// ---------------------------------------------------------------------------
// Research reporting: honest averages, missingness and small samples
// ---------------------------------------------------------------------------

test("sample summary counts values and missing entries and never treats missing as zero", () => {
  assert.deepEqual(sampleSummary([10, null, 20, undefined]), { count: 2, missing: 2, average: 15 });
  assert.deepEqual(sampleSummary([0, 0]), { count: 2, missing: 0, average: 0 });
  assert.deepEqual(sampleSummary([]), { count: 0, missing: 0, average: null });
  assert.deepEqual(sampleSummary([null, null]), { count: 0, missing: 2, average: null });
});

test("a small or empty sample is warned about, a large one is not", () => {
  assert.match(smallSampleWarning(0)!, /No matching values/);
  assert.match(smallSampleWarning(3)!, /Small sample/);
  assert.equal(smallSampleWarning(10), null);
  assert.equal(smallSampleWarning(50), null);
});
