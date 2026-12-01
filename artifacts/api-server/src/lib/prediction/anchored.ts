/**
 * Stage 4 — line-anchored projection arithmetic.
 *
 * Active experimental arithmetic, separate from the frozen independent model. Inputs are paired
 * player-specific pregame comparisons, not absolute training-median contributions. No scenario
 * carries a calibrated probability.
 *
 * The proposal it encodes: start from the sportsbook line, model only the *residual* around it, and add
 * a fitted, sign-free adjustment per retained factor. With every factor off the projection equals the
 * line exactly; the anchor is never re-derived from the independent model.
 *
 * Dependency-free on purpose (no `@workspace/db`) so it can be unit-tested without a database.
 */

import { PROP_KEYS, type PropKey } from "../sportsbook/catalog";

/**
 * Removed from the anchored factor set. Recent production is what the line already prices, so restating
 * it around the anchor would double-count. It stays in the six independent models and in every research
 * surface; only the anchored set drops it.
 */
export const REMOVED_FROM_ANCHOR = "recent_production" as const;

/** The only factors approved for a sportsbook-anchored scenario. */
export const ANCHORED_FACTOR_KEYS = [
  "playing_time_opportunities",
  "opposing_defense",
  "team_offense",
  "experience",
  "depth_chart_history",
  "injury_history",
  "teammate_injury_history",
  "home_away_rest",
] as const;
export type AnchoredFactorKey = (typeof ANCHORED_FACTOR_KEYS)[number];

/**
 * Factors the anchor absorbs rather than receives. The market *is* the anchor, so a market factor would
 * restate it; recent production is the level the line already contains. Both are listed so a caller
 * naming either is rejected instead of silently counted under a second name.
 */
export const ABSORBED_BY_ANCHOR: readonly string[] = [REMOVED_FROM_ANCHOR, "market"];

/** Count statistics are floored at zero for display, never inside the decomposition. */
export const COUNT_PROP_KEYS: readonly PropKey[] = ["carries", "receptions", "attempts"];

/**
 * Half the display step. An adjustment that would render as 0.0 in the statistic's own units is
 * reported as neutral rather than as a small gain, so the UI cannot imply an edge the fit does not show.
 */
export const NEUTRAL_BAND = 0.05;

export type FactorState = "positive" | "negative" | "neutral" | "unavailable";

/** Display labels for the anchored factor set, so the interface never shows a raw key. */
export const ANCHORED_FACTOR_LABELS: Readonly<Record<AnchoredFactorKey, string>> = Object.freeze({
  playing_time_opportunities: "Playing time and opportunities",
  opposing_defense: "Opposing defense",
  team_offense: "Team offense",
  experience: "Experience",
  depth_chart_history: "Depth chart history",
  injury_history: "Injury history",
  teammate_injury_history: "Teammate injury history",
  home_away_rest: "Home/away and rest",
});

export type AnchoredFactorInput = {
  key: string;
  /** Fitted adjustment in the statistic's own units; null when the factor has no data for this row. */
  adjustment: number | null;
};

export type AnchoredFactorView = {
  key: string;
  label: string;
  /** The adjustment that entered the projection: 0 for an unavailable or neutral factor. */
  adjustment: number;
  state: FactorState;
  /** False when the user has switched the factor off, which is what makes the custom projection differ. */
  active: boolean;
};

export type AnchoredProjection = {
  prop: PropKey;
  line: number;
  /** Line plus every available adjustment (all factors on). Independent of the user's toggles. */
  defaultProjection: number;
  /** Line plus only the enabled adjustments. Equals the line exactly when every factor is off. */
  customProjection: number;
  /** customProjection - line. This is the anchored difference the interface displays. */
  lineToProjection: number;
  factors: AnchoredFactorView[];
  /** Always null: the anchored model attaches no probability it has not calibrated. */
  probabilities: null;
  note: string;
};

const isCountProp = (prop: PropKey): boolean => COUNT_PROP_KEYS.includes(prop);

/** Classifies one adjustment. A null adjustment is unavailable, never zero. */
export function factorState(adjustment: number | null): FactorState {
  if (adjustment === null || !Number.isFinite(adjustment)) return "unavailable";
  if (Math.abs(adjustment) < NEUTRAL_BAND) return "neutral";
  return adjustment > 0 ? "positive" : "negative";
}

/** The value shown in the interface: a count statistic is floored at zero, the decomposition is not. */
export function displayValue(value: number, prop: PropKey): number {
  if (!Number.isFinite(value)) return value;
  return isCountProp(prop) ? Math.max(0, value) : value;
}

/**
 * Builds the anchored projection.
 *
 * Invariants enforced here, and covered by `anchored.test.ts`:
 *  - every factor key belongs to the anchored set; inputs already reflected in the anchor, such as
 *    recent production and the market, are rejected rather than counted again;
 *  - factor keys are unique, so a factor cannot enter twice under two names;
 *  - a disabled key must be one of the supplied factors;
 *  - with every factor off the custom projection equals the line exactly, with no floating-point drift;
 *  - the default projection does not move when individual factors are switched off.
 */
export function anchoredProjection(args: {
  prop: PropKey;
  line: number;
  factors: readonly AnchoredFactorInput[];
  disabled?: readonly string[];
}): AnchoredProjection {
  const { prop, line, factors } = args;
  if (!PROP_KEYS.includes(prop)) throw new RangeError(`Unknown prop: ${String(prop)}`);
  if (!Number.isFinite(line)) throw new RangeError("The anchor line must be a finite number");

  const seen = new Set<string>();
  for (const f of factors) {
    if (seen.has(f.key)) throw new RangeError(`Duplicate factor: ${f.key}`);
    seen.add(f.key);
    if (ABSORBED_BY_ANCHOR.includes(f.key)) {
      throw new RangeError(`${f.key} is absorbed by the anchor (the line already contains it) and cannot be an anchored factor`);
    }
    if (!ANCHORED_FACTOR_KEYS.includes(f.key as AnchoredFactorKey)) {
      throw new RangeError(`Unsupported anchored factor: ${f.key}. Supported: ${ANCHORED_FACTOR_KEYS.join(", ")}.`);
    }
  }

  const disabled = new Set(args.disabled ?? []);
  for (const key of disabled) {
    if (!seen.has(key)) throw new RangeError(`Cannot disable a factor that was not supplied: ${key}`);
  }

  const view: AnchoredFactorView[] = factors.map((f) => {
    const state = factorState(f.adjustment);
    const active = !disabled.has(f.key);
    return {
      key: f.key,
      label: ANCHORED_FACTOR_LABELS[f.key as AnchoredFactorKey] ?? f.key,
      adjustment: state === "unavailable" ? 0 : (f.adjustment as number),
      state,
      active: active && state !== "unavailable",
    };
  });

  // Only real, enabled adjustments move the line. Unavailable factors contribute nothing rather than a
  // fabricated zero-effect value, and a neutral factor contributes its (sub-display) value honestly.
  const enabled = view.filter((f) => f.active && f.state !== "unavailable");
  const sum = enabled.reduce((a, f) => a + f.adjustment, 0);
  // Exact anchor reconciliation: with nothing enabled the projection *is* the line, identical bit for
  // bit, so no rounding or cancellation can leave a residue at the anchor.
  const customProjection = enabled.length === 0 ? line : line + sum;

  const allSum = view.filter((f) => f.state !== "unavailable").reduce((a, f) => a + f.adjustment, 0);
  const defaultProjection = allSum === 0 ? line : line + allSum;

  return {
    prop,
    line,
    defaultProjection,
    customProjection,
    lineToProjection: customProjection - line,
    factors: view,
    probabilities: null,
    note: "Each adjustment is the paired change between this player's historical typical pregame circumstances and the upcoming game. The scenario is experimental and carries no probability.",
  };
}

/* ---------------------------------------------------------------- line provenance */

export type LineSourceKind = "quote" | "manual" | "none";

export type ResolvedLine = {
  value: number | null;
  kind: LineSourceKind;
  label: string;
  /** True only for a live, non-stale provider quote. A manually entered line is never a quote. */
  quote: boolean;
  stale: boolean;
  note: string;
};

/** A captured quote is display-usable for an hour; beyond that it is shown as last known, not current. */
export const QUOTE_MAX_AGE_MS = 60 * 60 * 1000;

export type QuoteInput = { line: number; capturedAt: string; kickoff: string };

/**
 * Resolves the line the projection is anchored to, keeping a manually entered line clearly distinct from
 * an actual quote and flagging an outdated quote. A manual line is never presented as a sportsbook price.
 */
export function resolveLine(args: { quote?: QuoteInput | null; manualLine?: number | null; now?: number } = {}): ResolvedLine {
  const now = args.now ?? Date.now();
  const manual = args.manualLine;
  if (manual !== undefined && manual !== null) {
    if (!Number.isFinite(manual)) throw new RangeError("A manual line must be a finite number");
    return {
      value: manual,
      kind: "manual",
      label: "Entered line — not a sportsbook quote",
      quote: false,
      stale: false,
      note: "This line was entered by hand. It is a hypothetical threshold, not a captured price, and no bookmaker price is attached to it.",
    };
  }

  const q = args.quote;
  if (q && Number.isFinite(q.line)) {
    const captured = Date.parse(q.capturedAt);
    const kickoff = Date.parse(q.kickoff);
    const tooOld = !Number.isFinite(captured) || !Number.isFinite(kickoff) || captured > now || now - captured > QUOTE_MAX_AGE_MS;
    const atOrAfterKickoff = Number.isFinite(kickoff) && Number.isFinite(captured) && (captured >= kickoff || now >= kickoff);
    const stale = tooOld || atOrAfterKickoff;
    return {
      value: q.line,
      kind: "quote",
      label: stale ? "Last known sportsbook line — stale" : "Sportsbook line",
      quote: true,
      stale,
      note: stale
        ? "This captured quote is past its freshness window or was taken at or after kickoff. It is shown as a last known value, not a current one."
        : "A captured sportsbook quote within its freshness window.",
    };
  }

  return {
    value: null,
    kind: "none",
    label: "No line",
    quote: false,
    stale: false,
    note: "No sportsbook line is available and no line has been entered, so nothing can be anchored. The independent model is shown instead.",
  };
}

/* ---------------------------------------------------------------- fallback and probabilities */

export type ProjectionSource = "anchored" | "independent";

export type FallbackProjection = { projection: number; source: ProjectionSource; note: string };

/**
 * Chooses what to show. A line is required to anchor, and the anchored value must exist; otherwise the
 * independent model remains the fallback, exactly as it does today. Nothing here activates the anchored
 * model: passing `anchored: null` is the current unapproved state and always yields the independent value.
 */
export function fallbackProjection(args: { line: ResolvedLine; anchored?: number | null; independent: number }): FallbackProjection {
  if (!Number.isFinite(args.independent)) throw new RangeError("The independent projection must be a finite number");
  const anchored = args.anchored;
  if (args.line.value === null || anchored === null || anchored === undefined || !Number.isFinite(anchored)) {
    return {
      projection: args.independent,
      source: "independent",
      note: args.line.value === null
        ? "No line is available, so the independent model's projection is shown."
        : "The anchored model is not approved or not available, so the independent model's projection is shown.",
    };
  }
  return { projection: anchored, source: "anchored", note: "Anchored to the line, with fitted adjustments and no probability." };
}

/**
 * The anchored and custom paths attach no probability. Only the frozen independent model carries
 * calibrated probabilities, and only for its own default projection against a valid line.
 */
export const ANCHORED_PROBABILITIES_NOTE =
  "No calibrated probability is attached to an anchored or custom projection. Only the frozen independent model carries calibrated probabilities, and only for its own default projection.";

export function anchoredProbabilities(): null {
  return null;
}
