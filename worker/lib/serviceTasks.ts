/**
 * THE SERVICE TASKS' WORK — SERVICE FUNDS, STAGE 2 (owner spec V1.0, 2026-12-01, §6, §7, §13; DECISIONS row 373;
 * migration 0248).
 *
 *   assign      the order desk names who does a task: one or many employees (finance_staff), a whole percent of the
 *               commission pool or a fixed amount each (Σ percent ≤ 100; Σ fixed ≤ the pool). Any admin may assign
 *               (stage 5 narrows it to the operations manager), but nobody gives HIMSELF a share — he claims instead.
 *   claim       an employee takes an unassigned task (100% of its pool).
 *   start       in progress.
 *   inspection  the pre-shipping report (§6): the model-adaptive checklist (packages/contracts inspectionChecklist), the
 *               serial (checked against device_serials), notes, defects, «test object in the box», and the evidence —
 *               printer photos, the test print, an optional video, defect photos — uploaded through the private claims
 *               door (POST /api/devices/claims/upload). A PASS needs every item passed, a printer photo, a test-print
 *               photo, the serial and the test object; it completes the task and releases dispatch. A FAIL needs the
 *               defects: the task stays open (trg_orders_inspection_gate keeps blocking) until a passing re-inspection
 *               or an owner override with a reason.
 *   review      the owner approves (or rejects) a completed task's work — the commission's approval (bulk from the
 *               Employee Commissions page). Nobody approves a task he is assigned to.
 *   override    the owner releases a failed inspection with a reason (audited); its commission is reversed.
 *
 * The capability hook `canManageServiceWork` is the owner today; stage 5 adds the operations manager there and only
 * there.
 */
import type { Env, SessionUser } from './types';
import { badRequest, conflict, forbidden, notFound } from './http';
import { canViewCost } from './adminScope';
import { auditStatements } from './audit';
import { newId } from './crypto';
import { commissionPool, commissionsInstalled, syncOrderCommissions } from './serviceCommissions';
import { ENDED_ORDER_STATUSES } from './orderServiceBoard';
import { INSPECTION_ANSWERS, inspectionChecklistFor, isMultiMaterialLine, type InspectionItem } from '../../packages/contracts/src/inspectionChecklist';

type Row = Record<string, unknown>;
const num = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? Math.trunc(x) : 0; };
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** STAGE 5 HOOK: who approves completions, overrides a failed inspection and assigns others freely. The owner, today. */
export function canManageServiceWork(env: Env, user: SessionUser | null | undefined): boolean {
  return canViewCost(env, user);
}

export const WORK_STATUSES = ['open', 'assigned', 'in_progress', 'failed', 'completed', 'overridden', 'cancelled'] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];
/** The work status a screen shows: the dispatch status decides a finished or cancelled task. */
export function effectiveWorkStatus(status: unknown, workStatus: unknown): WorkStatus {
  if (status === 'cancelled') return 'cancelled';
  if (status === 'done') return workStatus === 'overridden' ? 'overridden' : 'completed';
  const w = String(workStatus ?? 'open');
  return (['open', 'assigned', 'in_progress', 'failed'] as const).includes(w as 'open') ? (w as WorkStatus) : 'open';
}

async function ready(db: D1Database) {
  if (!(await commissionsInstalled(db))) throw badRequest('تحديث مهام الخدمات لم يطبق بعد / The service tasks update is not applied yet / نوێکردنەوەی ئەرکەکان هێشتا جێبەجێ نەکراوە', 'SERVICE_TASKS_NOT_INSTALLED');
}

interface TaskFacts { id: string; order_id: string; order_item_id: string; kind: string; status: string; work_status: string; done_at: string | null; order_status: string | null;
  name_snapshot: string | null; option_snapshot: string | null }
async function loadTask(db: D1Database, id: string): Promise<TaskFacts> {
  const t = await db.prepare(`SELECT t.id,t.order_id,t.order_item_id,t.kind,t.status,t.work_status,t.done_at,o.status order_status,i.name_snapshot,i.option_snapshot
    FROM order_service_tasks t LEFT JOIN orders o ON o.id=t.order_id LEFT JOIN order_items i ON i.id=t.order_item_id WHERE t.id=?`).bind(id).first<TaskFacts>();
  if (!t) throw notFound('Task not found');
  return t;
}
function requireOpen(t: TaskFacts) {
  if (t.status !== 'open') throw conflict('This task is already closed.', 'ORDER_SERVICE_TASK_CLOSED');
  if (t.order_status === null || ENDED_ORDER_STATUSES.has(t.order_status)) throw conflict('This order was cancelled or returned; its service tasks cannot be completed.', 'ORDER_SERVICE_TASK_ORDER_ENDED');
}
export async function staffOfUser(db: D1Database, userId: string): Promise<{ id: string; name: string } | null> {
  return (await db.prepare('SELECT id,name FROM finance_staff WHERE user_id=? LIMIT 1').bind(userId).first<{ id: string; name: string }>()) ?? null;
}
const assignmentsOf = async (db: D1Database, taskId: string) =>
  (await db.prepare('SELECT staff_id,share_kind,share_value FROM service_task_assignments WHERE task_id=? ORDER BY assigned_at,staff_id').bind(taskId).all<{ staff_id: string; share_kind: string; share_value: number }>()).results ?? [];
const approvedTask = async (db: D1Database, taskId: string) => !!(await db.prepare("SELECT 1 FROM service_task_reviews WHERE task_id=? AND decision='approved'").bind(taskId).first());
const isRefusal = (e: unknown, re: RegExp) => re.test(e instanceof Error ? e.message : String(e));

/** The employees' pool of a task as it stands (the estimate the fixed shares must fit in); 0 without an allocation. */
export async function taskPoolEstimate(db: D1Database, taskId: string): Promise<number> {
  const r = await db.prepare(`SELECT a.qty,a.allocated_iqd,r.employee_pct,r.employee_fixed_iqd,r.basis,r.expenses_from,
      COALESCE((SELECT SUM(x.amount_iqd) FROM service_fund_transactions x WHERE x.allocation_id=a.id AND x.kind IN ('collection','refund','reversal')),0) collected,
      (SELECT COUNT(*) FROM service_fund_transactions x WHERE x.allocation_id=a.id) moves
    FROM order_service_tasks t JOIN order_service_allocations a ON a.order_item_id=t.order_item_id AND a.service_key=t.kind
      JOIN service_fund_rule_versions r ON r.id=a.rule_version_id WHERE t.id=?`).bind(taskId).first<Row>();
  if (!r) return 0;
  const base = num(r.moves) > 0 ? num(r.collected) : num(r.allocated_iqd);
  return commissionPool({ employee_pct: num(r.employee_pct), employee_fixed_iqd: r.employee_fixed_iqd === null ? null : num(r.employee_fixed_iqd), basis: String(r.basis), expenses_from: String(r.expenses_from) }, num(r.qty), base, 0).pool;
}

export interface AssigneeInput { staff_id: string; share_kind: 'pct' | 'fixed'; share_value: number }
export function parseAssignees(raw: unknown): AssigneeInput[] {
  if (!Array.isArray(raw) || raw.length > 10) throw badRequest('assignees: a list of up to 10 employees', 'BAD_ASSIGNEES');
  const out: AssigneeInput[] = [];
  for (const a of raw) {
    const r = (a && typeof a === 'object' ? a : {}) as Row;
    const staff = text(r.staff_id, 60), kind = r.share_kind === 'fixed' ? 'fixed' : r.share_kind === 'pct' || r.share_kind === undefined ? 'pct' : null;
    const value = Number(r.share_value ?? (kind === 'pct' ? 100 : NaN));
    if (!staff || !kind || !Number.isSafeInteger(value) || value < 0 || (kind === 'pct' && value > 100) || value > 100_000_000) throw badRequest('Each assignee needs an employee and a whole percent (0–100) or a fixed amount.', 'BAD_ASSIGNEES');
    if (out.some((x) => x.staff_id === staff)) throw badRequest('An employee is named twice.', 'BAD_ASSIGNEES');
    out.push({ staff_id: staff, share_kind: kind, share_value: value });
  }
  if (out.filter((a) => a.share_kind === 'pct').reduce((t, a) => t + a.share_value, 0) > 100) throw badRequest('The percentages add up to more than 100.', 'SERVICE_TASK_SHARES_OVER_100');
  return out;
}

/** Replace a task's assignees — the manager only (the owner today), and only before its commission accrued or its
 *  completion was approved. An employee takes an unassigned task by claiming it; he never moves anyone's share. */
export async function assignTask(env: Env, actor: SessionUser, taskId: string, assignees: AssigneeInput[]) {
  const db = env.DB;
  await ready(db);
  const t = await loadTask(db, taskId);
  if (t.status === 'cancelled' || t.order_status === null || ENDED_ORDER_STATUSES.has(t.order_status)) throw conflict('This order was cancelled or returned; its service tasks cannot be completed.', 'ORDER_SERVICE_TASK_ORDER_ENDED');
  // Who earns a task's commission is the manager's to say (§13): an employee claims an unassigned task, never sets or
  // moves a share — his own or anyone's.
  if (!canManageServiceWork(env, actor)) throw forbidden('Only the manager assigns service tasks — claim an unassigned task instead.');
  if (await approvedTask(db, taskId)) throw conflict('This task’s completion is approved; its people are fixed.', 'SERVICE_TASK_APPROVED');
  // Once a commission accrued (it is money owed on the staff ledger) its people are fixed too.
  if (await db.prepare('SELECT 1 FROM service_commissions WHERE task_id=? AND cost_id IS NOT NULL LIMIT 1').bind(taskId).first()) throw conflict('This task’s commission is already accrued; its people are fixed.', 'SERVICE_TASK_APPROVED');
  if (t.status === 'done' && !assignees.length) throw badRequest('A completed task keeps at least one employee.', 'BAD_ASSIGNEES');
  if (assignees.length) {
    const known = (await db.prepare('SELECT id FROM finance_staff WHERE id IN (SELECT value FROM json_each(?)) AND active=1').bind(JSON.stringify(assignees.map((a) => a.staff_id))).all<{ id: string }>()).results ?? [];
    if (known.length !== assignees.length) throw badRequest('Unknown or inactive employee.', 'BAD_ASSIGNEES');
  }
  const fixed = assignees.filter((a) => a.share_kind === 'fixed').reduce((s, a) => s + a.share_value, 0);
  if (fixed > 0) {
    const pool = await taskPoolEstimate(db, taskId);
    if (fixed > pool) throw badRequest(`The fixed amounts (${fixed.toLocaleString('en-US')}) are above the task's commission pool (${pool.toLocaleString('en-US')}).`, 'SERVICE_TASK_ABOVE_POOL');
  }
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [db.prepare('DELETE FROM service_task_assignments WHERE task_id=?').bind(taskId)];
  for (const a of assignees) statements.push(db.prepare('INSERT INTO service_task_assignments(task_id,order_id,staff_id,share_kind,share_value,assigned_by,assigned_at) VALUES (?,?,?,?,?,?,?)')
    .bind(taskId, t.order_id, a.staff_id, a.share_kind, a.share_value, actor.id, now));
  if (t.status === 'open') statements.push(db.prepare(`UPDATE order_service_tasks SET work_status=CASE WHEN ?=0 THEN 'open' WHEN work_status IN ('open','assigned') THEN 'assigned' ELSE work_status END WHERE id=? AND status='open'`).bind(assignees.length, taskId));
  statements.push(...(await auditStatements(db, actor.id, 'order_service_task.assigned', t.order_id, { task_id: taskId, kind: t.kind, assignees })).statements);
  try { await db.batch(statements); }
  catch (e) {
    if (isRefusal(e, /SERVICE_TASK_APPROVED/)) throw conflict('This task’s completion is approved; its people are fixed.', 'SERVICE_TASK_APPROVED');
    if (isRefusal(e, /SERVICE_TASK_SHARES_OVER_100/)) throw badRequest('The percentages add up to more than 100.', 'SERVICE_TASK_SHARES_OVER_100');
    throw e;
  }
  await syncOrderCommissions(db, t.order_id, { actor: actor.id });
  return t.order_id;
}

/** An employee takes an unassigned open task: 100% of its pool. */
export async function claimTask(env: Env, actor: SessionUser, taskId: string) {
  const db = env.DB;
  await ready(db);
  const t = await loadTask(db, taskId);
  requireOpen(t);
  const own = await staffOfUser(db, actor.id);
  if (!own) throw forbidden('Your account is not linked to an employee — ask the owner to link it.');
  const current = await assignmentsOf(db, taskId);
  if (current.some((a) => a.staff_id === own.id)) return t.order_id;
  if (current.length) throw conflict('This task is already assigned — ask the manager to add you.', 'SERVICE_TASK_TAKEN');
  const now = new Date().toISOString();
  const res = await db.batch([
    db.prepare(`INSERT INTO service_task_assignments(task_id,order_id,staff_id,share_kind,share_value,assigned_by,assigned_at)
      SELECT ?,?,?,'pct',100,?,? WHERE NOT EXISTS (SELECT 1 FROM service_task_assignments WHERE task_id=?)`).bind(taskId, t.order_id, own.id, actor.id, now, taskId),
    db.prepare(`UPDATE order_service_tasks SET work_status='assigned' WHERE id=? AND status='open' AND work_status='open'`).bind(taskId),
    ...(await auditStatements(db, actor.id, 'order_service_task.claimed', t.order_id, { task_id: taskId, kind: t.kind, staff_id: own.id })).statements,
  ]);
  if (!res[0]?.meta?.changes) throw conflict('This task was just assigned to someone else.', 'SERVICE_TASK_TAKEN');
  await syncOrderCommissions(db, t.order_id, { actor: actor.id });
  return t.order_id;
}

/** In progress: an assignee (or the manager) starts the work. */
export async function startTask(env: Env, actor: SessionUser, taskId: string) {
  const db = env.DB;
  await ready(db);
  const t = await loadTask(db, taskId);
  requireOpen(t);
  if (!canManageServiceWork(env, actor)) {
    const own = await staffOfUser(db, actor.id);
    if (!own || !(await assignmentsOf(db, taskId)).some((a) => a.staff_id === own.id)) throw forbidden('Only an employee assigned to this task can start it — claim it first.');
  }
  await db.batch([
    db.prepare(`UPDATE order_service_tasks SET work_status='in_progress',started_at=COALESCE(started_at,?) WHERE id=? AND status='open'`).bind(new Date().toISOString(), taskId),
    ...(await auditStatements(db, actor.id, 'order_service_task.started', t.order_id, { task_id: taskId, kind: t.kind })).statements,
  ]);
  return t.order_id;
}

const FILE_KINDS = ['printer_photo', 'test_print', 'video', 'defect'] as const;
type FileKind = (typeof FILE_KINDS)[number];
/** An evidence key the uploader himself got from the claims door: claims/<his id>/(photos|video)/<id>.<ext>. */
export function ownEvidenceKey(key: unknown, userId: string): string | null {
  if (typeof key !== 'string') return null;
  const k = key.trim().replace(/^\/api\/devices\/claim-files\//, '');
  const esc = userId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^claims/${esc}/(photos|video)/[A-Za-z0-9_-]{4,64}\\.(jpg|jpeg|png|webp|gif|avif|mp4|mov|webm)$`).test(k) ? k : null;
}
export const normalizeSerial = (s: string) => s.toUpperCase().replace(/[\s-]+/g, '');

export interface InspectionInput {
  checklist: Array<{ key: InspectionItem; result: 'pass' | 'fail'; note: string }>; serial: string; notes: string; defects: string; test_object_included: boolean;
  files: Array<{ kind: FileKind; key: string }>;
}
export function parseInspection(raw: Row, userId: string, multiMaterial: boolean): InspectionInput {
  const needed = inspectionChecklistFor(multiMaterial);
  const given = Array.isArray(raw.checklist) ? raw.checklist as Row[] : [];
  const checklist = needed.map((key) => {
    const item = given.find((g) => g && g.key === key);
    const result = item?.result;
    if (!item || !(INSPECTION_ANSWERS as readonly unknown[]).includes(result)) throw badRequest(`Answer every checklist item (missing: ${key}).`, 'INSPECTION_CHECKLIST_INCOMPLETE');
    return { key, result: result as 'pass' | 'fail', note: text(item.note, 300) };
  });
  const files: InspectionInput['files'] = [];
  for (const f of Array.isArray(raw.files) ? (raw.files as Row[]).slice(0, 20) : []) {
    const kind = (FILE_KINDS as readonly unknown[]).includes(f?.kind) ? (f.kind as FileKind) : null;
    const key = ownEvidenceKey(f?.key, userId);
    if (!kind || !key) throw badRequest('An evidence file is not one you uploaded through the inspection form.', 'INSPECTION_FILE_INVALID');
    if (!files.some((x) => x.key === key)) files.push({ kind, key });
  }
  return { checklist, serial: text(raw.serial, 80), notes: text(raw.notes, 2000), defects: text(raw.defects, 2000), test_object_included: raw.test_object_included === true, files };
}

/** Submit an inspection attempt: a pass completes the task (and releases dispatch); a fail keeps it open with the defects. */
export async function submitInspection(env: Env, actor: SessionUser, taskId: string, raw: Row) {
  const db = env.DB;
  await ready(db);
  const t = await loadTask(db, taskId);
  if (t.kind !== 'inspection') throw badRequest('Only an inspection task takes an inspection report.', 'NOT_AN_INSPECTION');
  requireOpen(t);
  const manager = canManageServiceWork(env, actor);
  const own = await staffOfUser(db, actor.id);
  const current = await assignmentsOf(db, taskId);
  if (!manager && current.length && !(own && current.some((a) => a.staff_id === own.id))) throw forbidden('This inspection is assigned to someone else.');
  const multi = isMultiMaterialLine(t.name_snapshot, t.option_snapshot);
  const input = parseInspection(raw, actor.id, multi);
  const failed = input.checklist.some((c) => c.result === 'fail');
  const result: 'pass' | 'fail' = failed ? 'fail' : 'pass';
  const has = (k: FileKind) => input.files.some((f) => f.kind === k);
  let serialCheck: 'none' | 'match' | 'unknown' | 'mismatch' = 'none';
  if (input.serial) {
    const hit = await db.prepare('SELECT u.order_item_id FROM device_serials d JOIN order_item_units u ON u.id=d.unit_id WHERE d.serial_norm=?').bind(normalizeSerial(input.serial)).first<{ order_item_id: string }>();
    serialCheck = !hit ? 'unknown' : hit.order_item_id === t.order_item_id ? 'match' : 'mismatch';
  }
  if (result === 'pass') {
    const missing = [!has('printer_photo') && 'printer_photo', !has('test_print') && 'test_print', !input.serial && 'serial', !input.test_object_included && 'test_object_included'].filter(Boolean);
    if (missing.length) throw badRequest(`A passing inspection needs: ${missing.join(', ')}.`, 'INSPECTION_EVIDENCE_REQUIRED');
    if (serialCheck === 'mismatch') throw conflict('This serial belongs to another order’s printer — check the box.', 'INSPECTION_SERIAL_MISMATCH');
  } else if (input.defects.length < 3) throw badRequest('Describe the defects found.', 'INSPECTION_DEFECTS_REQUIRED');
  else if (!has('printer_photo') && !has('defect')) throw badRequest('A failed inspection needs at least one photo of the defect.', 'INSPECTION_EVIDENCE_REQUIRED');
  const reportId = newId('sinsp'), now = new Date().toISOString();
  const ended = [...ENDED_ORDER_STATUSES];
  const summary = result === 'pass'
    ? `فحص ناجح — ${input.checklist.length} بندًا، الرقم التسلسلي ${input.serial}${input.notes ? ` — ${input.notes}` : ''}`.slice(0, 1000)
    : `فحص غير ناجح — ${input.defects}`.slice(0, 1000);
  const statements: D1PreparedStatement[] = [
    // A no-one-assigned task: whoever inspects it is the one who did it (when he is an employee).
    ...(own && !current.length ? [db.prepare(`INSERT OR IGNORE INTO service_task_assignments(task_id,order_id,staff_id,share_kind,share_value,assigned_by,assigned_at)
      SELECT ?,?,?,'pct',100,?,? WHERE NOT EXISTS (SELECT 1 FROM service_task_assignments WHERE task_id=?)`).bind(taskId, t.order_id, own.id, actor.id, now, taskId)] : []),
    db.prepare(`INSERT INTO service_inspection_reports(id,task_id,order_id,attempt,result,checklist_json,multi_material,serial,serial_check,notes,defects,test_object_included,actor_id,created_at)
      SELECT ?,?,?,COALESCE((SELECT MAX(attempt) FROM service_inspection_reports WHERE task_id=?),0)+1,?,?,?,?,?,?,?,?,?,?
       WHERE EXISTS (SELECT 1 FROM order_service_tasks WHERE id=? AND status='open')`)
      .bind(reportId, taskId, t.order_id, taskId, result, JSON.stringify(input.checklist), multi ? 1 : 0, input.serial, serialCheck, input.notes, input.defects, input.test_object_included ? 1 : 0, actor.id, now, taskId),
    ...input.files.map((f) => db.prepare('INSERT INTO service_inspection_files(id,report_id,order_id,kind,file_key,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM service_inspection_reports WHERE id=?)')
      .bind(newId('sinsf'), reportId, t.order_id, f.kind, f.key, now, reportId)),
    result === 'pass'
      // Guarded on the order too: a cancel landing between the read and this write wins (as the /done door).
      ? db.prepare(`UPDATE order_service_tasks SET status='done',work_status='completed',result_note=?,done_by=?,done_at=?,started_at=COALESCE(started_at,?)
          WHERE id=? AND status='open' AND EXISTS (SELECT 1 FROM orders o WHERE o.id=order_service_tasks.order_id AND o.status NOT IN (${ended.map(() => '?').join(',')}))`)
        .bind(summary, actor.id, now, now, taskId, ...ended)
      : db.prepare(`UPDATE order_service_tasks SET work_status='failed',result_note=?,started_at=COALESCE(started_at,?) WHERE id=? AND status='open'`).bind(summary, now, taskId),
    ...(await auditStatements(db, actor.id, result === 'pass' ? 'order_service_task.inspection_passed' : 'order_service_task.inspection_failed', t.order_id,
      { task_id: taskId, report_id: reportId, serial: input.serial, serial_check: serialCheck, files: input.files.length, failed_items: input.checklist.filter((c) => c.result === 'fail').map((c) => c.key) })).statements,
  ];
  const res = await db.batch(statements);
  const reportWrite = res[own && !current.length ? 1 : 0];
  if (!reportWrite?.meta?.changes) throw conflict('This task or its order changed while you were editing — reload.', 'ORDER_SERVICE_TASK_CLOSED');
  if (result === 'pass') {
    const closed = await db.prepare("SELECT 1 FROM order_service_tasks WHERE id=? AND status='done'").bind(taskId).first();
    if (!closed) throw conflict('This order was cancelled or returned; its service tasks cannot be completed.', 'ORDER_SERVICE_TASK_ORDER_ENDED');
  }
  await syncOrderCommissions(db, t.order_id, { actor: actor.id });
  return { order_id: t.order_id, report_id: reportId, result, serial_check: serialCheck };
}

/** The owner releases a failed inspection with a reason: dispatch goes ahead; its commission is reversed. */
export async function overrideInspection(env: Env, actor: SessionUser, taskId: string, reason: string) {
  const db = env.DB;
  await ready(db);
  if (!canManageServiceWork(env, actor)) throw forbidden('Only the owner can release a failed inspection.');
  if (reason.length < 3) throw badRequest('Write the reason for releasing this printer.', 'OVERRIDE_REASON_REQUIRED');
  const t = await loadTask(db, taskId);
  if (t.kind !== 'inspection') throw badRequest('Only an inspection can be released.', 'NOT_AN_INSPECTION');
  requireOpen(t);
  if (t.work_status !== 'failed') throw conflict('Only a failed inspection can be released — complete it with a report instead.', 'INSPECTION_NOT_FAILED');
  const now = new Date().toISOString();
  const res = await db.batch([
    db.prepare(`UPDATE order_service_tasks SET status='done',work_status='overridden',override_reason=?,result_note=?,done_by=?,done_at=? WHERE id=? AND status='open' AND work_status='failed'`)
      .bind(reason, `أُطلق بقرار المالك رغم الفحص غير الناجح — ${reason}`.slice(0, 1000), actor.id, now, taskId),
    db.prepare(`INSERT INTO service_task_reviews(id,task_id,order_id,decision,note,actor_id,created_at) SELECT ?,?,?,'override',?,?,? WHERE changes()=1`).bind(newId('srev'), taskId, t.order_id, reason, actor.id, now),
    ...(await auditStatements(db, actor.id, 'order_service_task.inspection_overridden', t.order_id, { task_id: taskId, reason })).statements,
  ]);
  if (!res[0]?.meta?.changes) throw conflict('This task changed while you were editing — reload.', 'ORDER_SERVICE_TASK_CLOSED');
  await syncOrderCommissions(db, t.order_id, { actor: actor.id });
  return t.order_id;
}

/**
 * The owner's decision on completed tasks (bulk): approved makes their commissions payable once the order's money is
 * collected; rejected reverses them. Refused per task, never all-or-nothing: each answer says what happened.
 */
export async function reviewTasks(env: Env, actor: SessionUser, taskIds: string[], decision: 'approved' | 'rejected', note: string) {
  const db = env.DB;
  await ready(db);
  if (!canManageServiceWork(env, actor)) throw forbidden('Only the owner approves service work.');
  if (decision === 'rejected' && note.length < 3) throw badRequest('Write why the work is rejected.', 'REVIEW_NOTE_REQUIRED');
  const own = await staffOfUser(db, actor.id);
  const out: Array<{ task_id: string; ok: boolean; code?: string }> = [];
  const orders = new Set<string>();
  for (const id of [...new Set(taskIds)].slice(0, 200)) {
    const t = await db.prepare('SELECT id,order_id,status,work_status FROM order_service_tasks WHERE id=?').bind(id).first<Row>();
    if (!t) { out.push({ task_id: id, ok: false, code: 'NOT_FOUND' }); continue; }
    if (t.status !== 'done' || t.work_status === 'overridden') { out.push({ task_id: id, ok: false, code: 'NOT_COMPLETED' }); continue; }
    const people = await assignmentsOf(db, id);
    if (!people.length) { out.push({ task_id: id, ok: false, code: 'NO_ASSIGNEE' }); continue; }
    if (own && people.some((a) => a.staff_id === own.id)) { out.push({ task_id: id, ok: false, code: 'OWN_TASK' }); continue; }
    if (await approvedTask(db, id)) { out.push({ task_id: id, ok: true, code: 'ALREADY' }); continue; }
    try {
      await db.batch([
        db.prepare('INSERT INTO service_task_reviews(id,task_id,order_id,decision,note,actor_id,created_at) VALUES (?,?,?,?,?,?,?)').bind(newId('srev'), id, String(t.order_id), decision, note, actor.id, new Date().toISOString()),
        ...(await auditStatements(db, actor.id, decision === 'approved' ? 'order_service_task.approved' : 'order_service_task.rejected', String(t.order_id), { task_id: id, note })).statements,
      ]);
      out.push({ task_id: id, ok: true });
      orders.add(String(t.order_id));
    } catch (e) {
      if (isRefusal(e, /UNIQUE/)) { out.push({ task_id: id, ok: true, code: 'ALREADY' }); continue; }
      throw e;
    }
  }
  for (const o of orders) await syncOrderCommissions(db, o, { actor: actor.id });
  return out;
}

// ═══════════════════════════════════════════════════════════════ views

export interface TaskWork {
  work_status: WorkStatus; started_at: string | null; override_reason: string | null;
  assignees: Array<{ staff_id: string; name: string; share_kind: string; share_value: number }>;
  review: { decision: string; note: string; at: string } | null;
  multi_material: boolean;
  reports: Array<{ id: string; attempt: number; result: string; checklist: unknown; serial: string; serial_check: string; notes: string; defects: string;
    test_object_included: boolean; created_at: string; files: Array<{ kind: string; url: string }> }>;
}
/** The work of an order's tasks for the admin order window: who, the status, the reports — never a money figure. */
export async function orderTaskWork(db: D1Database, orderId: string): Promise<Map<string, TaskWork>> {
  const out = new Map<string, TaskWork>();
  try {
    if (!(await commissionsInstalled(db))) return out;
    const [tasks, people, reviews, reports, files] = await Promise.all([
      db.prepare(`SELECT t.id,t.status,t.work_status,t.started_at,t.override_reason,i.name_snapshot,i.option_snapshot FROM order_service_tasks t LEFT JOIN order_items i ON i.id=t.order_item_id WHERE t.order_id=?`).bind(orderId).all<Row>(),
      db.prepare('SELECT a.task_id,a.staff_id,s.name,a.share_kind,a.share_value FROM service_task_assignments a LEFT JOIN finance_staff s ON s.id=a.staff_id WHERE a.order_id=? ORDER BY a.assigned_at,a.staff_id').bind(orderId).all<Row>(),
      db.prepare('SELECT task_id,decision,note,created_at FROM service_task_reviews WHERE order_id=? ORDER BY created_at').bind(orderId).all<Row>(),
      db.prepare('SELECT * FROM service_inspection_reports WHERE order_id=? ORDER BY attempt').bind(orderId).all<Row>(),
      db.prepare('SELECT report_id,kind,file_key FROM service_inspection_files WHERE order_id=? ORDER BY created_at,id').bind(orderId).all<Row>(),
    ]);
    for (const t of tasks.results ?? []) {
      const id = String(t.id);
      const review = (reviews.results ?? []).filter((r) => r.task_id === id && r.decision !== 'override').pop();
      out.set(id, {
        work_status: effectiveWorkStatus(t.status, t.work_status), started_at: t.started_at ? String(t.started_at) : null, override_reason: t.override_reason ? String(t.override_reason) : null,
        assignees: (people.results ?? []).filter((p) => p.task_id === id).map((p) => ({ staff_id: String(p.staff_id), name: String(p.name ?? ''), share_kind: String(p.share_kind), share_value: num(p.share_value) })),
        review: review ? { decision: String(review.decision), note: String(review.note ?? ''), at: String(review.created_at) } : null,
        multi_material: isMultiMaterialLine(t.name_snapshot, t.option_snapshot),
        reports: (reports.results ?? []).filter((r) => r.task_id === id).map((r) => ({
          id: String(r.id), attempt: num(r.attempt), result: String(r.result), checklist: JSON.parse(String(r.checklist_json ?? '[]')), serial: String(r.serial ?? ''),
          serial_check: String(r.serial_check ?? 'none'), notes: String(r.notes ?? ''), defects: String(r.defects ?? ''), test_object_included: num(r.test_object_included) === 1,
          created_at: String(r.created_at), files: (files.results ?? []).filter((f) => f.report_id === r.id).map((f) => ({ kind: String(f.kind), url: `/api/devices/claim-files/${String(f.file_key)}` })),
        })),
      });
    }
  } catch (e) {
    if (!/no such (table|column)/i.test(e instanceof Error ? e.message : String(e))) throw e;
  }
  return out;
}

export interface CustomerInspectionReport {
  order_item_id: string; result: 'pass'; checklist: Array<{ key: string; result: string }>; serial: string; notes: string; test_object_included: boolean;
  inspected_at: string; photos: Array<{ kind: string; url: string }>;
}
/**
 * The customer's inspection report on the order page: the PASSING report of each completed inspection — its checklist,
 * the printer's photos and the test print, the serial, the notes and «the test object is in your shipment». A failed
 * attempt, the defects and who did it stay internal. [] on a database without 0248.
 */
export async function customerInspectionReports(db: D1Database, orderId: string): Promise<CustomerInspectionReport[]> {
  try {
    if (!(await commissionsInstalled(db))) return [];
    const reports = (await db.prepare(`SELECT r.id,t.order_item_id,r.checklist_json,r.serial,r.notes,r.test_object_included,r.created_at FROM service_inspection_reports r
        JOIN order_service_tasks t ON t.id=r.task_id WHERE r.order_id=? AND r.result='pass' AND t.status='done' AND t.work_status='completed' ORDER BY r.created_at`).bind(orderId).all<Row>()).results ?? [];
    if (!reports.length) return [];
    const files = (await db.prepare(`SELECT report_id,kind,file_key FROM service_inspection_files WHERE order_id=? AND kind IN ('printer_photo','test_print','video') ORDER BY created_at,id`).bind(orderId).all<Row>()).results ?? [];
    return reports.map((r) => ({
      order_item_id: String(r.order_item_id), result: 'pass' as const,
      checklist: (JSON.parse(String(r.checklist_json ?? '[]')) as Row[]).map((c) => ({ key: String(c.key), result: String(c.result) })),
      serial: String(r.serial ?? ''), notes: String(r.notes ?? ''), test_object_included: num(r.test_object_included) === 1, inspected_at: String(r.created_at),
      photos: files.filter((f) => f.report_id === r.id).map((f) => ({ kind: String(f.kind), url: `/api/devices/claim-files/${String(f.file_key)}` })),
    }));
  } catch (e) {
    if (/no such (table|column)/i.test(e instanceof Error ? e.message : String(e))) return [];
    throw e;
  }
}

/** May this customer open this private evidence file? Only one shown on his own order's passing inspection report. */
export async function customerMayViewInspectionFile(db: D1Database, key: string, userId: string): Promise<boolean> {
  try {
    return !!(await db.prepare(`SELECT 1 FROM service_inspection_files f JOIN service_inspection_reports r ON r.id=f.report_id JOIN orders o ON o.id=f.order_id
      WHERE f.file_key=? AND o.user_id=? AND r.result='pass' AND f.kind IN ('printer_photo','test_print','video') LIMIT 1`).bind(key, userId).first());
  } catch { return false; }
}
