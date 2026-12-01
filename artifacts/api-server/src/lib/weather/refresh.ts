import { isNull } from "drizzle-orm";
import { db, nflGamesTable } from "@workspace/db";
import { OpenMeteoClient, openMeteo } from "./open-meteo";
import { cadenceHoursUntilKickoff } from "./time";
import { pregameStaleAfterHours, shouldRefreshPregame } from "./policy";
import { ensureWeatherSchema, forecastGame, resolveGameStadium, seedStadiums, importNflverseObservations, backfillArchiveObservations, storedForecast, resolveHistoricalGameStadiums, backfillHistoricalPregameForecasts } from "./service";
import { logger } from "../logger";

export { cadenceHoursUntilKickoff } from "./time";

export type WeatherRefreshResult = {
  considered: number;
  fetched: number;
  indoors: number;
  skippedFresh: number;
  skippedFarOut: number;
  unavailable: number;
  rescheduled: number;
  moved: number;
  observations: number;
  archiveFilled: number;
  historicalBound: number;
  historicalForecastFilled: number;
  errors: string[];
};

/**
 * Refreshes weather for upcoming games with a tiered cadence: hourly inside 48 hours, every six hours
 * within a week, daily out to the forecast horizon, and never beyond it. Completed games are skipped.
 * A failed fetch preserves the previously stored forecast. Also merges official nflverse observations
 * and, when asked, fills historical gaps from the archive.
 */
export async function refreshWeather(opts: { now?: Date; client?: OpenMeteoClient; maxGames?: number; archiveBackfill?: number; historicalPregame?: number } = {}): Promise<WeatherRefreshResult> {
  const now = opts.now ?? new Date();
  const client = opts.client ?? openMeteo;
  const maxGames = opts.maxGames ?? 200;
  const result: WeatherRefreshResult = { considered: 0, fetched: 0, indoors: 0, skippedFresh: 0, skippedFarOut: 0, unavailable: 0, rescheduled: 0, moved: 0, observations: 0, archiveFilled: 0, historicalBound: 0, historicalForecastFilled: 0, errors: [] };

  await ensureWeatherSchema();
  await seedStadiums();

  // Bind completed games to venues so historical research and coverage can use them. Cheap and bounded.
  try {
    result.historicalBound = (await resolveHistoricalGameStadiums(120)).resolved;
  } catch (err) {
    result.errors.push(`historical-stadiums: ${err instanceof Error ? err.message : String(err)}`);
  }

  const games = await db.select({ id: nflGamesTable.id }).from(nflGamesTable).where(isNull(nflGamesTable.homeScore)).limit(maxGames);
  for (const g of games) {
    result.considered++;
    try {
      const resolved = await resolveGameStadium(g.id);
      if (!resolved || !resolved.stadium) { result.unavailable++; continue; }
      if (resolved.stadium.roof === "indoor") {
        await forecastGame(g.id, { client, now });
        result.indoors++;
        continue;
      }
      if (!resolved.kickoffUtc) { result.unavailable++; continue; }
      const hoursOut = (resolved.kickoffUtc.getTime() - now.getTime()) / 3600000;
      // Kickoff has passed: never fetch; the last genuine pregame snapshot is preserved untouched.
      if (!shouldRefreshPregame(hoursOut)) { continue; }
      const cadence = cadenceHoursUntilKickoff(hoursOut);
      if (cadence === null) { result.skippedFarOut++; continue; }
      const existing = await storedForecast(g.id);
      const rescheduled = !!existing?.kickoffUtc && Math.abs(existing.kickoffUtc.getTime() - resolved.kickoffUtc.getTime()) > 60 * 1000;
      // A venue move is as disqualifying as a kickoff change: a forecast for the old stadium must be replaced.
      const moved = !!existing?.stadiumId && existing.stadiumId !== resolved.stadium.id;
      if (rescheduled) result.rescheduled++;
      if (moved) result.moved++;
      const fresh = existing?.fetchedAt && now.getTime() - existing.fetchedAt.getTime() < cadence * 3600000;
      if (fresh && !rescheduled && !moved) { result.skippedFresh++; continue; }
      const out = await forecastGame(g.id, { client, now, staleAfterHours: pregameStaleAfterHours(hoursOut) });
      if (out?.status === "fetched") result.fetched++;
      else if (out?.status === "unavailable") result.unavailable++;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      result.errors.push(`${g.id}: ${detail}`);
    }
  }

  try {
    result.observations = await importNflverseObservations();
  } catch (err) {
    result.errors.push(`observations: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (opts.archiveBackfill && opts.archiveBackfill > 0) {
    try {
      const filled = await backfillArchiveObservations({ client, now, max: opts.archiveBackfill });
      result.archiveFilled = filled.filled;
    } catch (err) {
      result.errors.push(`archive: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (opts.historicalPregame && opts.historicalPregame > 0) {
    try {
      const filled = await backfillHistoricalPregameForecasts({ client, now, max: opts.historicalPregame });
      result.historicalForecastFilled = filled.filled;
    } catch (err) {
      result.errors.push(`historical-forecast: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  logger.info({ ...result }, "weather refresh finished");
  return result;
}
