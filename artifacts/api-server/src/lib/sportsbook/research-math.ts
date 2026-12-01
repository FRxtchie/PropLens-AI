/**
 * Pure, dependency-free research maths.
 *
 * Ported from the supplied `helpers/research-math.mjs` so the runtime uses exactly the validated
 * arithmetic the handoff package ships with. Nothing here touches the database or the network, and
 * nothing here may import `@workspace/db`: the test bundle must stay free of `pg`.
 */

import type { PropKey } from "./catalog";

/** Internal prop key -> provider market code. The single source of truth for the mapping. */
export const MARKETS: Readonly<Record<PropKey, string>> = Object.freeze({
  rushing_yards: "player_rush_yds",
  receiving_yards: "player_reception_yds",
  passing_yards: "player_pass_yds",
  receptions: "player_receptions",
  carries: "player_rush_attempts",
  attempts: "player_pass_attempts",
});

const MARKET_TO_PROP = new Map<string, PropKey>(Object.entries(MARKETS).map(([prop, market]) => [market, prop as PropKey]));

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export const marketForProp = (prop: string): string | null => MARKETS[prop as PropKey] ?? null;
export const propForMarket = (market: string): PropKey | null => MARKET_TO_PROP.get(market) ?? null;
export const isKnownProp = (prop: string): prop is PropKey => Object.hasOwn(MARKETS, prop);

/* ---------------------------------------------------------------- historical grading */

export type GradableRow = { actual?: number | null; line?: number | null; void?: boolean };

export type HistoricalComparison = {
  over: number; under: number; push: number; missing: number; void: number; graded: number;
  overRate: number | null; underRate: number | null; pushRate: number | null;
};

/**
 * Grade historical prop lines against actual results.
 *
 * A row with no usable actual or line is counted as `missing`, never as a loss, and a genuine zero
 * is kept as a real value. `void` rows are excluded from grading entirely.
 */
export function historicalComparison(rows: readonly GradableRow[]): HistoricalComparison {
  const out = { over: 0, under: 0, push: 0, missing: 0, void: 0 };
  for (const r of rows) {
    if (r.void === true) { out.void++; continue; }
    if (!finite(r.actual) || !finite(r.line)) { out.missing++; continue; }
    out[r.actual > r.line ? "over" : r.actual < r.line ? "under" : "push"]++;
  }
  const n = out.over + out.under + out.push;
  return { ...out, graded: n, overRate: n ? out.over / n : null, underRate: n ? out.under / n : null, pushRate: n ? out.push / n : null };
}

/* ---------------------------------------------------------------- model vs market */

export type DiscrepancyRow = {
  playerId: string; gameId: string; prop: string; bookmaker: string;
  projection: number; line: number; validationMae: number;
  eligible?: boolean; established?: boolean; capturedAt: string; kickoff: string;
};

export type Discrepancy = DiscrepancyRow & { gap: number; score: number; direction: "over" | "under" };

/**
 * Rank projection-versus-line gaps in units of the model's validation MAE.
 *
 * The score is a standardized discrepancy, not an expected return. Stale, ineligible, unestablished
 * and already-started rows are dropped rather than ranked, and the widest gap per player/game/prop
 * wins so one market cannot be counted twice.
 */
export function rankDiscrepancies(rows: readonly DiscrepancyRow[], now = Date.now(), maxAgeMs = 3_600_000): Discrepancy[] {
  if (!finite(now) || !finite(maxAgeMs) || maxAgeMs <= 0) throw new RangeError("Invalid clock");
  const chosen = new Map<string, Discrepancy>();
  for (const r of rows) {
    const at = Date.parse(r.capturedAt);
    const start = Date.parse(r.kickoff);
    if (!r.established || r.eligible !== true || !isKnownProp(r.prop) || !r.playerId || !r.gameId || !r.bookmaker) continue;
    if (!finite(r.projection) || !finite(r.line) || !finite(r.validationMae) || r.validationMae <= 0) continue;
    if (!finite(at) || !finite(start) || at > now || now - at > maxAgeMs || now >= start || at >= start) continue;
    const gap = r.projection - r.line;
    if (gap === 0) continue;
    const score = Math.abs(gap) / r.validationMae;
    const item: Discrepancy = { ...r, gap, score, direction: gap > 0 ? "over" : "under" };
    const key = JSON.stringify([r.playerId, r.gameId, r.prop]);
    const old = chosen.get(key);
    if (!old || score > old.score || (score === old.score && at > Date.parse(old.capturedAt))) chosen.set(key, item);
  }
  return [...chosen.values()]
    .sort((a, b) => b.score - a.score || a.gameId.localeCompare(b.gameId) || a.playerId.localeCompare(b.playerId) || a.prop.localeCompare(b.prop))
    .slice(0, 10);
}

/* ---------------------------------------------------------------- parlay research */

export type ParlayLeg = {
  playerId: string; gameId: string; prop: string; line: number; side: "over" | "under";
  probabilities: { over: number; under: number; push: number }; custom?: boolean;
};

export type ParlayEstimate = {
  allWin: number; noLoss: number; allPush: number; atLeastOneLoss: number;
  atLeastOnePushAndNoLoss: number; warnings: string[];
};

/**
 * Marginal, independence-based parlay arithmetic for research only.
 *
 * Legs must carry the default model's calibrated probabilities: a customised leg is rejected rather
 * than combined, because switched-off factors have no calibrated probabilities at all. The result is
 * explicitly not a payout probability and no correlation is modelled.
 */
export function independentParlay(legs: readonly ParlayLeg[]): ParlayEstimate {
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > 20) throw new RangeError("1-20 legs required");
  const keys = new Set<string>();
  const games = new Set<string>();
  const players = new Set<string>();
  const warnings = new Set<string>(["Independence is an assumption, including across games. Not a payout probability."]);
  let allWin = 1;
  let noLoss = 1;
  let allPush = 1;
  for (const l of legs) {
    if (!l.playerId || !l.gameId || !isKnownProp(l.prop) || !finite(l.line) || !["over", "under"].includes(l.side) || l.custom === true) {
      throw new RangeError("Invalid or customized leg");
    }
    const key = JSON.stringify([l.playerId, l.gameId, l.prop]);
    if (keys.has(key)) throw new RangeError("Duplicate or conflicting market");
    keys.add(key);
    if (games.has(l.gameId)) warnings.add("Same-game correlation is not modelled.");
    games.add(l.gameId);
    if (players.has(l.playerId)) warnings.add("Same-player correlation is not modelled.");
    players.add(l.playerId);
    const p = l.probabilities;
    const valid = p && (["over", "under", "push"] as const).every((k) => finite(p[k]) && p[k] >= 0 && p[k] <= 1) && Math.abs(p.over + p.under + p.push - 1) <= 1e-8;
    if (!valid) throw new RangeError("Invalid default probabilities");
    const win = p[l.side];
    allWin *= win;
    noLoss *= win + p.push;
    allPush *= p.push;
  }
  return { allWin, noLoss, allPush, atLeastOneLoss: 1 - noLoss, atLeastOnePushAndNoLoss: Math.max(0, noLoss - allWin), warnings: [...warnings] };
}

/* ---------------------------------------------------------------- credit guard */

export type ReserveQuery = { remaining: number; monthlySpent: number; monthlyCap: number; estimatedCost: number; reserve?: number };

/**
 * The supplied fail-closed credit predicate.
 *
 * Returns false for any non-integer, negative or non-finite input and for a zero-cost request, so a
 * bad provider header disables spending instead of authorising it. The durable reservation lives in
 * `budget.ts`; this is the pure decision it is built on.
 */
export function canReserve({ remaining, monthlySpent, monthlyCap, estimatedCost, reserve = 100 }: ReserveQuery): boolean {
  const parts = [remaining, monthlySpent, monthlyCap, estimatedCost, reserve];
  if (!parts.every((x) => Number.isSafeInteger(x) && x >= 0) || estimatedCost === 0) return false;
  return remaining - estimatedCost >= reserve && monthlySpent + estimatedCost <= monthlyCap;
}
