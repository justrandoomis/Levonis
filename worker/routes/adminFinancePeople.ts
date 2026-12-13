import { staffActiveAt } from '../lib/financeEmploymentIntervals';
import { Hono, type Context } from 'hono';
import type { AppContext } from '../lib/types';
import { badRequest, conflict, forbidden, notFound, requireAdmin, str } from '../lib/http';
import { isOwner } from '../lib/adminScope';
import { requireCostRead } from '../lib/costAccess';
import { limitByMethod, limitInstead } from '../lib/ratelimit';
import { auditStatements } from '../lib/audit';
import { staffPeriodReport } from '../lib/financeParticipantReports';
import { financeRange, financeRangeArgs, inFinanceRangeSql } from '../lib/financeRange';
import { newId } from '../lib/crypto';
import { baghdadDay, dateValue, fence, journalPlan, periodOpen, requireCapability, whole } from '../lib/operations';
import { changeWithdrawalState, effectiveStaffCostSql, heldSourceSql, participantOverview, participantSources, participantSummary, participantAdvanceState, participantEntries, payWithdrawal, staffPaidSql, WITHDRAWAL_KINDS_SQL } from '../lib/financeParticipants';
import { withdrawalWallet } from '../lib/earningWallets';
import { applyWageAudit, continueWageAudit, readWageAudit, startWageAudit, wageAuditInstalled } from '../lib/wageAudit';
import { reconcileFinanceOrder } from '../lib/financeReconcile';
import { readRuleScope, type ScopedCostRule } from '../lib/financeRuleScopes';
import { employmentDate, publicReconciliation, queueStaffReconciliation, readStaff, readStaffReconciliation, staffDateEligible, updateStaffEmployment } from '../lib/financeEmployment';
import { effectiveWageRules, wageVersions } from '../lib/financeWageTimeline';
import { applyWageChange, previewWageChangePage, type WageChangeInput } from '../lib/financeWageChanges';
import { continueStaffReconciliation } from '../lib/financeStaffAccrual';
import { peopleFinance } from '../lib/personFinance';
import { latestSettlements, planStaffSettlement, settleStaffWages, settlementInvestors } from '../lib/staffSettlement';
import { settledCostSql, settlementInstalled } from '../lib/staffSettledSql';
import { ReadWave } from '../lib/readWave';

export const adminFinancePeopleRoutes = new Hono<AppContext>();
adminFinancePeopleRoutes.use('*',requireAdmin);
// THE DOOR (owner decision 2): payroll, withdrawals and profit are cost — the
// owner's alone, full-scope admins included. The rate limit runs before the
// guard, so a refused caller still spends budget.
//
// PAGING HAS ITS OWN BUCKET. The reconciliation runner POSTs one order per
// page to /reconcile; on the shared write budget a recalculation of more than
// 120 orders locked the owner out of every finance write until the hour
// turned. /reconcile and /recheck spend `finance-reconcile` INSTEAD of
// `finance-write` (registered before the door, so the door finds the write
// bucket already charged). A runner that still hits this limit stops quietly
// and leaves the rest to the cron (drainStaffReconciliations).
adminFinancePeopleRoutes.on('POST', ['/staff/:id/reconcile', '/staff/:id/recheck', '/audit/:run/continue'], limitInstead('finance-reconcile', 3600, ['finance-write']));
adminFinancePeopleRoutes.use('*', limitByMethod(['finance-read', 600], ['finance-write', 120]), requireCostRead);
const text=(v:unknown,max=200)=>str(v,'النص',{max,required:false})??'';
for(const action of ['preview','apply'] as const)adminFinancePeopleRoutes.post(`/rules/:id/${action}`,async c=>{
  const user=c.get('user')!;if(!isOwner(c.env,user))throw forbidden('تغيير الأجر والتسوية الرجعية للأدمن الرئيسي فقط');
  const body=await c.req.json<WageChangeInput>();
  if(action==='preview')return c.json({success:true,...await previewWageChangePage(c.env.DB,c.req.param('id'),body,user.id)});
  return c.json({success:true,...await applyWageChange(c.env.DB,c.req.param('id'),body,user.id,true)});
});
adminFinancePeopleRoutes.get('/staff/:id/history',async c=>{
  await requireCapability(c.env,c.get('user')!,'rules');
  const db=c.env.DB,id=c.req.param('id'),person=await readStaff(db,id);if(!person)throw notFound('الموظف غير موجود');
  const [periods,changes,adjustments,wages,advance]=await Promise.all([
    db.prepare('SELECT * FROM finance_wage_periods WHERE staff_id=? ORDER BY rule_id,starts_on DESC').bind(id).all(),
    db.prepare('SELECT v.*,u.name AS actor_name FROM finance_wage_versions v LEFT JOIN users u ON u.id=v.actor_id WHERE v.staff_id=? ORDER BY recorded_at DESC,revision DESC').bind(id).all(),
    db.prepare('SELECT a.*,c.order_id,c.rule_name FROM finance_cost_adjustments a JOIN finance_order_costs c ON c.id=a.cost_id WHERE c.staff_id=? ORDER BY a.created_at DESC LIMIT 200').bind(id).all(),
    participantSources(db,id,'staff'),participantAdvanceState(db,id,'staff')]);
  const account={summary:participantSummary(wages,advance.balance),entries:participantEntries(wages,false,advance.balance)};
  return c.json({success:true,staff:person,periods:periods.results??[],versions:changes.results??[],adjustments:adjustments.results??[],account});
});
adminFinancePeopleRoutes.get('/accounts',async(c)=>{
  await requireCapability(c.env,c.get('user')!,'rules');
  const q=text(c.req.query('q'),120).trim();
  const accounts=await c.env.DB.prepare(`SELECT id,name,email,role,admin_scope FROM users WHERE (?='' AND role='admin') OR (?<>'' AND (instr(lower(name||' '||email||' '||COALESCE(username,'')),lower(?))>0)) ORDER BY CASE WHEN role='admin' THEN 0 ELSE 1 END,name LIMIT 30`).bind(q,q,q).all();
  return c.json({success:true,accounts:accounts.results??[]});
});
adminFinancePeopleRoutes.get('/staff',async(c)=>{
  await requireCapability(c.env,c.get('user')!,'rules');
  const db=c.env.DB;
  // The page's four lists: one batch, one round trip (DECISIONS row 397).
  const wave=new ReadWave(db);
  const lists=[
    wave.all(db.prepare('SELECT s.*,u.name AS account_name,u.email AS account_email,u.role AS account_role FROM finance_staff s LEFT JOIN users u ON u.id=s.user_id ORDER BY s.active DESC,s.name')),
    wave.all(db.prepare('SELECT id,parent_id,name_ar,name_en FROM catalogs WHERE active=1 ORDER BY sort')),
    wave.all<ScopedCostRule&Record<string,unknown>>(db.prepare('SELECT r.*,s.name AS staff_name FROM finance_cost_rules r LEFT JOIN finance_staff s ON s.id=r.staff_id ORDER BY r.active DESC,r.name')),
    wave.all<import('../lib/financeEmployment').StaffReconciliation>(db.prepare('SELECT * FROM finance_staff_reconciliations'))] as const;
  wave.send();
  const [staff,catalogs,rules,jobs]=await Promise.all(lists);
  // The period, the cut-off earnings and the wage histories are independent reads beside each other, and every
  // employee's balance is read side by side (DECISIONS row 397); the answer is put together in the same order as before.
  const reportRange=financeRange(c.req.query());
  const [periods,cutoffRows,histories]=await Promise.all([staffPeriodReport(db,reportRange),db.prepare(`SELECT c.staff_id,COUNT(DISTINCT c.order_id) AS orders,MIN(date(o.delivered_at,'+3 hours')) AS first_day
    FROM finance_order_costs c JOIN finance_staff s ON s.id=c.staff_id JOIN orders o ON o.id=c.order_id
    WHERE c.state<>'reversed' AND c.amount_iqd>0 AND s.start_work_date IS NOT NULL AND date(o.delivered_at,'+3 hours')<=s.start_work_date
      AND c.amount_iqd+COALESCE((SELECT SUM(a.delta_iqd) FROM finance_cost_adjustments a WHERE a.cost_id=c.id),0)=0
    GROUP BY c.staff_id`).all<{staff_id:string;orders:number;first_day:string}>().then(r=>r.results??[]),wageVersions(db)]);
  const cutoffByStaff=new Map(cutoffRows.map(row=>[row.staff_id,{orders:row.orders,first_day:row.first_day}]));
  const currentRules=new Map<string,import('../lib/financeWageTimeline').EffectiveWageRule>();
  const balances=new Map<string,ReturnType<typeof participantSummary>>();
  const employees=(staff.results??[]).map(employee=>employee as unknown as import('../lib/financeEmployment').EmploymentStaff);
  for(const person of employees)for(const rule of effectiveWageRules(histories.filter(v=>v.staff_id===person.id),person,baghdadDay()))currentRules.set(rule.id,rule);
  const rr=(rules.results??[]).map(r=>{const current=currentRules.get(String(r.id));return current?{...r,...current,version:r.version}:r;}).map((r)=>({...r,scope:readRuleScope(r)??{catalog_ids:r.target_type==='catalog'?[r.target_id]:[],product_ids:r.target_type==='product'?[r.target_id]:[],excluded_product_ids:[]}}));
  const ids=[...new Set(rr.flatMap((r)=>[...r.scope.product_ids,...r.scope.excluded_product_ids]))];
  const [products,settled,balanceRows]=await Promise.all([
    ids.length?db.prepare('SELECT id,name,name_ar,name_en,sku FROM products WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all():Promise.resolve({results:[] as Record<string,unknown>[]}),
    // The latest wage settlement of every employee, linked or not, live or removed (the «تسوية الأجور» dialog's lower bound).
    latestSettlements(db,(staff.results??[]).map(s=>String(s.id))),
    Promise.all(employees.map(async person=>{
      const [sources,advance]=await Promise.all([participantSources(db,person.id,'staff'),participantAdvanceState(db,person.id,'staff')]);
      const balance=participantSummary(sources,advance.balance);
      balance.reconciliation_pending ||= (jobs.results??[]).some(job=>job.staff_id===person.id&&job.state!=='complete');
      return [person.id,balance] as const;
    }))]);
  for(const [id,balance] of balanceRows)balances.set(id,balance);
  return c.json({success:true,can_manage_staff:isOwner(c.env,c.get('user')!),staff:(staff.results??[]).map(s=>({...s,active:Number(staffActiveAt(s as unknown as import('../lib/financeEmployment').EmploymentStaff)),cutoff_earnings:cutoffByStaff.get(String(s.id))??null,balance:balances.get(String(s.id))??null,period:periods.get(String(s.id))??{earned_iqd:0,paid_iqd:0,adjustments_iqd:0,pending_costs:0},settlement:settled.get(String(s.id))??null})),catalogs:catalogs.results??[],rules:rr,scope_products:products.results??[],reconciliations:(jobs.results??[]).map(publicReconciliation)});
});
adminFinancePeopleRoutes.post('/staff',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'rules');if(!isOwner(c.env,actor))throw forbidden('تعديل الموظفين وتواريخهم للأدمن الرئيسي فقط');
  const b=await c.req.json<Record<string,unknown>>(),userId=text(b.user_id,100),db=c.env.DB;
  const account=await db.prepare('SELECT id,name,email FROM users WHERE id=?').bind(userId).first<{id:string;name:string;email:string}>();
  if(!account)throw badRequest('اختر حساب الموظف من القائمة');
  const existing=await db.prepare('SELECT id FROM finance_staff WHERE user_id=?').bind(userId).first<{id:string}>();
  if(existing)throw conflict(`الحساب مرتبط بموظف موجود؛ عدّل الموظف الحالي (${existing.id})`);
  const id=newId('staff'),name=text(b.name,120)||account.name||account.email,start=b.start_work_date===undefined?null:employmentDate(b.start_work_date),now=new Date().toISOString(),active=b.active===false?0:1;
  await db.batch([db.prepare('INSERT INTO finance_staff(id,name,role,user_id,start_work_date,active,inactive_periods_json) VALUES (?,?,?,?,?,?,?)').bind(id,name,text(b.role,120),userId,start,active,active?'[]':JSON.stringify([{from:now,to:null}])),
    db.prepare("INSERT INTO finance_staff_reconciliations(staff_id,revision,rules_json,actor_id,updated_at) VALUES (?,1,'[]',?,?)").bind(id,actor.id,now),
    ...(await auditStatements(db,actor.id,'finance.staff_linked',id,{user_id:userId})).statements]);
  return c.json({success:true,id,staff:await db.prepare('SELECT * FROM finance_staff WHERE id=?').bind(id).first(),reconciliation:publicReconciliation(await readStaffReconciliation(db,id))});
});
adminFinancePeopleRoutes.patch('/staff/:id',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'rules');if(!isOwner(c.env,actor))throw forbidden('تعديل الموظفين وتواريخهم للأدمن الرئيسي فقط');
  const b=await c.req.json<Record<string,unknown>>(),db=c.env.DB,id=c.req.param('id');
  return c.json({success:true,id,...await updateStaffEmployment(db,id,b,actor.id)});
});
adminFinancePeopleRoutes.delete('/staff/:id',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'rules');if(!isOwner(c.env,actor))throw forbidden('تعديل الموظفين وتواريخهم للأدمن الرئيسي فقط');
  return c.json({success:true,id:c.req.param('id'),...await updateStaffEmployment(c.env.DB,c.req.param('id'),{},actor.id,true)});
});
adminFinancePeopleRoutes.get('/staff/:id/reconcile',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'rules');if(!isOwner(c.env,actor))throw forbidden('تعديل الموظفين وتواريخهم للأدمن الرئيسي فقط');
  const job=await readStaffReconciliation(c.env.DB,c.req.param('id'));
  if(!job)throw notFound('لا توجد إعادة حساب لهذا الموظف');
  return c.json({success:true,reconciliation:publicReconciliation(job)});
});
adminFinancePeopleRoutes.post('/staff/:id/reconcile',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'rules');if(!isOwner(c.env,actor))throw forbidden('تعديل الموظفين وتواريخهم للأدمن الرئيسي فقط');
  const b=await c.req.json<Record<string,unknown>>();
  // Each order can reconcile several financial sources. Bound browser work
  // to one order; the durable cursor and cron own the remaining pages.
  return c.json({success:true,reconciliation:await continueStaffReconciliation(c.env,c.req.param('id'),b.revision===undefined?undefined:whole(b.revision,'الإصدار',1),1)});
});
adminFinancePeopleRoutes.post('/staff/:id/recheck',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'rules');if(!isOwner(c.env,actor))throw forbidden('إعادة فحص الاستحقاقات للأدمن الرئيسي فقط');
  const db=c.env.DB,id=c.req.param('id'),b=await c.req.json<Record<string,unknown>>();
  const person=await readStaff(db,id);if(!person)throw notFound('الموظف غير موجود');
  const expected=whole(b.revision,'نسخة الحساب',1),operation=str(b.operation_id,'رقم العملية',{min:8,max:80}),reason=str(b.reason,'سبب إعادة الفحص',{min:5,max:500});
  const operationId=`staff-recheck:${operation}`,prior=await readStaffReconciliation(db,id);
  if(prior?.operation_id===operationId){
    if(prior.revision!==expected+1||prior.reason!==reason)throw conflict('رقم إعادة الفحص مستخدم بمحتوى آخر');
    return c.json({success:true,already:true,reconciliation:publicReconciliation(prior)});
  }
  if(person.employment_version!==expected)throw conflict('تغيرت نسخة حساب الموظف؛ حدّث البيانات');
  if(prior&&prior.state!=='complete')return c.json({success:true,already:true,reconciliation:publicReconciliation(prior)});
  const statements=[...fence(db,'EXISTS(SELECT 1 FROM finance_staff WHERE id=? AND employment_version=?) AND NOT EXISTS(SELECT 1 FROM finance_staff_reconciliations WHERE staff_id=? AND state<>\'complete\')',[id,expected,id]),
    ...(await auditStatements(db,actor.id,'finance.staff_recheck_requested',id,{reason,operation_id:operation,previous_revision:expected})).statements];
  try{
    const reconciliation=await queueStaffReconciliation(db,id,actor.id,statements,true,undefined,{from:null,until:null,reason,operationId});
    return c.json({success:true,already:false,reconciliation});
  }catch(e){if(/CHECK constraint|UNIQUE constraint/.test(String(e)))throw conflict('تغير حساب الموظف أثناء بدء الفحص؛ حدّث البيانات');throw e;}
});
/** THE WAGE AUDIT (owner ruling 3, 2026-12-01; DECISIONS row 379; worker/lib/wageAudit.ts): a dry run first, page by
 * page; the owner approves each correction (or dismisses it); nothing moves money before that. Owner only. */
const ownerOnly=(c:Context<AppContext>)=>{if(!isOwner(c.env,c.get('user')!))throw forbidden('تدقيق الأجور للأدمن الرئيسي فقط');};
adminFinancePeopleRoutes.post('/staff/:id/audit',async c=>{
  ownerOnly(c);
  const b=await c.req.json<Record<string,unknown>>();
  return c.json({success:true,...await startWageAudit(c.env.DB,c.req.param('id'),str(b.operation_id,'رقم العملية',{min:8,max:80}),c.get('user')!.id)});
});
adminFinancePeopleRoutes.get('/staff/:id/audits',async c=>{
  ownerOnly(c);
  if(!await wageAuditInstalled(c.env.DB))return c.json({success:true,runs:[]});
  const runs=await c.env.DB.prepare('SELECT * FROM finance_wage_audit_runs WHERE staff_id=? ORDER BY created_at DESC LIMIT 20').bind(c.req.param('id')).all();
  return c.json({success:true,runs:runs.results??[]});
});
adminFinancePeopleRoutes.post('/audit/:run/continue',async c=>{ownerOnly(c);return c.json({success:true,run:await continueWageAudit(c.env.DB,c.req.param('run'))});});
adminFinancePeopleRoutes.get('/audit/:run',async c=>{ownerOnly(c);return c.json({success:true,...await readWageAudit(c.env.DB,c.req.param('run'))});});
adminFinancePeopleRoutes.post('/audit/:run/apply',async c=>{
  ownerOnly(c);
  const b=await c.req.json<Record<string,unknown>>();
  if(!Array.isArray(b.items)||b.items.length>200)throw badRequest('قائمة الملاحظات غير صحيحة');
  const items=b.items.map((x:Record<string,unknown>)=>({finding_id:str(x?.finding_id,'الملاحظة',{max:80}),action:x?.action==='dismiss'?'dismiss' as const:'approve' as const,net_overpayment:x?.net_overpayment===true}));
  return c.json({success:true,...await applyWageAudit(c.env.DB,c.req.param('run'),str(b.operation_id,'رقم العملية',{min:8,max:80}),items,c.get('user')!.id)});
});
/** WAGE SETTLEMENT (owner 2026-11-10; DECISIONS row 306): one agreed amount still
 * owed for every order an employee earned on before `through_day`
 * (worker/lib/staffSettlement.ts). `preview: true` answers what would change
 * and writes nothing; it also names the investors whose goods those orders sold
 * (a wage cut raises their profit). The owner's screen: WageSettlementDialog.tsx. */
adminFinancePeopleRoutes.post('/staff/:id/settle',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'pay');if(!isOwner(c.env,actor))throw forbidden('تسوية الأجور للأدمن الرئيسي فقط');
  const b=await c.req.json<Record<string,unknown>>(),id=c.req.param('id'),db=c.env.DB;
  const through=dateValue(b.through_day),owed=whole(b.owed_iqd,'المبلغ المتفق عليه',0);
  if(b.preview===true){const {lines:_lines,fingerprint:_fingerprint,...preview}=await planStaffSettlement(db,id,through,owed);return c.json({success:true,preview:{...preview,investors:await settlementInvestors(db,preview.order_changes)}});}
  const expected=b.expected_owed_before_iqd===undefined?undefined:Number(b.expected_owed_before_iqd);
  if(expected!==undefined&&!Number.isSafeInteger(expected))throw badRequest('الرصيد المتوقع غير صحيح');
  const operation=b.operation_id===undefined?undefined:str(b.operation_id,'operation_id',{min:8,max:80});
  return c.json({success:true,...await settleStaffWages(db,{staffId:id,throughDay:through,owedIqd:owed,reason:typeof b.reason==='string'?b.reason:'',actor:actor.id,expectedOwedBefore:expected,operationId:operation})});
});
/** «الأشخاص» — every person the owner pays, one picture each: capital, share,
 * profit and why any of it is held, return, wages, and the combined total
 * (worker/lib/personFinance.ts). The period adds what was earned in it. */
adminFinancePeopleRoutes.get('/people',async(c)=>{
  await requireCapability(c.env,c.get('user')!,'accounting');
  const range=financeRange(c.req.query());
  return c.json({success:true,range,people:await peopleFinance(c.env.DB,range.from||range.to?range:undefined)});
});
adminFinancePeopleRoutes.get('/accounts/:id/earnings',async(c)=>{
  await requireCapability(c.env,c.get('user')!,'pay');
  return c.json({success:true,...await participantOverview(c.env.DB,c.req.param('id'),{foldProfitShare:false})});
});
adminFinancePeopleRoutes.get('/withdrawals',async(c)=>{
  await requireCapability(c.env,c.get('user')!,'pay');
  const offset=whole(c.req.query('offset')??0,'الصفحة',0,100000),state=text(c.req.query('state'),20);
  const reportRange=financeRange(c.req.query()),args=[state,state,state,...financeRangeArgs(reportRange)];
  const filter=`(?='' OR (?='open' AND w.state IN('requested','approved','part_paid')) OR w.state=?) AND ${inFinanceRangeSql("date(w.created_at,'+3 hours')")}`;
  const [rows,totals]=await Promise.all([
    c.env.DB.prepare(`SELECT w.*,u.name AS user_name,u.email AS email,${WITHDRAWAL_KINDS_SQL} AS source_kinds FROM finance_withdrawals w JOIN users u ON u.id=w.user_id WHERE ${filter} ORDER BY CASE WHEN w.state IN ('requested','approved','part_paid') THEN 0 ELSE 1 END,w.created_at DESC,w.id LIMIT 100 OFFSET ?`).bind(...args,offset).all<Record<string,unknown>>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS count,COALESCE(SUM(w.amount_iqd),0) AS requested_iqd,COALESCE(SUM(w.paid_iqd),0) AS paid_iqd,COALESCE(SUM(CASE WHEN w.state IN('requested','approved','part_paid') THEN w.amount_iqd-w.paid_iqd ELSE 0 END),0) AS held_iqd FROM finance_withdrawals w WHERE ${filter}`).bind(...args).first()]);
  // WALLETS (DECISIONS row 379): each request says which wallet it draws on; a legacy one reads it from its allocations.
  const withdrawals=(rows.results??[]).map(({source_kinds,...w})=>({...w,wallet:withdrawalWallet(w as {wallet?:string|null;balance_type?:string},String(source_kinds??'').split(',').filter(Boolean))}));
  return c.json({success:true,withdrawals,totals,offset,range:reportRange});
});
for(const action of ['approve','reject'] as const)adminFinancePeopleRoutes.post(`/withdrawals/:id/${action}`,async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'pay');
  const b=await c.req.json<Record<string,unknown>>();
  return c.json({success:true,...await changeWithdrawalState(c.env.DB,c.req.param('id'),actor.id,action,undefined,text(b.note,500))});
});
adminFinancePeopleRoutes.post('/withdrawals/:id/pay',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'pay');
  const b=await c.req.json<Record<string,unknown>>();
  return c.json({success:true,...await payWithdrawal(c.env.DB,actor.id,c.req.param('id'),{
    id:str(b.operation_id,'رقم العملية',{min:8,max:80}),amount:b.amount_iqd===undefined?undefined:whole(b.amount_iqd,'المبلغ',1),reference:text(b.reference,300),receipt_url:text(b.receipt_url,2000),day:dateValue(b.day,baghdadDay()),
  })});
});
adminFinancePeopleRoutes.patch('/costs/:id',async(c)=>{
  const actor=c.get('user')!;await requireCapability(c.env,actor,'pay');
  const b=await c.req.json<Record<string,unknown>>(),amount=whole(b.amount_iqd,'المبلغ'),db=c.env.DB,id=c.req.param('id');
  const old=await db.prepare(`SELECT c.*,${effectiveStaffCostSql()} AS effective_iqd,${staffPaidSql()} AS paid_iqd,${heldSourceSql("'staff'",'c.id')} AS held_iqd FROM finance_order_costs c WHERE c.id=?`).bind(id).first<{state:string;effective_iqd:number|null;paid_iqd:number;held_iqd:number;staff_id:string|null;order_id:string}>();
  if(!old)throw notFound('الاستحقاق غير موجود');
  if(await settlementInstalled(db)&&await db.prepare(`SELECT ${settledCostSql('?',true)} AS settled`).bind(id).first<{settled:number}>().then(r=>!!r?.settled))throw conflict('هذا الأجر ضمن تسوية نهائية متفق عليها؛ لا يُعدّل');
  if(!['due','approved'].includes(old.state)||old.effective_iqd===null)throw conflict('الاستحقاق ينتظر تثبيت التكلفة أو تم عكسه');
  const employee=old.staff_id?await readStaff(db,old.staff_id):null;
  const delivery=await db.prepare('SELECT status,delivered_at FROM orders WHERE id=?').bind(old.order_id).first<{status:string;delivered_at:string|null}>();
  if(employee&&delivery&&!staffDateEligible(employee,delivery))throw conflict('الطلب خارج تاريخ استحقاق الموظف؛ عدّل تاريخ البداية أولًا');
  if(old.held_iqd>0 && amount<old.paid_iqd+old.held_iqd)throw conflict('المبلغ أقل من المسدد أو المحجوز للسحب؛ سوِّ طلب السحب أولًا');
  if(amount===old.effective_iqd){const reconciled=await reconcileFinanceOrder(db,old.order_id,{actor:actor.id});return c.json({success:true,already:true,reconciliation_pending:!reconciled.complete});}
  const adjustmentId=newId('wagefix'),day=baghdadDay(),delta=amount-old.effective_iqd;await periodOpen(db,day);
  const liability=old.staff_id?'2100':'2000';
  const lines=delta>0?[{account:'5100',debit:delta},{account:liability,credit:delta}]:[{account:liability,debit:-delta},{account:'5100',credit:-delta}];
  try{await db.batch([...(employee&&delivery?fence(db,'EXISTS(SELECT 1 FROM finance_staff WHERE id=? AND employment_version=? AND start_work_date IS ?) AND EXISTS(SELECT 1 FROM orders WHERE id=? AND status=? AND delivered_at IS ?)',[employee.id,employee.employment_version,employee.start_work_date,old.order_id,delivery.status,delivery.delivered_at]):[]),...fence(db,`EXISTS(SELECT 1 FROM finance_order_costs c WHERE c.id=? AND c.state=? AND ${effectiveStaffCostSql()}=? AND (${heldSourceSql("'staff'",'c.id')}=0 OR ${staffPaidSql()}+${heldSourceSql("'staff'",'c.id')}<=?))`,[id,old.state,old.effective_iqd,amount]),
    db.prepare('INSERT INTO finance_cost_adjustments(id,cost_id,delta_iqd,before_iqd,after_iqd,actor_id,adjustment_day,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(adjustmentId,id,delta,old.effective_iqd,amount,actor.id,day,new Date().toISOString()),
    ...journalPlan(db,{key:`staff-adjustment:${adjustmentId}`,day,title:old.staff_id?'تصحيح أجر هذا الطلب':'تصحيح تكلفة هذا الطلب',source:'finance_cost_adjustment',sourceId:adjustmentId,actor:actor.id},lines).statements,
    ...(await auditStatements(db,actor.id,'finance.staff_cost_adjusted',id,{before_iqd:old.effective_iqd,after_iqd:amount,order_id:old.order_id})).statements]);}
  catch(e){if(/CHECK constraint/.test(String(e)))throw conflict('تغير الاستحقاق أثناء الحفظ؛ حدّث الصفحة');throw e;}
  const reconciled=await reconcileFinanceOrder(db,old.order_id,{actor:actor.id,day});
  return c.json({success:true,reconciliation_pending:!reconciled.complete,amount_iqd:amount,carryforward_iqd:Math.max(0,old.paid_iqd-amount)});
});
