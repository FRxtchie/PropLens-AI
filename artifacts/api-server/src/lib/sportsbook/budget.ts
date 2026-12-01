import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { logger } from "../logger";
import type { ToolName } from "./catalog";
import { sportsbookConfig } from "./config";
import { canReserve } from "./research-math";
import { SPORTSBOOK_SCHEMA_SQL } from "./schema-sql";

/**
 * The durable credit ledger and the single-flight locks that protect it.
 *
 * Everything in this module is deliberately pessimistic. Credits are taken before a provider call
 * runs, exactly as the provider charges them, and the app stops spending whenever it cannot account
 * for what was spent: a successful response that does not report its credits blocks the budget until
 * a human reviews it. Nothing here can spend on its own: a caller has to ask, and the answer can be
 * no.
 */

export const BUDGET_ROW_ID = 1;

/** Additive DDL, safe to run repeatedly. */
export async function ensureSportsbookSchema(): Promise<void> {
  for (const stmt of SPORTSBOOK_SCHEMA_SQL) await db.execute(sql.raw(stmt));
}

export type BudgetSnapshot = {
  periodStart: string;
  monthlyCap: number;
  reserve: number;
  monthlySpent: number;
  providerRemaining: number | null;
  providerBalanceCheckedAt: string | null;
  devSpent: number;
  devCeiling: number;
  blocked: boolean;
  blockReason: string | null;
};

/** Start of the current UTC month, which is the window the monthly cap applies to. */
export function currentPeriodStart(now: number = Date.now()): Date {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

type Row = Record<string, unknown>;
const rowsOf = (result: unknown): Row[] => ((result as { rows?: Row[] })?.rows ?? []);
const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const toNum = (v: unknown): number => (typeof v === "number" ? v : Number(v));
const toIntOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function defaultSnapshot(): BudgetSnapshot {
  return {
    periodStart: currentPeriodStart().toISOString(),
    monthlyCap: sportsbookConfig.monthlyCap,
    reserve: sportsbookConfig.reserve,
    monthlySpent: 0,
    providerRemaining: null,
    providerBalanceCheckedAt: null,
    devSpent: 0,
    devCeiling: sportsbookConfig.developmentCeiling,
    blocked: false,
    blockReason: null,
  };
}

/** Map a ledger row, rolling the monthly window forward when the month has changed. */
function snapshotFrom(row: Row, now: number): BudgetSnapshot {
  const start = currentPeriodStart(now).getTime();
  const rolled = toDate(row.period_start).getTime() !== start;
  return {
    periodStart: new Date(start).toISOString(),
    monthlyCap: toNum(row.monthly_cap),
    reserve: toNum(row.reserve),
    monthlySpent: rolled ? 0 : toNum(row.monthly_spent),
    providerRemaining: toIntOrNull(row.provider_remaining),
    providerBalanceCheckedAt: row.provider_balance_checked_at ? toDate(row.provider_balance_checked_at).toISOString() : null,
    devSpent: toNum(row.dev_spent),
    devCeiling: toNum(row.dev_ceiling),
    blocked: row.blocked === true,
    blockReason: (row.block_reason as string | null) ?? null,
  };
}

export async function readBudget(now: number = Date.now()): Promise<BudgetSnapshot> {
  const row = rowsOf(await db.execute(sql`select * from sb_credit_budget where id = ${BUDGET_ROW_ID}`))[0];
  return row ? snapshotFrom(row, now) : defaultSnapshot();
}

export type Reservation = {
  granted: boolean;
  reason: string | null;
  requestId: number | null;
  estimatedCost: number;
  snapshot: BudgetSnapshot;
};

export type ReserveInput = {
  tool: ToolName;
  requestKey: string;
  params: Record<string, unknown>;
  estimatedCost: number;
  estimateOnly: boolean;
};

/**
 * Reserve credits for one provider call, or refuse it.
 *
 * The reservation runs in a single transaction that locks the ledger row, so two concurrent callers
 * cannot both spend the same credits. The app cap and the reserve floor are enforced whether or not a
 * provider balance is known; when no balance has been read yet, the credits not yet spent this month
 * stand in for what is left, because that is the only bound the app can honestly assert on its own.
 */
export async function reserveCredits(input: ReserveInput): Promise<Reservation> {
  const now = Date.now();
  const start = currentPeriodStart(now);
  const { monthlyCap, reserve, developmentCeiling } = sportsbookConfig;
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into sb_credit_budget (id, period_start, monthly_cap, reserve, dev_ceiling, monthly_spent, dev_spent, updated_at)
      values (${BUDGET_ROW_ID}, ${start}, ${monthlyCap}, ${reserve}, ${developmentCeiling}, 0, 0, now())
      on conflict (id) do nothing
    `);
    const row = rowsOf(await tx.execute(sql`select * from sb_credit_budget where id = ${BUDGET_ROW_ID} for update`))[0];
    if (!row) throw new Error("The sportsbook credit ledger could not be read.");
    let snap = snapshotFrom(row, now);
    if (snap.periodStart !== start.toISOString()) {
      await tx.execute(sql`update sb_credit_budget set period_start = ${start}, monthly_spent = 0, updated_at = now() where id = ${BUDGET_ROW_ID}`);
      snap = { ...snap, periodStart: start.toISOString(), monthlySpent: 0 };
    }
    const refuse = async (reason: string): Promise<Reservation> => {
      await tx.execute(sql`
        insert into sb_api_requests (tool, request_key, params, estimate_only, estimated_cost, status, error, started_at, finished_at)
        values (${input.tool}, ${input.requestKey}, ${JSON.stringify(input.params)}::jsonb, ${input.estimateOnly}, ${input.estimatedCost}, ${input.estimateOnly ? "estimate" : "refused"}, ${input.estimateOnly ? null : reason}, now(), now())
      `);
      return { granted: false, reason, requestId: null, estimatedCost: input.estimatedCost, snapshot: snap };
    };
    if (snap.blocked) {
      return refuse(`Sportsbook spending is blocked pending review: ${snap.blockReason ?? "reason not recorded"}.`);
    }
    const budgetRemaining = snap.providerRemaining ?? Math.max(0, snap.monthlyCap - snap.monthlySpent);
    const allowed = canReserve({ remaining: budgetRemaining, monthlySpent: snap.monthlySpent, monthlyCap: snap.monthlyCap, estimatedCost: input.estimatedCost, reserve: snap.reserve });
    if (!input.estimateOnly && !allowed) {
      return refuse(`This call would cost about ${input.estimatedCost} credits and would breach the app budget of ${snap.monthlyCap} credits a month with ${snap.reserve} kept in reserve.`);
    }
    if (!input.estimateOnly && snap.devSpent + input.estimatedCost > snap.devCeiling) {
      return refuse(`This call would exceed the ${snap.devCeiling} credit development ceiling (${snap.devSpent} already committed).`);
    }
    const inserted = rowsOf(await tx.execute(sql`
      insert into sb_api_requests (tool, request_key, params, estimate_only, estimated_cost, status, started_at)
      values (${input.tool}, ${input.requestKey}, ${JSON.stringify(input.params)}::jsonb, ${input.estimateOnly}, ${input.estimatedCost}, ${input.estimateOnly ? "estimate" : "reserved"}, now())
      returning id
    `));
    const requestId = Number(inserted[0]?.id);
    if (!input.estimateOnly) {
      await tx.execute(sql`update sb_credit_budget set monthly_spent = monthly_spent + ${input.estimatedCost}, dev_spent = dev_spent + ${input.estimatedCost}, updated_at = now() where id = ${BUDGET_ROW_ID}`);
      snap = { ...snap, monthlySpent: snap.monthlySpent + input.estimatedCost, devSpent: snap.devSpent + input.estimatedCost };
    }
    return { granted: true, reason: null, requestId, estimatedCost: input.estimatedCost, snapshot: snap };
  });
}

export type Settlement = {
  status: "success" | "error";
  creditsUsed: number | null;
  creditsRemaining: number | null;
  httpStatus: number | null;
  durationMs: number;
  error: string | null;
};

/**
 * Reconcile a finished call against its reservation.
 *
 * The reserved estimate is replaced by the charge the provider actually reported, and the provider
 * balance is only ever written from a response header. A successful call that reports no credits, or a
 * charge larger than the reservation, blocks the budget instead of being absorbed silently.
 */
export async function settleRequest(requestId: number | null, estimatedCost: number, estimateOnly: boolean, outcome: Settlement): Promise<BudgetSnapshot> {
  const now = Date.now();
  return db.transaction(async (tx) => {
    if (requestId !== null) {
      await tx.execute(sql`
        update sb_api_requests
        set status = ${outcome.status}, credits_used = ${outcome.creditsUsed}, credits_remaining = ${outcome.creditsRemaining},
            http_status = ${outcome.httpStatus}, duration_ms = ${outcome.durationMs}, error = ${outcome.error}, finished_at = now()
        where id = ${requestId}
      `);
    }
    const row = rowsOf(await tx.execute(sql`select * from sb_credit_budget where id = ${BUDGET_ROW_ID} for update`))[0];
    if (!row) return defaultSnapshot();
    let snap = snapshotFrom(row, now);
    let delta = 0;
    let blockReason: string | null = null;
    if (!estimateOnly) {
      if (outcome.creditsUsed !== null) {
        delta = outcome.creditsUsed - estimatedCost;
        if (outcome.creditsUsed > estimatedCost) blockReason = `The provider charged ${outcome.creditsUsed} credits where ${estimatedCost} was reserved.`;
      } else if (outcome.status === "success") {
        blockReason = "A successful provider response did not report the credits it used.";
      }
      if (outcome.status === "success" && outcome.creditsRemaining === null && !blockReason) {
        blockReason = "A successful provider response did not report a remaining balance.";
      }
    }
    const blocked = snap.blocked || blockReason !== null;
    await tx.execute(sql`
      update sb_credit_budget
      set monthly_spent = monthly_spent + ${delta},
          dev_spent = dev_spent + ${delta},
          provider_remaining = coalesce(${outcome.creditsRemaining}::int, provider_remaining),
          provider_balance_checked_at = case when ${outcome.creditsRemaining}::int is null then provider_balance_checked_at else now() end,
          blocked = ${blocked},
          block_reason = ${blockReason ?? snap.blockReason},
          updated_at = now()
      where id = ${BUDGET_ROW_ID}
    `);
    snap = { ...snap, monthlySpent: snap.monthlySpent + delta, devSpent: snap.devSpent + delta, providerRemaining: outcome.creditsRemaining ?? snap.providerRemaining, providerBalanceCheckedAt: outcome.creditsRemaining === null ? snap.providerBalanceCheckedAt : new Date().toISOString(), blocked, blockReason: blockReason ?? snap.blockReason };
    if (blockReason) logger.error({ blockReason }, "Sportsbook spending blocked");
    return snap;
  });
}

/** Human review: clear the block, recording the reason it is being cleared. */
export async function clearBlock(note: string): Promise<BudgetSnapshot> {
  await db.execute(sql`update sb_credit_budget set blocked = false, block_reason = null, updated_at = now() where id = ${BUDGET_ROW_ID}`);
  logger.warn({ note }, "Sportsbook spending unblocked");
  return readBudget();
}

/** Record a provider balance without spending anything. */
export async function recordProviderBalance(remaining: number): Promise<BudgetSnapshot> {
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw new Error("A provider balance must be a non-negative whole number.");
  await db.execute(sql`update sb_credit_budget set provider_remaining = ${remaining}, provider_balance_checked_at = now(), updated_at = now() where id = ${BUDGET_ROW_ID}`);
  return readBudget();
}

/** Single-flight: one in-flight provider call per key, with an expiry so a crash cannot deadlock it. */
export async function acquireLock(lockKey: string, ttlMs = 90_000): Promise<string | null> {
  const holder = `${process.pid}-${randomUUID()}`;
  const seconds = Math.ceil(ttlMs / 1000);
  const res = await db.execute(sql`
    insert into sb_cache_locks (lock_key, holder, acquired_at, expires_at)
    values (${lockKey}, ${holder}, now(), now() + make_interval(secs => ${seconds}))
    on conflict (lock_key) do update set holder = excluded.holder, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at
    where sb_cache_locks.expires_at < now()
    returning lock_key
  `);
  return rowsOf(res).length ? holder : null;
}

export async function releaseLock(lockKey: string, holder: string): Promise<void> {
  await db.execute(sql`delete from sb_cache_locks where lock_key = ${lockKey} and holder = ${holder}`);
}
