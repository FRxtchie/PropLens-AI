import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db, sbPropLinesTable } from "@workspace/db";
import { PredictionRequestError, projectPrediction, type PredictionResult } from "../prediction/service";
import { PROP_KEYS, type PropKey } from "./catalog";
import { independentParlay, type ParlayLeg, type ParlayEstimate } from "./research-math";
import { cachedQuoteIssue } from "./parlay-validation";

const PROJECTION_CONCURRENCY = 4;

export type ParlaySelectionInput = {
  playerId: string;
  gameId: string;
  prop: PropKey;
  line: number;
  side: "over" | "under";
  source: "sportsbook" | "manual";
  bookmaker: string | null;
  modelSnapshotAt: string;
};

export type ParlayLegResult = {
  playerId: string;
  gameId: string;
  prop: PropKey;
  line: number;
  side: "over" | "under";
  source: "sportsbook" | "manual";
  status: "ready" | "stale_model" | "stale_market" | "unavailable";
  reason: string | null;
  projection: number | null;
  probabilities: PredictionResult["default"]["probabilities"];
  currentLine: number | null;
  bookmaker: string | null;
  priceOdds: number | null;
  capturedAt: string | null;
  modelSnapshotAt: string | null;
};

export type ParlayEstimateResponseBody = {
  available: boolean;
  reason: string | null;
  legs: ParlayLegResult[];
  estimate: ParlayEstimate | null;
  warnings: string[];
};

function assertSelections(legs: readonly ParlaySelectionInput[]): void {
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > 20) throw new RangeError("Choose between 1 and 20 selections.");
  const keys = new Set<string>();
  for (const leg of legs) {
    if (!leg.playerId || !leg.gameId || !PROP_KEYS.includes(leg.prop) || !Number.isFinite(leg.line) || Math.abs(leg.line) > 10000
      || !["over", "under"].includes(leg.side) || !["sportsbook", "manual"].includes(leg.source)
      || typeof leg.modelSnapshotAt !== "string" || !Number.isFinite(Date.parse(leg.modelSnapshotAt))
      || (leg.source === "sportsbook" && !leg.bookmaker)
      || (leg.source === "manual" && leg.bookmaker !== null)) {
      throw new RangeError("One or more selections are invalid.");
    }
    const key = JSON.stringify([leg.playerId, leg.gameId, leg.prop]);
    if (keys.has(key)) throw new RangeError("A player, game and statistic can only be added once.");
    keys.add(key);
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  }));
  return results;
}

async function latestBookLine(leg: ParlaySelectionInput) {
  if (!leg.bookmaker) return null;
  const [quote] = await db.select({
    line: sbPropLinesTable.line,
    overOdds: sbPropLinesTable.overOdds,
    underOdds: sbPropLinesTable.underOdds,
    capturedAt: sbPropLinesTable.capturedAt,
  }).from(sbPropLinesTable)
    .where(and(
      eq(sbPropLinesTable.gameId, leg.gameId),
      eq(sbPropLinesTable.gsisId, leg.playerId),
      eq(sbPropLinesTable.prop, leg.prop),
      eq(sbPropLinesTable.bookmaker, leg.bookmaker),
      isNotNull(sbPropLinesTable.capturedAt),
    ))
    .orderBy(desc(sbPropLinesTable.capturedAt), desc(sbPropLinesTable.id))
    .limit(1);
  return quote ?? null;
}

function unavailable(leg: ParlaySelectionInput, reason: string): ParlayLegResult {
  return {
    playerId: leg.playerId, gameId: leg.gameId, prop: leg.prop, line: leg.line, side: leg.side, source: leg.source,
    status: "unavailable", reason, projection: null, probabilities: null, currentLine: null,
    bookmaker: leg.bookmaker, priceOdds: null, capturedAt: null, modelSnapshotAt: null,
  };
}

async function validateLeg(leg: ParlaySelectionInput, now: Date): Promise<ParlayLegResult> {
  let projection: PredictionResult;
  try {
    projection = await projectPrediction({ playerId: leg.playerId, gameId: leg.gameId, prop: leg.prop, line: leg.line }, undefined, now);
  } catch (error) {
    const reason = error instanceof PredictionRequestError
      ? error.message
      : error instanceof Error ? error.message : "The current projection could not be verified.";
    return unavailable(leg, reason);
  }

  const base: Omit<ParlayLegResult, "status" | "reason"> = {
    playerId: leg.playerId, gameId: leg.gameId, prop: leg.prop, line: leg.line, side: leg.side, source: leg.source,
    projection: projection.default.projection, probabilities: projection.default.probabilities,
    currentLine: null, bookmaker: leg.bookmaker, priceOdds: null, capturedAt: null, modelSnapshotAt: projection.model.snapshotAt,
  };
  if (projection.model.stale || projection.model.snapshotAt !== leg.modelSnapshotAt) {
    return { ...base, status: "stale_model", reason: "The model snapshot changed or is stale. Review this selection again before calculating." };
  }
  if (!projection.sample.established || !projection.default.probabilities) {
    return { ...base, status: "unavailable", reason: "The default model probabilities are unavailable for this selection." };
  }
  if (leg.source === "manual") return { ...base, status: "ready", reason: null };

  const quote = await latestBookLine(leg);
  const capturedAt = quote?.capturedAt?.toISOString() ?? null;
  const currentLine = quote?.line ?? null;
  const kickoff = Date.parse(projection.matchup.kickoff);
  const issue = cachedQuoteIssue(quote, leg.line, now.getTime(), kickoff);
  if (issue) {
    return { ...base, status: "stale_market", reason: issue.replace("this sportsbook", `the sportsbook ${leg.bookmaker}`), currentLine, capturedAt };
  }
  return {
    ...base, status: "ready", reason: null, currentLine, capturedAt,
    priceOdds: leg.side === "over" ? quote!.overOdds : quote!.underOdds,
  };
}

export async function estimateParlay(legs: readonly ParlaySelectionInput[], now = new Date()): Promise<ParlayEstimateResponseBody> {
  assertSelections(legs);
  const results = await mapLimit(legs, PROJECTION_CONCURRENCY, (leg) => validateLeg(leg, now));
  const invalid = results.filter((leg) => leg.status !== "ready");
  if (invalid.length) {
    return {
      available: false,
      reason: "The estimate is paused until every selection has current model and market data.",
      legs: results,
      estimate: null,
      warnings: ["Stale or unavailable selections are never silently removed or refreshed."],
    };
  }

  const mathLegs: ParlayLeg[] = results.map((leg) => ({
    playerId: leg.playerId, gameId: leg.gameId, prop: leg.prop, line: leg.line, side: leg.side,
    probabilities: leg.probabilities!, custom: false,
  }));
  const estimate = independentParlay(mathLegs);
  const categoriesByGame = new Map<string, Set<string>>();
  for (const leg of results) {
    const props = categoriesByGame.get(leg.gameId) ?? new Set<string>();
    props.add(leg.prop);
    categoriesByGame.set(leg.gameId, props);
  }
  if ([...categoriesByGame.values()].some((props) => props.size > 1)) {
    estimate.warnings.push("Different prop categories can still be correlated; the calculator does not model those relationships.");
  }
  return {
    available: true, reason: null, legs: results, estimate,
    warnings: ["This is a probability calculation for research only, not an odds, payout or wagering recommendation."],
  };
}
