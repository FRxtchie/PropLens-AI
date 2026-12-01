/**
 * In-process data update scheduler (Phase 8B, section 1).
 *
 * It only fires while the server process is awake, so it is a convenience, not a guarantee: an idle
 * Autoscale deployment that has scaled to zero runs nothing. The reliable always-on option is a
 * Scheduled Deployment that runs the `update` command; this tick is what keeps a continuously-running
 * instance fresh between those runs. Both paths call the same unified update.
 */
import { desc, eq } from "drizzle-orm";
import { db, nflSyncRunsTable } from "@workspace/db";
import { logger } from "../logger";
import { runScheduledUpdate } from "../update/scheduled";

const HOUR = 60 * 60 * 1000;
const intervalHours = () => Math.max(1, Number(process.env.NFLVERSE_SYNC_INTERVAL_HOURS ?? 24));
/** UTC weekday (0 = Sunday) for the weekly correction pass; -1 disables it. */
const correctionDay = () => {
  const n = Number(process.env.PROPLENS_CORRECTION_WEEKDAY ?? 0);
  return Number.isInteger(n) && n >= 0 && n <= 6 ? n : -1;
};

const disabled = () => process.env.NFLVERSE_SYNC_DISABLED === "1" || process.env.PROPLENS_UPDATE_DISABLED === "1";

async function due(): Promise<boolean> {
  const [last] = await db.select().from(nflSyncRunsTable).orderBy(desc(nflSyncRunsTable.startedAt)).limit(1);
  if (!last) return true;
  if (last.status === "running") return false;
  const [ok] = await db.select().from(nflSyncRunsTable).where(eq(nflSyncRunsTable.status, "success")).orderBy(desc(nflSyncRunsTable.finishedAt)).limit(1);
  const sinceOk = ok?.finishedAt ? Date.now() - ok.finishedAt.getTime() : Infinity;
  const sinceLast = last.finishedAt ? Date.now() - last.finishedAt.getTime() : Infinity;
  if (last.status === "failed") return sinceLast > HOUR; // retry failures hourly
  return sinceOk > intervalHours() * HOUR;
}

async function tick(trigger: "startup" | "schedule") {
  try {
    if (!(await due())) return;
    const correction = trigger === "schedule" && correctionDay() >= 0 && new Date().getUTCDay() === correctionDay();
    logger.info({ trigger, correction }, "unified data update starting");
    const res = await runScheduledUpdate({ trigger, correction });
    logger.info({ status: res.status, correction, stages: res.stages.map((s) => `${s.stage}:${s.status}`), message: res.message }, "unified data update finished");
  } catch (err) {
    logger.error({ err }, "unified update tick failed");
  }
}

export function startNflSyncScheduler() {
  if (disabled()) { logger.info("in-process data update disabled; run the update command from a scheduled job"); return; }
  setTimeout(() => void tick("startup"), 15_000).unref();
  setInterval(() => void tick("schedule"), 30 * 60 * 1000).unref();
}

/**
 * Weather refreshes run on their own short interval so the hourly tier near kickoff is actually met,
 * independently of the slower core data sync. Cheap when nothing is due: refreshWeather only fetches
 * games whose stored forecast is past its tier's freshness window.
 */
export function startWeatherScheduler() {
  logger.info("Weather jobs retired from active scope; stored data preserved.");
}

export function schedulerDescription(): string {
  if (disabled()) return "In-process update disabled; run the update command from a scheduled job.";
  const corr = correctionDay() >= 0 ? `; a weekly correction pass runs on UTC weekday ${correctionDay()}` : "; no weekly correction pass";
  return `Checks nflverse every ${intervalHours()} hours while the server is running (and once at startup if overdue), importing only changed files and refreshing the prediction snapshot${corr}.`;
}
