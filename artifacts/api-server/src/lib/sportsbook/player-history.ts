import { db, sbPropHistoryTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { MARKET_ATTRIBUTION } from "./views";
import { marketForProp } from "./research-math";

export type MarketSummary = { sampleSize: number; average: number | null; over: number; under: number; push: number; overRate: number | null };
export type MarketGameRow = { gameId: string; date: string; opponent: string; openingLine: number | null; closingLine: number | null; actual: number | null; outcome: string | null; hasLine: boolean; retrievedAt: string | null };
export type MarketBlock = {
  available: boolean;
  prop: string;
  market: string | null;
  gamesWithLines: number;
  games: number;
  fixedThreshold: MarketSummary;
  actualLine: MarketSummary;
  missingGames: number;
  history: MarketGameRow[];
  source: string;
  attribution: string;
};

export type HistoryRow = { gameId: string; line: number | null; openLine: number | null; actual: number | null; providerActual: number | null; providerResult: string | null; gameDate: string | null; retrievedAt?: string | null };
export type MarketGameInput = { gameId: string; date: string; opponent: string; value: number | null };

const grade = (rows: { value: number | null; line: number | null }[]): MarketSummary => {
  const graded = rows.filter((r) => r.value !== null && r.line !== null) as { value: number; line: number }[];
  const over = graded.filter((r) => r.value > r.line).length;
  const under = graded.filter((r) => r.value < r.line).length;
  return {
    sampleSize: graded.length,
    average: graded.length ? graded.reduce((s, r) => s + r.value, 0) / graded.length : null,
    over,
    under,
    push: graded.length - over - under,
    overRate: graded.length ? over / graded.length : null,
  };
};

/** Fixed-threshold and actual-line rates are kept separate. A game with no stored line is never a loss. */
export function buildMarketBlock(input: { prop: string; line: number; games: MarketGameInput[]; history: HistoryRow[] }): MarketBlock {
  const market = marketForProp(input.prop);
  const byGame = new Map(input.history.map((h) => [h.gameId, h]));
  const history: MarketGameRow[] = input.games.map((g) => {
    const h = byGame.get(g.gameId);
    const actual = g.value;
    const closingLine = h?.line ?? null;
    const outcome = actual !== null && closingLine !== null ? (actual > closingLine ? "over" : actual < closingLine ? "under" : "push") : null;
    return { gameId: g.gameId, date: g.date, opponent: g.opponent, openingLine: h?.openLine ?? null, closingLine, actual, outcome, hasLine: closingLine !== null, retrievedAt: h?.retrievedAt ?? null };
  });
  const gamesWithLines = history.filter((h) => h.hasLine).length;
  return {
    available: market !== null && gamesWithLines > 0,
    prop: input.prop,
    market,
    gamesWithLines,
    games: input.games.length,
    fixedThreshold: grade(input.games.map((g) => ({ value: g.value, line: input.line }))),
    actualLine: grade(history.map((h) => ({ value: h.actual, line: h.closingLine }))),
    missingGames: input.games.length - gamesWithLines,
    history,
    source: "EndzoneAPI cached history, graded against this database own nflverse statistics",
    attribution: MARKET_ATTRIBUTION.join(" "),
  };
}

/** Reads cached historical prop lines only. Never fetches from the provider. */
export async function loadPropHistory(playerId: string, prop: string): Promise<HistoryRow[]> {
  if (marketForProp(prop) === null) return [];
  const rows = await db.select().from(sbPropHistoryTable).where(and(eq(sbPropHistoryTable.gsisId, playerId), eq(sbPropHistoryTable.prop, prop)));
  return rows.map((r) => ({ gameId: r.gameId, line: r.line, openLine: r.openLine, actual: r.actual, providerActual: r.providerActual, providerResult: r.providerResult, gameDate: r.gameDate ?? null, retrievedAt: r.retrievedAt.toISOString() }));
}
