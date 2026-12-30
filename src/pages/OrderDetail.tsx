import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, FileText, Star, CheckCircle2, ShieldCheck, ExternalLink, ChevronRight, Landmark, Truck, MessageSquare, Repeat, Gift, Zap } from 'lucide-react';
import { useLanguage } from '../LanguageContext';
import { useWallet } from '../WalletContext';
import { useWinterPerk } from '../hooks/useWinterEvent';
import { activeEventFrom } from '../../packages/pricing/src/winterEvent';
import { WINTER_FREE, WinterWaived } from '../components/winter/WinterStrike';
import { api, orderItemUsdBase } from '../lib/api';
import Note from '../components/ui/Note';
import BundleContents from '../components/bundles/BundleContents';
import MysteryReveal from '../components/offers/MysteryReveal';
import type { ApiOrder, OrderTrackingPublic, OrderUnitPublic } from '../lib/api';
import { TabStrip, TabPanels } from '../components/ui/Tabs';
import { classifyError, ErrorState, NotFoundState } from '../components/ui/AsyncStates';
import { Skeleton, SkeletonGroup } from '../components/ui/Skeleton';
import SafeImage from '../components/ui/SafeImage';
import { IconButton } from '../components/ui/Button';
import CopyField from '../components/adminOrders/CopyField';
import OrderTracker from '../components/OrderTracker';
import ReturnsSection from '../components/returns/ReturnsSection';
import StatusHairline from '../components/orders/StatusHairline';
import PaymentBreakdown from '../components/orders/PaymentBreakdown';
import OrderUnits from '../components/orders/OrderUnits';
import ReorderButton from '../components/orders/ReorderButton';
import PriceProtection from '../components/orders/PriceProtection';
import SupportActions from '../components/orders/SupportActions';
import CancelOrderSheet from '../components/orders/CancelOrderSheet';
import ReviewSheet from '../components/orders/ReviewSheet';
import DeliveryDayPicker from '../components/orders/DeliveryDayPicker';
import StoreReceipt from '../components/orders/StoreReceipt';
import PriceApprovalCard from '../components/orders/PriceApprovalCard';
import ChunkBoundary from '../components/ChunkBoundary';
import { apiRefusal } from '../lib/refusalStrings';
import { asLang, countItems, formatDate, itemCountLabel, monthsLabel, orderPillLabel, statusStyle } from '../components/orders/format';
import { pairedUsd, useMoney } from '../CurrencyContext';
import type { Claim } from '../components/warranty/types';
import VariantImg from '../components/ui/VariantImg';
import { OfferSaving } from '../components/ui/OfferBadge';

/** Its own chunk: only an order with a printer that has parts draws it. */
const MaintenanceShelf = React.lazy(() => import('../components/product/MaintenanceShelf'));
/** Its own chunk: only a store order asks for its purchased files. */
const OrderFiles = React.lazy(() => import('../components/orders/OrderFiles'));
/**
 * «بانتظار تأكيد السعر النهائي» (docs/SMART_PRICING.md §5.3, §6.4; WP11): the
 * banner of an order bought at an estimated price and each estimated line's
 * state — one lazy chunk with the contract's words, fetched only for an order
 * whose lines carry `price_estimate`.
 */
const EstimateStatusCard = React.lazy(() => import('../components/orders/EstimateStatusCard'));
const EstimateLineChip = React.lazy(() => import('../components/orders/EstimateStatusCard').then((m) => ({ default: m.EstimateLineChip })));
/**
 * «خدمات الطابعة» (DECISIONS row 364): what the customer bought with a printer — warranty until…, Levo Care
 * until…, packaging, inspection, training, home delivery or pickup. Its own chunk: fetched only by an
 * order that holds a serviced printer.
 */
const OrderServicesBlock = React.lazy(() => import('../components/orders/OrderServicesBlock'));
/** Stage 2 (DECISIONS row 373): the printer's pre-shipping inspection report — its own chunk, only for an inspected printer. */
const InspectionReport = React.lazy(() => import('../components/orders/InspectionReport'));

/**
 * ONE order, everything the customer can know or do about it.
 *
 * Three requests run together: the order (§5 money view included), its
 * tracking path (labels resolved server-side) and its serialized units. The
 * order decides the page — 404 is "not found", 401 is "sign in" — while the
 * other two fail on their own without taking the page with them.
 *
 * The tab lives in the URL (?tab=) so a link into "Payment & points" lands
 * there, and Back returns to the list, not to the previous tab.
 */

type Tab = 'tracking' | 'items' | 'payment' | 'support';
const TABS: Tab[] = ['tracking', 'items', 'payment', 'support'];
const EMPTY_SET: ReadonlySet<string> = new Set<string>();

function parseTab(raw: string | null): Tab {
  return raw === 'items' || raw === 'payment' || raw === 'support' ? raw : 'tracking';
}

const STRINGS = {
  ar: {
    title: 'تفاصيل الطلب',
    back: 'رجوع إلى الطلبات',
    orderNo: 'رقم الطلب',
    placed: 'تاريخ الطلب',
    quickBuy: 'تم إنشاؤه بالشراء السريع',
    total: 'المجموع',
    priority12h: 'طلب PRO مؤهل للتجهيز والتوصيل خلال 12 ساعة',
    priority: 'طلب PRO بأولوية التجهيز والتوصيل',
    tabsLabel: 'أقسام الطلب',
    tabs: { tracking: 'التتبع', items: 'المنتجات', payment: 'الدفع والنقاط', support: 'الدعم' } as Record<Tab, string>,
    trackingNo: 'رقم التتبع',
    unitsFailed: 'تعذر تحميل الأجهزة والضمان لهذا الطلب.',
    rate: 'قيّم هذا المنتج',
    reviewed: 'تم التقييم',
    warrantyCentre: 'مركز الضمان',
    invoice: 'عرض / طباعة الفاتورة',
    financialUnavailable: 'ملخص الدفع غير متاح لهذا الطلب.',
    transport: { air: 'شحن جوي', sea: 'شحن بحري', land: 'شحن بري' } as Record<string, string>,
    warrantyMonths: (n: number) => `ضمان ${n} شهرًا`,
    // The extension frozen at checkout: "+12 months (24 in total)" — the
    // total is the snapshot's, never re-added here.
    warrantyExtended: (ext: string, total: string | null) =>
      total ? `ضمان ممدد +${ext} (الإجمالي ${total})` : `ضمان ممدد +${ext}`,
    codDirectPricing: 'سُعِّر كبيع مباشر (الدفع عند الاستلام)',
    printerNote: (v: string) => `عند طلب توصيل الطابعات إلى المنزل يُدفع ${v} لكل طابعة مقدماً من المحفظة.`,
    giniAwaiting: 'لم يُؤكَّد هذا الطلب بعد: يجب مسح باركود الاستلام في تطبيق جني أولاً.',
    giniHold: (d: string) => `إذا لم يتم المسح حتى ${d} يُلغى الطلب تلقائيًا.`,
    giniNo: 'رقم الطلب في تطبيق جني',
    giniExpired: 'انتهت مهلة هذا الطلب قبل مسح باركود الاستلام وأُلغي. يمكنك إنشاء طلب جديد.',
    cancelledNotice: 'أُلغي الطلب.',
    reviewThanks: 'شكرًا — مراجعتك بانتظار الاعتماد.',
    linkedNotice: 'تم ربط الجهاز بحسابك.',
    dayChanged: 'تم تغيير يوم التوصيل.',
    dayFailed: 'تعذّر تغيير يوم التوصيل.',
    notFoundBack: 'رجوع إلى الطلبات',
    claimThread: 'محادثة مطالبة الضمان',
    claimNewReply: 'رد جديد',
    /** The community store this order came from (merchant platform V2, A6). */
    fromStore: (store: string) => `طلبك من ${store}`,
    openStore: 'زيارة المتجر',
  },
  en: {
    title: 'Order details',
    back: 'Back to orders',
    orderNo: 'Order number',
    placed: 'Placed',
    quickBuy: 'Placed with Quick Buy',
    total: 'Total',
    priority12h: 'PRO order eligible for preparation and delivery within 12 hours',
    priority: 'PRO order with preparation and delivery priority',
    tabsLabel: 'Order sections',
    tabs: { tracking: 'Tracking', items: 'Items', payment: 'Payment & points', support: 'Support' } as Record<Tab, string>,
    trackingNo: 'Tracking number',
    unitsFailed: 'The devices and warranty for this order could not be loaded.',
    rate: 'Rate this product',
    reviewed: 'Reviewed',
    warrantyCentre: 'Warranty centre',
    invoice: 'View / print invoice',
    financialUnavailable: 'The payment summary is not available for this order.',
    transport: { air: 'Air freight', sea: 'Sea freight', land: 'Land freight' } as Record<string, string>,
    warrantyMonths: (n: number) => `${n}-month warranty`,
    warrantyExtended: (ext: string, total: string | null) =>
      total ? `Extended warranty +${ext} (${total} in total)` : `Extended warranty +${ext}`,
    codDirectPricing: 'Priced as a direct sale (cash on delivery)',
    printerNote: (v: string) => `When home delivery is requested for printers, ${v} per printer is paid in advance from your wallet.`,
    giniAwaiting: 'This order is not confirmed yet: the receipt barcode has to be scanned in the Gini app first.',
    giniHold: (d: string) => `If it is not scanned by ${d}, the order is cancelled automatically.`,
    giniNo: 'Gini app order number',
    giniExpired: 'The hold ran out before the receipt barcode was scanned, and the order was cancelled. You can place a new one.',
    cancelledNotice: 'The order was cancelled.',
    reviewThanks: 'Thank you — your review is awaiting approval.',
    linkedNotice: 'The device is now linked to your account.',
    dayChanged: 'The delivery day was changed.',
    dayFailed: 'The delivery day could not be changed.',
    notFoundBack: 'Back to orders',
    claimThread: 'Warranty claim conversation',
    claimNewReply: 'New reply',
    fromStore: (store: string) => `Your order from ${store}`,
    openStore: 'Visit the store',
  },
  ckb: {
    title: 'وردەکاری داواکاری',
    back: 'گەڕانەوە بۆ داواکارییەکان',
    orderNo: 'ژمارەی داواکاری',
    placed: 'بەرواری داواکاری',
    quickBuy: 'بە کڕینی خێرا دروستکراوە',
    total: 'کۆی گشتی',
    priority12h: 'داواکاری PRO ی گونجاو بۆ ئامادەکردن و گەیاندن لە ١٢ کاتژمێردا',
    priority: 'داواکاری PRO بە پێشینەیی ئامادەکردن و گەیاندن',
    tabsLabel: 'بەشەکانی داواکاری',
    tabs: { tracking: 'بەدواداچوون', items: 'کاڵاکان', payment: 'پارەدان و خاڵ', support: 'پشتگیری' } as Record<Tab, string>,
    trackingNo: 'ژمارەی بەدواداچوون',
    unitsFailed: 'ئامێرەکان و گەرەنتی ئەم داواکارییە بار نەکران.',
    rate: 'ئەم کاڵایە هەڵبسەنگێنە',
    reviewed: 'هەڵسەنگێنراوە',
    warrantyCentre: 'ناوەندی گەرەنتی',
    invoice: 'بینین / چاپکردنی پسوڵە',
    financialUnavailable: 'کورتەی پارەدان بۆ ئەم داواکارییە بەردەست نییە.',
    transport: { air: 'گواستنەوەی ئاسمانی', sea: 'گواستنەوەی دەریایی', land: 'گواستنەوەی وشکانی' } as Record<string, string>,
    warrantyMonths: (n: number) => `گەرەنتی ${n} مانگ`,
    warrantyExtended: (ext: string, total: string | null) =>
      total ? `گەرەنتی درێژکراوە +${ext} (کۆی گشتی ${total})` : `گەرەنتی درێژکراوە +${ext}`,
    codDirectPricing: 'وەک فرۆشتنی ڕاستەوخۆ نرخ کراوە (پارەدان لە کاتی گەیاندن)',
    printerNote: (v: string) => `کاتێک گەیاندنی پرینتەر بۆ ماڵەوە داوا دەکرێت، بۆ هەر پرینتەرێک ${v} پێشوەخت لە جزدانەکەتەوە دەدرێت.`,
    giniAwaiting: 'ئەم داواکارییە هێشتا پەسەند نەکراوە: پێویستە سەرەتا باڕکۆدی وەرگرتن لە ئەپی جینی سکان بکرێت.',
    giniHold: (d: string) => `ئەگەر تا ${d} سکان نەکرێت، داواکارییەکە خۆکارانە هەڵدەوەشێتەوە.`,
    giniNo: 'ژمارەی داواکاری لە ئەپی جینی',
    giniExpired: 'ماوەکە بەسەرچوو پێش ئەوەی باڕکۆدی وەرگرتن سکان بکرێت و داواکارییەکە هەڵوەشێندرایەوە. دەتوانیت داواکارییەکی نوێ بکەیت.',
    cancelledNotice: 'داواکارییەکە هەڵوەشێنرایەوە.',
    reviewThanks: 'سوپاس — پێداچوونەوەکەت چاوەڕێی پەسەندکردنە.',
    linkedNotice: 'ئامێرەکە بە هەژمارەکەت بەسترا.',
    dayChanged: 'ڕۆژی گەیاندن گۆڕدرا.',
    dayFailed: 'ڕۆژی گەیاندن نەگۆڕدرا.',
    notFoundBack: 'گەڕانەوە بۆ داواکارییەکان',
    claimThread: 'گفتوگۆی داواکاری گەرەنتی',
    claimNewReply: 'وەڵامی نوێ',
    fromStore: (store: string) => `داواکاریەکەت لە ${store}`,
    openStore: 'سەردانی فرۆشگا بکە',
  },
};

/**
 * THE STORE STRIP (A6): the shop this order came from, one tap back to it.
 * Only what the storefront shows anyway — logo, name, address; the merchant's
 * row never reaches this page. An absolute address is the store's own host.
 */
function OrderStoreStrip({ store, label, cta }: { store: NonNullable<ApiOrder['store']>; label: string; cta: string }) {
  const cls =
    'flex items-center gap-3 rounded-2xl border border-border-subtle bg-surface px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const inner = (
    <>
      {store.logo_url ? (
        <VariantImg sizes="36px" src={store.logo_url} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
      ) : (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-muted" aria-hidden="true">
          <Truck className="h-4 w-4" />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-text-primary" dir="auto">
        {label}
      </span>
      <span className="shrink-0 text-[12px] font-semibold text-gold">{cta}</span>
      <ChevronRight className="h-4 w-4 shrink-0 text-text-muted rtl:rotate-180" aria-hidden="true" />
    </>
  );
  return store.url.startsWith('/') ? (
    <Link to={store.url} className={cls} data-order-store={store.slug}>
      {inner}
    </Link>
  ) : (
    <a href={store.url} className={cls} data-order-store={store.slug}>
      {inner}
    </a>
  );
}

function DetailSkeleton() {
  return (
    <SkeletonGroup className="flex flex-col gap-4">
      <div aria-hidden="true" className="lv-surface p-4">
        <div className="flex items-center justify-between">
          <Skeleton className="h-6 w-24 rounded-full" />
          <Skeleton className="h-3 w-28" />
        </div>
        <Skeleton className="h-14 w-full rounded-xl mt-3" />
        <div className="flex items-end justify-between mt-3">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
      <div aria-hidden="true" className="flex gap-2 border-b border-border-subtle pb-2">
        <Skeleton className="h-6 flex-1" />
        <Skeleton className="h-6 flex-1" />
        <Skeleton className="h-6 flex-1" />
        <Skeleton className="h-6 flex-1" />
      </div>
      <div aria-hidden="true" className="lv-surface p-4 flex flex-col gap-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-52" />
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-4 w-44" />
      </div>
    </SkeletonGroup>
  );
}

const TILE =
  'lv-surface flex items-center gap-3 px-4 min-h-[52px] hover:bg-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

export default function OrderDetail() {
  const { money, usdTotal, usdWith } = useMoney();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { lang, dir, loc } = useLanguage();
  const s = STRINGS[asLang(lang)];
  // The printer home-delivery note amount, the owner's setting. null = no
  // note; the figure is never invented and never enters a total.
  const { settings } = useWallet();
  // «مهرجان الشتاء» (DECISIONS row 386): no advance is asked while it runs — and none was asked of an
  // order placed while it ran (judged below from the order's own date), so neither is told about one.
  const winterNoAdvance = useWinterPerk('noPrinterAdvance');
  const printerAdvanceIqd = (() => {
    const n = settings?.printerHomeDeliveryNoteIqd;
    return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
  })();
  const printerNoteIqd = winterNoAdvance ? null : printerAdvanceIqd;

  const tab = useMemo(() => parseTab(new URLSearchParams(location.search).get('tab')), [location.search]);
  const setTab = (t: Tab) =>
    navigate(`/orders/${encodeURIComponent(id)}${t === 'tracking' ? '' : `?tab=${t}`}`, { replace: true });

  const [order, setOrder] = useState<ApiOrder | null>(null);
  const loadSequence = React.useRef(0);
  const [orderError, setOrderError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [tracking, setTracking] = useState<OrderTrackingPublic | null>(null);
  const [units, setUnits] = useState<OrderUnitPublic[] | null>(null);
  const [unitsFailed, setUnitsFailed] = useState(false);
  const [reviewed, setReviewed] = useState<ReadonlySet<string> | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewItem, setReviewItem] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  /**
   * THE DAY THE CUSTOMER JUST TAPPED, ahead of the server confirming it.
   *
   * `undefined` means "follow the order", which is the resting state; a string
   * or `null` is a pick in flight. Apple's first rule of a fluid interface is
   * response — a chip that stays unpressed until a round trip completes reads
   * as a dead control, and the customer taps it again. On a refusal this goes
   * straight back to `undefined`, because the server's answer is the only one.
   */
  const [dayPick, setDayPick] = useState<string | null | undefined>(undefined);
  const [daySaving, setDaySaving] = useState(false);
  const [dayError, setDayError] = useState('');

  /**
   * `quiet` RELOADS WITHOUT REPLACING THE SCREEN WITH A SKELETON. A day change
   * is a one-field edit on a page the customer is looking at; swapping the
   * whole detail for the loading skeleton after a chip tap loses their scroll
   * position and reads as a navigation. The noisy form stays the default —
   * cancelling an order really does change the whole page.
   */
  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    const request = ++loadSequence.current;
    if (!opts?.quiet) setLoading(true);
    setOrderError(null);
    const [o, t, u] = await Promise.allSettled([
      // `?lang=` because the order carries server-written words — the delivery
      // day chips («الخميس ١٦ تشرين الأول») among them. Without it the route
      // answered in Arabic to a Sorani and an English reader alike.
      api.get<{ order: ApiOrder }>(`/api/orders/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`),
      api.get<OrderTrackingPublic>(`/api/orders/${encodeURIComponent(id)}/tracking?lang=${encodeURIComponent(lang)}`),
      api.get<{ units: OrderUnitPublic[] }>(`/api/orders/${encodeURIComponent(id)}/units`),
    ]);
    if (request !== loadSequence.current) return;
    if (o.status === 'fulfilled') setOrder(o.value.order);
    else {
      setOrder(null);
      setOrderError(o.reason);
    }
    // The tracker fetches for itself when this failed — its own retry path.
    setTracking(t.status === 'fulfilled' ? t.value : null);
    if (u.status === 'fulfilled') {
      setUnits(u.value.units || []);
      setUnitsFailed(false);
    } else {
      setUnits(null);
      setUnitsFailed(true);
    }
    setLoading(false);
  }, [id, lang]);

  useEffect(() => {
    load();
  }, [load]);

  const delivered = order?.status === 'delivered';
  useEffect(() => {
    if (!delivered) return;
    let alive = true;
    api
      .get<{ reviews: Array<{ product_id: string | null }> }>('/api/reviews/mine')
      .then((r) => alive && setReviewed(new Set((r.reviews || []).map((x) => x.product_id).filter((x): x is string => !!x))))
      .catch(() => alive && setReviewed(null));
    return () => {
      alive = false;
    };
  }, [delivered]);

  /**
   * «استبدل هذا الجهاز» — only on a line the SERVER says can be traded in
   * (a delivered LEVONIS device of this customer, not already traded, no return
   * case). The list is the trade-in wizard's own first step, so the link opens
   * it on exactly this unit; a failed fetch shows no link rather than a guess.
   */
  const [tradeable, setTradeable] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (!delivered) return;
    let alive = true;
    api
      .get<{ units: Array<{ order_item_id: string; unit_index: number; available: boolean }> }>('/api/trade-in/eligible')
      .then((r) => {
        if (!alive) return;
        const m = new Map<string, number>();
        for (const u of r.units || []) if (u.available && !m.has(u.order_item_id)) m.set(u.order_item_id, u.unit_index);
        setTradeable(m);
      })
      .catch(() => alive && setTradeable(new Map()));
    return () => {
      alive = false;
    };
  }, [delivered]);

  /**
   * THE WARRANTY CONVERSATIONS ABOUT THIS ORDER'S DEVICES. A customer who
   * filed a claim on a printer from this order looks for it HERE, on the
   * order — «عند الضغط على مطالباتي في الطلبات تفتح المحادثة» — and found only
   * a generic «مركز الضمان» tile. Each claim on one of these units is now its
   * own row that opens the thread (`/warranty?claim=…`, the page opens it),
   * marked when the warranty team has written since the customer last looked.
   * The customer's own claims list is the source; nothing is inferred here.
   */
  const [orderClaims, setOrderClaims] = useState<Claim[]>([]);
  const unitKey = (units ?? []).map((u) => u.unit_id).join(',');
  useEffect(() => {
    if (!unitKey) {
      setOrderClaims([]);
      return;
    }
    const ids = new Set(unitKey.split(','));
    let alive = true;
    api
      .get<{ claims: Claim[] }>('/api/devices/claims')
      .then((r) => alive && setOrderClaims((r.claims || []).filter((cl) => !!cl.unit_id && ids.has(cl.unit_id)).slice(0, 5)))
      .catch(() => alive && setOrderClaims([]));
    return () => {
      alive = false;
    };
  }, [unitKey]);

  const unitsByItem = useMemo(() => {
    const m = new Map<string, OrderUnitPublic[]>();
    for (const u of units ?? []) {
      const list = m.get(u.order_item_id);
      if (list) list.push(u);
      else m.set(u.order_item_id, [u]);
    }
    return m;
  }, [units]);

  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate('/orders');
  };

  const markLinked = (unitId: string) => {
    setUnits((prev) => prev?.map((u) => (u.unit_id === unitId ? { ...u, linked: 'mine' as const } : u)) ?? prev);
    setNotice(s.linkedNotice);
  };

  const onCancelled = () => {
    setCancelOpen(false);
    setNotice(s.cancelledNotice);
    load();
  };

  const onReviewSubmitted = (productId: string) => {
    setReviewed((prev) => new Set([...(prev ?? []), productId]));
    setNotice(s.reviewThanks);
  };

  /**
   * «يستطيع اختيار وتغيير يوم التوصيل في أي وقت يريد» — one PATCH, then the
   * order is re-read rather than patched in place.
   *
   * RE-READING IS THE POINT. The day is not the only thing that moves with it:
   * `delivery_day_changed_at` and the counter move too, and the route can
   * refuse with `DELIVERY_DAY_RACED` when the admin created the courier
   * shipment in the same second this screen was deciding. A screen that
   * believed its own optimistic value would keep showing a day the row does
   * not hold.
   */
  const onPickDay = async (day: string | null) => {
    if (daySaving) return;
    setDayPick(day);
    setDaySaving(true);
    setDayError('');
    try {
      await api.patch(`/api/orders/${encodeURIComponent(id)}/delivery-date`, { date: day });
      setNotice(s.dayChanged);
      await load({ quiet: true });
      setDayPick(undefined);
    } catch (err) {
      setDayPick(undefined);
      setDayError(apiRefusal(err, asLang(lang), s.dayFailed));
    } finally {
      setDaySaving(false);
    }
  };

  // The pill names the CURRENT stage in the server's words when the tracker
  // loaded; the six-value legacy label is the fallback, never a guess.
  const pillLabel = orderPillLabel(lang, order, tracking?.steps);
  const notFound = orderError !== null && classifyError(orderError) === 'not-found';
  // The total in dollars (DECISIONS row 248): Σ the lines' frozen dollar prices, plus one conversion of the
  // rest at today's display rate (delivery, fees, points, lines sold before the dollar was frozen).
  const orderTotalUsd = order
    ? usdTotal(order.total_iqd, order.items.flatMap((it) => orderItemUsdBase(it)?.line ?? []))
    : null;
  /** Some line was sold at an estimated price (0218; `items[].price_estimate`): only then is the estimate chunk fetched. */
  const estimated = !!order && order.items.some((it) => !!it.price_estimate);

  return (
    <div className="w-full pb-24 text-text-secondary min-h-screen">
      <div className="sticky top-0 z-40 bg-canvas border-b border-border-subtle">
        <div className="px-4 py-2 flex items-center gap-3">
          <IconButton
            variant="secondary"
            onClick={goBack}
            label={s.back}
            icon={dir === 'rtl' ? <ArrowRight className="w-5 h-5" aria-hidden="true" /> : <ArrowLeft className="w-5 h-5" aria-hidden="true" />}
          />
          <div className="min-w-0 flex-1">
            <h1 className="text-text-primary font-bold text-lg truncate">{s.title}</h1>
            <p dir="ltr" className="text-[11.5px] text-text-muted truncate text-start">
              {id}
            </p>
          </div>
        </div>
      </div>

      <div className="p-4 max-w-2xl mx-auto flex flex-col gap-4">
        <p
          role="status"
          aria-live="polite"
          className={notice ? 'lv-alert lv-alert-success text-[12.5px] text-text-primary' : 'sr-only'}
        >
          {notice}
        </p>

        {loading || (order && order.id !== id) ? (
          <DetailSkeleton />
        ) : notFound ? (
          <NotFoundState onBack={() => navigate('/orders')} />
        ) : orderError !== null ? (
          <ErrorState error={orderError} onRetry={load} />
        ) : order ? (
          <>
            {/* «مطلوب موافقتك على السعر الجديد» (0140) — first, because nothing
                else about the order moves until it is answered. */}
            <PriceApprovalCard
              order={order}
              onDecided={async (msg) => {
                setNotice(msg);
                await load({ quiet: true });
              }}
            />
            {/* «سعر تقديري» (0218, §6.4): while a line's final price is open, proposed or rejected the order waits
                at «تم الاستلام» — the banner says so, says it can still be cancelled, and offers «تواصل معنا» with
                this order. It draws nothing once every line is settled, and never repeats the approval card's
                question: while that card asks, only the cancel line and «تواصل معنا» stay. */}
            {estimated && (
              <ChunkBoundary compact>
                <React.Suspense fallback={null}>
                  <EstimateStatusCard order={order} />
                </React.Suspense>
              </ChunkBoundary>
            )}
            {/* The store this order came from (A6), before the summary: on a
                store order it is the first thing a customer wants to know. */}
            {order.store && <OrderStoreStrip store={order.store} label={s.fromStore(order.store.name)} cta={s.openStore} />}
            {/* Summary */}
            <section
              data-order-summary={order.id}
              className="lv-surface relative overflow-hidden p-4"
            >
              <StatusHairline progress={order.progress} cancelled={order.status === 'cancelled'} />
              <div className="flex items-center justify-between gap-3">
                <span
                  data-order-pill
                  className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-bold ${statusStyle(order.status)}`}
                >
                  {pillLabel}
                </span>
                <p className="text-[12px] text-text-muted truncate">
                  {s.placed}: <time dateTime={order.created_at}>{formatDate(order.created_at, lang)}</time>
                </p>
              </div>
              {/* §13: after its 30 minutes a Quick Buy order is an ordinary order; this only says how it was placed. */}
              {order.order_kind === 'quick_buy' && (
                <p data-order-quick-buy className="mt-2 inline-flex items-center gap-1 rounded px-2 py-0.5 w-max bg-gold/10 text-gold text-[11px] font-bold">
                  <Zap className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {s.quickBuy}
                </p>
              )}
              <div className="mt-3">
                <CopyField label={s.orderNo} value={order.id} mono />
              </div>
              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <p className="text-[11px] text-text-muted">{s.total}</p>
                  <p className="text-gold font-bold text-[17px] tabular-nums">{money(order.total_iqd, orderTotalUsd)}</p>
                </div>
                <p className="text-[12px] text-text-muted text-end">
                  {itemCountLabel(countItems(order.items, order.item_count), lang)}
                  {tracking?.shipping_type_label && <span className="block text-text-muted">{tracking.shipping_type_label}</span>}
                </p>
              </div>
              {order.refundable_iqd != null && (
                <div className="mt-3 border-t border-border-subtle pt-3 text-[12.5px] text-text-secondary">
                  <p>{loc('المدفوع عبر ليفو', 'Paid through Levo')} <bdi>{money(order.wallet_applied_iqd)}</bdi></p>
                  {order.status !== 'cancelled' && order.due_on_delivery_iqd > 0 && (
                    <p>{loc('المتبقي للتاجر عند الاستلام', 'Due to merchant on receipt')} <bdi>{money(order.due_on_delivery_iqd)}</bdi></p>
                  )}
                  {order.wallet_applied_iqd > 0 ? (
                    <p>
                      {loc('صافي الاسترداد عند الإلغاء', 'Net refund on cancellation')} <bdi>{money(order.refundable_iqd)}</bdi>
                      {' · '}{loc('العمولة المخصومة', 'Commission retained')} <bdi>{money(order.refund_fee_iqd ?? 0)}</bdi>
                    </p>
                  ) : (
                    <p>{loc('الدفع المباشر للتاجر خارج ضمان ليفو.', 'Levo cannot refund direct payments to the merchant.')}</p>
                  )}
                </div>
              )}
              {/*
                «ملاحظه مهمه للمستخدم ان الطلب لم يتم تاكيده الا بعد طلب من
                تطبيق جني وتاكيد مسح باركود الاستلام» — SAID HERE TOO.

                The checkout's success screen carried this warning and nothing
                else did, so a customer who closed that screen lost the only
                notice that a twenty-four hour clock was running against their
                order. This page is where they come back to, and the pill above
                says «قيد المراجعة» — true of every pending order and only half
                true of this one.

                Drawn off the SERVER's `gini.state`, never off a payment label:
                the state is what the sweep and the confirm gate both read.

                BUT NOT ON A CANCELLED ORDER. Only the expiry sweep ever writes
                `gini_state='expired'`; a customer pressing Cancel — `can_cancel`
                is true for any pending order, so this is the ordinary path, not
                an edge case — and an admin cancelling by hand both flip
                `status` and leave the state at 'awaiting_receipt' for ever.
                Without this test the «ملغي» pill and «امسح الباركود وإلا يُلغى
                الطلب غدًا» sit one under the other, telling the customer to go
                and act on an order that no longer exists.

                The status test lives HERE and not in `orderPublic`, because
                mapping cancelled → 'expired' server-side would make the box
                below assert the hold ran out — which is false for an order
                somebody cancelled on purpose, and it is the sentence the
                customer would then read. The genuine sweep case still renders
                exactly as before.
              */}
              {order.status !== 'cancelled' && order.gini && order.gini.state === 'awaiting_receipt' && (
                <div data-gini-awaiting className="lv-alert lv-alert-warning mt-3 flex items-start gap-2 text-[12px] text-text-primary">
                  <Landmark className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    <span className="font-bold">{s.giniAwaiting}</span>
                    {order.gini.hold_until && (
                      <span className="mt-0.5 block font-normal text-text-secondary">
                        {s.giniHold(formatDate(order.gini.hold_until, lang))}
                      </span>
                    )}
                    {order.gini.order_no && (
                      <span className="mt-0.5 block font-normal text-text-secondary">
                        {s.giniNo}: <span dir="ltr" className="font-mono">{order.gini.order_no}</span>
                      </span>
                    )}
                  </span>
                </div>
              )}
              {order.gini && order.gini.state === 'expired' && (
                <div data-gini-expired className="lv-alert mt-3 flex items-start gap-2 text-[12px] text-text-secondary">
                  <Landmark className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{s.giniExpired}</span>
                </div>
              )}
              {order.priority === 1 && (
                <div data-pro-priority className="mt-3 flex items-start gap-2 rounded-xl border border-crimson/35 bg-crimson/10 px-3 py-2 text-[12px] font-bold text-petal">
                  <Truck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {order.fulfillment_service === 'pro_priority_12h' ? s.priority12h : s.priority}
                    {order.priority_due_at && <time dateTime={order.priority_due_at} className="mt-0.5 block font-normal text-petal/75">{new Date(order.priority_due_at).toLocaleString()}</time>}
                  </span>
                </div>
              )}
              {/* A delivered community-store order: «استلمت طلبي», and the
                  date it counts as received on its own (null elsewhere). */}
              <StoreReceipt
                order={order}
                onConfirmed={(msg) => {
                  setNotice(msg);
                  void load({ quiet: true });
                }}
              />
            </section>

            {/* «ملفاتك» — the files this store order paid for, reachable even
                when the shop's own pages are not public (push 1.4). Draws
                nothing while loading, when empty, or on a failed read. */}
            {order.store && order.status !== 'cancelled' && (
              <React.Suspense fallback={null}>
                <OrderFiles orderId={order.id} />
              </React.Suspense>
            )}

            <TabStrip
              items={TABS.map((t) => ({ id: t, label: s.tabs[t] }))}
              value={tab}
              onChange={(t) => setTab(t as Tab)}
              group="order-detail"
              indicatorClassName="bg-gold"
              activeClassName="text-gold font-bold"
              idleClassName="text-text-secondary hover:text-text-primary"
              label={s.tabsLabel}
              className="border-b border-border-subtle"
            />

            <TabPanels value={tab} order={TABS}>
              {tab === 'tracking' && (
                <div className="flex flex-col gap-3">
                  {/* A cancelled order goes nowhere: it says so, instead of a path stopped at its first step. */}
                  {order.status === 'cancelled' ? (
                    <p data-order-cancelled className="lv-alert lv-alert-danger text-[13px] font-medium text-text-primary">
                      {s.cancelledNotice}
                    </p>
                  ) : (
                    <OrderTracker orderId={order.id} lang={lang} tracking={tracking} showTrackingNo={false} />
                  )}
                  {/*
                    THE DAY SITS IN THE TRACKING TAB, directly under the
                    tracker. This is the tab the customer already opened to ask
                    "when", so the answer and the one control that changes it
                    belong in the same column of the same screen. The summary
                    card above the tabs is money, the order number and the PRO
                    strip — a day chooser there would compete with the total for
                    the first thing the eye lands on.
                  */}
                  {order.delivery_date && (
                    <DeliveryDayPicker
                      days={order.delivery_date.days}
                      selected={dayPick === undefined ? order.delivery_date.selected : dayPick}
                      canChange={order.delivery_date.can_change}
                      reason={order.delivery_date.reason}
                      onPick={onPickDay}
                    />
                  )}
                  {dayError && (
                    <p role="alert" className="lv-alert lv-alert-danger text-[12.5px] leading-[1.6] text-text-secondary">
                      {dayError}
                    </p>
                  )}
                  {!!order.sibling_deliveries?.length && (
                    <section className="lv-surface p-3" data-sibling-deliveries>
                      <h2 className="text-[13px] font-semibold text-text-primary">
                        {loc('تتبّع بقية طلبات هذه السلة', 'Track other orders from this checkout', 'بەدواداچوونی داواکارییەکانی تری ئەم سەبەتەیە')}
                      </h2>
                      <ul className="mt-1 divide-y divide-border-subtle">
                        {order.sibling_deliveries.map((sibling) => (
                          <li key={sibling.id}>
                            <Link to={`/orders/${encodeURIComponent(sibling.id)}`}
                              className="flex min-h-11 items-center gap-2 text-[12.5px] text-text-primary">
                              <Truck aria-hidden className="size-4 shrink-0 text-gold" />
                              <bdi className="min-w-0 flex-1 truncate">{sibling.store_name}</bdi>
                              <bdi dir="ltr" className="shrink-0 text-text-secondary">{sibling.id}</bdi>
                              <ChevronRight aria-hidden className="size-4 shrink-0 rtl:rotate-180" />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {(tracking?.tracking_no || order.tracking_no) && (
                    <CopyField label={s.trackingNo} value={String(tracking?.tracking_no || order.tracking_no)} mono />
                  )}
                </div>
              )}

              {tab === 'items' && (
                <div className="flex flex-col gap-3">
                  <ul className="lv-surface divide-y divide-border-subtle" data-order-items>
                    {order.items.map((it) => {
                      const itemUnits = unitsByItem.get(it.id) ?? [];
                      const reviewedThis = !!it.product_id && !!reviewed?.has(it.product_id);
                      const unitPrice = it.pricing?.unit_subtotal_iqd ?? it.unit_price_iqd;
                      // The line's dollars, frozen when it sold (DECISIONS row 248); null = converted at today's rate.
                      // A warranty on top is converted once; the struck price is paired with the applied price.
                      const lineBase = orderItemUsdBase(it);
                      const lineUsd = lineBase
                        ? { unit: usdWith(Number(unitPrice) || 0, lineBase.unit), line: usdWith(it.line_total_iqd, lineBase.line) }
                        : null;
                      const struckShown = typeof it.pricing?.offer_before_iqd === 'number' && it.pricing.offer_before_iqd > 0;
                      const offerPair = pairedUsd(lineBase?.appliedUnit, it.pricing?.offer_before_usd_cents, struckShown);
                      const offerUsd =
                        struckShown && offerPair.struck === null ? { price: null, struck: null } : { price: lineUsd?.unit ?? null, struck: offerPair.struck };
                      const extras: string[] = [];
                      const months = it.warranty?.duration_months;
                      if (it.warranty && typeof months === 'number' && months > 0) {
                        // An EXTENSION is "+N months", with the total the
                        // checkout froze beside it — printing the extension's
                        // months as the whole warranty misled the customer.
                        if (it.warranty.duration_kind === 'extension') {
                          const total = it.warranty.total_months;
                          extras.push(
                            s.warrantyExtended(
                              monthsLabel(months, lang),
                              typeof total === 'number' && total > 0 ? monthsLabel(total, lang) : null
                            )
                          );
                        } else {
                          extras.push(s.warrantyMonths(months));
                        }
                      }
                      // 0242 (phase 4): a kit or add-on line packed with its printer says so, how its colour was
                      // decided, and — when no struck offer price says it already — its price before the owner's discount.
                      const attached = it as unknown as {
                        kit?: { color_mode?: string | null; title?: { ar?: string; en?: string; ckb?: string } | null } | null;
                        addon?: { color_mode?: string | null } | null;
                        printer_discount?: { before_unit_iqd: number; discount_unit_iqd: number } | null;
                      };
                      if (attached.addon) extras.push(loc('إضافة مع الطابعة', 'Add-on with the printer', 'زیادکراو لەگەڵ پرینتەرەکە'));
                      // «مهرجان الشتاء»: a winter-pack spool says the pack's own name (the server's `kit.title`).
                      else if (attached.kit?.title?.ar) extras.push(loc(attached.kit.title.ar, attached.kit.title.en || attached.kit.title.ar, attached.kit.title.ckb || attached.kit.title.ar));
                      else if (attached.kit) extras.push(loc('ضمن باقة الفيلامنت', 'Part of the filament kit', 'بەشێک لە پاکێجی فیلامێنت'));
                      const colourMode = attached.kit?.color_mode ?? attached.addon?.color_mode;
                      if (colourMode === 'chosen') extras.push(loc('لون اخترته', 'Your chosen colour', 'ڕەنگی هەڵبژاردەی خۆت'));
                      else if (colourMode === 'random') extras.push(loc('لون عشوائي', 'Random colour', 'ڕەنگی هەڕەمەکی'));
                      const pd = attached.printer_discount;
                      // A snapshot may carry no «before» figure (null): then nothing is said rather than «NaN».
                      if (!struckShown && pd && pd.discount_unit_iqd > 0) { if (typeof pd.before_unit_iqd === 'number') extras.push(`${loc('السعر قبل الخصم', 'Price before discount', 'نرخ پێش داشکاندن')} (${loc('للقطعة', 'each', 'بۆ هەر دانەیەک')}): ${money(pd.before_unit_iqd)}`); }
                      const method = it.transport?.method;
                      if (method && s.transport[method]) extras.push(s.transport[method]);
                      // A pre-order paid cash on delivery: the line kept its
                      // journey but was priced by the direct-sale rule — the
                      // frozen snapshot says so, and the customer is told.
                      if (method && it.pricing?.pricing_basis === 'direct') extras.push(s.codDirectPricing);
                      // The home-delivery note is about a delivery still to
                      // come: a delivered order has paid it (or not), and a
                      // cancelled one will never be delivered — neither is
                      // told to keep money ready at the door.
                      const showPrinterNote =
                        it.is_printer === true &&
                        printerNoteIqd !== null &&
                        activeEventFrom(settings?.winterEvent, order.created_at)?.perks.noPrinterAdvance !== true &&
                        order.delivery_method?.id !== 'pickup' &&
                        order.status !== 'delivered' &&
                        order.status !== 'cancelled';
                      // «مهرجان الشتاء» (owner, 2026-12-05): where that note was, the deposit the event waived on an
                      // order placed while it ran — struck in ice, then «مجاني».
                      const showWinterDeposit =
                        it.is_printer === true &&
                        printerAdvanceIqd !== null &&
                        activeEventFrom(settings?.winterEvent, order.created_at)?.perks.noPrinterAdvance === true &&
                        order.delivery_method?.id !== 'pickup' &&
                        order.status !== 'delivered' &&
                        order.status !== 'cancelled';
                      return (
                        <li key={it.id} data-order-item={it.id} className="p-3">
                          <div className="flex gap-3">
                            <SafeImage sizes="64px" src={it.image} alt="" aspect="square" className="w-16 h-16 rounded-md shrink-0" bgClassName="bg-black" />
                            <div className="min-w-0 flex-1">
                              {it.product_slug ? (
                                <Link
                                  to={`/product/${encodeURIComponent(it.product_slug)}`}
                                  className="text-text-primary text-[13.5px] font-bold line-clamp-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded"
                                >
                                  {it.name}
                                </Link>
                              ) : (
                                <p className="text-text-primary text-[13.5px] font-bold line-clamp-2">{it.name}</p>
                              )}
                              {it.variant && <p className="text-[12px] text-text-muted truncate">{it.variant}</p>}
                              <p className="text-[12px] text-text-secondary tabular-nums mt-0.5">
                                × {it.qty} · {money(Number(unitPrice) || 0, offerUsd.price)}
                              </p>
                              {/* A LIVE OFFER (docs/ux/PRODUCT-DISCOUNT.md §8.6): the frozen unit price it replaced,
                                  struck, and its percent. A gift line never carries one. */}
                              {!it.is_gift && typeof it.pricing?.offer_before_iqd === 'number' && it.pricing.offer_before_iqd > 0 ? (
                                <OfferSaving
                                  className="mt-0.5"
                                  beforeIqd={it.pricing.offer_before_iqd}
                                  percent={it.pricing.offer_saving_percent}
                                  beforeUsdCents={offerUsd.struck}
                                  percentUsd={it.pricing.offer_saving_percent_usd}
                                />
                              ) : null}
                              {/* «سعر تقديري» (0218): this line was sold at an estimated price — where its final
                                  price stands, in the contract's words. A void line (a cancelled order's) says nothing. */}
                              {it.price_estimate && (
                                <ChunkBoundary compact renderFallback={() => null}>
                                  <React.Suspense fallback={null}>
                                    <EstimateLineChip state={it.price_estimate.state} />
                                  </React.Suspense>
                                </ChunkBoundary>
                              )}
                              {/* A GIFT LINE (0175): given, not bought — «هدية — 0 د.ع» with its value. */}
                              {it.is_gift && (
                                <p className="mt-1 flex flex-wrap items-center gap-1.5" data-order-gift-line={it.id}>
                                  <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 w-max bg-gold/10 text-gold text-[11px] font-bold">
                                    <Gift className="w-3 h-3 shrink-0" aria-hidden="true" />
                                    {loc('هدية', 'Gift', 'دیاری')} — {money(0)}
                                  </span>
                                  {(it.pricing?.gift?.value_iqd ?? 0) > 0 && (
                                    <span className="text-[11.5px] text-text-muted tabular-nums">
                                      {loc('قيمتها', 'Worth', 'بەهاکەی')} {money(it.pricing?.gift?.value_iqd ?? 0)}
                                    </span>
                                  )}
                                </p>
                              )}
                              {extras.length > 0 && <p className="text-[11px] text-text-muted truncate">{extras.join(' · ')}</p>}
                            </div>
                            <p className="text-[13.5px] text-text-primary font-bold tabular-nums shrink-0">{money(it.line_total_iqd, lineUsd?.line)}</p>
                          </div>

                          {/* «خدمات الطابعة» (row 364): what was bought with this printer, in the customer's words. */}
                          {it.services ? (
                            <div className="mt-3" data-order-item-services={it.id}>
                              <ChunkBoundary compact renderFallback={() => null}>
                                <React.Suspense fallback={null}>
                                  <OrderServicesBlock
                                    services={it.services}
                                    qty={it.qty}
                                    audience="customer"
                                    loc={loc}
                                    money={(n) => money(n)}
                                    formatDay={(iso) => formatDate(iso, lang)}
                                  />
                                </React.Suspense>
                              </ChunkBoundary>
                              {(order.inspection_reports ?? []).filter((r) => r.order_item_id === it.id).map((r) => (
                                <div className="mt-3" key={`${r.order_item_id}:${r.inspected_at}`}>
                                  <ChunkBoundary compact renderFallback={() => null}>
                                    <React.Suspense fallback={null}>
                                      <InspectionReport report={r} loc={loc} formatDay={(iso) => formatDate(iso, lang)} />
                                    </React.Suspense>
                                  </ChunkBoundary>
                                </div>
                              ))}
                            </div>
                          ) : null}

                          {/* A bundle is ONE item here too, with its parts
                              unfolding underneath (§6.3). Each part's figure is
                              its own share of what was paid — the components
                              are priced at 0 on the order, because the money is
                              on this line. */}
                          {it.bundle && it.bundle.components.length > 0 && (
                            <BundleContents
                              className="mt-3"
                              componentTotalIqd={it.bundle.component_total_iqd}
                              savingPercent={it.bundle.saving_percent}
                              lines={it.bundle.components.map((k) => ({
                                key: k.order_item_id,
                                name: k.name,
                                variant: k.variant,
                                qty: k.qty,
                                value_iqd: k.alloc_iqd,
                              }))}
                            />
                          )}

                          {/* THE MYSTERY LINE (§8). Pre-reveal it says when,
                              never what; post-reveal it renders the frozen
                              allocation snapshots. The verdict is the
                              server's — this screen has no reveal logic. */}
                          {it.mystery && (
                            <MysteryReveal mystery={it.mystery} cover={it.image} viewer="customer" />
                          )}

                          {showPrinterNote && (
                            <Note tone="gold" compact animate={false} icon={<Truck className="w-3.5 h-3.5" aria-hidden />} className="mt-3" testId="order-printer-note">
                              {s.printerNote(money(printerNoteIqd))}
                            </Note>
                          )}
                          {showWinterDeposit && (
                            <div className="mt-3 flex items-center justify-between gap-3 text-[12px]" data-order-winter-deposit>
                              <span className="text-text-secondary">{loc('عربون توصيل الطابعة', 'Printer delivery deposit', 'پێشەکیی گەیاندنی پرینتەر')}</span>
                              <WinterWaived amount={money(printerAdvanceIqd ?? 0)} free={WINTER_FREE[lang === 'en' ? 'en' : lang === 'ckb' ? 'ckb' : 'ar']} />
                            </div>
                          )}

                          {order.status === 'delivered' && it.product_id && (
                            <div className="mt-3">
                              {reviewedThis ? (
                                <span className="inline-flex items-center gap-1.5 text-[12px] text-emerald-300" data-item-reviewed={it.id}>
                                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
                                  {s.reviewed}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  data-rate-item={it.id}
                                  onClick={() => {
                                    setReviewItem(it.id);
                                    setReviewOpen(true);
                                  }}
                                  className="lv-button lv-button-accent lv-button-sm"
                                >
                                  <Star className="w-3.5 h-3.5" aria-hidden />
                                  {s.rate}
                                </button>
                              )}
                            </div>
                          )}

                          {tradeable.has(it.id) && (
                            <Link
                              to={`/trade-in?item=${encodeURIComponent(it.id)}&unit=${tradeable.get(it.id)}`}
                              data-trade-in-item={it.id}
                              className="lv-button lv-button-secondary lv-button-sm mt-2"
                            >
                              <Repeat className="w-3.5 h-3.5" aria-hidden />
                              {/* OWNER: Sorani to be written by hand. */}
                              {loc('استبدل هذا الجهاز', 'Trade in this device')}
                            </Link>
                          )}

                          {itemUnits.length > 0 && <OrderUnits units={itemUnits} onLinked={markLinked} />}
                        </li>
                      );
                    })}
                  </ul>

                  {unitsFailed && (
                    <p role="status" className="text-amber-400 text-[12px]">
                      {s.unitsFailed}
                    </p>
                  )}
                  {orderClaims.map((cl) => (
                    <Link
                      key={cl.id}
                      to={`/warranty?claim=${encodeURIComponent(cl.id)}`}
                      className={TILE}
                      data-order-claim={cl.id}
                    >
                      <MessageSquare className="w-4 h-4 text-gold shrink-0" aria-hidden />
                      <span className="flex-1 min-w-0 text-[13px] text-text-secondary truncate">
                        {s.claimThread}: <span className="text-text-primary">{cl.subject}</span>
                      </span>
                      {cl.unread && (
                        <span className="shrink-0 px-2 py-0.5 rounded-full bg-gold text-accent-contrast text-[11px] font-bold whitespace-nowrap">
                          {s.claimNewReply}
                        </span>
                      )}
                      <ChevronRight className="w-4 h-4 text-text-muted rtl:rotate-180 shrink-0" aria-hidden />
                    </Link>
                  ))}
                  {units && units.length > 0 && (
                    <Link to="/warranty" className={TILE} data-warranty-centre>
                      <ShieldCheck className="w-4 h-4 text-gold shrink-0" aria-hidden />
                      <span className="flex-1 min-w-0 text-[13px] text-text-secondary truncate">{s.warrantyCentre}</span>
                      <ChevronRight className="w-4 h-4 text-text-muted rtl:rotate-180 shrink-0" aria-hidden />
                    </Link>
                  )}
                  {/* A gift line is given, not bought: «إعادة الشراء» buys the
                      bought lines again and never turns a gift into a paid line
                      (0175). A gift-only order has nothing to buy again. */}
                  {order.items.some((it) => !it.is_gift) && (
                    <ReorderButton items={order.items.filter((it) => !it.is_gift)} className="mt-1" />
                  )}
                  {/* «مواد الصيانة لطابعتك» (0148) — the parts that fit the
                      printer this order bought, the moment it is bought. */}
                  {(order.maintenance_parts ?? []).slice(0, 2).map((m) => (
                    <div key={m.printer_slug} className="mt-4">
                      <React.Suspense fallback={null}>
                        <MaintenanceShelf
                          id={`maintenance-${m.printer_slug}`}
                          printerSlug={m.printer_slug}
                          count={m.count}
                          path={m.path}
                          // OWNER: Sorani to be written by hand.
                          title={loc('مواد الصيانة لطابعتك', 'Maintenance parts for your printer')}
                          subline={
                            lang === 'en'
                              ? `Fits your ${m.name || m.name_ar}`
                              : `تناسب طابعتك ${lang === 'ckb' ? m.name_ckb || m.name_ar || m.name : m.name_ar || m.name}`
                          }
                        />
                      </React.Suspense>
                    </div>
                  ))}
                </div>
              )}

              {tab === 'payment' && (
                <div className="flex flex-col gap-3">
                  {order.financial ? (
                    <PaymentBreakdown order={order} financial={order.financial} />
                  ) : (
                    <p className="text-text-muted text-[12.5px]">{s.financialUnavailable}</p>
                  )}
                  {order.invoice && (
                    <a
                      href={`/api/invoices/${encodeURIComponent(order.invoice.id)}/html`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={TILE}
                      data-view-invoice={order.invoice.invoice_no}
                    >
                      <FileText className="w-4 h-4 text-gold shrink-0" aria-hidden />
                      <span className="flex-1 min-w-0 text-[13px] text-text-secondary truncate">
                        {s.invoice} <span dir="ltr" className="font-mono text-text-muted">{order.invoice.invoice_no}</span>
                      </span>
                      <ExternalLink className="w-4 h-4 text-text-muted shrink-0" aria-hidden />
                    </a>
                  )}
                  <PriceProtection order={order} />
                  <ReturnsSection order={order} units={units ?? undefined} />
                </div>
              )}

              {tab === 'support' && <SupportActions order={order} onCancelRequest={() => setCancelOpen(true)} />}
            </TabPanels>
          </>
        ) : null}
      </div>

      <CancelOrderSheet terms={order} open={cancelOpen} orderId={order?.id ?? null} onClose={() => setCancelOpen(false)} onCancelled={onCancelled} />
      {order && (
        <ReviewSheet
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          orderId={order.id}
          items={order.items}
          initialItemId={reviewItem}
          reviewedProductIds={reviewed ?? EMPTY_SET}
          onSubmitted={onReviewSubmitted}
        />
      )}
    </div>
  );
}
