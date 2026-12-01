import app from "./app";
import { logger } from "./lib/logger";
import { startNflSyncScheduler, startWeatherScheduler } from "./lib/nflverse/scheduler";
import { startSafely, stopPredictionService } from "./lib/prediction/supervisor";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startNflSyncScheduler();
  // Weather has its own short interval so the hourly pregame tier is met without waiting on the daily sync.
  startWeatherScheduler();

  // Started after the HTTP server so a missing engine never delays or breaks the API.
  void startSafely();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down");
    await stopPredictionService().catch(() => undefined);
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
});
