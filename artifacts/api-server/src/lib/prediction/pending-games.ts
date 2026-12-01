/** Explains the existing next-game guard without treating an in-flight result as a player-ID failure. */
export type PendingTeamGame = { gameId: string; team: string; kickoff: string };

export function pendingGamesMessage(targetGameId: string, pending: PendingTeamGame[]): string {
  const games = new Map<string, { kickoff: string; teams: Set<string> }>();
  for (const row of pending) {
    const game = games.get(row.gameId) ?? { kickoff: row.kickoff, teams: new Set<string>() };
    game.teams.add(row.team);
    games.set(row.gameId, game);
  }
  const details = [...games].map(([id, game]) =>
    `${id} (kickoff ${game.kickoff}; missing ${[...game.teams].sort().join("/")} team statistics)`);
  return `Cannot project ${targetGameId} until statistics from ${games.size} earlier game(s) are imported: ${details.join("; ")}. `
    + "The model cannot skip unresolved games, and live projections are not supported after kickoff. Published results must be synchronized before projecting the following game. This is a matchup data restriction, not a player position or identifier error.";
}
