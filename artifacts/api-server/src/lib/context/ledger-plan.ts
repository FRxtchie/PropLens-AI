/**
 * Pure planning for an incremental play-ledger refresh (Phase 8B, section 3).
 *
 * A full historical rebuild is never required: a refresh only writes ledger rows that are new or whose
 * content changed against the source, and never deletes a row that has disappeared upstream. This keeps
 * existing historical ledger records intact while allowing newly completed games (and corrected source
 * records) to appear in Performance Lab. No database import so the decision can be unit tested.
 *
 * The content hash covers exactly the fields the Lab reconstructs from: the frozen official box score,
 * the supplied validity flags and the play list. Reconciliation columns are derived afterwards and are
 * deliberately excluded, so a reconciliation-only change does not count as a content change.
 */

import { createHash } from "node:crypto";

export type LedgerContent = {
  gameId: string;
  playerId: string;
  official: Record<string, number>;
  valid: Record<string, boolean>;
  plays: unknown[];
};

export type LedgerPlan = {
  /** Rows with no existing entry for their (game_id, player_id) key. */
  insert: LedgerContent[];
  /** Rows whose stored content hash differs from the incoming one. */
  update: LedgerContent[];
  /** Rows already stored with identical content. */
  unchanged: number;
};

/** Stable hash of the reconstructable content of one ledger row. */
export function ledgerContentHash(row: LedgerContent): string {
  return createHash("sha256")
    .update(JSON.stringify([row.official, row.valid, row.plays]))
    .digest("hex");
}

const keyOf = (row: Pick<LedgerContent, "gameId" | "playerId">) => `${row.gameId}|${row.playerId}`;

/** Per-row decision, shared by the batch planner and the streaming refresher so they cannot drift. */
export function planLedgerRow(existing: Map<string, string | null>, row: LedgerContent): "insert" | "update" | "unchanged" {
  const key = keyOf(row);
  if (!existing.has(key)) return "insert";
  return existing.get(key) === ledgerContentHash(row) ? "unchanged" : "update";
}

/**
 * Splits incoming rows into insert / update / unchanged against the stored content hashes.
 * `existing` maps `${gameId}|${playerId}` to the stored content hash (null when the stored row
 * predates the hash column, which is treated as changed so it is rewritten once).
 */
export function planLedger(existing: Map<string, string | null>, rows: LedgerContent[]): LedgerPlan {
  const insert: LedgerContent[] = [];
  const update: LedgerContent[] = [];
  let unchanged = 0;
  for (const row of rows) {
    const decision = planLedgerRow(existing, row);
    if (decision === "insert") insert.push(row);
    else if (decision === "update") update.push(row);
    else unchanged++;
  }
  return { insert, update, unchanged };
}
