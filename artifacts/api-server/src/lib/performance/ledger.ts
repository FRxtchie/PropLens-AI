import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type { LedgerPlay, LedgerRow } from "./engine";

/** One ledger record enriched with the reconciliation facts the lab reports on. */
export type LabLedgerRow = LedgerRow & {
  season: number;
  week: number | null;
  seasonType: string | null;
  playCount: number;
  allStatsValid: boolean;
  officialMatchesBox: boolean | null;
  reconciliationStatus: string;
  importedAt: string | null;
};

export type LedgerCoverage = {
  games: number;
  withLedger: number;
  missingLedger: number;
  unreconciled: number;
  flaggedStatCases: number;
  lastImportedAt: string | null;
};

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  const maybe = result as { rows?: unknown } | null;
  return maybe && Array.isArray(maybe.rows) ? (maybe.rows as Record<string, unknown>[]) : [];
}

const asRecord = (v: unknown): Record<string, number | null | undefined> => (v && typeof v === "object" ? (v as Record<string, number | null | undefined>) : {});
const asBools = (v: unknown): Record<string, boolean | undefined> => (v && typeof v === "object" ? (v as Record<string, boolean | undefined>) : {});
const asPlays = (v: unknown): LedgerPlay[] => (Array.isArray(v) ? (v as LedgerPlay[]) : []);

/** Reads the imported play ledger for one player and season from PostgreSQL. Never writes. */
export async function loadLedger(playerId: string, season: number, seasonType: string): Promise<Map<string, LabLedgerRow>> {
  const res = await db.execute(sql`
    select game_id, season, week, season_type, official, valid, plays, play_count,
           all_stats_valid, official_matches_box, reconciliation_status, imported_at
    from nfl_player_game_play_ledger
    where player_id = ${playerId} and season = ${season} and season_type = ${seasonType}`);
  const out = new Map<string, LabLedgerRow>();
  for (const r of rowsOf(res)) {
    const gameId = String(r.game_id);
    out.set(gameId, {
      gameId,
      playerId,
      official: asRecord(r.official),
      valid: asBools(r.valid),
      plays: asPlays(r.plays),
      season: Number(r.season),
      week: r.week === null || r.week === undefined ? null : Number(r.week),
      seasonType: r.season_type === null || r.season_type === undefined ? null : String(r.season_type),
      playCount: Number(r.play_count ?? 0),
      allStatsValid: r.all_stats_valid === true,
      officialMatchesBox: r.official_matches_box === null || r.official_matches_box === undefined ? null : r.official_matches_box === true,
      reconciliationStatus: String(r.reconciliation_status ?? "unknown"),
      importedAt: r.imported_at === null || r.imported_at === undefined ? null : String(r.imported_at),
    });
  }
  return out;
}

export function ledgerCoverage(games: number, rows: LabLedgerRow[]): LedgerCoverage {
  const withLedger = rows.length;
  const unreconciled = rows.filter((r) => r.reconciliationStatus !== "matched").length;
  const flaggedStatCases = rows.filter((r) => !r.allStatsValid).length;
  const lastImportedAt = rows.reduce<string | null>((m, r) => (r.importedAt && (!m || r.importedAt > m) ? r.importedAt : m), null);
  return { games, withLedger, missingLedger: Math.max(0, games - withLedger), unreconciled, flaggedStatCases, lastImportedAt };
}
