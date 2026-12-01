import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { activateSnapshot, pruneSnapshots, readActive, snapshotDir } from "./activation";

/** A snapshot switch is an atomic rename and a rollback is naming the previous one; these lock that in. */
async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "prop snapshots "));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}

const make = async (root: string, id: string) => { await mkdir(snapshotDir(root, id), { recursive: true }); };

test("a fresh root has no active snapshot", async () => {
  await withRoot(async (root) => { assert.equal(await readActive(root), null); });
});

test("activation records the previous snapshot for rollback", async () => {
  await withRoot(async (root) => {
    await make(root, "2026-11-28T00-00-00-000Z");
    await make(root, "2026-11-29T00-00-00-000Z");
    const a = await activateSnapshot(root, "2026-11-28T00-00-00-000Z");
    assert.equal(a.snapshotId, "2026-11-28T00-00-00-000Z");
    assert.equal(a.previousSnapshotId, null);
    const b = await activateSnapshot(root, "2026-11-29T00-00-00-000Z");
    assert.equal(b.snapshotId, "2026-11-29T00-00-00-000Z");
    assert.equal(b.previousSnapshotId, "2026-11-28T00-00-00-000Z");
    const rolled = await activateSnapshot(root, b.previousSnapshotId!);
    assert.equal(rolled.snapshotId, "2026-11-28T00-00-00-000Z");
    assert.equal(rolled.previousSnapshotId, "2026-11-29T00-00-00-000Z");
    assert.equal((await readActive(root))!.snapshotId, "2026-11-28T00-00-00-000Z");
  });
});

test("pruning never removes the active or the retained previous snapshot", async () => {
  await withRoot(async (root) => {
    for (const id of ["s1", "s2", "s3", "s4", "s5"]) await make(root, id);
    await activateSnapshot(root, "s4");
    await activateSnapshot(root, "s5");
    const removed = await pruneSnapshots(root, 1);
    assert.ok(removed.includes("s1"));
    const remaining = await readdir(root);
    assert.ok(remaining.includes("s4")); // previous, protected
    assert.ok(remaining.includes("s5")); // active, protected
  });
});

