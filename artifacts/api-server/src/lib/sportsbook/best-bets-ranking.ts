import { rankDiscrepancies, type Discrepancy, type DiscrepancyRow } from "./research-math";
import { PROP_KEYS, type PropKey } from "./catalog";

export type BestBetsFilters = { prop?: PropKey; direction?: "over" | "under" };
export type RankableQuote = DiscrepancyRow & { quoteId: string };
export type RankedQuote = Discrepancy & { quoteId: string };

/**
 * Run the supplied ranking helper separately for each category/direction, then merge the results.
 * Keeping the top ten from each group is sufficient to recover the global top ten while also
 * allowing the UI to filter without first losing candidates to the unfiltered top-ten cutoff.
 */
export function rankBestBets(rows: readonly RankableQuote[], filters: BestBetsFilters = {}, now = Date.now()) {
  const groups: RankedQuote[][] = [];
  for (const prop of PROP_KEYS) {
    if (filters.prop && filters.prop !== prop) continue;
    for (const direction of ["over", "under"] as const) {
      if (filters.direction && filters.direction !== direction) continue;
      const group = rows.filter((row) => row.prop === prop && (row.projection > row.line ? "over" : "under") === direction);
      groups.push(rankDiscrepancies(group, now) as RankedQuote[]);
    }
  }
  const unique = new Map<string, RankedQuote>();
  for (const group of groups) for (const row of group) {
    const key = JSON.stringify([row.playerId, row.gameId, row.prop]);
    const prior = unique.get(key);
    if (!prior || row.score > prior.score || (row.score === prior.score && Date.parse(row.capturedAt) > Date.parse(prior.capturedAt))) unique.set(key, row);
  }
  return [...unique.values()]
    .sort((a, b) => b.score - a.score || a.gameId.localeCompare(b.gameId) || a.playerId.localeCompare(b.playerId) || a.prop.localeCompare(b.prop))
    .slice(0, 10);
}
