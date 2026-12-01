import { TOOLS, creditCost, historyCost, propsCost, type ToolName } from "./catalog";

/**
 * The credits a single provider call is expected to cost, from the provider documentation.
 *
 * This is a reservation estimate, not a measurement: the real charge is read back from the
 * X-Credits-Used response header and reconciled against this number.
 */
export function estimateCredits({ tool, kickoff, completedGames }: { tool: ToolName; kickoff?: string | null; completedGames?: number }): number {
  switch (tool) {
    case TOOLS.playerProps:
      return propsCost(kickoff);
    case TOOLS.propHistory:
      return historyCost(completedGames ?? 0);
    case TOOLS.odds:
      return creditCost.odds;
    case TOOLS.gameProbabilities:
      return creditCost.gameProbabilities;
    default:
      return 0;
  }
}
