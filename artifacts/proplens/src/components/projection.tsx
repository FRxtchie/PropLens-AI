import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import { FACTOR_REFERENCE_NOTE, factorDirectionNote, factorHelp, fmt, signed } from "@/lib/projection-format";
import type { PredictionFactor, PredictionProbabilities } from "@workspace/api-client-react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";

/**
 * One factor's explanation. The text is short, plain English and drawn from the model's own adjustment:
 * the factor is never given a football cause the evidence does not support. On phones the same card opens
 * on tap; on desktop it opens on hover or keyboard focus.
 */
function FactorInfo({ label, body, testid }: { label: string; body: string; testid: string }) {
  const isMobile = useIsMobile();
  const trigger = (
    <button type="button" aria-label={`About ${label}`} className="text-muted-foreground hover:text-foreground shrink-0" data-testid={testid}>
      <Info className="h-3.5 w-3.5" />
    </button>
  );
  const card = (
    <div className="rounded-lg border border-popover-border bg-popover px-3 py-2 text-[12px] leading-relaxed text-popover-foreground shadow-lg">
      <div className="font-semibold">{label}</div>
      <p className="mt-1 text-muted-foreground">{body}</p>
    </div>
  );
  return isMobile ? (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-[min(280px,calc(100vw-2rem))] border-popover-border bg-popover p-0">{card}</PopoverContent>
    </Popover>
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="top" align="start" className="max-w-[280px] whitespace-normal border border-popover-border bg-popover p-0 text-popover-foreground">{card}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Projection Sensitivity: how much the customized projection changes when a single factor is removed.
 *
 * The arithmetic is untouched. The projection without a factor is the same line and adjustments with that
 * factor's own contribution taken out, so the column reconciles with the projection shown above. A factor
 * that cannot be estimated is reported as unavailable rather than as a fabricated zero effect.
 */
export function FactorList({ factors, disabled, onToggle, onReset, onDisableAll, line, unit }: {
  factors: PredictionFactor[]; disabled: string[]; onToggle: (key: string) => void; onReset: () => void; onDisableAll: () => void;
  line: number | null; unit: string;
}) {
  if (!factors.length) return <section className="panel p-4"><h2 className="font-bold">Projection Sensitivity</h2><p className="text-xs text-muted-foreground mt-2">Enter a line and use a player with enough pregame history. The independent projection and historical research remain available.</p></section>;

  const isOn = (f: PredictionFactor) => f.available !== false && !disabled.includes(f.key);
  const enabled = factors.filter(isOn);
  const sum = enabled.reduce((total, f) => total + f.contribution, 0);
  const canAnchor = line !== null && Number.isFinite(line);
  const custom = canAnchor ? (enabled.length ? line! + sum : line!) : null;
  const projectionWithout = (f: PredictionFactor) => {
    if (!canAnchor || f.available === false) return null;
    return line! + enabled.filter((e) => e.key !== f.key).reduce((total, e) => total + e.contribution, 0);
  };
  const maxImpact = Math.max(...factors.filter((f) => f.available !== false).map((f) => Math.abs(f.contribution)), 1);
  const ordered = [...factors].sort((a, b) => {
    if ((a.available === false) !== (b.available === false)) return a.available === false ? 1 : -1;
    return Math.abs(b.contribution) - Math.abs(a.contribution);
  });

  return (
    <section className="panel p-4 md:p-4" data-testid="section-factors">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold">Projection Sensitivity</h2>
          <p className="text-[11px] text-muted-foreground">See how much your projection changes when individual factors are removed.</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={onDisableAll} className="btn-o !text-[11px]" data-testid="button-disable-all">Disable all</button>
          <button onClick={onReset} className="btn-o !text-[11px]" data-testid="button-enable-all">Enable all</button>
          <button onClick={onReset} disabled={!disabled.length} className="btn-o !text-[11px]" data-testid="button-reset-factors">Reset factors</button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_92px_94px] gap-x-2 label-xs !text-[9.5px] border-b border-border pb-1.5">
        <span>Factor</span><span className="text-right">Impact</span><span className="text-right">Without it</span>
      </div>
      <ul data-testid="list-sensitivity">
        {ordered.map((f) => {
          const on = isOn(f);
          const unavailable = f.available === false;
          const tone = unavailable || !on ? "text-muted-foreground" : f.contribution > 0 ? "text-positive" : f.contribution < 0 ? "text-negative" : "text-muted-foreground";
          const without = projectionWithout(f);
          const width = unavailable ? 0 : Math.min(100, (Math.abs(f.contribution) / maxImpact) * 100);
          return (
            <li key={f.key} className="grid grid-cols-[minmax(0,1fr)_92px_94px] gap-x-2 items-center py-[7px] border-b border-border/50 last:border-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  role="switch"
                  aria-checked={on}
                  disabled={unavailable}
                  aria-label={`${on ? "Disable" : "Enable"} ${f.label}`}
                  onClick={() => onToggle(f.key)}
                  data-testid={`toggle-factor-${f.key}`}
                  className={`relative h-[18px] w-9 shrink-0 rounded-full border transition-colors ${on ? "bg-primary border-primary" : "bg-muted border-input"}`}
                >
                  <span className={`absolute top-[2px] h-3 w-3 rounded-full bg-white transition-all ${on ? "left-[19px]" : "left-[2px]"}`} />
                </button>
                <FactorInfo label={f.label} body={`${factorHelp(f.key)} ${factorDirectionNote({ contribution: f.contribution, available: !unavailable, active: on, unit })}`} testid={`info-factor-${f.key}`} />
                <span className={`min-w-0 flex-1 truncate text-[13px] ${on ? "" : "text-muted-foreground"}`} title={f.label}>{f.label}</span>
                <span className={`shrink-0 rounded px-1.5 py-[1px] text-[9.5px] uppercase tracking-wider ${unavailable ? "bg-muted text-muted-foreground" : on ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                  {unavailable ? "Unavailable" : on ? "On" : "Off"}
                </span>
              </div>
              <div className="text-right">
                <span className={`tnum text-[13px] font-semibold ${tone}`} data-testid={`impact-${f.key}`}>{unavailable ? "—" : signed(f.contribution, 1)}</span>
                <span className="mt-1 block h-1 rounded bg-muted overflow-hidden">
                  <span className={`block h-full ${f.contribution < 0 ? "bg-negative" : "bg-primary"}`} style={{ width: `${width}%` }} />
                </span>
              </div>
              <div className="tnum text-right text-[13px] text-muted-foreground" data-testid={`without-${f.key}`}>
                {unavailable ? "—" : without === null ? "Enter a line" : fmt(without, 1)}
              </div>
            </li>
          );
        })}
      </ul>

      <p className="text-[11.5px] mt-2.5" data-testid="text-sensitivity-summary">
        {custom === null
          ? "Enter a sportsbook or hypothetical line to see how the enabled factors move it."
          : enabled.length === 0
            ? `No factors are enabled, so the projection equals the line at ${fmt(line, 1)} ${unit}.`
            : `Enabled factors move the projection ${signed(sum, 1)} ${unit} from the line: line ${fmt(line, 1)} ${signed(sum, 1)} = ${fmt(custom, 1)} ${unit}.`}
      </p>
      <p className="text-[11px] text-muted-foreground mt-1">All off equals the line exactly. A projection that changes a lot when a factor is removed is sensitive to that factor; this says nothing about how accurate the projection is.</p>

      <details className="mt-2.5 text-[11px] text-muted-foreground">
        <summary className="cursor-pointer select-none hover:text-foreground" data-testid="text-factor-reference">Technical detail and reference conditions</summary>
        <p className="mt-1.5">{FACTOR_REFERENCE_NOTE}</p>
        <p className="mt-1.5">Each factor's adjustment is measured against up to 20 earlier regular-season appearances of this player, with at least three observations per changed input.</p>
        <ul className="mt-1.5 space-y-1">
          {ordered.filter((f) => f.available !== false).map((f) => (
            <li key={f.key}><span className="text-foreground">{f.label}</span>: {f.sampleSize ?? 0} reference observations{f.explanation ? ` — ${f.explanation}` : ""}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** A truthful, shared-scale comparison of the actual line and engine-produced projections. */
export function ProjectionOverview({ defaultProjection, customProjection, neutralBaseline, line, lineLabel, propLabel, probabilities }: {
  defaultProjection: number;
  customProjection: number | null;
  neutralBaseline: number;
  line: number | null;
  lineLabel: string;
  propLabel: string;
  probabilities: PredictionProbabilities | null;
}) {
  const values = [defaultProjection, ...(customProjection === null ? [] : [customProjection]), neutralBaseline, ...(line === null ? [] : [line])];
  const max = Math.max(1, ...values) * 1.12;
  const barWidth = (value: number) => `${Math.max(0, Math.min(100, (value / max) * 100))}%`;
  const rows = [
    ...(line === null ? [] : [{ label: lineLabel, value: line, tone: "bg-slate-400", text: "text-slate-300" }]),
    { label: "Independent Model", value: defaultProjection, tone: "bg-primary", text: "text-primary" },
    ...(customProjection === null ? [] : [{ label: "Custom Projection", value: customProjection, tone: "bg-sky-400", text: "text-sky-300" }]),
  ];

  return (
    <section className="panel p-4 md:p-4" data-testid="panel-projection-overview">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold">Projection Overview</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">{propLabel} · all values on the same scale</p>
        </div>
      </div>

      <div className="mt-4 space-y-3" role="img" aria-label={`Line and projections comparison, measured in ${propLabel}`}>
        {line === null && (
          <div className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground" data-testid="status-no-line">
            No sportsbook line is available and no manual line has been entered.
          </div>
        )}
        {rows.map((row) => (
          <div key={row.label} className="grid grid-cols-[minmax(104px,140px)_minmax(0,1fr)_52px] items-center gap-2">
            <span className="text-[11px] sm:text-xs text-muted-foreground truncate" title={row.label}>{row.label}</span>
            <div className="h-3 rounded-sm bg-background/70 overflow-hidden">
              <div className={`h-full rounded-sm ${row.tone}`} style={{ width: barWidth(row.value) }} />
            </div>
            <span className={`tnum text-xs text-right font-semibold ${row.text}`}>{fmt(row.value, 1)}</span>
          </div>
        ))}
        <div className="flex justify-between pl-[148px] pr-[58px] text-[9px] tnum text-muted-foreground">
          <span>0</span><span>{fmt(max / 4, 0)}</span><span>{fmt(max / 2, 0)}</span><span>{fmt((max * 3) / 4, 0)}</span><span>{fmt(max, 0)}</span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
        <span className="text-muted-foreground">Independent model probabilities below are not scenario probabilities.</span>
        {customProjection === null && <span className="text-amber-200">Custom projection unavailable for these factor settings.</span>}
        {customProjection === defaultProjection && <span className="text-muted-foreground">Custom matches default until factors change.</span>}
        {line !== null && <span className="text-muted-foreground" data-testid="text-line-source">{lineLabel}</span>}
      </div>

      {probabilities && line !== null ? (
        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border/70 pt-3" data-testid="panel-threshold-probabilities">
          <Probability label="Over" value={probabilities.over} tone="text-primary" />
          <Probability label="Under" value={probabilities.under} tone="text-rose-300" />
          <Probability label="Push" value={probabilities.push} tone="text-muted-foreground" />
        </div>
      ) : (
        <p className="mt-3 border-t border-border/70 pt-3 text-[10.5px] text-muted-foreground">
          Over, under and push probabilities appear when the default model has a valid line to evaluate.
        </p>
      )}
      {customProjection !== null && customProjection !== defaultProjection && (
        <p className="mt-2 text-[10.5px] text-muted-foreground">
          The custom scenario is engine-produced; over, under and push probabilities are available only for the default model.
        </p>
      )}
    </section>
  );
}

function Probability({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div>
      <div className="label-xs !text-[9px]">{label}</div>
      <div className={`tnum text-sm font-semibold ${tone}`}>{Math.round(value * 100)}%</div>
    </div>
  );
}

type RecentGamePoint = { gameId: string; week: number; opponent: string; value: number | null; axisLabel: string };

/** Historical values and all reference lines share the same numeric axis. Null observations stay gaps. */
export function RecentForm({ games, statKey, label, projection, line, limit = 5, onLimitChange, lineLabel }: {
  games: { gameId: string; week: number; opponent: string; stats: Record<string, number | null> }[];
  statKey: string; label: string; projection: number; line: number | null; limit?: number; onLimitChange?: (n: number) => void; lineLabel?: string;
}) {
  const recent: RecentGamePoint[] = games.slice(-Math.min(20, Math.max(1, limit))).map((g) => ({
    gameId: g.gameId, week: g.week, opponent: g.opponent,
    value: g.stats?.[statKey] ?? null,
    axisLabel: `W${g.week} ${g.opponent}`,
  }));
  const values = recent.map((r) => r.value).filter((v): v is number => v !== null);
  const known = [...values, projection, ...(line === null ? [] : [line])];
  const countStat = ["carries", "receptions", "attempts"].includes(statKey);
  const dataMax = Math.max(1, ...known) * 1.12;
  const roughStep = dataMax / 5;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const normalizedStep = roughStep / magnitude;
  const niceFactor = normalizedStep <= 1 ? 1 : normalizedStep <= 2 ? 2 : normalizedStep <= 5 ? 5 : 10;
  const step = countStat ? Math.max(1, Math.ceil(niceFactor * magnitude)) : niceFactor * magnitude;
  const axisMax = Math.ceil(dataMax / step) * step;
  const axisTicks = Array.from({ length: Math.floor(axisMax / step) + 1 }, (_, i) => i * step);
  const tickDigits = step >= 1 || countStat ? 0 : Math.min(2, Math.ceil(-Math.log10(step)));
  return (
    <section className="panel p-4 md:p-4" data-testid="section-recent-form">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-base font-bold">Recent Performance</h2>
          <p className="text-[11px] text-muted-foreground">Regular-season appearances across seasons; descriptive history, not a predictive adjustment.</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Actual {label.toLowerCase()} by game</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Recent game window">
          {[5, 10, 20].map((n) => (
            <button key={n} type="button" className="chip !px-2 !py-1 !text-[10px]" data-on={limit === n} aria-pressed={limit === n}
              onClick={() => onLimitChange?.(n)} data-testid={`button-recent-window-${n}`}>
              Last {n}
            </button>
          ))}
        </div>
      </div>
      {!values.length ? (
        <p className="text-sm text-muted-foreground">No recorded {label.toLowerCase()} values are available for the selected games, so nothing is charted.</p>
      ) : (
        <div className="h-[220px] w-full" data-testid="chart-recent-performance">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={recent} margin={{ top: 8, right: 12, bottom: 2, left: -14 }}>
              <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 5" vertical={false} />
              <XAxis dataKey="axisLabel" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} axisLine={{ stroke: "hsl(var(--border))" }} tickLine={false} interval="preserveStartEnd" />
              <YAxis domain={[0, axisMax]} ticks={axisTicks} tickFormatter={(value) => fmt(Number(value), tickDigits)}
                tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 10 }} tickLine={false} axisLine={false} width={42} allowDecimals={!countStat} />
              <ChartTooltip content={(props) => {
                const point = props.payload?.[0]?.payload as RecentGamePoint | undefined;
                if (!props.active || !point || point.value === null) return null;
                return (
                  <div className="rounded-md border border-border bg-popover px-3 py-2 text-xs shadow-lg">
                    <div className="text-muted-foreground">Week {point.week} · {point.opponent}</div>
                    <div className="tnum mt-1 font-semibold text-foreground">{fmt(point.value)} {label}</div>
                  </div>
                );
              }} />
              <ReferenceLine y={projection} stroke="#68f58a" strokeDasharray="5 4" strokeWidth={1.5} />
              {line !== null && <ReferenceLine y={line} stroke="#a5b4fc" strokeDasharray="2 4" strokeWidth={1.5} />}
              <Line type="monotone" dataKey="value" name="Actual" stroke="#68f58a" strokeWidth={2.5} connectNulls={false}
                dot={{ r: 3.5, fill: "#68f58a", stroke: "#0b1422", strokeWidth: 2 }}
                activeDot={{ r: 5, fill: "#a6ff69", stroke: "#0b1422", strokeWidth: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-[10.5px] text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-[2px] w-4 border-t border-dashed border-primary" /> Default projection {fmt(projection)} {label}</span>
        {line !== null && <span className="flex items-center gap-1.5"><span className="h-[2px] w-4 border-t border-dotted border-indigo-300" /> {lineLabel ?? "Line"} {fmt(line)}</span>}
      </div>
      {line !== null && <p className="text-xs text-muted-foreground mt-3" data-testid="dashboard-hit-rates">Threshold {line}: {values.length} eligible appearances · {values.filter(v => v > line).length} over ({values.length ? (values.filter(v => v > line).length / values.length * 100).toFixed(1) : "0"}%) · {values.filter(v => v < line).length} under · {values.filter(v => v === line).length} pushes. Pushes stay in the denominator. Missing values are excluded. Compared with the selected threshold, not each game's historical sportsbook line; not a future probability.</p>}
    </section>
  );
}

/** A single labelled value. Missing stays an em dash rather than a fabricated number. */
export function StatTile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "positive" | "negative" | "muted" }) {
  const colour = tone === "positive" ? "text-positive" : tone === "negative" ? "text-negative" : tone === "muted" ? "text-muted-foreground" : "";
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="label-xs">{label}</div>
      <div className={`font-display text-xl font-bold tnum mt-1 ${colour}`}>{value}</div>
      {hint && <div className="text-[10.5px] text-muted-foreground mt-0.5">{hint}</div>}
    </div>
  );
}
