import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PredictionProp } from "@workspace/api-client-react";

export type ParlaySelection = {
  id: string;
  playerId: string;
  playerName: string;
  team: string;
  position: string;
  headshot: string | null;
  gameId: string;
  week: number;
  kickoff: string;
  opponent: string;
  isHome: boolean;
  prop: PredictionProp;
  propLabel: string;
  side: "over" | "under";
  line: number;
  projection: number;
  probabilities: { over: number; under: number; push: number };
  source: "sportsbook" | "manual";
  bookmaker: string | null;
  bookLabel: string | null;
  priceOdds: number | null;
  lineCapturedAt: string | null;
  model: { version: string; snapshotAt: string; ageHours: number; stale: boolean };
  reliability: { level: "high" | "moderate" | "limited"; notes: string[] };
  warnings: string[];
  custom: false;
};

export type ProjectionIntent = {
  playerId: string;
  prop: PredictionProp;
  line: number;
  side: "over" | "under";
  gameId?: string;
  market?: { bookmaker: string; bookLabel: string; priceOdds: number | null; lineCapturedAt: string };
};
type AddResult = "added" | "duplicate" | "invalid";
type ParlayContextValue = {
  selections: ParlaySelection[];
  addSelection: (selection: ParlaySelection) => AddResult;
  removeSelection: (id: string) => void;
  clearSelections: () => void;
  projectionIntent: ProjectionIntent | null;
  openProjection: (intent: ProjectionIntent) => void;
  consumeProjectionIntent: () => void;
  storageWarning: string | null;
};

const STORAGE_KEY = "proplens.parlay.v1";
const Ctx = createContext<ParlayContextValue | null>(null);

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const validProbabilities = (p: ParlaySelection["probabilities"]) =>
  [p.over, p.under, p.push].every((n) => finite(n) && n >= 0 && n <= 1) && Math.abs(p.over + p.under + p.push - 1) <= 1e-8;

function isSelection(value: unknown): value is ParlaySelection {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<ParlaySelection>;
  return typeof v.id === "string" && typeof v.playerId === "string" && typeof v.playerName === "string"
    && typeof v.team === "string" && typeof v.position === "string" && (v.headshot === null || typeof v.headshot === "string")
    && typeof v.gameId === "string" && typeof v.week === "number" && typeof v.kickoff === "string"
    && typeof v.opponent === "string" && typeof v.isHome === "boolean"
    && typeof v.prop === "string" && typeof v.propLabel === "string" && ["over", "under"].includes(String(v.side))
    && finite(v.line) && finite(v.projection) && !!v.probabilities && validProbabilities(v.probabilities)
    && ["sportsbook", "manual"].includes(String(v.source))
    && (v.bookmaker === null || typeof v.bookmaker === "string")
    && (v.bookLabel === null || typeof v.bookLabel === "string")
    && (v.priceOdds === null || finite(v.priceOdds))
    && (v.lineCapturedAt === null || typeof v.lineCapturedAt === "string")
    && !!v.model && typeof v.model.version === "string" && typeof v.model.snapshotAt === "string"
    && finite(v.model.ageHours) && typeof v.model.stale === "boolean"
    && !!v.reliability && ["high", "moderate", "limited"].includes(String(v.reliability.level))
    && Array.isArray(v.reliability.notes) && v.reliability.notes.every((note) => typeof note === "string")
    && Array.isArray(v.warnings) && v.warnings.every((warning) => typeof warning === "string") && v.custom === false;
}

function readStored(): { selections: ParlaySelection[]; warning: string | null } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { selections: [], warning: null };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every(isSelection)) {
      return { selections: [], warning: "Saved parlay data is invalid and was not loaded. Existing selections were left untouched in browser storage." };
    }
    return { selections: parsed, warning: null };
  } catch {
    return { selections: [], warning: "Saved parlay data could not be read. Existing selections were left untouched in browser storage." };
  }
}

export function ParlayProvider({ children }: { children: ReactNode }) {
  const [selections, setSelections] = useState<ParlaySelection[]>([]);
  const selectionsRef = useRef<ParlaySelection[]>([]);
  const [projectionIntent, setProjectionIntent] = useState<ProjectionIntent | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const stored = readStored();
    selectionsRef.current = stored.selections;
    setSelections(stored.selections);
    setStorageWarning(stored.warning);
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded || !dirty) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(selections));
      setStorageWarning(null);
    } catch {
      setStorageWarning("Parlay selections are available on this page, but browser storage could not retain them.");
    }
  }, [dirty, loaded, selections]);

  const addSelection = useCallback((selection: ParlaySelection): AddResult => {
    if (!isSelection(selection) || selection.custom || !validProbabilities(selection.probabilities)) return "invalid";
    const current = selectionsRef.current;
    if (current.some((leg) => leg.playerId === selection.playerId && leg.gameId === selection.gameId && leg.prop === selection.prop)) return "duplicate";
    if (current.length >= 20) return "invalid";
    const next = [...current, selection];
    selectionsRef.current = next;
    setSelections(next);
    setDirty(true);
    return "added";
  }, []);

  const removeSelection = useCallback((id: string) => {
    const next = selectionsRef.current.filter((leg) => leg.id !== id);
    selectionsRef.current = next;
    setSelections(next);
    setDirty(true);
  }, []);
  const clearSelections = useCallback(() => {
    selectionsRef.current = [];
    setSelections([]);
    setDirty(true);
  }, []);
  const openProjection = useCallback((intent: ProjectionIntent) => setProjectionIntent(intent), []);
  const consumeProjectionIntent = useCallback(() => setProjectionIntent(null), []);
  const value = useMemo(() => ({
    selections, addSelection, removeSelection, clearSelections, projectionIntent, openProjection, consumeProjectionIntent, storageWarning,
  }), [selections, addSelection, removeSelection, clearSelections, projectionIntent, openProjection, consumeProjectionIntent, storageWarning]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useParlay() {
  const value = useContext(Ctx);
  if (!value) throw new Error("ParlayProvider is missing");
  return value;
}
