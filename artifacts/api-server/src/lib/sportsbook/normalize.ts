import { type PropKey } from "./catalog";
import { propForMarket } from "./research-math";

/**
 * Pure normalisation of raw EndzoneAPI responses into the app own shapes.
 *
 * Two rules drive everything here. First, identifiers are authoritative and names are not: a row
 * without a GSIS player id and an NFL game id is dropped, never matched on a player name. Second, a
 * value the provider did not send is stored as null, never as zero and never as an estimate.
 */

export type NormalizedPropLine = {
  gameId: string;
  gsisId: string;
  playerName: string | null;
  prop: PropKey;
  market: string;
  bookmaker: string;
  snapshotType: string;
  line: number | null;
  overOdds: number | null;
  underOdds: number | null;
  capturedAt: string | null;
  scheduledStart: string | null;
  minutesBeforeStart: number | null;
  providerSource: string | null;
};

export type NormalizedBookOdds = {
  gameId: string;
  bookmaker: string;
  snapshotType: string;
  spreadHome: number | null;
  spreadAway: number | null;
  spreadHomeOdds: number | null;
  spreadAwayOdds: number | null;
  totalLine: number | null;
  totalOverOdds: number | null;
  totalUnderOdds: number | null;
  mlHome: number | null;
  mlAway: number | null;
  capturedAt: string | null;
  providerSource: string | null;
};

export type NormalizedConsensus = {
  gameId: string;
  awayTeam: string | null;
  homeTeam: string | null;
  kickoff: string | null;
  spreadLine: number | null;
  totalLine: number | null;
  homeMoneyline: number | null;
  awayMoneyline: number | null;
  bookmakerCount: number | null;
  capturedAt: string | null;
};

export type NormalizedHistoryRow = {
  gameId: string;
  gameDate: string | null;
  line: number | null;
  openLine: number | null;
  overOdds: number | null;
  underOdds: number | null;
  books: number | null;
  providerActual: number | null;
  providerResult: string | null;
  margin: number | null;
};

export type NormalizationResult<T> = { rows: T[]; skipped: number; reasons: string[] };

/** GSIS player ids are the provider own identifier format and the only player key accepted. */
export const GSIS_PATTERN = /^00-\d{7}$/;

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * Find the object that actually holds the payload.
 *
 * The provider wraps its result in an envelope, and the envelope shape is not contractually fixed,
 * so a payload is accepted either bare or one level down under data. Nothing is guessed beyond that:
 * if neither layer holds the expected field the response is treated as empty, not reshaped.
 */
const unwrap = (response: unknown): Record<string, unknown> | null => {
  const root = obj(response);
  if (!root) return null;
  const inner = obj(root.data);
  if (!inner) return root;
  const looksLikePayload = Array.isArray(inner.props) || Array.isArray(inner.games) || Array.isArray(inner.books) || "game_id" in inner || "props" in inner || "games" in inner;
  return looksLikePayload ? inner : root;
};

/** The top-level field names of a response, so a shape mismatch is visible without logging the payload. */
export const responseShape = (response: unknown): string => {
  const root = obj(response);
  if (!root) return Array.isArray(response) ? "an array" : typeof response;
  const inner = obj(root.data);
  const payload = unwrap(response);
  const parts = ["top level: " + Object.keys(root).join(", ")];
  if (inner) parts.push("data: " + Object.keys(inner).join(", "));
  if (payload) {
    const n = Array.isArray(payload.props) ? payload.props.length : Array.isArray(payload.games) ? payload.games.length : null;
    if (n !== null) parts.push(n + " rows in the payload");
    if (payload.count !== undefined) parts.push("provider count " + String(payload.count));
    if (typeof payload.note === "string") parts.push("provider note: " + payload.note);
  }
  return parts.join(" | ");
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** An ISO timestamp or null; an unparseable value is treated as absent, never as the current time. */
export const isoOrNull = (v: unknown): string | null => {
  const s = str(v);
  if (s === null) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/**
 * Normalise a get_player_props response.
 *
 * Rows missing a game id, a valid GSIS id, a mapped market or a bookmaker are skipped and counted, so
 * a partial or surprising response is visible rather than silently accepted.
 */
export function normalizePropLines(response: unknown, fallbackSnapshot = "closing"): NormalizationResult<NormalizedPropLine> {
  const root = unwrap(response);
  const list = Array.isArray(root?.props) ? (root?.props as unknown[]) : [];
  const rows: NormalizedPropLine[] = [];
  const reasons: string[] = [];
  let skipped = 0;
  for (const raw of list) {
    const r = obj(raw);
    const gameId = str(r?.game_id);
    const gsisId = str(r?.gsis_id);
    const market = str(r?.market);
    const bookmaker = str(r?.bookmaker);
    const prop = market ? propForMarket(market) : null;
    if (!r || !gameId || !gsisId || !GSIS_PATTERN.test(gsisId) || !market || !prop || !bookmaker) {
      skipped += 1;
      reasons.push("Row skipped: it was missing a game id, a GSIS player id, a mapped market or a bookmaker.");
      continue;
    }
    const snapshot = str(r.snapshot_type) ?? str(root?.snapshot_type) ?? fallbackSnapshot;
    rows.push({
      gameId,
      gsisId,
      playerName: str(r.player_name),
      prop,
      market,
      bookmaker,
      snapshotType: snapshot === "opening" ? "opening" : "closing",
      line: numOrNull(r.line),
      overOdds: numOrNull(r.over_odds),
      underOdds: numOrNull(r.under_odds),
      capturedAt: isoOrNull(r.captured_at),
      scheduledStart: isoOrNull(r.scheduled_start),
      minutesBeforeStart: numOrNull(r.minutes_before_scheduled_start),
      providerSource: str(r.source),
    });
  }
  return { rows, skipped, reasons: [...new Set(reasons)] };
}

/**
 * Normalise a get_odds response into one row per book and snapshot, plus the provider own consensus
 * for the game.
 */
export function normalizeGameOdds(response: unknown): { books: NormalizedBookOdds[]; consensus: NormalizedConsensus | null; skipped: number; reasons: string[] } {
  const root = unwrap(response);
  const gameId = str(root?.game_id);
  if (!root || !gameId) return { books: [], consensus: null, skipped: 0, reasons: ["The response did not name a game."] };
  const books: NormalizedBookOdds[] = [];
  let skipped = 0;
  const list = Array.isArray(root.books) ? (root.books as unknown[]) : [];
  for (const raw of list) {
    const entry = obj(raw);
    const bookmaker = str(entry?.bookmaker);
    const latest = obj(entry?.latest);
    if (!entry || !bookmaker || !latest) { skipped += 1; continue; }
    books.push({
      gameId,
      bookmaker,
      snapshotType: str(latest.snapshot_type) ?? "latest",
      spreadHome: numOrNull(latest.spread_home),
      spreadAway: numOrNull(latest.spread_away),
      spreadHomeOdds: numOrNull(latest.spread_home_odds),
      spreadAwayOdds: numOrNull(latest.spread_away_odds),
      totalLine: numOrNull(latest.total),
      totalOverOdds: numOrNull(latest.total_over_odds),
      totalUnderOdds: numOrNull(latest.total_under_odds),
      mlHome: numOrNull(latest.ml_home),
      mlAway: numOrNull(latest.ml_away),
      capturedAt: isoOrNull(latest.captured_at),
      providerSource: str(latest.source),
    });
  }
  const c = obj(root.consensus_closing);
  const stamps = books.map((b) => b.capturedAt).filter((x): x is string => x !== null).sort();
  const consensus: NormalizedConsensus = {
    gameId,
    awayTeam: str(root.away_team),
    homeTeam: str(root.home_team),
    kickoff: isoOrNull(root.kickoff),
    spreadLine: numOrNull(c?.spread_line),
    totalLine: numOrNull(c?.total_line),
    homeMoneyline: numOrNull(c?.home_moneyline),
    awayMoneyline: numOrNull(c?.away_moneyline),
    bookmakerCount: numOrNull(root.bookmaker_count) ?? books.length,
    capturedAt: stamps.length ? stamps[stamps.length - 1]! : null,
  };
  return { books, consensus, skipped, reasons: [] };
}

/** Normalise a get_prop_history response. Pagination stays explicit via next_from_date. */
export function normalizePropHistory(response: unknown): { rows: NormalizedHistoryRow[]; market: string | null; playerId: string | null; playerName: string | null; bookmaker: string | null; truncated: boolean; nextFromDate: string | null; skipped: number } {
  const root = unwrap(response);
  const list = Array.isArray(root?.games) ? (root?.games as unknown[]) : [];
  const rows: NormalizedHistoryRow[] = [];
  let skipped = 0;
  for (const raw of list) {
    const g = obj(raw);
    const gameId = str(g?.game_id);
    if (!g || !gameId) { skipped += 1; continue; }
    const date = str(g.game_date);
    rows.push({
      gameId,
      gameDate: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
      line: numOrNull(g.line),
      openLine: numOrNull(g.open_line),
      overOdds: numOrNull(g.over_odds),
      underOdds: numOrNull(g.under_odds),
      books: numOrNull(g.books),
      providerActual: numOrNull(g.actual),
      providerResult: str(g.result),
      margin: numOrNull(g.margin),
    });
  }
  return { rows, market: str(root?.market), playerId: str(root?.player_id), playerName: str(root?.player_name), bookmaker: str(root?.bookmaker), truncated: root?.truncated === true, nextFromDate: str(root?.next_from_date), skipped };
}
