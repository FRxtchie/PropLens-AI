import { accessSync, constants, cpSync, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

/**
 * Python runtime discovery and dependency staging for the prediction engine (production readiness).
 *
 * Development keeps its packages in a `uv` virtual environment, and the exported snapshot sits in a
 * generated directory. A deployment package excludes `.gitignore`d paths, so neither can be relied on
 * to reach production. Nothing here needs them: the interpreter comes from the `python-base-3.13`
 * module this project already declares, and the pinned packages are staged into a build output that is
 * not ignored. Every step reports a precise reason instead of failing silently.
 */

/** The packages `prediction_service.py` and its two helper modules import at runtime. */
export const ENGINE_MODULES = ["numpy", "pandas", "sklearn", "scipy", "joblib"] as const;

export const ENGINE_IMPORT_PROBE = `import ${ENGINE_MODULES.join(", ")}`;

/** A bare name is looked up on PATH; anything containing a separator is used as a path. */
export function whichSync(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/** Interpreter candidates in priority order. An explicit override always wins. */
export function pythonCandidates(opts: { explicit?: string; venv?: string }): string[] {
  return [opts.explicit, opts.venv, "python3.13", "python3", "python"].filter((v): v is string => typeof v === "string" && v.trim() !== "");
}

export function resolvePython(candidates: string[]): string | null {
  for (const candidate of candidates) {
    if (candidate.includes(path.sep)) {
      if (existsSync(candidate)) return candidate;
    } else {
      const found = whichSync(candidate);
      if (found) return found;
    }
  }
  return null;
}

/** True when the interpreter is the workspace virtual environment, which supplies its own site-packages. */
export function isVirtualEnvPython(python: string, venvPython: string): boolean {
  const venvDir = path.dirname(path.dirname(venvPython));
  const resolved = path.resolve(python);
  return resolved === path.resolve(venvPython) || resolved.startsWith(venvDir + path.sep);
}

/**
 * The import path the engine is launched with. A virtual environment needs none; any other interpreter
 * needs the staged package directory, or an explicit override.
 */
export function readPythonPath(opts: { python: string; venvPython: string; explicit?: string; staged?: string | null }): string | null {
  const explicit = opts.explicit?.trim();
  if (explicit) return explicit;
  if (isVirtualEnvPython(opts.python, opts.venvPython)) return null;
  return opts.staged && existsSync(opts.staged) ? opts.staged : null;
}

export function withPythonPath(pythonPath: string | null, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (!pythonPath) return { ...base };
  const existing = base.PYTHONPATH?.trim();
  return { ...base, PYTHONPATH: existing && existing !== pythonPath ? pythonPath + path.delimiter + existing : pythonPath };
}

/** Confirms the packages the engine imports are importable, so a status message reflects reality. */
export function probeEngineDeps(python: string, pythonPath: string | null, timeoutMs = 60_000): { ok: boolean; detail: string } {
  try {
    execFileSync(python, ["-c", ENGINE_IMPORT_PROBE], { env: withPythonPath(pythonPath), timeout: timeoutMs, stdio: "pipe" });
    return { ok: true, detail: `Imported ${ENGINE_MODULES.join(", ")}.` };
  } catch (err) {
    const e = err as { stderr?: Buffer | string; message?: string };
    const raw = (e.stderr ? e.stderr.toString() : e.message ?? "").trim();
    const last = raw.split("\n").filter((l) => l.trim() !== "").pop() ?? "";
    return { ok: false, detail: last || "The prediction engine's Python packages are not importable by this interpreter." };
  }
}

/** A writable directory, created when needed. Returns null instead of throwing. */
export async function ensureWritableDir(dir: string): Promise<string | null> {
  try {
    await mkdir(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return dir;
  } catch {
    return null;
  }
}

/** A scratch directory outside the deployment package; used when the workspace itself is read-only. */
export const scratchDir = (name: string) => path.join(os.tmpdir(), "proplens", name);

/**
 * Stages the pinned packages so an interpreter the deployment already provides can run the engine.
 * Prefers an existing local environment (offline and byte-identical to what was tested), then `uv`,
 * then `pip`.
 */
export function stageEngineDeps(opts: { target: string; requirements: string; source?: string | null; python?: string | null; timeoutMs?: number }): { ok: boolean; detail: string } {
  const timeout = opts.timeoutMs ?? 900_000;
  if (opts.source && existsSync(opts.source)) {
    try {
      cpSync(opts.source, opts.target, { recursive: true, force: true });
      return { ok: true, detail: `Copied the tested Python packages from ${opts.source}.` };
    } catch (err) {
      return { ok: false, detail: `Copying the tested Python packages failed: ${describe(err)}` };
    }
  }
  const uv = whichSync("uv");
  if (uv) {
    try {
      execFileSync(uv, ["pip", "install", "--python", opts.python ?? "python3.13", "--target", opts.target, "-r", opts.requirements], { timeout, stdio: "pipe" });
      return { ok: true, detail: `Installed the pinned packages with uv into ${opts.target}.` };
    } catch (err) {
      return { ok: false, detail: `uv could not install the pinned packages: ${describe(err)}` };
    }
  }
  if (opts.python) {
    try {
      execFileSync(opts.python, ["-m", "pip", "install", "--disable-pip-version-check", "--target", opts.target, "-r", opts.requirements], { timeout, stdio: "pipe" });
      return { ok: true, detail: `Installed the pinned packages with pip into ${opts.target}.` };
    } catch (err) {
      return { ok: false, detail: `pip could not install the pinned packages: ${describe(err)}` };
    }
  }
  return { ok: false, detail: "Neither an existing Python environment nor uv nor pip is available to stage the engine packages." };
}

function describe(err: unknown): string {
  const e = err as { stderr?: Buffer | string; message?: string };
  const raw = (e.stderr ? e.stderr.toString() : e.message ?? String(err)).trim();
  return raw.split("\n").filter((l) => l.trim() !== "").pop() ?? String(err);
}
