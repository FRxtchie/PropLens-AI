/**
 * Kickoff resolution (Phase 2).
 *
 * Stored kickoffs are US/Eastern wall-clock times, but the engine compares them against UTC now and
 * enforces a future-kickoff guard. Doing the conversion in one place, with the real DST rules, keeps
 * a Sunday-afternoon game from being treated as started or not started by mistake.
 *
 * Kept free of database imports so it can be unit tested directly across the DST boundary.
 */

export const EASTERN = "America/New_York";

/** Converts a stored (gameday, gametime US/Eastern) pair to the UTC instant of kickoff. */
export function kickoffUtc(gameday: string, gametime: string | null): Date {
  const time = gametime && /^\d{1,2}:\d{2}/.test(gametime) ? gametime.slice(0, 5) : "00:00";
  const [h, m] = time.split(":").map(Number);
  const [y, mo, d] = gameday.slice(0, 10).split("-").map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, m);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: EASTERN, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(asUtc));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const inZone = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return new Date(asUtc - (inZone - asUtc));
}
