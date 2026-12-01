import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { db, nflGamesTable, nflPlayerGameStatsTable, nflPlayersTable, nflRostersTable, nflTeamGameStatsTable } from "@workspace/db";
import { kickoffUtc } from "./kickoff";
import { PROP_KEYS, PROP_LABELS, PROPS, POSITIONS, USAGE_COLUMN, USAGE_THRESHOLD, COUNT_PROPS, FACTOR_LABELS, OPERATIONAL_WARNINGS, type Prop } from "./catalog";
import { predictionConfig, type PredictionConfig } from "./config";
import { PredictionServiceError, requestProjection, requestRelativeProjection, type ServiceProjection, type RelativeServiceProjection } from "./client";
import { ANCHORED_FACTOR_KEYS, anchoredProjection, resolveLine } from "./anchored";
import { readPropLines } from "../sportsbook/writers";
import { marketForProp } from "../sportsbook/research-math";
import { readActive, snapshotDir, type SnapshotManifest } from "./snapshot";
import { STALE_AFTER_HOURS, ensurePredictionEngine, predictionStatus, type PredictionStatus } from "./supervisor";
import { LOADING_REASON } from "./startup";

/** How long a prediction request waits for a loading engine before asking the browser to retry. */
const ENGINE_WAIT_MS = 25_000;
import { eligibilityWarning, playerEligibility, type EligibilityResult } from "./eligibility";
import { pendingGamesMessage, type PendingTeamGame } from "./pending-games";

/**
 * Prediction orchestration (Phase 2).
 *
 * The engine deliberately knows nothing about our database or our users. This module is the only
 * place that turns an API request into a valid engine call: it resolves the player's team and their
 * upcoming fixture from PostgreSQL, refuses anything the model was not validated for, and shapes the
 * engine's output into the API contract. Every rejection is explicit and carries the reason, so no
 * projection is ever manufactured, interpolated or silently approximated.
 */

// Kickoff conversion lives in its own module so it can be unit tested across the DST boundary.
export { EASTERN, kickoffUtc } from "./kickoff";

/** A request we refuse to answer, with the status and machine-readable code the API returns. */
export class PredictionRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "PredictionRequestError";
  }
}

export type Fixture = {
  gameId: string; season: number; week: number; gameType: string; gameday: string; gametime: string | null;
  homeTeam: string; awayTeam: string; kickoff: string;
};

export type PlayerContext = {
  id: string; name: string; position: string | null; rookieSeason: number | null;
  team: string | null; teamSource: "roster" | "statistics" | "player_record" | null;
};

export type PredictionFilters = { season?: number; seasonType?: string };

/* ------------------------------------------------------------------ lookups */

export async function getPlayerContext(playerId: string): Promise<PlayerContext> {
  const [player] = await db.select().from(nflPlayersTable).where(eq(nflPlayersTable.id, playerId)).limit(1);
  if (!player) throw new PredictionRequestError(404, "PLAYER_NOT_FOUND", `No player with id ${playerId}.`);
  const context: PlayerContext = { id: player.id, name: player.name, position: player.position, rookieSeason: player.rookieSeason, team: player.latestTeam, teamSource: player.latestTeam ? "player_record" : null };

  // Position and team come from the most recent recorded row; both are proxies for a live roster.
  const [roster] = await db.select({ team: nflRostersTable.team, position: nflRostersTable.position })
    .from(nflRostersTable).where(eq(nflRostersTable.playerId, playerId)).orderBy(desc(nflRostersTable.season), desc(nflRostersTable.week)).limit(1);
  if (roster?.team) {
    context.team = roster.team; context.teamSource = "roster";
    if (roster.position && POSITIONS.includes(roster.position as never)) context.position = roster.position;
  } else {
    const [stat] = await db.select({ team: nflPlayerGameStatsTable.team, position: nflPlayerGameStatsTable.position })
      .from(nflPlayerGameStatsTable).where(eq(nflPlayerGameStatsTable.playerId, playerId)).orderBy(desc(nflPlayerGameStatsTable.season), desc(nflPlayerGameStatsTable.week)).limit(1);
    if (stat?.team) { context.team = stat.team; context.teamSource = "statistics"; }
    if (stat?.position && POSITIONS.includes(stat.position as never)) context.position = stat.position;
  }
  return context;
}

const toFixture = (g: typeof nflGamesTable.$inferSelect): Fixture => ({
  gameId: g.id, season: g.season, week: g.week, gameType: g.gameType, gameday: g.gameday, gametime: g.gametime,
  homeTeam: g.homeTeam, awayTeam: g.awayTeam, kickoff: kickoffUtc(g.gameday, g.gametime).toISOString(),
});

/** The earliest regular-season game for a team that has not yet kicked off. */
export async function getUpcomingFixture(team: string, now = new Date()): Promise<Fixture | null> {
  const games = await db.select().from(nflGamesTable)
    .where(and(eq(nflGamesTable.gameType, "REG"), or(eq(nflGamesTable.homeTeam, team), eq(nflGamesTable.awayTeam, team))))
    .orderBy(asc(nflGamesTable.gameday), asc(nflGamesTable.gametime));
  const upcoming = games.map(toFixture).filter((g) => new Date(g.kickoff) > now);
  return upcoming[0] ?? null;
}

export async function getFixtureById(gameId: string): Promise<Fixture | null> {
  const [game] = await db.select().from(nflGamesTable).where(eq(nflGamesTable.id, gameId)).limit(1);
  return game ? toFixture(game) : null;
}

/**
 * Earlier scheduled games for a team that still have no recorded team statistics. The engine refuses
 * to look several weeks ahead across unresolved games, and so do we, before it has to.
 */
async function earlierGamesMissingStats(team: string, season: number, gameday: string): Promise<PendingTeamGame[]> {
  const earlier = await db.select().from(nflGamesTable)
    .where(and(eq(nflGamesTable.season, season), sql`${nflGamesTable.gameday} < ${gameday}`, or(eq(nflGamesTable.homeTeam, team), eq(nflGamesTable.awayTeam, team))));
  if (!earlier.length) return [];
  const recorded = await db.select({ gameId: nflTeamGameStatsTable.gameId }).from(nflTeamGameStatsTable)
    .where(and(eq(nflTeamGameStatsTable.team, team), inArray(nflTeamGameStatsTable.gameId, earlier.map((g) => g.id))));
  const have = new Set(recorded.map((r) => r.gameId));
  return earlier.filter((g) => !have.has(g.id)).map((g) => ({ gameId: g.id, team, kickoff: toFixture(g).kickoff }));
}

/* ------------------------------------------------------------------ freshness */

export type ActiveSnapshot = { snapshotId: string; manifest: SnapshotManifest | null; lastSuccessfulSyncAt: string | null; latestCompletedGame: SnapshotManifest["source"]["latestCompletedGame"] };

/** Reads the manifest of the snapshot the engine is currently expected to have loaded. */
export async function activeSnapshot(cfg: PredictionConfig = predictionConfig): Promise<ActiveSnapshot | null> {
  const pointer = await readActive(cfg.snapshotRoot);
  if (!pointer) return null;
  try {
    const manifest = JSON.parse(await readFile(path.join(snapshotDir(cfg.snapshotRoot, pointer.snapshotId), "manifest.json"), "utf8")) as SnapshotManifest;
    return { snapshotId: pointer.snapshotId, manifest, lastSuccessfulSyncAt: manifest.source.lastSuccessfulSyncAt, latestCompletedGame: manifest.source.latestCompletedGame };
  } catch {
    return { snapshotId: pointer.snapshotId, manifest: null, lastSuccessfulSyncAt: null, latestCompletedGame: null };
  }
}

/* ------------------------------------------------------------------ projection */

export type ProjectionInput = {
  playerId: string;
  prop: Prop;
  /** Omit to project the player's next upcoming regular-season game. */
  gameId?: string;
  line?: number;
  lineSource?: "manual" | "sportsbook";
  bookmaker?: string;
  capturedAt?: string;
  disabledFactors?: string[];
};

export type FactorView = { key: string; label: string; contribution: number; active: boolean; available?: boolean; explanation?: string; sampleSize?: number };

export type PredictionResult = {
  model: { version: string; snapshotAt: string; ageHours: number; stale: boolean };
  request: { playerId: string; playerName: string; team: string; position: string; prop: Prop; propLabel: string; line: number | null; disabledFactors: string[]; lineSource?: string; bookmaker?: string | null; capturedAt?: string | null };
  matchup: { gameId: string; season: number; week: number; gameType: string; kickoff: string; homeTeam: string; awayTeam: string; opponent: string; isHome: boolean };
  player: { id: string; name: string; position: string; experienceYears: number; workloadClass: "no_history" | "limited_usage" | "developing" | "established" };
  sample: { priorGames: number; calibrationN: number; established: boolean; usageColumn: string; usageThreshold: number; countProp: boolean };
  default: { projection: number; interval80: [number, number]; floorAdjustment: number; probabilities: { over: number; under: number; push: number } | null };
  custom: { projection: number; floorAdjustment: number; disabledFactors: string[]; probabilities: null } | null;
  neutralBaseline: number;
  factors: FactorView[];
  availableFactors: string[];
  missingFeatures: string[];
  warnings: string[];
  reliability: { level: "high" | "moderate" | "limited"; notes: string[] };
  relative: { referencePrediction: number; upcomingPrediction: number; difference: number; referenceGames: number; method: string; reconciles: boolean; warnings: string[] } | null;
};

const workloadClass = (priorGames: number, established: boolean): PredictionResult["player"]["workloadClass"] =>
  priorGames === 0 ? "no_history" : !established ? "limited_usage" : priorGames < 8 ? "developing" : "established";

/**
 * Produces one projection. Throws PredictionRequestError for anything we refuse, and
 * PredictionServiceError when the engine itself cannot answer.
 */
export async function projectPrediction(input: ProjectionInput, cfg: PredictionConfig = predictionConfig, now = new Date()): Promise<PredictionResult> {
  const ctx = await getPlayerContext(input.playerId);

  const position = ctx.position;
  if (!position || !POSITIONS.includes(position as never)) {
    throw new PredictionRequestError(409, "UNSUPPORTED_POSITION", `The model supports only ${POSITIONS.join(", ")}${position ? `; this player is listed as ${position}` : " and this player has no recorded position"}.`);
  }
  if (!PROPS[input.prop].includes(position as never)) {
    throw new PredictionRequestError(400, "UNSUPPORTED_PROP", `${PROP_LABELS[input.prop]} is not modelled for ${position}. Supported: ${PROP_KEYS.filter((p) => PROPS[p].includes(position as never)).map((p) => PROP_LABELS[p]).join(", ")}.`);
  }
  if (!ctx.team) {
    throw new PredictionRequestError(409, "TEAM_UNKNOWN", "No recorded team for this player, so their upcoming fixture cannot be determined.");
  }

  const fixture = input.gameId ? await getFixtureById(input.gameId) : await getUpcomingFixture(ctx.team, now);
  if (!fixture) {
    throw new PredictionRequestError(409, "NO_UPCOMING_FIXTURE", input.gameId ? `No game with id ${input.gameId}.` : `No upcoming regular-season game is scheduled for ${ctx.team}.`);
  }
  if (fixture.gameType !== "REG") throw new PredictionRequestError(409, "NOT_REGULAR_SEASON", "This model version is validated for regular-season games only.");
  if (fixture.homeTeam !== ctx.team && fixture.awayTeam !== ctx.team) {
    throw new PredictionRequestError(409, "TEAM_NOT_IN_MATCHUP", `${ctx.team} is not playing in ${fixture.gameId}.`);
  }
  if (new Date(fixture.kickoff) <= now) throw new PredictionRequestError(409, "GAME_STARTED", "This game has already kicked off; live projections require a future kickoff.");

  const unresolved = (await Promise.all([fixture.homeTeam, fixture.awayTeam].map((t) => earlierGamesMissingStats(t, fixture.season, fixture.gameday)))).flat();
  if (unresolved.length) {
    throw new PredictionRequestError(409, "STATISTICS_NOT_CURRENT", pendingGamesMessage(fixture.gameId, unresolved));
  }

  const eligibility = await playerEligibility(input.playerId, { season: fixture.season, week: fixture.week });
  if (eligibility.blockProjection) {
    throw new PredictionRequestError(409, "PLAYER_UNAVAILABLE", `${ctx.name} is not available for ${fixture.gameId}: ${eligibility.reasons[0] ?? "the player is reported unavailable."}`);
  }

  // Wakes a stopped engine and briefly waits for a loading one, rather than failing at once.
  const status = await ensurePredictionEngine(ENGINE_WAIT_MS);
  if (status.state !== "ready") {
    if (status.state === "starting") throw new PredictionServiceError("starting", status.reason ?? LOADING_REASON);
    throw new PredictionServiceError("unavailable", status.reason ?? "The prediction engine is not ready.");
  }
  const active = await readActive(cfg.snapshotRoot);
  if (!active || active.snapshotId !== status.snapshotId) {
    throw new PredictionServiceError("unavailable", "A new statistics snapshot is being loaded. Retry shortly; projections from an older snapshot are temporarily paused.");
  }

  const disabled = [...new Set(input.disabledFactors ?? [])].sort();
  if (input.line !== undefined && (!Number.isFinite(input.line) || input.line < 0 || input.line > 10000)) {
    throw new PredictionRequestError(400, "INVALID_LINE", "Enter a finite line between 0 and 10,000.");
  }
  if (input.lineSource === "sportsbook") {
    const rows = await readPropLines(fixture.gameId, input.playerId, marketForProp(input.prop)!);
    const matched = rows.some(r => r.bookmaker === input.bookmaker && r.line === input.line && r.capturedAt?.toISOString() === input.capturedAt);
    if (!matched) throw new PredictionRequestError(409, "QUOTE_CHANGED", "This quote is no longer in the cache. Select a current cached quote or enter a manual line.");
  }
  const common = { player_id: input.playerId, game_id: fixture.gameId, team: ctx.team, position, prop: input.prop };
  const base = await requestProjection({ ...common, ...(input.line === undefined ? {} : { line: input.line }) }, cfg);
  const unknown = disabled.filter((d) => !(ANCHORED_FACTOR_KEYS as readonly string[]).includes(d));
  if (unknown.length) {
    throw new PredictionRequestError(400, "UNSUPPORTED_FACTOR", `Unsupported scenario factors: ${unknown.join(", ")}.`);
  }
  let relative: RelativeServiceProjection | null = null;
  if (input.line !== undefined) {
    try {
      const paired = await requestRelativeProjection(common, cfg);
      if (paired.reconciles && paired.status === "available") relative = paired;
      else base.warnings.push("Relative adjustments are unavailable for this player. The independent model remains available.");
    } catch {
      base.warnings.push("The paired adjustment service is unavailable. No substitute adjustments were invented.");
    }
  }
  return shape({ base, relative, ctx, fixture, position, input, disabled, available: relative?.factors.filter(f => f.available).map(f => f.key) ?? [], now, status, eligibility });
}

function shape(args: {
  base: ServiceProjection; relative: RelativeServiceProjection | null; ctx: PlayerContext; fixture: Fixture; position: string;
  input: ProjectionInput; disabled: string[]; available: string[]; now: Date; status: PredictionStatus; eligibility: EligibilityResult;
}): PredictionResult {
  const { base, relative, ctx, fixture, position, input, disabled, available, now, status, eligibility } = args;
  const scenario = relative && input.line !== undefined ? anchoredProjection({ prop: input.prop, line: input.line, factors: relative.factors, disabled }) : null;
  const lineInfo = input.lineSource === "sportsbook" && input.line !== undefined
    ? resolveLine({ quote: { line: input.line, capturedAt: input.capturedAt!, kickoff: fixture.kickoff }, now: now.getTime() })
    : resolveLine({ manualLine: input.line });
  const ageHours = Number(((now.getTime() - Date.parse(base.snapshot_at)) / 36e5).toFixed(2));
  const stale = ageHours > STALE_AFTER_HOURS;

  const warnings = [...base.warnings];
  if (relative) warnings.push(...relative.warnings);
  if (input.line !== undefined) warnings.push(lineInfo.note);
  if (scenario && scenario.customProjection < 0) warnings.push("The experimental arithmetic is negative and is not a realistic count forecast. Do not interpret it as a prediction of negative opportunities.");
  if (ctx.teamSource !== "roster") warnings.push(OPERATIONAL_WARNINGS.teamInferred);
  if (stale || status.stale) warnings.push(OPERATIONAL_WARNINGS.stale);
  if (base.missing_features.length) warnings.push(OPERATIONAL_WARNINGS.missingInputs);
  const eligibilityNote = eligibilityWarning(eligibility);
  if (eligibilityNote) warnings.push(eligibilityNote);

  const notes: string[] = [];
  if (!base.established) notes.push("Limited prior usage; the model graded this projection as low confidence.");
  if (base.prior_games < 8) notes.push(`Only ${base.prior_games} prior recorded game(s) of history.`);
  if (base.missing_features.length) notes.push(`${base.missing_features.length} model input(s) were missing and imputed.`);
  if (stale) notes.push("The underlying snapshot is past its 48-hour freshness guard.");
  const level = base.missing_features.length || !base.established ? "limited" : base.prior_games < 8 ? "moderate" : "high";

  const season = fixture.season;
  const experienceYears = ctx.rookieSeason === null ? 0 : Math.max(0, Math.min(20, season - ctx.rookieSeason));

  return {
    model: { version: base.model_version, snapshotAt: base.snapshot_at, ageHours, stale },
    request: { playerId: ctx.id, playerName: ctx.name, team: ctx.team as string, position, prop: input.prop, propLabel: PROP_LABELS[input.prop], line: input.line ?? null, disabledFactors: disabled, lineSource: lineInfo.label, bookmaker: input.lineSource === "sportsbook" ? input.bookmaker ?? null : null, capturedAt: input.lineSource === "sportsbook" ? input.capturedAt ?? null : null },
    matchup: {
      gameId: fixture.gameId, season, week: fixture.week, gameType: fixture.gameType, kickoff: fixture.kickoff,
      homeTeam: fixture.homeTeam, awayTeam: fixture.awayTeam,
      opponent: ctx.team === fixture.homeTeam ? fixture.awayTeam : fixture.homeTeam, isHome: ctx.team === fixture.homeTeam,
    },
    player: { id: ctx.id, name: ctx.name, position, experienceYears, workloadClass: workloadClass(base.prior_games, base.established) },
    sample: { priorGames: base.prior_games, calibrationN: base.calibration_n, established: base.established, usageColumn: USAGE_COLUMN[input.prop], usageThreshold: USAGE_THRESHOLD[input.prop], countProp: COUNT_PROPS.includes(input.prop) },
    default: { projection: base.default_projection, interval80: base.default_interval80, floorAdjustment: base.default_floor_adjustment, probabilities: base.default_probabilities },
    // A custom scenario is never given the default's interval or probabilities: they are not calibrated for it.
    custom: scenario ? { projection: scenario.customProjection, floorAdjustment: 0, disabledFactors: disabled, probabilities: null } : null,
    neutralBaseline: base.neutral_baseline,
    factors: relative?.factors.map(f => ({ key: f.key, label: f.label, contribution: f.adjustment ?? 0, active: f.available && !disabled.includes(f.key), available: f.available, sampleSize: f.sample_size, explanation: [f.reason, f.circumstances].filter(Boolean).join(" ") })) ?? [],
    availableFactors: available,
    missingFeatures: base.missing_features,
    warnings,
    reliability: { level, notes },
    relative: relative ? { referencePrediction: relative.reference_prediction, upcomingPrediction: relative.upcoming_prediction, difference: relative.difference, referenceGames: relative.reference_games, method: relative.reference_method, reconciles: relative.reconciles, warnings: relative.warnings } : null,
  };
}

/* ------------------------------------------------------------------ readiness */

export type PredictionReadiness = {
  service: PredictionStatus;
  snapshot: { id: string; modelVersion: string | null; exportedAt: string | null; ageHours: number | null; stale: boolean; lastSuccessfulSyncAt: string | null; latestCompletedGame: { id: string; date: string } | null; validation: { ok: boolean; warnings: string[]; errors: string[] } } | null;
  ready: boolean;
  reason: string | null;
};

export async function predictionReadiness(cfg: PredictionConfig = predictionConfig, now = new Date()): Promise<PredictionReadiness> {
  // Checking readiness also wakes a stopped engine, without waiting for it.
  const status = await ensurePredictionEngine(0);
  const active = await activeSnapshot(cfg);
  const manifest = active?.manifest ?? null;
  const ageHours = manifest ? Number(((now.getTime() - Date.parse(manifest.source.databaseExportedAt)) / 36e5).toFixed(2)) : null;
  const loadedActiveSnapshot = !!active && active.snapshotId === status.snapshotId;
  const ready = status.state === "ready" && loadedActiveSnapshot;
  return {
    service: status,
    snapshot: active ? {
      id: active.snapshotId,
      modelVersion: manifest?.modelVersion ?? null,
      exportedAt: manifest?.source.databaseExportedAt ?? null,
      ageHours,
      stale: ageHours !== null && ageHours > STALE_AFTER_HOURS,
      lastSuccessfulSyncAt: active.lastSuccessfulSyncAt,
      latestCompletedGame: active.latestCompletedGame,
      validation: { ok: manifest?.validation.ok ?? false, warnings: manifest?.validation.warnings ?? [], errors: manifest?.validation.errors ?? [] },
    } : null,
    ready,
    reason: ready ? null : !loadedActiveSnapshot && status.state === "ready"
      ? "The active statistics snapshot has changed and is being loaded; older projections are paused."
      : (status.reason ?? "The prediction engine is not running."),
  };
}
