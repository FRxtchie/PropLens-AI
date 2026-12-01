import test from "node:test";
import assert from "node:assert/strict";
import { rankBestBets } from "./best-bets-ranking";

const now = Date.parse("2026-11-29T18:00:00.000Z");
const future = "2026-11-30T01:20:00.000Z";
const fresh = "2026-11-29T17:30:00.000Z";
const row = (overrides: Record<string, unknown> = {}) => ({
  quoteId: "q1", playerId: "p1", gameId: "g1", prop: "rushing_yards", bookmaker: "book",
  projection: 80, line: 60, validationMae: 20, eligible: true, established: true,
  capturedAt: fresh, kickoff: future, ...overrides,
});

test("ranks over and under gaps in normalized units across all six categories", () => {
  const rows = [
    row({ quoteId: "rush-over", projection: 80, line: 60, validationMae: 20 }),
    row({ quoteId: "reception-under", prop: "receptions", projection: 4, line: 7, validationMae: 1.5 }),
    row({ quoteId: "pass-over", prop: "passing_yards", projection: 250, line: 210, validationMae: 64 }),
    row({ quoteId: "rush-attempts", prop: "carries", projection: 18, line: 14, validationMae: 3.6 }),
    row({ quoteId: "receiving-over", prop: "receiving_yards", projection: 80, line: 50, validationMae: 21 }),
    row({ quoteId: "pass-attempts", prop: "attempts", projection: 35, line: 27, validationMae: 8 }),
  ];
  const ranked = rankBestBets(rows as never, {}, now);
  assert.equal(ranked.length, 6);
  assert.equal(ranked[0]!.playerId, "p1");
  assert.equal(ranked[0]!.prop, "receptions");
  assert.equal(ranked[0]!.direction, "under");
  assert.ok(ranked.some((r) => r.prop === "rushing_yards" && r.direction === "over"));
  assert.ok(ranked.some((r) => r.prop === "receiving_yards"));
  assert.ok(ranked.some((r) => r.prop === "passing_yards"));
  assert.ok(ranked.some((r) => r.prop === "carries"));
  assert.ok(ranked.some((r) => r.prop === "attempts"));
});

test("filters categories and direction before the ten-result cutoff", () => {
  const rows = Array.from({ length: 12 }, (_, i) => row({
    quoteId: `quote-${i}`, playerId: `player-${i}`, prop: i < 11 ? "receptions" : "carries",
    projection: 8 + i, line: 5, validationMae: 1.5, capturedAt: fresh,
  }));
  assert.equal(rankBestBets(rows as never, { prop: "receptions", direction: "over" }, now).length, 10);
  assert.equal(rankBestBets(rows as never, { prop: "carries" }, now).length, 1);
  assert.equal(rankBestBets(rows as never, { direction: "under" }, now).length, 0);
});

test("drops missing, stale, post-kickoff and non-established quotes", () => {
  const ranked = rankBestBets([
    row({ quoteId: "missing-line", line: Number.NaN }),
    row({ quoteId: "stale", capturedAt: "2026-11-29T16:00:00.000Z" }),
    row({ quoteId: "started", kickoff: "2026-11-29T17:00:00.000Z" }),
    row({ quoteId: "unestablished", established: false }),
  ] as never, {}, now);
  assert.equal(ranked.length, 0);
  assert.deepEqual(rankBestBets([], {}, now), []);
});

test("opposite book thresholds never create two results for one player-game-category market", () => {
  const rows = [
    row({ quoteId: "over-at-book-a", bookmaker: "a", line: 50 }),
    row({ quoteId: "under-at-book-b", bookmaker: "b", line: 100 }),
  ];
  const ranked = rankBestBets(rows as never, {}, now);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0]!.quoteId, "over-at-book-a");
  const under = rankBestBets(rows as never, { direction: "under" }, now);
  assert.equal(under.length, 1);
  assert.equal(under[0]!.quoteId, "under-at-book-b");
});
