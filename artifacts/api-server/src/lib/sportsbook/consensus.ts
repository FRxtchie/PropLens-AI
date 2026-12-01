/**
 * Pure consensus and freshness maths for sportsbook lines.
 *
 * Nothing here touches the database or the network, and nothing imports the db package, so it stays
 * testable in the bundled test suite.
 */

export type RawPropLine = {
  bookmaker: string;
  line: number | null;
  overOdds: number | null;
  underOdds: number | null;
  capturedAt: string | null;
};

export type PricedLine = {
  bookmaker: string;
  line: number;
  overOdds: number | null;
  underOdds: number | null;
  capturedAt: string | null;
};

export type ThresholdGroup = {
  line: number;
  books: PricedLine[];
  bookCount: number;
  overOdds: number | null;
  underOdds: number | null;
};

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Median of the finite values, or null when there is nothing to average. */
export function median(values: readonly (number | null | undefined)[]): number | null {
  const v = values.filter(finite).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/**
 * Group one market by threshold before comparing anything.
 *
 * Two books quoting the same price at different lines are not offering the same bet, so prices are
 * only ever compared within a threshold. A consensus price is the median among the books that
 * posted that exact line.
 */
export function groupByThreshold(lines: readonly RawPropLine[]): ThresholdGroup[] {
  const groups = new Map<number, PricedLine[]>();
  for (const l of lines) {
    if (!finite(l.line)) continue;
    const list = groups.get(l.line) ?? [];
    list.push({ bookmaker: l.bookmaker, line: l.line, overOdds: l.overOdds, underOdds: l.underOdds, capturedAt: l.capturedAt });
    groups.set(l.line, list);
  }
  return [...groups.entries()]
    .map(([line, books]) => ({
      line,
      books: books.slice().sort((a, b) => a.bookmaker.localeCompare(b.bookmaker)),
      bookCount: books.length,
      overOdds: median(books.map((b) => b.overOdds)),
      underOdds: median(books.map((b) => b.underOdds)),
    }))
    .sort((a, b) => a.line - b.line);
}

/** The consensus threshold: the median line across every book that posted one. */
export function consensusLine(lines: readonly RawPropLine[]): number | null {
  return median(lines.map((l) => l.line));
}

/** The price at one specific threshold, from the books that actually posted that threshold. */
export function priceAtThreshold(lines: readonly RawPropLine[], line: number): { overOdds: number | null; underOdds: number | null; books: number } {
  const group = groupByThreshold(lines).find((g) => g.line === line);
  return group ? { overOdds: group.overOdds, underOdds: group.underOdds, books: group.bookCount } : { overOdds: null, underOdds: null, books: 0 };
}

export type Freshness = "fresh" | "stale" | "missing";

/**
 * Age of a snapshot relative to the lifetime that applies to it. A row with no capture time is
 * reported as missing rather than assumed fresh, so the interface can say so plainly.
 */
export function freshness(capturedAt: string | null | undefined, now: number, ttlMs: number): Freshness {
  if (!capturedAt) return "missing";
  const at = Date.parse(capturedAt);
  if (!Number.isFinite(at)) return "missing";
  if (at > now) return "stale";
  return now - at > ttlMs ? "stale" : "fresh";
}

export type ModelGap = {
  gap: number;
  direction: "over" | "under" | "level";
  score: number | null;
  withinValidationNoise: boolean;
};

/**
 * The signed distance between the model default projection and a chosen line.
 *
 * `score` normalises that distance by the model own validation MAE, so it measures how large the gap
 * is relative to the model typical error, not an expected return. A gap smaller than the validation
 * error is reported as inside the noise rather than presented as an edge.
 */
export function modelGap(projection: number, line: number, validationMae: number | null): ModelGap {
  const gap = projection - line;
  const direction = gap > 0 ? "over" : gap < 0 ? "under" : "level";
  const usable = finite(validationMae) && validationMae > 0;
  const score = usable && gap !== 0 ? Math.abs(gap) / validationMae : null;
  return { gap, direction, score, withinValidationNoise: !usable || Math.abs(gap) <= validationMae };
}

/** True when a row is safe to display: it has a line and its snapshot is still within its lifetime. */
export function isDisplayable(lineAt: string | null | undefined, now: number, ttlMs: number): boolean {
  return freshness(lineAt, now, ttlMs) === "fresh";
}
