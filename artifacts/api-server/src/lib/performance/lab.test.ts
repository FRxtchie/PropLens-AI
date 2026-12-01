import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLab } from "./lab";
import type { LedgerPlay } from "./engine";
import type { LabLedgerRow } from "./ledger";

const plays = (list: [number, number, number, number][]): LedgerPlay[] => list.map(([playId, quarter, yards, count]) => ({ family: "rush" as const, playId, quarter, yards, count }));

const ledgerRows: LabLedgerRow[] = [
  {
    gameId: "G1", playerId: "P", season: 2024, week: 1, seasonType: "REG", playCount: 4,
    official: { rushing_yards: 90, carries: 21 }, valid: { rushing_yards: true, carries: true },
    plays: plays([[1, 1, 30, 2], [2, 2, 25, 3], [3, 4, 20, 8], [4, 5, 15, 8]]),
    allStatsValid: true, officialMatchesBox: true, reconciliationStatus: "matched", importedAt: "2024-09-10T00:00:00Z",
  },
  {
    gameId: "G2", playerId: "P", season: 2024, week: 2, seasonType: "REG", playCount: 2,
    official: { rushing_yards: 60, carries: 15 }, valid: { rushing_yards: true, carries: true },
    plays: plays([[1, 1, 40, 4], [2, 3, 20, 11]]),
    allStatsValid: true, officialMatchesBox: true, reconciliationStatus: "matched", importedAt: "2024-09-17T00:00:00Z",
  },
  {
    gameId: "G4", playerId: "P", season: 2024, week: 4, seasonType: "REG", playCount: 1,
    official: { rushing_yards: 44, carries: 10 }, valid: { rushing_yards: false, carries: true },
    plays: plays([[1, 1, 44, 10]]),
    allStatsValid: false, officialMatchesBox: false, reconciliationStatus: "matched", importedAt: "2024-10-01T00:00:00Z",
  },
];

const games = [
  { gameId: "G1", week: 1, seasonType: "REG", date: "2024-09-08", opponent: "AAA", home: true, result: "W", boxValue: 90 },
  { gameId: "G2", week: 2, seasonType: "REG", date: "2024-09-15", opponent: "BBB", home: false, result: "L", boxValue: 60 },
  { gameId: "G3", week: 3, seasonType: "REG", date: "2024-09-22", opponent: "CCC", home: true, result: "W", boxValue: 50 },
  { gameId: "G4", week: 4, seasonType: "REG", date: "2024-09-29", opponent: "DDD", home: true, result: "W", boxValue: 44 },
];
const ledger = new Map(ledgerRows.map((r) => [r.gameId, r]));

test("adjusted values remove longest after overtime and the original is preserved", () => {
  const res = buildLab({ games, ledger, stat: "rushing_yards", line: 55, removeLongest: 1, excludeOvertime: false });
  const g1 = res.games.find((g) => g.gameId === "G1")!;
  assert.equal(g1.official, 90);
  assert.equal(g1.adjusted, 60);
  assert.equal(g1.excluded.length, 1);
  assert.equal(g1.excluded[0]!.playId, 1);
  assert.equal(g1.excludedYards, 30);
  assert.equal(g1.boxMatchesLedger, true);
  const g2 = res.games.find((g) => g.gameId === "G2")!;
  assert.equal(g2.adjusted, 20);
  assert.equal(ledgerRows[0]!.official.rushing_yards, 90);
});

test("missing ledger and unreconciled statistics are unavailable not zero", () => {
  const res = buildLab({ games, ledger, stat: "rushing_yards", line: 55, removeLongest: 1, excludeOvertime: false });
  const g3 = res.games.find((g) => g.gameId === "G3")!;
  assert.equal(g3.hasLedger, false);
  assert.equal(g3.adjusted, null);
  assert.ok(g3.reason && g3.reason.length > 0);
  const g4 = res.games.find((g) => g.gameId === "G4")!;
  assert.equal(g4.adjusted, null);
  assert.equal(g4.reason, "Play ledger does not reconcile to official totals");
});

test("paired summary counts pushes separately over the same games", () => {
  const res = buildLab({ games, ledger, stat: "rushing_yards", line: 55, removeLongest: 1, excludeOvertime: false });
  assert.equal(res.paired.original.sampleSize, 2);
  assert.equal(res.paired.original.over, 2);
  assert.equal(res.paired.adjusted.over, 1);
  assert.equal(res.paired.adjusted.under, 1);
  assert.equal(res.paired.adjusted.push, 0);
  assert.equal(res.paired.excludedGames.length, 2);
});

test("all six statistics are summarised and coverage is disclosed", () => {
  const res = buildLab({ games, ledger, stat: "rushing_yards", line: 55, removeLongest: 2, excludeOvertime: true });
  assert.equal(res.allStats.length, 6);
  assert.deepEqual(res.allStats.map((s) => s.stat).sort(), ["attempts", "carries", "passing_yards", "receiving_yards", "receptions", "rushing_yards"]);
  assert.equal(res.coverage.games, 4);
  assert.equal(res.coverage.withLedger, 3);
  assert.equal(res.coverage.missingLedger, 1);
  assert.equal(res.coverage.flaggedStatCases, 1);
  assert.throws(() => buildLab({ games, ledger, stat: "sacks", line: 1, removeLongest: 1, excludeOvertime: false }));
});

test("historical thresholds are row-specific and missing lines never use the manual line",()=>{
  const historicalLines=new Map([["G1",{line:70,retrievedAt:"2026-11-29T00:00:00Z"}],["G2",{line:20,retrievedAt:null}]]);
  const r=buildLab({games,ledger,stat:"rushing_yards",line:999,removeLongest:1,excludeOvertime:false,thresholdMode:"historical",historicalLines});
  assert.equal(r.paired.original.sampleSize,2);
  assert.equal(r.paired.original.over,2);
  assert.equal(r.paired.adjusted.under,1);
  assert.equal(r.paired.adjusted.push,1);
  assert.equal(r.historicalLineGames,2);
  assert.equal(r.missingLineGames,2);
  assert.equal(r.games[0]!.threshold,70);
  assert.equal(r.games[2]!.threshold,null);
  assert.equal(r.allStats.length,0);
  const missing=buildLab({games,ledger,stat:"rushing_yards",line:0,removeLongest:0,excludeOvertime:false,thresholdMode:"historical"});
  assert.equal(missing.paired.original.sampleSize,0);
  assert.equal(missing.paired.original.average,null);
});

test("a corrected box score blocks stale imported validity and never overwrites official data",()=>{
  const changed=[{...games[0]!,boxValue:95}];
  const r=buildLab({games:changed,ledger,stat:"rushing_yards",line:55,removeLongest:1,excludeOvertime:false});
  assert.equal(r.games[0]!.official,95);
  assert.equal(r.games[0]!.adjusted,null);
  assert.equal(r.games[0]!.boxMatchesLedger,false);
  assert.match(r.games[0]!.reason!,/Current box score/);
  assert.equal(r.paired.original.sampleSize,0);
  assert.equal(r.coverage.withLedger,1);
  assert.equal(ledger.get("G1")!.official.rushing_yards,90);
  assert.equal(ledger.get("G1")!.valid.rushing_yards,true);
});

test("count exclusions also block when the current yards used to rank plays changed",()=>{
  const r=buildLab({games:[{...games[0]!,boxValue:21,boxStats:{carries:21,rushing_yards:95}}],ledger,stat:"carries",line:15,removeLongest:1,excludeOvertime:false});
  assert.equal(r.games[0]!.official,21);
  assert.equal(r.games[0]!.adjusted,null);
  assert.equal(r.coverage.unreconciled,1);
  assert.equal(ledger.get("G1")!.valid.rushing_yards,true);
});

test("all-six comparisons use only filtered games, and excluded yards do not become counts",()=>{
  const r=buildLab({games:games.slice(0,1),ledger,stat:"carries",line:15,removeLongest:1,excludeOvertime:false});
  assert.equal(r.coverage.withLedger,1);
  // Selected statistic's box score must be supplied in that statistic's units.
  const count=buildLab({games:[{...games[0]!,boxValue:21}],ledger,stat:"carries",line:15,removeLongest:1,excludeOvertime:false});
  assert.equal(count.games[0]!.excludedYards,30);
  assert.equal(count.allStats.find(s=>s.stat==="rushing_yards")!.paired.original.sampleSize,1);
});
