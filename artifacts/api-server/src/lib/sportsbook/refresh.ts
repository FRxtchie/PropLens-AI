import { logger } from "../logger";
import { TOOLS, type PropKey, PROP_KEYS } from "./catalog";
import { callTool, ProviderError } from "./client";
import { providerConfigured } from "./config";
import { acquireLock, ensureSportsbookSchema, readBudget, releaseLock, reserveCredits, settleRequest, type BudgetSnapshot } from "./budget";
import { estimateCredits } from "./cost";
import { normalizeGameOdds, normalizePropHistory, normalizePropLines, responseShape } from "./normalize";
import { marketForProp } from "./research-math";
import { readActuals, upsertGameOdds, upsertPropHistory, upsertPropLines } from "./writers";

/**
 * Every function that can spend provider credits lives here, and nowhere else.
 *
 * A refresh has to name what it is fetching, it is single-flighted so concurrent callers cannot
 * double-charge, and it reserves credits before the request leaves the server. Reads never reach the
 * provider, so opening a page cannot cost anything.
 */

export type RefreshOutcome = {
  ok: boolean;
  reason: string | null;
  estimatedCost: number;
  creditsUsed: number | null;
  creditsRemaining: number | null;
  written: number;
  skipped: number;
  notes: string[];
  estimate: unknown;
  budget: BudgetSnapshot;
};

export const NOT_CONFIGURED = "The sportsbook provider is not configured on this server, so no line can be fetched. Nothing is estimated in its place.";

const isPropKey = (value: string): value is PropKey => (PROP_KEYS as readonly string[]).includes(value);

const refused = async (reason: string): Promise<RefreshOutcome> => ({
  ok: false, reason, estimatedCost: 0, creditsUsed: null, creditsRemaining: null,
  written: 0, skipped: 0, notes: [], estimate: null, budget: await readBudget(),
});

/**
 * Fetch one game worth of prop lines and cache them.
 *
 * The market parameter is deliberately omitted, which is the provider documented way to ask for every
 * market it holds for the game: one call instead of six. This is one game, never a week or a season.
 */
export async function refreshGameProps(
  gameId: string,
  options: { estimateOnly?: boolean; snapshotType?: "opening" | "closing"; bookmaker?: string; kickoff?: string | null } = {},
): Promise<RefreshOutcome> {
  await ensureSportsbookSchema();
  if (!gameId.trim()) return refused("A game id is required.");
  if (!providerConfigured()) return refused(NOT_CONFIGURED);
  const snapshotType = options.snapshotType === "opening" ? "opening" : "closing";
  const lockKey = `props:${gameId}:${snapshotType}:${options.bookmaker ?? "all"}`;
  const holder = await acquireLock(lockKey);
  if (!holder) return refused("Another refresh of this game is already running, so this one was not started.");
  const estimateOnly = options.estimateOnly === true;
  const estimatedCost = estimateCredits({ tool: TOOLS.playerProps, kickoff: options.kickoff });
  try {
    const reservation = await reserveCredits({
      tool: TOOLS.playerProps, requestKey: lockKey,
      params: { gameId, snapshotType, market: "all", bookmaker: options.bookmaker ?? null },
      estimatedCost, estimateOnly,
    });
    if (!reservation.granted) return { ok: false, reason: reservation.reason, estimatedCost, creditsUsed: null, creditsRemaining: null, written: 0, skipped: 0, notes: [], estimate: null, budget: reservation.snapshot };
    const body: Record<string, unknown> = { game_id: gameId, snapshot_type: snapshotType };
    if (options.bookmaker) body.bookmaker = options.bookmaker;
    if (estimateOnly) body.estimate_only = true;
    let call;
    try {
      call = await callTool(TOOLS.playerProps, body);
    } catch (e) {
      const err = e as ProviderError;
      const budget = await settleRequest(reservation.requestId, estimatedCost, estimateOnly, { status: "error", creditsUsed: null, creditsRemaining: null, httpStatus: err.status ?? null, durationMs: 0, error: err.message });
      return { ok: false, reason: err.message, estimatedCost, creditsUsed: null, creditsRemaining: null, written: 0, skipped: 0, notes: [], estimate: null, budget };
    }
    const normalized = normalizePropLines(call.data, snapshotType);
    const written = estimateOnly ? 0 : await upsertPropLines(normalized.rows);
    const notes = [...normalized.reasons];
    if (!estimateOnly && !normalized.rows.length) {
      logger.warn({ gameId }, "The provider returned no usable prop rows for this game");
      notes.push("The provider returned no prop rows for this game. Response shape — " + responseShape(call.data) + ".");
    }
    const budget = await settleRequest(reservation.requestId, estimatedCost, estimateOnly, { status: "success", creditsUsed: call.creditsUsed, creditsRemaining: call.creditsRemaining, httpStatus: call.httpStatus, durationMs: call.durationMs, error: null });
    return { ok: true, reason: null, estimatedCost, creditsUsed: call.creditsUsed, creditsRemaining: call.creditsRemaining, written, skipped: normalized.skipped, notes, estimate: estimateOnly ? call.data : null, budget };
  } finally {
    await releaseLock(lockKey, holder);
  }
}

/** Fetch and cache one game worth of spread, total and moneyline lines. */
export async function refreshGameOdds(gameId: string, options: { estimateOnly?: boolean } = {}): Promise<RefreshOutcome> {
  await ensureSportsbookSchema();
  if (!gameId.trim()) return refused("A game id is required.");
  if (!providerConfigured()) return refused(NOT_CONFIGURED);
  const lockKey = `odds:${gameId}`;
  const holder = await acquireLock(lockKey);
  if (!holder) return refused("Another odds refresh of this game is already running, so this one was not started.");
  const estimateOnly = options.estimateOnly === true;
  const estimatedCost = estimateCredits({ tool: TOOLS.odds });
  try {
    const reservation = await reserveCredits({ tool: TOOLS.odds, requestKey: lockKey, params: { gameId }, estimatedCost, estimateOnly });
    if (!reservation.granted) return { ok: false, reason: reservation.reason, estimatedCost, creditsUsed: null, creditsRemaining: null, written: 0, skipped: 0, notes: [], estimate: null, budget: reservation.snapshot };
    const body: Record<string, unknown> = { game_id: gameId };
    if (estimateOnly) body.estimate_only = true;
    let call;
    try {
      call = await callTool(TOOLS.odds, body);
    } catch (e) {
      const err = e as ProviderError;
      const budget = await settleRequest(reservation.requestId, estimatedCost, estimateOnly, { status: "error", creditsUsed: null, creditsRemaining: null, httpStatus: err.status ?? null, durationMs: 0, error: err.message });
      return { ok: false, reason: err.message, estimatedCost, creditsUsed: null, creditsRemaining: null, written: 0, skipped: 0, notes: [], estimate: null, budget };
    }
    const normalized = normalizeGameOdds(call.data);
    const written = estimateOnly ? 0 : await upsertGameOdds(normalized.books, normalized.consensus);
    const notes = [...normalized.reasons];
    if (!estimateOnly && !normalized.books.length) notes.push("The provider returned no book rows for this game. Response shape — " + responseShape(call.data) + ".");
    const budget = await settleRequest(reservation.requestId, estimatedCost, estimateOnly, { status: "success", creditsUsed: call.creditsUsed, creditsRemaining: call.creditsRemaining, httpStatus: call.httpStatus, durationMs: call.durationMs, error: null });
    return { ok: true, reason: null, estimatedCost, creditsUsed: call.creditsUsed, creditsRemaining: call.creditsRemaining, written, skipped: normalized.skipped, notes, estimate: estimateOnly ? call.data : null, budget };
  } finally {
    await releaseLock(lockKey, holder);
  }
}

/**
 * Fetch one player market of history on demand and grade it against the app own statistics.
 *
 * The reservation is priced at the provider worst case for the requested page and the real charge is
 * reconciled from the response headers. Actual results are joined from statistics already in the
 * database, so grading never buys a second copy of a number the app already holds.
 */
export async function refreshPlayerHistory(
  playerId: string,
  prop: string,
  options: { estimateOnly?: boolean; limit?: number; fromDate?: string | null; toDate?: string | null; bookmaker?: string } = {},
): Promise<RefreshOutcome> {
  await ensureSportsbookSchema();
  if (!isPropKey(prop)) return refused(`${prop} is not one of the six markets PropLens models.`);
  if (!providerConfigured()) return refused(NOT_CONFIGURED);
  const market = marketForProp(prop);
  if (!market) return refused(`${prop} has no provider market mapping.`);
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 25), 1), 200);
  const lockKey = `history:${playerId}:${market}`;
  const holder = await acquireLock(lockKey);
  if (!holder) return refused("Another history refresh for this player and market is already running, so this one was not started.");
  const estimateOnly = options.estimateOnly === true;
  const estimatedCost = estimateCredits({ tool: TOOLS.propHistory, completedGames: limit });
  try {
    const reservation = await reserveCredits({
      tool: TOOLS.propHistory, requestKey: lockKey,
      params: { playerId, market, limit, fromDate: options.fromDate ?? null, toDate: options.toDate ?? null, bookmaker: options.bookmaker ?? null },
      estimatedCost, estimateOnly,
    });
    if (!reservation.granted) return { ok: false, reason: reservation.reason, estimatedCost, creditsUsed: null, creditsRemaining: null, written: 0, skipped: 0, notes: [], estimate: null, budget: reservation.snapshot };
    const body: Record<string, unknown> = { player_id: playerId, market, limit };
    if (options.fromDate) body.from_date = options.fromDate;
    if (options.toDate) body.to_date = options.toDate;
    if (options.bookmaker) body.bookmaker = options.bookmaker;
    if (estimateOnly) body.estimate_only = true;
    let call;
    try {
      call = await callTool(TOOLS.propHistory, body);
    } catch (e) {
      const err = e as ProviderError;
      const budget = await settleRequest(reservation.requestId, estimatedCost, estimateOnly, { status: "error", creditsUsed: null, creditsRemaining: null, httpStatus: err.status ?? null, durationMs: 0, error: err.message });
      return { ok: false, reason: err.message, estimatedCost, creditsUsed: null, creditsRemaining: null, written: 0, skipped: 0, notes: [], estimate: null, budget };
    }
    const normalized = normalizePropHistory(call.data);
    const notes: string[] = [];
    if (normalized.truncated) notes.push("The provider returned a partial page; continue from " + (normalized.nextFromDate ?? "the next date") + " if more history is needed.");
    if (!estimateOnly && !normalized.rows.length) {
      notes.push("The provider returned no historical games for this player and market. Response shape — " + responseShape(call.data) + ".");
    }
    let written = 0;
    if (!estimateOnly) {
      const actuals = await readActuals(playerId, normalized.rows.map((r) => r.gameId), prop);
      written = await upsertPropHistory(playerId, prop, market, normalized.rows, actuals);
    }
    const budget = await settleRequest(reservation.requestId, estimatedCost, estimateOnly, { status: "success", creditsUsed: call.creditsUsed, creditsRemaining: call.creditsRemaining, httpStatus: call.httpStatus, durationMs: call.durationMs, error: null });
    return { ok: true, reason: null, estimatedCost, creditsUsed: call.creditsUsed, creditsRemaining: call.creditsRemaining, written, skipped: normalized.skipped, notes, estimate: estimateOnly ? call.data : null, budget };
  } finally {
    await releaseLock(lockKey, holder);
  }
}
