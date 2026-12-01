import { z } from "zod";
import { predictionBaseUrl, predictionConfig, type PredictionConfig } from "./config";
import type { Prop } from "./catalog";

/**
 * Internal client for the private prediction engine.
 *
 * The engine speaks a small JSON contract over loopback. Nothing here is exposed to callers directly:
 * every response is validated, and every failure is turned into a typed error so the API can answer
 * with an honest status instead of a fabricated projection.
 */

export type ServiceProjectionRequest = {
  player_id: string;
  game_id: string;
  team: string;
  position: string;
  prop: Prop;
  line?: number;
  disabled?: string[];
};

const ProjectionSchema = z.object({
  model_version: z.string(),
  player_id: z.string(),
  game_id: z.string(),
  team: z.string(),
  position: z.string(),
  prop: z.string(),
  snapshot_at: z.string(),
  default_projection: z.number(),
  custom_projection: z.number(),
  neutral_baseline: z.number(),
  factor_contributions: z.record(z.string(), z.number()),
  disabled_factors: z.array(z.string()),
  default_floor_adjustment: z.number(),
  custom_floor_adjustment: z.number(),
  default_interval80: z.tuple([z.number(), z.number()]),
  line: z.number().nullable(),
  default_probabilities: z.object({ over: z.number(), under: z.number(), push: z.number() }).nullable(),
  custom_probabilities: z.null(),
  calibration_n: z.number(),
  established: z.boolean(),
  prior_games: z.number(),
  missing_features: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type ServiceProjection = z.infer<typeof ProjectionSchema>;

const RelativeFactorSchema = z.object({
  key: z.string(),
  label: z.string(),
  available: z.boolean(),
  adjustment: z.number().nullable(),
  sample_size: z.number().int().nonnegative(),
  features_used: z.array(z.string()),
  features_total: z.number().int().nonnegative(),
  reason: z.string().nullable(),
  circumstances: z.string(),
});
const RelativeProjectionSchema = z.object({
  model_version: z.string(),
  player_id: z.string(),
  game_id: z.string(),
  prop: z.string(),
  status: z.enum(["available", "unavailable"]),
  reference_method: z.string(),
  reference_games: z.number().int().nonnegative(),
  reference_prediction: z.number(),
  upcoming_prediction: z.number(),
  difference: z.number(),
  adjustment_sum: z.number(),
  reconciliation_error: z.number(),
  reconciles: z.boolean(),
  factors: z.array(RelativeFactorSchema),
  excluded_inputs: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type RelativeServiceProjection = z.infer<typeof RelativeProjectionSchema>;

const HealthSchema = z.object({ status: z.string(), snapshot_at: z.string(), model_version: z.string() });
export type ServiceHealth = z.infer<typeof HealthSchema>;

/** `starting` means the engine is running but still loading; the request can simply be retried. */
export type FailureKind = "unavailable" | "starting" | "timeout" | "rejected" | "invalid_response";

export class PredictionServiceError extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly status?: number) {
    super(message);
    this.name = "PredictionServiceError";
  }
}

async function request<T>(path: string, init: RequestInit, parse: (b: unknown) => T, cfg: PredictionConfig): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${predictionBaseUrl(cfg)}${path}`, { ...init, signal: AbortSignal.timeout(cfg.requestTimeoutMs) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new PredictionServiceError(timedOut ? "timeout" : "unavailable", timedOut ? "The prediction service did not respond in time." : "The prediction service is not reachable.");
  }
  if (!res.ok) {
    // The engine answers 400 for a request it cannot serve; it deliberately does not say why in more detail.
    if (res.status === 400) throw new PredictionServiceError("rejected", "The prediction engine rejected this request as unsupported.", 400);
    throw new PredictionServiceError("unavailable", `The prediction service returned ${res.status}.`, res.status);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new PredictionServiceError("invalid_response", "The prediction service returned malformed JSON.");
  }
  try {
    return parse(body);
  } catch (err) {
    throw new PredictionServiceError("invalid_response", `The prediction service response did not match the expected contract: ${err instanceof Error ? err.message.slice(0, 200) : "unknown"}`);
  }
}

/** Liveness probe. Returns null instead of throwing so readiness polling stays simple. */
export async function serviceHealth(cfg: PredictionConfig = predictionConfig, timeoutMs = 2_000): Promise<ServiceHealth | null> {
  try {
    const res = await fetch(`${predictionBaseUrl(cfg)}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const parsed = HealthSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function requestProjection(req: ServiceProjectionRequest, cfg: PredictionConfig = predictionConfig): Promise<ServiceProjection> {
  return request("/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  }, (b) => ProjectionSchema.parse(b), cfg);
}

export async function requestRelativeProjection(
  req: Pick<ServiceProjectionRequest, "player_id" | "game_id" | "team" | "position" | "prop">,
  cfg: PredictionConfig = predictionConfig,
): Promise<RelativeServiceProjection> {
  return request("/relative", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  }, (body) => RelativeProjectionSchema.parse(body), cfg);
}
