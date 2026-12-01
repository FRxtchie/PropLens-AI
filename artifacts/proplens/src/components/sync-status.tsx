import type { NflStatus } from "@workspace/api-client-react";

const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

const when = (iso: string | null | undefined) => {
  if (!iso) return "Never";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "Unavailable" : dateTimeFormatter.format(date);
};

export function SyncSummary({ status }: { status: NflStatus }) {
  const g = status.latestGame;
  const att = status.lastAttempt;
  const failing = att && att.status !== "success";
  return (
    <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-2.5" data-testid="sync-summary">
      <div className="rounded-xl border border-border bg-background/40 p-3">
        <div className="label-xs">Last successful sync</div>
        <div className="text-sm font-semibold mt-1" data-testid="text-last-sync">{when(status.lastSuccessfulSyncAt)}</div>
        {failing && <div className="text-[11px] text-[hsl(38_95%_65%)] mt-1">Latest attempt {att.status} ({when(att.at)}); showing the last validated data.</div>}
      </div>
      <div className="rounded-xl border border-border bg-background/40 p-3">
        <div className="label-xs">Latest completed game</div>
        <div className="text-sm font-semibold mt-1 tnum" data-testid="text-latest-game">{g ? `${g.awayTeam} ${g.awayScore} @ ${g.homeTeam} ${g.homeScore}` : "—"}</div>
        {g && <div className="text-[11px] text-muted-foreground mt-1 tnum">{g.date} · {g.seasonType === "POST" ? "Playoffs" : `Week ${g.week}`}, {g.season}</div>}
      </div>
      <div className="rounded-xl border border-border bg-background/40 p-3">
        <div className="label-xs">Source last updated</div>
        <div className="text-sm font-semibold mt-1">{when(status.upstreamUpdatedAt)}</div>
        <div className="text-[11px] text-muted-foreground mt-1">nflverse release files</div>
      </div>
      <div className="rounded-xl border border-border bg-background/40 p-3">
        <div className="label-xs">Coverage</div>
        <div className="text-sm font-semibold mt-1 tnum">{status.totals.teams} teams · {status.totals.playersWithStats.toLocaleString("en-US")} players</div>
        <div className="text-[11px] text-muted-foreground mt-1 tnum">{status.seasons.length ? `${Math.min(...status.seasons)}–${Math.max(...status.seasons)}` : "—"} · {status.totals.completedGames.toLocaleString("en-US")} games</div>
      </div>
    </div>
  );
}
