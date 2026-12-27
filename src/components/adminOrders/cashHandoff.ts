import type { AdminOrderRow } from '../../lib/api';

type OrderCash = Pick<AdminOrderRow,
  'id' | 'status' | 'seller_type' | 'delivery_method' | 'payment_method_id' | 'due_on_delivery_iqd' |
  'delivered_at' | 'gini' | 'bnpl_due_iqd' | 'financial'
>;

function doorCash(o: OrderCash): boolean {
  return o.seller_type === 'levonis' && Number.isSafeInteger(o.due_on_delivery_iqd) && o.due_on_delivery_iqd > 0 &&
    !o.bnpl_due_iqd && !o.financial?.bnpl_due_iqd;
}

/** The board knows the original amount printed on the receipt, not the courier ledger.
 * A Gini order can still have cash on its receipt for the shipping fee alone. */
export function courierReceipt(o: OrderCash): boolean {
  return o.status === 'delivered' && o.delivery_method?.id === 'standard' && doorCash(o) &&
    !o.financial?.settlement?.fully_settled && o.financial?.payment_state !== 'paid';
}

/** Previously recorded cash can reduce the balance. The server decides the exact amount. */
export function pickupReceiptMessage(o: OrderCash, loc: (ar: string, en: string, ckb: string) => string) {
  if (o.delivery_method?.id !== 'pickup' || o.payment_method_id !== 'cash' || !doorCash(o) ||
    o.status === 'delivered' || o.delivered_at || o.gini || o.financial?.gini_paid_iqd) return undefined;
  return loc(
    `هل استلمت كامل المبلغ المتبقي للطلب ${o.id} في المخزن؟ تأكيد التسليم يسجّل تحصيل المتبقي تلقائيًا.`,
    `Have you received the full balance for ${o.id} at the warehouse? Confirming pickup automatically records the remaining payment.`,
    `لە کۆگا تەواوی پارەی ماوەی داواکاری ${o.id} ـت وەرگرت؟ بە پشتڕاستکردنەوەی تەسلیمکردن، وەرگرتنی پارەی ماوە خۆکارانە تۆمار دەکرێت.`
  );
}

export function confirmPickup(stage: string, message?: string): boolean {
  return stage !== 'delivered' || !message || window.confirm(message);
}
