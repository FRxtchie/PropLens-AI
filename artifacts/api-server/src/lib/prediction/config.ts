import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pythonCandidates, readPythonPath, resolvePython } from "./python-env";

/**
 * Runtime configuration for the prediction service (Phase 2).
 *
 * The engine runs as a separate, private Python process on loopback. Everything about where it lives,
 * what it reads and how long we wait for it is declared here so it can be overridden per environment
 * without touching code, and so a missing or disabled engine degrades instead of breaking the API.
 */

/**
 * Repo root, found by walking up to the pnpm workspace marker. Resolving from the running file's own
 * location keeps it correct from `dist/` and from a test bundle, which sit at different depths.
 */
function findWorkspaceRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}
export const WORKSPACE_ROOT = findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url)));

const serviceRoot = path.join(WORKSPACE_ROOT, "prediction-service");
const int = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

/** The development virtual environment, used when it is present. */
const venvPython = process.env.PROPLENS_VENV_PYTHON ?? path.join(serviceRoot, ".venv", "bin", "python");
/** The pinned package versions the engine is validated against. */
export const engineRequirements = path.join(serviceRoot, "engine", "requirements.txt");

/**
 * Where the engine's Python packages are staged for an environment that has no virtual environment.
 * This path is a build output, not a committed asset: `pnpm --filter @workspace/api-server run stage:python`
 * fills it during a production build, and the API can fill it at startup if the build step did not run.
 */
export const engineDepsDir = process.env.PROPLENS_ENGINE_DEPS_DIR ?? path.join(serviceRoot, "runtime", "site-packages");

/** The interpreter, resolved once at startup from an override, the virtual environment, or PATH. */
const python = resolvePython(pythonCandidates({ explicit: process.env.PROPLENS_PYTHON, venv: venvPython })) ?? venvPython;

/** The import path that interpreter needs; a virtual environment supplies its own. */
const pythonPath = readPythonPath({ python, venvPython, explicit: process.env.PROPLENS_PYTHONPATH, staged: engineDepsDir });

export type PredictionConfig = {
  /** Set PROPLENS_PREDICTION_DISABLED=1 to run the API with no prediction service at all. */
  enabled: boolean;
  python: string;
  /** PYTHONPATH for the interpreter, or null when the interpreter already knows its packages. */
  pythonPath: string | null;
  /** The venv interpreter that would be used if it existed; used only for diagnostics. */
  venvPython: string;
  /** Where the engine's pinned packages are staged when no virtual environment is available. */
  engineDepsDir: string;
  requirements: string;
  entry: string;
  host: string;
  port: number;
  snapshotRoot: string;
  /** Per-request budget for a projection call. */
  requestTimeoutMs: number;
  /**
   * After this long a still-loading engine is logged as slow, but it is kept running. Autoscale CPU is
   * allocated mainly during requests, so wall-clock load time is not a reliable failure signal.
   */
  startupTimeoutMs: number;
  /** Only after this hard ceiling is a still-loading engine stopped and retried. */
  startupCeilingMs: number;
  healthIntervalMs: number;
  maxRestarts: number;
  /**
   * Set PROPLENS_SNAPSHOT_BOOTSTRAP=0 to keep the engine from exporting its first snapshot at startup.
   * A deployment package excludes the generated snapshot directory, so a fresh deployment starts with
   * none and would otherwise report the engine unavailable until someone ran the export by hand.
   */
  snapshotBootstrap: boolean;
};

export const predictionConfig: PredictionConfig = {
  enabled: process.env.PROPLENS_PREDICTION_DISABLED !== "1",
  python,
  pythonPath,
  venvPython,
  engineDepsDir,
  requirements: engineRequirements,
  entry: process.env.PROPLENS_ENGINE_ENTRY ?? path.join(serviceRoot, "engine", "prediction_service_adapter.py"),
  host: "127.0.0.1",
  port: int(process.env.PROPLENS_PREDICTION_PORT, 8765),
  snapshotRoot: process.env.PROPLENS_SNAPSHOT_ROOT ?? path.join(serviceRoot, "snapshots"),
  requestTimeoutMs: int(process.env.PROPLENS_PREDICTION_TIMEOUT_MS, 15_000),
  startupTimeoutMs: int(process.env.PROPLENS_PREDICTION_STARTUP_MS, 180_000),
  startupCeilingMs: int(process.env.PROPLENS_PREDICTION_STARTUP_CEILING_MS, 30 * 60_000),
  healthIntervalMs: 1_000,
  maxRestarts: 3,
  snapshotBootstrap: process.env.PROPLENS_SNAPSHOT_BOOTSTRAP !== "0",
};

export const predictionBaseUrl = (c: PredictionConfig = predictionConfig) => `http://${c.host}:${c.port}`;
