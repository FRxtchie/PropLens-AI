import { AnalyzeResearchBody, AnalyzeResearchResponse } from "@workspace/api-zod";
import type { z } from "zod/v4";
import type { StatDef } from "./nfl/catalog";
import type { ResearchGame } from "./nfl/data";
import type { FactCoverage, GameFacts } from "./nfl/context-facts";
import { sampleSummary, smallSampleWarning } from "./weather/policy";
import type { MarketBlock } from "./sportsbook/player-history";

export type Settings = z.infer<typeof AnalyzeResearchBody>;
export type Analysis = z.infer<typeof AnalyzeResearchResponse>;
type Filters = NonNullable<Settings["filters"]>;
type Player = Analysis["player"];

const FILTER_NAMES: Record<string, string> = {
  season: "season", seasons: "seasons", seasonType: "season type", lastN: "last N games", venue: "venue", opponent: "opponent",
  startDate: "start date", endDate: "end date", minRest: "minimum rest", divisionOnly: "division games", previousResult: "previous result",
  spreadRole: "favourite or underdog", minTeamSpread: "minimum team spread", maxTeamSpread: "maximum team spread", indoor: "indoor or outdoor",
  minTemp: "minimum temperature", maxTemp: "maximum temperature", maxWind: "maximum wind", injuryStatus: "injury designation",
  depthPosition: "depth-chart position", minSnapPct: "minimum snap share", oppDefenseTier: "opponent defensive strength",
};

const CONTEXT_GROUPS: { label: string; keys: (keyof Filters)[] }[] = [
  { label: "favourite/underdog or spread", keys: ["spreadRole", "minTeamSpread", "maxTeamSpread"] },
  { label: "indoor/outdoor", keys: ["indoor"] },
  { label: "temperature", keys: ["minTemp", "maxTemp"] },
  { label: "wind", keys: ["maxWind"] },
  { label: "injury designation", keys: ["injuryStatus"] },
  { label: "depth-chart position", keys: ["depthPosition"] },
  { label: "snap share", keys: ["minSnapPct"] },
  { label: "opponent defensive strength", keys: ["oppDefenseTier"] },
];

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const isSet = (v: unknown) => v !== undefined && v !== "" && v !== "all" && v !== false;
const isActive = (key: string, v: unknown) => key === "indoor" && typeof v === "boolean" || isSet(v);

/** Input values must be in chronological order. Pushes stay in the sample size and the hit-rate denominator. */
export function summarize(values: number[], line: number): Analysis["summary"] {
  const sorted = [...values].sort((a, b) => a - b);
  const n = values.length;
  const over = values.filter((v) => v > line).length;
  return {
    average: mean(values), median: n ? (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2 : null,
    last5: mean(values.slice(-5)), last10: mean(values.slice(-10)),
    highest: n ? Math.max(...values) : null, lowest: n ? Math.min(...values) : null,
    over, under: values.filter((v) => v < line).length, pushes: values.filter((v) => v === line).length,
    hitRate: n ? (over / n) * 100 : null, sampleSize: n,
  };
}

function hasContextValue(key: string, fact?: GameFacts): boolean {
  if (!fact) return false;
  switch (key) {
    case "spreadRole": return fact.teamSpreadRole !== null;
    case "minTeamSpread": case "maxTeamSpread": return fact.teamSpread !== null;
    case "indoor": return fact.indoor !== null;
    case "minTemp": case "maxTemp": return fact.temp !== null;
    case "maxWind": return fact.wind !== null;
    case "injuryStatus": return fact.injuryStatus !== null;
    case "depthPosition": return fact.depthPosition !== null;
    case "minSnapPct": return fact.snapOffensePct !== null;
    case "oppDefenseTier": return fact.oppDefenseTier !== null;
    default: return true;
  }
}

function matchesContext(g: ResearchGame, f: Filters, facts?: Map<string, GameFacts>): boolean {
  const fact = facts?.get(g.id);
  if (f.spreadRole && f.spreadRole !== "all" && (!fact || fact.teamSpreadRole !== f.spreadRole)) return false;
  if (f.minTeamSpread != null || f.maxTeamSpread != null) {
    if (!fact || fact.teamSpread === null) return false;
    if (f.minTeamSpread != null && fact.teamSpread < f.minTeamSpread) return false;
    if (f.maxTeamSpread != null && fact.teamSpread > f.maxTeamSpread) return false;
  }
  if (f.indoor != null && (!fact || fact.indoor !== f.indoor)) return false;
  if (f.minTemp != null || f.maxTemp != null) {
    if (!fact || fact.temp === null) return false;
    if (f.minTemp != null && fact.temp < f.minTemp) return false;
    if (f.maxTemp != null && fact.temp > f.maxTemp) return false;
  }
  if (f.maxWind != null && (!fact || fact.wind === null || fact.wind > f.maxWind)) return false;
  if (f.injuryStatus && f.injuryStatus !== "all") {
    const v = (fact?.injuryStatus ?? "").toLowerCase();
    if (v !== f.injuryStatus.toLowerCase()) return false;
  }
  if (f.depthPosition) {
    const v = (fact?.depthPosition ?? "").toUpperCase();
    if (v !== f.depthPosition.toUpperCase()) return false;
  }
  if (f.minSnapPct != null) {
    const p = fact?.snapOffensePct;
    if (p == null) return false;
    const pct = p <= 1 ? p * 100 : p;
    if (pct < f.minSnapPct) return false;
  }
  if (f.oppDefenseTier && (!fact || fact.oppDefenseTier !== f.oppDefenseTier)) return false;
  return true;
}

export function filterGames(games: ResearchGame[], filters: Filters = {}, facts?: Map<string, GameFacts>): ResearchGame[] {
  for (const key of ["indoor", "minTemp", "maxTemp", "maxWind"]) {
    if ((filters as Record<string, unknown>)[key] !== undefined) throw new RangeError("Weather and stadium filters are retired. Clear the saved filters and try again.");
  }
  const f = filters;
  const ordered = [...games].sort((a, b) => a.date.localeCompare(b.date));
  let filtered = ordered.filter((g) => {
    if (f.season && g.season !== f.season) return false;
    if (f.seasons && f.seasons.length && !f.seasons.includes(g.season)) return false;
    if (f.seasonType && g.seasonType !== f.seasonType) return false;
    if (f.venue === "home" && !g.home || f.venue === "away" && g.home) return false;
    if (f.opponent && f.opponent !== "all" && g.opponent !== f.opponent) return false;
    if (f.startDate && g.date < f.startDate || f.endDate && g.date > f.endDate) return false;
    if (f.minRest != null && (g.restDays === null || g.restDays < f.minRest)) return false;
    if (f.divisionOnly && g.division !== true) return false;
    if (f.previousResult && f.previousResult !== "all" && g.prevResult !== f.previousResult) return false;
    return matchesContext(g, f, facts);
  });
  // Last N is applied after the situational filters so "last 5 home games" means exactly that.
  if (f.lastN && f.lastN > 0) filtered = filtered.slice(-f.lastN);
  return filtered;
}

function valueOf(g: ResearchGame, stat: string): number | null {
  const v = g.stats[stat];
  return typeof v === "number" ? v : null;
}

const EMPTY_COVERAGE = (games: number): FactCoverage => ({
  games, withMarket: 0, withWeather: 0, withInjury: 0, withDepth: 0, withSnaps: 0, withOppDefense: 0, unresolvedSnapMappings: null,
  note: "Contextual facts are not loaded for this request.",
});

export function analyze(
  player: Player,
  def: StatDef,
  allGames: ResearchGame[],
  settings: Settings,
  source: string,
  context?: { facts?: Map<string, GameFacts>; coverage?: FactCoverage; market?: MarketBlock | null },
): Analysis {
  const filters = settings.filters ?? {};
  const facts = context?.facts;
  const split = (list: ResearchGame[]) => {
    const withValue = list.filter((g) => valueOf(g, def.key) !== null);
    return { withValue, missing: list.length - withValue.length };
  };
  const selected = split(filterGames(allGames, filters, facts));
  const games = selected.withValue.map((g) => ({
    id: g.id, date: g.date, season: g.season, seasonType: g.seasonType, week: g.week, opponent: g.opponent, home: g.home, result: g.result, value: valueOf(g, def.key)!,
  }));
  const summary = summarize(games.map((g) => g.value), settings.line);

  const active = Object.entries(filters).filter(([key, v]) => isActive(key, v) && !(key === "lastN" && v === 0));
  const variants: { label: string; filters: Filters }[] = [{ label: "All selected filters", filters }, { label: "No filters", filters: {} }];
  if (active.length > 1) {
    for (const [key, val] of active) {
      variants.push({ label: "Only " + (FILTER_NAMES[key] ?? key) + ": " + val, filters: { [key]: val } });
      const without = { ...filters };
      delete without[key as keyof Filters];
      variants.push({ label: "Without " + (FILTER_NAMES[key] ?? key), filters: without });
    }
  }
  const sensitivity = variants.map(({ label, filters: f }) => {
    const s = summarize(split(filterGames(allGames, f, facts)).withValue.map((g) => valueOf(g, def.key)!), settings.line);
    return { label, average: s.average, hitRate: s.hitRate, sampleSize: s.sampleSize };
  });

  const seasonScope = allGames.filter((g) => (!filters.season || g.season === filters.season) && (!filters.seasons?.length || filters.seasons.includes(g.season)) && (!filters.seasonType || g.seasonType === filters.seasonType));
  const season = summarize(split(seasonScope.sort((a, b) => a.date.localeCompare(b.date))).withValue.map((g) => valueOf(g, def.key)!), settings.line);

  const baseFilters: Filters = { ...filters };
  for (const group of CONTEXT_GROUPS) for (const k of group.keys) delete (baseFilters as Record<string, unknown>)[k as string];
  const base = filterGames(allGames, baseFilters, facts);
  const missingContext = CONTEXT_GROUPS.filter((group) => group.keys.some((k) => isActive(k, (filters as Record<string, unknown>)[k as string])))
    .map((group) => {
      const activeKeys = group.keys.filter((k) => isActive(k, (filters as Record<string, unknown>)[k as string]));
      const missing = base.filter((g) => activeKeys.some((k) => !hasContextValue(k as string, facts?.get(g.id)))).length;
      return { filter: group.label, games: base.length, missing };
    });

  const coverage = context?.coverage ?? EMPTY_COVERAGE(allGames.length);
  const warnings: string[] = [];
  if (games.length < 5) warnings.push("Very small sample: " + games.length + " games. Trends are not reliable evidence of future performance.");
  else if (games.length < 10) warnings.push("Small sample: " + games.length + " games. Interpret historical frequencies cautiously.");
  const rates = sensitivity.filter((x) => x.hitRate != null).map((x) => x.hitRate!);
  if (rates.length && Math.max(...rates) - Math.min(...rates) >= 20) warnings.push("Filter-sensitive results: historical over frequency varies by at least 20 percentage points across scenarios.");
  if (!games.length) warnings.push("No games match these filters. Clear filters or expand the date range.");
  if (selected.missing) warnings.push(selected.missing + " matching game" + (selected.missing === 1 ? "" : "s") + " had no reported value for this statistic and " + (selected.missing === 1 ? "was" : "were") + " left out (not counted as zero).");
  warnings.push("Averages cover only games in which the player has a statistics row (games played), not every team game.");
  for (const m of missingContext) if (m.missing > 0) warnings.push(m.missing + " of " + m.games + " candidate games lack " + m.filter + " and were left out rather than guessed.");
  if (coverage.games > 0 && coverage.withMarket === 0) warnings.push("No stored market (spread or total) is available for these games, so favourite/underdog and spread filters cannot narrow the sample.");

  // Weather filters: disclose the sample actually averaged, its missingness and any small-sample caveat.
  const weatherActive = active.some(([k]) => k === "indoor" || k === "minTemp" || k === "maxTemp" || k === "maxWind");
  if (weatherActive && facts) {
    const t = sampleSummary(games.map((g) => facts.get(g.id)?.temp ?? null));
    const w = sampleSummary(games.map((g) => facts.get(g.id)?.wind ?? null));
    if (t.average !== null) warnings.push(`Matched-sample temperature: average ${t.average.toFixed(1)}°F over ${t.count} game${t.count === 1 ? "" : "s"}${t.missing ? `; ${t.missing} had no stored temperature and ${t.missing === 1 ? "was" : "were"} left out` : ""}.`);
    const tw = smallSampleWarning(t.count);
    if (tw) warnings.push("Temperature: " + tw);
    if (w.average !== null) warnings.push(`Matched-sample wind: average ${w.average.toFixed(1)} mph over ${w.count} game${w.count === 1 ? "" : "s"}${w.missing ? `; ${w.missing} had no stored wind` : ""}.`);
    const ww = smallSampleWarning(w.count);
    if (ww) warnings.push("Wind: " + ww);
  }

  return {
    player, stat: def, summary, season, games, sensitivity, missingValueGames: selected.missing,
    warnings, coverage, missingContext, market: context?.market ?? null, source,
  };
}
