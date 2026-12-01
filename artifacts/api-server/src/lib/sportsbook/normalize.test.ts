import test from "node:test";
import assert from "node:assert/strict";
import { GSIS_PATTERN, isoOrNull, normalizeGameOdds, normalizePropHistory, normalizePropLines } from "./normalize";

const gsis = "00-0036355";
const propRow = (over = {}) => ({ game_id: "2025_01_KC_LAC", player_name: "Justin Herbert", gsis_id: gsis, market: "player_pass_yds", bookmaker: "betmgm", line: 236.5, over_odds: -115, under_odds: -118, captured_at: "2025-09-05T21:55:39.000Z", scheduled_start: "2025-09-06T00:00:00.000Z", minutes_before_scheduled_start: 124.4, source: "archive", ...over });

test("prop lines map provider markets onto the app prop keys", () => {
  const r = normalizePropLines({ snapshot_type: "closing", props: [propRow(), propRow({ market: "player_reception_yds", gsis_id: "00-0038452" }), propRow({ market: "player_anytime_td" })] });
  assert.equal(r.rows.length, 2);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.rows.map((x) => x.prop), ["passing_yards", "receiving_yards"]);
  assert.equal(r.rows[0]!.snapshotType, "closing");
  assert.equal(r.rows[0]!.capturedAt, "2025-09-05T21:55:39.000Z");
});

test("a row without a GSIS id, a game id or a bookmaker is dropped rather than name-matched", () => {
  const r = normalizePropLines({ props: [propRow({ gsis_id: "Justin Herbert" }), propRow({ game_id: null }), propRow({ bookmaker: "" }), propRow()] });
  assert.equal(r.rows.length, 1);
  assert.equal(r.skipped, 3);
  assert.ok(r.reasons[0]!.includes("GSIS player id"));
});

test("the same book at two thresholds is kept as two rows, and missing values stay null", () => {
  const r = normalizePropLines({ props: [propRow({ line: 236.5 }), propRow({ line: 240.5 }), propRow({ over_odds: null, under_odds: null, minutes_before_scheduled_start: null })] });
  assert.equal(r.rows.length, 3);
  assert.deepEqual(r.rows.map((x) => x.line), [236.5, 240.5, 236.5]);
  assert.equal(r.rows[2]!.overOdds, null);
  assert.equal(r.rows[2]!.minutesBeforeStart, null);
});

test("opening snapshots are preserved as opening", () => {
  const r = normalizePropLines({ props: [propRow({ snapshot_type: "opening" })] });
  assert.equal(r.rows[0]!.snapshotType, "opening");
});

test("game odds normalise per book and keep the provider consensus separate", () => {
  const r = normalizeGameOdds({ game_id: "2025_01_KC_LAC", home_team: "LAC", away_team: "KC", kickoff: "2025-09-06T00:00:00.000Z", consensus_closing: { spread_line: -3, total_line: 47.5, home_moneyline: 145, away_moneyline: -175 }, books: [{ bookmaker: "betmgm", latest: { snapshot_type: "snapshot", spread_home: 3, total: 47.5, ml_home: 140, ml_away: -165, captured_at: "2025-09-05T21:54:48.000Z" } }, { bookmaker: "draftkings" }], bookmaker_count: 8 });
  assert.equal(r.books.length, 1);
  assert.equal(r.skipped, 1);
  assert.equal(r.books[0]!.bookmaker, "betmgm");
  assert.equal(r.books[0]!.totalLine, 47.5);
  assert.equal(r.consensus!.spreadLine, -3);
  assert.equal(r.consensus!.bookmakerCount, 8);
  assert.equal(r.consensus!.capturedAt, "2025-09-05T21:54:48.000Z");
});

test("a response with no game id yields no rows instead of inventing one", () => {
  const r = normalizeGameOdds({ books: [{ bookmaker: "betmgm", latest: {} }] });
  assert.equal(r.books.length, 0);
  assert.equal(r.consensus, null);
  assert.equal(r.reasons.length, 1);
});

test("prop history keeps pagination explicit and nulls an unusable date", () => {
  const r = normalizePropHistory({ player_id: gsis, market: "player_pass_yds", bookmaker: null, games: [{ game_id: "2023_01_DET_KC", game_date: "2023-09-07", line: 284.5, open_line: 281.5, over_odds: -110, under_odds: -110, books: 6, actual: 226, result: "under", margin: -58.5 }, { game_id: "2023_02_KC_JAX", game_date: "not a date", line: 290.5, actual: null }], truncated: true, next_from_date: "2023-10-12" });
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0]!.gameDate, "2023-09-07");
  assert.equal(r.rows[1]!.gameDate, null);
  assert.equal(r.rows[1]!.providerActual, null);
  assert.equal(r.truncated, true);
  assert.equal(r.nextFromDate, "2023-10-12");
});

test("a GSIS id must match the provider format and timestamps must parse", () => {
  assert.ok(GSIS_PATTERN.test("00-0036355"));
  assert.ok(!GSIS_PATTERN.test("00-36355"));
  assert.ok(!GSIS_PATTERN.test("0036355"));
  assert.equal(isoOrNull("2025-09-05T21:55:39.000Z"), "2025-09-05T21:55:39.000Z");
  assert.equal(isoOrNull("sometime yesterday"), null);
  assert.equal(isoOrNull(null), null);
});
