import React, { useCallback, useEffect, useRef, useState } from 'react';
import WarrantySection from '../adminWarranty/WarrantySection';
import { X, ChevronDown, MessageSquare, ClipboardList, ClipboardCheck, Gift, Package, Receipt, ScanLine, ShieldCheck, Tag, Truck, Check } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { useAuth } from '../../AuthContext';
import { api, formatIqd, type AdminOrderDetail, type OrderBreakdownKey } from '../../lib/api';
import { GOVERNORATE_LABELS } from '../../lib/governorates';
import { useMotion } from '../../lib/motion';
import Spinner from '../ui/Spinner';
import { Overlay } from '../ui/Overlay';
import { ErrorState } from '../ui/AsyncStates';
import CopyField from './CopyField';
import { localIraqiPhone } from './localPhone';
import { collectOnDeliveryIqd } from './collectAmount';
import { pickupReceiptMessage } from './cashHandoff';
import { DeliveryMethodBadge } from './deliveryMethod';
import { OrderDaysLine } from './OrderBoardBadges';
import MysteryReveal from '../offers/MysteryReveal';
import OrderChatPanel from './OrderChatPanel';
import OrderStagePanel from './OrderStagePanel';
import GiniReceiptPanel from './GiniReceiptPanel';
import OrderStatusCorrection from './OrderStatusCorrection';
import PriceAdjustPanel from './PriceAdjustPanel';
import { EstimateLineChip } from './EstimateConfirmPanel';
import InventoryOriginsPanel from './InventoryOriginsPanel';
import PreorderOriginsPanel from './PreorderOriginsPanel';
import SerialsBlockerCard from './serials/SerialsBlockerCard';
import { serialStrings } from './serials/strings';
import { slotKey } from './serials/UnitSerialSlots';
import { serialsApi } from './serials/serialsApi';
import type { GateMissing, OrderSerials } from './serials/types';
import VariantImg from '../ui/VariantImg';
import { couponPoolLabel } from '../../../packages/contracts/src/couponPool';
import ServiceTasksSection, { type ServiceTask } from './ServiceTasksSection';
import OrderServicesBlock from '../orders/OrderServicesBlock';
import { orderServicesStrings } from '../orders/orderServicesStrings';
import { formatDate, formatDateTime } from '../orders/format';
import OrderMembershipSection, { type OrderMembershipPurchase } from './OrderMembershipSection';

/** 0235: a filament-kit line names the printer line it is packed with; the membership line is its own kind. */
type PhaseTwoLine = { id: string; kit?: { printer_item_id: string; kit_id: string | null } | null; addon?: { printer_item_id: string } | null; kind?: string; line_kind?: string };
/**
 * The printer line a KIT OR ADD-ON line is packed with (row 364). It used to read the kit only, so an
 * add-on — «تُغلَّف معها» — was listed as a separate line a packer could put in another box.
 */
/**
 * The kit group's caption: «مهرجان الشتاء» — a winter pack by its own name (the server's `kit.title`, e.g.
 * «باقة فلامنت الشتاء ×4»; each line below says its colour), any other kit as the filament kit.
 */
const kitCaption = (first: unknown, loc: (ar: string, en: string, ckb: string) => string): string => {
  const t = (first as { kit?: { title?: { ar?: string; en?: string; ckb?: string } | null } | null } | undefined)?.kit?.title;
  return t?.ar
    ? `${loc(t.ar, t.en || t.ar, t.ckb || t.ar)} — ${loc('تُغلَّف مع الطابعة', 'packed with the printer', 'لەگەڵ پرینتەرەکە دەپێچرێتەوە')}`
    : loc('باقة الفيلامنت — تُغلَّف مع الطابعة', 'Filament kit — packed with the printer', 'پاکێجی فیلامێنت — لەگەڵ پرینتەرەکە دەپێچرێتەوە');
};
const kitParentOf = (it: unknown): string | null => (it as PhaseTwoLine).kit?.printer_item_id ?? (it as PhaseTwoLine).addon?.printer_item_id ?? null;
/**
 * 0242 (phase 4; DECISIONS row 355): how a kit or add-on line's colour was decided, the add-on's
 * printer, and the owner's printer discount already inside its unit price (report-only figures).
 */
type PhaseFourLine = {
  kit?: { color_mode?: 'chosen' | 'random' | null } | null;
  addon?: { printer_item_id: string; addon_id: string; color_mode?: 'chosen' | 'random' | null } | null;
  /** `before_unit_iqd` may be null on a line whose snapshot does not carry it — then no «before» is drawn. */
  printer_discount?: { before_unit_iqd: number | null; discount_unit_iqd: number | null; total_iqd?: number } | null;
};
const isMembershipLine = (it: unknown): boolean => (it as PhaseTwoLine).kind === 'membership' || (it as PhaseTwoLine).line_kind === 'membership';

// The §16 serial / warranty page, opened from a linked slot's serial.
const SerialDetail = React.lazy(() => import('../adminWarranty/serial/SerialDetail'));
// The owner's own supplier links of a pre-order line (docs/SMART_PRICING.md §3.10): his chunk, never a staff member's.
const SupplierLinksPanel = React.lazy(() => import('../adminEstimates/SupplierLinksPanel'));
// «بلا ضمان — لا إرجاع مجاني» and the owner's exception (row 365): loaded only for an order with such a printer.
const ReturnExceptionPanel = React.lazy(() => import('./ReturnExceptionPanel'));

/**
 * The order read since migration 0218 (worker/routes/admin.ts): true while a
 * line sold at an estimated price waits for its final price — the order then
 * stays at «تم استلام الطلب» (trigger T8). Absent from an older server.
 */
type EstimateOrderDetail = AdminOrderDetail & {
  price_estimate_open?: boolean; seller_type?: string; sales_channel?: 'web' | 'pos'; sold_by?: { name: string } | null;
};

/**
 * The order fulfilment screen.
 *
 * The admin list showed an id, a customer, an item count, a total and a
 * status — nothing a person can prepare an order from. This is the screen
 * that answers "what am I packing, where is it going, and what do I write on
 * the receipt", with every value the admin has to retype elsewhere carrying
 * its own copy button.
 *
 * Two tabs in ONE modal: the order, and the conversation about the order.
 * Switching to the chat does not navigate away, so the address and the item
 * list are still there when the admin switches back.
 */
export default function OrderDetailModal({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const { loc, lang, dir } = useLanguage();
  const m = useMotion();
  const [tab, setTab] = useState<'order' | 'stages' | 'chat'>('order');
  const [detail, setDetail] = useState<EstimateOrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const { user } = useAuth();
  const viewerOwner = !!user?.is_owner;
  // The supplier links of a pre-order line are the owner's alone: the server's own hint, fail closed (=== true).
  const ownerCost = user?.can_view_cost === true;
  // «Scan Serial» (0178): the slots live in the order detail and are patched
  // in place by each link, so the blocker, the chips and the slots agree.
  const [serials, setSerials] = useState<OrderSerials | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ key: string; n: number } | null>(null);
  const [serialPage, setSerialPage] = useState<string | null>(null);
  const [serialPageMounted, setSerialPageMounted] = useState(false);
  const s = serialStrings(lang);

  // THE WINDOW OWNS ITS OWN CLOSING, so it can be seen leaving.
  //
  // The admin page mounts this component when a row is tapped and unmounts it
  // the instant `onClose` fires. Handing the parent's `onClose` straight to the
  // close button would therefore rip the window out of the DOM before any exit
  // could run — which is exactly the disappearing-to-nowhere this migration
  // exists to end. So the local `open` flag drives the primitive: closing flips
  // it to false, the panel plays the same path it arrived on in reverse, and
  // only then does the parent get told (which is also when it reloads the
  // list, so the refresh lands after the window is gone rather than under it).
  const [open, setOpen] = useState(true);
  const closing = useRef<number | null>(null);

  const close = useCallback(() => {
    if (closing.current != null) return; // a second tap must not queue a second unmount
    setOpen(false);
    // Long enough for the `sheet` spring the primitive uses at this placement,
    // and short enough that a reduced-motion cross-fade is not left waiting.
    closing.current = window.setTimeout(onClose, m.reduced ? 170 : 340);
  }, [onClose, m.reduced]);

  useEffect(
    () => () => {
      if (closing.current != null) window.clearTimeout(closing.current);
    },
    []
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // `lang`: the two day labels (row 322) are written by the server, in the reader's language.
      const data = await api.get<{ order: EstimateOrderDetail }>(`/api/admin/orders/${orderId}?lang=${lang}`);
      setDetail(data.order);
      setSerials(data.order.serials && data.order.serials.installed ? data.order.serials : null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [orderId, lang]);

  useEffect(() => {
    load();
  }, [load]);

  // Escape closes — a modal that traps the admin on a busy day is worse than
  // no modal. The key listener that used to live here is deleted: `Overlay`
  // owns Escape for every window in the app, and two listeners on the same key
  // would have closed this one twice over.

  /** «اذهب إلى الوحدة»: the order tab, scrolled to that unit's slot, the cursor in it. */
  const goToSerial = useCallback((m: Pick<GateMissing, 'order_item_id' | 'unit_index'>) => {
    setTab('order');
    setFocusRequest((f) => ({ key: slotKey(m), n: (f?.n ?? 0) + 1 }));
  }, []);
  /** Carried out once: a remount of the tab must not scroll to an old unit again (UX review #4). */
  const clearFocusRequest = useCallback(() => setFocusRequest(null), []);
  /** After the gate refused a move: the blocker card should list what the server just counted. */
  const refreshSerials = useCallback(() => {
    void serialsApi
      .view(orderId)
      .then((v) => {
        if (v?.installed) setSerials(v);
      })
      .catch(() => undefined);
  }, [orderId]);
  const serialsListedAbove = !!serials?.installed && !!serials.gate?.applies && (serials.missing?.length ?? 0) > 0;
  const openSerialPage = useCallback((serial: string) => {
    setSerialPageMounted(true);
    setSerialPage(serial);
  }, []);
  /**
   * 0242: the line's phase-4 badges — an add-on packed with its printer, how its colour was
   * decided (the customer's own, or picked by the system from stock), and the price before the
   * owner's printer discount (already inside the unit price; never subtracted again).
   */
  const offerBadges = (it: unknown, grouped = false) => {
    const x = it as PhaseFourLine;
    const mode = x.kit?.color_mode ?? x.addon?.color_mode ?? null;
    // The figure is PER UNIT and says so; a snapshot without it (null) draws no «before» at all.
    const d = x.printer_discount && (x.printer_discount.discount_unit_iqd ?? 0) > 0 && typeof x.printer_discount.before_unit_iqd === 'number' ? x.printer_discount : null;
    const showAddon = !!x.addon && !grouped;
    if (!showAddon && !mode && !d) return null;
    const chip = 'lv-chip [--chip:var(--color-info)] shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold';
    return (
      <span className="mt-1 flex flex-wrap gap-1.5" data-order-item-offer>
        {showAddon ? <span className={chip}>{loc('إضافة مع الطابعة — تُغلَّف معها', 'Add-on — packed with the printer', 'زیادکراو — لەگەڵ پرینتەرەکە دەپێچرێتەوە')}</span> : null}
        {mode === 'chosen' ? <span className={chip} data-order-item-colour-mode="chosen">{loc('لون اختاره الزبون', 'Colour chosen by the customer', 'ڕەنگێک کە کڕیار هەڵیبژاردووە')}</span> : null}
        {mode === 'random' ? <span className={chip} data-order-item-colour-mode="random">{loc('لون عشوائي — اختاره النظام من المخزون', 'Random colour — picked by the system from stock', 'ڕەنگی هەڕەمەکی — سیستەمەکە لە کۆگا هەڵیبژاردووە')}</span> : null}
        {d ? (
          <span className={`${chip} tabular-nums`} data-order-item-price-before>
            {loc('السعر قبل الخصم', 'Price before discount', 'نرخ پێش داشکاندن')} ({loc('للقطعة', 'each', 'بۆ هەر دانەیەک')}): {formatIqd(d.before_unit_iqd as number)}
          </span>
        ) : null}
      </span>
    );
  };
  /** The line's serial progress, for the chip on its card (before delivery only). */
  const serialChip = (itemId: string) => {
    if (!serials?.installed || detail?.status === 'delivered') return null;
    const mine = (serials.slots ?? []).filter((x) => x.order_item_id === itemId);
    if (mine.length === 0) return null;
    const done = mine.filter((x) => x.assignment).length;
    const firstEmpty = mine.find((x) => !x.assignment) ?? mine[0];
    const complete = done === mine.length;
    return (
      <button
        type="button"
        onClick={() => goToSerial(firstEmpty)}
        title={s.chipGoTo}
        aria-label={`${s.chipSerials(done, mine.length)} — ${s.chipGoTo}`}
        // A 32 px pill with a 44 px tap (apple-design §6, UX review #17).
        className={`relative before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] mt-2 inline-flex items-center gap-1.5 min-h-[32px] rounded-full px-2.5 text-[12px] font-semibold tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold ${
          complete ? 'bg-success/10 text-success hover:bg-success/15' : 'bg-surface-selected text-text-secondary hover:text-text-primary'
        }`}
        data-serial-chip={itemId}
      >
        {complete ? <Check className="h-3.5 w-3.5" aria-hidden /> : <ScanLine className="h-3.5 w-3.5" aria-hidden />}
        {s.chipSerials(done, mine.length)}
      </button>
    );
  };

  const addr = detail?.address ?? {};
  const counter = detail?.sales_channel === 'pos';
  const govId = String(addr.governorate ?? '');
  const govLabel = govId ? GOVERNORATE_LABELS[govId]?.[lang === 'en' ? 'en' : lang === 'ckb' ? 'ckb' : 'ar'] ?? govId : '';
  const fin = detail?.financial;
  const pickupMessage = detail ? pickupReceiptMessage(detail, loc) : undefined;
  const collectIqd = collectOnDeliveryIqd(fin, detail?.total_iqd);
  /** 0235: the membership line's own stored total (one line per order). */
  const membershipLineIqd = (detail?.items ?? []).filter(isMembershipLine).reduce((n, it) => n + (Number(it.line_total_iqd) || 0), 0);
  /** «بانتظار تأكيد السعر النهائي» (0218): an estimated line still waits, so the order cannot move yet. */
  const estimateOpen = detail?.price_estimate_open === true;
  // ---- «خدمات الطابعة» (row 364)
  const sv = orderServicesStrings(loc);
  const serviceTasks: ServiceTask[] = detail?.service_tasks ?? [];
  /** «بانتظار الفحص قبل الإرسال»: the hand-over is refused until the inspection task is closed. */
  const inspectionOpen = detail?.inspection_open === true || serviceTasks.some((t) => t.kind === 'inspection' && t.status === 'open');
  const tasksOpen = detail?.service_tasks_open !== false;
  const drawPrizes = new Set(detail?.draw_prize_item_ids ?? []);
  const printerNames: Record<string, string> = Object.fromEntries((detail?.items ?? []).filter((it) => it.services).map((it) => [it.id, it.name]));
  /** «اذهب إلى المهمة»: the order tab, scrolled to «مهام الخدمات». */
  const goToTasks = () => {
    setTab('order');
    window.setTimeout(() => document.getElementById('order-service-tasks')?.scrollIntoView({ block: 'start', behavior: m.reduced ? 'auto' : 'smooth' }), 60);
  };
  const breakdown = fin?.breakdown ?? null;
  const breakdownLabel = (key: OrderBreakdownKey, amount: number): string => {
    switch (key) {
      case 'goods': return loc('البضاعة (الطابعات بسعرها المعلن)', 'Goods (printers at their listed price)', 'کاڵا (پرینتەرەکان بە نرخی ڕاگەیەنراو)');
      case 'printer_services':
        return amount < 0
          ? loc('خدمات الطابعة — السعر يشمل «الاختيار الذكي» واختار الزبون أقل', 'Printer services — the price includes Smart Choice; the customer chose less', 'خزمەتگوزارییەکانی پرینتەر — نرخەکە «هەڵبژاردنی زیرەک»ی تێدایە؛ کڕیار کەمتری هەڵبژارد')
          : amount === 0
            ? loc('خدمات الطابعة — مشمولة في سعر الطابعة', 'Printer services — included in the printer price', 'خزمەتگوزارییەکانی پرینتەر — لە نرخی پرینتەرەکەدا لەخۆگیراون')
            : loc('خدمات الطابعة', 'Printer services', 'خزمەتگوزارییەکانی پرینتەر');
      case 'membership': return loc('العضوية المشتراة مع الطلب', 'Membership bought with the order', 'ئەندامێتیی کڕدراو لەگەڵ داواکارییەکە');
      case 'other_fees': return loc('رسوم أخرى (شحن الطلب المسبق / زيادة البيع المباشر)', 'Other fees (pre-order transport / direct-sale extra)', 'کرێی تر (گواستنەوەی پێش‌داواکاری / زیادەی فرۆشتنی ڕاستەوخۆ)');
      case 'membership_discount': return loc('خصم العضوية', 'Membership discount', 'داشکاندنی ئەندامێتی');
      case 'coupon':
        return (detail?.coupon?.pool?.length ?? 0) > 1
          ? loc(couponPoolLabel(detail!.coupon!.pool!.length, 'ar'), couponPoolLabel(detail!.coupon!.pool!.length, 'en'), couponPoolLabel(detail!.coupon!.pool!.length, 'ckb'))
          : `${loc('كوبون', 'Coupon', 'کۆپۆن')}${breakdown?.coupon?.code ? ` (${breakdown.coupon.code})` : ''}`;
      case 'care_offer': return loc('خصم ليفو كير على قطعة', 'Levo Care part discount', 'داشکاندنی لیڤۆ کێر لەسەر پارچە');
      case 'points': return `${loc('نقاط', 'Points', 'خاڵ')} (${fin?.points_used ?? 0})`;
      case 'printer_delivery':
        return breakdown?.delivery.printer_delivery === 'personal'
          ? loc('توصيل الطابعة إلى المنزل (VIP)', 'Printer home delivery (VIP)', 'گەیاندنی پرینتەر بۆ ماڵەوە (VIP)')
          : loc('توصيل الطابعة إلى المنزل', 'Printer home delivery', 'گەیاندنی پرینتەر بۆ ماڵەوە');
      case 'delivery':
        return (breakdown?.delivery.printer_units ?? 0) > 0
          ? loc('توصيل باقي الطلب', 'Delivery of the rest of the order', 'گەیاندنی پاشماوەی داواکارییەکە')
          : loc('التوصيل', 'Delivery', 'گەیاندن');
      case 'cod_tax': return loc('ضريبة الدفع عند الاستلام', 'Cash on Delivery Tax', 'باجی پارەدان لە کاتی گەیاندن');
      case 'price_adjustment': return loc('تعديل السعر (بموافقة الزبون)', 'Price adjustment (customer-approved)', 'گۆڕینی نرخ (بە پەسەندی کڕیار)');
      default: return loc('فرق غير مفسَّر — راجِع الطلب', 'Unexplained difference — review this order', 'جیاوازیی ڕوون‌نەکراوە — داواکارییەکە پێداچوونەوە بکە');
    }
  };
  const breakdownValue = (key: OrderBreakdownKey, amount: number): string => {
    if ((key === 'delivery' || key === 'printer_delivery') && amount === 0) {
      if (detail?.delivery_method?.id === 'pickup') return loc('استلام من المخزن', 'Store pickup', 'وەرگرتن لە کۆگا');
      return loc('مجاني', 'waived', 'بەخۆڕایی');
    }
    if (amount < 0) return `− ${formatIqd(Math.abs(amount))}`;
    return key === 'price_adjustment' ? `+ ${formatIqd(amount)}` : formatIqd(amount);
  };

  // WHY `Overlay` AND NOT `Sheet`, AND WHY IT STILL RISES FROM THE BOTTOM EDGE.
  //
  // This is the owner's working surface: it is nearly full height, it scrolls
  // internally, and it holds a tab state that a stray gesture must not throw
  // away mid-shift. `Sheet` is the right primitive for something you flick
  // away, but its drag lives on the panel itself, so every downward swipe over
  // the item list or the chat would be arguing with the scroll underneath it,
  // and a lost argument would close the window the admin was reading. So:
  // `Overlay` at `placement="bottom"`, which keeps exactly the geometry this
  // window already had — full-bleed and rising from the bottom edge on a phone,
  // a centred card from `sm:` up — while the only way out stays deliberate
  // (the X, the scrim, Escape). `placement` is also why there is no hardcoded
  // slide direction here: the travel is along the vertical axis, which does not
  // mirror, so nothing has to be re-reasoned for Arabic.
  //
  // The portal that used to be written out by hand below now belongs to the
  // primitive, and for the same reason it was added: the admin page lives
  // inside a scrolling, transformed pane, under which `position: fixed` stops
  // meaning "the viewport" and this window was laid out far below the fold.
  //
  // The old markup carried `role="dialog"` and `aria-modal="true"` with no
  // accessible name at all — the primitive still supplies both, and the title
  // that was already on screen now names the window through `labelledBy`.
  //
  // ITS HEIGHT IS dvh, NOT vh («the exit button on iphone on safari on order
  // admin does not present», owner 2026-11-11). On iOS Safari `vh` measures
  // the screen as if the toolbar had collapsed, and in the admin it never
  // does (the shell scrolls inside itself), so 92vh was taller than what the
  // phone showed. Rising from the bottom edge, the window put its top — this
  // title and the X beside it — above the top of the screen, where nothing
  // scrolls to. `dvh` is the screen as it is. Where a browser has no dvh, the
  // height is dropped and the primitive's cap (src/index.css) is the fallback:
  // the window is as tall as what it holds and never taller than the screen.
  // tests/overlayViewportFit.test.ts.
  return (
    <Overlay
      open={open}
      onClose={close}
      mode="modal"
      placement="bottom"
      labelledBy="order-detail-title"
      z={200}
      testId="order-detail"
      panelClassName="w-full sm:max-w-3xl h-[92dvh] sm:h-[88dvh] flex flex-col overflow-hidden"
    >
      <div data-order-modal className="flex flex-col flex-1 min-h-0">
        {/* ---------------------------------------------------------- header */}
        <div className="shrink-0 border-b border-border-subtle">
          <div className="flex items-center justify-between gap-3 p-4 pb-3">
            <div className="min-w-0">
              <h2 id="order-detail-title" className="text-text-primary font-black text-lg truncate">
                {counter ? loc('بيع من المخزن', 'Warehouse sale', 'فرۆشتن لە کۆگا') : loc('تجهيز الطلب', 'Prepare order', 'ئامادەکردنی داواکاری')}
              </h2>
              <p className="text-[12px] font-mono text-text-muted truncate">{orderId}</p>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label={loc('إغلاق', 'Close', 'داخستن')}
              className="lv-button lv-button-ghost w-11 shrink-0 px-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex px-4 gap-1" role="tablist">
            {([
              ['order', ClipboardList, loc('معلومات الطلب', 'Order', 'زانیاری داواکاری')],
              ['stages', Truck, loc('المراحل', 'Stages', 'قۆناغەکان')],
              ['chat', MessageSquare, loc('المحادثة', 'Chat', 'گفتوگۆ')],
            ] as const).filter(([id]) => !counter || id === 'order').map(([id, Icon, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                data-order-tab={id}
                onClick={() => setTab(id)}
                className={`flex items-center gap-2 px-4 min-h-[44px] rounded-t-xl text-sm font-bold border-b-2 transition-colors ${
                  tab === id
                    ? 'text-text-primary border-text-primary'
                    : 'text-text-secondary border-transparent hover:text-text-primary'
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* ----------------------------------------------------------- body */}
        {loading ? (
          <div className="flex-1 flex items-center justify-center">
            <Spinner size="md" />
          </div>
        ) : error != null ? (
          <div className="p-4">
            <ErrorState error={error} onRetry={load} />
          </div>
        ) : !detail ? null : tab === 'chat' ? (
          <OrderChatPanel orderId={orderId} active customerId={detail.customer.id} customerName={detail.customer.name} focusOnOpen />
        ) : tab === 'stages' ? (
          <div className="flex-1 overflow-y-auto p-4 min-h-0 space-y-4">
            {/* THE GINI GATE, ABOVE THE PATH IT BLOCKS. The server refuses to
                move an unscanned Gini order across the stock boundary, so the
                buttons below would simply keep answering GINI_RECEIPT_REQUIRED
                until the barcode is recorded here. Null on every other payment
                method, so an ordinary order sees nothing extra. */}
            {/* THE PRICE HOLD, above the path it freezes (0140): every move
                below answers PRICE_APPROVAL_PENDING until the customer decides
                or the proposal is withdrawn from the «معلومات الطلب» tab. */}
            {detail.price_hold_id ? (
              <p data-price-hold-note role="status" className="rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-[12.5px] font-bold text-warning">
                {loc(
                  'الطلب بانتظار موافقة الزبون على السعر الجديد — لا يمكن نقله حتى يقرر أو يُسحب الاقتراح.',
                  'This order is waiting for the customer to approve a new price — it cannot move until they decide or the proposal is withdrawn.',
                  'داواکارییەکە چاوەڕێی پەسەندکردنی نرخی نوێیە لەلایەن کڕیارەوە — تا بڕیار نەدات یان پێشنیارەکە نەکشێنرێتەوە ناگوازرێتەوە.'
                )}
              </p>
            ) : estimateOpen ? (
              // THE ESTIMATE GATE, above the path it freezes (0218, trigger T8):
              // every move below answers PRICE_ESTIMATE_UNCONFIRMED until each
              // estimated line is settled from «تأكيد السعر النهائي» in the
              // «معلومات الطلب» tab. While the settlement's own proposal waits
              // on the customer, the hold note above is the true one.
              <p data-price-estimate-note role="status" className="rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-[12.5px] font-bold text-warning">
                {loc(
                  'في الطلب منتجات بسعر تقديري — يبقى في «تم استلام الطلب» ولا يُؤكَّد أو يُجهَّز أو يُشحن حتى يُؤكَّد سعرها النهائي من تبويب «معلومات الطلب».',
                  'This order has items at an estimated price — it stays at “Order received” and cannot be confirmed, prepared or shipped until their final price is confirmed in the “Order” tab.',
                  'ئەم داواکارییە بەرهەمی بە نرخی خەمڵێنراوی تێدایە — لە «داواکاری وەرگیرا» دەمێنێتەوە و پشتڕاست ناکرێتەوە و ئامادە ناکرێت و نانێردرێت تا نرخی کۆتاییان لە بەشی «زانیاری داواکاری» پشتڕاست نەکرێتەوە.'
                )}
              </p>
            ) : null}
            {/* THE INSPECTION HOLD, above the path it blocks (0234; row 364): every hand-over below answers
                INSPECTION_NOT_DONE until the task is closed in «مهام الخدمات» — said here, with the way there. */}
            {inspectionOpen && tasksOpen ? (
              <div data-inspection-hold-note role="status" className="rounded-xl border border-warning/35 bg-warning/10 px-3 py-2">
                <p className="flex items-start gap-2 text-[12.5px] font-bold text-warning">
                  <ClipboardCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span className="min-w-0">
                    {loc(
                      'بانتظار الفحص قبل الإرسال — اشترى الزبون فحصاً كاملاً للطابعة، ولا يُسلَّم الطلب للمندوب أو للزبون قبل إغلاق مهمة الفحص.',
                      'Waiting for the pre-dispatch inspection — the customer bought a full inspection of the printer; the order cannot be handed to the courier or the customer until the inspection task is closed.',
                      'چاوەڕێی پشکنین پێش ناردن — کڕیار پشکنینی تەواوی پرینتەرەکەی کڕیوە؛ تا ئەرکی پشکنین دانەخرێت داواکارییەکە نادرێت بە گەیەنەر یان کڕیار.'
                    )}
                  </span>
                </p>
                <button type="button" onClick={goToTasks} data-go-to-inspection className="lv-button lv-button-secondary lv-button-sm mt-2">
                  {loc('افتح مهمة الفحص', 'Open the inspection task', 'ئەرکی پشکنین بکەرەوە')}
                </button>
              </div>
            ) : null}
            {detail.gini ? (
              <GiniReceiptPanel orderId={orderId} gini={detail.gini} dir={dir} onScanned={load} />
            ) : null}
            {/* §19 THE SERIAL GATE, above the path it blocks — only while the
                owner's gate applies to this order. Null otherwise. */}
            <SerialsBlockerCard serials={serials} onGoTo={goToSerial} />
            {detail.tracking ? (
              // Moving a stage reloads the whole detail, because the move
              // changes the available list, the history and the legacy
              // status underneath — refreshing only the panel would leave
              // the rest of the modal describing the previous state.
              <OrderStagePanel
                pickupMessage={pickupMessage}
                orderId={orderId}
                tracking={detail.tracking}
                dir={dir}
                onMoved={load}
                viewerOwner={viewerOwner}
                onGoToSerial={goToSerial}
                serialsListedAbove={serialsListedAbove}
                onSerialGateRefused={refreshSerials}
              />
            ) : (
              // The tracking block is an enrichment and degrades like the
              // others: an honest note beats a 500 on the whole screen.
              <p className="text-text-secondary text-sm">
                {loc('تعذّر تحميل مراحل هذا الطلب.', 'Stages could not be loaded for this order.', 'قۆناغەکان بار نەکران.')}
              </p>
            )}
            {/* The legacy status dropdown, demoted off the board's rows and
                placed UNDER the path it corrects — and it renders even when
                the tracking enrichment failed, because that is exactly when
                an admin has nothing else to move the order with. */}
            <OrderStatusCorrection
              pickupMessage={pickupMessage}
              orderId={orderId}
              status={detail.status}
              onChanged={load}
              viewerOwner={viewerOwner}
              onGoToSerial={goToSerial}
              serialsListedAbove={serialsListedAbove}
              onSerialGateRefused={refreshSerials}
            />
            {/* The services' work in the order's story (row 364): what was closed, by whom, when. */}
            {serviceTasks.some((t) => t.status === 'done') ? (
              <section data-service-task-log>
                <h3 className="text-[13px] font-bold text-text-secondary mb-2">{loc('سجل مهام الخدمات', 'Service task log', 'تۆماری ئەرکەکانی خزمەتگوزاری')}</h3>
                <ul className="rounded-lg border border-border-subtle divide-y divide-border-subtle">
                  {serviceTasks.filter((t) => t.status === 'done').map((t) => (
                    <li key={t.id} className="px-3 py-2.5 text-[12.5px] text-text-secondary">
                      <span className="block font-bold text-text-primary">
                        {t.kind === 'inspection' ? loc('أُنجز الفحص قبل الإرسال', 'Pre-dispatch inspection done', 'پشکنین پێش ناردن کرا')
                          : t.kind === 'academy' ? loc('حُدِّد موعد الدورة التعليمية', 'Training session arranged', 'کاتی خولی فێرکاری دیاری کرا')
                            : loc('أُنجز التغليف', 'Packaging done', 'پێچانەوە کرا')}
                      </span>
                      <span className="block">{[t.done_by_name, t.done_at ? formatDateTime(t.done_at, lang) : ''].filter(Boolean).join(' · ')}</span>
                      {t.result_note ? <span className="block whitespace-pre-wrap break-words">{t.result_note}</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-6 min-h-0">
            {/* THE TWO DAYS (row 322): the customer's, and — when it is another
                day — the one to pack it and hand it to the courier, which is
                the day the board files it under; and the board's «متأخر» when
                that day has passed (the review). All the server's. */}
            <OrderDaysLine
              deliveryLabel={detail.delivery_day_label}
              prepareLabel={detail.prepare_label}
              lateReason={detail.overdue_reason}
              loc={loc}
            />
            {detail.priority === 1 && (
              <section data-pro-priority className="lv-alert lv-alert-danger p-3.5">
                <div className="flex items-start gap-2.5">
                  <Truck className="mt-0.5 h-4.5 w-4.5 shrink-0 text-petal" aria-hidden="true" />
                  <div>
                    <p className="text-[13px] font-black text-petal">
                      {detail.fulfillment_service === 'pro_priority_12h'
                        ? loc('أولوية PRO — يجب إتمام الخدمة خلال 12 ساعة', 'PRO priority — service due within 12 hours', 'پێشینەیی PRO — خزمەت لە ١٢ کاتژمێردا')
                        : loc('أولوية تجهيز وتوصيل PRO', 'PRO preparation and delivery priority', 'پێشینەیی ئامادەکردن و گەیاندنی PRO')}
                    </p>
                    {detail.priority_due_at && (
                      <p className="mt-0.5 text-[11.5px] text-petal/75">
                        {loc('الموعد الأقصى', 'Deadline', 'کۆتا کات')}: <time dateTime={detail.priority_due_at}>{new Date(detail.priority_due_at).toLocaleString()}</time>
                      </p>
                    )}
                  </div>
                </div>
              </section>
            )}
            {/* ------------------------------------------- what to write down */}
            <section>
              <h3 className="text-[13px] font-bold text-text-secondary mb-2">
                {loc('المبلغ النهائي للوصل', 'Final amount for the receipt', 'کۆی کۆتایی بۆ پسوولە')}
              </h3>
              {/* THE FIGURE THE COURIER COLLECTS, not the order total (owner,
                  2026-09-25: «يجب أن يكون 1732992 بدلا من 1783000»). The total
                  still counts what the wallet (or Gini) already paid, so
                  copying it onto the receipt over-collected every part-prepaid
                  order. `due_on_delivery_iqd` is the stored door amount the
                  sticker, the receipt and the Telegram card already print; it
                  does not move when a collection is recorded, so the sheet
                  still reads right after delivery. Orders loaded without the
                  financial block fall back to the total. */}
              {/* The method rides beside the label (owner: «المتبقي عند التسليم
                  (توصيل عادي)» / «(توصيل شخصي)») — the courier company and the
                  shop's own driver collect on different sheets. */}
              {counter ? (
                <CopyField
                  label={loc('المقبوض نقدًا', 'Cash received', 'پارەی وەرگیراو')}
                  value={String(detail.total_iqd)}
                  emphasis
                  mono
                />
              ) : (
                <CopyField
                  label={loc('المتبقي عند التسليم', 'Outstanding on delivery', 'ماوە لە گەیاندن')}
                  value={String(collectIqd)}
                  hint={<DeliveryMethodBadge method={detail.delivery_method} lang={lang} />}
                  emphasis
                  mono
                />
              )}
              <p data-collect-note className="text-[12px] text-text-muted mt-1.5">
                {formatIqd(collectIqd)}
                {collectIqd !== detail.total_iqd && (
                  <>
                    {' · '}
                    {loc('الإجمالي', 'Total', 'کۆی گشتی')}: {formatIqd(detail.total_iqd)}
                  </>
                )}
                {fin && (fin.bnpl_due_iqd ?? 0) > 0 && (
                  <>
                    {' · '}
                    {loc('ممّول عبر BNPL', 'financed through BNPL', 'بە BNPL دارایی کراوە')}: {formatIqd(fin.bnpl_due_iqd ?? 0)}
                  </>
                )}
              </p>
              {/* A GINI ORDER WITH A MEMBERSHIP (owner ruling 2026-11-17): Gini
                  finances the goods only; the membership charge is inside the
                  figure above and is collected in CASH — by the courier with the
                  delivery fee, or at the counter on a store pickup. The
                  membership starts only once that collection is recorded. */}
              {detail.gini && collectIqd > 0 && membershipLineIqd > 0 && (
                <p data-collect-membership className="text-[12px] font-bold text-warning mt-1">
                  {loc(
                    `يشمل العضوية (${formatIqd(membershipLineIqd)}) — تُحصَّل نقداً عند التسليم أو عند الاستلام من المخزن، لا يموّلها جني. تبدأ العضوية بعد تسجيل التحصيل.`,
                    `Includes the membership (${formatIqd(membershipLineIqd)}) — collected in cash at the door or at store pickup, not financed by Gini. The membership starts once the collection is recorded.`,
                    `ئەندامێتییەکە لەخۆدەگرێت (${formatIqd(membershipLineIqd)}) — بە نەختینە لە کاتی گەیاندن یان لە کاتی وەرگرتن لە فرۆشگا وەردەگیرێت، جینی پارەی نادات. ئەندامێتی دوای تۆمارکردنی وەرگرتنەکە دەست پێدەکات.`
                  )}
                </p>
              )}
              {/* An estimated line's final price may still move this figure
                  (0218), so the sheet says so before anyone copies it onto a
                  receipt — the order cannot ship before it is settled anyway. */}
              {estimateOpen && (
                <p data-collect-estimate className="text-[12px] font-bold text-warning mt-1">
                  {loc(
                    'المبلغ تقديري حتى يُؤكَّد السعر النهائي.',
                    'This amount is an estimate until the final price is confirmed.',
                    'ئەم بڕە خەمڵێنراوە تا نرخی کۆتایی پشتڕاست دەکرێتەوە.'
                  )}
                </p>
              )}

              {/* The breakdown is collapsed by default: the number above is
                  what goes on the receipt, and everything below explains how
                  it got there. */}
              {fin && (
                <>
                  <button
                    type="button"
                    data-breakdown-toggle
                    aria-expanded={showBreakdown}
                    onClick={() => setShowBreakdown((v) => !v)}
                    className="mt-3 flex items-center gap-1.5 min-h-[44px] text-[13px] font-bold text-text-secondary hover:text-text-primary transition-colors"
                  >
                    <ChevronDown className={`w-4 h-4 transition-transform ${showBreakdown ? 'rotate-180' : ''}`} />
                    {loc('تفاصيل السعر', 'Price details', 'وردەکاری نرخ')}
                  </button>
                  {showBreakdown && (
                    <dl data-breakdown className="mt-2 rounded-lg border border-border-subtle divide-y divide-border-subtle">
                      {/* EVERY PART NAMED, ADDING UP TO THE TOTAL (row 364): the server's own rows
                          (worker/lib/orderBreakdown.ts) — goods, the printer's services, the membership bought,
                          the member's discount, the code, the Levo Care part discount, delivery. An older
                          server sends none and the rows it always sent are drawn instead. */}
                      {breakdown ? (
                        <>
                          {breakdown.rows.map((r, i) => (
                            <React.Fragment key={r.key}>
                              {/* The subtotal sits where the charges end and the discounts begin. */}
                              {i > 0 && ['goods', 'printer_services', 'membership', 'other_fees'].includes(breakdown.rows[i - 1].key) && !['goods', 'printer_services', 'membership', 'other_fees'].includes(r.key) && (
                                <Row label={loc('المجموع الفرعي', 'Subtotal', 'کۆی بەشەکی')} value={formatIqd(breakdown.subtotal_iqd)} />
                              )}
                              <Row
                                label={breakdownLabel(r.key, r.amount_iqd)}
                                value={breakdownValue(r.key, r.amount_iqd)}
                                tone={r.amount_iqd < 0 ? 'down' : undefined}
                                rowKey={r.key}
                              />
                            </React.Fragment>
                          ))}
                        </>
                      ) : (
                        <>
                      <Row label={loc('البضاعة', 'Merchandise', 'کاڵا')} value={formatIqd(fin.merchandise_iqd)} />
                      {fin.fees_iqd > 0 && (
                        <Row
                          label={loc('رسوم (زيادة البيع المباشر/شحن مسبق/ضمان)', 'Fees (Direct Sale Extra / transport / warranty)', 'کرێ (زیادەی فرۆشتنی ڕاستەوخۆ/گواستنەوە/گەرەنتی)')}
                          value={formatIqd(fin.fees_iqd)}
                        />
                      )}
                      <Row label={loc('المجموع الفرعي', 'Subtotal', 'کۆی بەشەکی')} value={formatIqd(fin.subtotal_iqd)} />
                      {fin.coupon_discount_iqd > 0 && (
                        <Row
                          label={
                            (detail.coupon?.pool?.length ?? 0) > 1
                              ? loc(couponPoolLabel(detail.coupon!.pool!.length, 'ar'), couponPoolLabel(detail.coupon!.pool!.length, 'en'), couponPoolLabel(detail.coupon!.pool!.length, 'ckb'))
                              : `${loc('كوبون', 'Coupon', 'کۆپۆن')}${detail.coupon?.code ? ` (${detail.coupon.code})` : ''}`
                          }
                          value={`− ${formatIqd(fin.coupon_discount_iqd)}`}
                          tone="down"
                        />
                      )}
                      {fin.points_used > 0 && (
                        <Row
                          label={`${loc('نقاط', 'Points', 'خاڵ')} (${fin.points_used})`}
                          value={`− ${formatIqd(fin.points_value_iqd)}`}
                          tone="down"
                        />
                      )}
                      <Row
                        label={loc('التوصيل', 'Delivery', 'گەیاندن')}
                        value={fin.delivery_waived ? loc('مجاني', 'waived', 'بەخۆڕایی') : formatIqd(fin.shipping_iqd)}
                      />
                      {(fin.price_adjustment_iqd ?? 0) !== 0 && (
                        <Row
                          label={loc('تعديل السعر (بموافقة الزبون)', 'Price adjustment (customer-approved)', 'گۆڕینی نرخ (بە پەسەندی کڕیار)')}
                          value={`${(fin.price_adjustment_iqd ?? 0) > 0 ? '+' : '−'} ${formatIqd(Math.abs(fin.price_adjustment_iqd ?? 0))}`}
                        />
                      )}
                      {fin.cod_tax_iqd > 0 && (
                        <Row
                          label={loc('ضريبة الدفع عند الاستلام', 'Cash on Delivery Tax', 'باجی پارەدان لە کاتی گەیاندن')}
                          value={formatIqd(fin.cod_tax_iqd)}
                        />
                      )}
                        </>
                      )}
                      {/* THE TOTAL CLOSES THE SUM (row 364): the rows above add up to it. What follows is not part
                          of it — the tier in force, and how the total is paid (the wallet is a payment, not a discount). */}
                      <Row label={loc('الإجمالي', 'Total', 'کۆی گشتی')} value={formatIqd(fin.total_iqd)} strong />
                      {detail.membership_tier_snapshot && detail.membership_tier_snapshot !== 'free' && (
                        <Row
                          label={loc('العضوية وقت الطلب', 'Membership at order time', 'ئەندامێتی لە کاتی داواکاری')}
                          value={String(detail.membership_tier_snapshot).toUpperCase()}
                        />
                      )}
                      {fin.wallet_applied_iqd > 0 && (
                        <Row
                          label={loc('مدفوع من المحفظة', 'Paid from wallet', 'لە جزدان دراوە')}
                          value={`− ${formatIqd(fin.wallet_applied_iqd)}`}
                          tone="down"
                        />
                      )}
                      <Row
                        label={loc('المتبقي عند التسليم', 'Outstanding on delivery', 'ماوە لە گەیاندن')}
                        value={formatIqd(fin.outstanding_iqd)}
                        strong
                      />
                    </dl>
                  )}
                </>
              )}
            </section>

            {/* «تعديل السعر النهائي» (0140): propose a new total the customer
                must approve, or see / withdraw the open proposal. Reloads the
                detail on change, because the hold freezes the stage panel.
                While estimated lines wait (0218) it shows «تأكيد السعر
                النهائي» (EstimateConfirmPanel) in place of the free proposal:
                per line the estimate, today's price and the final, customer
                prices only — any admin reads it, a financial admin acts. */}
            <PriceAdjustPanel orderId={orderId} onChanged={load} />

            {/* -------------------------------------------------- the customer */}
            <section>
              <h3 className="text-[13px] font-bold text-text-secondary mb-2">
                {loc('العميل والعنوان', 'Customer and address', 'کڕیار و ناونیشان')}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {/* The name copies ALONE — it goes in its own box on a courier form. */}
                <CopyField label={loc('الاسم', 'Name', 'ناو')} value={String(addr.name || detail.customer.name || '')} />
                {counter && <CopyField label={loc('موظف المبيعات', 'Sold by', 'فرۆشیار')} value={detail.sold_by?.name ?? ''} />}
                {/* The local form a courier types — 07…, never +964 (localPhone.ts). */}
                <CopyField label={loc('الرقم', 'Phone', 'ژمارە')} value={localIraqiPhone(String(addr.phone ?? ''))} mono />
                <CopyField label={loc('المحافظة', 'Governorate', 'پارێزگا')} value={govLabel} />
                <CopyField label={loc('المنطقة', 'Area', 'ناوچە')} value={String(addr.area ?? '')} />
                <div className="sm:col-span-2">
                  <CopyField
                    label={loc('أقرب نقطة دالة', 'Nearest landmark', 'نزیکترین نیشانە')}
                    value={String(addr.landmark ?? '')}
                  />
                </div>
                <div className="sm:col-span-2">
                  <CopyField
                    label={loc('الملاحظات', 'Notes', 'تێبینی')}
                    value={String(addr.notes ?? '')}
                    multiline
                  />
                </div>
                {/* The original free-text line. Every address saved before
                    migration 0026 has ONLY this — nothing was parsed out of
                    it, because guessing would produce confident, wrong data
                    on a real parcel. */}
                {!!addr.address && (
                  <div className="sm:col-span-2">
                    <CopyField
                      label={loc('العنوان كما كتبه العميل', 'Address as the customer wrote it', 'ناونیشان وەک کڕیار نووسیویەتی')}
                      value={String(addr.address)}
                      multiline
                    />
                  </div>
                )}
              </div>
              {!govId && !addr.area && (
                <p className="text-[12px] text-warning mt-2">
                  {loc(
                    'هذا العنوان محفوظ قبل فصل المحافظة والمنطقة — المتاح هو النص الكامل أعلاه. سيملأ العميل الحقول عند أول تعديل للعنوان.',
                    'This address was saved before the governorate and area were separate fields — the full text above is what exists. The customer fills them in the next time they edit it.',
                    'ئەم ناونیشانە پێش جیاکردنەوەی پارێزگا و ناوچە پاشەکەوت کراوە — دەقی تەواو لە سەرەوە ئەوەیە کە هەیە.'
                  )}
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                {detail.customer.account_phone && (
                  <CopyField
                    label={loc('رقم الحساب (قد يختلف)', 'Account phone (may differ)', 'ژمارەی هەژمار')}
                    value={localIraqiPhone(detail.customer.account_phone)}
                    mono
                  />
                )}
                {detail.customer.email && (
                  <CopyField label={loc('البريد', 'Email', 'ئیمەیل')} value={detail.customer.email} />
                )}
              </div>
            </section>

            {/* ----------------------------------------------------- the goods */}
            <section>
              <h3 className="text-[13px] font-bold text-text-secondary mb-2">
                {loc('المنتجات', 'Items', 'بەرهەمەکان')}
              </h3>
              {/* A membership gift is not a line: it costs the customer 0 IQD
                  and is a PACKING instruction, so it sits above the items
                  where whoever fills the box will read it. */}
              {detail.membership_gift && (
                <div
                  className="mb-2 lv-alert lv-alert-success text-text-primary"
                  data-admin="order-gift"
                >
                  <p className="text-[12.5px] font-semibold">
                    {loc('يُرفَق مع الشحنة — هدية عضوية', 'Ships with the parcel — membership gift', 'لەگەڵ پاکەتەکە — دیاری ئەندامێتی')}
                  </p>
                  <p className="text-[12px] text-text-secondary mt-0.5">
                    {detail.membership_gift_product
                      ? loc(
                          detail.membership_gift_product.name_ar || detail.membership_gift.label_ar || detail.membership_gift_product.name || '',
                          detail.membership_gift_product.name || detail.membership_gift_product.name_ar || detail.membership_gift.label_ar || '',
                          detail.membership_gift_product.name_ku || detail.membership_gift_product.name_ar || detail.membership_gift.label_ar || ''
                        )
                      : detail.membership_gift.label_ar || loc('هدية العضوية', 'Membership gift', 'دیاریی ئەندامێتی')}
                    {' — '}{sv.gift}
                    {detail.membership_gift.qty > 1 && ` × ${detail.membership_gift.qty}`}
                  </p>
                </div>
              )}
              <ul className="space-y-2">
                {detail.items.map((it) => {
                  // A kit line is drawn under its printer (below), not as a line of its own.
                  const parentId = kitParentOf(it);
                  if (parentId && detail.items.some((x) => x.id === parentId)) return null;
                  const attachedLines = detail.items.filter((x) => kitParentOf(x) === it.id);
                  const kitLines = attachedLines.filter((x) => !x.addon);
                  const addonLines = attachedLines.filter((x) => !!x.addon);
                  const units = detail.units.filter((u) => u.order_item_id === it.id);
                  return (
                    <li
                      key={it.id}
                      data-order-item
                      className="flex flex-wrap gap-3 rounded-xl border border-border-subtle bg-surface p-3 sm:p-4 min-w-0"
                    >
                      <div className="w-14 h-14 shrink-0 rounded-lg bg-black/50 overflow-hidden flex items-center justify-center">
                        {it.image ? (
                          <VariantImg sizes="56px" src={it.image} alt="" width={56} height={56} loading="lazy" decoding="async" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                        ) : (
                          <Package className="w-5 h-5 text-text-muted" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-text-primary font-bold text-sm leading-relaxed break-words">{it.name}</p>
                        {isMembershipLine(it) && (
                          <p className="text-[11px] text-text-muted mt-1" data-order-item-membership={it.id}>
                            {loc('عضوية — ليست منتجاً يُغلَّف، ولا تُرجع بعد بدئها', 'Membership — not packed, not returnable once started', 'ئەندامێتی — ناپێچرێتەوە، دوای دەستپێکردن ناگەڕێندرێتەوە')}
                          </p>
                        )}
                        <p className="text-[12px] text-text-secondary mt-1">
                          <span className="font-bold text-text-primary">×{it.qty}</span>
                          {' · '}
                          {formatIqd(it.unit_price_iqd)}
                          {' · '}
                          <span className="text-text-secondary">{formatIqd(it.line_total_iqd)}</span>
                        </p>
                        {/* WHAT KIND OF LINE THIS IS, in words (row 364): a gift costs 0 and still ships; the
                            Levo Care draw's prize is named; a Levo Care part offer is named — never «كوبون». */}
                        {it.is_gift ? (
                          <span className="mt-1 flex flex-wrap items-center gap-1.5" data-order-item-gift={drawPrizes.has(it.id) ? 'care_draw' : 'gift'}>
                            <span className="lv-chip [--chip:var(--color-gold)] inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold">
                              <Gift className="h-3 w-3 shrink-0" aria-hidden />
                              {drawPrizes.has(it.id) ? sv.drawPrize : sv.gift}
                            </span>
                            <span className="text-[11px] text-text-secondary">{sv.giftShips}</span>
                          </span>
                        ) : null}
                        {it.care_offer && it.care_offer.discount_iqd > 0 ? (
                          <p className="mt-1 text-[12px] font-bold text-success" data-order-item-care-offer={it.id}>{sv.careOfferLine(formatIqd(it.care_offer.discount_iqd))}</p>
                        ) : null}
                        {offerBadges(it)}
                        {/* Sold at an estimated price (0218): where its final price stands. */}
                        {it.price_estimate && (
                          <span className="mt-2 flex" data-order-item-estimate={it.id}>
                            <EstimateLineChip state={it.price_estimate.state} labelled />
                          </span>
                        )}
                        {serialChip(it.id)}
                        {units.length > 0 && (
                          <p className="text-[11px] text-text-muted mt-1">
                            {loc('وحدات مسلسلة', 'Serialized units', 'یەکە ژمارەدارەکان')}: {units.length}
                            {units.some((u) => u.serial) &&
                              ` — ${units.map((u) => u.serial).filter(Boolean).join(', ')}`}
                          </p>
                        )}
                        {/* THE PICK, ON THE SCREEN STAFF READ WHEN PACKING
                            (§8.2). Admins see it from the first second, with a
                            "not yet revealed to the customer" chip — an
                            allocation that reached the API and stopped there
                            would leave the justification for admin access
                            unimplemented. */}
                        {it.mystery && (
                          <MysteryReveal mystery={it.mystery} cover={it.image} viewer="admin" />
                        )}
                      </div>
                      <div className="shrink-0 self-start rounded-lg bg-surface-selected px-3 py-2 text-center">
                        <span className="block text-[11px] text-text-secondary">{loc('العدد', 'Qty', 'ژمارە')}</span>
                        <span className="block text-xl font-black text-text-primary tabular-nums">{it.qty}</span>
                      </div>
                      {/* Keep the immutable checkout description intact: older
                          orders store option and colour in one snapshot. A
                          guessed split, or today's product names, can cause
                          the wrong item to be packed. */}
                      {it.variant && <div className="w-full min-w-0"><PackingSelection value={it.variant} /></div>}
                      {/* «خدمات الطابعة» (row 364): what this box needs, the cover bought, the fees — per printer. */}
                      {it.services ? (
                        <OrderServicesBlock
                          services={it.services}
                          qty={it.qty}
                          audience="admin"
                          loc={loc}
                          money={formatIqd}
                          formatDay={(iso) => formatDate(iso, lang)}
                          tasks={serviceTasks.filter((t) => t.order_item_id === it.id)}
                        />
                      ) : null}
                      {/* A printer sold through the services WITHOUT a warranty is not in the customer's return flow
                          (row 365): the fact, and the owner's exception for a legal right or damage on arrival. */}
                      {it.services && it.services.warranty_months === 0 ? (
                        <React.Suspense fallback={null}>
                          <ReturnExceptionPanel orderItemId={it.id} qty={it.qty} delivered={detail.status === 'delivered'} viewerOwner={viewerOwner} loc={loc} lang={lang} />
                        </React.Suspense>
                      ) : null}
                      {/* «اطلبها من المورّد»: the owner's supplier links of the exact SKU a pre-order line bought —
                          its own chunk and route, never drawn for staff, and never inside the price panels any
                          admin reads (EstimateConfirmPanel, PriceAdjustPanel, PreorderOriginsPanel). */}
                      {ownerCost && detail.shipping_type !== 'direct' && it.product_id && !it.is_gift && !it.bundle && (
                        <div className="w-full min-w-0" data-order-item-supplier-links={it.id}>
                          <React.Suspense fallback={null}>
                            <SupplierLinksPanel productId={it.product_id} scope={it.selection ? { order_selection: it.selection } : null} variant="strip" context="order" />
                          </React.Suspense>
                        </div>
                      )}
                      {/* THE BOX, AS THE PERSON PACKING IT SEES IT
                          (docs/BUNDLES_MYSTERY.md §6.3). A bundle's parts are
                          grouped UNDER their parent rather than listed as N
                          ungrouped zero-price rows: this is the screen staff
                          read while packing, and "one bundle" plus an
                          indented parts list is what is actually in the
                          carton. */}
                      {it.bundle && it.bundle.components.length > 0 && (
                        <ul className="w-full min-w-0 border-s-2 border-border-subtle ps-3 space-y-3" data-order-bundle={it.id}>
                          {it.bundle.components.map((k) => (
                            <li key={k.order_item_id} className="text-[12px] text-text-secondary flex items-baseline gap-2">
                              <span className="font-bold text-text-primary tabular-nums shrink-0">×{k.qty}</span>
                              <span className="min-w-0 flex-1 break-words">
                                {k.name}
                                {k.variant && <PackingSelection value={k.variant} />}
                                {serialChip(k.order_item_id)}
                              </span>
                            </li>
                            ))}
                          </ul>
                        )}
                      {/* 0235 / 0242 (row 364): EVERYTHING THAT GOES IN THE BOX WITH THIS PRINTER — the owner's
                          filament kit and the add-ons, each under its own caption, grouped under the printer. */}
                      {attachedLines.length > 0 && (
                        <div className="w-full min-w-0 border-s-2 border-border-subtle ps-3 space-y-3" data-order-kit={it.id}>
                          <p className="flex items-center gap-1.5 text-[12.5px] font-black text-text-primary">
                            <Package className="h-4 w-4 shrink-0 text-text-secondary" aria-hidden />
                            {sv.packedWith}
                          </p>
                          {([['kit', kitLines, kitCaption(kitLines[0], loc)], ['addon', addonLines, sv.addons]] as const).map(([kind, lines, caption]) =>
                            lines.length === 0 ? null : (
                              <div key={kind} data-order-attached={kind}>
                                <p className="text-[12px] font-bold text-text-secondary mb-1">{caption}</p>
                                <ul className="space-y-3">
                                  {lines.map((k) => (
                                    <li key={k.id} className="text-[12px] text-text-secondary flex items-baseline gap-2" data-order-kit-line={k.id}>
                                      <span className="font-bold text-text-primary tabular-nums shrink-0">×{k.qty}</span>
                                      <span className="min-w-0 flex-1 break-words">
                                        <span className="font-bold text-text-primary">{k.name}</span>
                                        {k.variant && <PackingSelection value={k.variant} />}
                                        {offerBadges(k, true)}
                                        {serialChip(k.id)}
                                      </span>
                                      <span className="shrink-0 tabular-nums">{formatIqd(k.line_total_iqd)}</span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>

            {/* «مهام الخدمات» (0234): packing, inspection (blocks the hand-over), Academy — directly under the
                goods they are about (row 364), in the reader's language, with who closed each. */}
            <ServiceTasksSection
              tasks={serviceTasks}
              open={tasksOpen}
              printerNames={printerNames}
              onChanged={(tasks) => setDetail((d) => (d ? { ...d, service_tasks: tasks, inspection_open: tasks.some((t) => t.kind === 'inspection' && t.status === 'open') } : d))}
            />

            <InventoryOriginsPanel key={`inventory-origins-${orderId}`} orderId={orderId} revision={serials} />
            {detail.shipping_type !== 'direct' && <PreorderOriginsPanel key={`preorder-origins-${orderId}`} orderId={orderId} />}

            {/* The warranty paper is issued PER DEVICE, so it sits directly
                under the goods it belongs to rather than in the print bar:
                each unit needs its serial typed before anything can be
                generated, and that is data entry, not printing. */}
            <WarrantySection
              orderId={orderId}
              serials={serials}
              orderStatus={detail.status}
              viewerOwner={viewerOwner}
              onSerialsChanged={setSerials}
              onOpenSerial={openSerialPage}
              focusRequest={focusRequest}
              onFocusHandled={clearFocusRequest}
            />

            {/* «العضوية مع الطلب» (0235): pending until delivered and paid, then final; blocked waits for a person. */}
            <OrderMembershipSection
              orderId={orderId}
              viewerOwner={viewerOwner}
              purchases={((detail as { membership_purchases?: OrderMembershipPurchase[] }).membership_purchases) ?? []}
              onChanged={() => void load()}
            />

            {detail.admin_note && (
              <section>
                <h3 className="text-[13px] font-bold text-text-secondary mb-2">
                  {loc('ملاحظة الإدارة', 'Admin note', 'تێبینی بەڕێوەبەر')}
                </h3>
                <p className="text-sm text-text-secondary whitespace-pre-wrap lv-well rounded-md p-3">
                  {detail.admin_note}
                </p>
              </section>
            )}
          </div>
        )}

        {/* --------------------------------------------------- printing bar
            Opened in a NEW TAB with ?print=1, which fires the browser's own
            print dialog on load. That dialog is the only route a web page has
            to a printer — there is no API that opens a USB or network
            receipt printer directly — and the pages carry `@page` rules for
            the right roll, so the shop is not asked to pick A4 and scale it.

            Kept out of the chat tab: a print button beside a conversation is
            a mis-tap waiting to happen. */}
        {!loading && error == null && detail && tab === 'order' && (
          <div
            data-order-print-bar
            className="shrink-0 border-t border-border-subtle bg-surface-raised px-4 py-3 flex flex-wrap gap-2"
          >
            {([
              ['receipt', `/api/admin/orders/${orderId}/receipt?print=1`, Receipt,
                loc('وصل الشراء', 'Purchase receipt', 'پسوولەی کڕین'), false],
              ['warranty', `/api/admin/orders/${orderId}/warranty-receipt?print=1`, ShieldCheck,
                loc('وصل الضمان', 'Warranty receipt', 'پسوولەی گەرەنتی'), true],
              ['label', `/api/admin/orders/${orderId}/label?print=1`, Tag,
                loc('ستيكر التوصيل', 'Delivery label', 'ستیکەری گەیاندن'), false],
            ] as const).filter(([id]) => !counter || id !== 'label').map(([id, href, Icon, label, deviceOnly]) => (
              <a
                key={id}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                data-print={id}
                // The warranty slip is offered on every order because whether
                // an order HAS warranted units is a server-side question the
                // panel cannot answer from what it was sent — and the route
                // refuses with a message rather than printing a blank form.
                title={deviceOnly ? loc('للأجهزة التي لها ضمان', 'For devices under warranty', 'بۆ ئامێرە گەرەنتیدارەکان') : undefined}
                className="lv-button lv-button-secondary"
              >
                <Icon className="w-4 h-4" aria-hidden />
                {label}
              </a>
            ))}
          </div>
        )}
      </div>
      {serialPageMounted && (
        <React.Suspense fallback={null}>
          <SerialDetail serial={serialPage} onClose={() => setSerialPage(null)} />
        </React.Suspense>
      )}
    </Overlay>
  );
}

function PackingSelection({ value }: { value: string }) {
  const { loc } = useLanguage();
  if (!value.trim()) return null;
  return (
    <span data-packing-selection className="mt-2 block rounded-lg border border-border-subtle bg-surface-selected px-3 py-2.5">
      <span className="block text-[11px] font-medium text-text-secondary mb-1">
        {loc('الخيار واللون المطلوبان', 'Selected option and colour', 'هەڵبژاردە و ڕەنگی داواکراو')}
      </span>
      <bdi dir="auto" className="block whitespace-pre-wrap break-words text-[15px] leading-relaxed font-bold text-text-primary">{value}</bdi>
    </span>
  );
}

function Row({
  label,
  value,
  tone,
  strong,
  rowKey,
}: {
  label: string;
  value: string;
  tone?: 'down';
  strong?: boolean;
  /** The breakdown part this row is (row 364), for tests and the harness. */
  rowKey?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 px-3 py-2.5 min-w-0" data-breakdown-row={rowKey}>
      {/* The label WRAPS: «خدمات الطابعة — السعر يشمل…» cut to an ellipsis on a phone is the part a packer needs. */}
      <dt className={`text-[13px] leading-relaxed min-w-0 break-words ${strong ? 'text-text-primary font-bold' : 'text-text-secondary'}`}>{label}</dt>
      <dd
        className={`text-[13px] shrink-0 tabular-nums ${
          tone === 'down' ? 'text-success' : strong ? 'text-text-primary font-black' : 'text-text-primary'
        }`}
      >
        {value}
      </dd>
    </div>
  );
}
