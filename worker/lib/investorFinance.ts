import { investorInventoryCapital } from './investorInventoryCapital';
import { planPendingInvestorCapital, type VerifiedCapitalAllocation } from './investorPendingCapital';
import { newId } from './crypto';
import { hasUnknownRefund, isConfirmedOrderCost } from './financeLedger';
import { badRequest, conflict, notFound } from './http';
import { allocateExact, baghdadDay, fence, journalPlan, periodOpen } from './operations';
import { getOrderProfitBase, type OrderProfitBase } from './orderProfit';
import { participantNetFingerprintSql, participantNetProfit } from './participantProfit';
import { employmentInstalled, investorEmploymentPendingSql } from './financeEmployment';
import { selfMarkHeldSql } from './deliveryMarks';
import { remainingAllocationQtySql } from './inventoryAllocationQuantity';
import { installedOnce } from './installedOnce';

export type InvestmentContract = {
  id: string; incoming_id: string; user_id: string; name: string; principal_iqd: number;
  capital_share_bps: number; profit_share_bps: number; loss_share_bps: number; version: number;
};
type ProfitView = OrderProfitBase;
/** Is investor finance (investment_contracts) installed? Remembered once true (installedOnce.ts, DECISIONS row 397). */
export async function investorFinanceInstalled(db: D1Database) {
  return installedOnce(db, 'investor-finance', async () => !!await db.prepare("SELECT 1 FROM sqlite_master WHERE name='investment_contracts'").first());
}
export const signedShares = (amount: number, weights: number[]) => allocateExact(Math.abs(amount), weights).map(v => amount < 0 ? -v : v);
const percent = (amount: number, bps: number) => Number(BigInt(amount)*BigInt(bps)/10000n);
const lossRawSql=`COALESCE((SELECT SUM(loss_iqd) FROM investor_allocation_results WHERE contract_id=?2),0)+COALESCE((SELECT SUM(amount_iqd) FROM investor_finance_events WHERE contract_id=?2 AND allocation_id IS NULL AND kind IN ('loss','loss_correction')),0)`;
/** Raw per-piece losses retain their evidence; the capital account absorbs at
 * most actual funded capital. One contract fence covers concurrent orders. */
export async function planInvestorCapitalLoss(db:D1Database,contract:InvestmentContract,rawDelta:number,day:string,actor?:string){
  const old=await db.prepare('SELECT * FROM investor_capital_losses WHERE contract_id=?').bind(contract.id).first<{amount_iqd:number;version:number}>();
  const totals=await db.prepare(`SELECT COALESCE((SELECT SUM(loss_iqd) FROM investor_allocation_results WHERE contract_id=?1),0)+COALESCE((SELECT SUM(amount_iqd) FROM investor_finance_events WHERE contract_id=?1 AND allocation_id IS NULL AND kind IN ('loss','loss_correction')),0) AS raw,COALESCE((SELECT SUM(amount_iqd) FROM investor_finance_events WHERE contract_id=?1 AND kind='funding'),0) AS funded`).bind(contract.id).first<{raw:number;funded:number}>();
  const target=Math.max(0,Math.min(totals!.funded,totals!.raw+rawDelta)),delta=target-(old?.amount_iqd??0),version=(old?.version??0)+1;
  if(!rawDelta&&!delta&&old)return{guards:[] as D1PreparedStatement[],post:[] as D1PreparedStatement[]};
  const guards=[...fence(db,`(${lossRawSql})=?3 AND COALESCE((SELECT SUM(amount_iqd) FROM investor_finance_events WHERE contract_id=?2 AND kind='funding'),0)=?4 AND COALESCE((SELECT version FROM investor_capital_losses WHERE contract_id=?2),0)=?5`,[contract.id,totals!.raw,totals!.funded,old?.version??0])];
  const post:D1PreparedStatement[]=[];
  if(delta)post.push(...journalPlan(db,{key:`investor-capital-loss:${contract.id}:${version}`,day,title:'حصة خسارة المستثمر ضمن رأس المال الممول',source:'investor',sourceId:contract.id,actor},delta>0?[{account:'3100',debit:delta},{account:'3200',credit:delta}]:[{account:'3200',debit:-delta},{account:'3100',credit:-delta}]).statements);
  post.push(db.prepare('INSERT INTO investor_capital_losses(contract_id,amount_iqd,version) VALUES (?,?,?) ON CONFLICT(contract_id) DO UPDATE SET amount_iqd=excluded.amount_iqd,version=excluded.version').bind(contract.id,target,version));
  return{guards,post};
}
// Reconcile only sales where the previous allocation could differ. A partial
// return on a line with multiple FIFO rows used to leave part of the retained
// sale's costs on a returned unit. Other orders keep their exact fingerprint.
const splitReturnSql = `EXISTS(
  SELECT 1 FROM return_cases sr JOIN order_items si ON si.id=sr.order_item_id
  LEFT JOIN finance_refund_facts sf ON sf.case_id=sr.id
  WHERE sr.order_id=?1 AND (sf.case_id IS NOT NULL OR (sr.state='resolved' AND sr.resolution='refund'))
    AND COALESCE(sf.qty,sr.qty)<si.qty
    AND (SELECT COUNT(*) FROM order_item_inventory_allocations sa
      WHERE sa.order_item_id=si.id AND sa.released_at IS NULL)>1)`;
const orderFactsSql = 'status,price_adjustment_iqd,due_on_delivery_iqd,gini_paid_iqd,shipping_iqd,cod_tax_iqd';
const legacyFingerprintSql = `json_array(
 (SELECT CASE WHEN ${splitReturnSql} THEN json_array(${orderFactsSql},'retained-units-v1')
    ELSE json_array(${orderFactsSql}) END FROM orders WHERE id=?1),
 (SELECT COALESCE(MAX(version),0) FROM finance_order_adjustments WHERE order_id=?1),
 (SELECT json_group_array(json_array(id,amount_iqd,state)) FROM (SELECT * FROM finance_order_costs WHERE order_id=?1 AND group_key<>'service_commission' ORDER BY id)),
 (SELECT json_group_array(json_array(a.id,a.delta_iqd)) FROM finance_cost_adjustments a JOIN finance_order_costs c ON c.id=a.cost_id WHERE c.order_id=?1 AND c.group_key<>'service_commission'),
 (SELECT json_group_array(json_array(e.id,e.amount_iqd,e.voided_at)) FROM finance_expense_links l JOIN operating_expenses e ON e.id=l.expense_id WHERE l.order_id=?1),
 (SELECT json_group_array(json_array(id,qty,line_total_iqd,cost_iqd,component_alloc_iqd,coupon_discount_iqd,membership_discount_iqd)) FROM (SELECT * FROM order_items WHERE order_id=?1 ORDER BY id)),
 (SELECT json_group_array(json_array(case_id,refund_iqd,qty,disposition,cogs_iqd)) FROM (SELECT * FROM finance_refund_facts WHERE order_id=?1 ORDER BY case_id)),
 (SELECT json_group_array(json_array(id,qty,cogs_iqd,released_at)) FROM (SELECT * FROM order_item_inventory_allocations WHERE order_id=?1 ORDER BY id)),
 (SELECT json_group_array(json_array(id,amount_iqd,fee_iqd)) FROM (SELECT * FROM finance_collections WHERE order_id=?1 ORDER BY id)),
 (SELECT json_group_array(json_array(e.event_key,e.state)) FROM accounting_entries e WHERE e.event_key IN ('sale:'||?1,'cogs:'||?1)),
 (SELECT json_group_array(json_array(id,field,delta_iqd)) FROM finance_workspace_postings WHERE order_id=?1),
 (SELECT json_group_array(json_array(s.adjustment_id,s.allocation_id,s.unit_delta_iqd)) FROM lot_cost_adjustment_shares s JOIN order_item_inventory_allocations a ON a.id=s.allocation_id WHERE a.order_id=?1),
 (SELECT json_group_array(json_array(e.return_case_id,e.allocation_id,e.qty,r.state)) FROM stock_return_lot_evidence e JOIN return_cases r ON r.id=e.return_case_id WHERE r.order_id=?1))`;
const fingerprintSql = participantNetFingerprintSql(legacyFingerprintSql,'?1');
/** The order's investor source fingerprint (`?1` = the order id); tests freeze it into a result's snapshot. */
export const investorFingerprintSql = fingerprintSql;
async function fingerprint(db: D1Database, orderId: string) { return (await db.prepare(`SELECT ${fingerprintSql} AS value`).bind(orderId).first<{ value: string }>())!.value; }
/** A sale taken back after losing its delivery (DECISIONS row 308): its zero is
 * settled for as long as the order stays undelivered, whatever else changes. */
const takenBackSql = (resultAlias: string, orderSql: string) => `(json_extract(${resultAlias}.snapshot,'$.lost_delivery') IS 1 AND ${resultAlias}.pending=0
  AND ${resultAlias}.profit_iqd=0 AND ${resultAlias}.capital_iqd=0 AND ${resultAlias}.loss_iqd=0 AND ${resultAlias}.eligible=0
  AND (SELECT tb.status FROM orders tb WHERE tb.id=${orderSql})<>'delivered')`;
/** Trusted SQL expressions only. Used inside payout's own transaction fence. */
export function investorProjectionStaleSql(contractExpr='e.contract_id'){
  return `EXISTS(SELECT 1 FROM investor_allocation_results ip JOIN order_item_inventory_allocations ia ON ia.id=ip.allocation_id
    WHERE ip.contract_id=${contractExpr} AND NOT ${takenBackSql('ip', 'ia.order_id')}
      AND (ip.pending=1 OR json_extract(ip.snapshot,'$.source_fingerprint') IS NOT (${fingerprintSql.replace(/\?1/g,'ia.order_id')})))`;
}
/**
 * Each investor result of the orders in `?1` (a JSON array of order ids), with its agreement's staleness evaluated
 * ONCE per agreement those orders touch instead of once per result row (G4; money-fix F2, DECISIONS row 397). The
 * expression is `investorProjectionStaleSql`, unchanged, so every flag is the one the per-row form gave; MATERIALIZED
 * keeps SQLite from folding the CTEs back into every row (which would make it quadratic in sales per agreement again).
 */
export const ordersInvestorResultsSql = `WITH touched AS MATERIALIZED (SELECT DISTINCT r.contract_id FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id WHERE a.order_id IN (SELECT value FROM json_each(?1))),
      stale AS MATERIALIZED (SELECT t.contract_id,${investorProjectionStaleSql('t.contract_id')} projection_stale FROM touched t)
      SELECT a.order_id,a.order_item_id,r.profit_iqd,r.loss_iqd,r.pending,r.snapshot,s.projection_stale FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id JOIN stale s ON s.contract_id=r.contract_id WHERE a.order_id IN (SELECT value FROM json_each(?1))`;
/** Order-scoped recovery must not replay other orders sharing a contract. */
export function investorOrderProjectionStaleSql(orderExpr:string){
  // An interrupted first posting has neither a projection nor necessarily an
  // error marker. Find each missing contract/allocation pair as well as stale
  // rows; the bounded recovery cursor then uses the normal fenced writer.
  return `(EXISTS(SELECT 1 FROM investor_allocation_results ip JOIN order_item_inventory_allocations ia ON ia.id=ip.allocation_id
    WHERE ia.order_id=${orderExpr} AND (ip.pending=1 OR json_extract(ip.snapshot,'$.source_fingerprint') IS NOT (${fingerprintSql.replace(/\?1/g,'ia.order_id')})))
    OR EXISTS(SELECT 1 FROM order_item_inventory_allocations ia JOIN inventory_lots l ON l.id=ia.lot_id
      JOIN investment_contracts c ON c.incoming_id=l.incoming_id AND c.state='active'
      WHERE ia.order_id=${orderExpr} AND ia.released_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM investor_allocation_results ip WHERE ip.allocation_id=ia.id AND ip.contract_id=c.id)))`;
}

/** A mixed funded line needs evidence before money or stock can be refunded. */
export async function validateInvestorReturnEvidence(db: D1Database, caseId: string) {
  if (!await investorFinanceInstalled(db)) return;
  const kase = await db.prepare('SELECT order_item_id,qty FROM return_cases WHERE id=?').bind(caseId).first<{ order_item_id: string; qty: number }>();
  if (!kase) throw notFound('Return not found');
  const lots = (await db.prepare(`SELECT DISTINCT a.lot_id,EXISTS(SELECT 1 FROM investment_contracts c WHERE c.incoming_id=l.incoming_id AND c.state='active') AS funded FROM order_item_inventory_allocations a JOIN inventory_lots l ON l.id=a.lot_id
    WHERE a.order_item_id=? AND a.released_at IS NULL`).bind(kase.order_item_id).all<{ lot_id: string; funded: number }>()).results ?? [];
  if (lots.length < 2 || !lots.some(l => l.funded)) return;
  const n = await db.prepare('SELECT COALESCE(SUM(qty),0) AS n FROM stock_return_lot_evidence WHERE return_case_id=?').bind(caseId).first<{ n: number }>();
  if (n?.n !== kase.qty) throw badRequest('حدد دفعة القطع المرتجعة قبل رد المال لتسوية المستثمر الصحيح', 'RETURN_LOT_REQUIRED');
}

/** Read-only current entitlement. It never creates money from a GET. */
export async function investorOrderSplit(db: D1Database, orderId: string, previewBase?:ProfitView) {
  if (!await investorFinanceInstalled(db)) return { allocations: [], investor_profit_iqd: 0, owner_profit_iqd: null, pending: false };
  const sourceFingerprint = await fingerprint(db, orderId);
  const base = previewBase??await getOrderProfitBase(db, orderId) as unknown as ProfitView;
  const netProfit=await participantNetProfit(db,base);
  const contracts = (await db.prepare(`SELECT DISTINCT c.* FROM investment_contracts c JOIN inventory_lots l ON l.incoming_id=c.incoming_id
    JOIN order_item_inventory_allocations a ON a.lot_id=l.id WHERE a.order_id=? AND a.released_at IS NULL AND c.state='active'`).bind(orderId).all<InvestmentContract>()).results ?? [];
  const capitalUnits=(await db.prepare('SELECT lc.* FROM purchase_investor_lot_capital lc JOIN order_item_inventory_allocations a ON a.lot_id=lc.lot_id WHERE a.order_id=?').bind(orderId).all<{lot_id:string;contract_id:string;unit_principal_iqd:number}>()).results??[];
  const exactContracts=(await db.prepare('SELECT contract_id FROM purchase_investor_allocations WHERE contract_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(contracts.map(c=>c.id))).all<{contract_id:string}>()).results??[];
  const origins = (await db.prepare(`SELECT a.id,l.incoming_id FROM order_item_inventory_allocations a JOIN inventory_lots l ON l.id=a.lot_id
    WHERE a.order_id=? AND a.released_at IS NULL`).bind(orderId).all<{ id: string; incoming_id: string | null }>()).results ?? [];
  const adjustments = (await db.prepare(`SELECT s.allocation_id,SUM(s.unit_delta_iqd) AS unit_delta FROM lot_cost_adjustment_shares s
    JOIN order_item_inventory_allocations a ON a.id=s.allocation_id WHERE a.order_id=? GROUP BY s.allocation_id`).bind(orderId).all<{ allocation_id: string; unit_delta: number }>()).results ?? [];
  const evidence = (await db.prepare(`SELECT e.allocation_id,SUM(e.qty) AS qty FROM stock_return_lot_evidence e JOIN return_cases r ON r.id=e.return_case_id
    WHERE r.order_id=? AND r.state='resolved' AND r.resolution='refund' GROUP BY e.allocation_id`).bind(orderId).all<{ allocation_id: string; qty: number }>()).results ?? [];
  const financial = await db.prepare(`SELECT (SELECT COALESCE(SUM(amount_iqd),0) FROM finance_collections WHERE order_id=?1) AS collected,
    (SELECT COALESCE(SUM(refund_iqd),0) FROM finance_refund_facts WHERE order_id=?1 AND channel='gini') AS refunded`).bind(orderId).first<{ collected: number; refunded: number }>();
  const required = Math.max(0, Number(base.order.due_on_delivery_iqd ?? 0) + Number(base.order.gini_paid_iqd ?? 0) - (financial?.refunded ?? 0));
  // The same «collected» as earningWallets.ts `orderCollectedSql` (the work wallet and the held-sales list read that one).
  const collected = (financial?.collected ?? 0) >= required;
  const delivered = base.order.status === 'delivered';
  const posting=await db.prepare(`SELECT EXISTS(SELECT 1 FROM accounting_entries WHERE event_key=?1 AND state='posted') AS sale,
    COALESCE((SELECT SUM(l.debit_iqd-l.credit_iqd) FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.event_key=?2 AND e.state='posted' AND l.account_code='5000'),0)
      +COALESCE((SELECT SUM(delta_iqd) FROM finance_workspace_postings WHERE order_id=?3 AND field='cogs_iqd'),0)
      +COALESCE((SELECT SUM(s.recognized_iqd) FROM lot_cost_adjustment_shares s JOIN order_item_inventory_allocations a ON a.id=s.allocation_id WHERE a.order_id=?3),0)
      -COALESCE((SELECT SUM(cogs_iqd) FROM finance_refund_facts WHERE order_id=?3 AND disposition='restock' AND posted_at IS NOT NULL),0) AS cogs,
    EXISTS(SELECT 1 FROM finance_refund_facts WHERE order_id=?3 AND posted_at IS NULL) AS refund_pending`).bind(`sale:${orderId}`,`cogs:${orderId}`,orderId).first<{sale:number;cogs:number;refund_pending:number}>();
  const out: Array<{ allocation_id: string; lot_id: string; contract_id: string; user_id: string; qty: number; profit_basis_iqd: number; profit_iqd: number; capital_iqd: number; loss_iqd: number; raw_loss_iqd:number;eligible: boolean; snapshot: string }> = [];
  const capitalAllocations: VerifiedCapitalAllocation[] = [];
  let totalBasis = 0, investorProfit = 0, investorLoss = 0, pending = false;
  if(delivered&&contracts.length&&(!posting?.sale||posting.refund_pending||base.lines.some(l=>l.cogs_iqd===null)||posting.cogs!==base.lines.reduce((n,l)=>n+Number(l.cogs_iqd??0),0)))pending=true;
  for (const line of base.lines) {
    if (line.profit_basis_iqd !== null) totalBasis += line.profit_basis_iqd;
    const rows = line.allocations;
    const net=netProfit.get(line.id);
    if (!rows.length || line.cogs_iqd === null || !isConfirmedOrderCost(line.cost_confidence) || (line.cost_confidence !== 'manual_verified' && rows.some(a => a.cogs_iqd === null))) {
      if (rows.some(a => contracts.some(c => c.incoming_id === origins.find(o => o.id === a.id)?.incoming_id))) pending = true;
      continue;
    }
    const returned = rows.map(a => evidence.find(e => e.allocation_id === a.id)?.qty ?? a.returned_qty ?? 0);
    if (line.returned_qty > returned.reduce((n, q) => n + q, 0) && rows.length > 1 && contracts.length) { pending = true; continue; }
    if (rows.length === 1) returned[0] = Math.max(returned[0], line.returned_qty);
    const weights = rows.map((a, i) => Math.max(0, a.qty - returned[i]));
    // Ruling R1 (DECISIONS row 364): on a serviced printer line the investor's sale is the printer's own part; the
    // services' retained income is the shop's. 0 on every other line and on orders delivered before the rule's first day.
    // The investor's OWN MONEY is untouched by it: capital recovery and the loss test read the whole retained line
    // (`whole`), as they always did; only the profit that is shared is counted on the printer part (`revenue`).
    const servicesOut = netProfit.servicesOut?.get(line.id) ?? 0, kept = line.retained_revenue_iqd - servicesOut;
    const shareWeights = weights.some(q => q > 0) ? weights : rows.map(a => a.qty);
    const whole = signedShares(line.retained_revenue_iqd, shareWeights), left = signedShares(servicesOut, shareWeights);
    const revenue = whole.map((v, i) => v - left[i]);
    const originalCogs = rows.map(a => Number(a.cogs_iqd ?? 0) - Number(a.returned_cogs_iqd ?? 0) + (a.late_cost_iqd ?? 0));
    // A COGS correction follows the units still charged to cost (a damaged
    // return still costs money). The retained sale's deductions follow the
    // same units as its revenue. With no units left, preserve any residual
    // charges across the original quantities, including on a full refund.
    const costWeights = rows.map(a => Math.max(0, a.qty - a.returned_qty));
    const costOverride = signedShares(line.cogs_iqd - originalCogs.reduce((n, v) => n + v, 0),
      costWeights.some(Boolean) ? costWeights : rows.map(a => a.qty));
    const expenses = net == null ? null : signedShares(kept - line.cogs_iqd - net, shareWeights);
    for (const [i, a] of rows.entries()) {
      const lateCost = a.late_cost_iqd === undefined ? (adjustments.find(v => v.allocation_id === a.id)?.unit_delta ?? 0) * Math.max(0, a.qty - Number(a.returned_qty ?? 0)) : 0;
      const cost = originalCogs[i] + costOverride[i] + lateCost;
      const profit = expenses === null ? null : revenue[i] - cost - expenses[i];
      totalBasis -= lateCost;
      for (const c of contracts.filter(c => c.incoming_id === origins.find(o => o.id === a.id)?.incoming_id)) {
        const principalUnit=capitalUnits.find(p=>p.lot_id===a.lot_id&&p.contract_id===c.id);
        if(exactContracts.some(p=>p.contract_id===c.id)&&!principalUnit){pending=true;continue;}
        const assignedPrincipal=(principalUnit?.unit_principal_iqd??0)*weights[i];
        const recovered=principalUnit?(cost>0&&whole[i]<cost?Number(BigInt(assignedPrincipal)*BigInt(Math.max(0,whole[i]))/BigInt(cost)):assignedPrincipal):percent(Math.max(0,Math.min(cost,whole[i])),c.capital_share_bps);
        // Principal is provable from this lot, its retained revenue and cost
        // even when a different expense still prevents calculating net profit.
        // Unresolved refund amounts must never be taken as evidence of revenue.
        if (!hasUnknownRefund(line)) capitalAllocations.push({ allocation_id:a.id,lot_id:a.lot_id,contract_id:c.id,contract_version:c.version,
          capital_iqd:recovered,qty:weights[i],snapshot:JSON.stringify({source_fingerprint:sourceFingerprint,contract_version:c.version,qty:weights[i],principal_iqd:recovered,revenue:whole[i],cost,delivered}) });
        if (profit === null) { pending = true; continue; }
        const earned = percent(Math.max(0, profit), c.profit_share_bps);
        // A loss is what the WHOLE sale lost (the services' part counted back in), exactly as before ruling R1.
        const loss = percent(Math.max(0, -(profit + left[i])), c.loss_share_bps);
        investorProfit += earned;
        investorLoss += loss;
        out.push({ allocation_id: a.id, lot_id: a.lot_id, contract_id: c.id, user_id: c.user_id,
          qty: weights[i], profit_basis_iqd: profit, profit_iqd: earned,
          capital_iqd: recovered,
          loss_iqd: loss,raw_loss_iqd:loss,eligible: delivered && collected,
          snapshot: JSON.stringify({ version: base.version, profit_basis:'net_excluding_store_promotion_v2',source_fingerprint:sourceFingerprint,contract_version: c.version, qty: weights[i], principal_iqd:recovered, revenue: revenue[i], cost, expenses: expenses![i], profit, collected, delivered, ...(servicesOut > 0 ? { printer_part: true } : {}) }) });
      }
    }
  }
  // Attribute the limited capital loss in delivered-order order. Looking at
  // every other order as a prior loss would make both orders claim zero.
  for(const contract of contracts){
    const prior=(await db.prepare(`SELECT r.allocation_id,r.loss_iqd,o.delivered_at,a.order_id FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id JOIN orders o ON o.id=a.order_id WHERE r.contract_id=? AND a.order_id<>?`).bind(contract.id,orderId).all<{allocation_id:string;loss_iqd:number;delivered_at:string|null;order_id:string}>()).results??[];
    const money=await db.prepare(`SELECT COALESCE(SUM(CASE WHEN kind='funding' THEN amount_iqd ELSE 0 END),0) AS funded,COALESCE(SUM(CASE WHEN allocation_id IS NULL AND kind IN ('loss','loss_correction') THEN amount_iqd ELSE 0 END),0) AS physical FROM investor_finance_events WHERE contract_id=?`).bind(contract.id).first<{funded:number;physical:number}>();
    let left=Math.max(0,(money?.funded??0)-(money?.physical??0));
    const combined=[...prior,...out.filter(a=>a.contract_id===contract.id).map(a=>({allocation_id:a.allocation_id,loss_iqd:a.raw_loss_iqd,delivered_at:String(base.order.delivered_at??''),order_id:orderId}))].sort((a,b)=>`${a.delivered_at??''}:${a.order_id}:${a.allocation_id}`.localeCompare(`${b.delivered_at??''}:${b.order_id}:${b.allocation_id}`));
    for(const row of combined){const assigned=Math.min(left,row.loss_iqd);left-=assigned;const a=out.find(a=>a.contract_id===contract.id&&a.allocation_id===row.allocation_id);if(a){a.loss_iqd=assigned;a.snapshot=JSON.stringify({...JSON.parse(a.snapshot),capital_loss_iqd:assigned});}}
  }
  investorLoss=out.reduce((n,a)=>n+a.loss_iqd,0);
  const cap=Math.max(0,[...netProfit.values()].reduce<number>((sum,value)=>sum+(value??0),0));
  if(investorProfit>cap&&out.length){const shares=signedShares(cap,out.map(a=>a.profit_iqd));out.forEach((a,i)=>{a.profit_iqd=shares[i];a.snapshot=JSON.stringify({...JSON.parse(a.snapshot),profit_share_iqd:shares[i]});});investorProfit=cap;}
  return { allocations: out, capital_allocations: capitalAllocations, investor_profit_iqd: delivered ? investorProfit : 0, investor_loss_iqd: delivered ? investorLoss : 0,
    investor_net_iqd: delivered ? investorProfit - investorLoss : 0,
    // A partial sum of known lines is not the owner's net profit. Keep this
    // uncertainty separate from the eligibility of a verified investor lot.
    owner_profit_iqd: pending || base.lines.some(line => line.profit_basis_iqd === null) ? null : totalBasis - (delivered ? investorProfit - investorLoss : 0), pending, source_fingerprint: sourceFingerprint };
}

export function planInvestorSources(db: D1Database, contract: InvestmentContract, day: string) {
  // All aggregates are evaluated inside the same D1 batch as each projection.
  // Two orders cannot publish a source calculated from an earlier read.
  //
  // ONE UNRESOLVED SALE HOLDS ONLY ITSELF (owner 2026-11-09; DECISIONS row
  // 305). A pending sale is never eligible, so its own profit and principal
  // already stay out of `available` and `capital`; it no longer zeroes the
  // settled sales of the same agreement. Profit is per sale under every
  // contract. Only a loss-sharing contract still holds all its capital while
  // anything is pending: the unresolved sale may end as a loss that the
  // capital account absorbs.
  return ['investor_profit','investor_capital'].map(kind => db.prepare(`
    WITH totals AS (SELECT COALESCE(SUM(profit_iqd),0) AS accrued,COALESCE(SUM(CASE WHEN eligible=1 THEN profit_iqd ELSE 0 END),0) AS available,
      COALESCE(SUM(capital_iqd),0) AS accrued_capital,COALESCE(SUM(CASE WHEN eligible=1 THEN capital_iqd ELSE 0 END),0) AS capital,COALESCE(SUM(loss_iqd),0) AS loss,COALESCE(MAX(pending),0) AS pending FROM investor_allocation_results WHERE contract_id=?1),
    funds AS (SELECT COALESCE(SUM(CASE WHEN kind='funding' THEN amount_iqd ELSE 0 END),0) AS funded,
      COALESCE(SUM(CASE WHEN allocation_id IS NULL AND kind IN ('loss','loss_correction') THEN amount_iqd ELSE 0 END),0) AS physical_loss FROM investor_finance_events WHERE contract_id=?1),
    value AS (SELECT CASE WHEN ?2='investor_profit' THEN accrued ELSE MAX(0,MIN(accrued_capital,funded-loss-physical_loss)) END AS accrued,
      CASE WHEN ?2='investor_profit' THEN CASE WHEN funded>=?3 THEN MAX(0,available) ELSE 0 END WHEN pending=1 AND ?9>0 THEN 0 ELSE MAX(0,MIN(capital,funded-loss-physical_loss)) END AS amount FROM totals,funds)
    INSERT INTO finance_investor_earnings(id,user_id,contract_id,kind,title,amount_iqd,accrued_iqd,state,day,updated_at)
    SELECT ?4,?5,?1,?2,?6,amount,accrued,CASE WHEN amount>0 THEN 'available' ELSE 'pending' END,?7,?8 FROM value WHERE 1
    ON CONFLICT(id) DO UPDATE SET amount_iqd=excluded.amount_iqd,accrued_iqd=excluded.accrued_iqd,state=excluded.state,
    version=finance_investor_earnings.version+1,updated_at=excluded.updated_at WHERE amount_iqd<>excluded.amount_iqd OR accrued_iqd<>excluded.accrued_iqd OR state<>excluded.state`)
    .bind(contract.id,kind,contract.principal_iqd,`${kind === 'investor_profit' ? 'invprofit' : 'invcapital'}:${contract.id}`,contract.user_id,contract.name,day,new Date().toISOString(),contract.loss_share_bps));
}

/**
 * What a source still holds at read time, per sale (DECISIONS row 305): the
 * eligible amount of each settled allocation whose order is being redone — a
 * stale projection, a posting error, or a wage job that may still change it.
 * Read and payout fences use these same two expressions, so a withdrawal is
 * checked against exactly what the page showed.
 */
export function investorHeldPartSql(kindSql = 'e.kind', contractSql = 'e.contract_id', marks = false) {
  return `COALESCE((SELECT SUM(CASE WHEN ${kindSql}='investor_profit' THEN hr.profit_iqd ELSE hr.capital_iqd END)
    FROM investor_allocation_results hr JOIN order_item_inventory_allocations ha ON ha.id=hr.allocation_id
    WHERE hr.contract_id=${contractSql} AND hr.eligible=1 AND hr.pending=0 AND ${investorResultHeldSql('hr', 'ha', kindSql, contractSql, marks)}),0)`;
}
/** One settled allocation result whose order is being redone (the condition above). The wallets' hold
 * (financeParticipants.ts) skips these so a sale is never held twice. */
export function investorResultHeldSql(hr: string, ha: string, kindSql: string, contractSql: string, marks = false) {
  return `(json_extract(${hr}.snapshot,'$.source_fingerprint') IS NOT (${fingerprintSql.replace(/\?1/g, `${ha}.order_id`)})
      OR EXISTS(SELECT 1 FROM finance_posting_errors hpe WHERE hpe.order_id=${ha}.order_id)
      OR ${investorEmploymentPendingSql(contractSql, kindSql, `${ha}.order_id`)}${marks ? `
      OR ${selfMarkHeldSql(`${ha}.order_id`, `(SELECT mk.user_id FROM investment_contracts mk WHERE mk.id=${contractSql})`)}` : ''})`;
}
/** A loss-sharing contract's capital waits as a whole while anything in it is unresolved. */
export function investorWholeHoldSql(kindSql = 'e.kind', contractSql = 'e.contract_id') {
  return `(${kindSql}='investor_capital' AND EXISTS(SELECT 1 FROM investment_contracts wc WHERE wc.id=${contractSql} AND wc.loss_share_bps>0)
    AND (${investorEmploymentPendingSql(contractSql, kindSql)} OR ${investorProjectionStaleSql(contractSql)}
      OR EXISTS(SELECT 1 FROM finance_posting_errors wpe JOIN order_item_inventory_allocations wa ON wa.order_id=wpe.order_id JOIN inventory_lots wl ON wl.id=wa.lot_id JOIN investment_contracts wk ON wk.incoming_id=wl.incoming_id WHERE wk.id=${contractSql})))`;
}

/**
 * A SALE THAT LOST ITS DELIVERY IS TAKEN BACK LIKE A RETURN (owner 2026-11-10;
 * DECISIONS row 308). Cancelled or moved back after delivery, the order keeps
 * the projections its delivery wrote; each goes to no profit, no recovered
 * capital (the unit is back in stock, or still on the undelivered order) and no
 * loss share, through the same correction events and journals as any other
 * correction. A payout already made stays paid: the investor's next profit
 * covers it. A re-delivery projects the sale again. The zero depends on nothing
 * but the lost delivery, so its snapshot carries no source fingerprint: it stays
 * settled (never stale) while the order stays undelivered, and a recheck writes
 * nothing. The batch is still fenced on the order's fingerprint.
 */
async function lostDeliverySplit(db: D1Database, orderId: string) {
  const rows = (await db.prepare(`SELECT r.allocation_id,r.contract_id,r.snapshot,a.lot_id FROM investor_allocation_results r
    JOIN order_item_inventory_allocations a ON a.id=r.allocation_id WHERE a.order_id=? ORDER BY r.allocation_id,r.contract_id`).bind(orderId)
    .all<{ allocation_id: string; contract_id: string; snapshot: string; lot_id: string }>()).results ?? [];
  if (!rows.length) return null;
  const sourceFingerprint = await fingerprint(db, orderId);
  // The order's correction version, as getOrderProfitBase reports it: the owner's order view compares it.
  const version = (await db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM finance_order_adjustments WHERE order_id=?').bind(orderId).first<{ v: number }>())?.v ?? 0;
  return { pending: false, capital_allocations: [] as VerifiedCapitalAllocation[], source_fingerprint: sourceFingerprint, allocations: rows.map((r) => {
    const old = JSON.parse(r.snapshot) as Record<string, unknown>;
    return { allocation_id: r.allocation_id, contract_id: r.contract_id, lot_id: r.lot_id, profit_iqd: 0, capital_iqd: 0, raw_loss_iqd: 0, loss_iqd: 0, eligible: false,
      snapshot: JSON.stringify({ version, profit_basis: old.profit_basis ?? null, contract_version: old.contract_version ?? null,
        qty: 0, principal_iqd: 0, revenue: 0, cost: 0, expenses: 0, profit: 0, collected: false, delivered: false, lost_delivery: true }) };
  }) };
}
/** Trusted SQL expression: an order whose lost delivery's investor projections
 * are not yet the settled zero (the recovery scan's candidate). */
export function investorLostDeliveryPendingSql(orderExpr: string) {
  return `EXISTS(SELECT 1 FROM investor_allocation_results lr JOIN order_item_inventory_allocations la ON la.id=lr.allocation_id
    WHERE la.order_id=${orderExpr} AND NOT ${takenBackSql('lr', 'la.order_id')})`;
}

/** Delivery/refund/correction/collection hook. Source events and journal commit together. */
export async function syncInvestorOrder(db: D1Database, orderId: string, opts: { actor?: string; day?: string } = {}) {
  if (!await investorFinanceInstalled(db)) return;
  const order = await db.prepare('SELECT status,delivered_at FROM orders WHERE id=?').bind(orderId).first<{ status: string; delivered_at: string | null }>();
  if (!order) return;
  const day = opts.day ?? baghdadDay();
  await recognizeLateCosts(db, orderId, day, opts.actor);
  if (order.status !== 'delivered' && !order.delivered_at) return;
  const split = order.status === 'delivered' ? await investorOrderSplit(db, orderId) : await lostDeliverySplit(db, orderId);
  if (!split) return;
  if (split.pending) {
    const capital = split.capital_allocations ?? [];
    const contracts = (await db.prepare(`SELECT c.* FROM investment_contracts c WHERE c.id IN
      (SELECT r.contract_id FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id WHERE a.order_id=?)
      OR c.id IN (SELECT value FROM json_each(?))`).bind(orderId,JSON.stringify(capital.map(a=>a.contract_id))).all<InvestmentContract>()).results ?? [];
    const principal = await planPendingInvestorCapital(db,orderId,capital,day,opts.actor);
    await db.batch([...fence(db,`(SELECT ${fingerprintSql.replace(/\?1/g, '?2')})=?3`,[orderId,split.source_fingerprint]),...principal,
      // A delivered sale waiting for its evidence is a sale again: a taken-back zero's flag goes (DECISIONS row 308).
      db.prepare(`UPDATE investor_allocation_results SET pending=1,eligible=0,version=version+1,snapshot=json_remove(snapshot,'$.lost_delivery') WHERE allocation_id IN (SELECT id FROM order_item_inventory_allocations WHERE order_id=?) AND pending=0`).bind(orderId),...contracts.flatMap(c=>planInvestorSources(db,c,day))]);
    throw conflict('أرباح المستثمر معلقة حتى تثبيت التكلفة وأصل المرتجع','INVESTOR_PENDING');
  }
  await periodOpen(db, day);
  const orderStatements:D1PreparedStatement[]=[...fence(db,`(SELECT ${fingerprintSql.replace(/\?1/g, '?2')})=?3`,[orderId,split.source_fingerprint])];
  const touched=new Set<string>();
  for (const a of split.allocations) {
    const old = await db.prepare('SELECT * FROM investor_allocation_results WHERE allocation_id=? AND contract_id=?').bind(a.allocation_id, a.contract_id)
      .first<{ profit_iqd: number; capital_iqd: number; loss_iqd: number; eligible: number; version: number; snapshot: string }>();
    if (old?.snapshot === a.snapshot && !(old as unknown as {pending?:number})?.pending) continue;
    touched.add(a.contract_id);
    const version = (old?.version ?? 0) + 1;
    const firstProfit = !old || JSON.parse(old.snapshot).capital_only_pending === true;
    const statements: D1PreparedStatement[] = [...fence(db, old
      ? 'EXISTS(SELECT 1 FROM investor_allocation_results WHERE allocation_id=? AND contract_id=? AND version=?)'
      : 'NOT EXISTS(SELECT 1 FROM investor_allocation_results WHERE allocation_id=? AND contract_id=?)', old ? [a.allocation_id, a.contract_id, old.version] : [a.allocation_id, a.contract_id])];
    for (const [field, kind, before] of [
      ['profit_iqd', firstProfit ? 'profit' : 'profit_correction', old?.profit_iqd ?? 0],
      ['capital_iqd', old ? 'capital_correction' : 'capital_recovered', old?.capital_iqd ?? 0],
      ['loss_iqd', firstProfit ? 'loss' : 'loss_correction', old?.loss_iqd ?? 0],
    ] as const) {
      const delta = (field==='loss_iqd'?a.raw_loss_iqd:a[field]) - before;
      if (!delta) continue;
      statements.push(db.prepare(`INSERT INTO investor_finance_events(id,event_key,contract_id,kind,amount_iqd,event_day,order_id,allocation_id,lot_id,actor_id,snapshot,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(newId('ive'), `${a.contract_id}:${a.allocation_id}:${version}:${kind}`, a.contract_id, kind, delta, day, orderId,
          a.allocation_id, a.lot_id, opts.actor ?? null, a.snapshot, new Date().toISOString()));
      if (field === 'profit_iqd') statements.push(...journalPlan(db, { key: `investor-profit:${a.contract_id}:${a.allocation_id}:${version}`, day,
        title: 'توزيع ربح دفعة على المستثمر', source: 'investor', sourceId: a.contract_id, actor: opts.actor }, delta > 0
        ? [{ account: '3200', debit: delta }, { account: '2450', credit: delta }]
        : [{ account: '2450', debit: -delta }, { account: '3200', credit: -delta }]).statements);
    }
    statements.push(db.prepare(`INSERT INTO investor_allocation_results(allocation_id,contract_id,profit_iqd,capital_iqd,loss_iqd,eligible,snapshot,version)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(allocation_id,contract_id) DO UPDATE SET profit_iqd=excluded.profit_iqd,capital_iqd=excluded.capital_iqd,
      loss_iqd=excluded.loss_iqd,eligible=excluded.eligible,pending=0,snapshot=excluded.snapshot,version=excluded.version`)
      .bind(a.allocation_id, a.contract_id, a.profit_iqd, a.capital_iqd, a.raw_loss_iqd, a.eligible ? 1 : 0, a.snapshot, version));
    orderStatements.push(...statements);
  }
  for(const id of touched){const contract=await db.prepare('SELECT * FROM investment_contracts WHERE id=?').bind(id).first<InvestmentContract>();if(!contract)throw conflict('Contract missing');
    const before=(await db.prepare('SELECT COALESCE(SUM(r.loss_iqd),0) AS n FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id WHERE r.contract_id=? AND a.order_id=?').bind(id,orderId).first<{n:number}>())?.n??0;
    const after=split.allocations.filter(a=>a.contract_id===id).reduce((n,a)=>n+a.raw_loss_iqd,0),loss=await planInvestorCapitalLoss(db,contract,after-before,day,opts.actor);
    orderStatements.unshift(...loss.guards);orderStatements.push(...loss.post,...planInvestorSources(db,contract,day));}
  if(touched.size)await db.batch(orderStatements);
}

export async function investorParticipantSources(db: D1Database, userId: string) {
  if (!await investorFinanceInstalled(db)) return [];
  const employmentPending=await employmentInstalled(db)?investorEmploymentPendingSql():'0';
  const rows = (await db.prepare(`SELECT e.*,(${investorProjectionStaleSql()} OR ${employmentPending}) AS stale,COALESCE((SELECT SUM(a.paid_iqd) FROM finance_withdrawal_allocations a WHERE a.source_kind=e.kind AND a.source_id=e.id),0) AS paid_iqd
    FROM finance_investor_earnings e WHERE e.user_id=? ORDER BY e.day,e.id`).bind(userId).all<Record<string, unknown>>()).results ?? [];
  return rows.map(r => ({ ...r, id: String(r.id), contract_id:String(r.contract_id), kind: r.kind as 'investor_profit' | 'investor_capital', title: String(r.title), order_id: r.order_id == null ? null : String(r.order_id), day: String(r.day),
    amount_iqd: Number(r.amount_iqd), accrued_iqd: Number(r.accrued_iqd), paid_iqd: Number(r.paid_iqd), version: Number(r.version), state: r.stale?'pending':String(r.state), eligible: !r.stale&&r.state === 'available' }));
}

/** Cost corrections initially stay in inventory, then follow delivered/returned quantities. */
export async function recognizeLateCosts(db: D1Database, orderId: string, day = baghdadDay(), actor?: string) {
  if(!await investorFinanceInstalled(db))return;
  const shares = (await db.prepare(`SELECT s.rowid AS row_id,s.*,o.status,${remainingAllocationQtySql()} AS net_qty
    FROM lot_cost_adjustment_shares s JOIN order_item_inventory_allocations a ON a.id=s.allocation_id JOIN orders o ON o.id=a.order_id WHERE a.order_id=?`).bind(orderId)
    .all<{ row_id: number; adjustment_id: string; allocation_id: string; unit_delta_iqd: number; recognized_iqd: number; version: number; qty: number; net_qty: number; status: string }>()).results ?? [];
  for (const s of shares) {
    const target = s.status === 'delivered' ? Math.min(s.qty, s.net_qty) * s.unit_delta_iqd : 0;
    const delta = target - s.recognized_iqd;
    if (!delta) continue;
    await periodOpen(db, day);
    await db.batch([
      ...fence(db, 'EXISTS(SELECT 1 FROM lot_cost_adjustment_shares WHERE rowid=? AND version=?)', [s.row_id, s.version]),
      ...fence(db, `(SELECT ${remainingAllocationQtySql()} FROM order_item_inventory_allocations a WHERE a.id=?)=?
        AND (SELECT status FROM orders WHERE id=?)=?`, [s.allocation_id,s.net_qty,orderId,s.status]),
      ...journalPlan(db, { key: `late-cogs:${s.adjustment_id}:${s.allocation_id}:${s.version}`, day, title: 'تسوية تكلفة دفعة مباعة', source: 'lot-cost', sourceId: s.adjustment_id, actor }, delta > 0
        ? [{ account: '5000', debit: delta }, { account: '1200', credit: delta }]
        : [{ account: '1200', debit: -delta }, { account: '5000', credit: -delta }]).statements,
      db.prepare('UPDATE lot_cost_adjustment_shares SET recognized_iqd=?,version=version+1 WHERE rowid=?').bind(target, s.row_id),
    ]);
  }
}

export async function investmentContractSummary(db: D1Database, id: string) {
  const contract = await db.prepare('SELECT c.*,u.name AS user_name FROM investment_contracts c JOIN users u ON u.id=c.user_id WHERE c.id=?').bind(id).first<InvestmentContract>();
  if (!contract) throw notFound('Investment contract not found');
  // Every read below needs only the agreement: side by side, not one after the other (DECISIONS row 397).
  const {participantSources,participantWithdrawableSources}=await import('./financeParticipants');
  const [funded, inventory, own, all, loss] = await Promise.all([
    db.prepare("SELECT COALESCE(SUM(amount_iqd),0) AS n FROM investor_finance_events WHERE contract_id=? AND kind='funding'").bind(id).first<{ n: number }>().then((r) => r?.n ?? 0),
    investorInventoryCapital(db, contract),
    investorParticipantSources(db, contract.user_id),
    participantSources(db,contract.user_id),
    db.prepare("SELECT COALESCE(amount_iqd,0) AS n FROM investor_capital_losses WHERE contract_id=?").bind(id).first<{ n: number }>().then((r) => r?.n ?? 0),
  ]);
  const sources = own.filter(s => s.contract_id === id);
  const budgets=participantWithdrawableSources(all);
  const available=(kind:string)=>budgets.get(`${kind==='investor_profit'?'invprofit':'invcapital'}:${id}`)??0;
  return { contract, summary: { funded_iqd: funded, principal_iqd: contract.principal_iqd,
    inventory_capital_iqd: inventory.inventory_iqd,
    accrued_profit_iqd: sources.find(s => s.kind === 'investor_profit')?.accrued_iqd ?? 0,
    available_profit_iqd: available('investor_profit'),available_capital_iqd:available('investor_capital'),
    paid_profit_iqd:sources.find(s=>s.kind==='investor_profit')?.paid_iqd??0,paid_capital_iqd:sources.find(s=>s.kind==='investor_capital')?.paid_iqd??0,
    recovered_capital_iqd: sources.find(s => s.kind === 'investor_capital')?.accrued_iqd ?? 0, loss_iqd: loss }, sources };
}

export async function refreshInvestorContract(db: D1Database, id: string, day = baghdadDay()) {
  const contract = await db.prepare('SELECT * FROM investment_contracts WHERE id=?').bind(id).first<InvestmentContract>();
  if (!contract) throw conflict('Contract changed');
  const loss=await planInvestorCapitalLoss(db,contract,0,day);
  await db.batch([...loss.guards,...loss.post,...planInvestorSources(db,contract,day)]);
}
