import { useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical, Ban, Minus, Plus, Info, RotateCcw } from "lucide-react";
import {
  useRunPerformanceLab,
  useGetPlayerProfile,
  getGetPlayerProfileQueryKey,
  type PerformanceResult,
  type PerformanceGame,
  type Filters,
} from "@workspace/api-client-react";
import { PageHead } from "@/components/shell";
import { Panel, Empty, AnalysisSkeleton, FilterPanel } from "@/components/research";
import { PlayerPicker } from "@/components/player-picker";
import { useResearch, fmt, fmtInt } from "@/lib/research-context";

const STATS: [string, string][] = [
  ["rushing_yards", "Rushing yards"],
  ["carries", "Carries"],
  ["passing_yards", "Passing yards"],
  ["attempts", "Pass attempts"],
  ["receiving_yards", "Receiving yards"],
  ["receptions", "Receptions"],
];

const pct = (v: number | null | undefined) => (v == null ? "—" : (v * 100).toFixed(0) + "%");

function Rule() {
  return (
    <div className="rounded-lg border border-dashed border-border p-3">
      <div className="label-xs mb-2">Reconstruction rules</div>
      <ul className="text-[11px] text-muted-foreground space-y-1 list-disc pl-4">
        <li>Overtime plays are removed first.</li>
        <li>Then up to 10 longest remaining positive plays are removed. Only regulation plays remain when overtime is excluded.</li>
        <li>The same play is never removed twice, whatever the rules.</li>
        <li>The official box score is never changed; adjusted values are shown beside it.</li>
      </ul>
    </div>
  );
}

function PairedTiles({ r }: { r: PerformanceResult }) {
  const o = r.paired.original;
  const a = r.paired.adjusted;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <div className="rounded-xl border border-border bg-background/40 p-3">
          <div className="label-xs">Original average</div>
          <div className="tnum text-2xl font-bold mt-1" data-testid="text-original-avg">{fmt(o.average)}</div>
          <div className="tnum text-[11px] text-muted-foreground mt-0.5">n = {o.sampleSize}</div>
        </div>
        <div className="rounded-xl border border-primary/50 bg-primary/5 p-3">
          <div className="label-xs">Adjusted average</div>
          <div className="tnum text-2xl font-bold mt-1 text-primary" data-testid="text-adjusted-avg">{fmt(a.average)}</div>
          <div className="tnum text-[11px] text-muted-foreground mt-0.5">n = {a.sampleSize}</div>
        </div>
        <div className="rounded-xl border border-border bg-background/40 p-3">
          <div className="label-xs">Original over rate</div>
          <div className="tnum text-2xl font-bold mt-1" data-testid="text-original-rate">{pct(o.overRate)}</div>
          <div className="tnum text-[11px] text-muted-foreground mt-0.5">{o.over} / {o.under} / {o.push}</div>
        </div>
        <div className="rounded-xl border border-primary/50 bg-primary/5 p-3">
          <div className="label-xs">Adjusted over rate</div>
          <div className="tnum text-2xl font-bold mt-1 text-primary" data-testid="text-adjusted-rate">{pct(a.overRate)}</div>
          <div className="tnum text-[11px] text-muted-foreground mt-0.5">{a.over} / {a.under} / {a.push}</div>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">Original and adjusted figures use exactly the same valid games. {r.thresholdMode === "historical" ? `Each uses its own cached closing consensus; ${r.historicalLineGames} games have a line, ${r.missingLineGames} do not. Missing lines are never replaced.` : <>The manual line is <span className="tnum text-foreground">{r.line}</span>.</>}</p>
    </div>
  );
}

function GameRow({ g, line, picked, onPick }: { g: PerformanceGame; line: number; picked: boolean; onPick: () => void }) {
  const delta = g.official != null && g.adjusted != null ? g.adjusted - g.official : null;
  return (
    <tr onClick={onPick} tabIndex={0} aria-label={`Inspect week ${g.week} against ${g.opponent}`} onKeyDown={e=>{if(e.key==="Enter" || e.key===" "){e.preventDefault();onPick();}}} data-testid={"row-lab-" + g.gameId}
      className={"border-b border-border/50 cursor-pointer hover:bg-primary/5 " + (picked ? "bg-primary/10" : "")}>
      <td className="px-2 py-2 tnum text-muted-foreground whitespace-nowrap">{g.date}</td>
      <td className="px-2 tnum">{g.seasonType === "POST" ? "P" : ""}{g.week}</td>
      <td className="px-2 whitespace-nowrap">{g.home ? "vs" : "@"} {g.opponent}</td>
      <td className="px-2 tnum text-muted-foreground">{g.result ?? "—"}</td>
      <td className="px-2 tnum text-right">{fmtInt(g.official)}</td>
      <td className={"px-2 tnum text-right font-bold " + (g.adjusted == null ? "text-muted-foreground" : "text-primary")}>{g.adjusted == null ? "n/a" : fmtInt(g.adjusted)}</td>
      <td className="px-2 tnum text-right text-muted-foreground">{delta === null ? "—" : (delta > 0 ? "+" : "") + fmtInt(delta)}</td>
      <td className="px-2 tnum text-right text-muted-foreground">{g.excluded.length}</td>
      <td className="px-2 tnum text-right" title={g.lineRetrievedAt ? `Historical line retrieved ${g.lineRetrievedAt}; not its closing capture time` : undefined}>{g.threshold ?? "—"}</td>
      <td className="px-2 text-[11px] text-muted-foreground">{g.reason ?? (g.boxMatchesLedger === false ? "Statistics could not be verified — blocked" : "")}</td>
    </tr>
  );
}

function ExcludedList({ g }: { g: PerformanceGame }) {
  if (!g.excluded.length) return <p className="text-[11px] text-muted-foreground">No plays were removed from this game under the current rules.</p>;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[430px] text-[12px]">
      <thead><tr className="label-xs text-left"><th className="font-normal px-2 py-1.5">Play</th><th className="font-normal px-2 py-1.5">Quarter</th><th className="font-normal px-2 py-1.5">Family</th><th className="font-normal px-2 py-1.5 text-right">Yards</th><th className="font-normal px-2 py-1.5 text-right">Count</th><th className="font-normal px-2 py-1.5">Reason</th></tr></thead>
      <tbody>{g.excluded.map((p) => (
        <tr key={p.playId} className="border-b border-border/40">
          <td className="px-2 py-1 tnum">{p.playId}</td>
          <td className="px-2 tnum">{p.quarter}</td>
          <td className="px-2">{p.family}</td>
          <td className="px-2 tnum text-right">{p.yards}</td>
          <td className="px-2 tnum text-right">{p.count}</td>
          <td className="px-2">{p.reason}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

function AllStats({ r }: { r: PerformanceResult }) {
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[540px] text-[13px]" data-testid="table-lab-allstats">
      <thead><tr className="label-xs text-left"><th className="font-normal px-2 py-2 border-b border-border">Statistic</th><th className="font-normal px-2 py-2 border-b border-border text-right">Original avg</th><th className="font-normal px-2 py-2 border-b border-border text-right">Adjusted avg</th><th className="font-normal px-2 py-2 border-b border-border text-right">Original over</th><th className="font-normal px-2 py-2 border-b border-border text-right">Adjusted over</th><th className="font-normal px-2 py-2 border-b border-border text-right">n</th></tr></thead>
      <tbody>{r.allStats.map((s) => (
        <tr key={s.stat} className={"border-b border-border/50 " + (s.stat === r.stat ? "bg-primary/5" : "")}>
          <td className="px-2 py-2">{s.label}{s.stat === r.stat ? " (selected)" : ""}</td>
          <td className="px-2 tnum text-right">{fmt(s.paired.original.average)}</td>
          <td className="px-2 tnum text-right font-bold">{fmt(s.paired.adjusted.average)}</td>
          <td className="px-2 tnum text-right">{pct(s.paired.original.overRate)}</td>
          <td className="px-2 tnum text-right">{pct(s.paired.adjusted.overRate)}</td>
          <td className="px-2 tnum text-right text-muted-foreground">{s.paired.adjusted.sampleSize}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

export default function LabPage() {
  const { player, currentSeason } = useResearch();
  const [playerId, setPlayerId] = useState(player?.id ?? "");
  const [stat, setStat] = useState("rushing_yards");
  const [line, setLine] = useState(60.5);
  const [season, setSeason] = useState<number | undefined>();
  const [seasonType, setSeasonType] = useState<"REG" | "POST">("REG");
  const [removeLongest, setRemoveLongest] = useState(1);
  const [excludeOvertime, setExcludeOvertime] = useState(false);
  const [gameId, setGameId] = useState("");
  const [filters, setFilters] = useState<Filters>({});
  const [thresholdMode,setThresholdMode] = useState<"manual" | "historical">("manual");

  useEffect(() => { if (player?.id && !playerId) setPlayerId(player.id); }, [player?.id, playerId]);

  const profile = useGetPlayerProfile({ id: playerId }, { query: { queryKey: getGetPlayerProfileQueryKey({ id: playerId }), enabled: !!playerId } });
  const seasons = useMemo(() => {
    const list = (profile.data?.player.id === playerId ? profile.data.seasons : []).filter((s) => s.seasonType === seasonType).map((s) => s.season);
    return [...new Set(list)].sort((a, b) => b - a);
  }, [profile.data, seasonType,playerId]);
  useEffect(() => {
    if (seasons.length && (season === undefined || !seasons.includes(season))) setSeason(seasons.includes(currentSeason ?? -1) ? currentSeason ?? seasons[0] : seasons[0]);
  }, [seasons, season, currentSeason]);

  const lab = useRunPerformanceLab();
  const mutateRef = useRef(lab.mutate);
  mutateRef.current = lab.mutate;
  const [result, setResult] = useState<PerformanceResult | undefined>();
  const [err, setErr] = useState<string | null>(null);
  const payload = useMemo(() => (playerId && season !== undefined && seasons.includes(season) ? { playerId, stat, line, season, seasonType, removeLongest, excludeOvertime,filters,thresholdMode } : null), [playerId, stat, line, season, seasonType, removeLongest, excludeOvertime,filters,thresholdMode,seasons]);
  const key = payload ? JSON.stringify(payload) : "";
  const requestVersion = useRef(0);
  useEffect(() => {
    const version = ++requestVersion.current;
    setResult(undefined);
    setErr(null);
    if (!key) return;
    const t = setTimeout(() => {
      mutateRef.current({ data: JSON.parse(key) }, {
        onSuccess: (r) => { if (version !== requestVersion.current) return; setResult(r); setErr(null); setGameId(""); },
        onError: (e) => { if(version === requestVersion.current) setErr((e as { data?: { error?: string } })?.data?.error ?? "The performance lab did not respond."); },
      });
    }, 250);
    return () => clearTimeout(t);
  }, [key]);

  const games = result?.games ?? [];
  const game = games.find((g) => g.gameId === gameId) ?? games[games.length - 1];
  const step = (d: number) => setLine((v) => Math.max(0, Math.round((v + d) * 10) / 10));
  const loading = !!key && !result && !err;

  return (
    <>
      <PageHead kicker="Performance lab" title="Reconstruct the number without the longest plays" sub="Remove overtime and the longest plays from a verified play-by-play record and see how a player's recorded statistics would change. A hypothetical adjustment — the official box score is never altered." />
      <div className="grid grid-cols-1 xl:grid-cols-[320px_minmax(0,1fr)] gap-5 items-start">
        <div className="space-y-5 min-w-0">
          <Panel kicker="Selection" title="What to reconstruct">
            <div className="space-y-4">
              <div><div className="label-xs mb-1.5">Player</div>
                <PlayerPicker valueLabel={profile.data?.player.id === playerId ? profile.data.player.name : ""} onPick={(p) => { setPlayerId(p.id); setSeason(undefined); setFilters({}); }} testid="lab-player" /></div>
              <div><div className="label-xs mb-1.5">Statistic</div>
                <select className="ctl" value={stat} onChange={(e) => setStat(e.target.value)} data-testid="lab-stat">
                  {STATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select></div>
              <div><div className="label-xs mb-1.5">Line</div>
                <select className="ctl mb-2" aria-label="Line mode" value={thresholdMode} onChange={e => setThresholdMode(e.target.value as "manual" | "historical")} data-testid="lab-threshold-mode">
                  <option value="manual">Manual line</option><option value="historical">Cached historical closing lines</option>
                </select>
                <div className="flex items-center gap-1">
                  <button className="btn-o !p-2" disabled={thresholdMode==="historical"} aria-label="Decrease manual line" onClick={() => step(-0.5)} data-testid="lab-line-down"><Minus className="h-3.5 w-3.5" /></button>
                  <input type="number" disabled={thresholdMode==="historical"} aria-label="Manual line" step="0.5" min={0} className="ctl !w-24 text-center tnum" value={line} onChange={(e) => setLine(e.target.value === "" ? 0 : Number(e.target.value))} data-testid="lab-line" />
                  <button className="btn-o !p-2" disabled={thresholdMode==="historical"} aria-label="Increase manual line" onClick={() => step(0.5)} data-testid="lab-line-up"><Plus className="h-3.5 w-3.5" /></button>
                </div></div>
              <div className="grid grid-cols-2 gap-3">
                <div><div className="label-xs mb-1.5">Season</div>
                  <select className="ctl" value={season ?? ""} onChange={(e) => setSeason(Number(e.target.value))} data-testid="lab-season">
                    {seasons.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select></div>
                <div><div className="label-xs mb-1.5">Season type</div>
                  <div className="flex gap-1.5 pt-1.5">
                    <button type="button" className="chip" aria-pressed={seasonType === "REG"} data-on={seasonType === "REG"} onClick={() => setSeasonType("REG")} data-testid="lab-type-REG">Regular</button>
                    <button type="button" className="chip" aria-pressed={seasonType === "POST"} data-on={seasonType === "POST"} onClick={() => setSeasonType("POST")} data-testid="lab-type-POST">Playoffs</button>
                  </div></div>
              </div>
            </div>
          </Panel>
          <details><summary className="cursor-pointer text-sm text-muted-foreground mb-3">Situational filters</summary>
            <FilterPanel allowMultiSeason={false} showSeason={false} controls={{
              settings:{playerId,stat,line,filters:{...filters,season,seasonType}},
              playerSeasons:profile.data?.player.id === playerId ? profile.data.seasons : [],
              patchFilters: patch => { const {season: year,seasonType: type,...rest}=patch; if("season" in patch)setSeason(year); if(type)setSeasonType(type); setFilters(f=>({...f,...rest})); },
              resetFilters:()=>setFilters({}),
            }} />
          </details>
          <Panel kicker="Exclusions" title="Production rules" right={<button className="btn-o !py-1 !text-xs" onClick={() => { setRemoveLongest(1); setExcludeOvertime(false); }} data-testid="lab-reset-rules"><RotateCcw className="h-3 w-3" /> Reset</button>}>
            <div className="space-y-4">
              <div><div className="label-xs mb-1.5">Longest plays removed per game: <span className="tnum text-foreground">{removeLongest}</span></div>
                <input type="range" min={0} max={10} step={1} value={removeLongest} onChange={(e) => setRemoveLongest(Number(e.target.value))} className="w-full accent-[hsl(var(--primary))]" data-testid="lab-remove-longest" />
                <div className="flex justify-between text-[10px] text-muted-foreground tnum mt-0.5"><span>0</span><span>10</span></div></div>
              <div className="flex items-center gap-2">
                <button type="button" className="chip" aria-pressed={excludeOvertime} data-on={excludeOvertime} onClick={() => setExcludeOvertime(!excludeOvertime)} data-testid="lab-exclude-overtime">{excludeOvertime ? "Overtime excluded" : "Include overtime"}</button>
              </div>
              <Rule />
            </div>
          </Panel>
        </div>

        <div className="space-y-5 min-w-0">
          {!playerId ? <Empty title="Choose a player" body="Search for a player, then set the statistic, line and exclusion rules." />
            : err ? <Empty title="Lab unavailable" body={err} />
            : loading || !result ? <AnalysisSkeleton />
            : (<>
              <div className="space-y-2 rise">
                {result.warnings.map((w, i) => (
                  <div key={i} className="text-xs text-muted-foreground flex gap-2 items-start" data-testid={"lab-warning-" + i}>
                    <Info className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[hsl(38_95%_60%)]" />{w}
                  </div>
                ))}
              </div>
              <Panel kicker={result.player.name + " · " + result.season + " " + (result.seasonType === "POST" ? "playoffs" : "regular season")} title="Original vs hypothetical">
                <PairedTiles r={result} />
              </Panel>
              <Panel kicker="Game by game" title="Recorded against adjusted" right={game ? <span className="text-[11px] text-muted-foreground">{result.coverage.withLedger} of {result.coverage.games} games can be verified</span> : undefined}>
                <div className="overflow-x-auto -mx-1">
                  <table className="w-full text-[13px]" data-testid="table-lab-games">
                    <thead><tr className="label-xs text-left">
                      {["Date", "Wk", "Opp", "Res", "Official", "Adjusted", "Δ", "Removed", "Line", "Note"].map((h, i) => <th key={h} className={"font-normal px-2 py-2 border-b border-border whitespace-nowrap " + (i >= 4 && i <= 8 ? "text-right" : "")}>{h}</th>)}
                    </tr></thead>
                    <tbody>{[...games].reverse().map((g) => <GameRow key={g.gameId} g={g} line={line} picked={game?.gameId === g.gameId} onPick={() => setGameId(g.gameId)} />)}</tbody>
                  </table>
                </div>
              </Panel>
              {game && (
                <Panel kicker="Excluded plays" title={(game.seasonType === "POST" ? "Playoffs" : "Week " + game.week) + " " + (game.home ? "vs" : "@") + " " + game.opponent}>
                  {!game.hasLedger ? <Empty title="No adjusted game data" body="This game has no verified play-by-play record, so no plays can be removed. It is left out of every adjusted figure rather than estimated." />
                    : game.adjusted == null ? <Empty title="Adjustment not possible" body={game.reason ?? "This statistic could not be verified against the official box score."} />
                    : <ExcludedList g={game} />}
                </Panel>
              )}
              {result.thresholdMode !== "historical" && <Panel kicker="Every reconstructable statistic" title="All six compared at the same manual line"><AllStats r={result} /></Panel>}
              {result.thresholdMode === "historical" && <Panel kicker="Cached historical coverage" title="Closing-line comparison"><p className="text-xs text-muted-foreground">{result.marketNote}</p></Panel>}
              <Panel kicker="Coverage" title="Data integrity">
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
                  <div className="rounded-lg border border-border p-3"><div className="label-xs">Games</div><div className="tnum text-xl font-bold mt-1">{result.coverage.games}</div></div>
                  <div className="rounded-lg border border-border p-3"><div className="label-xs">Verified</div><div className="tnum text-xl font-bold mt-1 text-primary">{result.coverage.withLedger}</div></div>
                  <div className="rounded-lg border border-border p-3"><div className="label-xs">Not verifiable</div><div className="tnum text-xl font-bold mt-1">{result.coverage.missingLedger}</div></div>
                  <div className="rounded-lg border border-border p-3"><div className="label-xs">Could not be verified</div><div className="tnum text-xl font-bold mt-1">{result.coverage.unreconciled}</div></div>
                  <div className="rounded-lg border border-border p-3"><div className="label-xs">Flagged stats</div><div className="tnum text-xl font-bold mt-1">{result.coverage.flaggedStatCases}</div></div>
                </div>
                <p className="text-[11px] text-muted-foreground mt-3">{result.source}</p>
              </Panel>
            </>)
          }
        </div>
      </div>
    </>
  );
}
