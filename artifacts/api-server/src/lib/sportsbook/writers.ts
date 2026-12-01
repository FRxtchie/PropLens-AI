import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  db, nflPlayerGameStatsTable, sbGameConsensusTable, sbGameOddsTable, sbPropHistoryTable, sbPropLinesTable, sbSportsbooksTable,
} from "@workspace/db";
import { BOOK_LABELS, type PropKey } from "./catalog";
import type { NormalizedBookOdds, NormalizedConsensus, NormalizedHistoryRow, NormalizedPropLine } from "./normalize";

/**
 * Database reads and writes for the sportsbook tables. No provider calls and no credit logic live
 * here; this module only moves already-validated rows in and out of PostgreSQL.
 *
 * Every write is an upsert on the provider identity key, so re-fetching a game updates the rows that
 * changed without duplicating the ones that did not.
 */

export const bookLabel = (key: string): string => BOOK_LABELS[key] ?? key;

/** Providers hand back ISO strings; the timestamp columns want Date or null, never a string. */
const ts = (value: string | null): Date | null => (value === null ? null : new Date(value));

export async function upsertSportsbooks(keys: readonly string[]): Promise<void> {
  const unique = [...new Set(keys.filter((k) => k !== ""))];
  if (!unique.length) return;
  await db
    .insert(sbSportsbooksTable)
    .values(unique.map((key) => ({ key, title: bookLabel(key) })))
    .onConflictDoUpdate({ target: sbSportsbooksTable.key, set: { lastSeenAt: sql`now()` } });
}

/** Upsert per-book prop lines on game/player/market/book/snapshot. */
export async function upsertPropLines(rows: readonly NormalizedPropLine[]): Promise<number> {
  if (!rows.length) return 0;
  await upsertSportsbooks(rows.map((r) => r.bookmaker));
  await db
    .insert(sbPropLinesTable)
    .values(rows.map((r) => ({ ...r, capturedAt: ts(r.capturedAt), scheduledStart: ts(r.scheduledStart) })))
    .onConflictDoUpdate({
      target: [sbPropLinesTable.gameId, sbPropLinesTable.gsisId, sbPropLinesTable.market, sbPropLinesTable.bookmaker, sbPropLinesTable.snapshotType],
      set: {
        playerName: sql`excluded.player_name`,
        prop: sql`excluded.prop`,
        line: sql`excluded.line`,
        overOdds: sql`excluded.over_odds`,
        underOdds: sql`excluded.under_odds`,
        capturedAt: sql`excluded.captured_at`,
        scheduledStart: sql`excluded.scheduled_start`,
        minutesBeforeStart: sql`excluded.minutes_before_start`,
        providerSource: sql`excluded.provider_source`,
        retrievedAt: sql`now()`
      },
    });
  return rows.length;
}

/** Upsert game odds and the provider consensus in one transaction. */
export async function upsertGameOdds(books: readonly NormalizedBookOdds[], consensus: NormalizedConsensus | null): Promise<number> {
  return db.transaction(async (tx) => {
    if (books.length) {
      await tx
        .insert(sbGameOddsTable)
        .values(books.map((b) => ({ ...b, capturedAt: ts(b.capturedAt) })))
        .onConflictDoUpdate({
          target: [sbGameOddsTable.gameId, sbGameOddsTable.bookmaker, sbGameOddsTable.snapshotType],
          set: {
            spreadHome: sql`excluded.spread_home`,
            spreadAway: sql`excluded.spread_away`,
            spreadHomeOdds: sql`excluded.spread_home_odds`,
            spreadAwayOdds: sql`excluded.spread_away_odds`,
            totalLine: sql`excluded.total_line`,
            totalOverOdds: sql`excluded.total_over_odds`,
            totalUnderOdds: sql`excluded.total_under_odds`,
            mlHome: sql`excluded.ml_home`,
            mlAway: sql`excluded.ml_away`,
            capturedAt: sql`excluded.captured_at`,
            providerSource: sql`excluded.provider_source`,
            retrievedAt: sql`now()`
          },
        });
    }
    if (consensus) {
      await tx
        .insert(sbGameConsensusTable)
        .values({ ...consensus, kickoff: ts(consensus.kickoff), capturedAt: ts(consensus.capturedAt) })
        .onConflictDoUpdate({
          target: sbGameConsensusTable.gameId,
          set: {
            awayTeam: sql`excluded.away_team`,
            homeTeam: sql`excluded.home_team`,
            kickoff: sql`excluded.kickoff`,
            spreadLine: sql`excluded.spread_line`,
            totalLine: sql`excluded.total_line`,
            homeMoneyline: sql`excluded.home_moneyline`,
            awayMoneyline: sql`excluded.away_moneyline`,
            bookmakerCount: sql`excluded.bookmaker_count`,
            capturedAt: sql`excluded.captured_at`,
            retrievedAt: sql`now()`
          },
        });
    }
    return books.length;
  });
}

/**
 * Upsert historical consensus lines.
 *
 * A provider actual is stored beside the app own actual rather than replacing it: the app own
 * nflverse statistic is the value used for grading, and the provider figure is kept so a disagreement
 * is inspectable instead of silently resolved.
 */
export async function upsertPropHistory(
  gsisId: string,
  prop: PropKey,
  market: string,
  rows: readonly NormalizedHistoryRow[],
  actualByGame: ReadonlyMap<string, number | null>,
): Promise<number> {
  if (!rows.length) return 0;
  await db
    .insert(sbPropHistoryTable)
    .values(
      rows.map((r) => {
        const actual = actualByGame.get(r.gameId) ?? null;
        return {
          gsisId,
          prop,
          market,
          gameId: r.gameId,
          gameDate: r.gameDate,
          line: r.line,
          openLine: r.openLine,
          overOdds: r.overOdds,
          underOdds: r.underOdds,
          books: r.books,
          providerActual: r.providerActual,
          providerResult: r.providerResult,
          margin: r.margin,
          actual,
          actualSource: actual === null ? "none" : "nflverse",
        };
      }),
    )
    .onConflictDoUpdate({
      target: [sbPropHistoryTable.gsisId, sbPropHistoryTable.market, sbPropHistoryTable.gameId],
      set: {
        prop: sql`excluded.prop`,
        gameDate: sql`excluded.game_date`,
        line: sql`excluded.line`,
        openLine: sql`excluded.open_line`,
        overOdds: sql`excluded.over_odds`,
        underOdds: sql`excluded.under_odds`,
        books: sql`excluded.books`,
        providerActual: sql`excluded.provider_actual`,
        providerResult: sql`excluded.provider_result`,
        margin: sql`excluded.margin`,
        actual: sql`coalesce(excluded.actual, sb_prop_history.actual)`,
        actualSource: sql`case when excluded.actual is null then sb_prop_history.actual_source else excluded.actual_source end`,
        retrievedAt: sql`now()`
      },
    });
  return rows.length;
}

export type StoredPropLine = {
  gameId: string;
  gsisId: string;
  playerName: string | null;
  prop: string;
  market: string;
  bookmaker: string;
  snapshotType: string;
  line: number | null;
  overOdds: number | null;
  underOdds: number | null;
  capturedAt: Date | null;
  scheduledStart: Date | null;
};

export async function readPropLines(gameId: string, gsisId: string, market: string): Promise<StoredPropLine[]> {
  return db
    .select({
      gameId: sbPropLinesTable.gameId,
      gsisId: sbPropLinesTable.gsisId,
      playerName: sbPropLinesTable.playerName,
      prop: sbPropLinesTable.prop,
      market: sbPropLinesTable.market,
      bookmaker: sbPropLinesTable.bookmaker,
      snapshotType: sbPropLinesTable.snapshotType,
      line: sbPropLinesTable.line,
      overOdds: sbPropLinesTable.overOdds,
      underOdds: sbPropLinesTable.underOdds,
      capturedAt: sbPropLinesTable.capturedAt,
      scheduledStart: sbPropLinesTable.scheduledStart,
    })
    .from(sbPropLinesTable)
    .where(and(eq(sbPropLinesTable.gameId, gameId), eq(sbPropLinesTable.gsisId, gsisId), eq(sbPropLinesTable.market, market)));
}

export async function readGameOdds(gameId: string) {
  return db.select().from(sbGameOddsTable).where(eq(sbGameOddsTable.gameId, gameId)).orderBy(sbGameOddsTable.bookmaker);
}

export async function readGameConsensus(gameId: string) {
  const rows = await db.select().from(sbGameConsensusTable).where(eq(sbGameConsensusTable.gameId, gameId)).limit(1);
  return rows[0] ?? null;
}

export async function readPropHistory(gsisId: string, market: string) {
  return db
    .select()
    .from(sbPropHistoryTable)
    .where(and(eq(sbPropHistoryTable.gsisId, gsisId), eq(sbPropHistoryTable.market, market)))
    .orderBy(desc(sbPropHistoryTable.gameDate), desc(sbPropHistoryTable.gameId));
}

/**
 * The app own recorded values for these games, used to grade a historical line.
 *
 * This reads the statistics already in the database, so grading a line never costs a provider call, and
 * a game the app has no row for stays ungraded rather than being treated as a zero.
 */
export async function readActuals(gsisId: string, gameIds: readonly string[], statKey: string): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (!gameIds.length) return out;
  const rows = await db
    .select({ gameId: nflPlayerGameStatsTable.gameId, stats: nflPlayerGameStatsTable.stats })
    .from(nflPlayerGameStatsTable)
    .where(and(eq(nflPlayerGameStatsTable.playerId, gsisId), inArray(nflPlayerGameStatsTable.gameId, [...gameIds])));
  for (const row of rows) {
    const value = (row.stats as Record<string, unknown> | null)?.[statKey];
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    out.set(row.gameId, Number.isFinite(n) ? n : null);
  }
  return out;
}
