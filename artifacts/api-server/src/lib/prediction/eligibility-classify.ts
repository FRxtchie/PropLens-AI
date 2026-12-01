/**
 * Pure player-availability classification (Phase 8B, section 4) for a target game.
 *
 * No database import here on purpose, so the rules can be unit tested directly, mirroring the
 * Performance Lab builder pattern (pure builder + thin DB reader).
 *
 * The governing rule: a missing injury report is NOT evidence that a player is healthy. Absence of
 * information produces an explicit "unknown" or "no_reported_designation" state, never "available".
 * Confirmed availability can only come from an authoritative source that states it, which the connected
 * sources do not provide, so it is never inferred.
 */

export type RosterMembership = "active" | "inactive" | "not_listed" | "unknown";
export type InjuryDesignation = "out" | "doubtful" | "questionable" | "no_designation" | "unknown";
export type AvailabilityState = "unavailable" | "uncertain" | "no_reported_designation" | "not_on_roster" | "unknown";

export type EligibilityInput = {
  season: number;
  week: number | null;
  /** Latest recorded team on the player record; a proxy, not a live roster statement. */
  playerLatestTeam: string | null;
  playerStatus: string | null;
  /** Most recent weekly roster row at or before the target week, or null when none applies. */
  roster: { team: string | null; week: number; status: string | null } | null;
  /** False when the roster table was not consulted (e.g. a test fixture with no roster data). */
  rosterChecked: boolean;
  /** Injury report meeting the target game, or null when none applies. */
  injury: { reportStatus: string | null; practiceStatus: string | null; dateModified: Date | null } | null;
  injuryChecked: boolean;
};

export type EligibilityResult = {
  availability: AvailabilityState;
  rosterMembership: RosterMembership;
  injuryDesignation: InjuryDesignation;
  latestRecordedTeam: string | null;
  rosterTeam: string | null;
  /** Publication timestamp of the injury report used, ISO, or null when none was used. */
  injuryPublishedAt: string | null;
  /** True only when confirmed availability is claimed. Always false with the current sources. */
  confirmedAvailable: false;
  /** True when the model must refuse a projection for this player at this game. */
  blockProjection: boolean;
  reasons: string[];
};

/** NFL roster statuses that mean a player is not on the active roster. */
const INACTIVE_ROSTER = new Set(["INA", "RES", "DEV", "PUP", "SUS", "EXE", "CUT", "TRD", "RET", "NFI", "RFA", "UFA"]);
const normalize = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();

/** Roster membership as the source states it; unrecognised statuses are never guessed. */
export function classifyRoster(status: string | null): RosterMembership {
  const s = normalize(status);
  if (!s) return "unknown";
  if (s === "ACT") return "active";
  if (INACTIVE_ROSTER.has(s)) return "inactive";
  return "unknown";
}

/** Injury designation from the report status word. Absence is "no_designation", never "healthy". */
export function classifyInjury(reportStatus: string | null): InjuryDesignation {
  const s = normalize(reportStatus);
  if (!s) return "no_designation";
  if (s.startsWith("OUT")) return "out";
  if (s.startsWith("DOUBT")) return "doubtful";
  if (s.startsWith("QUEST")) return "questionable";
  if (s.startsWith("PROBAB")) return "no_designation"; // "Probable" was removed as a designation
  return "no_designation";
}

export function classifyEligibility(input: EligibilityInput): EligibilityResult {
  const rosterMembership = !input.rosterChecked
    ? "unknown"
    : input.roster
      ? classifyRoster(input.roster.status)
      : "not_listed";
  const injuryDesignation = !input.injuryChecked
    ? "unknown"
    : input.injury
      ? classifyInjury(input.injury.reportStatus)
      : "no_designation";

  const reasons: string[] = [];
  let availability: AvailabilityState;

  if (injuryDesignation === "out" || injuryDesignation === "doubtful") {
    availability = "unavailable";
    reasons.push(`The latest injury report lists this player as ${input.injury?.reportStatus ?? injuryDesignation}${input.injury?.dateModified ? ` (published ${input.injury.dateModified.toISOString()})` : ""}.`);
  } else if (rosterMembership === "inactive") {
    availability = "unavailable";
    reasons.push(`The most recent weekly roster lists a non-active status (${input.roster?.status}).`);
  } else if (injuryDesignation === "questionable") {
    availability = "uncertain";
    reasons.push("The latest injury report lists this player as Questionable; availability is uncertain.");
  } else if (rosterMembership === "active") {
    availability = "no_reported_designation";
    reasons.push("On the active roster with no injury designation. Health is not confirmed by the connected sources.");
  } else if (rosterMembership === "not_listed") {
    availability = "not_on_roster";
    reasons.push("No weekly roster row names this player for the target week; current membership cannot be confirmed.");
  } else {
    availability = "unknown";
    reasons.push("Availability cannot be established from the connected sources.");
  }

  if (input.playerLatestTeam && input.roster?.team && input.playerLatestTeam !== input.roster.team) {
    reasons.push(`Latest recorded team (${input.playerLatestTeam}) differs from the weekly roster team (${input.roster.team}); the roster is treated as more current.`);
  }

  return {
    availability,
    rosterMembership,
    injuryDesignation,
    latestRecordedTeam: input.playerLatestTeam,
    rosterTeam: input.roster?.team ?? null,
    injuryPublishedAt: input.injury?.dateModified ? input.injury.dateModified.toISOString() : null,
    confirmedAvailable: false,
    blockProjection: availability === "unavailable",
    reasons,
  };
}

/** One-line disclosure for the API contract, or null when there is nothing to add. */
export function eligibilityWarning(result: EligibilityResult): string | null {
  switch (result.availability) {
    case "unavailable":
      return `Eligibility: ${result.reasons[0] ?? "the player is reported unavailable."}`;
    case "uncertain":
      return "Eligibility: the player is Questionable on the latest injury report, so availability is uncertain.";
    case "not_on_roster":
      return "Eligibility: current roster membership cannot be confirmed; the projection still assumes the latest recorded team.";
    case "unknown":
      return "Eligibility: current availability cannot be established from the connected sources and is not assumed.";
    default:
      return null;
  }
}
