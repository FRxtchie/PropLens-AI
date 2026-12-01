import test from "node:test";
import assert from "node:assert/strict";
import { summarize, filterGames, analyze } from "./analysis";
import type { ResearchGame } from "./nfl/data";
import type { GameFacts } from "./nfl/context-facts";
import { researchSpread } from "./nfl/research-context-math";

const g = (id: string, date: string, v: number | null, over: Partial<ResearchGame> = {}): ResearchGame => ({
  id, date, season: 2026, seasonType: "REG", week: 1, opponent: "DAL", home: true, result: "W", restDays: 7, division: false, prevResult: null,
  stats: v === null ? {} : { rushing_yards: v }, ...over,
});
const player = { id: "p", name: "P", team: "PHI", position: "RB", headshot: null, birthDate: null, college: null, height: null, weight: null, jersey: null, status: null, rookieSeason: null };
const def = { key: "rushing_yards", label: "Rushing yards", agg: "sum" as const };

test("summarize counts pushes in the sample and the over-rate denominator", () => {
  const s = summarize([50, 60, 70, 60], 60);
  assert.equal(s.over, 1); assert.equal(s.under, 1); assert.equal(s.pushes, 2);
  assert.equal(s.sampleSize, 4); assert.equal(s.hitRate, 25); assert.equal(s.average, 60); assert.equal(s.median, 60);
});

test("summarize of an empty sample has no averages (not zero)", () => {
  const s = summarize([], 10);
  assert.equal(s.average, null); assert.equal(s.hitRate, null); assert.equal(s.sampleSize, 0);
});

test("lastN is applied after situational filters", () => {
  const games = [g("1", "2026-09-01", 10, { home: false }), g("2", "2026-09-08", 20), g("3", "2026-09-15", 30), g("4", "2026-09-22", 40, { home: false })];
  assert.deepEqual(filterGames(games, { venue: "home", lastN: 1 }).map((x) => x.id), ["3"]);
});

test("filters: opponent, season type, rest, division, previous result", () => {
  const games = [
    g("1", "2026-09-01", 10, { opponent: "NYG", division: true, prevResult: "L", restDays: 6 }),
    g("2", "2026-09-08", 20, { seasonType: "POST" }),
    g("3", "2026-09-15", 30, { prevResult: "W", restDays: 10 }),
  ];
  assert.deepEqual(filterGames(games, { opponent: "NYG" }).map((x) => x.id), ["1"]);
  assert.deepEqual(filterGames(games, { seasonType: "POST" }).map((x) => x.id), ["2"]);
  assert.deepEqual(filterGames(games, { minRest: 7 }).map((x) => x.id), ["2", "3"].filter((id) => id !== "2" || games[1]!.restDays! >= 7));
  assert.deepEqual(filterGames(games, { divisionOnly: true }).map((x) => x.id), ["1"]);
  assert.deepEqual(filterGames(games, { previousResult: "L" }).map((x) => x.id), ["1"]);
});

test("missing values are excluded and reported, never treated as zero", () => {
  const games = [g("1", "2026-09-01", 100), g("2", "2026-09-08", null), g("3", "2026-09-15", 0)];
  const a = analyze(player, def, games, { playerId: "p", stat: "rushing_yards", line: 50 }, "src");
  assert.equal(a.summary.sampleSize, 2);
  assert.equal(a.summary.average, 50);
  assert.equal(a.missingValueGames, 1);
  assert.ok(a.warnings.some((w) => /no reported value/.test(w)));
});

test("a real zero stays in the sample", () => {
  const a = analyze(player, def, [g("1", "2026-09-01", 0), g("2", "2026-09-08", 10)], { playerId: "p", stat: "rushing_yards", line: 5 }, "src");
  assert.equal(a.summary.sampleSize, 2); assert.equal(a.summary.lowest, 0);
});

test("research spreads use negative-favourite convention without changing source signs",()=>{
  assert.deepEqual(researchSpread(3.5,true),{teamSpread:-3.5,teamSpreadRole:"favorite"});
  assert.deepEqual(researchSpread(3.5,false),{teamSpread:3.5,teamSpreadRole:"underdog"});
  assert.equal(researchSpread(-7,true).teamSpread,7);
  assert.equal(researchSpread(null,false).teamSpreadRole,null);
  assert.equal(researchSpread(0,true).teamSpreadRole,"pickem");
});

test("whole-season summary respects a selected multi-season union",()=>{
  const games=[g("old","2023-09-01",999,{season:2023}),g("a","2024-09-01",10,{season:2024}),g("b","2025-09-01",30,{season:2025})];
  const a=analyze(player,def,games,{playerId:"p",stat:"rushing_yards",line:20,filters:{seasons:[2024,2025]}},"test");
  assert.equal(a.season.sampleSize,2);
  assert.equal(a.season.average,20);
  assert.equal(a.summary.sampleSize,2);
});

test("retired weather filters reject legacy settings explicitly",()=>{
  const games=[g("out","2026-09-01",10),g("in","2026-09-08",20),g("missing","2026-09-15",30)];
  const facts=new Map<string,GameFacts>([["out",{indoor:false} as GameFacts],["in",{indoor:true} as GameFacts]]);
  assert.throws(()=>analyze(player,def,games,{playerId:"p",stat:"rushing_yards",line:15,filters:{indoor:false}},"test",{facts}),/retired/);
});

test("combined context filters preserve source zeros and last N follows filtering",()=>{
  const games=[g("one","2026-09-01",10),g("two","2026-09-08",30),g("three","2026-09-15",0)];
  const fact={teamSpread:-3,teamSpreadRole:"favorite",indoor:false,temp:30,wind:0,snapOffensePct:0.5,oppDefenseTier:"top10",injuryStatus:"Questionable",depthPosition:"RB"} as GameFacts;
  const facts=new Map(games.map(row=>[row.id,{...fact}]));
  const filters={spreadRole:"favorite" as const,minTeamSpread:-4,maxTeamSpread:-2,minSnapPct:50,oppDefenseTier:"top10" as const,injuryStatus:"Questionable",depthPosition:"RB",lastN:2};
  assert.deepEqual(filterGames(games,filters,facts).map(row=>row.id),["two","three"]);
  assert.deepEqual(filterGames(games,{...filters,minTeamSpread:0},facts),[]);
});
