import test from "node:test";
import assert from "node:assert/strict";
import {
  anchoredProjection, factorState, displayValue, resolveLine, fallbackProjection,
  anchoredProbabilities, ANCHORED_FACTOR_KEYS, REMOVED_FROM_ANCHOR, NEUTRAL_BAND, QUOTE_MAX_AGE_MS,
} from "./anchored";

const factors = [
  { key: "playing_time_opportunities", adjustment: 0.1 },
  { key: "opposing_defense", adjustment: 0.15 },
  { key: "experience", adjustment: 0.2 },
  { key: "team_offense", adjustment: -0.3 },
  { key: "depth_chart_history", adjustment: null },
  { key: "injury_history", adjustment: 0 },
  { key: "teammate_injury_history", adjustment: 0 },
  { key: "home_away_rest", adjustment: 0.05 },
];

// ----------------------------------------------------------------------------------- the anchor

test("with every factor off the custom projection is the line exactly", () => {
  assert.equal(ANCHORED_FACTOR_KEYS.length, 8);
  assert.equal(ANCHORED_FACTOR_KEYS.includes(REMOVED_FROM_ANCHOR as never), false);
  const allSupplied = factors.map((f) => f.key);
  const p = anchoredProjection({ prop: "rushing_yards", line: 250.5, factors, disabled: allSupplied });
  // Bit-for-bit equality: no rounding or floating-point cancellation may leave a residue at the anchor.
  assert.equal(p.customProjection, 250.5);
  assert.equal(p.lineToProjection, 0);
  const q = anchoredProjection({ prop: "passing_yards", line: 0.1, factors: [{ key: "home_away_rest", adjustment: 0.1 }, { key: "playing_time_opportunities", adjustment: 0.2 }], disabled: ["home_away_rest", "playing_time_opportunities"] });
  assert.equal(q.customProjection, 0.1);
});

test("the default projection does not move when individual factors are toggled", () => {
  const base = anchoredProjection({ prop: "rushing_yards", line: 40, factors });
  for (const key of ["home_away_rest", "team_offense", "playing_time_opportunities"]) {
    const off = anchoredProjection({ prop: "rushing_yards", line: 40, factors, disabled: [key] });
    assert.equal(off.defaultProjection, base.defaultProjection, "the default is all-factors-on regardless of toggles");
    assert.notEqual(off.customProjection, base.customProjection, "the custom projection reflects the toggle");
  }
});

test("the custom projection is the line plus only the enabled adjustments", () => {
  const p = anchoredProjection({ prop: "rushing_yards", line: 40, factors, disabled: ["home_away_rest"] });
  assert.ok(Math.abs(p.customProjection - (40 + 0.1 + 0.15 + 0.2 - 0.3)) < 1e-9);
  assert.ok(Math.abs(p.lineToProjection - (p.customProjection - 40)) < 1e-12);
  const all = anchoredProjection({ prop: "rushing_yards", line: 40, factors });
  assert.ok(Math.abs(all.defaultProjection - (40 + 0.1 + 0.15 + 0.2 - 0.3 + 0.05)) < 1e-9);
  assert.equal(all.customProjection, all.defaultProjection, "with nothing disabled the custom equals the default");
});

test("an unavailable factor contributes nothing rather than a fabricated zero-effect value", () => {
  const p = anchoredProjection({ prop: "receiving_yards", line: 60, factors: [{ key: "depth_chart_history", adjustment: null }, { key: "playing_time_opportunities", adjustment: 4 }] });
  const depth = p.factors.find((f) => f.key === "depth_chart_history")!;
  assert.equal(depth.state, "unavailable");
  assert.equal(depth.active, false);
  assert.equal(depth.adjustment, 0);
  assert.equal(p.customProjection, 64, "only the available adjustment moves the line");
});

// ----------------------------------------------------------------------------------- factor rules

test("recent production and the market are absorbed by the anchor and rejected as factors", () => {
  assert.throws(() => anchoredProjection({ prop: "rushing_yards", line: 40, factors: [{ key: REMOVED_FROM_ANCHOR, adjustment: 3 }] }), /absorbed by the anchor/);
  assert.throws(() => anchoredProjection({ prop: "rushing_yards", line: 40, factors: [{ key: "market", adjustment: 1 }] }), /absorbed by the anchor/);
});

test("an unknown factor key is rejected, so a factor cannot enter under a second name", () => {
  assert.throws(() => anchoredProjection({ prop: "rushing_yards", line: 40, factors: [{ key: "nonsense", adjustment: 1 }] }), /Unsupported anchored factor/);
  assert.throws(() => anchoredProjection({ prop: "rushing_yards", line: 40, factors: [{ key: "playing_time_opportunities", adjustment: 1 }, { key: "playing_time_opportunities", adjustment: 2 }] }), /Duplicate factor/);
});

test("a non-finite line and a disable of an unsupplied factor are rejected", () => {
  assert.throws(() => anchoredProjection({ prop: "rushing_yards", line: Number.NaN, factors }), /finite/);
  assert.throws(() => anchoredProjection({ prop: "rushing_yards", line: 40, factors, disabled: ["experience", "unknown_factor"] }), /not supplied/);
});

test("an adjustment smaller than half the display step reads as neutral, never as a gain", () => {
  assert.equal(factorState(null), "unavailable");
  assert.equal(factorState(Number.NaN), "unavailable");
  assert.equal(factorState(NEUTRAL_BAND / 2), "neutral");
  assert.equal(factorState(-NEUTRAL_BAND / 2), "neutral");
  assert.equal(factorState(NEUTRAL_BAND), "positive");
  assert.equal(factorState(-0.4), "negative");
});

test("count statistics are floored at zero for display only", () => {
  assert.equal(displayValue(-3, "carries"), 0);
  assert.equal(displayValue(2.5, "receptions"), 2.5);
  assert.equal(displayValue(-3, "rushing_yards"), -3, "a yards decomposition keeps its negative value");
});

// ----------------------------------------------------------------------------------- line provenance

test("a manually entered line is distinguished from an actual quote", () => {
  const manual = resolveLine({ manualLine: 250.5, quote: { line: 249.5, capturedAt: new Date().toISOString(), kickoff: new Date(Date.now() + 6e6).toISOString() } });
  assert.equal(manual.kind, "manual");
  assert.equal(manual.quote, false);
  assert.equal(manual.value, 250.5, "the entered line takes precedence");
  assert.match(manual.label, /not a sportsbook quote/);
});

test("a quote past its freshness window or taken at kickoff is flagged stale", () => {
  const now = Date.parse("2026-11-29T12:00:00.000Z");
  const kickoff = "2026-11-29T18:00:00.000Z";
  const fresh = resolveLine({ quote: { line: 40, capturedAt: "2026-11-29T11:30:00.000Z", kickoff }, now });
  assert.equal(fresh.stale, false);
  assert.equal(fresh.quote, true);
  assert.equal(fresh.label, "Sportsbook line");
  const old = resolveLine({ quote: { line: 40, capturedAt: "2026-11-29T09:00:00.000Z", kickoff }, now });
  assert.equal(old.stale, true);
  assert.match(old.label, /stale/);
  assert.ok(QUOTE_MAX_AGE_MS === 3_600_000);
  const atKickoff = resolveLine({ quote: { line: 40, capturedAt: "2026-11-29T18:30:00.000Z", kickoff }, now: Date.parse("2026-11-29T18:31:00.000Z") });
  assert.equal(atKickoff.stale, true, "a value captured at or after kickoff is not a pregame quote");
});

test("no line at all is an explicit none state, not a zero", () => {
  const none = resolveLine({});
  assert.equal(none.kind, "none");
  assert.equal(none.value, null);
});

// ----------------------------------------------------------------------------------- fallback

test("the independent model remains the fallback when no line exists or the anchor is unavailable", () => {
  const noLine = fallbackProjection({ line: resolveLine({}), independent: 42 });
  assert.equal(noLine.projection, 42);
  assert.equal(noLine.source, "independent");
  const unapproved = fallbackProjection({ line: resolveLine({ manualLine: 40 }), anchored: null, independent: 42 });
  assert.equal(unapproved.projection, 42);
  assert.equal(unapproved.source, "independent");
  const anchored = fallbackProjection({ line: resolveLine({ manualLine: 40 }), anchored: 41, independent: 42 });
  assert.equal(anchored.projection, 41);
  assert.equal(anchored.source, "anchored");
});

test("the anchored and custom paths never carry a probability", () => {
  assert.equal(anchoredProbabilities(), null);
  assert.equal(anchoredProjection({ prop: "rushing_yards", line: 40, factors }).probabilities, null);
});

test("reset restores all available factors without changing the anchor", () => {
  const initial = anchoredProjection({ prop: "carries", line: 17.5, factors });
  const off = anchoredProjection({ prop: "carries", line: 17.5, factors, disabled: factors.map(f => f.key) });
  const reset = anchoredProjection({ prop: "carries", line: off.line, factors, disabled: [] });
  assert.equal(off.customProjection, 17.5);
  assert.deepEqual(reset, initial);
});

test("future or malformed quote timestamps cannot be called current", () => {
  const now = Date.parse("2026-11-30T10:00:00Z");
  for (const capturedAt of ["not-a-date", "2026-12-01T10:00:00Z"]) {
    assert.equal(resolveLine({quote:{line:50.5,capturedAt,kickoff:"2026-12-04T01:15:00Z"},now}).stale,true);
  }
});
