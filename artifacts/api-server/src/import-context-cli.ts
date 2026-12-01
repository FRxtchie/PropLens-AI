import path from "node:path";
import { execFileSync } from "node:child_process";
import { access } from "node:fs/promises";
import { pool } from "@workspace/db";
import { ensureSchema, isCsv, runContextImport, verifyIntegrity } from "./lib/context/import";
import { FIRST_SEASON, LAST_SEASON } from "./lib/context/parsers";

/**
 * Contextual historical data import (Phase 1).
 *
 *   node dist/import-context.mjs [--dry-run] [--force] [--seasons=2026,2025] [--datasets=games,injuries_2026]
 *                               [--data-dir=PATH] [--performance-dir=PATH] [--roster-csv-dir=PATH]
 *                               [--skip-parquet] [--init-schema] [--verify] [--quiet]
 *
 * Safe to re-run: each source file is parsed and validated in full before a single transaction deletes
 * only that file's previous rows and inserts the new ones, so runs are idempotent and never duplicate.
 * Exit codes: 0 = success or skipped, 1 = one or more datasets failed.
 */
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const has = (name: string) => process.argv.includes(`--${name}`);

const workspaceRoot = path.resolve(__dirname, "../../..");
const handoff = path.join(workspaceRoot, "PropLens_Replit_Handoff_V1 (1)", "proplens-handoff");
const dataDir = arg("data-dir") ?? process.env.PROPLENS_DATA_DIR ?? path.join(handoff, "private-data");
const performanceDir = arg("performance-dir") ?? path.join(handoff, "performance");
const rosterCsvDir = arg("roster-csv-dir") ?? path.join(handoff, ".staging", "roster-csv");
const seasons = arg("seasons")?.split(",").map(Number).filter(Number.isInteger);
const datasets = arg("datasets")?.split(",").filter(Boolean);
const quiet = has("quiet");

async function missingRosterCsv(): Promise<boolean> {
  for (let s = FIRST_SEASON; s <= LAST_SEASON; s++) {
    try { await access(path.join(rosterCsvDir, `roster_weekly_${s}.csv`)); } catch { return true; }
  }
  return false;
}

/** Parquet is converted with a throwaway uv/pyarrow environment; nothing is added to the app runtime. */
function convertParquet() {
  const script = path.resolve(__dirname, "../scripts/parquet_to_csv.py");
  if (!quiet) console.error(`converting roster Parquet -> CSV in ${rosterCsvDir}`);
  execFileSync("uv", ["run", "--no-project", "--with", "pyarrow", "python", script, "--input", dataDir, "--output", rosterCsvDir], { stdio: "inherit" });
}

let code = 1;
try {
  if (has("init-schema")) { await ensureSchema(); if (!quiet) console.error("context schema ensured"); }
  if (has("verify") && !has("dry-run")) {
    console.log(JSON.stringify({ verification: await verifyIntegrity() }, null, 2));
    code = 0;
  } else {
    if (!has("skip-parquet") && await missingRosterCsv()) convertParquet();
    const started = Date.now();
    const res = await runContextImport({ trigger: "cli", dataDir, performanceDir, rosterCsvDir, seasons, datasets, force: has("force"), dryRun: has("dry-run") });
    const counts: Record<string, number> = {};
    for (const o of res.outcomes) counts[o.action] = (counts[o.action] ?? 0) + 1;
    console.log(JSON.stringify({
      status: res.status, runId: res.runId, message: res.message, seconds: Math.round((Date.now() - started) / 1000),
      actions: counts, verification: res.verification,
      files: res.outcomes.map((o) => `${o.action.padEnd(10)} ${o.key}${o.rows != null ? ` (${o.rows} rows)` : ""}${o.excluded && Object.keys(o.excluded).length ? ` excluded=${JSON.stringify(o.excluded)}` : ""}${o.error ? ` ERROR: ${o.error}` : ""}`),
    }, null, 2));
    code = res.status === "failed" ? 1 : 0;
  }
} catch (err) {
  console.error("context import crashed:", err instanceof Error ? err.message : err);
} finally {
  await pool.end().catch(() => undefined);
}
process.exit(code);
