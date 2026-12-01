import { db, nflGameContextTable, nflInjuriesTable, nflRosterWeeklyTable, nflSnapCountsTable, nflTeamGameStatsTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { researchSpread } from "./research-context-math";

export type DefenseTier = "top10" | "middle" | "bottom10";

export type GameFacts = {
  spreadLine: number | null;
  homeFavored: boolean | null;
  teamSpread: number | null;
  teamSpreadRole: "favorite" | "underdog" | "pickem" | null;
  totalLine: number | null;
  indoor: boolean | null;
  roof: string | null;
  temp: number | null;
  wind: number | null;
  weatherApplicable: boolean | null;
  injuryStatus: string | null;
  practiceStatus: string | null;
  depthPosition: string | null;
  snapOffensePct: number | null;
  snapResolution: string | null;
  oppDefenseRank: number | null;
  oppDefenseOf: number | null;
  oppDefenseTier: DefenseTier | null;
};

export type FactCoverage = {
  games: number;
  withMarket: number;
  withWeather: number;
  withInjury: number;
  withDepth: number;
  withSnaps: number;
  withOppDefense: number;
  unresolvedSnapMappings: number | null;
  note: string;
};

export type FactGameInput = { id: string; season: number; week: number | null; home: boolean; opponent: string };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const offYards = (stats: Record<string, unknown> | null | undefined): number | null => {
  if (!stats) return null;
  const pass = num(stats.passing_yards);
  const rush = num(stats.rushing_yards);
  const sacks = num(stats.sack_yards_lost);
  if (pass === null || rush === null) return null;
  return pass - Math.abs(sacks ?? 0) + rush;
};

/** Ranks every team each season by the yards its defense allowed per game, derived from the
 *  opponents own offensive rows. Lower is better. Never uses a future game. */
async function defenseRanks(seasons: number[]): Promise<Map<string, { rank: number | null; of: number; tier: DefenseTier | null }>> {
  const out = new Map<string, { rank: number | null; of: number; tier: DefenseTier | null }>();
  if (!seasons.length) return out;
  const rows = await db.select({ gameId: nflTeamGameStatsTable.gameId, team: nflTeamGameStatsTable.team, season: nflTeamGameStatsTable.season, opponent: nflTeamGameStatsTable.opponent, stats: nflTeamGameStatsTable.stats })
    .from(nflTeamGameStatsTable).where(inArray(nflTeamGameStatsTable.season, seasons));
  const yardsByGameTeam = new Map<string, number | null>();
  for (const r of rows) yardsByGameTeam.set(r.season + "|" + r.gameId + "|" + r.team, offYards(r.stats));
  const allowed = new Map<string, number[]>();
  for (const r of rows) {
    for (const opp of [r.opponent]) {
      const allowedYards = yardsByGameTeam.get(r.season + "|" + r.gameId + "|" + opp);
      if (allowedYards === null || allowedYards === undefined) continue;
      const k = r.season + "|" + r.team;
      (allowed.get(k) ?? allowed.set(k, []).get(k)!).push(allowedYards);
    }
  }
  const bySeason = new Map<number, { team: string; avg: number }[]>();
  for (const [k, list] of allowed) {
    const [seasonStr, team] = k.split("|");
    const season = Number(seasonStr);
    const avg = list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
    if (avg === null) continue;
    (bySeason.get(season) ?? bySeason.set(season, []).get(season)!).push({ team: team!, avg });
  }
  for (const [season, list] of bySeason) {
    list.sort((a, b) => a.avg - b.avg);
    const of = list.length;
    list.forEach((entry, i) => {
      const rank = i + 1;
      const tier: DefenseTier | null = of < 8 ? null : rank <= 10 ? "top10" : rank >= of - 9 ? "bottom10" : "middle";
      out.set(season + "|" + entry.team, { rank, of, tier });
    });
  }
  return out;
}

/** Loads every contextual fact the research filters need, keyed by game id. Read-only. */
export async function loadGameFacts(playerId: string, games: FactGameInput[]): Promise<{ facts: Map<string, GameFacts>; coverage: FactCoverage }> {
  const facts = new Map<string, GameFacts>();
  const empty: GameFacts = { spreadLine: null, homeFavored: null, teamSpread: null, teamSpreadRole: null, totalLine: null, indoor: null, roof: null, temp: null, wind: null, weatherApplicable: null, injuryStatus: null, practiceStatus: null, depthPosition: null, snapOffensePct: null, snapResolution: null, oppDefenseRank: null, oppDefenseOf: null, oppDefenseTier: null };
  for (const g of games) facts.set(g.id, { ...empty });
  const gameIds = games.map((g) => g.id);
  const seasons = [...new Set(games.map((g) => g.season))];
  const [ctx, injuries, rosters, snaps, ranks] = await Promise.all([
    gameIds.length ? db.select().from(nflGameContextTable).where(inArray(nflGameContextTable.gameId, gameIds)) : Promise.resolve([]),
    db.select().from(nflInjuriesTable).where(eq(nflInjuriesTable.playerId, playerId)),
    db.select().from(nflRosterWeeklyTable).where(eq(nflRosterWeeklyTable.playerId, playerId)),
    db.select().from(nflSnapCountsTable).where(eq(nflSnapCountsTable.playerId, playerId)),
    defenseRanks(seasons),
  ]);
  const ctxById = new Map(ctx.map((c) => [c.gameId, c]));
  const injByWeek = new Map<string, { report: string | null; practice: string | null }>();
  for (const r of injuries) { const k = r.season + "|" + r.week; if (!injByWeek.has(k)) injByWeek.set(k, { report: r.reportStatus, practice: r.practiceStatus }); }
  const depthByWeek = new Map<string, string | null>();
  for (const r of rosters) { const k = r.season + "|" + r.week; if (!depthByWeek.has(k)) depthByWeek.set(k, r.depthChartPosition); }
  const snapByGame = new Map(snaps.map((s) => [s.gameId, s]));
  for (const g of games) {
    const f = facts.get(g.id)!;
    const c = ctxById.get(g.id);
    if (c) {
      f.spreadLine = c.spreadLine;
      f.homeFavored = c.homeFavored;
      f.totalLine = c.totalLine;
      f.roof = c.roof;
      f.indoor = c.indoor;
      f.temp = c.weatherApplicable === true ? c.temp : null;
      f.wind = c.weatherApplicable === true ? c.wind : null;
      f.weatherApplicable = c.weatherApplicable;
      if (c.spreadLine !== null) {
        Object.assign(f, researchSpread(c.spreadLine, g.home));
      }
    }
    const inj = injByWeek.get(g.season + "|" + g.week);
    if (inj) { f.injuryStatus = inj.report; f.practiceStatus = inj.practice; }
    const depth = depthByWeek.get(g.season + "|" + g.week);
    if (depth !== undefined) f.depthPosition = depth;
    const s = snapByGame.get(g.id);
    if (s) { f.snapOffensePct = s.offensePct; f.snapResolution = s.resolution; }
    const rk = ranks.get(g.season + "|" + g.opponent);
    if (rk) { f.oppDefenseRank = rk.rank; f.oppDefenseOf = rk.of; f.oppDefenseTier = rk.tier; }
  }
  const list = [...facts.values()];
  const coverage: FactCoverage = {
    games: games.length,
    withMarket: list.filter((f) => f.spreadLine !== null).length,
    withWeather: list.filter((f) => f.weatherApplicable === true).length,
    withInjury: list.filter((f) => f.injuryStatus !== null).length,
    withDepth: list.filter((f) => f.depthPosition !== null).length,
    withSnaps: list.filter((f) => f.snapOffensePct !== null).length,
    withOppDefense: list.filter((f) => f.oppDefenseRank !== null).length,
    unresolvedSnapMappings: null,
    note: "Contextual facts come from stored market/weather, weekly report/roster, and resolved snap data. Negative team spread means favourite. Opponent defense tiers use the selected season's completed-game yards allowed, retrospectively—not rankings known before each historical kickoff. Missing values are never zero; report status is not participation.",
  };
  return { facts, coverage };
}
