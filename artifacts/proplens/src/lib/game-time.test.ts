import test from "node:test";
import assert from "node:assert/strict";
import {scheduleKickoffIso,localKickoffLabel,sortGamesByKickoff} from "./game-time";

test("schedule times convert Eastern winter/summer to the correct instant and local zone",()=>{
  assert.equal(scheduleKickoffIso("2026-11-29","20:20"),"2026-11-30T01:20:00.000Z");
  assert.equal(scheduleKickoffIso("2026-09-13","13:00"),"2026-09-13T17:00:00.000Z");
  assert.equal(scheduleKickoffIso("2026-10-04","9:30"),"2026-10-04T13:30:00.000Z");
  assert.match(localKickoffLabel("2026-11-29","20:20","America/Edmonton"),/6:20/);
});
test("unknown/invalid kickoff values do not become invented midnight times",()=>{
  for(const [day,time] of [["2026-11-29",null],["2026-11-29","25:20"],["2026-02-31","13:00"]] as const) assert.equal(scheduleKickoffIso(day,time),null);
});
test("matchups remain in chronological kickoff order regardless of completion status",()=>{
  const games = [
    { id: "late", gameday: "2026-11-29", gametime: "20:20", completed: false },
    { id: "early-final", gameday: "2026-11-29", gametime: "13:00", completed: true },
    { id: "middle", gameday: "2026-11-29", gametime: "16:25", completed: false },
  ];
  assert.deepEqual(sortGamesByKickoff(games).map((game) => game.id), ["early-final", "middle", "late"]);
});
test("unknown kickoff values retain their source order after dated games",()=>{
  const games = [
    { id: "unknown-first", gameday: "2026-11-29", gametime: null },
    { id: "dated", gameday: "2026-11-29", gametime: "13:00" },
    { id: "unknown-second", gameday: "bad-date", gametime: "13:00" },
  ];
  assert.deepEqual(sortGamesByKickoff(games).map((game) => game.id), ["dated", "unknown-first", "unknown-second"]);
});
