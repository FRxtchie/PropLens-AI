/**
 * Downloads the nflverse-hosted contextual datasets (Phase 8B, section 1) into a local cache directory.
 *
 * The core statistics import already downloads only changed release files; this extends the same idea to
 * the contextual datasets the app consumes: game market/venue context, injuries, depth charts and snap
 * counts. Change detection uses the release asset's published digest (falling back to size + updated_at),
 * recorded in a small local index, so an unchanged historical file is never downloaded twice.
 *
 * Every dataset is best-effort: a tag the upstream repo does not publish is reported as `not-published`
 * and skipped, never treated as a failure of the whole run. When the cache already holds a valid file and
 * the fetch is skipped or unavailable, the existing file is left in place for the importer to reuse.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { listRelease, download, type ReleaseIndex } from "./source";
import { logger } from "../logger";

export type FetchOutcome = {
  dataset: string;
  action: "downloaded" | "unchanged" | "not-published" | "failed";
  file?: string;
  bytes?: number;
  error?: string;
};
export type FetchResult = { dir: string; indexFile: string; downloaded: number; outcomes: FetchOutcome[] };

type Index = Record<string, { digest: string | null; updatedAt: string; size: number }>;

export type ContextSpec = {
  dataset: string;
  tag: string;
  /** Candidate asset names in preference order; the first published one wins. */
  assets: string[];
  /** Local filename the context importer expects. */
  local: string;
  gunzip?: boolean;
  /** Large self-sufficiency assets (rosters, play-by-play) that a text-only run may defer. */
  bulk?: boolean;
};

/** The nflverse release tags and asset names assumed for each contextual dataset. */
export const CONTEXT_SPECS: ContextSpec[] = [
  { dataset: "games", tag: "schedules", assets: ["games.csv.gz"], local: "games.csv", gunzip: true },
  { dataset: "injuries", tag: "injuries", assets: [], local: "" },
  { dataset: "depth_charts", tag: "depth_charts", assets: [], local: "" },
  { dataset: "snap_counts", tag: "snap_counts", assets: [], local: "" },
  // Bulk, self-sufficiency assets: weekly rosters (Parquet) and the play-by-play the ledger is built from.
  { dataset: "roster_weekly", tag: "weekly_rosters", assets: [], local: "", bulk: true },
  { dataset: "play_by_play", tag: "pbp", assets: [], local: "", bulk: true },
];

/** Season-scoped assets for a single season, in preference order. */
export function seasonSpecs(dataset: string, season: number): { assets: string[]; local: string } {
  switch (dataset) {
    case "injuries":
      return { assets: [`injuries_${season}.csv`], local: `injuries_${season}.csv` };
    case "snap_counts":
      return { assets: [`snap_counts_${season}.csv`], local: `snap_counts_${season}.csv` };
    case "depth_charts":
      return { assets: [`depth_charts_${season}.csv.gz`, `depth_charts_${season}.csv`], local: "" };
    case "roster_weekly":
      return { assets: [`roster_weekly_${season}.parquet`], local: `roster_weekly_${season}.parquet` };
    case "play_by_play":
      return { assets: [`play_by_play_${season}.csv.gz`, `play_by_play_${season}.csv`], local: `play_by_play_${season}.csv.gz` };
    default:
      return { assets: [], local: "" };
  }
}

async function readIndex(file: string): Promise<Index> {
  try { return JSON.parse(await readFile(file, "utf8")) as Index; } catch { return {}; }
}
async function writeIndex(file: string, index: Index): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.partial`;
  await writeFile(tmp, JSON.stringify(index, null, 2));
  await rename(tmp, file);
}

/** Chooses the first published asset for a spec, or null when none exists in the release. */
export function pickAsset(index: ReleaseIndex, assets: string[]): { name: string; meta: NonNullable<ReturnType<ReleaseIndex["get"]>> } | null {
  for (const name of assets) {
    const meta = index.get(name);
    if (meta) return { name, meta };
  }
  return null;
}

/** Skips the download when the release metadata is unchanged since the last fetch. */
export function isUnchanged(stored: Index[string] | undefined, meta: { digest: string | null; updatedAt: Date; size: number }): boolean {
  if (!stored) return false;
  if (meta.digest) return stored.digest === meta.digest;
  return stored.size === meta.size && stored.updatedAt === meta.updatedAt.toISOString();
}

export async function fetchContextSources(opts: { dir: string; seasons: number[]; force?: boolean; includeBulk?: boolean }): Promise<FetchResult> {
  await mkdir(opts.dir, { recursive: true });
  const indexFile = path.join(opts.dir, "_context-fetch-index.json");
  const index = await readIndex(indexFile);
  const outcomes: FetchOutcome[] = [];
  const releases = new Map<string, ReleaseIndex>();
  let downloaded = 0;

  const releaseFor = async (tag: string): Promise<ReleaseIndex | null> => {
    if (!releases.has(tag)) {
      try { releases.set(tag, await listRelease(tag)); }
      catch (err) { logger.warn({ tag, err: err instanceof Error ? err.message : String(err) }, "nflverse context release unavailable"); releases.set(tag, new Map()); }
    }
    return releases.get(tag) ?? null;
  };

  const handle = async (key: string, tag: string, assets: string[], local: string, gunzip: boolean): Promise<void> => {
    const release = await releaseFor(tag);
    const picked = release ? pickAsset(release, assets) : null;
    if (!picked) { outcomes.push({ dataset: key, action: "not-published" }); return; }
    const meta = { digest: picked.meta.digest, updatedAt: picked.meta.updatedAt, size: picked.meta.size };
    if (!opts.force && isUnchanged(index[`${tag}/${picked.name}`], meta)) { outcomes.push({ dataset: key, action: "unchanged", file: local || picked.name }); return; }
    try {
      const { buf, sha256 } = await download(picked.meta.url);
      const body = gunzip ? gunzipSync(buf) : buf;
      const target = path.join(opts.dir, local || picked.name);
      const tmp = `${target}.${process.pid}.partial`;
      await writeFile(tmp, body);
      await rename(tmp, target);
      index[`${tag}/${picked.name}`] = { digest: meta.digest, updatedAt: meta.updatedAt.toISOString(), size: meta.size };
      void sha256;
      downloaded++;
      outcomes.push({ dataset: key, action: "downloaded", file: path.basename(target), bytes: body.byteLength });
    } catch (err) {
      outcomes.push({ dataset: key, action: "failed", file: local || picked.name, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const games = CONTEXT_SPECS.find((s) => s.dataset === "games")!;
  await handle(games.dataset, games.tag, games.assets, games.local, games.gunzip === true);
  for (const spec of CONTEXT_SPECS.filter((s) => s.dataset !== "games" && (opts.includeBulk !== false || !s.bulk))) {
    for (const season of opts.seasons) {
      const { assets, local } = seasonSpecs(spec.dataset, season);
      await handle(`${spec.dataset}_${season}`, spec.tag, assets, local, false);
    }
  }

  await writeIndex(indexFile, index);
  return { dir: opts.dir, indexFile, downloaded, outcomes };
}
