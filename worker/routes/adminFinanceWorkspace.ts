import { systemSourceSql } from '../lib/systemExpenses';
import { participantReport } from '../lib/financeParticipantReports';
import { hasUnknownRefund, isConfirmedOrderCost } from '../lib/financeLedger';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { badRequest, conflict, HttpError, notFound, requireAdmin, str, unavailable } from '../lib/http';
import { canViewCost, isOwner } from '../lib/adminScope';
import { requireCostRead } from '../lib/costAccess';
import { limitByMethod, limitInstead } from '../lib/ratelimit';
import { newId } from '../lib/crypto';
import { audit, auditStatements } from '../lib/audit';
import { baghdadDay, dateValue, decimal, fence, periodOpen, requireCapability, whole } from '../lib/operations';
import { serverMessage } from '@levonis/contracts/costRefusals';
import { planExpenseAccounting } from '../lib/expenseAccounting';
import { addOwnerPromotions, applyOwnerPromotions, getOrderProfitBase, getOrderProfitBases, monthlyPromotionShares, ownerPromotionMonths, PromotionMemo, profitFields, reverseLikeAReturn, saleReversalOf, spread, workspaceInstalled, type OrderProfitBase, type ProfitField, type ProfitLine } from '../lib/orderProfit';
import { investorFinanceInstalled, investorOrderSplit, ordersInvestorResultsSql } from '../lib/investorFinance';
import { isPreorder, keptQty, missingCostCheck, reconcileWorkspace, writeAdjustment } from '../lib/financeOrderAdjustment';
import { savedCostCandidate, savedUnitCosts } from '../lib/financeSavedCosts';
import { enrichOrderProfitReview } from '../lib/orderProfitReview';
import { enrichOrderCostProjections } from '../lib/orderCostProjection';
import { reportAdjustments, type ReportAdjustments } from '../lib/financeReportOverlay';
import { loadUsdRateSteps, usdRateAt, type UsdRateSteps } from '../lib/fx/historyRate';
import { ADDITIVE_IQD_FIELDS, baghdadDayStart, batchCogsCents, centsOf, chartCents, expenseCompositionCents, iqdToCents, instantOf, rederive, sumCents, type Cents } from '../lib/financeUsdDisplay';
import { loadLotUsdRates } from '../lib/batchSnapshot';
import { runFinanceChecks, settlement2990Statement } from '../lib/financeChecks';
import { readRecomputeSummary } from '../lib/financeRecompute';
import { xlsxResponse, xlsxWorkbook } from '../lib/xlsx';
import { ordersReportHtml, ordersReportWorkbook, productsOf, type ReportLang } from '../lib/financeOrdersReport';
import { staffPaymentStatement, staffStatementHtml, staffStatementSheet, withdrawalSheets, withdrawalStatement, withdrawalStatementHtml } from '../lib/financeStatements';
import { asDocument } from '../lib/securityPolicy';
import { financeOrderFields } from '../lib/financeOrderFields';
import { courierInstalled, courierOverview, courierRemittance, MAX_REMITTANCE_PARCELS, reconcileRemittance, recordRemittance, undoRemittance } from '../lib/courierCollections';
import { CLOSED_MONTHS_SQL, EXPENSE_ROW_LIMIT, EXPENSE_ROWS_SQL, isGeneralKind, periodExpenses, PROMOTION_HISTORY_LIMIT, PROMOTION_HISTORY_SQL } from '../lib/financeExpenseKinds';
import { printerBreakdown, serviceClaimsSummary, serviceIncomeDays } from '../lib/printerFinance';
import { PRINTER_PART_FROM_DAY, printerPartRuleApplies } from '../lib/printerPart';
import { isSchemaMissing } from '../lib/membershipBenefits';
import { confirmDeliveryMark, pendingDeliveryMarks } from '../lib/deliveryMarks';
import { ReadWave } from '../lib/readWave';
import { blockingClosedMonths, FREEZE_KEY, freezeValueOn, freezeState, restartSweep, storeCost, SWEEP_STATEMENT_CAP, SWEPT_KEY, freezeView, frozenHeadline, HEADLINE_FIELDS, listSnapshots, missingClosedMonths, monthRange, nextMonth, ORDER_FIELDS, pick, runCloseSnapshots, setFreeze, snapshotFailures, sweepClosedLines, writeBaseline, type BookLine, type CloseRunResult, type ComputeMonth, type SweepResult } from '../lib/closedBooks';
import { D1BudgetExceeded, scopedCountingD1 } from '../lib/d1Count';
import { approveCorrections, declineCorrection, listCorrections, ownerInbox, profitEffect } from '../lib/correctionsDesk';
import { moneyAuthority } from '../lib/moneyAuthority';
import { peopleFinance } from '../lib/personFinance';

type Row=Record<string,unknown>;
const n=(v:unknown)=>Number(v??0),s=(v:unknown)=>String(v??'');
const text=(v:unknown,max=200)=>str(v,'النص',{max,required:false})??'';
export const adminFinanceWorkspaceRoutes=new Hono<AppContext>();
adminFinanceWorkspaceRoutes.use('*',requireAdmin);
// «التكاليف الناقصة» prices one line per request: on the shared write budget (120 an
// hour, per user, shared by every finance router) a long list would lock the owner out
// of withdrawals, payments, expenses and closing a period until the hour turned. It
// spends its own bucket INSTEAD (registered before the door, as the staff reconcile).
adminFinanceWorkspaceRoutes.on('POST','/missing-costs/lines',limitInstead('finance-missing-costs',600,['finance-write']));
// THE DOOR (owner decision 2): payroll, withdrawals and profit are cost — the
// owner's alone, full-scope admins included. The rate limit runs before the
// guard, so a refused caller still spends budget.
adminFinanceWorkspaceRoutes.use('*', limitByMethod(['finance-read', 600], ['finance-write', 120]), requireCostRead);
adminFinanceWorkspaceRoutes.use('*',async(c,next)=>{
  if(!await workspaceInstalled(c.env.DB))throw unavailable('تحديث مساحة العمل المالية لم يطبق بعد');
  await next();
});
function range(fromValue?:string,toValue?:string){
  const today=baghdadDay(),from=dateValue(fromValue,`${today.slice(0,7)}-01`),to=dateValue(toValue,today);
  const days=(Date.parse(to)-Date.parse(from))/86400000;
  if(days<0||days>365)throw badRequest('اختر فترة لا تتجاوز سنة');
  return {from,to};
}
const sumFields=['net_goods_iqd','retained_revenue_iqd','cogs_iqd','gross_profit_iqd','shipping_income_iqd','cod_tax_iqd','direct_cost_iqd','wages_iqd','materials_iqd','manual_direct_iqd','courier_fee_iqd','payment_fee_iqd','contribution_profit_iqd','profit_basis_iqd','promotion_iqd','investor_iqd','owner_net_iqd','coupon_iqd','price_protection_iqd','trade_in_credit_iqd','trade_in_credit_returned_iqd','net_after_report_adjustments_iqd','refunded_iqd','refund_iqd','collected_iqd','collection_difference_iqd','pending_costs','unknown_lines','units','services_profit_iqd'];
function sumRows(rows:Row[]):Row {
  const totals:Row={};
  for(const key of sumFields)totals[key]=rows.some((r)=>r[key]===null)?null:rows.reduce((v,r)=>v+n(r[key]),0);
  return totals;
}
/**
 * WHAT IS MISSING (owner 2026-11-10: «الحساب يحتاج مراجعة fix all them»).
 * Every delivered line whose goods cost is not confirmed (FIFO from a priced
 * stock batch, verified by the owner, or a recorded pre-cut-over snapshot):
 * the sale-time estimate, if any, is only a hint — the owner confirms a price.
 * `cost_qty` is what a line's goods cost covers: the pieces the customer kept
 * (a return put back in stock is not a cost of this sale). `stock_qty` counts
 * pieces that came from a stock batch, and `preorder` marks a pre-order line
 * whose batch is not linked yet: both are priced in their order (a linked batch
 * brings the actual cost), never from the list.
 */
type MissingCostLine={order_id:string;version:number;delivered_at:string|null;customer_name:string|null;line_id:string;product_id:string|null;name:string;option:string|null;color:string|null;qty:number;restocked_qty:number;cost_qty:number;stock_qty:number;preorder:boolean;confidence:string;estimate_unit_iqd:number|null;cogs_iqd:number|null};
function missingCostLines(bases:OrderProfitBase[]):MissingCostLine[]{
  return bases.flatMap((b)=>b.lines.filter((l)=>!isConfirmedOrderCost(l.cost_confidence)).map((l)=>({order_id:b.order_id,version:b.version,delivered_at:b.order.delivered_at==null?null:s(b.order.delivered_at),customer_name:b.order.customer_name==null?null:s(b.order.customer_name),
    line_id:l.id,product_id:l.product_id??null,name:s(l.name_snapshot),option:l.option_snapshot==null?null:s(l.option_snapshot),color:l.color_snapshot==null?null:s(l.color_snapshot),qty:n(l.qty),restocked_qty:n(l.restocked_qty),cost_qty:keptQty(l),
    stock_qty:(l.allocations??[]).reduce((v,a)=>v+n(a.qty),0),preorder:isPreorder(b.order),confidence:s(l.cost_confidence),
    estimate_unit_iqd:typeof l.estimated_cost_iqd==='number'?l.estimated_cost_iqd:null,cogs_iqd:l.cogs_iqd==null?null:n(l.cogs_iqd)})));
}
/**
 * The orders whose every amount is known, and their share of the period's revenue.
 * General expenses and an unallocated promotion belong to the whole period, so the
 * complete orders carry only that share of them, never all of it. By revenue, not
 * by sold units: many cheap pieces (magnets) must not shift the overhead onto the
 * few dear ones and make a period that is a loss look like a profit (review 2026-11-11).
 */
/** An order whose every amount is known: «known», the statement's «محسوبة» column, the order list's state and the CSV all ask this one question. */
const isComplete=(b:OrderProfitBase)=>b.totals.owner_net_iqd!=null&&b.totals.profit_basis_iqd!=null;
function completeOrders(bases:OrderProfitBase[]){
  const complete=bases.filter(isComplete);
  const revenue=(rows:OrderProfitBase[])=>rows.reduce((v,b)=>v+Math.max(0,n(b.totals.retained_revenue_iqd)+n(b.totals.shipping_income_iqd)+n(b.totals.cod_tax_iqd)),0);
  const units=(rows:OrderProfitBase[])=>rows.reduce((v,b)=>v+n(b.totals.units),0);
  const allRevenue=revenue(bases),allUnits=units(bases);
  return {complete,share:allRevenue>0?revenue(complete)/allRevenue:allUnits>0?units(complete)/allUnits:bases.length?complete.length/bases.length:0};
}
/**
 * A complete order rests on confirmed costs only when every line's goods cost is
 * (FIFO from a priced batch, owner-verified, or a recorded snapshot); otherwise at
 * least one line still counts the sale-time estimate. The owner keeps estimates in
 * the net, always labelled (2026-11-11, DECISIONS row 313), so the two are told apart.
 */
const restsOnConfirmedCosts=(b:OrderProfitBase)=>b.lines.every((l)=>isConfirmedOrderCost(l.cost_confidence));
const orderRevenue=(b:OrderProfitBase)=>Math.max(0,n(b.totals.retained_revenue_iqd)+n(b.totals.shipping_income_iqd)+n(b.totals.cod_tax_iqd));
/**
 * The confirmed orders' part of the complete orders' overhead: by revenue, as the overhead
 * itself is shared, in dinars and in cents alike. The estimated part is the remainder, so
 * the two always add up to the known net exactly.
 */
function confirmedOverheadOf(complete:OrderProfitBase[],overhead:number){
  const revenue=complete.reduce((v,b)=>v+orderRevenue(b),0),confirmed=complete.filter(restsOnConfirmedCosts);
  return revenue>0?Math.round(overhead*confirmed.reduce((v,b)=>v+orderRevenue(b),0)/revenue):complete.length?Math.round(overhead*confirmed.length/complete.length):0;
}
/**
 * The one thing an incomplete order waits for — the statement's «تنتظر» column and the overview's banner say it
 * (redesign step 3). First match wins, in the order the owner fixes them: a purchase price; a wage that waits for
 * the goods cost; an investor share that waits for its cash or a confirmed cost; a refund amount. An investor share
 * held by a posting error waits for no cash and no price, so it is a line to review (independent review, 2026-11-11).
 * A goods cost that is unknown only because a piece RETURNED TO STOCK has no known cost (the line's own cost is confirmed)
 * is no missing purchase price: «التكاليف الناقصة» does not list it, so it waits for that cost in the order itself
 * (`return_cost`, the independent review of step 4).
 */
export type WaitReason='no_price'|'return_cost'|'wage_waits_cost'|'investor_waits'|'refund_unknown'|'other';
/** A line with no goods cost because its own price is not known — what «التكاليف الناقصة» lists — not a returned piece's. */
const noPrice=(l:ProfitLine)=>l.cogs_iqd===null&&!isConfirmedOrderCost(l.cost_confidence);
export function waitReason(b:OrderProfitBase,postingErrors:ReadonlySet<string>=new Set()):WaitReason{
  if(b.lines.some(noPrice))return 'no_price';
  if(b.lines.some((l)=>l.cogs_iqd===null))return 'return_cost';
  if(n(b.totals.pending_costs)>0)return 'wage_waits_cost';
  if(b.totals.investor_iqd===null)return postingErrors.has(b.order_id)?'other':'investor_waits';
  return b.totals.gross_profit_iqd===null?'refund_unknown':'other';
}
/**
 * WHERE AN ORDER STANDS (redesign step 4, DECISIONS row 316): complete on confirmed costs only, complete with at least one
 * sale-time estimate, or waiting — and then for what (waitReason). The order list, the statement's columns and every CSV view
 * read this one answer, so a row never says «مؤكد» while the statement counts it as waiting.
 */
export type FinanceState='confirmed'|'estimated'|'waiting';
export function orderState(b:OrderProfitBase,postingErrors:ReadonlySet<string>=new Set()):{finance_state:FinanceState;wait_reason:WaitReason|null}{
  if(!isComplete(b))return {finance_state:'waiting',wait_reason:waitReason(b,postingErrors)};
  return {finance_state:restsOnConfirmedCosts(b)?'confirmed':'estimated',wait_reason:null};
}
/**
 * A product's or a section's state, from its own lines, by the same rule in the same order: a line without a purchase
 * price first, then a returned piece's unknown cost, a wage that waits for the cost, an investor share (a line to review when every share it waits for
 * is held by a posting error), a refund amount; complete lines are confirmed, or estimated if one rests on the estimate.
 */
function groupState(lines:ProfitLine[],postingErrors:ReadonlySet<string>):{finance_state:FinanceState;wait_reason:WaitReason|null}{
  const t=sumRows(lines);
  if(t.owner_net_iqd!==null&&t.profit_basis_iqd!==null)return {finance_state:lines.every((l)=>isConfirmedOrderCost(l.cost_confidence))?'confirmed':'estimated',wait_reason:null};
  const held=lines.filter((l)=>l.investor_iqd===null);
  const reason:WaitReason=t.cogs_iqd===null?(lines.some(noPrice)?'no_price':'return_cost'):n(t.pending_costs)>0?'wage_waits_cost'
    :held.length?(held.every((l)=>postingErrors.has(s(l.order_id)))?'other':'investor_waits'):t.gross_profit_iqd===null?'refund_unknown':'other';
  return {finance_state:'waiting',wait_reason:reason};
}
/**
 * The cash of an order: nothing was due on delivery (paid before it), every amount due is recorded as received, part of it
 * is, or none yet. `collection_difference_iqd` is what is due (on delivery or from Gini, less a refund through Gini) and not
 * recorded; with what is recorded it makes what was due.
 */
export type CashState='prepaid'|'recorded'|'part'|'not_recorded';
export function cashState(t:Row):CashState{
  const recorded=n(t.collected_iqd),open=n(t.collection_difference_iqd);
  if(recorded+open<=0&&recorded<=0)return 'prepaid';
  if(open<=0)return 'recorded';
  return recorded>0?'part':'not_recorded';
}
/** The orders that carry a posting error: their investor share waits for no cash and no price (waitReason). One read for /summary, /orders and the export. */
async function postingErrorOrders(db:D1Database,bases:OrderProfitBase[]):Promise<Set<string>>{
  if(!bases.length)return new Set();
  const rows=await db.prepare('SELECT DISTINCT order_id FROM finance_posting_errors WHERE order_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(bases.map((b)=>b.order_id))).all<{order_id:string}>();
  return new Set((rows.results??[]).map((r)=>s(r.order_id)));
}
/** The period's figures over the orders whose every amount is known (none: null), and what the rest lack. */
function knownAndMissing(bases:OrderProfitBase[],general:number,unallocated:number,truncated:boolean,postingErrors:ReadonlySet<string>=new Set(),service=0){
  const {complete,share}=completeOrders(bases);
  // Printer phase 3: the period's service income (Levo Care co-pays, account 4300) is shared like the overheads, the other way
  // round — it comes ON the net — so «محسوبة» + «تنتظر» still make the period on every line of the statement.
  const overhead={general:Math.round(general*share),unallocated:Math.round(unallocated*share),service:Math.round(service*share)};
  const known=sumRows(complete.map((b)=>b.totals));known.orders_count=complete.length;
  const charted=chartAmounts(known,overhead.general,overhead.unallocated,truncated);
  const amounts={...charted,owner_net_iqd:charted.owner_net_iqd===null?null:charted.owner_net_iqd+overhead.service};
  const confirmed=complete.filter(restsOnConfirmedCosts),estimated=complete.filter((b)=>!restsOnConfirmedCosts(b));
  const overheadTotal=overhead.general+overhead.unallocated-overhead.service,confirmedOverhead=confirmedOverheadOf(complete,overheadTotal);
  const part=(rows:OrderProfitBase[],share:number)=>{const t=sumRows(rows.map((b)=>b.totals));
    return {orders_count:rows.length,revenue_iqd:rows.reduce((v,b)=>v+orderRevenue(b),0),
      owner_net_iqd:t.owner_net_iqd===null||truncated?null:n(t.owner_net_iqd)-share,
      net_after_report_adjustments_iqd:t.net_after_report_adjustments_iqd===null||truncated?null:n(t.net_after_report_adjustments_iqd)-share,
      order_ids:rows.map((b)=>b.order_id)};};
  const lines=missingCostLines(bases),unknown=lines.filter((l)=>l.cogs_iqd===null);
  const products=new Map<string,{product_id:string|null;name:string;qty:number;lines:number}>();
  for(const l of unknown){const key=l.product_id??l.name,p=products.get(key)??{product_id:l.product_id,name:l.name,qty:0,lines:0};p.qty+=l.cost_qty;p.lines++;products.set(key,p);}
  // The orders that are not complete, and the one thing each waits for (waitReason).
  const incomplete=bases.filter((b)=>!complete.includes(b));
  const reasons:Record<string,string[]>={};for(const b of incomplete)(reasons[waitReason(b,postingErrors)]??=[]).push(b.order_id);
  return {
    known:complete.length?{orders_count:complete.length,incomplete_orders:bases.length-complete.length,revenue_iqd:amounts.revenue_iqd,cost_iqd:amounts.cost_iqd,owner_net_iqd:amounts.owner_net_iqd,
      net_after_report_adjustments_iqd:known.net_after_report_adjustments_iqd===null||truncated?null:n(known.net_after_report_adjustments_iqd)-overheadTotal,
      overhead_share_iqd:overheadTotal,general_share_iqd:overhead.general,unallocated_share_iqd:overhead.unallocated,service_share_iqd:overhead.service,
      totals:known,confirmed:part(confirmed,confirmedOverhead),estimated:part(estimated,overheadTotal-confirmedOverhead)}:null,
    waiting:incomplete.length?{orders_count:incomplete.length,totals:sumRows(incomplete.map((b)=>b.totals)),reasons,general_share_iqd:general-overhead.general,unallocated_share_iqd:unallocated-overhead.unallocated,service_share_iqd:service-overhead.service}:null,
    missing_costs:{lines:lines.length,orders:new Set(lines.map((l)=>l.order_id)).size,unknown_lines:unknown.length,estimated_lines:lines.length-unknown.length,
      unknown_products:[...products.values()].sort((a,b)=>b.qty-a.qty)},
  };
}
/**
 * One order of the period as the screens and the export read it. Redesign step 4 (DECISIONS row 316) adds what the reports
 * table shows beside its sums: `revenue_iqd` (net sales, delivery and the COD fee — the margin's base and the chart's revenue),
 * where the order stands (orderState) and its cash (cashState) — each from the one function the export uses too.
 * `unknown_refunds`: its lines with a refunded return whose amount nobody recorded. Their sales count that refund as 0
 * (orderProfit, as everywhere the period's sales are read), so the tables name it beside the figure instead of passing it
 * off as known (the independent review of step 4).
 * Of the order itself it carries only the fields the screens and the files read (worker/lib/financeOrderFields.ts, money-fix
 * F3, DECISIONS row 400), never the whole `orders` row with its address and snapshots.
 */
const unknownRefunds=(lines:ProfitLine[])=>lines.filter((l)=>hasUnknownRefund(l)).length;
function orderRow(base:OrderProfitBase,postingErrors:ReadonlySet<string>=new Set()){return {...financeOrderFields(base.order),...base.totals,id:base.order_id,order_id:base.order_id,version:base.version,
  has_financial_activity:base.has_financial_activity,projected_finance:base.projected_finance,
  review_reasons:[...base.lines.flatMap(l=>l.cost_review?.issues??[]),...base.costs.flatMap(c=>Array.isArray(c.review_reasons)?c.review_reasons:[])],
  cost_confidence:base.lines.every((l)=>isConfirmedOrderCost(l.cost_confidence))?'verified':base.lines.some((l)=>l.cogs_iqd===null)?'unknown':'snapshot',
  revenue_iqd:n(base.totals.retained_revenue_iqd)+n(base.totals.shipping_income_iqd)+n(base.totals.cod_tax_iqd),
  unknown_refunds:unknownRefunds(base.lines),
  ...orderState(base,postingErrors),cash_state:cashState(base.totals)};}
/**
 * The period's lines by product, by main section or by subsection. Every line counts in each grouping — one with no
 * section (or no subsection) under 'unclassified' — so each table adds up to the period (redesign step 4). `qty` is every
 * piece sold, as before; `kept_qty` the pieces the customers kept and `returned_qty` the pieces they returned (owner
 * default 2026-11-11: the tables count what was kept, with the returned pieces shown apart). `order_ids` lets a row open
 * the orders it comes from; a product row names its main section (`main_id`, `main_name`).
 */
const groupKey=(l:ProfitLine,kind:'product'|'main'|'sub')=>(kind==='product'?l.product_id||s((l as Row).offer_product_id)||l.id:kind==='main'?l.main_catalog_id:l.sub_catalog_id)||'unclassified';
/**
 * A DRAWN SPOOL IS FILED UNDER ITS OFFER (redesign step 4, the plan's mystery-box check). A mystery box's spool lines carry
 * its money and its cost but no product of their own — the pick stays hidden (worker/routes/orders.ts) — so grouped by
 * product each spool was a row of its own named after the box, and its sections «غير مصنف». As the old report files them
 * (financeReport.ts, MYSTERY_SPOOL_SQL: the offer's id is the product of the line the spool belongs to), such a line is
 * grouped under that line's product and its sections. Only the offer's id and sections cross; nothing of the drawn spool.
 */
async function fileUnderOffer(db:D1Database,bases:OrderProfitBase[]){
  const spools=bases.flatMap((b)=>b.lines).filter((l)=>!l.product_id&&l.bundle_parent_item_id);
  if(!spools.length)return;
  const parents=new Map(((await db.prepare(`SELECT i.id,i.product_id,COALESCE(p.category_id,'') main_id,COALESCE(p.sub_category_id,'') sub_id,COALESCE(mc.name_ar,'') main_name,COALESCE(sc.name_ar,'') sub_name
    FROM order_items i LEFT JOIN products p ON p.id=i.product_id LEFT JOIN catalogs mc ON mc.id=p.category_id LEFT JOIN catalogs sc ON sc.id=p.sub_category_id
    WHERE i.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...new Set(spools.map((l)=>s(l.bundle_parent_item_id)))])).all<Row>()).results??[]).map((p)=>[s(p.id),p]));
  for(const l of spools){const p=parents.get(s(l.bundle_parent_item_id));if(!p?.product_id)continue;
    Object.assign(l,{offer_product_id:s(p.product_id)},l.main_catalog_id?{}:{main_catalog_id:s(p.main_id),main_name:s(p.main_name)},l.sub_catalog_id?{}:{sub_catalog_id:s(p.sub_id),sub_name:s(p.sub_name)});}
}
function grouped(lines:ProfitLine[],kind:'product'|'main'|'sub',postingErrors:ReadonlySet<string>=new Set()){
  const groups=new Map<string,{name:string;lines:ProfitLine[]}>();
  for(const l of lines){
    const key=groupKey(l,kind),name=kind==='product'?l.name_snapshot:kind==='main'?l.main_name:l.sub_name;
    const g=groups.get(key)??{name:name||'غير مصنف',lines:[]};g.lines.push(l);groups.set(key,g);}
  // estimated_lines: the lines whose goods cost is the sale-time estimate, so the overview names a margin that rests on it (owner decision 3).
  // unknown_lines: its lines with no goods cost, as an order's (totalProfit). A line carries no count of its own, so the sum of its
  // lines (sumRows) was always 0 — a file read «0 unknown lines» beside an empty goods cost (the second review of step 4).
  return [...groups].map(([id,g])=>({id,name:g.name,level:kind,qty:g.lines.reduce((v,l)=>v+l.qty,0),...sumRows(g.lines),orders_count:new Set(g.lines.map((l)=>l.order_id)).size,
    unknown_lines:g.lines.filter((l)=>l.cogs_iqd===null).length,
    estimated_lines:g.lines.filter((l)=>l.cogs_iqd!==null&&!isConfirmedOrderCost(l.cost_confidence)).length,
    kept_qty:g.lines.reduce((v,l)=>v+Math.max(0,n(l.qty)-n(l.returned_qty)),0),returned_qty:g.lines.reduce((v,l)=>v+n(l.returned_qty),0),unknown_refunds:unknownRefunds(g.lines),
    order_ids:[...new Set(g.lines.map((l)=>s(l.order_id)))],...groupState(g.lines,postingErrors),
    ...(kind==='product'?{main_id:g.lines[0].main_catalog_id||'unclassified',main_name:g.lines[0].main_name||'غير مصنف'}:{})}));
}
/**
 * The sections' names in Arabic, English and Sorani, from `catalogs` by id; the frozen Arabic snapshot of the sale
 * (`name`) stands in when the section is gone. The screen words «غير مصنف» itself.
 */
async function withSectionNames(db:D1Database,rows:Array<Row&{id:string;name:string}>){
  const ids=[...new Set(rows.map((r)=>r.id).filter((id)=>id&&id!=='unclassified'))];
  const found=ids.length?(await db.prepare('SELECT id,name_ar,name_en,name_ckb FROM catalogs WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<Row>()).results??[]:[];
  const live=new Map(found.map((c)=>[s(c.id),c]));
  return rows.map((r)=>{const c=live.get(r.id);return {...r,name_ar:s(c?.name_ar)||r.name,name_en:s(c?.name_en),name_ckb:s(c?.name_ckb)};});
}
/**
 * §21: the same delivered-order bases split by what made each order (0174) —
 * the cart, a Quick Buy session, or gifts only. The three rows add up to the
 * period totals. A gift order sells at 0 and still carries its goods cost, so
 * its profit is what the gifts cost; a Quick Buy hold is never here, because
 * a hold is not an order and an order counts only once it is delivered.
 */
const ORDER_KINDS=['normal','quick_buy','gift'] as const;
function byKind(bases:OrderProfitBase[]){
  return ORDER_KINDS.map((kind)=>{const rows=bases.filter((b)=>(ORDER_KINDS as readonly string[]).includes(s(b.order.order_kind))?b.order.order_kind===kind:kind==='normal');
    return {kind,...sumRows(rows.map((b)=>b.totals)),orders_count:rows.length};});
}
/**
 * Charts use the same delivered-order bases and full-month promotion shares as the report. Redesign step 4 (DECISIONS
 * row 316) adds the day's coupons, credited price protection and returned trade-in credits (`deductions_iqd`) and its net
 * after them (`net_after_report_adjustments_iqd`): «صافيك» on Reports → Days is the statement's, after the deductions, so
 * revenue − costs − investor share − deductions = the net on every day, and the days add up to «صافي حصتك».
 */
function chartAmounts(t:Row,general=0,unallocated=0,truncated=false){
  const revenue=n(t.retained_revenue_iqd)+n(t.shipping_income_iqd)+n(t.cod_tax_iqd);
  const cost=t.profit_basis_iqd===null||truncated?null:n(t.cogs_iqd)+n(t.direct_cost_iqd)+n(t.manual_direct_iqd)+n(t.courier_fee_iqd)+n(t.payment_fee_iqd)+n(t.promotion_iqd)+general+unallocated;
  return {revenue_iqd:revenue,cost_iqd:cost,owner_net_iqd:t.owner_net_iqd===null||truncated?null:n(t.owner_net_iqd)-general-unallocated,
    investor_iqd:t.investor_iqd===null||truncated?null:n(t.investor_iqd),orders_count:n(t.orders_count),unknown_lines:n(t.unknown_lines),pending_costs:n(t.pending_costs),
    deductions_iqd:n(t.coupon_iqd)+n(t.price_protection_iqd)+n(t.trade_in_credit_returned_iqd),
    net_after_report_adjustments_iqd:t.owner_net_iqd===null||t.net_after_report_adjustments_iqd===null||truncated?null:n(t.net_after_report_adjustments_iqd)-general-unallocated};
}
/** The Baghdad day an order was delivered on — the chart's bucket. */
function deliveredDay(b:OrderProfitBase){const at=s(b.order.delivered_at).replace(' ','T'),stamp=Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(at)?at:`${at}Z`);
  return new Date(stamp+3*3600000).toISOString().slice(0,10);}
/**
 * WHAT A DAY'S SUMS STAND ON (the second review of step 4): its orders whose known goods cost rests on a sale-time estimate —
 * a waiting order's too, whose cost is known while its investor share waits (`estimated_orders`, «تقديري n» beside a known cost
 * or net: owner decision 3) — and its orders whose sales count a refund nobody recorded as 0 (`unknown_refund_orders`, «مرتجع
 * غير مثبت n»). Reports → Days counts the same orders from /summary's own (reportTable.ts groupDays); its file says them too.
 */
const dayCounts=(day:OrderProfitBase[])=>({estimated_orders:day.filter((b)=>b.totals.profit_basis_iqd!=null&&!restsOnConfirmedCosts(b)).length,
  unknown_refund_orders:day.filter((b)=>unknownRefunds(b.lines)>0).length});
/** A day's (or the period's) net with the Care co-pay collected on it (service income, DECISIONS row 364): revenue − costs − investor share − deductions + service income = the net. */
function withService<T extends {owner_net_iqd:number|null;net_after_report_adjustments_iqd:number|null}>(amounts:T,service:number){
  return {...amounts,service_income_iqd:service,owner_net_iqd:amounts.owner_net_iqd===null?null:amounts.owner_net_iqd+service,
    net_after_report_adjustments_iqd:amounts.net_after_report_adjustments_iqd===null?null:amounts.net_after_report_adjustments_iqd+service};
}
function summaryCharts(bases:OrderProfitBase[],r:{from:string;to:string},expenses:Row[],unallocated:Map<string,number>,totals:Row,truncated:boolean,serviceDays:ReadonlyMap<string,number>=new Map()){
  const groups=new Map<string,OrderProfitBase[]>(),generalByDay=new Map(expenses.map((e)=>[s(e.expense_day),n(e.total)]));
  for(const b of bases){const day=deliveredDay(b),rows=groups.get(day)??[];rows.push(b);groups.set(day,rows);}
  const daily=[];
  for(let stamp=Date.parse(r.from);stamp<=Date.parse(r.to);stamp+=86400000){const day=new Date(stamp).toISOString().slice(0,10),rows=groups.get(day)??[],t=sumRows(rows.map((b)=>b.totals));t.orders_count=rows.length;
    const general=generalByDay.get(day)??0;
    daily.push({day,...withService(chartAmounts(t,general,unallocated.get(day)??0,truncated),serviceDays.get(day)??0),...dayCounts(rows)});}
  const pending=n(totals.pending_costs)>0;
  const expense_composition=[
    {key:'goods',amount_iqd:totals.cogs_iqd===null||truncated?null:n(totals.cogs_iqd)},
    {key:'wages',amount_iqd:pending||truncated?null:n(totals.wages_iqd)},
    {key:'materials',amount_iqd:pending||truncated?null:n(totals.materials_iqd)},
    {key:'other',amount_iqd:pending||truncated?null:n(totals.direct_cost_iqd)-n(totals.wages_iqd)-n(totals.materials_iqd)+n(totals.manual_direct_iqd)},
    {key:'delivery',amount_iqd:truncated?null:n(totals.courier_fee_iqd)+n(totals.payment_fee_iqd)},
    {key:'promotion',amount_iqd:truncated?null:n(totals.promotion_iqd)+n(totals.unallocated_promotion_iqd)},
    {key:'general',amount_iqd:n(totals.general_expenses_iqd)},
  ];
  return {daily,expense_composition,basis:'delivered_baghdad_day',...chartAmounts(totals,n(totals.general_expenses_iqd),n(totals.unallocated_promotion_iqd),truncated)};
}
/**
 * P-A F4 + F5: the order-level coupon and the credited price-protection
 * amounts, displayed after the investor split. Participant entitlements use
 * these same deductions through participantProfit (owner, 2026-10-22).
 * The original invoice/accounting basis stays intact; display deductions are
 * still applied once here. A line takes its share of `min(coupon, net goods)`
 * by net goods plus its own claims; the excess of a coupon above the goods
 * (it cut shipping, then the COD fee) stays at the order level, so the
 * products never carry more than their goods.
 */
function applyReportAdjustments(bases:OrderProfitBase[],adjustments:Map<string,ReportAdjustments>){
  for(const b of bases){
    const a=adjustments.get(b.order_id);const coupon=a?.coupon_iqd??0,claims=a?.price_protection_by_line??new Map<string,number>();
    const goods=b.lines.map((l)=>Math.max(0,n(l.net_goods_iqd))),toLines=Math.min(coupon,goods.reduce((v,x)=>v+x,0));
    const shares=spread(toLines,goods);
    // S-P2 (review F-12): an in-stock credit a return gave back is deducted from the line it paid for —
    // the cash refund is net of it — so this report and the period report agree.
    const returnedBy=a?.trade_in_credit_returned_by_line??new Map<string,number>();
    b.lines.forEach((l,i)=>{const share=shares[i]??0,credit=claims.get(l.id)??0,back=returnedBy.get(l.id)??0;
      l.coupon_iqd=share;l.price_protection_iqd=credit;(l as unknown as Record<string,unknown>).trade_in_credit_returned_iqd=back;
      l.net_after_report_adjustments_iqd=l.owner_net_iqd===null||l.owner_net_iqd===undefined?null:n(l.owner_net_iqd)-share-credit-back;});
    const credited=a?.price_protection_iqd??0,returned=a?.trade_in_credit_returned_iqd??0;
    b.totals.coupon_iqd=coupon;b.totals.price_protection_iqd=credited;
    // S-P2: a trade-in credit whose device is stock is shown, never deducted (DECISIONS row 238).
    (b.totals as Record<string,unknown>).trade_in_credit_iqd=a?.trade_in_credit_iqd??0;
    (b.totals as Record<string,unknown>).trade_in_credit_returned_iqd=returned;
    b.totals.net_after_report_adjustments_iqd=b.totals.owner_net_iqd===null||b.totals.owner_net_iqd===undefined?null:n(b.totals.owner_net_iqd)-coupon-credited-returned;
  }
  return bases;
}
async function addInvestors(db:D1Database,bases:OrderProfitBase[],live=false,memo:PromotionMemo=new PromotionMemo(db)){
  const installed=await investorFinanceInstalled(db);
  if(!installed||live){await addOwnerPromotions(db,bases,memo);}
  if(!installed){for(const b of bases){b.totals.investor_iqd=0;for(const l of b.lines)l.investor_iqd=0;}return bases;}
  if(live){for(const b of bases){const split=await investorOrderSplit(db,b.order_id);
    for(const l of b.lines){const a=split.allocations.filter((a)=>l.allocations.some((v)=>v.id===a.allocation_id));l.investor_iqd=b.order.status==='delivered'?a.reduce((v,a)=>v+a.profit_iqd-a.loss_iqd,0):0;
      l.owner_net_iqd=l.profit_basis_iqd===null||split.pending?null:l.profit_basis_iqd-n(l.promotion_iqd)-n(l.investor_iqd);}
    b.totals.investor_iqd=split.investor_profit_iqd-n(split.investor_loss_iqd);b.totals.owner_net_iqd=b.totals.profit_basis_iqd===null||split.owner_profit_iqd===null?null:split.owner_profit_iqd-n(b.totals.promotion_iqd);
    if(split.pending)b.warnings.push('investor:pending');}return bases;}
  const ids=JSON.stringify(bases.map((b)=>b.order_id));
  // The month promotions and the investor reads need none of each other's answers: one wave (the three investor reads
  // one batch), then the promotions are applied first, as before (DECISIONS row 397).
  const wave=new ReadWave(db);
  const reads=[
    memo.load(ownerPromotionMonths(bases)),
    // An agreement's staleness is ONE answer for the whole agreement: evaluated once per agreement these orders touch,
    // not once per result row — the same expression, the same flags (G4; DECISIONS row 397). The per-sale display of a
    // stale agreement is unchanged here (F10).
    wave.all<Row>(db.prepare(ordersInvestorResultsSql).bind(ids)),
    // Funded = an ACTIVE agreement, as investorOrderSplit projects it: a voided one never gets a projection,
    // so counting it here held the sale's net as unknown for ever (audit V1, DECISIONS row 313).
    wave.all<Row>(db.prepare("SELECT DISTINCT a.order_id,a.order_item_id FROM order_item_inventory_allocations a JOIN inventory_lots l ON l.id=a.lot_id JOIN investment_contracts c ON c.incoming_id=l.incoming_id AND c.state='active' WHERE a.order_id IN (SELECT value FROM json_each(?)) AND a.released_at IS NULL").bind(ids)),
    wave.all<Row>(db.prepare('SELECT order_id FROM finance_posting_errors WHERE order_id IN (SELECT value FROM json_each(?))').bind(ids))] as const;
  wave.send();
  const [months,rows,funded,errors]=await Promise.all(reads);
  applyOwnerPromotions(bases,months);
  for(const b of bases){let pending=false;
    for(const l of b.lines){const rr=(rows.results??[]).filter((r)=>r.order_id===b.order_id&&r.order_item_id===l.id),isFunded=(funded.results??[]).some((r)=>r.order_id===b.order_id&&r.order_item_id===l.id);
      const stale=isFunded&&(rr.length===0||rr.some((r)=>n(r.pending)>0||n(r.projection_stale)>0||n(JSON.parse(s(r.snapshot)).version)!==b.version)||(errors.results??[]).some((r)=>r.order_id===b.order_id)||!isConfirmedOrderCost(l.cost_confidence)||l.profit_basis_iqd===null);
      l.investor_iqd=stale?null:rr.reduce((v,r)=>v+n(r.profit_iqd)-n(r.loss_iqd),0);
      l.owner_net_iqd=stale||l.profit_basis_iqd===null?null:l.profit_basis_iqd-n(l.promotion_iqd)-n(l.investor_iqd);pending ||= stale;}
    b.totals.investor_iqd=b.lines.some((l)=>l.investor_iqd===null)?null:b.lines.reduce((v,l)=>v+n(l.investor_iqd),0);
    b.totals.owner_net_iqd=pending||b.totals.profit_basis_iqd===null?null:b.totals.profit_basis_iqd-n(b.totals.promotion_iqd)-n(b.totals.investor_iqd);
    if(pending)b.warnings.push('investor:pending');}
  return bases;
}
// ------------------------------------------------- display=USD (design P-A §8)
/**
 * «عملة العرض»: `?display=IQD|USD` on /summary, /orders and /orders/:id. IQD
 * (the default) answers exactly as before. USD adds ONE `display_usd` block
 * beside the answer — every IQD field stays byte-identical and nothing is
 * written. Each order is converted at the SHOP's effective USD/IQD in force
 * when it was created (worker/lib/fx/historyRate, the rate history), else at
 * today's rate marked «≈» (`usd_basis: 'today'`); never at the wallet's rate.
 * Expenses convert at the start of their own Baghdad day, an unallocated
 * promotion at the start of its month. With no applied rate at all,
 * `display_usd.available` is false and the page stays in dinars. Owner only,
 * private and no-store, as the rest of this router (the door above).
 *
 * FX-6 (FX plan §17, §19): a line's cost of goods converts at the USD/IQD its
 * BATCHES recorded when they were bought (migration 0182) wherever every
 * batch of the line recorded one and its allocations add up to the line's
 * cost exactly; otherwise at the order's rate, as above. Revenue stays at the
 * order's rate, and every derived figure is recomputed from those cents.
 * `batch_cost_lines` counts the lines so costed.
 */
type Display='IQD'|'USD';
function displayOf(value:string|undefined):Display{
  if(value===undefined||value===''||value==='IQD')return 'IQD';
  if(value==='USD')return 'USD';
  throw badRequest('عملة العرض غير معروفة / Unknown display currency','DISPLAY_CURRENCY_INVALID');
}
async function usdSteps(db:D1Database,instants:Array<number|null>){
  const known=instants.filter((x):x is number=>x!==null&&Number.isFinite(x));
  const now=Date.now(),anchor=known.length?Math.min(...known):now;
  return loadUsdRateSteps(db,new Date(Math.min(anchor,now)).toISOString(),new Date(now).toISOString());
}
const unavailableUsd=()=>({available:false as const});
interface OrderUsd{usd_basis:'at_time'|'today';fx_rate_snapshot:string;cents:Cents;lines:Map<string,Cents>;batch_lines:number}
/** The purchase-time USD/IQD every batch these orders consumed recorded (FX-6); empty without 0182. */
const lotRatesOf=(db:D1Database,bases:OrderProfitBase[])=>loadLotUsdRates(db,bases.flatMap((b)=>b.lines.flatMap((l)=>(l.allocations??[]).map((a)=>a.lot_id))));
/** One order in cents: each line at its batches' recorded rates where it can be (FX-6), else at the order's rate; the totals' cost of goods to match. */
function orderInUsd(b:OrderProfitBase,rate:string,lotRates:ReadonlyMap<string,string>){
  const plain=()=>({cents:centsOf(b.totals,rate),lines:new Map(b.lines.map((l)=>[l.id,centsOf(l,rate)])),batch_lines:0});
  if(!lotRates.size||b.totals.cogs_iqd===null||b.lines.some((l)=>l.cogs_iqd===null)||b.lines.reduce((v,l)=>v+n(l.cogs_iqd),0)!==b.totals.cogs_iqd)return plain();
  let batchIqd=0,batchCents=0,batchLines=0;const lines=new Map<string,Cents>();
  for(const l of b.lines){const c=batchCogsCents(l,lotRates);
    if(c===null){lines.set(l.id,centsOf(l,rate));continue;}
    batchLines+=1;batchIqd+=n(l.cogs_iqd);batchCents+=c;lines.set(l.id,centsOf(l,rate,{cogs_iqd:c}));}
  const rest=iqdToCents(b.totals.cogs_iqd-batchIqd,rate);
  if(!batchLines||rest===null)return plain();
  return {cents:centsOf(b.totals,rate,{cogs_iqd:rest+batchCents}),lines,batch_lines:batchLines};
}
/** Each order and each of its lines in cents, at the order's own creation-time rate (a line's cost of goods at its batches' rates, FX-6). Null when no rate exists at all. */
function ordersInUsd(bases:OrderProfitBase[],steps:UsdRateSteps|null,lotRates:ReadonlyMap<string,string>=new Map()){
  const out=new Map<string,OrderUsd>();
  for(const b of bases){const hit=usdRateAt(steps,instantOf(b.order.created_at));if(!hit)return null;
    out.set(b.order_id,{usd_basis:hit.basis,fx_rate_snapshot:hit.rate,...orderInUsd(b,hit.rate,lotRates)});}
  return out;
}
const basisCounts=(orders:Map<string,OrderUsd>)=>{const today=[...orders.values()].filter((o)=>o.usd_basis==='today').length;return {at_time_count:orders.size-today,today_count:today,batch_cost_lines:[...orders.values()].reduce((v,o)=>v+o.batch_lines,0)};};
const orderBlock=(orders:Map<string,OrderUsd>)=>Object.fromEntries([...orders].map(([id,o])=>[id,{usd_basis:o.usd_basis,fx_rate_snapshot:o.fx_rate_snapshot,cents:o.cents}]));
/**
 * AN ORDER'S LINES IN CENTS THAT ADD UP TO THE ORDER'S (the independent review of step 4, money lens). Each line converts on
 * its own, so two lines of 25,001 IQD at 1,500 made 3,334¢ against the order's 3,333¢, and a product's or a section's dollar
 * total drifted from the orders' by up to a cent a line and a field. Where the lines add up to their order in dinars, the
 * order's own cents are shared over them by their dinars (largest remainder, `spread`) and the figures derived from them
 * worked out again (rederive); where they do not — a coupon larger than the goods — the order-level row takes the rest
 * (orderLevelOf). For the products' and sections' dollars only: the order sheet keeps each line's own conversion.
 */
function linesAddingUp(b:OrderProfitBase,o:OrderUsd):Map<string,Cents>{
  const out=new Map(b.lines.map((l)=>[l.id,{...(o.lines.get(l.id)??{})}])),totals=b.totals as unknown as Row,row=(l:ProfitLine)=>l as unknown as Row;
  for(const f of ADDITIVE_IQD_FIELDS){
    const k=f.replace(/_iqd$/,'_cents'),target=o.cents[k];
    if(target==null||totals[f]==null||b.lines.some((l)=>row(l)[f]==null||out.get(l.id)![k]==null))continue;
    if(b.lines.reduce((v,l)=>v+n(row(l)[f]),0)!==n(totals[f]))continue;
    const rest=target-b.lines.reduce((v,l)=>v+(out.get(l.id)![k] as number),0);
    if(rest)spread(rest,b.lines.map((l)=>Math.abs(n(row(l)[f])))).forEach((x,i)=>{const c=out.get(b.lines[i].id)!;c[k]=(c[k] as number)+x;});
  }
  for(const c of out.values())rederive(c);
  return out;
}
function groupedCents(lines:ProfitLine[],kind:'product'|'main'|'sub',cents:ReadonlyMap<string,Cents>){
  const groups=new Map<string,Cents[]>();
  // The same keys as grouped() (groupKey): a line with no subsection under 'unclassified', a spool under its offer (redesign step 4).
  for(const l of lines){const key=groupKey(l,kind),rows=groups.get(key)??[];rows.push(cents.get(l.id)??{});groups.set(key,rows);}
  return Object.fromEntries([...groups].map(([id,rows])=>[id,sumCents(rows)]));
}
async function summaryInUsd(db:D1Database,bases:OrderProfitBase[],r:{from:string;to:string},expenses:Row[],unallocatedDays:Map<string,number>,truncated:boolean,pendingCosts:boolean,done=completeOrders(bases),serviceIncome=0){
  // Printer phase 3: the co-pays collected (service income), each at its own day's rate like the general expenses.
  const serviceDays=serviceIncome?await serviceIncomeDays(db,r):new Map<string,number>();
  const expenseStarts=expenses.map((e)=>baghdadDayStart(s(e.expense_day))),monthStarts=[...unallocatedDays.keys(),...serviceDays.keys()].map((d)=>baghdadDayStart(d));
  const steps=await usdSteps(db,[...bases.map((b)=>instantOf(b.order.created_at)),...expenseStarts,...monthStarts]);
  const orders=ordersInUsd(bases,steps,await lotRatesOf(db,bases));if(!orders||(!steps?.today&&!steps?.steps.length))return unavailableUsd();
  let approximate=[...orders.values()].some((o)=>o.usd_basis==='today');
  const atDay=(day:string,iqd:number)=>{const hit=usdRateAt(steps,baghdadDayStart(day));if(!hit)return null;if(hit.basis==='today')approximate=true;return iqdToCents(iqd,hit.rate);};
  const generalByDay=new Map<string,number>();for(const e of expenses){const c=atDay(s(e.expense_day),n(e.total));if(c===null)return unavailableUsd();generalByDay.set(s(e.expense_day),c);}
  const unallocatedByDay=new Map<string,number>();for(const [day,amount] of unallocatedDays){const c=atDay(day,amount);if(c===null)return unavailableUsd();unallocatedByDay.set(day,c);}
  let service=0;const serviceByDay=new Map<string,number>();for(const [day,amount] of serviceDays){const c=atDay(day,amount);if(c===null)return unavailableUsd();service+=c;serviceByDay.set(day,c);}
  const general=[...generalByDay.values()].reduce((v,x)=>v+x,0),unallocated=[...unallocatedByDay.values()].reduce((v,x)=>v+x,0);
  // The sum of no order is 0 in dollars as in dinars (sumRows): a period, or a day, without a delivered order
  // owes only its overheads — never a missing headline, cost tile or chart day beside the dinar figure.
  const sum=(rows:Cents[])=>rows.length?sumCents(rows):centsOf(sumRows([]),'1');
  const totals=sum([...orders.values()].map((o)=>o.cents));
  const ownerNet=totals.owner_net_cents??null;
  const periodNet=ownerNet===null||truncated?null:ownerNet-general-unallocated+service;
  // As in dinars: the orders after their own deductions (a returned trade-in credit included), minus the period's overheads.
  const afterDeductions=totals.net_after_report_adjustments_cents;
  Object.assign(totals,{general_expenses_cents:general,unallocated_promotion_cents:unallocated,service_income_cents:service,owner_period_net_cents:periodNet,
    owner_period_net_after_report_adjustments_cents:periodNet===null||afterDeductions===null||afterDeductions===undefined?null:afterDeductions-general-unallocated+service});
  const byDay=new Map<string,Cents[]>();for(const b of bases){const day=deliveredDay(b),rows=byDay.get(day)??[];rows.push(orders.get(b.order_id)!.cents);byDay.set(day,rows);}
  const daily:Record<string,ReturnType<typeof chartCents>&{service_income_cents:number}>={};
  for(let stamp=Date.parse(r.from);stamp<=Date.parse(r.to);stamp+=86400000){const day=new Date(stamp).toISOString().slice(0,10);
    const cents=chartCents(sum(byDay.get(day)??[]),generalByDay.get(day)??0,unallocatedByDay.get(day)??0,truncated),own=serviceByDay.get(day)??0;
    // As in dinars: the day's Care co-pay income comes ON its net (DECISIONS row 364).
    daily[day]={...cents,service_income_cents:own,owner_net_cents:cents.owner_net_cents===null?null:cents.owner_net_cents+own,
      net_after_report_adjustments_cents:cents.net_after_report_adjustments_cents===null?null:cents.net_after_report_adjustments_cents+own};}
  // A kind without orders is 0 in every column, as its dinar row (sumRows) — never «ناقص» beside «0 طلب».
  const kinds=Object.fromEntries(ORDER_KINDS.map((kind)=>[kind,sum(bases.filter((b)=>(ORDER_KINDS as readonly string[]).includes(s(b.order.order_kind))?b.order.order_kind===kind:kind==='normal').map((b)=>orders.get(b.order_id)!.cents))]));
  const lines=bases.flatMap((b)=>b.lines.map((l)=>({...l,order_id:b.order_id})));
  // The lines' cents adding up to their orders' (linesAddingUp), and what no line carries — the order-level row of the
  // products and the sections, as in dinars: the order's deductions less its lines', its net less the lines' nets.
  const lineCents=new Map<string,Cents>(),levelRows:Cents[]=[];
  for(const b of bases){const o=orders.get(b.order_id)!,own=linesAddingUp(b,o);for(const [id,c] of own)lineCents.set(id,c);
    if(!orderLevelDeductions(b))continue;
    const rest=Object.fromEntries(REPORT_DEDUCTIONS.map((f)=>{const k=f.replace(/_iqd$/,'_cents');return [k,n(o.cents[k])-b.lines.reduce((v,l)=>v+n(own.get(l.id)?.[k]),0)];}));
    levelRows.push({...rest,net_after_report_adjustments_cents:o.cents.net_after_report_adjustments_cents==null?null:-Object.values(rest).reduce((v,x)=>v+x,0)});}
  // `known` (the complete orders, with their share of the period's overhead) in cents, as /summary's IQD `known`,
  // with its confirmed and estimated parts, so the overview names them in dollars beside a dollar headline.
  const knownService=Math.round(service*done.share);
  const knownCents=done.complete.length?sumCents(done.complete.map((b)=>orders.get(b.order_id)!.cents)):null,knownOverhead=Math.round(general*done.share)+Math.round(unallocated*done.share)-knownService;
  const partCents=(rows:OrderProfitBase[],overhead:number)=>{const t=sum(rows.map((b)=>orders.get(b.order_id)!.cents));
    return {orders_count:rows.length,owner_net_cents:truncated||t.owner_net_cents==null?null:t.owner_net_cents-overhead,
      net_after_report_adjustments_cents:truncated||t.net_after_report_adjustments_cents==null?null:t.net_after_report_adjustments_cents-overhead};};
  const confirmedOverhead=confirmedOverheadOf(done.complete,knownOverhead);
  const knownGeneral=Math.round(general*done.share),knownUnallocated=Math.round(unallocated*done.share);
  // The statement's «محسوبة» and «تنتظر» columns in cents (redesign step 3): each the sum of its orders' cents, with
  // the overheads split as above, so in dollars too the two columns add up to the period's.
  const knownChart=knownCents?chartCents(knownCents,knownGeneral,knownUnallocated,truncated):null;
  const known=knownCents&&knownChart?{...knownChart,owner_net_cents:knownChart.owner_net_cents===null?null:knownChart.owner_net_cents+knownService,
    net_after_report_adjustments_cents:truncated||knownCents.net_after_report_adjustments_cents==null?null:knownCents.net_after_report_adjustments_cents-knownOverhead,
    confirmed:partCents(done.complete.filter(restsOnConfirmedCosts),confirmedOverhead),
    estimated:partCents(done.complete.filter((b)=>!restsOnConfirmedCosts(b)),knownOverhead-confirmedOverhead),
    totals:knownCents,general_share_cents:knownGeneral,unallocated_share_cents:knownUnallocated,service_share_cents:knownService}:null;
  const incomplete=bases.filter((b)=>!done.complete.includes(b));
  const waitingCents=incomplete.length?{orders_count:incomplete.length,totals:sum(incomplete.map((b)=>orders.get(b.order_id)!.cents)),
    general_share_cents:general-knownGeneral,unallocated_share_cents:unallocated-knownUnallocated,service_share_cents:service-knownService}:null;
  return {available:true as const,today_rate:steps?.today??null,...basisCounts(orders),approximate,known,waiting:waitingCents,
    orders:orderBlock(orders),kinds,products:groupedCents(lines,'product',lineCents),
    categories:{main:groupedCents(lines,'main',lineCents),sub:groupedCents(lines,'sub',lineCents)},order_level:levelRows.length?sumCents(levelRows):null,
    chart:{...chartCents(totals,general,unallocated,truncated),daily,expense_composition:expenseCompositionCents(totals,general,unallocated,pendingCosts,truncated)},
    totals};
}
/** The most delivered orders a whole-period read (summary, missing costs, exports) answers for (money-fix F3). */
export const MAX_PERIOD_ORDERS=5000;
async function selectOrders(db:D1Database,r:{from:string;to:string},opts:{q?:string;offset?:number;summary?:boolean;kind?:string;promotions?:PromotionMemo}={}){
  const q=opts.q??'',kind=opts.kind??'';
  // Profit lists, counts, summaries and exports share realised deliveries.
  // A stage label, prepayment or stale delivery timestamp cannot make an
  // undelivered/cancelled order a sale; return facts still reduce each sale.
  // `kind` narrows the list to what made the order (0174 order_kind, D15).
  const customer="CASE WHEN o.origin='pos' THEN json_extract(o.address_snapshot,'$.name') ELSE u.name END";
  const condition=`o.seller_type='levonis' AND o.status='delivered' AND date(o.delivered_at,'+3 hours') BETWEEN ? AND ? AND (?='' OR instr(lower(o.id||' '||COALESCE(${customer},'')),lower(?))>0) AND (?='' OR COALESCE(o.order_kind,'normal')=?)`;
  const args=[r.from,r.to,q,q,kind,kind];
  // The ids and the count: one batch, one round trip (DECISIONS row 397).
  const wave=new ReadWave(db);
  const listed=[
    wave.all<{id:string}>(db.prepare(`SELECT o.id FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE ${condition} ORDER BY o.delivered_at DESC,o.id ${opts.summary?'':'LIMIT 100 OFFSET ?'}`).bind(...args,...(opts.summary?[]:[opts.offset??0]))),
    wave.first<{total:number}>(db.prepare(`SELECT COUNT(*) total FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE ${condition}`).bind(...args))] as const;
  wave.send();
  const [rows,total]=await Promise.all(listed);
  // A WHOLE PERIOD OF MORE THAN 5,000 ORDERS IS REFUSED, NEVER CUT (money-fix F3, DECISIONS row 400; finding G73): the summary,
  // the missing costs and every export read each order's profit base in one request, and past this they would outgrow the
  // Worker's time and D1's 1,000 statements. The count comes from the same batch as the ids: no extra wait.
  if(opts.summary&&n(total?.total)>MAX_PERIOD_ORDERS)throw badRequest(serverMessage('RANGE_TOO_WIDE'),'RANGE_TOO_WIDE');
  const orderIds=(rows.results??[]).map((r)=>r.id);
  // The chunks are independent reads: side by side, joined in order (DECISIONS row 397).
  const chunks:string[][]=[];for(let i=0;i<orderIds.length;i+=250)chunks.push(orderIds.slice(i,i+250));
  const rawBases:OrderProfitBase[]=(await Promise.all(chunks.map((ids)=>getOrderProfitBases(db,ids)))).flat();
  const byId=new Map(rawBases.map((b)=>[b.order_id,b]));
  const bases=orderIds.map((id)=>byId.get(id)!).filter(Boolean);
  // The report's own deductions are read beside the investors' figures and applied after them, as before.
  const [,adjustments]=await Promise.all([addInvestors(db,bases,false,opts.promotions),reportAdjustments(db,bases.map((b)=>b.order_id))]);
  applyReportAdjustments(bases,adjustments);
  if(!opts.summary)await enrichOrderCostProjections(db,bases);return {bases,total:total?.total??0,truncated:false};
}
/** These orders as the period reads them today, delivered ones only (closedBooks.ts diffs them against their stored figures). */
async function liveBases(db:D1Database,ids:string[]):Promise<OrderProfitBase[]>{
  if(!ids.length)return [];
  const chunks:string[][]=[];for(let i=0;i<ids.length;i+=250)chunks.push(ids.slice(i,i+250));
  const bases=(await Promise.all(chunks.map((c)=>getOrderProfitBases(db,c)))).flat().filter((b)=>s(b.order.status)==='delivered');
  const [,adjustments]=await Promise.all([addInvestors(db,bases,false),reportAdjustments(db,bases.map((b)=>b.order_id))]);
  applyReportAdjustments(bases,adjustments);
  return bases;
}
adminFinanceWorkspaceRoutes.get('/participant-report',async c=>{const r=range(c.req.query('from'),c.req.query('to'));return c.json({success:true,...await participantReport(c.env.DB,r)});});
/**
 * THE PERIOD, READ ONCE (redesign step 4, DECISIONS row 316): /summary and every view of /export.csv but the line file
 * are built here, so a file never disagrees with the screen it was exported from. One set of queries, one set of rules:
 * the orders and their state, the products and sections, the days, «known» and «waiting», the overheads.
 */
async function periodFigures(db:D1Database,r:{from:string;to:string},opts:{freeze?:boolean}={}){
  // The period's promotions are read beside the orders (DECISIONS row 397): the orders' promotion shares and the
  // unallocated part below come from ONE memo, which knows from this read which months have an enabled promotion.
  // F5 (DECISIONS row 402): the owner's freeze switch rides in the SAME statement (one row even with no promotion), so the
  // report pays nothing for it, on or off, and never reads a stale value.
  const promotionsAndSwitch=db.prepare(`SELECT p.*,CASE WHEN p.currency='IQD' THEN p.amount_minor ELSE p.amount_minor/100.0 END amount,f.v AS freeze_setting
    FROM (SELECT (SELECT value FROM admin_settings WHERE key=?) AS v) f LEFT JOIN finance_monthly_promotions p ON p.month BETWEEN ? AND ? ORDER BY p.month,p.id`)
    .bind(FREEZE_KEY,r.from.slice(0,7),r.to.slice(0,7)).all<Row>();
  const promotionsRead=promotionsAndSwitch.then((p)=>({...p,results:(p.results??[]).filter((x)=>x.id!==null&&x.id!==undefined).map(({freeze_setting:_switch,...x})=>x)}));
  promotionsRead.catch(()=>undefined);// awaited below; never an unhandled rejection if the orders fail first
  const freezeRead=opts.freeze!==undefined?Promise.resolve(opts.freeze):promotionsAndSwitch.then((p)=>freezeValueOn(p.results?.[0]?.freeze_setting),()=>false);
  const memo=new PromotionMemo(db,{from:r.from.slice(0,7),to:r.to.slice(0,7),enabled:promotionsRead.then((p)=>new Set((p.results??[]).filter((x)=>n(x.enabled)===1).map((x)=>s(x.month))))});
  const {bases,truncated}=await selectOrders(db,r,{summary:true,promotions:memo});
  // An expense linked to an order is that order's cost while the order can still be
  // delivered (it waits for it, and is counted on its delivery). Once the order ended
  // without a delivery — cancelled, returned, refunded — it is a cost of the shop like
  // rent, on its own day; before 2026-11-11 it vanished from every figure (DECISIONS row 313).
  // Since redesign step 5 (DECISIONS row 317) where each expense counts is one fragment (financeExpenseKinds.ts) that
  // GET /expenses reads too: the general expenses by day and the costs still waiting for their orders come from it.
  //
  // Everything below reads independently of everything else in its wave (DECISIONS row 397): the spools' offers
  // (fileUnderOffer, which only renames sections), the expenses, the errors, the claims (by line id and cost, which
  // the offers do not touch) and the unallocated promotion months, then the co-pay days beside the section names.
  const promotions=await promotionsRead;
  const unallocatedMonths=[...new Set((promotions.results??[]).map((p)=>s(p.month)))].filter((month)=>`${month}-01`>=r.from&&`${month}-01`<=r.to);
  const [,spent,failures,postingErrors,serviceClaims,monthShares]=await Promise.all([
    fileUnderOffer(db,bases),
    periodExpenses(db,r),
    db.prepare('SELECT event_key id,order_id,message,last_attempt_at FROM finance_posting_errors WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY last_attempt_at DESC LIMIT 100').bind(JSON.stringify(bases.map((b)=>b.order_id))).all<Row>(),
    postingErrorOrders(db,bases),
    // Printer services phase 3 (DECISIONS row 347): the claims' money. Their costs are already general expenses of their
    // cost day (shown as a line, never subtracted twice); the Care co-pay collected is service income (owner ruling D2),
    // added to the period's net. null / 0 on a database without 0236.
    // Phase 8 (DECISIONS row 364): the draw prizes delivered in the period are priced from these same lines; the co-pays by day feed the days.
    serviceClaimsSummary(db,r,{lines:bases.flatMap((b)=>b.lines.map((l)=>({id:l.id,cogs_iqd:l.cogs_iqd})))}),
    memo.load(unallocatedMonths)]);
  const expenseDays:Row[]=spent.days,totals=sumRows(bases.map((b)=>b.totals));totals.orders_count=bases.length;totals.general_expenses_iqd=spent.general_iqd;
  // Costs entered in the period for orders still on their way: not in this period's net, and named so they are not lost.
  totals.general_waiting_iqd=spent.waiting_iqd;
  let unallocated=0;const unallocatedDays=new Map<string,number>();
  for(const month of unallocatedMonths){const amount=monthShares.get(month)!.unallocated_iqd;unallocated+=amount;unallocatedDays.set(`${month}-01`,amount);}
  totals.unallocated_promotion_iqd=unallocated;
  const lines=bases.flatMap((b)=>b.lines);
  const [serviceDays,categories]=await Promise.all([serviceClaims?.copay_iqd?serviceIncomeDays(db,r):Promise.resolve(new Map<string,number>()),
    withSectionNames(db,[...grouped(lines,'main',postingErrors),...grouped(lines,'sub',postingErrors)])]);
  const serviceIncome=serviceClaims?.copay_iqd??0;totals.service_income_iqd=serviceIncome;
  totals.owner_period_net_iqd=totals.owner_net_iqd===null||truncated?null:n(totals.owner_net_iqd)-n(totals.general_expenses_iqd)-unallocated+serviceIncome;
  // F4/F5 at the period level: «الصافي بعد خصومات التقرير» — the orders after their own
  // deductions (coupon, credited price protection AND a returned trade-in credit, as each
  // order and product already counts it), minus the period's overheads (DECISIONS row 313).
  totals.owner_period_net_after_report_adjustments_iqd=totals.owner_period_net_iqd===null||totals.net_after_report_adjustments_iqd===null?null:n(totals.net_after_report_adjustments_iqd)-n(totals.general_expenses_iqd)-unallocated+serviceIncome;
  if(truncated)totals.owner_net_iqd=null;
  // A CLOSED MONTH NEVER CHANGES (owner decision (b), 2026-12-14; FINANCE-DECISIONS §2; worker/lib/closedBooks.ts). With the
  // switch on, a closed month's orders count at their stored figures and a later change of one counts as the dated line
  // the sweep wrote for it (finance_closed_month_lines), in the open month of its day; nothing is computed from the day of
  // the read. The detail tables below still show each order as it is today. Off: nothing here runs.
  let closedBooks:Row|undefined,bookLines:BookLine[]=[];
  if(await freezeRead){
    const view=await freezeView(db,r,bases);
    bookLines=view.lines;
    const live=pick(totals,HEADLINE_FIELDS);
    if(view.frozenMonths.length||view.lines.length)Object.assign(totals,frozenHeadline(view,totals,truncated));
    closedBooks={on:true,frozen_months:view.frozenMonths,lines:view.lines,live_headline:live};
  }
  const exceptions:Row[]=[...(failures.results??[]).map((e)=>({...e,type:'posting_failed'}))];
  for(const b of bases)for(const warning of b.warnings)exceptions.push({id:`${b.order_id}:${warning}`,order_id:b.order_id,type:warning.split(':')[0],message:warning.startsWith('cost:')?'تكلفة البضاعة تحتاج تثبيت FIFO أو تحققًا ماليًا خاصًا':warning==='investor:pending'?'توزيع المستثمر ينتظر التسوية':'يوجد بند مالي يحتاج مراجعة'});
  for(const b of bases)if(n(b.totals.pending_costs)>0)exceptions.push({id:`${b.order_id}:pending_cost`,order_id:b.order_id,type:'pending_cost',message:'الأجور أو المواد تنتظر تثبيت التكلفة'});
  const answer={success:true,range:r,totals,...knownAndMissing(bases,n(totals.general_expenses_iqd),unallocated,truncated,postingErrors,serviceIncome),orders:bases.map((b)=>orderRow(b,postingErrors)),kinds:byKind(bases),products:grouped(lines,'product',postingErrors),categories,
    order_level:orderLevelOf(bases),chart_data:summaryCharts(bases,r,expenseDays,unallocatedDays,totals,truncated,serviceDays),exceptions:exceptions.slice(0,200),promotions:promotions.results??[],general_expenses_iqd:totals.general_expenses_iqd,truncated,allocation_basis:'sales_value',
    printer_breakdown:printerBreakdown(bases),service_claims:serviceClaims,service_income_iqd:serviceIncome,printer_part_from_day:PRINTER_PART_FROM_DAY,
    ...(closedBooks?{closed_books:closedBooks}:{})};
  return {answer,bases,truncated,expenseDays,unallocatedDays,totals,bookLines};
}
adminFinanceWorkspaceRoutes.get('/summary',async(c)=>{
  const db=c.env.DB,r=range(c.req.query('from'),c.req.query('to')),display=displayOf(c.req.query('display'));
  const {answer,bases,truncated,expenseDays,unallocatedDays,totals}=await periodFigures(db,r);
  if(display==='IQD')return c.json(answer);
  return c.json({...answer,display_usd:await summaryInUsd(db,bases,r,expenseDays,unallocatedDays,truncated,n(totals.pending_costs)>0,undefined,n(totals.service_income_iqd))});
});
adminFinanceWorkspaceRoutes.get('/missing-costs',async(c)=>{
  const db=c.env.DB,r=range(c.req.query('from'),c.req.query('to'));
  const {bases,truncated}=await selectOrders(db,r,{summary:true});
  const lines=missingCostLines(bases);
  const ids=[...new Set(lines.map((l)=>l.product_id).filter((id):id is string=>!!id))];
  // A product with no stock batch cannot cost its next sale either: say so beside it.
  const stocked=ids.length?((await db.prepare('SELECT DISTINCT product_id FROM inventory_lots WHERE product_id IN (SELECT value FROM json_each(?)) AND unit_cost_iqd IS NOT NULL').bind(JSON.stringify(ids)).all<{product_id:string}>()).results??[]).map((x)=>x.product_id):[];
  // The cost saved on the product today for each line's exact selection (DECISIONS row 370): the sheet prefills it,
  // and the minute tick confirms it (no button, owner 2026-11-30). Null for a line priced in its order (stock, pre-order) or with none saved.
  const saved=await savedUnitCosts(db,bases.flatMap((base)=>base.lines.filter((line)=>savedCostCandidate(base,line)).map((line)=>({base,line}))));
  return c.json({success:true,range:r,truncated,lines:lines.map((l)=>({...l,saved_unit_iqd:saved.get(l.line_id)??null})),stocked});
});
adminFinanceWorkspaceRoutes.get('/orders',async(c)=>{
  const r=range(c.req.query('from'),c.req.query('to')),offset=whole(c.req.query('offset')??0,'الصفحة',0,100000);
  const kind=text(c.req.query('kind'),20);if(kind&&!['normal','quick_buy','gift'].includes(kind))throw badRequest('نوع الطلب غير معروف');
  const display=displayOf(c.req.query('display'));
  const result=await selectOrders(c.env.DB,r,{offset,q:text(c.req.query('q'),100),kind});
  const postingErrors=await postingErrorOrders(c.env.DB,result.bases);
  const answer={success:true,orders:result.bases.map((b)=>orderRow(b,postingErrors)),total:result.total,offset,range:r};
  if(display==='IQD')return c.json(answer);
  const steps=await usdSteps(c.env.DB,result.bases.map((b)=>instantOf(b.order.created_at)));
  const orders=ordersInUsd(result.bases,steps,await lotRatesOf(c.env.DB,result.bases));
  return c.json({...answer,display_usd:!orders||(!steps?.today&&!steps?.steps.length)?unavailableUsd():{available:true,today_rate:steps?.today??null,...basisCounts(orders),orders:orderBlock(orders)}});
});
/** The Levo Care part-offer discount used on one order (0243); 0 on a database without it. Informational. */
async function carePartDiscountOf(db:D1Database,orderId:string):Promise<number>{
  const row=await db.prepare("SELECT COALESCE(SUM(x.amount_iqd),0) total FROM care_part_grants g JOIN coupon_redemption_extras x ON x.coupon_id=g.coupon_id AND x.state='active' WHERE x.order_id=?").bind(orderId).first<{total:number}>()
    .catch((e:unknown)=>{if(isSchemaMissing(e))return null;throw e;});
  return Math.trunc(n(row?.total));
}
async function detail(db:D1Database,id:string,canVerify=true){
  const base=await getOrderProfitBase(db,id);if(base.order.seller_type!=='levonis')throw notFound('Order not found');
  await addInvestors(db,[base],true);
  applyReportAdjustments([base],await reportAdjustments(db,[base.order_id]));
  // Cancelled after its delivery: its sale reads as reversed like a return, and `sale_reversal` says what the journal did (DECISIONS row 318).
  if(base.order.status==='cancelled'&&base.order.delivered_at)Object.assign(reverseLikeAReturn(base),{sale_reversal:await saleReversalOf(db,base.order_id)});
  await enrichOrderCostProjections(db,[base],true);
  await enrichOrderProfitReview(db,base,canVerify);
  // Printer services phase 3: this order's printer / services / kits / membership split (report-only).
  (base as unknown as Row).printer_breakdown=printerBreakdown([base]);
  // Phase 8 (DECISIONS row 364): does ruling R1 govern this order's shares (delivered from the rule's first day, or not yet)?
  // And the Levo Care part-offer discount used on it — a coupon discount already inside its figures, shown only.
  Object.assign(base as unknown as Row,{printer_part_rule:printerPartRuleApplies(base.order),printer_part_from_day:PRINTER_PART_FROM_DAY,care_part_discount_iqd:await carePartDiscountOf(db,base.order_id)});
  const history=await db.prepare('SELECT a.id,a.order_item_id line_id,a.field,a.old_value_iqd,a.new_value_iqd,a.version,a.actor_id,u.name actor_name,a.created_at,a.reason,a.journal_id FROM finance_order_adjustments a LEFT JOIN users u ON u.id=a.actor_id WHERE a.order_id=? ORDER BY a.version DESC LIMIT 200').bind(id).all<Row>();
  const wages=await db.prepare("SELECT a.id,c.order_item_id line_id,'amount_iqd' field,a.before_iqd old_value_iqd,a.after_iqd new_value_iqd,a.actor_id,u.name actor_name,a.created_at,a.kind,0 version FROM finance_cost_adjustments a JOIN finance_order_costs c ON c.id=a.cost_id LEFT JOIN users u ON u.id=a.actor_id WHERE c.order_id=? ORDER BY a.created_at DESC LIMIT 200").bind(id).all<Row>();
  return {...base,history:[...(history.results??[]),...(wages.results??[])].sort((a,b)=>s(b.created_at).localeCompare(s(a.created_at))).slice(0,200)};
}
adminFinanceWorkspaceRoutes.get('/orders/:id',async(c)=>{
  const actor=c.get('user')!,display=displayOf(c.req.query('display'));
  const permissions=(await c.env.DB.prepare("SELECT capability,allowed FROM ops_permissions WHERE user_id=? AND capability IN ('accounting','rules')").bind(actor.id).all<{capability:string;allowed:number}>()).results??[];
  // Owner, or (only once delegation exists) a cost grantee with an explicit
  // permission row: a missing row no longer means allowed (owner decision 2).
  const canVerify=isOwner(c.env,actor)||(canViewCost(c.env,actor)&&permissions.find(p=>p.capability==='accounting')?.allowed===1);
  const canReconcile=isOwner(c.env,actor)||(canViewCost(c.env,actor)&&permissions.find(p=>p.capability==='rules')?.allowed===1);
  const answer={success:true,...await detail(c.env.DB,c.req.param('id'),canVerify),can_reconcile:canReconcile};
  if(display==='IQD')return c.json(answer);
  const steps=await usdSteps(c.env.DB,[instantOf(answer.order.created_at)]);
  const order=ordersInUsd([answer],steps,await lotRatesOf(c.env.DB,[answer]))?.get(answer.order_id);
  return c.json({...answer,display_usd:!order?unavailableUsd():{available:true,today_rate:steps?.today??null,usd_basis:order.usd_basis,fx_rate_snapshot:order.fx_rate_snapshot,cents:order.cents,lines:Object.fromEntries(order.lines),batch_cost_lines:order.batch_lines}});
});
adminFinanceWorkspaceRoutes.post('/orders/:id/adjustments',async(c)=>{
  const db=c.env.DB,actor=c.get('user')!,id=c.req.param('id');await requireCapability(c.env,actor,'accounting');
  const body=await c.req.json<Row>(),field=text(body.field,40) as ProfitField,value=whole(body.value_iqd,'القيمة الجديدة'),lineId=text(body.line_id,100)||null;
  if(!profitFields.includes(field))throw badRequest('الحقل المالي غير صحيح');
  const operationId=body.operation_id===undefined?newId('profitop'):str(body.operation_id,'رقم العملية',{min:8,max:100});
  const result=await writeAdjustment(db,actor.id,{id,field,value,lineId,operationId,version:body.version});
  const reconciliationPending=await reconcileWorkspace(db,id,actor.id,baghdadDay());
  return c.json(result.already?{success:true,already:true,reconciliation_pending:reconciliationPending,...await detail(db,id)}
    :{success:true,reconciliation_pending:reconciliationPending,accounting_pending:result.accounting_pending,...await detail(db,id)});
});
/**
 * «التكاليف الناقصة»: the owner's price of ONE PIECE for one line (owner 2026-11-10).
 * The server decides what it covers — the pieces the customer kept; a return put back
 * in stock is not a cost of the sale — and writes it through the same correction as
 * the order sheet, as the line's cost itself (planProfitAdjustment), never as a
 * change to its sale-time estimate.
 * Refused: a line with pieces from a stock batch (their batch cost is known; it is set
 * in the order itself), a pre-order line (its batch, once linked, brings the actual
 * cost) and a line whose pieces changed since the list was read.
 * Left as it is: a line priced meanwhile (a batch linked, a cost set in its order).
 * The order's version is read here, so two products of one order can be priced from
 * the same list one after the other. Its own rate bucket (`limitInstead` above).
 */
adminFinanceWorkspaceRoutes.post('/missing-costs/lines',async(c)=>{
  const db=c.env.DB,actor=c.get('user')!;await requireCapability(c.env,actor,'accounting');
  const body=await c.req.json<Row>(),id=str(body.order_id,'رقم الطلب',{min:1,max:100}),lineId=str(body.line_id,'رقم البند',{min:1,max:100});
  const unit=whole(body.unit_iqd,'سعر القطعة'),costQty=whole(body.cost_qty,'عدد القطع',0,1e6),value=unit*costQty;
  if(!Number.isSafeInteger(value)||value>1e12)throw badRequest('القيمة المالية غير صحيحة');
  const operationId=str(body.operation_id,'رقم العملية',{min:8,max:100});
  const result=await writeAdjustment(db,actor.id,{id,field:'cogs_iqd',value,lineId,operationId,check:(current)=>missingCostCheck(current,lineId,costQty)});
  const reconciliationPending=result.skipped?false:await reconcileWorkspace(db,id,actor.id,baghdadDay());
  return c.json({success:true,already:result.already,skipped:result.skipped,reconciliation_pending:reconciliationPending,accounting_pending:result.accounting_pending});
});
/**
 * «التكاليف ← ترويج الشهر» (redesign step 5, DECISIONS row 317) reads, beside the month's promotion and its rate suggestion:
 * WHO CARRIES IT — the month's products, each with its pieces, its net sales and its share of the promotion, from the very
 * line shares every order carries (monthlyPromotionShares: the rule does not change; a bundle's parent is never a line of its
 * own, a drawn spool is filed under its offer), so the rows add up to `total_iqd` exactly — with the month's sales and line
 * count; and THE HISTORY of its edits (finance_promotion_history, migration 0163), newest first, each with who made it and the
 * amount and month before and after (an edit can move a promotion to another month: both months list it, and the page says
 * so), the latest PROMOTION_HISTORY_LIMIT of them and `history_truncated` when there are more. `month` must be a month (400).
 */
type PromotionState={month:string;currency:string;amount:number;exchange_rate:number;amount_iqd:number;enabled:boolean};
function promotionState(json:string):PromotionState|null{
  let v:Row;try{v=JSON.parse(json) as Row;}catch{return null;}
  if(!v||typeof v!=='object'||v.amount_minor===undefined)return null;
  return {month:s(v.month),currency:s(v.currency),amount:n(v.amount_minor)/(v.currency==='IQD'?1:100),exchange_rate:n(v.exchange_rate),amount_iqd:n(v.amount_iqd),enabled:n(v.enabled)===1||v.enabled===true};
}
adminFinanceWorkspaceRoutes.get('/promotions',async(c)=>{
  const month=text(c.req.query('month'),7)||baghdadDay().slice(0,7);
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw badRequest('الشهر غير صحيح / Invalid month','PROMOTION_MONTH_INVALID');
  const allocation=await monthlyPromotionShares(c.env.DB,month);
  // P-A F3: a SUGGESTION for the rate field — the shop's USD/IQD in force on the
  // month's first day (worker/lib/fx/historyRate), never the wallet's. The page
  // shows it and fills the field only when the owner taps it; the server never
  // books a promotion at it unless that rate is sent as the rate actually paid.
  const start=baghdadDayStart(`${month}-01`),steps=start===null?null:await usdSteps(c.env.DB,[start]),hit=usdRateAt(steps,start);
  const rate_suggestion=hit?{rate:hit.rate,date:`${month}-01`,usd_basis:hit.basis}:null;
  const edits=(await c.env.DB.prepare(PROMOTION_HISTORY_SQL).bind(month,month).all<Row>()).results??[];
  const history=edits.slice(0,PROMOTION_HISTORY_LIMIT).map((h)=>({id:s(h.id),promotion_id:s(h.promotion_id),version:n(h.version),at:s(h.created_at),actor_id:s(h.actor_id),actor_name:h.actor_name==null?null:s(h.actor_name),
    before:promotionState(s(h.before_json)),after:promotionState(s(h.after_json))}));
  return c.json({success:true,month,promotions:allocation.promotions,total_iqd:allocation.total_iqd,unallocated_iqd:allocation.unallocated_iqd,allocation_basis:'sales_value',rate_suggestion,
    products:allocation.products,sales_iqd:allocation.sales_iqd,lines_count:allocation.lines_count,history,history_truncated:edits.length>PROMOTION_HISTORY_LIMIT});
});
/**
 * «التكاليف ← المصاريف العامة» (redesign step 5, DECISIONS row 317): the period's expense entries, each with where it counts
 * (financeExpenseKinds.ts: general, the month's promotion, an order's wage or material, a courier's fee, linked to a delivered
 * order, to one on its way, or to one that ended without a delivery), its category in three languages, its cost-centre tag
 * and the order or the promotion's month it counts with; and the period's sums from the same statement /summary reads —
 * `general_iqd` is the statement's «المصاريف العامة», `waiting_iqd` its «تنتظر تسليم طلباتها», `by_category` the general
 * entries by category (they add up to `general_iqd`), `by_kind` every entry, so the page can say why the ledger's total of
 * every entry is not the general figure. Voided rows only with `include_voided=1`, flagged, and never in a sum. The period is
 * at most a year (400), as /summary's; the door is the owner's (cost read), as for every route here.
 *
 * The independent review of step 5: the general entries are listed first (EXPENSE_ROWS_SQL), so the first EXPENSE_ROW_LIMIT
 * rows cut the other kinds before the rent the page and the drawer list; `truncated` still says a row was left out, and the
 * page takes every heading and its emptiness from the totals, never from the rows it was given. `closed_months` names the
 * months of the period whose accounting is closed: their entries cannot change, so the page offers no edit there.
 */
adminFinanceWorkspaceRoutes.get('/expenses',async(c)=>{
  const db=c.env.DB,r=range(c.req.query('from'),c.req.query('to')),voided=['1','true'].includes(c.req.query('include_voided')??'')?1:0;
  const [totals,rows,closed]=await Promise.all([periodExpenses(db,r),db.prepare(EXPENSE_ROWS_SQL).bind(r.from,r.to,voided,EXPENSE_ROW_LIMIT+1).all<Row>(),
    db.prepare(CLOSED_MONTHS_SQL).bind(r.from.slice(0,7),r.to.slice(0,7)).all<Row>()]);
  const list=(rows.results??[]).slice(0,EXPENSE_ROW_LIMIT).map((e)=>({id:s(e.id),expense_day:s(e.expense_day),amount_iqd:n(e.amount_iqd),title:s(e.title),note:s(e.note),series_id:e.series_id==null?null:s(e.series_id),
    category_id:s(e.category_id),category:{name_ar:s(e.category_name_ar),name_en:s(e.category_name_en),name_ckb:s(e.category_name_ckb)},
    kind:s(e.expense_kind),counts_as_general:isGeneralKind(s(e.expense_kind)),order_id:e.order_id==null?null:s(e.order_id),order_status:e.order_status==null?null:s(e.order_status),
    promotion_month:e.promotion_month==null?null:s(e.promotion_month),center_id:e.center_id==null?null:s(e.center_id),center_name:e.center_name==null?null:s(e.center_name),
    voided:e.voided_at!=null,void_reason:s(e.void_reason)}));
  const {general_iqd,waiting_iqd,all_iqd,entries,by_kind,by_category}=totals;
  return c.json({success:true,range:r,rows:list,truncated:(rows.results??[]).length>EXPENSE_ROW_LIMIT,totals:{general_iqd,waiting_iqd,all_iqd,entries,by_kind,by_category},
    closed_months:(closed.results??[]).map((m)=>s(m.month))});
});
async function promotionValues(db:D1Database,b:Row,old?:Row){
  const month=b.month===undefined?s(old?.month):text(b.month,7);if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw badRequest('الشهر غير صحيح');
  const currency=b.currency===undefined?s(old?.currency||'USD'):text(b.currency,3);if(!['IQD','USD','EUR','CNY'].includes(currency))throw badRequest('العملة غير صحيحة');
  const amount=b.amount===undefined&&old?n(old.amount_minor)/(old.currency==='IQD'?1:100):decimal(b.amount,'المبلغ',0.01),scale=currency==='IQD'?1:100;
  const minor=Math.round(amount*scale);if(!Number.isSafeInteger(minor)||minor<=0||Math.abs(amount*scale-minor)>0.000001)throw badRequest('عدد المنازل العشرية غير صحيح');
  // P-A F3 (owner brief 2026-10-09; owner decision 9): a promotion in another
  // currency is booked at the rate ACTUALLY PAID. The wallet's 1 USD = 1,400
  // IQD used to fill a missing rate and was stored as the expense — a rate
  // nobody paid. Now a missing rate is refused unless an existing row of the
  // same currency already carries its own (an edit keeps the stored rate);
  // the page only SUGGESTS the shop's rate, it never submits it.
  const missing=b.exchange_rate===undefined||b.exchange_rate===null||b.exchange_rate==='';
  const fx=currency==='IQD'?1:missing?(old&&currency===old.currency?n(old.exchange_rate):0):decimal(b.exchange_rate,'سعر التحويل',0.000001);
  if(!Number.isFinite(fx)||fx<=0)throw badRequest(serverMessage('PROMOTION_RATE_REQUIRED'),'PROMOTION_RATE_REQUIRED');
  const iqd=Math.round(amount*fx);whole(iqd,'قيمة الدينار',1);
  return {month,title:b.title===undefined?s(old?.title||'ترويج شهري'):text(b.title,200)||'ترويج شهري',currency,amount_minor:minor,exchange_rate:fx,amount_iqd:iqd,enabled:b.enabled===undefined?n(old?.enabled??1):b.enabled?1:0};
}
async function promotionWrite(db:D1Database,actor:string,id:string|null,b:Row,disable=false){
  const operationId=b.operation_id===undefined?newId('promoop'):str(b.operation_id,'رقم العملية',{min:8,max:100});
  const prior=await db.prepare('SELECT * FROM finance_promotion_history WHERE operation_id=?').bind(operationId).first<{promotion_id:string;actor_id:string;after_json:string}>();
  const request=JSON.stringify({...b,operation_id:undefined,disable});
  if(prior){const after=JSON.parse(prior.after_json) as Row;if(prior.actor_id!==actor||(id&&id!==prior.promotion_id)||after.request!==request)throw conflict('رقم العملية مستخدم لتعديل آخر');return {id:prior.promotion_id,already:true};}
  const old=id?await db.prepare('SELECT * FROM finance_monthly_promotions WHERE id=?').bind(id).first<Row>():null;if(id&&!old)throw notFound('الترويج غير موجود');
  if(old&&b.version!==undefined&&whole(b.version,'النسخة')!==n(old.version))throw conflict('تغير الترويج؛ حدّث الصفحة');
  const value=await promotionValues(db,disable?{...b,enabled:false}:b,old??undefined),day=`${value.month}-01`,now=new Date().toISOString();
  await periodOpen(db,day);if(old)await periodOpen(db,`${s(old.month)}-01`);
  const promotionId=id??newId('promo'),expenseId=s(old?.expense_id)||newId('expense'),version=n(old?.version)+1,src=await systemSourceSql(db);
  if(value.enabled&&await db.prepare('SELECT 1 FROM finance_monthly_promotions WHERE month=? AND enabled=1 AND id<>?').bind(value.month,promotionId).first())throw conflict('يوجد ترويج فعال لهذا الشهر؛ عدّل قيمته');
  const statements:D1PreparedStatement[]=[...fence(db,`NOT EXISTS(SELECT 1 FROM finance_monthly_promotions WHERE month=? AND enabled=1 AND id<>?) OR ?=0`,[value.month,promotionId,value.enabled])];
  if(old)statements.push(...fence(db,'EXISTS(SELECT 1 FROM finance_monthly_promotions WHERE id=? AND version=?)',[promotionId,n(old.version)]),db.prepare('INSERT INTO ops_guards(id,ok) VALUES (?,1)').bind(`promotion-write:${expenseId}`),
    db.prepare(`UPDATE operating_expenses SET amount_iqd=?,expense_day=?,title=?,updated_at=?,voided_at=?,voided_by=?,void_reason=?${src.col?",source='system'":''} WHERE id=?`).bind(value.amount_iqd,day,value.title,now,value.enabled?null:now,value.enabled?null:actor,value.enabled?'':'إيقاف الترويج الشهري',expenseId));
  else statements.push(db.prepare(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,created_by,created_at,updated_at,voided_at,voided_by${src.col}) VALUES (?,?,?,?,?,?,?,?,?,?${src.val})`).bind(expenseId,'exp_owner_marketing',value.amount_iqd,day,value.title,actor,now,now,value.enabled?null:now,value.enabled?null:actor));
  statements.push(...await planExpenseAccounting(db,{id:expenseId,actor,title:value.title,day,amount:value.amount_iqd,fresh:!old,void:!value.enabled}));
  if(old)statements.push(db.prepare('UPDATE finance_monthly_promotions SET month=?,title=?,currency=?,amount_minor=?,exchange_rate=?,amount_iqd=?,enabled=?,version=?,updated_at=? WHERE id=?').bind(value.month,value.title,value.currency,value.amount_minor,value.exchange_rate,value.amount_iqd,value.enabled,version,now,promotionId));
  else statements.push(db.prepare('INSERT INTO finance_monthly_promotions(id,month,title,currency,amount_minor,exchange_rate,amount_iqd,enabled,expense_id,version,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(promotionId,value.month,value.title,value.currency,value.amount_minor,value.exchange_rate,value.amount_iqd,value.enabled,expenseId,version,actor,now,now));
  const after={id:promotionId,...value,expense_id:expenseId,version,request};
  statements.push(db.prepare('INSERT INTO finance_promotion_history(id,promotion_id,operation_id,version,before_json,after_json,actor_id,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(newId('promohist'),promotionId,operationId,version,JSON.stringify(old??{}),JSON.stringify(after),actor,now));
  if(old)statements.push(db.prepare('DELETE FROM ops_guards WHERE id=?').bind(`promotion-write:${expenseId}`));
  statements.push(...(await auditStatements(db,actor,'finance.monthly_promotion',promotionId,{before:old,after})).statements);
  try{await db.batch(statements);}catch(e){if(/CHECK constraint|UNIQUE constraint/.test(String(e)))throw conflict('تغير الترويج أثناء الحفظ؛ حدّث الصفحة');throw e;}
  return {id:promotionId,promotion:{...after,amount:value.amount_minor/(value.currency==='IQD'?1:100)}};
}
adminFinanceWorkspaceRoutes.post('/promotions',async(c)=>{const actor=c.get('user')!;await requireCapability(c.env,actor,'accounting');return c.json({success:true,...await promotionWrite(c.env.DB,actor.id,null,await c.req.json<Row>())});});
adminFinanceWorkspaceRoutes.patch('/promotions/:id',async(c)=>{const actor=c.get('user')!;await requireCapability(c.env,actor,'accounting');return c.json({success:true,...await promotionWrite(c.env.DB,actor.id,c.req.param('id'),await c.req.json<Row>())});});
adminFinanceWorkspaceRoutes.delete('/promotions/:id',async(c)=>{const actor=c.get('user')!;await requireCapability(c.env,actor,'accounting');return c.json({success:true,...await promotionWrite(c.env.DB,actor.id,c.req.param('id'),{},true)});});
// An amount is written as a number, so a spreadsheet sums it (a loss included); only
// text that could start a formula gets the leading «'» (DECISIONS row 313). Since the
// independent review of step 4 that includes text starting with white space (a line feed,
// a space — a spreadsheet that trims it would read the formula behind it) and with the
// full-width ＝ ＋ － ＠: a customer writes their own name. A finance file is never read
// back in, so nothing has to take the quote off again.
const csvCell=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?String(v):`"${s(v).replace(/^[\s=+\-@＝＋－＠]/,"'$&").replace(/"/g,'""')}"`;
/**
 * What an order deducts beyond its lines: a line carries the order coupon only up to its own
 * goods, so the rest of a coupon larger than the goods (it cut the shipping, then the COD fee)
 * stays with the order (applyReportAdjustments). The export gives it its own order-level row
 * (`row_kind` 'order_level'), so each deduction column, and the net after them, adds up to the
 * orders' own figures (review R3, DECISIONS row 313). Null: nothing is left at the order level.
 */
const REPORT_DEDUCTIONS=['coupon_iqd','price_protection_iqd','trade_in_credit_returned_iqd'] as const;
function orderLevelDeductions(b:OrderProfitBase):Row|null{
  const totals=b.totals as unknown as Row,lines=b.lines as unknown as Row[];
  const rest=Object.fromEntries(REPORT_DEDUCTIONS.map((f)=>[f,n(totals[f])-lines.reduce((v,l)=>v+n(l[f]),0)]));
  if(REPORT_DEDUCTIONS.every((f)=>rest[f]===0))return null;
  return {...rest,net_after_report_adjustments_iqd:b.totals.net_after_report_adjustments_iqd==null?null:-REPORT_DEDUCTIONS.reduce((v,f)=>v+rest[f],0),row_kind:'order_level'};
}
/**
 * WHAT NO PRODUCT AND NO SECTION CARRIES (the independent review of step 4, money lens). The rest above — a coupon larger
 * than the goods, a price protection or a returned trade-in credit no line carries — is on the order but on no product and
 * no section, so the products' and the sections' «صافيك» added up to more than the orders', with nothing on screen to say
 * why. /summary names it once (`order_level`, the same rest for the products and both levels of sections), and their tables
 * and files give it a row of its own, so each grouping adds up to the orders. Its net is unknown while an order it comes
 * from has none, as a product's is. Null: nothing is left at the order level.
 */
function orderLevelOf(bases:OrderProfitBase[]){
  const rows=bases.flatMap((b):Row[]=>{const r=orderLevelDeductions(b);return r?[{...r,order_id:b.order_id}]:[];});
  if(!rows.length)return null;
  const sum=(f:string)=>rows.some((r)=>r[f]===null)?null:rows.reduce((v,r)=>v+n(r[f]),0);
  return {coupon_iqd:n(sum('coupon_iqd')),price_protection_iqd:n(sum('price_protection_iqd')),trade_in_credit_returned_iqd:n(sum('trade_in_credit_returned_iqd')),
    net_after_report_adjustments_iqd:sum('net_after_report_adjustments_iqd'),order_ids:rows.map((r)=>s(r.order_id)),orders_count:rows.length};
}
/** The order-level row's name in the files' name columns (the screens word it themselves). */
const ORDER_LEVEL_NAMES=['خصومات على مستوى الطلب','Order-level deductions','داشکاندنەکانی ئاستی داواکاری'] as const;
/**
 * THE EXPORT FOLLOWS THE PAGE (redesign step 4, DECISIONS row 316). `view=lines` (the default) is the line file it always
 * was, byte for byte. `view=orders` is Reports → Orders, one row per order with where it stands and its cash;
 * `&part=calculated|waiting` keeps the orders of one column of the statement and adds that column's share of the
 * period's overheads as a last row (`row_kind` 'overhead'), so the file adds up to the column, as the figure drawer
 * does. `view=products` and `view=sections&level=main|sub` are the products and sections tables (the pieces kept and
 * returned apart), `view=days` the days. Every view but the lines is built from periodFigures, the read /summary
 * answers from. An unknown amount is an empty cell, never 0, so a spreadsheet's sum is the known sum the screen shows.
 * The independent review of step 4 adds what the page shows (exportFilter), the order-level row of the products and the
 * sections (orderLevelOf), `&part=period` (the drawer of a period with no order: its overheads alone), and the wages and
 * materials of a row whose costs still wait (`pending_costs`) as empty cells, as the screens show them. The second review adds
 * a product's and a section's own `unknown_lines` (grouped) and each day's `estimated_orders` and `unknown_refund_orders`
 * (dayCounts). The line file still writes a waiting wage's approved part: its bytes stay as they were (the owner's question).
 * The fourth review adds each order's `estimated_cost`: 1 when its known goods cost rests on a sale-time estimate (a waiting order's
 * too, as Reports → Orders names it), 0 when it is confirmed, empty beside an unknown one — so the column adds up to the goods-cost
 * total's «تقديري n», which the orders' `finance_state` alone cannot give.
 */
const EXPORT_VIEWS=['lines','orders','products','sections','days','expenses'] as const;
const csvFile=(rows:Row[],fields:readonly string[],name:string)=>new Response('\uFEFF'+[fields.map(csvCell).join(','),...rows.map((row)=>fields.map((f)=>csvCell(row[f])).join(','))].join('\r\n'),
  {headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${name}"`}});
// Phase 8 (DECISIONS row 364): `services_profit_iqd` («ربح الخدمات») — the printer services' part of retained_revenue_iqd, the shop's; already inside the revenue and the profit, never a further sum.
const MONEY_COLUMNS=['retained_revenue_iqd','services_profit_iqd','cogs_iqd','gross_profit_iqd','shipping_income_iqd','cod_tax_iqd','wages_iqd','materials_iqd','manual_direct_iqd','courier_fee_iqd','payment_fee_iqd','promotion_iqd'] as const;
const NET_COLUMNS=['investor_iqd','owner_net_iqd','coupon_iqd','price_protection_iqd','trade_in_credit_returned_iqd','net_after_report_adjustments_iqd'] as const;
const ORDER_COLUMNS=['order_id','delivered_day','customer_name','order_kind','finance_state','wait_reason','cash_state','revenue_iqd',...MONEY_COLUMNS,'general_expenses_iqd',...NET_COLUMNS,'collected_iqd','collection_difference_iqd','pending_costs','unknown_lines','unknown_refunds','estimated_cost','row_kind'] as const;
const GROUP_COLUMNS=['kept_qty','returned_qty',...MONEY_COLUMNS,...NET_COLUMNS,'finance_state','wait_reason','estimated_lines','orders_count','pending_costs','unknown_lines','unknown_refunds','row_kind'] as const;
// Since the second review of step 4 a day also says how many of its orders stand on a sale-time estimate and how many count an
// unrecorded refund as 0 (dayCounts), as the page does beside its cost, net and revenue; since the third, the estimates only
// beside a known cost (exportView), where the page names them.
const DAY_COLUMNS=['day','orders_count','revenue_iqd','cost_iqd','investor_iqd','deductions_iqd','service_income_iqd','net_after_report_adjustments_iqd','owner_net_iqd','unknown_lines','pending_costs','estimated_orders','unknown_refund_orders'] as const;
/** A week or a month of Reports → Days: its first and last day in the period, then the day's columns. */
const BUCKET_COLUMNS=['from','to',...DAY_COLUMNS.slice(1)] as const;
/** «غير مصنف» in the file's three name columns: a line with no section, or no subsection. */
const UNCLASSIFIED={main:['غير مصنف','Unclassified','پۆلێننەکراو'],sub:['بلا قسم فرعي','No subsection','بێ بەشی لاوەکی']} as const;
/**
 * THE FILE IS THE PAGE AS IT IS SHOWN (the independent review of step 4). A filtered page exported every row of the period
 * and a week view eleven days, so neither added up to its screen. The page sends what it shows — Reports → Orders its search
 * (`q`), status (`state`: a state or `reason:<why>`), type (`kind`) and the row or days it was opened on (`scope`:
 * `product:`, `main:` or `sub:` and an id, or `days:<from>:<to>`); a cash figure of the drawer the orders whose cash is due
 * or not recorded yet (`cash=due|open`); the products and the sections their search; the days their grouping (`by`) — and
 * the server applies it to its own rows by the screen's rules (reportTable.ts filterOrders, scopeIds, filterGroups,
 * groupDays). A value it does not know, or one the view does not read, is a 400, as an unknown view is.
 */
const WAIT_REASONS=['no_price','return_cost','wage_waits_cost','investor_waits','refund_unknown','other'] as const;
const EXPORT_READS:Record<string,readonly string[]>={lines:[],orders:['part','q','state','kind','scope','cash'],products:['q'],sections:['q'],days:['by'],expenses:[]};
type ExportFilter={part:string;q:string;state:string;kind:string;scope:string;cash:string;by:string};
function exportFilter(get:(key:string)=>string|undefined,view:string):ExportFilter{
  const f:ExportFilter={part:get('part')||'',q:(get('q')||'').trim().slice(0,100),state:get('state')||'',kind:get('kind')||'',scope:(get('scope')||'').slice(0,300),cash:get('cash')||'',by:get('by')||''};
  if(!['','calculated','waiting','period'].includes(f.part)||(f.part&&!EXPORT_READS[view].includes('part')))throw badRequest('جزء الطلبات غير معروف / Unknown order part','EXPORT_PART_INVALID');
  const known=(f.state===''||['confirmed','estimated','waiting',...WAIT_REASONS.map((r)=>`reason:${r}`)].includes(f.state))&&['','normal','quick_buy','gift'].includes(f.kind)
    &&(f.scope===''||/^(?:(?:product|main|sub):.+|days:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2})$/.test(f.scope))&&['','due','open'].includes(f.cash)&&['','day','week','month'].includes(f.by);
  if(!known||(['q','state','kind','scope','cash','by'] as const).some((k)=>f[k]&&!EXPORT_READS[view].includes(k)))throw badRequest('فلتر التصدير غير معروف / Unknown export filter','EXPORT_FILTER_INVALID');
  return f;
}
/** The orders a page was opened on (reportTable.ts scopeIds): a product's or a section's own, the order-level row's, or those delivered on those days. */
function scopeOrders(scope:string,answer:{products:Row[];categories:Row[];order_level:{order_ids:string[]}|null},days:ReadonlyMap<string,string>):Set<string>|null{
  if(!scope)return null;
  const [kind,...rest]=scope.split(':');
  if(kind==='days'){const [from,to]=rest;return new Set([...days].filter(([,d])=>d>=from&&d<=to).map(([id])=>id));}
  const id=rest.join(':');
  if(id==='order_level')return new Set(answer.order_level?.order_ids??[]);
  const rows=kind==='product'?answer.products:answer.categories.filter((c)=>c.level===kind);
  return new Set((rows.find((r)=>r.id===id)?.order_ids as string[]|undefined)??[]);
}
/** Reports → Days by week (from Saturday, the old report's bucketKeyOf) or by month, as reportTable.ts groupDays sums them: an amount unknown on one of its days is unknown. */
const weekOf=(day:string)=>{const t=Date.parse(`${day}T00:00:00Z`),dow=new Date(t).getUTCDay();return new Date(t-((dow+1)%7)*86400000).toISOString().slice(0,10);};
function dayBuckets(daily:Row[],by:'week'|'month'):Row[]{
  const out=new Map<string,Row>(),plus=(a:unknown,b:unknown)=>(a===null||b===null?null:n(a)+n(b));
  for(const d of daily){const day=s(d.day),key=by==='month'?day.slice(0,7):weekOf(day),row=out.get(key);
    if(!row){out.set(key,{...d,from:day,to:day});continue;}
    out.set(key,{from:row.from,to:day,orders_count:n(row.orders_count)+n(d.orders_count),revenue_iqd:n(row.revenue_iqd)+n(d.revenue_iqd),cost_iqd:plus(row.cost_iqd,d.cost_iqd),
      investor_iqd:plus(row.investor_iqd,d.investor_iqd),deductions_iqd:n(row.deductions_iqd)+n(d.deductions_iqd),service_income_iqd:n(row.service_income_iqd)+n(d.service_income_iqd),
      net_after_report_adjustments_iqd:plus(row.net_after_report_adjustments_iqd,d.net_after_report_adjustments_iqd),owner_net_iqd:plus(row.owner_net_iqd,d.owner_net_iqd),
      unknown_lines:n(row.unknown_lines)+n(d.unknown_lines),pending_costs:n(row.pending_costs)+n(d.pending_costs),
      estimated_orders:n(row.estimated_orders)+n(d.estimated_orders),unknown_refund_orders:n(row.unknown_refund_orders)+n(d.unknown_refund_orders)});}
  return [...out.values()];
}
/**
 * THE BOOKS' OWN CHECKS (the owner's brief, 2026-11-12, part 4; worker/lib/financeChecks.ts): each finds what should not
 * be, with its count, its money where it is money, and its first ids. Read on demand by the accounting page; the daily
 * alert runs the same set.
 */
adminFinanceWorkspaceRoutes.get('/accounting-checks',async(c)=>{
  // Beside the checks (money-fix F4, DECISIONS row 401): the statement that explains 2990 by reason class, and the
  // nightly recompute's last run with its differences. Both read-only; null on a database without their tables.
  // One after the other: the checks are one batch and the recompute's summary another, and a batch is not interleaved.
  // The 2990 statement is one plain read, so it goes beside the checks (one wait fewer, money-fix F5 review); the
  // recompute's summary is a batch and waits for the checks' batch.
  const [report,settlement_2990]=await Promise.all([runFinanceChecks(c.env.DB),settlement2990Statement(c.env.DB)]),recompute=await readRecomputeSummary(c.env.DB);
  return c.json({success:true,...report,settlement_2990,recompute});
});
/**
 * THE FINANCE ACTIVITY LOG (the owner's brief, 2026-11-12, part 4: «audit logs … traceable»): the rows every finance write
 * leaves in audit_log (DECISIONS row 326) — expenses, wages and their payments, withdrawals, collections, the journal,
 * promotions, order corrections, investors, stock costs — and the admin's own acts on members' wallets (approvals, payouts,
 * hand credits and adjustments; never a member's own request, which is theirs, not a change by the staff). Newest first,
 * ACTIVITY_PAGE at a time, `before` (a row id) for the next page. The period is Baghdad days, as every finance read. By
 * default only what a person did: `auto=1` adds what the system did by itself (a wage recomputed, a cost that waited and
 * was fixed), which can be many rows. `q` keeps the rows whose target, detail or person holds it.
 */
const ACTIVITY_PAGE=50;
export const ACTIVITY_WALLET_ACTIONS=['wallet.manual_adjust','wallet.manual_credit','wallet.adjustment','wallet.rounding_drift','wallet.rounding_drift.run',
  'wallet.deposit.approved','wallet.deposit.rejected','wallet.withdrawal.approved_for_processing','wallet.withdrawal.processing','wallet.withdrawal.paid',
  'wallet.withdrawal.rejected','wallet.withdrawal.failed','wallet.withdrawal.cancelled','wallet.withdrawal.reconciliation_flagged',
  'wallet.withdrawal.reconciliation_cleared','wallet.withdrawal_fee.changed','wallet.store_hold_released','wallet.reconciliation.anomalies','wallet.review.closed'] as const;
/**
 * D39 (DECISIONS row 396): the stock and courier acts that create or undo money — a count session posted, a lot
 * counted, a stock adjustment (a write-off when it finds fewer units), a courier status mapping. Deliveries,
 * walk-backs, cancels with a refund and the owner's confirmations are `finance.*` rows of their own.
 */
export const ACTIVITY_STOCK_ACTIONS=['stock.count_posted','stock.lot_counted','inventory.adjusted','delivery.status_map'] as const;
export const ACTIVITY_SQL=`SELECT a.id,a.actor_id,u.name AS actor_name,a.action,a.target,a.detail,a.created_at
  FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id
  WHERE a.created_at>=?1 AND a.created_at<?2
    AND (a.action LIKE 'finance.%' OR a.action LIKE 'investment.%' OR a.action LIKE 'accounting.%'
      OR a.action IN ('operations.permission_changed','stock.lot_cost_adjusted',${[...ACTIVITY_WALLET_ACTIONS,...ACTIVITY_STOCK_ACTIONS].map((x)=>`'${x}'`).join(',')}))
    AND (?3=1 OR a.actor_id IS NOT NULL)
    AND (?4='' OR instr(a.target,?4)>0 OR instr(a.detail,?4)>0 OR instr(COALESCE(u.name,''),?4)>0)
    AND (?5=0 OR a.id<?5)
  ORDER BY a.id DESC LIMIT ?6`;
adminFinanceWorkspaceRoutes.get('/activity',async(c)=>{
  const r=range(c.req.query('from'),c.req.query('to'));
  const start=baghdadDayStart(r.from),end=baghdadDayStart(r.to);
  if(start===null||end===null)throw badRequest('اختر فترة صحيحة');
  const auto=c.req.query('auto')==='1'?1:0,q=(c.req.query('q')??'').trim().slice(0,100),beforeId=Number(c.req.query('before')??0);
  if(!Number.isSafeInteger(beforeId)||beforeId<0)throw badRequest('صفحة غير معروفة / Unknown page','ACTIVITY_PAGE_INVALID');
  const rows=(await c.env.DB.prepare(ACTIVITY_SQL).bind(new Date(start).toISOString(),new Date(end+86400000).toISOString(),auto,q,beforeId,ACTIVITY_PAGE+1).all<Row>()).results??[];
  const page=rows.slice(0,ACTIVITY_PAGE).map((row)=>{let detail:unknown={};try{detail=JSON.parse(s(row.detail)||'{}');}catch{detail={};}
    return {id:n(row.id),actor_id:row.actor_id??null,actor_name:row.actor_name??null,action:s(row.action),target:s(row.target),detail,at:s(row.created_at)};});
  return c.json({success:true,range:r,rows:page,next:rows.length>ACTIVITY_PAGE?page[page.length-1].id:null});
});
/**
 * DELIVERIES WAITING FOR THE OWNER (owner decision D39, 2026-12-13; DECISIONS row 396; worker/lib/deliveryMarks.ts):
 * the orders whose wage, investor profit or capital goes to the person who marked them delivered. What is held on each
 * for that person; «تأكيد» releases exactly those rows, at the amounts they already carry. The confirmation is the
 * owner's alone (the router's door is cost read; the act asks the owner again).
 */
adminFinanceWorkspaceRoutes.get('/delivery-marks',async(c)=>c.json({success:true,marks:await pendingDeliveryMarks(c.env.DB)}));
adminFinanceWorkspaceRoutes.post('/delivery-marks/:id/confirm',async(c)=>{
  const id=(c.req.param('id')??'').slice(0,80);
  const res=await confirmDeliveryMark(c.env,c.get('user')!,id);
  return c.json({success:true,...res});
});
/**
 * «بانتظار موافقتك» AND THE STORED MONTHS (money-fix stage F5, owner decisions 2026-12-14; DECISIONS row 402;
 * worker/lib/correctionsDesk.ts, worker/lib/closedBooks.ts). Behind this router's owner door; each act asks the owner
 * again (moneyAuthority 'correction_decide' / 'books_freeze', owner-only). Proposing is a financial admin's too, at
 * /api/admin/finance-corrections (adminFinanceCorrections.ts), which this door would refuse them.
 */
adminFinanceWorkspaceRoutes.get('/inbox',async(c)=>c.json({success:true,...await ownerInbox(c.env.DB)}));
adminFinanceWorkspaceRoutes.get('/corrections',async(c)=>c.json({success:true,corrections:await listCorrections(c.env.DB,{state:c.req.query('state')??''})}));
adminFinanceWorkspaceRoutes.post('/corrections/approve',async(c)=>{
  const b=await c.req.json<Row>().catch(()=>({} as Row));
  return c.json({success:true,...await approveCorrections(c.env,c.get('user')!,b.ids,b.note)});
});
adminFinanceWorkspaceRoutes.post('/corrections/:id/decline',async(c)=>{
  const b=await c.req.json<Row>().catch(()=>({} as Row));
  return c.json({success:true,...await declineCorrection(c.env,c.get('user')!,(c.req.param('id')??'').slice(0,80),b.note)});
});
/** A month's figures as the period report reads them with closed months frozen: what a close stores (closedBooks.ts). */
export function monthComputer(db:D1Database):ComputeMonth{
  return async(month)=>{
    const {totals,bases,bookLines}=await periodFigures(db,monthRange(month),{freeze:true});
    return {totals,bases,lines:bookLines.filter((l)=>l.day.slice(0,7)===month),dayOf:deliveredDay};
  };
}
/**
 * The close-snapshot run, never throwing into its caller, on a view of `db` that refuses past `limit` statements and still
 * counts in `db`'s own count (the tick's `used()`, the finance meter): a month whose expected cost does not fit what is
 * left is skipped for a later run (closedBooks.runCloseSnapshots). Requests store at most a couple of months each.
 */
export async function closeSnapshotRun(db:D1Database,actor:string,opts:{max?:number;months?:string[];force?:boolean;limit?:number}={}):Promise<CloseRunResult>{
  const limit=opts.limit??CLOSE_REQUEST_LIMIT,scoped=scopedCountingD1(db,{limit,through:true});
  try{return await runCloseSnapshots(scoped.db,actor,monthComputer(scoped.db),{max:opts.max??2,months:opts.months,force:opts.force,budget:()=>limit-scoped.executed});}
  catch(e){
    if(!(e instanceof D1BudgetExceeded))console.error('close snapshot run failed',e instanceof Error?e.message:String(e));
    return {written:[],failed:[],backed_off:[],unstorable:[],skipped:[],waiting:-1};
  }
}
/** What one request may spend storing closed months (a month of 5,000 orders costs about 270). */
const CLOSE_REQUEST_LIMIT=600;
/**
 * THE SWEEP (closedBooks.sweepClosedLines) with the period's own reading of an order today, on a view that refuses past
 * SWEEP_STATEMENT_CAP statements and still counts in `db`'s own count. A sweep the cap cuts off writes nothing (its lines
 * and cursor are one batch, last) and the next one does it. Never throws into its caller.
 */
export async function closedLinesSweep(db:D1Database,actor:string,full:boolean):Promise<SweepResult|null>{
  const scoped=scopedCountingD1(db,{limit:SWEEP_STATEMENT_CAP,through:true}),view=scoped.db;
  try{return await sweepClosedLines(view,actor,(ids)=>liveBases(view,ids),{full,today:baghdadDay()});}
  catch(e){
    if(!(e instanceof D1BudgetExceeded))console.error('closed lines sweep failed',e instanceof Error?e.message:String(e));
    return null;
  }
}
/**
 * THE QUARTER-HOUR STEP (worker/lib/jobs.ts): with the switch ON, one capped sweep — the sales with a new refund or cancel,
 * then the day's pass over every stored sale from its cursor until it wraps (SWEPT_KEY). Off: one read.
 */
export async function closedBooksTick(db:D1Database){
  const got=await db.prepare('SELECT (SELECT value FROM admin_settings WHERE key=?) AS freeze,(SELECT value FROM admin_settings WHERE key=?) AS swept').bind(FREEZE_KEY,SWEPT_KEY)
    .first<{freeze:string|null;swept:string|null}>().catch(()=>null);
  if(!freezeValueOn(got?.freeze))return {on:false,lines:0,checked:0,wrapped:false};
  const sweep=await closedLinesSweep(db,'system',got?.swept!==baghdadDay());
  return {on:true,lines:sweep?sweep.written.length:0,checked:sweep?.checked??0,wrapped:sweep?.wrapped??false,cut:sweep===null};
}
/**
 * THE CLOSED MONTHS' STORE, LAST IN THE QUARTER-HOUR TICK (worker/index.ts, quarterHourBudget.ts step 10): one closed month
 * without stored figures a tick, only when its expected cost fits what the tick left (`budget`); otherwise skipped.
 */
export async function closedMonthsStoreTick(db:D1Database,budget:number){
  if(budget<storeCost(1))return null;
  // One read when every closed month is stored (or before 0269: none at all).
  const waits=await db.prepare("SELECT EXISTS(SELECT 1 FROM accounting_periods p WHERE NOT EXISTS(SELECT 1 FROM finance_month_snapshots s WHERE s.month=p.month AND s.kind='closed')) AS n")
    .first<{n:number}>().catch(()=>null);
  if(!waits?.n)return null;
  return closeSnapshotRun(db,'system',{max:1,limit:budget-1});
}
/**
 * THE CLOSE GATE (switch ON only): a month is not closed while one of its figures is still unknown — a goods cost not
 * pinned, an investor's share not settled — or its stored figures would hold a hole for good. A month too big for one
 * read (RANGE_TOO_WIDE) is not judged here: it is closed, and listed as too big to store.
 */
export async function monthUnknownFigures(db:D1Database,month:string):Promise<string[]>{
  try{
    const {totals,truncated}=await periodFigures(db,monthRange(month),{freeze:true});
    const out:string[]=ORDER_FIELDS.filter((f)=>totals[f]===null);
    if(truncated)out.push('orders');
    return out;
  }catch(e){
    if((e as {code?:string})?.code==='RANGE_TOO_WIDE')return [];
    throw e;
  }
}
const MONTH_RE=/^\d{4}-(0[1-9]|1[0-2])$/;
function monthsBetween(from:string,to:string,max=12){
  if(!MONTH_RE.test(from)||!MONTH_RE.test(to)||from>to)throw badRequest('اختر شهرين صحيحين / Choose two valid months','MONTH_RANGE_INVALID');
  const out:string[]=[];for(let m=from;m<=to;m=nextMonth(m)){out.push(m);if(out.length>max)throw badRequest(`اختر ${max} شهرًا على الأكثر / Choose at most ${max} months`,'MONTH_RANGE_INVALID');}
  return out;
}
adminFinanceWorkspaceRoutes.get('/books',async(c)=>{
  const db=c.env.DB;
  const [freeze,snapshots,periods,missing,failures]=await Promise.all([freezeState(db),listSnapshots(db),db.prepare('SELECT month,closed_at FROM accounting_periods ORDER BY month DESC LIMIT 24').all<Row>().then((r)=>r.results??[]),
    missingClosedMonths(db),snapshotFailures(db)]);
  // A closed month still without stored figures and why: waiting for a run, a store that failed (how often; the run moves
  // on past it), figures not all known yet (named; read live, stored once known), or too big to store. A month stored as
  // its headline only (too big order by order) is listed too: its orders read live.
  const unstored=[...missing.map((month)=>{const f=failures[month];
      return {month,reason:f?.reason??(f?'failed':'waiting'),attempts:f&&(f.reason??'failed')==='failed'?f.count:0,last_at:f?.last_at??null,error:f?.error??null,figures:f?.figures??[]};}),
    ...snapshots.filter((x)=>x.kind==='closed'&&x.orders_omitted>0).map((x)=>({month:x.month,reason:'headline_only',attempts:0,last_at:x.created_at,error:null,figures:[] as string[]}))];
  return c.json({success:true,freeze,snapshots,closed_months:periods,unstored});
});
adminFinanceWorkspaceRoutes.put('/books/freeze',async(c)=>{
  const user=c.get('user')!,grant=moneyAuthority(c.env,user,{act:'books_freeze'});
  const b=await c.req.json<Row>().catch(()=>({} as Row));
  if(typeof b.on!=='boolean')throw badRequest('on: true أو false','FREEZE_INVALID');
  if(!(await c.env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_month_snapshots'").first()))throw unavailable('تحديث الأشهر المخزّنة لم يطبق بعد','BOOKS_NOT_CONFIGURED');
  // Turning it on stores closed months that have no figures yet first (a couple a request: the button and the quarter-hour
  // ticks store the rest), so the first frozen read has them; while one still has none for want of a store the switch
  // stays off and the owner is told which months. A month whose figures are not all known, or too big to store, does NOT
  // hold it off: it is read live and listed. Then the day's pass over the stored sales starts again from the first one —
  // one capped sweep here, the quarter-hour ticks the rest — so what moved since their close is written as dated lines.
  let run:CloseRunResult|null=null,sweep:SweepResult|null=null;
  if(b.on){
    run=await closeSnapshotRun(c.env.DB,user.id);
    const missing=await blockingClosedMonths(c.env.DB);
    if(missing.length){
      const months=missing.join(', ');
      throw new HttpError(409,`لم تُخزَّن أرقام هذه الأشهر المغلقة بعد: ${months} / These closed months have no stored figures yet: ${months} / ژمارەکانی ئەم مانگە داخراوانە هێشتا پاشەکەوت نەکراون: ${months}`,'FREEZE_MONTHS_MISSING',{months:missing});
    }
    await restartSweep(c.env.DB);
    sweep=await closedLinesSweep(c.env.DB,user.id,true);
  }
  return c.json({success:true,freeze:await setFreeze(c.env.DB,user.id,b.on,grant.audit as unknown as Row),run,lines:sweep?sweep.written.length:null,swept_all:sweep?.wrapped??false});
});
adminFinanceWorkspaceRoutes.post('/books/close-snapshots',async(c)=>{
  const user=c.get('user')!;moneyAuthority(c.env,user,{act:'books_freeze'});
  // The owner's button: the months still without figures, a backed-off one too — a couple a press (`waiting` says how many
  // are left; press again) — then, with the switch on, one capped sweep of the stored sales from the day's cursor.
  const run=await closeSnapshotRun(c.env.DB,user.id,{force:true});
  if(run.written.length)await audit(c.env.DB,user.id,'finance.month_snapshots_stored','closed',{months:run.written});
  const sweep=(await freezeState(c.env.DB)).on?await closedLinesSweep(c.env.DB,user.id,true):null;
  return c.json({success:true,...run,lines:sweep?sweep.written.length:null});
});
/**
 * THE BASELINE (spec F5): every month from the first sale to this one, as the owner's screens show it now, stored once and
 * never changed; this month's row also holds each person's balances. Owner-only rows: never exported into the repository.
 */
adminFinanceWorkspaceRoutes.post('/books/baseline',async(c)=>{
  const user=c.get('user')!;moneyAuthority(c.env,user,{act:'books_freeze'});
  const db=c.env.DB;
  if(!(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_month_snapshots'").first()))throw unavailable('تحديث الأشهر المخزّنة لم يطبق بعد','BOOKS_NOT_CONFIGURED');
  const first=await db.prepare("SELECT MIN(date(delivered_at,'+3 hours')) AS day FROM orders WHERE seller_type='levonis' AND status='delivered' AND delivered_at IS NOT NULL").first<{day:string|null}>();
  const thisMonth=baghdadDay().slice(0,7);
  const months=first?.day?monthsBetween(first.day.slice(0,7)<thisMonth?first.day.slice(0,7):thisMonth,thisMonth,60):[thisMonth];
  const res=await writeBaseline(db,user.id,months,async(month)=>(await periodFigures(db,monthRange(month))).totals,
    async()=>(await peopleFinance(db)).map((p)=>({user_id:p.user_id,staff_id:(p as {staff_id?:string}).staff_id??null,name:p.name,combined:p.combined})),thisMonth);
  // At most BASELINE_MONTHS_PER_REQUEST months computed a request: `next` names the month the screen asks for next.
  if(res.written.length)await audit(db,user.id,'finance.baseline_saved','baseline',{months:res.written});
  return c.json({success:true,...res});
});
/**
 * THE MONTH BRIDGE (spec F5): per month, the journal against the workspace — sales, goods cost, wages, investors, expenses,
 * corrections — and whether they agree. A difference is not a fault by itself (the journal books a refund on its own day,
 * the workspace on its sale's month while that month is open): it is what the owner reads before closing a month.
 */
adminFinanceWorkspaceRoutes.get('/books/bridge',async(c)=>{
  const db=c.env.DB,today=baghdadDay().slice(0,7);
  // A month (YYYY-MM) or a day (YYYY-MM-DD, as the workspace's other reads take) names its month.
  const months=monthsBetween((c.req.query('from')||today).slice(0,7),(c.req.query('to')||today).slice(0,7),12);
  const journal=(await db.prepare(`SELECT substr(e.entry_day,1,7) AS month,l.account_code AS account,e.source_type AS source,a.kind AS kind,
      SUM(l.debit_iqd) AS debit,SUM(l.credit_iqd) AS credit FROM accounting_entries e JOIN accounting_lines l ON l.entry_id=e.id
      JOIN accounting_accounts a ON a.code=l.account_code WHERE e.state='posted' AND e.entry_day BETWEEN ? AND ? GROUP BY 1,2,3,4`)
    .bind(`${months[0]}-01`,monthRange(months[months.length-1]).to).all<Row>()).results??[];
  const corrections=(await db.prepare(`SELECT c.effective_month AS month,c.amount_iqd,d.kind AS debit_kind,k.kind AS credit_kind FROM finance_corrections c
      JOIN accounting_accounts d ON d.code=c.debit_account JOIN accounting_accounts k ON k.code=c.credit_account
      WHERE c.state='approved' AND c.effective_month BETWEEN ? AND ?`).bind(months[0],months[months.length-1]).all<Row>().catch(()=>({results:[] as Row[]}))).results??[];
  const rows=[];
  for(const month of months){
    const js=journal.filter((j)=>s(j.month)===month),dr=(j:Row)=>n(j.debit)-n(j.credit);
    const sum=(f:(j:Row)=>boolean,v:(j:Row)=>number)=>js.filter(f).reduce((t,j)=>t+v(j),0);
    const notCorrection=(j:Row)=>s(j.source)!=='correction';
    const j={sale:sum((j)=>s(j.account)==='4000'&&notCorrection(j),(j)=>-dr(j)),cogs:sum((j)=>s(j.account)==='5000'&&notCorrection(j),dr),
      wages:sum((j)=>s(j.account)==='5100'&&s(j.source)==='order_cost',dr),investors:sum((j)=>s(j.account)==='3200'&&notCorrection(j),dr),
      expenses:sum((j)=>s(j.kind)==='expense'&&s(j.account)!=='5000'&&!(s(j.account)==='5100'&&s(j.source)==='order_cost')&&notCorrection(j),dr),
      corrections:sum((j)=>s(j.source)==='correction',(j)=>s(j.kind)==='income'?-dr(j):s(j.kind)==='expense'?-dr(j):0)};
    const t=(await periodFigures(db,monthRange(month))).totals;
    const nul=(v:unknown)=>v===null||v===undefined?null:n(v);
    const w={sale:nul(t.retained_revenue_iqd),cogs:nul(t.cogs_iqd),wages:nul(t.wages_iqd),investors:nul(t.investor_iqd),expenses:nul(t.general_expenses_iqd),
      corrections:corrections.filter((x)=>s(x.month)===month).reduce((v,x)=>v+profitEffect(s(x.debit_kind),s(x.credit_kind),n(x.amount_iqd)),0)};
    const keys=['sale','cogs','wages','investors','expenses','corrections'] as const;
    const diff=Object.fromEntries(keys.map((k)=>[k,w[k]===null?null:j[k]-(w[k] as number)])) as Record<typeof keys[number],number|null>;
    rows.push({month,journal:j,workspace:w,difference:diff,parity:keys.every((k)=>diff[k]===0)});
  }
  return c.json({success:true,months:rows});
});
/**
 * REPORTS → ORDERS AS A WORKBOOK AND AS A PRINTED PAGE (the owner's brief, 2026-11-12, part 1; DECISIONS row 329;
 * worker/lib/financeOrdersReport.ts): the CSV's rows (exportOrderRows) under the page's own filters, the columns the brief names
 * with a totals row; the whole period also carries its general expenses and a promotion with no sales as a last row, so the
 * totals are the statement's. `lang` (ar, en, ckb) names the columns and sets the sheet's direction. The print document opens
 * the browser's print dialog, where «Save as PDF» makes the PDF with the Arabic shaped by the browser.
 */
async function ordersReportFile(c:Context<AppContext>,kind:'xlsx'|'print'){
  if((c.req.query('view')||'orders')!=='orders')throw badRequest('عرض التصدير غير معروف / Unknown export view','EXPORT_VIEW_INVALID');
  const lang:ReportLang=c.req.query('lang')==='en'?'en':c.req.query('lang')==='ckb'?'ckb':'ar';
  const r=range(c.req.query('from'),c.req.query('to')),f=exportFilter((key)=>c.req.query(key),'orders');
  const filtered=!!(f.q||f.state||f.kind||f.scope||f.cash);
  const {orders,bases}=await exportOrderRows(c.env.DB,r,f.part||filtered?f:{...f,part:'period'});
  const input={from:r.from,to:r.to,lang,at:new Date(),orders,products:productsOf(bases,lang)};
  if(kind==='xlsx')return xlsxResponse(xlsxWorkbook(ordersReportWorkbook(input)),`finance-orders-${r.from}-${r.to}`);
  asDocument(c);
  return c.html(ordersReportHtml(input));
}
adminFinanceWorkspaceRoutes.get('/export.xlsx',(c)=>ordersReportFile(c,'xlsx'));
/**
 * A STAFF PAYMENT'S STATEMENT (the owner's brief, 2026-11-12, part 2; DECISIONS row 330; worker/lib/financeStatements.ts): the
 * wages one payment or advance paid — each one's order, task, how it is counted, earned, paid before, paid here, still due —
 * with the totals and the balance today, as a workbook or a page to print. `lang` as the reports.
 */
async function staffStatementFile(c:Context<AppContext>,kind:'xlsx'|'print'){
  const lang:ReportLang=c.req.query('lang')==='en'?'en':c.req.query('lang')==='ckb'?'ckb':'ar';
  const id=(c.req.param('id')??'').slice(0,80);
  const st=await staffPaymentStatement(c.env.DB,id),at=new Date();
  if(kind==='xlsx')return xlsxResponse(xlsxWorkbook([staffStatementSheet(st,lang,at)]),`staff-payment-${st.payment.payment_day}-${id}`);
  asDocument(c);
  return c.html(staffStatementHtml(st,lang,at));
}
/**
 * THE PAYOUT STATEMENTS OF A PERIOD (the owner, 2026-11-13; DECISIONS row 336): every staff payment and every withdrawal not
 * rejected or cancelled, newest first, for the «الكشوف» page to link each one's statement.
 */
adminFinanceWorkspaceRoutes.get('/statements',async(c)=>{
  const r=range(c.req.query('from'),c.req.query('to')),db=c.env.DB;
  const [staff,withdrawals]=await Promise.all([
    db.prepare(`SELECT p.id,p.kind,p.payment_day AS day,p.amount_iqd,s.name AS person FROM finance_staff_payments p JOIN finance_staff s ON s.id=p.staff_id
      WHERE p.payment_day BETWEEN ? AND ? ORDER BY p.payment_day DESC,p.created_at DESC,p.id LIMIT 200`).bind(r.from,r.to).all(),
    db.prepare(`SELECT w.id,w.state,date(w.created_at,'+3 hours') AS day,w.amount_iqd,w.paid_iqd,COALESCE(u.name,u.email,w.user_id) AS person
      FROM finance_withdrawals w LEFT JOIN users u ON u.id=w.user_id
      WHERE w.state NOT IN ('rejected','cancelled') AND date(w.created_at,'+3 hours') BETWEEN ? AND ? ORDER BY w.created_at DESC,w.id LIMIT 200`).bind(r.from,r.to).all(),
  ]);
  return c.json({success:true,range:r,staff_payments:staff.results??[],withdrawals:withdrawals.results??[]});
});
adminFinanceWorkspaceRoutes.get('/statements/staff-payments/:id/export.xlsx',(c)=>staffStatementFile(c,'xlsx'));
adminFinanceWorkspaceRoutes.get('/statements/staff-payments/:id/print',(c)=>staffStatementFile(c,'print'));
/**
 * AN INVESTOR'S WITHDRAWAL STATEMENT (the owner's brief, 2026-11-12, part 2; DECISIONS row 331; financeStatements.ts): the
 * summary per agreement — invested, share, profit earned, capital returned, paid before, this withdrawal, remaining — and
 * every sold unit behind it, as a workbook of two sheets or one page to print.
 */
async function withdrawalStatementFile(c:Context<AppContext>,kind:'xlsx'|'print'){
  const lang:ReportLang=c.req.query('lang')==='en'?'en':c.req.query('lang')==='ckb'?'ckb':'ar';
  const id=(c.req.param('id')??'').slice(0,80);
  const st=await withdrawalStatement(c.env.DB,id,lang),at=new Date();
  if(kind==='xlsx')return xlsxResponse(xlsxWorkbook(withdrawalSheets(st,lang,at)),`withdrawal-${id}`);
  asDocument(c);
  return c.html(withdrawalStatementHtml(st,lang,at));
}
adminFinanceWorkspaceRoutes.get('/statements/withdrawals/:id/export.xlsx',(c)=>withdrawalStatementFile(c,'xlsx'));
adminFinanceWorkspaceRoutes.get('/statements/withdrawals/:id/print',(c)=>withdrawalStatementFile(c,'print'));

/**
 * MONEY WITH THE COURIER (the owner's brief, 2026-11-12, part 3; DECISIONS row 332; worker/lib/courierCollections.ts):
 * what Al-Zaeem still holds, the transfers it made and their check. Reading is the owner's (this router's door);
 * recording a transfer, checking one or undoing one is a payment act — the `pay` capability, as the collection form.
 * The second round (DECISIONS row 338; migration 0233): a transfer can carry prepaid parcels' fees (`fees`), and one not
 * yet checked can be undone with a reason.
 */
async function courierReady(c:Context<AppContext>){
  if(!await courierInstalled(c.env.DB))throw unavailable('تحديث أموال شركة التوصيل لم يطبق على قاعدة البيانات بعد','COURIER_NOT_CONFIGURED');
}
// The reads answer before migration 0232 too (tests/fxDeployAhead.test.ts): no transfer yet, or none by that id.
adminFinanceWorkspaceRoutes.get('/courier',async(c)=>c.json({success:true,...(await courierOverview(c.env.DB))}));
adminFinanceWorkspaceRoutes.get('/courier/remittances/:id',async(c)=>{
  return c.json({success:true,...(await courierRemittance(c.env.DB,(c.req.param('id')??'').slice(0,80)))});
});
adminFinanceWorkspaceRoutes.post('/courier/remittances',async(c)=>{
  const user=c.get('user')!;
  await requireCapability(c.env,user,'pay');
  await courierReady(c);
  const b=await c.req.json<Record<string,unknown>>();
  const kind=b.kind==='opening'?'opening':'transfer';
  // One past the limit is enough for recordRemittance to refuse a list that is too long.
  const parcels=(Array.isArray(b.parcels)?b.parcels:[]).slice(0,MAX_REMITTANCE_PARCELS+1).map((p)=>{
    const x=(p&&typeof p==='object'?p:{}) as Record<string,unknown>;
    return {orderId:text(x.order_id,60),collected:x.collected_iqd==null||x.collected_iqd===''?null:whole(x.collected_iqd,'نقد الطرد',1),fee:whole(x.fee_iqd??0,'أجرة الطرد')};
  });
  // Prepaid parcels whose fee the courier took from this transfer (migration 0233).
  const fees=(Array.isArray(b.fees)?b.fees:[]).slice(0,MAX_REMITTANCE_PARCELS+1).map((p)=>{
    const x=(p&&typeof p==='object'?p:{}) as Record<string,unknown>;
    return {orderId:text(x.order_id,60),fee:whole(x.fee_iqd??0,'أجرة الطرد')};
  });
  const result=await recordRemittance(c.env.DB,user.id,{
    id:str(b.operation_id,'operation_id',{min:8,max:40}),
    kind,
    day:dateValue(b.received_day,baghdadDay()),
    reference:text(b.reference,120),
    amount:kind==='opening'?null:whole(b.amount_iqd,'المبلغ الواصل'),
    note:text(b.note,500),
    categoryId:text(b.category_id,60),
    parcels,
    fees,
  });
  return c.json({success:true,...result});
});
adminFinanceWorkspaceRoutes.post('/courier/remittances/:id/reconcile',async(c)=>{
  const user=c.get('user')!;
  await requireCapability(c.env,user,'pay');
  await courierReady(c);
  const b=await c.req.json<Record<string,unknown>>().catch(()=>({} as Record<string,unknown>));
  return c.json({success:true,...(await reconcileRemittance(c.env.DB,user.id,(c.req.param('id')??'').slice(0,80),text(b.note,500)))});
});
// Undo a transfer recorded by mistake and not yet checked, with a reason (migration 0233; 503 until it is applied).
adminFinanceWorkspaceRoutes.post('/courier/remittances/:id/undo',async(c)=>{
  const user=c.get('user')!;
  await requireCapability(c.env,user,'pay');
  await courierReady(c);
  const b=await c.req.json<Record<string,unknown>>().catch(()=>({} as Record<string,unknown>));
  return c.json({success:true,...(await undoRemittance(c.env.DB,user.id,(c.req.param('id')??'').slice(0,80),text(b.reason,300)))});
});
adminFinanceWorkspaceRoutes.get('/print',(c)=>ordersReportFile(c,'print'));
adminFinanceWorkspaceRoutes.get('/export.csv',async(c)=>{
  const view=c.req.query('view')||'lines',level=c.req.query('level')||'main';
  if(!(EXPORT_VIEWS as readonly string[]).includes(view))throw badRequest('عرض التصدير غير معروف / Unknown export view','EXPORT_VIEW_INVALID');
  if(!['main','sub'].includes(level))throw badRequest('مستوى الأقسام غير معروف / Unknown section level','EXPORT_LEVEL_INVALID');
  const filter=exportFilter((key)=>c.req.query(key),view);
  if(view==='expenses')return exportExpenses(c.env.DB,range(c.req.query('from'),c.req.query('to')));
  if(view!=='lines')return exportView(c.env.DB,range(c.req.query('from'),c.req.query('to')),view as Exclude<(typeof EXPORT_VIEWS)[number],'lines'|'expenses'>,level as 'main'|'sub',filter);
  const r=range(c.req.query('from'),c.req.query('to')),{bases,truncated}=await selectOrders(c.env.DB,r,{summary:true});if(truncated)throw badRequest('اختر فترة أضيق لتصدير جميع البنود');
  const fields=['order_id','id','product_id','name_snapshot','sku_snapshot','qty','returned_qty','main_name','sub_name','net_goods_iqd','refund_iqd','cogs_iqd','cost_confidence','gross_profit_iqd','wages_iqd','materials_iqd','manual_direct_iqd','shipping_income_iqd','cod_tax_iqd','courier_fee_iqd','payment_fee_iqd','promotion_iqd','investor_iqd','owner_net_iqd','pending_costs','coupon_iqd','price_protection_iqd','trade_in_credit_returned_iqd','net_after_report_adjustments_iqd','services_profit_iqd','row_kind'];
  const rows=[fields.map(csvCell).join(','),...bases.flatMap((b)=>{const rest=orderLevelDeductions(b);
    return [...b.lines.map((l):Row=>({...l,row_kind:'line'})),...(rest?[rest]:[])].map((l)=>fields.map((f)=>csvCell(f==='order_id'?b.order_id:l[f])).join(','));})];
  return new Response('\uFEFF'+rows.join('\r\n'),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="finance-lines-${r.from}-${r.to}.csv"`}});
});
/**
 * `view=expenses` (redesign step 5, DECISIONS row 317): Costs → General expenses as a file — every live entry of the period with
 * where it counts (`kind`), `counts_as_general` 1 for the entries the statement's «المصاريف العامة» sums (so a spreadsheet's sum of
 * those rows is that line), its category in three languages, its cost-centre tag and the order or the promotion's month it counts
 * with. From the same statement as the page (financeExpenseKinds.ts); a period of more than 20,000 entries is refused, never cut.
 */
const EXPENSE_COLUMNS=['expense_day','kind','counts_as_general','category_name_ar','category_name_en','category_name_ckb','title','amount_iqd','center_name','order_id','promotion_month','expense_id'] as const;
async function exportExpenses(db:D1Database,r:{from:string;to:string}){
  const rows=(await db.prepare(EXPENSE_ROWS_SQL).bind(r.from,r.to,0,20001).all<Row>()).results??[];
  if(rows.length>20000)throw badRequest('اختر فترة أضيق لتصدير جميع المصاريف');
  return csvFile(rows.map((e)=>({...e,kind:s(e.expense_kind),counts_as_general:isGeneralKind(s(e.expense_kind))?1:0,amount_iqd:n(e.amount_iqd),expense_id:s(e.id)})),EXPENSE_COLUMNS,`finance-expenses-${r.from}-${r.to}.csv`);
}
/**
 * REPORTS → ORDERS AS THE FILES CARRY IT (redesign step 4, DECISIONS row 316; shared since the owner's brief of 2026-11-12):
 * the CSV (exportView), the workbook and the print (exportOrdersReport) read the same rows — the period's orders the page
 * shows (its filters), each with its delivery day, its wages and materials empty while a cost waits, its estimate named beside
 * a known cost; and, with `part`, that column's share of the period's overheads as a last row (`row_kind` 'overhead').
 */
async function exportOrderRows(db:D1Database,r:{from:string;to:string},f:ExportFilter){
  const {answer,bases,truncated}=await periodFigures(db,r);if(truncated)throw badRequest('اختر فترة أضيق لتصدير جميع البنود');
  const filtered=!!(f.q||f.state||f.kind||f.scope||f.cash);
  // A cost that waits for the goods cost (a profit-based wage) is in no sum yet, so a row with one has no known wages or
  // materials — the statement's rule (statement.ts) and the tables' — never the part that happens to be approved.
  const settled=(row:Row):Row=>(n(row.pending_costs)>0?{...row,wages_iqd:null,materials_iqd:null}:row);
  const days=new Map(bases.map((b)=>[b.order_id,deliveredDay(b)]));
  const scope=scopeOrders(f.scope,{products:answer.products as Row[],categories:answer.categories as Row[],order_level:answer.order_level},days),q=f.q.toLocaleLowerCase();
  const orders=(answer.orders as Row[]).filter((o)=>{
    const id=s(o.order_id),state=s(o.finance_state);
    if(f.part&&f.part!=='period'&&(f.part==='waiting')!==(state==='waiting'))return false;
    if(scope&&!scope.has(id))return false;
    if(q&&!`${id} ${s(o.customer_name)}`.toLocaleLowerCase().includes(q))return false;
    if(f.kind&&(s(o.order_kind)||'normal')!==f.kind)return false;
    if(f.state&&(f.state.startsWith('reason:')?state!=='waiting'||o.wait_reason!==f.state.slice(7):state!==f.state))return false;
    // The drawer's cash figures list the orders with cash due, or with some of it not recorded yet (drill.ts).
    if(f.cash==='due'&&n(o.collection_difference_iqd)+n(o.collected_iqd)===0)return false;
    if(f.cash==='open'&&n(o.collection_difference_iqd)===0)return false;
    return true;
  }).map((o):Row=>settled({...o,delivered_day:days.get(s(o.order_id))??'',general_expenses_iqd:0,
    // Named beside a known goods cost only, as the page names it (reportTable.ts costOnEstimate; the fourth review of step 4).
    estimated_cost:o.cogs_iqd==null?null:o.cost_confidence==='verified'?0:1,row_kind:'order'}));
  // The column's share of the overheads, as the statement and the drawer carry it: rent and the like, and a month's promotion with
  // no sales — the period's own for `part=period`. A file filtered by anything else is that page's rows, with no share.
  const totals=answer.totals as Row;
  const share=filtered||!f.part?null:f.part==='calculated'?answer.known:f.part==='waiting'?answer.waiting:{general_share_iqd:n(totals.general_expenses_iqd),unallocated_share_iqd:n(totals.unallocated_promotion_iqd),service_share_iqd:n(totals.service_income_iqd)};
  // Printer phase 3: the column's share of the service income (Levo Care co-pays) comes ON its net, as the statement carries it.
  const general=n(share?.general_share_iqd),unallocated=n(share?.unallocated_share_iqd),service=n((share as Row|null)?.service_share_iqd);
  // They come off the calculated column's net, and the period's while every order of it is known; the waiting column has none.
  const net=f.part==='calculated'||(f.part==='period'&&orders.every((o)=>o.net_after_report_adjustments_iqd!=null))?-general-unallocated+service:null;
  if(share&&(general||unallocated||service))orders.push({...Object.fromEntries(ORDER_COLUMNS.map((k)=>[k,0])),order_id:'',delivered_day:'',customer_name:'',order_kind:'',finance_state:'',wait_reason:'',cash_state:'',
    promotion_iqd:unallocated,general_expenses_iqd:general,owner_net_iqd:net,net_after_report_adjustments_iqd:net,row_kind:'overhead'});
  return {orders,bases,filtered};
}
async function exportView(db:D1Database,r:{from:string;to:string},view:'orders'|'products'|'sections'|'days',level:'main'|'sub',f:ExportFilter){
  if(view==='orders'){const {orders,filtered}=await exportOrderRows(db,r,f);return csvFile(orders,ORDER_COLUMNS,`finance-orders${f.part?`-${f.part}`:''}${filtered?'-filtered':''}-${r.from}-${r.to}.csv`);}
  const {answer,truncated}=await periodFigures(db,r);if(truncated)throw badRequest('اختر فترة أضيق لتصدير جميع البنود');
  const filtered=!!(f.q||f.state||f.kind||f.scope||f.cash);
  const file=(rows:Row[],fields:readonly string[])=>csvFile(rows,fields,`finance-${view}${view==='sections'?`-${level}`:''}${f.part?`-${f.part}`:''}${f.by&&f.by!=='day'?`-${f.by}`:''}${filtered?'-filtered':''}-${r.from}-${r.to}.csv`);
  // A cost that waits for the goods cost (a profit-based wage) is in no sum yet, so a row with one has no known wages or
  // materials — the statement's rule (statement.ts) and the tables' — never the part that happens to be approved.
  const settled=(row:Row):Row=>(n(row.pending_costs)>0?{...row,wages_iqd:null,materials_iqd:null}:row);
  // A row's estimates are named beside its known cost, as the page names them: beside an empty cost the count is empty too (the
  // third review of step 4), so the column adds up to the costs total's «تقديري n» — and, over the rows with a net, to the net's.
  const besideCost=(rows:Row[])=>rows.map((row)=>(row.cost_iqd===null?{...row,estimated_orders:null}:row));
  if(view==='days'){const daily=answer.chart_data.daily as Row[];return f.by==='week'||f.by==='month'?file(besideCost(dayBuckets(daily,f.by)),BUCKET_COLUMNS):file(besideCost(daily),DAY_COLUMNS);}
  // Products and sections: the rows whose name holds the search (any language the server has), then — on the whole table only,
  // as the screen draws it — the order-level row, so the file adds up to the orders.
  const needle=f.q.toLocaleLowerCase(),named=(x:Row)=>!needle||[x.name,x.name_ar,x.name_en,x.name_ckb].some((v)=>typeof v==='string'&&v.toLocaleLowerCase().includes(needle));
  const level0=needle?null:answer.order_level;
  const orderLevelRow=(names:Row):Row=>({...Object.fromEntries(GROUP_COLUMNS.map((k)=>[k,0])),...names,coupon_iqd:level0!.coupon_iqd,price_protection_iqd:level0!.price_protection_iqd,
    trade_in_credit_returned_iqd:level0!.trade_in_credit_returned_iqd,net_after_report_adjustments_iqd:level0!.net_after_report_adjustments_iqd,finance_state:'',wait_reason:'',orders_count:level0!.orders_count,row_kind:'order_level'});
  if(view==='products'){const rows=(answer.products as Row[]).filter(named).map((p)=>settled({...p,product_id:p.id,row_kind:'product'}));
    if(level0)rows.push(orderLevelRow({product_id:'order_level',name:ORDER_LEVEL_NAMES[0],main_id:'',main_name:''}));
    return file(rows,['product_id','name','main_id','main_name',...GROUP_COLUMNS]);}
  if(view==='sections'){const [ar,en,ckb]=UNCLASSIFIED[level];
    const rows=(answer.categories as Row[]).filter((x)=>x.level===level&&named(x)).map((x)=>settled({...x,section_id:x.id,row_kind:'section',...(x.id==='unclassified'?{name_ar:ar,name_en:en,name_ckb:ckb}:{})}));
    if(level0){const [lar,len,lckb]=ORDER_LEVEL_NAMES;rows.push(orderLevelRow({section_id:'order_level',name_ar:lar,name_en:len,name_ckb:lckb}));}
    return file(rows,['section_id','name_ar','name_en','name_ckb',...GROUP_COLUMNS]);}
  throw badRequest('عرض التصدير غير معروف / Unknown export view','EXPORT_VIEW_INVALID');
}
