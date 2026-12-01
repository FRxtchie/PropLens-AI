import { useState } from "react";
import { BarChart3, ChevronDown, ChevronRight, Info } from "lucide-react";
import { getGetSportsbookPropQueryKey, getGetSportsbookBudgetQueryKey, useGetSportsbookProp, useGetSportsbookBudget, useRefreshSportsbook } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { fmt, signed } from "@/lib/projection-format";

const price = (odds: number | null): string => {
  if (odds === null) return "—";
  return odds > 0 ? "+" + odds : String(odds);
};

const age = (minutes: number | null): string => {
  if (minutes === null) return "capture time unknown";
  if (minutes < 1) return "captured just now";
  if (minutes < 60) return "captured " + minutes + " min ago";
  const hours = Math.floor(minutes / 60);
  return "captured " + hours + "h " + (minutes % 60) + "m ago";
};

const day = (value: string | null): string => {
  if (!value) return "date unknown";
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : value;
};

/**
 * The cached sportsbook picture for the selected player and statistic.
 *
 * Nothing here fetches from the provider: if no line is cached the panel says so and shows no number.
 * Thresholds and prices are kept apart, because the same price at a different threshold is a
 * different bet, and a stale snapshot is labelled stale rather than quietly presented as current.
 */
export function SportsbookPanel({ playerId, gameId, prop, projection, established, onUseLine, testid }: {
  playerId: string;
  gameId: string;
  prop: string;
  projection: number | null;
  established: boolean;
  onUseLine: (line: number, quote?: { bookmaker: string; label: string; capturedAt: string }) => void;
  testid?: string;
}) {
  const [open, setOpen] = useState(false);
  const [refreshNote, setRefreshNote] = useState("");
  const cache = useQueryClient();
  const budget = useGetSportsbookBudget({ query: { queryKey: getGetSportsbookBudgetQueryKey(), staleTime: 60_000, retry: false, refetchOnWindowFocus: false } });
  // The server decides who may spend credits. The control is only shown when this caller is allowed.
  const mayRefresh = budget.data?.refreshAuthorization === "owner" || budget.data?.refreshAuthorization === "development";
  const refresh = useRefreshSportsbook({ mutation: {
    onSuccess: (result) => { setRefreshNote(result.ok ? `Stored ${result.written} quotes; ${result.creditsUsed ?? "unknown"} credits used.` : result.reason ?? "Refresh unavailable."); cache.invalidateQueries({ queryKey: ["/api/sportsbook/prop"] }); cache.invalidateQueries({ queryKey: ["prop-projection"] }); },
    onError: (error) => setRefreshNote((error as { data?: { error?: string } }).data?.error ?? "Quote refresh unavailable. The cache and manual entry still work."),
  } });
  const [expanded, setExpanded] = useState(true);
  const params = { gameId, playerId, prop, projection: projection ?? undefined, established };
  const query = useGetSportsbookProp(params, {
    query: { queryKey: getGetSportsbookPropQueryKey(params), enabled: !!gameId && !!playerId && !!prop, retry: false, staleTime: 5 * 60_000 },
  });
  const view = query.data;

  return (
    <section className="panel p-4" data-testid={testid ?? "panel-sportsbook"}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-base font-bold">Sportsbook Comparison</h2>
        </div>
        {view && view.available && (
          <span
            className={"text-[10.5px] uppercase tracking-wide " + (view.freshness === "fresh" ? "text-muted-foreground" : "text-negative")}
            data-testid="sportsbook-freshness"
          >
            {view.freshness === "fresh" ? "Fresh" : "Outdated Line"}{view.snapshotType ? " · " + view.snapshotType : ""}
          </span>
        )}
        <button className="text-[10.5px] text-muted-foreground hover:text-foreground" aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)} data-testid="button-toggle-sportsbook-panel">
          {expanded ? "Hide details" : "Details"}
        </button>
      </div>
      {mayRefresh ? (
        <button className="btn-o !text-xs mb-2" disabled={refresh.isPending} onClick={() => { setRefreshNote(""); refresh.mutate({ data: { scope: "props", gameId } }); }} data-testid="button-refresh-quotes">{refresh.isPending ? "Refreshing…" : "Refresh game quotes (about 10 credits)"}</button>
      ) : budget.data ? (
        <p className="text-[11px] text-muted-foreground mb-2" data-testid="refresh-owner-only">Line refresh is restricted to the project owner on this server. Every line below comes from the stored cache; nothing is fetched for you.</p>
      ) : null}
      {refreshNote && <p role="status" className="text-xs text-muted-foreground mb-2">{refreshNote}</p>}

      {view?.available && !expanded && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-testid="sportsbook-summary">
          <span className="label-xs !text-[9px]">Consensus Line</span>
          <span className="tnum text-xl font-bold">{fmt(view.consensusLine)}</span>
          <span className="text-[10.5px] text-muted-foreground">{view.booksPosting} book{view.booksPosting === 1 ? "" : "s"} · {age(view.ageMinutes)}</span>
        </div>
      )}

      {query.isError ? (
        <p className="text-[12.5px] text-muted-foreground" data-testid="sportsbook-error">
          The sportsbook cache could not be read. No line is estimated in its place.
        </p>
      ) : !view ? (
        <div className="h-16 rounded border border-border bg-muted/30 animate-pulse" />
      ) : !view.available ? (
        <div data-testid="sportsbook-unavailable">
          <p className="text-[12.5px] text-muted-foreground">{view.reason}</p>
          <p className="text-[11.5px] text-muted-foreground mt-2">
            Use the manual line above instead. Nothing is shown when no market line is stored.
          </p>
        </div>
      ) : (
        <div className={`${expanded ? "space-y-3" : "hidden"}`} data-testid="sportsbook-available">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <div className="label-xs">Consensus Line</div>
              <div className="tnum text-lg font-semibold" data-testid="sportsbook-consensus-line">{fmt(view.consensusLine)}</div>
            </div>
            <div>
              <div className="label-xs">Over</div>
              <div className="tnum text-lg" data-testid="sportsbook-over">{price(view.consensusOverOdds)}</div>
            </div>
            <div>
              <div className="label-xs">Under</div>
              <div className="tnum text-lg" data-testid="sportsbook-under">{price(view.consensusUnderOdds)}</div>
            </div>
          </div>

          <p className="text-[11.5px] text-muted-foreground">
            {view.booksPosting} book{view.booksPosting === 1 ? "" : "s"} at the widest line · {age(view.ageMinutes)}
            {view.capturedAt ? " · " + day(view.capturedAt) : ""}
          </p>

          {view.model.gap !== null && (
            <div className="rounded border border-border p-2.5" data-testid="sportsbook-model-gap">
              <div className="label-xs mb-1">Model vs. Market</div>
              <div className="text-[12.5px] tnum">
                <span className="text-muted-foreground">projection {fmt(view.model.projection, 2)}</span>
                {" · "}
                <span className="text-foreground font-medium">
                  {signed(view.model.gap!)} {view.model.direction === "over" ? "above the line" : view.model.direction === "under" ? "below the line" : "level with the line"}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                {view.model.score !== null
                  ? "Model vs. sportsbook difference, adjusted for typical error: the gap between the projection and the line, divided by how much this statistic usually varies (" + view.model.score.toFixed(2) + "×)."
                  : "No typical-error figure is recorded for this statistic, so the gap is shown in raw units only."}
                {view.model.withinValidationNoise ? " The gap is inside the usual error for this statistic, so it is not a meaningful difference." : " This is a difference between an estimate and a line, not a proven edge."}
              </p>
            </div>
          )}

          <div className="flex gap-2">
            <button className="btn-o" onClick={() => onUseLine(view.consensusLine!)} data-testid="button-use-sportsbook-line">
              Use consensus as manual threshold
            </button>
            <button
              className="btn-o"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              data-testid="button-toggle-sportsbook-comparison"
            >
              {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              Compare sportsbooks
            </button>
          </div>

          {open && (
            <div className="pt-3 border-t border-border space-y-3" data-testid="sportsbook-comparison">
              <p className="text-[11px] text-muted-foreground">
                Lines are grouped by line. Books are only compared with each other at the same line, because a
                different price at a different line is a different bet.
              </p>
              {view.thresholds.map((t) => (
                <div key={t.line} className="rounded border border-border p-2.5" data-testid={"sportsbook-threshold-" + t.line}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[12.5px] tnum font-medium">{fmt(t.line)}</div>
                    <div className="text-[11.5px] text-muted-foreground tnum">
                      {t.bookCount} book{t.bookCount === 1 ? "" : "s"} · over {price(t.overOdds)} · under {price(t.underOdds)}
                    </div>
                  </div>
                  <ul className="mt-1.5 space-y-1">
                    {t.books.map((b) => (
                      <li key={b.bookmaker} className="flex justify-between gap-3 text-[11.5px]">
                        <span className="text-muted-foreground">{b.label}{b.capturedAt ? ` · ${day(b.capturedAt)}` : ""}</span>
                        <span className="tnum shrink-0">over {price(b.overOdds)} · under {price(b.underOdds)}</span>
                         {b.capturedAt && <button className="underline text-primary" onClick={() => onUseLine(t.line, { bookmaker: b.bookmaker, label: b.label, capturedAt: b.capturedAt! })} data-testid={`use-quote-${b.bookmaker}`}>Use {b.label} line</button>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          {view.history.available && view.history.games.length > 0 && (
            <div className="pt-3 border-t border-border" data-testid="sportsbook-history">
              <div className="label-xs mb-1.5">Against the closing line, last {Math.min(view.history.games.length, 8)} games</div>
              <div className="text-[12.5px] tnum">
                {view.history.comparison.graded} graded · {view.history.comparison.over} over · {view.history.comparison.under} under · {view.history.comparison.push} push
                {view.history.comparison.overRate !== null ? " · " + Math.round(view.history.comparison.overRate * 100) + "% over" : ""}
              </div>
              {view.history.missingActuals > 0 && (
                <p className="text-[11px] text-muted-foreground mt-1">
                  {view.history.missingActuals} game{view.history.missingActuals === 1 ? " has" : "s have"} no recorded result here and {view.history.missingActuals === 1 ? "is" : "are"} left ungraded, not counted as a loss.
                </p>
              )}
              <ul className="mt-2 space-y-1">
                {view.history.games.slice(0, 8).map((g) => (
                  <li key={g.gameId} className="flex justify-between gap-3 text-[11.5px]">
                    <span className="text-muted-foreground">{day(g.gameDate)}</span>
                    <span className="tnum">
                      line {fmt(g.line)} · result {g.actual === null ? "not recorded" : fmt(g.actual)}
                      {g.result ? " (" + g.result + ")" : ""}
                    </span>
                  </li>
                ))}
              </ul>
              <ul className="mt-2 space-y-1.5">
                {view.history.limitations.map((l) => (
                  <li key={l} className="text-[11px] text-muted-foreground flex gap-2"><Info className="h-3.5 w-3.5 mt-[2px] shrink-0" />{l}</li>
                ))}
              </ul>
            </div>
          )}

          {view.attribution.map((a) => (
            <p key={a} className="text-[11px] text-muted-foreground">{a}</p>
          ))}
          <ul className="space-y-1.5">
            {view.limitations.map((l) => (
              <li key={l} className="text-[11px] text-muted-foreground flex gap-2"><Info className="h-3.5 w-3.5 mt-[2px] shrink-0" />{l}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
