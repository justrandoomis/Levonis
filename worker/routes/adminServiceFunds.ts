/**
 * «صناديق الخدمات» — the Service Funds API, stage 1 (owner spec V1.0, 2026-12-01; DECISIONS row 372; migration 0246;
 * worker/lib/serviceFunds.ts; docs/architecture/service-funds.md).
 *
 *   GET  /overview?from&to          every fund: collected / refunds / expenses / net in the period, the balance at its
 *                                   end, what unpaid orders are expected to bring, what was earmarked by orders placed in
 *                                   the period, and the rule in force
 *   GET  /funds/:id?from&to         one fund: the same figures, its days, its services, its rule versions
 *   GET  /transactions?…            the movements (fund, kind, order, period), newest first, 100 a page
 *   GET  /settings                  the funds, which service feeds which, every rule version
 *   POST /funds                     a custom fund (three names) with its first rule (Levonis 100%)
 *   POST /funds/:id/rules           a NEW version of a fund's rule (versions are immutable; new orders take it)
 *
 * STAGE 2 (DECISIONS row 373; migration 0248; worker/lib/serviceCommissions.ts, serviceTasks.ts):
 *   GET  /commissions?staff&status&fund&from&to&offset   the commission rows and every employee's summary
 *   GET  /commissions/approvals                          completed tasks waiting for the owner's approval
 *   POST /commissions/approve                            { task_ids, decision: approved|rejected, note } (bulk)
 *   POST /commissions/payouts                            { operation_id, staff_id, amount_iqd, method, reference, payment_day, note }
 *   GET  /commissions/statement.xlsx | /statement/print  ?staff&from&to&lang  an employee's commission statement
 *   The overview's funds and totals carry commissions earned / pending / paid and what Levonis retains.
 *
 * Owner-only for now (roles come in stage 5): the cost door, as every finance router. A database without 0246 answers
 * `installed: false` and empty figures.
 */
import { Hono, type Context } from 'hono';
import type { AppContext } from '../lib/types';
import { badRequest, conflict, notFound, requireAdmin } from '../lib/http';
import { requireCostRead } from '../lib/costAccess';
import { limitByMethod } from '../lib/ratelimit';
import { auditStatements } from '../lib/audit';
import { baghdadDay, dateValue, requireCapability } from '../lib/operations';
import { FUND_TXN_KINDS, FUNDS_FROM_DAY, serviceFundsInstalled } from '../lib/serviceFunds';
import { COMMISSION_STATUSES, commissionRows, commissionsInstalled, fundCommissionFigures, PAYOUT_METHODS, payCommissions, staffCommissionSummaries, type PayoutMethod } from '../lib/serviceCommissions';
import { reviewTasks } from '../lib/serviceTasks';
import { commissionStatementHtml, commissionStatementSheet, type CommissionAudience } from '../lib/financeStatements';
import { xlsxResponse, xlsxWorkbook } from '../lib/xlsx';
import { asDocument } from '../lib/securityPolicy';
import type { ReportLang } from '../lib/financeOrdersReport';

type Row = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0) || 0, s = (v: unknown) => String(v ?? '');

export const adminServiceFundsRoutes = new Hono<AppContext>();
adminServiceFundsRoutes.use('*', requireAdmin);
// THE DOOR: fund money is cost, the owner's alone (stage 5 opens it to the finance and operations managers). The rate
// limit runs before the guard, so a refused caller still spends budget.
adminServiceFundsRoutes.use('*', limitByMethod(['finance-read', 600], ['finance-write', 120]), requireCostRead);

function range(fromValue?: string, toValue?: string) {
  const today = baghdadDay(), from = dateValue(fromValue, `${today.slice(0, 7)}-01`), to = dateValue(toValue, today);
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (days < 0 || days > 366) throw badRequest('اختر فترة لا تتجاوز سنة');
  return { from, to };
}

const FUND_COLUMNS = 'f.id,f.code,f.kind,f.name_ar,f.name_en,f.name_ckb,f.active,f.sort,f.created_at';
const RULE_COLUMNS = 'r.id,r.fund_id,r.version,r.employee_pct,r.levonis_pct,r.reserve_pct,r.employee_fixed_iqd,r.basis,r.expenses_from,r.approval_required,r.note,r.effective_from,r.created_by,r.created_at';
/** The latest version of each fund's rule: what a new order takes. */
const CURRENT_RULES_SQL = `SELECT ${RULE_COLUMNS} FROM service_fund_rule_versions r
  WHERE r.version=(SELECT MAX(x.version) FROM service_fund_rule_versions x WHERE x.fund_id=r.fund_id)`;
/** An allocation still EXPECTED: it earmarks money, its order is not cancelled, and no money ever moved on it. */
const EXPECTED_SQL = `a.allocated_iqd>0 AND o.status<>'cancelled'
  AND NOT EXISTS (SELECT 1 FROM service_fund_transactions t WHERE t.allocation_id=a.id)`;

interface FundFigures {
  collected_iqd: number; refunds_iqd: number; expenses_iqd: number; other_iqd: number; net_iqd: number; movements: number;
  balance_iqd: number; expected_iqd: number; expected_orders: number; earmarked_iqd: number; earmarked_gross_iqd: number; earmarked_lines: number;
  /** Stage 2: the employees' commissions on the period's orders — accrued, still pending, paid — and what Levonis keeps. */
  commissions_earned_iqd: number; commissions_pending_iqd: number; commissions_paid_iqd: number; retained_iqd: number;
}
const emptyFigures = (): FundFigures => ({ collected_iqd: 0, refunds_iqd: 0, expenses_iqd: 0, other_iqd: 0, net_iqd: 0, movements: 0,
  balance_iqd: 0, expected_iqd: 0, expected_orders: 0, earmarked_iqd: 0, earmarked_gross_iqd: 0, earmarked_lines: 0,
  commissions_earned_iqd: 0, commissions_pending_iqd: 0, commissions_paid_iqd: 0, retained_iqd: 0 });

/** Every fund's figures for a period, in five grouped reads. `fundId` narrows them to one fund. */
async function fundFigures(db: D1Database, from: string, to: string, fundId?: string) {
  const only = fundId ? ' AND fund_id=?3' : '';
  const onlyA = fundId ? ' AND a.fund_id=?3' : '';
  const args = fundId ? [from, to, fundId] : [from, to];
  const [period, balance, expected, earmarked, commissions, kinds] = await Promise.all([
    db.prepare(`SELECT fund_id,kind,SUM(amount_iqd) amount,COUNT(*) moves FROM service_fund_transactions WHERE txn_day BETWEEN ?1 AND ?2 AND kind<>'allocation'${only} GROUP BY fund_id,kind`).bind(...args).all<Row>(),
    db.prepare(`SELECT fund_id,SUM(amount_iqd) amount FROM service_fund_transactions WHERE txn_day<=?2 AND kind<>'allocation' AND ?1=?1${only} GROUP BY fund_id`).bind(...args).all<Row>(),
    db.prepare(`SELECT a.fund_id,SUM(a.allocated_iqd) amount,COUNT(DISTINCT a.order_id) orders FROM order_service_allocations a JOIN orders o ON o.id=a.order_id
      WHERE ${EXPECTED_SQL} AND ?1=?1 AND ?2=?2${onlyA} GROUP BY a.fund_id`).bind(...args).all<Row>(),
    db.prepare(`SELECT a.fund_id,SUM(a.allocated_iqd) amount,SUM(a.gross_iqd) gross,COUNT(*) lines FROM order_service_allocations a JOIN orders o ON o.id=a.order_id
      WHERE a.order_day BETWEEN ?1 AND ?2 AND o.status<>'cancelled'${onlyA} GROUP BY a.fund_id`).bind(...args).all<Row>(),
    fundCommissionFigures(db, from, to),
    db.prepare('SELECT id,kind FROM service_funds').all<Row>(),
  ]);
  const out = new Map<string, FundFigures>();
  const of = (id: unknown) => { const k = s(id); if (!out.has(k)) out.set(k, emptyFigures()); return out.get(k)!; };
  for (const r of period.results ?? []) {
    const f = of(r.fund_id), amount = n(r.amount), kind = s(r.kind);
    f.movements += n(r.moves); f.net_iqd += amount;
    if (kind === 'collection') f.collected_iqd += amount;
    else if (kind === 'refund' || kind === 'reversal') f.refunds_iqd += amount;
    else if (kind === 'expense') f.expenses_iqd += amount;
    else f.other_iqd += amount;
  }
  for (const r of balance.results ?? []) of(r.fund_id).balance_iqd = n(r.amount);
  for (const r of expected.results ?? []) { const f = of(r.fund_id); f.expected_iqd = n(r.amount); f.expected_orders = n(r.orders); }
  for (const r of earmarked.results ?? []) { const f = of(r.fund_id); f.earmarked_iqd = n(r.amount); f.earmarked_gross_iqd = n(r.gross); f.earmarked_lines = n(r.lines); }
  for (const [id, cm] of commissions) {
    if (fundId && id !== fundId) continue;
    const f = of(id); f.commissions_earned_iqd = cm.earned_iqd; f.commissions_pending_iqd = cm.pending_iqd; f.commissions_paid_iqd = cm.paid_iqd;
  }
  // What Levonis keeps of a service fund's net: after the commissions earned and still pending. A reserve keeps nothing
  // as profit — its money is held for claims (§4).
  const reserve = new Set((kinds.results ?? []).filter((k) => k.kind === 'reserve').map((k) => s(k.id)));
  for (const [id, f] of out) f.retained_iqd = reserve.has(id) ? 0 : f.net_iqd - f.commissions_earned_iqd - f.commissions_pending_iqd;
  return out;
}
const total = (list: FundFigures[]) => list.reduce((t, f) => {
  for (const k of Object.keys(t) as Array<keyof FundFigures>) t[k] += f[k];
  return t;
}, emptyFigures());

const notInstalled = (extra: Row = {}) => ({ success: true, installed: false, from_day: FUNDS_FROM_DAY, ...extra });

adminServiceFundsRoutes.get('/overview', async (c) => {
  const db = c.env.DB, { from, to } = range(c.req.query('from'), c.req.query('to'));
  if (!(await serviceFundsInstalled(db))) return c.json(notInstalled({ range: { from, to }, funds: [], totals: emptyFigures() }));
  const [funds, rules, services, figures] = await Promise.all([
    db.prepare(`SELECT ${FUND_COLUMNS} FROM service_funds f ORDER BY f.sort,f.created_at`).all<Row>(),
    db.prepare(CURRENT_RULES_SQL).all<Row>(),
    db.prepare('SELECT service_key,fund_id FROM service_definitions').all<Row>(),
    fundFigures(db, from, to),
  ]);
  const list = (funds.results ?? []).map((f) => ({
    ...f, active: n(f.active) === 1,
    services: (services.results ?? []).filter((d) => d.fund_id === f.id).map((d) => s(d.service_key)),
    rule: (rules.results ?? []).find((r) => r.fund_id === f.id) ?? null,
    figures: figures.get(s(f.id)) ?? emptyFigures(),
  }));
  return c.json({ success: true, installed: true, from_day: FUNDS_FROM_DAY, range: { from, to }, funds: list, totals: total(list.map((f) => f.figures)) });
});

adminServiceFundsRoutes.get('/funds/:id', async (c) => {
  const db = c.env.DB, id = c.req.param('id'), { from, to } = range(c.req.query('from'), c.req.query('to'));
  // No funds table: no fund by any id — the same answer as an unknown id on a migrated database.
  if (!(await serviceFundsInstalled(db))) throw notFound('الصندوق غير موجود');
  const fund = await db.prepare(`SELECT ${FUND_COLUMNS} FROM service_funds f WHERE f.id=?`).bind(id).first<Row>();
  if (!fund) throw notFound('الصندوق غير موجود');
  const [figures, days, byService, rules, services] = await Promise.all([
    fundFigures(db, from, to, id),
    db.prepare(`SELECT txn_day day,SUM(CASE WHEN amount_iqd>0 THEN amount_iqd ELSE 0 END) in_iqd,SUM(CASE WHEN amount_iqd<0 THEN amount_iqd ELSE 0 END) out_iqd,COUNT(*) moves
      FROM service_fund_transactions WHERE fund_id=?1 AND txn_day BETWEEN ?2 AND ?3 AND kind<>'allocation' GROUP BY txn_day ORDER BY txn_day`).bind(id, from, to).all<Row>(),
    db.prepare(`SELECT a.service_key,a.choice,COUNT(*) lines,SUM(a.qty) units,SUM(a.gross_iqd) gross_iqd,SUM(a.allocated_iqd) allocated_iqd
      FROM order_service_allocations a JOIN orders o ON o.id=a.order_id WHERE a.fund_id=?1 AND a.order_day BETWEEN ?2 AND ?3 AND o.status<>'cancelled'
      GROUP BY a.service_key,a.choice ORDER BY allocated_iqd DESC`).bind(id, from, to).all<Row>(),
    db.prepare(`SELECT ${RULE_COLUMNS} FROM service_fund_rule_versions r WHERE r.fund_id=? ORDER BY r.version DESC`).bind(id).all<Row>(),
    db.prepare('SELECT service_key FROM service_definitions WHERE fund_id=?').bind(id).all<Row>(),
  ]);
  return c.json({ success: true, installed: true, from_day: FUNDS_FROM_DAY, range: { from, to },
    fund: { ...fund, active: n(fund.active) === 1, services: (services.results ?? []).map((r) => s(r.service_key)), rule: (rules.results ?? [])[0] ?? null },
    figures: figures.get(id) ?? emptyFigures(), days: days.results ?? [], by_service: byService.results ?? [], rules: rules.results ?? [] });
});

export const TXN_PAGE = 100;
adminServiceFundsRoutes.get('/transactions', async (c) => {
  const db = c.env.DB, { from, to } = range(c.req.query('from'), c.req.query('to'));
  const fund = c.req.query('fund') || null, kind = c.req.query('kind') || null, order = (c.req.query('order') || '').trim().slice(0, 64) || null;
  if (kind && !(FUND_TXN_KINDS as readonly string[]).includes(kind) && kind !== 'refunds') throw badRequest('نوع الحركة غير معروف');
  const offset = Math.max(0, Math.min(100_000, Math.trunc(n(c.req.query('offset')))));
  if (!(await serviceFundsInstalled(db))) return c.json(notInstalled({ range: { from, to }, rows: [], total: 0, sum_iqd: 0 }));
  // `refunds` = refund and reversal together (the overview's «المسترجع» figure).
  const where = `t.txn_day BETWEEN ?1 AND ?2 AND t.kind<>'allocation' AND (?3 IS NULL OR t.fund_id=?3)
    AND (?4 IS NULL OR t.kind=?4 OR (?4='refunds' AND t.kind IN ('refund','reversal'))) AND (?5 IS NULL OR t.order_id=?5)`;
  const args = [from, to, fund, kind, order];
  const [rows, sum] = await Promise.all([
    db.prepare(`SELECT t.id,t.fund_id,t.kind,t.amount_iqd,t.order_id,t.order_item_id,t.allocation_id,t.service_key,t.event_key,t.reversal_of,t.txn_day,t.note,t.created_at,
        a.choice,a.package,a.qty,a.allocated_iqd,i.name_snapshot,u.name customer_name,o.status order_status
      FROM service_fund_transactions t LEFT JOIN order_service_allocations a ON a.id=t.allocation_id LEFT JOIN order_items i ON i.id=t.order_item_id
        LEFT JOIN orders o ON o.id=t.order_id LEFT JOIN users u ON u.id=o.user_id
      WHERE ${where} ORDER BY t.txn_day DESC,t.created_at DESC,t.id DESC LIMIT ${TXN_PAGE} OFFSET ?6`).bind(...args, offset).all<Row>(),
    db.prepare(`SELECT COUNT(*) total,COALESCE(SUM(t.amount_iqd),0) sum_iqd FROM service_fund_transactions t WHERE ${where}`).bind(...args).first<Row>(),
  ]);
  return c.json({ success: true, installed: true, range: { from, to }, rows: rows.results ?? [], total: n(sum?.total), sum_iqd: n(sum?.sum_iqd), offset, page: TXN_PAGE });
});

adminServiceFundsRoutes.get('/settings', async (c) => {
  const db = c.env.DB;
  if (!(await serviceFundsInstalled(db))) return c.json(notInstalled({ funds: [], definitions: [], rules: [] }));
  const [funds, defs, rules] = await Promise.all([
    db.prepare(`SELECT ${FUND_COLUMNS} FROM service_funds f ORDER BY f.sort,f.created_at`).all<Row>(),
    db.prepare('SELECT service_key,fund_id FROM service_definitions ORDER BY service_key').all<Row>(),
    db.prepare(`SELECT ${RULE_COLUMNS} FROM service_fund_rule_versions r ORDER BY r.fund_id,r.version DESC`).all<Row>(),
  ]);
  return c.json({ success: true, installed: true, from_day: FUNDS_FROM_DAY, funds: (funds.results ?? []).map((f) => ({ ...f, active: n(f.active) === 1 })),
    definitions: defs.results ?? [], rules: rules.results ?? [] });
});

const body = async (c: { req: { json: <T>() => Promise<T> } }): Promise<Row> => {
  try { const v = await c.req.json<Row>(); return v && typeof v === 'object' ? v : {}; } catch { throw badRequest('طلب غير صالح'); }
};
const name = (v: unknown, label: string) => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length < 1 || t.length > 80) throw badRequest(`${label}: اكتب اسمًا من 1 إلى 80 حرفًا`, 'BAD_FUND_NAME');
  return t;
};
const pct = (v: unknown, label: string) => {
  const x = Number(v);
  if (v === null || v === '' || v === undefined || !Number.isInteger(x) || x < 0 || x > 100) throw badRequest(`${label}: نسبة من 0 إلى 100`, 'BAD_FUND_RULE');
  return x;
};

/** A rule from a request: whole percents adding to 100, an optional fixed commission, the basis and who carries expenses. */
export function parseRule(raw: Row) {
  const employee_pct = pct(raw.employee_pct, 'الموظف'), levonis_pct = pct(raw.levonis_pct, 'Levonis'), reserve_pct = pct(raw.reserve_pct, 'الاحتياطي');
  if (employee_pct + levonis_pct + reserve_pct !== 100) throw badRequest('مجموع النسب يجب أن يكون 100', 'FUND_RULE_NOT_100');
  const fixedRaw = raw.employee_fixed_iqd;
  const employee_fixed_iqd = fixedRaw === null || fixedRaw === undefined || fixedRaw === '' ? null : Number(fixedRaw);
  if (employee_fixed_iqd !== null && (!Number.isSafeInteger(employee_fixed_iqd) || employee_fixed_iqd < 0 || employee_fixed_iqd > 100_000_000)) throw badRequest('العمولة الثابتة: عدد صحيح من 0', 'BAD_FUND_RULE');
  const basis = raw.basis === 'net' ? 'net' : raw.basis === 'gross' ? 'gross' : null;
  if (!basis) throw badRequest('الأساس: إجمالي أو صافي', 'BAD_FUND_RULE');
  const expenses_from = raw.expenses_from === undefined || raw.expenses_from === 'pool' ? 'pool' : raw.expenses_from === 'levonis_share' ? 'levonis_share' : null;
  if (!expenses_from) throw badRequest('المصاريف: من الصندوق أو من حصة Levonis', 'BAD_FUND_RULE');
  const approval_required = raw.approval_required === false || raw.approval_required === 0 ? 0 : 1;
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 300) : '';
  return { employee_pct, levonis_pct, reserve_pct, employee_fixed_iqd, basis, expenses_from, approval_required, note };
}

const ruleInsert = (db: D1Database, id: string, fundId: string, r: ReturnType<typeof parseRule>, actor: string, now: string) =>
  db.prepare(`INSERT INTO service_fund_rule_versions(id,fund_id,version,employee_pct,levonis_pct,reserve_pct,employee_fixed_iqd,basis,expenses_from,approval_required,note,effective_from,created_by,created_at)
    SELECT ?1,?2,COALESCE((SELECT MAX(version) FROM service_fund_rule_versions WHERE fund_id=?2),0)+1,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?11`)
    .bind(id, fundId, r.employee_pct, r.levonis_pct, r.reserve_pct, r.employee_fixed_iqd, r.basis, r.expenses_from, r.approval_required, r.note, now, actor);

adminServiceFundsRoutes.post('/funds', async (c) => {
  const actor = c.get('user')!, db = c.env.DB;
  await requireCapability(c.env, actor, 'accounting');
  if (!(await serviceFundsInstalled(db))) throw badRequest('تحديث صناديق الخدمات لم يطبق بعد', 'SERVICE_FUNDS_NOT_INSTALLED');
  const raw = await body(c);
  const names = { ar: name(raw.name_ar, 'الاسم بالعربية'), en: name(raw.name_en, 'English name'), ckb: name(raw.name_ckb, 'ناوی کوردی') };
  // The form's own request id makes a double tap one fund.
  const request = typeof raw.request_id === 'string' && /^[a-z0-9]{8,32}$/.test(raw.request_id) ? raw.request_id : null;
  if (!request) throw badRequest('request_id مطلوب', 'BAD_REQUEST_ID');
  const id = `sfund_c${request}`, code = `custom_${request.slice(0, 16)}`;
  const existing = await db.prepare('SELECT id FROM service_funds WHERE id=?').bind(id).first();
  if (existing) return c.json({ success: true, already: true, id });
  const now = new Date().toISOString();
  const rule = parseRule({ employee_pct: 0, levonis_pct: 100, reserve_pct: 0, basis: 'gross', note: 'custom fund' });
  const sort = n((await db.prepare('SELECT COALESCE(MAX(sort),100) m FROM service_funds').first<Row>())?.m) + 10;
  const audit = await auditStatements(db, actor.id, 'service_funds.fund_created', id, { code, names, rule });
  const already = (e: unknown) => /UNIQUE|PRIMARY KEY|constraint/i.test(e instanceof Error ? e.message : String(e));
  // Two taps at the same instant: the second meets the first's row and is the same fund.
  await db.batch([
    db.prepare(`INSERT INTO service_funds(id,code,kind,name_ar,name_en,name_ckb,active,sort,created_by,created_at) VALUES (?,?,'custom',?,?,?,1,?,?,?)`)
      .bind(id, code, names.ar, names.en, names.ckb, sort, actor.id, now),
    ruleInsert(db, `sfrule_c${request}_1`, id, rule, actor.id, now),
    ...audit.statements,
  ]).catch(async (e) => {
    if (already(e) && await db.prepare('SELECT 1 FROM service_funds WHERE id=?').bind(id).first()) return null;
    throw e;
  });
  return c.json({ success: true, already: false, id });
});

adminServiceFundsRoutes.post('/funds/:id/rules', async (c) => {
  const actor = c.get('user')!, db = c.env.DB, fundId = c.req.param('id');
  await requireCapability(c.env, actor, 'accounting');
  if (!(await serviceFundsInstalled(db))) throw badRequest('تحديث صناديق الخدمات لم يطبق بعد', 'SERVICE_FUNDS_NOT_INSTALLED');
  const fund = await db.prepare('SELECT id FROM service_funds WHERE id=?').bind(fundId).first();
  if (!fund) throw notFound('الصندوق غير موجود');
  const rule = parseRule(await body(c));
  const current = await db.prepare(`SELECT ${RULE_COLUMNS} FROM service_fund_rule_versions r WHERE r.fund_id=? ORDER BY r.version DESC LIMIT 1`).bind(fundId).first<Row>();
  // The same rule again is no new version.
  if (current && n(current.employee_pct) === rule.employee_pct && n(current.levonis_pct) === rule.levonis_pct && n(current.reserve_pct) === rule.reserve_pct
    && (current.employee_fixed_iqd === null ? null : n(current.employee_fixed_iqd)) === rule.employee_fixed_iqd && current.basis === rule.basis
    && current.expenses_from === rule.expenses_from && n(current.approval_required) === rule.approval_required && s(current.note) === rule.note)
    return c.json({ success: true, already: true, version: n(current.version) });
  const id = `sfrule_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`, now = new Date().toISOString();
  const audit = await auditStatements(db, actor.id, 'service_funds.rule_versioned', fundId, { from_version: current ? n(current.version) : null, rule });
  try { await db.batch([ruleInsert(db, id, fundId, rule, actor.id, now), ...audit.statements]); }
  catch (e) {
    // Two saves at once both took the next version number: the second is refused, the first stands.
    if (/UNIQUE/i.test(e instanceof Error ? e.message : String(e))) throw conflict('حُفظ إصدار آخر للتو؛ أعد فتح القاعدة', 'FUND_RULE_RACE');
    throw e;
  }
  const saved = await db.prepare('SELECT version FROM service_fund_rule_versions WHERE id=?').bind(id).first<Row>();
  return c.json({ success: true, already: false, id, version: n(saved?.version) });
});

// ═══════════════════════════════════════════════════════════════ stage 2: employee commissions

const commissionsOff = (extra: Row = {}) => ({ success: true, installed: false, ...extra });
const staffArg = (v: unknown) => { const t = typeof v === 'string' ? v.trim().slice(0, 60) : ''; return t || null; };

adminServiceFundsRoutes.get('/commissions', async (c) => {
  const db = c.env.DB;
  if (!(await commissionsInstalled(db))) return c.json(commissionsOff({ rows: [], total: 0, summaries: [], staff: [] }));
  const status = c.req.query('status') || null;
  if (status && status !== 'pending' && !(COMMISSION_STATUSES as readonly string[]).includes(status)) throw badRequest('حالة غير معروفة');
  const fromQ = c.req.query('from'), toQ = c.req.query('to');
  const r = fromQ || toQ ? range(fromQ, toQ) : null;
  const staff = staffArg(c.req.query('staff'));
  const [list, summaries, people] = await Promise.all([
    commissionRows(db, { staff_id: staff, status, fund_id: c.req.query('fund') || null, from: r?.from ?? null, to: r?.to ?? null, offset: Math.max(0, Math.min(100_000, Math.trunc(n(c.req.query('offset'))))) }),
    staffCommissionSummaries(db),
    db.prepare('SELECT id,name,active FROM finance_staff ORDER BY name').all<Row>(),
  ]);
  return c.json({ success: true, installed: true, from_day: FUNDS_FROM_DAY, rows: list.rows, total: list.total, summaries, staff: people.results ?? [], methods: PAYOUT_METHODS });
});

adminServiceFundsRoutes.get('/commissions/approvals', async (c) => {
  const db = c.env.DB;
  if (!(await commissionsInstalled(db))) return c.json(commissionsOff({ tasks: [] }));
  // Completed tasks of a bought service, on a live order, with no approval yet: the owner's queue.
  const tasks = (await db.prepare(`SELECT t.id,t.order_id,t.order_item_id,t.kind,t.done_at,t.result_note,i.name_snapshot product,o.status order_status,o.created_at order_created_at,
      a.allocated_iqd,(SELECT COUNT(*) FROM service_inspection_reports r WHERE r.task_id=t.id AND r.result='pass') pass_reports,
      (SELECT decision FROM service_task_reviews v WHERE v.task_id=t.id ORDER BY v.created_at DESC LIMIT 1) last_decision
    FROM order_service_tasks t JOIN order_service_allocations a ON a.order_item_id=t.order_item_id AND a.service_key=t.kind
      JOIN orders o ON o.id=t.order_id LEFT JOIN order_items i ON i.id=t.order_item_id
    WHERE t.status='done' AND t.work_status<>'overridden' AND o.status NOT IN ('cancelled','returned','refunded')
      AND NOT EXISTS (SELECT 1 FROM service_task_reviews v WHERE v.task_id=t.id AND v.decision='approved')
    ORDER BY t.done_at LIMIT 300`).all<Row>()).results ?? [];
  const ids = JSON.stringify(tasks.map((t) => t.id));
  const comms = (await db.prepare(`SELECT c.task_id,c.staff_id,s.name staff_name,c.share_kind,c.share_value,c.amount_iqd,c.pool_iqd,c.status FROM service_commissions c
      LEFT JOIN finance_staff s ON s.id=c.staff_id WHERE c.task_id IN (SELECT value FROM json_each(?)) AND c.status<>'reversed'`).bind(ids).all<Row>()).results ?? [];
  return c.json({ success: true, installed: true, tasks: tasks.map((t) => ({ ...t, commissions: comms.filter((x) => x.task_id === t.id) })) });
});

adminServiceFundsRoutes.post('/commissions/approve', async (c) => {
  const raw = await body(c);
  const ids = Array.isArray(raw.task_ids) ? raw.task_ids.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80) : [];
  if (!ids.length) throw badRequest('اختر مهمة واحدة على الأقل', 'NO_TASKS');
  const decision = raw.decision === 'rejected' ? 'rejected' : 'approved';
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 500) : '';
  return c.json({ success: true, results: await reviewTasks(c.env, c.get('user')!, ids, decision, note) });
});

adminServiceFundsRoutes.post('/commissions/payouts', async (c) => {
  const actor = c.get('user')!;
  await requireCapability(c.env, actor, 'pay');
  const raw = await body(c);
  const opId = typeof raw.operation_id === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(raw.operation_id) ? raw.operation_id : null;
  if (!opId) throw badRequest('operation_id مطلوب', 'BAD_OPERATION_ID');
  const amount = Number(raw.amount_iqd);
  if (!Number.isSafeInteger(amount) || amount < 1) throw badRequest('المبلغ: عدد صحيح موجب', 'BAD_AMOUNT');
  const method = (PAYOUT_METHODS as readonly unknown[]).includes(raw.method) ? (raw.method as PayoutMethod) : null;
  if (!method) throw badRequest('طريقة الدفع مطلوبة', 'BAD_METHOD');
  const reference = typeof raw.reference === 'string' ? raw.reference.trim().slice(0, 120) : '';
  if (method !== 'cash' && reference.length < 2) throw badRequest('اكتب مرجع التحويل', 'REFERENCE_REQUIRED');
  const staffId = staffArg(raw.staff_id);
  if (!staffId) throw badRequest('اختر الموظف', 'STAFF_REQUIRED');
  const day = dateValue(raw.payment_day, baghdadDay());
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 300) : '';
  return c.json({ success: true, ...(await payCommissions(c.env.DB, actor.id, { operation_id: opId, staff_id: staffId, amount_iqd: amount, method, reference, payment_day: day, note })) });
});

async function commissionStatement(db: D1Database, staffId: string, from: string, to: string) {
  const staff = await db.prepare('SELECT id,name FROM finance_staff WHERE id=?').bind(staffId).first<Row>();
  if (!staff) throw notFound('الموظف غير موجود');
  const [list, summaries] = await Promise.all([commissionRows(db, { staff_id: staffId, from, to, limit: 500 }), staffCommissionSummaries(db, staffId)]);
  const sum = summaries[0];
  return { staff_name: s(staff.name), from, to, rows: list.rows,
    summary: { earned_iqd: sum?.earned_iqd ?? 0, payable_iqd: sum?.payable_iqd ?? 0, pending_iqd: sum?.pending_iqd ?? 0, paid_iqd: sum?.paid_iqd ?? 0, reversed_iqd: sum?.reversed_iqd ?? 0 } };
}
/** An employee's commission statement as a workbook or a page to print (the owner: anyone's; /api/finance-earnings: his own). */
export async function commissionStatementFile(c: Context<AppContext>, staffId: string, kind: 'xlsx' | 'print', audience: CommissionAudience = 'owner') {
  const lang: ReportLang = c.req.query('lang') === 'en' ? 'en' : c.req.query('lang') === 'ckb' ? 'ckb' : 'ar';
  const from = dateValue(c.req.query('from'), FUNDS_FROM_DAY), to = dateValue(c.req.query('to'), baghdadDay());
  if (to < from) throw badRequest('الفترة غير صحيحة');
  if (!staffId || !(await commissionsInstalled(c.env.DB))) throw notFound('لا عمولات بعد');
  const st = await commissionStatement(c.env.DB, staffId, from, to), at = new Date();
  if (kind === 'xlsx') return xlsxResponse(xlsxWorkbook([commissionStatementSheet(st, lang, at, audience)]), `commissions-${staffId}-${from}-${to}`);
  asDocument(c);
  return c.html(commissionStatementHtml(st, lang, at, audience));
}
adminServiceFundsRoutes.get('/commissions/statement.xlsx', (c) => commissionStatementFile(c, staffArg(c.req.query('staff')) ?? '', 'xlsx'));
adminServiceFundsRoutes.get('/commissions/statement/print', (c) => commissionStatementFile(c, staffArg(c.req.query('staff')) ?? '', 'print'));
