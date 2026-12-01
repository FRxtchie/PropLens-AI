import { z } from "zod";
import { AnalyzeResearchBody } from "@workspace/api-zod";

const playerId = z.string().regex(/^00-\d{7}$/);
const gameId = z.string().regex(/^202[0-6]_\d{2}_[A-Z]{2,3}_[A-Z]{2,3}$/);
const prop = z.enum(["rushing_yards","carries","receiving_yards","receptions","passing_yards","attempts"]);
const season = z.number().int().min(2020).max(2026);
const line = z.number().finite().min(-10000).max(10000);
const filters = AnalyzeResearchBody.shape.filters.unwrap().extend({
  season: season.optional(),seasons: z.array(season).max(7).optional(),
  lastN: z.number().int().min(1).max(100).optional(),
  opponent: z.string().regex(/^(all|[A-Z]{2,3})$/).optional(),
  startDate: z.string().regex(/^202[0-6]-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^202[0-6]-\d{2}-\d{2}$/).optional(),
  injuryStatus: z.string().max(40).optional(),depthPosition: z.string().max(30).optional(),
}).strict();
const historical = z.object({ playerId,prop,line,filters: filters.optional() }).strict();

export const toolSchemas = {
  search_players: z.object({ search: z.string().min(2).max(60) }).strict(),
  get_player_stats: historical,
  get_game_log: historical,
  filter_historical_games: historical,
  compare_home_away: historical,
  compare_players: z.object({ playerIds: z.array(playerId).min(2).max(3),prop,line,filters: filters.optional() }).strict(),
  get_team_stats: z.object({ team: z.string().regex(/^[A-Z]{2,3}$/),season }).strict(),
  get_player_projection: z.object({ playerId,prop,gameId: gameId.optional(),line: line.optional() }).strict(),
  get_factor_breakdown: z.object({}).strict(),
  modify_projection_factors: z.object({ disabledFactors: z.array(z.string().min(1).max(50)).max(9) }).strict(),
  get_injury_reports: z.object({ playerId,season: season.optional() }).strict(),
  get_depth_workload: z.object({ playerId,season: season.optional() }).strict(),
  get_cached_lines: z.object({ playerId,prop,gameId }).strict(),
  get_historical_hit_rates: historical,
  get_model_reliability: z.object({ prop,cohort: z.enum(["established","rookie","all_appearances"]) }).strict(),
  explain_performance_lab: z.object({ playerId,prop,season,line,removeLongest: z.number().int().min(0).max(10),excludeOvertime: z.boolean() }).strict(),
  analyze_parlay: z.object({}).strict(),
};
const descriptions: Record<keyof typeof toolSchemas,string> = {
  search_players: "Resolve player names to verified GSIS IDs; at most five matches. Never guess identifiers.",
  get_player_stats: "Retrieve backend historical summaries and a bounded log. Supply the selected line for historical hit rates, not a future probability.",
  get_game_log: "Retrieve up to twenty completed player appearances with dates, statistic, missingness and sample. Use filters.lastN for last five.",
  filter_historical_games: "Apply supported contextual filters before lastN, including home/away, season, injury, snaps, rest and top10 opponent defenses. Weather, stadium and turf filters are retired.",
  compare_home_away: "Compare backend home and away summaries with otherwise identical filters and threshold.",
  compare_players: "Compare two or three verified players using identical statistic, threshold and filters; sample sizes and missingness remain separate.",
  get_team_stats: "Retrieve stored team-season offense, defense and rankings with denominators and timeframe, not a causal adjustment.",
  get_player_projection: "Retrieve an independently validated default statistical projection through the existing service. No new AI-calculated projection.",
  get_factor_breakdown: "Retrieve the current immutable default contributions, neutral reference, floor adjustment and existing custom scenario.",
  modify_projection_factors: "Propose a reversible factor selection ONLY after the user explicitly requests a factor toggle/reset. This computes a backend custom scenario, never changes the default, and requires user Apply.",
  get_injury_reports: "Retrieve up to ten stored historical injury reports with source-modification/import times. Not a current diagnosis or participation prediction.",
  get_depth_workload: "Retrieve up to ten historical depth/snap/workload records; no hypothetical teammate-absence projection.",
  get_cached_lines: "Read cached sportsbook thresholds with provider capture time/freshness. NEVER contacts EndzoneAPI.",
  get_historical_hit_rates: "Use the existing historical hit-rate and push calculation, with sample/missingness. Not a future probability.",
  get_model_reliability: "Retrieve supplied independent holdout MAE, baseline, coverage, cohort size and limitations; synthetic thresholds only.",
  explain_performance_lab: "Run existing read-only reconciled play-ledger exclusions: overtime first, then longest positive plays. Statistical reconstruction, not a counterfactual prediction.",
  analyze_parlay: "Recheck only existing selected legs with default probabilities and the existing independent calculator, including pushes, stale data and correlation warnings. No replacement math or payouts.",
};
export const toolDefinitions = Object.entries(toolSchemas).map(([name,schema]) => ({
  type: "function" as const,
  function: { name,description: descriptions[name as keyof typeof toolSchemas],parameters: z.toJSONSchema(schema,{ target: "draft-7" }) },
}));
