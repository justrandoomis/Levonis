/**
 * THE TWO WALLETS — work and investor — on the one earnings ledger (owner rulings 2026-12-01; DECISIONS row 379;
 * migration 0249; docs/architecture/service-funds.md §6).
 *
 * Nothing here is a second ledger. `participantSources` (financeParticipants.ts) still reads every earning row; this
 * module only answers, per row, WHEN it may be withdrawn (the hold policy in force on its order's delivery day, the
 * order's cash collected) and WHICH status the owner and the person see. Every screen — «أرباحي», People, the
 * statement, Overview, Payroll, the withdrawal dialog — reads those same rows through `participantSummary`, so they
 * always agree.
 *
 * Owner rulings (2026-12-01):
 *   1. printer lines wait 7 days after delivery; other goods and services 0 — work earnings and investor profit alike;
 *   2. work earnings (wages + commissions) also wait for the order's cash: COD recorded / Gini remitted — then the hold;
 *   3. (wageAudit.ts) corrections only with the owner's approval;
 *   4. a preparation wage and a service commission on one line both pay.
 *
 * Every reader tolerates a database without migration 0249: no policy table → no hold, exactly the old rule.
 */
import { baghdadDay } from './operations';

export type Wallet = 'work' | 'investor';
export type HoldScope = 'printer' | 'goods' | 'service';
export interface HoldPolicy { id: string; wallet: Wallet; scope: HoldScope; hold_days: number; basis: 'delivered' | 'collected'; effective_from: string }

export interface ReleaseFacts {
  /** Baghdad day the order was delivered; null when it is not delivered now. */
  delivered_day: string | null;
  /** The order's cash collected (`orderCollectedSql`). */
  collected: boolean;
  /** The last collection's day. */
  collected_day: string | null;
  scope: HoldScope;
}
/** 'self_marked' (D39, DECISIONS row 396): the employee marked the order delivered themselves; the owner confirms. */
export type ReleaseWait = 'collection' | 'hold' | 'self_marked';
export interface Release { released: boolean; wait: ReleaseWait | null; release_day: string | null; hold_days: number; policy_id: string | null }

const tableKnown = new WeakMap<object, true>();
export async function holdPoliciesInstalled(db: D1Database): Promise<boolean> {
  if (tableKnown.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_hold_policies'").first();
  if (row) tableKnown.set(db, true);
  return !!row;
}
const pinsKnown = new WeakMap<object, true>();
/** Is 0249's wage-audit correction table there (its pins are manual amounts for the wage planner)? Remembered once true. */
export async function auditPinsInstalled(db: D1Database): Promise<boolean> {
  if (pinsKnown.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_wage_audit_corrections'").first();
  if (row) pinsKnown.set(db, true);
  return !!row;
}
export async function holdPolicies(db: D1Database): Promise<HoldPolicy[]> {
  if (!await holdPoliciesInstalled(db)) return [];
  return (await db.prepare('SELECT id,wallet,scope,hold_days,basis,effective_from FROM finance_hold_policies ORDER BY effective_from,id').all<HoldPolicy>()).results ?? [];
}
/** The version in force on `day` (the latest `effective_from` ≤ day), or null: no policy, no hold. */
export function policyFor(policies: HoldPolicy[], wallet: Wallet, scope: HoldScope, day: string): HoldPolicy | null {
  let best: HoldPolicy | null = null;
  for (const p of policies) if (p.wallet === wallet && p.scope === scope && p.effective_from <= day && (!best || p.effective_from >= best.effective_from)) best = p;
  return best;
}
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(t) ? day : new Date(t + n * 86_400_000).toISOString().slice(0, 10);
}
export const firstPolicyDay = (policies: HoldPolicy[]) => policies.reduce<string | null>((d, p) => (!d || p.effective_from < d ? p.effective_from : d), null);

/**
 * PURE. When an earning of `wallet` on an order with these facts may be withdrawn.
 * No delivery (an order not delivered now) or no policy on its delivery day → released: the existing eligibility
 * (blocked, lost delivery, pending cost) decides, as before. 'collected' waits for the cash first; the release day is
 * the later of delivery + hold and the last collection.
 */
export function releaseOf(policies: HoldPolicy[], wallet: Wallet, facts: ReleaseFacts, today: string): Release {
  const none: Release = { released: true, wait: null, release_day: null, hold_days: 0, policy_id: null };
  if (!facts.delivered_day) return none;
  const p = policyFor(policies, wallet, facts.scope, facts.delivered_day);
  if (!p) return none;
  const holdEnd = addDays(facts.delivered_day, p.hold_days);
  if (p.basis === 'collected' && !facts.collected) return { released: false, wait: 'collection', release_day: holdEnd, hold_days: p.hold_days, policy_id: p.id };
  const cash = p.basis === 'collected' ? facts.collected_day ?? facts.delivered_day : facts.delivered_day;
  const day = cash > holdEnd ? cash : holdEnd;
  return day <= today ? { ...none, release_day: day, hold_days: p.hold_days, policy_id: p.id } : { released: false, wait: 'hold', release_day: day, hold_days: p.hold_days, policy_id: p.id };
}

/**
 * «The order's cash is collected» — ONE expression for the work wallet, the investor's held sales (personFinance.ts)
 * and investor eligibility (investorFinance.ts, the same arithmetic in its batch read): every collection recorded on
 * the order covers what was due on delivery plus the Gini part, less Gini refunds. `o` is the orders alias.
 */
export const orderCollectedSql = (o: string) => `((SELECT COALESCE(SUM(fc.amount_iqd),0) FROM finance_collections fc WHERE fc.order_id=${o}.id)>=MAX(0,COALESCE(${o}.due_on_delivery_iqd,0)+COALESCE(${o}.gini_paid_iqd,0)
    -(SELECT COALESCE(SUM(rf.refund_iqd),0) FROM finance_refund_facts rf WHERE rf.order_id=${o}.id AND rf.channel='gini')))`;
/** The per-order facts the release reads, for the orders delivered on or after `fromDay`. One query for all. */
export interface OrderFacts { delivered_day: string | null; collected: boolean; collected_day: string | null; printer_lines: Set<string> }
export async function orderReleaseFacts(db: D1Database, orderIds: string[], fromDay: string): Promise<Map<string, OrderFacts>> {
  const out = new Map<string, OrderFacts>();
  const ids = [...new Set(orderIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 400) {
    const rows = (await db.prepare(`SELECT o.id,date(o.delivered_at,'+3 hours') AS delivered_day,${orderCollectedSql('o')} AS collected,
        (SELECT MAX(fc.collection_day) FROM finance_collections fc WHERE fc.order_id=o.id) AS collected_day,
        (SELECT json_group_array(oi.id) FROM order_items oi WHERE oi.order_id=o.id AND EXISTS(SELECT 1 FROM product_catalogs pc JOIN catalogs k ON k.id=pc.catalog_id AND k.is_printer_catalog=1 WHERE pc.product_id=oi.product_id)) AS printer_lines
      FROM orders o WHERE o.id IN (SELECT value FROM json_each(?1)) AND o.status='delivered' AND o.delivered_at IS NOT NULL AND date(o.delivered_at,'+3 hours')>=?2`)
      .bind(JSON.stringify(ids.slice(i, i + 400)), fromDay).all<{ id: string; delivered_day: string; collected: number; collected_day: string | null; printer_lines: string }>()).results ?? [];
    for (const r of rows) {
      let lines: string[] = [];
      try { lines = JSON.parse(r.printer_lines || '[]'); } catch { lines = []; }
      out.set(r.id, { delivered_day: r.delivered_day, collected: !!r.collected, collected_day: r.collected_day, printer_lines: new Set(lines) });
    }
  }
  return out;
}
/** A line filed under a printer catalog is 'printer'; an order-level earning is 'printer' when the order has one; a
 * service commission is 'service'. */
export function holdScope(facts: OrderFacts, lineId: string | null, service: boolean): HoldScope {
  if (service) return 'service';
  return (lineId ? facts.printer_lines.has(lineId) : facts.printer_lines.size > 0) ? 'printer' : 'goods';
}

// ───────────────────────────────────────── statuses

export type EarningStatus = 'pending' | 'available' | 'withdrawn' | 'held' | 'cancelled' | 'refunded' | 'adjusted';
export type PendingReason = 'cost' | 'recalculation' | 'collection' | 'hold' | 'self_marked' | 'not_ready';
export const EARNING_STATUSES: EarningStatus[] = ['pending', 'available', 'withdrawn', 'held', 'cancelled', 'refunded', 'adjusted'];
export interface StatusInput {
  kind: string; amount_iqd: number; accrued_iqd: number; paid_iqd: number; held_iqd: number; available_iqd: number;
  eligible?: boolean; blocked?: number | boolean; pending_cost?: number | boolean; state?: string;
  release_wait?: ReleaseWait | null; release_day?: string | null;
  recorded_iqd?: number | null; order_status?: string | null; refunded?: number | boolean; adjusted?: number | boolean;
}
export interface StatusOut { status: EarningStatus; reason: PendingReason | null; release_day: string | null; tags: EarningStatus[] }
/**
 * PURE. One row's status, as the owner listed them: Pending (with its reason and expected release day), Available,
 * Withdrawn, Held (in an open withdrawal), Cancelled (the order lost its delivery / the row was cut to 0), Refunded (a
 * return took it), Adjusted (an owner or audit correction — also a tag on any other status).
 */
export function earningStatus(s: StatusInput): StatusOut {
  const tags: EarningStatus[] = [];
  const recorded = s.recorded_iqd ?? s.accrued_iqd;
  if (s.adjusted) tags.push('adjusted');
  if (s.refunded && s.accrued_iqd < recorded) tags.push('refunded');
  const out = (status: EarningStatus, reason: PendingReason | null = null, day: string | null = null): StatusOut => ({ status, reason, release_day: day, tags: tags.filter((t) => t !== status) });
  if (s.accrued_iqd <= 0 && recorded > 0) {
    if (s.order_status && s.order_status !== 'delivered') return out('cancelled');
    if (s.refunded) return out('refunded');
    return out(s.adjusted ? 'adjusted' : 'cancelled');
  }
  if (s.state === 'reversed') return out('cancelled');
  if (s.accrued_iqd > 0 && s.paid_iqd >= s.accrued_iqd) return out('withdrawn');
  if (s.held_iqd > 0) return out('held');
  if (s.pending_cost || s.state === 'pending_cost') return out('pending', 'cost');
  if (s.blocked) return out('pending', 'recalculation');
  if (s.release_wait) return out('pending', s.release_wait, s.release_day ?? null);
  if (s.eligible === false) return out('pending', 'not_ready');
  if (s.available_iqd > 0 || s.accrued_iqd - s.paid_iqd > 0) return out('available');
  return out(s.adjusted ? 'adjusted' : 'available');
}

export const walletOfKind = (kind: string): Wallet | 'capital' => kind === 'staff' ? 'work' : kind === 'investor_profit' ? 'investor' : 'capital';

/** A withdrawal's wallet: its own column, else its allocations (a legacy request mixing both reads «mixed»). */
export function withdrawalWallet(w: { wallet?: string | null; balance_type?: string }, kinds: string[]): Wallet | 'capital' | 'mixed' {
  if (w.wallet === 'work' || w.wallet === 'investor') return w.wallet;
  if (w.balance_type === 'capital') return 'capital';
  const set = new Set(kinds.map(walletOfKind));
  if (set.size === 1) return [...set][0];
  if (!set.size) return w.balance_type === 'all' ? 'mixed' : 'work';
  return 'mixed';
}

export const today = () => baghdadDay();
