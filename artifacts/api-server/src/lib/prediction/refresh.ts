import { activateSnapshot, exportSnapshot, pruneSnapshots, readActive } from "./snapshot";

/**
 * Snapshot refresh orchestration (Phase 8B, section 2).
 *
 * Ties the existing export/validate/activate pipeline into a single call so an automatic update can
 * refresh the prediction data without a human: export from the live database, refuse to activate a
 * snapshot that fails validation, and atomically switch to the new one only when it is valid. The
 * previous snapshot the pointer names is always retained, so switching back is naming it again.
 */

export type SnapshotRefreshResult = {
  ok: boolean;
  activated: boolean;
  snapshotId: string | null;
  previousSnapshotId: string | null;
  seconds: number;
  errors: string[];
  warnings: string[];
  reason: string | null;
};

export async function refreshAndActivateSnapshot(opts: { root: string; seasons?: number[]; keep?: number }): Promise<SnapshotRefreshResult> {
  const result = await exportSnapshot({ root: opts.root, seasons: opts.seasons });
  const errors = result.manifest.validation.errors;
  const warnings = result.manifest.validation.warnings;
  if (!result.manifest.validation.ok) {
    return {
      ok: false, activated: false, snapshotId: result.snapshotId, previousSnapshotId: null,
      seconds: result.seconds, errors, warnings,
      reason: "The new snapshot failed validation and was not activated; the previous snapshot remains current.",
    };
  }
  const pointer = await activateSnapshot(opts.root, result.snapshotId);
  await pruneSnapshots(opts.root, opts.keep ?? 3);
  return {
    ok: true, activated: true, snapshotId: pointer.snapshotId, previousSnapshotId: pointer.previousSnapshotId,
    seconds: result.seconds, errors, warnings, reason: null,
  };
}

/** Switches back to the snapshot retained before the last activation. Null when there is nothing to roll back to. */
export async function rollbackSnapshot(root: string): Promise<{ snapshotId: string; previousSnapshotId: string | null } | null> {
  const active = await readActive(root);
  if (!active?.previousSnapshotId) return null;
  const pointer = await activateSnapshot(root, active.previousSnapshotId);
  return { snapshotId: pointer.snapshotId, previousSnapshotId: pointer.previousSnapshotId };
}
