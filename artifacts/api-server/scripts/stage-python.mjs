#!/usr/bin/env node
/**
 * Stages the prediction engine's pinned Python packages into a build output the deployment includes.
 *
 * The development virtual environment lives under `prediction-service/.venv/`, which `.gitignore`
 * excludes, and a deployment package excludes ignored paths, so production cannot rely on it. This
 * script fills `prediction-service/runtime/site-packages` during the production build so the interpreter
 * this project already declares (`python-base-3.13`) can run the engine.
 *
 * It prefers the packages already installed in the workspace (offline, and byte-identical to the versions
 * the engine was tested against), then `uv`, then `pip`. A failure is reported loudly but does not fail the
 * build: the API repeats this at startup and reports its reason if the engine still cannot run.
 */
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..", "..", "..");
const service = path.join(root, "prediction-service");
const target = process.env.PROPLENS_ENGINE_DEPS_DIR ?? path.join(service, "runtime", "site-packages");
const requirements = path.join(service, "engine", "requirements.txt");
const modules = ["numpy", "pandas", "sklearn", "scipy", "joblib"];

function which(name) {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const python = process.env.PROPLENS_PYTHON ?? which("python3.13") ?? which("python3") ?? which("python");

function probe() {
  if (!python) return false;
  try {
    execFileSync(python, ["-c", `import ${modules.join(", ")}`], {
      env: { ...process.env, PYTHONPATH: target },
      timeout: 120_000,
      stdio: "pipe",
    });
    return true;
  } catch {
    return false;
  }
}

/** The site-packages directory of the workspace virtual environment, when one is present. */
function localSitePackages() {
  const lib = path.join(service, ".venv", "lib");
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

function stage(label, run) {
  try {
    mkdirSync(target, { recursive: true });
    run();
    if (probe()) {
      console.log(`[stage-python] ${label} staged the engine packages into ${target}`);
      process.exit(0);
    }
    console.warn(`[stage-python] ${label} did not produce importable engine packages`);
  } catch (err) {
    console.warn(`[stage-python] ${label} failed: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  }
}

if (probe()) {
  console.log(`[stage-python] engine packages already importable from ${target}`);
  process.exit(0);
}

const source = localSitePackages();
if (source) stage("copying the workspace virtual environment", () => cpSync(source, target, { recursive: true, force: true }));

const uv = which("uv");
if (uv && python) stage("uv", () => execFileSync(uv, ["pip", "install", "--python", python, "--target", target, "-r", requirements], { timeout: 900_000, stdio: "pipe" }));
if (python) stage("pip", () => execFileSync(python, ["-m", "pip", "install", "--disable-pip-version-check", "--target", target, "-r", requirements], { timeout: 900_000, stdio: "pipe" }));

console.warn("[stage-python] WARNING: the prediction engine's Python packages were not staged.");
console.warn("[stage-python] The published app will report the prediction service unavailable with a specific reason in /api/predictions/readiness.");
process.exit(0);
