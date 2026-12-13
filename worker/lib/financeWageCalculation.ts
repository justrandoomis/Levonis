import { systemSourceSql } from './systemExpenses';
import { auditStatements } from './audit';
import { hasUnknownRefund, isConfirmedOrderCost } from './financeLedger';
import { newId } from './crypto';
import { conflict } from './http';
import { baghdadDay, fence, journalPlan, periodOpen } from './operations';
import { getOrderProfitBase, profitSourceFingerprint, type OrderProfitBase } from './orderProfit';
import { snapshotFor, costAmount } from './orderFinance';
import { nextEmploymentDay, staffCanAccrue, staffDateEligible, type EmploymentStaff } from './financeEmployment';
import { effectiveWageRules, wageVersions, type EffectiveWageRule, type WageVersion } from './financeWageTimeline';
import { readRuleScope } from './financeRuleScopes';
import { settledCostSql, settledThroughSql, settlementInstalled } from './staffSettledSql';
import { readNeverLinkedLines } from './financeDeletedProductScope';
import { serverMessage } from '../../packages/contracts/src/costRefusals';
import { participantNetProfit } from './participantProfit';
import { financialCostLines } from './financeCostScope';
import { servicesOutOfShares } from './printerPart';
import { auditPinsInstalled } from './earningWallets';

export interface WageCost {
  id:string;order_item_id:string|null;rule_id:string;staff_id:string;state:string;snapshot:string;
  amount_iqd:number|null;effective_iqd:number|null;paid_iqd:number;held_iqd:number;
  manual_iqd:number|null;category_id:string;rule_name:string;group_key:string;milestone:string;
  /** Inside a wage settlement (DECISIONS row 306): never re-planned. */
  settled?:number;
}
export interface WageTarget {
  cost:WageCost|null;rule:EffectiveWageRule;line_id:string|null;amount:number|null;
  qty:number;base_iqd:number|null;manual:boolean;line_ids:string[];
  /** Phase 8 (ruling R1): a percentage wage whose base left a serviced printer's services to the shop. */
  printer_part?:boolean;
}
export const wageCostQuery=(settled:boolean,pins=false)=>`SELECT c.*,
 c.amount_iqd+COALESCE((SELECT SUM(delta_iqd) FROM finance_cost_adjustments WHERE cost_id=c.id),0) AS effective_iqd,
 (SELECT COALESCE(SUM(amount_iqd),0) FROM finance_payment_allocations WHERE cost_id=c.id) AS paid_iqd,
 (SELECT COALESCE(SUM(a.amount_iqd-a.paid_iqd),0) FROM finance_withdrawal_allocations a JOIN finance_withdrawals w ON w.id=a.withdrawal_id WHERE a.source_kind='staff' AND a.source_id=c.id AND w.state IN('requested','approved','part_paid')) AS held_iqd,
 ${pins
   // An owner's wage-audit pin (0249; wageAudit.ts) is a manual amount too: the latest of the two wins.
   ?"(SELECT v FROM (SELECT after_iqd AS v,created_at AS t,id AS k FROM finance_cost_adjustments WHERE cost_id=c.id AND kind='manual' UNION ALL SELECT pinned_iqd,created_at,finding_id FROM finance_wage_audit_corrections WHERE cost_id=c.id AND pinned_iqd IS NOT NULL) ORDER BY t DESC,k DESC LIMIT 1)"
   :"(SELECT after_iqd FROM finance_cost_adjustments WHERE cost_id=c.id AND kind='manual' ORDER BY created_at DESC,id DESC LIMIT 1)"} AS manual_iqd,
 ${settledCostSql('c.id',settled)} AS settled
 FROM finance_order_costs c WHERE c.order_id=? AND c.staff_id=? ORDER BY c.order_item_id,c.id`;
const key=(rule:string,line:string|null)=>JSON.stringify([rule,line]);
export function deliveryDay(order:Record<string,unknown>):string|null {
  if(order.status!=='delivered'||!order.delivered_at)return null;
  const value=String(order.delivered_at),at=new Date(value.includes('T')?value:`${value.replace(' ','T')}Z`);
  return Number.isNaN(at.getTime())?null:baghdadDay(at);
}
/** The delivery an order no longer has (DECISIONS row 307): it is not delivered
 * now, but it was — a platform order keeps its first `delivered_at` when it is
 * later cancelled or moved back. Its wages are planned on that day, at 0. */
export function lostDeliveryDay(order:Record<string,unknown>):string|null {
  return order.status==='delivered'?null:deliveryDay({...order,status:'delivered'});
}
/** This plan is shared by the read-only preview and the posting job. Original
 * order snapshots are evidence, never the authority for a later wage change. */
export async function planStaffWages(db:D1Database,staff:EmploymentStaff,base:OrderProfitBase,versions:WageVersion[],opts:{includeSettled?:boolean}={}):Promise<WageTarget[]> {
  const installed=await settlementInstalled(db);
  const rows=(await db.prepare(wageCostQuery(installed,await auditPinsInstalled(db))).bind(base.order_id,staff.id).all<WageCost>()).results??[];
  // A row the owner REVERSED by hand (/costs/:id/reverse) still holds its (order, line, rule) key: the planner never
  // re-creates it (the UNIQUE key would refuse the insert and fail the order's whole reconcile — the audit's C4).
  // Same read as the live rows (no extra query per order and employee).
  const old=rows.filter(c=>c.state!=='reversed');
  const reversed=new Set(rows.filter(c=>c.state==='reversed').map(r=>JSON.stringify([r.rule_id,r.order_item_id])));
  const managed=new Set(versions.map(v=>v.rule_id));
  const delivered=deliveryDay(base.order),day=delivered??lostDeliveryDay(base.order);
  if(!day)return [];
  // A settled period is closed (DECISIONS row 306): its agreed rows stay as they
  // are and no new row is created for an order delivered inside it.
  // reconcileEffectiveWages reads every employee's day with them; other callers ask here.
  const carried=(staff as EmploymentStaff&{settled_through?:string|null}).settled_through;
  const through=carried!==undefined?carried:installed?(await db.prepare(`SELECT ${settledThroughSql('?',true)} AS through_day`).bind(staff.id).first<{through_day:string|null}>())?.through_day??null:null;
  if(through&&day<through)return [];
  // An order that stopped being delivered earns nothing: as with an employment
  // cutoff, every managed row comes to 0 below (a paid part stays as debt, an
  // open withdrawal blocks it), and a re-delivery plans the wage again.
  const eligible=!!delivered&&staffCanAccrue(staff,base.order);
  const rules=eligible?effectiveWageRules(versions,staff,day):[];
  // Pre-timeline revisions do not prove when an old value was agreed to start.
  // Keep their already-earned rule as evidence until an explicit new boundary
  // covers this delivery. Migration itself must never silently reprice history.
  if(eligible)for(const cost of old){
    const history=versions.filter(v=>v.rule_id===cost.rule_id&&!versions.some(other=>other.supersedes_id===v.id));
    const baseline=history.find(v=>v.id.startsWith('wage:baseline:')||v.supersedes_id?.startsWith('wage:baseline:'));
    const explicit=history.some(v=>!v.id.startsWith('wage:baseline:')&&!v.supersedes_id&&(v.follows_employment&&staff.start_work_date?nextEmploymentDay(staff.start_work_date):v.effective_from)<=day);
    if(!baseline||explicit)continue;
    const recorded=(JSON.parse(cost.snapshot) as {rule:EffectiveWageRule}).rule;
    const preserved={...recorded,active:1,effective_from:day,effective_to:null,wage_version_id:baseline.id,change_reason:'قيمة تاريخية مثبتة بلقطة الاستحقاق قبل سجل السريان'};
    const index=rules.findIndex(r=>r.id===cost.rule_id);
    if(index<0)rules.push(preserved);else rules[index]=preserved;
  }
  const snapshots=await snapshotFor(db,base.lines,new Date().toISOString(),rules,day);
  // An old deletion without captured scope is missing evidence, not evidence
  // that an earned wage stopped applying. Explicit eligibility/rule endings
  // and universally applicable rules can still be calculated without it.
  // A line NULL from checkout (a mystery spool) never had a scope to lose.
  // 0235: the membership line carries no product by design, never a lost scope.
  const unlinked=base.lines.filter(line=>line.product_id===null&&line.line_kind!=='membership'
    && !snapshots.find(snapshot=>snapshot.line_id===line.id)?.product_id).map(line=>line.id);
  const neverLinked=unlinked.length?await readNeverLinkedLines(db,unlinked):new Set<string>();
  const unknownLines=new Set(unlinked.filter(id=>!neverLinked.has(id)));
  if(eligible&&unknownLines.size)for(const cost of old){
    if(cost.manual_iqd!==null)continue;
    const current=rules.find(rule=>rule.id===cost.rule_id&&rule.active===1&&rule.effective_from<=day&&(!rule.effective_to||rule.effective_to>=day));
    if(!current)continue;
    const scope=readRuleScope(current);
    const universal=scope?!scope.catalog_ids.length&&!scope.product_ids.length&&!scope.excluded_product_ids.length
      :(!current.scope_json||current.scope_json==='{}')&&current.target_type==='all';
    if(universal)continue;
    const affected=financialCostLines(base.costs.find(c=>c.id===cost.id)??{...cost},base.lines).map(line=>line.id);
    if(affected.some(id=>typeof id==='string'&&unknownLines.has(id)))
      throw conflict(serverMessage('WAGE_SCOPE_REVIEW_REQUIRED'),'WAGE_SCOPE_REVIEW_REQUIRED');
  }
  const assignments=(await db.prepare('SELECT group_key,staff_id,completed_at FROM finance_task_assignments WHERE order_id=?').bind(base.order_id).all<{group_key:string;staff_id:string;completed_at:string|null}>()).results??[];
  const groups=new Map<string,{rule:EffectiveWageRule;ids:string[]}>();
  for(const line of snapshots)for(const raw of line.rules){
    const rule=raw as EffectiveWageRule;
    const assigned=assignments.find(a=>a.group_key===rule.group_key);
    if(rule.requires_assignment&&(!assigned||assigned.staff_id!==staff.id||(rule.milestone==='prepared'&&!assigned.completed_at)))continue;
    if(assigned&&assigned.staff_id!==staff.id)continue;
    const group=rule.basis==='order'?`${rule.group_key}:${rule.milestone}:order`:key(rule.id,line.line_id);
    const existing=groups.get(group);
    if(existing){existing.ids.push(line.line_id);if((rule.scope_rank??0)>(existing.rule.scope_rank??0)||((rule.scope_rank??0)===(existing.rule.scope_rank??0)&&rule.priority>existing.rule.priority))existing.rule=rule;}
    else groups.set(group,{rule,ids:[line.line_id]});
  }
  const result:WageTarget[]=[],used=new Map<string,number>();
  const netProfit=rules.some(rule=>rule.basis==='profit_percent')?await participantNetProfit(db,{
    ...base,costs:base.costs.map(cost=>{
      const current=rules.find(rule=>rule.id===cost.rule_id);
      return current?{...cost,wage_rule_snapshot:JSON.stringify(current)}:cost;
    }),
  },true):new Map<string,number|null>();
  // Per-order manual overrides take priority and keep their original amount.
  // Do not also create a competing new per-unit/order rule in that work group.
  const manual=old.filter(c=>c.manual_iqd!==null&&managed.has(c.rule_id));
  for(const cost of manual){
    const rule=(JSON.parse(cost.snapshot) as {rule:EffectiveWageRule}).rule;
    const amount=eligible?cost.manual_iqd!:0;
    result.push({cost,rule,line_id:cost.order_item_id,amount,qty:0,base_iqd:null,manual:true,line_ids:financialCostLines(base.costs.find(c=>c.id===cost.id)??{...cost},base.lines).map(l=>l.id)});
    used.set(rule.id,(used.get(rule.id)??0)+amount);
  }
  for(const {rule,ids} of groups.values()){
    const lineId=rule.basis==='order'?null:ids[0];
    if(reversed.has(key(rule.id,lineId))&&!old.some(c=>key(c.rule_id,c.order_item_id)===key(rule.id,lineId)))continue;
    if(manual.some(c=>c.group_key===rule.group_key&&c.milestone===rule.milestone&&(c.order_item_id===null||lineId===null||c.order_item_id===lineId)))continue;
    const lines=base.lines.filter(l=>ids.includes(l.id));
    const qty=lines.reduce((n,l)=>n+Math.max(0,l.qty-l.returned_qty),0);
    // Ruling R1 (DECISIONS row 364): a percentage wage counts a serviced printer's own part; its services are the shop's.
    const servicesOut=['profit_percent','revenue_percent'].includes(rule.basis)?lines.reduce((n,l)=>n+servicesOutOfShares(base.order,l),0):0;
    const revenue=lines.reduce((n,l)=>n+l.retained_revenue_iqd,0)-servicesOut;
    const cogs=lines.some(l=>l.cogs_iqd===null||!isConfirmedOrderCost(l.cost_confidence))?null:lines.reduce((n,l)=>n+l.cogs_iqd!,0);
    const unknownRevenue=['profit_percent','revenue_percent'].includes(rule.basis)&&lines.some(hasUnknownRefund);
    const profit=rule.basis==='profit_percent'?(cogs===null||lines.some(line=>netProfit.get(line.id)==null)?null:Math.max(0,lines.reduce((sum,line)=>sum+netProfit.get(line.id)!,0))):null;
    let amount=unknownRevenue?null:qty===0?0:rule.basis==='profit_percent'?(profit===null?null:Number(BigInt(profit)*BigInt(rule.amount)/10000n)):costAmount({...rule,cap_iqd:null},qty,Math.max(0,revenue),cogs);
    if(amount!==null){if(rule.cap_iqd!==null)amount=Math.min(amount,Math.max(0,rule.cap_iqd-(used.get(rule.id)??0)));used.set(rule.id,(used.get(rule.id)??0)+amount);}
    result.push({cost:old.find(c=>key(c.rule_id,c.order_item_id)===key(rule.id,lineId))??null,rule,line_id:lineId,amount,qty,base_iqd:unknownRevenue?null:rule.basis==='profit_percent'?profit:revenue,manual:false,line_ids:ids,...(servicesOut>0?{printer_part:true}:{})});
  }
  // Scope exclusions, priority changes and an employment cutoff remove the
  // entitlement with an offset, preserving any payment that already happened.
  for(const cost of old)if(managed.has(cost.rule_id)&&!result.some(t=>t.cost?.id===cost.id)){
    const rule=(JSON.parse(cost.snapshot) as {rule:EffectiveWageRule}).rule;
    result.push({cost,rule,line_id:cost.order_item_id,amount:0,qty:0,base_iqd:0,manual:false,line_ids:cost.order_item_id?[cost.order_item_id]:[]});
  }
  // A settled row keeps its agreed amount even if its order later moves out of
  // the settled period; its target is dropped, so no duplicate row is created.
  // The owner's audit (wageAudit.ts) asks for them too, read-only, to compare a settlement with today's rules.
  return result.filter(t=>opts.includeSettled||!t.cost?.settled);
}

/** A wage cost whose base left a serviced printer's services to the shop says so in its snapshot (the statement's « * »). No fingerprint reads this key. */
export const printerPartMark=(db:D1Database,costId:string)=>db.prepare("UPDATE finance_order_costs SET snapshot=json_set(snapshot,'$.printer_part',json('true')) WHERE id=? AND json_valid(snapshot) AND json_extract(snapshot,'$.printer_part') IS NULL").bind(costId);

export async function reconcileEffectiveWages(db:D1Database,orderId:string,opts:{actor?:string;day?:string}={}) {
  const allVersions=await wageVersions(db);if(!allVersions.length)return {adjusted:0,managed:new Set<string>(),netCostsChanged:false};
  const src=await systemSourceSql(db);
  const employees=(await db.prepare(`SELECT s.*,${settledThroughSql('s.id',await settlementInstalled(db))} AS settled_through FROM finance_staff s`).all<EmploymentStaff>()).results??[];
  // Undated legacy task-assignment rules retain their established writer until
  // an employment date or an explicit wage revision opts them into the timeline.
  const datedStaff=new Set(employees.filter(s=>s.start_work_date).map(s=>s.id));
  const revisedRules=new Set(allVersions.filter(v=>v.revision>1&&!v.id.startsWith('wage:baseline:')).map(v=>v.rule_id));
  const versions=allVersions.filter(v=>datedStaff.has(v.staff_id)||revisedRules.has(v.rule_id));
  if(!versions.length)return {adjusted:0,managed:new Set<string>(),netCostsChanged:false};
  // The fingerprint is read BEFORE the base, as the other fenced writers read it (G110; DECISIONS row 397): a write
  // landing between the two reads then fails the fence at commit instead of storing a wage worked out from the base
  // before it.
  const source=await profitSourceFingerprint(db,orderId);
  const base=await getOrderProfitBase(db,orderId),delivered=deliveryDay(base.order),earningDay=delivered??lostDeliveryDay(base.order);
  const managed=new Set(versions.map(v=>v.rule_id));if(!earningDay)return {adjusted:0,managed:new Set<string>(),netCostsChanged:false};
  const scopeInstalled=(await db.prepare('PRAGMA table_info(finance_wage_targets)').all<{name:string}>()).results.some(c=>c.name==='line_ids_json');
  const statements:D1PreparedStatement[]=[],day=opts.day??baghdadDay(),now=new Date().toISOString();let adjusted=0,netCostsChanged=false;
  const reservationTargets:Array<{cost_id:string;amount_iqd:number}>=[];
  for(const staff of employees){
    const targets=await planStaffWages(db,staff,base,versions.filter(v=>v.staff_id===staff.id));
    if(!targets.length)continue;
    statements.push(...fence(db,'EXISTS(SELECT 1 FROM finance_staff WHERE id=? AND employment_version=?)',[staff.id,staff.employment_version]));
    for(const target of targets){
      const {cost,rule,amount}=target;
      // An open withdrawal holds this wage of an order that lost its delivery:
      // the wage stays as it is until that withdrawal is paid or released, and
      // the recovery scan cuts it then. The order's other wages, and an
      // employee's recalculation walking past it, do not wait for it.
      if(!delivered&&cost&&cost.held_iqd>0&&amount!==null&&amount<cost.paid_iqd+cost.held_iqd)continue;
      const previous=base.costs.find(c=>c.id===cost?.id);
      const previousRule=JSON.parse(String(previous?.wage_rule_snapshot??'null'))??JSON.parse(String(previous?.snapshot??'{}')).rule;
      const previousBasis=previous?previousRule?.basis:rule.basis;
      const scopeChanged=!!previous&&JSON.stringify(financialCostLines(previous,base.lines).map(l=>l.id).sort())!==JSON.stringify([...target.line_ids].sort());
      // A wage cut to 0 has no scope left to record (nor a column to record it in).
      if(scopeChanged&&!scopeInstalled&&delivered)throw conflict(serverMessage('NET_PROFIT_UPDATE_REQUIRED'),'NET_PROFIT_UPDATE_REQUIRED');
      if((rule.basis!=='profit_percent'||previousBasis!=='profit_percent')&&
        (!cost||amount!==cost.effective_iqd||(cost.state==='pending_cost'&&amount!==null)||previousBasis!==rule.basis||scopeChanged))netCostsChanged=true;
      const id=cost?.id??newId('oc'),liability='2100';
      if(cost&&cost.held_iqd>0&&amount!==null&&amount<cost.paid_iqd+cost.held_iqd)throw conflict('طلب سحب مفتوح يحتاج إعادة اعتماد قبل تخفيض الاستحقاق');
      if(cost&&amount!==null)reservationTargets.push({cost_id:id,amount_iqd:amount});
      const snapshot=JSON.stringify({rule,line_ids:target.line_ids,qty:target.qty,staff_id:staff.id,earning_day:earningDay,profit_basis:'net_excluding_store_promotion_v2',...(target.printer_part?{printer_part:true}:{})});
      if(!cost){
        const expense=amount!==null&&amount>0?newId('opex'):null;
        if(expense)statements.push(db.prepare(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,note${src.col}) VALUES (?,?,?,?,?,?${src.val})`).bind(expense,rule.category_id,amount,day,rule.name,`استحقاق تسليم ${earningDay} / طلب ${orderId}`));
        statements.push(db.prepare('INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,center_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,expense_id,snapshot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .bind(id,orderId,target.line_id,rule.id,rule.version,rule.name,rule.group_key,staff.id,rule.category_id,rule.center_id,rule.milestone,target.base_iqd,target.qty,amount,day,amount===null?'pending_cost':'due',expense,snapshot));
        if(amount)statements.push(...journalPlan(db,{key:`order-cost:${id}`,day,title:rule.name,source:'order_cost',sourceId:id,actor:opts.actor},[{account:'5100',debit:amount},{account:liability,credit:amount}]).statements);
        adjusted++;
      }else if(amount!==null&&cost.state==='pending_cost'){
        const expense=amount>0?newId('opex'):null;
        if(expense)statements.push(db.prepare(`INSERT INTO operating_expenses(id,category_id,amount_iqd,expense_day,title,note${src.col}) VALUES (?,?,?,?,?,?${src.val})`).bind(expense,rule.category_id,amount,day,rule.name,`استحقاق تسليم ${earningDay} / طلب ${orderId}`));
        statements.push(db.prepare("UPDATE finance_order_costs SET amount_iqd=?,state='due',base_iqd=?,expense_id=?,cost_day=? WHERE id=? AND state='pending_cost'").bind(amount,target.base_iqd,expense,day,id));
        if(target.printer_part)statements.push(printerPartMark(db,id));
        if(amount)statements.push(...journalPlan(db,{key:`order-cost:${id}`,day,title:rule.name,source:'order_cost',sourceId:id,actor:opts.actor},[{account:'5100',debit:amount},{account:liability,credit:amount}]).statements);
        adjusted++;
      }else if(cost&&amount!==null&&amount!==cost.effective_iqd){
        const delta=amount-(cost.effective_iqd??0),adjustment=newId('wagefix');
        const revision=(await db.prepare('SELECT COUNT(*) AS n FROM finance_cost_adjustments WHERE cost_id=?').bind(id).first<{n:number}>())!.n;
        const reason=!delivered?'الطلب لم يعد مُسلَّمًا؛ يعود أجره إلى صفر حتى يُسلَّم من جديد':!staffDateEligible(staff,base.order)?'خارج تاريخ بدء استحقاق الموظف':!staffCanAccrue(staff,base.order)?'تسوية فترة توقف الموظف':rule.change_reason==='إنشاء قاعدة الأجر'||!rule.change_reason?'إعادة احتساب الأجر بحسب يوم التسليم وفترات العمل':rule.change_reason;
        statements.push(db.prepare("INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,actor_id,adjustment_day,created_at,employment_version,reason,wage_version_id,earning_day,recalculation_key) VALUES (?,?,'recalculation',?,?,?,?,?,?,?,?,?,?,?)")
          .bind(adjustment,id,delta,cost.effective_iqd??0,amount,opts.actor??null,day,now,staff.employment_version,reason,rule.wage_version_id??null,earningDay,`wage:${id}:${staff.employment_version}:${revision}:${amount}`),
          ...journalPlan(db,{key:`wage-adjustment:${adjustment}`,day,title:reason,source:'finance_cost_adjustment',sourceId:adjustment,actor:opts.actor},delta>0?[{account:'5100',debit:delta},{account:liability,credit:delta}]:[{account:liability,debit:-delta},{account:'5100',credit:-delta}]).statements,
          ...(await auditStatements(db,opts.actor??null,'finance.wage_reconciled',id,{order_id:orderId,staff_id:staff.id,before_iqd:cost.effective_iqd,after_iqd:amount,earning_day:earningDay,wage_version_id:rule.wage_version_id,reason})).statements);
        if(target.printer_part)statements.push(printerPartMark(db,id));
        adjusted++;
      }
      statements.push(db.prepare(`INSERT INTO finance_wage_targets(cost_id,wage_version_id,amount_iqd,basis,employment_version,earning_day,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(cost_id) DO UPDATE SET wage_version_id=excluded.wage_version_id,amount_iqd=excluded.amount_iqd,basis=excluded.basis,employment_version=excluded.employment_version,earning_day=excluded.earning_day,updated_at=excluded.updated_at WHERE wage_version_id IS NOT excluded.wage_version_id OR amount_iqd IS NOT excluded.amount_iqd OR basis<>excluded.basis OR employment_version<>excluded.employment_version OR earning_day<>excluded.earning_day`)
        .bind(id,rule.wage_version_id??null,amount,rule.basis,staff.employment_version,earningDay,now));
      if(scopeInstalled)statements.push(db.prepare('UPDATE finance_wage_targets SET line_ids_json=?,updated_at=? WHERE cost_id=? AND line_ids_json IS NOT ?')
        .bind(JSON.stringify([...target.line_ids].sort()),now,id,JSON.stringify([...target.line_ids].sort())));
    }
  }
  if(statements.length){
    if(adjusted)await periodOpen(db,day);
    // A withdrawal can reserve a fixed wage after calculation, without changing
    // the order fingerprint. Recheck every hold in this batch before any delta.
    // Already-paid reductions remain valid debt when no withdrawal is open.
    const reservationFence=reservationTargets.length?fence(db,`NOT EXISTS(SELECT 1 FROM (
      SELECT json_extract(t.value,'$.amount_iqd') AS target,
        (SELECT COALESCE(SUM(p.amount_iqd),0) FROM finance_payment_allocations p WHERE p.cost_id=json_extract(t.value,'$.cost_id')) AS paid,
        (SELECT COALESCE(SUM(a.amount_iqd-a.paid_iqd),0) FROM finance_withdrawal_allocations a JOIN finance_withdrawals w ON w.id=a.withdrawal_id
          WHERE a.source_kind='staff' AND a.source_id=json_extract(t.value,'$.cost_id') AND w.state IN('requested','approved','part_paid')) AS held
      FROM json_each(?) t) WHERE held>0 AND paid+held>target)`,[JSON.stringify(reservationTargets)]):[];
    // The fingerprint includes all financial inputs and previous adjustments.
    // A replay compares the already corrected amount and posts no second delta.
    try{await db.batch([...fence(db,`${source.sql.replace(/\?1/g,'?2')}=?3`,[orderId,source.value]),...reservationFence,...statements]);}
    catch(e){if(/CHECK constraint|UNIQUE constraint/.test(String(e)))throw conflict('تغيرت بيانات الأجر أثناء التسوية؛ أعد المحاولة');throw e;}
  }
  return {adjusted,managed,netCostsChanged};
}
