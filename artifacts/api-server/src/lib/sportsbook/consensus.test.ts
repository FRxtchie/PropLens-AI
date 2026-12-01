import test from "node:test";
import assert from "node:assert/strict";
import { consensusLine, freshness, groupByThreshold, isDisplayable, median, modelGap, priceAtThreshold } from "./consensus";

test("median handles odd, even and empty input and ignores missing values", () => {
  assert.equal(median([3]), 3);
  assert.equal(median([1, 3]), 2);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([null, undefined, 4]), 4);
  assert.equal(median([]), null);
  assert.equal(median([null]), null);
});

test("lines are grouped by threshold and prices are compared only within a threshold", () => {
  const groups = groupByThreshold([
    { bookmaker: "betmgm", line: 236.5, overOdds: -115, underOdds: -105, capturedAt: "2025-09-05T21:55:39.000Z" },
    { bookmaker: "draftkings", line: 236.5, overOdds: -125, underOdds: -105, capturedAt: "2025-09-05T21:50:00.000Z" },
    { bookmaker: "fanduel", line: 240.5, overOdds: -110, underOdds: -120, capturedAt: "2025-09-05T21:40:00.000Z" },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.line), [236.5, 240.5]);
  assert.equal(groups[0]!.bookCount, 2);
  assert.equal(groups[0]!.overOdds, -120);
  assert.equal(groups[1]!.overOdds, -110);
  assert.deepEqual(groups[0]!.books.map((b) => b.bookmaker), ["betmgm", "draftkings"]);
});

test("a line without a number is dropped, not defaulted to zero", () => {
  const groups = groupByThreshold([{ bookmaker: "betmgm", line: null, overOdds: -110, underOdds: -110, capturedAt: null }]);
  assert.equal(groups.length, 0);
  assert.equal(consensusLine([{ bookmaker: "betmgm", line: null, overOdds: null, underOdds: null, capturedAt: null }]), null);
});

test("the consensus threshold is the median across books and its price comes from that threshold", () => {
  const lines = [
    { bookmaker: "betmgm", line: 236.5, overOdds: -115, underOdds: -105, capturedAt: null },
    { bookmaker: "draftkings", line: 237.5, overOdds: -108, underOdds: -112, capturedAt: null },
    { bookmaker: "fanduel", line: 240.5, overOdds: -110, underOdds: -120, capturedAt: null },
  ];
  assert.equal(consensusLine(lines), 237.5);
  const price = priceAtThreshold(lines, 236.5);
  assert.equal(price.overOdds, -115);
  assert.equal(price.books, 1);
  assert.deepEqual(priceAtThreshold(lines, 999), { overOdds: null, underOdds: null, books: 0 });
});

test("freshness separates fresh, stale and missing and never assumes a missing stamp is fresh", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const hour = 3_600_000;
  assert.equal(freshness("2026-11-29T11:30:00Z", now, hour), "fresh");
  assert.equal(freshness("2026-11-29T09:00:00Z", now, hour), "stale");
  assert.equal(freshness(null, now, hour), "missing");
  assert.equal(freshness("rubbish", now, hour), "missing");
  assert.equal(freshness("2026-11-29T13:00:00Z", now, hour), "stale");
  assert.equal(isDisplayable("2026-11-29T09:00:00Z", now, hour), false);
});

test("the model gap is signed, normalised by the validation error and flagged inside the noise", () => {
  const over = modelGap(250, 240, 20);
  assert.equal(over.gap, 10);
  assert.equal(over.direction, "over");
  assert.equal(over.score, 0.5);
  assert.equal(over.withinValidationNoise, true);
  const under = modelGap(220, 240, 10);
  assert.equal(under.direction, "under");
  assert.equal(under.score, 2);
  assert.equal(under.withinValidationNoise, false);
  const level = modelGap(240, 240, 10);
  assert.equal(level.direction, "level");
  assert.equal(level.score, null);
  const unknown = modelGap(250, 240, null);
  assert.equal(unknown.score, null);
  assert.equal(unknown.withinValidationNoise, true);
});
