/**
 * THE QUARTER-HOUR TICK'S SHARE-OUT OF D1'S 1,000 STATEMENTS (FX programme
 * plan §7.4, critique H2; docs/DECISIONS.md row 201).
 *
 * D1 allows 1,000 queries per Worker invocation, a batch counting each of its
 * statements, and the `*\/15` trigger runs all of these in ONE invocation, on
 * the counting view of worker/lib/d1Count.ts, in this order:
 *
 *   1. TOGETHER, each with its own fixed bound: the staff wage recalculation
 *      (`STAFF_RECONCILIATION_TICK`), the durable jobs (worker/lib/jobs.ts,
 *      every step but the search-index catch-up) and the upload-session sweep
 *      (200 expired, 200 deleted).
 *   2. ONCE THEY HAVE SETTLED, the search-index catch-up, spending only what
 *      they left of `QUARTER_HOUR_TICK_LIMIT` (`quarterHourSearchBudget`).
 *      Every statement it sends is charged before it is sent, and a product
 *      whose index rows do not fit waits, stale and untouched, for the next
 *      tick (worker/lib/search/store.ts `backfillSearchIndex`).
 *   3. FX-5's engine sweep: its own 200, cut to what is left
 *      (`quarterHourSweepBudget`, worker/lib/fx/reprice.ts).
 *   4. the product-completeness catch-up (owner brief 2026-10-10,
 *      worker/lib/productCompleteness.ts): its own 60, cut to what is left
 *      after the engine sweep (`quarterHourCompletenessBudget`).
 *   5. the price-request sweep and the admin digest (DECISIONS row 240,
 *      worker/lib/priceRequests.ts): their own 40, cut to what is left after
 *      the completeness catch-up (`quarterHourPriceRequestBudget`).
 *   6. the services sweep (Services S-P2, worker/lib/tradeInSweep.ts:
 *      trade-in offer and credit expiry, the cut-over stamp, completion
 *      catch-up, re-issue notices): its own 120, cut to what is left after the
 *      price-request sweep (`quarterHourServicesBudget`).
 *   7. the request-model cache (P1-04, DECISIONS row 266, worker/lib/
 *      requestModelBackfill.ts): version-1 print rows whose v3 model was never
 *      materialised, 25 a page at 11 statements — its own 40, cut to what is
 *      left after the services sweep (`quarterHourRequestModelBudget`). Its
 *      first page is sized so that a failing batch's whole descent to one
 *      request and that request's `error` mark fit (40 for 25), so a tick
 *      always moves. One indexed read when nothing is pending.
 *   8. Levonis Print Cloud's durable tasks (DECISIONS row 271, worker/
 *      lib/printCloud/background.ts): order and credit expiry, file analysis,
 *      URL imports, the scheduler, slicing leases, low-balance notices, the
 *      daily reconciliation — its own 120, cut to what is left after the
 *      request-model cache (`quarterHourPrintCloudBudget`). A task starts, and
 *      each unit of its work runs, only while a whole unit still fits; the
 *      rest waits for the next tick. Nothing at all on a database without 0215.
 *   9. LAST, the nightly recompute of every order's figures (money-fix F4,
 *      DECISIONS row 401, worker/lib/financeRecompute.ts): only while a run
 *      is open, its own 300, cut to what is left after Print Cloud
 *      (`quarterHourRecomputeBudget`); one read when no run is open. Every
 *      statement it sends is refused past its share before it is sent.
 *  10. LAST, the closed months' store (money-fix F5, DECISIONS row 402, worker/routes/
 *      adminFinanceWorkspace.ts `closedMonthsStoreTick`): one closed month without stored figures a tick, its own 300
 *      cut to what is left after the recompute (`quarterHourClosedBooksBudget`), and only when its expected cost (a
 *      period read: about 45 + 11 per 250 orders) fits; otherwise it waits for a tick with room. One read when every
 *      closed month is stored. The closed months' SWEEP is a durable job (step 1), capped at 150 statements.
 *
 * So the invocation's total is at most max(step 1, `QUARTER_HOUR_TICK_LIMIT`):
 * steps 2 to 8 never take it over the limit, and step 1 is bounded by its
 * jobs' own bounds — measured at those bounds, together with steps 2 and 3,
 * by tests/fxSweepBudget.test.ts on the real `scheduled()`.
 *
 * WHY THE STAFF RECALCULATION IS PACED, NOT BUDGETED. Its unit is one order's
 * financial effects (the wage rules at both milestones, then the investor
 * reconciliation): about 150 statements plus about 7 per order line, decided
 * by the order's data while it runs, so no budget can price an order before
 * it starts. One order is also the least a pass can do and still move: the
 * same work that order's own delivery did in its own invocation. So the tick
 * takes ONE job and ONE order of it — the job's durable cursor resumes on the
 * next tick (an order cut off before its cursor moved is replayed, and a
 * replay reuses the source costs and appends only real deltas: no pay twice),
 * and the jobs take turns, oldest `updated_at` first. Before this it took
 * 2 jobs × 10 orders, about 3,581 statements: over D1's limit on its own. The
 * owner's page drives a recalculation at the same pace while it is open — one
 * order a request (worker/routes/adminFinancePeople.ts).
 */

/** D1's queries per Worker invocation (the paid plan's limit; a batch counts each statement). */
export const D1_INVOCATION_STATEMENT_LIMIT = 1000;

/** Kept free under that limit in the quarter-hour invocation, for anything a counter could miss. */
export const QUARTER_HOUR_RESERVE = 50;

/** The staff wage recalculation per quarter-hour tick: one job, one order. */
export const STAFF_RECONCILIATION_TICK = Object.freeze({ maxJobs: 1, maxOrders: 1 });

/** What one quarter-hour invocation may spend in all: D1's 1,000 less the reserve. */
export const QUARTER_HOUR_TICK_LIMIT = D1_INVOCATION_STATEMENT_LIMIT - QUARTER_HOUR_RESERVE;

/**
 * THE SEARCH-INDEX CATCH-UP'S SHARE: what the tick's jobs left of
 * `QUARTER_HOUR_TICK_LIMIT`, never below zero. It runs before the engine
 * sweep, which then yields to it (the sweep's share is lowered, never a
 * job's: plan §7.4).
 */
export function quarterHourSearchBudget(usedByJobs: number): number {
  return Math.max(0, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedByJobs)));
}

/** The completeness catch-up's own sub-budget: about 25 products a tick. */
export const COMPLETENESS_TICK_BUDGET = 60;

/**
 * THE COMPLETENESS CATCH-UP'S SHARE: its own 60, cut to what everything before
 * it (the jobs, the search catch-up, the engine sweep) left of
 * `QUARTER_HOUR_TICK_LIMIT`, never below zero. It runs last.
 */
export function quarterHourCompletenessBudget(usedBefore: number): number {
  return Math.max(0, Math.min(COMPLETENESS_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}

/** The price-request sweep's and digest's own sub-budget (DECISIONS row 240): ten products a tick. */
export const PRICE_REQUEST_TICK_BUDGET = 40;

/**
 * THE PRICE-REQUEST SWEEP'S SHARE: its own 40, cut to what everything before it
 * (the jobs, the search catch-up, the engine sweep, the completeness catch-up)
 * left of `QUARTER_HOUR_TICK_LIMIT`, never below zero. The services sweep follows it.
 */
export function quarterHourPriceRequestBudget(usedBefore: number): number {
  return Math.max(0, Math.min(PRICE_REQUEST_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}

/** The services sweep's own sub-budget (Services S-P2 spec §6.10). */
export const SERVICES_TICK_BUDGET = 120;

/**
 * THE SERVICES SWEEP'S SHARE: its own 120, cut to what everything before it
 * left of `QUARTER_HOUR_TICK_LIMIT`, never below zero. It runs last.
 */
export function quarterHourServicesBudget(usedBefore: number): number {
  return Math.max(0, Math.min(SERVICES_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}

/** The request-model cache's own sub-budget (P1-04): three pages of 25 requests at most. */
export const REQUEST_MODEL_TICK_BUDGET = 40;

/**
 * THE REQUEST-MODEL CACHE'S SHARE: its own 40, cut to what everything before
 * it left of `QUARTER_HOUR_TICK_LIMIT`, never below zero. It runs last.
 */
export function quarterHourRequestModelBudget(usedBefore: number): number {
  return Math.max(0, Math.min(REQUEST_MODEL_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}

/** Levonis Print Cloud's own sub-budget (0215): the periodic enqueue and a few bounded tasks. */
export const PRINT_CLOUD_TICK_BUDGET = 120;

/**
 * PRINT CLOUD'S SHARE: its own 120, cut to what everything before it left of
 * `QUARTER_HOUR_TICK_LIMIT`, never below zero. It runs last.
 */
export function quarterHourPrintCloudBudget(usedBefore: number): number {
  return Math.max(0, Math.min(PRINT_CLOUD_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}

/**
 * THE NIGHTLY RECOMPUTE'S OWN SUB-BUDGET (money-fix F4, DECISIONS row 401): a
 * few orders a tick — an order's figures cost about a hundred statements.
 */
export const FINANCE_RECOMPUTE_TICK_BUDGET = 300;

/**
 * THE NIGHTLY RECOMPUTE'S SHARE OF A QUARTER-HOUR TICK: its own 300, cut to
 * what everything before it left of `QUARTER_HOUR_TICK_LIMIT`, never below
 * zero. It runs last.
 */
export function quarterHourRecomputeBudget(usedBefore: number): number {
  return Math.max(0, Math.min(FINANCE_RECOMPUTE_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}

/**
 * THE SIX-HOUR TICK'S SHARE-OUT (money-fix F4; the stage critique: a job on
 * the `0 *\/6` slot shares that invocation's 1,000 statements). The exchange
 * rates run first, on their own budget of `FX_INVOCATION_STATEMENT_BUDGET`
 * (600, worker/lib/fx/budget.ts), on a counting view of the binding. Once they
 * have settled, and on the 00:00 UTC run only, the nightly recompute opens
 * its run and starts it with what they left of the same limit as the
 * quarter-hour tick — 1,000 less the reserve — and never more than its own
 * 300, the opening of the run included.
 */
export const SIX_HOUR_TICK_LIMIT = QUARTER_HOUR_TICK_LIMIT;

/** The nightly recompute's share of the six-hour tick at 00:00 UTC, after the exchange rates spent `usedByFx`. */
export function sixHourRecomputeBudget(usedByFx: number, fxBudget: number): number {
  return Math.max(0, Math.min(FINANCE_RECOMPUTE_TICK_BUDGET, SIX_HOUR_TICK_LIMIT - Math.max(Math.ceil(usedByFx), fxBudget)));
}

/** THE CLOSED MONTHS' STORE (money-fix F5, DECISIONS row 402): one month a tick — a period read and its write. */
export const CLOSED_BOOKS_TICK_BUDGET = 300;

/** Its share: `CLOSED_BOOKS_TICK_BUDGET`, cut to what the recompute left of `QUARTER_HOUR_TICK_LIMIT`, never below zero. */
export function quarterHourClosedBooksBudget(usedBefore: number): number {
  return Math.max(0, Math.min(CLOSED_BOOKS_TICK_BUDGET, QUARTER_HOUR_TICK_LIMIT - Math.max(0, Math.ceil(usedBefore))));
}
