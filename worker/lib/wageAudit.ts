/**
 * THE OWNER'S WAGE AUDIT (owner ruling 3, 2026-12-01; DECISIONS row 379; migration 0249; brief WALLETS-AUDIT.md §D).
 *
 * A DRY RUN first. One employee's orders are walked a page at a time (the owner's screen asks for the next page; the
 * minute tick finishes a run whose screen was closed). Per order the wage planner (`planStaffWages`, read-only, the
 * timeline's rule versions, settled rows included) says what the wage should be today, and every difference with
 * what was recorded becomes a FINDING:
 *   missing      the planner expects a wage and no row exists — or a rule needs a task assignment nobody recorded
 *                (that one has no amount: the owner assigns the task and the normal calculation writes the wage);
 *   wrong        the row's effective amount differs from the planner's;
 *   duplicate    the same person earns the same task twice on one order through two staff records — another record
 *                linked to the same account, or an unlinked record of the same name (the second «سجاد»); a preparation
 *                wage and a service commission on one line are two tasks — owner ruling 4 — never a duplicate);
 *   orphan       a row the planner does not manage, still above 0, on an order that is no longer delivered;
 *   settled      a row inside an owner's wage settlement (before 2026-11-10) that today's rules would pay otherwise;
 *   unverifiable the planner could not decide (an unresolved refund, a scope that needs review).
 *
 * NOTHING is credited or debited by the run. `applyWageAudit` is the owner's approval, finding by finding; it only
 * APPENDS — a finance_cost_adjustments row (key audit:<run>:<finding>, unique; cause 'audit'), or the missing wage row
 * itself — with its journal entry (Dr 5100 / Cr 2100, or the reverse) and its audit_log entry, in one batch fenced on
 * the amount the audit read. A cut below what was already paid is clamped to the paid amount unless the owner ticks
 * «net the overpayment against future earnings» for that finding; a cut below an open withdrawal is refused.
 */
import { systemSourceSql } from './systemExpenses';
import { newId } from './crypto';
import { badRequest, conflict, notFound } from './http';
import { auditStatements } from './audit';
import { baghdadDay, fence, journalPlan, periodOpen } from './operations';
import { getOrderProfitBase } from './orderProfit';
import { snapshotFor } from './orderFinance';
import { deliveryDay, lostDeliveryDay, planStaffWages, type WageTarget } from './financeWageCalculation';
import { effectiveWageRules, wageVersions, type EffectiveWageRule } from './financeWageTimeline';
import { readStaff, type EmploymentStaff } from './financeEmployment';
import { effectiveStaffCostSql, heldSourceSql, staffPaidSql } from './financeParticipants';
import { settledCostSql, settledThroughSql, settlementInstalled } from './staffSettledSql';
import { reconcileFinanceOrder } from './financeReconcile';

export type AuditClass = 'missing' | 'wrong' | 'duplicate' | 'orphan' | 'settled' | 'unverifiable';
export interface AuditRun { id: string; staff_id: string; operation_id: string; state: 'running' | 'complete'; cursor: string; orders_seen: number; findings: number; revision: number; actor_id: string; created_at: string; updated_at: string }
export interface AuditFinding {
  id: string; run_id: string; finding_key: string; staff_id: string; order_id: string; cost_id: string | null; class: AuditClass;
  expected_iqd: number | null; recorded_iqd: number | null; paid_iqd: number; held_iqd: number; delivered_day: string | null;
  /** The order's sale inputs when the run read it (`saleFingerprintSql`). */
  sale_fingerprint?: string | null;
  evidence_json: string; state: 'open' | 'approved' | 'dismissed'; decided_by: string | null; decided_at: string | null; created_at: string;
}
type Draft = Omit<AuditFinding, 'id' | 'run_id' | 'staff_id' | 'state' | 'decided_by' | 'decided_at' | 'created_at'>;

export const AUDIT_PAGE = 10;
const known = new WeakMap<object, true>();
export async function wageAuditInstalled(db: D1Database): Promise<boolean> {
  if (known.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_wage_audit_findings'").first();
  if (row) known.set(db, true);
  return !!row;
}
async function requireInstalled(db: D1Database) {
  if (!await wageAuditInstalled(db)) throw conflict('تدقيق الأجور يحتاج ترحيل قاعدة البيانات 0249');
}
/**
 * What the expected wage is computed from, other than the wage rows themselves (those are fenced by their own amount
 * at approval): the order's status and delivery, its lines, refunds, returns and task assignments. An approval is
 * refused once any of them changed since the run — a wage found missing on an order since returned or cancelled is
 * never written. Deliberately NOT the order's whole profit fingerprint: that one moves with every wage row, so the
 * first approval on an order would refuse every other finding of the same order.
 */
export const saleFingerprintSql = (o: string) => `json_array(
  (SELECT json_array(status,delivered_at,price_adjustment_iqd,due_on_delivery_iqd,gini_paid_iqd,points_discount_iqd) FROM orders WHERE id=${o}),
  (SELECT json_group_array(json_array(id,product_id,qty,line_total_iqd,coupon_discount_iqd,membership_discount_iqd,cost_iqd,cost_basis)) FROM (SELECT * FROM order_items WHERE order_id=${o} ORDER BY id)),
  (SELECT json_group_array(json_array(case_id,refund_iqd,qty)) FROM (SELECT * FROM finance_refund_facts WHERE order_id=${o} ORDER BY case_id)),
  (SELECT json_group_array(json_array(id,state,resolution,qty)) FROM (SELECT * FROM return_cases WHERE order_id=${o} ORDER BY id)),
  (SELECT json_group_array(json_array(group_key,staff_id,completed_at)) FROM (SELECT * FROM finance_task_assignments WHERE order_id=${o} ORDER BY group_key)))`;
const readRun = (db: D1Database, id: string) => db.prepare('SELECT * FROM finance_wage_audit_runs WHERE id=?').bind(id).first<AuditRun>();

/** The orders a run walks: the employee's own rows, and every delivered shop order since the work start. */
const SELECTION = `seller_type='levonis' AND ((status='delivered' AND (?2 IS NULL OR date(delivered_at,'+3 hours')>?2)) OR EXISTS(SELECT 1 FROM finance_order_costs c WHERE c.order_id=orders.id AND c.staff_id=?1))`;

/** Start (or, for the same operation id, return) an audit of one employee, and run its first page. */
export async function startWageAudit(db: D1Database, staffId: string, operationId: string, actor: string) {
  await requireInstalled(db);
  const staff = await readStaff(db, staffId);
  if (!staff) throw notFound('الموظف غير موجود');
  const prior = await db.prepare('SELECT * FROM finance_wage_audit_runs WHERE operation_id=?').bind(operationId).first<AuditRun>();
  if (prior) {
    if (prior.staff_id !== staffId) throw conflict('رقم العملية مستخدم لتدقيق آخر');
    return { already: true, run: prior };
  }
  const id = newId('wageaudit'), now = new Date().toISOString();
  await db.batch([
    db.prepare('INSERT INTO finance_wage_audit_runs(id,staff_id,operation_id,actor_id,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(id, staffId, operationId, actor, now, now),
    ...(await auditStatements(db, actor, 'finance.wage_audit_started', staffId, { run_id: id })).statements,
  ]);
  return { already: false, run: await continueWageAudit(db, id) };
}

/** One page of a running audit. Writes findings only — never money. Two pages at once: the second changes nothing. */
export async function continueWageAudit(db: D1Database, runId: string, pageSize = AUDIT_PAGE): Promise<AuditRun> {
  await requireInstalled(db);
  const run = await readRun(db, runId);
  if (!run) throw notFound('التدقيق غير موجود');
  if (run.state === 'complete') return run;
  const staff = await readStaff(db, run.staff_id);
  if (!staff) throw notFound('الموظف غير موجود');
  const orders = (await db.prepare(`SELECT id FROM orders WHERE id>?3 AND ${SELECTION} ORDER BY id LIMIT ?4`)
    .bind(staff.id, staff.start_work_date ?? null, run.cursor, Math.max(1, Math.min(25, pageSize))).all<{ id: string }>()).results ?? [];
  const all = await wageVersions(db);
  // The same versions the live writer uses (reconcileEffectiveWages): a dated employee, or a rule revised since its baseline.
  const versions = all.filter((v) => v.staff_id === staff.id && (staff.start_work_date || (v.revision > 1 && !v.id.startsWith('wage:baseline:'))));
  const drafts: Draft[] = [];
  // One order that cannot be read is a finding of its own, never a stalled run.
  for (const o of orders) {
    try { drafts.push(...await auditOrder(db, staff, versions, o.id)); }
    catch (e) { drafts.push(unverifiable(o.id, null, e)); }
  }
  const now = new Date().toISOString();
  const cursor = orders.at(-1)?.id ?? run.cursor;
  const more = orders.length ? !!(await db.prepare(`SELECT 1 FROM orders WHERE id>?3 AND ${SELECTION} LIMIT 1`).bind(staff.id, staff.start_work_date ?? null, cursor).first()) : false;
  const statements = [
    ...fence(db, 'EXISTS(SELECT 1 FROM finance_wage_audit_runs WHERE id=? AND revision=? AND state=\'running\')', [run.id, run.revision]),
    ...drafts.map((d) => db.prepare(`INSERT OR IGNORE INTO finance_wage_audit_findings(id,run_id,finding_key,staff_id,order_id,cost_id,class,expected_iqd,recorded_iqd,paid_iqd,held_iqd,delivered_day,sale_fingerprint,evidence_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(newId('wagefind'), run.id, d.finding_key, staff.id, d.order_id, d.cost_id, d.class, d.expected_iqd, d.recorded_iqd, d.paid_iqd, d.held_iqd, d.delivered_day, d.sale_fingerprint ?? null, d.evidence_json, now)),
    db.prepare(`UPDATE finance_wage_audit_runs SET cursor=?,orders_seen=orders_seen+?,findings=(SELECT COUNT(*) FROM finance_wage_audit_findings WHERE run_id=?),revision=revision+1,state=?,updated_at=? WHERE id=?`)
      .bind(cursor, orders.length, run.id, more ? 'running' : 'complete', now, run.id),
  ];
  try { await db.batch(statements); }
  catch (e) { if (!/CHECK constraint|UNIQUE constraint/.test(String(e))) throw e; }
  return (await readRun(db, run.id))!;
}

interface CostRow { id: string; staff_id: string; rule_id: string; rule_name: string; group_key: string; milestone: string; order_item_id: string | null; state: string; effective_iqd: number; paid_iqd: number; held_iqd: number; settled: number;
  /** The row still waits for its cost (amount NULL): its effective amount is unknown, never 0. */
  amount_null?: number;
  /** The staff record is linked to an account (the one that keeps a duplicated task). */
  linked?: number }

/** PURE: what one order's targets and rows disagree on (the classes above, except duplicates and assignments). */
export function compareTargets(orderId: string, deliveredDay: string | null, targets: WageTarget[], rows: CostRow[], managed: Set<string>, delivered: boolean, settledThrough: string | null = null): Draft[] {
  const out: Draft[] = [];
  const evidence = (o: Record<string, unknown>) => JSON.stringify(o);
  for (const t of targets) {
    if (t.amount === null) continue; // waiting for a cost: already «Pending», not a finding
    const row = t.cost ? rows.find((r) => r.id === t.cost!.id) : undefined;
    if (!t.cost) {
      // An order delivered inside a closed settlement (before its through day, as the planner reads it) is «settled».
      const cls: AuditClass = settledThrough && deliveredDay && deliveredDay < settledThrough ? 'settled' : 'missing';
      if (t.amount > 0) out.push({ finding_key: `${cls}:${orderId}:${t.rule.id}:${t.line_id ?? 'order'}`, order_id: orderId, cost_id: null, class: cls, expected_iqd: t.amount, recorded_iqd: 0, paid_iqd: 0, held_iqd: 0, delivered_day: deliveredDay,
        evidence_json: evidence({ rule_id: t.rule.id, rule_name: t.rule.name, group_key: t.rule.group_key, milestone: t.rule.milestone, line_id: t.line_id, line_ids: t.line_ids, qty: t.qty, base_iqd: t.base_iqd, basis: t.rule.basis, rule: t.rule }) });
      continue;
    }
    // A row still waiting for its cost is «Pending» already: its 0 is not an amount to correct.
    if (!row || row.amount_null || row.state === 'pending_cost' || row.effective_iqd === t.amount) continue;
    out.push({ finding_key: `${row.settled ? 'settled' : 'wrong'}:${orderId}:${row.id}`, order_id: orderId, cost_id: row.id, class: row.settled ? 'settled' : 'wrong', expected_iqd: t.amount, recorded_iqd: row.effective_iqd,
      paid_iqd: row.paid_iqd, held_iqd: row.held_iqd, delivered_day: deliveredDay, evidence_json: evidence({ rule_id: row.rule_id, rule_name: row.rule_name, line_id: row.order_item_id, qty: t.qty, base_iqd: t.base_iqd, basis: t.rule.basis, manual: t.manual }) });
  }
  for (const r of rows) {
    if (managed.has(r.rule_id) || r.group_key === 'service_commission' || r.settled || r.amount_null || delivered || r.effective_iqd <= 0) continue;
    out.push({ finding_key: `orphan:${orderId}:${r.id}`, order_id: orderId, cost_id: r.id, class: 'orphan', expected_iqd: 0, recorded_iqd: r.effective_iqd, paid_iqd: r.paid_iqd, held_iqd: r.held_iqd, delivered_day: deliveredDay,
      evidence_json: evidence({ rule_id: r.rule_id, rule_name: r.rule_name, line_id: r.order_item_id, reason: 'order_not_delivered' }) });
  }
  return out;
}

/** PURE: the same person paid twice for one task through two staff records. A wage and a commission never collide. */
export function duplicateFindings(orderId: string, deliveredDay: string | null, rows: CostRow[]): Draft[] {
  const task = (r: CostRow) => r.group_key === 'service_commission'
    ? `svc|${r.rule_id.split(':').slice(0, 2).join(':')}|${r.order_item_id ?? 'order'}`
    : `wage|${r.group_key}|${r.milestone}|${r.order_item_id ?? 'order'}`;
  const groups = new Map<string, CostRow[]>();
  for (const r of rows) if (r.effective_iqd > 0) groups.set(task(r), [...groups.get(task(r)) ?? [], r]);
  const out: Draft[] = [];
  for (const [key, list] of groups) {
    if (new Set(list.map((r) => r.staff_id)).size < 2) continue;
    // The row that stays does not depend on which record is audited: the account-linked record's, then the lowest id.
    const keep = [...list].sort((a, b) => (b.linked ?? 0) - (a.linked ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
    for (const r of list) if (r !== keep && r.staff_id !== keep.staff_id) out.push({ finding_key: `duplicate:${orderId}:${r.id}`, order_id: orderId, cost_id: r.id, class: 'duplicate', expected_iqd: 0, recorded_iqd: r.effective_iqd,
      paid_iqd: r.paid_iqd, held_iqd: r.held_iqd, delivered_day: deliveredDay, evidence_json: JSON.stringify({ task: key, kept_cost_id: keep.id, kept_staff_id: keep.staff_id, staff_id: r.staff_id, rule_name: r.rule_name }) });
  }
  return out;
}

async function auditOrder(db: D1Database, staff: EmploymentStaff, versions: Awaited<ReturnType<typeof wageVersions>>, orderId: string): Promise<Draft[]> {
  const settled = await settlementInstalled(db);
  const rows = (await db.prepare(`SELECT c.id,c.staff_id,c.rule_id,c.rule_name,c.group_key,c.milestone,c.order_item_id,c.state,COALESCE(${effectiveStaffCostSql()},0) AS effective_iqd,
      ${staffPaidSql()} AS paid_iqd,${heldSourceSql("'staff'", 'c.id')} AS held_iqd,${settledCostSql('c.id', settled)} AS settled,c.amount_iqd IS NULL AS amount_null,s.user_id IS NOT NULL AS linked
    FROM finance_order_costs c JOIN finance_staff s ON s.id=c.staff_id
    WHERE c.order_id=?1 AND c.state<>'reversed' AND (s.id=?2 OR (s.user_id IS NOT NULL AND s.user_id=(SELECT user_id FROM finance_staff WHERE id=?2)) OR ((s.user_id IS NULL OR (SELECT user_id FROM finance_staff WHERE id=?2) IS NULL) AND s.name=(SELECT name FROM finance_staff WHERE id=?2))) ORDER BY c.id`)
    .bind(orderId, staff.id).all<CostRow>()).results ?? [];
  let base;
  try { base = await getOrderProfitBase(db, orderId); }
  catch (e) { return [unverifiable(orderId, null, e)]; }
  const delivered = deliveryDay(base.order), day = delivered ?? lostDeliveryDay(base.order);
  const fingerprint = (await db.prepare(`SELECT ${saleFingerprintSql('?1')} AS v`).bind(orderId).first<{ v: string }>())?.v ?? null;
  const through = settled ? (await db.prepare(`SELECT ${settledThroughSql('?', true)} AS d`).bind(staff.id).first<{ d: string | null }>())?.d ?? null : null;
  return (await auditOrderFindings(db, staff, versions, base, orderId, rows, delivered, day, through)).map((d) => ({ ...d, sale_fingerprint: fingerprint }));
}
async function auditOrderFindings(db: D1Database, staff: EmploymentStaff, versions: Awaited<ReturnType<typeof wageVersions>>, base: Awaited<ReturnType<typeof getOrderProfitBase>>, orderId: string, rows: CostRow[], delivered: string | null, day: string | null, through: string | null): Promise<Draft[]> {
  const own = rows.filter((r) => r.staff_id === staff.id);
  const out: Draft[] = duplicateFindings(orderId, delivered, rows);
  if (!day) return out;
  if (versions.length) {
    let targets: WageTarget[] = [];
    try { targets = await planStaffWages(db, { ...staff, settled_through: null } as EmploymentStaff, base, versions, { includeSettled: true }); }
    catch (e) { return [...out, unverifiable(orderId, delivered, e)]; }
    out.push(...compareTargets(orderId, delivered, targets, own, new Set(versions.map((v) => v.rule_id)), !!delivered, through));
    if (delivered) out.push(...await assignmentGaps(db, staff, versions, base.lines, orderId, delivered));
  } else {
    out.push(...compareTargets(orderId, delivered, [], own, new Set(), !!delivered));
  }
  return out;
}
function unverifiable(orderId: string, day: string | null, e: unknown): Draft {
  return { finding_key: `unverifiable:${orderId}`, order_id: orderId, cost_id: null, class: 'unverifiable', expected_iqd: null, recorded_iqd: null, paid_iqd: 0, held_iqd: 0, delivered_day: day,
    evidence_json: JSON.stringify({ message: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300) }) };
}
/** A rule that needs a recorded task assignment produces no wage without one, silently (brief §C3): say so. */
async function assignmentGaps(db: D1Database, staff: EmploymentStaff, versions: Awaited<ReturnType<typeof wageVersions>>, lines: Array<{ id: string; product_id: string | null }>, orderId: string, day: string): Promise<Draft[]> {
  const rules = effectiveWageRules(versions, staff, day).filter((r: EffectiveWageRule) => r.requires_assignment && r.active === 1);
  if (!rules.length) return [];
  const assigned = new Set(((await db.prepare('SELECT group_key FROM finance_task_assignments WHERE order_id=?').bind(orderId).all<{ group_key: string }>()).results ?? []).map((a) => a.group_key));
  const snaps = await snapshotFor(db, lines, new Date().toISOString(), rules, day);
  const out = new Map<string, Draft>();
  for (const line of snaps) for (const raw of line.rules) {
    const rule = raw as EffectiveWageRule;
    if (!rule.requires_assignment || assigned.has(rule.group_key)) continue;
    const key = `missing:${orderId}:assign:${rule.group_key}:${rule.basis === 'order' ? 'order' : line.line_id}`;
    if (!out.has(key)) out.set(key, { finding_key: key, order_id: orderId, cost_id: null, class: 'missing', expected_iqd: null, recorded_iqd: 0, paid_iqd: 0, held_iqd: 0, delivered_day: day,
      evidence_json: JSON.stringify({ assignment_missing: true, group_key: rule.group_key, rule_id: rule.id, rule_name: rule.name, line_id: rule.basis === 'order' ? null : line.line_id }) });
  }
  return [...out.values()];
}

/** The owner's report: the run, every finding, and totals per class (money the corrections would move). */
export async function readWageAudit(db: D1Database, runId: string) {
  // Before 0249 no run can exist: the same «not found» as on a migrated database (tests/costDeployAhead.test.ts).
  if (!await wageAuditInstalled(db)) throw notFound('التدقيق غير موجود');
  const run = await readRun(db, runId);
  if (!run) throw notFound('التدقيق غير موجود');
  const findings = (await db.prepare(`SELECT f.*,(SELECT json_object('adjustment_id',k.adjustment_id,'delta_iqd',k.delta_iqd,'overpayment_iqd',k.overpayment_iqd,'netted',k.netted) FROM finance_wage_audit_corrections k WHERE k.finding_id=f.id) AS correction
    FROM finance_wage_audit_findings f WHERE f.run_id=? ORDER BY f.delivered_day,f.order_id,f.finding_key LIMIT 2000`).bind(runId).all<AuditFinding & { correction: string | null }>()).results ?? [];
  const totals: Record<string, { count: number; delta_iqd: number }> = {};
  for (const f of findings) {
    const t = totals[f.class] ??= { count: 0, delta_iqd: 0 };
    t.count++; if (f.expected_iqd !== null && f.recorded_iqd !== null) t.delta_iqd += f.expected_iqd - f.recorded_iqd;
  }
  return { run, findings: findings.map((f) => ({ ...f, evidence: safeJson(f.evidence_json), correction: f.correction ? safeJson(f.correction) : null })), totals };
}
const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return {}; } };

export interface ApplyItem { finding_id: string; action: 'approve' | 'dismiss'; net_overpayment?: boolean }
/**
 * The owner's approval. Each approved finding is one fenced batch; a finding that changed since the audit read it is
 * refused (run the audit again), the rest still apply. Never edits or deletes a money row.
 */
export async function applyWageAudit(db: D1Database, runId: string, operationId: string, items: ApplyItem[], actor: string) {
  await requireInstalled(db);
  const run = await readRun(db, runId);
  if (!run) throw notFound('التدقيق غير موجود');
  if (!items.length) throw badRequest('اختر ملاحظة واحدة على الأقل');
  const causeInstalled = ((await db.prepare('PRAGMA table_info(finance_cost_adjustments)').all<{ name: string }>()).results ?? []).some((c) => c.name === 'cause');
  const day = baghdadDay(), now = new Date().toISOString();
  const results: Array<{ finding_id: string; result: 'applied' | 'dismissed' | 'already' | 'refused'; message?: string; delta_iqd?: number; overpayment_iqd?: number }> = [];
  let opened = false;
  const touched = new Set<string>();
  for (const item of items) {
    const f = await db.prepare('SELECT * FROM finance_wage_audit_findings WHERE id=? AND run_id=?').bind(item.finding_id, runId).first<AuditFinding>();
    if (!f) { results.push({ finding_id: item.finding_id, result: 'refused', message: 'not_found' }); continue; }
    if (f.state !== 'open') { results.push({ finding_id: f.id, result: 'already' }); continue; }
    const decide = (state: 'approved' | 'dismissed') => [
      ...fence(db, "EXISTS(SELECT 1 FROM finance_wage_audit_findings WHERE id=? AND state='open')", [f.id]),
      db.prepare("UPDATE finance_wage_audit_findings SET state=?,decided_by=?,decided_at=? WHERE id=? AND state='open'").bind(state, actor, now, f.id),
    ];
    if (item.action === 'dismiss') {
      await db.batch([...decide('dismissed'), ...(await auditStatements(db, actor, 'finance.wage_audit_dismissed', f.cost_id ?? f.order_id, { run_id: runId, finding_id: f.id, class: f.class })).statements]);
      results.push({ finding_id: f.id, result: 'dismissed' }); continue;
    }
    if (f.expected_iqd === null) { results.push({ finding_id: f.id, result: 'refused', message: f.class === 'missing' ? 'assignment_first' : 'no_amount' }); continue; }
    if (!opened) { await periodOpen(db, day); opened = true; }
    try {
      results.push(await applyOne(db, run, f, item, actor, operationId, day, now, causeInstalled, decide('approved')));
      touched.add(f.order_id);
    } catch (e) {
      const message = /CHECK constraint|UNIQUE constraint/.test(String(e)) ? 'changed' : e instanceof Error ? e.message : String(e);
      results.push({ finding_id: f.id, result: 'refused', message });
    }
  }
  // As an owner's hand correction does (PATCH /costs/:id): the order is reconciled at once, so percentage wages,
  // the investor's share and the wage basis follow the corrected rows instead of waiting «pending recalculation».
  const reconciled: Array<{ order_id: string; complete: boolean }> = [];
  for (const orderId of touched) {
    try { reconciled.push({ order_id: orderId, complete: !!(await reconcileFinanceOrder(db, orderId, { actor, day })).complete }); }
    catch (e) { console.error('wage audit reconcile', orderId, e instanceof Error ? e.message : e); reconciled.push({ order_id: orderId, complete: false }); }
  }
  return { run_id: runId, results, reconciled };
}

async function applyOne(db: D1Database, run: AuditRun, f: AuditFinding, item: ApplyItem, actor: string, operationId: string, day: string, now: string, causeInstalled: boolean, decided: D1PreparedStatement[]) {
  const expected = f.expected_iqd!;
  const evidence = safeJson(f.evidence_json) as Record<string, unknown>;
  const src = await systemSourceSql(db);
  // The order's sale inputs must be what the run read (a return, a cancel, a new line → run the audit again).
  if (f.sale_fingerprint != null) {
    const now2 = (await db.prepare(`SELECT ${saleFingerprintSql('?1')} AS v`).bind(f.order_id).first<{ v: string }>())?.v ?? null;
    if (now2 !== f.sale_fingerprint) throw conflict('changed');
  }
  const saleFence = f.sale_fingerprint != null ? fence(db, `${saleFingerprintSql('?2')}=?3`, [f.order_id, f.sale_fingerprint]) : [];
  const reason = `تدقيق الأجور ${run.id}: ${({ missing: 'أجر ناقص', wrong: 'أجر غير مطابق', duplicate: 'أجر مكرر', orphan: 'أجر على طلب غير مُسلَّم', settled: 'تصحيح ضمن التسوية', unverifiable: '' } as Record<string, string>)[f.class]}`;
  if (f.cost_id === null) {
    // The missing wage row itself (a «missing» finding, or one inside a closed settlement), exactly as the planner writes it (orderFinance/financeWageCalculation).
    const rule = evidence.rule as EffectiveWageRule | undefined;
    if (!rule) throw badRequest('بيانات القاعدة غير مكتملة في التدقيق');
    const lineId = (evidence.line_id as string | null) ?? null;
    const exists = await db.prepare('SELECT 1 FROM finance_order_costs WHERE order_id=? AND order_item_id IS ? AND rule_id=?').bind(f.order_id, lineId, rule.id).first();
    if (exists) throw conflict('changed');
    const id = newId('oc'), expense = expected > 0 ? newId('opex') : null;
    const snapshot = JSON.stringify({ rule, line_ids: evidence.line_ids ?? [], qty: evidence.qty ?? 0, staff_id: run.staff_id, earning_day: f.delivered_day, audit: { run_id: run.id, finding_id: f.id } });
    await db.batch([
      ...decided,
      ...saleFence,
      ...(expense ? [db.prepare(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,note${src.col}) VALUES (?,?,?,?,?,?${src.val})`).bind(expense, rule.category_id, expected, day, rule.name, `تدقيق الأجور / طلب ${f.order_id}`)] : []),
      db.prepare("INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,center_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,expense_id,snapshot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'due',?,?)")
        .bind(id, f.order_id, lineId, rule.id, rule.version, rule.name, rule.group_key, run.staff_id, rule.category_id, rule.center_id ?? null, rule.milestone, (evidence.base_iqd as number | null) ?? null, (evidence.qty as number) ?? 0, expected, day, expense, snapshot),
      ...(expected > 0 ? journalPlan(db, { key: `order-cost:${id}`, day, title: rule.name, source: 'order_cost', sourceId: id, actor }, [{ account: '5100', debit: expected }, { account: '2100', credit: expected }]).statements : []),
      db.prepare('INSERT INTO finance_wage_audit_corrections(finding_id,run_id,cost_id,adjustment_id,delta_iqd,operation_id,actor_id,created_at) VALUES (?,?,?,NULL,?,?,?,?)').bind(f.id, run.id, id, expected, operationId, actor, now),
      ...(await auditStatements(db, actor, 'finance.wage_audit_applied', id, { run_id: run.id, finding_id: f.id, class: f.class, order_id: f.order_id, amount_iqd: expected })).statements,
    ]);
    return { finding_id: f.id, result: 'applied' as const, delta_iqd: expected, overpayment_iqd: 0 };
  }
  const cost = await db.prepare(`SELECT c.id,c.staff_id,COALESCE(${effectiveStaffCostSql()},0) AS effective_iqd,${staffPaidSql()} AS paid_iqd,${heldSourceSql("'staff'", 'c.id')} AS held_iqd,c.state,c.amount_iqd IS NULL AS amount_null FROM finance_order_costs c WHERE c.id=?`)
    .bind(f.cost_id).first<{ id: string; staff_id: string | null; effective_iqd: number; paid_iqd: number; held_iqd: number; state: string; amount_null: number }>();
  // A row still waiting for its cost has no amount to correct: the ledger would show 0 now and twice the delta later.
  if (cost?.amount_null || cost?.state === 'pending_cost') throw conflict('pending_cost');
  if (!cost || cost.state === 'reversed' || cost.effective_iqd !== f.recorded_iqd) throw conflict('changed');
  // A duplicate is cut only while the row that stays still pays the task, and only once: auditing the other record
  // finds the same pair, and approving both must never leave the person with nothing.
  const kept = f.class === 'duplicate' ? String(evidence.kept_cost_id ?? '') : '';
  const keptSql = `EXISTS(SELECT 1 FROM finance_order_costs k WHERE k.id=? AND k.state<>'reversed' AND COALESCE(${effectiveStaffCostSql('k')},0)>0) AND NOT EXISTS(SELECT 1 FROM finance_wage_audit_corrections x WHERE x.cost_id=?)`;
  if (kept && !(await db.prepare(`SELECT ${keptSql} AS ok`).bind(kept, kept).first<{ ok: number }>())?.ok) throw conflict('kept_changed');
  if (cost.held_iqd > 0 && expected < cost.paid_iqd + cost.held_iqd) throw conflict('open_withdrawal');
  // Owner ruling 3: a cut below what was already paid becomes a debt netted against future earnings ONLY when the owner ticks it.
  const overpayment = Math.max(0, cost.paid_iqd - expected);
  const netted = overpayment > 0 && item.net_overpayment === true;
  const target = overpayment > 0 && !netted ? cost.paid_iqd : expected;
  const delta = target - cost.effective_iqd;
  const adjustment = delta !== 0 ? newId('wageaudit') : null;
  // PINNED (kind manual + the correction's pinned_iqd, which the planner reads as a manual amount): a duplicate, an
  // orphan, a settled row — and a cut the owner held at what was already paid (not netted): the next reconcile must
  // not take it down to the planner's amount and make the debt the owner declined (ruling 3). Only a correction TO
  // the planner's own amount is a recalculation (later returns still move it as usual).
  const pinned = f.class !== 'wrong' || target !== expected;
  const kind = pinned ? 'manual' : 'recalculation';
  const statements = [
    ...decided,
    ...saleFence,
    ...(kept ? fence(db, keptSql, [kept, kept]) : []),
    ...fence(db, `EXISTS(SELECT 1 FROM finance_order_costs c WHERE c.id=? AND c.state<>'reversed' AND COALESCE(${effectiveStaffCostSql()},0)=? AND ${staffPaidSql()}=? AND ${heldSourceSql("'staff'", 'c.id')}=?)`, [cost.id, cost.effective_iqd, cost.paid_iqd, cost.held_iqd]),
  ];
  if (adjustment) {
    statements.push(causeInstalled
      ? db.prepare('INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,actor_id,adjustment_day,created_at,reason,recalculation_key,cause) VALUES (?,?,?,?,?,?,?,?,?,?,?,\'audit\')')
        .bind(adjustment, cost.id, kind, delta, cost.effective_iqd, target, actor, day, now, reason, `audit:${run.id}:${f.id}`)
      : db.prepare('INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,actor_id,adjustment_day,created_at,reason,recalculation_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(adjustment, cost.id, kind, delta, cost.effective_iqd, target, actor, day, now, reason, `audit:${run.id}:${f.id}`));
    const liability = cost.staff_id ? '2100' : '2000';
    statements.push(...journalPlan(db, { key: `wage-audit:${adjustment}`, day, title: reason, source: 'finance_cost_adjustment', sourceId: adjustment, actor },
      delta > 0 ? [{ account: '5100', debit: delta }, { account: liability, credit: delta }] : [{ account: liability, debit: -delta }, { account: '5100', credit: -delta }]).statements);
  }
  statements.push(db.prepare('INSERT INTO finance_wage_audit_corrections(finding_id,run_id,cost_id,adjustment_id,delta_iqd,overpayment_iqd,netted,pinned_iqd,operation_id,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(f.id, run.id, cost.id, adjustment, delta, overpayment, netted ? 1 : 0, pinned ? target : null, operationId, actor, now),
    ...(await auditStatements(db, actor, 'finance.wage_audit_applied', cost.id, { run_id: run.id, finding_id: f.id, class: f.class, before_iqd: cost.effective_iqd, after_iqd: target, expected_iqd: expected, overpayment_iqd: overpayment, netted })).statements);
  await db.batch(statements);
  return { finding_id: f.id, result: 'applied' as const, delta_iqd: delta, overpayment_iqd: netted ? 0 : overpayment };
}

/** The minute tick's fallback: one page of the oldest audit whose screen stopped asking for two minutes. Never throws. */
export async function drainWageAudits(env: { DB: D1Database }) {
  try {
    if (!await wageAuditInstalled(env.DB)) return;
    const stale = new Date(Date.now() - 120_000).toISOString();
    const run = await env.DB.prepare("SELECT id FROM finance_wage_audit_runs WHERE state='running' AND updated_at<? ORDER BY updated_at LIMIT 1").bind(stale).first<{ id: string }>();
    if (!run) return;
    try { await continueWageAudit(env.DB, run.id, 5); }
    catch (e) {
      // A page that fails moves this run to the back of the queue, so it never blocks the others.
      console.error('wage audit tick', run.id, e instanceof Error ? e.message : e);
      await env.DB.prepare('UPDATE finance_wage_audit_runs SET updated_at=? WHERE id=?').bind(new Date().toISOString(), run.id).run();
    }
  } catch (e) { console.error('wage audit tick', e instanceof Error ? e.message : e); }
}
