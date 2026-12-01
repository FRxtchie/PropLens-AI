import test from "node:test";
import assert from "node:assert/strict";
import { MARKETS, canReserve, historicalComparison, independentParlay, marketForProp, propForMarket, rankDiscrepancies } from "./research-math";
import type { ParlayLeg } from "./research-math";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9);
const leg: ParlayLeg = { playerId: "p", gameId: "g", prop: "receptions", line: 5, side: "over", probabilities: { over: 0.5, under: 0.4, push: 0.1 } };

test("historical grading separates missing, void and push and keeps genuine zeros", () => {
  const r = historicalComparison([{ actual: 0, line: 0 }, { actual: 2, line: 1 }, { actual: 0, line: 1 }, { actual: null, line: 0 }, { void: true, actual: 3, line: 2 }]);
  assert.deepEqual([r.over, r.under, r.push, r.missing, r.void, r.graded], [1, 1, 1, 1, 1, 3]);
  near(r.overRate!, 1 / 3);
  assert.equal(historicalComparison([]).overRate, null);
});

test("a missing line is never counted as a loss", () => {
  const r = historicalComparison([{ actual: 40, line: null }, { actual: null, line: 40 }]);
  assert.equal(r.missing, 2);
  assert.equal(r.under, 0);
  assert.equal(r.graded, 0);
  assert.equal(r.overRate, null);
});

test("the six modelled props map onto the documented provider markets", () => {
  assert.deepEqual(MARKETS, {
    rushing_yards: "player_rush_yds",
    receiving_yards: "player_reception_yds",
    passing_yards: "player_pass_yds",
    receptions: "player_receptions",
    carries: "player_rush_attempts",
    attempts: "player_pass_attempts",
  });
  assert.equal(marketForProp("receiving_yards"), "player_reception_yds");
  assert.equal(propForMarket("player_rush_attempts"), "carries");
  assert.equal(propForMarket("player_anytime_td"), null);
  assert.equal(marketForProp("touchdowns"), null);
});

test("independence product and pushes are reported separately", () => {
  const r = independentParlay([leg, { ...leg, playerId: "q" }]);
  near(r.allWin, 0.25);
  near(r.noLoss, 0.36);
  near(r.allPush, 0.01);
  near(r.atLeastOneLoss, 0.64);
  assert.ok(r.warnings.some((x) => x.includes("Same-game")));
});

test("same-player warning, duplicates and invalid inputs are rejected", () => {
  assert.ok(independentParlay([leg, { ...leg, prop: "receiving_yards" }]).warnings.some((x) => x.includes("Same-player")));
  assert.throws(() => independentParlay([leg, { ...leg, side: "under" }]));
  assert.throws(() => independentParlay([{ ...leg, custom: true }]));
  assert.throws(() => independentParlay([{ ...leg, probabilities: { over: 0.9, under: 0.9, push: 0 } }]));
  assert.throws(() => independentParlay([]));
});

test("gap ranking drops stale, ineligible and started rows and dedupes markets", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const r = { playerId: "p", gameId: "g", prop: "rushing_yards", bookmaker: "book", projection: 80, line: 60, validationMae: 20, eligible: true, established: true, capturedAt: "2026-11-28T11:30:00Z", kickoff: "2026-11-29T18:00:00Z" };
  const out = rankDiscrepancies([
    r,
    { ...r, line: 55 },
    { ...r, playerId: "q", prop: "receptions", projection: 4, line: 7, validationMae: 1.5 },
    { ...r, playerId: "stale", capturedAt: "2026-11-28T09:00:00Z" },
    { ...r, playerId: "out", eligible: false },
    { ...r, playerId: "started", kickoff: "2026-11-28T11:00:00Z", capturedAt: "2026-11-28T10:30:00Z" },
  ], now);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.playerId, "q");
  assert.equal(out[0]!.direction, "under");
  assert.equal(out[1]!.line, 55);
});

test("the credit reserve fails closed", () => {
  assert.equal(canReserve({ remaining: 472, monthlySpent: 28, monthlyCap: 200, estimatedCost: 20 }), true);
  assert.equal(canReserve({ remaining: 110, monthlySpent: 0, monthlyCap: 200, estimatedCost: 20 }), false);
  assert.equal(canReserve({ remaining: 472, monthlySpent: 190, monthlyCap: 200, estimatedCost: 20 }), false);
  assert.equal(canReserve({ remaining: NaN, monthlySpent: 0, monthlyCap: 200, estimatedCost: 20 }), false);
  assert.equal(canReserve({ remaining: 400, monthlySpent: 0, monthlyCap: 200, estimatedCost: 0 }), false);
});
