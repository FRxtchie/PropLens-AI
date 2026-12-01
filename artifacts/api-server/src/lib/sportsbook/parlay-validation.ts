const LINE_MAX_AGE_MS = 60 * 60 * 1000;

export function cachedQuoteIssue(
  quote: { line: number | null; capturedAt: Date | null } | null,
  selectedLine: number,
  nowMs: number,
  kickoffMs: number,
): string | null {
  if (!quote) return "This sportsbook no longer has a cached quote for the selected player, game, category and book.";
  const at = quote.capturedAt?.getTime() ?? Number.NaN;
  if (quote.line === null || quote.line !== selectedLine) {
    return `The line at this sportsbook changed to ${quote.line ?? "an unavailable value"}; the saved selection was not replaced.`;
  }
  if (!Number.isFinite(at) || at > nowMs || nowMs - at > LINE_MAX_AGE_MS || at >= kickoffMs) {
    return "The sportsbook quote is more than one hour old or was captured after kickoff.";
  }
  return null;
}
