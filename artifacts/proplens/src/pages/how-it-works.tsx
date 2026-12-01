import { useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { ChevronDown } from "lucide-react";
import { PageHead } from "@/components/shell";
import {
  getGetMethodologyQueryKey, getGetPredictionReadinessQueryKey, useGetMethodology, useGetPredictionReadiness,
  type FactorGuide, type ValidationMetric,
} from "@workspace/api-client-react";

/**
 * Aggregate rows copied verbatim from proplens_holdout_v1_results.csv (supplied prediction handoff).
 * Columns: prop, cohort, n, baseline_mae, model_mae, bias, coverage, mean_width, brier.
 * Used only if /api/methodology has not returned its reviewed rows.
 */
const HOLDOUT_CSV: ValidationMetric[] = [
  ["rushing_yards", "established", 846, 22.78680063041765, 21.75236387020473, 0.2436926595281305, 0.8262411347517731, 67.2872340425532, 0.23266980180011385],
  ["rushing_yards", "rookie", 163, 8.316728705465222, 7.12354014866237, 0.9097608429874434, 0.8588957055214724, 22.257668711656443, 0.21392210016549115],
  ["rushing_yards", "all_appearances", 2959, 8.886210701555814, 9.079675836328438, 0.12884265269163775, 0.8665089557282866, 27.278472456911118, 0.20788444416293828],
  ["carries", "established", 846, 3.81418439716312, 3.679432867994168, -0.06643489502993602, 0.8628841607565012, 11.618203309692671, 0.23091117166895275],
  ["carries", "rookie", 163, 1.646060578532156, 1.2372690211701056, 0.028432310220149346, 0.9202453987730062, 3.4171779141104293, 0.12554146450120898],
  ["carries", "all_appearances", 2959, 1.5504689844946895, 1.5002502415520913, -0.014520483787927417, 0.9138222372423116, 4.538357553227442, 0.15658588111618757],
  ["receiving_yards", "established", 1940, 22.509037800687288, 21.2906908585267, -0.7272265181183278, 0.7917525773195876, 60.848453608247425, 0.22991650664069208],
  ["receiving_yards", "rookie", 196, 17.57192466210128, 12.257478755442722, -1.4412018824670727, 0.7653061224489796, 29.489795918367346, 0.1623231848999746],
  ["receiving_yards", "all_appearances", 3413, 16.970667168845672, 15.989272959732457, -0.9394837102705278, 0.799296806328743, 44.5209493114562, 0.22545778862910246],
  ["receptions", "established", 1940, 1.6168213058419243, 1.5375188162819926, -0.03728989681481865, 0.9206185567010309, 5.384536082474227, 0.22836791077854815],
  ["receptions", "rookie", 196, 1.489848811649432, 0.98740945508344, -0.07282790478310198, 0.8826530612244898, 2.693877551020408, 0.1747776928723892],
  ["receptions", "all_appearances", 3413, 1.2887215219224724, 1.2058663736822377, -0.04275256968268941, 0.9273366539701142, 4.049809551714034, 0.21942784770562215],
  ["passing_yards", "established", 359, 69.82400185701022, 64.2641671295765, 6.841432475715949, 0.807799442896936, 202.83844011142062, 0.2302714057565096],
  ["passing_yards", "rookie", 12, 86.61783029554113, 55.36307758486612, -33.365260236482335, 0.8333333333333334, 212.08333333333334, 0.09163737155219039],
  ["passing_yards", "all_appearances", 393, 69.88839189209372, 64.08235627724557, 6.670933229681396, 0.811704834605598, 203.6386768447837, 0.2272615714133618],
  ["attempts", "established", 359, 8.75464252553389, 8.001107125103877, 0.9626222373740319, 0.8523676880222841, 26.050139275766018, 0.22641718526268165],
  ["attempts", "rookie", 12, 10.193022088353414, 9.225560029804843, -6.252078037641983, 0.9166666666666666, 30.916666666666668, 0.25267036235803136],
  ["attempts", "all_appearances", 393, 8.799536568666523, 8.066169528932226, 0.8579468026440656, 0.8575063613231552, 26.35114503816794, 0.22850163808055343],
].map(([prop, cohort, n, baselineMae, modelMae, bias, coverage, meanWidth, brier]) => ({
  prop: prop as string, cohort: cohort as string, n: n as number, baselineMae: baselineMae as number, modelMae: modelMae as number,
  bias: bias as number, coverage: coverage as number, meanWidth: meanWidth as number, brier: brier as number,
}));

const PROP_LABEL: Record<string, string> = {
  rushing_yards: "Rushing yards", carries: "Rushing attempts", receiving_yards: "Receiving yards",
  receptions: "Receptions", passing_yards: "Passing yards", attempts: "Passing attempts",
};
const COHORT_LABEL: Record<string, string> = { established: "Established", rookie: "Rookie", all_appearances: "All appearances" };

const SECTIONS = [
  ["about", "About"], ["data", "Data"], ["method", "Methodology"], ["validation", "Validation"], ["factors", "Factors"],
  ["lab", "Performance Lab"], ["books", "Sportsbook"], ["ai", "AI"], ["dev", "Development"],
] as const;

function Block({ id, kicker, title, children }: { id: string; kicker: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="panel p-5 md:p-6 scroll-mt-24" aria-labelledby={`${id}-h`}>
      <div className="label-xs !text-primary">{kicker}</div>
      <h2 id={`${id}-h`} className="font-display text-xl font-bold mt-1 mb-3">{title}</h2>
      <div className="text-[13.5px] leading-relaxed text-muted-foreground space-y-2.5 [&_strong]:text-foreground [&_strong]:font-semibold">{children}</div>
    </section>
  );
}

function Disclosure({ title, badge, children, testid }: { title: string; badge?: ReactNode; children: ReactNode; testid?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-border bg-background/40" data-testid={testid}>
      <h3>
        <button className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span className="text-[13.5px] text-foreground font-medium flex flex-wrap items-center gap-2">{title}{badge}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </h3>
      {open && <div className="px-3.5 pb-3.5 text-[13px] leading-relaxed text-muted-foreground space-y-2">{children}</div>}
    </div>
  );
}

const f1 = (v: number) => v.toFixed(2);
const pc = (v: number) => `${(v * 100).toFixed(1)}%`;

export default function HowItWorksPage() {
  const readiness = useGetPredictionReadiness({ query: { queryKey: getGetPredictionReadinessQueryKey(), staleTime: 60_000 } });
  const methodology = useGetMethodology({ query: { queryKey: getGetMethodologyQueryKey(), staleTime: 10 * 60_000, retry: false } });
  const m = methodology.data;
  const metrics = m?.metrics?.length ? m.metrics : HOLDOUT_CSV;
  const metricsFromApi = !!m?.metrics?.length;
  const grouped = useMemo(() => {
    const out = new Map<string, ValidationMetric[]>();
    for (const r of metrics) out.set(r.prop, [...(out.get(r.prop) ?? []), r]);
    return [...out.entries()];
  }, [metrics]);
  const snap = readiness.data?.snapshot;

  return (
    <>
      <PageHead
        kicker="Methodology"
        title="How It Works"
        sub="Go Beyond the Box Score. What every number on PropLens means, where it came from, how it was tested, and where it stops being reliable."
      />

      <nav aria-label="Page sections" className="flex gap-1.5 overflow-x-auto pb-2 mb-5 -mx-1 px-1">
        {SECTIONS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className="chip shrink-0">{label}</a>
        ))}
      </nav>

      <div className="space-y-5">
        <Block id="about" kicker="About PropLens" title="Research, not wagers">
          <p>
            PropLens AI is an NFL player-statistics research workspace built as a University of Calgary <strong>ENTI 333</strong> project in Calgary.
            Its tagline, <strong>Go Beyond the Box Score</strong>, is the point: instead of a single number or a pick, every projection is shown with the
            groups of inputs that moved it, the uncertainty around it, the size of the history behind it, and the data it could not see.
          </p>
          <p>
            It does not place, broker or recommend wagers, and it does not claim to beat sportsbooks. Every research change is reversible: switching a factor off,
            removing a longest play or applying an assistant-suggested change never alters the default model output, and can be undone.
          </p>
        </Block>

        <div className="grid lg:grid-cols-2 gap-5 items-start">
          <Block id="data" kicker="Data sources" title="Where the numbers come from">
            <p>
              <strong>nflverse</strong> supplies historical play, player-game, schedule, roster, injury-report and depth-chart data for <strong>2020 to 2026</strong>.
              It is published under CC BY 4.0 with dataset-specific attribution; PropLens reads a synced, timestamped copy rather than live tables, and every projection is tied to a recorded model snapshot.
            </p>
            <p>
              <strong>EndzoneAPI</strong> supplies sportsbook player-prop lines. Quotes are cached with their capture time and bookmaker; pages read the cache and never call the provider
              while you browse. Odds data is shown for research and its redistribution rights are restricted, so it is not exported.
            </p>
            <p>
              Missing values stay missing. A game without a recorded injury, depth or market value is excluded from a filter that needs it, and the count of excluded games is shown.
              A zero means a real zero. 2026 data is a partial season.
            </p>
            <p>Full provenance lives on the <Link href="/sources" className="text-primary hover:underline">sources</Link> page.</p>
          </Block>

          <Block id="method" kicker="Statistical methodology" title="How a projection is built">
            <p>
              Each of the six statistics has its own <strong>statistical model</strong> fitted to player history, recent playing time and opportunities, team and opponent context, venue and rest,
              and earlier injury and depth-chart signals. Players without a regular playing role use separate <strong>rookie and limited-history fallback models</strong>, and are labelled as such.
            </p>
            <p>
              The <strong>independent model</strong> is preserved unchanged. The separate experimental scenario starts from a selected sportsbook quote or a clearly labelled manual line. Its adjustments compare this player's upcoming circumstances with per-input medians from up to 20 earlier pregame observations; at least three valid observations are needed for a changed input.
            </p>
            <p>
              <strong>Custom scenario = selected line + enabled relative adjustments.</strong> The same frozen model evaluates the reference and upcoming inputs. Exact grouped attribution divides that difference among eight disjoint factor groups. Disable all to return exactly to the line; reset to enable all available groups. Recent production, market context and excluded environmental inputs are held fixed, not added as adjustments.
            </p>
            <p>
              Only the <strong>independent projection</strong> carries the original 80% interval and over, under and push probabilities. The custom scenario has no tested interval or calibrated probabilities and has not been validated against sufficient historical sportsbook lines. Sportsbooks may already price these circumstances, so adding adjustments can double-count information. Historical hit rates describe recorded appearances at the selected threshold, including pushes in the denominator; missing values are excluded.
            </p>
            <p>
              Factor impacts are associations learned from 2020 to 2024 data, not causal effects. {snap ? `Projection data was last updated ${snap.exportedAt ? new Date(snap.exportedAt).toLocaleString() : "at an unrecorded time"}.` : ""}
            </p>
          </Block>
        </div>

        <Block id="validation" kicker="Model validation" title="Accuracy on games the model had not previously seen">
          <p>
            The models were <strong>trained on 2020 to 2024</strong>, their intervals and probabilities <strong>tested on 2025</strong>, and then tested once on <strong>2026</strong> games they had not previously seen.
            This looks back at part of the <strong>2026 season</strong>, and assumes the player played; it is not a live forward record.
          </p>
          <ul className="list-disc pl-5 space-y-1">
            <li><strong>Average prediction error</strong> is how far a projection is from the actual result, on average, in the statistic's own units. Lower is better. The <strong>recent-form benchmark</strong> is the player's historical average; the model is compared against it on the same games.</li>
            <li><strong>80% coverage</strong> is the share of actual results that landed inside the 80% interval. Near 80% is the target; it is a population-level property, not a promise for any single game.</li>
            <li><strong>Brier</strong> grades how well the over/under probabilities matched results at made-up test lines. Those lines were generated for testing, not taken from sportsbooks, so these results say nothing about betting profitability.</li>
            <li><strong>The player groups differ.</strong> Regular starters carry the dashboard's probabilities. Rookie rows are small, and rookie quarterbacks are only <strong>12</strong> games, too few to trust.</li>
          </ul>

          <div className="mt-3 overflow-x-auto rounded-lg border border-border" data-testid="table-holdout">
            <table className="w-full min-w-[720px] text-[12.5px]">
              <caption className="sr-only">2026 test metrics by statistic and player group</caption>
              <thead className="bg-background/60">
                <tr className="text-left">
                  {["Statistic", "Player group", "n", "Recent-form error", "Model error", "Difference", "Bias", "80% coverage", "Mean width", "Brier"].map((h) => (
                    <th key={h} scope="col" className="label-xs !text-[9.5px] px-3 py-2 font-normal whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grouped.map(([prop, rows]) => rows.map((r, i) => {
                  const diff = r.modelMae - r.baselineMae;
                  return (
                    <tr key={`${prop}-${r.cohort}`} className={`border-t border-border/60 ${i === 0 ? "border-t-border" : ""}`}>
                      <th scope="row" className="px-3 py-1.5 text-left font-medium text-foreground whitespace-nowrap">{i === 0 ? PROP_LABEL[prop] ?? prop : ""}</th>
                      <td className="px-3 py-1.5 whitespace-nowrap">{COHORT_LABEL[r.cohort] ?? r.cohort}{r.n < 30 && <span className="ml-1.5 text-[10px] text-amber-200 uppercase">small n</span>}</td>
                      <td className="px-3 py-1.5 tnum">{r.n}</td>
                      <td className="px-3 py-1.5 tnum">{f1(r.baselineMae)}</td>
                      <td className="px-3 py-1.5 tnum text-foreground">{f1(r.modelMae)}</td>
                      <td className={`px-3 py-1.5 tnum ${diff > 0 ? "text-amber-200" : ""}`}>{diff > 0 ? "+" : ""}{f1(diff)}</td>
                      <td className="px-3 py-1.5 tnum">{f1(r.bias)}</td>
                      <td className="px-3 py-1.5 tnum">{pc(r.coverage)}</td>
                      <td className="px-3 py-1.5 tnum">{f1(r.meanWidth)}</td>
                      <td className="px-3 py-1.5 tnum">{r.brier.toFixed(3)}</td>
                    </tr>
                  );
                }))}
              </tbody>
            </table>
          </div>
          <p className="text-[11.5px]">
            Source: {metricsFromApi ? `${m!.validationSource} (model ${m!.modelVersion})` : "proplens_holdout_v1_results.csv, supplied prediction handoff"}. Negative difference means the model's error was lower than the benchmark.
            The model did not beat the benchmark everywhere: for all-appearance rushing yards its error was higher. Receiving-yard interval coverage sits slightly under the 80% target.
          </p>
          {m?.limitations?.length ? (
            <ul className="list-disc pl-5 space-y-1 text-[12.5px]">{m.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          ) : null}
        </Block>

        <Block id="factors" kicker="Factor explanations" title="What each factor measures">
          <p>
            The eight groups below support experimental paired adjustments where data is sufficient. They compare typical prior pregame circumstances with the upcoming game, not absolute contributions against a training median. The selected line plus enabled adjustments is the custom scenario; all off equals the line. The independent model remains separate. Injury and depth inputs are historical proxies. Sportsbooks may already price these circumstances; no sportsbook outperformance or calibrated scenario probability has been established.
          </p>
          {methodology.isLoading ? (
            <div className="space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />)}</div>
          ) : methodology.isError || !m ? (
            <div className="rounded-lg border border-border p-3 text-[12.5px]" role="status">
              The factor guide could not be loaded from the methodology service. <button className="text-primary underline" onClick={() => methodology.refetch()}>Try again</button>
            </div>
          ) : m.factors.length === 0 ? (
            <p className="text-[12.5px]">No factor guide entries are published yet.</p>
          ) : (
            <div className="space-y-2" data-testid="factor-guides">
              {[...m.factors].sort((a, b) => Number(b.inModel) - Number(a.inModel)).map((f: FactorGuide) => (
                <Disclosure key={f.key} testid={`factor-guide-${f.key}`} title={f.label}
                  badge={<span className={`text-[10px] font-mono uppercase tracking-wider rounded border px-1.5 py-[1px] ${f.inModel ? "border-primary/40 text-primary" : "border-amber-300/40 text-amber-200"}`}>{f.inModel ? "in model" : "research only"}</span>}>
                  <p><strong>What it measures.</strong> {f.measures}</p>
                  <p><strong>How it is calculated.</strong> {f.calculation}</p>
                  <p><strong>How it affects the projection.</strong> {f.contribution}</p>
                  <p><strong>Limitations.</strong> {f.limitations}</p>
                </Disclosure>
              ))}
            </div>
          )}
        </Block>

        <div className="grid lg:grid-cols-2 gap-5 items-start">
          <Block id="lab" kicker="Performance Lab" title="Exclusions, not simulations">
            <p>When selected, overtime production is excluded first using play-level data. Then the selected <strong>0–10 longest remaining positive plays</strong> in the chosen category are removed from each game. These are regulation-only when overtime has been excluded.</p>
            <p>Every adjusted game's statistics are <strong>verified</strong> against the official box score; games whose plays do not add up are flagged rather than silently adjusted.</p>
            <p>The result describes what the recorded games look like without that play. It is <strong>not a counterfactual</strong>: it does not estimate what would have happened instead.</p>
          </Block>
          <Block id="books" kicker="Sportsbook methodology" title="Cached lines, labelled times">
            <p>Every line carries its bookmaker and capture timestamp. Lines older than an hour are marked outdated.</p>
            <p>The <strong>model vs. sportsbook difference</strong> scales the gap between projection and line by the statistic's typical variation so categories can be compared. It is a difference, <strong>not an edge</strong>, and not evidence of value.</p>
            <p>Historical coverage is incomplete; games without a cached line are never counted as losses.</p>
          </Block>
          <Block id="ai" kicker="Integrated AI" title="An explainer bound to verified numbers">
            <p>The AI Analysis on the projection dashboard uses read-only tools that call the same backend functions as the pages. The server re-fetches every projection, probability and record, and checks each number in an answer against the retrieved evidence.</p>
            <p>Suggested changes, such as switching a factor off, appear as an Apply button you can undo. The default projection is never modified.</p>
            <p>During private development, the assistant is available on demand using project credits, with per-session and per-IP rate limits, capped history, bounded read-only tools, output limits and caching. Public production AI remains disabled until separately authorized. Nothing on this page is AI-generated.</p>
          </Block>
          <Block id="dev" kicker="AI-assisted development" title="How the project was built">
            <p><strong>ChatGPT</strong> was used for requirements engineering and the product brief, data-source evaluation, the prediction feature pipeline and holdout model scripts, and the documented handoff package that defined each phase.</p>
            <p><strong>Replit Agent</strong> integrated that handoff: the nflverse sync, the prediction service and snapshot guards, the dashboard, sportsbook caching, the Performance Lab and this assistant, along with debugging, type checks and automated tests reported in each phase report.</p>
            <p>The research outcomes on this page come from the supplied holdout files, not from either assistant.</p>
          </Block>
        </div>
      </div>
    </>
  );
}
