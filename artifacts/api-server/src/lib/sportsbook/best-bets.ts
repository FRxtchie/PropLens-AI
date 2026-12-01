import { createHash } from "node:crypto";
import { and, eq, gte } from "drizzle-orm";
import { db, nflGamesTable, nflPlayersTable, sbPropLinesTable } from "@workspace/db";
import { kickoffUtc } from "../prediction/kickoff";
import { activeSnapshot, predictionReadiness, projectPrediction, type PredictionResult } from "../prediction/service";
import { PROP_KEYS, PROP_LABELS, type PropKey } from "./catalog";
import { rankBestBets, type BestBetsFilters, type RankableQuote } from "./best-bets-ranking";
import { validationMaeFor } from "./validation-mae";
import { bookLabel } from "./writers";
import { logger } from "../logger";

const LINE_MAX_AGE_MS = 60 * 60 * 1000;
const RANKING_CACHE_MS = 30 * 1000;
const PROJECTION_CACHE_MS = 5 * 60 * 1000;
const PROJECTION_CONCURRENCY = 4;

type Quote = {
  id: number;
  gameId: string;
  playerId: string;
  playerName: string;
  headshot: string | null;
  prop: string;
  bookmaker: string;
  line: number;
  overOdds: number | null;
  underOdds: number | null;
  capturedAt: Date | null;
  retrievedAt: Date;
  gameDate: string;
  gameTime: string | null;
  gameType: string;
  week: number;
  homeTeam: string;
  awayTeam: string;
};

type CachedProjection = { expiresAt: number; promise: Promise<PredictionResult | null> };
type RankingCache = {
  expiresAt: number;
  generatedAt: string;
  model: { version: string | null; snapshotId: string | null; snapshotAt: string | null; ageHours: number | null; stale: boolean };
  coverage: { games: number; players: number; categories: number; freshQuotes: number; staleQuotes: number; projectedMarkets: number };
  candidates: RankableQuote[];
  quoteById: Map<string, { quote: Quote; projection: PredictionResult; kickoff: string }>;
  reason: string | null;
};

const projectionCache = new Map<string, CachedProjection>();
let rankingCache: { signature: string; result: RankingCache } | null = null;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const quoteId = (q: Quote) => [q.id, q.playerId, q.gameId, q.prop, q.bookmaker, q.line, q.capturedAt?.toISOString() ?? ""].join("|");
const propKey = (q: Quote, kickoff: string) => [q.playerId, q.gameId, q.prop, q.line, kickoff].join("|");
const currentBookKey = (q: Quote) => [q.playerId, q.gameId, q.prop, q.bookmaker].join("|");

async function loadQuotes(now: Date): Promise<Quote[]> {
  // Schedule dates are Eastern, while `now` is UTC. Include the previous UTC day so an evening
  // Eastern kickoff is not dropped after midnight UTC but before the game has started.
  const earliestScheduleDate = new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const rows = await db.select({
    id: sbPropLinesTable.id,
    gameId: sbPropLinesTable.gameId,
    playerId: sbPropLinesTable.gsisId,
    playerName: nflPlayersTable.name,
    headshot: nflPlayersTable.headshot,
    prop: sbPropLinesTable.prop,
    bookmaker: sbPropLinesTable.bookmaker,
    line: sbPropLinesTable.line,
    overOdds: sbPropLinesTable.overOdds,
    underOdds: sbPropLinesTable.underOdds,
    capturedAt: sbPropLinesTable.capturedAt,
    retrievedAt: sbPropLinesTable.retrievedAt,
    gameDate: nflGamesTable.gameday,
    gameTime: nflGamesTable.gametime,
    gameType: nflGamesTable.gameType,
    week: nflGamesTable.week,
    homeTeam: nflGamesTable.homeTeam,
    awayTeam: nflGamesTable.awayTeam,
  }).from(sbPropLinesTable)
    .innerJoin(nflGamesTable, eq(nflGamesTable.id, sbPropLinesTable.gameId))
    .innerJoin(nflPlayersTable, eq(nflPlayersTable.id, sbPropLinesTable.gsisId))
    .where(and(eq(nflGamesTable.gameType, "REG"), gte(nflGamesTable.gameday, earliestScheduleDate)));

  const current: Quote[] = [];
  for (const row of rows) {
    if (!PROP_KEYS.includes(row.prop as PropKey) || !finite(row.line)) continue;
    const kickoff = Date.parse(kickoffUtc(row.gameDate, row.gameTime).toISOString());
    if (kickoff <= now.getTime()) continue;
    current.push(row as Quote);
  }
  return current;
}

function freshness(quote: Quote, kickoff: string, now: number): boolean {
  const at = quote.capturedAt?.getTime();
  return at !== undefined && at !== null && Number.isFinite(at) && at <= now && now - at <= LINE_MAX_AGE_MS && at < Date.parse(kickoff);
}

function getProjection(key: string, input: { playerId: string; gameId: string; prop: PropKey; line: number }, now: Date): Promise<PredictionResult | null> {
  const existing = projectionCache.get(key);
  if (existing && existing.expiresAt > now.getTime()) return existing.promise;
  const promise = projectPrediction(input, undefined, now)
    .then((value) => value.matchup.gameId === input.gameId && !value.model.stale ? value : null)
    .catch((error: unknown) => {
      logger.warn({ gameId: input.gameId, playerId: input.playerId, prop: input.prop, error }, "Best Bets projection could not be verified");
      return null;
    });
  projectionCache.set(key, { expiresAt: now.getTime() + PROJECTION_CACHE_MS, promise });
  if (projectionCache.size > 5000) {
    for (const [k, value] of projectionCache) if (value.expiresAt <= now.getTime()) projectionCache.delete(k);
    if (projectionCache.size > 5000) projectionCache.clear();
  }
  return promise;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  }));
  return results;
}

async function buildRanking(
  now: Date,
  quotes: Quote[],
  readiness: Awaited<ReturnType<typeof predictionReadiness>>,
  active: Awaited<ReturnType<typeof activeSnapshot>>,
): Promise<RankingCache> {
  const latestByBook = new Map<string, Quote>();
  for (const quote of quotes) {
    const key = currentBookKey(quote);
    const prior = latestByBook.get(key);
    const at = quote.capturedAt?.getTime() ?? -Infinity;
    if (!prior || at > (prior.capturedAt?.getTime() ?? -Infinity)) latestByBook.set(key, quote);
  }
  const latestQuotes = [...latestByBook.values()];
  const freshQuotes = latestQuotes.filter((q) => {
    const kickoff = kickoffUtc(q.gameDate, q.gameTime).toISOString();
    return freshness(q, kickoff, now.getTime());
  });
  const games = new Set(latestQuotes.map((q) => q.gameId));
  const players = new Set(latestQuotes.map((q) => q.playerId));
  const categories = new Set(latestQuotes.map((q) => q.prop));
  const model = {
    version: active?.manifest?.modelVersion ?? null,
    snapshotId: active?.snapshotId ?? null,
    snapshotAt: readiness.service.snapshotAt ?? null,
    ageHours: readiness.snapshot?.ageHours ?? null,
    stale: readiness.snapshot?.stale ?? false,
  };
  const coverage = {
    games: games.size,
    players: players.size,
    categories: categories.size,
    freshQuotes: freshQuotes.length,
    staleQuotes: latestQuotes.length - freshQuotes.length,
    projectedMarkets: 0,
  };

  if (!freshQuotes.length) return {
    expiresAt: now.getTime() + RANKING_CACHE_MS, generatedAt: now.toISOString(), model, coverage,
    candidates: [], quoteById: new Map(),
    reason: latestQuotes.length ? "Cached player lines exist, but none are fresh enough for current rankings. Historical lines are not substituted." : "No current upcoming-game player prop lines are cached. Historical lines are not substituted.",
  };
  if (!readiness.ready || !active) return {
    expiresAt: now.getTime() + RANKING_CACHE_MS, generatedAt: now.toISOString(), model, coverage,
    candidates: [], quoteById: new Map(),
    reason: readiness.reason ?? "The prediction model is not ready.",
  };
  if (readiness.snapshot?.stale) return {
    expiresAt: now.getTime() + RANKING_CACHE_MS, generatedAt: now.toISOString(), model, coverage,
    candidates: [], quoteById: new Map(),
    reason: "The active model snapshot is stale, so current lines are not ranked.",
  };

  const markets = new Map<string, { quote: Quote; kickoff: string }[]>();
  for (const quote of freshQuotes) {
    const kickoff = kickoffUtc(quote.gameDate, quote.gameTime).toISOString();
    const key = propKey(quote, kickoff);
    (markets.get(key) ?? markets.set(key, []).get(key)!).push({ quote, kickoff });
  }
  const marketInputs = [...markets.entries()];
  const projected = await mapLimit(marketInputs, PROJECTION_CONCURRENCY, async ([key, items]) => {
    const first = items[0]!;
    const prop = first.quote.prop as PropKey;
    const projectionKey = [active.snapshotId, first.quote.playerId, first.quote.gameId, prop, first.quote.line].join("|");
    const result = await getProjection(projectionKey, {
      playerId: first.quote.playerId, gameId: first.quote.gameId, prop, line: first.quote.line,
    }, now);
    return { key, items, result };
  });

  const candidates: RankableQuote[] = [];
  const quoteById = new Map<string, { quote: Quote; projection: PredictionResult; kickoff: string }>();
  for (const group of projected) {
    const result = group.result;
    if (!result || !result.sample.established || !result.default.probabilities || result.model.stale) continue;
    const first = group.items[0]!;
    const mae = validationMaeFor(first.quote.prop, true);
    if (!mae) continue;
    coverage.projectedMarkets++;
    for (const item of group.items) {
      const qid = quoteId(item.quote);
      candidates.push({
        quoteId: qid, playerId: item.quote.playerId, gameId: item.quote.gameId, prop: item.quote.prop,
        bookmaker: item.quote.bookmaker, projection: result.default.projection, line: item.quote.line,
        validationMae: mae, eligible: true, established: true, capturedAt: item.quote.capturedAt!.toISOString(),
        kickoff: item.kickoff,
      });
      quoteById.set(qid, { quote: item.quote, projection: result, kickoff: item.kickoff });
    }
  }

  return {
    expiresAt: now.getTime() + RANKING_CACHE_MS, generatedAt: now.toISOString(), model, coverage,
    candidates, quoteById,
    reason: candidates.length ? null : "No fresh cached lines have an eligible, established default-model projection.",
  };
}

export async function getBestBets(filters: BestBetsFilters = {}, now = new Date()) {
  const [freshQuoteRows, readiness, active] = await Promise.all([
    loadQuotes(now), predictionReadiness(undefined, now), activeSnapshot(),
  ]);
  const latestByBook = new Map<string, Quote>();
  for (const quote of freshQuoteRows) {
    const key = currentBookKey(quote);
    const prior = latestByBook.get(key);
    if (!prior || (quote.capturedAt?.getTime() ?? -Infinity) > (prior.capturedAt?.getTime() ?? -Infinity)) latestByBook.set(key, quote);
  }
  const source = [...latestByBook.values()];
  const signature = createHash("sha256").update([
    active?.snapshotId ?? "no-snapshot",
    ...source.map((q) => [quoteId(q), q.retrievedAt.toISOString()].join("@")).sort(),
  ].join("\n")).digest("hex");

  if (!rankingCache || rankingCache.signature !== signature || rankingCache.result.expiresAt <= now.getTime()) {
    const result = await buildRanking(now, freshQuoteRows, readiness, active);
    rankingCache = { signature, result };
  }
  const cached = rankingCache.result;
  const ranked = rankBestBets(cached.candidates, filters, now.getTime());
  const results = ranked.flatMap((row) => {
    const detail = cached.quoteById.get(row.quoteId);
    if (!detail) return [];
    const { quote, projection, kickoff } = detail;
    const prop = quote.prop as PropKey;
    const probabilities = projection.default.probabilities!;
    const direction = row.direction;
    return [{
      player: {
        id: projection.player.id, name: quote.playerName, team: projection.request.team,
        position: projection.player.position, headshot: quote.headshot,
      },
      matchup: {
        gameId: quote.gameId, week: quote.week, kickoff, opponent: projection.matchup.opponent,
        isHome: projection.matchup.isHome,
      },
      prop, propLabel: PROP_LABELS[prop], projection: projection.default.projection,
      line: quote.line, bookmaker: quote.bookmaker, bookLabel: bookLabel(quote.bookmaker),
      overOdds: quote.overOdds, underOdds: quote.underOdds,
      priceOdds: direction === "over" ? quote.overOdds : quote.underOdds,
      difference: row.gap, normalizedScore: row.score, direction,
      probabilities, outcomeProbability: probabilities[direction], pushProbability: probabilities.push,
      lineCapturedAt: quote.capturedAt!.toISOString(),
      lineAgeMinutes: Math.max(0, Math.round((now.getTime() - quote.capturedAt!.getTime()) / 60_000)),
      freshness: "fresh" as const,
      model: projection.model,
      reliability: projection.reliability,
      warnings: [...new Set([...projection.warnings, ...projection.reliability.notes])],
      quoteId: row.quoteId,
    }];
  });
  return {
    available: results.length > 0,
    reason: results.length ? null : cached.reason ?? "No ranking results match the selected category and direction filters.",
    generatedAt: cached.generatedAt,
    model: cached.model,
    coverage: cached.coverage,
    results,
    filters: { prop: filters.prop ?? null, direction: filters.direction ?? null },
    disclaimer: "A normalized discrepancy is a comparison scale, not expected return. These models have not demonstrated profitability against sportsbooks. Model probabilities are estimates; historical performance does not guarantee future results.",
  };
}
