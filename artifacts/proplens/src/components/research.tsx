import { useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, Cell } from "recharts";
import { ShieldCheck, Save, RotateCcw, Ban, RefreshCw, Minus, Plus } from "lucide-react";
import { useSaveResearch, getListSavedResearchQueryKey, useListTeams, getListTeamsQueryKey, type Analysis, type Summary, type PlayerDetail } from "@workspace/api-client-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { PlayerPicker } from "@/components/player-picker";
import { useResearch, fmt } from "@/lib/research-context";

export function Panel({ title, kicker, right, children, className = "" }: { title?: string; kicker?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel p-4 md:p-5 rise ${className}`}>
      {(title || right) && (
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>{kicker && <div className="label-xs">{kicker}</div>}{title && <h3 className="font-display text-lg font-semibold mt-0.5">{title}</h3>}</div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function SourceBadge({ source }: { source: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2 py-1 text-[11px] font-mono uppercase tracking-wider text-primary" data-testid="badge-source">
      <ShieldCheck className="h-3 w-3" /> {source}
    </span>
  );
}

export function Provenance({ analysis }: { analysis?: Analysis }) {
  if (!analysis) return null;
  return (
    <div className="space-y-2 mb-5 rise">
      {analysis.warnings.map((w, i) => (
        <div key={i} className="text-xs text-muted-foreground flex gap-2 items-start" data-testid={`text-warning-${i}`}><span className="mt-1.5 h-1 w-1 rounded-full bg-[hsl(38_95%_60%)] shrink-0" />{w}</div>
      ))}
    </div>
  );
}

export function ControlBar() {
  const { settings, patch, selectPlayer, player, groups, labelFor, analysis } = useResearch();
  const step = (d: number) => patch({ line: Math.max(0, Math.round((settings.line + d) * 10) / 10) });
  return (
    <div className="panel p-3 md:p-4 mb-5 flex flex-wrap items-end gap-3 rise">
      <div className="flex-1 min-w-[220px]"><div className="label-xs mb-1.5">Player</div>
        <PlayerPicker valueLabel={player ? `${player.name} · ${[player.team, player.position].filter(Boolean).join(" ")}` : ""} onPick={(p) => selectPlayer(p.id)} testid="select-player" />
      </div>
      <label className="min-w-[190px]"><div className="label-xs mb-1.5">Stat</div>
        <select className="ctl" value={settings.stat} onChange={(e) => patch({ stat: e.target.value })} data-testid="select-stat" disabled={!groups.length}>
          {!groups.length && <option value={settings.stat}>{labelFor(settings.stat)}</option>}
          {groups.map((g) => <optgroup key={g.key} label={g.label}>{g.stats.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</optgroup>)}
        </select>
      </label>
      <div><div className="label-xs mb-1.5">Line</div>
        <div className="flex items-center gap-1">
          <button className="btn-o !p-2" aria-label="Decrease research threshold" onClick={() => step(-0.5)} data-testid="button-line-down"><Minus className="h-3.5 w-3.5" /></button>
          <input type="number" step="0.5" min={0} className="ctl !w-24 text-center tnum" value={settings.line} data-testid="input-line"
            onChange={(e) => patch({ line: e.target.value === "" ? 0 : Number(e.target.value) })} />
          <button className="btn-o !p-2" aria-label="Increase research threshold" onClick={() => step(0.5)} data-testid="button-line-up"><Plus className="h-3.5 w-3.5" /></button>
        </div>
      </div>
      <div className="flex items-center gap-2 ml-auto">
        {analysis && <SourceBadge source="nflverse · CC BY 4.0" />}
      </div>
    </div>
  );
}

function SaveDialog({ open, onOpenChange, player }: { open: boolean; onOpenChange: (b: boolean) => void; player?: PlayerDetail }) {
  const { settings, labelFor } = useResearch();
  const qc = useQueryClient();
  const { toast } = useToast();
  const save = useSaveResearch();
  const [title, setTitle] = useState("");
  const [hyp, setHyp] = useState("");
  const def = `${player?.name ?? "Player"} ${labelFor(settings.stat)} ${settings.line}`;
  const submit = () => {
    save.mutate({ data: { title: (title.trim() || def).slice(0, 120), hypothesis: hyp, settings } }, {
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: getListSavedResearchQueryKey() });
        toast({ title: "Research saved", description: "Player, statistic, line and filters captured." });
        setTitle(""); setHyp(""); onOpenChange(false);
      },
      onError: () => toast({ title: "Could not save", description: "Try again in a moment.", variant: "destructive" }),
    });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-popover border-popover-border">
        <DialogHeader><DialogTitle className="font-display">Save this research</DialogTitle>
          <DialogDescription>Stores the full configuration so you can reopen it exactly as it is now.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <label className="block"><div className="label-xs mb-1.5">Title</div>
            <input className="ctl" maxLength={120} placeholder={def} value={title} onChange={(e) => setTitle(e.target.value)} data-testid="input-save-title" /></label>
          <label className="block"><div className="label-xs mb-1.5">Hypothesis</div>
            <textarea className="ctl !h-28 py-2" maxLength={4000} placeholder="e.g. His yardage is higher at home than on the road." value={hyp} onChange={(e) => setHyp(e.target.value)} data-testid="input-save-hypothesis" /></label>
          <div className="flex justify-end gap-2 pt-1">
            <button className="btn-o" onClick={() => onOpenChange(false)} data-testid="button-cancel-save">Cancel</button>
            <button className="btn-g" onClick={submit} disabled={save.isPending} data-testid="button-confirm-save">{save.isPending ? "Saving…" : "Save research"}</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Tile({ label, a, unit = "", testid }: { label: string; a: number | null; unit?: string; testid: string }) {
  return (
    <div className="rounded-xl border border-border bg-background/40 p-3 transition-colors hover:border-primary/40">
      <div className="label-xs">{label}</div>
      <div className="tnum text-2xl font-bold mt-1" data-testid={testid}>{fmt(a)}<span className="text-sm text-muted-foreground">{a != null ? unit : ""}</span></div>
    </div>
  );
}

export function SummaryGrid({ a }: { a: Analysis }) {
  const s = a.summary;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">
      <Tile label="Over rate" a={s.hitRate} unit="%" testid="text-hit-rate" />
      <Tile label="Average" a={s.average} testid="text-average" />
      <Tile label="Median" a={s.median} testid="text-median" />
      <Tile label="Last 5" a={s.last5} testid="text-last5" />
      <Tile label="Last 10" a={s.last10} testid="text-last10" />
      <Tile label="High" a={s.highest} testid="text-high" />
      <Tile label="Low" a={s.lowest} testid="text-low" />
      <div className="rounded-xl border border-border bg-background/40 p-3">
        <div className="label-xs">O / U / P</div>
        <div className="tnum text-2xl font-bold mt-1" data-testid="text-ou"><span className="text-primary">{s.over}</span><span className="text-muted-foreground">/</span><span className="text-[hsl(4_86%_66%)]">{s.under}</span><span className="text-muted-foreground">/{s.pushes}</span></div>
        <div className="tnum text-[11px] text-muted-foreground mt-0.5">n = {s.sampleSize}</div>
      </div>
    </div>
  );
}

export function SeasonCompare({ a, line }: { a: Analysis; line: number }) {
  const rows: [string, Summary][] = [["Selected season(s), no situational filters", a.season], ["Filtered sample", a.summary]];
  const max = Math.max(line, ...rows.map(([, s]) => s.average ?? 0)) * 1.15 || 1;
  return (
    <div className="space-y-3">
      {rows.map(([l, s], i) => {
        const d = s.average === null ? null : s.average - line;
        return (
          <div key={l}>
            <div className="flex justify-between text-xs mb-1"><span className="text-muted-foreground">{l}</span><span className="tnum">{fmt(s.average)} avg · {fmt(s.hitRate)}% · n {s.sampleSize}</span></div>
            <div className="relative h-2.5 rounded bg-muted overflow-hidden">
              <div className="absolute inset-y-0 left-0 origin-left rounded transition-transform duration-700" style={{ width: "100%", transform: `scaleX(${(s.average ?? 0) / max})`, background: i === 1 ? "hsl(var(--primary))" : "hsl(215 15% 45%)" }} />
              <div className="absolute inset-y-[-2px] w-[2px] bg-foreground" style={{ left: `${(line / max) * 100}%` }} />
            </div>
            <div className="mt-1 text-[11px]" data-testid={`text-vs-line-${i}`}>
              {d === null ? <span className="text-muted-foreground">No average is available to compare with the line.</span> :
                <span className={d > 0 ? "text-primary" : d < 0 ? "text-[hsl(4_86%_70%)]" : "text-muted-foreground"}>{d > 0 ? "+" : d < 0 ? "−" : ""}{Math.abs(d).toFixed(1)} vs the line</span>}
            </div>
          </div>
        );
      })}
      <div className="text-[11px] text-muted-foreground">The signed difference compares each historical average with the current line: green is above the line, red is below. The white tick marks the line at <span className="tnum text-foreground">{line}</span>. These are historical comparisons against the line you entered, not stored historical lines and not model factor adjustments, and they change whenever you change the line or the filters. They are never added into the projection.</div>
    </div>
  );
}

export function LineChart({ a, line }: { a: Analysis; line: number }) {
  const data = useMemo(() => [...a.games].sort((x, y) => x.date.localeCompare(y.date)).map((g) => ({
    name: `${g.seasonType === "POST" ? "P" : "W"}${g.week} ${g.home ? "v" : "@"}${g.opponent}`, value: g.value, date: g.date,
  })), [a.games]);
  if (!data.length) return <Empty title="No games match" body="Loosen the filters to bring games back into the sample." />;
  return (
    <div className="h-[300px]" data-testid="chart-line">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 10, right: 8, left: -14, bottom: 0 }}>
          <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
          <XAxis dataKey="name" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10, fontFamily: "JetBrains Mono" }} interval="preserveStartEnd" tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} />
          <YAxis domain={[0, "auto"]} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10, fontFamily: "JetBrains Mono" }} tickLine={false} axisLine={false} />
          <Tooltip cursor={{ fill: "hsl(var(--accent) / 0.4)" }} contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }}
            labelFormatter={(l, p) => `${l} · ${(p?.[0]?.payload as { date?: string })?.date ?? ""}`} formatter={(v) => [String(v), a.stat.label]} />
          <ReferenceLine y={line} stroke="hsl(var(--foreground))" strokeDasharray="5 4" label={{ value: `Line ${line}`, fill: "hsl(var(--foreground))", fontSize: 10, position: "insideTopRight" }} />
          <Bar dataKey="value" animationDuration={500} radius={[3, 3, 0, 0]}>
            {data.map((d, i) => <Cell key={i} fill={d.value > line ? "hsl(148 100% 52%)" : d.value < line ? "hsl(4 86% 62%)" : "hsl(215 15% 60%)"} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function GameLog({ a, line, onPick, picked }: { a: Analysis; line: number; onPick?: (id: string) => void; picked?: string }) {
  const games = [...a.games].sort((x, y) => y.date.localeCompare(x.date));
  if (!games.length) return <Empty title="Empty game log" body="No games survive the current filters." />;
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-[13px]">
        <thead><tr className="label-xs text-left">{["Date", "Wk", "Opp", "Res", a.stat.label, "vs line"].map((h) => <th key={h} className="font-normal px-2 py-2 border-b border-border">{h}</th>)}</tr></thead>
        <tbody>
          {games.map((g) => {
            const d = g.value - line;
            return (
              <tr key={g.id} onClick={() => onPick?.(g.id)} tabIndex={onPick ? 0 : undefined} onKeyDown={e=>{if(onPick && (e.key==="Enter" || e.key===" ")){e.preventDefault();onPick(g.id);}}} data-testid={`row-game-${g.id}`}
                className={`border-b border-border/50 transition-colors ${onPick ? "cursor-pointer hover:bg-primary/5" : ""} ${picked === g.id ? "bg-primary/10" : ""}`}>
                <td className="px-2 py-2 tnum text-muted-foreground">{g.date.slice(0, 10)}</td>
                <td className="px-2 tnum">{g.seasonType === "POST" ? "P" : ""}{g.week}</td>
                <td className="px-2">{g.home ? "vs" : "@"} {g.opponent}</td>
                <td className="px-2 tnum text-muted-foreground">{g.result ?? "—"}</td>
                <td className="px-2 tnum font-bold">{g.value}</td>
                <td className="px-2 tnum"><span className={`rounded px-1.5 py-0.5 text-[11px] ${d > 0 ? "bg-primary/15 text-primary" : d < 0 ? "bg-[hsl(4_86%_62%/.15)] text-[hsl(4_86%_70%)]" : "bg-muted"}`}>{d > 0 ? "+" : ""}{d.toFixed(1)}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function SensitivityTable({ a }: { a: Analysis }) {
  if (!a.sensitivity.length) return <Empty title="No sensitivity rows" body="The server returned no alternative scenarios." />;
  const max = Math.max(...a.sensitivity.map((s) => s.average ?? 0), 1);
  return (
    <div className="space-y-2">
      {a.sensitivity.map((s, i) => (
        <div key={i} className="grid grid-cols-[1fr_auto] gap-x-3 items-center text-[13px]" data-testid={`row-sensitivity-${i}`}>
          <div><div>{s.label}</div>
            <div className="h-1 mt-1 rounded bg-muted overflow-hidden"><div className="h-full bg-[hsl(199_89%_62%)] origin-left transition-transform duration-700" style={{ transform: `scaleX(${(s.average ?? 0) / max})` }} /></div></div>
          <div className="tnum text-right text-xs"><b>{fmt(s.average)}</b> avg<br /><span className="text-muted-foreground">{fmt(s.hitRate)}% · n {s.sampleSize}</span></div>
        </div>
      ))}
    </div>
  );
}

type FilterControls = Pick<ReturnType<typeof useResearch>, "settings" | "patchFilters" | "resetFilters" | "playerSeasons">;
export function FilterPanel({ controls, allowMultiSeason = true, showSeason = true }: { controls?: FilterControls; allowMultiSeason?: boolean; showSeason?: boolean } = {}) {
  const shared = useResearch();
  const { settings, patchFilters, resetFilters, playerSeasons } = controls ?? shared;
  const f = settings.filters ?? {};
  const type = f.seasonType ?? "REG";
  const { data: teams = [] } = useListTeams({}, { query: { queryKey: getListTeamsQueryKey({}) } });
  const seasons = useMemo(() => playerSeasons.filter((s) => s.seasonType === type).map((s) => s.season).sort((x, y) => y - x), [playerSeasons, type]);
  const hasPost = playerSeasons.some((s) => s.seasonType === "POST");
  const num = (v: string) => (v === "" ? undefined : Number(v));
  const setType = (t: "REG" | "POST") => {
    const list = playerSeasons.filter((s) => s.seasonType === t).map((s) => s.season).sort((x, y) => y - x);
    patchFilters({ seasonType: t, season: list.includes(f.season ?? -1) ? f.season : list[0] });
  };
  const indoorVal = f.indoor === undefined ? "all" : f.indoor ? "indoor" : "outdoor";
  const Seg = ({ k, opts }: { k: "venue" | "previousResult" | "spreadRole" | "oppDefenseTier"; opts: [string, string][] }) => SegC({ value: f[k] ?? "all", k, opts, set: (v) => patchFilters({ [k]: v === "all" ? undefined : v } as never) });
  return (
    <Panel kicker="Sample" title="Filters" right={<button className="btn-o !py-1 !text-xs" onClick={resetFilters} data-testid="button-reset-filters"><RotateCcw className="h-3 w-3" /> Reset</button>}>
      <div className="space-y-4">
        {showSeason && <F on label="Season type"><div className="flex gap-1.5">
          <button type="button" className="chip" data-on={type === "REG"} aria-pressed={type === "REG"} onClick={() => setType("REG")} data-testid="chip-type-REG">Regular season</button>
          <button type="button" disabled={!hasPost} className={`chip ${hasPost ? "" : "opacity-40"}`} data-on={type === "POST"} aria-pressed={type === "POST"} onClick={() => setType("POST")} data-testid="chip-type-POST">Playoffs</button>
        </div></F>}
        <div className="grid grid-cols-2 gap-3">
          {showSeason && <F on label="Season"><select className="ctl" value={f.seasons?.length ? "multiple" : f.season ?? ""} onChange={(e) => patchFilters({ season: num(e.target.value),seasons:undefined })} data-testid="select-season">
            {!!f.seasons?.length && <option value="multiple" disabled>Combined: {f.seasons.join(", ")}</option>}
            <option value="">All seasons</option>{seasons.map((s) => <option key={s} value={s}>{s}</option>)}</select></F>}
          <F on label="Last N games"><input type="number" min={0} max={1000} className="ctl tnum" value={f.lastN ?? ""} placeholder="All" onChange={(e) => patchFilters({ lastN: num(e.target.value) })} data-testid="input-lastn" /></F>
        </div>
        {allowMultiSeason && <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Combine seasons</summary>
          <div className="flex flex-wrap gap-1.5 mt-2">{seasons.map(s => <button key={s} type="button" className="chip" aria-pressed={f.seasons ? f.seasons.includes(s) : f.season === s} data-on={f.seasons ? f.seasons.includes(s) : f.season === s} data-testid={`filter-season-${s}`} onClick={() => {
            const previous = f.seasons ?? (f.season === undefined ? [] : [f.season]);
            const next = previous.includes(s) ? previous.filter(v => v !== s) : [...previous,s];
            patchFilters({season:undefined,seasons:next.length ? next : undefined});
          }}>{s}</button>)}</div>
          <p className="text-muted-foreground mt-1">Selected years are combined; no selections means all available years.</p>
        </details>}
        <F on label="Venue">{Seg({ k: "venue", opts: [["all", "All"], ["home", "Home"], ["away", "Away"]] })}</F>
        <F on label="Previous game">{Seg({ k: "previousResult", opts: [["all", "Any"], ["W", "After W"], ["L", "After L"]] })}</F>
        <F on label="Opponent"><select className="ctl" value={f.opponent ?? ""} onChange={(e) => patchFilters({ opponent: e.target.value || undefined })} data-testid="select-opponent">
          <option value="">All opponents</option>{teams.map((t) => <option key={t.team.abbr} value={t.team.abbr}>{t.team.name}</option>)}</select></F>
        <div className="grid grid-cols-2 gap-3">
          <F on label="From"><input type="date" className="ctl" value={f.startDate ?? ""} onChange={(e) => patchFilters({ startDate: e.target.value || undefined })} data-testid="input-start-date" /></F>
          <F on label="To"><input type="date" className="ctl" value={f.endDate ?? ""} onChange={(e) => patchFilters({ endDate: e.target.value || undefined })} data-testid="input-end-date" /></F>
          <F on label="Min rest days"><input type="number" min={0} className="ctl tnum" value={f.minRest ?? ""} onChange={(e) => patchFilters({ minRest: num(e.target.value) })} data-testid="input-min-rest" /></F>
        </div>
        <F on label="Flags"><div className="flex gap-1.5">
          <button type="button" className="chip" aria-pressed={!!f.divisionOnly} data-on={!!f.divisionOnly} onClick={() => patchFilters({ divisionOnly: !f.divisionOnly })} data-testid="chip-division">Division games only</button>
        </div></F>
        <div className="border-t border-border pt-3 space-y-4">
          <div className="label-xs">Situational context (Phase 1 facts)</div>
          <F on label="Favourite or underdog">{Seg({ k: "spreadRole", opts: [["all", "Any"], ["favorite", "Favourite"], ["underdog", "Underdog"], ["pickem", "Pick em"]] })}</F>
          <div className="grid grid-cols-2 gap-3">
            <F on label="Team spread min"><input type="number" step="0.5" className="ctl tnum" value={f.minTeamSpread ?? ""} placeholder="Any" onChange={(e) => patchFilters({ minTeamSpread: num(e.target.value) })} /></F>
            <F on label="Team spread max"><input type="number" step="0.5" className="ctl tnum" value={f.maxTeamSpread ?? ""} placeholder="Any" onChange={(e) => patchFilters({ maxTeamSpread: num(e.target.value) })} /></F>
          </div>
          <F on label="Injury designation"><select className="ctl" value={f.injuryStatus ?? ""} onChange={(e) => patchFilters({ injuryStatus: e.target.value || undefined })}>
            <option value="">Any</option>{["Questionable", "Doubtful", "Out"].map((s) => <option key={s} value={s}>{s}</option>)}
          </select></F>
          <div className="grid grid-cols-2 gap-3">
            <F on label="Depth-chart position"><input className="ctl" placeholder="e.g. WR" value={f.depthPosition ?? ""} onChange={(e) => patchFilters({ depthPosition: e.target.value || undefined })} /></F>
            <F on label="Min snap share %"><input type="number" min={0} max={100} className="ctl tnum" value={f.minSnapPct ?? ""} placeholder="Any" onChange={(e) => patchFilters({ minSnapPct: num(e.target.value) })} /></F>
          </div>
          <F on label="Opponent defence">{Seg({ k: "oppDefenseTier", opts: [["all", "Any"], ["top10", "Top 10"], ["middle", "Middle"], ["bottom10", "Bottom 10"]] })}</F>
        </div>
        <ContextNote />
      </div>
    </Panel>
  );
}

function SegC({ value, k, opts, set }: { value: string; k: string; opts: [string, string][]; set: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">{opts.map(([v, l]) => (
      <button key={v} type="button" className="chip" aria-pressed={value === v} data-on={value === v} onClick={() => set(v)} data-testid={`chip-${k}-${v}`}>{l}</button>
    ))}</div>
  );
}

function F({ on, label, children }: { on: boolean; label: string; children: ReactNode }) {
  return (
    <div className={on ? "" : "opacity-40 pointer-events-none"} title={on ? "" : "Not available for this dataset"}>
      <div className="label-xs mb-1.5">{label}{!on && " · n/a"}</div>{children}
    </div>
  );
}

function ContextNote() {
  return (
    <div className="rounded-lg border border-dashed border-border p-3">
      <div className="label-xs mb-2">Still not in source data</div>
      <div className="flex flex-wrap gap-1.5">
        {["Teammate in/out"].map((x) => (
          <span key={x} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground"><Ban className="h-3 w-3" />{x}</span>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">Context filters read stored game market, injury, depth-chart and snap-count tables. Missing values are disclosed, never guessed. Weather, stadium and turf filters are no longer active.</p>
    </div>
  );
}

export function CoveragePanel({ a }: { a: Analysis }) {
  const c = a.coverage;
  const rows: [string, number][] = [["Stored market (spread/total)", c.withMarket], ["Injury report", c.withInjury], ["Depth-chart position", c.withDepth], ["Snap counts", c.withSnaps], ["Opponent defence rank", c.withOppDefense]];
  return (
    <Panel kicker="Data honesty" title="Context coverage">
      <div className="text-[11px] text-muted-foreground mb-3">Across {c.games} games in the player file. Each context filter narrows only the games that carry the value; the rest are disclosed, not guessed.</div>
      <div className="space-y-2">
        {rows.map(([l, n]) => (
          <div key={l} className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 items-center text-[13px]">
            <div>{l}</div>
            <div className="tnum text-xs">{n} / {c.games}</div>
            <div className="col-span-2 h-1 rounded bg-muted overflow-hidden"><div className="h-full bg-[hsl(199_89%_62%)]" style={{ width: `${c.games ? (n / c.games) * 100 : 0}%` }} /></div>
          </div>
        ))}
      </div>
      {a.missingContext.map((m) => (
        <div key={m.filter} className="text-[11px] text-muted-foreground mt-2">Filter {m.filter}: {m.missing} of {m.games} candidate games lacked the value and were left out.</div>
      ))}
    </Panel>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-border bg-background/40 p-3">
      <div className="label-xs">{label}</div>
      <div className="tnum text-xl font-bold mt-1">{value}</div>
      {sub && <div className="tnum text-[11px] text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}

export function MarketPanel({ a }: { a: Analysis }) {
  const m = a.market;
  if (!m) return null;
  if (!m.available) {
    return (
      <Panel kicker="Cached sportsbook history" title="Historical lines">
        <p className="text-sm text-muted-foreground">No cached historical lines for this player and statistic yet. {m.games} games in the sample have no stored line, and a missing line is never counted as a loss.</p>
      </Panel>
    );
  }
  const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100)}%`);
  return (
    <Panel kicker="Cached sportsbook history" title="Historical lines vs this database">
      <div className="grid sm:grid-cols-3 gap-2.5 mb-3">
        <Stat label="Games with lines" value={`${m.gamesWithLines} / ${m.games}`} />
        <Stat label="Fixed-threshold over (all games)" value={pct(m.fixedThreshold.overRate)} sub={`n ${m.fixedThreshold.sampleSize}`} />
        <Stat label="Actual-line over (games with a line)" value={pct(m.actualLine.overRate)} sub={`n ${m.actualLine.sampleSize}`} />
      </div>
      {m.missingGames > 0 && <div className="text-[11px] text-muted-foreground mb-2">{m.missingGames} games have no stored line and are excluded from the actual-line rate, never counted as losses.</div>}
      <div className="overflow-x-auto -mx-1">
        <table className="w-full text-[13px]">
          <thead><tr className="label-xs text-left">{["Date", "Opp", "Open", "Close", "Actual", "Result"].map((h) => <th key={h} className="font-normal px-2 py-2 border-b border-border">{h}</th>)}</tr></thead>
          <tbody>{m.history.map((g) => (
            <tr key={g.gameId} className="border-b border-border/50">
              <td className="px-2 py-2 tnum text-muted-foreground">{g.date.slice(0, 10)}</td>
              <td className="px-2">{g.opponent}</td>
              <td className="px-2 tnum">{g.openingLine ?? "—"}</td>
              <td className="px-2 tnum">{g.closingLine ?? "—"}</td>
              <td className="px-2 tnum font-bold">{g.actual ?? "—"}</td>
              <td className="px-2 tnum">{g.outcome ?? (g.hasLine ? "—" : "no line")}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground mt-3">{m.source}. {m.attribution}</p>
    </Panel>
  );
}

export function Empty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="grid-lines rounded-xl border border-dashed border-border py-10 px-6 text-center">
      <div className="font-display text-lg font-semibold">{title}</div>
      <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function AnalysisSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-[84px] rounded-xl" />)}</div>
      <Skeleton className="h-[340px] rounded-xl" />
    </div>
  );
}

export function AnalysisError() {
  const { error, rerun } = useResearch();
  return <Empty title="Analysis failed" body={error ?? "The research service did not respond."} action={<button className="btn-o" onClick={rerun} data-testid="button-retry"><RefreshCw className="h-4 w-4" /> Retry</button>} />;
}

export function AnalysisBody() {
  const { analysis: a, settings, error, ready, labelFor } = useResearch();
  if (error && !a) return <AnalysisError />;
  if (!a || !ready) return <AnalysisSkeleton />;
  return (
    <div className="space-y-5">
      <Provenance analysis={a} />
      <SummaryGrid a={a} />
      <Panel kicker="Line reference" title={`${labelFor(settings.stat)} by game`}><LineChart a={a} line={settings.line} /></Panel>
      <div className="grid lg:grid-cols-2 gap-5">
        <Panel kicker="Context" title="Season vs filtered"><SeasonCompare a={a} line={settings.line} /></Panel>
        <Panel kicker="Robustness" title="Sensitivity"><SensitivityTable a={a} /></Panel>
      </div>
      <div className="grid lg:grid-cols-2 gap-5">
        <CoveragePanel a={a} />
        <MarketPanel a={a} />
      </div>
      <Panel kicker="Evidence" title="Game log"><GameLog a={a} line={settings.line} /></Panel>
    </div>
  );
}
