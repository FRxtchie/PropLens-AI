import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { readActive, snapshotDir } from "./snapshot";
import { refreshAndActivateSnapshot } from "./refresh";
import { predictionBaseUrl, predictionConfig, type PredictionConfig } from "./config";
import { serviceHealth } from "./client";
import { ensureWritableDir, probeEngineDeps, scratchDir, stageEngineDeps, withPythonPath } from "./python-env";
import { LOADING_REASON, shouldWakeEngine, waitForEngine } from "./startup";
import { logger } from "../logger";

/**
 * Process supervision for the private prediction engine.
 *
 * The engine is a long-running Python process that must load a snapshot before it can answer. This
 * module owns its whole lifecycle: it starts it, waits until it is genuinely ready, keeps watching it,
 * restarts it if it dies, and shuts it down cleanly. Nothing about the engine is allowed to take the
 * API down with it: if it cannot start, the API keeps serving and prediction routes say so.
 *
 * Two things a deployment package cannot carry are handled here rather than assumed. A `.gitignore`d
 * path is excluded from the package, so the development virtual environment's packages are staged into
 * a build output (repeated at startup if the build step did not run), and the generated snapshot
 * directory is rebuilt from this deployment's own database when it is empty.
 */

export type ServiceState = "disabled" | "stopped" | "starting" | "ready" | "unavailable";

export type PredictionStatus = {
  state: ServiceState;
  modelVersion: string | null;
  snapshotId: string | null;
  snapshotAt: string | null;
  /** Hours since the snapshot was exported, or null when nothing is loaded. */
  ageHours: number | null;
  /** The engine refuses projections once the snapshot is older than 48 hours. */
  stale: boolean;
  pid: number | null;
  port: number;
  startedAt: string | null;
  restarts: number;
  reason: string | null;
};

export const STALE_AFTER_HOURS = 48;

let child: ChildProcess | null = null;
let stopping = false;
let restarts = 0;
let healthTimer: NodeJS.Timeout | null = null;
let checkingHealth = false;
/** Consecutive failed health checks of a running engine; one slow answer is not an outage. */
let healthFailures = 0;
/** True after repeated failed health checks, so the watch keeps probing and can restore "ready". */
let healthDegraded = false;
/** The start attempt in progress, so concurrent wake-ups share one attempt. */
let startInFlight: Promise<PredictionStatus> | null = null;
let lastStartAttemptAt: number | null = null;
/** Why the supervisor itself stopped the engine; kept so the exit handler does not erase it. */
let abandonReason: string | null = null;
/** A request may wake a stopped engine at most this often. */
const WAKE_COOLDOWN_MS = 60_000;
const HEALTH_FAILURES_BEFORE_UNAVAILABLE = 3;
/** Set once per process so a failed staging attempt is not repeated on every restart. */
let depsStagingAttempted = false;
/** The snapshot directory the engine actually reads; the configured one unless that one is read-only. */
let engineSnapshotRoot: string | null = null;
let state: PredictionStatus = {
  state: "stopped", modelVersion: null, snapshotId: null, snapshotAt: null, ageHours: null, stale: false,
  pid: null, port: predictionConfig.port, startedAt: null, restarts: 0, reason: null,
};

const set = (patch: Partial<PredictionStatus>) => { state = { ...state, ...patch }; };

export const predictionStatus = (): PredictionStatus => ({ ...state });

/** Why the engine cannot run, or null when it can. Kept as a value so the API can explain itself. */
function blockers(cfg: PredictionConfig): string | null {
  if (!existsSync(cfg.python)) return `Python interpreter not found at ${cfg.python}. Set PROPLENS_PYTHON to an interpreter, or create the development environment with \`uv venv --python 3.13 prediction-service/.venv\`.`;
  if (!existsSync(cfg.entry)) return `Prediction engine not found at ${cfg.entry}.`;
  const deps = probeEngineDeps(cfg.python, cfg.pythonPath, 30_000);
  if (!deps.ok) return `The prediction engine's Python packages are not importable by ${cfg.python}: ${deps.detail}`;
  return null;
}

/** The site-packages directory of the development virtual environment, when one is present. */
function localSitePackages(venvPython: string): string | null {
  const lib = path.join(path.dirname(path.dirname(venvPython)), "lib");
  try {
    for (const entry of readdirSync(lib)) {
      const candidate = path.join(lib, entry, "site-packages");
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // no local environment
  }
  return null;
}

/**
 * Makes sure the interpreter can import the packages the engine needs.
 *
 * A deployment package excludes ignored paths, so the development virtual environment never reaches
 * production. The pinned packages are staged into a build output during the production build; when that
 * step did not run, this repeats it once at startup rather than reporting the engine permanently dead.
 */
async function ensureEngineDeps(cfg: PredictionConfig): Promise<{ pythonPath: string | null } | string> {
  if (probeEngineDeps(cfg.python, cfg.pythonPath, 30_000).ok) return { pythonPath: cfg.pythonPath };
  if (depsStagingAttempted) return `The prediction engine's Python packages are not importable by ${cfg.python}.`;
  depsStagingAttempted = true;

  const targets = [cfg.engineDepsDir];
  const scratch = await ensureWritableDir(scratchDir("engine-deps"));
  if (scratch) targets.push(path.join(scratch, "site-packages"));
  const source = localSitePackages(cfg.venvPython);

  for (const target of targets) {
    const writable = await ensureWritableDir(target);
    if (!writable) continue;
    logger.info({ target, source }, "staging the prediction engine's Python packages");
    const staged = stageEngineDeps({ target: writable, requirements: cfg.requirements, source, python: cfg.python, timeoutMs: 900_000 });
    if (!staged.ok) {
      logger.warn({ target, detail: staged.detail }, "could not stage the prediction engine's Python packages");
      continue;
    }
    if (probeEngineDeps(cfg.python, writable, 30_000).ok) {
      logger.info({ target, detail: staged.detail }, "prediction engine packages staged");
      return { pythonPath: writable };
    }
  }
  return `The prediction engine's Python packages are not importable by ${cfg.python}. Run \`pnpm --filter @workspace/api-server run stage:python\` and restart.`;
}

/** The snapshot the engine should load, or the reason it cannot be resolved. */
async function resolveSnapshot(cfg: PredictionConfig): Promise<{ root: string; id: string; dir: string; at: string } | string> {
  const roots = [engineSnapshotRoot, cfg.snapshotRoot].filter((r): r is string => !!r).filter((r, i, all) => all.indexOf(r) === i);
  const problems: string[] = [];
  for (const root of roots) {
    const active = await readActive(root);
    if (!active) { problems.push(`No active prediction snapshot in ${root}.`); continue; }
    const dir = snapshotDir(root, active.snapshotId);
    if (!existsSync(dir)) { problems.push(`Active snapshot ${active.snapshotId} is missing from ${root}.`); continue; }
    engineSnapshotRoot = root;
    return { root, id: active.snapshotId, dir, at: active.activatedAt };
  }
  return problems[0] ?? "No active prediction snapshot.";
}

/**
 * Ensures the engine has a snapshot to load, exporting and activating one from this deployment's own
 * database when none is present. This is the same export/validate/activate pipeline the CLI and the
 * daily update use, so a first startup cannot introduce a snapshot the rest of the app would not build.
 */
async function ensureSnapshot(cfg: PredictionConfig): Promise<{ root: string; id: string; dir: string; at: string } | string> {
  const existing = await resolveSnapshot(cfg);
  if (typeof existing !== "string") return existing;
  if (!cfg.snapshotBootstrap) return existing;

  const candidates = [engineSnapshotRoot, cfg.snapshotRoot, scratchDir("snapshots")].filter((r): r is string => !!r);
  const roots = candidates.filter((r, i, all) => all.indexOf(r) === i);
  let reason = existing;
  for (const root of roots) {
    const writable = await ensureWritableDir(root);
    if (!writable) {
      reason = `${existing} The snapshot directory ${root} is not writable in this environment.`;
      continue;
    }
    set({ state: "starting", reason: "No prediction snapshot was present, so one is being exported from the database." });
    logger.info({ root }, "exporting the first prediction snapshot for this deployment");
    let result: Awaited<ReturnType<typeof refreshAndActivateSnapshot>>;
    try {
      result = await refreshAndActivateSnapshot({ root });
    } catch (err) {
      reason = `Exporting a prediction snapshot into ${root} failed: ${err instanceof Error ? err.message : String(err)}`;
      logger.warn({ root, err }, "first prediction snapshot export failed");
      continue;
    }
    if (!result.ok || !result.snapshotId) {
      reason = `Exporting a prediction snapshot into ${root} failed: ${result.reason ?? "no snapshot was produced"}${result.errors.length ? ` (${result.errors.join("; ")})` : ""}`;
      logger.warn({ root, reason: result.reason, errors: result.errors }, "first prediction snapshot export failed");
      continue;
    }
    engineSnapshotRoot = root;
    logger.info({ root, snapshotId: result.snapshotId, seconds: result.seconds, warnings: result.warnings }, "first prediction snapshot activated");
    return { root, id: result.snapshotId, dir: snapshotDir(root, result.snapshotId), at: new Date().toISOString() };
  }
  return reason;
}

function pipe(stream: NodeJS.ReadableStream | null, level: "info" | "warn") {
  if (!stream) return;
  let buffer = "";
  stream.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) logger[level]({ engine: "prediction" }, line.trim());
  });
}

/** Re-checks a running engine so status reflects reality rather than the last known state. */
function startHealthWatch(cfg: PredictionConfig) {
  if (healthTimer) clearInterval(healthTimer);
  healthTimer = setInterval(() => {
    void (async () => {
      if (checkingHealth || !child || (state.state !== "ready" && !healthDegraded)) return;
      checkingHealth = true;
      try {
        const active = await readActive(cfg.snapshotRoot);
        if (active && active.snapshotId !== state.snapshotId) {
          logger.info({ loadedSnapshot: state.snapshotId, activeSnapshot: active.snapshotId }, "Reloading activated prediction snapshot");
          await stopPredictionService();
          await startSafely(cfg);
          return;
        }
        const health = await serviceHealth(cfg, 5_000);
        if (!health) {
          healthFailures++;
          if (healthFailures >= HEALTH_FAILURES_BEFORE_UNAVAILABLE && !healthDegraded) {
            healthDegraded = true;
            logger.warn({ failures: healthFailures }, "prediction engine stopped answering health checks");
            set({ state: "unavailable", reason: "The prediction engine stopped responding to health checks." });
          }
          return;
        }
        healthFailures = 0;
        if (healthDegraded) { healthDegraded = false; logger.info("prediction engine answering health checks again"); }
        const age = (Date.now() - Date.parse(health.snapshot_at)) / 36e5;
        set({ state: "ready", reason: null, modelVersion: health.model_version, snapshotAt: health.snapshot_at, ageHours: Number(age.toFixed(2)), stale: age > STALE_AFTER_HOURS });
      } catch (err) {
        logger.error({ err }, "Prediction snapshot health check failed");
      } finally {
        checkingHealth = false;
      }
    })();
  }, 30_000);
  healthTimer.unref?.();
}

async function spawnEngine(cfg: PredictionConfig, snapshotDirPath: string): Promise<void> {
  stopping = false;
  abandonReason = null;
  healthFailures = 0;
  healthDegraded = false;
  set({ state: "starting", reason: LOADING_REASON, startedAt: new Date().toISOString() });
  logger.info({ python: cfg.python, pythonPath: cfg.pythonPath, entry: cfg.entry, snapshotDir: snapshotDirPath }, "starting prediction engine");
  const proc = spawn(cfg.python, [cfg.entry], {
    cwd: path.dirname(cfg.entry),
    env: withPythonPath(cfg.pythonPath, { ...process.env, PROPLENS_DATA_DIR: snapshotDirPath, PROPLENS_PREDICTION_PORT: String(cfg.port) }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = proc;
  set({ pid: proc.pid ?? null });
  pipe(proc.stdout, "info");
  pipe(proc.stderr, "warn");

  proc.on("exit", (code, signal) => {
    if (child === proc) child = null;
    set({ pid: null });
    if (abandonReason) { set({ state: "unavailable", reason: abandonReason }); abandonReason = null; return; }
    if (stopping) { set({ state: "stopped", reason: null }); return; }
    logger.error({ code, signal }, "prediction engine exited unexpectedly");
    if (restarts >= cfg.maxRestarts) {
      set({ state: "unavailable", reason: `The prediction engine exited ${restarts + 1} times and will not be restarted automatically.` });
      return;
    }
    restarts++;
    set({ restarts, state: "starting", reason: "Restarting after an unexpected exit.", stale: state.stale });
    // Bounded backoff so a crash loop cannot spin the container.
    setTimeout(() => { void startSafely(cfg); }, Math.min(2_000 * restarts, 10_000));
  });

  // A slow load is not a failure: on Autoscale, CPU is allocated mainly while requests are served, so
  // an engine loading in the background can take many times longer than on an always-on machine.
  const loadStarted = Date.now();
  const seen: { health: Awaited<ReturnType<typeof serviceHealth>> } = { health: null };
  const outcome = await waitForEngine({
    probe: async () => { seen.health = await serviceHealth(cfg, 3_000); return !!seen.health; },
    isAlive: () => child === proc,
    softMs: cfg.startupTimeoutMs,
    hardMs: cfg.startupCeilingMs,
    intervalMs: cfg.healthIntervalMs,
    onSoftDeadline: (elapsed) => logger.warn({ elapsedSeconds: Math.round(elapsed / 1000), ceilingSeconds: Math.round(cfg.startupCeilingMs / 1000) }, "prediction engine is still loading; continuing to wait"),
  });
  const loadSeconds = Math.round((Date.now() - loadStarted) / 1000);
  if (outcome === "ready" && seen.health) {
    const h = seen.health;
    const age = (Date.now() - Date.parse(h.snapshot_at)) / 36e5;
    set({ state: "ready", modelVersion: h.model_version, snapshotAt: h.snapshot_at, ageHours: Number(age.toFixed(2)), stale: age > STALE_AFTER_HOURS, reason: null });
    logger.info({ snapshotAt: h.snapshot_at, modelVersion: h.model_version, ageHours: Number(age.toFixed(2)), loadSeconds }, "prediction engine ready");
    return;
  }
  if (outcome === "abandoned" && child === proc) {
    abandonReason = `The prediction engine did not finish loading within ${cfg.startupCeilingMs >= 120_000 ? `${Math.round(cfg.startupCeilingMs / 60_000)} minutes` : `${Math.round(cfg.startupCeilingMs / 1000)} seconds`}. It was stopped and will be started again on the next request.`;
    logger.error({ loadSeconds }, "prediction engine did not become ready before the startup ceiling; stopping it");
    set({ state: "unavailable", reason: abandonReason });
    proc.kill("SIGKILL");
    return;
  }
  logger.warn({ loadSeconds }, "prediction engine exited before it became ready");
}

/** Starts the engine without ever letting a failure escape as an unhandled rejection. */
export function startSafely(cfg: PredictionConfig = predictionConfig): Promise<PredictionStatus> {
  if (startInFlight) return startInFlight;
  lastStartAttemptAt = Date.now();
  const attempt = startPredictionService(cfg).catch((err): PredictionStatus => {
    const reason = `The prediction engine could not be started: ${err instanceof Error ? err.message : String(err)}`;
    logger.error({ err }, "prediction engine start failed");
    set({ state: "unavailable", reason });
    return predictionStatus();
  }).finally(() => { if (startInFlight === attempt) startInFlight = null; });
  startInFlight = attempt;
  return attempt;
}

/**
 * Makes sure an engine is running or loading, and waits up to `waitMs` for it to be ready.
 *
 * Called by prediction requests. A stopped or failed engine is started again on demand (rate-limited),
 * so a deployment recovers on the next visit instead of staying down until it is republished. Holding
 * the request open briefly also keeps CPU allocated to an Autoscale instance while the engine loads.
 */
export async function ensurePredictionEngine(waitMs: number, cfg: PredictionConfig = predictionConfig): Promise<PredictionStatus> {
  const now = Date.now();
  if (shouldWakeEngine({ state: state.state, running: !!child, starting: !!startInFlight }, lastStartAttemptAt, now, WAKE_COOLDOWN_MS)) {
    logger.info({ previousState: state.state, previousReason: state.reason }, "starting the prediction engine on demand");
    void startSafely(cfg);
  }
  const deadline = now + waitMs;
  while (state.state !== "ready" && (startInFlight || state.state === "starting") && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
  }
  return predictionStatus();
}

export async function startPredictionService(cfg: PredictionConfig = predictionConfig): Promise<PredictionStatus> {
  if (!cfg.enabled) { set({ state: "disabled", reason: "Prediction service disabled by configuration." }); return predictionStatus(); }
  if (child) return predictionStatus();
  const deps = await ensureEngineDeps(cfg);
  if (typeof deps === "string") { logger.warn({ reason: deps }, "prediction engine unavailable"); set({ state: "unavailable", reason: deps }); return predictionStatus(); }
  const withDeps: PredictionConfig = deps.pythonPath === cfg.pythonPath ? cfg : { ...cfg, pythonPath: deps.pythonPath };
  const blocked = blockers(withDeps);
  if (blocked) { logger.warn({ reason: blocked }, "prediction engine unavailable"); set({ state: "unavailable", reason: blocked }); return predictionStatus(); }
  const snapshot = await ensureSnapshot(withDeps);
  if (typeof snapshot === "string") { logger.warn({ reason: snapshot }, "prediction engine unavailable"); set({ state: "unavailable", reason: snapshot }); return predictionStatus(); }
  const effective: PredictionConfig = { ...withDeps, snapshotRoot: snapshot.root };
  set({ snapshotId: snapshot.id });
  await spawnEngine(effective, snapshot.dir);
  if (state.state === "ready") startHealthWatch(effective);
  return predictionStatus();
}

export async function stopPredictionService(): Promise<void> {
  stopping = true;
  healthDegraded = false;
  if (healthTimer) { clearInterval(healthTimer); healthTimer = null; }
  const proc = child;
  if (!proc) { set({ state: "stopped", pid: null }); return; }
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    proc.once("exit", done);
    proc.kill("SIGTERM");
    setTimeout(() => { if (child) proc.kill("SIGKILL"); done(); }, 5_000).unref?.();
  });
  child = null;
  set({ state: "stopped", pid: null });
}

export const predictionBase = () => predictionBaseUrl(predictionConfig);
