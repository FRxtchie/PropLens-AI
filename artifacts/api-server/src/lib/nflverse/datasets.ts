import { cell, intOrNull, isBlank, statsFrom, textOrNull, type CsvRecord } from "./csv";

/** Every transformer is pure: it returns rows ready to insert plus an explicit account of what was excluded. */
export type Parsed<T> = { rows: T[]; excluded: Record<string, number>; warnings: string[] };

export class ValidationError extends Error {}

const bump = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };

export type TeamRow = { abbr: string; name: string; nick: string; conference: string; division: string; color: string | null; logo: string | null };
export type GameRow = {
  id: string; season: number; seasonType: string; gameType: string; week: number; gameday: string; gametime: string | null;
  awayTeam: string; homeTeam: string; awayScore: number | null; homeScore: number | null; overtime: boolean | null;
  location: string | null; awayRest: number | null; homeRest: number | null; divGame: boolean | null;
  awayQb: string | null; homeQb: string | null; awayCoach: string | null; homeCoach: string | null; referee: string | null; stadium: string | null;
};
export type PlayerRow = {
  id: string; name: string; firstName: string | null; lastName: string | null; position: string | null; positionGroup: string | null;
  latestTeam: string | null; status: string | null; headshot: string | null; birthDate: string | null; college: string | null;
  height: string | null; weight: string | null; rookieSeason: number | null; lastSeason: number | null; jersey: string | null; origin: string;
};
export type PlayerGameRow = { gameId: string; playerId: string; season: number; week: number; seasonType: string; team: string; opponent: string | null; position: string | null; stats: Record<string, number | string>; name: string };
export type PlayerSeasonRow = { season: number; seasonType: string; playerId: string; team: string | null; position: string | null; sourceGames: number | null; stats: Record<string, number | string>; name: string };
export type TeamGameRow = { gameId: string; team: string; season: number; week: number; seasonType: string; opponent: string; stats: Record<string, number | string> };
export type TeamSeasonRow = { season: number; seasonType: string; team: string; sourceGames: number | null; stats: Record<string, number | string> };
export type RosterRow = { season: number; playerId: string; team: string; week: number | null; position: string | null; depthPosition: string | null; jersey: string | null; status: string | null; name: string };

const MIN_SEASON = 2020;
export const seasonTypeOf = (gameType: string) => (gameType === "REG" ? "REG" : "POST");

export function parseSchedule(recs: CsvRecord[]): Parsed<GameRow> {
  const excluded: Record<string, number> = {};
  const seen = new Set<string>();
  const rows: GameRow[] = [];
  for (const r of recs) {
    const season = intOrNull(r.season);
    if (season === null || season < MIN_SEASON) continue;
    const id = r.game_id;
    if (isBlank(id) || season === null) { bump(excluded, "blank game_id"); continue; }
    if (seen.has(id)) { bump(excluded, "duplicate game_id"); continue; }
    seen.add(id);
    const week = intOrNull(r.week);
    if (week === null || isBlank(r.gameday) || isBlank(r.home_team) || isBlank(r.away_team)) { bump(excluded, "incomplete schedule row"); continue; }
    rows.push({
      id, season, gameType: r.game_type, seasonType: seasonTypeOf(r.game_type), week, gameday: r.gameday,
      gametime: textOrNull(r.gametime), awayTeam: r.away_team, homeTeam: r.home_team,
      awayScore: intOrNull(r.away_score), homeScore: intOrNull(r.home_score),
      overtime: isBlank(r.overtime) ? null : r.overtime === "1", location: textOrNull(r.location),
      awayRest: intOrNull(r.away_rest), homeRest: intOrNull(r.home_rest), divGame: isBlank(r.div_game) ? null : r.div_game === "1",
      awayQb: textOrNull(r.away_qb_name), homeQb: textOrNull(r.home_qb_name), awayCoach: textOrNull(r.away_coach),
      homeCoach: textOrNull(r.home_coach), referee: textOrNull(r.referee), stadium: textOrNull(r.stadium),
    });
  }
  if (!rows.length) throw new ValidationError("Schedule contains no usable games");
  for (const g of rows) if ((g.homeScore === null) !== (g.awayScore === null)) throw new ValidationError(`Game ${g.id} has only one score`);
  return { rows, excluded, warnings: [] };
}

export function currentTeams(games: GameRow[]): Set<string> {
  const latest = Math.max(...games.map((g) => g.season));
  const s = new Set<string>();
  for (const g of games) if (g.season === latest) { s.add(g.homeTeam); s.add(g.awayTeam); }
  return s;
}

export function parseTeams(recs: CsvRecord[], valid: Set<string>): Parsed<TeamRow> {
  const rows = recs.filter((r) => valid.has(r.team_abbr)).map((r) => ({
    abbr: r.team_abbr, name: r.team_name, nick: r.team_nick, conference: r.team_conf, division: r.team_division,
    color: textOrNull(r.team_color), logo: textOrNull(r.team_logo_espn),
  }));
  if (rows.length !== 32 || valid.size !== 32) throw new ValidationError(`Expected 32 NFL teams, found ${rows.length} (schedule lists ${valid.size})`);
  return { rows, excluded: {}, warnings: [] };
}

export function parsePlayers(recs: CsvRecord[]): Parsed<PlayerRow> {
  const excluded: Record<string, number> = {};
  const seen = new Set<string>();
  const rows: PlayerRow[] = [];
  for (const r of recs) {
    if (isBlank(r.gsis_id)) { bump(excluded, "blank player id"); continue; }
    if (seen.has(r.gsis_id)) { bump(excluded, "duplicate player id"); continue; }
    seen.add(r.gsis_id);
    rows.push({
      id: r.gsis_id, name: r.display_name || `${r.first_name} ${r.last_name}`.trim(), firstName: textOrNull(r.first_name), lastName: textOrNull(r.last_name),
      position: textOrNull(r.position), positionGroup: textOrNull(r.position_group), latestTeam: textOrNull(r.latest_team), status: textOrNull(r.status),
      headshot: textOrNull(r.headshot), birthDate: textOrNull(r.birth_date), college: textOrNull(r.college_name), height: textOrNull(r.height),
      weight: textOrNull(r.weight), rookieSeason: intOrNull(r.rookie_season), lastSeason: intOrNull(r.last_season), jersey: textOrNull(r.jersey_number), origin: "players",
    });
  }
  if (rows.length < 5000) throw new ValidationError(`Player directory suspiciously small (${rows.length})`);
  return { rows, excluded, warnings: [] };
}

const PG_ID = new Set(["player_id", "player_name", "player_display_name", "position", "position_group", "headshot_url", "season", "week", "season_type", "game_id", "team", "opponent_team"]);
const PS_ID = new Set(["player_id", "player_name", "player_display_name", "position", "position_group", "headshot_url", "season", "season_type", "recent_team", "games"]);
const TG_ID = new Set(["season", "week", "team", "season_type", "game_id", "opponent_team"]);
const TS_ID = new Set(["season", "team", "season_type", "games"]);

export type Ctx = { season: number; teams: Set<string>; games: Map<string, GameRow> };

export function parsePlayerGames(recs: CsvRecord[], ctx: Ctx): Parsed<PlayerGameRow> {
  const excluded: Record<string, number> = {};
  const map = new Map<string, PlayerGameRow>();
  for (const r of recs) {
    if (isBlank(r.player_id)) { bump(excluded, "blank player id"); continue; }
    const game = ctx.games.get(r.game_id);
    if (!game) throw new ValidationError(`Player stats reference unknown game ${r.game_id}`);
    if (game.season !== ctx.season) throw new ValidationError(`Game ${r.game_id} is outside season ${ctx.season}`);
    if (!ctx.teams.has(r.team)) throw new ValidationError(`Unknown team code "${r.team}" in player game stats`);
    if (r.team !== game.homeTeam && r.team !== game.awayTeam) throw new ValidationError(`Player ${r.player_id} team ${r.team} did not play in ${r.game_id}`);
    const key = `${r.game_id}|${r.player_id}`;
    if (map.has(key)) bump(excluded, "duplicate player/game");
    map.set(key, {
      gameId: r.game_id, playerId: r.player_id, season: game.season, week: game.week, seasonType: game.seasonType, team: r.team,
      opponent: textOrNull(r.opponent_team), position: textOrNull(r.position), stats: statsFrom(r, PG_ID), name: r.player_display_name || r.player_name,
    });
  }
  const rows = [...map.values()];
  if (!rows.length) throw new ValidationError("Player game stats contain no usable rows");
  const dup = excluded["duplicate player/game"] ?? 0;
  if (dup > rows.length * 0.01) throw new ValidationError(`Too many duplicate player/game rows (${dup})`);
  return { rows, excluded, warnings: [] };
}

export function parsePlayerSeasons(recs: CsvRecord[], ctx: Ctx, seasonType: "REG" | "POST"): Parsed<PlayerSeasonRow> {
  const excluded: Record<string, number> = {};
  const map = new Map<string, PlayerSeasonRow>();
  for (const r of recs) {
    if (isBlank(r.player_id)) { bump(excluded, "blank player id"); continue; }
    if (intOrNull(r.season) !== ctx.season) throw new ValidationError(`Season file row for wrong season (${r.season})`);
    if (r.recent_team && !ctx.teams.has(r.recent_team)) throw new ValidationError(`Unknown team code "${r.recent_team}" in player season stats`);
    if (map.has(r.player_id)) bump(excluded, "duplicate player/season");
    map.set(r.player_id, {
      season: ctx.season, seasonType, playerId: r.player_id, team: textOrNull(r.recent_team), position: textOrNull(r.position),
      sourceGames: intOrNull(r.games), stats: statsFrom(r, PS_ID), name: r.player_display_name || r.player_name,
    });
  }
  const rows = [...map.values()];
  if (!rows.length) throw new ValidationError("Player season stats contain no usable rows");
  return { rows, excluded, warnings: [] };
}

export function parseTeamGames(recs: CsvRecord[], ctx: Ctx): Parsed<TeamGameRow> {
  const map = new Map<string, TeamGameRow>();
  const excluded: Record<string, number> = {};
  for (const r of recs) {
    const game = ctx.games.get(r.game_id);
    if (!game) throw new ValidationError(`Team stats reference unknown game ${r.game_id}`);
    if (game.season !== ctx.season) throw new ValidationError(`Game ${r.game_id} is outside season ${ctx.season}`);
    if (!ctx.teams.has(r.team) || !ctx.teams.has(r.opponent_team)) throw new ValidationError(`Unknown team code in team game stats (${r.team}/${r.opponent_team})`);
    const key = `${r.game_id}|${r.team}`;
    if (map.has(key)) bump(excluded, "duplicate team/game");
    map.set(key, { gameId: r.game_id, team: r.team, season: game.season, week: game.week, seasonType: game.seasonType, opponent: r.opponent_team, stats: statsFrom(r, TG_ID) });
  }
  const rows = [...map.values()];
  if (!rows.length) throw new ValidationError("Team game stats contain no usable rows");
  const per = new Map<string, number>();
  for (const r of rows) per.set(r.gameId, (per.get(r.gameId) ?? 0) + 1);
  for (const [g, n] of per) if (n !== 2) throw new ValidationError(`Game ${g} has ${n} team rows (expected 2)`);
  return { rows, excluded, warnings: [] };
}

export function parseTeamSeasons(recs: CsvRecord[], ctx: Ctx, seasonType: "REG" | "POST"): Parsed<TeamSeasonRow> {
  const rows: TeamSeasonRow[] = [];
  const seen = new Set<string>();
  for (const r of recs) {
    if (!ctx.teams.has(r.team)) throw new ValidationError(`Unknown team code "${r.team}" in team season stats`);
    if (seen.has(r.team)) throw new ValidationError(`Duplicate team season row for ${r.team}`);
    seen.add(r.team);
    rows.push({ season: ctx.season, seasonType, team: r.team, sourceGames: intOrNull(r.games), stats: statsFrom(r, TS_ID) });
  }
  if (!rows.length) throw new ValidationError("Team season stats contain no usable rows");
  return { rows, excluded: {}, warnings: [] };
}

export function parseRoster(recs: CsvRecord[], ctx: Ctx): Parsed<RosterRow> {
  const excluded: Record<string, number> = {};
  const map = new Map<string, RosterRow>();
  for (const r of recs) {
    if (isBlank(r.gsis_id)) { bump(excluded, "blank player id"); continue; }
    if (!ctx.teams.has(r.team)) { bump(excluded, "unknown team code"); continue; }
    const week = intOrNull(r.week);
    const prev = map.get(r.gsis_id);
    if (prev && (prev.week ?? 0) > (week ?? 0)) continue; // keep the most recent weekly status
    map.set(r.gsis_id, {
      season: ctx.season, playerId: r.gsis_id, team: r.team, week, position: textOrNull(r.position), depthPosition: textOrNull(r.depth_chart_position),
      jersey: textOrNull(r.jersey_number), status: textOrNull(r.status), name: r.full_name || `${r.first_name} ${r.last_name}`.trim(),
    });
  }
  const rows = [...map.values()];
  if (!rows.length) throw new ValidationError("Roster file contains no usable rows");
  const teams = new Set(rows.map((r) => r.team));
  if (teams.size !== 32) throw new ValidationError(`Roster covers ${teams.size} teams, expected 32`);
  return { rows, excluded, warnings: [] };
}

export { cell };
