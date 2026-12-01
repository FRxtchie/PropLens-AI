import test from "node:test";
import assert from "node:assert/strict";
import { runUnifiedUpdate, type UpdateDeps, type UpdateOptions } from "./orchestrator";

const baseOpts: UpdateOptions = {
  trigger: "cli", seasons: [2026, 2025], fetchDir: "/tmp/f", contextDir: "/tmp/c",
  performanceDir: "/tmp/p", rosterCsvDir: "/tmp/r", snapshotRoot: "/tmp/s",
};

function deps(overrides: Partial<UpdateDeps> = {}): UpdateDeps {
  return {
    fetchContext: async () => ({ dir: "/tmp/f", indexFile: "/tmp/f/i.json", downloaded: 1, outcomes: [{ dataset: "injuries_2026", action: "downloaded", file: "injuries_2026.csv", bytes: 10 }] }),
    runSync: async () => ({ runId: 1, status: "success", outcomes: [{ file: "schedules/games.csv.gz", action: "imported", rows: 5 }], consistency: {} }),
    runContextImport: async () => ({ runId: 2, status: "success", outcomes: [{ key: "injuries_2026", label: "Injuries 2026", action: "imported", rows: 3 }] }),
    refreshSnapshot: async () => ({ ok: true, activated: true, snapshotId: "snap-1", previousSnapshotId: "snap-0", seconds: 2, errors: [], warnings: [], reason: null }),
    buildLedger: async () => ({ status: "generated", file: "/tmp/p/ledger.jsonl.gz", records: 10, seasons: [2026], rawPlayRows: 100, completedGames: 5, coveredGames: 5, overtimeContributions: 0, mismatches: 0, reasons: [] }),
    now: () => 0,
    ...overrides,
  };
}

const stage = (r: Awaited<ReturnType<typeof runUnifiedUpdate>>, name: string) => r.stages.find((s) => s.stage === name);

test("a clean run shares the fetched directory and refreshes the snapshot last", async () => {
  let contextDir = "";
  const r = await runUnifiedUpdate(baseOpts, deps({ runContextImport: async (o) => { contextDir = o.dataDir; return { runId: 1, status: "success", outcomes: [] }; } }));
  assert.equal(r.status, "success");
  assert.equal(contextDir, "/tmp/f");
  assert.deepEqual(r.stages.map((s) => s.stage), ["fetch", "sync", "ledger", "context", "snapshot", "weather"]);
  assert.ok(r.snapshot?.activated);
  assert.equal(r.ledger?.records, 10);
});

test("the ledger is regenerated before the context import reads it", async () => {
  const order: string[] = [];
  const r = await runUnifiedUpdate(baseOpts, deps({
    buildLedger: async () => { order.push("ledger"); return { status: "generated", file: null, records: 1, seasons: [2026], rawPlayRows: 1, completedGames: 1, coveredGames: 1, overtimeContributions: 0, mismatches: 0, reasons: [] }; },
    runContextImport: async () => { order.push("context"); return { runId: 1, status: "success", outcomes: [] }; },
  }));
  assert.deepEqual(order, ["ledger", "context"]);
  assert.equal(r.status, "success");
});

test("a recent-source update does not truncate the prediction history window", async () => {
  let snapshotOptions: unknown;
  await runUnifiedUpdate(baseOpts, deps({
    refreshSnapshot: async (options) => {
      snapshotOptions = options;
      return { ok: true, activated: true, snapshotId: "all-history", previousSnapshotId: null, seconds: 0, errors: [], warnings: [], reason: null };
    },
  }));
  assert.deepEqual(baseOpts.seasons, [2026, 2025]);
  assert.deepEqual(snapshotOptions, { root: baseOpts.snapshotRoot });
});

test("a skipped sync ends the run without regenerating the ledger or refreshing the snapshot", async () => {
  const r = await runUnifiedUpdate(baseOpts, deps({ runSync: async () => ({ runId: 0, status: "skipped", outcomes: [], consistency: {}, message: "locked" }) }));
  assert.equal(r.status, "skipped");
  assert.equal(stage(r, "ledger")?.status, "skipped");
  assert.equal(stage(r, "snapshot")?.status, "skipped");
  assert.equal(r.snapshot, null);
});

test("a failed sync is fatal and skips the snapshot", async () => {
  const r = await runUnifiedUpdate(baseOpts, deps({ runSync: async () => ({ runId: 3, status: "failed", outcomes: [{ file: "stats_player/stats_player_week_2026.csv.gz", action: "failed", error: "boom" }], consistency: {}, message: "boom" }) }));
  assert.equal(r.status, "failed");
  assert.equal(stage(r, "snapshot")?.status, "skipped");
});

test("a ledger failure is partial but the context and snapshot still run", async () => {
  const r = await runUnifiedUpdate(baseOpts, deps({ buildLedger: async () => ({ status: "failed", file: null, records: 0, seasons: [2026], rawPlayRows: 0, completedGames: 0, coveredGames: 0, overtimeContributions: 0, mismatches: 0, reasons: ["duplicate play"] }) }));
  assert.equal(r.status, "partial");
  assert.equal(stage(r, "ledger")?.status, "failed");
  assert.ok(r.snapshot?.activated);
});

test("without a ledger builder the stage is skipped and the existing file is used", async () => {
  const r = await runUnifiedUpdate(baseOpts, deps({ buildLedger: undefined }));
  assert.equal(stage(r, "ledger")?.status, "skipped");
  assert.equal(r.status, "success");
});

test("a context failure is partial but the snapshot still refreshes", async () => {
  const r = await runUnifiedUpdate(baseOpts, deps({ runContextImport: async () => ({ runId: 2, status: "failed", outcomes: [{ key: "snap_counts_2026", label: "Snap counts 2026", action: "failed", error: "x" }] }) }));
  assert.equal(r.status, "partial");
  assert.ok(r.snapshot?.activated);
});

test("a snapshot that fails validation is not activated", async () => {
  const r = await runUnifiedUpdate(baseOpts, deps({ refreshSnapshot: async () => ({ ok: false, activated: false, snapshotId: "snap-2", previousSnapshotId: null, seconds: 1, errors: ["empty"], warnings: [], reason: "validation failed" }) }));
  assert.equal(r.status, "partial");
  assert.equal(r.snapshot?.activated, false);
  assert.equal(stage(r, "snapshot")?.status, "failed");
});

test("skipSnapshot leaves the active snapshot untouched", async () => {
  const r = await runUnifiedUpdate({ ...baseOpts, skipSnapshot: true }, deps());
  assert.equal(stage(r, "snapshot")?.status, "skipped");
  assert.equal(r.snapshot, null);
});
