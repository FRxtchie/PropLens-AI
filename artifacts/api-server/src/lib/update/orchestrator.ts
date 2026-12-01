import type { SyncResult, SyncOptions } from "../nflverse/sync";
import type { ImportResult, ImportOptions } from "../context/import";
import type { FetchResult } from "../nflverse/context-fetch";
import type { SnapshotRefreshResult } from "../prediction/refresh";
import type { LedgerBuildResult } from "../context/ledger-generate";
import type { WeatherRefreshResult } from "../weather/refresh";

export type UpdateTrigger = "schedule" | "startup" | "manual" | "cli";

export type UpdateOptions = {
  trigger: UpdateTrigger;
  seasons: number[];
  /** Forces the newest season's files to be re-read so upstream corrections are picked up. */
  correction?: boolean;
  skipFetch?: boolean;
  skipSnapshot?: boolean;
  /** Defer the large self-sufficiency downloads (weekly rosters, play-by-play). */
  includeBulk?: boolean;
  /** Where downloaded nflverse context sources are cached. */
  fetchDir: string;
  /** Fallback context source directory (the supplied handoff) when fetching is skipped or unavailable. */
  contextDir: string;
  performanceDir: string;
  rosterCsvDir: string;
  snapshotRoot: string;
};

export type UpdateStage = { stage: "fetch" | "sync" | "ledger" | "context" | "snapshot" | "weather"; status: "success" | "failed" | "skipped"; detail: string; seconds: number };

export type UpdateReport = {
  status: "success" | "partial" | "failed" | "skipped";
  stages: UpdateStage[];
  sync: SyncResult | null;
  context: ImportResult | null;
  fetch: FetchResult | null;
  ledger: LedgerBuildResult | null;
  snapshot: SnapshotRefreshResult | null;
  weather: WeatherRefreshResult | null;
  message: string | null;
};

export type UpdateDeps = {
  fetchContext: (o: { dir: string; seasons: number[]; force?: boolean; includeBulk?: boolean }) => Promise<FetchResult>;
  runSync: (o: SyncOptions) => Promise<SyncResult>;
  runContextImport: (o: ImportOptions) => Promise<ImportResult>;
  refreshSnapshot: (o: { root: string; seasons?: number[] }) => Promise<SnapshotRefreshResult>;
  /** Regenerates the play ledger from cached play-by-play before the context import reads it. Optional. */
  buildLedger?: (o: { pbpDir: string; outputDir: string; seasons: number[]; rosterCsvDir: string }) => Promise<LedgerBuildResult>;
  /** Refreshes upcoming-game weather forecasts with a tiered cadence. Optional and never fatal. */
  refreshWeather?: (o: { archiveBackfill?: number; historicalPregame?: number }) => Promise<WeatherRefreshResult>;
  now?: () => number;
};

const secs = (from: number, now: () => number) => Math.round((now() - from) / 1000);

/**
 * One unified, repeatable data update (Phase 8B, section 1; extended by Phase 8C.1).
 *
 * Stages run in a fixed order because each depends on the one before it: fetch changed upstream files,
 * import the core statistics, regenerate the play ledger from cached play-by-play, import the contextual
 * datasets plus the incremental ledger, then refresh the prediction snapshot. A stage failure is recorded
 * and never aborts the others silently, and the snapshot is only refreshed after a successful data sync so
 * it is never built from a known-bad import. Nothing here spends money or activates a paid schedule; it is
 * the command a Scheduled Deployment would run, or the in-process daily tick calls.
 */
export async function runUnifiedUpdate(opts: UpdateOptions, deps: UpdateDeps): Promise<UpdateReport> {
  const now = deps.now ?? (() => Date.now());
  const stages: UpdateStage[] = [];
  let fetch: FetchResult | null = null;
  let sync: SyncResult | null = null;
  let ledger: LedgerBuildResult | null = null;
  let context: ImportResult | null = null;
  let snapshot: SnapshotRefreshResult | null = null;
  let weather: WeatherRefreshResult | null = null;
  const messages: string[] = [];

  // 1. Fetch changed upstream context files. Best-effort: a download failure keeps the previous files.
  if (opts.skipFetch) {
    stages.push({ stage: "fetch", status: "skipped", detail: "Context fetch skipped by request.", seconds: 0 });
  } else {
    const t = now();
    try {
      fetch = await deps.fetchContext({ dir: opts.fetchDir, seasons: opts.seasons, force: opts.correction, includeBulk: opts.includeBulk !== false });
      const failed = fetch.outcomes.filter((o) => o.action === "failed");
      stages.push({
        stage: "fetch", status: failed.length ? "failed" : "success",
        detail: `${fetch.downloaded} downloaded, ${fetch.outcomes.filter((o) => o.action === "unchanged").length} unchanged, ${fetch.outcomes.filter((o) => o.action === "not-published").length} not published${failed.length ? `, ${failed.length} failed` : ""}.`,
        seconds: secs(t, now),
      });
      if (failed.length) messages.push(...failed.map((f) => `${f.dataset}: ${f.error ?? "download failed"}`));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      stages.push({ stage: "fetch", status: "failed", detail, seconds: secs(t, now) });
      messages.push(`fetch: ${detail}`);
    }
  }

  // 2. Core statistics sync. A skipped sync (lock held) ends the run without touching later stages.
  const tSync = now();
  try {
    sync = await deps.runSync({ trigger: opts.trigger, seasons: opts.seasons, force: opts.correction });
    if (sync.status === "skipped") {
      stages.push({ stage: "sync", status: "skipped", detail: sync.message ?? "Another synchronization is already running.", seconds: secs(tSync, now) });
      stages.push({ stage: "ledger", status: "skipped", detail: "Not run: the core data sync did not complete.", seconds: 0 });
      stages.push({ stage: "context", status: "skipped", detail: "Not run: the core data sync did not complete.", seconds: 0 });
      stages.push({ stage: "snapshot", status: "skipped", detail: "Not refreshed: the core data sync did not complete.", seconds: 0 });
      return { status: "skipped", stages, sync, context: null, fetch, ledger: null, snapshot: null, weather: null, message: sync.message ?? "Another synchronization is already running." };
    }
    const imported = sync.outcomes.filter((o) => o.action === "imported" || o.action === "metadata-only").length;
    const failedFiles = sync.outcomes.filter((o) => o.action === "failed").length;
    stages.push({
      stage: "sync", status: sync.status === "failed" ? "failed" : "success",
      detail: `${sync.outcomes.length} files, ${imported} imported, ${sync.outcomes.filter((o) => o.action === "unchanged").length} unchanged${failedFiles ? `, ${failedFiles} failed` : ""}.`,
      seconds: secs(tSync, now),
    });
    if (sync.status === "failed") messages.push(sync.message ?? "core sync reported failures");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    stages.push({ stage: "sync", status: "failed", detail, seconds: secs(tSync, now) });
    messages.push(`sync: ${detail}`);
    return { status: "failed", stages, sync: null, context: null, fetch, ledger: null, snapshot: null, weather: null, message: detail };
  }

  // 3. Regenerate the play ledger from cached play-by-play, before the context import reads it.
  const tLed = now();
  if (!deps.buildLedger) {
    stages.push({ stage: "ledger", status: "skipped", detail: "Ledger regeneration is not configured; the existing ledger file is used.", seconds: 0 });
  } else {
    try {
      ledger = await deps.buildLedger({ pbpDir: opts.fetchDir, outputDir: opts.performanceDir, seasons: opts.seasons, rosterCsvDir: opts.rosterCsvDir });
      const detail = ledger.status === "generated"
        ? `${ledger.records} player-game rows from ${ledger.seasons.length} season(s); ${ledger.mismatches} reconciliation mismatches.`
        : (ledger.reasons[0] ?? `${ledger.status}.`);
      stages.push({ stage: "ledger", status: ledger.status === "failed" ? "failed" : "success", detail, seconds: secs(tLed, now) });
      if (ledger.status === "failed") messages.push(`ledger: ${detail}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      stages.push({ stage: "ledger", status: "failed", detail, seconds: secs(tLed, now) });
      messages.push(`ledger: ${detail}`);
    }
  }

  // 4. Contextual datasets + incremental play ledger. Runs from the fetched cache when available.
  const tCtx = now();
  try {
    context = await deps.runContextImport({
      trigger: opts.trigger, dataDir: opts.fetchDir, performanceDir: opts.performanceDir,
      rosterCsvDir: opts.rosterCsvDir, seasons: opts.seasons, ledgerMode: "incremental", force: opts.correction,
    });
    const failedUnits = context.outcomes.filter((o) => o.action === "failed").length;
    stages.push({
      stage: "context", status: context.status === "failed" ? "failed" : "success",
      detail: `${context.outcomes.length} datasets, ${context.outcomes.filter((o) => o.action === "imported").length} imported, ${failedUnits} failed.`,
      seconds: secs(tCtx, now),
    });
    if (failedUnits) messages.push(`${failedUnits} context dataset(s) failed`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    stages.push({ stage: "context", status: "failed", detail, seconds: secs(tCtx, now) });
    messages.push(`context: ${detail}`);
  }

  // 5. Prediction snapshot refresh, only after a successful data sync.
  if (opts.skipSnapshot) {
    stages.push({ stage: "snapshot", status: "skipped", detail: "Snapshot refresh skipped by request.", seconds: 0 });
  } else if (sync.status !== "success") {
    stages.push({ stage: "snapshot", status: "skipped", detail: "Not refreshed: the core data sync did not succeed.", seconds: 0 });
  } else {
    const tSnap = now();
    try {
      // The download window is not the model's history window. Export all supported seasons:
      // the frozen engine still needs older player/team history when only recent sources changed.
      snapshot = await deps.refreshSnapshot({ root: opts.snapshotRoot });
      stages.push({
        stage: "snapshot", status: snapshot.ok ? "success" : "failed",
        detail: snapshot.ok ? `Activated ${snapshot.snapshotId} (previous ${snapshot.previousSnapshotId ?? "none"}).` : (snapshot.reason ?? "Snapshot refresh failed."),
        seconds: secs(tSnap, now),
      });
      if (!snapshot.ok) messages.push(snapshot.reason ?? "snapshot refresh failed");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      stages.push({ stage: "snapshot", status: "failed", detail, seconds: secs(tSnap, now) });
      messages.push(`snapshot: ${detail}`);
    }
  }

  // 6. Weather forecasts for upcoming games. Independent of the model snapshot, so a weather problem
  // never blocks data or predictions and never alters a projection.
  const tWea = now();
  if (!deps.refreshWeather) {
    stages.push({ stage: "weather", status: "skipped", detail: "Weather refresh is not configured.", seconds: 0 });
  } else {
    try {
      weather = await deps.refreshWeather({ archiveBackfill: opts.correction ? 40 : 0, historicalPregame: opts.correction ? 40 : 0 });
      const detail = `${weather.fetched} forecast(s) refreshed, ${weather.indoors} indoor venue(s), ${weather.skippedFresh} already fresh, ${weather.skippedFarOut} beyond the forecast horizon${weather.historicalBound ? `, ${weather.historicalBound} historical venue(s) bound` : ""}${weather.observations ? `, ${weather.observations} observations merged` : ""}${weather.archiveFilled ? `, ${weather.archiveFilled} archive observation(s) filled` : ""}${weather.historicalForecastFilled ? `, ${weather.historicalForecastFilled} historical pregame forecast(s) stored` : ""}${weather.errors.length ? `, ${weather.errors.length} error(s)` : ""}.`;
      stages.push({ stage: "weather", status: weather.errors.length ? "failed" : "success", detail, seconds: secs(tWea, now) });
      if (weather.errors.length) messages.push(...weather.errors.slice(0, 3).map((e) => `weather: ${e}`));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      stages.push({ stage: "weather", status: "failed", detail, seconds: secs(tWea, now) });
      messages.push(`weather: ${detail}`);
    }
  }

  const anyFailed = stages.some((s) => s.status === "failed");
  const status: UpdateReport["status"] = anyFailed ? (sync.status === "failed" ? "failed" : "partial") : "success";
  return { status, stages, sync, context, fetch, ledger, snapshot, weather, message: messages.length ? messages.join("; ") : null };
}
