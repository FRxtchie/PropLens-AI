import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  useAnalyzeResearch, useGetNflStatus, useGetPlayerProfile, useSearchPlayers,
  getGetNflStatusQueryKey, getGetPlayerProfileQueryKey, getSearchPlayersQueryKey,
  type Analysis, type SeasonOption, type ResearchSettings, type Filters, type PlayerDetail, type NflStatus, type StatGroup,
} from "@workspace/api-client-react";

export const DEFAULT_FILTERS: Filters = { seasonType: "REG", venue: "all", previousResult: "all" };

type Ctx = {
  settings: ResearchSettings;
  setSettings: (s: ResearchSettings) => void;
  patch: (p: Partial<ResearchSettings>) => void;
  patchFilters: (f: Partial<Filters>) => void;
  resetFilters: () => void;
  selectPlayer: (id: string) => void;
  analysis: Analysis | undefined;
  analyzing: boolean;
  error: string | null;
  rerun: () => void;
  player: PlayerDetail | undefined;
  groups: StatGroup[];
  playerSeasons: SeasonOption[];
  labelFor: (stat: string) => string;
  status: NflStatus | undefined;
  currentSeason: number | null;
  ready: boolean;
};

const C = createContext<Ctx | null>(null);

export function ResearchProvider({ children }: { children: ReactNode }) {
  const { data: status } = useGetNflStatus({ query: { queryKey: getGetNflStatusQueryKey(), staleTime: 5 * 60_000 } });
  const currentSeason = status?.currentSeason ?? null;
  const [settings, setSettings] = useState<ResearchSettings>({ playerId: "", stat: "rushing_yards", line: 60.5, filters: { ...DEFAULT_FILTERS } });

  // A well-known player is the starting point; the user can search for any other player.
  const starter = useSearchPlayers({ search: "saquon barkley", limit: 1 }, { query: { queryKey: getSearchPlayersQueryKey({ search: "saquon barkley", limit: 1 }), enabled: !settings.playerId } });
  useEffect(() => {
    const p = starter.data?.[0];
    if (p && !settings.playerId) setSettings((s) => ({ ...s, playerId: p.id }));
  }, [starter.data, settings.playerId]);

  const profileParams = { id: settings.playerId };
  const { data: profile } = useGetPlayerProfile(profileParams, { query: { queryKey: getGetPlayerProfileQueryKey(profileParams), enabled: !!settings.playerId } });
  const profileOk = profile && profile.player.id === settings.playerId ? profile : undefined;
  const groups = useMemo(() => profileOk?.groups ?? [], [profileOk]);
  const playerSeasons = useMemo(() => profileOk?.seasons ?? [], [profileOk]);
  const labels = useMemo(() => new Map(groups.flatMap((g) => g.stats).map((d) => [d.key, d.label])), [groups]);
  const labelFor = useCallback((k: string) => labels.get(k) ?? k.replace(/_/g, " "), [labels]);

  // Default season = current season; if the player did not play in it, use their latest season instead.
  useEffect(() => {
    if (!profileOk || currentSeason == null) return;
    setSettings((s) => {
      const f = s.filters ?? {};
      let next = { ...f };
      const type = f.seasonType ?? "REG";
      const has = (season: number) => profileOk.seasons.some((x) => x.season === season && x.seasonType === type);
      if (!f.seasons?.length && (f.season === undefined || !has(f.season))) {
        next.season = has(currentSeason) ? currentSeason : profileOk.selection.season;
        next.seasonType = has(next.season) ? type : profileOk.selection.seasonType;
      }
      const allStats = groups.flatMap((g) => g.stats);
      const stat = allStats.some((d) => d.key === s.stat) ? s.stat : allStats[0]?.key ?? s.stat;
      if (next.season === f.season && next.seasonType === f.seasonType && stat === s.stat) return s;
      return { ...s, stat, filters: next };
    });
  }, [profileOk, currentSeason, groups]);

  const analyze = useAnalyzeResearch();
  const mutateRef = useRef(analyze.mutate);
  mutateRef.current = analyze.mutate;
  const [analysis, setAnalysis] = useState<Analysis | undefined>();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  const run = useCallback((s: ResearchSettings) => {
    if (!s.playerId || !s.stat || Number.isNaN(s.line)) return;
    const id = ++reqId.current;
    mutateRef.current({ data: s }, {
      onSuccess: (a) => { if (id === reqId.current) { setAnalysis(a); setError(null); setRefreshing(false); } },
      onError: (e) => { if (id === reqId.current) { const d = (e as { data?: { error?: string } })?.data; setError(d?.error ?? (e instanceof Error ? e.message : "Analysis failed")); setRefreshing(false); } },
    });
  }, []);

  const ready = !!profileOk && labels.has(settings.stat);
  const key = ready ? JSON.stringify(settings) : "";
  useEffect(() => {
    ++reqId.current;
    setAnalysis(undefined);
    setError(null);
    setRefreshing(!!key);
    if (!key) return;
    const t = setTimeout(() => run(JSON.parse(key)), 280);
    return () => clearTimeout(t);
  }, [key, run]);

  const patch = (p: Partial<ResearchSettings>) => setSettings((s) => ({ ...s, ...p }));
  const patchFilters = (f: Partial<Filters>) => setSettings((s) => ({ ...s, filters: { ...s.filters, ...f } }));
  const resetFilters = () => setSettings((s) => ({ ...s, filters: { ...DEFAULT_FILTERS, season: currentSeason ?? undefined } }));
  const selectPlayer = (id: string) => setSettings((s) => ({ ...s, playerId: id, filters: { ...s.filters, season: undefined, opponent: undefined } }));

  return (
    <C.Provider value={{
      settings, setSettings: (s) => setSettings({ ...s, filters: { ...DEFAULT_FILTERS, ...s.filters } }), patch, patchFilters, resetFilters, selectPlayer,
      analysis, analyzing: refreshing || analyze.isPending, error, rerun: () => run(settings),
      player: profileOk?.player, groups, playerSeasons, labelFor, status, currentSeason, ready,
    }}>
      {children}
    </C.Provider>
  );
}

export function useResearch() {
  const c = useContext(C);
  if (!c) throw new Error("ResearchProvider missing");
  return c;
}

export const fmt = (n: number | null | undefined, d = 1) => (n == null || Number.isNaN(n) ? "—" : n.toFixed(d));
export const fmtInt = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? "—" : Number.isInteger(n) ? String(n) : n.toFixed(1));
export const statLabel = (s: string) => s.replace(/_/g, " ");
