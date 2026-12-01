import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { RefreshCw } from "lucide-react";
import {
  useListTeams, getListTeamsQueryKey, useGetTeamPage, getGetTeamPageQueryKey, useGetStandings, getGetStandingsQueryKey,
  type Record as TeamRecord, type TeamInfo, type TeamPage, type StatLine, type Standings,
} from "@workspace/api-client-react";
import { PageHead } from "@/components/shell";
import { Empty, Panel } from "@/components/research";
import { Skeleton } from "@/components/ui/skeleton";
import { fmt, fmtInt, useResearch } from "@/lib/research-context";

const rec = (r: { wins: number; losses: number; ties: number }) => `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}`;
const pct = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(3).replace(/^0/, ""));
const ord = (n: number | null | undefined) => (n == null ? "—" : `${n}${["th", "st", "nd", "rd"][(n % 100 >> 3) ^ 1 && n % 10 < 4 ? n % 10 : 0]}`);

const OFFENSE_ROWS: [string, string][] = [
  ["points", "Points"], ["total_yards", "Total yards"], ["net_passing_yards", "Net passing yards"], ["passing_yards", "Passing yards (gross)"], ["rushing_yards", "Rushing yards"],
  ["passing_tds", "Passing TDs"], ["rushing_tds", "Rushing TDs"], ["completions", "Completions"], ["attempts", "Pass attempts"], ["carries", "Carries"],
  ["sacks_suffered", "Sacks taken"], ["passing_interceptions", "Interceptions thrown"], ["turnovers", "Turnovers lost"],
  ["passing_first_downs", "Passing first downs"], ["rushing_first_downs", "Rushing first downs"], ["penalties", "Penalties"], ["penalty_yards", "Penalty yards"],
];
const ALLOWED_ROWS: [string, string][] = [
  ["points", "Points allowed"], ["total_yards", "Total yards allowed"], ["net_passing_yards", "Net passing yards allowed"], ["passing_yards", "Passing yards allowed (gross)"],
  ["rushing_yards", "Rushing yards allowed"], ["passing_tds", "Passing TDs allowed"], ["rushing_tds", "Rushing TDs allowed"],
  ["def_sacks", "Sacks"], ["def_interceptions", "Interceptions"], ["def_fumbles_forced", "Forced fumbles"], ["def_tackles_for_loss", "Tackles for loss"],
  ["def_qb_hits", "QB hits"], ["def_pass_defended", "Passes defended"], ["def_tds", "Defensive TDs"], ["def_safeties", "Safeties"],
];

function Logo({ t, size = 40 }: { t: TeamInfo; size?: number }) {
  return t.logo ? <img src={t.logo} alt="" style={{ height: size, width: size }} className="object-contain" loading="lazy" /> : <div style={{ height: size, width: size }} className="rounded bg-muted" />;
}

function TeamPicker() {
  const { currentSeason } = useResearch();
  const params = { season: currentSeason ?? undefined };
  const { data = [], isLoading, isError, refetch } = useListTeams(params, { query: { queryKey: getListTeamsQueryKey(params), enabled: currentSeason != null } });
  if (isError) return <Empty title="Teams unavailable" body="The team list did not load." action={<button className="btn-o" onClick={() => refetch()}><RefreshCw className="h-4 w-4" /> Retry</button>} />;
  if (isLoading || !data.length) return <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>;
  const divisions = [...new Set(data.map((d) => d.team.division))].sort();
  return (
    <div className="space-y-5">
      {divisions.map((d) => (
        <div key={d}>
          <div className="label-xs mb-2">{d}</div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {data.filter((x) => x.team.division === d).sort((a, b) => (b.record.winPct ?? 0) - (a.record.winPct ?? 0)).map((x) => (
              <Link key={x.team.abbr} href={`/teams/${x.team.abbr}`} data-testid={`card-team-${x.team.abbr}`} className="panel p-3 flex items-center gap-3 hover:border-primary/50 transition-colors rise">
                <Logo t={x.team} />
                <div className="min-w-0"><div className="font-display font-semibold truncate">{x.team.name}</div>
                  <div className="tnum text-xs text-muted-foreground">{currentSeason}: {rec(x.record)} · {x.record.pointsFor}-{x.record.pointsAgainst}</div></div>
              </Link>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function StatRows({ rows, totals, perGame, games }: { rows: [string, string][]; totals: StatLine; perGame: StatLine; games: number }) {
  return (
    <table className="w-full text-[13px]">
      <thead><tr className="label-xs text-left"><th className="font-normal px-2 py-2 border-b border-border">Statistic</th><th className="font-normal px-2 py-2 border-b border-border text-right">Total</th><th className="font-normal px-2 py-2 border-b border-border text-right">Per game</th></tr></thead>
      <tbody>
        {rows.map(([k, label]) => (totals[k] === undefined && perGame[k] === undefined) ? null : (
          <tr key={k} className="border-b border-border/50" data-testid={`row-team-${k}`}>
            <td className="px-2 py-1.5">{label}</td><td className="px-2 tnum text-right font-bold">{fmtInt(totals[k])}</td><td className="px-2 tnum text-right">{fmt(perGame[k], 1)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr><td colSpan={3} className="px-2 pt-2 text-[11px] text-muted-foreground">{games} games with team statistics</td></tr></tfoot>
    </table>
  );
}

function Team({ abbr }: { abbr: string }) {
  const [sel, setSel] = useState<{ season?: number; seasonType?: "REG" | "POST" }>({});
  useEffect(() => setSel({}), [abbr]);
  const params = { abbr, ...sel };
  const { data: t, isLoading, isError, refetch } = useGetTeamPage(params, { query: { queryKey: getGetTeamPageQueryKey(params), placeholderData: (prev) => (prev?.team.abbr === abbr ? prev : undefined) } });
  const season = t?.selection.season;
  const sp = { season };
  const { data: standings } = useGetStandings(sp, { query: { queryKey: getGetStandingsQueryKey(sp), enabled: season != null } });
  if (isLoading) return <div className="space-y-4"><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></div>;
  if (isError || !t) return <Empty title="Team not available" body="The team page did not load." action={<button className="btn-o" onClick={() => refetch()}><RefreshCw className="h-4 w-4" /> Retry</button>} />;
  return <TeamBody t={t} standings={standings} onSel={setSel} />;
}

function Tile({ label, value, sub, testid }: { label: string; value: string; sub?: string; testid?: string }) {
  return (
    <div className="rounded-xl border border-border bg-background/40 p-3">
      <div className="label-xs">{label}</div>
      <div className="tnum text-2xl font-bold mt-1" data-testid={testid}>{value}</div>
      {sub && <div className="tnum text-[11px] text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}

function TeamBody({ t, standings, onSel }: { t: TeamPage; standings: Standings | undefined; onSel: (s: { season?: number; seasonType?: "REG" | "POST" }) => void }) {
  const r: TeamRecord = t.record;
  const type = t.selection.seasonType;
  const div = standings?.divisions.find((d) => d.conference === t.team.conference && d.division === t.team.division);
  return (
    <div className="space-y-5">
      <section className="panel p-4 md:p-5 rise flex flex-wrap items-center gap-5" style={t.team.color ? { borderColor: `${t.team.color}66` } : undefined}>
        <Logo t={t.team} size={72} />
        <div className="flex-1 min-w-0">
          <div className="label-xs">{t.team.division}</div>
          <h2 className="font-display text-3xl font-extrabold leading-tight" data-testid="text-team-name">{t.team.name}</h2>
          <div className="tnum text-sm text-muted-foreground mt-1">{t.selection.season} {type === "POST" ? "playoffs" : "regular season"}: <b className="text-foreground" data-testid="text-team-record">{rec(r)}</b>{type === "REG" && t.divisionRank ? ` · ${ord(t.divisionRank)} in division · ${ord(t.conferenceRank)} in conference` : ""}</div>
        </div>
        <div className="flex gap-3 items-end">
          <label><div className="label-xs mb-1.5">Season</div>
            <select className="ctl" value={t.selection.season} onChange={(e) => onSel({ season: Number(e.target.value), seasonType: type })} data-testid="select-team-season">
              {t.seasons.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
          <div className="flex gap-1.5 pb-1">
            <button type="button" className="chip" aria-pressed={type === "REG"} data-on={type === "REG"} onClick={() => onSel({ season: t.selection.season, seasonType: "REG" })} data-testid="chip-team-REG">Regular</button>
            <button type="button" className="chip" aria-pressed={type === "POST"} data-on={type === "POST"} onClick={() => onSel({ season: t.selection.season, seasonType: "POST" })} data-testid="chip-team-POST">Playoffs</button>
          </div>
        </div>
      </section>

      {r.games === 0 ? <Empty title="No completed games" body={`${t.team.name} has no completed ${type === "POST" ? "playoff" : "regular-season"} games in ${t.selection.season}.`} /> : (<>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2.5">
          <Tile label="Record" value={rec(r)} sub={`${r.games} games`} />
          <Tile label="Win %" value={pct(r.winPct)} />
          <Tile label="Points for" value={String(r.pointsFor)} sub={`${fmt(r.pointsFor / r.games)} / game`} />
          <Tile label="Points against" value={String(r.pointsAgainst)} sub={`${fmt(r.pointsAgainst / r.games)} / game`} />
          <Tile label="Differential" value={`${r.pointsFor - r.pointsAgainst > 0 ? "+" : ""}${r.pointsFor - r.pointsAgainst}`} />
          <Tile label="Home" value={rec(r.home)} />
          <Tile label="Away" value={rec(r.away)} />
          <Tile label="Division" value={rec(r.division)} />
        </div>

        <div className="grid lg:grid-cols-2 gap-5">
          <Panel kicker="Per game across the league" title="Rankings">
            <table className="w-full text-[13px]"><tbody>
              {t.rankings.map((k) => (
                <tr key={k.label} className="border-b border-border/50" data-testid={`row-rank-${k.side}-${k.key}`}>
                  <td className="px-2 py-1.5">{k.label}</td><td className="px-2 tnum text-right">{fmt(k.value, 1)}</td>
                  <td className="px-2 tnum text-right font-bold text-primary whitespace-nowrap">{k.rank ? `${ord(k.rank)} of ${k.of}` : "—"}</td>
                </tr>))}
            </tbody></table>
            <p className="text-[11px] text-muted-foreground mt-3">Offense: 1st is the highest. Defense: 1st is the fewest allowed. Ranked among teams with completed {type === "POST" ? "playoff" : "regular-season"} games this season.</p>
          </Panel>
          <Panel kicker={`${t.selection.season} ${t.team.division}`} title="Division standings">
            {!div ? <Skeleton className="h-40" /> : (
              <table className="w-full text-[13px]"><thead><tr className="label-xs text-left">{["Team", "W-L-T", "Pct", "PF", "PA"].map((h, i) => <th key={h} className={`font-normal px-2 py-2 border-b border-border ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>{div.teams.map((x) => (
                  <tr key={x.team.abbr} className={`border-b border-border/50 ${x.team.abbr === t.team.abbr ? "bg-primary/10" : ""}`}>
                    <td className="px-2 py-2"><Link href={`/teams/${x.team.abbr}`} className="inline-flex items-center gap-2 hover:text-primary"><Logo t={x.team} size={20} />{x.team.name}</Link></td>
                    <td className="px-2 tnum text-right">{rec(x.record)}</td><td className="px-2 tnum text-right">{pct(x.record.winPct)}</td>
                    <td className="px-2 tnum text-right">{x.record.pointsFor}</td><td className="px-2 tnum text-right">{x.record.pointsAgainst}</td></tr>))}</tbody></table>)}
            {standings && <p className="text-[11px] text-muted-foreground mt-3">{standings.note}</p>}
          </Panel>
        </div>

        <Panel kicker={`Last ${t.recent.window} completed games`} title="Recent form vs season-long">
          <table className="w-full text-[13px]">
            <thead><tr className="label-xs text-left"><th className="font-normal px-2 py-2 border-b border-border">Metric</th><th className="font-normal px-2 py-2 border-b border-border text-right">Recent</th><th className="font-normal px-2 py-2 border-b border-border text-right">Recent rank</th><th className="font-normal px-2 py-2 border-b border-border text-right">Season rank</th></tr></thead>
            <tbody>{t.recent.rankings.map((k) => {
              const season = t.rankings.find((s) => s.label === k.label);
              return (
                <tr key={k.label} className="border-b border-border/50" data-testid={`row-recent-${k.side}-${k.key}`}>
                  <td className="px-2 py-1.5">{k.label}</td>
                  <td className="px-2 tnum text-right">{fmt(k.value, 1)}</td>
                  <td className="px-2 tnum text-right font-bold text-primary whitespace-nowrap">{k.rank ? `${ord(k.rank)} of ${k.of}` : "—"}</td>
                  <td className="px-2 tnum text-right text-muted-foreground whitespace-nowrap">{season?.rank ? `${ord(season.rank)} of ${season.of}` : "—"}</td>
                </tr>
              );
            })}</tbody>
          </table>
          <p className="text-[11px] text-muted-foreground mt-3">{t.recent.note} {t.recent.games} completed {type === "POST" ? "playoff" : "regular-season"} game(s) in the window.</p>
        </Panel>

        <div className="grid lg:grid-cols-2 gap-5">
          <Panel kicker="Offense" title="What the team produced"><StatRows rows={OFFENSE_ROWS} totals={t.offense.totals} perGame={t.offense.perGame} games={t.offense.games} /></Panel>
          <Panel kicker="Defense" title="What the team allowed and made">
            <StatRows rows={ALLOWED_ROWS} totals={t.defense.totals} perGame={t.defense.perGame} games={t.defense.games} />
          </Panel>
        </div>
        <p className="text-[11px] text-muted-foreground -mt-2">Yards allowed are the opponents’ statistics in the same games. Total yards = net passing (gross passing yards minus sack yards) plus rushing. Turnovers = interceptions thrown plus fumbles lost.</p>
      </>)}

      <Panel kicker="Schedule and results" title={`${t.selection.season} schedule`}>
        <div className="overflow-x-auto -mx-1"><table className="w-full text-[13px]" data-testid="table-team-schedule">
          <thead><tr className="label-xs text-left">{["Date", "Wk", "Opponent", "Result", "Score"].map((h) => <th key={h} className="font-normal px-2 py-2 border-b border-border">{h}</th>)}</tr></thead>
          <tbody>{t.schedule.map((g) => (
            <tr key={g.gameId} className="border-b border-border/50">
              <td className="px-2 py-2 tnum text-muted-foreground whitespace-nowrap">{g.date}</td><td className="px-2 tnum">{g.seasonType === "POST" ? "P" : ""}{g.week}</td>
              <td className="px-2"><Link href={`/teams/${g.opponent}`} className="hover:text-primary">{g.home ? "vs" : "@"} {g.opponent}</Link></td>
              <td className="px-2 tnum"><span className={g.result === "W" ? "text-primary" : g.result === "L" ? "text-[hsl(4_86%_66%)]" : "text-muted-foreground"}>{g.completed ? g.result : "Scheduled"}</span></td>
              <td className="px-2 tnum">{g.completed ? `${g.teamScore}-${g.opponentScore}` : "—"}</td>
            </tr>))}</tbody></table></div>
      </Panel>

      {t.games.length > 0 && (
        <Panel kicker="Game by game" title="Team statistics by game">
          <div className="overflow-x-auto -mx-1"><table className="w-full text-[13px]" data-testid="table-team-games">
            <thead><tr className="label-xs text-left">
              {["Date", "Opp", "Res", "PF", "PA", "Tot yds", "Net pass", "Rush", "TO", "Tot yds alw.", "Net pass alw.", "Rush alw.", "Sacks"].map((h, i) => <th key={h} className={`font-normal px-2 py-2 border-b border-border whitespace-nowrap ${i > 2 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{[...t.games].reverse().map((g) => (
              <tr key={g.gameId} className="border-b border-border/50">
                <td className="px-2 py-2 tnum text-muted-foreground whitespace-nowrap">{g.date}</td><td className="px-2 whitespace-nowrap">{g.home ? "vs" : "@"} {g.opponent}</td>
                <td className="px-2 tnum"><span className={g.result === "W" ? "text-primary" : g.result === "L" ? "text-[hsl(4_86%_66%)]" : ""}>{g.result}</span></td>
                <td className="px-2 tnum text-right">{g.teamScore}</td><td className="px-2 tnum text-right">{g.opponentScore}</td>
                <td className="px-2 tnum text-right">{fmtInt(g.stats.total_yards)}</td><td className="px-2 tnum text-right">{fmtInt(g.stats.net_passing_yards)}</td><td className="px-2 tnum text-right">{fmtInt(g.stats.rushing_yards)}</td><td className="px-2 tnum text-right">{fmtInt(g.stats.turnovers)}</td>
                <td className="px-2 tnum text-right">{fmtInt(g.allowed.total_yards)}</td><td className="px-2 tnum text-right">{fmtInt(g.allowed.net_passing_yards)}</td><td className="px-2 tnum text-right">{fmtInt(g.allowed.rushing_yards)}</td>
                <td className="px-2 tnum text-right">{fmtInt(g.stats.def_sacks)}</td>
              </tr>))}</tbody></table></div>
        </Panel>
      )}

      <Panel kicker="History" title="Season-by-season record">
        <div className="overflow-x-auto -mx-1"><table className="w-full text-[13px]" data-testid="table-team-history">
          <thead><tr className="label-xs text-left">{["Season", "Record", "Pct", "PF", "PA", "Div. finish", "Playoffs"].map((h) => <th key={h} className="font-normal px-2 py-2 border-b border-border">{h}</th>)}</tr></thead>
          <tbody>{t.history.map((h) => (
            <tr key={h.season} className="border-b border-border/50">
              <td className="px-2 py-2 tnum">{h.season}</td><td className="px-2 tnum">{h.record.games ? rec(h.record) : "—"}</td><td className="px-2 tnum">{pct(h.record.winPct)}</td>
              <td className="px-2 tnum">{h.record.games ? h.record.pointsFor : "—"}</td><td className="px-2 tnum">{h.record.games ? h.record.pointsAgainst : "—"}</td>
              <td className="px-2 tnum">{ord(h.divisionRank)}</td><td className="px-2 tnum">{h.playoffs ? rec(h.playoffs) : "—"}</td>
            </tr>))}</tbody></table></div>
        <p className="text-[11px] text-muted-foreground mt-3">{t.source}</p>
      </Panel>
    </div>
  );
}

export default function TeamsPage() {
  const params = useParams<{ abbr?: string }>();
  const [, nav] = useLocation();
  const { currentSeason } = useResearch();
  return (
    <>
      <PageHead kicker="NFL team stats" title="All 32 teams" sub={`Record, standings, offense, defense, league rankings, schedule and game-by-game statistics.${currentSeason ? ` Records shown for ${currentSeason}.` : ""}`}
        right={params.abbr ? <button className="btn-o" onClick={() => nav("/teams")} data-testid="button-all-teams">All teams</button> : undefined} />
      {params.abbr ? <Team abbr={params.abbr.toUpperCase()} /> : <TeamPicker />}
    </>
  );
}
