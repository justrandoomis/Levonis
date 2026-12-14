/**
 * NOTHING CHANGES UNTIL YOU APPROVE IT (money-fix stage F5; owner decisions 2026-12-14; DECISIONS row 402;
 * migration 0269).
 *
 *   1. A financial admin (scope 'full' or the legacy NULL — moneyAuthority's financial tier) or the owner PROPOSES a
 *      correction: its kind, the finding it answers, the order or the person, the amount, the debit and the credit
 *      account, the open month it counts in, and the reason. An assistant is refused (FINANCIAL_SCOPE_REQUIRED).
 *   2. Only the proven owner decides (moneyAuthority 'correction_decide', owner-only: OWNER_REQUIRED to everyone else,
 *      OWNER_EMAIL_UNVERIFIED to the owner's address before it is proven). Approval posts the journal pair through the
 *      existing journal writer (operations.ts `journalPlan`) in the SAME batch as the decision: both happen or neither.
 *      The journal entry carries the approval day; the correction counts in its `effective_month`, which must be open
 *      (MONTH_CLOSED otherwise — the database refuses it too).
 *   3. Nothing is edited or deleted: a correction is decided once, and the database refuses every other change
 *      (CORRECTION_APPEND_ONLY). A wrong approved correction is answered by a new correction the other way.
 *   4. Each approval is one batch (finance_correction_batches) with its time: the Time Travel restore point of
 *      everything the batch changed.
 *
 * Every reader tolerates a database without 0269: no table, nothing waiting.
 */
import type { Env, SessionUser } from './types';
import { badRequest, conflict, notFound, unavailable } from './http';
import { newId } from './crypto';
import { auditStatements } from './audit';
import { baghdadDay, fence, isFenceMiss, journalPlan, periodOpen } from './operations';
import { moneyAuthority } from './moneyAuthority';
import { pendingDeliveryMarks } from './deliveryMarks';

type Row = Record<string, unknown>;

export const CORRECTION_KINDS = ['price', 'fee', 'benefit', 'capital', 'purpose', 'stock', 'wallet', 'settlement', 'wage', 'other'] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];
/** The most corrections one approval batch takes (each is about four statements of one D1 batch). */
export const MAX_BATCH = 40;

export interface Correction {
  id: string; kind: CorrectionKind; finding: string; order_id: string | null; person_id: string | null; amount_iqd: number;
  debit_account: string; credit_account: string; effective_month: string; reason: string; proposed_by: string; proposed_at: string;
  state: 'proposed' | 'approved' | 'declined'; decided_by: string | null; decided_at: string | null; decision_note: string;
  batch_id: string | null; journal_entry_id: string | null; proposer_name?: string | null;
}

const known = new WeakMap<object, true>();
/** Is migration 0269 there? Remembered once true. */
export async function correctionsInstalled(db: D1Database): Promise<boolean> {
  if (known.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_corrections'").first();
  if (row) known.set(db, true);
  return !!row;
}
async function requireInstalled(db: D1Database) {
  if (!(await correctionsInstalled(db))) throw unavailable('تحديث مكتب التصحيحات لم يطبق بعد', 'CORRECTIONS_NOT_CONFIGURED');
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const monthClosed = () => conflict('هذا الشهر مغلق؛ اختر شهرًا مفتوحًا / This month is closed; choose an open month', 'MONTH_CLOSED');

async function isClosed(db: D1Database, month: string) {
  return !!(await db.prepare('SELECT 1 FROM accounting_periods WHERE month=?').bind(month).first());
}

/** A financial admin or the owner proposes one correction. Nothing moves until the owner approves it. */
export async function proposeCorrection(env: Env, user: SessionUser, body: Row): Promise<Correction> {
  const grant = moneyAuthority(env, user, { act: 'correction_propose' });
  const db = env.DB;
  await requireInstalled(db);
  const kind = text(body.kind, 20) as CorrectionKind;
  if (!CORRECTION_KINDS.includes(kind)) throw badRequest('نوع التصحيح غير معروف / Unknown correction kind', 'CORRECTION_KIND_INVALID');
  const amount = Number(body.amount_iqd);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1e12) throw badRequest('المبلغ يجب أن يكون عددًا صحيحًا موجبًا / The amount must be a positive whole number', 'CORRECTION_AMOUNT_INVALID');
  const debit = text(body.debit_account, 12), credit = text(body.credit_account, 12);
  if (!debit || !credit || debit === credit) throw badRequest('اختر حسابين مختلفين / Choose two different accounts', 'CORRECTION_ACCOUNTS_INVALID');
  const accounts = (await db.prepare('SELECT code FROM accounting_accounts WHERE code IN (?,?)').bind(debit, credit).all<{ code: string }>()).results ?? [];
  if (accounts.length !== 2) throw badRequest('حساب غير معروف / Unknown account', 'CORRECTION_ACCOUNTS_INVALID');
  const today = baghdadDay();
  const month = text(body.effective_month, 7) || today.slice(0, 7);
  if (!MONTH.test(month) || month > today.slice(0, 7)) throw badRequest('اختر شهرًا مفتوحًا حتى الشهر الحالي / Choose an open month up to this one', 'CORRECTION_MONTH_INVALID');
  if (await isClosed(db, month)) throw monthClosed();
  const reason = text(body.reason, 500);
  if (reason.length < 5) throw badRequest('اكتب سببًا واضحًا / Write a clear reason', 'CORRECTION_REASON_REQUIRED');
  const orderId = text(body.order_id, 80) || null, personId = text(body.person_id, 80) || null;
  if (orderId && !(await db.prepare('SELECT 1 FROM orders WHERE id=?').bind(orderId).first())) throw notFound('Order not found');
  const id = newId('fcr'), at = new Date().toISOString(), finding = text(body.finding, 40);
  const { statements } = await auditStatements(db, user.id, 'finance.correction_proposed', id, {
    kind, finding, order_id: orderId, person_id: personId, amount_iqd: amount, debit_account: debit, credit_account: credit, effective_month: month, authority: grant.audit,
  });
  await db.batch([
    db.prepare(`INSERT INTO finance_corrections(id,kind,finding,order_id,person_id,amount_iqd,debit_account,credit_account,effective_month,reason,proposed_by,proposed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, kind, finding, orderId, personId, amount, debit, credit, month, reason, user.id, at),
    ...statements,
  ]);
  return (await readCorrection(db, id))!;
}

export async function readCorrection(db: D1Database, id: string): Promise<Correction | null> {
  return db.prepare('SELECT * FROM finance_corrections WHERE id=?').bind(id).first<Correction>();
}

/** The desk's rows: every one for the owner, a financial admin's own otherwise. */
export async function listCorrections(db: D1Database, opts: { state?: string; proposer?: string; limit?: number } = {}): Promise<Correction[]> {
  if (!(await correctionsInstalled(db))) return [];
  const state = ['proposed', 'approved', 'declined'].includes(opts.state ?? '') ? opts.state! : '';
  return (await db.prepare(`SELECT c.*,COALESCE(NULLIF(u.name,''),u.email) AS proposer_name FROM finance_corrections c LEFT JOIN users u ON u.id=c.proposed_by
    WHERE (?1='' OR c.state=?1) AND (?2='' OR c.proposed_by=?2) ORDER BY c.proposed_at DESC,c.id LIMIT ?3`)
    .bind(state, opts.proposer ?? '', Math.min(Math.max(opts.limit ?? 200, 1), 500)).all<Correction>()).results ?? [];
}

/**
 * The owner approves a batch of proposed corrections. One D1 batch: the batch row, a fence per correction (still
 * 'proposed'), its journal pair, its decision and the audit rows. A closed month, a correction decided meanwhile or a
 * journal that cannot post leaves everything as it was.
 */
export async function approveCorrections(env: Env, user: SessionUser, rawIds: unknown, note: unknown): Promise<{ batch_id: string; approved_at: string; corrections: number; amount_iqd: number }> {
  const grant = moneyAuthority(env, user, { act: 'correction_decide' });
  const db = env.DB;
  await requireInstalled(db);
  const ids = [...new Set(Array.isArray(rawIds) ? rawIds.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80) : [])];
  if (!ids.length || ids.length > MAX_BATCH) throw badRequest(`اختر من 1 إلى ${MAX_BATCH} تصحيحًا / Choose 1 to ${MAX_BATCH} corrections`, 'CORRECTION_BATCH_INVALID');
  const rows = (await db.prepare('SELECT * FROM finance_corrections WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<Correction>()).results ?? [];
  if (rows.length !== ids.length) throw notFound('Correction not found');
  if (rows.some((r) => r.state !== 'proposed')) throw conflict('تصحيح تقرر من قبل / A correction was already decided', 'CORRECTION_DECIDED');
  for (const r of rows) if (await isClosed(db, r.effective_month)) throw monthClosed();
  const day = baghdadDay();
  await periodOpen(db, day);
  const batchId = newId('fcb'), at = new Date().toISOString(), decision = text(note, 300);
  const total = rows.reduce((v, r) => v + Number(r.amount_iqd), 0);
  const statements: D1PreparedStatement[] = [
    db.prepare('INSERT INTO finance_correction_batches(id,approved_at,approved_by,corrections,amount_iqd) VALUES (?,?,?,?,?)').bind(batchId, at, user.id, rows.length, total),
  ];
  for (const r of rows) {
    const plan = journalPlan(db, { key: `correction:${r.id}`, day, title: `تصحيح ${r.kind}${r.finding ? ` ${r.finding}` : ''}: ${r.reason}`.slice(0, 200), source: 'correction', sourceId: r.id, actor: user.id },
      [{ account: r.debit_account, debit: Number(r.amount_iqd) }, { account: r.credit_account, credit: Number(r.amount_iqd) }]);
    statements.push(
      ...fence(db, "EXISTS(SELECT 1 FROM finance_corrections WHERE id=? AND state='proposed')", [r.id]),
      ...plan.statements,
      db.prepare("UPDATE finance_corrections SET state='approved',decided_by=?,decided_at=?,decision_note=?,batch_id=?,journal_entry_id=? WHERE id=? AND state='proposed'")
        .bind(user.id, at, decision, batchId, plan.id, r.id),
    );
  }
  statements.push(...(await auditStatements(db, user.id, 'finance.corrections_approved', batchId, {
    batch_id: batchId, approved_at: at, corrections: rows.map((r) => r.id), amount_iqd: total, journal_day: day, authority: grant.audit,
  })).statements);
  try {
    await db.batch(statements);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/MONTH_CLOSED/.test(message)) throw monthClosed();
    if (isFenceMiss(e)) throw conflict('تصحيح تقرر من قبل / A correction was already decided', 'CORRECTION_DECIDED');
    throw e;
  }
  return { batch_id: batchId, approved_at: at, corrections: rows.length, amount_iqd: total };
}

/** The owner declines one proposed correction: nothing posts, the row keeps the decision. */
export async function declineCorrection(env: Env, user: SessionUser, id: string, note: unknown): Promise<{ already: boolean }> {
  const grant = moneyAuthority(env, user, { act: 'correction_decide' });
  const db = env.DB;
  await requireInstalled(db);
  const row = await readCorrection(db, id);
  if (!row) throw notFound('Correction not found');
  if (row.state === 'declined') return { already: true };
  if (row.state !== 'proposed') throw conflict('تصحيح تقرر من قبل / A correction was already decided', 'CORRECTION_DECIDED');
  const at = new Date().toISOString(), decision = text(note, 300);
  const { statements } = await auditStatements(db, user.id, 'finance.correction_declined', id, { amount_iqd: row.amount_iqd, note: decision, authority: grant.audit });
  const res = await db.batch([
    db.prepare("UPDATE finance_corrections SET state='declined',decided_by=?,decided_at=?,decision_note=? WHERE id=? AND state='proposed'").bind(user.id, at, decision, id),
    ...statements,
  ]);
  return { already: !(res[0]?.meta.changes ?? 0) };
}

/**
 * What one correction does to the profit: an income account credited adds, debited takes away; an expense account
 * debited takes away, credited adds. Balance-sheet pairs (cash ↔ capital) move no profit.
 */
export function profitEffect(debitKind: string | null | undefined, creditKind: string | null | undefined, amount: number): number {
  const pnl = (kind: string | null | undefined) => kind === 'income' || kind === 'expense';
  return (pnl(creditKind) ? amount : 0) - (pnl(debitKind) ? amount : 0);
}

/**
 * «بانتظار موافقتك» — the owner's inbox: the proposed corrections, the self-marked deliveries (F1), the withdrawals
 * waiting for approval, and the last approval batches with their times.
 */
export async function ownerInbox(db: D1Database) {
  // The desk's own reads wait for its install check; the delivery marks and the withdrawals do not (one wave fewer).
  const desk = correctionsInstalled(db).then(async (installed) => installed
    ? { installed, rows: await Promise.all([listCorrections(db, { state: 'proposed' }),
      db.prepare('SELECT b.*,COALESCE(NULLIF(u.name,\'\'),u.email) AS approver_name FROM finance_correction_batches b LEFT JOIN users u ON u.id=b.approved_by ORDER BY b.approved_at DESC LIMIT 10').all<Row>().then((r) => r.results ?? [])]) }
    : { installed, rows: [[] as Correction[], [] as Row[]] as const });
  const [{ installed, rows: [corrections, batches] }, marks, withdrawals] = await Promise.all([
    desk,
    pendingDeliveryMarks(db),
    db.prepare(`SELECT w.id,w.user_id,COALESCE(NULLIF(u.name,''),u.email) AS name,w.amount_iqd,w.balance_type,w.created_at FROM finance_withdrawals w
      LEFT JOIN users u ON u.id=w.user_id WHERE w.state='requested' ORDER BY w.created_at LIMIT 50`).all<Row>().then((r) => r.results ?? []).catch(() => [] as Row[]),
  ]);
  return { corrections, delivery_marks: marks, withdrawals, batches, installed };
}
