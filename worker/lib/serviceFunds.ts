/**
 * «صناديق الخدمات» — SERVICE FUNDS, STAGE 1: the allocation engine (owner spec V1.0, 2026-12-01; DECISIONS row 372;
 * migration 0246; design docs/architecture/service-funds.md).
 *
 * A printer line sold with services (order_items.services_snapshot, 0234) carries, inside its price, what the customer
 * paid for each service. That part is EARMARKED to the service's fund — the journal already recognised it once as goods
 * revenue (4000) at delivery, so a fund is a sub-ledger, never new revenue:
 *
 *   EXPECTED   order_service_allocations — written once per line × service when the order is placed (the minute tick
 *              writes it within a minute of checkout, and the backfill for every order since FUNDS_FROM_DAY). It is the
 *              services' share of what the customer pays for the line (R1's proportional rule, printerPart.ts), split
 *              between the services in proportion to their frozen fees. A free / promotional service gets 0; nothing is
 *              ever above what the line charged for the service. The rule version in force on the order's day is frozen
 *              on the row: a later rule or price change never moves it.
 *   COLLECTED  service_fund_transactions — money only when the order is DELIVERED and its collections cover what is
 *              owed (the COD part by courier / customer collections, the Gini part by the bank's). Then each
 *              allocation's collected balance is the services' share of what the line RETAINS (after coupons, points,
 *              price changes and refunds — splitServicedLine). A refund lowers it (`refund`); a cancel, or a collection
 *              undone, takes it back to 0 (`reversal`). Every movement is a delta appended under a unique event key,
 *              fenced on the balance it was computed from: a re-run, a duplicate webhook or two ticks at once write
 *              nothing twice.
 *
 * Called by reconcileFinanceOrder (collection, refund, cancel, delivery) and drained by the minute tick, which also
 * catches what no hook reports (a courier transfer, a return) through a per-order fingerprint. Every read tolerates a
 * database without 0246.
 */
import { allocateExact, baghdadDay } from './operations';
import { newId } from './crypto';
import { getOrderProfitBase, type OrderProfitBase } from './orderProfit';
import { PRINTER_PART_FROM_DAY, servicesShareOf, servicesSnapshotOf } from './printerPart';
import type { Env } from './types';
import { syncOrderCommissions } from './serviceCommissions';

type Row = Record<string, unknown>;
const num = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.trunc(x) : 0;
};

/** The owner's ruling: every serviced order placed from this Baghdad day on is allocated (and backfilled). */
export const FUNDS_FROM_DAY = PRINTER_PART_FROM_DAY;
export const FUND_SERVICE_KEYS = ['warranty', 'care', 'packaging', 'inspection', 'academy'] as const;
export type FundServiceKey = (typeof FUND_SERVICE_KEYS)[number];
export const FUND_TXN_KINDS = ['allocation', 'collection', 'refund', 'reversal', 'expense', 'release', 'transfer', 'adjustment'] as const;
export type FundTxnKind = (typeof FUND_TXN_KINDS)[number];
/** The kinds that carry an order's revenue (always with an allocation). */
export const REVENUE_KINDS = ['collection', 'refund', 'reversal'] as const;
/** Bumped when the sync's arithmetic changes, so every serviced order is looked at once more. sf2 (stage 2, 0248): each
 *  order's commissions — the backfill of completed tasks since 2026-11-22 — on the minute tick's next pass. */
export const SYNC_VERSION = 'sf2';
/** Orders the minute tick looks at: each one is a profit read and one batch. */
export const SERVICE_FUND_ORDERS_PER_TICK = 5;

/** An option that is a purchase even at fee 0 (a PRO-free or promotional service): it gets an allocation of 0. */
const PAID_CHOICES = new Set(['w12', 'w24', 'c12', 'extra', 'full', 'live_whatsapp', 'live_in_person']);

/** Per database binding: one isolate can hold several (tests do), and an older one must never be taken for the newer. */
let installedOn = new WeakSet<object>();
/** 0246 present? Cached once true for that binding (a migration is never rolled back); asked again while false. */
export async function serviceFundsInstalled(db: D1Database): Promise<boolean> {
  if (installedOn.has(db)) return true;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('service_funds','order_service_allocations','service_fund_transactions','service_fund_rule_versions','service_definitions','service_fund_order_state')").first<{ n: number }>();
  const yes = num(row?.n) === 6;
  if (yes) installedOn.add(db);
  return yes;
}
/** Tests only: forget the cached answers. */
export function resetServiceFundsInstalledCache() { installedOn = new WeakSet<object>(); }

/** The Baghdad day of a stored instant (ISO or SQLite UTC text); null when absent or unreadable. */
export function baghdadDayOfStamp(stamp: unknown): string | null {
  if (!stamp) return null;
  const value = String(stamp);
  const at = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(at.getTime()) ? null : new Date(at.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}
/** The instant (ISO) a Baghdad day starts. */
export const baghdadDayStartIso = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 3 * 3600_000).toISOString();

export interface RuleVersion { id: string; fund_id: string; version: number; effective_from: string }
export interface Definitions { fundOf: Partial<Record<FundServiceKey, string>>; rules: RuleVersion[] }

/** The version of a fund's rule in force at `instant`: the latest effective at or before it, else the first. */
export function ruleInForce(rules: RuleVersion[], fundId: string, instant: string): RuleVersion | null {
  const mine = rules.filter((r) => r.fund_id === fundId).sort((a, b) => a.version - b.version);
  if (!mine.length) return null;
  let pick = mine[0];
  for (const r of mine) if (r.effective_from <= instant) pick = r;
  return pick;
}

export interface PlannedAllocation {
  order_item_id: string; service_key: FundServiceKey; choice: string; fund_id: string; rule_version_id: string;
  package: string | null; qty: number; unit_fee_iqd: number; gross_iqd: number; allocated_iqd: number;
}
type AllocLine = { id?: unknown; order_item_id?: unknown; qty?: unknown; line_total_iqd?: unknown; original_net_goods_iqd?: unknown; net_goods_iqd?: unknown; services_snapshot?: unknown };

/** The services of a frozen snapshot that a fund tracks: a known key with a fee, or a paid option at fee 0. */
function fundLines(raw: unknown) {
  const snap = servicesSnapshotOf(raw);
  if (!snap) return null;
  const lines = snap.lines.filter((l) => (FUND_SERVICE_KEYS as readonly string[]).includes(l.service) && (l.fee_iqd > 0 || PAID_CHOICES.has(l.choice)));
  return { snap, lines: lines as Array<{ service: FundServiceKey; choice: string; fee_iqd: number }> };
}

/** Split `amount` between a line's fund services in proportion to their fees; all 0 when nothing is charged. */
function splitByFee(amount: number, fees: number[]): number[] {
  if (!fees.length) return [];
  if (amount <= 0 || !fees.some((f) => f > 0)) return fees.map(() => 0);
  return allocateExact(amount, fees);
}

/**
 * PURE: the allocations of an order's serviced lines. The base is what the customer pays for the line before any later
 * price change (`original_net_goods_iqd`: after coupons, the member's discount and points), so the row is the same
 * whenever it is written. services = min(gross, floor(base × gross / line_total)); each service its fee's share of it,
 * never above qty × its own fee.
 */
export function planAllocations(order: Row, lines: AllocLine[], defs: Definitions): PlannedAllocation[] {
  const placed = String(order.created_at ?? order.delivered_at ?? new Date().toISOString());
  const out: PlannedAllocation[] = [];
  for (const line of lines) {
    const f = fundLines(line.services_snapshot);
    if (!f || !f.lines.length) continue;
    const qty = Math.max(0, num(line.qty));
    if (!qty) continue;
    const gross = qty * f.snap.fee;
    const base = line.original_net_goods_iqd === undefined || line.original_net_goods_iqd === null ? num(line.net_goods_iqd) : num(line.original_net_goods_iqd);
    const servicesPaid = servicesShareOf(base, gross, num(line.line_total_iqd));
    const shares = splitByFee(servicesPaid, f.lines.map((l) => l.fee_iqd));
    f.lines.forEach((l, i) => {
      const fundId = defs.fundOf[l.service];
      const rule = fundId ? ruleInForce(defs.rules, fundId, placed) : null;
      if (!fundId || !rule) return;
      const grossOf = qty * l.fee_iqd;
      out.push({ order_item_id: String(line.order_item_id ?? line.id), service_key: l.service, choice: l.choice || 'none', fund_id: fundId, rule_version_id: rule.id,
        package: f.snap.package, qty, unit_fee_iqd: l.fee_iqd, gross_iqd: grossOf, allocated_iqd: Math.min(grossOf, shares[i] ?? 0) });
    });
  }
  return out;
}

/**
 * PURE: what each allocation of a line holds COLLECTED when the order is paid — the services' share of what the line
 * retains (net goods − refunds; R1's `services_retained`), split by fee, never above the allocation's gross. Keyed
 * `<order_item_id>|<service_key>`.
 */
export function collectedTargets(lines: Array<AllocLine & { retained_revenue_iqd?: unknown; refund_iqd?: unknown }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of lines) {
    const f = fundLines(line.services_snapshot);
    if (!f || !f.lines.length) continue;
    const qty = Math.max(0, num(line.qty));
    const gross = qty * f.snap.fee;
    const kept = line.retained_revenue_iqd === undefined || line.retained_revenue_iqd === null ? num(line.net_goods_iqd) - num(line.refund_iqd) : num(line.retained_revenue_iqd);
    const shares = splitByFee(servicesShareOf(kept, gross, num(line.line_total_iqd)), f.lines.map((l) => l.fee_iqd));
    f.lines.forEach((l, i) => out.set(`${String(line.order_item_id ?? line.id)}|${l.service}`, Math.min(qty * l.fee_iqd, shares[i] ?? 0)));
  }
  return out;
}

export interface PaidState { paid: boolean; cod_collected_iqd: number; bank_collected_iqd: number; gini_refunds_iqd: number; last_collection_day: string | null; last_refund_day: string | null }
/** PURE: an order is paid when delivered and not cancelled, its COD part collected and its Gini part remitted by the bank. */
export function isPaid(order: Row, c: Omit<PaidState, 'paid'>): boolean {
  if (String(order.status) !== 'delivered') return false;
  const due = Math.max(0, num(order.due_on_delivery_iqd));
  const gini = Math.max(0, num(order.gini_paid_iqd) - c.gini_refunds_iqd);
  return c.cod_collected_iqd >= due && c.bank_collected_iqd >= gini;
}
export async function paidState(db: D1Database, order: Row): Promise<PaidState> {
  const r = await db.prepare(`SELECT
      (SELECT COALESCE(SUM(amount_iqd),0) FROM finance_collections WHERE order_id=?1 AND payer<>'bank') cod,
      (SELECT COALESCE(SUM(amount_iqd),0) FROM finance_collections WHERE order_id=?1 AND payer='bank') bank,
      (SELECT MAX(collection_day) FROM finance_collections WHERE order_id=?1) last_day,
      (SELECT COALESCE(SUM(refund_iqd),0) FROM finance_refund_facts WHERE order_id=?1 AND channel='gini') gini_refunds,
      (SELECT MAX(refunded_day) FROM finance_refund_facts WHERE order_id=?1) refund_day`).bind(String(order.id)).first<Row>();
  const c = { cod_collected_iqd: num(r?.cod), bank_collected_iqd: num(r?.bank), gini_refunds_iqd: num(r?.gini_refunds),
    last_collection_day: r?.last_day ? String(r.last_day) : null, last_refund_day: r?.refund_day ? String(r.refund_day) : null };
  return { ...c, paid: isPaid(order, c) };
}

/**
 * What the sync last saw of an order: anything that can move its fund money (status, delivery, the stored payment
 * split, collections, refunds, owner corrections, returns) changes it — and nothing the sync itself writes (its own
 * allocations and movements land in the batch that stores the fingerprint). `o` is the orders alias.
 */
export const fundFingerprintSql = (o = 'o') => `json_array('${SYNC_VERSION}',${o}.status,${o}.delivered_at,${o}.updated_at,${o}.due_on_delivery_iqd,${o}.gini_paid_iqd,${o}.price_adjustment_iqd,
  (SELECT COUNT(*)||':'||COALESCE(SUM(amount_iqd),0) FROM finance_collections fc WHERE fc.order_id=${o}.id),
  (SELECT COUNT(*)||':'||COALESCE(SUM(refund_iqd),0) FROM finance_refund_facts fr WHERE fr.order_id=${o}.id),
  (SELECT COUNT(*) FROM return_cases rc WHERE rc.order_id=${o}.id AND rc.state='resolved'),
  (SELECT COUNT(*) FROM finance_order_adjustments fa WHERE fa.order_id=${o}.id))`;

async function loadDefinitions(db: D1Database): Promise<Definitions> {
  const [defs, rules] = await Promise.all([
    db.prepare('SELECT d.service_key,d.fund_id FROM service_definitions d JOIN service_funds f ON f.id=d.fund_id').all<{ service_key: FundServiceKey; fund_id: string }>(),
    db.prepare('SELECT id,fund_id,version,effective_from FROM service_fund_rule_versions').all<RuleVersion>(),
  ]);
  const fundOf: Definitions['fundOf'] = {};
  for (const d of defs.results ?? []) fundOf[d.service_key] = d.fund_id;
  return { fundOf, rules: (rules.results ?? []).map((r) => ({ ...r, version: num(r.version) })) };
}

export interface FundSyncResult { order_id: string; allocations: number; movements: number; paid: boolean; skipped?: 'not_installed' | 'no_order' | 'no_services' | 'before_funds' }

/**
 * Bring one order's fund rows up to date: its missing allocations, then each allocation's collected balance to its
 * target. Idempotent (a second run with nothing changed writes nothing but, when it read the order itself, its
 * fingerprint). `basis`: the profit read the caller already holds (reconcileFinanceOrder) — then the fingerprint is not
 * stored, so the minute tick still looks at the order once with a read of its own.
 */
export async function syncOrderServiceFunds(db: D1Database, orderId: string, opts: { basis?: OrderProfitBase; day?: string; actor?: string } = {}): Promise<FundSyncResult> {
  const result: FundSyncResult = { order_id: orderId, allocations: 0, movements: 0, paid: false };
  // The caller's read already says whether the order sold any service: an order without one costs no D1 query here.
  if (opts.basis && !opts.basis.lines.some((l) => typeof l.services_snapshot === 'string' && l.services_snapshot)) return { ...result, skipped: 'no_services' };
  if (!(await serviceFundsInstalled(db))) return { ...result, skipped: 'not_installed' };
  const ownRead = !opts.basis;
  // The fingerprint is read BEFORE the order, so a change landing in between is seen by the next tick.
  const fp = ownRead ? (await db.prepare(`SELECT ${fundFingerprintSql('o')} fp FROM orders o WHERE o.id=?`).bind(orderId).first<{ fp: string }>())?.fp ?? null : null;
  const remember = (statements: D1PreparedStatement[]) => {
    // A run on the caller's read (it may be older than a change that landed since) forgets the fingerprint, so the
    // minute tick always checks the order once more with a read of its own.
    if (!ownRead) statements.push(db.prepare('DELETE FROM service_fund_order_state WHERE order_id=?').bind(orderId));
    else if (fp !== null) statements.push(db.prepare(`INSERT INTO service_fund_order_state(order_id,fingerprint,synced_at) VALUES (?,?,?)
      ON CONFLICT(order_id) DO UPDATE SET fingerprint=excluded.fingerprint,synced_at=excluded.synced_at`).bind(orderId, fp, new Date().toISOString()));
    return statements;
  };
  if (ownRead && fp === null) return { ...result, skipped: 'no_order' };
  const base = opts.basis ?? await getOrderProfitBase(db, orderId);
  const order = base?.order;
  if (!order || !order.id) return { ...result, skipped: 'no_order' };
  const serviced = base.lines.filter((l) => typeof l.services_snapshot === 'string' && l.services_snapshot);
  const placedDay = baghdadDayOfStamp(order.created_at) ?? baghdadDayOfStamp(order.delivered_at);
  const skip = !serviced.length ? 'no_services' as const : placedDay !== null && placedDay < FUNDS_FROM_DAY ? 'before_funds' as const : null;
  if (skip) {
    const s = remember([]);
    if (s.length) await db.batch(s);
    return { ...result, skipped: skip };
  }
  const existing = (await db.prepare(`SELECT a.id,a.order_item_id,a.service_key,a.fund_id,a.gross_iqd,a.allocated_iqd,
      COALESCE((SELECT SUM(t.amount_iqd) FROM service_fund_transactions t WHERE t.allocation_id=a.id AND t.kind IN ('collection','refund','reversal')),0) collected,
      (SELECT COUNT(*) FROM service_fund_transactions t WHERE t.allocation_id=a.id) moves
      FROM order_service_allocations a WHERE a.order_id=?`).bind(orderId).all<Row>()).results ?? [];
  const byKey = new Map(existing.map((a) => [`${a.order_item_id}|${a.service_key}`, { id: String(a.id), fund_id: String(a.fund_id), gross: num(a.gross_iqd), collected: num(a.collected), moves: num(a.moves) }]));
  const statements: D1PreparedStatement[] = [];
  const now = new Date().toISOString();
  const cancelled = String(order.status) === 'cancelled';
  // A cancelled order that never had an allocation gets none (it never earmarked anything).
  if (!cancelled) {
    const planned = planAllocations(order, serviced, await loadDefinitions(db)).filter((p) => !byKey.has(`${p.order_item_id}|${p.service_key}`));
    for (const p of planned) {
      const id = newId('salloc');
      statements.push(db.prepare(`INSERT OR IGNORE INTO order_service_allocations(id,order_id,order_item_id,service_key,choice,fund_id,rule_version_id,package,qty,unit_fee_iqd,gross_iqd,allocated_iqd,method,order_day,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'proportional',?,?)`).bind(id, orderId, p.order_item_id, p.service_key, p.choice, p.fund_id, p.rule_version_id, p.package, p.qty, p.unit_fee_iqd, p.gross_iqd, p.allocated_iqd, placedDay ?? baghdadDay(), now));
      byKey.set(`${p.order_item_id}|${p.service_key}`, { id, fund_id: p.fund_id, gross: p.gross_iqd, collected: 0, moves: 0 });
      result.allocations++;
    }
  }
  const state = await paidState(db, order);
  result.paid = state.paid && !cancelled;
  const targets = result.paid ? collectedTargets(serviced) : new Map<string, number>();
  const today = opts.day ?? baghdadDay();
  const deliveredDay = baghdadDayOfStamp(order.delivered_at);
  const paidDay = [deliveredDay, state.last_collection_day].filter((d): d is string => !!d).sort().pop() ?? today;
  for (const [key, a] of byKey) {
    const target = Math.min(a.gross, Math.max(0, targets.get(key) ?? 0));
    const delta = target - a.collected;
    if (!delta) continue;
    const [itemId, service] = key.split('|');
    const kind: FundTxnKind = delta > 0 ? 'collection' : cancelled || !result.paid ? 'reversal' : 'refund';
    // The first collection is dated the day the order became paid; every later change the day it is seen.
    const day = kind === 'collection' && a.moves === 0 ? paidDay : today;
    const note = kind === 'collection' ? 'order paid' : kind === 'refund' ? 'line refunded' : cancelled ? 'order cancelled' : 'collection undone';
    // Fenced on the balance the delta was computed from; the event key is the allocation's next movement.
    statements.push(db.prepare(`INSERT OR IGNORE INTO service_fund_transactions(id,fund_id,kind,amount_iqd,order_id,order_item_id,allocation_id,service_key,event_key,reversal_of,txn_day,note,actor_id,created_at)
      SELECT ?1,x.fund_id,?3,?4,?5,?6,x.id,?8,?9,
        CASE WHEN ?3='reversal' THEN (SELECT id FROM service_fund_transactions WHERE allocation_id=x.id AND kind='collection' ORDER BY created_at DESC,id DESC LIMIT 1) END,
        ?10,?11,?12,?13
      FROM order_service_allocations x WHERE x.order_item_id=?6 AND x.service_key=?8
        AND COALESCE((SELECT SUM(amount_iqd) FROM service_fund_transactions WHERE allocation_id=x.id AND kind IN ('collection','refund','reversal')),0)=?14`)
      // The allocation is found by (line, service), never by the id this run planned: a run that lost the race to
      // write it still moves the one that exists. The key is the line's service and its next movement.
      .bind(newId('sftx'), a.fund_id, kind, delta, orderId, itemId, a.id, service, `sf:${itemId}:${service}:${a.moves + 1}`, day, note, opts.actor ?? null, now, a.collected));
    result.movements++;
  }
  remember(statements);
  if (statements.length) await db.batch(statements);
  // Stage 2 (0248): the employees' commissions follow the money and the work — on the order's own read only (the minute
  // tick, a direct call): a run on reconcileFinanceOrder's read forgot the fingerprint above, so the tick comes back
  // within a minute and accrues outside the reconcile's projections.
  if (ownRead) {
    try { await syncOrderCommissions(db, orderId, { actor: opts.actor ?? null, day: opts.day }); }
    catch (e) { console.error('service_commission_sync_failed', orderId, e instanceof Error ? e.message : String(e)); }
  }
  return result;
}

/**
 * The minute tick: serviced orders placed since FUNDS_FROM_DAY that were never looked at or changed since (their
 * fingerprint), oldest look first, a few a tick. This is also the BACKFILL: within minutes of the deploy every such
 * order has its allocations and, when paid, its collected money. Never throws.
 */
export async function drainServiceFunds(env: Env, limit = SERVICE_FUND_ORDERS_PER_TICK): Promise<FundSyncResult[]> {
  try {
    const db = env.DB;
    if (!(await serviceFundsInstalled(db))) return [];
    const since = baghdadDayStartIso(FUNDS_FROM_DAY).slice(0, 10);
    const rows = (await db.prepare(`SELECT o.id FROM orders o LEFT JOIN service_fund_order_state s ON s.order_id=o.id
      WHERE o.id IN (SELECT DISTINCT i.order_id FROM order_items i WHERE i.services_snapshot IS NOT NULL AND i.services_snapshot<>'')
        AND o.created_at>=? AND (s.order_id IS NULL OR s.fingerprint<>${fundFingerprintSql('o')})
      ORDER BY COALESCE(s.synced_at,''),o.id LIMIT ?`).bind(since, limit).all<{ id: string }>()).results ?? [];
    const out: FundSyncResult[] = [];
    for (const r of rows) {
      try { out.push(await syncOrderServiceFunds(db, r.id)); }
      catch (e) {
        console.error('service_funds_sync_failed', r.id, e instanceof Error ? e.message : String(e));
        // To the back of the queue, still unmatched: a failing order never holds the tick.
        await db.prepare(`INSERT INTO service_fund_order_state(order_id,fingerprint,synced_at) VALUES (?,'error',?)
          ON CONFLICT(order_id) DO UPDATE SET fingerprint='error',synced_at=excluded.synced_at`).bind(r.id, new Date().toISOString()).run().catch(() => undefined);
      }
    }
    return out;
  } catch (e) {
    console.error('service_funds_tick_failed', e instanceof Error ? e.message : String(e));
    return [];
  }
}
