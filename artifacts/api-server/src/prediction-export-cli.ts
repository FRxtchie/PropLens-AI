import path from "node:path";
import { pool } from "@workspace/db";
import { activateSnapshot, exportSnapshot, pruneSnapshots, readActive, snapshotDir, type SnapshotManifest } from "./lib/prediction/snapshot";
import { rollbackSnapshot } from "./lib/prediction/refresh";
import { WORKSPACE_ROOT } from "./lib/prediction/config";

/**
 * Prediction snapshot export (Phase 2).
 *
 *   node dist/prediction-export.mjs [--root=PATH] [--seasons=2026,2025] [--activate] [--prune=3]
 *                                    [--status] [--quiet]
 *
 * Exports the live database into the directory layout the supplied Python engine reads, validates it,
 * and (with `--activate`) atomically switches the service to the new snapshot. The previous snapshot is
 * always retained so a failed activation can be rolled back with `--activate` on the older id.
 *
 * A snapshot that fails validation is never activated. Exit code: 0 = activated or exported; 1 = failed.
 */
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const has = (name: string) => process.argv.includes(`--${name}`);

const root = arg("root") ?? process.env.PROPLENS_SNAPSHOT_ROOT ?? path.join(WORKSPACE_ROOT, "prediction-service", "snapshots");
const seasons = arg("seasons")?.split(",").map(Number).filter(Number.isInteger);
const quiet = has("quiet");

function summarise(m: SnapshotManifest) {
  const files = Object.entries(m.files)
    .map(([name, f]) => `    ${String(f.rows).padStart(8)} rows  ${name}`)
    .join("\n");
  return [
    `  snapshot   ${m.snapshotId}`,
    `  model      ${m.modelVersion}`,
    `  seasons    ${m.seasons.join(", ")}`,
    `  exported   ${m.source.databaseExportedAt}`,
    `  last game  ${m.source.latestCompletedGame ? `${m.source.latestCompletedGame.id} (${m.source.latestCompletedGame.date})` : "none"}`,
    `  last sync  ${m.source.lastSuccessfulSyncAt ?? "never"}`,
    `  valid      ${m.validation.ok ? "yes" : "NO"}`,
    m.validation.warnings.length ? `  warnings\n${m.validation.warnings.map((w) => `    - ${w}`).join("\n")}` : "  warnings   none",
    m.validation.errors.length ? `  errors\n${m.validation.errors.map((e) => `    - ${e}`).join("\n")}` : null,
    "  files",
    files,
  ].filter(Boolean).join("\n");
}

let code = 1;
try {
  if (has("rollback")) {
    const back = await rollbackSnapshot(root);
    if (!back) { console.error("No previous snapshot is retained, so there is nothing to roll back to."); }
    else { console.log(`Rolled back to ${back.snapshotId} (previous ${back.previousSnapshotId ?? "none"}).`); code = 0; }
  } else if (has("status")) {
    const active = await readActive(root);
    if (!active) {
      console.log(`No active prediction snapshot (root: ${root}).`);
    } else {
      const { readFile } = await import("node:fs/promises");
      const manifest = JSON.parse(await readFile(path.join(snapshotDir(root, active.snapshotId), "manifest.json"), "utf8")) as SnapshotManifest;
      console.log(`Active snapshot (activated ${active.activatedAt}, previous ${active.previousSnapshotId ?? "none"})`);
      console.log(summarise(manifest));
    }
    code = 0;
  } else {
    const result = await exportSnapshot({ root, seasons });
    console.log(`Snapshot exported in ${result.seconds}s`);
    console.log(summarise(result.manifest));
    if (!result.manifest.validation.ok) {
      console.error("Snapshot failed validation and will not be activated.");
      code = 1;
    } else if (has("activate")) {
      const pointer = await activateSnapshot(root, result.snapshotId);
      const pruned = await pruneSnapshots(root, Number(arg("prune") ?? 3));
      if (!quiet) {
        console.log(`Activated ${pointer.snapshotId} (previous ${pointer.previousSnapshotId ?? "none"}).`);
        if (pruned.length) console.log(`Pruned: ${pruned.join(", ")}`);
      }
      code = 0;
    } else {
      console.log("Not activated. Re-run with --activate to make this snapshot current.");
      code = 0;
    }
  }
} catch (err) {
  console.error("Snapshot export failed:", err instanceof Error ? err.message : err);
} finally {
  await pool.end().catch(() => undefined);
}
process.exit(code);
