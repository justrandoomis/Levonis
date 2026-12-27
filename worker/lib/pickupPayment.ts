/**
 * A cash pickup is paid at the counter. Only the two desk buttons for the first physical
 * handover call this helper, never placement, a delivery retry, a courier update or a sweep.
 * Both ledgers must agree after the handover. They may have been recorded separately before it.
 */
import type { Context } from 'hono';
import type { AppContext } from './types';
import { auditStatements } from './audit';
import { courierDueSql, planCollection } from './courierCollections';
import { conflict, forbidden } from './http';
import { revealStampStatement } from './mysteryReveal';
import { baghdadDay, fence } from './operations';
import { buildSettlementStatements } from './pointsOps';

const outstanding = `o.total_iqd-(SELECT COALESCE(SUM(s.amount_iqd),0) FROM order_payment_settlements s WHERE s.order_id=o.id)`;
const advance = `(SELECT COALESCE(SUM(s.amount_iqd),0) FROM order_payment_settlements s WHERE s.order_id=o.id AND s.kind='prepaid_at_purchase')`;

export async function pickupPaymentStatements(
  c: Context<AppContext>, order: Record<string, unknown>, markId: string, at: string,
): Promise<D1PreparedStatement[]> {
  const due = Number(order.due_on_delivery_iqd);
  if (order.delivery_method_id !== 'pickup' || order.seller_type !== 'levonis' || order.payment_method_id !== 'cash'
    || order.gini_paid_iqd || order.bnpl_due_iqd || order.delivered_at || order.status === 'delivered'
    || order.status === 'cancelled' || !(due > 0)) return [];

  const db = c.env.DB, actor = c.get('user')!.id, orderId = String(order.id);
  const total = Number(order.total_iqd), wallet = Number(order.wallet_applied_iqd);
  const sums = await db.prepare(`SELECT ${courierDueSql()} AS cash, ${outstanding} AS payment, ${advance} AS prepaid
    FROM orders o WHERE o.id=?`).bind(orderId).first<{ cash: number; payment: number; prepaid: number }>();
  if (!sums || sums.prepaid !== wallet || total !== due + wallet
    || ![sums.cash, sums.payment].every(n => Number.isSafeInteger(n) && n >= 0 && n <= due)) {
    throw conflict('راجع دفعة الطلب والمبلغ المتبقي قبل تسليمه من المخزن.', 'PICKUP_PAYMENT_MISMATCH');
  }
  if (!sums.cash && !sums.payment) return [];
  // An automatic system posting tied to an authorized desk handover. No amount, payer,
  // date or fee can be chosen by the caller. Manual collections retain their own gates.
  if (order.user_id === actor) throw forbidden('يجب أن يؤكد تسلّم المبلغ مسؤول مالي آخر.');

  // The delivery mark directly follows the conditional flip. Losing either that race or
  // a concurrent payment must roll back the entire batch, including the handover.
  const statements = fence(db, `EXISTS(SELECT 1 FROM order_delivery_marks m JOIN orders o ON o.id=m.order_id
    WHERE m.id=? AND o.id=? AND m.actor_id=? AND o.status='delivered' AND o.seller_type='levonis'
      AND o.delivery_method_id='pickup' AND o.payment_method_id='cash' AND o.gini_paid_iqd=0 AND o.bnpl_due_iqd=0
      AND o.user_id<>m.actor_id AND o.total_iqd=? AND o.due_on_delivery_iqd=? AND o.wallet_applied_iqd=?
      AND ${courierDueSql()}=? AND ${outstanding}=? AND ${advance}=?)`,
    [markId, orderId, actor, total, due, wallet, sums.cash, sums.payment, wallet]);
  const reference = `pickup:${markId}`;
  if (sums.cash) {
    // This posts the cash against customer advances. The ordinary delivery sale consumes
    // the advance in orderFinance and reconciles wages and investor accruals, including D39.
    const plan = await planCollection(db, {
      id: reference, orderId, payer: 'customer', amount: sums.cash, fee: 0,
      day: baghdadDay(new Date(at)), reference, categoryId: '', actor,
    });
    if (plan.already) throw conflict('تحصيل مسجّل مسبقاً لهذا التسليم.', 'PICKUP_PAYMENT_CHANGED');
    statements.push(...plan.statements);
  }
  if (sums.payment) {
    statements.push(...buildSettlementStatements(c.env, orderId, {
      kind: 'cod_collection', amountIqd: sums.payment, eventKey: reference, reference,
      recordedBy: 'system', actorId: actor, settledAt: at,
    }));
    const stamp = revealStampStatement(db, orderId, ['paid'], at);
    if (stamp) statements.push(stamp);
    statements.push(...(await auditStatements(db, actor, 'order.settlement', orderId, {
      kind: 'cod_collection', amount_iqd: sums.payment, event_key: reference, reference,
      duplicate: false, collected_iqd: total, fully_settled: true,
    })).statements);
  }
  return statements;
}
