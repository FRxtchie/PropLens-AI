import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { useSearchPlayers, getSearchPlayersQueryKey, type PlayerSummary } from "@workspace/api-client-react";

/**
 * Type-ahead search over every player with game statistics.
 *
 * Results render in a portal, so the list is never clipped or hidden behind a later panel: an ancestor
 * panel's backdrop-filter and a sticky sibling column both used to paint over the dropdown. The anchor
 * keeps the list aligned with the input, while the popover's own collision handling keeps it on screen.
 */
export function PlayerPicker({ valueLabel, onPick, placeholder = "Search any player…", testid = "input-player-search", autoFocus, teams, positions }: {
  valueLabel?: string; onPick: (p: PlayerSummary) => void; placeholder?: string; testid?: string; autoFocus?: boolean; teams?: string[]; positions?: string[];
}) {
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 200); return () => clearTimeout(t); }, [q]);
  const params = { search: dq, limit: 12, teams: teams?.length ? teams.join(",") : undefined };
  const { data = [], isFetching, isError } = useSearchPlayers(params, { query: { queryKey: getSearchPlayersQueryKey(params), enabled: open && dq.length >= 2 } });
  const shown = positions?.length ? data.filter((p) => !p.position || positions.includes(p.position)) : data;
  const pick = (p: PlayerSummary) => { onPick(p); setOpen(false); setQ(""); };
  return (
    <div ref={box} className="relative">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <div className="relative">
            <Search className="absolute left-2.5 top-[9px] h-4 w-4 text-muted-foreground pointer-events-none" />
            <input className="ctl !pl-8" value={open ? q : q || (valueLabel ?? "")} placeholder={placeholder} autoFocus={autoFocus} data-testid={testid}
              role="combobox" aria-expanded={open} aria-controls={`${testid}-results`} autoComplete="off"
              onFocus={() => { setOpen(true); setQ(""); }} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start" sideOffset={4} collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          style={{ width: "var(--radix-popover-trigger-width)" }}
          className="z-50 max-h-[340px] overflow-y-auto overscroll-contain rounded-lg border-popover-border bg-popover p-1 shadow-xl"
        >
          <div id={`${testid}-results`} data-testid={`${testid}-results`} role="listbox" aria-label="Player search results">
            {isError ? <div className="px-3 py-3 text-xs text-muted-foreground">Search is unavailable right now.</div> :
              isFetching && !data.length ? <div className="px-3 py-3 text-xs text-muted-foreground">Searching…</div> :
              !shown.length ? <div className="px-3 py-3 text-xs text-muted-foreground">No projectable player matches “{dq}”{teams?.length ? ` on ${teams.join(" or ")}` : ""}{positions?.length ? " at a modelled position" : ""}.</div> :
              shown.map((p) => (
                <button key={p.id} type="button" role="option" className="w-full text-left flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent focus-visible:bg-accent transition-colors" data-testid={`option-player-${p.id}`}
                  onClick={() => pick(p)}>
                  {p.headshot ? <img src={p.headshot} alt="" className="h-8 w-8 rounded-md object-cover bg-muted" loading="lazy" /> : <div className="h-8 w-8 rounded-md bg-muted" />}
                  <div className="min-w-0 flex-1"><div className="text-sm font-medium truncate">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground">{[p.position, p.team].filter(Boolean).join(" · ")} · {p.firstSeason === p.lastSeason ? p.firstSeason : `${p.firstSeason}–${p.lastSeason}`} · {p.games} games</div></div>
                </button>
              ))}
          </div>
        </PopoverContent>
      </Popover>
      {open && dq.length < 2 && q.length > 0 && (
        <div className="absolute z-30 left-0 right-0 mt-1 rounded-lg border border-popover-border bg-popover px-3 py-2 text-xs text-muted-foreground">Type at least two letters.</div>
      )}
    </div>
  );
}
