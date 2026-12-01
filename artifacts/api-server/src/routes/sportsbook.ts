import { timingSafeEqual } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  EstimateParlayBody, EstimateParlayResponse, GetBestBetsQueryParams, GetBestBetsResponse,
  GetSportsbookBudgetResponse, GetSportsbookGameQueryParams, GetSportsbookGameResponse, GetSportsbookHistoryQueryParams,
  GetSportsbookHistoryResponse, GetSportsbookPropQueryParams, GetSportsbookPropResponse, RefreshSportsbookBody,
  RefreshSportsbookResponse, ReviewSportsbookBudgetBody, ReviewSportsbookBudgetResponse,
} from "@workspace/api-zod";
import { clearBlock, recordProviderBalance } from "../lib/sportsbook/budget";
import { sportsbookConfig } from "../lib/sportsbook/config";
import { refreshGameOdds, refreshGameProps, refreshPlayerHistory } from "../lib/sportsbook/refresh";
import { getBudgetStatus, getGameOddsView, getHistoricalView, getPropMarketView } from "../lib/sportsbook/views";
import { getBestBets } from "../lib/sportsbook/best-bets";
import { estimateParlay } from "../lib/sportsbook/parlay-estimate";
import { logger } from "../lib/logger";
import { getFixtureById } from "../lib/prediction/service";
import { db, sbPropLinesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

const refreshAttempts = new Map<string, number>();
function privateRefreshGate(req: Request, res: Response): boolean {
  if (process.env.NODE_ENV === "production") return adminGate(req, res);
  const origin = req.get("origin");
  let sameOrigin = false;
  try { sameOrigin = !!origin && new URL(origin).host === req.get("host"); } catch {}
  if (!sameOrigin || req.get("sec-fetch-site") === "cross-site") {
    res.status(403).json({ error: "Refresh must be requested from this private application." }); return false;
  }
  const key = req.ip ?? "unknown";
  const now = Date.now();
  if (now - (refreshAttempts.get(key) ?? 0) < 60_000) {
    res.status(429).json({ error: "Wait one minute before another refresh." }); return false;
  }
  if (refreshAttempts.size > 4000) for (const [k,t] of refreshAttempts) if (now - t > 60_000) refreshAttempts.delete(k);
  refreshAttempts.set(key, now);
  return true;
}

const router: IRouter = Router();

router.get("/best-bets", async (req, res): Promise<void> => {
  const parsed = GetBestBetsQueryParams.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid Best Bets filters." }); return; }
  res.json(GetBestBetsResponse.parse(await getBestBets(parsed.data)));
});

router.post("/parlay/estimate", async (req, res): Promise<void> => {
  const parsed = EstimateParlayBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid parlay selections." }); return; }
  try {
    const result = await estimateParlay(parsed.data.legs);
    res.json(EstimateParlayResponse.parse(result));
  } catch (error) {
    if (error instanceof RangeError) { res.status(400).json({ error: error.message }); return; }
    throw error;
  }
});

/**
 * Sportsbook routes.
 *
 * The GET routes and the parlay-estimate POST read the cache and never call the provider, so browsing
 * and calculation cannot spend a credit. Only the refresh/review POST routes are admin-gated.
 */

function adminGate(req: Request, res: Response): boolean {
  const expected = sportsbookConfig.adminKey;
  if (expected === null) {
    res.status(503).json({ error: "Sportsbook refresh is disabled on this server because no admin key is configured." });
    return false;
  }
  if (!adminKeyAccepted(req)) {
    res.status(403).json({ error: "The admin key did not match." });
    return false;
  }
  return true;
}

/** Whether this request carries the configured administrator key. Never reveals the key itself. */
function adminKeyAccepted(req: Request): boolean {
  const expected = sportsbookConfig.adminKey;
  if (expected === null) return false;
  const provided = req.header("x-proplens-admin-key") ?? "";
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * What a caller is allowed to do with the paid refresh endpoints, reported so the interface can
 * hide a control that would only fail. Production never reports anything but an accepted owner key.
 */
function refreshAuthorization(req: Request): "owner" | "development" | "unavailable" {
  if (process.env.NODE_ENV !== "production") return "development";
  return adminKeyAccepted(req) ? "owner" : "unavailable";
}

router.get("/sportsbook/budget", async (req, res): Promise<void> => {
  res.json(GetSportsbookBudgetResponse.parse(await getBudgetStatus(refreshAuthorization(req))));
});

router.get("/sportsbook/game", async (req, res): Promise<void> => {
  const q = GetSportsbookGameQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "A game id is required." }); return; }
  res.json(GetSportsbookGameResponse.parse(await getGameOddsView(q.data.gameId)));
});

router.get("/sportsbook/prop", async (req, res): Promise<void> => {
  const q = GetSportsbookPropQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "A game id, player id and statistic are required." }); return; }
  const view = await getPropMarketView({
    gameId: q.data.gameId,
    playerId: q.data.playerId,
    prop: q.data.prop,
    projection: q.data.projection ?? null,
    // Read the raw query string: a coerced boolean would turn the string "false" into true.
    established: req.query.established === "true",
  });
  res.json(GetSportsbookPropResponse.parse(view));
});

router.get("/sportsbook/history", async (req, res): Promise<void> => {
  const q = GetSportsbookHistoryQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "A player id and statistic are required." }); return; }
  res.json(GetSportsbookHistoryResponse.parse(await getHistoricalView(q.data.playerId, q.data.prop)));
});

router.post("/sportsbook/refresh", async (req, res): Promise<void> => {
  const body = RefreshSportsbookBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid refresh request." }); return; }
  const input = body.data;
  if (input.scope === "props" && process.env.NODE_ENV !== "production") {
    if (!privateRefreshGate(req, res)) return;
  } else if (!adminGate(req, res)) return;
  logger.info({ scope: input.scope, gameId: input.gameId, playerId: input.playerId, prop: input.prop, estimateOnly: input.estimateOnly }, "Sportsbook refresh requested");
  let outcome;
  if (input.scope === "props") {
    if (!input.gameId) { res.status(400).json({ error: "A game id is required to refresh prop lines." }); return; }
    const fixture = await getFixtureById(input.gameId);
    if (!fixture || fixture.gameType !== "REG" || Date.parse(fixture.kickoff) <= Date.now() || Date.parse(fixture.kickoff) - Date.now() > 96 * 36e5) {
      res.status(400).json({ error: "Choose an upcoming regular-season game within 96 hours of kickoff." }); return;
    }
    const cached = await db.select({ capturedAt: sbPropLinesTable.capturedAt }).from(sbPropLinesTable).where(eq(sbPropLinesTable.gameId, fixture.gameId));
    const recent = await db.execute(sql`select id from sb_api_requests where estimate_only = false and params->>'gameId' = ${fixture.gameId} and status in ('success','reserved','error') and started_at > now() - interval '1 hour' limit 1`);
    if (!input.estimateOnly && (recent as { rows?: unknown[] }).rows?.length) {
      res.status(409).json({ error: "A provider request for this game ran within the last hour. Use cached quotes or manual entry until the cooldown ends." }); return;
    }
    if (!input.estimateOnly && cached.some(r => r.capturedAt && Date.now() - r.capturedAt.getTime() < 3600000)) {
      res.status(409).json({ error: "This game already has a quote captured within the last hour. Use the cache rather than spending credits again." }); return;
    }
    outcome = await refreshGameProps(input.gameId, {
      estimateOnly: input.estimateOnly === true,
      snapshotType: input.snapshotType === "opening" ? "opening" : "closing",
      kickoff: fixture.kickoff,
    });
  } else if (input.scope === "odds") {
    if (!input.gameId) { res.status(400).json({ error: "A game id is required to refresh market lines." }); return; }
    outcome = await refreshGameOdds(input.gameId, { estimateOnly: input.estimateOnly === true });
  } else {
    if (!input.playerId || !input.prop) { res.status(400).json({ error: "A player id and statistic are required to refresh history." }); return; }
    outcome = await refreshPlayerHistory(input.playerId, input.prop, {
      estimateOnly: input.estimateOnly === true,
      limit: input.limit ?? undefined,
      fromDate: input.fromDate ?? null,
      toDate: input.toDate ?? null,
      bookmaker: input.bookmaker ?? undefined,
    });
  }
  res.json(RefreshSportsbookResponse.parse(outcome));
});

router.post("/sportsbook/review", async (req, res): Promise<void> => {
  if (!adminGate(req, res)) return;
  const body = ReviewSportsbookBudgetBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid review request." }); return; }
  if (body.data.action === "clear-block") {
    await clearBlock(body.data.note ?? "Reviewed by an administrator.");
  } else {
    if (typeof body.data.remaining !== "number") { res.status(400).json({ error: "A whole-number balance is required." }); return; }
    await recordProviderBalance(body.data.remaining);
  }
  res.json(GetSportsbookBudgetResponse.parse(await getBudgetStatus("owner")));
});

export default router;
