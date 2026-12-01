import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { BadgeCheck, FlaskConical, RefreshCw } from "lucide-react";
import { useGetPlayerProfile, getGetPlayerProfileQueryKey, type PlayerProfile, type StatDef, type StatGroup } from "@workspace/api-client-react";
import { PageHead } from "@/components/shell";
import { Empty, Panel } from "@/components/research";
import { PlayerPicker } from "@/components/player-picker";
import { Skeleton } from "@/components/ui/skeleton";
import { fmt, fmtInt, useResearch } from "@/lib/research-context";

const cell = (v: number | null | undefined) => (v == null ? "—" : fmtInt(v));

function sourceMatch(profile: PlayerProfile, defs: StatDef[]) {
  const src = profile.sourceSeason;
  if (!src) return null;
  let compared = 0, differ = 0;
  for (const d of defs) {
    if (d.agg !== "sum") continue;
    const mine = profile.season[d.key]?.total, theirs = src[d.key];
    if (mine == null || theirs == null) continue;
    compared++;
    if (Math.abs(mine - theirs) > 0.05) differ++;
  }
  return { compared, differ };
}

function Totals({ profile, group }: { profile: PlayerProfile; group: StatGroup }) {
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-[13px]" data-testid="table-player-totals">
        <thead><tr className="label-xs text-left">{["Statistic", "Season total", "Per game", "Last 5 avg", "Last 10 avg", "Best game", "Games"].map((h, i) => <th key={h} className={`font-normal px-2 py-2 border-b border-border ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
        <tbody>
          {group.stats.map((d) => {
            const s = profile.season[d.key], l5 = profile.last5[d.key], l10 = profile.last10[d.key];
            const sum = d.agg === "sum";
            return (
              <tr key={d.key} className="border-b border-border/50" data-testid={`row-stat-${d.key}`}>
                <td className="px-2 py-2">{d.label}{!sum && <span className="text-[10px] text-muted-foreground ml-1">(best game, not summed)</span>}</td>
                <td className="px-2 tnum text-right font-bold">{sum ? cell(s?.total) : "—"}</td>
                <td className="px-2 tnum text-right">{sum ? fmt(s?.average, 2) : "—"}</td>
                <td className="px-2 tnum text-right">{sum ? fmt(l5?.average, 2) : "—"}</td>
                <td className="px-2 tnum text-right">{sum ? fmt(l10?.average, 2) : "—"}</td>
                <td className="px-2 tnum text-right text-muted-foreground">{cell(s?.max)}</td>
                <td className="px-2 tnum text-right text-muted-foreground">{s?.count ?? 0}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GameTable({ profile, group }: { profile: PlayerProfile; group: StatGroup }) {
  const games = [...profile.games].reverse();
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-[13px]" data-testid="table-player-games">
        <thead><tr className="label-xs text-left">
          {["Date", "Wk", "Opponent", "Result"].map((h) => <th key={h} className="font-normal px-2 py-2 border-b border-border whitespace-nowrap">{h}</th>)}
          {group.stats.map((d) => <th key={d.key} className="font-normal px-2 py-2 border-b border-border text-right whitespace-nowrap">{d.label}</th>)}
        </tr></thead>
        <tbody>
          {games.map((g) => (
            <tr key={g.gameId} className="border-b border-border/50" data-testid={`row-pgame-${g.gameId}`}>
              <td className="px-2 py-2 tnum text-muted-foreground whitespace-nowrap">{g.date}</td>
              <td className="px-2 tnum">{g.seasonType === "POST" ? "P" : ""}{g.week}</td>
              <td className="px-2 whitespace-nowrap">{g.home ? "vs" : "@"} {g.opponent}</td>
              <td className="px-2 tnum whitespace-nowrap"><span className={g.result === "W" ? "text-primary" : g.result === "L" ? "text-[hsl(4_86%_66%)]" : ""}>{g.result ?? "—"}</span> <span className="text-muted-foreground">{g.teamScore}-{g.opponentScore}</span></td>
              {group.stats.map((d) => <td key={d.key} className="px-2 tnum text-right">{cell(g.stats[d.key])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CareerTable({ profile, group }: { profile: PlayerProfile; group: StatGroup }) {
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-[13px]" data-testid="table-player-career">
        <thead><tr className="label-xs text-left">
          {["Season", "Team", "GP"].map((h) => <th key={h} className="font-normal px-2 py-2 border-b border-border">{h}</th>)}
          {group.stats.map((d) => <th key={d.key} className="font-normal px-2 py-2 border-b border-border text-right whitespace-nowrap">{d.label}</th>)}
        </tr></thead>
        <tbody>
          {profile.career.map((c) => (
            <tr key={`${c.season}${c.seasonType}`} className="border-b border-border/50">
              <td className="px-2 py-2 tnum whitespace-nowrap">{c.season}{c.seasonType === "POST" ? " playoffs" : ""}</td>
              <td className="px-2">{c.team ? <Link href={`/teams/${c.team}`} className="hover:text-primary">{c.team}</Link> : "—"}</td>
              <td className="px-2 tnum">{c.games}</td>
              {group.stats.map((d) => <td key={d.key} className="px-2 tnum text-right">{cell(c.totals[d.key])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Profile({ id }: { id: string }) {
  const [sel, setSel] = useState<{ season?: number; seasonType?: "REG" | "POST" }>({});
  const [groupKey, setGroupKey] = useState<string>("");
  const { selectPlayer } = useResearch();
  const [, nav] = useLocation();
  useEffect(() => { setSel({}); setGroupKey(""); }, [id]);
  const params = { id, ...sel };
  const { data: p, isLoading, isError, refetch } = useGetPlayerProfile(params, { query: { queryKey: getGetPlayerProfileQueryKey(params), placeholderData: (prev) => (prev?.player.id === id ? prev : undefined) } });
  const group = useMemo(() => {
    if (!p) return undefined;
    const withData = p.groups.filter((g) => g.stats.some((d) => (p.season[d.key]?.total ?? p.season[d.key]?.max ?? 0) !== 0));
    return p.groups.find((g) => g.key === groupKey) ?? withData[0] ?? p.groups[0];
  }, [p, groupKey]);
  if (isLoading) return <div className="space-y-4"><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></div>;
  if (isError || !p) return <Empty title="Player not available" body="This player has no game statistics in the database, or the service did not respond." action={<button className="btn-o" onClick={() => refetch()}><RefreshCw className="h-4 w-4" /> Retry</button>} />;
  const { player } = p;
  const match = group ? sourceMatch(p, group.stats) : null;
  const value = `${p.selection.season}|${p.selection.seasonType}`;
  return (
    <div className="space-y-5">
      <section className="panel p-4 md:p-5 rise flex flex-wrap items-center gap-5">
        {player.headshot ? <img src={player.headshot} alt="" className="h-20 w-20 rounded-xl object-cover bg-muted" /> : <div className="h-20 w-20 rounded-xl bg-muted" />}
        <div className="min-w-0 flex-1">
          <div className="label-xs">{[player.position, player.team].filter(Boolean).join(" · ")}{player.jersey ? ` · #${player.jersey}` : ""}</div>
          <h2 className="font-display text-3xl font-extrabold leading-tight" data-testid="text-player-name">{player.name}</h2>
          <div className="text-xs text-muted-foreground mt-1">{[player.college, player.height && player.weight ? `${player.height} in, ${player.weight} lb` : null, player.rookieSeason ? `Rookie ${player.rookieSeason}` : null].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label><div className="label-xs mb-1.5">Season</div>
            <select className="ctl" value={value} data-testid="select-profile-season"
              onChange={(e) => { const [s, t] = e.target.value.split("|"); setSel({ season: Number(s), seasonType: t as "REG" | "POST" }); }}>
              {p.seasons.map((s) => <option key={`${s.season}|${s.seasonType}`} value={`${s.season}|${s.seasonType}`}>{s.season} {s.seasonType === "POST" ? "playoffs" : "regular season"} · {s.games} GP{s.team ? ` · ${s.team}` : ""}</option>)}
            </select></label>
          <button className="btn-o" onClick={() => { selectPlayer(id); nav("/research"); }} data-testid="button-research-player"><FlaskConical className="h-4 w-4" /> Research lines</button>
        </div>
      </section>

      <div className="flex flex-wrap gap-1.5" data-testid="group-tabs">
        {p.groups.map((g) => <span key={g.key} className="chip" data-on={group?.key === g.key} onClick={() => setGroupKey(g.key)} data-testid={`chip-group-${g.key}`}>{g.label}</span>)}
      </div>

      {group && (<>
        <Panel kicker={`${p.selection.season} ${p.selection.seasonType === "POST" ? "playoffs" : "regular season"}`} title={`${group.label}: totals and averages`}
          right={match && match.compared > 0 ? (
            <span className={`inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider ${match.differ ? "text-[hsl(38_95%_65%)]" : "text-primary"}`} data-testid="badge-source-match">
              <BadgeCheck className="h-3.5 w-3.5" />{match.differ ? `${match.differ} of ${match.compared} differ from nflverse season file` : `Matches nflverse season file (${match.compared} stats)`}
            </span>) : undefined}>
          <Totals profile={p} group={group} />
          <p className="text-[11px] text-muted-foreground mt-3">Per-game averages divide by games in which the player has a statistics row ({p.season[group.stats[0]!.key]?.count ?? 0} here), not by team games. Last 5 and last 10 are taken within the selected season. A dash means the source reports no value; 0 is a real zero.</p>
        </Panel>
        <Panel kicker="Game by game" title={`${group.label} log`}><GameTable profile={p} group={group} /></Panel>
        <Panel kicker="History" title={`${group.label} by season`}><CareerTable profile={p} group={group} /></Panel>
      </>)}
      <p className="text-[11px] text-muted-foreground">{p.source}</p>
    </div>
  );
}

export default function PlayersPage() {
  const params = useParams<{ id?: string }>();
  const [, nav] = useLocation();
  const { player, status } = useResearch();
  return (
    <>
      <PageHead kicker="NFL player stats" title="Look up any player" sub={`Season totals, per-game averages, recent form and game logs for every player with game statistics since 2020.${status?.currentSeason ? ` Current season: ${status.currentSeason}.` : ""}`} />
      <div className="panel p-3 md:p-4 mb-5 rise max-w-xl">
        <div className="label-xs mb-1.5">Search players</div>
        <PlayerPicker onPick={(p) => nav(`/players/${p.id}`)} testid="input-player-lookup" placeholder="Try “Mahomes”, “Barkley”, “Garrett”…" />
      </div>
      {params.id ? <Profile id={params.id} /> : (
        <Empty title="Search for a player" body="Type a name above. Quarterbacks, runners, receivers, defenders and kickers are all included."
          action={player ? <Link href={`/players/${player.id}`} className="btn-o" data-testid="link-current-player">Open {player.name}</Link> : undefined} />
      )}
    </>
  );
}
