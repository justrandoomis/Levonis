import { isConfirmedOrderCost } from './financeLedger';
import { conflict, notFound } from './http';
import { newId } from './crypto';
import { auditStatements } from './audit';
import { baghdadDay, fence, periodOpen, whole } from './operations';
import { applyProfitAdjustment, getOrderProfitBase, getOrderProfitBases, planProfitAdjustment, planWorkspaceAccounting, profitSourceFingerprint, type OrderProfitBase, type ProfitAdjustment, type ProfitField, type ProfitLine } from './orderProfit';
import { reconcileFinanceOrder } from './financeReconcile';

/**
 * THE PER-ORDER CORRECTION, shared by the order sheet, «التكاليف الناقصة» and the saved
 * product costs (DECISIONS row 370): moved out of worker/routes/adminFinanceWorkspace.ts
 * unchanged, so a product save can confirm a line through the very same write.
 */
const s=(v:unknown)=>String(v??''),n=(v:unknown)=>Number(v??0);
/** The pieces a line's goods cost covers: the ones the customer kept (a return put back in stock is not a cost of the sale). */
export const keptQty=(l:ProfitLine)=>Math.max(0,n(l.qty)-n(l.restocked_qty));
export const isPreorder=(order:Record<string,unknown>)=>s(order.shipping_type).startsWith('preorder_');
/**
 * What a price per piece typed for one line may write (review 2026-11-11), asked of the
 * order as it is now: 'skip' a line priced meanwhile; refuse a line with pieces from a
 * stock batch, a pre-order line and a line whose kept pieces changed since they were read.
 */
export function missingCostCheck(current:OrderProfitBase,lineId:string,costQty:number):'skip'|void{
  const line=current.lines.find((l)=>l.id===lineId);if(!line)throw notFound('Order line not found');
  if(isConfirmedOrderCost(line.cost_confidence))return 'skip';
  if((line.allocations??[]).length>0)throw conflict('بعض قطع هذا البند من دفعة مخزون؛ ثبّت تكلفته من الطلب نفسه','MISSING_COST_HAS_STOCK');
  // A pre-order's batch brings its actual cost («اربط بالدفعة الواصلة»); a typed price would stay over it.
  if(isPreorder(current.order))throw conflict('هذا البند من طلب مسبق؛ اربط دفعته الواصلة من الطلب نفسه لتُحسب تكلفته الفعلية','MISSING_COST_PREORDER');
  if(keptQty(line)!==costQty)throw conflict('تغيّرت قطع هذا البند منذ فُتحت القائمة؛ حدّثها وراجعها','MISSING_COST_LINE_CHANGED');
}
/** Re-plans the order's wages, investor shares and journal after a correction; true while something still waits. */
export async function reconcileWorkspace(db:D1Database,id:string,actor:string,day:string){
  const result=await reconcileFinanceOrder(db,id,{actor,day});
  if(result.complete)await db.prepare('DELETE FROM finance_posting_errors WHERE event_key=?').bind(`workspace-reconciliation:${id}`).run();
  return !result.complete;
}
/**
 * One per-order correction (a goods cost, a fee, …): replay-safe by operation id,
 * versioned, fenced against a source change, posted and audited. `check` sees the
 * order as it is now, before anything is planned: it may refuse, or answer 'skip'.
 */
export async function writeAdjustment(db:D1Database,actor:string,input:{id:string;field:ProfitField;value:number;lineId:string|null;operationId:string;version?:unknown;check?:(current:OrderProfitBase)=>'skip'|void}){
  const {id,field,value,lineId,operationId}=input;
  const old=await db.prepare('SELECT * FROM finance_order_adjustments WHERE operation_id=?').bind(operationId).first<ProfitAdjustment&{actor_id:string}>();
  if(old){if(old.order_id!==id||old.field!==field||old.order_item_id!==lineId||old.new_value_iqd!==value||old.actor_id!==actor)throw conflict('رقم العملية مستخدم لتعديل آخر');return {already:true,skipped:false,accounting_pending:false};}
  const source=await profitSourceFingerprint(db,id);
  const [current,plain]=await Promise.all([getOrderProfitBase(db,id),getOrderProfitBases(db,[id],{skipAdjustments:true})]);
  if(current.order.seller_type!=='levonis')throw notFound('Order not found');
  if(['cancelled','returned'].includes(s(current.order.status)))throw conflict('لا يمكن تعديل طلب ملغى');
  const expected=input.version===undefined?current.version:whole(input.version,'نسخة الحساب');
  if(expected!==current.version)throw conflict('تغيرت نسخة الحساب؛ حدّث الطلب');
  if(input.check?.(current)==='skip')return {already:false,skipped:true,accounting_pending:false};
  const plan=planProfitAdjustment(current,lineId,field,value),next=current.version+1,now=new Date().toISOString(),day=baghdadDay();await periodOpen(db,day);
  const before=JSON.stringify(current),after=JSON.parse(before) as OrderProfitBase;
  const revision:ProfitAdjustment={order_id:id,order_item_id:lineId,field,version:next,old_value_iqd:plan.previous,new_value_iqd:value,allocations_json:JSON.stringify(plan.allocations)};
  applyProfitAdjustment(after,revision);
  const posting=await planWorkspaceAccounting(db,plain[0],after,{actor,day});
  const adjustmentId=newId('profitfix');
  try{await db.batch([
    ...fence(db,`(${source.sql.replace(/\?1/g,'?2')})=? AND COALESCE((SELECT version FROM finance_order_versions WHERE order_id=?),0)=?`,[id,source.value,id,expected]),
    db.prepare('INSERT INTO finance_order_versions(order_id,version) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET version=excluded.version').bind(id,next),
    ...posting.statements,
    db.prepare('INSERT INTO finance_order_adjustments(id,operation_id,order_id,order_item_id,field,old_value_iqd,new_value_iqd,delta_iqd,version,actor_id,created_at,journal_id,allocations_json,before_json,after_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(adjustmentId,operationId,id,lineId,field,plan.previous,value,plan.delta,next,actor,now,posting.journalIds[0]??null,revision.allocations_json,before,JSON.stringify(after)),
    db.prepare('INSERT INTO finance_order_calculations(order_id,version,snapshot,actor_id,created_at) VALUES (?,?,?,?,?)').bind(id,next,JSON.stringify(after),actor,now),
    ...(await auditStatements(db,actor,'finance.order_adjusted',id,{field,line_id:lineId,before:plan.previous,after:value,version:next,operation_id:operationId})).statements]);}
  catch(e){if(/CHECK constraint|UNIQUE constraint/.test(String(e)))throw conflict('تغير الطلب أثناء الحفظ؛ حدّث الحساب وأعد المحاولة');throw e;}
  return {already:false,skipped:false,accounting_pending:posting.pending};
}
