import type { Adjustment, PairedResult, PairedSummary } from "./engine";

/** Paired rows use their own cached closing consensus. Missing lines never become a manual threshold. */
export function summarizeHistorical(adjustments: Adjustment[], lines: Map<string, number>): PairedResult {
  const valid = adjustments.filter(r => Number.isFinite(r.original) && Number.isFinite(r.adjusted) && Number.isFinite(lines.get(r.gameId)));
  const summary = (key: "original" | "adjusted"): PairedSummary => {
    const n = valid.length;
    const over = valid.filter(r => r[key]! > lines.get(r.gameId)!).length;
    const under = valid.filter(r => r[key]! < lines.get(r.gameId)!).length;
    return { sampleSize: n, average: n ? valid.reduce((sum,r) => sum + r[key]!,0)/n : null,
      over,under,push: n-over-under,overRate: n ? over/n : null,underRate: n ? under/n : null };
  };
  const included = new Set(valid.map(r => r.gameId));
  return { original: summary("original"),adjusted: summary("adjusted"),excludedGames: adjustments.filter(r => !included.has(r.gameId))
    .map(r => ({gameId: r.gameId,reason: r.reason ?? "No cached historical closing line for this game; no manual substitution"})) };
}
