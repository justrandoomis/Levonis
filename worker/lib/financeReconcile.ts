import { reconcileStaffOrderCosts } from './financeParticipants';
import { isConfirmedOrderCost } from './financeLedger';
import { recognizeLateCosts, syncInvestorOrder } from './investorFinance';
import { recordFinancialFailure } from './financePostingErrors';
import { getOrderProfitBase, syncOrderWorkspaceAccounting } from './orderProfit';
import { reconcileEmploymentCutoff } from './financeEmployment';
import { baghdadDay } from './operations';
import { reverseCancelledSale } from './orderFinance';
import { syncOrderServiceFunds } from './serviceFunds';

/** A source mutation has already committed. Keep its financial projections
 * current, or retain a durable, operator-visible retry instead of losing it. */
export async function reconcileFinanceOrder(db:D1Database,orderId:string,opts:{actor?:string;day?:string}={}) {
  try {
    if(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lot_cost_adjustment_shares'").first())
      await recognizeLateCosts(db,orderId,opts.day,opts.actor);
    await reconcileEmploymentCutoff(db,orderId,opts.actor,opts.day);
    await reconcileStaffOrderCosts(db,orderId,opts);
    // One line's goods cost set by hand while another line of the order still waits
    // for its own (a second product of the order not priced yet): the settlement waits
    // too. The order's own cost warnings already show that line; it is not a failure.
    let workspacePending=false;
    try{await syncOrderWorkspaceAccounting(db,orderId,opts);}
    catch(e){if((e as {code?:string}).code!=='WORKSPACE_COGS_PENDING')throw e;workspacePending=true;}
    // A known cost is not proof that its expense reached the journal. Staff
    // rechecks deliberately skip native sale/COGS posting. Only a posted COGS
    // entry, a reconciled manual overlay or a genuine zero can clear this error.
    const basis=await getOrderProfitBase(db,orderId);
    // «صناديق الخدمات» (DECISIONS row 372): a collection, refund, cancel or delivery moves the order's service funds
    // here, from the same read. Never fatal: the minute tick (drainServiceFunds) finds the order by its fingerprint.
    try{await syncOrderServiceFunds(db,orderId,{basis,day:opts.day,actor:opts.actor});}
    catch(e){console.error('service_funds_sync_failed',orderId,e instanceof Error?e.message:String(e));}
    if(basis.order.status==='delivered' && basis.lines.length>0 && basis.lines.every((line)=>line.cogs_iqd!==null && isConfirmedOrderCost(line.cost_confidence)) &&
      await db.prepare("SELECT 1 FROM accounting_entries WHERE event_key=? AND state='posted'").bind(`sale:${orderId}`).first()) {
      const accounted=basis.lines.some(line=>line.cost_confidence==='manual_verified') || basis.totals.cogs_iqd===0 ||
        !!await db.prepare("SELECT 1 FROM accounting_entries WHERE event_key=? AND state='posted'").bind(`cogs:${orderId}`).first();
      if(accounted)await db.prepare('DELETE FROM finance_posting_errors WHERE event_key=?').bind(`cogs:${orderId}`).run();
      else await db.prepare('UPDATE finance_posting_errors SET message=? WHERE event_key=?')
        .bind('تكلفة البضاعة مثبتة، لكن قيد مصروفها المحاسبي لم يُرحّل؛ يعيد النظام محاولة الترحيل تلقائيًا.',`cogs:${orderId}`).run();
    }
    try {
      await syncInvestorOrder(db,orderId,opts);
    } catch(e) {
      if((e as {code?:string}).code!=='INVESTOR_PENDING')throw e;
      // Staff and workspace projections above succeeded. Missing investor
      // evidence is a durable pending state, not a failure of every employee.
      await recordFinancialFailure(db,orderId,'investor-pending',e);
      await db.prepare('DELETE FROM finance_posting_errors WHERE event_key=?').bind(`investor:${orderId}`).run();
      return {complete:false,staff_complete:true,pending:true};
    }
    await db.prepare('DELETE FROM finance_posting_errors WHERE event_key IN (?,?)').bind(`investor:${orderId}`,`investor-pending:${orderId}`).run();
    // An order that lost its delivery (DECISIONS rows 307-308) has no delivery
    // posting or sale cost left to wait for: its wages and investor shares are
    // settled above. Left behind, those markers would hold its employees' rows
    // and a loss-sharing agreement's whole capital for ever. A re-delivery
    // records them again if they still hold; the status is asked again at the
    // delete, so one landing meanwhile keeps the markers it wrote.
    // Cancelled, the sale and its goods cost are reversed like a return (DECISIONS row 318), with the cuts above.
    if(basis.order.status!=='delivered'&&basis.order.delivered_at){
      await db.prepare(`DELETE FROM finance_posting_errors WHERE event_key IN (?1,?2)
        AND EXISTS(SELECT 1 FROM orders WHERE id=?3 AND status<>'delivered' AND delivered_at IS NOT NULL)`).bind(`delivered:${orderId}`,`cogs:${orderId}`,orderId).run();
      if(basis.order.status==='cancelled')await reverseCancelledSale(db,orderId,opts.day??baghdadDay(),opts.actor);
    }
    return workspacePending?{complete:false,staff_complete:true,pending:true}:{complete:true,staff_complete:true,pending:false};
  }catch(e){
    await recordFinancialFailure(db,orderId,'investor',e);
    return {complete:false,staff_complete:false,pending:false};
  }
}
