/**
 * Unified data update CLI (Phase 8B, section 1).
 *
 *   node dist/update.mjs [--seasons=2026,2025] [--all-seasons] [--correction]
 *                        [--no-fetch] [--no-snapshot] [--quiet]
 *
 * Runs the whole update in order: fetch changed nflverse context files, import the core statistics,
 * import the contextual datasets and the incremental play ledger, then refresh and activate the
 * prediction snapshot. This is the exact command a Scheduled Deployment runs; the same code is what the
 * in-process daily tick calls. Exit code 0 = success or skipped, 1 = failed.
 */
import { pool } from "@workspace/db";
import { currentSeasons, runScheduledUpdate } from "./lib/update/scheduled";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const has = (name: string) => process.argv.includes(`--${name}`);

const seasonsArg = arg("seasons")?.split(",").map(Number).filter(Number.isInteger);
if (process.argv.some((a) => a.startsWith("--seasons=")) && !seasonsArg?.length) {
  console.error("--seasons expects a comma-separated list of years, e.g. --seasons=2026,2025");
  process.exit(2);
}
const seasons = seasonsArg ?? (has("all-seasons") ? Array.from({ length: 7 }, (_, i) => 2020 + i) : currentSeasons());
const quiet = has("quiet");

let code = 1;
try {
  const started = Date.now();
  const report = await runScheduledUpdate({
    trigger: "cli",
    seasons,
    correction: has("correction"),
    skipFetch: has("no-fetch"),
    skipSnapshot: has("no-snapshot"),
  });
  console.log(JSON.stringify({
    status: report.status, seconds: Math.round((Date.now() - started) / 1000), message: report.message,
    stages: report.stages.map((s) => `${s.status.padEnd(8)} ${s.stage.padEnd(9)} ${s.seconds}s  ${s.detail}`),
    sync: report.sync ? { runId: report.sync.runId, status: report.sync.status, files: report.sync.outcomes.length } : null,
    context: report.context ? { runId: report.context.runId, status: report.context.status, datasets: report.context.outcomes.length } : null,
    snapshot: report.snapshot ? { activated: report.snapshot.activated, snapshotId: report.snapshot.snapshotId, previous: report.snapshot.previousSnapshotId, warnings: report.snapshot.warnings } : null,
    fetch: report.fetch ? { downloaded: report.fetch.downloaded, outcomes: report.fetch.outcomes.map((o) => `${o.action} ${o.dataset}${o.file ? ` (${o.file})` : ""}`) } : null,
  }, null, 2));
  if (!quiet) for (const s of report.stages) console.error(`${s.status} ${s.stage}: ${s.detail}`);
  code = report.status === "failed" ? 1 : 0;
} catch (err) {
  console.error("update crashed:", err instanceof Error ? err.message : err);
} finally {
  await pool.end().catch(() => undefined);
}
process.exit(code);
