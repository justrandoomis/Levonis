/**
 * WHO MAY CREATE, RELEASE OR UNDO THEIR OWN EARNINGS (owner decision D39, 2026-12-13; DECISIONS row 396;
 * migration 0266).
 *
 * The owner's rules, as this file applies them:
 *
 *   1. Anyone on the desk may still mark «تم التوصيل». When the wage, the investor profit or the capital on the order
 *      goes to the person who marked it, the order is delivered all the same, but that person's own accruals on it
 *      are held — `self_marked` — until the owner confirms. The same two-person rule a refund to the approver's own
 *      account uses (worker/lib/moneyAuthority.ts, `beneficiaryUserId`). Nothing about the amounts changes: the rows
 *      are written as always; they only are not withdrawable until the confirmation, and the confirmation releases
 *      exactly those rows (a prepaid order included: the hold does not wait on a collection, it waits on the owner).
 *   2. Moving a delivered order back, or a cancel that returns wallet money or points, needs the financial scope; a
 *      cancel of an order that was delivered once needs the owner (`orderMoveAuthority`).
 *   3. The click stays the delivery time (orders.delivered_at is stamped by the flip as before; the confirmation never
 *      re-stamps it), and who clicked is recorded here and shown in the finance activity.
 *
 * Every reader tolerates a database without 0266: no table, no mark, no hold — exactly the old rule.
 */
import type { Context } from 'hono';
import type { AppContext, Env, SessionUser } from './types';
import { isProvenOwner } from './adminScope';
import { newId } from './crypto';
import { conflict, notFound } from './http';
import { auditStatements } from './audit';
import { assertMoneyAuthority, moneyAuthority, type MoneyGrant } from './moneyAuthority';

const known = new WeakMap<object, true>();
/** Is migration 0266 there? Remembered once true. */
export async function deliveryMarksInstalled(db: D1Database): Promise<boolean> {
  if (known.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_delivery_marks'").first();
  if (row) known.set(db, true);
  return !!row;
}

/**
 * THE HOLD, as SQL: the order's LATEST mark (a walk-back and a new delivery write a new one) is an unconfirmed
 * self-benefit mark by `userSql`. Only that person's own rows are held; nobody else's money on the order waits.
 * Only call it when `deliveryMarksInstalled` said yes.
 */
export const selfMarkHeldSql = (orderSql: string, userSql: string) => `EXISTS(SELECT 1 FROM order_delivery_marks dm
  WHERE dm.order_id=${orderSql} AND dm.actor_id=${userSql} AND dm.self_benefit=1 AND dm.confirmed_at IS NULL
    AND dm.rowid=(SELECT MAX(dl.rowid) FROM order_delivery_marks dl WHERE dl.order_id=dm.order_id))`;

/**
 * Does the order pay the clicker? An employee with a wage profile (a wage on this order may be written after the
 * click, by the delivery's own finance step), a wage row already on the order, or a lot the order's units came from
 * that the clicker funds. ?2 is the order, ?3 the clicker.
 */
const SELF_BENEFIT_SQL = `(EXISTS(SELECT 1 FROM finance_staff bs WHERE bs.user_id=?3 AND bs.archived_at IS NULL)
  OR EXISTS(SELECT 1 FROM finance_order_costs bc JOIN finance_staff bf ON bf.id=bc.staff_id WHERE bc.order_id=?2 AND bf.user_id=?3 AND bc.state<>'reversed')
  OR EXISTS(SELECT 1 FROM order_item_inventory_allocations ba JOIN inventory_lots bl ON bl.id=ba.lot_id
    JOIN investment_contracts bk ON bk.incoming_id=bl.incoming_id WHERE ba.order_id=?2 AND bk.user_id=?3))`;

/**
 * The mark, as one statement for the batch that flips the order into «تم التوصيل». It must come RIGHT AFTER the flip:
 * `changes()=1` makes a flip that lost its race write no mark. The owner's own mark is never a self-benefit one (the
 * owner is the one who confirms; the proven owner — `isProvenOwner`). Returns [] on a database without 0266.
 */
export async function deliveryMarkStatements(env: Env, input: { orderId: string; actor: Pick<SessionUser, 'id' | 'email' | 'role' | 'email_verified_at'>; at: string; id?: string }): Promise<{ id: string; statements: D1PreparedStatement[] }> {
  const id = input.id ?? newId('dmk');
  if (!(await deliveryMarksInstalled(env.DB))) return { id, statements: [] };
  // The proven owner only (admin row, verified address): the address alone is not the owner (critique A10).
  const owner = isProvenOwner(env, input.actor) ? 1 : 0;
  return {
    id,
    statements: [env.DB.prepare(`INSERT INTO order_delivery_marks(id,order_id,actor_id,marked_at,self_benefit)
      SELECT ?1,?2,?3,?4,CASE WHEN ?5=1 THEN 0 ELSE ${SELF_BENEFIT_SQL} END
      WHERE changes()=1 AND EXISTS(SELECT 1 FROM orders WHERE id=?2 AND status='delivered')`)
      .bind(id, input.orderId, input.actor.id, input.at, owner)],
  };
}

/** The mark a door just wrote (null when the flip lost its race or the table is not there). */
export async function readDeliveryMark(db: D1Database, id: string): Promise<{ id: string; order_id: string; actor_id: string; marked_at: string; self_benefit: number; confirmed_by: string | null; confirmed_at: string | null } | null> {
  if (!(await deliveryMarksInstalled(db))) return null;
  return db.prepare('SELECT id,order_id,actor_id,marked_at,self_benefit,confirmed_by,confirmed_at FROM order_delivery_marks WHERE id=?').bind(id).first();
}

// ───────────────────────────────────────── rule 2: walk-backs and cancels

export type OrderMoveKind = 'walk_back' | 'cancel_refund' | 'cancel_delivered';
export interface OrderMoveAuthority { kind: OrderMoveKind; grant: MoneyGrant }

/** Does this cancel give the customer wallet money or points back (orderCancelOps `cancelledOrderRefundStatements`)? */
export const cancelReturnsMoney = (order: Record<string, unknown>) =>
  (Number(order.wallet_applied_usd_cents) || 0) > 0 || (Number(order.points_discount_iqd) || 0) > 0 || (Number(order.wallet_applied_iqd) || 0) > 0;

/**
 * Rule 2, asked by both admin doors before anything is written. `toLegacy` is the status the move lands on. Returns
 * null when the move needs no authority beyond the desk's (a forward move, a cancel of an unpaid order never delivered).
 * A community-store order's cancel has its own rule (`storeCancelMovesMoney`); only its walk-back is asked here.
 */
export function orderMoveAuthority(c: Context<AppContext>, order: Record<string, unknown>, toLegacy: string): OrderMoveAuthority | null {
  // This handover already collected cash and activated the devices. Reopening
  // the shipping flow would replay customer-only grants without a buyer.
  if (order.origin === 'pos') throw conflict('تم تسليم البيع الحضوري وتحصيل قيمته.', 'POS_ALREADY_DELIVERED');
  const from = String(order.status ?? '');
  if (from === 'delivered' && toLegacy !== 'delivered') return { kind: 'walk_back', grant: assertMoneyAuthority(c, { act: 'order_walk_back_delivered' }) };
  if (toLegacy !== 'cancelled' || from === 'cancelled' || String(order.seller_type ?? '') === 'merchant') return null;
  if (String(order.delivered_at ?? '') !== '') return { kind: 'cancel_delivered', grant: assertMoneyAuthority(c, { act: 'order_cancel_delivered' }) };
  if (cancelReturnsMoney(order)) return { kind: 'cancel_refund', grant: assertMoneyAuthority(c, { act: 'order_cancel_refund' }) };
  return null;
}

/** The finance activity row for a walk-back or a money-moving cancel (rule 7), after the move committed. */
export async function auditOrderMove(db: D1Database, actorId: string, order: Record<string, unknown>, to: string, move: OrderMoveAuthority) {
  const action = move.kind === 'walk_back' ? 'finance.order_walked_back' : move.kind === 'cancel_delivered' ? 'finance.order_cancel_after_delivery' : 'finance.order_cancel_refund';
  const { statements } = await auditStatements(db, actorId, action, String(order.id), {
    order_id: String(order.id), from: String(order.status ?? ''), to,
    after_delivery: String(order.delivered_at ?? '') !== '',
    wallet_usd_cents: Number(order.wallet_applied_usd_cents) || 0, points_iqd: Number(order.points_discount_iqd) || 0,
    authority: move.grant.audit,
  });
  await db.batch(statements);
}

/** The finance activity row for a delivery marked by a person (rule 7). */
export async function auditDeliveryMark(db: D1Database, actorId: string, orderId: string, markId: string, door: 'status' | 'stage' | 'pos') {
  const mark = await readDeliveryMark(db, markId);
  const { statements } = await auditStatements(db, actorId, 'finance.order_delivered', orderId, {
    order_id: orderId, door, ...(mark ? { mark_id: mark.id, marked_at: mark.marked_at, self_benefit: mark.self_benefit === 1 } : {}),
  });
  await db.batch(statements);
  return mark;
}

// ───────────────────────────────────────── the owner's confirmation

const effectiveCostSql = `(c.amount_iqd+COALESCE((SELECT SUM(ca.delta_iqd) FROM finance_cost_adjustments ca WHERE ca.cost_id=c.id),0))`;
export interface PendingDeliveryMark {
  id: string; order_id: string; actor_id: string; actor_name: string | null; marked_at: string;
  wage_iqd: number; investor_profit_iqd: number; capital_iqd: number;
}
/**
 * What waits for the owner: every delivered order whose latest mark pays its clicker and is not confirmed, with what
 * is held on it for that person (their wages, the investor profit and the capital of the lots they fund). A mark that
 * holds nothing (the employee earns nothing on this order) is left out; it appears as soon as a wage is written on it.
 */
export async function pendingDeliveryMarks(db: D1Database, limit = 200): Promise<PendingDeliveryMark[]> {
  if (!(await deliveryMarksInstalled(db))) return [];
  const rows = (await db.prepare(`SELECT m.id,m.order_id,m.actor_id,u.name AS actor_name,m.marked_at,
      COALESCE((SELECT SUM(${effectiveCostSql}) FROM finance_order_costs c JOIN finance_staff s ON s.id=c.staff_id
        WHERE c.order_id=m.order_id AND s.user_id=m.actor_id AND c.state<>'reversed'),0) AS wage_iqd,
      COALESCE((SELECT SUM(r.profit_iqd) FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id
        JOIN investment_contracts k ON k.id=r.contract_id WHERE a.order_id=m.order_id AND k.user_id=m.actor_id),0) AS investor_profit_iqd,
      COALESCE((SELECT SUM(r.capital_iqd) FROM investor_allocation_results r JOIN order_item_inventory_allocations a ON a.id=r.allocation_id
        JOIN investment_contracts k ON k.id=r.contract_id WHERE a.order_id=m.order_id AND k.user_id=m.actor_id),0) AS capital_iqd
    FROM order_delivery_marks m JOIN orders o ON o.id=m.order_id LEFT JOIN users u ON u.id=m.actor_id
    WHERE m.self_benefit=1 AND m.confirmed_at IS NULL AND o.status='delivered'
      AND m.rowid=(SELECT MAX(d.rowid) FROM order_delivery_marks d WHERE d.order_id=m.order_id)
    ORDER BY m.marked_at,m.id LIMIT ?`).bind(limit).all<PendingDeliveryMark>()).results ?? [];
  return rows.map((r) => ({ ...r, wage_iqd: Number(r.wage_iqd), investor_profit_iqd: Number(r.investor_profit_iqd), capital_iqd: Number(r.capital_iqd) }))
    .filter((r) => r.wage_iqd > 0 || r.investor_profit_iqd > 0 || r.capital_iqd > 0);
}

/**
 * The owner confirms one self-benefit mark: its held rows become what they would have been without the hold — the
 * same amounts, released now. Owner only (403 OWNER_REQUIRED to everyone else, before anything is read). Replay-safe.
 */
export async function confirmDeliveryMark(env: Env, user: SessionUser, id: string): Promise<{ already: boolean; order_id: string }> {
  const grant = moneyAuthority(env, user, { act: 'delivery_mark_confirm' });
  const db = env.DB;
  if (!(await deliveryMarksInstalled(db))) throw notFound('Delivery mark not found');
  const mark = await readDeliveryMark(db, id);
  if (!mark) throw notFound('Delivery mark not found');
  if (mark.confirmed_at) return { already: true, order_id: mark.order_id };
  if (mark.self_benefit !== 1) throw conflict('هذا التسليم لا ينتظر تأكيدًا', 'DELIVERY_MARK_NOT_HELD');
  const held = (await pendingDeliveryMarks(db, 1000)).find((m) => m.id === id);
  const at = new Date().toISOString();
  const { statements } = await auditStatements(db, user.id, 'finance.delivery_confirmed', mark.order_id, {
    order_id: mark.order_id, mark_id: id, marked_by: mark.actor_id, marked_at: mark.marked_at,
    ...(held ? { amount_iqd: held.wage_iqd + held.investor_profit_iqd, wage_iqd: held.wage_iqd, investor_profit_iqd: held.investor_profit_iqd, capital_iqd: held.capital_iqd } : {}),
    authority: grant.audit,
  });
  const res = await db.batch([
    db.prepare('UPDATE order_delivery_marks SET confirmed_by=?,confirmed_at=? WHERE id=? AND confirmed_at IS NULL').bind(user.id, at, id),
    ...statements,
  ]);
  if (!(res[0]?.meta.changes ?? 0)) return { already: true, order_id: mark.order_id };
  return { already: false, order_id: mark.order_id };
}
