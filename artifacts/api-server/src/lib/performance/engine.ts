/**
 * Pure calculations for the Performance Lab, ported unchanged in behaviour from the
 * supplied engine. It never changes or replaces the official box score: every result
 * returns the original NFL statistic untouched alongside a hypothetical reconstruction.
 */

export type AdjustmentStat =
  | "rushing_yards"
  | "carries"
  | "passing_yards"
  | "attempts"
  | "receiving_yards"
  | "receptions";

export type PlayFamily = "rush" | "pass" | "receive";
export type PlayField = "yards" | "count";

/** Each adjustable statistic mapped to its play family, play field and yardage companion. */
export const families = Object.freeze({
  rushing_yards: ["rush", "yards", "rushing_yards"],
  carries: ["rush", "count", "rushing_yards"],
  passing_yards: ["pass", "yards", "passing_yards"],
  attempts: ["pass", "count", "passing_yards"],
  receiving_yards: ["receive", "yards", "receiving_yards"],
  receptions: ["receive", "count", "receiving_yards"],
}) as unknown as Readonly<Record<AdjustmentStat, readonly [PlayFamily, PlayField, AdjustmentStat]>>;

export const ADJUSTABLE_STATS = Object.keys(families) as AdjustmentStat[];

export type LedgerPlay = { family: PlayFamily; playId: number; quarter: number; yards: number; count: number };

export type LedgerRow = {
  gameId: string;
  playerId: string;
  official: Record<string, number | null | undefined>;
  valid: Record<string, boolean | undefined>;
  plays: LedgerPlay[];
};

export type ExcludedPlay = LedgerPlay & { reason: "overtime" | "longest" };

export type Adjustment = {
  gameId: string;
  playerId: string;
  original: number | null;
  adjusted: number | null;
  excluded: ExcludedPlay[];
  reason: string | null;
};

export type AdjustmentOptions = { removeLongest?: number; excludeOvertime?: boolean };

/** Adjust one player-game. Overtime plays are removed first, then the longest remaining
 * regulation plays. The same play is never removed twice, and the official total is never altered. */
export function adjustGame(row: LedgerRow, stat: string, options: AdjustmentOptions = {}): Adjustment {
  if (!Object.hasOwn(families, stat)) throw new RangeError("Unsupported statistic");
  const removeLongest = options.removeLongest ?? 0;
  const excludeOvertime = options.excludeOvertime ?? false;
  if (!Number.isInteger(removeLongest) || removeLongest < 0 || removeLongest > 10 || typeof excludeOvertime !== "boolean") {
    throw new RangeError("Invalid exclusion options");
  }
  const [family, field, yardStat] = families[stat as AdjustmentStat];
  const original = row.official[stat] ?? null;
  const fail = (reason: string): Adjustment => ({ gameId: row.gameId, playerId: row.playerId, original, adjusted: null, excluded: [], reason });
  if (!Number.isFinite(original)) return fail("Official statistic missing");
  if (!removeLongest && !excludeOvertime) {
    return { gameId: row.gameId, playerId: row.playerId, original, adjusted: original, excluded: [], reason: null };
  }
  if (!row.valid[stat] || (removeLongest && !row.valid[yardStat])) return fail("Play ledger does not reconcile to official totals");
  const plays = row.plays.filter((p) => p.family === family);
  const overtime = excludeOvertime ? plays.filter((p) => p.quarter > 4) : [];
  const longest = plays
    .filter((p) => (!excludeOvertime || p.quarter <= 4) && p.yards > 0 && (field !== "count" || p.count > 0))
    .sort((a, b) => b.yards - a.yards || a.playId - b.playId)
    .slice(0, removeLongest);
  const excluded: ExcludedPlay[] = [
    ...overtime.map((p) => ({ ...p, reason: "overtime" as const })),
    ...longest.map((p) => ({ ...p, reason: "longest" as const })),
  ];
  const adjusted = (original as number) - excluded.reduce((sum, p) => sum + p[field], 0);
  return { gameId: row.gameId, playerId: row.playerId, original, adjusted, excluded, reason: null };
}

export type PairedSummary = {
  sampleSize: number;
  average: number | null;
  over: number;
  under: number;
  push: number;
  overRate: number | null;
  underRate: number | null;
};

export type PairedResult = {
  original: PairedSummary;
  adjusted: PairedSummary;
  excludedGames: { gameId: string; reason: string | null }[];
};

/** Compare original and adjusted values against one threshold. Pushes are counted
 * separately and both summaries use exactly the same set of games. */
export function summarizePaired(adjustments: Adjustment[], line: number): PairedResult {
  if (!Number.isFinite(line)) throw new RangeError("A finite threshold is required");
  const valid = adjustments.filter((r) => Number.isFinite(r.original) && Number.isFinite(r.adjusted));
  const summary = (key: "original" | "adjusted"): PairedSummary => {
    const n = valid.length;
    const over = valid.filter((r) => (r[key] as number) > line).length;
    const under = valid.filter((r) => (r[key] as number) < line).length;
    return {
      sampleSize: n,
      average: n ? valid.reduce((s, r) => s + (r[key] as number), 0) / n : null,
      over,
      under,
      push: n - over - under,
      overRate: n ? over / n : null,
      underRate: n ? under / n : null,
    };
  };
  return {
    original: summary("original"),
    adjusted: summary("adjusted"),
    excludedGames: adjustments.filter((r) => !Number.isFinite(r.adjusted)).map((r) => ({ gameId: r.gameId, reason: r.reason })),
  };
}
