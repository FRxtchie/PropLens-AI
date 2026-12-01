/**
 * Startup waiting and wake-up decisions for the prediction engine, kept free of process and database
 * imports so they can be unit-tested.
 *
 * On an Autoscale deployment, CPU is allocated mainly while requests are being served. An engine that
 * starts loading after the server begins listening can therefore take far longer, in wall-clock time,
 * than it does on an always-on machine. A slow load is not a failure. The engine is abandoned only when
 * its process exits or when a generous hard ceiling passes, never at the first soft deadline.
 */

export type StartupOutcome = "ready" | "exited" | "abandoned";

export type WaitForEngineOptions = {
  /** Resolves true once the engine answers its health check. */
  probe: () => Promise<boolean>;
  /** False once the engine process has exited. */
  isAlive: () => boolean;
  /** After this many milliseconds a warning is logged and the wait continues. */
  softMs: number;
  /** After this many milliseconds a still-loading engine is given up on. */
  hardMs: number;
  intervalMs: number;
  onSoftDeadline?: (elapsedMs: number) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** Waits for a starting engine without killing one that is simply loading slowly. */
export async function waitForEngine(opts: WaitForEngineOptions): Promise<StartupOutcome> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  let warned = false;
  for (;;) {
    if (!opts.isAlive()) return "exited";
    if (await opts.probe()) return "ready";
    if (!opts.isAlive()) return "exited";
    const elapsed = now() - started;
    if (elapsed >= opts.hardMs) return "abandoned";
    if (!warned && elapsed >= opts.softMs) {
      warned = true;
      opts.onSoftDeadline?.(elapsed);
    }
    await sleep(opts.intervalMs);
  }
}

export type EngineSnapshotState = {
  state: "disabled" | "stopped" | "starting" | "ready" | "unavailable";
  /** True while an engine process exists. */
  running: boolean;
  /** True while a start attempt (dependency check, snapshot export or load) is in progress. */
  starting: boolean;
};

/**
 * Whether an incoming request should trigger a new start attempt.
 *
 * A stopped or failed engine with no process is started again on demand, at most once per cooldown,
 * so a deployment that lost its engine recovers on the next visit instead of staying down until a
 * republish. A disabled, running or already-starting engine is left alone.
 */
export function shouldWakeEngine(s: EngineSnapshotState, lastAttemptAt: number | null, now: number, cooldownMs: number): boolean {
  if (s.state === "disabled" || s.state === "ready" || s.running || s.starting) return false;
  if (lastAttemptAt !== null && now - lastAttemptAt < cooldownMs) return false;
  return true;
}

/** The message shown while the engine is still loading. */
export const LOADING_REASON = "The prediction engine is loading the models and the latest statistics snapshot. This can take a minute or two after the site wakes up; please retry shortly.";
