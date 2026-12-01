/**
 * Provider catalogue: the prop keys the app models, the EndzoneAPI tools that serve them, the
 * documented credit costs, the cache lifetimes and the budget defaults.
 *
 * Costs are the ones the provider documents for an account opened after October 30 2026: 10 credits
 * for a pre-game props call and 20 once the game has been played. They are configurable so a change
 * in the account pricing does not require a code change, but the defaults match the documentation.
 */

export const PROP_KEYS = ["rushing_yards", "receiving_yards", "passing_yards", "receptions", "carries", "attempts"] as const;
export type PropKey = (typeof PROP_KEYS)[number];

export const PROP_LABELS: Readonly<Record<PropKey, string>> = Object.freeze({
  rushing_yards: "Rushing yards",
  receiving_yards: "Receiving yards",
  passing_yards: "Passing yards",
  receptions: "Receptions",
  carries: "Rushing attempts",
  attempts: "Passing attempts",
});

export const PROVIDER_BASE_URL = "https://mcp.endzoneapi.com";

/** EndzoneAPI REST tools. The provider key never leaves the server. */
export const TOOLS = Object.freeze({
  playerProps: "get_player_props",
  propHistory: "get_prop_history",
  odds: "get_odds",
  gameProbabilities: "get_game_probabilities",
});
export type ToolName = (typeof TOOLS)[keyof typeof TOOLS];

/** Sportsbooks the provider documents as covered from 2023 on. */
export const BOOKMAKERS = ["draftkings", "fanduel", "betmgm", "espnbet", "pinnacle"] as const;

export const BOOK_LABELS: Readonly<Record<string, string>> = Object.freeze({
  draftkings: "DraftKings",
  fanduel: "FanDuel",
  betmgm: "BetMGM",
  espnbet: "ESPN BET",
  pinnacle: "Pinnacle",
});

export const creditCost = {
  playerPropsUpcoming: 10,
  playerPropsCompleted: 20,
  propHistoryMinimum: 10,
  propHistoryGamesPerCharge: 25,
  odds: 10,
  gameProbabilities: 5,
} as const;

/** Upcoming lines stay display-usable for an hour; completed games are kept long term. */
export const UPCOMING_TTL_MS = 60 * 60 * 1000;
export const COMPLETED_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const MONTHLY_CREDIT_CAP = 200;
export const CREDIT_RESERVE = 100;
export const DEVELOPMENT_CREDIT_CEILING = 100;

/** A props call is charged at the completed rate once kickoff has passed. */
export function propsCost(kickoff: string | Date | null | undefined, now: number = Date.now()): number {
  const t = kickoff instanceof Date ? kickoff.getTime() : kickoff ? Date.parse(kickoff) : NaN;
  if (!Number.isFinite(t)) return creditCost.playerPropsUpcoming;
  return t <= now ? creditCost.playerPropsCompleted : creditCost.playerPropsUpcoming;
}

/** History is charged per 25 completed games, with a minimum charge for any call. */
export function historyCost(completedGames: number): number {
  if (!Number.isFinite(completedGames) || completedGames < 0) return creditCost.propHistoryMinimum;
  return Math.max(creditCost.propHistoryMinimum, Math.ceil(completedGames / creditCost.propHistoryGamesPerCharge) * creditCost.propHistoryMinimum);
}
