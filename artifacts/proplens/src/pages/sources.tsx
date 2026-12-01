import { ExternalLink, RefreshCw } from "lucide-react";
import { useGetDataSources, useGetNflStatus, getGetNflStatusQueryKey } from "@workspace/api-client-react";
import { PageHead } from "@/components/shell";
import { Empty, Panel } from "@/components/research";
import { Skeleton } from "@/components/ui/skeleton";
import { SyncSummary } from "@/components/sync-status";

export default function SourcesPage() {
  const { data = [], isLoading, isError, refetch } = useGetDataSources();
  const { data: status } = useGetNflStatus({ query: { queryKey: getGetNflStatusQueryKey() } });
  return (
    <>
      <PageHead kicker="Provenance" title="Where every number comes from" sub="Every statistic comes from nflverse. Source values are stored as published; totals, averages, records, standings and rankings are calculated in code." />
      <Panel kicker="Research guide" title="Models, lines and historical hit rates" className="mb-5">
        <div className="text-sm text-muted-foreground space-y-3">
          <p>NFL history starts in 2020 and is attributed to nflverse under CC BY 4.0. Current-season coverage is partial. Missing observations are never turned into zero.</p>
          <p>EndzoneAPI supplies sportsbook quotes. Each selected book, threshold and capture timestamp comes from the stored quote record. Cached data may be stale; manually entered lines are hypothetical thresholds, never sportsbook quotes. Refreshing is an explicit, metered action, not a page-load request. EndzoneAPI permits individual in-app display and storage; raw odds feeds and bulk exports are prohibited. No league or sportsbook endorsement is claimed.</p>
          <p>The six frozen holdout-v1 independent models remain unchanged. The experimental scenario starts at your selected line, then adds enabled relative adjustments. We compare the same fitted model under upcoming circumstances and this player's typical prior pregame circumstances: per-input medians across up to 20 earlier regular-season appearances, at least three observations per changed input. Disjoint grouped Shapley attribution makes the adjustments add up to that difference. No arbitrary percentage weights are used.</p>
          <p>The eight supported groups are playing time and opportunities, opposing defense, team offense, experience, depth chart history, injury history, teammate injury history, and home/away and rest. Missing groups are unavailable, not a zero-effect estimate. Recent production stays fixed between the scenarios, and is still shown in historical graphs. All adjustments off equals the selected line exactly; reset restores all supported factors.</p>
          <p>This is not a tested improvement over sportsbook forecasts: sufficient historical sportsbook lines are unavailable. Books may already price the same circumstances, causing double counting. Only the independent model has its own tested probabilities; neither custom scenarios nor historical hit rates are calibrated upcoming-game probabilities.</p>
          <p>Historical hit rate means overs divided by eligible recorded appearances, including pushes in the denominator. Missing observations and unplayed games are excluded. Last 5/10/20 and research filters compare actual performance with the currently selected threshold, not necessarily each game's original sportsbook line. The Performance Lab separately labels reconstructed statistics and historical-line coverage.</p>
          <p>The AI explains verified backend results; it cannot invent adjustment values. Injuries and depth charts are historical proxies, not medical forecasts. Weather, stadium and turf features have been removed from active scope. Research only: uncertain estimates, no guarantees, betting advice or demonstrated profit.</p>
        </div>
      </Panel>
      {status && (
        <Panel kicker="Data freshness" title="Synchronization" className="mb-5">
          <SyncSummary status={status} />
          <div className="overflow-x-auto -mx-1 mt-5"><table className="w-full text-[13px]" data-testid="table-coverage">
            <thead><tr className="label-xs text-left">{["Season", "Games", "Completed", "Player-game rows", "Team-game rows", "Player-season rows", "Roster rows"].map((h, i) => <th key={h} className={`font-normal px-2 py-2 border-b border-border ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{status.coverage.map((c) => (
              <tr key={c.season} className="border-b border-border/50"><td className="px-2 py-1.5 tnum">{c.season}</td>
                {[c.games, c.completedGames, c.playerGameRows, c.teamGameRows, c.playerSeasonRows, c.rosterRows].map((v, i) => <td key={i} className="px-2 tnum text-right">{v.toLocaleString("en-US")}</td>)}</tr>))}</tbody></table></div>
          <p className="text-[11px] text-muted-foreground mt-3">{status.syncSchedule}</p>
        </Panel>
      )}
      {isLoading ? <div className="grid md:grid-cols-2 gap-4">{[0, 1].map((i) => <Skeleton key={i} className="h-44 rounded-xl" />)}</div> :
        isError ? <Empty title="Sources unavailable" body="Could not load provenance." action={<button className="btn-o" onClick={() => refetch()} data-testid="button-retry-sources"><RefreshCw className="h-4 w-4" />Retry</button>} /> :
        !data.length ? <Empty title="No sources registered" body="The API reports no data sources." /> :
        <div className="grid md:grid-cols-2 gap-4">
          {data.map((s, i) => (
            <div key={i} className="panel p-5 rise" style={{ animationDelay: `${i * 60}ms` }} data-testid={`card-source-${i}`}>
              <div className="flex justify-between gap-3">
                <h3 className="font-display text-xl font-semibold">{s.name}</h3>
                <span className="h-fit text-[11px] font-mono uppercase rounded px-2 py-1 border text-primary border-primary/40 text-right">{s.status}</span>
              </div>
              <p className="text-sm text-muted-foreground mt-3">{s.notes}</p>
              <div className="mt-4 flex flex-wrap justify-between gap-2 text-xs">
                <span className="text-muted-foreground">License: <span className="text-foreground">{s.license}</span></span>
                {s.url && <a href={s.url} target="_blank" rel="noreferrer" className="text-primary inline-flex items-center gap-1 hover:underline" data-testid={`link-source-${i}`}>Open <ExternalLink className="h-3 w-3" /></a>}
              </div>
            </div>
          ))}
        </div>}
    </>
  );
}
