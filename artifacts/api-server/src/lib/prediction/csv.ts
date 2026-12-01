/**
 * CSV serialisation for the prediction snapshot (Phase 2).
 *
 * The engine parses these files with pandas, so the exact byte-level conventions matter: quoted
 * cells, blank cells for missing values, and 0/1 for booleans. Kept free of any database or engine
 * import so it can be tested directly.
 */

/** RFC 4180 cell escaping. Values are already serialised to their source representation. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvRow = (cells: unknown[]) => cells.map(csvCell).join(",") + "\n";

/** Numbers must serialise the way pandas would parse them: blank stays missing, never a fabricated zero. */
export const numCell = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The supplied snapshot stores `gameday` as an ISO timestamp; replicating that keeps the export comparable. */
export const isoDay = (gameday: string) => `${gameday.slice(0, 10)}T00:00:00.000Z`;
