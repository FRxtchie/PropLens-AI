import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldWakeEngine, waitForEngine } from "./startup";

/**
 * Startup of the prediction engine on a deployment.
 *
 * The published app once lost its engine because the supervisor killed it after 180 seconds of loading:
 * on Autoscale, CPU is allocated mainly during requests, so the same load that takes ~30 seconds on an
 * always-on machine ran past the deadline. The engine was then never started again. These tests pin
 * the corrected behaviour: a slow load is waited for, and a stopped engine is started again on demand.
 */

/** A fake clock: each sleep advances time instead of waiting. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

test("an engine that loads past the soft deadline is waited for, not killed", async () => {
  const c = clock();
  const warnings: number[] = [];
  const outcome = await waitForEngine({
    probe: async () => c.now() >= 600_000, // ready after ten minutes of wall-clock time
    isAlive: () => true,
    softMs: 180_000, hardMs: 1_800_000, intervalMs: 1_000,
    onSoftDeadline: (ms) => warnings.push(ms),
    ...c,
  });
  assert.equal(outcome, "ready");
  assert.equal(warnings.length, 1, "the slow load is logged exactly once");
  assert.ok(warnings[0]! >= 180_000);
});

test("an engine is abandoned only after the hard ceiling", async () => {
  const c = clock();
  const outcome = await waitForEngine({ probe: async () => false, isAlive: () => true, softMs: 180_000, hardMs: 1_800_000, intervalMs: 1_000, ...c });
  assert.equal(outcome, "abandoned");
  assert.ok(c.now() >= 1_800_000);
});

test("an engine that exits while loading is reported as exited immediately", async () => {
  const c = clock();
  let alive = true;
  const outcome = await waitForEngine({
    probe: async () => { if (c.now() >= 5_000) alive = false; return false; },
    isAlive: () => alive,
    softMs: 180_000, hardMs: 1_800_000, intervalMs: 1_000, ...c,
  });
  assert.equal(outcome, "exited");
  assert.ok(c.now() < 10_000);
});

test("a ready engine returns without waiting", async () => {
  const c = clock();
  assert.equal(await waitForEngine({ probe: async () => true, isAlive: () => true, softMs: 1, hardMs: 2, intervalMs: 1_000, ...c }), "ready");
  assert.equal(c.now(), 0);
});

test("a stopped or failed engine is started again on demand, at most once per cooldown", () => {
  const idle = { running: false, starting: false };
  assert.equal(shouldWakeEngine({ state: "stopped", ...idle }, null, 0, 60_000), true);
  assert.equal(shouldWakeEngine({ state: "unavailable", ...idle }, null, 0, 60_000), true);
  assert.equal(shouldWakeEngine({ state: "unavailable", ...idle }, 100_000, 130_000, 60_000), false, "within the cooldown");
  assert.equal(shouldWakeEngine({ state: "unavailable", ...idle }, 100_000, 160_000, 60_000), true, "after the cooldown");
});

test("a disabled, ready, running or already-starting engine is never started twice", () => {
  assert.equal(shouldWakeEngine({ state: "disabled", running: false, starting: false }, null, 0, 60_000), false);
  assert.equal(shouldWakeEngine({ state: "ready", running: true, starting: false }, null, 0, 60_000), false);
  assert.equal(shouldWakeEngine({ state: "unavailable", running: true, starting: false }, null, 0, 60_000), false, "a running engine that missed health checks is not replaced");
  assert.equal(shouldWakeEngine({ state: "starting", running: false, starting: true }, null, 0, 60_000), false);
});
