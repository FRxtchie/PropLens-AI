import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import os from "node:os";
import path from "node:path";
import {
  ENGINE_IMPORT_PROBE, ENGINE_MODULES, ensureWritableDir, isVirtualEnvPython, pythonCandidates, readPythonPath, resolvePython, withPythonPath,
} from "./python-env";

/**
 * The engine's runtime discovery and staging (production readiness).
 *
 * These cover the decisions a deployment depends on, because a deployment package excludes the
 * development virtual environment: which interpreter is chosen, which import path it is given, and
 * whether staging has somewhere writable to go.
 */

const tempDir = () => mkdtempSync(path.join(os.tmpdir(), "proplens-python-test-"));

// A deployment has no .venv, so the interpreter must come from the module the project declares.
test("python candidates prefer an explicit override, then the virtual environment, then PATH", () => {
  const venv = "/workspace/prediction-service/.venv/bin/python";
  assert.deepEqual(pythonCandidates({ explicit: "/opt/python", venv }), ["/opt/python", venv, "python3.13", "python3", "python"]);
  assert.deepEqual(pythonCandidates({ venv }), [venv, "python3.13", "python3", "python"]);
  assert.deepEqual(pythonCandidates({ explicit: "   " }), ["python3.13", "python3", "python"]);
});

// A path that exists is used as given; a bare name is looked up on PATH; a missing one resolves to null.
test("the interpreter is resolved from a path or from PATH, never assumed", () => {
  const dir = tempDir();
  const interpreter = path.join(dir, "python");
  writeFileSync(interpreter, "", { mode: 0o755 });
  assert.equal(resolvePython([interpreter]), interpreter);
  assert.equal(resolvePython([path.join(dir, "missing-python")]), null);
  assert.equal(resolvePython(["definitely-not-a-real-python-8c1f"]), null);
  assert.equal(resolvePython([]), null);
});

// Only the virtual environment supplies its own packages; anything else needs the staged directory.
test("a virtual-environment interpreter needs no import path and any other interpreter needs the staged one", () => {
  const venvPython = "/workspace/prediction-service/.venv/bin/python";
  const staged = path.join(tempDir(), "site-packages");
  mkdirSync(staged, { recursive: true });

  assert.equal(isVirtualEnvPython(venvPython, venvPython), true);
  assert.equal(isVirtualEnvPython("/workspace/prediction-service/.venv/bin/python3.13", venvPython), true);
  assert.equal(isVirtualEnvPython("/usr/bin/python3.13", venvPython), false);

  assert.equal(readPythonPath({ python: venvPython, venvPython, staged }), null);
  assert.equal(readPythonPath({ python: "/usr/bin/python3.13", venvPython, staged }), staged);
  assert.equal(readPythonPath({ python: "/usr/bin/python3.13", venvPython, staged: path.join(tempDir(), "absent") }), null);
  assert.equal(readPythonPath({ python: "/usr/bin/python3.13", venvPython, staged, explicit: "/explicit/path" }), "/explicit/path");
});

// The staged directory has to be visible to the engine and must not discard an existing import path.
test("the import path is passed through without dropping an existing one", () => {
  assert.deepEqual(withPythonPath(null, { PATH: "/bin" }), { PATH: "/bin" });
  assert.equal(withPythonPath("/staged", { PATH: "/bin" }).PYTHONPATH, "/staged");
  assert.equal(withPythonPath("/staged", { PATH: "/bin", PYTHONPATH: "/existing" }).PYTHONPATH, "/staged:/existing");
  assert.equal(withPythonPath("/staged", { PYTHONPATH: "/staged" }).PYTHONPATH, "/staged");
  assert.equal(withPythonPath("/staged", { PATH: "/bin" }).PATH, "/bin");
});

// Staging is skipped rather than fatal when there is nowhere writable to put the packages.
test("a writable directory is created when possible and reported as unavailable when not", async () => {
  const dir = tempDir();
  const nested = path.join(dir, "runtime", "site-packages");
  assert.equal(await ensureWritableDir(nested), nested);
  const file = path.join(dir, "a-file");
  writeFileSync(file, "not a directory");
  assert.equal(await ensureWritableDir(path.join(file, "site-packages")), null);
});

// The probe and the staged package list must match what the engine imports.
test("the import probe covers exactly the engine's runtime packages", () => {
  assert.deepEqual([...ENGINE_MODULES], ["numpy", "pandas", "sklearn", "scipy", "joblib"]);
  assert.equal(ENGINE_IMPORT_PROBE, "import numpy, pandas, sklearn, scipy, joblib");
});
