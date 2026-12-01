import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { readActive, snapshotDir } from "./activation";
import { csvCell, csvRow, isoDay, numCell } from "./csv";
import { PredictionServiceError, requestProjection } from "./client";
import { kickoffUtc } from "./kickoff";
import { predictionConfig } from "./config";
import { PROPS, PROP_KEYS } from "./catalog";
import { pendingGamesMessage } from "./pending-games";

/**
 * Phase 2 tests.
 *
 * The first group is pure and always runs. The rest drive the real Python engine over real HTTP,
 * because that boundary is exactly where an integration can silently produce wrong numbers. They are
 * skipped with an explicit reason when the Python environment or an active snapshot is missing,
 * rather than passing vacuously.
 */

/* ---------------------------------------------------------------- pure unit */

describe("kickoffUtc", () => {
  it("converts US/Eastern wall clock to UTC across the DST boundary", () => {
    assert.equal(kickoffUtc("2026-11-29", "13:00").toISOString(), "2026-11-29T18:00:00.000Z");
    assert.equal(kickoffUtc("2026-11-29", "20:20").toISOString(), "2026-11-30T01:20:00.000Z");
    assert.equal(kickoffUtc("2026-09-13", "13:00").toISOString(), "2026-09-13T17:00:00.000Z");
    assert.equal(kickoffUtc("2020-09-10", "20:20").toISOString(), "2020-09-11T00:20:00.000Z");
  });

  it("treats a missing kickoff time as midnight Eastern rather than failing", () => {
    assert.equal(kickoffUtc("2026-11-29", null).toISOString(), "2026-11-29T05:00:00.000Z");
  });
});

describe("snapshot serialisation", () => {
  it("escapes CSV cells the way the engine's parser expects", () => {
    assert.equal(csvCell(null), "");
    assert.equal(csvCell(undefined), "");
    assert.equal(csvCell(true), "1");
    assert.equal(csvCell(false), "0");
    assert.equal(csvCell(0), "0");
    assert.equal(csvCell("a,b"), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvRow(["a", null, 1.5]), "a,,1.5\n");
  });

  it("leaves missing numbers blank instead of inventing zero", () => {
    assert.equal(numCell(null), null);
    assert.equal(numCell(""), null);
    assert.equal(numCell("abc"), null);
    assert.equal(numCell(0), 0);
    assert.equal(numCell("53.5"), 53.5);
  });

  it("writes gameday as an ISO timestamp", () => {
    assert.equal(isoDay("2020-09-10"), "2020-09-10T00:00:00.000Z");
  });
});

describe("prop catalogue", () => {
  it("declares exactly the six modelled props", () => {
    assert.deepEqual([...PROP_KEYS].sort(), ["attempts", "carries", "passing_yards", "receiving_yards", "receptions", "rushing_yards"]);
  });

  it("matches the engine's position mapping", () => {
    assert.deepEqual([...PROPS.passing_yards], ["QB"]);
    assert.deepEqual([...PROPS.receiving_yards], ["RB", "WR", "TE", "FB"]);
    assert.equal((PROPS.receiving_yards as readonly string[]).includes("QB"), false);
  });
});

describe("pending matchup statistics", () => {
  it("counts a shared unresolved game once and names both missing team rows", () => {
    const message = pendingGamesMessage("2026_13_CIN_CLE", [
      { gameId: "2026_12_LV_CLE", team: "LV", kickoff: "2026-11-30T01:20:00.000Z" },
      { gameId: "2026_12_LV_CLE", team: "CLE", kickoff: "2026-11-30T01:20:00.000Z" },
      { gameId: "2026_12_LV_CLE", team: "CLE", kickoff: "2026-11-30T01:20:00.000Z" },
    ]);
    assert.match(message, /1 earlier game/);
    assert.match(message, /missing CLE\/LV team statistics/);
    assert.match(message, /live projections are not supported/);
    assert.match(message, /not a player position or identifier error/);
  });

  it("retains independent missing games rather than relaxing the next-game guard", () => {
    const message = pendingGamesMessage("2026_13_SF_NYG", [
      { gameId: "2026_12_SEA_SF", team: "SF", kickoff: "2026-11-29T21:25:00.000Z" },
      { gameId: "2026_12_NYG_IND", team: "NYG", kickoff: "2026-11-29T18:00:00.000Z" },
    ]);
    assert.match(message, /2 earlier game/);
    assert.match(message, /2026_12_SEA_SF/);
    assert.match(message, /2026_12_NYG_IND/);
    assert.match(message, /must be synchronized before projecting/);
  });
});

/* ------------------------------------------------------------ engine + HTTP */

/** Read synchronously so these describe blocks can decide whether to skip at definition time. */
function activeSnapshotDir(): string | null {
  try {
    const pointer = JSON.parse(readFileSync(path.join(predictionConfig.snapshotRoot, "active.json"), "utf8")) as { snapshotId: string };
    const dir = snapshotDir(predictionConfig.snapshotRoot, pointer.snapshotId);
    return existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}

const activeDir = activeSnapshotDir();
const engineAvailable = existsSync(predictionConfig.python) && existsSync(predictionConfig.entry) && !!activeDir;
const unavailableReason = !existsSync(predictionConfig.python)
  ? `Python environment missing at ${predictionConfig.python}`
  : !existsSync(predictionConfig.entry)
    ? `Engine missing at ${predictionConfig.entry}`
    : "No active prediction snapshot";

/** A player with an upcoming game, so the tests need no fixture of their own. */
const TARGET = { playerId: "00-0034855", gameId: "2026_12_CAR_TB", team: "TB", position: "QB" };
const TARGET_KICKOFF = Date.parse("2026-12-01T01:15:00.000Z");
const EXTREME = { rushing_yards: 9999, carries: 99, receiving_yards: 9999, receptions: 99, targets: 99, passing_yards: 9999, attempts: 99, completions: 99 };

const port = predictionConfig.port + 1;
const engineCfg = { ...predictionConfig, port };
let child: ChildProcess | null = null;

async function startEngine(dir: string): Promise<void> {
  const proc = spawn(predictionConfig.python, [predictionConfig.entry], {
    cwd: path.dirname(predictionConfig.entry),
    env: { ...process.env, PROPLENS_DATA_DIR: dir, PROPLENS_PREDICTION_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child = proc;
  let diagnostics = "", startupError = "";
  const capture = (chunk: unknown) => { diagnostics = (diagnostics + String(chunk)).slice(-8192); };
  proc.stdout?.on("data",capture);
  proc.stderr?.on("data",capture);
  proc.on("error",error=>{startupError=error.message;});
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (startupError || proc.exitCode !== null || proc.signalCode !== null) throw new Error(`Test engine failed: ${startupError || `code=${proc.exitCode}, signal=${proc.signalCode}`}\n${diagnostics}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3_000) });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`Test engine did not become ready at port ${port}\n${diagnostics}`);
}

async function stopEngine(): Promise<void> {
  const proc = child;
  child = null;
  if (!proc) return;
  await new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
    proc.kill("SIGKILL");
    setTimeout(resolve, 5_000).unref?.();
  });
}

/** Copies a snapshot, swapping in a data file that carries extra target-game statistics. */
async function patchedSnapshot(source: string, extraRow: Record<string, unknown>): Promise<string> {
  const dir = path.join(predictionConfig.snapshotRoot, `leak-test-${process.pid}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const name of await readdir(source)) {
    if (name === "proplens-model-data.jsonl.gz" || name === "manifest.json") continue;
    symlinkSync(path.join(source, name), path.join(dir, name));
  }
  const raw = gunzipSync(readFileSync(path.join(source, "proplens-model-data.jsonl.gz"))).toString("utf8");
  await writeFile(path.join(dir, "proplens-model-data.jsonl.gz"), gzipSync(Buffer.from(raw + JSON.stringify(extraRow) + "\n", "utf8")));
  return dir;
}

const PROBE = { player_id: TARGET.playerId, game_id: TARGET.gameId, team: TARGET.team, position: TARGET.position, prop: "passing_yards" as const, line: 250.5 };
const targetSkipReason = Date.now() >= TARGET_KICKOFF
  ? "The fixed projection test fixture has already kicked off; update it to an eligible upcoming fixture."
  : null;

describe("engine over real HTTP", { skip: engineAvailable ? false : unavailableReason }, () => {
  before(async () => { await startEngine(activeDir as string); });
  after(async () => { await stopEngine(); });

  it("reports the snapshot it loaded", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    const body = (await res.json()) as { status: string; snapshot_at: string };
    assert.equal(body.status, "ready");
    assert.ok(!Number.isNaN(Date.parse(body.snapshot_at)));
  });

  it("returns a projection whose parts reconcile exactly", async (t) => {
    if (targetSkipReason) { t.skip(targetSkipReason); return; }
    const p = await requestProjection(PROBE, engineCfg);
    assert.equal(p.model_version, "holdout-v1");
    const parts = Object.values(p.factor_contributions).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(p.neutral_baseline + parts + p.default_floor_adjustment - p.default_projection) < 1e-9);
    assert.ok(p.default_probabilities);
    assert.ok(Math.abs(p.default_probabilities.over + p.default_probabilities.under + p.default_probabilities.push - 1) < 1e-9);
    assert.equal(p.custom_probabilities, null);
    assert.ok(p.default_interval80[0] < p.default_projection && p.default_projection < p.default_interval80[1]);
  });

  it("removes exactly a disabled factor's contribution and stays uncalibrated", async (t) => {
    if (targetSkipReason) { t.skip(targetSkipReason); return; }
    const full = await requestProjection(PROBE, engineCfg);
    const without = await requestProjection({ ...PROBE, disabled: ["workload"] }, engineCfg);
    assert.equal(without.default_projection, full.default_projection);
    assert.equal(without.custom_probabilities, null);
    const expected = full.neutral_baseline
      + Object.entries(full.factor_contributions).filter(([k]) => k !== "workload").reduce((a, [, v]) => a + v, 0)
      + without.custom_floor_adjustment;
    assert.ok(Math.abs(without.custom_projection - expected) < 1e-9);
  });

  it("rejects requests the model was not validated for", async () => {
    await assert.rejects(
      () => requestProjection({ ...PROBE, prop: "receptions" }, engineCfg),
      (err: unknown) => err instanceof PredictionServiceError && err.kind === "rejected",
    );
    await assert.rejects(
      () => requestProjection({ ...PROBE, player_id: "00-0000000" }, engineCfg),
      (err: unknown) => err instanceof PredictionServiceError && err.kind === "rejected",
    );
  });

  it("refuses to project a game that has already kicked off", async () => {
    await assert.rejects(
      () => requestProjection({ player_id: TARGET.playerId, game_id: "2026_12_NO_CIN", team: "CIN", position: "QB", prop: "passing_yards" }, engineCfg),
      (err: unknown) => err instanceof PredictionServiceError && err.kind === "rejected",
    );
  });
});

/**
 * Leakage guard. The engine must ignore statistics from the game being projected. We prove it by
 * loading the same snapshot twice -- the second time with fabricated target-game statistics added for
 * the player -- and requiring an identical projection.
 */
describe("target-game statistics cannot leak into a projection", { skip: engineAvailable ? false : unavailableReason }, () => {
  let clean: number | null = null;
  let patchedDir: string | null = null;
  let skipReason: string | null = null;

  before(async () => {
    if (targetSkipReason) { skipReason = targetSkipReason; return; }
    await startEngine(activeDir as string);
    clean = (await requestProjection(PROBE, engineCfg)).default_projection;
    await stopEngine();

    patchedDir = await patchedSnapshot(activeDir as string, {
      type: "row",
      table: "nfl_player_game_stats",
      row: { game_id: TARGET.gameId, player_id: TARGET.playerId, season: 2026, week: 12, season_type: "REG", team: TARGET.team, opponent: "LV", position: TARGET.position, stats: EXTREME },
    });
    await startEngine(patchedDir);
  });

  after(async () => {
    await stopEngine();
    if (patchedDir) await rm(patchedDir, { recursive: true, force: true });
  });

  it("produces the same projection with the target game's statistics present", async (t) => {
    if (skipReason) { t.skip(skipReason); return; }
    assert.ok(clean !== null);
    const p = await requestProjection(PROBE, engineCfg);
    assert.equal(p.default_projection, clean);
  });
});
