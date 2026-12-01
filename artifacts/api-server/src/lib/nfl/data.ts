import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  db, nflGamesTable, nflGameContextTable, nflPlayersTable, nflPlayerGameStatsTable, nflPlayerSeasonStatsTable, nflTeamGameStatsTable, nflTeamsTable, nflSyncRunsTable, nflSyncFilesTable, sbGameConsensusTable,
} from "@workspace/db";
import { STAT_INDEX, availableGroups, TEAM_DEFENSE_OWN_KEYS, TEAM_OFFENSE_KEYS, type StatDef } from "./catalog";

export type StatLine = Record<string, number | null>;
export type SeasonType = "REG" | "POST";
type Stats = Record<string, number | string>;

export const SOURCE = "nflverse (CC BY 4.0) · github.com/nflverse/nflverse-data";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number | null, d = 4) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

/* ------------------------------------------------------------------ reference data */

export async function currentSeason(): Promise<number | null> {
  const [r] = await db.select({ s: sql<number | null>`max(${nflGamesTable.season})` }).from(nflGamesTable).where(isNotNull(nflGamesTable.homeScore));
  return r?.s ?? null;
}
export async function allSeasons(): Promise<number[]> {
  const r = await db.selectDistinct({ s: nflGamesTable.season }).from(nflGamesTable);
  return r.map((x) => x.s).sort((a, b) => b - a);
}
export async function teamsMap() {
  const rows = await db.select().from(nflTeamsTable);
  return new Map(rows.map((t) => [t.abbr, t]));
}
export const teamInfo = (t: typeof nflTeamsTable.$inferSelect) => ({ abbr: t.abbr, name: t.name, nick: t.nick, conference: t.conference, division: t.division, color: t.color, logo: t.logo });

type GameRow = typeof nflGamesTable.$inferSelect;

export function resultFor(g: GameRow, team: string): "W" | "L" | "T" | null {
  if (g.homeScore === null || g.awayScore === null) return null;
  const mine = g.homeTeam === team ? g.homeScore : g.awayScore;
  const theirs = g.homeTeam === team ? g.awayScore : g.homeScore;
  return mine > theirs ? "W" : mine < theirs ? "L" : "T";
}

/* ------------------------------------------------------------------ records & standings */

type Wlt = { wins: number; losses: number; ties: number };
export type RecordOut = Wlt & {
  games: number; winPct: number | null; pointsFor: number; pointsAgainst: number; home: Wlt; away: Wlt; division: Wlt;
};
const wlt = (): Wlt => ({ wins: 0, losses: 0, ties: 0 });
const tally = (w: Wlt, r: "W" | "L" | "T") => { if (r === "W") w.wins++; else if (r === "L") w.losses++; else w.ties++; };

export function buildRecord(games: GameRow[], team: string): RecordOut {
  const out: RecordOut = { games: 0, wins: 0, losses: 0, ties: 0, winPct: null, pointsFor: 0, pointsAgainst: 0, home: wlt(), away: wlt(), division: wlt() };
  for (const g of games) {
    if (g.homeTeam !== team && g.awayTeam !== team) continue;
    const r = resultFor(g, team);
    if (!r) continue;
    out.games++;
    tally(out, r);
    tally(g.homeTeam === team ? out.home : out.away, r);
    if (g.divGame) tally(out.division, r);
    out.pointsFor += g.homeTeam === team ? g.homeScore! : g.awayScore!;
    out.pointsAgainst += g.homeTeam === team ? g.awayScore! : g.homeScore!;
  }
  out.winPct = out.games ? round((out.wins + out.ties / 2) / out.games) : null;
  return out;
}

const cmpTeams = (a: { record: RecordOut; abbr: string }, b: { record: RecordOut; abbr: string }) =>
  (b.record.winPct ?? -1) - (a.record.winPct ?? -1) ||
  (b.record.pointsFor - b.record.pointsAgainst) - (a.record.pointsFor - a.record.pointsAgainst) ||
  b.record.pointsFor - a.record.pointsFor || a.abbr.localeCompare(b.abbr);

export const STANDINGS_NOTE =
  "Teams are ordered by win percentage, then point differential, then points scored. Official NFL tiebreakers (head-to-head, common games, strength of schedule) are not applied, so tied teams can be ordered differently from NFL.com.";

export function buildStandings(season: number, teams: Map<string, typeof nflTeamsTable.$inferSelect>, games: GameRow[]) {
  const reg = games.filter((g) => g.season === season && g.seasonType === "REG");
  const rows = [...teams.values()].map((t) => ({ abbr: t.abbr, team: teamInfo(t), record: buildRecord(reg, t.abbr) }));
  const confRank = new Map<string, number>();
  for (const conf of new Set(rows.map((r) => r.team.conference))) {
    rows.filter((r) => r.team.conference === conf).sort(cmpTeams).forEach((r, i) => confRank.set(r.abbr, i + 1));
  }
  const divisions: { conference: string; division: string; teams: { team: ReturnType<typeof teamInfo>; record: RecordOut; divisionRank: number; conferenceRank: number }[] }[] = [];
  const keys = [...new Set(rows.map((r) => `${r.team.conference}|${r.team.division}`))].sort();
  for (const k of keys) {
    const [conference, division] = k.split("|") as [string, string];
    const members = rows.filter((r) => r.team.conference === conference && r.team.division === division).sort(cmpTeams);
    divisions.push({ conference, division, teams: members.map((m, i) => ({ team: m.team, record: m.record, divisionRank: i + 1, conferenceRank: confRank.get(m.abbr)! })) });
  }
  return { season, completedGames: reg.filter((g) => g.homeScore !== null).length, divisions, note: STANDINGS_NOTE };
}

/* ------------------------------------------------------------------ status */

export async function getStatus(scheduleNote: string) {
  const [seasons, cur, lastOk, lastRun, teamsN, playersN, gamesAgg, upstream] = await Promise.all([
    allSeasons(),
    currentSeason(),
    db.select().from(nflSyncRunsTable).where(eq(nflSyncRunsTable.status, "success")).orderBy(desc(nflSyncRunsTable.finishedAt)).limit(1),
    db.select().from(nflSyncRunsTable).where(sql`${nflSyncRunsTable.status} <> 'running'`).orderBy(desc(nflSyncRunsTable.startedAt)).limit(1),
    db.execute(sql`select count(*)::int n from nfl_teams`),
    db.execute(sql`select count(*)::int n, (select count(distinct player_id)::int from nfl_player_game_stats) with_stats from nfl_players`),
    db.execute(sql`select season, count(*)::int games, count(home_score)::int completed from nfl_games group by 1`),
    db.select({ m: sql<Date | null>`max(${nflSyncFilesTable.sourceUpdatedAt})` }).from(nflSyncFilesTable),
  ]);
  const cov = async (table: string, season = "season") => {
    const r = await db.execute(sql.raw(`select ${season} as season, count(*)::int n from ${table} group by 1`));
    return new Map((r.rows as { season: number; n: number }[]).map((x) => [Number(x.season), x.n]));
  };
  const [pg, ps, tg, ts, ro] = await Promise.all([cov("nfl_player_game_stats"), cov("nfl_player_season_stats"), cov("nfl_team_game_stats"), cov("nfl_team_season_stats"), cov("nfl_rosters")]);
  const gmap = new Map((gamesAgg.rows as { season: number; games: number; completed: number }[]).map((x) => [Number(x.season), x]));
  const coverage = seasons.map((s) => ({
    season: s, games: gmap.get(s)?.games ?? 0, completedGames: gmap.get(s)?.completed ?? 0, playerGameRows: pg.get(s) ?? 0,
    playerSeasonRows: ps.get(s) ?? 0, teamGameRows: tg.get(s) ?? 0, teamSeasonRows: ts.get(s) ?? 0, rosterRows: ro.get(s) ?? 0,
  }));
  const sum = (k: keyof (typeof coverage)[number]) => coverage.reduce((a, c) => a + (c[k] as number), 0);
  const [lg] = await db.select().from(nflGamesTable).where(isNotNull(nflGamesTable.homeScore)).orderBy(desc(nflGamesTable.gameday), desc(nflGamesTable.gametime)).limit(1);
  const attempt = lastRun[0];
  return {
    currentSeason: cur, seasons,
    lastSuccessfulSyncAt: lastOk[0]?.finishedAt?.toISOString() ?? null,
    lastAttempt: attempt ? { at: (attempt.finishedAt ?? attempt.startedAt).toISOString(), status: attempt.status, trigger: attempt.trigger, error: attempt.error } : null,
    latestGame: lg ? { id: lg.id, season: lg.season, week: lg.week, seasonType: lg.seasonType, date: lg.gameday, awayTeam: lg.awayTeam, homeTeam: lg.homeTeam, awayScore: lg.awayScore!, homeScore: lg.homeScore! } : null,
    upstreamUpdatedAt: upstream[0]?.m ? new Date(upstream[0].m).toISOString() : null,
    totals: {
      teams: (teamsN.rows[0] as { n: number }).n, players: (playersN.rows[0] as { n: number }).n, playersWithStats: (playersN.rows[0] as { with_stats: number }).with_stats,
      games: sum("games"), completedGames: sum("completedGames"), playerGameRows: sum("playerGameRows"), playerSeasonRows: sum("playerSeasonRows"),
      teamGameRows: sum("teamGameRows"), teamSeasonRows: sum("teamSeasonRows"), rosterRows: sum("rosterRows"),
    },
    coverage, syncSchedule: scheduleNote,
  };
}

/* ------------------------------------------------------------------ player search */

type IndexEntry = { id: string; name: string; norm: string; team: string | null; position: string | null; headshot: string | null; firstSeason: number; lastSeason: number; games: number };
let indexCache: { at: number; rows: IndexEntry[] } | undefined;
export function clearPlayerIndex() { indexCache = undefined; }
const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

async function playerIndex(): Promise<IndexEntry[]> {
  if (indexCache && Date.now() - indexCache.at < 5 * 60_000) return indexCache.rows;
  const r = await db.execute(sql`
    select p.id, p.name, p.position, p.headshot, s.team, s.first_season, s.last_season, s.games
    from nfl_players p
    join (select player_id, min(season) first_season, max(season) last_season, count(*)::int games,
                 (array_agg(team order by season desc, week desc))[1] team
          from nfl_player_game_stats group by player_id) s on s.player_id = p.id`);
  const rows = (r.rows as { id: string; name: string; position: string | null; headshot: string | null; team: string | null; first_season: number; last_season: number; games: number }[])
    .map((x) => ({ id: x.id, name: x.name, norm: normalize(x.name), team: x.team, position: x.position, headshot: x.headshot, firstSeason: Number(x.first_season), lastSeason: Number(x.last_season), games: Number(x.games) }));
  indexCache = { at: Date.now(), rows };
  return rows;
}

export async function searchPlayers(q: { search?: string; team?: string; teams?: string[]; position?: string; limit?: number }) {
  const rows = await playerIndex();
  const tokens = normalize(q.search ?? "").split(" ").filter(Boolean);
  const needle = tokens.join(" ");
  const wanted = q.teams?.filter(Boolean) ?? [];
  const out = rows.filter((p) => tokens.every((t) => p.norm.includes(t)) && (!q.team || p.team === q.team) && (!wanted.length || (p.team !== null && wanted.includes(p.team))) && (!q.position || p.position === q.position));
  out.sort((a, b) => {
    const sa = needle && (a.norm === needle ? 0 : a.norm.startsWith(needle) ? 1 : a.norm.split(" ").some((w) => w.startsWith(tokens[0] ?? "")) ? 2 : 3);
    const sb = needle && (b.norm === needle ? 0 : b.norm.startsWith(needle) ? 1 : b.norm.split(" ").some((w) => w.startsWith(tokens[0] ?? "")) ? 2 : 3);
    return (Number(sa) - Number(sb)) || b.lastSeason - a.lastSeason || b.games - a.games || a.name.localeCompare(b.name);
  });
  return out.slice(0, q.limit ?? 25).map(({ norm: _n, ...p }) => p);
}

/* ------------------------------------------------------------------ player profile */

export type PlayerGameOut = {
  gameId: string; season: number; seasonType: string; week: number; date: string; team: string; opponent: string; home: boolean;
  result: string | null; teamScore: number | null; opponentScore: number | null; stats: StatLine;
};
type Agg = { total: number | null; average: number | null; max: number | null; count: number };

export function aggregate(def: StatDef, values: (number | null)[]): Agg {
  const v = values.filter((x): x is number => x !== null);
  if (!v.length) return { total: null, average: null, max: null, count: 0 };
  const total = v.reduce((a, b) => a + b, 0);
  return def.agg === "sum"
    ? { total, average: round(total / v.length), max: Math.max(...v), count: v.length }
    : { total: null, average: null, max: Math.max(...v), count: v.length };
}

function catalogLine(stats: Stats): StatLine {
  const line: StatLine = {};
  for (const def of STAT_INDEX.values()) line[def.key] = num(stats[def.key]);
  return line;
}

async function playerGameRows(playerId: string) {
  const rows = await db.select({
    gameId: nflPlayerGameStatsTable.gameId, season: nflPlayerGameStatsTable.season, seasonType: nflPlayerGameStatsTable.seasonType, week: nflPlayerGameStatsTable.week,
    team: nflPlayerGameStatsTable.team, stats: nflPlayerGameStatsTable.stats, game: nflGamesTable,
  }).from(nflPlayerGameStatsTable).innerJoin(nflGamesTable, eq(nflGamesTable.id, nflPlayerGameStatsTable.gameId))
    .where(eq(nflPlayerGameStatsTable.playerId, playerId)).orderBy(asc(nflGamesTable.gameday), asc(nflGamesTable.gametime));
  return rows;
}

function toGameOut(r: Awaited<ReturnType<typeof playerGameRows>>[number]): PlayerGameOut {
  const home = r.game.homeTeam === r.team;
  return {
    gameId: r.gameId, season: r.season, seasonType: r.seasonType, week: r.week, date: r.game.gameday, team: r.team,
    opponent: home ? r.game.awayTeam : r.game.homeTeam, home, result: resultFor(r.game, r.team),
    teamScore: home ? r.game.homeScore : r.game.awayScore, opponentScore: home ? r.game.awayScore : r.game.homeScore, stats: catalogLine(r.stats),
  };
}

export async function getPlayerProfile(id: string, season?: number, seasonType?: SeasonType) {
  const [player] = await db.select().from(nflPlayersTable).where(eq(nflPlayersTable.id, id));
  if (!player) return null;
  const rows = await playerGameRows(id);
  if (!rows.length) return null;

  const opts = new Map<string, { season: number; seasonType: SeasonType; games: number; team: string | null }>();
  for (const r of rows) {
    const k = `${r.season}|${r.seasonType}`;
    const o = opts.get(k) ?? { season: r.season, seasonType: r.seasonType as SeasonType, games: 0, team: null };
    o.games++; o.team = r.team; opts.set(k, o);
  }
  const seasons = [...opts.values()].sort((a, b) => b.season - a.season || (a.seasonType === "REG" ? -1 : 1));
  const wanted = seasons.find((s) => s.season === season && s.seasonType === (seasonType ?? "REG")) ?? seasons.find((s) => s.season === season) ?? seasons[0]!;
  const selected = rows.filter((r) => r.season === wanted.season && r.seasonType === wanted.seasonType);
  const games = selected.map(toGameOut);

  // Show a stat group only if the player has a non-zero value anywhere; the values themselves are never altered.
  const everNonZero = new Set<string>();
  for (const r of rows) for (const d of STAT_INDEX.values()) { const v = num(r.stats[d.key]); if (v !== null && v !== 0) everNonZero.add(d.key); }
  const groups = availableGroups((k) => everNonZero.has(k));
  const defs = groups.flatMap((g) => g.stats);

  const aggFor = (list: PlayerGameOut[]) => Object.fromEntries(defs.map((d) => [d.key, aggregate(d, list.map((g) => g.stats[d.key] ?? null))]));
  const career = seasons.map((o) => {
    const list = rows.filter((r) => r.season === o.season && r.seasonType === o.seasonType).map(toGameOut);
    const totals: StatLine = {};
    for (const d of defs) { const a = aggregate(d, list.map((g) => g.stats[d.key] ?? null)); totals[d.key] = d.agg === "sum" ? a.total : a.max; }
    return { season: o.season, seasonType: o.seasonType, team: o.team, games: o.games, totals };
  });

  const [src] = await db.select().from(nflPlayerSeasonStatsTable).where(and(
    eq(nflPlayerSeasonStatsTable.playerId, id), eq(nflPlayerSeasonStatsTable.season, wanted.season), eq(nflPlayerSeasonStatsTable.seasonType, wanted.seasonType)));
  const sourceSeason = src ? Object.fromEntries(Object.entries(src.stats).filter(([, v]) => typeof v === "number")) as StatLine : null;

  const last = [...rows].reverse()[0]!;
  return {
    player: {
      id: player.id, name: player.name, team: last.team, position: player.position, headshot: player.headshot, birthDate: player.birthDate, college: player.college,
      height: player.height, weight: player.weight, jersey: player.jersey, status: player.status, rookieSeason: player.rookieSeason,
    },
    seasons, selection: { season: wanted.season, seasonType: wanted.seasonType }, groups,
    season: aggFor(games), last5: aggFor(games.slice(-5)), last10: aggFor(games.slice(-10)), games, career, sourceSeason, source: SOURCE,
  };
}

/* ------------------------------------------------------------------ research data */

export type ResearchGame = {
  id: string; date: string; season: number; seasonType: string; week: number; opponent: string; home: boolean; result: "W" | "L" | "T" | null;
  restDays: number | null; division: boolean | null; prevResult: "W" | "L" | "T" | null; stats: Stats;
};

export async function getResearchGames(playerId: string): Promise<{ games: ResearchGame[]; detail: NonNullable<Awaited<ReturnType<typeof getPlayerDetail>>> } | null> {
  const detail = await getPlayerDetail(playerId);
  if (!detail) return null;
  const rows = await playerGameRows(playerId);
  const seasons = [...new Set(rows.map((r) => r.season))];
  const teamGames = await db.select().from(nflGamesTable).where(and(inArray(nflGamesTable.season, seasons), isNotNull(nflGamesTable.homeScore)));
  const prev = new Map<string, "W" | "L" | "T" | null>(); // `${gameId}|${team}` -> result of that team's previous game in the same season
  const byTeam = new Map<string, GameRow[]>();
  for (const g of teamGames) for (const t of [g.homeTeam, g.awayTeam]) { const k = `${g.season}|${t}`; (byTeam.get(k) ?? byTeam.set(k, []).get(k)!).push(g); }
  for (const [k, list] of byTeam) {
    const team = k.split("|")[1]!;
    list.sort((a, b) => a.gameday.localeCompare(b.gameday) || (a.gametime ?? "").localeCompare(b.gametime ?? ""));
    list.forEach((g, i) => prev.set(`${g.id}|${team}`, i ? resultFor(list[i - 1]!, team) : null));
  }
  const games = rows.map((r): ResearchGame => {
    const home = r.game.homeTeam === r.team;
    return {
      id: r.gameId, date: r.game.gameday, season: r.season, seasonType: r.seasonType, week: r.week, opponent: home ? r.game.awayTeam : r.game.homeTeam, home,
      result: resultFor(r.game, r.team), restDays: home ? r.game.homeRest : r.game.awayRest, division: r.game.divGame,
      prevResult: prev.get(`${r.gameId}|${r.team}`) ?? null, stats: r.stats,
    };
  });
  return { games, detail };
}

export async function getPlayerDetail(id: string) {
  const [p] = await db.select().from(nflPlayersTable).where(eq(nflPlayersTable.id, id));
  if (!p) return null;
  const [last] = await db.select({ team: nflPlayerGameStatsTable.team }).from(nflPlayerGameStatsTable).where(eq(nflPlayerGameStatsTable.playerId, id)).orderBy(desc(nflPlayerGameStatsTable.season), desc(nflPlayerGameStatsTable.week)).limit(1);
  if (!last) return null;
  return {
    id: p.id, name: p.name, team: last.team as string | null, position: p.position, headshot: p.headshot, birthDate: p.birthDate, college: p.college,
    height: p.height, weight: p.weight, jersey: p.jersey, status: p.status, rookieSeason: p.rookieSeason,
  };
}

/* ------------------------------------------------------------------ teams */

const OFF_KEYS = [...TEAM_OFFENSE_KEYS];
type TG = { game: GameRow; own: Stats | null; opp: Stats | null };

function offLine(stats: Stats | null, points: number): StatLine {
  const line: StatLine = { points };
  if (!stats) return line;
  for (const k of OFF_KEYS) line[k] = num(stats[k]);
  const py = num(stats.passing_yards), sy = num(stats.sack_yards_lost), ry = num(stats.rushing_yards);
  // nflverse reports sack_yards_lost as a negative number; net = gross passing yards minus the yards lost to sacks.
  line.net_passing_yards = py !== null && sy !== null ? py - Math.abs(sy) : null;
  line.total_yards = line.net_passing_yards !== null && ry !== null ? line.net_passing_yards + ry : null;
  // fumbles_lost_total also counts fumbles lost on returns, which the per-position fumble columns omit.
  const parts = [num(stats.passing_interceptions), num(stats.fumbles_lost_total)];
  line.turnovers = parts.every((x) => x !== null) ? (parts as number[]).reduce((a, b) => a + b, 0) : null;
  return line;
}
function defOwnLine(stats: Stats | null): StatLine {
  const line: StatLine = {};
  for (const k of TEAM_DEFENSE_OWN_KEYS) line[k] = stats ? num(stats[k]) : null;
  return line;
}
function sumLines(lines: StatLine[]): StatLine {
  const out: StatLine = {};
  for (const l of lines) for (const [k, v] of Object.entries(l)) out[k] = v === null ? (out[k] ?? null) : (out[k] ?? 0) + v;
  return out;
}
const perGame = (totals: StatLine, n: number): StatLine => Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v === null || !n ? null : round(v / n, 2)]));

async function teamGamesFor(season: number, seasonType: SeasonType): Promise<Map<string, TG[]>> {
  const [games, rows] = await Promise.all([
    db.select().from(nflGamesTable).where(and(eq(nflGamesTable.season, season), eq(nflGamesTable.seasonType, seasonType), isNotNull(nflGamesTable.homeScore))),
    db.select().from(nflTeamGameStatsTable).where(and(eq(nflTeamGameStatsTable.season, season), eq(nflTeamGameStatsTable.seasonType, seasonType))),
  ]);
  const idx = new Map(rows.map((r) => [`${r.gameId}|${r.team}`, r.stats as Stats]));
  const out = new Map<string, TG[]>();
  games.sort((a, b) => a.gameday.localeCompare(b.gameday) || (a.gametime ?? "").localeCompare(b.gametime ?? ""));
  for (const g of games) {
    for (const [team, opp] of [[g.homeTeam, g.awayTeam], [g.awayTeam, g.homeTeam]] as const) {
      (out.get(team) ?? out.set(team, []).get(team)!).push({ game: g, own: idx.get(`${g.id}|${team}`) ?? null, opp: idx.get(`${g.id}|${opp}`) ?? null });
    }
  }
  return out;
}

const pts = (g: GameRow, team: string) => (g.homeTeam === team ? g.homeScore! : g.awayScore!);
const oppPts = (g: GameRow, team: string) => (g.homeTeam === team ? g.awayScore! : g.homeScore!);

function teamBlocks(team: string, list: TG[]) {
  const withStats = list.filter((x) => x.own && x.opp);
  const offLines = withStats.map((x) => offLine(x.own, pts(x.game, team)));
  const allowedLines = withStats.map((x) => offLine(x.opp, oppPts(x.game, team)));
  const ownDef = withStats.map((x) => defOwnLine(x.own));
  const n = withStats.length;
  const offTotals = sumLines(offLines);
  const defTotals = { ...sumLines(allowedLines), ...sumLines(ownDef) };
  return { n, offTotals, defTotals, offLines, allowedLines, ownDef, withStats };
}

const RANK_METRICS: { key: string; label: string }[] = [
  { key: "points", label: "Points per game" }, { key: "total_yards", label: "Total yards per game" },
  { key: "net_passing_yards", label: "Net passing yards per game" }, { key: "rushing_yards", label: "Rushing yards per game" },
];

const RECENT_WINDOW = 5;
const RECENT_NOTE = "The recent window uses only the last 5 completed games, so it reacts faster than the season-long figures but is noisier. Only finished games are counted, so no future game can affect a ranking.";

type RankRow = { key: string; label: string; side: "offense" | "defense"; value: number | null; rank: number | null; of: number; better: "higher" | "lower" };

/** Ranks one metric set across the league. Offense: higher is better. Defense: fewer allowed is better. */
function rankTable(table: Map<string, ReturnType<typeof teamBlocks>>, abbr: string): RankRow[] {
  const out: RankRow[] = [];
  for (const side of ["offense", "defense"] as const) {
    for (const m of RANK_METRICS) {
      const vals = [...table.entries()].filter(([, v]) => v.n > 0).map(([t, v]) => {
        const total = (side === "offense" ? v.offTotals : v.defTotals)[m.key];
        return [t, total === null || total === undefined ? null : total / v.n] as const;
      }).filter((x): x is readonly [string, number] => x[1] !== null);
      const better = side === "offense" ? "higher" : "lower";
      const mineVal = vals.find(([t]) => t === abbr)?.[1] ?? null;
      const rank = mineVal === null ? null : 1 + vals.filter(([, v]) => (better === "higher" ? v > mineVal : v < mineVal)).length;
      out.push({ key: m.key, label: `${side === "offense" ? "Offense" : "Defense (allowed)"}: ${m.label}`, side, value: round(mineVal, 2), rank, of: vals.length, better });
    }
  }
  return out;
}

export async function listTeams(season: number) {
  const [teams, games] = await Promise.all([teamsMap(), db.select().from(nflGamesTable).where(and(eq(nflGamesTable.season, season), eq(nflGamesTable.seasonType, "REG")))]);
  return [...teams.values()].map((t) => ({ team: teamInfo(t), record: buildRecord(games, t.abbr) })).sort((a, b) => a.team.name.localeCompare(b.team.name));
}

export async function getTeamPage(abbr: string, season?: number, seasonType: SeasonType = "REG") {
  const teams = await teamsMap();
  const team = teams.get(abbr);
  if (!team) return null;
  const seasons = await allSeasons();
  const sel = season && seasons.includes(season) ? season : (await currentSeason()) ?? seasons[0]!;
  const allGames = await db.select().from(nflGamesTable);
  const selGames = allGames.filter((g) => g.season === sel && (g.homeTeam === abbr || g.awayTeam === abbr));
  const typeGames = selGames.filter((g) => g.seasonType === seasonType);
  const record = buildRecord(typeGames, abbr);
  const standings = buildStandings(sel, teams, allGames);
  const mine = standings.divisions.flatMap((d) => d.teams).find((t) => t.team.abbr === abbr);

  const history = seasons.map((s) => {
    const gs = allGames.filter((g) => g.season === s && (g.homeTeam === abbr || g.awayTeam === abbr));
    const reg = buildRecord(gs.filter((g) => g.seasonType === "REG"), abbr);
    const post = buildRecord(gs.filter((g) => g.seasonType === "POST"), abbr);
    const st = buildStandings(s, teams, allGames).divisions.flatMap((d) => d.teams).find((t) => t.team.abbr === abbr);
    return { season: s, record: reg, playoffs: post.games ? { wins: post.wins, losses: post.losses, ties: post.ties } : null, divisionRank: reg.games ? st?.divisionRank ?? null : null };
  });

  const league = await teamGamesFor(sel, seasonType);
  const mineList = league.get(abbr) ?? [];
  const b = teamBlocks(abbr, mineList);
  const per = (t: StatLine) => perGame(t, b.n);

  const table = new Map<string, ReturnType<typeof teamBlocks>>();
  for (const [t, list] of league) table.set(t, teamBlocks(t, list));
  const rankings = rankTable(table, abbr);
  const recentTable = new Map<string, ReturnType<typeof teamBlocks>>();
  for (const [t, list] of league) recentTable.set(t, teamBlocks(t, list.slice(-RECENT_WINDOW)));
  const recentRankings = rankTable(recentTable, abbr);
  const recentBlocks = recentTable.get(abbr) ?? teamBlocks(abbr, []);

  const schedule = selGames.sort((a, b) => a.gameday.localeCompare(b.gameday) || (a.gametime ?? "").localeCompare(b.gametime ?? "")).map((g) => ({
    gameId: g.id, week: g.week, seasonType: g.seasonType, date: g.gameday, opponent: g.homeTeam === abbr ? g.awayTeam : g.homeTeam, home: g.homeTeam === abbr,
    completed: g.homeScore !== null, result: resultFor(g, abbr), teamScore: g.homeTeam === abbr ? g.homeScore : g.awayScore, opponentScore: g.homeTeam === abbr ? g.awayScore : g.homeScore,
  }));
  const gameLog = mineList.map((x) => ({
    gameId: x.game.id, week: x.game.week, seasonType: x.game.seasonType, date: x.game.gameday, opponent: x.game.homeTeam === abbr ? x.game.awayTeam : x.game.homeTeam,
    home: x.game.homeTeam === abbr, result: resultFor(x.game, abbr)!, teamScore: pts(x.game, abbr), opponentScore: oppPts(x.game, abbr),
    stats: { ...offLine(x.own, pts(x.game, abbr)), ...defOwnLine(x.own) }, allowed: offLine(x.opp, oppPts(x.game, abbr)),
  }));
  return {
    team: teamInfo(team), seasons, selection: { season: sel, seasonType }, record,
    divisionRank: seasonType === "REG" ? mine?.divisionRank ?? null : null, conferenceRank: seasonType === "REG" ? mine?.conferenceRank ?? null : null,
    history, offense: { games: b.n, totals: b.offTotals, perGame: per(b.offTotals) }, defense: { games: b.n, totals: b.defTotals, perGame: per(b.defTotals) },
    rankings, recent: { window: RECENT_WINDOW, games: recentBlocks.n, offensePerGame: perGame(recentBlocks.offTotals, recentBlocks.n), defensePerGame: perGame(recentBlocks.defTotals, recentBlocks.n), rankings: recentRankings, note: RECENT_NOTE },
    schedule, games: gameLog, source: SOURCE,
  };
}

/* ------------------------------------------------------------------ weekly schedule */

export const WEEK_NOTE =
  "Kickoff times are US/Eastern. A market line is shown only where a stored value exists; it is the imported historical figure, not live odds.";

export async function getWeek(season?: number, week?: number, seasonType: SeasonType = "REG") {
  const sel = season ?? (await currentSeason());
  if (sel === null) return null;
  const games = await db.select().from(nflGamesTable).where(and(eq(nflGamesTable.season, sel), eq(nflGamesTable.seasonType, seasonType)));
  if (!games.length) return null;
  const weeks = [...new Set(games.map((g) => g.week))].sort((a, b) => a - b);
  // The relevant week is the latest one that has already begun, so a week running Thu-Mon stays current
  // even after its first games finish. Before the season starts this falls back to the opening week.
  const firstOf = (w: number) => games.filter((g) => g.week === w).reduce((m, g) => (m === "" || g.gameday < m ? g.gameday : m), "");
  const today = new Date().toISOString().slice(0, 10);
  const started = weeks.filter((w) => firstOf(w) <= today);
  const pick = week !== undefined && weeks.includes(week) ? week : (started.length ? started[started.length - 1]! : weeks[0]!);
  const inWeek = games.filter((g) => g.week === pick).sort((a, b) => a.gameday.localeCompare(b.gameday) || (a.gametime ?? "").localeCompare(b.gametime ?? ""));

  const ids = inWeek.map((g) => g.id);
  const ctx = ids.length ? await db.select().from(nflGameContextTable).where(inArray(nflGameContextTable.gameId, ids)) : [];
  const ctxById = new Map(ctx.map((c) => [c.gameId, c]));
  // Cached sportsbook consensus, used to populate the spread and total of a game that has not been
  // played yet. A completed game keeps the imported historical figure, and the source label says
  // which of the two is being shown.
  const sbConsensus = ids.length ? await db.select().from(sbGameConsensusTable).where(inArray(sbGameConsensusTable.gameId, ids)) : [];
  const sbById = new Map(sbConsensus.map((s) => [s.gameId, s]));
  const teams = await teamsMap();
  const ref = (abbr: string) => {
    const t = teams.get(abbr);
    return t ? teamInfo(t) : { abbr, name: abbr, nick: abbr, conference: "", division: "", color: null, logo: null };
  };

  const out = inWeek.map((g) => {
    const c = ctxById.get(g.id);
    const sb = sbById.get(g.id);
    const completed = g.homeScore !== null && g.awayScore !== null;
    // A not-yet-played game takes its line from the cached sportsbook consensus when one exists; a
    // completed game keeps the imported historical figure.
    const fromSportsbook = !completed && sb !== undefined && (sb.spreadLine !== null || sb.totalLine !== null);
    const spreadLine = fromSportsbook ? sb.spreadLine : c?.spreadLine ?? null;
    const totalLine = fromSportsbook ? sb.totalLine : c?.totalLine ?? null;
    // A line with no favoured side is a push; it is reported as a number but names no favourite.
    const rawFavorite = fromSportsbook
      ? spreadLine === null || spreadLine === 0 ? null : spreadLine < 0 ? g.homeTeam : g.awayTeam
      : c?.homeFavored === true ? g.homeTeam : c?.homeFavored === false ? g.awayTeam : null;
    const favorite = rawFavorite;
    return {
      gameId: g.id, week: g.week, seasonType: g.seasonType, gameday: g.gameday, gametime: g.gametime,
      completed,
      home: ref(g.homeTeam), away: ref(g.awayTeam), homeScore: g.homeScore, awayScore: g.awayScore,
      favorite, spreadLine, totalLine,
      marketSource: fromSportsbook ? "endzoneapi:sportsbook-consensus" : c?.sourceFile ?? null,
      marketImportedAt: fromSportsbook
        ? (sb.capturedAt ?? sb.retrievedAt)?.toISOString() ?? null
        : c?.importedAt ? c.importedAt.toISOString() : null,
    };
  });
  return { season: sel, seasonType, week: pick, weeks, games: out, note: WEEK_NOTE };
}

