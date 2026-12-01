import { Router, type IRouter } from "express";
import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import cookieParser from "cookie-parser";
import { and, desc, eq } from "drizzle-orm";
import { db, savedResearchTable } from "@workspace/db";
import {
  AnalyzeResearchBody, AnalyzeResearchResponse, ListSavedResearchResponse,
  SaveResearchBody, SaveResearchResponse, UpdateSavedResearchParams, UpdateSavedResearchBody,
  UpdateSavedResearchResponse, DeleteSavedResearchParams, GetResearchInsightsBody, GetResearchInsightsResponse,
  GetDataSourcesResponse, RunPerformanceLabBody, RunPerformanceLabResponse,
} from "@workspace/api-zod";
import { getResearchGames, getStatus, SOURCE } from "../lib/nfl/data";
import { STAT_INDEX } from "../lib/nfl/catalog";
import { schedulerDescription } from "../lib/nflverse/scheduler";
import { loadLedger } from "../lib/performance/ledger";
import { buildLab, type LabGameInput } from "../lib/performance/lab";
import { runAnalysis } from "../lib/ai/research";
import { researchAI } from "../lib/ai/service";
import { AiError } from "../lib/ai/types";
import { analyze, filterGames } from "../lib/analysis";
import { loadGameFacts } from "../lib/nfl/context-facts";
import { loadPropHistory } from "../lib/sportsbook/player-history";

const router: IRouter = Router();
router.use(cookieParser());
const secret = process.env.SESSION_SECRET;
if (!secret) throw new Error("SESSION_SECRET is required for private browser research");
function sign(id: string) { return createHmac("sha256", secret!).update(id).digest("hex"); }
function valid(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [id, sig] = value.split(".");
  if (!id || !sig || !/^[a-f0-9]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(sig), Buffer.from(sign(id)));
}
router.use((req, res, next) => {
  if (["POST", "PATCH", "DELETE"].includes(req.method) && req.headers["sec-fetch-site"] === "cross-site") {
    res.status(403).json({ error: "Cross-site writes are not permitted" }); return;
  }
  let token = req.cookies?.proplens_browser;
  if (!valid(token)) {
    const id = randomUUID();
    token = `${id}.${sign(id)}`;
    res.cookie("proplens_browser", token, { httpOnly: true, sameSite: "lax",
      secure: process.env.NODE_ENV === "production", maxAge: 365 * 24 * 60 * 60 * 1000, path: "/api" });
  }
  res.locals.owner = token.split(".")[0];
  next();
});

router.post("/research/analyze", async (req, res): Promise<void> => {
  const parsed = AnalyzeResearchBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid research settings", details: parsed.error.issues }); return; }
  const r = await runAnalysis(parsed.data);
  if (r.status !== 200) { res.status(r.status).json({ error: r.error }); return; }
  res.json(AnalyzeResearchResponse.parse(r.analysis));
});

// Original versus hypothetically adjusted statistics, built from the imported, reconciled play ledger.
// Read-only: it never changes an official box score and never fetches from the sportsbook provider.
router.post("/research/performance", async (req, res): Promise<void> => {
  const parsed = RunPerformanceLabBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid performance lab request", details: parsed.error.issues }); return; }
  const body = parsed.data;
  if (["indoor", "minTemp", "maxTemp", "maxWind"].some(k => (body.filters as Record<string, unknown> | undefined)?.[k] !== undefined)) {
    res.status(400).json({ error: "Weather and stadium filters are retired. Clear these saved filters." }); return;
  }
  const data = await getResearchGames(body.playerId);
  if (!data) { res.status(404).json({ error: "Player not found" }); return; }
  const seasons = [...new Set(data.games.map((g) => g.season))].sort((a, b) => b - a);
  if (!seasons.length) { res.status(404).json({ error: "No completed games for this player" }); return; }
  if (body.season !== undefined && !seasons.includes(body.season)) { res.status(400).json({error:"No recorded games for the requested season; choose an available season."}); return; }
  const season = body.season ?? seasons[0]!;
  const types = [...new Set(data.games.filter((g) => g.season === season).map((g) => g.seasonType))];
  if (body.seasonType && !types.includes(body.seasonType)) { res.status(400).json({error:"No recorded games for the requested season type."}); return; }
  const seasonType: "REG" | "POST" = body.seasonType ?? (types.includes("REG") ? "REG" : "POST");
  const stat = body.stat;
  const removeLongest = body.removeLongest ?? 0;
  const excludeOvertime = body.excludeOvertime ?? false;
  const candidates = data.games.filter(g => g.season === season && g.seasonType === seasonType);
  const {facts,coverage:factCoverage} = await loadGameFacts(body.playerId,candidates.map(g => ({...g})));
  const selected = filterGames(candidates,{...body.filters,season,seasonType},facts);
  const games: LabGameInput[] = selected.map((g) => {
    const v = g.stats[stat];
    return { gameId: g.id, week: g.week, seasonType: g.seasonType, date: g.date, opponent: g.opponent, home: g.home, result: g.result, boxValue: typeof v === "number" ? v : null, boxStats: g.stats };
  });
  const ledger = await loadLedger(body.playerId, season, seasonType);
  const history = await loadPropHistory(body.playerId,stat);
  const historicalLines = new Map(history.filter(h => h.line !== null).map(h => [h.gameId,{line:h.line!,retrievedAt:h.retrievedAt ?? null}]));
  try {
    const lab = buildLab({ games, ledger, stat, line: body.line, removeLongest, excludeOvertime,thresholdMode:body.thresholdMode,historicalLines });
    const def = STAT_INDEX.get(stat);
    if (def && Object.keys(body.filters ?? {}).length) {
      const context = analyze(data.detail,def,candidates,{playerId:body.playerId,stat,line:body.line,filters:{...body.filters,season,seasonType}},SOURCE,{facts,coverage:factCoverage});
      lab.warnings = [...new Set([
        ...lab.warnings,
        `Situational filters selected ${selected.length} of ${candidates.length} recorded appearances. Missing context is never assumed to match.`,
        ...context.warnings,
        ...(body.filters?.oppDefenseTier ? [factCoverage.note] : []),
      ])];
    }
    res.json(RunPerformanceLabResponse.parse({ player: data.detail, season, seasonType, ...lab, source: SOURCE }));
  } catch (err) {
    if (err instanceof RangeError) { res.status(400).json({ error: err.message }); return; }
    throw err;
  }
});
const serializeSaved = (row: typeof savedResearchTable.$inferSelect) => ({
  id: row.id, title: row.title, hypothesis: row.hypothesis, outcome: row.outcome,
  settings: row.settings, createdAt: row.createdAt.toISOString(),
});
router.get("/research/saved", async (_req, res): Promise<void> => {
  const rows = await db.select().from(savedResearchTable).where(eq(savedResearchTable.owner, res.locals.owner)).orderBy(desc(savedResearchTable.createdAt));
  res.json(ListSavedResearchResponse.parse(rows.map(serializeSaved)));
});
router.post("/research/saved", async (req, res): Promise<void> => {
  const parsed = SaveResearchBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid saved research" }); return; }
  const r = await runAnalysis(parsed.data.settings);
  if (r.status !== 200) { res.status(400).json({ error: "Player or statistic unavailable" }); return; }
  const [row] = await db.insert(savedResearchTable).values({
    id: randomUUID(), owner: res.locals.owner, title: parsed.data.title,
    hypothesis: parsed.data.hypothesis ?? "", settings: parsed.data.settings,
  }).returning();
  res.status(201).json(SaveResearchResponse.parse(serializeSaved(row!)));
});
router.patch("/research/saved/:id", async (req, res): Promise<void> => {
  const params = UpdateSavedResearchParams.safeParse(req.params);
  const parsed = UpdateSavedResearchBody.safeParse(req.body);
  if (!params.success || !parsed.success) { res.status(400).json({ error: "Invalid update" }); return; }
  const [row] = await db.update(savedResearchTable).set(parsed.data)
    .where(and(eq(savedResearchTable.id, params.data.id), eq(savedResearchTable.owner, res.locals.owner))).returning();
  if (!row) { res.status(404).json({ error: "Research not found" }); return; }
  res.json(UpdateSavedResearchResponse.parse(serializeSaved(row)));
});
router.delete("/research/saved/:id", async (req, res): Promise<void> => {
  const parsed = DeleteSavedResearchParams.safeParse(req.params);
  if (!parsed.success) { res.status(400).json({ error: "Invalid research" }); return; }
  const [row] = await db.delete(savedResearchTable).where(and(eq(savedResearchTable.id, parsed.data.id), eq(savedResearchTable.owner, res.locals.owner))).returning();
  if (!row) { res.status(404).json({ error: "Research not found" }); return; }
  res.sendStatus(204);
});

router.post("/research/insights", async (req, res): Promise<void> => {
  const parsed = GetResearchInsightsBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Please provide a question and valid settings" }); return; }
  try {
    const result = await researchAI.ask(String(res.locals.owner),req.ip ?? "unknown",{
      context: { kind: "research",researchSettings: parsed.data.settings },mode: "chat",question: parsed.data.question,
    });
    res.json(GetResearchInsightsResponse.parse({ answer: result.answer,provider: "OpenAI via bounded PropLens research tools" }));
  } catch (error) {
    req.log.warn({ status: error instanceof AiError ? error.status : 503 },"Bounded legacy AI insight unavailable");
    res.status(error instanceof AiError ? error.status : 503).json({ error: error instanceof AiError ? error.message : "AI explanations are temporarily unavailable. Calculated statistics remain available." });
  }
});
router.get("/data-sources", async (_req, res): Promise<void> => {
  const st = await getStatus(schedulerDescription());
  const rows = st.totals.playerGameRows.toLocaleString("en-US");
  res.json(GetDataSourcesResponse.parse([
    { name: "nflverse player and team statistics, schedules and rosters", status: `Integrated · ${st.seasons.length} seasons · ${rows} player-game rows`,
      url: "https://github.com/nflverse/nflverse-data/releases", license: "CC BY 4.0",
      notes: "Data from nflverse (nflverse-data releases: stats_player, stats_team, schedules, rosters, players, teams). Attribution: nflverse contributors, licensed CC BY 4.0 (creativecommons.org/licenses/by/4.0). Source values are stored unmodified; totals, averages, records, standings and rankings are calculated in code. Blank source values stay missing (never shown as 0). Rows with blank player IDs are excluded. FTN charting data (CC BY-SA) is not used." },
    { name: "Limitations of this data", status: "Read before relying on a figure",
      url: "https://nflreadr.nflverse.com/articles/dictionary_player_stats.html", license: "n/a",
      notes: "Statistics are only as current as the nflverse files. Historical corrections replace earlier values on the next sync. Standings use a simplified tiebreak order. Injury, depth, snap and reconciled play-ledger coverage varies; missing values are not zero. Report status is not participation. Not an official NFL record." },
    { name: "EndzoneAPI cached player prop lines",status: "Read-only stored snapshots; no page-load provider requests",
      url: "https://endzoneapi.com/docs/timing-and-rights",license: "Provider terms; redistribution/public display rights require review",
      notes: "Book-specific thresholds and prices preserve provider capture timestamps. Stale or missing timestamps are disclosed and excluded from Best Bets. Historical consensus is not necessarily an executable single-book quote; coverage is partial and provider history begins in 2023. No raw odds feed is offered for download." },
  ]));
});

export default router;
