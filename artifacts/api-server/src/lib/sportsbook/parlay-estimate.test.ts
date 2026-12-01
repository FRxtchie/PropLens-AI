import test from "node:test";
import assert from "node:assert/strict";
import { cachedQuoteIssue } from "./parlay-validation";

const now = Date.parse("2026-11-29T21:30:00.000Z");
const kickoff = Date.parse("2026-11-30T01:20:00.000Z");

test("parlay market recheck accepts an unchanged fresh quote from the selected book", () => {
  assert.equal(cachedQuoteIssue({
    line: 221.5,
    capturedAt: new Date("2026-11-29T20:45:00.000Z"),
  }, 221.5, now, kickoff), null);
});

test("parlay market recheck never substitutes a changed threshold", () => {
  const issue = cachedQuoteIssue({
    line: 222.5,
    capturedAt: new Date("2026-11-29T21:20:00.000Z"),
  }, 221.5, now, kickoff);
  assert.match(issue ?? "", /changed/);
});

test("parlay market recheck rejects missing, stale, future and post-kickoff quotes", () => {
  assert.ok(cachedQuoteIssue(null, 221.5, now, kickoff));
  assert.match(cachedQuoteIssue({
    line: 221.5,
    capturedAt: new Date("2026-11-29T20:29:59.999Z"),
  }, 221.5, now, kickoff) ?? "", /one hour old/);
  assert.match(cachedQuoteIssue({
    line: 221.5,
    capturedAt: new Date("2026-11-29T21:31:00.000Z"),
  }, 221.5, now, kickoff) ?? "", /one hour old/);
  assert.match(cachedQuoteIssue({
    line: 221.5,
    capturedAt: new Date("2026-11-30T01:20:00.000Z"),
  }, 221.5, now, kickoff) ?? "", /one hour old/);
});
