import { createHash } from "node:crypto";
import { projectPrediction, type PredictionResult } from "../prediction/service";
import { estimateParlay, type ParlayEstimateResponseBody } from "../sportsbook/parlay-estimate";
import { getPropMarketView } from "../sportsbook/views";
import { getResearchGames, getTeamPage } from "../nfl/data";
import { loadGameFacts } from "../nfl/context-facts";
import { USAGE_COLUMN } from "../prediction/catalog";
import { summarize } from "../analysis";
import { methodology } from "./methodology";
import { runAnalysis } from "./research";
import { EvidenceBook } from "./evidence";
import { AiError, type AiContext } from "./types";

export const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export type RunContext = {
  input: AiContext;
  key: string;
  cacheStamp: string;
  targetKey: string;
  projection: PredictionResult | null;
  book: EvidenceBook;
};
export function compactParlay(result: ParlayEstimateResponseBody) {
  return {
    available: result.available,reason: result.reason,legCount: result.legs.length,estimate: result.estimate,warnings: result.warnings,
    legs: result.legs.map((leg) => ({
      selection: `${leg.playerId} / ${leg.gameId} / ${leg.prop} ${leg.side} ${leg.line}; ${leg.source}; book=${leg.bookmaker ?? "none"}; price=${leg.priceOdds ?? "none"}; currentLine=${leg.currentLine ?? "none"}; providerCapturedAt=${leg.capturedAt ?? "unavailable"}; modelSnapshotAt=${leg.modelSnapshotAt ?? "unavailable"}`,
      projection: leg.projection,probabilities: leg.probabilities,status: leg.status,reason: leg.reason,
    })),
  };
}
const source = "nflverse stored historical records; asOf is query time, not a source-refresh guarantee";
export function summarizeAnalysis(x: Awaited<ReturnType<typeof runAnalysis>>) {
  if (x.status !== 200) return { unavailable: x.error };
  const a = x.analysis;
  return {
    summary: a.summary, warnings: a.warnings, coverage: a.coverage,missingValueGames: a.missingValueGames,missingContext: a.missingContext,
    games: a.games.slice(-20).map((g) => `${g.id} (${g.date}) vs ${g.opponent}, ${g.home ? "home" : "away"}: ${a.stat.label}=${g.value}`), source: a.source,
    note: "A bounded selection of recorded completed appearances. Historical hit rates are not future probabilities; missing values are excluded, not zero.",
  };
}

export async function buildContext(input: AiContext): Promise<RunContext> {
  const book = new EvidenceBook();
  const now = new Date().toISOString();
  book.add("limitations",methodology.limitations,"Reviewed frozen-model methodology",methodology.validationSource);
  book.add("unavailable","Weather, stadium and turf features are retired. No hypothetical injury or teammate-absence causal effects. No external sportsbook calls, raw SQL, code execution, filesystem access, credentials, bet placement or stake advice are available to this assistant.","Tool boundary","Static");
  // Place core evidence before optional rows so bounded output never drops the immutable prediction.
  let projection: PredictionResult | null = null;
  let key: string;
  let targetKey = "";
  let stamp: unknown;
  if (input.kind === "projection") {
    if (!input.projectionRequest || input.legs || input.researchSettings) throw new AiError(400,"A projection context requires only a validated projection request.");
    const req = input.projectionRequest;
    projection = await projectPrediction(req);
    const p = projection;
    targetKey = `${p.player.id}|${p.request.prop}|${p.matchup.gameId}`;
    key = `${targetKey}|${p.model.version}|${p.model.snapshotAt}`;
    book.add("selected",p.request,"Validated prediction API",p.model.snapshotAt);
    book.add("matchup",p.matchup,"Stored schedule resolved by prediction API",now);
    book.add("default",p.default,"Immutable statistical model, not AI-generated",p.model.snapshotAt);
    book.add("custom",p.custom,"Experimental selected-line plus enabled relative adjustments; no probabilities",p.model.snapshotAt);
    book.add("relative",p.relative,"Player-specific historical typical pregame reference, paired frozen-model evaluation and grouped attribution",p.model.snapshotAt);
    book.add("factors",Object.fromEntries(p.factors.map((f) => [f.key,{ adjustment: f.available ? f.contribution : null,active: f.active,available: f.available,referenceObservations: f.sampleSize }])),"Relative paired adjustments in original units; unavailable is not a measured zero; associations, not causal effects",p.model.snapshotAt);
    book.add("sample",p.sample,"Prediction API; player history and calibration bucket are distinct",p.model.snapshotAt);
    book.add("reliability",p.reliability,"Prediction API",p.model.snapshotAt);
    book.add("warnings",p.warnings,"Prediction API",p.model.snapshotAt);
    book.add("missingFeatures",{ count: p.missingFeatures.length,examples: p.missingFeatures.slice(0,5) },"Prediction API",p.model.snapshotAt);
    book.add("model",p.model,"Frozen statistical model and recorded data snapshot",p.model.snapshotAt);
    const [history,market,team] = await Promise.all([
      getResearchGames(p.player.id),
      getPropMarketView({ gameId: p.matchup.gameId,playerId: p.player.id,prop: p.request.prop,projection: p.default.projection,established: p.sample.established }),
      getTeamPage(p.matchup.opponent,p.matchup.season),
    ]);
    book.add("opponent",team ? { team: team.team.abbr,season: team.selection.season,games: team.defense.games,definition: "Stored season-to-date defensive yards allowed per game; retrospective research, not an independent causal adjustment",rankings: team.rankings.filter((r) => r.side === "defense").slice(0,3).map(({label,value,rank,of}) => ({label,value,rank,of})) } : { available: false },source,now);
    if (history) {
      const games = history.games.filter((g) => g.date < p.matchup.kickoff.slice(0,10)).sort((a,b) => a.date.localeCompare(b.date)).slice(-5);
      const usage = USAGE_COLUMN[p.request.prop];
      book.add("recent",{
        definition: "Last recorded appearances across seasons, before matchup; each entry names its own season, week, venue and date; not an active-status guarantee",
        stat: p.request.prop,appearancesShown: games.length,summary: (() => {
          const stats = summarize(games.flatMap((g) => typeof g.stats[p.request.prop] === "number" ? [g.stats[p.request.prop] as number] : []),p.request.line ?? 0);
          // A missing selected threshold must not manufacture a hit rate against zero.
          return p.request.line == null ? { sampleSize: stats.sampleSize,average: stats.average } : stats;
        })(),
        thresholdForSummary: p.request.line == null ? "No selected threshold: disregard hit-rate fields" : p.request.line,
        games: games.map((g) => ({ season: g.season,week: g.week,[g.home ? "home_opponent" : "away_opponent"]: g.opponent,date: g.date,[p.request.prop]: g.stats[p.request.prop] ?? "missing",[usage]: g.stats[usage] ?? "missing" })),
      },source,now);
    }
    book.add("market",{
      available: market.available,reason: market.reason,freshness: market.freshness,capturedAt: market.capturedAt,consensusLine: market.consensusLine,
      // Individual per-book lines are deliberately withheld: a book's own line is not this player's
      // game result, and supplying it invited the assistant to quote one as a stored statistic.
      limitations: market.limitations,
    },"EndzoneAPI cache ONLY; never a provider request",market.capturedAt ?? "Unknown provider capture time");
    stamp = { model: p.model.version,snapshot: p.model.snapshotAt,request: p.request,default: p.default,custom: p.custom,marketAt: market.capturedAt,marketState: market.freshness };
  } else if (input.kind === "parlay") {
    if (!input.legs?.length || input.projectionRequest || input.researchSettings) throw new AiError(400,"A parlay context requires only existing selected legs.");
    const result = await estimateParlay(input.legs);
    key = `parlay|${hash(input.legs)}`;
    book.add("parlay",compactParlay(result),"Existing backend default-probability recheck and supplied independent calculator",now);
    stamp = { legs: input.legs,result };
  } else {
    if (!input.researchSettings || input.projectionRequest || input.legs) throw new AiError(400,"A research context requires only research settings.");
    const r = await runAnalysis(input.researchSettings);
    if (r.status !== 200) throw new AiError(r.status,r.error);
    key = `research|${input.researchSettings.playerId}|${input.researchSettings.stat}`;
    const data = summarizeAnalysis(r);
    book.add("research",data,source,now);
    stamp = { settings: input.researchSettings,data };
  }
  const prop = projection?.request.prop ?? input.researchSettings?.stat;
  book.add("holdout",methodology.metrics.filter((m) => !prop || m.prop === prop).slice(0,3),"Supplied independent 2026 holdout aggregate results; synthetic thresholds",methodology.validationSource);
  // Source rows/aggregates invalidate the explanation without adding changing query-time fields.
  const values = book.prompt().filter((f) => !f.label.endsWith(".ageHours"));
  return { input,key,cacheStamp: hash({ stamp,values }),targetKey,projection,book };
}
