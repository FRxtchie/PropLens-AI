import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useGetWeek, getGetWeekQueryKey, type WeekGame } from "@workspace/api-client-react";
import { localKickoffLabel, sortGamesByKickoff } from "@/lib/game-time";

function TeamMark({ logo, abbr }: { logo: string | null; abbr: string }) {
  return logo ? <img src={logo} alt="" className="h-[18px] w-[18px] object-contain" loading="lazy" /> : <span className="h-[18px] w-[18px] rounded-sm bg-muted" />;
}

function GameCard({ game, selected, onSelect }: { game: WeekGame; selected: boolean; onSelect: () => void }) {
  const spread = game.spreadLine;
  return (
    <button
      onClick={onSelect}
      aria-pressed={selected}
      data-testid={`card-matchup-${game.gameId}`}
      title={`${game.away.name} at ${game.home.name}`}
      className={`snap-start shrink-0 basis-[calc(25%-9px)] min-w-[200px] h-[82px] rounded-lg border px-3 py-2 text-left transition-colors ${
        selected ? "border-primary/80 bg-primary/10 ring-1 ring-primary/20" : "border-border bg-card hover:border-primary/50"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <TeamMark logo={game.away.logo} abbr={game.away.abbr} />
        <span className="text-[12.5px] font-medium">{game.away.abbr}</span>
        <span className="text-[10px] text-muted-foreground">@</span>
        <TeamMark logo={game.home.logo} abbr={game.home.abbr} />
        <span className="text-[12.5px] font-medium">{game.home.abbr}</span>
      </div>
      <div className="text-[10.5px] text-muted-foreground tnum mt-1">
        {localKickoffLabel(game.gameday,game.gametime)}
      </div>
      <div className="text-[11.5px] tnum mt-0.5">
        {game.completed ? (
          <span className="text-foreground">
            {game.awayScore}–{game.homeScore} <span className="text-muted-foreground">Final</span>
          </span>
        ) : spread !== null && game.favorite ? (
          <span className="text-primary font-medium">
            {game.favorite} -{Math.abs(spread)}
          </span>
        ) : (
          <span className="text-muted-foreground">Line unavailable</span>
        )}
      </div>
    </button>
  );
}

/**
 * The week's matchups. Selecting one filters the player selector to those two teams; selecting it
 * again (or the clear control) removes the filter.
 */
export function WeekCarousel({ selectedId, onSelect, compact = false }: { selectedId: string | null; onSelect: (game: WeekGame | null) => void; compact?: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const [weekParams, setWeekParams] = useState<{ season: number; week: number; seasonType: "REG" }>();
  const { data, isLoading, isError } = useGetWeek(weekParams, { query: { queryKey: getGetWeekQueryKey(weekParams), staleTime: 5 * 60_000 } });
  const changeWeek = (direction: -1 | 1) => {
    if (!data) return;
    const week = data.week + direction;
    if (week < 1 || week > 18) return;
    onSelect(null);
    setWeekParams({ season: data.season, week, seasonType: "REG" });
    row.current?.scrollTo({ left: 0 });
  };
  const nudge = (dir: -1 | 1) => {
    const el = row.current, card = el?.firstElementChild;
    if (!el || !card) return;
    const gap = Number.parseFloat(getComputedStyle(el).columnGap) || 0;
    const step = card.getBoundingClientRect().width+gap;
    const count = Math.max(1,Math.floor((el.clientWidth+gap)/step));
    el.scrollBy({left:dir*count*step,behavior:"smooth"});
  };
  const selected = data?.games.find((g) => g.gameId === selectedId) ?? null;
  // Sort by kickoff only: a later unfinished game never jumps ahead of an earlier completed one.
  const chronologicalGames = data ? sortGamesByKickoff(data.games) : [];

  return (
    <section className={compact ? "mb-3" : "mb-5"} data-testid="section-matchups">
      <div className="flex items-center justify-between gap-3 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <button className="btn-o !p-1" aria-label="Previous NFL week" data-testid="button-week-prev" disabled={!data || data.week <= 1} onClick={() => changeWeek(-1)}><ChevronLeft className="h-3 w-3" /></button>
          <span className="label-xs">{data ? `Week ${data.week} · ${data.season}` : "This week"}</span>
          <button className="btn-o !p-1" aria-label="Next NFL week" data-testid="button-week-next" disabled={!data || data.week >= 18} onClick={() => changeWeek(1)}><ChevronRight className="h-3 w-3" /></button>
          {selected && (
            <button onClick={() => onSelect(null)} className="chip" data-on="true" data-testid="button-clear-matchup">
              {selected.away.abbr}–{selected.home.abbr} <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="flex gap-1 shrink-0">
          <button onClick={() => nudge(-1)} aria-label="Earlier matchups" className="btn-o !p-1.5" data-testid="button-matchup-prev">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button onClick={() => nudge(1)} aria-label="Later matchups" className="btn-o !p-1.5" data-testid="button-matchup-next">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>
      {isError ? (
        <div className="rounded-lg border border-border bg-card px-4 py-6 text-sm text-muted-foreground">
          The schedule could not be loaded. Player selection is still available below.
        </div>
      ) : isLoading || !data ? (
        <div className="flex gap-3 overflow-hidden">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="shrink-0 basis-[calc(25%-9px)] min-w-[200px] h-[82px] rounded-lg border border-border bg-card animate-pulse" />
          ))}
        </div>
      ) : (
        <div ref={row} className="flex gap-3 overflow-x-auto no-scrollbar snap-x pb-1">
          {chronologicalGames.map((g) => (
            <GameCard key={g.gameId} game={g} selected={g.gameId === selectedId} onSelect={() => onSelect(g.gameId === selectedId ? null : g)} />
          ))}
        </div>
      )}
    </section>
  );
}