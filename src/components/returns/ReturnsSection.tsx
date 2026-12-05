import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, AlertCircle, Camera, X, ChevronDown, CheckCircle2, Clock } from 'lucide-react';
import { api, ApiOrder, uploadFile } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { asLang, daysLeftLabel, formatDate } from '../orders/format';
import { apiRefusal, refusalText } from '../../lib/refusalStrings';
import { useMoney } from '../../CurrencyContext';
import VariantImg from '../ui/VariantImg';

/**
 * Returns section for ONE order (final-phase §6.2) — wired into the Orders
 * page for delivered orders.
 *  - Request flow per delivered order item: quantity, reason (fixed enum),
 *    description and PRIVATE photo evidence (owner-scoped receipts/ keys).
 *  - Case list with the full state timeline (requested → assessment →
 *    approved/rejected → collection → received → inspected → resolved),
 *    decision reasons and resolution.
 *  - Honest states everywhere: loading, error, empty, closed window
 *    (the SERVER judges timeliness by the request time — this UI only
 *    mirrors it). No success UI before the server confirms.
 *  - The window's length is the server's: GET /api/returns?orderId= sends the
 *    order's `terms` (7 days, or 14 and fee-free for an order bought under
 *    PRO — owner, 2026-11-19); 7 is only the figure shown before it answers.
 *  - «No warranty = no free return» (owner, 2026-11-20; DECISIONS row 365): the
 *    same read lists the order's serviced printer `lines`. A printer sold
 *    without a warranty has no «طلب إرجاع» button — its row says why, in the
 *    refusal's own sentence (with the consumer-rights line), and the server
 *    refuses the request by the same code. Every other row is as it was.
 */

const STATES = ['requested', 'assessment', 'approved', 'collection', 'received', 'inspected', 'resolved'] as const;

const REASONS = ['defective', 'manufacturing_fault', 'not_as_described', 'wrong_product', 'shipping_damage'] as const;
type Reason = (typeof REASONS)[number];
/**
 * The reasons a SINGLE PART of a bundle may be claimed on (owner decision 3).
 * A change of mind about one part is refused by the server — a bundle is
 * returned whole — but a fault is not a change of mind, so the picker offers
 * exactly what the server will accept rather than letting the customer choose
 * a reason and then be told no.
 */
const COMPONENT_REASONS: readonly Reason[] = ['defective', 'manufacturing_fault', 'shipping_damage'];

interface ReturnCaseDto {
  id: string;
  order_id: string;
  order_item_id: string;
  qty: number;
  reason: string;
  description: string;
  state: string;
  resolution: string | null;
  admin_note: string;
  requested_at: string;
  delivered_at: string | null;
  within_window: boolean;
  decided_at: string | null;
  item?: { name: string; image: string; variant: string };
}

type OrderLike = ApiOrder & { delivered_at?: string | null };

/** Per-unit delivery, when the order's devices were loaded (GET /:id/units). */
export interface ReturnsUnitLike {
  order_item_id: string;
  delivered_at: string | null;
}

/** Arabic counts its days: 3–10 أيام, otherwise يومًا («7 أيام»، «14 يومًا»). */
const arDays = (n: number): string => `${n} ${n >= 3 && n <= 10 ? 'أيام' : 'يومًا'}`;

const STRINGS = {
  ar: {
    title: 'الإرجاع والاستبدال',
    intro: (n: number) => `يمكن طلب الإرجاع خلال ${arDays(n)} من الاستلام الفعلي للمنتج المتأثر.`,
    windowClosed: (n: number) => `انتهت نافذة الإرجاع (${arDays(n)} من الاستلام) لهذا الطلب.`,
    freeReturn: 'طلب PRO: الإرجاع بلا أجرة إعادة شحن وبلا رسوم إعادة تخزين، ما دام المنتج بحالة قابلة للإرجاع.',
    eventReturn: 'طلب من مهرجان الشتاء: لهذا الطلب 14 يومًا للإرجاع بدل السبعة المذكورة في سياسة الإرجاع، بلا أجرة إعادة شحن وبلا رسوم إعادة تخزين، ما دام المنتج بحالة قابلة للإرجاع.',
    windowUnknown: 'لم نتمكن من تحديد تاريخ الاستلام الفعلي لهذا الطلب، لذا لا نستطيع حساب الأيام المتبقية هنا. يمكنك إرسال الطلب وسيحكم النظام على المدة عند الاستلام.',
    itemClosed: 'انتهت نافذة الإرجاع لهذا المنتج.',
    daysLeft: (n: number) => `${daysLeftLabel(n, 'ar')} لطلب الإرجاع`,
    request: 'طلب إرجاع',
    faultyPartHint: 'قطعة معطوبة من الحزمة؟ طالِب بها وحدها:',
    reportFault: 'إبلاغ عن عطل',
    loading: 'جارٍ التحميل…',
    loadError: 'تعذّر تحميل حالات الإرجاع.',
    retry: 'إعادة المحاولة',
    noCases: 'لا توجد طلبات إرجاع لهذا الطلب.',
    qty: 'الكمية',
    reasonLabel: 'سبب الإرجاع',
    reasons: {
      defective: 'منتج معيب',
      manufacturing_fault: 'عيب مصنعي',
      not_as_described: 'مخالف للوصف',
      wrong_product: 'منتج خاطئ',
      shipping_damage: 'ضرر أثناء الشحن',
    } as Record<string, string>,
    descLabel: 'وصف المشكلة',
    descPlaceholder: 'اشرح المشكلة بدقة…',
    evidence: 'صور توضيحية (خاصة — تُعرض للإدارة فقط)',
    addPhoto: 'إضافة صورة',
    uploading: 'جارٍ الرفع…',
    submit: 'إرسال طلب الإرجاع',
    submitting: 'جارٍ الإرسال…',
    cancel: 'إلغاء',
    removePhoto: 'إزالة الصورة',
    caseTitle: 'حالة إرجاع',
    states: {
      requested: 'مُقدَّم',
      assessment: 'قيد التقييم',
      approved: 'مقبول',
      rejected: 'مرفوض',
      collection: 'قيد الاستلام',
      received: 'استُلم',
      inspected: 'تم الفحص',
      resolved: 'منتهٍ',
    } as Record<string, string>,
    resolutions: {
      replacement: 'استبدال',
      refund: 'استرجاع المبلغ إلى المحفظة',
      repair: 'إصلاح',
      declined: 'رفض بعد الفحص',
    } as Record<string, string>,
    adminNote: 'ملاحظة الإدارة',
    requestedAt: 'تاريخ الطلب',
    timely: 'قُدِّم ضمن المدة — تأخر المراجعة الإدارية لا يُبطل الطلب.',
    refundNote: 'المبالغ تُعاد إلى المحفظة عند اكتمال الفحص والموافقة (وجهة الاسترجاع النهائية قرار إداري قابل للتهيئة).',
  },
  en: {
    title: 'Returns & Replacement',
    intro: (n: number) => `A return can be requested within ${n} days of the actual delivery of the affected item.`,
    windowClosed: (n: number) => `The ${n}-day return window (from delivery) for this order has closed.`,
    freeReturn: 'PRO order: the return carries no return-delivery charge and no restocking fee, as long as the item is in returnable condition.',
    eventReturn: 'Winter Event order: this order has 14 days to return instead of the seven in the returns policy, with no return-delivery charge and no restocking fee, as long as the item is in returnable condition.',
    windowUnknown: 'We could not determine the actual delivery date of this order, so the days left cannot be shown here. You can still submit a request — the server judges the window when it is filed.',
    itemClosed: 'The return window for this item has closed.',
    daysLeft: (n: number) => `${daysLeftLabel(n, 'en')} to request a return`,
    request: 'Request return',
    faultyPartHint: 'A faulty part of the bundle? Claim it on its own:',
    reportFault: 'Report a fault',
    loading: 'Loading…',
    loadError: 'Could not load return cases.',
    retry: 'Retry',
    noCases: 'No return requests for this order.',
    qty: 'Quantity',
    reasonLabel: 'Return reason',
    reasons: {
      defective: 'Defective item',
      manufacturing_fault: 'Manufacturing fault',
      not_as_described: 'Not as described',
      wrong_product: 'Wrong product',
      shipping_damage: 'Shipping damage',
    } as Record<string, string>,
    descLabel: 'Describe the problem',
    descPlaceholder: 'Explain the issue precisely…',
    evidence: 'Photos (private — visible to staff only)',
    addPhoto: 'Add photo',
    uploading: 'Uploading…',
    submit: 'Submit return request',
    submitting: 'Submitting…',
    cancel: 'Cancel',
    removePhoto: 'Remove photo',
    caseTitle: 'Return case',
    states: {
      requested: 'Requested',
      assessment: 'Under assessment',
      approved: 'Approved',
      rejected: 'Rejected',
      collection: 'Collection',
      received: 'Received',
      inspected: 'Inspected',
      resolved: 'Resolved',
    } as Record<string, string>,
    resolutions: {
      replacement: 'Replacement',
      refund: 'Refund to wallet',
      repair: 'Repair',
      declined: 'Declined after inspection',
    } as Record<string, string>,
    adminNote: 'Staff note',
    requestedAt: 'Requested',
    timely: 'Filed within the window — late staff review never invalidates it.',
    refundNote: 'Refunds are credited to your wallet after inspection and approval (the final refund destination is a configurable store decision).',
  },
  ckb: {
    title: 'گەڕاندنەوە و گۆڕینەوە',
    intro: (n: number) => `داوای گەڕاندنەوە لە ماوەی ${n} ڕۆژ لە وەرگرتنی ڕاستەقینەی کاڵاکە دەکرێت.`,
    windowClosed: (n: number) => `ماوەی گەڕاندنەوە (${n} ڕۆژ لە وەرگرتن) بۆ ئەم داواکارییە تەواو بووە.`,
    freeReturn: 'داواکاری PRO: گەڕاندنەوە بێ کرێی گەڕاندنەوەی بار و بێ کرێی دووبارە کۆگاکردنە، بە مەرجێک کاڵاکە لە دۆخێکی گەڕاندنەوەپێکراودا بێت.',
    eventReturn: 'داواکاری فێستیڤاڵی زستان: ئەم داواکارییە لە جیاتی حەوت ڕۆژەکەی سیاسەتی گەڕاندنەوە، 14 ڕۆژی بۆ گەڕاندنەوە هەیە، بێ کرێی گەڕاندنەوەی بار و بێ کرێی دووبارە کۆگاکردن، بە مەرجێک کاڵاکە لە دۆخێکی گەڕاندنەوەپێکراودا بێت.',
    windowUnknown: 'نەمانتوانی بەرواری ڕاستەقینەی وەرگرتنی ئەم داواکارییە دیاری بکەین، بۆیە ڕۆژە ماوەکان لێرە نیشان نادرێن. هێشتا دەتوانیت داواکە بنێریت — ڕاژەکار ماوەکە لە کاتی ناردن هەڵدەسەنگێنێت.',
    itemClosed: 'ماوەی گەڕاندنەوە بۆ ئەم کاڵایە تەواو بووە.',
    daysLeft: (n: number) => `${daysLeftLabel(n, 'ckb')} بۆ داوای گەڕاندنەوە`,
    request: 'داوای گەڕاندنەوە',
    faultyPartHint: 'پارچەیەکی تێکچووی پاکێجەکە؟ بە تەنها داوای بکە:',
    reportFault: 'ڕاپۆرتی تێکچوون',
    loading: 'بارکردن…',
    loadError: 'حاڵەتەکانی گەڕاندنەوە بارنەکران.',
    retry: 'هەوڵدانەوە',
    noCases: 'هیچ داوایەکی گەڕاندنەوە نییە بۆ ئەم داواکارییە.',
    qty: 'ژمارە',
    reasonLabel: 'هۆکاری گەڕاندنەوە',
    reasons: {
      defective: 'کاڵای خراپ',
      manufacturing_fault: 'کێشەی دروستکردن',
      not_as_described: 'جیاواز لە وەسفەکە',
      wrong_product: 'کاڵای هەڵە',
      shipping_damage: 'زیانی گەیاندن',
    } as Record<string, string>,
    descLabel: 'کێشەکە باس بکە',
    descPlaceholder: 'کێشەکە بە وردی ڕوون بکەرەوە…',
    evidence: 'وێنەکان (تایبەت — تەنها بۆ ستاف)',
    addPhoto: 'زیادکردنی وێنە',
    uploading: 'بارکردن…',
    submit: 'ناردنی داوای گەڕاندنەوە',
    submitting: 'ناردن…',
    cancel: 'هەڵوەشاندنەوە',
    removePhoto: 'لابردنی وێنە',
    caseTitle: 'حاڵەتی گەڕاندنەوە',
    states: {
      requested: 'پێشکەشکراوە',
      assessment: 'لە هەڵسەنگاندندایە',
      approved: 'پەسەندکراوە',
      rejected: 'ڕەتکراوەتەوە',
      collection: 'لە وەرگرتنەوەدایە',
      received: 'وەرگیراوە',
      inspected: 'پشکنراوە',
      resolved: 'تەواوبووە',
    } as Record<string, string>,
    resolutions: {
      replacement: 'گۆڕینەوە',
      refund: 'گەڕاندنەوەی پارە بۆ جزدان',
      repair: 'چاککردنەوە',
      declined: 'ڕەتکرایەوە دوای پشکنین',
    } as Record<string, string>,
    adminNote: 'تێبینی ستاف',
    requestedAt: 'بەرواری داوا',
    timely: 'لە ماوەکەدا پێشکەش کراوە — دواکەوتنی پێداچوونەوە بەتاڵی ناکاتەوە.',
    refundNote: 'پارە دەگەڕێتەوە بۆ جزدانەکەت دوای پشکنین و پەسەندکردن.',
  },
};

/** The policy's ordinary window, shown only until the server sends this order's own (`terms`). */
const DEFAULT_WINDOW_DAYS = 7;

/** What GET /api/returns?orderId= says about this order's returns (worker/lib/returnWindow.ts). */
/** `winter_event`: the 14 days come from «مهرجان الشتاء» (DECISIONS row 386), not from PRO. */
interface ReturnTermsDto { window_days: number; free_return: boolean; winter_event?: true }
/** One serviced printer line of the order: may the customer ask it back here, and the refusal's code when not. */
interface ReturnLineDto { order_item_id: string; eligible: boolean; reason?: string }

interface FormState {
  itemId: string;
  qty: number;
  reason: Reason;
  description: string;
  evidence: string[]; // private receipt keys
  /** True when the form is claiming ONE PART of a bundle, not a whole line. */
  component: boolean;
}

/** Days left in the order's window from a delivery time; null when unknown. */
function daysLeftFrom(deliveredIso: string | null | undefined, windowDays: number): number | null {
  if (!deliveredIso) return null;
  const ms = Date.parse(deliveredIso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.ceil((ms + windowDays * 86_400_000 - Date.now()) / 86_400_000));
}

export default function ReturnsSection({ order, units }: { order: OrderLike; units?: ReturnsUnitLike[] }) {
  const { money } = useMoney();
  const { lang, dir } = useLanguage();
  const S = STRINGS[lang as keyof typeof STRINGS] ?? STRINGS.ar;

  const [cases, setCases] = useState<ReturnCaseDto[]>([]);
  const [terms, setTerms] = useState<ReturnTermsDto | null>(null);
  const [lines, setLines] = useState<ReturnLineDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [open, setOpen] = useState(false);

  const [form, setForm] = useState<FormState | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await api.get<{ cases: ReturnCaseDto[]; terms?: ReturnTermsDto; lines?: ReturnLineDto[] }>(`/api/returns?orderId=${encodeURIComponent(order.id)}`);
      setCases(data.cases || []);
      setLines(Array.isArray(data.lines) ? data.lines : []);
      if (data.terms && Number.isInteger(data.terms.window_days) && data.terms.window_days > 0) setTerms(data.terms);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [order.id]);

  useEffect(() => {
    if (order.status === 'delivered') load();
    else setLoading(false);
  }, [order.status, load]);

  if (order.status !== 'delivered') return null;

  // The window runs from the ACTUAL delivery of the affected item. Devices
  // carry their own per-unit delivered_at (partial shipments); a plain item
  // falls back to the order's delivery time. The latest unit delivery is
  // used — the customer's most generous honest date; the server still judges.
  const itemDeliveredAt = (itemId: string): string | null => {
    const own = (units ?? []).filter((u) => u.order_item_id === itemId && u.delivered_at);
    if (own.length > 0) {
      return own.reduce<string | null>((best, u) => (!best || Date.parse(u.delivered_at!) > Date.parse(best) ? u.delivered_at : best), null);
    }
    return order.delivered_at ?? null;
  };
  const windowDays = terms?.window_days ?? DEFAULT_WINDOW_DAYS;
  const orderDaysLeft = daysLeftFrom(order.delivered_at, windowDays);
  // Three honest states for the order as a whole: open, closed, or unknown.
  // Unknown is NOT closed — the buttons stay, and the server decides.
  const orderWindow: 'open' | 'closed' | 'unknown' =
    orderDaysLeft === null ? 'unknown' : orderDaysLeft > 0 ? 'open' : 'closed';
  const itemWindow = (itemId: string): { state: 'open' | 'closed' | 'unknown'; days: number | null } => {
    const d = daysLeftFrom(itemDeliveredAt(itemId), windowDays);
    return { state: d === null ? 'unknown' : d > 0 ? 'open' : 'closed', days: d };
  };
  /** Why this line cannot be asked back here (a printer sold without a warranty), in words — or null when it can. */
  const notEligible = (itemId: string): string | null => {
    const line = lines.find((l) => l.order_item_id === itemId);
    if (!line || line.eligible !== false) return null;
    return refusalText(line.reason || 'NO_WARRANTY_NO_FREE_RETURN', asLang(lang)) || refusalText('NO_WARRANTY_NO_FREE_RETURN', asLang(lang));
  };
  // The list is drawn while any line can still be asked back — or has a reason to state.
  const anyRequestable = order.items.some((it) => itemWindow(it.id).state !== 'closed' || notEligible(it.id) !== null);

  /** How many units of this row exist — whether it is a line or a part of one. */
  const maxQtyFor = (itemId: string): number => {
    const top = order.items.find((i) => i.id === itemId);
    if (top) return Number(top.qty) || 1;
    const part = order.items
      .flatMap((i) => i.bundle?.components ?? [])
      .find((k) => k.order_item_id === itemId);
    return Number(part?.qty) || 1;
  };

  const startForm = (itemId: string, component = false) => {
    setForm({ itemId, qty: 1, reason: 'defective', description: '', evidence: [], component });
    setSubmitError('');
  };

  const addPhoto = async (file: File) => {
    if (!form) return;
    setUploadBusy(true);
    setSubmitError('');
    try {
      // 'receipt' uploads land under the caller's PRIVATE receipts/<uid>/
      // prefix (owner-or-admin access only) — evidence is never public.
      const { key } = await uploadFile(file, 'receipt');
      setForm((f) => (f ? { ...f, evidence: [...f.evidence, key].slice(0, 6) } : f));
    } catch (err) {
      setSubmitError(apiRefusal(err, asLang(lang), 'upload failed'));
    } finally {
      setUploadBusy(false);
    }
  };

  const submit = async () => {
    if (!form || submitBusy) return;
    setSubmitBusy(true);
    setSubmitError('');
    try {
      await api.post('/api/returns', {
        orderItemId: form.itemId,
        qty: form.qty,
        reason: form.reason,
        description: form.description,
        evidence: form.evidence,
      });
      setForm(null);
      await load(); // show the persisted case — no success UI before the server confirms
    } catch (err) {
      setSubmitError(apiRefusal(err, asLang(lang), 'failed'));
    } finally {
      setSubmitBusy(false);
    }
  };

  const stateIndex = (s: string) => (STATES as readonly string[]).indexOf(s);

  return (
    <div dir={dir} className="mt-3 lv-surface overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-start hover:bg-white/[0.04] active:bg-[var(--clay-well-bg)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
      >
        <span className="flex items-center gap-2 text-sm text-text-primary font-normal">
          <RotateCcw className="w-4 h-4 text-text-secondary" strokeWidth={1.5} />
          {S.title}
          {cases.length > 0 && (
            <span className="text-[10px] bg-white/[0.06] rounded-full px-2 py-0.5 text-text-secondary tabular-nums">{cases.length}</span>
          )}
        </span>
        <ChevronDown className={`w-4 h-4 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.5} />
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-4 border-t border-border-subtle pt-4">
          {/* Window state — display only; the server judges by request time.
              Unknown is said as unknown, never dressed up as closed. */}
          {orderWindow === 'open' ? (
            <p className="text-xs text-success flex items-center gap-2" data-return-window="open">
              <Clock className="w-4 h-4 shrink-0" strokeWidth={1.5} />
              {S.daysLeft(orderDaysLeft as number)}
            </p>
          ) : orderWindow === 'closed' ? (
            <p className="text-xs text-text-muted flex items-center gap-2" data-return-window="closed">
              <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.5} />
              {S.windowClosed(windowDays)}
            </p>
          ) : (
            <p className="text-xs text-warning flex items-start gap-2" data-return-window="unknown">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
              {S.windowUnknown}
            </p>
          )}
          <p className="text-xs text-text-muted">{S.intro(windowDays)}</p>
          {/* «مهرجان الشتاء» (DECISIONS row 386): the policy text (version 5) still says seven days; this note,
              from the server's own terms for THIS order, says the event extended them — no policy bump. */}
          {terms?.free_return ? (
            <p className="text-xs text-success" data-return-free={terms.winter_event ? 'winter-event' : 'pro'}>
              {terms.winter_event ? S.eventReturn : S.freeReturn}
            </p>
          ) : null}

          {/* Existing cases */}
          {loading ? (
            <p className="text-xs text-text-muted">{S.loading}</p>
          ) : loadError ? (
            <div className="flex items-center gap-3">
              <p className="text-xs text-danger">{S.loadError}</p>
              <button type="button" onClick={load} className="text-xs text-text-primary underline">{S.retry}</button>
            </div>
          ) : cases.length === 0 ? (
            <p className="text-xs text-text-muted">{S.noCases}</p>
          ) : (
            <div className="space-y-3">
              {cases.map((c) => {
                const idx = stateIndex(c.state);
                const rejected = c.state === 'rejected';
                return (
                  <div key={c.id} className="rounded-lg bg-surface-raised p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs text-text-primary font-normal truncate">
                          {c.item?.name ?? S.caseTitle} × {c.qty}
                        </p>
                        <p className="text-[11px] text-text-muted">
                          {S.reasons[c.reason === 'wrong_item' ? 'wrong_product' : c.reason] ?? c.reason}
                          {' · '}
                          {S.requestedAt}: {formatDate(c.requested_at, lang)}
                        </p>
                      </div>
                      <span
                        className={`text-[10px] px-2 py-1 rounded-full shrink-0 ${
                          rejected
                            ? 'lv-chip [--chip:var(--color-danger)] [--chip-ink:var(--color-error-ink)]'
                            : c.state === 'resolved'
                              ? 'lv-chip [--chip:var(--color-success)]'
                              : 'bg-white/[0.06] text-text-secondary'
                        }`}
                      >
                        {S.states[c.state] ?? c.state}
                      </span>
                    </div>

                    {/* Timeline */}
                    {!rejected && (
                      <div className="flex items-center gap-1 overflow-x-auto pb-1">
                        {STATES.map((s, i) => (
                          <React.Fragment key={s}>
                            {i > 0 && <span className={`h-px flex-1 min-w-2 ${i <= idx ? 'bg-emerald-400/60' : 'bg-white/10'}`} />}
                            <span
                              title={S.states[s]}
                              className={`w-2 h-2 rounded-full shrink-0 ${i <= idx ? 'bg-emerald-400' : 'bg-white/15'}`}
                            />
                          </React.Fragment>
                        ))}
                      </div>
                    )}

                    {c.within_window && <p className="text-[10px] text-text-muted">{S.timely}</p>}
                    {c.resolution && (
                      <p className="text-[11px] text-text-secondary flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" strokeWidth={1.5} />
                        {S.resolutions[c.resolution] ?? c.resolution}
                      </p>
                    )}
                    {c.admin_note && (
                      <p className="text-[11px] text-text-muted">
                        {S.adminNote}: {c.admin_note}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Request buttons per item — each item judged by ITS delivery. A
              closed item says so; an unknown one keeps its button. */}
          {anyRequestable && !form && (
            <div className="space-y-2">
              {order.items.map((it) => {
                const w = itemWindow(it.id);
                const refused = notEligible(it.id);
                // A BUNDLE'S PARTS GET THEIR OWN FAULT BUTTON (owner decision 3).
                // The whole-bundle button above is the commercial return; a
                // broken part is claimed on its own, and the components are
                // nested under the priced line — never top-level items — so
                // without this row nothing in the app could ever post a
                // component id, and the carve-out would be unreachable.
                const parts = w.state !== 'closed' && !refused ? (it.bundle?.components ?? []) : [];
                return (
                  <div key={it.id} data-return-item={it.id} data-return-item-window={w.state} data-return-item-eligible={refused ? 'false' : undefined} className="rounded-lg bg-surface-raised p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex items-center gap-3">
                        {it.image ? (
                          <VariantImg sizes="36px" referrerPolicy="no-referrer" src={it.image} alt="" className="w-9 h-9 rounded object-cover border border-border-subtle shrink-0" />
                        ) : (
                          <div className="w-9 h-9 rounded bg-surface-selected shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs text-text-primary truncate">{it.name}</p>
                          <p className="text-[10px] text-text-muted tabular-nums">× {it.qty} · {money(it.line_total_iqd)}</p>
                          {!refused && w.state === 'open' && orderWindow !== 'open' && (
                            <p className="text-[10px] text-success">{S.daysLeft(w.days as number)}</p>
                          )}
                          {!refused && w.state === 'closed' && <p className="text-[10px] text-text-muted">{S.itemClosed}</p>}
                        </div>
                      </div>
                      {!refused && w.state !== 'closed' && (
                        <button
                          type="button"
                          onClick={() => startForm(it.id)}
                          className="lv-button lv-button-secondary lv-button-sm shrink-0"
                        >
                          {S.request}
                        </button>
                      )}
                    </div>
                    {/* Sold without a warranty: no request here — the reason, and that the consumer's legal rights stand. */}
                    {refused ? (
                      <p className="mt-2 flex items-start gap-2 text-[11px] leading-relaxed text-text-secondary" data-return-not-eligible>
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-warning" strokeWidth={1.5} />
                        <span>{refused}</span>
                      </p>
                    ) : null}
                    {parts.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-border-subtle space-y-1.5">
                        <p className="text-[10px] text-text-muted">{S.faultyPartHint}</p>
                        {parts.map((k) => (
                          <div key={k.order_item_id} data-return-component={k.order_item_id} className="flex items-center justify-between gap-3">
                            <p className="text-[11px] text-text-secondary truncate min-w-0">
                              {k.name}
                              {k.variant ? <span className="text-text-muted"> · {k.variant}</span> : null}
                              <span className="text-text-muted"> × {k.qty}</span>
                            </p>
                            <button
                              type="button"
                              onClick={() => startForm(k.order_item_id, true)}
                              className="lv-button lv-button-secondary lv-button-sm shrink-0"
                            >
                              {S.reportFault}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Request form */}
          {form && (
            <div className="rounded-lg bg-surface-raised p-3 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-[11px] font-semibold text-text-secondary block mb-1">{S.qty}</span>
                  <select
                    className="lv-input text-xs"
                    value={form.qty}
                    onChange={(e) => setForm({ ...form, qty: Number(e.target.value) })}
                  >
                    {/* The row being claimed is a top-level item OR a bundle
                        component, and components are never in `order.items` —
                        they are nested under `bundle.components[]`. Looking
                        only at `order.items` made every per-part fault form
                        offer a single unit, so a customer with three broken
                        spools could file for one and was never told the other
                        two could be claimed. */}
                    {Array.from({ length: Math.max(1, maxQtyFor(form.itemId)) }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-[11px] font-semibold text-text-secondary block mb-1">{S.reasonLabel}</span>
                  <select
                    className="lv-input text-xs"
                    value={form.reason}
                    onChange={(e) => setForm({ ...form, reason: e.target.value as Reason })}
                  >
                    {(form.component ? COMPONENT_REASONS : REASONS).map((r) => (
                      <option key={r} value={r}>{S.reasons[r]}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block">
                <span className="text-[11px] font-semibold text-text-secondary block mb-1">{S.descLabel}</span>
                <textarea
                  className="lv-input py-2 text-xs leading-relaxed resize-y"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder={S.descPlaceholder}
                  rows={3}
                  maxLength={3000}
                />
              </label>
              <div>
                <span className="text-[11px] font-semibold text-text-secondary block mb-1">{S.evidence}</span>
                <div className="flex items-center gap-2 flex-wrap">
                  {form.evidence.map((k) => (
                    <span key={k} className="flex items-center gap-1 text-[10px] bg-surface border border-border-subtle rounded-sm px-2 py-1 text-text-secondary">
                      <Camera className="w-3 h-3" strokeWidth={1.5} />
                      {k.split('/').pop()}
                      <button
                        type="button"
                        onClick={() => setForm({ ...form, evidence: form.evidence.filter((x) => x !== k) })}
                        className="text-text-muted hover:text-text-primary rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        aria-label={S.removePhoto}
                      >
                        <X className="w-3 h-3" strokeWidth={1.5} />
                      </button>
                    </span>
                  ))}
                  {form.evidence.length < 6 && (
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      disabled={uploadBusy}
                      className="text-[11px] bg-surface hover:bg-surface-selected border border-dashed border-border-subtle text-text-secondary px-3 py-1.5 rounded-sm disabled:opacity-50"
                    >
                      {uploadBusy ? S.uploading : S.addPhoto}
                    </button>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) addPhoto(f);
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>
              {submitError && (
                <p className="text-xs text-danger flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                  {submitError}
                </p>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={submit}
                  disabled={submitBusy || uploadBusy}
                  className="lv-button lv-button-primary lv-button-sm flex-1"
                >
                  {submitBusy ? S.submitting : S.submit}
                </button>
                <button
                  type="button"
                  onClick={() => setForm(null)}
                  disabled={submitBusy}
                  className="lv-button lv-button-ghost lv-button-sm"
                >
                  {S.cancel}
                </button>
              </div>
            </div>
          )}

          <p className="text-[10px] text-text-muted">{S.refundNote}</p>
        </div>
      )}
    </div>
  );
}
