import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { PROP_KEYS, PROP_LABELS, type PropKey } from "./catalog";
import { ensureSportsbookSchema, readBudget, type BudgetSnapshot } from "./budget";
import { providerConfigured, sportsbookConfig } from "./config";
import { consensusLine, freshness, groupByThreshold, modelGap, priceAtThreshold, type Freshness, type ModelGap } from "./consensus";
import { historicalComparison, marketForProp, type HistoricalComparison } from "./research-math";
import { validationMaeFor } from "./validation-mae";
import { bookLabel, readActuals, readGameConsensus, readGameOdds, readPropHistory, readPropLines } from "./writers";

/**
 * Read-only sportsbook views.
 *
 * Nothing in this module can spend a credit: an empty cache is reported as unavailable and never
 * filled behind the caller. Thresholds and prices are kept separate, a stale snapshot is labelled
 * stale rather than hidden, and a missing actual stays ungraded instead of becoming a loss.
 */

export const isPropKey = (value: string): value is PropKey => (PROP_KEYS as readonly string[]).includes(value);

export const MARKET_ATTRIBUTION = [
  "Odds and player prop lines from EndzoneAPI, captured pre-game. EndzoneAPI is an independent provider, grants no league rights, and its records are overwritten when sources correct them, so no revision history is kept.",
];

export const HISTORY_LIMITATIONS = [
  "The historical figure is the consensus median across books: a research reference, not a price any single sportsbook was necessarily taking.",
  "Results are graded against the statistic recorded in this database. A game with no recorded value stays ungraded and is never counted as a loss.",
  "Provider history begins in 2023 and is not promised to be complete.",
];

const upcomingMs = (): number => sportsbookConfig.upcomingTtlMs;
const completedMs = (): number => sportsbookConfig.completedTtlMs;

export type HistoricalGameView = {
  gameId: string;
  gameDate: string | null;
  line: number | null;
  openLine: number | null;
  overOdds: number | null;
  underOdds: number | null;
  books: number | null;
  actual: number | null;
  actualSource: string | null;
  providerActual: number | null;
  providerResult: string | null;
  result: "over" | "under" | "push" | null;
  margin: number | null;
  void: boolean;
};

export type HistoricalView = {
  available: boolean;
  reason: string | null;
  games: HistoricalGameView[];
  comparison: HistoricalComparison;
  missingActuals: number;
  attribution: string[];
  limitations: string[];
};

const emptyHistory = (reason: string): HistoricalView => ({
  available: false, reason, games: [], comparison: historicalComparison([]), missingActuals: 0,
  attribution: MARKET_ATTRIBUTION, limitations: HISTORY_LIMITATIONS,
});

export async function getHistoricalView(playerId: string, prop: string): Promise<HistoricalView> {
  if (!isPropKey(prop)) return emptyHistory(`${prop} is not one of the six markets PropLens models.`);
  const market = marketForProp(prop);
  if (!market) return emptyHistory(`${prop} has no provider market mapping.`);
  const rows = await readPropHistory(playerId, market);
  if (!rows.length) return emptyHistory("No historical sportsbook lines are cached for this player and statistic yet.");
  const missing = rows.filter((r) => r.actual === null).map((r) => r.gameId);
  const backfilled = await readActuals(playerId, missing, prop);
  const games: HistoricalGameView[] = rows.map((r) => {
    const actual = r.actual ?? backfilled.get(r.gameId) ?? null;
    const line = r.line;
    const graded = actual !== null && line !== null;
    return {
      gameId: r.gameId,
      gameDate: r.gameDate,
      line,
      openLine: r.openLine,
      overOdds: r.overOdds,
      underOdds: r.underOdds,
      books: r.books,
      actual,
      actualSource: actual === null ? r.actualSource : "nflverse",
      providerActual: r.providerActual,
      providerResult: r.providerResult,
      result: !graded ? null : actual > line ? "over" : actual < line ? "under" : "push",
      margin: graded ? actual - line : null,
      void: actual === null && line === null,
    };
  });
  return {
    available: true, reason: null, games,
    comparison: historicalComparison(games.map((g) => ({ actual: g.actual, line: g.line, void: g.void }))),
    missingActuals: games.filter((g) => g.actual === null).length,
    attribution: MARKET_ATTRIBUTION, limitations: HISTORY_LIMITATIONS,
  };
}

export type ThresholdBookView = { bookmaker: string; label: string; overOdds: number | null; underOdds: number | null; capturedAt: string | null };
export type ThresholdView = { line: number; bookCount: number; overOdds: number | null; underOdds: number | null; books: ThresholdBookView[] };

export type PropMarketView = {
  available: boolean;
  reason: string | null;
  gameId: string;
  playerId: string;
  prop: string;
  propLabel: string;
  market: string;
  snapshotType: string | null;
  capturedAt: string | null;
  ageMinutes: number | null;
  freshness: Freshness;
  consensusLine: number | null;
  consensusOverOdds: number | null;
  consensusUnderOdds: number | null;
  booksPosting: number;
  thresholds: ThresholdView[];
  model: { projection: number | null; validationMae: number | null; gap: number | null; direction: ModelGap["direction"] | null; score: number | null; withinValidationNoise: boolean | null };
  history: HistoricalView;
  attribution: string[];
  limitations: string[];
};

export type PropMarketInput = { gameId: string; playerId: string; prop: string; projection?: number | null; established?: boolean; now?: number };

export async function getPropMarketView(input: PropMarketInput): Promise<PropMarketView> {
  const now = input.now ?? Date.now();
  const propLabel = isPropKey(input.prop) ? PROP_LABELS[input.prop] : input.prop;
  const market = isPropKey(input.prop) ? marketForProp(input.prop) ?? "" : "";
  const limitations = [
    "A sportsbook line is what the market posted: not a forecast and not an endorsement.",
    "Books are only compared with each other at the same threshold; a different price at a different threshold is a different bet.",
  ];
  const unavailable = (reason: string, history: HistoricalView): PropMarketView => ({
    available: false, reason, gameId: input.gameId, playerId: input.playerId, prop: input.prop, propLabel, market,
    snapshotType: null, capturedAt: null, ageMinutes: null, freshness: "missing",
    consensusLine: null, consensusOverOdds: null, consensusUnderOdds: null, booksPosting: 0, thresholds: [],
    model: { projection: input.projection ?? null, validationMae: null, gap: null, direction: null, score: null, withinValidationNoise: null },
    history, attribution: MARKET_ATTRIBUTION, limitations,
  });
  if (!isPropKey(input.prop)) return unavailable(`${input.prop} is not one of the six markets PropLens models.`, emptyHistory("Unsupported statistic."));
  const history = await getHistoricalView(input.playerId, input.prop);
  const stored = await readPropLines(input.gameId, input.playerId, market);
  if (!stored.length) return unavailable("No sportsbook line is cached for this game and statistic. An administrator can refresh this game to fetch one.", history);
  const closing = stored.filter((r) => r.snapshotType === "closing");
  const chosen = closing.length ? closing : stored;
  const snapshotType = closing.length ? "closing" : "opening";
  const raw = chosen.map((r) => ({ bookmaker: r.bookmaker, line: r.line, overOdds: r.overOdds, underOdds: r.underOdds, capturedAt: r.capturedAt ? r.capturedAt.toISOString() : null }));
  const stamps = raw.map((r) => r.capturedAt).filter((x): x is string => x !== null).sort();
  const capturedAt = stamps.length ? stamps[stamps.length - 1]! : null;
  const kickoff = chosen.find((r) => r.scheduledStart)?.scheduledStart ?? null;
  const ttlMs = kickoff && kickoff.getTime() <= now ? completedMs() : upcomingMs();
  const fresh = freshness(capturedAt, now, ttlMs);
  const line = consensusLine(raw);
  const groups = groupByThreshold(raw);
  const price = line === null ? { overOdds: null, underOdds: null, books: 0 } : priceAtThreshold(raw, line);
  const validationMae = validationMaeFor(input.prop, input.established === true);
  const projection = typeof input.projection === "number" && Number.isFinite(input.projection) ? input.projection : null;
  const gap = projection !== null && line !== null ? modelGap(projection, line, validationMae) : null;
  return {
    available: line !== null,
    reason: line === null ? "The cached rows for this game carry no numeric line." : fresh === "stale" ? "The cached line is older than its freshness window, so it is labelled stale and left out of any ranking." : null,
    gameId: input.gameId, playerId: input.playerId, prop: input.prop, propLabel, market,
    snapshotType, capturedAt,
    ageMinutes: capturedAt === null ? null : Math.max(0, Math.round((now - Date.parse(capturedAt)) / 60000)),
    freshness: fresh,
    consensusLine: line,
    consensusOverOdds: price.overOdds,
    consensusUnderOdds: price.underOdds,
    booksPosting: groups.reduce((max, g) => Math.max(max, g.bookCount), 0),
    thresholds: groups.map((g) => ({
      line: g.line, bookCount: g.bookCount, overOdds: g.overOdds, underOdds: g.underOdds,
      books: g.books.map((b) => ({ bookmaker: b.bookmaker, label: bookLabel(b.bookmaker), overOdds: b.overOdds, underOdds: b.underOdds, capturedAt: b.capturedAt })),
    })),
    model: { projection, validationMae, gap: gap?.gap ?? null, direction: gap?.direction ?? null, score: gap?.score ?? null, withinValidationNoise: gap?.withinValidationNoise ?? null },
    history, attribution: MARKET_ATTRIBUTION, limitations,
  };
}

export async function getGameOddsView(gameId: string) {
  const [consensus, books] = await Promise.all([readGameConsensus(gameId), readGameOdds(gameId)]);
  return {
    available: consensus !== null || books.length > 0,
    gameId,
    consensus: consensus === null ? null : {
      spreadLine: consensus.spreadLine, totalLine: consensus.totalLine,
      homeMoneyline: consensus.homeMoneyline, awayMoneyline: consensus.awayMoneyline,
      bookmakerCount: consensus.bookmakerCount, homeTeam: consensus.homeTeam, awayTeam: consensus.awayTeam,
      kickoff: consensus.kickoff ? consensus.kickoff.toISOString() : null,
      capturedAt: consensus.capturedAt ? consensus.capturedAt.toISOString() : null,
    },
    books: books.map((b) => ({ bookmaker: b.bookmaker, label: bookLabel(b.bookmaker), spreadHome: b.spreadHome, spreadAway: b.spreadAway, totalLine: b.totalLine, mlHome: b.mlHome, mlAway: b.mlAway, capturedAt: b.capturedAt ? b.capturedAt.toISOString() : null })),
    attribution: MARKET_ATTRIBUTION,
  };
}

export type RefreshAuthorization = "owner" | "development" | "unavailable";
export type BudgetStatus = { configured: boolean; ledger: BudgetSnapshot; refreshAuthorization: RefreshAuthorization };

export async function getBudgetStatus(refreshAuthorization: RefreshAuthorization = "unavailable"): Promise<BudgetStatus> {
  await ensureSportsbookSchema();
  return { configured: providerConfigured(), ledger: await readBudget(), refreshAuthorization };
}

/** The provider request log, so spend is auditable after the fact. */
export async function recentRequests(limit = 20) {
  const bounded = Math.min(Math.max(Math.trunc(limit), 1), 100);
  const result = await db.execute(sql`select id, tool, request_key, estimate_only, estimated_cost, credits_used, credits_remaining, http_status, status, duration_ms, error, started_at, finished_at from sb_api_requests order by id desc limit ${bounded}`);
  return ((result as { rows?: unknown[] }).rows ?? []) as Record<string, unknown>[];
}
