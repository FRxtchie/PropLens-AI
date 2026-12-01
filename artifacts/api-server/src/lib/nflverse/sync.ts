import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  db, pool, nflGamesTable, nflPlayersTable, nflPlayerGameStatsTable, nflPlayerSeasonStatsTable, nflRostersTable, nflSyncFilesTable,
  nflSyncRunsTable, nflTeamGameStatsTable, nflTeamSeasonStatsTable, nflTeamsTable,
} from "@workspace/db";
import { logger } from "../logger";
import { parseCsvRecords } from "./csv";
import { download, listRelease, type AssetMeta, type ReleaseIndex } from "./source";
import {
  currentTeams, parsePlayerGames, parsePlayerSeasons, parsePlayers, parseRoster, parseSchedule, parseTeamGames, parseTeamSeasons, parseTeams,
  ValidationError, type Ctx, type GameRow, type Parsed,
} from "./datasets";

export const FIRST_SEASON = 2020;
const LOCK_KEY = 727_001;
const CHUNK = 400;

export type FileOutcome = {
  file: string; action: "imported" | "unchanged" | "metadata-only" | "not-published" | "failed";
  rows?: number; excluded?: Record<string, number>; error?: string;
};
export type SyncOptions = { trigger: "schedule" | "startup" | "manual" | "cli"; seasons?: number[]; force?: boolean };
export type SyncResult = { runId: number; status: "success" | "failed" | "skipped"; outcomes: FileOutcome[]; consistency: Record<string, unknown>; message?: string };

const releases = new Map<string, Promise<ReleaseIndex>>();
const release = (tag: string) => {
  if (!releases.has(tag)) releases.set(tag, listRelease(tag));
  return releases.get(tag)!;
};

async function chunked<T>(rows: T[], fn: (batch: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += CHUNK) await fn(rows.slice(i, i + CHUNK));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type Job<T> = {
  tag: string; asset: string; alt?: string[]; optional?: boolean;
  parse: (recs: ReturnType<typeof parseCsvRecords>) => Promise<Parsed<T>> | Parsed<T>;
  write: (tx: Tx, parsed: Parsed<T>) => Promise<void>;
};

async function runJob<T>(job: Job<T>, force: boolean): Promise<FileOutcome> {
  let assetName = job.asset;
  let key = `${job.tag}/${assetName}`;
  try {
    const index = await release(job.tag);
    for (const candidate of [job.asset, ...(job.alt ?? [])]) if (index.has(candidate)) { assetName = candidate; break; }
    key = `${job.tag}/${assetName}`;
    const meta: AssetMeta | undefined = index.get(assetName);
    if (!meta) {
      if (job.optional) return { file: key, action: "not-published" };
      throw new Error("asset is not published in the nflverse release");
    }
    const [stored] = await db.select().from(nflSyncFilesTable).where(eq(nflSyncFilesTable.fileKey, key));
    const sameDigest = meta.digest ? stored?.sourceDigest === meta.digest : stored?.sourceUpdatedAt?.getTime() === meta.updatedAt.getTime() && stored?.sourceSize === meta.size;
    const now = new Date();
    if (!force && stored?.lastImportedAt && sameDigest) {
      await db.update(nflSyncFilesTable).set({ lastCheckedAt: now }).where(eq(nflSyncFilesTable.fileKey, key));
      return { file: key, action: "unchanged", rows: stored.rowCount ?? undefined };
    }
    const { buf, sha256 } = await download(meta.url);
    const metaRow = { sourceUpdatedAt: meta.updatedAt, sourceSize: meta.size, sourceDigest: meta.digest, lastCheckedAt: now };
    if (!force && stored?.contentSha256 === sha256 && stored.lastImportedAt) {
      await db.update(nflSyncFilesTable).set(metaRow).where(eq(nflSyncFilesTable.fileKey, key));
      return { file: key, action: "metadata-only", rows: stored.rowCount ?? undefined };
    }
    const parsed = await job.parse(parseCsvRecords(buf, assetName.endsWith(".gz")));
    if (stored?.rowCount && parsed.rows.length < stored.rowCount * 0.9) {
      throw new ValidationError(`New file has ${parsed.rows.length} rows, previously ${stored.rowCount}; refusing a >10% drop`);
    }
    const excludedTotal = Object.values(parsed.excluded).reduce((a, b) => a + b, 0);
    await db.transaction(async (tx) => {
      await job.write(tx, parsed);
      await tx.insert(nflSyncFilesTable).values({ fileKey: key, ...metaRow, contentSha256: sha256, rowCount: parsed.rows.length, excludedRows: excludedTotal, lastImportedAt: now })
        .onConflictDoUpdate({ target: nflSyncFilesTable.fileKey, set: { ...metaRow, contentSha256: sha256, rowCount: parsed.rows.length, excludedRows: excludedTotal, lastImportedAt: now } });
    });
    logger.info({ file: key, rows: parsed.rows.length, excluded: parsed.excluded }, "nflverse file imported");
    return { file: key, action: "imported", rows: parsed.rows.length, excluded: parsed.excluded };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error({ file: key, err: error }, "nflverse file failed; previous data preserved");
    return { file: key, action: "failed", error };
  }
}

async function gamesForSeason(season: number): Promise<Map<string, GameRow>> {
  const rows = await db.select().from(nflGamesTable).where(eq(nflGamesTable.season, season));
  return new Map(rows.map((g) => [g.id, { ...g, gametime: g.gametime } as GameRow]));
}

async function seasonCtx(season: number): Promise<Ctx> {
  const teams = new Set((await db.select({ a: nflTeamsTable.abbr }).from(nflTeamsTable)).map((t) => t.a));
  return { season, teams, games: await gamesForSeason(season) };
}

async function seasonJobs(season: number): Promise<FileOutcome[]> {
  const out: FileOutcome[] = [];
  const ctx = await seasonCtx(season);
  if (!ctx.games.size) return [{ file: `season ${season}`, action: "failed", error: "No schedule rows for this season; schedule import must succeed first" }];
  const force = currentForce;
  const ensurePlayers = async (tx: Tx, rows: { playerId: string; name: string; position: string | null; team: string | null }[]) => {
    const uniq = new Map(rows.map((r) => [r.playerId, r]));
    await chunked([...uniq.values()], (b) => tx.insert(nflPlayersTable).values(b.map((r) => ({ id: r.playerId, name: r.name || r.playerId, position: r.position, latestTeam: r.team, origin: "stats" }))).onConflictDoNothing());
  };
  out.push(await runJob({
    tag: "stats_player", asset: `stats_player_week_${season}.csv.gz`,
    parse: (r) => parsePlayerGames(r, ctx),
    write: async (tx, p) => {
      await tx.delete(nflPlayerGameStatsTable).where(eq(nflPlayerGameStatsTable.season, season));
      await ensurePlayers(tx, p.rows.map((r) => ({ playerId: r.playerId, name: r.name, position: r.position, team: r.team })));
      await chunked(p.rows, (b) => tx.insert(nflPlayerGameStatsTable).values(b.map(({ name: _n, ...r }) => r)));
    },
  }, force));
  out.push(await runJob({
    tag: "stats_team", asset: `stats_team_week_${season}.csv.gz`,
    parse: (r) => parseTeamGames(r, ctx),
    write: async (tx, p) => {
      await tx.delete(nflTeamGameStatsTable).where(eq(nflTeamGameStatsTable.season, season));
      await chunked(p.rows, (b) => tx.insert(nflTeamGameStatsTable).values(b));
    },
  }, force));
  for (const st of ["reg", "post"] as const) {
    const seasonType = st === "reg" ? "REG" : "POST";
    out.push(await runJob({
      tag: "stats_player", asset: `stats_player_${st}_${season}.csv.gz`, optional: st === "post",
      parse: (r) => parsePlayerSeasons(r, ctx, seasonType),
      write: async (tx, p) => {
        await tx.delete(nflPlayerSeasonStatsTable).where(and(eq(nflPlayerSeasonStatsTable.season, season), eq(nflPlayerSeasonStatsTable.seasonType, seasonType)));
        await ensurePlayers(tx, p.rows.map((r) => ({ playerId: r.playerId, name: r.name, position: r.position, team: r.team })));
        await chunked(p.rows, (b) => tx.insert(nflPlayerSeasonStatsTable).values(b.map(({ name: _n, ...r }) => r)));
      },
    }, force));
    out.push(await runJob({
      tag: "stats_team", asset: `stats_team_${st}_${season}.csv.gz`, optional: st === "post",
      parse: (r) => parseTeamSeasons(r, ctx, seasonType),
      write: async (tx, p) => {
        await tx.delete(nflTeamSeasonStatsTable).where(and(eq(nflTeamSeasonStatsTable.season, season), eq(nflTeamSeasonStatsTable.seasonType, seasonType)));
        await chunked(p.rows, (b) => tx.insert(nflTeamSeasonStatsTable).values(b));
      },
    }, force));
  }
  out.push(await runJob({
    tag: "rosters", asset: `roster_${season}.csv.gz`, alt: [`roster_${season}.csv`],
    parse: (r) => parseRoster(r, ctx),
    write: async (tx, p) => {
      await tx.delete(nflRostersTable).where(eq(nflRostersTable.season, season));
      await chunked(p.rows, (b) => tx.insert(nflRostersTable).values(b));
    },
  }, force));
  return out;
}

let currentForce = false;

async function consistency(season: number) {
  const r = await db.execute(sql`
    with p as (
      select game_id, team,
        sum((stats->>'passing_yards')::numeric) py, sum((stats->>'rushing_yards')::numeric) ry, sum((stats->>'receiving_yards')::numeric) cy
      from nfl_player_game_stats where season = ${season} group by 1, 2)
    select count(*)::int as compared,
      count(*) filter (where coalesce((t.stats->>'passing_yards')::numeric,0) <> coalesce(p.py,0)
        or coalesce((t.stats->>'rushing_yards')::numeric,0) <> coalesce(p.ry,0)
        or coalesce((t.stats->>'receiving_yards')::numeric,0) <> coalesce(p.cy,0))::int as mismatched
    from nfl_team_game_stats t join p using (game_id, team) where t.season = ${season}`);
  const row = r.rows[0] as { compared: number; mismatched: number } | undefined;
  const orphan = await db.execute(sql`
    select count(*)::int as n from nfl_team_game_stats t
    join nfl_games g on g.id = t.game_id where t.season = ${season} and g.home_score is null`);
  return { compared: row?.compared ?? 0, mismatched: row?.mismatched ?? 0, teamRowsForUnplayedGames: (orphan.rows[0] as { n: number }).n };
}

export async function latestCompletedGame() {
  const [g] = await db.select({ id: nflGamesTable.id, gameday: nflGamesTable.gameday, gametime: nflGamesTable.gametime, season: nflGamesTable.season, week: nflGamesTable.week, away: nflGamesTable.awayTeam, home: nflGamesTable.homeTeam, awayScore: nflGamesTable.awayScore, homeScore: nflGamesTable.homeScore })
    .from(nflGamesTable).where(isNotNull(nflGamesTable.homeScore)).orderBy(desc(nflGamesTable.gameday), desc(nflGamesTable.gametime)).limit(1);
  return g;
}

export async function runSync(opts: SyncOptions): Promise<SyncResult> {
  const client = await pool.connect();
  let runId = 0;
  try {
    const { rows } = await client.query("select pg_try_advisory_lock($1) as ok", [LOCK_KEY]);
    if (!rows[0].ok) return { runId: 0, status: "skipped", outcomes: [], consistency: {}, message: "Another synchronization is already running" };
    await db.update(nflSyncRunsTable).set({ status: "failed", finishedAt: new Date(), error: "Interrupted (process stopped before completion)" })
      .where(eq(nflSyncRunsTable.status, "running")); // we hold the advisory lock, so any other "running" row belongs to a dead process
    const [run] = await db.insert(nflSyncRunsTable).values({ trigger: opts.trigger, status: "running" }).returning({ id: nflSyncRunsTable.id });
    runId = run!.id;
    releases.clear();
    currentForce = !!opts.force;
    const outcomes: FileOutcome[] = [];
    const consistencyBySeason: Record<string, unknown> = {};

    // Reference data first: schedule defines which games, seasons and teams are valid.
    outcomes.push(await runJob({
      tag: "schedules", asset: "games.csv.gz",
      parse: (r) => parseSchedule(r),
      write: async (tx, p) => {
        await tx.delete(nflGamesTable).where(inArray(nflGamesTable.season, [...new Set(p.rows.map((g) => g.season))]));
        await chunked(p.rows, (b) => tx.insert(nflGamesTable).values(b));
      },
    }, currentForce));
    const sched = outcomes[0]!;
    if (sched.action !== "failed") {
      const latestSeason = (await db.select({ s: sql<number>`max(${nflGamesTable.season})` }).from(nflGamesTable))[0]?.s;
      if (latestSeason) {
        const teamSet = new Set((await db.select().from(nflGamesTable).where(eq(nflGamesTable.season, latestSeason))).flatMap((g) => [g.homeTeam, g.awayTeam]));
        outcomes.push(await runJob({
          tag: "teams", asset: "teams_colors_logos.csv.gz",
          parse: (r) => parseTeams(r, teamSet),
          write: async (tx, p) => { await chunked(p.rows, (b) => tx.insert(nflTeamsTable).values(b).onConflictDoUpdate({ target: nflTeamsTable.abbr, set: { name: sql`excluded.name`, nick: sql`excluded.nick`, conference: sql`excluded.conference`, division: sql`excluded.division`, color: sql`excluded.color`, logo: sql`excluded.logo` } })); },
        }, currentForce));
      }
    }
    outcomes.push(await runJob({
      tag: "players", asset: "players.csv.gz",
      parse: (r) => parsePlayers(r),
      write: async (tx, p) => {
        await chunked(p.rows, (b) => tx.insert(nflPlayersTable).values(b).onConflictDoUpdate({
          target: nflPlayersTable.id,
          set: { name: sql`excluded.name`, firstName: sql`excluded.first_name`, lastName: sql`excluded.last_name`, position: sql`excluded.position`, positionGroup: sql`excluded.position_group`, latestTeam: sql`excluded.latest_team`, status: sql`excluded.status`, headshot: sql`excluded.headshot`, birthDate: sql`excluded.birth_date`, college: sql`excluded.college`, height: sql`excluded.height`, weight: sql`excluded.weight`, rookieSeason: sql`excluded.rookie_season`, lastSeason: sql`excluded.last_season`, jersey: sql`excluded.jersey`, origin: sql`excluded.origin` },
        }));
      },
    }, currentForce));

    const dbSeasons = (await db.selectDistinct({ s: nflGamesTable.season }).from(nflGamesTable)).map((r) => r.s).sort((a, b) => b - a);
    const wanted = (opts.seasons?.length ? opts.seasons : dbSeasons).filter((s) => s >= FIRST_SEASON && dbSeasons.includes(s));
    for (const season of wanted) { // newest first: current season is imported and checked before history
      const res = await seasonJobs(season);
      outcomes.push(...res);
      if (res.some((o) => o.action === "imported" || o.action === "metadata-only")) consistencyBySeason[season] = await consistency(season);
    }

    const failed = outcomes.filter((o) => o.action === "failed");
    const last = await latestCompletedGame();
    const status = failed.length ? "failed" : "success";
    await db.update(nflSyncRunsTable).set({
      status, finishedAt: new Date(), seasons: wanted.join(","), latestGameId: last?.id ?? null, latestGameDate: last?.gameday ?? null,
      error: failed.length ? failed.map((f) => `${f.file}: ${f.error}`).join(" | ").slice(0, 4000) : null,
      summary: { outcomes, consistency: consistencyBySeason },
    }).where(eq(nflSyncRunsTable.id, runId));
    return { runId, status, outcomes, consistency: consistencyBySeason };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.error({ err: error }, "nflverse sync crashed");
    if (runId) await db.update(nflSyncRunsTable).set({ status: "failed", finishedAt: new Date(), error }).where(eq(nflSyncRunsTable.id, runId));
    return { runId, status: "failed", outcomes: [], consistency: {}, message: error };
  } finally {
    try { await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]); } finally { client.release(); }
  }
}
