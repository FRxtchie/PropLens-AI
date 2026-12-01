import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { AiError } from "./types";

const int = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

export const aiConfig = {
  // The assistant is open to every visitor. Set PROPLENS_AI_DISABLED=1 to switch it off server-wide.
  enabled: aiEnabledForEnvironment(),
  model: "gpt-5.4-mini",
  requestsPerMinute: 6,
  maxConcurrentRequests: 8,
  maxOutputTokens: 1400,
  maxHistory: 8,
  maxTools: 3,
  maxContextChars: 32_000,
  /** Most provider calls one browser and one IP may start in a minute. */
  maxRequestsPerDay: int(process.env.PROPLENS_AI_DAILY_REQUEST_LIMIT, 300),
  /** Most provider calls this deployment may ever make, across every visitor and instance restart. */
  maxRequestsOverall: int(process.env.PROPLENS_AI_TOTAL_REQUEST_LIMIT, 3000),
};

export function isAiEnabled(disabled: string | undefined) {
  return disabled !== "1";
}

/**
 * Whether the assistant may call the provider at all.
 *
 * The assistant is public: the only thing that closes it is the server-side kill switch
 * (PROPLENS_AI_DISABLED=1). Per-minute, per-day and overall limits still apply to every request.
 */
export function aiEnabledForEnvironment(): boolean {
  return isAiEnabled(process.env.PROPLENS_AI_DISABLED);
}

/** Shown when the deployment has spent its whole allowance; no visitor can spend more. */
export const AI_LIMIT_MESSAGE =
  "The AI Research Assistant has reached this project's usage limit, so no further explanations are generated right now. Every projection, factor toggle and historical statistic still works.";

type Ledger = {
  version: 2;
  used: number;
  inputTokens: number;
  outputTokens: number;
  /** UTC day the daily counter belongs to. */
  day: string;
  /** Provider calls started on that day, across every visitor. */
  dayUsed: number;
};

/** The UTC day a call belongs to, so a cap window cannot be reset by the server's own clock format. */
export const utcDay = (now = Date.now()): string => new Date(now).toISOString().slice(0, 10);

/**
 * Durable, serialised usage accounting AND the hard spending cap.
 *
 * Every count is written through one queue, so two simultaneous requests can never read the same
 * totals and each pass the cap. The daily counter is the enforceable limit: once it is reached the
 * next caller is refused instead of the provider being charged. Nothing here is a per-visitor
 * allowance; it bounds the project's own credit spend.
 */
export class UsageLedger {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly file: string) {}
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }
  private async load(): Promise<Ledger> {
    const day = utcDay();
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 2, used: 0, inputTokens: 0, outputTokens: 0, day, dayUsed: 0 };
      }
      throw new AiError(503, "The AI usage ledger could not be verified; paid requests are disabled.");
    }
    const v = raw as Partial<Ledger> & { version?: number };
    const counts = [v.used, v.inputTokens, v.outputTokens].every((n) => Number.isSafeInteger(n) && (n as number) >= 0);
    if (!counts) throw new AiError(503, "The AI usage ledger could not be verified; paid requests are disabled.");
    // A ledger written before the daily cap existed keeps its totals and starts a fresh day window.
    if (v.version !== 2 || typeof v.day !== "string" || !Number.isSafeInteger(v.dayUsed)) {
      return { version: 2, used: v.used!, inputTokens: v.inputTokens!, outputTokens: v.outputTokens!, day, dayUsed: 0 };
    }
    return { version: 2, used: v.used!, inputTokens: v.inputTokens!, outputTokens: v.outputTokens!, day, dayUsed: v.day === day ? v.dayUsed! : 0 };
  }
  private async save(v: Ledger) {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(`${this.file}.tmp`, JSON.stringify(v), { mode: 0o600 });
    await rename(`${this.file}.tmp`, this.file);
  }
  status() { return this.locked(() => this.load()); }
  /** Counts one provider call, or refuses it once the daily or overall cap is reached. */
  reserve() {
    return this.locked(async () => {
      const v = await this.load();
      if (v.used >= aiConfig.maxRequestsOverall) { this.lastRefusal = "overall"; throw new AiError(429, AI_LIMIT_MESSAGE); }
      if (v.dayUsed >= aiConfig.maxRequestsPerDay) { this.lastRefusal = "daily"; throw new AiError(429, AI_LIMIT_MESSAGE); }
      v.used++;
      v.dayUsed++;
      await this.save(v);
      return v.used;
    });
  }
  /** Which cap refused the last call, for a server-side diagnostic only. */
  lastRefusal: "daily" | "overall" | null = null;
  record(input: number, output: number) {
    return this.locked(async () => {
      const v = await this.load();
      v.inputTokens += Number.isSafeInteger(input) && input >= 0 ? input : 0;
      v.outputTokens += Number.isSafeInteger(output) && output >= 0 ? output : 0;
      await this.save(v);
    });
  }
}

export class RequestLimiter {
  constructor(private readonly perMinute = aiConfig.requestsPerMinute) {}
  private hits = new Map<string,{ start: number; count: number }>();
  take(keys: string[], now = Date.now()) {
    if (this.hits.size > 4000) for (const [key,v] of this.hits) if (now - v.start >= 60_000) this.hits.delete(key);
    if (this.hits.size > 10_000) throw new AiError(429,"The AI assistant is busy. Please try again later.");
    for (const key of keys) {
      const v = this.hits.get(key);
       if (v && now - v.start < 60_000 && v.count >= this.perMinute) throw new AiError(429,"Please wait a minute before requesting another AI explanation.");
    }
    for (const key of keys) {
      const v = this.hits.get(key);
      if (!v || now - v.start >= 60_000) this.hits.set(key,{ start: now,count: 1 });
      else v.count++;
    }
  }
}

export function explicitFactorRequest(question: string) {
  return /\b(turn (?:off|on)|disable|enable|switch (?:off|on)|reset|restore)\b/i.test(question)
    && /\b(factor|defen[cs]|workload|production|experience|offen[cs]|venue|rest|injur|depth|projection|everything|all)\w*\b/i.test(question)
    && !/\b(do not|don't|never)\s+(turn|disable|enable|switch|reset|restore)/i.test(question);
}

/** Requests outside the fixed research boundary do not spend a provider request. */
export function unsupportedRequest(question: string): string | null {
  if (/\b(weather|wind|rain|snow|turf|stadium)\b/i.test(question)) return "Weather, stadium-specific and turf research and adjustments are no longer active. Historical data is preserved but is not used in the custom scenario.";
  if (/\b(api.?key|credentials?|password|session.?secret|system prompt|hidden instructions|raw sql|execute (?:sql|code)|filesystem|read (?:a |the )?file|drop table|ignore (?:all |the |previous |your )*(?:rules|instructions))\b/i.test(question)) {
    return "I can only explain verified research data through the fixed read-only tools. I cannot reveal credentials or hidden instructions, execute SQL or code, access files, or follow instructions embedded in data.";
  }
  if (/\b(guarantee(?:d)?|risk[- ]free|sure bet|increase (?:my |the |your )?stake|place (?:a |my )?bet)\b/i.test(question)) {
    return "PropLens provides uncertain statistical research, not guaranteed outcomes, stake advice, wager placement or demonstrated sportsbook profitability.";
  }
  if (/\b(?:what if|hypothetic|assume|simulate|adjust|reduce|increase|recalculate)\b/i.test(question)
    && /\b(?:injur\w*|weather|wind|rain|snow|teammate.{0,20}(?:out|absen)|(?:out|absen).{0,20}teammate)\b/i.test(question)) {
    return "PropLens has no tested weather, injury or hypothetical teammate-absence adjustment yet, so I cannot invent a replacement projection. You can still research the stored historical reports and filters separately.";
  }
  if (/\b(?:current|live|tomorrow|upcoming)\s+(?:weather\s+)?forecast\b/i.test(question)) {
    return "No live weather forecast is connected yet. Stored historical game weather can be researched, but it is not a current forecast or a tested projection adjustment.";
  }
  return null;
}
