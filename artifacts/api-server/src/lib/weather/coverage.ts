import { inArray, sql } from "drizzle-orm";
import { db, wObservationsTable } from "@workspace/db";
import { coverageBalanced, sampleSummary, smallSampleWarning, unboundBreakdown } from "./policy";
import { OPEN_METEO_ATTRIBUTION } from "./open-meteo";
import { resolveStadium } from "./stadiums";
import { ensureWeatherSchema } from "./service";

/**
 * Honest coverage and research reporting for the weather layer. Nothing here fabricates a value: every
 * denominator is the set of *completed schedule games*, so a game with no observation row is counted as
 * missing rather than dropped, an average is only taken over the games that carry a value, and a small or
 * empty sample is disclosed rather than dressed up.
 */

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? []);
const toNum = (v: unknown): number => (typeof v === "number" ? v : Number(v));

/** Observed-weather coverage for one season, over the season's completed games. */
export type SeasonWeatherCoverage = {
  season: number;
  /** Completed games in the season (the honest denominator). */
  games: number;
  /** Completed games that have any observation row at all. */
  observed: number;
  /** Completed games with no observation row at all. */
  missingRow: number;
  temperature: { present: number; missing: number };
  wind: { present: number; missing: number };
  precipitation: { present: number; missing: number };
  indoor: number;
};

/** How many completed games are bound to a venue, and the ones that are not. */
export type StadiumCoverage = {
  completedGames: number;
  bound: number;
  unbound: number;
  /** Completed games whose venue resolves but has not been bound yet. */
  pendingResolvable: number;
  /** Completed games whose venue string is not in the venue reference at all. */
  unresolvable: number;
  /** True when bound + unbound equals the completed-game total, so nothing is unaccounted for. */
  balanced: boolean;
  unresolvedVenues: { stadium: string; homeTeam: string; games: number; resolvable: boolean }[];
};

/** Per-season observed-weather coverage plus the completed games not yet bound to a stadium. */
export async function weatherCoverage(): Promise<{ seasons: SeasonWeatherCoverage[]; stadiums: StadiumCoverage; note: string }> {
  await ensureWeatherSchema();

  // Denominator is every completed schedule game, with a left join to observations, so a game with no row
  // still counts as missing rather than disappearing from the total.
  const seasons = rowsOf(await db.execute(sql`
    select g.season as season,
      count(*)::int as games,
      count(o.game_id)::int as observed,
      count(o.temperature_f)::int as temperature,
      count(o.wind_mph)::int as wind,
      count(o.precipitation_in)::int as precipitation,
      count(*) filter (where o.indoor)::int as indoor
    from nfl_games g
    left join w_observations o on o.game_id = g.id
    where g.home_score is not null
    group by g.season order by g.season
  `)).map((r) => {
    const games = toNum(r.games);
    const observed = toNum(r.observed);
    const present = (v: unknown) => ({ present: toNum(v), missing: games - toNum(v) });
    return {
      season: toNum(r.season), games, observed, missingRow: games - observed,
      temperature: present(r.temperature), wind: present(r.wind), precipitation: present(r.precipitation),
      indoor: toNum(r.indoor),
    };
  });

  // The bound count is completed games with a binding; unbound is completed games without one, so the two
  // always sum to the completed total.
  const completedGames = toNum(rowsOf(await db.execute(sql`select count(*)::int as n from nfl_games where home_score is not null`))[0]?.n);
  const bound = toNum(rowsOf(await db.execute(sql`select count(*)::int as n from nfl_games g join w_game_stadiums s on s.game_id = g.id where g.home_score is not null`))[0]?.n);
  // No stadium filter here: a blank or null venue string is still an unbound completed game and must be
  // accounted for. It is classified as resolvable only if the home team places it.
  const pairs = rowsOf(await db.execute(sql`
    select coalesce(nullif(g.stadium, ''), '') as stadium, g.home_team as home_team, count(*)::int as games
    from nfl_games g
    left join w_game_stadiums s on s.game_id = g.id
    where g.home_score is not null and s.game_id is null
    group by 1, 2 order by games desc
  `)).map((r) => {
    const stadium = String(r.stadium ?? "");
    const homeTeam = String(r.home_team ?? "");
    const { stadium: resolved } = resolveStadium({ stadium: stadium || null, homeTeam });
    return { stadium, homeTeam, games: toNum(r.games), resolvable: !!resolved };
  });
  const breakdown = unboundBreakdown(pairs, (v) => v.resolvable);

  const stadiums: StadiumCoverage = {
    completedGames,
    bound,
    unbound: breakdown.unbound,
    pendingResolvable: breakdown.pendingResolvable,
    unresolvable: breakdown.unresolvable,
    balanced: coverageBalanced({ completedGames, bound, unbound: breakdown.unbound }),
    unresolvedVenues: pairs,
  };

  return {
    seasons,
    stadiums,
    note: "Denominators are completed schedule games: a completed game with no observation row is counted as missing, not dropped. A missing value is reported as missing, never as zero, and an average covers only the games that carry a value.",
  };
}

/** Observed-weather research summary over one or more seasons, with averages, missingness and small-sample warnings. */
export type WeatherResearch = {
  seasons: number[];
  /** Completed schedule games in the selected scope (the honest denominator). */
  completedGames: number;
  /** Completed games that have an observation row. */
  withObservationRow: number;
  missingObservationRow: number;
  indoor: number;
  outdoor: number;
  temperature: { count: number; missing: number; averageF: number | null };
  wind: { count: number; missing: number; averageMph: number | null };
  precipitation: { count: number; missing: number; averageIn: number | null };
  warnings: string[];
  notes: string[];
  source: string;
};

export async function weatherResearch(opts: { seasons?: number[] } = {}): Promise<WeatherResearch> {
  await ensureWeatherSchema();
  const seasons = (opts.seasons ?? []).filter((s) => Number.isInteger(s)).sort((a, b) => a - b);
  const rows = seasons.length
    ? await db.select().from(wObservationsTable).where(inArray(wObservationsTable.season, seasons))
    : await db.select().from(wObservationsTable);

  // Completed games per season, so missingness is measured against the schedule, not against rows we hold.
  const completedBySeason = new Map(rowsOf(await db.execute(sql`select season, count(*)::int as n from nfl_games where home_score is not null group by season`)).map((r) => [toNum(r.season), toNum(r.n)]));
  const completedGames = seasons.length
    ? seasons.reduce((a, s) => a + (completedBySeason.get(s) ?? 0), 0)
    : [...completedBySeason.values()].reduce((a, b) => a + b, 0);

  const t = sampleSummary(rows.map((r) => r.temperatureF));
  const w = sampleSummary(rows.map((r) => r.windMph));
  const p = sampleSummary(rows.map((r) => r.precipitationIn));
  const indoor = rows.filter((r) => r.indoor === true).length;
  const missingVs = (count: number) => Math.max(0, completedGames - count);

  const warnings: string[] = [];
  const tw = smallSampleWarning(t.count);
  if (tw) warnings.push("Temperature: " + tw);
  const ww = smallSampleWarning(w.count);
  if (ww) warnings.push("Wind: " + ww);
  warnings.push(p.count === 0
    ? "No stored precipitation observations are available for this sample, so no precipitation average is shown."
    : (smallSampleWarning(p.count) ?? "Precipitation sample is large enough to summarise."));
  const missingRow = missingVs(rows.length);
  if (missingRow > 0) warnings.push(`${missingRow} of ${completedGames} completed game${completedGames === 1 ? "" : "s"} in scope have no stored weather row and are counted as missing.`);

  return {
    seasons,
    completedGames,
    withObservationRow: rows.length,
    missingObservationRow: missingRow,
    indoor,
    outdoor: rows.length - indoor,
    temperature: { count: t.count, missing: missingVs(t.count), averageF: t.average },
    wind: { count: w.count, missing: missingVs(w.count), averageMph: w.average },
    precipitation: { count: p.count, missing: missingVs(p.count), averageIn: p.average },
    warnings,
    notes: [
      "Observed game weather for completed games, not a forecast and not a causal claim.",
      "Missing values are excluded from each average and counted as missing against the completed-game total, never treated as zero.",
      "Indoor games carry no outdoor weather by definition.",
    ],
    source: OPEN_METEO_ATTRIBUTION,
  };
}
