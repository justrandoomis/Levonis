/**
 * «عمولات الموظفين» — SERVICE FUNDS, STAGE 2: employee commissions on the services they perform (owner spec V1.0,
 * 2026-12-01, §5–§9, §11; DECISIONS row 373; migration 0248; design docs/architecture/service-funds.md §5).
 *
 * A task (order_service_tasks, 0234) is done by one or many employees (service_task_assignments). Its fund's rule —
 * the version frozen on the line's allocation (0246), so a later rule change never moves a confirmed order — gives the
 * employees' POOL, and the assignments split it:
 *
 *   base   = what the allocation COLLECTED (stage 1: COD collected, Gini remitted; refunds already out), or, while the
 *            order is not paid yet, what it earmarked (an estimate); 0 for an ended order
 *   kept   = base − the fund's direct expenses of the line when the rule is on NET or charges expenses to the pool
 *            (gross with expenses from Levonis's share: the employee's part is never cut by them — inspection, §6)
 *   pool   = min(kept, fixed × qty) + ⌊(kept − fixed part) × employee % / 100⌋                    never negative
 *   shares = fixed amounts first (scaled down to the pool if they exceed it), then whole percents of the rest
 *
 * Statuses (exactly the spec's): estimated → pending_completion → pending_payment → pending_approval → payable →
 * partially_paid → paid, or reversed. A commission ACCRUES only when payable — task completed, its completion approved
 * by the owner (stage 5: the operations manager), and the order's money collected: one finance_order_costs row
 * (group_key 'service_commission', state approved, its operating expense, Dr 5100 / Cr 2100 under order-cost:<id>),
 * so the staff payment, withdrawal, wallet and statement machinery pays and shows it. A later refund, cancel, return or
 * failed task lowers it with a finance_cost_adjustments row and the reverse journal (never a delete); what was already
 * paid stays as the employee's debt, as for any wage. Nothing is ever paid automatically.
 *
 * Packaging (50/50 of NET) needs its materials' cost (stage 3): until then its commission waits at pending_completion
 * with the estimate «50% of collected minus recorded direct costs», never negative; a loss stays on the fund.
 *
 * The commission is the SHOP's cost: services profit is the shop's (DECISIONS row 364 R1, which the spec keeps for the
 * participants), so participant / investor profit and their fingerprints leave these rows out
 * (participantProfit.ts, financeParticipants.ts, investorFinance.ts read `group_key<>'service_commission'`).
 */
import { systemSourceSql } from './systemExpenses';
import { allocateExact, baghdadDay, fence, journalPlan, periodOpen } from './operations';
import { newId } from './crypto';
import { auditStatements } from './audit';
import { badRequest, conflict } from './http';
import { paidState, serviceFundsInstalled } from './serviceFunds';
import { commitParticipantStatements, effectiveStaffCostSql, heldSourceSql, staffPaidSql, staffPaymentBudget, staffReconciliationBlockedSql } from './financeParticipants';
import { settlementInstalled } from './staffSettledSql';

type Row = Record<string, unknown>;
const num = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.trunc(x) : 0;
};

export const COMMISSION_STATUSES = ['estimated', 'pending_completion', 'pending_payment', 'pending_approval', 'payable', 'partially_paid', 'paid', 'reversed'] as const;
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];
/** The statuses still waiting on something before money is owed. */
export const PENDING_STATUSES: readonly CommissionStatus[] = ['estimated', 'pending_completion', 'pending_payment', 'pending_approval'];
/** The finance_order_costs group a commission accrues under; participants' profit leaves it out. */
export const COMMISSION_GROUP = 'service_commission';
export const COMMISSION_CATEGORY = 'exp_service_commissions';
export const COMMISSION_KINDS = ['packaging', 'inspection', 'academy'] as const;
export type CommissionKind = (typeof COMMISSION_KINDS)[number];
/** Stage 3 finalises packaging materials' cost; until then a packaging commission waits at pending_completion. */
export const PACKAGING_COSTS_FINAL = false;
export const PAYOUT_METHODS = ['cash', 'bank', 'wallet', 'zaincash', 'other'] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];
const ENDED = new Set(['cancelled', 'returned', 'refunded']);

/** The task's name on the employee's wage row and statement (Arabic, as the wage rows are). */
export const COMMISSION_TITLE: Record<CommissionKind, string> = {
  packaging: 'عمولة التغليف الإضافي',
  inspection: 'عمولة فحص الطابعة قبل الشحن',
  academy: 'عمولة دورة ليفو أكاديمي',
};

/** Per database binding (as serviceFundsInstalled): 0246 and 0248 both present. */
let installedOn = new WeakSet<object>();
export async function commissionsInstalled(db: D1Database): Promise<boolean> {
  if (installedOn.has(db)) return true;
  if (!(await serviceFundsInstalled(db))) return false;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('service_commissions','service_task_assignments','service_task_reviews','service_inspection_reports','service_inspection_files')").first<{ n: number }>();
  const yes = num(row?.n) === 5;
  if (yes) installedOn.add(db);
  return yes;
}
export function resetCommissionsInstalledCache() { installedOn = new WeakSet<object>(); }

// ═══════════════════════════════════════════════════════════════ the arithmetic, pure

export interface PoolRule { employee_pct: number; employee_fixed_iqd: number | null; basis: string; expenses_from: string }
/** The employees' pool of one allocation: never negative, never above what was kept. */
export function commissionPool(rule: PoolRule, qty: number, base: number, expenses: number): { kept: number; pool: number } {
  const chargesExpenses = rule.basis === 'net' || rule.expenses_from === 'pool';
  const kept = Math.max(0, chargesExpenses ? base - Math.max(0, expenses) : base);
  const fixed = rule.employee_fixed_iqd ? Math.min(kept, rule.employee_fixed_iqd * Math.max(1, qty)) : 0;
  const pct = Math.max(0, Math.min(100, num(rule.employee_pct)));
  return { kept, pool: fixed + Math.floor(((kept - fixed) * pct) / 100) };
}

export interface ShareInput { staff_id: string; share_kind: 'pct' | 'fixed' | string; share_value: number }
/** Split a pool between the assignees: fixed amounts first (scaled to the pool), then whole percents of the rest. */
export function splitPool(pool: number, shares: ShareInput[]): Map<string, number> {
  const out = new Map<string, number>(shares.map((s) => [s.staff_id, 0]));
  if (pool <= 0 || !shares.length) return out;
  const fixed = shares.filter((s) => s.share_kind === 'fixed' && s.share_value > 0);
  const fixedSum = fixed.reduce((t, s) => t + s.share_value, 0);
  const fixedPaid = fixedSum <= pool ? fixed.map((s) => s.share_value) : allocateExact(pool, fixed.map((s) => s.share_value));
  fixed.forEach((s, i) => out.set(s.staff_id, fixedPaid[i] ?? 0));
  const rest = pool - fixedPaid.reduce((t, v) => t + v, 0);
  const pct = shares.filter((s) => s.share_kind === 'pct' && s.share_value > 0);
  const pctSum = pct.reduce((t, s) => t + s.share_value, 0);
  if (rest > 0 && pctSum > 0) {
    // The whole pool shared: exact to the dinar. Less than 100%: each its whole percent, the remainder stays the shop's.
    const parts = pctSum === 100 ? allocateExact(rest, pct.map((s) => s.share_value)) : pct.map((s) => Math.floor((rest * Math.min(100, s.share_value)) / 100));
    pct.forEach((s, i) => out.set(s.staff_id, parts[i] ?? 0));
  }
  return out;
}

export interface StatusInput {
  kind: string; task_status: string; work_status: string; order_status: string; paid: boolean; approved: boolean; rejected: boolean;
  assigned: boolean; base: number; accrued: { effective: number; paid: number } | null;
}
/** Why a commission is (or has to be) reversed; null while it still stands. */
export function reversalReason(i: StatusInput): string | null {
  if (!i.assigned) return 'unassigned';
  if (ENDED.has(i.order_status)) return `order ${i.order_status}`;
  if (i.task_status === 'cancelled') return 'task cancelled';
  if (i.work_status === 'overridden') return 'inspection failed — released by override';
  if (i.rejected && !i.approved) return 'completion rejected';
  if (i.paid && i.base <= 0 && i.task_status === 'done') return 'nothing collected for the service';
  return null;
}
/** The spec's status of one commission, from its facts (the accrual's own money once accrued). */
export function commissionStatus(i: StatusInput): CommissionStatus {
  if (reversalReason(i)) return 'reversed';
  if (i.accrued) {
    if (i.accrued.effective <= 0) return 'reversed';
    if (i.accrued.paid >= i.accrued.effective) return 'paid';
    return i.accrued.paid > 0 ? 'partially_paid' : 'payable';
  }
  if (i.task_status !== 'done') return i.paid ? 'pending_completion' : 'estimated';
  if (i.kind === 'packaging' && !PACKAGING_COSTS_FINAL) return 'pending_completion';
  if (!i.paid) return 'pending_payment';
  if (!i.approved) return 'pending_approval';
  return 'payable';
}

// ═══════════════════════════════════════════════════════════════ the sync

interface TaskRow { id: string; order_item_id: string; kind: string; status: string; work_status: string; qty: number; done_by: string | null }
interface AllocRow { id: string; order_item_id: string; service_key: string; fund_id: string; rule_version_id: string; qty: number; allocated_iqd: number;
  employee_pct: number; employee_fixed_iqd: number | null; basis: string; expenses_from: string; approval_required: number; version: number; collected: number; expenses: number }
interface CommissionRow { id: string; task_id: string; staff_id: string; share_kind: string; share_value: number; base_iqd: number; pool_iqd: number; amount_iqd: number;
  status: string; reason: string; cost_id: string | null; effective: number | null; paid: number; held: number; adjustments: number; allocation_id: string | null }

export interface CommissionSyncResult { order_id: string; commissions: number; changed: number; accrued: number; adjusted: number; assigned: number; skipped?: string }

/**
 * Bring one order's commissions up to date: auto-assign a completed task nobody was assigned to its completer (when he
 * is an employee — the backfill since 2026-11-22 lands here too), recompute every assignee's pool share and status,
 * accrue what became payable, adjust what a refund / cancel / failed task lowered. Idempotent: a second run with nothing
 * changed writes nothing; two at once meet the unique cost id / journal key / adjustment key and the loser writes none.
 */
export async function syncOrderCommissions(db: D1Database, orderId: string, opts: { actor?: string | null; day?: string } = {}): Promise<CommissionSyncResult> {
  const result: CommissionSyncResult = { order_id: orderId, commissions: 0, changed: 0, accrued: 0, adjusted: 0, assigned: 0 };
  if (!(await commissionsInstalled(db))) return { ...result, skipped: 'not_installed' };
  const src = await systemSourceSql(db);
  const order = await db.prepare('SELECT id,status,due_on_delivery_iqd,gini_paid_iqd,delivered_at FROM orders WHERE id=?').bind(orderId).first<Row>();
  if (!order) return { ...result, skipped: 'no_order' };
  const tasks = (await db.prepare(`SELECT id,order_item_id,kind,status,work_status,qty,done_by FROM order_service_tasks WHERE order_id=? AND kind IN ('packaging','inspection','academy')`)
    .bind(orderId).all<TaskRow>()).results ?? [];
  if (!tasks.length) return { ...result, skipped: 'no_tasks' };
  const allocs = (await db.prepare(`SELECT a.id,a.order_item_id,a.service_key,a.fund_id,a.rule_version_id,a.qty,a.allocated_iqd,
      r.employee_pct,r.employee_fixed_iqd,r.basis,r.expenses_from,r.approval_required,r.version,
      COALESCE((SELECT SUM(x.amount_iqd) FROM service_fund_transactions x WHERE x.allocation_id=a.id AND x.kind IN ('collection','refund','reversal')),0) collected,
      COALESCE((SELECT -SUM(x.amount_iqd) FROM service_fund_transactions x WHERE x.allocation_id=a.id AND x.kind='expense'),0) expenses
    FROM order_service_allocations a JOIN service_fund_rule_versions r ON r.id=a.rule_version_id WHERE a.order_id=?`).bind(orderId).all<AllocRow>()).results ?? [];
  const allocOf = (t: TaskRow) => allocs.find((a) => a.order_item_id === t.order_item_id && a.service_key === t.kind) ?? null;
  // Only a task whose service was bought (an allocation) carries a commission; a standard packing instruction does not.
  const paying = tasks.filter((t) => allocOf(t));
  if (!paying.length) return { ...result, skipped: 'no_paid_service' };
  const now = new Date().toISOString(), day = opts.day ?? baghdadDay(), actor = opts.actor ?? null;
  // A completed task nobody was assigned to: its completer, when he is an employee (the backfill of 2026-11-22 onwards).
  let assignments = (await db.prepare('SELECT task_id,staff_id,share_kind,share_value FROM service_task_assignments WHERE order_id=?').bind(orderId).all<ShareInput & { task_id: string }>()).results ?? [];
  const orphan = paying.filter((t) => t.status === 'done' && t.done_by && !assignments.some((a) => a.task_id === t.id));
  if (orphan.length) {
    const staff = (await db.prepare(`SELECT id,user_id FROM finance_staff WHERE user_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(orphan.map((t) => t.done_by))).all<{ id: string; user_id: string }>()).results ?? [];
    const inserts: D1PreparedStatement[] = [];
    for (const t of orphan) {
      const s = staff.find((x) => x.user_id === t.done_by);
      if (!s) continue;
      inserts.push(db.prepare(`INSERT OR IGNORE INTO service_task_assignments(task_id,order_id,staff_id,share_kind,share_value,assigned_by,assigned_at)
        SELECT ?,?,?,'pct',100,'system:completed_by',? WHERE NOT EXISTS (SELECT 1 FROM service_task_assignments WHERE task_id=?)`).bind(t.id, orderId, s.id, now, t.id));
      result.assigned++;
    }
    if (inserts.length) {
      await db.batch(inserts).catch((e) => { if (!/SERVICE_TASK_APPROVED|constraint/i.test(String(e))) throw e; });
      assignments = (await db.prepare('SELECT task_id,staff_id,share_kind,share_value FROM service_task_assignments WHERE order_id=?').bind(orderId).all<ShareInput & { task_id: string }>()).results ?? [];
    }
  }
  const reviews = (await db.prepare(`SELECT task_id,MAX(decision='approved') approved,MAX(decision='rejected') rejected FROM service_task_reviews WHERE order_id=? GROUP BY task_id`)
    .bind(orderId).all<{ task_id: string; approved: number; rejected: number }>()).results ?? [];
  const existing = (await db.prepare(`SELECT c.id,c.task_id,c.staff_id,c.share_kind,c.share_value,c.base_iqd,c.pool_iqd,c.amount_iqd,c.status,c.reason,c.cost_id,c.allocation_id,
      CASE WHEN oc.id IS NULL THEN NULL ELSE ${effectiveStaffCostSql('oc')} END effective,
      CASE WHEN oc.id IS NULL THEN 0 ELSE ${staffPaidSql('oc.id')} END paid,
      CASE WHEN oc.id IS NULL THEN 0 ELSE ${heldSourceSql("'staff'", 'oc.id')} END held,
      CASE WHEN oc.id IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM finance_cost_adjustments ca WHERE ca.cost_id=oc.id) END adjustments
    FROM service_commissions c LEFT JOIN finance_order_costs oc ON oc.id=c.cost_id WHERE c.order_id=?`).bind(orderId).all<CommissionRow>()).results ?? [];
  const state = await paidState(db, order);
  const orderStatus = String(order.status ?? '');
  const paid = state.paid && orderStatus !== 'cancelled';
  const statements: D1PreparedStatement[] = [];
  let periodChecked = false;
  const audits: Array<[string, string, Row]> = [];
  for (const task of paying) {
    const alloc = allocOf(task)!;
    const review = reviews.find((r) => r.task_id === task.id);
    const approved = num(review?.approved) === 1 || num(alloc.approval_required) === 0;
    const rejected = num(review?.rejected) === 1;
    const mine = assignments.filter((a) => a.task_id === task.id);
    const base = ENDED.has(orderStatus) ? 0 : paid ? Math.max(0, num(alloc.collected)) : Math.max(0, num(alloc.allocated_iqd));
    const { pool } = commissionPool({ employee_pct: num(alloc.employee_pct), employee_fixed_iqd: alloc.employee_fixed_iqd === null ? null : num(alloc.employee_fixed_iqd), basis: alloc.basis, expenses_from: alloc.expenses_from },
      num(alloc.qty) || num(task.qty) || 1, base, num(alloc.expenses));
    const split = splitPool(pool, mine);
    const staffIds = [...new Set([...mine.map((a) => a.staff_id), ...existing.filter((c) => c.task_id === task.id).map((c) => c.staff_id)])];
    for (const staffId of staffIds) {
      const a = mine.find((x) => x.staff_id === staffId) ?? null;
      const old = existing.find((c) => c.task_id === task.id && c.staff_id === staffId) ?? null;
      const input: StatusInput = { kind: task.kind, task_status: task.status, work_status: String(task.work_status ?? 'open'), order_status: orderStatus, paid, approved, rejected,
        assigned: !!a, base, accrued: null };
      const reason = reversalReason(input);
      const figure = reason ? 0 : split.get(staffId) ?? 0;
      // A reversed row keeps the figure it had, to show what was reversed; the money is the accrual's.
      const shown = reason ? (old?.amount_iqd ?? 0) : figure;
      let status = commissionStatus(input);
      const id = old?.id ?? newId('scom');
      result.commissions++;
      // THE ACCRUAL: once, when it first becomes payable with money in it.
      let costId = old?.cost_id ?? null;
      if (!costId && status === 'payable' && figure > 0) {
        if (!periodChecked) { await periodOpen(db, day); periodChecked = true; }
        costId = `oc_${id}`;
        const expense = newId('opex'), title = COMMISSION_TITLE[task.kind as CommissionKind] ?? 'عمولة خدمة';
        const snapshot = JSON.stringify({ service_commission: id, task_id: task.id, service: task.kind, fund_id: alloc.fund_id, rule_version_id: alloc.rule_version_id,
          rule: { basis: 'service_commission', share_kind: a!.share_kind, amount: a!.share_kind === 'pct' ? a!.share_value * 100 : a!.share_value }, line_ids: [task.order_item_id], qty: num(alloc.qty), pool_iqd: pool, staff_id: staffId });
        statements.push(...fence(db, `NOT EXISTS(SELECT 1 FROM service_commissions WHERE id=? AND cost_id IS NOT NULL)`, [id]),
          db.prepare(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,note${src.col}) VALUES (?,?,?,?,?,?${src.val})`)
            .bind(expense, COMMISSION_CATEGORY, figure, day, title, `استحقاق عمولة / طلب ${orderId}`),
          db.prepare(`INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,center_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,expense_id,snapshot)
            VALUES (?,?,?,?,?,?,?,?,?,NULL,'delivered',?,?,?,?,'approved',?,?)`)
            .bind(costId, orderId, task.order_item_id, `svc_commission:${task.kind}:${staffId}`, num(alloc.version) || 1, title, COMMISSION_GROUP, staffId, COMMISSION_CATEGORY, base, num(alloc.qty) || 1, figure, day, expense, snapshot),
          ...journalPlan(db, { key: `order-cost:${costId}`, day, title, source: 'order_cost', sourceId: costId, actor }, [{ account: '5100', debit: figure }, { account: '2100', credit: figure }]).statements);
        audits.push(['service_commission.accrued', id, { order_id: orderId, task_id: task.id, staff_id: staffId, amount_iqd: figure, cost_id: costId }]);
        result.accrued++;
        status = 'payable';
      } else if (old?.cost_id) {
        // ACCRUED: the money follows the figure (a refund lowers it, a cancel / failed task takes it to 0).
        const effective = num(old.effective);
        if (figure !== effective) {
          if (old.held > 0 && figure < old.paid + old.held) {
            console.warn('service_commission_held', id, 'an open withdrawal holds this commission; it is adjusted once that is paid or released');
          } else {
            if (!periodChecked) { await periodOpen(db, day); periodChecked = true; }
            const delta = figure - effective, adjustment = newId('scadj');
            const why = reason ?? (figure < effective ? 'service refunded' : 'service amount corrected');
            statements.push(...fence(db, `(SELECT ${effectiveStaffCostSql('c')} FROM finance_order_costs c WHERE c.id=?)=?`, [old.cost_id, effective]),
              db.prepare(`INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,actor_id,adjustment_day,created_at,reason,recalculation_key) VALUES (?,?,'recalculation',?,?,?,?,?,?,?,?)`)
                .bind(adjustment, old.cost_id, delta, effective, figure, actor, day, now, `عمولة خدمة: ${why}`.slice(0, 300), `svc:${old.cost_id}:${old.adjustments}`),
              ...journalPlan(db, { key: `svc-commission-adjust:${adjustment}`, day, title: 'تعديل عمولة خدمة', source: 'finance_cost_adjustment', sourceId: adjustment, actor },
                delta > 0 ? [{ account: '5100', debit: delta }, { account: '2100', credit: delta }] : [{ account: '2100', debit: -delta }, { account: '5100', credit: -delta }]).statements);
            audits.push([figure === 0 ? 'service_commission.reversed' : 'service_commission.adjusted', id, { order_id: orderId, staff_id: staffId, before_iqd: effective, after_iqd: figure, reason: why }]);
            result.adjusted++;
            old.effective = figure;
          }
        }
        status = commissionStatus({ ...input, accrued: { effective: num(old.effective), paid: old.paid } });
        if (reason) status = 'reversed';
      }
      const row = { share_kind: a?.share_kind ?? old?.share_kind ?? 'pct', share_value: a?.share_value ?? old?.share_value ?? 0, base, pool, amount: shown, status, reason: reason ?? '' };
      if (!old) {
        // A plain insert: a run that lost the race to create this row voids its whole batch (and any accrual in it).
        statements.push(db.prepare(`INSERT INTO service_commissions(id,task_id,order_id,order_item_id,allocation_id,fund_id,rule_version_id,service_key,staff_id,share_kind,share_value,base_iqd,pool_iqd,amount_iqd,status,cost_id,accrued_at,reason,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(id, task.id, orderId, task.order_item_id, alloc.id, alloc.fund_id, alloc.rule_version_id, task.kind, staffId, row.share_kind, row.share_value, row.base, row.pool, row.amount, row.status,
            costId, costId ? now : null, row.reason, now, now));
        result.changed++;
      } else if (old.share_kind !== row.share_kind || num(old.share_value) !== row.share_value || num(old.base_iqd) !== row.base || num(old.pool_iqd) !== row.pool
        || num(old.amount_iqd) !== row.amount || old.status !== row.status || old.reason !== row.reason || (!old.cost_id && costId)) {
        statements.push(db.prepare(`UPDATE service_commissions SET share_kind=?,share_value=?,base_iqd=?,pool_iqd=?,amount_iqd=?,status=?,reason=?,
            cost_id=COALESCE(cost_id,?),accrued_at=COALESCE(accrued_at,?),updated_at=? WHERE id=?`)
          .bind(row.share_kind, row.share_value, row.base, row.pool, row.amount, row.status, row.reason, costId, costId ? now : null, now, id));
        result.changed++;
      }
    }
  }
  for (const [action, target, detail] of audits) statements.push(...(await auditStatements(db, actor, action, target, detail)).statements);
  if (!statements.length) return result;
  try { await db.batch(statements); }
  catch (e) {
    // Another run accrued or adjusted the same commission first (unique cost id / journal key / adjustment key, or a
    // fence): its rows stand, this run's whole batch is void, and the next look starts from them.
    if (/UNIQUE|constraint|ops_guards|SERVICE_COMMISSION/i.test(e instanceof Error ? e.message : String(e))) return { ...result, changed: 0, accrued: 0, adjusted: 0, skipped: 'raced' };
    throw e;
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════ reading

export const commissionMoneySql = (c = 'c') => `CASE WHEN ${c}.cost_id IS NULL THEN NULL ELSE (SELECT ${effectiveStaffCostSql('oc')} FROM finance_order_costs oc WHERE oc.id=${c}.cost_id) END`;
export const commissionPaidSql = (c = 'c') => `CASE WHEN ${c}.cost_id IS NULL THEN 0 ELSE ${staffPaidSql(`${c}.cost_id`)} END`;

export interface CommissionFilter { staff_id?: string | null; status?: string | null; fund_id?: string | null; from?: string | null; to?: string | null; offset?: number; limit?: number }
/** The commission rows (newest order first) with the order, the line, the employee, the task and the accrual's money. */
export async function commissionRows(db: D1Database, f: CommissionFilter = {}): Promise<{ rows: Row[]; total: number }> {
  if (!(await commissionsInstalled(db))) return { rows: [], total: 0 };
  const where = `(?1 IS NULL OR c.staff_id=?1) AND (?2 IS NULL OR c.status=?2 OR (?2='pending' AND c.status IN ('estimated','pending_completion','pending_payment','pending_approval')))
    AND (?3 IS NULL OR c.fund_id=?3) AND (?4 IS NULL OR substr(o.created_at,1,10)>=?4) AND (?5 IS NULL OR substr(o.created_at,1,10)<=?5)`;
  const args = [f.staff_id ?? null, f.status ?? null, f.fund_id ?? null, f.from ?? null, f.to ?? null];
  const limit = Math.max(1, Math.min(500, f.limit ?? 100)), offset = Math.max(0, f.offset ?? 0);
  const [rows, total] = await Promise.all([
    db.prepare(`SELECT c.id,c.task_id,c.order_id,c.order_item_id,c.fund_id,c.rule_version_id,c.service_key,c.staff_id,s.name staff_name,c.share_kind,c.share_value,c.base_iqd,c.pool_iqd,c.amount_iqd,
        c.status,c.reason,c.cost_id,c.accrued_at,c.accrued_at available_at,c.created_at,c.updated_at,${commissionMoneySql('c')} accrued_iqd,${commissionPaidSql('c')} paid_iqd,
        t.status task_status,t.work_status,t.done_at,i.name_snapshot product,o.status order_status,o.created_at order_created_at,r.version rule_version,r.employee_pct,r.basis
      FROM service_commissions c JOIN orders o ON o.id=c.order_id LEFT JOIN finance_staff s ON s.id=c.staff_id LEFT JOIN order_service_tasks t ON t.id=c.task_id
        LEFT JOIN order_items i ON i.id=c.order_item_id LEFT JOIN service_fund_rule_versions r ON r.id=c.rule_version_id
      WHERE ${where} ORDER BY o.created_at DESC,c.id LIMIT ${limit} OFFSET ${offset}`).bind(...args).all<Row>(),
    db.prepare(`SELECT COUNT(*) n FROM service_commissions c JOIN orders o ON o.id=c.order_id WHERE ${where}`).bind(...args).first<{ n: number }>(),
  ]);
  return { rows: rows.results ?? [], total: num(total?.n) };
}

export interface StaffCommissionSummary {
  staff_id: string; name: string; user_id: string | null; earned_iqd: number; paid_iqd: number; payable_iqd: number; pending_iqd: number; reversed_iqd: number; debt_iqd: number;
  completed_tasks: number; by_service: Record<string, { earned_iqd: number; pending_iqd: number; tasks: number }>; by_status: Record<string, number>;
}
/** Per employee: earned (accrued), paid, payable now, pending, reversed, debt, completed tasks, per service. */
export async function staffCommissionSummaries(db: D1Database, staffId: string | null = null): Promise<StaffCommissionSummary[]> {
  if (!(await commissionsInstalled(db))) return [];
  const rows = (await db.prepare(`SELECT c.staff_id,s.name,s.user_id,c.service_key,c.status,c.amount_iqd,t.status task_status,
      ${commissionMoneySql('c')} accrued,${commissionPaidSql('c')} paid,
      CASE WHEN c.cost_id IS NULL THEN 0 ELSE ${heldSourceSql("'staff'", 'c.cost_id')} END held
    FROM service_commissions c JOIN finance_staff s ON s.id=c.staff_id LEFT JOIN order_service_tasks t ON t.id=c.task_id WHERE (?1 IS NULL OR c.staff_id=?1)`).bind(staffId).all<Row>()).results ?? [];
  const out = new Map<string, StaffCommissionSummary>();
  for (const r of rows) {
    const id = String(r.staff_id);
    let s = out.get(id);
    if (!s) { s = { staff_id: id, name: String(r.name ?? ''), user_id: r.user_id ? String(r.user_id) : null, earned_iqd: 0, paid_iqd: 0, payable_iqd: 0, pending_iqd: 0, reversed_iqd: 0, debt_iqd: 0, completed_tasks: 0, by_service: {}, by_status: {} }; out.set(id, s); }
    const status = String(r.status), amount = num(r.amount_iqd), accrued = r.accrued === null || r.accrued === undefined ? null : num(r.accrued), paid = num(r.paid), held = num(r.held);
    const svc = (s.by_service[String(r.service_key)] ??= { earned_iqd: 0, pending_iqd: 0, tasks: 0 });
    s.by_status[status] = (s.by_status[status] ?? 0) + 1;
    if (r.task_status === 'done' && status !== 'reversed') { s.completed_tasks++; svc.tasks++; }
    if (accrued !== null) {
      s.earned_iqd += Math.max(0, accrued); svc.earned_iqd += Math.max(0, accrued);
      s.paid_iqd += paid;
      s.payable_iqd += Math.max(0, accrued - paid - held);
      s.debt_iqd += Math.max(0, paid - accrued);
    }
    if ((PENDING_STATUSES as readonly string[]).includes(status)) { s.pending_iqd += amount; svc.pending_iqd += amount; }
    if (status === 'reversed') s.reversed_iqd += amount;
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Per fund: commissions earned (accrued), pending, paid — and so what Levonis keeps of the fund's collected money. */
export async function fundCommissionFigures(db: D1Database, from: string, to: string): Promise<Map<string, { earned_iqd: number; pending_iqd: number; paid_iqd: number }>> {
  const out = new Map<string, { earned_iqd: number; pending_iqd: number; paid_iqd: number }>();
  if (!(await commissionsInstalled(db))) return out;
  const rows = (await db.prepare(`SELECT c.fund_id,c.status,c.amount_iqd,${commissionMoneySql('c')} accrued,${commissionPaidSql('c')} paid
    FROM service_commissions c JOIN order_service_allocations a ON a.id=c.allocation_id WHERE a.order_day BETWEEN ? AND ?`).bind(from, to).all<Row>()).results ?? [];
  for (const r of rows) {
    const k = String(r.fund_id ?? '');
    const f = out.get(k) ?? { earned_iqd: 0, pending_iqd: 0, paid_iqd: 0 };
    if (r.accrued !== null && r.accrued !== undefined) { f.earned_iqd += Math.max(0, num(r.accrued)); f.paid_iqd += num(r.paid); }
    if ((PENDING_STATUSES as readonly string[]).includes(String(r.status))) f.pending_iqd += num(r.amount_iqd);
    out.set(k, f);
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════ paying

export interface PayoutInput { operation_id: string; staff_id: string; amount_iqd: number; method: PayoutMethod; reference: string; payment_day: string; note: string }
/**
 * A manual commission payout (§7): one finance_staff_payments row (kind payment, its method and reference, the paying
 * admin as actor) allocated oldest first to the employee's PAYABLE commission rows only, Dr 2100 / Cr 1000 under
 * staff-payment:<id> — it settles the payable, it never touches profit again. Never above what is payable now (the
 * employee's whole wage ledger included: an advance or a debt comes off first), partial payouts allowed, the same
 * operation id twice is the same payout.
 */
export async function payCommissions(db: D1Database, actor: string, input: PayoutInput) {
  if (!(await commissionsInstalled(db))) throw badRequest('تحديث عمولات الموظفين لم يطبق بعد', 'COMMISSIONS_NOT_INSTALLED');
  const prior = await db.prepare('SELECT staff_id,amount_iqd,kind FROM finance_staff_payments WHERE id=?').bind(input.operation_id).first<{ staff_id: string; amount_iqd: number; kind: string }>();
  if (prior) {
    if (prior.staff_id !== input.staff_id || num(prior.amount_iqd) !== input.amount_iqd || prior.kind !== 'payment') throw conflict('عملية الدفع مستخدمة لمحتوى مختلف', 'PAYOUT_ID_REUSED');
    return { already: true, id: input.operation_id, allocated: [] as Array<{ cost_id: string; amount_iqd: number }> };
  }
  const staff = await db.prepare('SELECT id FROM finance_staff WHERE id=?').bind(input.staff_id).first();
  if (!staff) throw badRequest('الموظف غير موجود', 'STAFF_NOT_FOUND');
  await periodOpen(db, input.payment_day);
  const settled = await settlementInstalled(db);
  const blocked = staffReconciliationBlockedSql('c.order_id', 'c.id', true, settled);
  const balanceSql = `${effectiveStaffCostSql()}-${staffPaidSql()}-${heldSourceSql("'staff'", 'c.id')}`;
  const costs = (await db.prepare(`SELECT c.id,${balanceSql} AS balance FROM finance_order_costs c JOIN service_commissions sc ON sc.cost_id=c.id
      WHERE c.staff_id=? AND c.group_key='${COMMISSION_GROUP}' AND c.state='approved' AND NOT ${blocked} ORDER BY c.cost_day,c.id`).bind(input.staff_id).all<{ id: string; balance: number }>()).results ?? [];
  const budget = await staffPaymentBudget(db, input.staff_id);
  const payable = costs.reduce((t, c) => t + Math.max(0, budget.released(c)), 0);
  if (input.amount_iqd > payable) throw badRequest(`المبلغ يتجاوز العمولات المستحقة للدفع (${payable.toLocaleString('en-US')} د.ع)`, 'PAYOUT_ABOVE_PAYABLE');
  if (input.amount_iqd > budget.available_iqd) throw badRequest('المبلغ يتجاوز صافي المستحق بعد السلف والديون وطلبات السحب', 'PAYOUT_ABOVE_PAYABLE');
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [...budget.statements,
    db.prepare('INSERT INTO finance_staff_payments(id,staff_id,amount_iqd,kind,payment_day,note,actor_id,created_at,method,reference) VALUES (?,?,?,\'payment\',?,?,?,?,?,?)')
      .bind(input.operation_id, input.staff_id, input.amount_iqd, input.payment_day, input.note || 'دفع عمولات خدمات', actor, now, input.method, input.reference)];
  let left = input.amount_iqd;
  const allocated: Array<{ cost_id: string; amount_iqd: number }> = [];
  for (const c of costs) {
    if (!left) break;
    const take = Math.min(left, Math.max(0, budget.released(c)));
    if (take <= 0) continue;
    statements.push(...fence(db, `EXISTS(SELECT 1 FROM finance_order_costs c WHERE c.id=? AND c.state='approved' AND NOT ${blocked} AND ${balanceSql}=?)`, [c.id, num(c.balance)]),
      db.prepare('INSERT INTO finance_payment_allocations(payment_id,cost_id,amount_iqd) VALUES (?,?,?)').bind(input.operation_id, c.id, take));
    allocated.push({ cost_id: c.id, amount_iqd: take });
    left -= take;
  }
  statements.push(...journalPlan(db, { key: `staff-payment:${input.operation_id}`, day: input.payment_day, title: 'تسديد عمولات خدمات موظف', source: 'staff_payment', sourceId: input.operation_id, actor },
    [{ account: '2100', debit: input.amount_iqd }, { account: '1000', credit: input.amount_iqd }]).statements,
    ...(await auditStatements(db, actor, 'service_commission.paid', input.operation_id, { staff_id: input.staff_id, amount_iqd: input.amount_iqd, method: input.method, reference: input.reference, payment_day: input.payment_day, allocated })).statements);
  await commitParticipantStatements(db, statements);
  // The paid rows' statuses (partially paid / paid) follow at once.
  const orders = (await db.prepare(`SELECT DISTINCT order_id FROM service_commissions WHERE cost_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(allocated.map((a) => a.cost_id))).all<{ order_id: string }>()).results ?? [];
  for (const o of orders) await syncOrderCommissions(db, o.order_id, { actor });
  return { already: false, id: input.operation_id, allocated };
}

/** A staff payment's method / reference, for the statement and the payouts list (a database before 0248 has none). */
export async function payoutColumnsInstalled(db: D1Database): Promise<boolean> {
  const cols = (await db.prepare('PRAGMA table_info(finance_staff_payments)').all<{ name: string }>()).results ?? [];
  return cols.some((c) => c.name === 'method');
}
