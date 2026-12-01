/**
 * Play-ledger generation (Phase 8C.1, section 1).
 *
 * A TypeScript port of the supplied `build_ledger.py`. It reconstructs each player's contribution to a
 * game from the nflverse play-by-play and compares it against the frozen official box score, using the
 * same families, the same skip rules and the same validity test, so a regenerated ledger reconciles
 * against the same `reconciliation.json`. This is the feature-generation methodology, unchanged; it is
 * deliberately database-free and side-effect-free so the reconstruction can be unit tested directly.
 * The streaming database-backed driver lives in ledger-generate.ts.
 */

export const LEDGER_FAMILIES = {
  rush: ["rushing_yards", "carries"],
  pass: ["passing_yards", "attempts"],
  receive: ["receiving_yards", "receptions"],
} as const;
export type LedgerFamily = keyof typeof LEDGER_FAMILIES;
export const LEDGER_STAT_KEYS = ["rushing_yards", "carries", "passing_yards", "attempts", "receiving_yards", "receptions"] as const;

const FAMILY_ORDER: Record<LedgerFamily, number> = { rush: 0, pass: 1, receive: 2 };

export type LedgerPlay = { family: LedgerFamily; playId: number; quarter: number; yards: number; count: number };

/** One play-by-play row, already reduced to the columns the ledger needs. */
export type PlayInput = {
  gameId: string; playId: number; quarter: number | null; playType: string | null;
  playDeleted: number; twoPoint: number; passAttempt: number; rushAttempt: number; sack: number; completePass: number;
  passerId: string | null; receiverId: string | null; rusherId: string | null;
  passingYards: number; receivingYards: number; rushingYards: number;
  lateralReceiverId: string | null; lateralReceivingYards: number; lateralRusherId: string | null; lateralRushingYards: number;
};

export type LedgerRow = {
  gameId: string; playerId: string; official: Record<string, number | null>; valid: Record<string, boolean>;
  plays: LedgerPlay[]; playCount: number; allStatsValid: boolean;
};

/** gameId|playerId -> family:playId -> contribution. Mirrors build_ledger.py's nested dict. */
export type LedgerAccumulator = Map<string, Map<string, LedgerPlay>>;

export const makeLedger = (): LedgerAccumulator => new Map();
export const ledgerKey = (gameId: string, playerId: string) => `${gameId}|${playerId}`;

/** A play is skipped when its game is not completed, it has no quarter, it is deleted, a two-point try, or a no-play. */
export function isPlayEligible(r: PlayInput, completedGames: ReadonlySet<string>): boolean {
  if (!completedGames.has(r.gameId)) return false;
  if (r.quarter === null || !Number.isFinite(r.quarter)) return false;
  if (r.playDeleted || r.twoPoint) return false;
  if (r.playType === "no_play") return false;
  return true;
}

function addContribution(led: LedgerAccumulator, r: PlayInput, playerId: string | null, family: LedgerFamily, yards: number, count: number): void {
  if (!playerId) return;
  if (yards === 0 && count === 0) return;
  const key = ledgerKey(r.gameId, playerId);
  let byPlay = led.get(key);
  if (!byPlay) { byPlay = new Map(); led.set(key, byPlay); }
  const pk = `${family}:${r.playId}`;
  const play = byPlay.get(pk) ?? { family, playId: r.playId, quarter: r.quarter ?? 0, yards: 0, count: 0 };
  play.yards += yards;
  play.count += count;
  byPlay.set(pk, play);
}

/** Applies one eligible play to the accumulator, reproducing every branch of the original `add()` calls. */
export function applyPlay(led: LedgerAccumulator, r: PlayInput): void {
  if (r.rushAttempt) {
    addContribution(led, r, r.rusherId, "rush", r.rushingYards, 1);
    addContribution(led, r, r.lateralRusherId, "rush", r.lateralRushingYards, 0);
  }
  if (r.passAttempt && !r.sack) addContribution(led, r, r.passerId, "pass", r.passingYards, 1);
  if (r.completePass) {
    addContribution(led, r, r.receiverId, "receive", r.receivingYards, 1);
    addContribution(led, r, r.lateralReceiverId, "receive", r.lateralReceivingYards, 0);
  }
}

/** A player's plays for one game, ordered exactly as the original (`playId`, then family). */
export function playsFor(led: LedgerAccumulator, gameId: string, playerId: string): LedgerPlay[] {
  const byPlay = led.get(ledgerKey(gameId, playerId));
  if (!byPlay) return [];
  return [...byPlay.values()].sort((a, b) => a.playId - b.playId || FAMILY_ORDER[a.family] - FAMILY_ORDER[b.family]);
}

/** Reconstructed totals for the six reconciliation statistics. */
export function sumsFor(plays: readonly LedgerPlay[]): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const k of LEDGER_STAT_KEYS) sums[k] = 0;
  for (const p of plays) {
    const [yardsKey, countKey] = LEDGER_FAMILIES[p.family];
    sums[yardsKey] += p.yards;
    sums[countKey] += p.count;
  }
  return sums;
}

/**
 * Per-statistic validity, exactly as the original: a stat is valid only when its game was both covered
 * by the play-by-play and completed, the official value is present, and it equals the reconstruction.
 */
export function validMap(official: Record<string, number | null>, sums: Record<string, number>, gameCompleted: boolean, gameCovered: boolean): Record<string, boolean> {
  const valid: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(official)) valid[k] = gameCovered && gameCompleted && v !== null && v === sums[k];
  return valid;
}

export function buildLedgerRow(args: { gameId: string; playerId: string; official: Record<string, number | null>; plays: LedgerPlay[]; gameCompleted: boolean; gameCovered: boolean }): LedgerRow {
  const sums = sumsFor(args.plays);
  const valid = validMap(args.official, sums, args.gameCompleted, args.gameCovered);
  const allStatsValid = LEDGER_STAT_KEYS.every((s) => valid[s] !== false);
  return { gameId: args.gameId, playerId: args.playerId, official: args.official, valid, plays: args.plays, playCount: args.plays.length, allStatsValid };
}

/** The reconciliation mismatch list the original writes to `mismatches.json`. */
export type LedgerMismatch = { gameId: string; playerId: string; stat: string; official: number; reconstructed: number };

export function mismatchesFor(row: LedgerRow, sums: Record<string, number>): LedgerMismatch[] {
  const out: LedgerMismatch[] = [];
  for (const [k, v] of Object.entries(row.official)) {
    if (v !== null && row.valid[k] === false) out.push({ gameId: row.gameId, playerId: row.playerId, stat: k, official: v, reconstructed: sums[k] ?? 0 });
  }
  return out;
}

export const overtimeContributions = (plays: readonly LedgerPlay[]): number => plays.reduce((n, p) => n + (p.quarter > 4 ? 1 : 0), 0);
