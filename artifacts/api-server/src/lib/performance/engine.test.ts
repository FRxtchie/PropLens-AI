import { test } from "node:test";
import assert from "node:assert/strict";
import { createReadStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import { adjustGame, summarizePaired, families, type LedgerRow } from "./engine";

const demo: LedgerRow = {
  gameId: "example",
  playerId: "example",
  official: { rushing_yards: 35, carries: 4 },
  valid: { rushing_yards: true, carries: true },
  plays: [
    { family: "rush", playId: 1, quarter: 1, yards: 10, count: 1 },
    { family: "rush", playId: 2, quarter: 4, yards: 5, count: 1 },
    { family: "rush", playId: 3, quarter: 5, yards: 23, count: 1 },
    { family: "rush", playId: 4, quarter: 5, yards: -3, count: 1 },
  ],
};

test("overtime first, then longest regulation gain; negative overtime gains included; no overlap", () => {
  const x = adjustGame(demo, "rushing_yards", { removeLongest: 1, excludeOvertime: true });
  assert.equal(x.adjusted, 5);
  assert.deepEqual(x.excluded.map((p) => p.playId), [3, 4, 1]);
  assert.equal(adjustGame(demo, "carries", { removeLongest: 1, excludeOvertime: true }).adjusted, 1);
  assert.equal(demo.official.rushing_yards, 35);
});

test("mismatch blocked, official total preserved, pushes distinct", () => {
  assert.equal(adjustGame({ ...demo, valid: { rushing_yards: false } }, "rushing_yards", { removeLongest: 1 }).adjusted, null);
  assert.equal(adjustGame({ ...demo, valid: {} }, "rushing_yards").adjusted, 35);
  const s = summarizePaired([adjustGame(demo, "rushing_yards"), adjustGame(demo, "rushing_yards", { removeLongest: 1 })], 35);
  assert.equal(s.adjusted.push, 1);
  assert.equal(s.adjusted.under, 1);
  assert.equal(s.adjusted.overRate, 0);
  assert.throws(() => adjustGame(demo, "carries", { removeLongest: -1 }));
});

test("exhaustive historical ledger checks", async () => {
  const candidates = [
    resolve("testdata/player_game_play_ledger.jsonl.gz"),
    resolve("../../PropLens_Replit_Handoff_V1 (1)/proplens-handoff/performance/player_game_play_ledger.jsonl.gz"),
  ];
  const gz = candidates.find((p) => existsSync(p));
  if (!gz) throw new Error("ledger fixture not found; expected testdata/player_game_play_ledger.jsonl.gz");
  let cases = 0;
  let blocked = 0;
  let gibbs = false;
  const stream = createInterface({ input: createReadStream(gz).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of stream) {
    const r = JSON.parse(line) as LedgerRow;
    for (const stat of Object.keys(families)) {
      const [f, field, ys] = families[stat as keyof typeof families];
      if (!r.plays.some((p) => p.family === f) && !r.official[stat]) continue;
      for (const opts of [{ removeLongest: 1 }, { removeLongest: 2 }, { excludeOvertime: true }, { removeLongest: 2, excludeOvertime: true }]) {
        const a = adjustGame(r, stat, opts);
        if (!r.valid[stat] || (opts.removeLongest && !r.valid[ys])) {
          assert.equal(a.adjusted, null);
          blocked++;
          continue;
        }
        const ids = new Set(a.excluded.map((p) => p.playId));
        assert.equal(ids.size, a.excluded.length);
        const retained = r.plays.filter((p) => p.family === f && !ids.has(p.playId));
        assert.equal(a.adjusted, retained.reduce((s, p) => s + p[field], 0));
        if (opts.excludeOvertime) assert.ok(retained.every((p) => p.quarter <= 4));
        assert.equal(a.original, r.official[stat]);
        cases++;
      }
    }
    if (r.gameId === "2024_12_DET_IND" && r.playerId === "00-0039139") {
      assert.equal(adjustGame(r, "rushing_yards", { removeLongest: 1 }).adjusted, 73);
      assert.equal(adjustGame(r, "rushing_yards", { removeLongest: 2 }).adjusted, 57);
      gibbs = true;
    }
  }
  assert.ok(gibbs);
  assert.equal(cases, 374084);
  assert.equal(blocked, 184);
  console.log(JSON.stringify({ verifiedAdjustmentCases: cases, blockedUnsafeCases: blocked }));
});
