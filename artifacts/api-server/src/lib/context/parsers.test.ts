import test from "node:test";
import assert from "node:assert/strict";
import {
  parseGameContext, parseInjuries, parseDepthChartsWeekly, parseDepthChartsSnapshot, parseRosterWeekly, parseSnapCounts,
  parseLedgerLine, recordKey,
} from "./parsers";
import type { CsvRecord } from "../nflverse/csv";

const rec = (o: Record<string, string>): CsvRecord => o;

test("game context: keeps the home-perspective spread sign and derives favourite + indoor flags", () => {
  const { rows } = parseGameContext([
    rec({ season: "1999", game_id: "old", week: "1", game_type: "REG", spread_line: "-4", roof: "dome", temp: "72" }),
    rec({ season: "2026", game_id: "a", week: "5", game_type: "REG", spread_line: "7.5", total_line: "44.5", roof: "outdoors", surface: "grass", temp: "55", wind: "12" }),
    rec({ season: "2026", game_id: "b", week: "5", game_type: "REG", spread_line: "-3", roof: "closed" }),
    rec({ season: "2026", game_id: "a", week: "5", game_type: "REG", spread_line: "7.5" }),
  ], "games.csv");
  assert.equal(rows.length, 2, "pre-2020 rows dropped and duplicate game_id rejected");
  const a = rows.find((r) => r.gameId === "a")!;
  assert.equal(a.spreadLine, 7.5);
  assert.equal(a.homeFavored, true, "positive spread_line means the home team is favoured");
  assert.equal(a.indoor, false);
  assert.equal(a.weatherApplicable, true);
  const b = rows.find((r) => r.gameId === "b")!;
  assert.equal(b.homeFavored, false);
  assert.equal(b.indoor, true, "closed roof is indoor");
  assert.equal(b.weatherApplicable, false);
  assert.equal(b.temp, null, "indoor games have no outdoor temperature");
});

test("injuries: report and practice status stay separate, missing stays missing, exact duplicates collapse", () => {
  const row = { season: "2026", season_type: "REG", game_type: "REG", team: "ARI", week: "1", gsis_id: "00-1", position: "WR", full_name: "A B", report_primary_injury: "Hamstring", report_status: "Questionable", practice_primary_injury: "", practice_status: "Limited Participation in Practice", date_modified: "2026-09-11T12:51:42Z" };
  const { rows, excluded } = parseInjuries([rec(row), rec(row), rec({ ...row, report_primary_injury: "", report_status: "" })], "injuries_2026.csv");
  assert.equal(rows.length, 2, "identical rows dedupe, a genuinely different row is kept");
  assert.equal(excluded["duplicate injury record"], 1);
  const kept = rows[0]!;
  assert.equal(kept.practiceStatus, "Limited Participation in Practice");
  assert.ok(kept.dateModified instanceof Date);
  assert.equal(rows[1]!.reportStatus, null, "an absent report is null, never 'healthy'");
});

test("depth charts: both supplied formats normalise into one shape", () => {
  const weekly = parseDepthChartsWeekly([rec({ season: "2020", club_code: "ATL", week: "1", game_type: "REG", depth_team: "2", formation: "Offense", gsis_id: "00-1", jersey_number: "36", position: "RB", elias_id: "HIL101853", depth_position: "HB", full_name: "Brian Hill" })], 2020, "depth_charts_2020.csv");
  assert.equal(weekly.rows.length, 1);
  const w = weekly.rows[0]!;
  assert.equal(w.sourceFormat, "weekly_csv");
  assert.equal(w.week, 1);
  assert.equal(w.snapshotAt, null);
  assert.equal(w.depthPosition, "HB");

  const snap = parseDepthChartsSnapshot([rec({ dt: "2026-11-28T09:35:17Z", team: "ARI", player_name: "Josh Sweat", espn_id: "3693166", gsis_id: "00-2", pos_grp_id: "16", pos_grp: "Base 4-3 D", pos_id: "11", pos_name: "Left Defensive End", pos_abb: "LDE", pos_slot: "1", pos_rank: "1" })], 2026, "depth_charts_2026.csv.gz");
  assert.equal(snap.rows.length, 1);
  const s = snap.rows[0]!;
  assert.equal(s.sourceFormat, "daily_snapshot");
  assert.equal(s.week, null, "the daily snapshot format has no week");
  assert.ok(s.snapshotAt instanceof Date);
  assert.equal(s.posAbbr, "LDE");
  assert.equal(s.posRank, 1);
  assert.equal(s.espnId, "3693166");
});

test("roster weekly: natural key is season/week/team/player and duplicates collapse", () => {
  const base = { gsis_id: "00-1", week: "1", team: "PHI", pfr_id: "BarkSa00", full_name: "Saquon Barkley", position: "RB", depth_chart_position: "RB", jersey_number: "26", status: "ACT", game_type: "REG" };
  const { rows, excluded } = parseRosterWeekly([rec(base), rec(base), rec({ ...base, week: "2" })], 2026, "roster_weekly_2026.parquet");
  assert.equal(rows.length, 2);
  assert.equal(excluded["duplicate roster key"], 1);
  assert.equal(rows[0]!.pfrId, "BarkSa00");
});

test("snap counts: PFR ids resolve only through the crosswalk; unknown ids stay unresolved", () => {
  const map = new Map([["TomlLa01", "00-0000001"]]);
  const { rows, warnings } = parseSnapCounts([
    rec({ game_id: "2020_01_ARI_SF", pfr_game_id: "202009130sfo", season: "2020", game_type: "REG", week: "1", player: "Laken Tomlinson", pfr_player_id: "TomlLa01", position: "G", team: "SF", opponent: "ARI", offense_snaps: "62", offense_pct: "1", defense_snaps: "0", defense_pct: "0", st_snaps: "4", st_pct: "0.14" }),
    rec({ game_id: "2020_01_ARI_SF", pfr_game_id: "202009130sfo", season: "2020", game_type: "REG", week: "1", player: "Unknown Guy", pfr_player_id: "UnknGu00", position: "G", team: "SF", opponent: "ARI", offense_snaps: "1", offense_pct: "0.02", defense_snaps: "0", defense_pct: "0", st_snaps: "0", st_pct: "0" }),
  ], "snap_counts_2020.csv", map);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.playerId, "00-0000001");
  assert.equal(rows[0]!.resolution, "resolved");
  assert.equal(rows[1]!.playerId, null, "an unmapped PFR id is never guessed from the name");
  assert.equal(rows[1]!.resolution, "unresolved");
  assert.equal(warnings.length, 1);
});

test("ledger: official values are preserved and any invalid stat blocks the row", () => {
  const good = parseLedgerLine(JSON.stringify({ gameId: "g1", playerId: "p1", official: { rushing_yards: 50, carries: 12 }, valid: { rushing_yards: true, carries: true }, plays: [{ playId: 1 }] }));
  assert.equal(good.playCount, 1);
  assert.equal(good.allStatsValid, true);
  const bad = parseLedgerLine(JSON.stringify({ gameId: "g1", playerId: "p2", official: { receiving_yards: 47 }, valid: { receiving_yards: false }, plays: [] }));
  assert.equal(bad.allStatsValid, false, "a flagged statistic must stay blocked");
  assert.throws(() => parseLedgerLine("not json"));
  assert.throws(() => parseLedgerLine(JSON.stringify({ gameId: "g1" })));
});

test("record keys are stable across runs, which makes re-imports idempotent", () => {
  assert.equal(recordKey([2026, "2026-11-28T09:35:17Z", "ARI", "00-1", "LDE", 1]), recordKey([2026, "2026-11-28T09:35:17Z", "ARI", "00-1", "LDE", 1]));
  assert.notEqual(recordKey(["a"]), recordKey(["b"]));
});
