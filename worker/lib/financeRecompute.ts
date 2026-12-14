/**
 * THE NIGHTLY RECOMPUTE OF EVERY ORDER'S FIGURES (money-fix stage F4 «a nightly check of every figure», invariant INV-9;
 * DECISIONS row 401; migration 0268).
 *
 * WHEN. A run starts on the 00:00 UTC run of the six-hour cron (03:00 Baghdad; `startNightlyRecompute`) and goes on,
 * from its cursor, on the quarter-hour ticks (`continueNightlyRecompute`) until every Levonis order that has a delivery
 * has been recomputed. A run still open at the next midnight is continued, not restarted. Each tick spends only its share
 * of D1's 1,000 statements (quarterHourBudget.ts: the last step of the quarter-hour tick and the step after the exchange
 * rates on the six-hour one), through a view that refuses any statement past it before it is sent (d1Count.ts
 * `scopedCountingD1`). An order cut off by the limit is not counted and is redone whole on the next tick; one that cannot
 * fit even a whole share is written down as unchecked ('too_big') so the run always moves.
 *
 * WHAT, AND AGAINST WHAT. Read-only. Per order:
 *   - WAGES: the wage planner (`planStaffWages`, the read-only planner the timeline writer and the owner's wage audit use,
 *     on the same rule versions `reconcileEffectiveWages` manages) against each wage row's effective amount — what the
 *     people screens, the payouts and the journal carry. A planned wage with no row is `wage:new:…`. A row waiting for its
 *     cost, or one an open withdrawal holds on an order that lost its delivery, is not compared (the writer leaves both
 *     alone by design). Wages of the legacy writer (no start date, no revised rule) are not compared: they are a different
 *     writer's (G27, money-fix F19).
 *   - INVESTOR SPLIT: `investorOrderSplit` recomputed from the raw rows (the order sheet's live answer) against the stored
 *     `investor_allocation_results` (what /summary, /orders, the exports and the investor's balance read): profit, capital
 *     and the raw loss, per agreement and allocation. Only when the stored projection says it is current (not pending, its
 *     source fingerprint today's): a stale one is already queued for the minute recovery and the screens show it pending.
 *   - OWNER NET: the stored path (the order's profit basis less the stored investor profit and loss, as /summary and
 *     /orders show it) against the recomputed one (`owner_profit_iqd`, as the order sheet shows it). The month's promotion
 *     is taken from both alike and is left out.
 * So this is not a second implementation of the money rules — it is the SAME pure calculation run again from today's raw
 * rows and set against what was stored or served when the order last moved: it finds a stored figure that drifted from
 * its rows (a hand edit, a write that raced, an input no fingerprint watches), and the places where two served paths
 * disagree. Every difference is a row of finance_recompute_diffs; the books check `nightly_recompute_mismatch` reads the
 * last finished run.
 *
 * KNOWN CAUSES (`known_stage`): a difference a later money-fix stage removes is tagged with that stage and is not raised:
 *   - F10 (G70): /summary and /orders take the stored RAW investor loss, the sheet the loss capped at funded capital —
 *     an owner-net difference that is exactly that gap.
 *   - F19 (G39): a replay matches the wage rule against today's catalog tree — one wage row of a line going to 0 while a
 *     new row of the same person and line appears.
 */
import { D1BudgetExceeded, scopedCountingD1 } from './d1Count';
import { getOrderProfitBase } from './orderProfit';
import { investorOrderSplit, investorFinanceInstalled } from './investorFinance';
import { planStaffWages } from './financeWageCalculation';
import { wageVersions, type WageVersion } from './financeWageTimeline';
import type { EmploymentStaff } from './financeEmployment';
import { settledThroughSql, settlementInstalled } from './staffSettledSql';

/** The two statements every tick keeps for its own write: the differences found and the run's cursor. */
export const RECOMPUTE_WRITE_RESERVE = 2;
/** Order ids read a page at a time from the cursor. */
export const RECOMPUTE_ORDER_PAGE = 25;
/** Runs kept with their differences: two weeks of nights. */
export const RECOMPUTE_KEEP_RUNS = 14;
/** The differences the screen lists of the last finished run. */
export const RECOMPUTE_LIST_LIMIT = 50;

export interface RecomputeDiff {
  order_id: string;
  /** owner_net, wage:<cost>, wage:new:<staff>:<rule>:<line|order>, investor_profit|capital|loss:<agreement>:<allocation>, unchecked:<why> */
  figure: string;
  shown_iqd: number | null;
  recomputed_iqd: number | null;
  known_stage: string | null;
}
export interface RecomputeRun {
  id: string; started_at: string; finished_at: string | null; cursor: string;
  orders_checked: number; differences: number; orders_unchecked: number;
}
export interface RecomputeTickReport {
  run_id: string | null;
  /** Orders finished on this tick (an unchecked one included). */
  orders: number;
  /** The run reached its last order on this tick. */
  done: boolean;
  diffs: number;
  /** Statements this step sent (its read of the open run, the recompute, its write). */
  statements: number;
}

const UNCHECKED = 'unchecked';
const unchecked = (orderId: string, why: 'wage' | 'investor' | 'error' | 'too_big'): RecomputeDiff =>
  ({ order_id: orderId, figure: `${UNCHECKED}:${why}`, shown_iqd: null, recomputed_iqd: null, known_stage: null });
const num = (v: unknown) => Number(v ?? 0);

type Staff = EmploymentStaff & { settled_through: string | null };
export interface WageContext { versions: WageVersion[]; employees: Staff[] }

/** The rule versions and people the timeline writer manages, exactly as `reconcileEffectiveWages` picks them. */
export async function wageContext(db: D1Database): Promise<WageContext> {
  const all = await wageVersions(db);
  if (!all.length) return { versions: [], employees: [] };
  const employees = (await db.prepare(`SELECT s.*,${settledThroughSql('s.id', await settlementInstalled(db))} AS settled_through FROM finance_staff s`)
    .all<Staff>()).results ?? [];
  const dated = new Set(employees.filter((s) => s.start_work_date).map((s) => s.id));
  const revised = new Set(all.filter((v) => v.revision > 1 && !v.id.startsWith('wage:baseline:')).map((v) => v.rule_id));
  const versions = all.filter((v) => dated.has(v.staff_id) || revised.has(v.rule_id));
  return { versions, employees: employees.filter((s) => versions.some((v) => v.staff_id === s.id)) };
}

interface WageFound extends RecomputeDiff { staff: string; line: string | null }

/** G39 (F19): on one person's line, a stored wage going to 0 while a new one appears is a rule re-matched to today's tree. */
function tagRuleMoves(found: WageFound[]): RecomputeDiff[] {
  for (const gone of found) {
    if (gone.figure.startsWith('wage:new:') || gone.recomputed_iqd !== 0) continue;
    const added = found.find((d) => d.figure.startsWith('wage:new:') && d.staff === gone.staff && d.line === gone.line);
    if (added) gone.known_stage = added.known_stage = 'F19';
  }
  return found.map(({ staff: _staff, line: _line, ...d }) => d);
}

/** One order's figures recomputed read-only and set against what is stored and served. Only the differences come back. */
export async function recomputeOrder(db: D1Database, orderId: string, ctx: WageContext): Promise<RecomputeDiff[]> {
  const out: RecomputeDiff[] = [];
  const base = await getOrderProfitBase(db, orderId);
  const delivered = base.order.status === 'delivered';

  if (ctx.versions.length) {
    try {
      const found: WageFound[] = [];
      for (const staff of ctx.employees) {
        const targets = await planStaffWages(db, staff, base, ctx.versions.filter((v) => v.staff_id === staff.id));
        for (const t of targets) {
          // The planner cannot decide yet (a refund or a cost unresolved): the order is pending on every screen, not different.
          if (t.amount === null) continue;
          const cost = t.cost;
          // A row still waiting for its cost is materialised by the minute recovery; one held by an open withdrawal on an
          // order that lost its delivery is left as it is until the withdrawal closes (reconcileEffectiveWages).
          if (cost && (cost.state === 'pending_cost' || cost.effective_iqd === null)) continue;
          if (!delivered && cost && cost.held_iqd > 0 && t.amount < cost.paid_iqd + cost.held_iqd) continue;
          const shown = cost ? num(cost.effective_iqd) : 0;
          if (shown === t.amount) continue;
          found.push({ order_id: orderId, figure: cost ? `wage:${cost.id}` : `wage:new:${staff.id}:${t.rule.id}:${t.line_id ?? 'order'}`,
            shown_iqd: shown, recomputed_iqd: t.amount, known_stage: null, staff: staff.id, line: cost ? cost.order_item_id : t.line_id });
        }
      }
      out.push(...tagRuleMoves(found));
    } catch (error) {
      if (error instanceof D1BudgetExceeded) throw error;
      out.push(unchecked(orderId, 'wage'));
    }
  }

  // Only a delivered order carries a live investor split; a funded line is a stock allocation of an investor's batch.
  const funded = base.lines.some((l) => l.allocations.some((a) => !!(a as { incoming_id?: string | null }).incoming_id));
  if (delivered && funded && await investorFinanceInstalled(db)) {
    try {
      const split = await investorOrderSplit(db, orderId, base);
      const stored = (await db.prepare(`SELECT r.allocation_id,r.contract_id,r.profit_iqd,r.capital_iqd,r.loss_iqd,r.pending,r.snapshot
          FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id WHERE a.order_id=?`)
        .bind(orderId).all<{ allocation_id: string; contract_id: string; profit_iqd: number; capital_iqd: number; loss_iqd: number; pending: number; snapshot: string }>()).results ?? [];
      const fingerprint = (snapshot: string) => { try { return (JSON.parse(snapshot) as { source_fingerprint?: string }).source_fingerprint; } catch { return undefined; } };
      const key = (allocation: string, contract: string) => `${allocation}|${contract}`;
      const byKey = new Map(stored.map((r) => [key(r.allocation_id, r.contract_id), r]));
      const current = !split.pending && 'source_fingerprint' in split
        && stored.every((r) => !num(r.pending) && fingerprint(r.snapshot) === split.source_fingerprint)
        && split.allocations.every((a) => byKey.has(key(a.allocation_id, a.contract_id)));
      if (current) {
        const seen = new Set<string>();
        const figure = (field: 'profit' | 'capital' | 'loss', contract: string, allocation: string, shown: number, recomputed: number) => {
          if (shown !== recomputed) out.push({ order_id: orderId, figure: `investor_${field}:${contract}:${allocation}`, shown_iqd: shown, recomputed_iqd: recomputed, known_stage: null });
        };
        for (const a of split.allocations) {
          const s = byKey.get(key(a.allocation_id, a.contract_id))!;
          seen.add(key(a.allocation_id, a.contract_id));
          figure('profit', a.contract_id, a.allocation_id, num(s.profit_iqd), a.profit_iqd);
          figure('capital', a.contract_id, a.allocation_id, num(s.capital_iqd), a.capital_iqd);
          figure('loss', a.contract_id, a.allocation_id, num(s.loss_iqd), a.raw_loss_iqd);
        }
        for (const s of stored) {
          if (seen.has(key(s.allocation_id, s.contract_id))) continue;
          figure('profit', s.contract_id, s.allocation_id, num(s.profit_iqd), 0);
          figure('capital', s.contract_id, s.allocation_id, num(s.capital_iqd), 0);
          figure('loss', s.contract_id, s.allocation_id, num(s.loss_iqd), 0);
        }
        const basis = base.totals.profit_basis_iqd;
        if (basis !== null && split.owner_profit_iqd !== null && split.owner_profit_iqd !== undefined) {
          const storedProfit = stored.reduce((n, r) => n + num(r.profit_iqd), 0), storedLoss = stored.reduce((n, r) => n + num(r.loss_iqd), 0);
          const shown = basis - storedProfit + storedLoss;
          if (shown !== split.owner_profit_iqd) {
            const capped = split.allocations.reduce((n, a) => n + a.loss_iqd, 0);
            out.push({ order_id: orderId, figure: 'owner_net', shown_iqd: shown, recomputed_iqd: split.owner_profit_iqd,
              known_stage: basis - storedProfit + capped === split.owner_profit_iqd ? 'F10' : null });
          }
        }
      }
    } catch (error) {
      if (error instanceof D1BudgetExceeded) throw error;
      out.push(unchecked(orderId, 'investor'));
    }
  }
  return out;
}

const OPEN_RUN_SQL = 'SELECT * FROM finance_recompute_runs WHERE finished_at IS NULL ORDER BY started_at DESC,id DESC LIMIT 1';

/**
 * The six-hour tick at 00:00 UTC: open tonight's run, unless one is still open (it is continued instead). The oldest runs
 * past RECOMPUTE_KEEP_RUNS go with their differences. At most four statements; nothing before migration 0268.
 */
export async function startNightlyRecompute(db: D1Database, now = new Date()): Promise<'started' | 'running' | 'absent'> {
  let open: RecomputeRun | null;
  try { open = await db.prepare(OPEN_RUN_SQL).first<RecomputeRun>(); } catch { return 'absent'; }
  if (open) return 'running';
  const keep = RECOMPUTE_KEEP_RUNS - 1;
  await db.batch([
    db.prepare('DELETE FROM finance_recompute_diffs WHERE run_id IN (SELECT id FROM finance_recompute_runs ORDER BY started_at DESC,id DESC LIMIT -1 OFFSET ?)').bind(keep),
    db.prepare('DELETE FROM finance_recompute_runs WHERE id IN (SELECT id FROM finance_recompute_runs ORDER BY started_at DESC,id DESC LIMIT -1 OFFSET ?)').bind(keep),
    db.prepare("INSERT OR IGNORE INTO finance_recompute_runs(id,started_at,cursor) VALUES (?,?,'')").bind(`rcp:${now.toISOString().slice(0, 10)}`, now.toISOString()),
  ]);
  return 'started';
}
/** Statements `startNightlyRecompute` may send. */
export const RECOMPUTE_START_STATEMENTS = 4;

/**
 * One tick's part of the open run, within `budget` statements in all (its read of the run and its write included). The
 * orders it finishes and their differences are written in one batch with the cursor; an order cut off by the budget is
 * not, and is redone on the next tick. `fullShare`: the tick gave the step all it ever gets — an order that does not fit
 * then is written down as unchecked instead of waiting for ever. Never throws.
 */
export async function continueNightlyRecompute(env: { DB: D1Database }, opts: { budget: number; fullShare?: boolean; now?: Date }): Promise<RecomputeTickReport> {
  const report: RecomputeTickReport = { run_id: null, orders: 0, done: false, diffs: 0, statements: 0 };
  if (opts.budget < 1 + RECOMPUTE_WRITE_RESERVE + 1) return report;
  const db = env.DB;
  let run: RecomputeRun | null;
  report.statements++;
  try { run = await db.prepare(OPEN_RUN_SQL).first<RecomputeRun>(); } catch { return report; }
  if (!run) return report;
  report.run_id = run.id;
  const scoped = scopedCountingD1(db, { limit: opts.budget - 1 - RECOMPUTE_WRITE_RESERVE });
  const view = scoped.db;
  const diffs: RecomputeDiff[] = [];
  let cursor = run.cursor;
  try {
    const ctx = await wageContext(view);
    pages: for (;;) {
      const page = ((await view.prepare(`SELECT id FROM orders WHERE id>? AND seller_type='levonis' AND COALESCE(delivered_at,'')<>'' ORDER BY id LIMIT ?`)
        .bind(cursor, RECOMPUTE_ORDER_PAGE).all<{ id: string }>()).results ?? []).map((r) => r.id);
      if (!page.length) { report.done = true; break; }
      for (const id of page) {
        const refused = scoped.refused;
        let found: RecomputeDiff[] | null = null;
        try {
          found = await recomputeOrder(view, id, ctx);
          // A refusal some reader swallowed leaves the order's answer incomplete: it is redone, as one that threw.
          if (scoped.refused > refused) found = null;
        } catch (error) {
          if (!(error instanceof D1BudgetExceeded) && scoped.refused === refused) found = [unchecked(id, 'error')];
        }
        if (found === null) {
          // Out of statements: the order waits for the next tick — unless it had all a tick ever gives and still did not fit.
          if (report.orders === 0 && opts.fullShare) { diffs.push(unchecked(id, 'too_big')); cursor = id; report.orders++; }
          break pages;
        }
        diffs.push(...found);
        cursor = id;
        report.orders++;
      }
    }
  } catch (error) {
    // The budget ran out between orders (the context or a page read): what was finished is still written.
    if (!(error instanceof D1BudgetExceeded)) console.error('nightly recompute:', error instanceof Error ? error.name : 'unknown');
  }
  report.statements += scoped.executed;
  if (!report.orders && !report.done) return report;
  const statements: D1PreparedStatement[] = [];
  // Fenced on the cursor this tick read, as the run's update below is: two continuations of one run from the same cursor
  // (the six-hour and the quarter-hour tick at 00:00 UTC) — the second to write finds the cursor moved and writes nothing,
  // neither its differences nor its cursor. One batch, so the fence and the writes see the same row.
  if (diffs.length) statements.push(db.prepare(`INSERT INTO finance_recompute_diffs(run_id,order_id,figure,shown_iqd,recomputed_iqd,known_stage)
      SELECT ?1,json_extract(value,'$.order_id'),json_extract(value,'$.figure'),json_extract(value,'$.shown_iqd'),json_extract(value,'$.recomputed_iqd'),json_extract(value,'$.known_stage')
      FROM json_each(?2) WHERE EXISTS (SELECT 1 FROM finance_recompute_runs WHERE id=?1 AND cursor=?3 AND finished_at IS NULL)
      ON CONFLICT(run_id,order_id,figure) DO UPDATE SET shown_iqd=excluded.shown_iqd,recomputed_iqd=excluded.recomputed_iqd,known_stage=excluded.known_stage`)
    .bind(run.id, JSON.stringify(diffs), run.cursor));
  statements.push(db.prepare(`UPDATE finance_recompute_runs SET cursor=?2,orders_checked=orders_checked+?3,
      differences=(SELECT COUNT(*) FROM finance_recompute_diffs WHERE run_id=?1 AND figure NOT LIKE 'unchecked%'),
      orders_unchecked=(SELECT COUNT(DISTINCT order_id) FROM finance_recompute_diffs WHERE run_id=?1 AND figure LIKE 'unchecked%'),
      finished_at=CASE WHEN ?4=1 THEN ?5 ELSE finished_at END
    WHERE id=?1 AND cursor=?6 AND finished_at IS NULL`)
    .bind(run.id, cursor, report.orders, report.done ? 1 : 0, (opts.now ?? new Date()).toISOString(), run.cursor));
  try {
    const results = await db.batch(statements);
    report.statements += statements.length;
    if (Number(results[results.length - 1]?.meta?.changes ?? 0) === 0) {
      // Another continuation moved the cursor first: nothing of this tick was written; it counts nothing.
      report.orders = 0;
      report.done = false;
      return report;
    }
    report.diffs = diffs.filter((d) => !d.figure.startsWith(UNCHECKED)).length;
  } catch (error) {
    report.statements += statements.length;
    console.error('nightly recompute write:', error instanceof Error ? error.name : 'unknown');
  }
  return report;
}

export interface RecomputeSummary {
  /** The newest run, finished or still going. */
  latest: RecomputeRun | null;
  /** The newest finished run: the one the books check reads. */
  finished: RecomputeRun | null;
  /** Its differences, the ones to look at first, then the known ones; at most RECOMPUTE_LIST_LIMIT. */
  diffs: RecomputeDiff[];
  /** Its known differences per stage that fixes them. */
  known: Array<{ stage: string; count: number }>;
}

/** What the accounting page shows of the nightly recompute. Null before migration 0268. Three reads, one batch. */
export async function readRecomputeSummary(db: D1Database): Promise<RecomputeSummary | null> {
  const lastFinished = "(SELECT id FROM finance_recompute_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC,id DESC LIMIT 1)";
  try {
    const [latest, finished, diffs, known] = await db.batch([
      db.prepare('SELECT * FROM finance_recompute_runs ORDER BY started_at DESC,id DESC LIMIT 1'),
      db.prepare(`SELECT * FROM finance_recompute_runs WHERE id=${lastFinished}`),
      db.prepare(`SELECT order_id,figure,shown_iqd,recomputed_iqd,known_stage FROM finance_recompute_diffs WHERE run_id=${lastFinished}
        ORDER BY known_stage IS NOT NULL,figure LIKE 'unchecked%',order_id,figure LIMIT ?`).bind(RECOMPUTE_LIST_LIMIT),
      db.prepare(`SELECT known_stage AS stage,COUNT(*) AS count FROM finance_recompute_diffs WHERE run_id=${lastFinished} AND known_stage IS NOT NULL GROUP BY known_stage ORDER BY known_stage`),
    ]);
    return {
      latest: (latest.results?.[0] as RecomputeRun | undefined) ?? null,
      finished: (finished.results?.[0] as RecomputeRun | undefined) ?? null,
      diffs: (diffs.results ?? []) as RecomputeDiff[],
      known: ((known.results ?? []) as Array<{ stage: string; count: number }>).map((k) => ({ stage: k.stage, count: num(k.count) })),
    };
  } catch {
    return null;
  }
}
