import { Router, type IRouter, type Response } from "express";
import {
  GetPredictionReadinessResponse, GetPlayerPredictionsQueryParams, GetPlayerPredictionsResponse, ProjectPropBody, ProjectPropResponse,
} from "@workspace/api-zod";
import { PROP_KEYS, PROP_LABELS, PROPS, POSITIONS } from "../lib/prediction/catalog";
import { PredictionServiceError } from "../lib/prediction/client";
import { PredictionRequestError, getPlayerContext, getUpcomingFixture, predictionReadiness, projectPrediction, type PredictionResult } from "../lib/prediction/service";
import { logger } from "../lib/logger";

/**
 * Prediction API (Phase 2).
 *
 * These routes exist so a projection is never shown without its conditions. Every response carries the
 * model version, the snapshot it came from and how old that snapshot is, the sample it rests on, the
 * contributions that produced it, and the caveats that apply. Requests the model was not validated for
 * are refused with a specific reason rather than approximated.
 */
const router: IRouter = Router();

/** Maps our own errors onto honest HTTP responses; anything else is a genuine 500. */
function fail(res: Response, err: unknown): void {
  if (err instanceof PredictionRequestError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof PredictionServiceError) {
    const status = err.kind === "timeout" ? 504 : 503;
    res.status(status).json({ error: err.message, code: err.kind.toUpperCase() });
    return;
  }
  logger.error({ err }, "Prediction request failed");
  res.status(500).json({ error: "Unable to complete this request. Please try again." });
}

router.get("/predictions/readiness", async (_req, res): Promise<void> => {
  res.json(GetPredictionReadinessResponse.parse(await predictionReadiness()));
});

router.get("/predictions/player", async (req, res): Promise<void> => {
  const q = GetPlayerPredictionsQueryParams.safeParse(req.query);
  if (!q.success) { res.status(400).json({ error: "Invalid player prediction request" }); return; }
  try {
    const ctx = await getPlayerContext(q.data.id);
    if (!ctx.position || !POSITIONS.includes(ctx.position as never)) {
      throw new PredictionRequestError(409, "UNSUPPORTED_POSITION", `The model covers only ${POSITIONS.join(", ")}${ctx.position ? `; this player is listed as ${ctx.position}` : " and this player has no recorded position"}.`);
    }
    if (!ctx.team) throw new PredictionRequestError(409, "TEAM_UNKNOWN", "No recorded team for this player, so their upcoming fixture cannot be determined.");
    const fixture = await getUpcomingFixture(ctx.team);
    if (!fixture) throw new PredictionRequestError(409, "NO_UPCOMING_FIXTURE", `No upcoming regular-season game is scheduled for ${ctx.team}.`);

    // Each supported prop is projected independently; an unsupported one is reported, never approximated.
    const props: Record<string, unknown>[] = [];
    const warnings = new Set<string>();
    let sample: PredictionResult | null = null;
    for (const prop of PROP_KEYS) {
      if (!PROPS[prop].includes(ctx.position as never)) {
        props.push({ prop, propLabel: PROP_LABELS[prop], supported: false, unsupportedReason: `${PROP_LABELS[prop]} is not modelled for ${ctx.position}.`, projection: null, interval80: null, probabilities: null, established: null, priorGames: null, calibrationN: null, factors: [], availableFactors: [], missingFeatures: [], reliability: null, warnings: [] });
        continue;
      }
      const r = await projectPrediction({ playerId: q.data.id, prop, line: q.data.line ?? undefined });
      sample = r;
      for (const w of r.warnings) warnings.add(w);
      props.push({
        prop, propLabel: PROP_LABELS[prop], supported: true, unsupportedReason: null,
        projection: r.default.projection, interval80: r.default.interval80, probabilities: r.default.probabilities,
        established: r.sample.established, priorGames: r.sample.priorGames, calibrationN: r.sample.calibrationN,
        factors: r.factors, availableFactors: r.availableFactors, missingFeatures: r.missingFeatures,
        reliability: r.reliability, warnings: r.warnings,
      });
    }
    if (!sample) throw new PredictionRequestError(409, "UNSUPPORTED_POSITION", `The model has no props for ${ctx.position}.`);
    res.json(GetPlayerPredictionsResponse.parse({
      player: sample.player, matchup: sample.matchup, model: sample.model, props, warnings: [...warnings],
    }));
  } catch (err) { fail(res, err); }
});

router.post("/predictions/project", async (req, res): Promise<void> => {
  const body = ProjectPropBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Invalid projection request" }); return; }
  try {
    const result = await projectPrediction({
      playerId: body.data.playerId,
      prop: body.data.prop,
      gameId: body.data.gameId ?? undefined,
      line: body.data.line ?? undefined,
      lineSource: body.data.lineSource ?? undefined,
      bookmaker: body.data.bookmaker ?? undefined,
      capturedAt: body.data.capturedAt ?? undefined,
      disabledFactors: body.data.disabledFactors ?? undefined,
    });
    res.json(ProjectPropResponse.parse(result));
  } catch (err) { fail(res, err); }
});

export default router;
