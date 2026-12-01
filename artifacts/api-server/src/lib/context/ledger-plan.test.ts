import test from "node:test";
import assert from "node:assert/strict";
import { ledgerContentHash, planLedger, type LedgerContent } from "./ledger-plan";

const row = (gameId: string, playerId: string, plays: number[], official: Record<string, number> = { rushing_yards: 10 }): LedgerContent => ({
  gameId, playerId, official, valid: { rushing_yards: true }, plays: plays.map((y) => ({ family: "rush", playId: `p${y}`, quarter: 1, yards: y, count: 1 })),
});

test("a stable hash ignores key order and reconciles identical content", () => {
  const a = row("g1", "p1", [3, 4]);
  const b = row("g1", "p1", [3, 4]);
  assert.equal(ledgerContentHash(a), ledgerContentHash(b));
  assert.notEqual(ledgerContentHash(a), ledgerContentHash(row("g1", "p1", [4, 3])));
});

test("a new game is inserted and an unchanged one is left alone", () => {
  const existing = new Map<string, string | null>();
  const first = row("g1", "p1", [5]);
  existing.set("g1|p1", ledgerContentHash(first));
  const plan = planLedger(existing, [first, row("g2", "p1", [7])]);
  assert.equal(plan.insert.length, 1);
  assert.equal(plan.insert[0].gameId, "g2");
  assert.equal(plan.update.length, 0);
  assert.equal(plan.unchanged, 1);
});

test("a corrected source record is an update, not an insert", () => {
  const existing = new Map<string, string | null>([["g1|p1", ledgerContentHash(row("g1", "p1", [5]))]]);
  const plan = planLedger(existing, [row("g1", "p1", [5, 9])]);
  assert.equal(plan.insert.length, 0);
  assert.equal(plan.update.length, 1);
  assert.equal(plan.unchanged, 0);
});

test("a row stored before the hash column existed is rewritten once", () => {
  const existing = new Map<string, string | null>([["g1|p1", null]]);
  const plan = planLedger(existing, [row("g1", "p1", [5])]);
  assert.equal(plan.insert.length, 0);
  assert.equal(plan.update.length, 1);
});

test("rows missing upstream are never scheduled for deletion", () => {
  const existing = new Map<string, string | null>([["g9|p9", "deadbeef"]]);
  const plan = planLedger(existing, [row("g1", "p1", [5])]);
  assert.deepEqual(Object.keys(plan).sort(), ["insert", "unchanged", "update"]);
  assert.equal(plan.insert.length, 1);
});
