import type { Env } from './types';
import { processOutbox } from './outbox';
import { pumpOutbox, pruneOutbox, type RetentionReport } from './eventBus';
import { releaseDueAccruals } from './pointsOps';
import type { ReleaseSweepReport } from './pointsOps';
import { processWalletNotifications } from './walletNotify';
import type { ProcessReport } from './walletNotify';
import { reconcileWallets } from './walletOps';
import { reconcileSupportGifts } from './membershipOps';
import { sweepOrderMemberships } from './orderMembershipSale';
import { sweepDueStages } from './orderStageOps';
import type { SweepReport } from './orderStageOps';
import { alwaseetDriver } from './delivery/alwaseet';
import { sweepDeliveryStatuses } from './delivery/sync';
import { sweepDeliveredOrdersWithoutUnits, type DeliveredUnitsSweep } from './deviceOps';
import { sweepReturnedSerials, sweepUnactivatedSerials } from './serialAssignments';
import { getSetting } from './settings';
import { sweepExpiredOrders } from './orderExpirySweep';
import type { OrderExpiryReport } from './orderExpirySweep';
import { sweepGiniHolds, type GiniHoldReport } from './giniSweep';
import { resolveOrderExpiry } from './orderExpiry';
import type { SupportGiftReconciliation } from './membershipOps';
import { sweepBnplOverdue, type BnplOverdueReport } from './bnpl';
import { sweepAutomaticReviews, type AutomaticReviewSweepReport } from './reviewAutoSweep';
import { runRewardSweep, type RewardSweepReport } from './rewards/sweep';
import { runCareDrawJob, type CareDrawJobReport } from './careDraw';
import { runCommunitySweeps } from './communityRequests';
import { sweepMerchantApplicationRetention } from './merchantApproval';
import { drainMatchQueue } from './printMatchingStore';
import { runStoreOrderSweeps } from './storeOrderOps';
import { runMerchantSweeps } from './merchantSweeps';
import { refreshStaleMerchantBadges } from '../routes/merchantReviews';
import { CANCELLED_ORDER_RETENTION_DAYS, sweepCancelledOrders, type CancelledOrderSweepReport } from './orderDeletion';
import { repairCancelledOrderRefunds, type CancelledRefundRepairReport } from './orderCancelRepair';
import {
  sweepStockAlerts,
  pruneFinishedStockAlerts,
  FINISHED_RETENTION_DAYS,
  PRUNE_RUN_LIMIT,
  type StockAlertSweepReport,
  type StockAlertPruneReport,
} from './stockAlerts';
import { runGuardedMediaCleanup } from './mediaRefs';
import { queueUnattachedAssistMedia } from './assist/attachments';
import { convertLegacyProducts } from './catalog/legacy';
import { checkSchemaDrift, type DriftAlarmReport } from './schemaDriftAlarm';
import { dailyFinanceChecks, type FinanceChecksAlarmReport } from './financeChecksAlert';
import { closedBooksTick } from '../routes/adminFinanceWorkspace';
import { securityWatch, type SecurityWatchReport } from './securityWatch';
import {
  backfillSearchIndex,
  SEARCH_BACKFILL_BUDGETED_LIMIT,
  SEARCH_BACKFILL_LIMIT,
  searchIndexInstalled,
  type PassBudget,
} from './search/store';

/**
 * Durable scheduled jobs (final-phase §11): one entrypoint the Worker wires
 * to its cron trigger (scheduled handler + ctx.waitUntil) and that can also
 * be invoked opportunistically. Every step is independent and never throws —
 * one failing step must not starve the others; failures surface sanitized in
 * the returned report and the logs.
 */

export interface DurableJobsReport {
  ran_at: string;
  /**
   * Step 0 (02-MIGRATION-PLAN.md 1.6): the event bus's cron sweep — the ONLY
   * holder of `pump_lock`. `null` whenever there is nothing to do: the bus is
   * off, no consumer is bound, the outbox table is absent, or another run holds
   * the lock. On the live Worker today it is always null.
   */
  event_pump: { selected: number; delivered: number; retried: number; dead: number; budget_hit: boolean } | null;
  /**
   * Step 0b: outbox retention. `core_outbox_events` keeps a full signed
   * envelope per event and `core_audit_details` a second copy of every audit
   * body, both in the shared customer database — so a bus that is on and never
   * pruned is unbounded growth against D1's 10 GB cap. `null` while the bus is
   * off or the tables are absent, which is the live Worker today.
   */
  event_retention: RetentionReport | null;
  outbox: { sent: number; failed: number };
  expired_link_challenges: number;
  pruned_otp_challenges: number;
  /** Email/WhatsApp sign-in codes pruned (auth_otp, migration 0087). */
  pruned_auth_otp: number;
  /** Spent or expired sign-up proofs pruned (signup_tickets, migration 0090). */
  pruned_signup_tickets: number;
  /**
   * Products indexed for search this run (search_tokens, migration 0089).
   *
   * The index is written with every product save, so this has work to do for
   * rows that predate migration 0089 and for rows an OLDER document builder
   * wrote (`INDEX_STAMP` in worker/lib/search/store.ts) — the backfill, done
   * in small chunks across cron runs rather than as one statement in the
   * migration itself, because indexing needs the brand and section NAMES and a
   * migration cannot call the tokeniser. A steady non-zero here on a shop that
   * is not changing means the stamp was bumped and the catalogue is being
   * rewritten; it falls back to zero when it has caught up.
   */
  search_indexed: number;
  pruned_email_tokens: number;
  pruned_reset_tokens: number;
  pruned_sessions: number;
  /** Purchase-points accruals released this run (mandate §4.3). */
  points_accruals: ReleaseSweepReport;
  /** Admin-group wallet notifications delivered/retried (§12.1). */
  wallet_notifications: ProcessReport;
  /** Wallet invariant check (§11.4) — reports, never repairs. `committed_holds_without_debit`
   *  counts holds committed without their ledger debit (the pre-settlement-rule leak). */
  wallet_reconciliation: { anomalies: number; sums_match: boolean; committed_holds_without_debit: number };
  /** Support-gift entitlement re-evaluation (§3.4). */
  support_gifts: SupportGiftReconciliation;
  /** 0235: memberships bought with a printer order, started once it is delivered and fully paid. */
  order_memberships?: { scanned: number; activated: number; blocked: number };
  /**
   * Order tracking stages promoted this run. This is the whole automation
   * engine's heartbeat: the owner ruled out timers in the browser, so the
   * only thing that ever advances an order on the clock is this sweep.
   */
  order_stages: SweepReport;
  order_expiry: OrderExpiryReport;
  /**
   * Gini orders whose 24-hour receipt hold ran out — «يبقى الطلب معلقا حتى ٢٤
   * ساعه ويلغي في حال عدم الاستجابة». A SECOND sweep beside `order_expiry`
   * rather than a clause inside it: that one requires the whole total to be
   * uncollected, which a Gini order can never satisfy, and relaxing the clause
   * would strip the protection from every other order (worker/lib/giniSweep.ts).
   */
  gini_holds: GiniHoldReport;
  /** Cancelled, never-fulfilled orders permanently removed after seven days. */
  cancelled_order_retention: CancelledOrderSweepReport;
  cancelled_order_refunds: CancelledRefundRepairReport;
  /**
   * Local-courier status sync. Separate from order_stages because it is the
   * only thing allowed to move an order to "في الطريق إليك" or "تم التوصيل":
   * the clock never may, and this only does when the courier says so AND the
   * owner has mapped that status.
   */
  delivery_sync: { configured: boolean; scanned: number; moved: number; unmapped: number; errors: number };
  /**
   * Delivered printer orders that never got device units (delivered by the
   * courier before its door created them) — deviceOps.ts
   * `sweepDeliveredOrdersWithoutUnits`. Empty once the history is repaired.
   */
  delivered_units: DeliveredUnitsSweep;
  /**
   * 0178 — preparation serials of delivered orders that have not reached
   * their warranty unit yet (activation is its own batch after the units);
   * and refund cases whose returned devices' warranties are still open
   * (the return route is not one transaction). worker/lib/serialAssignments.ts.
   */
  serial_activation: { scanned: number; activated: number; errors: number };
  serial_returns: { scanned: number; closed: number; errors: number };
  /** PRO BNPL accounts whose oldest unpaid instalment passed its due date. */
  bnpl_overdue: BnplOverdueReport;
  /** Seven-day system ratings; these never create reward records. */
  automatic_reviews: AutomaticReviewSweepReport;
  /**
   * The rewards programme (0220): printer coupons whose issue failed at
   * delivery, retried; the 24-hour reminder for reward coupons still unused
   * (worker/lib/rewards/sweep.ts).
   */
  reward_coupons: RewardSweepReport;
  /**
   * The monthly Levo Care draw (0244, DECISIONS row 359): on the 1st of a Baghdad month from 10:00, one
   * random holder of an active Levo Care is PROPOSED to the owner. Nothing is granted here.
   */
  care_draw: CareDrawJobReport;
  /**
   * «خبرني لما يرجع» — the back-in-stock sweep (0092). This is the ONLY thing
   * that answers a customer's standing restock request: availability rises
   * about sixteen ways in this catalogue and only five of them write to
   * `inventory_ledger`, so there is no write path to hang it on that would not
   * silently miss most of them (worker/lib/stockAlerts.ts states each one).
   */
  stock_alerts: StockAlertSweepReport;
  /**
   * Finished alert rows erased («الصفوف المنتهية ... اجعل الخادم يمحيها
   * تلقائيا»). An alert waits as long as it has to, fires once, and is then
   * over — and the customer has no way to clear the rows it leaves behind,
   * because DELETE /:id is guarded on the live states so that a re-arm finds
   * the same row. This is the server doing it for them.
   */
  stock_alert_prune: StockAlertPruneReport;
  /**
   * The SECOND outbox drain, at the very end of the run. Reported separately
   * from `outbox` above so an operator can see whether a match found this run
   * was also delivered this run, rather than having the two drains add up into
   * one number that answers neither question.
   */
  outbox_final: { sent: number; failed: number };
  /**
   * THE R2 CLEANUP QUEUE — the step without which the whole leak fix is inert.
   *
   * When an admin removes one picture from a saved product, the save no longer
   * abandons the object in R2: it writes a `media_cleanup_jobs` row. But a row
   * is not a deletion. Until this step existed, nothing anywhere emptied that
   * queue — the only drain was an admin calling the maintenance endpoint by
   * hand — so the owner was paying for the same bytes as before AND carrying a
   * growing queue table with no way in the product to empty it.
   *
   * IT IS SAFE INSIDE A CRON, which is why it can run unattended at all:
   * `runGuardedMediaCleanup` rebuilds the full reference set immediately
   * before it touches the bucket and refuses to delete anything it cannot
   * prove is unreferenced — a key that came back is closed `skipped_shared`
   * and its bytes survive. If the reference set cannot be proven complete it
   * deletes NOTHING and leaves every job pending for the next tick.
   */
  /**
   * The support assistant's photos, clips and voice notes that no ticket took
   * within seven days, QUEUED for the guarded drain below (0209). Queued, not
   * deleted: the drain proves each key unreferenced before it touches R2.
   */
  assist_retention: { queued: number; skipped: boolean };
  media_cleanup: {
    attempted: number;
    deleted: number;
    still_referenced: number;
    dead_lettered: number;
    retrying: number;
    refusals: string[];
  };
  /**
   * The watchdog on code-versus-schema drift. `null` only if the step threw,
   * which `step()` also records in `errors` — a report that says nothing about
   * the watchdog is a report that cannot tell "no drift" from "never ran".
   */
  schema_drift: DriftAlarmReport | null;
  /**
   * The books' own checks, once a Baghdad day (financeChecksAlert.ts; the owner's brief, 2026-11-12). `null` only if
   * the step threw, as above.
   */
  finance_checks: FinanceChecksAlarmReport | null;
  /**
   * F5 (DECISIONS row 402): the close-snapshot run — a closed month without stored figures gets them, one month a tick,
   * oldest first. `null` only if the step threw.
   */
  /** The closed months' sweep (F5): lines written, sales checked, whether the day's pass wrapped, cut off by its cap. */
  close_snapshots: { on: boolean; lines: number; checked: number; wrapped: boolean; cut?: boolean } | null;
  /** The owner's security watch (securityWatch.ts; security round 2026-12-02). `null` only if the step threw. */
  security_watch: SecurityWatchReport | null;
  errors: string[];
}

/** Rows already expired are kept this long for support/audit before pruning. */
const PRUNE_GRACE_DAYS = 7;

/** What one search-index catch-up did. */
export interface SearchCatchUpReport {
  indexed: number;
  /** Products left stale for a later pass because the budget could not cover them. */
  deferred: number;
  /** One line per product that could not be indexed (also logged). */
  errors: string[];
}

/**
 * STEP 3b's BODY, callable on its own: the search-index backfill — see the
 * step in `runDurableJobs` for what it repairs and why it is chunked.
 *
 * With a `budget` (the quarter-hour cron, after its jobs) every statement is
 * charged first — the installed-table probe here, then each statement of
 * `backfillSearchIndex` — and what the budget cannot cover waits, stale and
 * untouched, for the next tick. `ceiling` is the most any budget handed to it
 * can be. Without a budget it is the step exactly as it was. Never throws on a
 * product it cannot write: that is reported.
 */
export async function catchUpSearchIndex(
  env: Env,
  opts: { budget?: PassBudget; ceiling?: number } = {}
): Promise<SearchCatchUpReport> {
  const out: SearchCatchUpReport = { indexed: 0, deferred: 0, errors: [] };
  if (opts.budget && !opts.budget.spend(1)) return out;
  // A Worker can be live one migration ahead of the database. `step` would
  // catch the "no such table", but it would also report an error on every
  // cron run until the migration lands, which is noise in the one place an
  // operator looks for real failures.
  if (!(await searchIndexInstalled(env.DB))) return out;
  // THE SAME DOCUMENT THE SAVE PATH WRITES, from the same builder — see
  // `backfillSearchIndex`. It commits in small groups and marks a product it
  // cannot write, so ONE bad product is reported here and skipped rather
  // than failing the whole fifty and being selected first again next run,
  // which is how a single row could have stopped the backfill for good.
  // Two hundred a pass with a budget (the budget is what paces it), fifty
  // without one — see SEARCH_BACKFILL_BUDGETED_LIMIT.
  const run = await backfillSearchIndex(env.DB, {
    limit: opts.budget ? SEARCH_BACKFILL_BUDGETED_LIMIT : SEARCH_BACKFILL_LIMIT,
    ...(opts.budget ? { budget: opts.budget, ...(opts.ceiling === undefined ? {} : { ceiling: opts.ceiling }) } : {}),
  });
  out.indexed = run.indexed;
  out.deferred = run.deferred;
  for (const f of run.failed) {
    console.error(`search index: product ${f.id} could not be indexed:`, f.error);
    out.errors.push(`search_index_backfill: ${f.id}: ${f.error.slice(0, 160)}`);
  }
  // Pacing, not a failure — but a product that never fits what the ticks
  // leave would otherwise wait in silence.
  if (opts.budget && run.indexed === 0 && run.deferred > 0) {
    console.warn(`search index: ${run.deferred} product(s) wait for a quarter-hour tick with more statements left`);
  }
  return out;
}

export interface DurableJobsOptions {
  /**
   * Where the search-index catch-up (step 3b) runs: inside this run (the
   * default), or `after_jobs` — left to the caller, which runs
   * `catchUpSearchIndex` itself with a statement budget (the quarter-hour
   * cron, worker/index.ts).
   */
  searchCatchUp?: 'in_run' | 'after_jobs';
}

export async function runDurableJobs(env: Env, opts: DurableJobsOptions = {}): Promise<DurableJobsReport> {
  const nowIso = new Date().toISOString();
  const pruneBefore = new Date(Date.now() - PRUNE_GRACE_DAYS * 86_400_000).toISOString();
  const report: DurableJobsReport = {
    ran_at: nowIso,
    event_pump: null,
    event_retention: null,
    outbox: { sent: 0, failed: 0 },
    expired_link_challenges: 0,
    pruned_otp_challenges: 0,
    pruned_auth_otp: 0,
    pruned_signup_tickets: 0,
    search_indexed: 0,
    pruned_email_tokens: 0,
    pruned_reset_tokens: 0,
    pruned_sessions: 0,
    points_accruals: { scanned: 0, released: 0, points: 0, skipped: 0 },
    wallet_notifications: { sent: 0, failed: 0, dead: 0 },
    wallet_reconciliation: { anomalies: 0, sums_match: true, committed_holds_without_debit: 0 },
    support_gifts: { scanned: 0, cancelled: 0, became_due: 0, flagged: 0 },
    order_stages: { scanned: 0, promoted: 0, skipped: 0, errors: [] },
    order_expiry: { configured: false, scanned: 0, cancelled: 0, skipped: 0, errors: 0 },
    gini_holds: { scanned: 0, cancelled: 0, skipped: 0, errors: 0 },
    cancelled_order_retention: { retention_days: CANCELLED_ORDER_RETENTION_DAYS, scanned: 0, deleted: 0, skipped: 0, errors: 0 },
    cancelled_order_refunds: { scanned: 0, repaired: 0, skipped: 0, errors: 0 },
    delivery_sync: { configured: false, scanned: 0, moved: 0, unmapped: 0, errors: 0 },
    delivered_units: { scanned: 0, orders: 0, created: 0, errors: 0 },
    serial_activation: { scanned: 0, activated: 0, errors: 0 },
    serial_returns: { scanned: 0, closed: 0, errors: 0 },
    bnpl_overdue: { scanned: 0, overdue: 0, suspended: 0 },
    automatic_reviews: { scanned: 0, created: 0, skipped: 0 },
    reward_coupons: { installed: true, catch_up: { scanned: 0, issued: 0, errors: 0 }, weekly: { scanned: 0, issued: 0, errors: 0 }, reminders: { coupons: 0, customers: 0 } },
    care_draw: { installed: true, month: '', outcome: 'not_due', candidates: 0 },
    stock_alerts: { scanned: 0, matched: 0, notified: 0, dead: 0, deferred: 0 },
    stock_alert_prune: { deleted: 0, bound_hit: false },
    outbox_final: { sent: 0, failed: 0 },
    assist_retention: { queued: 0, skipped: false },
    media_cleanup: { attempted: 0, deleted: 0, still_referenced: 0, dead_lettered: 0, retrying: 0, refusals: [] },
    schema_drift: null,
    finance_checks: null,
    close_snapshots: null,
    security_watch: null,
    errors: [],
  };

  const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`durable job step "${name}" failed:`, msg);
      report.errors.push(`${name}: ${msg.slice(0, 200)}`);
    }
  };

  // 0. Deliver whatever the per-request pumps missed. FIRST, and its own step:
  //    a producer whose events sit undelivered is a producer nobody can trust,
  //    and the lock means two overlapping cron runs cannot double-deliver.
  await step('event_pump', async () => {
    const pump = await pumpOutbox(env, `cron:${nowIso}`);
    report.event_pump = pump
      ? { selected: pump.selected, delivered: pump.delivered, retried: pump.retried, dead: pump.dead, budget_hit: pump.budget_hit }
      : null;
  });

  // 0b. Retention for what the pump leaves behind. After the pump, so a row
  //     acked in this very run is a candidate the moment its window passes,
  //     and bounded per run so a first pass over a large table cannot time the
  //     whole cron out.
  await step('event_retention', async () => {
    report.event_retention = await pruneOutbox(env);
  });

  // 1. Deliver pending outbox notifications (email/telegram) with retries.
  await step('outbox', async () => {
    report.outbox = await processOutbox(env, 25);
  });

  // 2. Expire stale Telegram linking challenges — an expired challenge can
  //    never advance to a verified/linked state later.
  await step('link_challenges', async () => {
    const res = await env.DB.prepare(
      `UPDATE link_challenges SET state = 'expired'
        WHERE state IN ('pending','contact_received','phone_verified','browser_confirmed')
          AND expires_at < ? AND consumed_at IS NULL`
    )
      .bind(nowIso)
      .run();
    report.expired_link_challenges = res.meta.changes ?? 0;
  });

  // 3. Prune long-expired OTP challenges (expiry itself is enforced at read
  //    time; this keeps the table small while retaining a short window for
  //    support review). Only protected verifiers are stored — never codes.
  await step('otp_challenges', async () => {
    const res = await env.DB.prepare('DELETE FROM otp_challenges WHERE expires_at < ?').bind(pruneBefore).run();
    report.pruned_otp_challenges = res.meta.changes ?? 0;
  });

  // 3b. The same, for the EMAIL and WHATSAPP sign-in codes (auth_otp,
  //     migration 0087). Migration 0087's own header called
  //     `idx_auth_otp_expires` "the sweeper's index" while no sweeper existed,
  //     so the table accumulated every expired challenge — and every decoy row
  //     the anti-enumeration path writes for an address with no account, which
  //     is one per probe. A security table that only grows is a slow leak of
  //     exactly the addresses and phone numbers somebody went looking for.
  await step('auth_otp', async () => {
    const res = await env.DB.prepare('DELETE FROM auth_otp WHERE expires_at < ?').bind(pruneBefore).run();
    report.pruned_auth_otp = res.meta.changes ?? 0;
  });

  // 3c. And the sign-up proofs those codes are exchanged for (signup_tickets,
  //     migration 0090). Same reasoning as above and the same mistake not to
  //     repeat: a table of proofs that is never swept is a growing list of the
  //     numbers and addresses somebody went through a sign-up with.
  await step('signup_tickets', async () => {
    const res = await env.DB.prepare('DELETE FROM signup_tickets WHERE expires_at < ?').bind(pruneBefore).run();
    report.pruned_signup_tickets = res.meta.changes ?? 0;
  });

  /**
   * 3b. BACKFILL THE SEARCH INDEX, a chunk at a time.
   *
   * Every product save writes its own index rows, so this is for the catalogue
   * that existed before migration 0089 — and for any product whose rows were
   * written by an OLDER document builder. It is not in the migration because
   * indexing reads the brand and section NAMES and runs them through the
   * tokeniser — work SQL cannot do — and because a shop with thousands of
   * products cannot be indexed inside one invocation, so pretending otherwise
   * would mean a backfill that silently stops halfway.
   *
   * Bounded per run and resumable: it takes the products that do not carry the
   * current `INDEX_STAMP`, oldest id first — two hundred a budgeted pass, fifty
   * unbudgeted, a product costing its DELETE and one INSERT per 500 rows. A
   * shop of any size converges in a few quarter-hours of cron (coverage at
   * `GET /api/admin/search/index-status`), and a shop that is already indexed
   * does one cheap indexed query that returns nothing.
   *
   * "DOES NOT CARRY THE STAMP" RATHER THAN "HAS NO ROWS AT ALL", and the
   * difference is the whole reason the stamp exists. This step used to compose
   * its own document, and the copy it composed had no `variantNames` — so a
   * product the cron indexed carried no option or colour names, and «كومبو»
   * (an OPTION name here, never part of a product name) found only the
   * products the owner had re-saved by hand. Both writers now go through one
   * builder, which fixes the next product indexed and repairs nothing already
   * in the table: a thinly-indexed product HAS rows, so "no rows at all"
   * skipped for ever exactly the population that was broken. The stamp makes
   * "never indexed" and "indexed by the builder that dropped the option names"
   * one predicate, so the shop repairs itself with no admin button, no
   * migration and no re-saving the catalogue by hand.
   */
  //
  // THE QUARTER-HOUR CRON RUNS IT AFTER ITS JOBS, NOT HERE
  // (`searchCatchUp: 'after_jobs'`): a fifty-product chunk can cost more
  // statements than the whole tick may spend, so worker/index.ts runs
  // `catchUpSearchIndex` once this run and the tick's other jobs have
  // settled, with what they left of D1's 1,000. `search_indexed` then stays 0
  // on this report. Every other caller runs it here, unbudgeted, as before.
  if (opts.searchCatchUp !== 'after_jobs') {
    await step('search_index_backfill', async () => {
      const run = await catchUpSearchIndex(env);
      report.search_indexed = run.indexed;
      report.errors.push(...run.errors);
    });
  }

  // 4. Prune consumed/long-expired email-verification tokens.
  await step('email_verification_tokens', async () => {
    const res = await env.DB.prepare(
      'DELETE FROM email_verification_tokens WHERE expires_at < ? OR (used = 1 AND created_at < ?)'
    )
      .bind(pruneBefore, pruneBefore)
      .run();
    report.pruned_email_tokens = res.meta.changes ?? 0;
  });

  // 5. Prune consumed/long-expired password-reset tokens.
  await step('password_reset_tokens', async () => {
    const res = await env.DB.prepare(
      'DELETE FROM password_reset_tokens WHERE expires_at < ? OR (used = 1 AND created_at < ?)'
    )
      .bind(pruneBefore, pruneBefore)
      .run();
    report.pruned_reset_tokens = res.meta.changes ?? 0;
  });

  // 6. Drop expired sessions (they are already rejected at read time).
  await step('sessions', async () => {
    const res = await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(nowIso).run();
    report.pruned_sessions = res.meta.changes ?? 0;
  });

  // 7. Release due purchase-points accruals (mandate §4.3). The ONLY place
  //    pending points become spendable: never a page open, never a client
  //    call. An accrual is released solely when BOTH its available_at
  //    (purchase + 7×24h, fixed at purchase) has passed AND a payment
  //    settlement was recorded — so an uncollected COD order keeps waiting,
  //    and a day-9 collection releases on day 9 without a new seven-day
  //    clock. Every release is idempotent and single-winner (conditional
  //    UPDATE + token-guarded ledger insert in one D1 batch), so a retried
  //    cron, an overlapping run or a concurrent settlement-triggered release
  //    can never credit the same points twice.
  await step('points_accruals', async () => {
    report.points_accruals = await releaseDueAccruals(env, 200);
  });

  // 8. Deliver (and retry) the admin-group wallet notifications (§12.1). Each
  //    row is claimed with a compare-and-swap on `attempts`, so an overlapping
  //    run never sends the same operation twice, and a permanently failing row
  //    is parked as `dead` instead of looping forever. This step moves NO
  //    money — the decision buttons it carries call the same guarded service
  //    the site route calls.
  await step('wallet_notifications', async () => {
    report.wallet_notifications = await processWalletNotifications(env, 10);
  });

  // 9. Wallet reconciliation (§11.4). It READS the ledger, the holds and the
  //    withdrawal rows and writes at most ONE audit row when an invariant is
  //    broken. It never releases a hold, never posts a ledger row and never
  //    "fixes" a balance — an anomaly is escalated to a human, not repaired
  //    by a cron job.
  await step('wallet_reconciliation', async () => {
    const rec = await reconcileWallets(env);
    report.wallet_reconciliation = {
      anomalies: rec.anomalies.length,
      sums_match: rec.sums_match,
      committed_holds_without_debit: rec.committed_holds_without_debit,
    };
  });

  // 10. Support-gift entitlements (§3.4): re-evaluate the claims still waiting
  //     on delivery + collection, so a gift becomes due (or is cancelled after
  //     a refund/return) without anyone opening a page. Each order is
  //     re-evaluated through the same idempotent evaluator the delivered
  //     transition uses — UNIQUE(order_id) means a second claim cannot exist.
  await step('support_gifts', async () => {
    report.support_gifts = await reconcileSupportGifts(env, 200);
  });

  // 10b. Memberships bought with a printer order (0235): each waiting purchase
  //      whose order is delivered is re-asked through the same idempotent,
  //      token-guarded activation the delivered transition and the settlement
  //      use, so a COD collected anywhere starts it without a page open.
  await step('order_memberships', async () => {
    report.order_memberships = await sweepOrderMemberships(env, 100);
  });

  // 11. Order tracking stages whose configured wait has elapsed. The sweep
  //     only sees orders that already carry a next_stage_at, and that column
  //     is only ever written for a stage whose successor is `automatic` — so
  //     this can never confirm an order, declare it out for delivery, or
  //     declare it delivered. Those three belong to a person or to the
  //     courier's API, which is exactly what the owner specified.
  await step('order_stages', async () => {
    report.order_stages = await sweepDueStages(env, 200, nowIso);
  });

  // 11b. Abandoned checkouts let go of the stock they were holding (owner
  //      decision 5). AFTER the stage sweep, so an order the clock is about to
  //      promote is judged at its current stage, and reported as unconfigured
  //      — not as an error — while the owner has not turned it on, exactly as
  //      delivery_sync reports an unset courier. The selection refuses
  //      anything paid, confirmed, collected, humanly moved, revealed or owned
  //      by a merchant store; see orderExpirySweep.ts for the four layers.
  await step('order_expiry', async () => {
    report.order_expiry = await sweepExpiredOrders(
      env,
      resolveOrderExpiry(await getSetting(env.DB, 'orderExpiryConfig')),
      nowIso
    );
  });

  // 11b-ii. The Gini receipt hold. IMMEDIATELY AFTER the expiry sweep and
  //      BEFORE the stock-alert sweep for the same reason 11b sits where it
  //      does: releasing a Gini order's units raises availability through
  //      `stock_reserved` without touching `stock`, so a customer waiting on
  //      that colour is told in this tick rather than the next.
  //
  //      It carries no `configured` flag. The hold is not an owner-optional
  //      policy the way order expiry is — an order that sits on stock for ever
  //      because nobody scanned a barcode is a defect, not a setting — and the
  //      per-order deadline was frozen at checkout, so a shop that disables the
  //      Gini method still has to let its outstanding orders go.
  await step('gini_holds', async () => {
    report.gini_holds = await sweepGiniHolds(env, nowIso, 100);
  });

  // Recover approved wallet payments missed by the old stage cancellation
  // before retention is allowed to inspect the order. Future refunds happen
  // in the cancellation transaction itself, without waiting for this sweep.
  await step('cancelled_order_refunds', async () => {
    report.cancelled_order_refunds = await repairCancelledOrderRefunds(env, nowIso);
  });

  // 11c. A cancelled order remains visible for support for seven full
  //      days. Afterwards only orders that never reached fulfilment are
  //      removed; serialized/delivered records remain for warranty integrity.
  await step('cancelled_order_retention', async () => {
    report.cancelled_order_retention = await sweepCancelledOrders(env.DB, nowIso);
  });

  /**
   * 11d. «خبرني لما يرجع» — answer the standing restock requests (0092).
   *
   * PLACED HERE, AFTER THE EXPIRY SWEEP, ON PURPOSE. Step 11b releases the
   * units an abandoned checkout was holding, and a release raises availability
   * through `stock_reserved` without touching `stock` at all — one of the
   * paths a ledger hook would never see. Running the alert sweep after it in
   * the SAME tick means a customer whose colour came back because somebody
   * else's basket timed out is told this run rather than next.
   *
   * The two bounds are different questions and are sized differently. 200 alert
   * rows is the write/notify budget; 60 products is the CATALOGUE budget, and
   * it is the smaller of the two because `loadAlertContexts` is seven chunked
   * reads plus the mystery-pool membership read per pass — flat in N, but the
   * rows it pulls back are not. Rows whose product misses the product budget
   * keep their old `last_checked_at` and sort to the front of the next pass, so
   * bounding costs latency and never coverage.
   */
  await step('stock_alerts', async () => {
    report.stock_alerts = await sweepStockAlerts(env, 60, 200);
  });

  // 12. Ask the local courier what happened to the shipments we handed them.
  //     Skipped entirely, and reported as unconfigured rather than as an
  //     error, when the credentials are not set — an unconfigured courier is
  //     a setting nobody has filled in, not a failure worth alerting on.
  await step('delivery_sync', async () => {
    const driver = alwaseetDriver(env, await getSetting(env.DB, 'deliveryConfig'));
    if ('configured' in driver) return;
    const r = await sweepDeliveryStatuses(env, driver, 100, nowIso);
    report.delivery_sync = {
      configured: true, scanned: r.scanned, moved: r.moved, unmapped: r.unmapped, errors: r.errors,
    };
  });

  // 12b. After the courier sync: any delivered printer order still without
  //      device units gets them, clocked from its recorded delivered_at — the
  //      orders delivered before the courier door created units, which the
  //      sync itself never revisits. Bounded; an empty pass once repaired.
  await step('delivered_units', async () => {
    report.delivered_units = await sweepDeliveredOrdersWithoutUnits(env, 50);
  });
  // 12c. Preparation serials (0178) → their delivered units, and returned
  //      devices' warranties closed — both bounded, both no-ops before 0178.
  await step('serial_activation', async () => {
    report.serial_activation = await sweepUnactivatedSerials(env, 50);
  });
  await step('serial_returns', async () => {
    report.serial_returns = await sweepReturnedSerials(env, 50);
  });

  // 13. Enforce overdue PRO BNPL balances. This is an account-credit action,
  //     never an order-state transition, and is safe under overlapping crons.
  await step('bnpl_overdue', async () => {
    report.bnpl_overdue = await sweepBnplOverdue(env.DB, nowIso, 100);
  });

  // 14. Add the clearly marked system rating once a delivered line has gone
  //     seven days without a customer review. It never enters reward logic.
  await step('automatic_reviews', async () => {
    report.automatic_reviews = await sweepAutomaticReviews(env.DB, nowIso, 200);
  });
  // 14a. The rewards programme (0220): a printer's coupons the delivery hook could not issue, and the
  //      24-hour reminder for unused reward coupons. Bounded (5 orders, 25 coupons) and idempotent.
  await step('reward_coupons', async () => {
    report.reward_coupons = await runRewardSweep(env, nowIso);
  });
  // 14a'. The monthly Levo Care draw (0244): a month that already has its row costs one read; the month's first
  //       due tick reads the Care holders once and proposes a name to the owner. Idempotent on UNIQUE(month).
  await step('care_draw', async () => {
    report.care_draw = await runCareDrawJob(env, nowIso);
  });
  // 14b. A merchant badge earned by a completed order (audit 04 #24).
  await step('merchant_badges', async () => { await refreshStaleMerchantBadges(env.DB); });
  // 14c. Custom requests: stranded acceptances healed, request/offer expiry, the «يتأكد تلقائيًا» clock (communityRequests.ts).
  await step('community_requests', async () => { report.errors.push(...(await runCommunitySweeps(env, nowIso)).errors.map((e) => `community_requests: ${e}`)); });
  // 14c''. Merchant applications rejected or withdrawn 90 days ago: sealed values blanked, review photo deleted (owner decision C7, DECISIONS row 256).
  await step('merchant_application_retention', async () => { const r = await sweepMerchantApplicationRetention(env, nowIso); if (r.photo_failures) report.errors.push(`merchant_application_retention: ${r.photo_failures} photo(s) not deleted yet (retried next run)`); if (r.failures) report.errors.push(`merchant_application_retention: ${r.failures} application(s) not blanked (retried next run)`); });
  // 14c'. Eligibility re-matches an inline pass left (a request revision, a workshop's printers/stock/prefs/delivery; W5-B).
  await step('request_rematch', async () => { const r = await drainMatchQueue(env, { limit: 25 }); report.errors.push(...r.errors.map((e) => `request_rematch: ${e}`)); });
  // 14d. Store orders: the sale credit three days after delivery (no open complaint), and orphaned checkout holds (storeOrderOps.ts).
  await step('store_orders', async () => { const r = await runStoreOrderSweeps(env, nowIso); if (r.errors) report.errors.push(`store_orders: ${r.errors} failed (released ${r.released}, frozen ${r.frozen}, holds ${r.holds_released})`); });
  // W2-F: pre-0126 options/colours JSON onto the variant model, 50 products a tick (worker/lib/catalog/legacy.ts).
  await step('catalog_legacy_variants', async () => { const r = await convertLegacyProducts(env); if (r.errors) report.errors.push(`catalog_legacy_variants: ${r.errors} failed (converted ${r.converted}, kept ${r.kept_legacy})`); });
  // 14e. Merchant notices the rows announce (released credits, coupons ending, orders left unconfirmed) and the analytics marks' pruning (merchantSweeps.ts, W2-E).
  await step('merchant_notices', async () => { const r = await runMerchantSweeps(env, nowIso); if (r.errors) report.errors.push(`merchant_notices: ${r.errors} failed`); });

  /**
   * 15. DRAIN THE OUTBOX AGAIN, LAST.
   *
   * WHY A SECOND DRAIN AND NOT A BIGGER FIRST ONE. Step 1 runs EARLY — it is
   * the first thing after the event pump, and deliberately so: rows enqueued by
   * REQUESTS since the last tick have been waiting up to fifteen minutes and go
   * out before this run does anything else. But every step after it that
   * enqueues — the wallet notifications, the stage promotions, and now the
   * stock alerts — writes rows the early drain has already walked past. Without
   * a second drain a restock matched at step 11d waits for the NEXT tick, and
   * the cron fires every fifteen minutes, so the shopper's «رجع!» takes up to half an hour to
   * arrive for a fact the shop knew in the first minute. This is the same
   * shape, and the same reason, as the event pump running first and event
   * retention second.
   *
   * AND WHY IT IS BOUNDED RATHER THAN RAISED. `processOutbox` is strict FIFO
   * over one table shared with order invoices and OTP references. A single
   * popular restock with three hundred subscribers puts three hundred alert
   * rows into that queue; raising step 1's limit to swallow them would make
   * EVERY tick pay for the worst case, and would still leave the next order's
   * invoice queued behind three hundred alert messages. A separate bounded
   * drain keeps the normal path's latency where it was and lets a large
   * fan-out spill across a few ticks — which is the right trade for a message
   * that says "it is back" and the wrong one for a receipt.
   */
  await step('outbox_final', async () => {
    report.outbox_final = await processOutbox(env, 25);
  });

  /**
   * 15b. ERASE THE ALERT ROWS WHOSE WORK IS OVER (0092).
   *
   * The owner's ruling: «الصفوف المنتهية ... اجعل الخادم يمحيها تلقائيا». An
   * alert has no deadline — it waits until the product is back, ninety days or
   * a year — but it does have an end: it fires once, and then it is finished.
   * The customer cannot clear what it leaves behind, because DELETE /:id is
   * guarded on the live states so a re-arm finds the SAME row — and «تنبيهاتي»
   * offers the bin only where the server will honour it, so there is no button
   * to press at all. `notified` and `dead` therefore pile up on that page
   * against its hard LIMIT 100; `cancelled` never appears on it (the list route
   * excludes that state) and is pruned as table hygiene. This step is the
   * server doing the clearing instead.
   *
   * ITS OWN STEP, AND AFTER THE SWEEP — both on purpose.
   *
   * Notifying is the feature; pruning is housekeeping, and the two must never
   * compete. Running as a separate `step()` means a prune that throws is
   * caught, named `stock_alert_prune:` and left in `report.errors` while step
   * 11d has ALREADY notified this tick's customers — a throw here cannot reach
   * the sweep, because the sweep is behind it and separately contained. Folded
   * into 11d it would have shared that step's fate in both directions.
   *
   * Placed late, beside `media_cleanup`, for the same reason that one is last:
   * if a tick is going to run out of CPU budget, losing a day of row cleanup
   * costs nothing anybody can see, and losing a customer's «رجع!» does not
   * compare. A partial prune resumes on the next tick with no cursor to keep.
   */
  await step('stock_alert_prune', async () => {
    report.stock_alert_prune = await pruneFinishedStockAlerts(
      env.DB,
      nowIso,
      FINISHED_RETENTION_DAYS,
      PRUNE_RUN_LIMIT
    );
  });

  // 15b. The assistant's unclaimed attachments join the queue the drain below empties.
  await step('assist_retention', async () => {
    report.assist_retention = await queueUnattachedAssistMedia(env.DB);
  });

  /**
   * 16. DRAIN THE MEDIA CLEANUP QUEUE, LAST, AND DELIBERATELY SO.
   *
   * It is the only step that talks to R2, it is bounded
   * (`MEDIA_CLEANUP_RUN_LIMIT`), and nothing else in this run depends on its
   * result — so if the Worker's CPU budget is going to run out on a tick, this
   * is the right step to lose. Losing it costs a fifteen-minute delay on
   * reclaiming disk; losing a customer's «رجع!» message does not compare.
   */
  await step('media_cleanup', async () => {
    const outcome = await runGuardedMediaCleanup(env);
    report.media_cleanup = {
      attempted: outcome.attempted,
      deleted: outcome.deleted.length,
      still_referenced: outcome.still_referenced.length,
      dead_lettered: outcome.dead_lettered.length,
      retrying: outcome.retrying.length,
      refusals: outcome.refusals,
    };
  });

  /**
   * THE WATCHDOG, LAST AND ON PURPOSE.
   *
   * Last because it must not consume budget a customer's notification needs,
   * and because it depends on nothing above it. Its own step, because a
   * watchdog that can take the outbox down with it has made the reliability
   * worse than the fault it watches for.
   *
   * It reads `d1_migrations` and `admin_settings` — D1's own table and one that
   * has existed since migration 0001 — so it still works in precisely the
   * condition it reports, a database behind the code. See
   * worker/lib/schemaDriftAlarm.ts.
   */
  await step('schema_drift', async () => {
    report.schema_drift = await checkSchemaDrift(env);
  });

  /*
   * THE BOOKS' OWN CHECKS, after the watchdog and for the same reason: last, so they never spend a customer's budget,
   * and in their own step, so a check that throws takes nothing else with it. Once a Baghdad day; every other tick is
   * one read of their state.
   */
  await step('finance_checks', async () => {
    report.finance_checks = await dailyFinanceChecks(env);
  });

  /*
   * THE CLOSED MONTHS' SWEEP (F5, DECISIONS row 402): with the owner's freeze switch on, what moved in a stored month's
   * sales is written as dated lines — the sales with a new refund or cancel first, then the day's pass over every stored
   * sale from its cursor, 200 sales and 100 lines a tick — on a view that refuses past 150 statements (a sweep it cuts off
   * writes nothing; the next tick does it). Switch off: one read. Storing closed months is NOT here: it runs last in the
   * tick, only when what the tick left covers a month (worker/index.ts, quarterHourBudget.ts).
   */
  await step('close_snapshots', async () => {
    report.close_snapshots = await closedBooksTick(env.DB);
  });

  /*
   * THE OWNER'S SECURITY WATCH (DECISIONS row 384), last and alone for the same reasons: it reads what the site already
   * wrote (audit_log, security_events, rate_limits) and rings the owner's bell; about eight statements a tick, never throws.
   */
  await step('security_watch', async () => {
    report.security_watch = await securityWatch(env);
  });

  return report;
}
