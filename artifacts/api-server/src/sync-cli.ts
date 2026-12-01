/**
 * One-shot nflverse synchronization. Used for manual runs and for a Scheduled Deployment.
 *
 *   node dist/sync.mjs [--seasons=2026,2025] [--force] [--quiet]
 *
 * Exit codes: 0 = success or skipped (another sync holds the lock), 1 = failed.
 * Re-running is safe: files whose release metadata is unchanged are skipped, and imports replace rows
 * by unique key inside one transaction, so repeated runs never create duplicates.
 */
import { pool } from "@workspace/db";
import { runSync } from "./lib/nflverse/sync";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const seasons = arg("seasons")?.split(",").map(Number).filter((n) => Number.isInteger(n));
if (process.argv.some((a) => a.startsWith("--seasons=")) && !seasons?.length) {
  console.error("--seasons expects a comma-separated list of years, e.g. --seasons=2026,2025");
  process.exit(2);
}
const force = process.argv.includes("--force");

let code = 1;
try {
  const started = Date.now();
  const res = await runSync({ trigger: "cli", seasons, force });
  const counts: Record<string, number> = {};
  for (const o of res.outcomes) counts[o.action] = (counts[o.action] ?? 0) + 1;
  console.log(JSON.stringify({
    status: res.status, runId: res.runId, message: res.message, seconds: Math.round((Date.now() - started) / 1000),
    actions: counts, consistency: res.consistency,
    files: res.outcomes.map((o) => `${o.action.padEnd(14)} ${o.file}${o.rows != null ? ` (${o.rows} rows)` : ""}${o.excluded && Object.keys(o.excluded).length ? ` excluded=${JSON.stringify(o.excluded)}` : ""}${o.error ? ` ERROR: ${o.error}` : ""}`),
  }, null, 2));
  code = res.status === "failed" ? 1 : 0;
} catch (err) {
  console.error("nflverse sync crashed:", err instanceof Error ? err.message : err);
} finally {
  await pool.end().catch(() => undefined);
}
process.exit(code);
