import { investmentLegacy } from '../lib/investmentLegacy';
import { Hono } from 'hono';
import type { AppContext } from '../lib/types';
import { badRequest, requireAuth, requireMainHost, str } from '../lib/http';
import { rateLimit } from '../lib/ratelimit';
import { whole } from '../lib/operations';
import { changeWithdrawalState, participantOverview, requestWithdrawal } from '../lib/financeParticipants';
import { commissionRows, commissionsInstalled, staffCommissionSummaries } from '../lib/serviceCommissions';
import { commissionStatementFile } from './adminServiceFunds';

export const financeEarningsRoutes = new Hono<AppContext>();
financeEarningsRoutes.use('*', requireMainHost, requireAuth);
financeEarningsRoutes.get('/eligibility',async(c)=>{
  const db=c.env.DB,id=c.get('user')!.id;
  const staff=await db.prepare('SELECT 1 FROM finance_staff WHERE user_id=? LIMIT 1').bind(id).first();
  const installed=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='investment_contracts'").first();
  const profiles=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='investment_profiles'").first();
  const registered=profiles?await db.prepare("SELECT 1 FROM investment_profiles WHERE user_id=?").bind(id).first():null;
  const investor=registered||(installed?await db.prepare('SELECT 1 FROM investment_contracts WHERE user_id=? LIMIT 1').bind(id).first():null);
  return c.json({success:true,eligible:!!staff||!!investor,staff:!!staff,investor:!!investor});
});
financeEarningsRoutes.get('/legacy',async c=>c.json({success:true,...await investmentLegacy(c.env.DB,c.get('user')!.id)}));
financeEarningsRoutes.get('/', async (c) => c.json({ success:true,...await participantOverview(c.env.DB,c.get('user')!.id) }));
financeEarningsRoutes.post('/withdrawals', async (c) => {
  await rateLimit(c,'finance-earnings-withdrawal',10,3600);
  const b=await c.req.json<Record<string,unknown>>();
  const type=b.balance_type??'earnings';
  if(type!=='earnings'&&type!=='capital'&&type!=='all')throw badRequest('اختر أرباحًا أو رأس مال مستردًا');
  // WALLETS (DECISIONS row 379): the work wallet or the investor wallet, never both in one request.
  let wallet:'work'|'investor'|undefined;
  if(b.wallet==='work'||b.wallet==='investor')wallet=b.wallet;
  else if(b.wallet!==undefined&&b.wallet!==null)throw badRequest('اختر محفظة العمل أو محفظة الاستثمار');
  return c.json({success:true,...await requestWithdrawal(c.env,c.get('user')!.id,
    str(b.operation_id,'رقم العملية',{min:8,max:80}),whole(b.amount_iqd,'مبلغ السحب',1),type,wallet)});
});
financeEarningsRoutes.post('/withdrawals/:id/cancel',async(c)=>{
  await rateLimit(c,'finance-earnings-cancel',30,3600);
  return c.json({success:true,...await changeWithdrawalState(c.env.DB,c.req.param('id'),c.get('user')!.id,'cancel',c.get('user')!.id)});
});

/**
 * «عمولاتي» — the employee's own service commissions (stage 2; DECISIONS row 373): earned, payable, pending, paid,
 * reversed, per service, the completed tasks and the history — ONLY his own (the staff record linked to this account;
 * no staff id is ever taken from the request), never another employee's.
 */
async function ownStaff(db: D1Database, userId: string) {
  return db.prepare('SELECT id,name FROM finance_staff WHERE user_id=? LIMIT 1').bind(userId).first<{ id: string; name: string }>();
}
financeEarningsRoutes.get('/commissions', async (c) => {
  const db = c.env.DB, me = await ownStaff(db, c.get('user')!.id);
  if (!me || !(await commissionsInstalled(db))) return c.json({ success: true, staff: false, summary: null, rows: [] });
  const [summaries, list] = await Promise.all([staffCommissionSummaries(db, me.id), commissionRows(db, { staff_id: me.id, limit: 200 })]);
  // The pool and the base of a task are the shop's figures; the employee sees his own share and its money.
  const rows = list.rows.map((r) => ({ id: r.id, order_id: r.order_id, product: r.product, service_key: r.service_key, share_kind: r.share_kind, share_value: r.share_value,
    amount_iqd: r.accrued_iqd ?? r.amount_iqd, paid_iqd: r.paid_iqd, status: r.status, done_at: r.done_at, order_created_at: r.order_created_at }));
  return c.json({ success: true, staff: true, name: me.name, summary: summaries[0] ?? null, rows, total: list.total });
});
financeEarningsRoutes.get('/commissions/statement.xlsx', async (c) => {
  const me = await ownStaff(c.env.DB, c.get('user')!.id);
  if (!me) throw badRequest('هذا الحساب غير مرتبط بموظف');
  return commissionStatementFile(c, me.id, 'xlsx', 'employee');
});
financeEarningsRoutes.get('/commissions/statement/print', async (c) => {
  const me = await ownStaff(c.env.DB, c.get('user')!.id);
  if (!me) throw badRequest('هذا الحساب غير مرتبط بموظف');
  return commissionStatementFile(c, me.id, 'print', 'employee');
});
