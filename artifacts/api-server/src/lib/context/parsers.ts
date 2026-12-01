import { createHash } from "node:crypto";
import { intOrNull, isBlank, textOrNull, type CsvRecord } from "../nflverse/csv";

export class ContextValidationError extends Error {}

export type Parsed<T> = { rows: T[]; excluded: Record<string, number>; warnings: string[] };

const bump = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };

const FLOAT = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const numOrNull = (v: string | undefined): number | null => {
  const s = v?.trim();
  if (!s || s === "NA") return null;
  return FLOAT.test(s) ? Number(s) : null;
};
const trimOrNull = (v: string | undefined): string | null => {
  const s = v?.trim();
  return !s || s === "NA" ? null : s;
};
const boolOrNull = (v: string | undefined): boolean | null => (isBlank(v) ? null : v === "1" || v === "true");

/** Stable short content hash used as the natural key for snapshot-style rows. */
export function recordKey(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40);
}

/** Whole-number season extracted from a filename like `injuries_2026.csv` or `roster_weekly_2020.parquet`. */
export function seasonFromName(name: string): number | null {
  const m = /(20\d\d)/.exec(name);
  return m ? Number(m[1]) : null;
}

export const FIRST_SEASON = 2020;
export const LAST_SEASON = 2026;
export const inSeasonRange = (s: number | null): s is number => s !== null && s >= FIRST_SEASON && s <= LAST_SEASON;

export type GameContextRow = {
  gameId: string; season: number; week: number | null; seasonType: string | null;
  spreadLine: number | null; homeFavored: boolean | null; awayMoneyline: number | null; homeMoneyline: number | null;
  totalLine: number | null; awaySpreadOdds: number | null; homeSpreadOdds: number | null; overOdds: number | null; underOdds: number | null;
  roof: string | null; surface: string | null; indoor: boolean | null; temp: number | null; wind: number | null; weatherApplicable: boolean | null;
  sourceFile: string;
};

/**
 * nflverse schedule snapshot. `spread_line` is kept in the source home perspective
 * (positive = home team favored) and the derived `homeFavored`/`weatherApplicable` flags are added.
 */
export function parseGameContext(recs: CsvRecord[], sourceFile: string): Parsed<GameContextRow> {
  const excluded: Record<string, number> = {};
  const warnings: string[] = [];
  const rows: GameContextRow[] = [];
  const seen = new Set<string>();
  for (const r of recs) {
    const season = intOrNull(r.season);
    if (!inSeasonRange(season)) continue; // snapshot spans 1999-2027; only 2020-2026 is in scope
    const gameId = trimOrNull(r.game_id);
    if (!gameId) { bump(excluded, "blank game_id"); continue; }
    if (seen.has(gameId)) { bump(excluded, "duplicate game_id"); continue; }
    seen.add(gameId);
    const spreadLine = numOrNull(r.spread_line);
    const roof = trimOrNull(r.roof);
    const indoor = roof === null ? null : roof === "dome" || roof === "closed";
    rows.push({
      gameId, season, week: intOrNull(r.week), seasonType: r.game_type === "REG" ? "REG" : "POST",
      spreadLine,
      homeFavored: spreadLine === null ? null : spreadLine > 0 ? true : spreadLine < 0 ? false : null,
      awayMoneyline: intOrNull(r.away_moneyline), homeMoneyline: intOrNull(r.home_moneyline),
      totalLine: numOrNull(r.total_line), awaySpreadOdds: intOrNull(r.away_spread_odds), homeSpreadOdds: intOrNull(r.home_spread_odds),
      overOdds: intOrNull(r.over_odds), underOdds: intOrNull(r.under_odds),
      roof, surface: trimOrNull(r.surface), indoor,
      temp: intOrNull(r.temp), wind: intOrNull(r.wind),
      weatherApplicable: indoor === null ? null : !indoor,
      sourceFile,
    });
  }
  if (!rows.length) throw new ContextValidationError("game context snapshot contained no usable rows for 2020-2026");
  const seasons = new Set(rows.map((r) => r.season));
  for (let s = FIRST_SEASON; s <= LAST_SEASON; s++) if (!seasons.has(s)) warnings.push(`no game context rows for season ${s}`);
  return { rows, excluded, warnings };
}

export type InjuryRow = {
  recordKey: string; season: number; seasonType: string | null; gameType: string | null; team: string; week: number | null;
  playerId: string | null; position: string | null; fullName: string | null;
  reportPrimaryInjury: string | null; reportSecondaryInjury: string | null; reportStatus: string | null;
  practicePrimaryInjury: string | null; practiceSecondaryInjury: string | null; practiceStatus: string | null;
  dateModified: Date | null; sourceFile: string;
};

/** Injury reports. Report and practice status are stored separately and never merged, and a missing
 *  report is never treated as evidence that a player is healthy. */
export function parseInjuries(recs: CsvRecord[], sourceFile: string): Parsed<InjuryRow> {
  const excluded: Record<string, number> = {};
  const rows: InjuryRow[] = [];
  const seen = new Set<string>();
  for (const r of recs) {
    const season = intOrNull(r.season);
    if (!inSeasonRange(season)) continue;
    const team = trimOrNull(r.team);
    if (!team) { bump(excluded, "blank team"); continue; }
    const playerId = trimOrNull(r.gsis_id);
    if (!playerId) { bump(excluded, "blank player id"); continue; }
    const week = intOrNull(r.week);
    const gameType = trimOrNull(r.game_type);
    const seasonType = trimOrNull(r.season_type) ?? (gameType === "REG" ? "REG" : "POST");
    const dateRaw = trimOrNull(r.date_modified);
    const dateModified = dateRaw && !Number.isNaN(Date.parse(dateRaw)) ? new Date(dateRaw) : null;
    const row: InjuryRow = {
      recordKey: "", season, seasonType, gameType, team, week, playerId,
      position: trimOrNull(r.position), fullName: trimOrNull(r.full_name),
      reportPrimaryInjury: trimOrNull(r.report_primary_injury), reportSecondaryInjury: trimOrNull(r.report_secondary_injury),
      reportStatus: trimOrNull(r.report_status),
      practicePrimaryInjury: trimOrNull(r.practice_primary_injury), practiceSecondaryInjury: trimOrNull(r.practice_secondary_injury),
      practiceStatus: trimOrNull(r.practice_status), dateModified, sourceFile,
    };
    row.recordKey = recordKey([season, seasonType, gameType, team, week, playerId, row.reportPrimaryInjury, row.reportSecondaryInjury, row.reportStatus, row.practicePrimaryInjury, row.practiceSecondaryInjury, row.practiceStatus, dateRaw]);
    if (seen.has(row.recordKey)) { bump(excluded, "duplicate injury record"); continue; }
    seen.add(row.recordKey);
    rows.push(row);
  }
  if (!rows.length) throw new ContextValidationError(`injury file ${sourceFile} contained no usable rows`);
  return { rows, excluded, warnings: [] };
}

export type DepthChartRow = {
  recordKey: string; season: number; week: number | null; snapshotAt: Date | null; gameType: string | null; team: string;
  playerId: string | null; playerName: string | null; jersey: string | null; position: string | null; depthPosition: string | null;
  depthTeam: string | null; formation: string | null; posGroup: string | null; posName: string | null; posAbbr: string | null;
  posRank: number | null; posSlot: number | null; eliasId: string | null; espnId: string | null;
  sourceFormat: string; sourceFile: string;
};

/** 2020-2024 depth charts: week-keyed, one row per player/team/week/formation. */
export function parseDepthChartsWeekly(recs: CsvRecord[], season: number, sourceFile: string): Parsed<DepthChartRow> {
  const excluded: Record<string, number> = {};
  const rows: DepthChartRow[] = [];
  const seen = new Set<string>();
  for (const r of recs) {
    const team = trimOrNull(r.club_code);
    if (!team) { bump(excluded, "blank team"); continue; }
    const playerId = trimOrNull(r.gsis_id);
    if (!playerId) { bump(excluded, "blank player id"); continue; }
    const week = intOrNull(r.week);
    const position = trimOrNull(r.position);
    const depthPosition = trimOrNull(r.depth_position);
    const formation = trimOrNull(r.formation);
    const row: DepthChartRow = {
      recordKey: "", season, week, snapshotAt: null, gameType: trimOrNull(r.game_type), team, playerId,
      playerName: trimOrNull(r.full_name) ?? trimOrNull(r.football_name), jersey: trimOrNull(r.jersey_number),
      position, depthPosition, depthTeam: trimOrNull(r.depth_team), formation,
      posGroup: formation, posName: null, posAbbr: position, posRank: null, posSlot: null,
      eliasId: trimOrNull(r.elias_id), espnId: null, sourceFormat: "weekly_csv", sourceFile,
    };
    row.recordKey = recordKey([season, week, team, playerId, formation, position, depthPosition]);
    if (seen.has(row.recordKey)) { bump(excluded, "duplicate depth row"); continue; }
    seen.add(row.recordKey);
    rows.push(row);
  }
  if (!rows.length) throw new ContextValidationError(`depth chart file ${sourceFile} contained no usable rows`);
  return { rows, excluded, warnings: [] };
}

/** 2025-2026 depth charts: daily snapshots with no week column. */
export function parseDepthChartsSnapshot(recs: CsvRecord[], season: number, sourceFile: string): Parsed<DepthChartRow> {
  const excluded: Record<string, number> = {};
  const rows: DepthChartRow[] = [];
  const seen = new Set<string>();
  for (const r of recs) {
    const team = trimOrNull(r.team);
    if (!team) { bump(excluded, "blank team"); continue; }
    const playerId = trimOrNull(r.gsis_id);
    if (!playerId) { bump(excluded, "blank player id"); continue; }
    const dtRaw = trimOrNull(r.dt);
    const dt = dtRaw && !Number.isNaN(Date.parse(dtRaw)) ? new Date(dtRaw) : null;
    if (!dt) { bump(excluded, "missing snapshot timestamp"); continue; }
    const posAbbr = trimOrNull(r.pos_abb);
    const posRank = intOrNull(r.pos_rank);
    const row: DepthChartRow = {
      recordKey: "", season, week: null, snapshotAt: dt, gameType: null, team, playerId,
      playerName: trimOrNull(r.player_name), jersey: null, position: posAbbr, depthPosition: null,
      depthTeam: null, formation: null, posGroup: trimOrNull(r.pos_grp), posName: trimOrNull(r.pos_name),
      posAbbr, posRank, posSlot: intOrNull(r.pos_slot), eliasId: null, espnId: trimOrNull(r.espn_id),
      sourceFormat: "daily_snapshot", sourceFile,
    };
    row.recordKey = recordKey([season, dt.toISOString(), team, playerId, posAbbr, posRank]);
    if (seen.has(row.recordKey)) { bump(excluded, "duplicate depth row"); continue; }
    seen.add(row.recordKey);
    rows.push(row);
  }
  if (!rows.length) throw new ContextValidationError(`depth chart file ${sourceFile} contained no usable rows`);
  return { rows, excluded, warnings: [] };
}

export type RosterWeeklyRow = {
  season: number; week: number; team: string; playerId: string; pfrId: string | null; fullName: string | null;
  position: string | null; depthChartPosition: string | null; jersey: string | null; status: string | null; gameType: string | null;
  college: string | null; entryYear: number | null; rookieYear: number | null; yearsExp: number | null;
  draftClub: string | null; draftNumber: number | null; sourceFile: string;
};

/** Weekly roster history converted from the supplied Parquet files. The natural key
 *  (season, week, team, gsis_id) is unique in the supplied snapshots. */
export function parseRosterWeekly(recs: CsvRecord[], season: number, sourceFile: string): Parsed<RosterWeeklyRow> {
  const excluded: Record<string, number> = {};
  const rows: RosterWeeklyRow[] = [];
  const seen = new Set<string>();
  for (const r of recs) {
    const playerId = trimOrNull(r.gsis_id);
    const week = intOrNull(r.week);
    const team = trimOrNull(r.team);
    if (!playerId) { bump(excluded, "blank player id"); continue; }
    if (!team) { bump(excluded, "blank team"); continue; }
    if (week === null) { bump(excluded, "blank week"); continue; }
    const key = `${season}|${week}|${team}|${playerId}`;
    if (seen.has(key)) { bump(excluded, "duplicate roster key"); continue; }
    seen.add(key);
    rows.push({
      season, week, team, playerId, pfrId: trimOrNull(r.pfr_id), fullName: trimOrNull(r.full_name),
      position: trimOrNull(r.position), depthChartPosition: trimOrNull(r.depth_chart_position), jersey: trimOrNull(r.jersey_number),
      status: trimOrNull(r.status), gameType: trimOrNull(r.game_type), college: trimOrNull(r.college),
      entryYear: intOrNull(r.entry_year), rookieYear: intOrNull(r.rookie_year), yearsExp: intOrNull(r.years_exp),
      draftClub: trimOrNull(r.draft_club), draftNumber: intOrNull(r.draft_number), sourceFile,
    });
  }
  if (!rows.length) throw new ContextValidationError(`roster file ${sourceFile} contained no usable rows`);
  return { rows, excluded, warnings: [] };
}

export type SnapCountRow = {
  gameId: string; pfrPlayerId: string; playerId: string | null; resolution: string; pfrGameId: string | null; season: number;
  gameType: string | null; week: number | null; playerName: string | null; position: string | null; team: string | null;
  opponent: string | null; offenseSnaps: number | null; offensePct: number | null; defenseSnaps: number | null;
  defensePct: number | null; stSnaps: number | null; stPct: number | null; sourceFile: string;
};

/**
 * Snap counts. Pro Football Reference ids are mapped to authoritative GSIS ids only through the
 * validated crosswalk built from sources that carry both ids. Anything else is kept and reported as
 * unresolved; names are never used to guess an identity.
 */
export function parseSnapCounts(recs: CsvRecord[], sourceFile: string, pfrToGsis: Map<string, string>): Parsed<SnapCountRow> {
  const excluded: Record<string, number> = {};
  const rows: SnapCountRow[] = [];
  const seen = new Set<string>();
  let unresolved = 0;
  for (const r of recs) {
    const season = intOrNull(r.season);
    if (!inSeasonRange(season)) continue;
    const gameId = trimOrNull(r.game_id);
    const pfrPlayerId = trimOrNull(r.pfr_player_id);
    if (!gameId) { bump(excluded, "blank game_id"); continue; }
    if (!pfrPlayerId) { bump(excluded, "blank pfr player id"); continue; }
    const key = `${gameId}|${pfrPlayerId}`;
    if (seen.has(key)) { bump(excluded, "duplicate game/player"); continue; }
    seen.add(key);
    const playerId = pfrToGsis.get(pfrPlayerId) ?? null;
    if (!playerId) unresolved++;
    rows.push({
      gameId, pfrPlayerId, playerId, resolution: playerId ? "resolved" : "unresolved",
      pfrGameId: trimOrNull(r.pfr_game_id), season, gameType: trimOrNull(r.game_type), week: intOrNull(r.week),
      playerName: trimOrNull(r.player), position: trimOrNull(r.position), team: trimOrNull(r.team), opponent: trimOrNull(r.opponent),
      offenseSnaps: intOrNull(r.offense_snaps), offensePct: numOrNull(r.offense_pct),
      defenseSnaps: intOrNull(r.defense_snaps), defensePct: numOrNull(r.defense_pct),
      stSnaps: intOrNull(r.st_snaps), stPct: numOrNull(r.st_pct), sourceFile,
    });
  }
  if (!rows.length) throw new ContextValidationError(`snap count file ${sourceFile} contained no usable rows`);
  const warnings = unresolved ? [`${unresolved} of ${rows.length} snap rows in ${sourceFile} have no validated PFR->GSIS mapping`] : [];
  return { rows, excluded, warnings };
}

export type LedgerRow = {
  gameId: string; playerId: string; official: Record<string, number>; valid: Record<string, boolean>; plays: unknown[];
  playCount: number; allStatsValid: boolean;
};

/** One line of the processed play ledger. `official` is the frozen box-score snapshot and `valid`
 *  already marks every statistic the supplied reconciliation could not reproduce. */
export const LEDGER_STATS = ["rushing_yards", "carries", "passing_yards", "attempts", "receiving_yards", "receptions"] as const;

export function parseLedgerLine(line: string): LedgerRow {
  let raw: { gameId?: unknown; playerId?: unknown; official?: unknown; valid?: unknown; plays?: unknown };
  try {
    raw = JSON.parse(line) as typeof raw;
  } catch {
    throw new ContextValidationError("ledger line is not valid JSON");
  }
  const gameId = typeof raw.gameId === "string" ? raw.gameId : null;
  const playerId = typeof raw.playerId === "string" ? raw.playerId : null;
  if (!gameId || !playerId) throw new ContextValidationError("ledger line is missing gameId/playerId");
  const official = (raw.official ?? {}) as Record<string, number>;
  const valid = (raw.valid ?? {}) as Record<string, boolean>;
  const plays = Array.isArray(raw.plays) ? raw.plays : [];
  const allStatsValid = LEDGER_STATS.every((s) => valid[s] !== false);
  return { gameId, playerId, official, valid, plays, playCount: plays.length, allStatsValid };
}

export { numOrNull, trimOrNull, boolOrNull };
