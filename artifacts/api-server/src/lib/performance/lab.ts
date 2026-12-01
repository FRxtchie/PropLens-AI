import {
  ADJUSTABLE_STATS,
  adjustGame,
  families,
  summarizePaired,
  type Adjustment,
  type AdjustmentStat,
  type PairedResult,
} from "./engine";
import type { LabLedgerRow } from "./ledger";
import { summarizeHistorical } from "./historical";

export const LAB_LABELS: Record<string, string> = {
  rushing_yards: "Rushing yards",
  carries: "Carries",
  passing_yards: "Passing yards",
  attempts: "Pass attempts",
  receiving_yards: "Receiving yards",
  receptions: "Receptions",
};

export type LabGameInput = {
  gameId: string;
  week: number | null;
  seasonType: string;
  date: string;
  opponent: string;
  home: boolean;
  result: string | null;
  boxValue: number | null;
  boxStats?: Record<string, unknown>;
};

export type LabExcluded = { playId: number; quarter: number; yards: number; count: number; family: string; reason: string };

export type LabGameRow = {
  gameId: string;
  week: number | null;
  seasonType: string;
  date: string;
  opponent: string;
  home: boolean;
  result: string | null;
  boxValue: number | null;
  official: number | null;
  adjusted: number | null;
  excluded: LabExcluded[];
  excludedYards: number;
  reason: string | null;
  hasLedger: boolean;
  reconciled: boolean;
  boxMatchesLedger: boolean | null;
  threshold: number | null;
  lineRetrievedAt: string | null;
};

export type LabStatSummary = { stat: string; label: string; paired: PairedResult };

export type LabCoverage = {
  games: number;
  withLedger: number;
  missingLedger: number;
  unreconciled: number;
  flaggedStatCases: number;
  lastImportedAt: string | null;
  note: string;
};

export type LabResult = {
  stat: string;
  line: number;
  removeLongest: number;
  excludeOvertime: boolean;
  paired: PairedResult;
  games: LabGameRow[];
  allStats: LabStatSummary[];
  coverage: LabCoverage;
  warnings: string[];
  thresholdMode: "manual" | "historical";
  historicalLineGames: number;
  missingLineGames: number;
  marketNote: string;
};

export const LAB_METHOD_NOTE =
  "Adjusted figures are a hypothetical statistical reconstruction using only the selected exclusions. When enabled, overtime is removed first; then the selected longest remaining positive plays are removed from a confirmed ledger. They are not official statistics, not a forecast, and not a basis for a wager. The original box score is never changed.";

export function fieldFor(stat: string): "yards" | "count" {
  if (!Object.hasOwn(families, stat)) throw new RangeError("Unsupported statistic");
  return families[stat as AdjustmentStat][1];
}

export function buildLab(input: {
  games: LabGameInput[];
  ledger: Map<string, LabLedgerRow>;
  stat: string;
  line: number;
  removeLongest: number;
  excludeOvertime: boolean;
  thresholdMode?: "manual" | "historical";
  historicalLines?: Map<string, { line: number; retrievedAt: string | null }>;
}): LabResult {
  const { games, ledger, stat, line, removeLongest, excludeOvertime } = input;
  const thresholdMode = input.thresholdMode ?? "manual";
  const historicalLines = input.historicalLines ?? new Map();
  if (!Object.hasOwn(families, stat)) throw new RangeError("Unsupported statistic");

  // Revalidate against current box scores on every request; imported match flags can become stale.
  // Clone validity flags so neither frozen ledger values nor source box scores are ever changed.
  const safeLedger = new Map<string, LabLedgerRow>();
  for (const g of games) {
    const row = ledger.get(g.gameId);
    if (!row) continue;
    const valid = { ...row.valid };
    for (const s of ADJUSTABLE_STATS) {
      if (row.reconciliationStatus !== "matched" || row.officialMatchesBox === false ||
          (s === stat && row.official[s] !== g.boxValue) ||
          (g.boxStats && row.official[s] !== g.boxStats[s])) valid[s] = false;
    }
    safeLedger.set(g.gameId,{...row,valid,allStatsValid: row.allStatsValid && !Object.values(valid).some(v => v === false)});
  }
  const adjustments: Adjustment[] = [];
  const rows: LabGameRow[] = games.map((g) => {
    const row = safeLedger.get(g.gameId) ?? null;
    const adjustment: Adjustment = row
      ? adjustGame(row, stat, { removeLongest, excludeOvertime })
      : { gameId: g.gameId, playerId: "", original: g.boxValue, adjusted: null, excluded: [], reason: "Play ledger is not available for this game" };
    if (row && row.official[stat] !== g.boxValue) adjustment.reason = "Current box score differs from the frozen ledger; adjustment is blocked.";
    adjustment.original = g.boxValue;
    adjustments.push(adjustment);
    const excluded: LabExcluded[] = adjustment.excluded.map((p) => ({ playId: p.playId, quarter: p.quarter, yards: p.yards, count: p.count, family: p.family, reason: p.reason }));
    return {
      gameId: g.gameId, week: g.week, seasonType: g.seasonType, date: g.date, opponent: g.opponent, home: g.home, result: g.result,
      boxValue: g.boxValue, official: g.boxValue, adjusted: adjustment.adjusted, excluded,
      excludedYards: adjustment.excluded.reduce((s, p) => s + p.yards, 0),
      reason: adjustment.reason, hasLedger: row !== null, reconciled: row !== null && adjustment.adjusted !== null,
      boxMatchesLedger: row && g.boxValue !== null ? row.official[stat] === g.boxValue : null,
      threshold: thresholdMode === "historical" ? historicalLines.get(g.gameId)?.line ?? null : line,
      lineRetrievedAt: historicalLines.get(g.gameId)?.retrievedAt ?? null,
    };
  });

  const paired = thresholdMode === "historical" ? summarizeHistorical(adjustments,new Map([...historicalLines].map(([id,h]) => [id,h.line]))) : summarizePaired(adjustments, line);

  const ledgerRows = [...safeLedger.values()];
  const allStats: LabStatSummary[] = thresholdMode === "historical" ? [] : ADJUSTABLE_STATS.map((s) => ({
    stat: s,
    label: LAB_LABELS[s] ?? s,
    // A line for one market cannot grade a different statistic. These are manual-line comparisons only.
    paired: summarizePaired(ledgerRows.map((r) => adjustGame(r, s, { removeLongest, excludeOvertime })), line),
  }));

  const withLedger = ledgerRows.length;
  const missingLedger = Math.max(0, games.length - withLedger);
  const unreconciled = ledgerRows.filter(r => r.reconciliationStatus !== "matched" || r.officialMatchesBox === false ||
    ADJUSTABLE_STATS.some(s => r.valid[s] === false && ledger.get(r.gameId)?.valid[s] === true)).length;
  const flaggedStatCases = ledgerRows.reduce((n,r) => n + ADJUSTABLE_STATS.filter(s => ledger.get(r.gameId)?.valid[s] === false).length,0);
  const lastImportedAt = ledgerRows.reduce<string | null>((m, r) => (r.importedAt && (!m || r.importedAt > m) ? r.importedAt : m), null);

  const warnings: string[] = [LAB_METHOD_NOTE];
  warnings.push("Averages and frequencies count only games with a confirmed, reconciled play ledger. A game whose ledger is missing or does not reconcile is reported as unavailable rather than estimated, and is left out of every adjusted figure.");
  if (missingLedger > 0) warnings.push(missingLedger + " of " + games.length + " games in this sample have no play ledger and are shown as unavailable for adjustment.");
  if (unreconciled > 0) warnings.push(unreconciled + " game(s) do not reconcile to the official box score, so their adjustments are blocked.");
  if (flaggedStatCases > 0) warnings.push(flaggedStatCases + " game(s) contain a statistic whose reconstructed total differs from the official value; those specific adjustments are blocked.");
  if (paired.original.sampleSize < 5) warnings.push("Very small adjusted sample: " + paired.original.sampleSize + " games. Treat any change in the rate as noise, not evidence.");
  if (removeLongest === 0 && !excludeOvertime) warnings.push("No exclusion rule is selected, so every adjusted value equals the original.");
  const historicalLineGames = games.filter(g => historicalLines.has(g.gameId)).length;
  const marketNote = "EndzoneAPI cached historical closing consensus, not a live/executable book quote. Retrieval time is not the original closing capture time, which is unavailable. Each game uses its own line; missing lines are excluded, never replaced by the manual threshold.";
  if (thresholdMode === "historical") warnings.push(marketNote);

  return {
    stat, line, removeLongest, excludeOvertime, paired, games: rows, allStats,
    coverage: { games: games.length, withLedger, missingLedger, unreconciled, flaggedStatCases, lastImportedAt, note: LAB_METHOD_NOTE },
    warnings,thresholdMode,historicalLineGames,missingLineGames: games.length-historicalLineGames,marketNote,
  };
}
