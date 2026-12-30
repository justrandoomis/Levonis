/**
 * THE WORDS A CARD SAYS — its status, the event a system card records, how a
 * job is handed over. One place, so the same state reads the same way on every
 * card and in the orders panel. The Sorani is Claude's (2026-12-08, row 390),
 * listed for a native reader in the round's report.
 */
import { communityPayment, type CommunityPaymentPlan } from '@levonis/contracts/communityPayment';
import type { ChatCard } from '../../../lib/chatCards';

type Loc = (ar: string, en: string, ckb?: string) => string;

/** Quote totals include delivery. Products need a fresh calculation at checkout. */
export function refundText(total: number, plan: CommunityPaymentPlan, money: (iqd: number) => string, loc: Loc, product = false,
  terms?: { fixedIqd?: number; deliveryIqd?: number }) {
  if (plan === 'direct') {
    return loc('الدفع المباشر خارج ضمان ليفو، بلا عمولة أو استرداد عبر الموقع.', 'Direct payments are outside Levo protection. No fee or refund through Levo.', 'پارەدانی ڕاستەوخۆ لە دەرەوەی گەرەنتی لیڤۆیە. لیڤۆ کۆمسیۆن وەرناگرێت و پارە ناگەڕێنێتەوە.');
  }
  if (!Number.isSafeInteger(total) || total < 1) return '';
  const { netIqd, feeIqd } = communityPayment(total, plan, undefined, terms);
  const net = money(netIqd);
  const fee = money(feeIqd);
  const details = loc(
    `أقصى استرداد للزبون ${net} بعد خصم عمولة ${fee} (1.7٪ من المدفوع داخل ليفو فقط).`,
    `Maximum customer refund is ${net} after a ${fee} fee (1.7% of the amount paid on Levo only).`,
    `زۆرترین بڕی گەڕاندنەوە بۆ کڕیار ${net} دوای کەمکردنەوەی ${fee} کۆمسیۆن (١.٧٪ تەنها لە بڕی دراو لە لیڤۆ).`,
  );
  if (!product) return details;
  return loc('تقدير دون أجور التوصيل. تُحسب المبالغ النهائية في السلة. ', 'Estimate excluding delivery charges. Final amounts are calculated at checkout. ', 'خەمڵاندن پێش کرێی گەیاندن. بڕی کۆتایی لە سەبەتەدا هەژمار دەکرێت. ') + details;
}

/** «بانتظار ردّك» / «بانتظار الزبون»: a status is said from the reader's side. */
export function statusText(type: ChatCard['type'], status: string, loc: Loc, side: 'customer' | 'merchant' | 'other'): string {
  const mine = side === 'customer';
  switch (type) {
    case 'quote':
      return (
        {
          pending: mine ? loc('بانتظار ردّك', 'Waiting for your answer', 'چاوەڕوانی وەڵامی تۆیە') : loc('بانتظار ردّ الزبون', 'Waiting for the customer', 'چاوەڕوانی وەڵامی کڕیارە'),
          accepted: loc('قُبل العرض', 'Quote accepted', 'پێشنیارەکە قبوڵ کرا'),
          declined: loc('مرفوض', 'Declined', 'ڕەت کرایەوە'),
          withdrawn: loc('سُحب', 'Withdrawn', 'کشێنرایەوە'),
          expired: loc('انتهت صلاحيته', 'Expired', 'ماوەکەی بەسەرچوو'),
          superseded: mine ? loc('بانتظار تأكيد المتجر بعد تعديلك', 'Waiting for the store to re-confirm', 'دوای دەستکارییەکەت چاوەڕوانی پشتڕاستکردنەوەی فرۆشگایە') : loc('عدّل الزبون الطلب — أكّد عرضك أو عدّله', 'The customer changed the job — re-confirm or edit', 'کڕیار داواکارییەکەی گۆڕی؛ پێشنیارەکەت پشتڕاست بکەوە یان دەستکاری بکە'),
          changed: loc('حُدِّث هذا العرض — انظر الأحدث', 'This quote was updated — see the latest', 'ئەم پێشنیارە نوێ کرایەوە، دوایینەکە ببینە'),
          closed: loc('الطلب لم يعد يستقبل عروضًا', 'The request no longer takes quotes', 'داواکارییەکە چیتر پێشنیار وەرناگرێت'),
        } as Record<string, string>
      )[status] ?? '';
    case 'print_request':
      return (
        {
          open: mine ? loc('أُرسل للمتجر — بانتظار عرض السعر', 'Sent — waiting for a quote', 'بۆ فرۆشگا نێردرا، چاوەڕوانی پێشنیاری نرخە') : loc('بانتظار عرض سعرك', 'Waiting for your quote', 'چاوەڕوانی پێشنیاری نرخی تۆیە'),
          receiving_offers: mine ? loc('وصلك عرض سعر', 'You have a quote', 'پێشنیاری نرخت پێگەیشت') : loc('أرسلت عرضًا', 'You sent a quote', 'پێشنیارێکت نارد'),
          in_progress: loc('قيد التنفيذ', 'In progress', 'لە جێبەجێکردندایە'),
          completed: loc('مكتمل', 'Completed', 'تەواو بوو'),
          cancelled: loc('أُلغي', 'Cancelled', 'هەڵوەشێنرایەوە'),
          expired: loc('انتهت مدته', 'Expired', 'ماوەکەی بەسەرچوو'),
          disputed: loc('نزاع مفتوح', 'In dispute', 'ناکۆکی کراوەیە'),
          draft: loc('مسودة', 'Draft', 'ڕەشنووس'),
        } as Record<string, string>
      )[status] ?? '';
    case 'custom_product':
      return (
        {
          available: mine ? loc('متاح لك وحدك', 'Available to you only', 'تەنها بۆ تۆ بەردەستە') : loc('بانتظار شراء الزبون', 'Waiting for the customer to buy', 'چاوەڕوانی کڕینی کڕیارە'),
          purchased: loc('تم الشراء', 'Bought', 'کڕدرا'),
          cancelled: loc('ألغاه المتجر', 'Cancelled by the store', 'فرۆشگا هەڵیوەشاندەوە'),
          expired: loc('انتهت صلاحيته', 'Expired', 'ماوەکەی بەسەرچوو'),
          unavailable: loc('غير متاح', 'Not available', 'بەردەست نییە'),
        } as Record<string, string>
      )[status] ?? '';
    case 'order':
      return (
        {
          pending: loc('بانتظار تأكيد المتجر', 'Waiting for the store to confirm', 'چاوەڕوانی پشتڕاستکردنەوەی فرۆشگایە'),
          confirmed: loc('أكّده المتجر', 'Confirmed by the store', 'فرۆشگا پشتڕاستی کردەوە'),
          processing: loc('قيد التجهيز', 'Being prepared', 'ئامادە دەکرێت'),
          shipped: loc('شُحن', 'Shipped', 'نێردرا'),
          delivered: loc('وصل', 'Delivered', 'گەیشت'),
          cancelled: loc('أُلغي الطلب', 'Order cancelled', 'داواکاری هەڵوەشێنرایەوە'),
        } as Record<string, string>
      )[status] ?? '';
    case 'custom_order':
      return (
        {
          accepted: loc('مقبول بالدفع المباشر', 'Accepted for direct payment', 'قبوڵ کرا بە پارەدانی ڕاستەوخۆ'),
          funded: loc('المبلغ في الضمان — لم يبدأ التنفيذ', 'Money held — work not started', 'پارەکە ڕاگیراوە، کار دەستی پێ نەکردووە'),
          in_progress: loc('قيد التنفيذ', 'In progress', 'لە جێبەجێکردندایە'),
          merchant_marked_delivered: mine ? loc('سُلِّم — أكّد الاستلام', 'Delivered — confirm receipt', 'ڕادەست کرا، وەرگرتن پشتڕاست بکەوە') : loc('سُلِّم — بانتظار تأكيد الزبون', 'Delivered — waiting for the customer', 'ڕادەست کرا، چاوەڕوانی پشتڕاستکردنەوەی کڕیارە'),
          customer_confirmed: loc('أكّد الزبون الاستلام', 'Confirmed by the customer', 'کڕیار وەرگرتنی پشتڕاست کردەوە'),
          completed: loc('اكتمل الطلب', 'Order completed', 'داواکاری تەواو بوو'),
          disputed: loc('نزاع — المبلغ مجمّد', 'Disputed — money frozen', 'ناکۆکی هەیە، پارەکە بەستراوە'),
          refunded: loc('رُدّ صافي المبلغ للزبون', 'Net amount refunded to the customer', 'بڕی پوخت بۆ کڕیار گەڕێنرایەوە'),
          cancelled: loc('أُلغي الطلب', 'Order cancelled', 'داواکاری هەڵوەشێنرایەوە'),
        } as Record<string, string>
      )[status] ?? '';
    default:
      return '';
  }
}

/** A system card's sentence: what just happened, in words. Null = say the plain fallback. */
export function eventText(card: ChatCard | null, loc: Loc): string | null {
  if (!card) return null;
  const e = String(card.original.event ?? '');
  if (card.original.paid_iqd === 0 || card.original.payment_plan === 'direct') {
    if (e === 'placed' || e === 'accepted') return loc('تأكد الطلب بالدفع المباشر', 'Order confirmed for direct payment', 'داواکاری بە پارەدانی ڕاستەوخۆ پشتڕاست کرایەوە');
    if (e === 'completed') return loc('اكتمل الطلب', 'Order completed', 'داواکاری تەواو بوو');
    if (e === 'cancelled') return loc('أُلغي الطلب', 'Order cancelled', 'داواکاری هەڵوەشێنرایەوە');
  }
  if (Number(card.original.remaining_iqd) > 0 && (e === 'placed' || e === 'funded')) {
    return loc('تأكد الطلب بدفعة جزئية', 'Order confirmed with a partial payment', 'داواکاری بە بەشێک لە پارە پشتڕاست کرایەوە');
  }
  if (card.type === 'custom_order') {
    return (
      {
        funded: loc('قُبل العرض وحُجز المبلغ في الضمان', 'Quote accepted — the money is held in escrow', 'پێشنیارەکە قبوڵ کرا و پارەکە ڕاگیرا'),
        started: loc('بدأ المتجر العمل على الطلب', 'The store started the work', 'فرۆشگا دەستی بە کارەکە کرد'),
        delivered: loc('سلّم المتجر الطلب — بانتظار تأكيد الاستلام', 'The store delivered — waiting for confirmation', 'فرۆشگا ڕادەستی کرد، چاوەڕوانی پشتڕاستکردنەوەی وەرگرتنە'),
        confirmed: loc('أكّد الزبون الاستلام', 'The customer confirmed receipt', 'کڕیار وەرگرتنی پشتڕاست کردەوە'),
        completed: loc('اكتمل الطلب وأُفرج عن المبلغ للمتجر', 'Order completed — the money was released to the store', 'داواکارییەکە تەواو بوو و پارەکە بۆ فرۆشگا ئازاد کرا'),
        disputed: loc('فُتح نزاع — المبلغ مجمّد حتى يقرّر فريق Levonis', 'A dispute was opened — the money is frozen until Levonis decides', 'ناکۆکییەک کرایەوە؛ پارەکە بەستراوە تا تیمی Levonis بڕیار دەدات'),
        refunded: loc('ردّ ليفو صافي المبلغ للزبون', 'Levo refunded the net amount to the customer', 'لیڤۆ بڕی پوختی بۆ کڕیار گەڕاندەوە'),
        cancelled: loc('أُلغي الطلب ورُدّ صافي المبلغ', 'Order cancelled and net amount refunded', 'داواکاری هەڵوەشێنرایەوە و بڕی پوخت گەڕێنرایەوە'),
        // The order timeline's updates (0160, POST /orders/:id/updates) — one card each, in
        // all three languages (D6; review 2026-09-30), in the notices' own Sorani words.
        progress: loc('أضاف المتجر تحديثًا على التنفيذ', 'The store posted a progress update', 'فرۆشگاکە نوێکردنەوەیەکی لەسەر جێبەجێکردنەکە دانا'),
        photo: loc('أرسل المتجر صورة من التنفيذ', 'The store shared a photo of the work', 'فرۆشگاکە وێنەیەکی کارەکەی نارد'),
        ready: loc('الطلب جاهز للتسليم', 'The order is ready for handover', 'داواکارییەکە ئامادەیە بۆ ڕادەستکردن'),
        note: loc('أضاف المتجر ملاحظة على الطلب', 'The store added a note to the order', 'فرۆشگاکە تێبینییەکی لەسەر داواکارییەکە زیاد کرد'),
        modification_request: loc('طلب الزبون تعديلًا على الطلب', 'The customer asked for a change', 'کڕیارەکە داوای گۆڕانکاری لە داواکارییەکە کرد'),
      } as Record<string, string>
    )[e] ?? null;
  }
  if (card.type === 'order') {
    return (
      {
        placed: loc('تم إنشاء الطلب ودُفع من المحفظة', 'Order placed and paid from the wallet', 'داواکارییەکە دروست کرا و لە جزدانەوە پارەی درا'),
        confirmed: loc('أكّد المتجر الطلب', 'The store confirmed the order', 'فرۆشگا داواکارییەکەی پشتڕاست کردەوە'),
        processing: loc('المتجر يجهّز الطلب', 'The store is preparing the order', 'فرۆشگا داواکارییەکە ئامادە دەکات'),
        shipped: loc('شُحن الطلب', 'The order was shipped', 'داواکارییەکە نێردرا'),
        delivered: loc('وصل الطلب — أكّد الاستلام', 'The order arrived — confirm receipt', 'داواکارییەکە گەیشت، وەرگرتن پشتڕاست بکەوە'),
        received: loc('أكّد الزبون استلام الطلب', 'The customer confirmed receipt', 'کڕیار وەرگرتنی پشتڕاست کردەوە'),
        cancelled: loc('أُلغي الطلب ورُدّ صافي المبلغ للمحفظة', 'Order cancelled and net amount refunded to the wallet', 'داواکاری هەڵوەشێنرایەوە و بڕی پوخت بۆ جزدان گەڕێنرایەوە'),
      } as Record<string, string>
    )[e] ?? null;
  }
  return null;
}

/** How a job is handed over (worker/lib/requestRevisions.ts OFFER_DELIVERY_METHODS). */
export function deliveryText(method: unknown, loc: Loc): string {
  return (
    {
      merchant_delivery: loc('توصيل من المتجر', 'Delivered by the store', 'گەیاندن لەلایەن فرۆشگاوە'),
      courier: loc('شركة توصيل', 'By courier', 'کۆمپانیای گەیاندن'),
      pickup: loc('استلام من المتجر', 'Pickup from the store', 'وەرگرتن لە فرۆشگا'),
    } as Record<string, string>
  )[String(method ?? '')] ?? '';
}

/**
 * WHAT A CUSTOM ORDER LEAVES OUT OR CHANGES (P1-05 review 5): «جزئي» with the
 * number of parts left out, and «مع بدائل» — from the facts the server put on
 * the card or the order row, so an order from a partial or substituted offer
 * never reads as the whole job where it is confirmed. Nothing for a whole
 * order with nothing substituted. Every word in Arabic, English and Sorani.
 */
export function customOrderChips(s: { covers_all?: unknown; uncovered_count?: unknown; substitutes?: unknown }, loc: Loc): string[] {
  const out: string[] = [];
  if (s.covers_all === false) {
    const n = Math.max(0, Math.trunc(Number(s.uncovered_count ?? 0)) || 0);
    out.push(n > 0
      ? loc(`جزئي — قطع غير مشمولة: ${n}`, `Partial — parts not included: ${n}`, `بەشەکی — پارچە نەگیراوەکان: ${n}`)
      : loc('جزئي', 'Partial', 'بەشەکی'));
  }
  if (s.substitutes === true) out.push(loc('مع بدائل', 'With substitutes', 'لەگەڵ جێگرەوە'));
  return out;
}

/** The reminder beside «أكّد الاستلام» for such an order: what was agreed is not the whole request. */
export function customOrderReminder(s: { covers_all?: unknown; substitutes?: unknown }, loc: Loc): string {
  const parts: string[] = [];
  if (s.covers_all === false) {
    parts.push(loc('هذا الطلب لا يشمل كل قطع طلبك.', 'This order does not include every part of your request.', 'ئەم داواکارییە هەموو پارچەکانی داواکارییەکەت ناگرێتەوە.'));
  }
  if (s.substitutes === true) {
    parts.push(loc('وفيه بدائل وافقت عليها.', 'It has substitutes you accepted.', 'جێگرەوەی تێدایە کە ڕازی بوویت پێی.'));
  }
  return parts.join(' ');
}

/** «٣ أيام» / «3 days» — a count of days, singular and plural handled plainly. */
export function daysText(n: number, loc: Loc): string {
  const d = Math.max(0, Math.round(n));
  if (d === 0) return loc('جاهز فورًا', 'Ready now', 'ئێستا ئامادەیە');
  if (d === 1) return loc('يوم واحد', '1 day', 'یەک ڕۆژ');
  if (d === 2) return loc('يومان', '2 days', 'دوو ڕۆژ');
  if (d <= 10) return loc(`${d} أيام`, `${d} days`, `${d} ڕۆژ`);
  return loc(`${d} يومًا`, `${d} days`, `${d} ڕۆژ`);
}
