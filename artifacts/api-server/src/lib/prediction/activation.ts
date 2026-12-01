/**
 * Snapshot activation bookkeeping (Phase 2).
 *
 * A snapshot only becomes live when this pointer names it, so switching snapshots is one atomic
 * rename and rolling back is just naming the previous one. Deliberately free of database imports so
 * the export CLI, the supervisor and the tests can all share it.
 */

import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export type ActivePointer = { snapshotId: string; activatedAt: string; previousSnapshotId: string | null };

/** The active snapshot is recorded in a small file so activation is a single atomic rename. */
export async function readActive(root: string): Promise<ActivePointer | null> {
  try {
    return JSON.parse(await readFile(path.join(root, "active.json"), "utf8")) as ActivePointer;
  } catch {
    return null;
  }
}

export async function activateSnapshot(root: string, snapshotId: string): Promise<ActivePointer> {
  await stat(path.join(root, snapshotId));
  const prev = await readActive(root);
  const pointer: ActivePointer = { snapshotId, activatedAt: new Date().toISOString(), previousSnapshotId: prev?.snapshotId ?? null };
  const temporary = path.join(root, `active.json.${process.pid}.partial`);
  await writeFile(temporary, JSON.stringify(pointer, null, 2));
  await rename(temporary, path.join(root, "active.json"));
  return pointer;
}

/** Keeps disk bounded; the active and previous snapshots are always retained for rollback. */
export async function pruneSnapshots(root: string, keep = 3): Promise<string[]> {
  const active = await readActive(root);
  const entries = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
  const protectedIds = new Set([active?.snapshotId, active?.previousSnapshotId].filter(Boolean) as string[]);
  const removable = entries.filter((e) => !protectedIds.has(e)).slice(keep);
  for (const name of removable) await rm(path.join(root, name), { recursive: true, force: true });
  return removable;
}

/** Resolves one snapshot's directory path. */
export const snapshotDir = (root: string, id: string) => path.join(root, id);
