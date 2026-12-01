import { Router, type IRouter } from "express";
import {
  SearchPlayersQueryParams, SearchPlayersResponse, GetPlayerProfileQueryParams, GetPlayerProfileResponse, ListTeamsQueryParams, ListTeamsResponse,
  GetTeamPageQueryParams, GetTeamPageResponse, GetStandingsQueryParams, GetStandingsResponse, GetNflStatusResponse, GetWeekQueryParams, GetWeekResponse,
  GetGameWeatherQueryParams, GetGameWeatherResponse,
} from "@workspace/api-zod";
import { buildStandings, currentSeason, getPlayerProfile, getStatus, getTeamPage, getWeek, listTeams, searchPlayers, teamsMap } from "../lib/nfl/data";
import { schedulerDescription } from "../lib/nflverse/scheduler";
import { db, nflGamesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { getWeatherView } from "../lib/weather/service";

const router: IRouter = Router();

router.get("/nfl/status", async (_req, res): Promise<void> => {
  res.json(GetNflStatusResponse.parse(await getStatus(schedulerDescription())));
});
router.get("/nfl/players", async (req, res): Promise<void> => {
  const q = SearchPlayersQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid search" }); return; }
  const teams = q.data.teams?.split(",").map((t) => t.trim().toUpperCase()).filter(Boolean);
  res.json(SearchPlayersResponse.parse(await searchPlayers({ ...q.data, teams })));
});
router.get("/nfl/player", async (req, res): Promise<void> => {
  const q = GetPlayerProfileQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid player request" }); return; }
  const profile = await getPlayerProfile(q.data.id, q.data.season, q.data.seasonType);
  if (!profile) { res.status(404).json({ error: "Player not found or has no game statistics" }); return; }
  res.json(GetPlayerProfileResponse.parse(profile));
});
router.get("/nfl/teams", async (req, res): Promise<void> => {
  const q = ListTeamsQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid request" }); return; }
  const season = q.data.season ?? (await currentSeason());
  if (!season) { res.json([]); return; }
  res.json(ListTeamsResponse.parse(await listTeams(season)));
});
router.get("/nfl/team", async (req, res): Promise<void> => {
  const q = GetTeamPageQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid team request" }); return; }
  const page = await getTeamPage(q.data.abbr.toUpperCase(), q.data.season, q.data.seasonType);
  if (!page) { res.status(404).json({ error: "Team not found" }); return; }
  res.json(GetTeamPageResponse.parse(page));
});
router.get("/nfl/standings", async (req, res): Promise<void> => {
  const q = GetStandingsQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid request" }); return; }
  const season = q.data.season ?? (await currentSeason());
  if (!season) { res.status(404).json({ error: "No season data" }); return; }
  const [teams, games] = await Promise.all([teamsMap(), db.select().from(nflGamesTable).where(eq(nflGamesTable.season, season))]);
  res.json(GetStandingsResponse.parse(buildStandings(season, teams, games)));
});
router.get("/nfl/week", async (req, res): Promise<void> => {
  const q = GetWeekQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid request" }); return; }
  const board = await getWeek(q.data.season, q.data.week, q.data.seasonType);
  if (!board) { res.status(404).json({ error: "No games for that season" }); return; }
  res.json(GetWeekResponse.parse(board));
});

router.get("/nfl/weather", async (req, res): Promise<void> => {
  res.status(410).json({ error: "Weather is no longer part of active research. Existing stored data has been preserved." });
});

export default router;
