/** nflverse preserves home-favored-positive; research thresholds use conventional negative=favorite. */
export function researchSpread(homeSpread: number | null, home: boolean) {
  const teamSpread = homeSpread === null ? null : home ? -homeSpread : homeSpread;
  return { teamSpread, teamSpreadRole: teamSpread === null ? null : teamSpread < 0 ? "favorite" as const : teamSpread > 0 ? "underdog" as const : "pickem" as const };
}
