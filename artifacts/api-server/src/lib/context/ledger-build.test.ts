import test from "node:test";
import assert from "node:assert/strict";
import {
  LEDGER_STAT_KEYS, applyPlay, buildLedgerRow, isPlayEligible, makeLedger, mismatchesFor, overtimeContributions, playsFor, sumsFor, validMap,
  type PlayInput,
} from "./ledger-build";

const base = (over: Partial<PlayInput> = {}): PlayInput => ({
  gameId: "2026_01_DEN_PIT", playId: 1, quarter: 1, playType: "run",
  playDeleted: 0, twoPoint: 0, passAttempt: 0, rushAttempt: 0, sack: 0, completePass: 0,
  passerId: null, receiverId: null, rusherId: null,
  passingYards: 0, receivingYards: 0, rushingYards: 0,
  lateralReceiverId: null, lateralReceivingYards: 0, lateralRusherId: null, lateralRushingYards: 0,
  ...over,
});
const completed = new Set(["2026_01_DEN_PIT"]);

const zeros = () => Object.fromEntries(LEDGER_STAT_KEYS.map((k) => [k, 0]));

test("a play is skipped when uncompleted, quarterless, deleted, a two-point try or a no-play", () => {
  assert.equal(isPlayEligible(base(), completed), true);
  assert.equal(isPlayEligible(base({ gameId: "2026_01_XXX_YYY" }), completed), false);
  assert.equal(isPlayEligible(base({ quarter: null }), completed), false);
  assert.equal(isPlayEligible(base({ playDeleted: 1 }), completed), false);
  assert.equal(isPlayEligible(base({ twoPoint: 1 }), completed), false);
  assert.equal(isPlayEligible(base({ playType: "no_play" }), completed), false);
});

test("rush, pass and catch contributions aggregate into the six statistics", () => {
  const led = makeLedger();
  applyPlay(led, base({ playId: 1, rushAttempt: 1, rusherId: "RB1", rushingYards: 7 }));
  applyPlay(led, base({ playId: 2, passAttempt: 1, completePass: 1, passerId: "QB1", receiverId: "WR1", passingYards: 12, receivingYards: 12 }));
  assert.deepEqual(sumsFor(playsFor(led, "2026_01_DEN_PIT", "RB1")), { ...zeros(), rushing_yards: 7, carries: 1 });
  assert.deepEqual(sumsFor(playsFor(led, "2026_01_DEN_PIT", "QB1")), { ...zeros(), passing_yards: 12, attempts: 1 });
  assert.deepEqual(sumsFor(playsFor(led, "2026_01_DEN_PIT", "WR1")), { ...zeros(), receiving_yards: 12, receptions: 1 });
});

test("a sack is not a passing attempt, and laterals count yards but not the count", () => {
  const led = makeLedger();
  applyPlay(led, base({ playId: 1, passAttempt: 1, sack: 1, passerId: "QB1", passingYards: -8 }));
  assert.deepEqual(sumsFor(playsFor(led, "2026_01_DEN_PIT", "QB1")), zeros());
  applyPlay(led, base({ playId: 2, rushAttempt: 1, rusherId: "RB1", rushingYards: 5, lateralRusherId: "RB2", lateralRushingYards: 3 }));
  assert.deepEqual(sumsFor(playsFor(led, "2026_01_DEN_PIT", "RB2")), { ...zeros(), rushing_yards: 3 });
});

test("plays are ordered by play id then family", () => {
  const led = makeLedger();
  applyPlay(led, base({ playId: 2, completePass: 1, receiverId: "WR1", receivingYards: 4 }));
  applyPlay(led, base({ playId: 1, rushAttempt: 1, rusherId: "WR1", rushingYards: 2 }));
  assert.deepEqual(playsFor(led, "2026_01_DEN_PIT", "WR1").map((p) => [p.playId, p.family]), [[1, "rush"], [2, "receive"]]);
});

test("validity requires a completed, covered game whose official value equals the reconstruction", () => {
  const official = { ...zeros(), rushing_yards: 7, carries: 1 };
  const sums = { ...zeros(), rushing_yards: 7, carries: 1 };
  assert.deepEqual(validMap(official, sums, true, true), Object.fromEntries(Object.keys(official).map((k) => [k, true])));
  assert.equal(validMap(official, { ...sums, rushing_yards: 5 }, true, true).rushing_yards, false);
  assert.equal(validMap(official, sums, true, false).carries, false);
  assert.equal(validMap(official, sums, false, true).carries, false);
});

test("a row is only fully valid when every statistic reconciles, and mismatches are listed", () => {
  const led = makeLedger();
  applyPlay(led, base({ playId: 1, rushAttempt: 1, rusherId: "RB1", rushingYards: 6 }));
  const plays = playsFor(led, "2026_01_DEN_PIT", "RB1");
  const official = { ...zeros(), rushing_yards: 6, carries: 1 };
  const row = buildLedgerRow({ gameId: "2026_01_DEN_PIT", playerId: "RB1", official, plays, gameCompleted: true, gameCovered: true });
  assert.equal(row.allStatsValid, true);
  assert.equal(row.playCount, 1);
  assert.equal(overtimeContributions(plays), 0);
  const bad = buildLedgerRow({ gameId: "2026_01_DEN_PIT", playerId: "RB1", official: { ...official, rushing_yards: 9 }, plays, gameCompleted: true, gameCovered: true });
  assert.equal(bad.allStatsValid, false);
  assert.deepEqual(mismatchesFor(bad, sumsFor(plays)), [{ gameId: "2026_01_DEN_PIT", playerId: "RB1", stat: "rushing_yards", official: 9, reconstructed: 6 }]);
});

test("overtime plays are counted from the quarter", () => {
  const led = makeLedger();
  applyPlay(led, base({ playId: 1, quarter: 5, rushAttempt: 1, rusherId: "RB1", rushingYards: 3 }));
  assert.equal(overtimeContributions(playsFor(led, "2026_01_DEN_PIT", "RB1")), 1);
});
