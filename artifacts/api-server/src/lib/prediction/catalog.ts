/**
 * Static facts about the prediction engine that the API layer needs to validate requests before
 * calling it. These mirror the supplied engine exactly (`PROPS` and `POS` in proplens_features_v3.py);
 * they are declarations of what the model supports, not tunable settings.
 */

/** The six props the engine can project, and the positions each one is defined for. */
export const PROPS = {
  rushing_yards: ["RB", "QB", "WR", "FB"],
  carries: ["RB", "QB", "WR", "FB"],
  receiving_yards: ["RB", "WR", "TE", "FB"],
  receptions: ["RB", "WR", "TE", "FB"],
  passing_yards: ["QB"],
  attempts: ["QB"],
} as const satisfies Record<string, readonly string[]>;

export type Prop = keyof typeof PROPS;
export const PROP_KEYS = Object.keys(PROPS) as Prop[];

/** Positions the engine can model at all. Others are rejected rather than approximated. */
export const POSITIONS = ["RB", "WR", "TE", "QB", "FB"] as const;
export type Position = (typeof POSITIONS)[number];

/** Human labels used in API responses and copied into the UI without any model call. */
export const PROP_LABELS: Record<Prop, string> = {
  rushing_yards: "Rushing yards",
  carries: "Rushing attempts",
  receiving_yards: "Receiving yards",
  receptions: "Receptions",
  passing_yards: "Passing yards",
  attempts: "Passing attempts",
};

/** Props whose outcome is a whole-number count; the engine floors their projections at zero. */
export const COUNT_PROPS: Prop[] = ["carries", "receptions", "attempts"];

/** The workload column that defines an established player for each prop, per the engine's PROPS map. */
export const USAGE_COLUMN: Record<Prop, string> = {
  rushing_yards: "carries",
  carries: "carries",
  receiving_yards: "targets",
  receptions: "targets",
  passing_yards: "attempts",
  attempts: "attempts",
};

/** Thresholds the engine applied when backtesting, exposed for context only. */
export const USAGE_THRESHOLD: Record<Prop, number> = {
  rushing_yards: 3,
  carries: 3,
  receiving_yards: 2,
  receptions: 2,
  passing_yards: 10,
  attempts: 10,
};

/** The factors the engine can toggle, in display order, with copy that avoids causal claims. */
export const FACTOR_LABELS: Record<string, string> = {
  recent_production: "Recent performance",
  workload: "Playing time and opportunities",
  experience: "Experience",
  team_offense: "Team offense",
  opponent_defense: "Opposing defense",
  venue_rest: "Venue and rest",
  injury_history: "Injury history",
  teammate_injury_history: "Teammate injury history",
  depth_history: "Depth chart history",
  market: "Market context",
  weather: "Weather context",
};

/**
 * Operational warnings the API adds on top of the engine's own. The engine already emits the model's
 * standing caveats verbatim; these cover conditions of the *request* — how the fixture and team were
 * determined, and whether the underlying snapshot is still within its freshness guard.
 */
export const OPERATIONAL_WARNINGS = {
  teamInferred: "Team and position were inferred from the most recent recorded roster or statistic row, not from a verified current roster.",
  stale: "The statistics snapshot is nearing or past its freshness guard; refresh it before relying on this projection.",
  missingInputs: "One or more inputs were unavailable for this player and were imputed by the model.",
} as const;
