import { STAT_INDEX } from "../nfl/catalog";
import { getResearchGames, SOURCE } from "../nfl/data";
import { analyze, filterGames, type Settings } from "../analysis";
import { loadGameFacts } from "../nfl/context-facts";
import { buildMarketBlock, loadPropHistory } from "../sportsbook/player-history";

/** Shared read-only research path: the same filters, missingness and hit-rate calculator as the UI. */
export async function runAnalysis(settings: Settings) {
  if (["indoor", "minTemp", "maxTemp", "maxWind"].some(k => (settings.filters as Record<string, unknown> | undefined)?.[k] !== undefined)) {
    return { status: 400 as const, error: "Weather and stadium filters are retired. Clear these saved filters to continue." };
  }
  const def = STAT_INDEX.get(settings.stat);
  if (!def) return { status: 400 as const, error: "Statistic not available" };
  const data = await getResearchGames(settings.playerId);
  if (!data) return { status: 404 as const, error: "Player not found" };
  const { facts, coverage } = await loadGameFacts(settings.playerId,data.games.map((g) => ({ id: g.id,season: g.season,week: g.week,home: g.home,opponent: g.opponent })));
  const history = await loadPropHistory(settings.playerId,settings.stat);
  const market = buildMarketBlock({
    prop: settings.stat,line: settings.line,history,
    games: filterGames(data.games,settings.filters,facts).map((g) => { const v = g.stats[settings.stat]; return { gameId: g.id,date: g.date,opponent: g.opponent,value: typeof v === "number" ? v : null }; }),
  });
  return { status: 200 as const,analysis: analyze(data.detail,def,data.games,settings,SOURCE,{ facts,coverage,market }) };
}
