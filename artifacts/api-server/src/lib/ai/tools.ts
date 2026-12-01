import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, nflInjuriesTable, nflGameContextTable, nflDepthChartsTable } from "@workspace/db";
import { searchPlayers, getResearchGames, getTeamPage } from "../nfl/data";
import { loadGameFacts } from "../nfl/context-facts";
import { getWeatherView, storedForecast } from "../weather/service";
import { weatherResearch } from "../weather/coverage";
import { OPEN_METEO_ATTRIBUTION } from "../weather/open-meteo";
import { projectPrediction } from "../prediction/service";
import { USAGE_COLUMN } from "../prediction/catalog";
import { getPropMarketView } from "../sportsbook/views";
import { estimateParlay } from "../sportsbook/parlay-estimate";
import { loadLedger } from "../performance/ledger";
import { buildLab } from "../performance/lab";
import { explicitFactorRequest } from "./controls";
import { methodology } from "./methodology";
import { runAnalysis } from "./research";
import { compactParlay, summarizeAnalysis, type RunContext } from "./context";
import { toolSchemas } from "./tool-schemas";
import type { AiAction, AiToolResult } from "./types";

type ToolEnvironment = { context: RunContext; question: string; actions: AiAction[] };
const safeMarket = (m: Awaited<ReturnType<typeof getPropMarketView>>) => ({
  available: m.available,reason: m.reason,freshness: m.freshness,capturedAt: m.capturedAt,consensusLine: m.consensusLine,
  thresholds: m.thresholds.slice(0,5).map((g) => ({ line: g.line,books: g.books.slice(0,3) })),limitations: m.limitations,
});
async function retrieve(name: string, args: unknown, env: ToolEnvironment): Promise<unknown> {
  const { context: ctx } = env;
  switch (name) {
    case "search_players": {
      const a = toolSchemas.search_players.parse(args);
      return searchPlayers({ search: a.search,limit: 5 });
    }
    case "get_player_stats":
    case "get_game_log":
    case "filter_historical_games":
    case "get_historical_hit_rates": {
      const a = toolSchemas.get_player_stats.parse(args);
      const data = await runAnalysis({ playerId: a.playerId,stat: a.prop,line: a.line,filters: a.filters });
      if (name === "get_game_log" && ctx.projection?.player.id === a.playerId && /\b(show|display)\b/i.test(env.question)) {
        env.actions.push({ id: randomUUID(),type: "show_games",label: "Show this recent-game window",targetKey: ctx.targetKey,disabledFactors: [],lastN: Math.min(20,a.filters?.lastN ?? 5) });
      }
      return summarizeAnalysis(data);
    }
    case "compare_home_away": {
      const a = toolSchemas.compare_home_away.parse(args);
      const results = await Promise.all((["home","away"] as const).map(async (venue) => ({
        venue,...summarizeAnalysis(await runAnalysis({ playerId: a.playerId,stat: a.prop,line: a.line,filters: { ...a.filters,venue } })),
      })));
      return { results,note: "Each venue is a distinct historical sample with otherwise identical filters; no causal home-field effect is estimated." };
    }
    case "compare_players": {
      const a = toolSchemas.compare_players.parse(args);
      if (new Set(a.playerIds).size !== a.playerIds.length) throw new Error("Comparison requires distinct player identifiers.");
      return Promise.all(a.playerIds.map(async (playerId) => {
        const r = await runAnalysis({ playerId,stat: a.prop,line: a.line,filters: a.filters });
        return r.status === 200 ? { playerId,playerName: r.analysis.player.name,summary: r.analysis.summary,missingValueGames: r.analysis.missingValueGames,warnings: r.analysis.warnings }
          : { playerId,unavailable: r.error };
      }));
    }
    case "get_team_stats": {
      const a = toolSchemas.get_team_stats.parse(args);
      const team = await getTeamPage(a.team,a.season);
      return team ? { team: team.team.abbr,selection: team.selection,games: team.offense.games,offensePerGame: team.offense.perGame,defensePerGame: team.defense.perGame,
        rankings: team.rankings.map((r) => `${r.label}: ${r.value ?? "missing"} per game; rank ${r.rank ?? "missing"} of ${r.of}`),source: team.source }
        : { unavailable: "Unknown team identifier." };
    }
    case "get_player_projection": {
      const a = toolSchemas.get_player_projection.parse(args);
      return projectPrediction(a);
    }
    case "get_factor_breakdown": {
      toolSchemas.get_factor_breakdown.parse(args);
      const p = ctx.projection;
      return p ? { independent: p.default,custom: p.custom,relative: p.relative,line: p.request,factors: p.factors,availableFactors: p.availableFactors,model: p.model }
        : { unavailable: "Select an upcoming player projection first." };
    }
    case "modify_projection_factors": {
      const a = toolSchemas.modify_projection_factors.parse(args);
      if (!explicitFactorRequest(env.question)) throw new Error("A factor action requires an explicit user request to toggle or reset factors.");
      const p = ctx.projection;
      if (!p) throw new Error("No selected projection for this action.");
      if (new Set(a.disabledFactors).size !== a.disabledFactors.length || a.disabledFactors.some((k) => !p.availableFactors.includes(k))) throw new Error("Unavailable or repeated factor identifier.");
      const scenario = await projectPrediction({ playerId: p.player.id,gameId: p.matchup.gameId,prop: p.request.prop,...(p.request.line == null ? {} : { line: p.request.line }),disabledFactors: a.disabledFactors });
      env.actions.push({ id: randomUUID(),type: "set_factors",label: a.disabledFactors.length ? "Apply proposed factor selection" : "Reset all projection factors",targetKey: ctx.targetKey,disabledFactors: a.disabledFactors,lastN: null });
      return { default: scenario.default,custom: scenario.custom,disabledFactors: a.disabledFactors,state: "Proposed only: user must Apply; Undo is available. Original default unchanged; no custom calibrated probabilities." };
    }
    case "get_injury_reports": {
      const a = toolSchemas.get_injury_reports.parse(args);
      const t = nflInjuriesTable;
      const reports = await db.select({ season: t.season,week: t.week,team: t.team,reportStatus: t.reportStatus,practiceStatus: t.practiceStatus,primaryInjury: t.practicePrimaryInjury,dateModified: t.dateModified,importedAt: t.importedAt })
        .from(t).where(and(eq(t.playerId,a.playerId),a.season === undefined ? undefined : eq(t.season,a.season))).orderBy(desc(t.season),desc(t.week),desc(t.dateModified)).limit(10);
      return { reports,available: reports.length > 0,note: "Stored historical reports only; source modification and import time are not verified current medical/participation status. Missing timestamps do not prove pregame availability." };
    }
    case "get_depth_workload": {
      const a = toolSchemas.get_depth_workload.parse(args);
      const data = await getResearchGames(a.playerId);
      if (!data) return { unavailable: "Player not found." };
      const games = data.games.filter((g) => !a.season || g.season === a.season).sort((a,b) => a.date.localeCompare(b.date)).slice(-10);
      const loaded = await loadGameFacts(a.playerId,games.map((g) => ({ id: g.id,season: g.season,week: g.week,home: g.home,opponent: g.opponent })));
      const t = nflDepthChartsTable;
      const depth = await db.select({ season: t.season,week: t.week,snapshotAt: t.snapshotAt,depthPosition: t.depthPosition,depthTeam: t.depthTeam,importedAt: t.importedAt })
        .from(t).where(and(eq(t.playerId,a.playerId),a.season ? eq(t.season,a.season) : undefined)).orderBy(desc(t.season),desc(t.week),desc(t.snapshotAt)).limit(5);
      const usage = ctx.projection ? USAGE_COLUMN[ctx.projection.request.prop] : "attempts";
      return { coverage: loaded.coverage,depth,games: games.map((g) => {
        const f = loaded.facts.get(g.id);
        return `${g.id} (${g.date}): ${usage}=${g.stats[usage] ?? "missing"}; depth=${f?.depthPosition ?? "missing"}; offensive snap share=${f?.snapOffensePct ?? "missing"}`;
      }),note: "Historical role proxies only. Weekly/daily archives differ, unresolved mappings are missing, and timestamps do not guarantee point-in-time eligibility." };
    }
    case "get_cached_lines": {
      const a = toolSchemas.get_cached_lines.parse(args);
      return safeMarket(await getPropMarketView(a));
    }
    case "get_model_reliability": {
      const a = toolSchemas.get_model_reliability.parse(args);
      return { metrics: methodology.metrics.filter((m) => m.prop === a.prop && m.cohort === a.cohort),limitations: methodology.limitations,source: methodology.validationSource };
    }
    case "explain_performance_lab": {
      const a = toolSchemas.explain_performance_lab.parse(args);
      const data = await getResearchGames(a.playerId);
      if (!data) return { unavailable: "Player not found." };
      const selected = data.games.filter((g) => g.season === a.season && g.seasonType === "REG");
      const ledger = await loadLedger(a.playerId,a.season,"REG");
      const result = buildLab({
        games: selected.map((g) => ({ gameId: g.id,week: g.week,seasonType: g.seasonType,date: g.date,opponent: g.opponent,home: g.home,result: g.result,boxValue: typeof g.stats[a.prop] === "number" ? g.stats[a.prop] as number : null,boxStats:g.stats })),
        ledger,stat: a.prop,line: a.line,removeLongest: a.removeLongest,excludeOvertime: a.excludeOvertime,
      });
      return { ...result,games: result.games.slice(-5),allStats: undefined,note: "When selected, overtime is removed first, then the selected longest remaining positive eligible plays. Current-box and reconciliation failures are blocked. Statistical exclusion is not a counterfactual game or prediction." };
    }
    case "analyze_parlay": {
      toolSchemas.analyze_parlay.parse(args);
      return ctx.input.kind === "parlay" && ctx.input.legs ? compactParlay(await estimateParlay(ctx.input.legs)) : { unavailable: "Open the Parlay Builder with existing selections; this tool cannot invent or add legs." };
    }
    default: throw new Error("Unknown tool; only the documented read-only allowlist is permitted.");
  }
}

/** Only this fixed dispatcher has access to application data. No SQL/code/URL arguments exist. */
export async function executeTool(name: string, args: unknown, env: ToolEnvironment): Promise<AiToolResult> {
  try {
    const data = await retrieve(name,args,env);
    // Compact completed logs as backend-rendered evidence rows instead of sending the database.
    const evidenceIds = env.context.book.add(`tool.${name}`,data,"Validated read-only application function; source times are preserved where available",new Date().toISOString());
    const unavailable = data != null && typeof data === "object" && "unavailable" in data;
    return { tool: name,status: unavailable ? "unavailable" : "ok",summary: unavailable ? String((data as {unavailable: unknown}).unavailable) : env.context.book.truncated
      ? "A bounded partial subset was returned. Additional records were not supplied; do not claim complete coverage."
      : "Read-only backend calculation returned; use only the referenced evidence.",evidenceIds };
  } catch {
    // Never feed raw SQL, filesystem paths, provider errors or validation internals to the model.
    return { tool: name.slice(0,60),status: "invalid",summary: "The bounded tool could not validate or retrieve this request. Do not invent a replacement result.",evidenceIds: [] };
  }
}
