/**
 * Database-backed player eligibility (Phase 8B, section 4).
 *
 * Composes the pure classifier with read-only lookups, so the research database's resolved identities
 * and publication timestamps feed a single availability statement. Nothing here writes, and nothing
 * here changes the frozen model's inputs: it can only refuse or annotate a projection.
 */
import { and, desc, eq, lte, sql, type SQL } from "drizzle-orm";
import { db, nflInjuriesTable, nflPlayersTable, nflRosterWeeklyTable } from "@workspace/db";
import { classifyEligibility, type EligibilityResult } from "./eligibility-classify";

export * from "./eligibility-classify";

export type EligibilityTarget = { season: number; week: number | null };

/** Resolves the availability picture for one player at one target game. Read-only. */
export async function playerEligibility(playerId: string, target: EligibilityTarget): Promise<EligibilityResult> {
  const [player] = await db
    .select({ latestTeam: nflPlayersTable.latestTeam, status: nflPlayersTable.status })
    .from(nflPlayersTable)
    .where(eq(nflPlayersTable.id, playerId))
    .limit(1);

  const rosterWhere: (SQL | undefined)[] = [
    eq(nflRosterWeeklyTable.playerId, playerId),
    eq(nflRosterWeeklyTable.season, target.season),
    target.week === null ? undefined : lte(nflRosterWeeklyTable.week, target.week),
  ];
  const [roster] = await db
    .select({ team: nflRosterWeeklyTable.team, week: nflRosterWeeklyTable.week, status: nflRosterWeeklyTable.status })
    .from(nflRosterWeeklyTable)
    .where(and(...rosterWhere))
    .orderBy(desc(nflRosterWeeklyTable.week))
    .limit(1);

  const injuryWhere: (SQL | undefined)[] = [
    eq(nflInjuriesTable.playerId, playerId),
    eq(nflInjuriesTable.season, target.season),
    target.week === null ? undefined : eq(nflInjuriesTable.week, target.week),
  ];
  const [injury] = await db
    .select({ reportStatus: nflInjuriesTable.reportStatus, practiceStatus: nflInjuriesTable.practiceStatus, dateModified: nflInjuriesTable.dateModified })
    .from(nflInjuriesTable)
    .where(and(...injuryWhere))
    .orderBy(desc(nflInjuriesTable.dateModified), desc(nflInjuriesTable.importedAt))
    .limit(1);

  const rosterChecked = await hasRosterRows(playerId);
  const injuryChecked = await hasInjuryRows(playerId);

  return classifyEligibility({
    season: target.season,
    week: target.week,
    playerLatestTeam: player?.latestTeam ?? null,
    playerStatus: player?.status ?? null,
    roster: roster ? { team: roster.team, week: roster.week, status: roster.status } : null,
    rosterChecked,
    injury: injury ? { reportStatus: injury.reportStatus, practiceStatus: injury.practiceStatus, dateModified: injury.dateModified } : null,
    injuryChecked,
  });
}

/**
 * Distinguishes "the sources were consulted and have no row for this player" (not_listed /
 * no_designation) from "this dataset was never imported at all" (unknown). Without it, an empty
 * database would look like a healthy, unrostered league.
 */
async function hasRosterRows(playerId: string): Promise<boolean> {
  const res = await db.execute(sql`select 1 from nfl_roster_weekly where player_id = ${playerId} limit 1`);
  return rowsOf(res).length > 0;
}
async function hasInjuryRows(playerId: string): Promise<boolean> {
  const res = await db.execute(sql`select 1 from nfl_injuries where player_id = ${playerId} limit 1`);
  return rowsOf(res).length > 0;
}
function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  const maybe = result as { rows?: unknown } | null;
  return maybe && Array.isArray(maybe.rows) ? (maybe.rows as Record<string, unknown>[]) : [];
}
