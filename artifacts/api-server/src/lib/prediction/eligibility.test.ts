import test from "node:test";
import assert from "node:assert/strict";
import { classifyEligibility, classifyInjury, classifyRoster, eligibilityWarning, type EligibilityInput } from "./eligibility-classify";

const base: EligibilityInput = {
  season: 2026, week: 5, playerLatestTeam: "KC", playerStatus: "ACT",
  roster: { team: "KC", week: 5, status: "ACT" }, rosterChecked: true,
  injury: null, injuryChecked: true,
};

const withRow = (patch: Partial<EligibilityInput>): EligibilityInput => ({ ...base, ...patch });

test("a missing injury report is never treated as healthy", () => {
  const r = classifyEligibility(withRow({ injury: null }));
  assert.equal(r.availability, "no_reported_designation");
  assert.equal(r.confirmedAvailable, false);
  assert.equal(r.blockProjection, false);
  assert.equal(r.injuryDesignation, "no_designation");
});

test("Out and Doubtful block a projection", () => {
  for (const status of ["Out", "DOUBTFUL", "out"]) {
    const r = classifyEligibility(withRow({ injury: { reportStatus: status, practiceStatus: null, dateModified: new Date("2026-10-09T18:00:00Z") } }));
    assert.equal(r.availability, "unavailable", status);
    assert.equal(r.blockProjection, true, status);
    assert.equal(r.injuryPublishedAt, "2026-10-09T18:00:00.000Z");
  }
});

test("Questionable is uncertain but does not block", () => {
  const r = classifyEligibility(withRow({ injury: { reportStatus: "Questionable", practiceStatus: "Limited", dateModified: null } }));
  assert.equal(r.availability, "uncertain");
  assert.equal(r.blockProjection, false);
  assert.match(eligibilityWarning(r) ?? "", /Questionable/);
});

test("an inactive roster status blocks even without an injury report", () => {
  const r = classifyEligibility(withRow({ roster: { team: "KC", week: 5, status: "RES" } }));
  assert.equal(r.rosterMembership, "inactive");
  assert.equal(r.availability, "unavailable");
  assert.equal(r.blockProjection, true);
});

test("an empty dataset is unknown, not a healthy unrostered league", () => {
  const r = classifyEligibility(withRow({ rosterChecked: false, injuryChecked: false, roster: null }));
  assert.equal(r.availability, "unknown");
  assert.equal(r.blockProjection, false);
  assert.match(eligibilityWarning(r) ?? "", /cannot be established/);
});

test("a consulted-but-absent roster row is not_on_roster, not unknown", () => {
  const r = classifyEligibility(withRow({ roster: null, rosterChecked: true }));
  assert.equal(r.rosterMembership, "not_listed");
  assert.equal(r.availability, "not_on_roster");
  assert.equal(r.blockProjection, false);
});

test("team disagreement is disclosed and the roster wins", () => {
  const r = classifyEligibility(withRow({ playerLatestTeam: "NYJ", roster: { team: "KC", week: 5, status: "ACT" } }));
  assert.equal(r.rosterTeam, "KC");
  assert.ok(r.reasons.some((x) => /differs from the weekly roster team/.test(x)));
});

test("unrecognised statuses are never guessed into a category", () => {
  assert.equal(classifyRoster("WAT"), "unknown");
  assert.equal(classifyRoster(null), "unknown");
  assert.equal(classifyInjury("Probable"), "no_designation");
  assert.equal(classifyInjury("Questionable"), "questionable");
  assert.equal(classifyInjury(null), "no_designation");
});
