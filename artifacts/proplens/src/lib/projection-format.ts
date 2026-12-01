/** Shared number and label formatting for the projection dashboard. */

export const fmt = (n: number | null | undefined, d = 1) => (n == null || Number.isNaN(n) ? "—" : n.toFixed(d));

/** Contributions are signed; a true zero is shown as a plain zero rather than "+0.0". */
export const signed = (n: number, d = 1) => (n === 0 ? "0.0" : `${n > 0 ? "+" : "−"}${Math.abs(n).toFixed(d)}`);

export const pct = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? "—" : `${(n * 100).toFixed(1)}%`);

/**
 * Plain-English descriptions of what each factor considers. Written for an average NFL fan: no raw feature
 * names, no coefficients and no regression terminology. These say what the factor looks at, not what it proves.
 */
const FACTOR_HELP: Record<string, string> = {
  playing_time_opportunities:
    "Compares the player's recent workload and opportunities with their usual workload.",
  opposing_defense:
    "Compares the upcoming opponent's defensive performance with the defenses the player typically faces.",
  team_offense:
    "Considers whether the team's offensive production is stronger or weaker than usual.",
  experience:
    "Considers how changes in the player's football experience relate to their projected performance.",
  depth_chart_history:
    "Considers the player's historical role and position within the team's depth chart.",
  injury_history:
    "Considers historical injury information associated with the player's performance.",
  teammate_injury_history:
    "Considers historical teammate availability and how it relates to the player's opportunities.",
  home_away_rest:
    "Considers whether the player is playing at home or away and how much rest they have between games.",
};

/** The plain description of what a factor considers. Never a raw feature name. */
export const factorHelp = (key: string) =>
  FACTOR_HELP[key] ?? "One group of inputs that the model considered for this projection.";

/**
 * One short sentence describing this factor's actual effect on the current customized projection.
 * The direction and size come from the model's own adjustment, so nothing is invented: a factor that
 * cannot be estimated says so, and a factor that does not move the projection is described as neutral.
 */
export const factorDirectionNote = (args: { contribution: number; available: boolean; active: boolean; unit: string; neutralBand?: number }) => {
  const { contribution, available, active, unit } = args;
  if (!available) return "There is not enough reliable historical information to estimate this adjustment.";
  const band = args.neutralBand ?? 0.05;
  const size = Math.abs(contribution).toFixed(1);
  if (!active) {
    return Math.abs(contribution) < band
      ? "This factor is switched off, and it was not changing the projection either way."
      : `This factor is switched off. It would add ${size} ${unit} to the projection if you switch it back on.`;
  }
  if (Math.abs(contribution) < band) {
    return "This factor is enabled, but it does not materially change this projection.";
  }
  return contribution > 0
    ? `This factor is raising this projection by ${size} ${unit}.`
    : `This factor is lowering this projection by ${size} ${unit}.`;
};

/**
 * Technical detail shown only inside the expandable section of Projection Sensitivity. The interface
 * keeps raw model inputs, reference conditions and the association caveat out of the standard tooltips.
 */
export const FACTOR_REFERENCE_NOTE =
  "Each adjustment is the fitted difference between this player's upcoming circumstances and their usual prior pregame circumstances. They are associations the model learned, not proven causes, and sportsbooks may already price the same circumstances.";
