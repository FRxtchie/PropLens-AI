/**
 * The real, wired update (Phase 8B section 1; extended by Phase 8C.1).
 *
 * This is the single entry point both the `update` CLI and the in-process daily tick use, so a manual run
 * and a scheduled run cannot drift. It fetches changed nflverse sources (including the weekly rosters and
 * the play-by-play the ledger is rebuilt from) into a local cache, converts the roster Parquet when
 * pyarrow is available, and regenerates the ledger before the context import. Paths default to the
 * workspace layout and are overridable by environment, which is what a production Scheduled Deployment
 * sets; with every path overridden nothing here depends on the development handoff directory.
 */
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { runSync } from "../nflverse/sync";
import { runContextImport } from "../context/import";
import { fetchContextSources } from "../nflverse/context-fetch";
import { generateLedger } from "../context/ledger-generate";
import { refreshAndActivateSnapshot } from "../prediction/refresh";
import { WORKSPACE_ROOT } from "../prediction/config";
import { logger } from "../logger";
import { runUnifiedUpdate, type UpdateDeps, type UpdateOptions, type UpdateReport } from "./orchestrator";

const HANDOFF = path.join(WORKSPACE_ROOT, "PropLens_Replit_Handoff_V1 (1)", "proplens-handoff");

/** Where the download cache, the private reference data and the ledger live. */
export function updatePaths() {
  return {
    fetchDir: process.env.PROPLENS_CONTEXT_CACHE ?? path.join(WORKSPACE_ROOT, ".cache", "nflverse-context"),
    contextDir: process.env.PROPLENS_DATA_DIR ?? path.join(HANDOFF, "private-data"),
    performanceDir: process.env.PROPLENS_PERFORMANCE_DIR ?? path.join(HANDOFF, "performance"),
    rosterCsvDir: process.env.PROPLENS_ROSTER_CSV_DIR ?? path.join(HANDOFF, ".staging", "roster-csv"),
    snapshotRoot: process.env.PROPLENS_SNAPSHOT_ROOT ?? path.join(WORKSPACE_ROOT, "prediction-service", "snapshots"),
  };
}

/**
 * Converts freshly downloaded roster Parquet to the CSV the importer reads, when pyarrow is available.
 * Deliberately never fatal: without pyarrow the importer still uses any already-staged roster CSVs, so a
 * missing converter degrades the update instead of breaking it. Disable with PROPLENS_PARQUET_CONVERT=0.
 */
async function convertRostersIfNeeded(srcDir: string, outDir: string): Promise<string | null> {
  if (process.env.PROPLENS_PARQUET_CONVERT === "0") return "roster Parquet conversion disabled by request";
  let files: string[] = [];
  try { files = (await readdir(srcDir)).filter((f) => f.startsWith("roster_weekly_") && f.endsWith(".parquet")); } catch { return null; }
  if (!files.length) return null;
  const script = path.join(WORKSPACE_ROOT, "artifacts", "api-server", "scripts", "parquet_to_csv.py");
  try {
    execFileSync("uv", ["run", "--no-project", "--with", "pyarrow", "python", script, "--input", srcDir, "--output", outDir], { stdio: "pipe" });
    return `converted ${files.length} roster Parquet file(s) to CSV`;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "roster Parquet conversion unavailable; staged CSVs used");
    return "roster Parquet conversion unavailable; staged CSVs used";
  }
}

export const realUpdateDeps: UpdateDeps = {
  fetchContext: fetchContextSources,
  runSync,
  runContextImport,
  refreshSnapshot: (o) => refreshAndActivateSnapshot(o),
  buildLedger: async (o) => {
    const note = await convertRostersIfNeeded(o.pbpDir, o.rosterCsvDir);
    const result = await generateLedger({ pbpDir: o.pbpDir, outputDir: o.outputDir, seasons: o.seasons });
    if (note) result.reasons.push(note);
    return result;
  },
};

/** The current and previous NFL season, used to limit automatic context downloads to fresh data. */
export function currentSeasons(now = new Date()): number[] {
  const year = now.getUTCFullYear();
  const season = now.getUTCMonth() + 1 >= 8 ? year : year - 1; // a season starts in August
  return [season, season - 1].filter((s) => s >= 2020);
}

export async function runScheduledUpdate(overrides: Partial<UpdateOptions> = {}): Promise<UpdateReport> {
  const seasons = overrides.seasons ?? currentSeasons();
  const opts: UpdateOptions = {
    trigger: overrides.trigger ?? "schedule",
    includeBulk: overrides.includeBulk ?? process.env.PROPLENS_FETCH_BULK !== "0",
    ...updatePaths(),
    ...overrides,
    seasons,
  };
  return runUnifiedUpdate(opts, realUpdateDeps);
}
