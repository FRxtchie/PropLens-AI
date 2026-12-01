/**
 * Statistics exposed in the UI. Every key is a column published by nflverse; nothing here is estimated.
 * agg "sum": season total is the sum of game values. agg "max": the season figure is the best single game
 * (a sum would be meaningless, e.g. longest field goal).
 */
export type StatDef = { key: string; label: string; agg: "sum" | "max" };
export type StatGroup = { key: string; label: string; stats: StatDef[] };

const s = (key: string, label: string): StatDef => ({ key, label, agg: "sum" });
const m = (key: string, label: string): StatDef => ({ key, label, agg: "max" });

export const STAT_GROUPS: StatGroup[] = [
  { key: "passing", label: "Passing", stats: [
    s("completions", "Completions"), s("attempts", "Pass attempts"), s("passing_yards", "Passing yards"), s("passing_tds", "Passing TDs"),
    s("passing_interceptions", "Interceptions thrown"), s("sacks_suffered", "Sacks taken"), s("sack_yards_lost", "Sack yards lost"),
    s("passing_first_downs", "Passing first downs"), s("passing_2pt_conversions", "Passing 2-pt conv."),
  ] },
  { key: "rushing", label: "Rushing", stats: [
    s("carries", "Carries"), s("rushing_yards", "Rushing yards"), s("rushing_tds", "Rushing TDs"), s("rushing_first_downs", "Rushing first downs"),
    s("rushing_fumbles", "Rushing fumbles"), s("rushing_2pt_conversions", "Rushing 2-pt conv."),
  ] },
  { key: "receiving", label: "Receiving", stats: [
    s("targets", "Targets"), s("receptions", "Receptions"), s("receiving_yards", "Receiving yards"), s("receiving_tds", "Receiving TDs"),
    s("receiving_yards_after_catch", "Yards after catch"), s("receiving_first_downs", "Receiving first downs"), s("receiving_fumbles", "Receiving fumbles"),
  ] },
  { key: "defense", label: "Defense", stats: [
    s("def_tackles_solo", "Solo tackles"), s("def_tackle_assists", "Assisted tackles"), s("def_tackles_for_loss", "Tackles for loss"),
    s("def_sacks", "Sacks"), s("def_qb_hits", "QB hits"), s("def_interceptions", "Interceptions"), s("def_pass_defended", "Passes defended"),
    s("def_fumbles_forced", "Forced fumbles"), s("fumble_recovery_opp", "Fumble recoveries (opp.)"), s("def_tds", "Defensive TDs"), s("def_safeties", "Safeties"),
  ] },
  { key: "kicking", label: "Kicking", stats: [
    s("fg_made", "FG made"), s("fg_att", "FG attempts"), s("fg_missed", "FG missed"), m("fg_long", "Longest FG"),
    s("pat_made", "XP made"), s("pat_att", "XP attempts"), s("pat_missed", "XP missed"),
  ] },
  { key: "punting", label: "Punting & returns", stats: [
    s("pt_att", "Punts"), s("pt_yards", "Punt yards"), m("pt_long", "Longest punt"), s("pt_inside_20", "Punts inside 20"),
    s("punt_returns", "Punt returns"), s("punt_return_yards", "Punt return yards"), s("kickoff_returns", "Kickoff returns"), s("kickoff_return_yards", "Kickoff return yards"),
  ] },
  { key: "other", label: "Fumbles & fantasy", stats: [
    s("fumbles_lost_total", "Fumbles lost"), s("special_teams_tds", "Special teams TDs"), s("penalties", "Penalties"),
    s("fantasy_points", "Fantasy points (std)"), s("fantasy_points_ppr", "Fantasy points (PPR)"),
  ] },
];

export const STAT_INDEX = new Map<string, StatDef>(STAT_GROUPS.flatMap((g) => g.stats).map((d) => [d.key, d]));

/** Groups restricted to statistics for which the player has at least one reported value. */
export function availableGroups(hasKey: (key: string) => boolean): StatGroup[] {
  return STAT_GROUPS
    .map((g) => ({ ...g, stats: g.stats.filter((d) => hasKey(d.key)) }))
    .filter((g) => g.stats.length > 0);
}

/** Team-level keys: sums of nflverse team-week rows plus values derived from them in code. */
export const TEAM_OFFENSE_KEYS = [
  "completions", "attempts", "passing_yards", "passing_tds", "passing_interceptions", "sacks_suffered", "sack_yards_lost",
  "carries", "rushing_yards", "rushing_tds", "rushing_fumbles_lost", "sack_fumbles_lost", "receiving_fumbles_lost",
  "passing_first_downs", "rushing_first_downs", "penalties", "penalty_yards",
] as const;
export const TEAM_DEFENSE_OWN_KEYS = [
  "def_sacks", "def_interceptions", "def_fumbles_forced", "def_tackles_for_loss", "def_qb_hits", "def_pass_defended", "def_tds", "def_safeties",
] as const;

/** Derived team values (computed programmatically; definitions are shown in the UI). */
export const DERIVED_LABELS: Record<string, string> = {
  points: "Points",
  net_passing_yards: "Net passing yards",
  total_yards: "Total yards (net pass + rush)",
  turnovers: "Turnovers lost",
};
export const TEAM_LABELS: Record<string, string> = {
  ...DERIVED_LABELS,
  passing_yards: "Passing yards (gross)", rushing_yards: "Rushing yards", passing_tds: "Passing TDs", rushing_tds: "Rushing TDs",
  completions: "Completions", attempts: "Pass attempts", carries: "Carries", sacks_suffered: "Sacks taken", passing_interceptions: "Interceptions thrown",
  def_sacks: "Sacks", def_interceptions: "Interceptions", def_fumbles_forced: "Forced fumbles",
};
