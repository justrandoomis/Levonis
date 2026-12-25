import React, { useEffect, useState } from 'react';
import { useLanguage } from '../LanguageContext';

import { Settings, Package, Boxes, Warehouse, LayoutList, Users, Wallet, Bell, LayoutDashboard, ClipboardList, Megaphone, Star, ShieldCheck, Crown, Ticket, Tag, Truck, Store, Factory, Dice5, Layers, Percent as PercentIcon, BadgePercent, MessageCircle, TrendingUp, LifeBuoy, Repeat, Gift, Calculator, ShieldAlert, Printer, Palette } from 'lucide-react';
import AdminShell from '../components/adminShell/AdminShell';
import { supportTotal, useSupportCounts } from '../components/adminSupport/supportCounts';
import { useServicesBadge } from '../components/adminTradeIn/servicesBadge';
import { usePriceReportsBadge } from '../components/adminPriceReports/reportsBadge';
import { useReviewsBadge } from '../components/adminReviews/reviewsBadge';
import { useAuth } from '../AuthContext';
// The shared toast stack (src/components/ui/Toast.tsx), mounted once for the admin console.
import { Toaster } from '../components/ui/Toast';

/**
 * THE NINETEEN ADMIN PANELS, EACH ITS OWN CHUNK (`01-TARGET.md` §10, plan 1.8).
 *
 * They were static imports, so opening any page of the site downloaded the
 * product form, the import panel, the taxonomy editor, the KYC console and the
 * printer-farm configuration — the largest components in the application, used
 * by a handful of people, reached from a tab that renders exactly one of them
 * at a time. `activeTab` already decides which one mounts; making the import
 * follow that decision changes nothing a user can do and everything about what
 * they download.
 *
 * NO API CHANGE. Same components, same props, same tabs, same order. The one
 * visible difference is a brief fallback the first time a tab is opened, and
 * `<Suspense>` below is scoped to the panel area so the sidebar and the title
 * never flicker with it.
 */
// The order board was ~250 lines INSIDE this page while every comparable
// panel — including this one's own modal, stage panel and chat — already lived
// in src/components/adminOrders/. It is the twentieth panel now, and it is
// lazy for the same reason the other nineteen are: the tab decides what is
// downloaded.
const OrdersBoard = React.lazy(() => import('../components/adminOrders/OrdersBoard'));
const AdminCoupons = React.lazy(() => import('../components/adminCoupons/AdminCoupons'));
// «المكافآت» (0220): the rewards programme's terms, its coupons and its competitions.
const AdminRewards = React.lazy(() => import('../components/adminRewards/AdminRewards'));
const AdminDelivery = React.lazy(() => import('../components/adminDelivery/AdminDelivery'));
const AdminCommunity = React.lazy(() => import('../components/adminCommunity/AdminCommunity'));
const AdminProducts = React.lazy(() => import('../components/AdminProducts'));
/** «استيراد Bambu Lab» (the Bambu import spec §H.2): the owner's read-only import dashboard, its own chunk. */
const CatalogImportTab = React.lazy(() => import('../components/adminImport/CatalogImportTab'));
// The bundles panel moved to its own folder when a bundle became a real
// products row (docs/BUNDLES_MYSTERY.md §11.1). The chunk NAME is unchanged —
// tests/bundleBudget.test.ts pins it — because the file name is unchanged.
const AdminBundles = React.lazy(() => import('../components/adminBundles/AdminBundles'));
// §11.1 tab 4: windows, tiers, limits and the offer price for ANY subject —
// the one promotion model, with its own chunk (§14 bundle budget).
const AdminOffers = React.lazy(() => import('../components/adminOffers/AdminOffers'));
// §11.1 tabs 2 and 3. Seventeen admin routes under `/api/admin/mystery` had no
// UI at all: an owner could not create a mystery offer (the bundles panel pins
// `kind` to 'bundle' on create), could not set a spool count, a pool, a
// duplicate policy or a reveal milestone, and the two warnings the mandate
// quotes word for word — POOL_ZERO_WEIGHT and POOL_TOO_SMALL_FOR_FORBID —
// were computed and could never render to a human.
const AdminMystery = React.lazy(() => import('../components/adminMystery/AdminMystery'));
const AdminMysteryPools = React.lazy(() => import('../components/adminMystery/AdminMysteryPools'));
const AdminTaxonomy = React.lazy(() => import('../components/adminTaxonomy/AdminTaxonomy'));
const AdminWarranties = React.lazy(() => import('../components/adminWarranty/AdminWarranties'));
const AdminAds = React.lazy(() => import('../components/AdminAds'));
const AdminHomeSettings = React.lazy(() => import('../components/AdminHomeSettings'));
const AdminOverview = React.lazy(() => import('../components/AdminOverview'));
/**
 * «لوحة الأرباح» — the financial dashboard, and the twenty-first panel.
 *
 * Lazy like every other tab, and for a sharper reason than most: it is the
 * only screen in the application that imports `recharts`. That library is
 * grouped into the `vendor-charts` manual chunk (vite.config.ts), which
 * tests/bundleBudget.test.ts asserts is NOT in the entry's static closure — so
 * this import must stay dynamic. A static import here would put an SVG
 * charting engine into the first byte of every customer's first visit, for a
 * screen only the owner can open.
 */
const AdminFinance = React.lazy(() => import('../components/adminFinance/AdminFinance'));
/**
 * «التسعير والشحن» — the owner's pricing preview (MVP plan §6 P1): today's
 * prices, the minimum profit the old prices carry, and «كم سيصبح السعر؟».
 * Its own chunk, mounted for `can_write_cost === true` only; it writes nothing.
 */
const AdminPricing = React.lazy(() => import('../components/adminPricing/AdminPricing'));
/** The owner's way to open cost before the account's address is verified (DECISIONS row 185 amendment). */
const OwnerCostVerifyCard = React.lazy(() => import('../components/auth/OwnerCostVerifyCard'));
const MyEarnings = React.lazy(() => import('../components/financePeople/MyEarnings'));
const AdminInventory = React.lazy(() => import('../components/adminInventory/AdminInventory'));
const AdminUsers = React.lazy(() => import('../components/AdminUsers'));
const AdminWalletRequests = React.lazy(() => import('../components/AdminWalletRequests'));
const AdminWalletSettings = React.lazy(() => import('../components/AdminWalletSettings'));
const AdminStoreSettings = React.lazy(() => import('../components/AdminStoreSettings'));
const DeliveryManagement = React.lazy(() => import('../components/adminDeliveryPricing/DeliveryManagement'));
const AdminChannels = React.lazy(() => import('../components/AdminChannels'));
const AdminReviews = React.lazy(() => import('../components/AdminReviews'));
const AdminGifts = React.lazy(() => import('../components/adminGifts/AdminGifts'));
const AdminKyc = React.lazy(() => import('../components/AdminKyc'));
const AdminMerchantApplications = React.lazy(() => import('../components/merchantApplication/AdminMerchantApplications'));
const AdminMemberships = React.lazy(() => import('../components/AdminMemberships'));
/**
 * «لا توجد صفحة في الادارة للرد على رسائل المستخدمين والشكاوى والتذاكر.»
 *
 * There was one. It was the second TAB of the panel above — a membership
 * console — filed under «العضويات والتسويق»/Growth, and nothing in this
 * sidebar contained the word «الدعم» or «تذاكر». The owner looked for a place
 * to answer customers, found members and marketing, and reported the screen as
 * missing. That report is correct about the product even though the code
 * existed: a console reached only by someone who already knows it is hidden
 * inside memberships is not a console anybody staffs.
 *
 * So the queue is its own entry, under Administration, with its own chunk —
 * the same component the memberships tab mounts, never a second copy.
 */
const SupportQueue = React.lazy(() => import('../components/adminSupport/SupportQueue'));
const PriceReportsPanel = React.lazy(() => import('../components/adminPriceReports/PriceReportsPanel'));
// What a PREMIUM or a PRO membership is WORTH at a checkout — the rules of
// `membership_benefit_rules`, the simulator that prices a basket through the
// checkout's own functions, and the version history (docs/MEMBERSHIP_BENEFITS.md
// §6, §7). Its own chunk like every other panel: it carries a product picker
// and a taxonomy reader nobody else on this page needs.
const AdminBenefits = React.lazy(() => import('../components/adminBenefits/AdminBenefits'));
const AdminFarmConfig = React.lazy(() => import('../components/adminFarm/AdminFarmConfig'));
/**
 * «الاستبدال (Trade-in)» — the review desk for trade-in requests and the
 * editor of the rules that value them (migration 0143). Its own chunk: the
 * rules editor carries the valuation engine and a calculator nobody else on
 * this page needs.
 */
const AdminTradeIn = React.lazy(() => import('../components/adminTradeIn/AdminTradeIn'));
/**
 * «حماية السعر» — the queue of price-protection claims with each claim's price
 * evidence, approve and decline (Services V2 S-P0a). Until now a claim could
 * only be decided through the raw API.
 */
const AdminPriceProtection = React.lazy(() => import('../components/adminPriceProtection/AdminPriceProtection'));
/**
 * «الطباعة السحابية» — the Levonis Print Cloud console: the service switch,
 * catalogue and prices, workshop stock, printers and agents, jobs and the
 * queue, orders, customers, shipments, buybacks, reports and the audit trail
 * (docs/PRINT_CLOUD.md §10.2). Its own chunk, and each of its sections another.
 */
const AdminPrintCloud = React.lazy(() => import('../components/adminPrintCloud/AdminPrintCloud'));
// «الأمان» (DECISIONS row 206): decoys, blocks and the security log — the verified owner's alone.
const AdminSecurity = React.lazy(() => import('../components/adminSecurity/AdminSecurity'));
/**
 * «الاستوديو الإبداعي» (docs/CREATIVE_STUDIO.md). The studio is a full-screen
 * route of its own (/admin/creative-studio, src/App.tsx); this tab is a small
 * launcher for it, because the entries of the sidebar are tabs (switched through
 * the unsaved-work guard, kept in `?tab=`) and navigating away on select
 * would be the one entry that behaves differently.
 */
const StudioLauncher = React.lazy(() => import('../components/creativeStudio/StudioLauncher'));
// F5 (DECISIONS row 402): a financial admin's «اقتراح تصحيح»; the owner proposes and decides inside the finance workspace.
const CorrectionsDeskPage = React.lazy(() => import('../components/financeWorkspace/FinanceWorkspace').then((m) => ({ default: m.CorrectionsDeskPage })));

/**
 * What a tab shows while its chunk arrives. Deliberately the panel's own empty
 * frame rather than a spinner in the middle of the screen: the sidebar, the
 * title bar and the panel's box are already on screen, so replacing only the
 * contents is what the person actually sees happening.
 */
function PanelFallback({ dir }: { dir: 'rtl' | 'ltr' }) {
  return (
    <div className="py-16 text-center text-sm text-text-muted" dir={dir}>
      {dir === 'rtl' ? 'جارٍ التحميل…' : 'Loading…'}
    </div>
  );
}

type AdminTab =
  | 'overview'
  | 'finance'
  | 'earnings'
  | 'inventory'
  | 'orders'
  | 'trade_in'
  | 'price_protection'
  | 'print_cloud'
  | 'products'
  | 'catalog_import'
  | 'pricing'
  | 'bundles'
  | 'mystery'
  | 'mystery_pools'
  | 'offers'
  | 'taxonomy'
  | 'warranties'
  | 'home_settings'
  | 'users'
  | 'wallet_requests'
  | 'wallet_settings'
  | 'store_settings'
  | 'delivery_pricing'
  | 'channels'
  | 'ads'
  | 'serials'
  | 'reviews'
  | 'gifts'
  | 'kyc'
  | 'merchant_applications'
  | 'memberships'
  | 'support'
  | 'price_reports'
  | 'membership_benefits'
  | 'coupons'
  | 'rewards'
  | 'delivery'
  | 'community'
  | 'printer_farm'
  | 'security'
  | 'creative_studio'
  | 'corrections';


/**
 * THE TABS A TELEGRAM BUTTON MAY OPEN DIRECTLY — «🔗 فتح في لوحة الإدارة» on
 * an order message (`?tab=orders&order=…`) and on a wallet request
 * (`?tab=wallet_requests&op=…`). Read once, for the first render only; anything
 * else opens the overview. Existing financial links without a parent tab
 * reopen finance, preserving their report section and date range.
 * `?tab=products&edit=<id>` opens one product's editor — the link from
 * «صيغ الأرقام التسلسلية» (owner decision 2) to a product with no brand.
 * `?tab=offers` is «فتح في العروض الخاصة» on the product form's «تخفيض السعر»
 * card (docs/ux/PRODUCT-DISCOUNT.md §6.4).
 */
const DEEP_LINK_TABS: readonly AdminTab[] = ['reviews', 'gifts', 'orders', 'wallet_requests', 'trade_in', 'price_protection', 'price_reports', 'print_cloud', 'finance', 'inventory', 'earnings', 'pricing', 'products', 'offers', 'security', 'delivery_pricing', 'coupons', 'rewards', 'users', 'support'];

function initialAdminTab(): AdminTab {
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab') ?? (params.has('finance') ? 'finance' : '');
    return (DEEP_LINK_TABS as readonly string[]).includes(tab) ? (tab as AdminTab) : 'overview';
  } catch {
    return 'overview';
  }
}

export default function Admin() {
  const { t, dir, loc } = useLanguage();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>(initialAdminTab);
  const [pendingOrders, setPendingOrders] = useState(false);
  /** Which gifts screen the «الهدايا» tab opens on — the reviews panel's entry points pick it. */
  const [giftsView, setGiftsView] = useState<'levels' | 'grants'>('levels');

  // Keep the parent workspace alongside its own filters. A reload after a
  // network interruption must reopen the same finance/inventory/earnings tab.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', activeTab);
    window.history.replaceState(window.history.state, '', url);
  }, [activeTab]);
  // A sheet or a detail pushes one same-URL history entry while it is open
  // (adminKit/useBackClose: the phone's back button closes it first). A tab
  // chosen inside it is written to the entry it sits on; when that entry is
  // popped, the one under it still names the old tab — so after any pop
  // inside /admin the address names the tab on screen again.
  useEffect(() => {
    const resync = () => {
      if (window.location.pathname !== '/admin') return;
      const url = new URL(window.location.href);
      if (url.searchParams.get('tab') === activeTab) return;
      url.searchParams.set('tab', activeTab);
      window.history.replaceState(window.history.state, '', url);
    };
    window.addEventListener('popstate', resync);
    return () => window.removeEventListener('popstate', resync);
  }, [activeTab]);

  /**
   * A COURTESY, NOT THE GATE. The finance, payroll, investor and profit
   * routers refuse every caller but the owner on the SERVER with
   * COST_ACCESS_DENIED, before a query runs (owner decision 2) — full-scope
   * admins included. Hiding the tab only spares them a screen they can never
   * use.
   *
   * `=== true`, ON PURPOSE (step S1). A hint the session payload does not
   * carry — an older server, a failed field — must HIDE the screen: a cost
   * screen shown to the wrong person is the failure this programme exists to
   * prevent, and the owner's next /api/auth/me carries the flag.
   */
  const canSeeFinance = user?.can_view_cost === true;
  /**
   * THE OWNER, BEFORE THE ADDRESS IS VERIFIED (DECISIONS row 185, amendment
   * of 2026-10-08). Cost stays shut on the server (OWNER_EMAIL_UNVERIFIED),
   * but the owner is not left looking for a tab that vanished: the entry stays
   * in the sidebar and opens the card that sends the verification email. The
   * hint is on the owner's own session only, compared with `=== true`.
   */
  const ownerMustVerify = !canSeeFinance && user?.owner_email_unverified === true;
  /**
   * «التسعير والشحن» READS COST AND IS WHERE COST WILL BE WRITTEN (P3), so it
   * follows the cost-INPUT hint: `can_write_cost === true`, the owner only,
   * fail-closed like every S1 hint. The owner before the address is verified
   * keeps the entry and meets the verification card instead — the same
   * pattern as the finance tab. The router refuses everyone else regardless.
   */
  const canSeePricing = user?.can_write_cost === true;
  const pricingMustVerify = !canSeePricing && user?.owner_email_unverified === true;
  /**
   * «الأمان» — THE VERIFIED OWNER ONLY (DECISIONS row 206): `is_owner === true`
   * and the address proven, both compared strictly like every S1 hint. The
   * server refuses everyone else (requireOwner) regardless; the bell's
   * `/admin?tab=security` opens it.
   */
  const canSeeSecurity = user?.is_owner === true && user?.owner_email_unverified !== true;
  /**
   * «طلبات اعتماد التجار» (Community V3 push 1.2, DECISIONS row 257): the
   * owner, full admins, and an assistant holding the owner's MERCHANT_REVIEW
   * grant (owner decision C5). `=== true` like every hint: an older server's
   * missing flag hides the tab. The router re-checks every request.
   */
  const canReviewMerchants = user?.can_review_merchants === true;
  /**
   * «التحقق والعناوين» (P1-02, DECISIONS row 261): the same rule over the
   * owner's KYC_REVIEW grant. Hides the tab; AdminKyc shows the refusal if a
   * link lands there anyway, and every /api/kyc/admin/* route re-checks.
   */
  const canReviewKyc = user?.can_review_kyc === true;
  /** «استيراد Bambu Lab»: the verified owner only, as the API (requireOwner) and «الأمان». */
  const canSeeCatalogImport = canSeeSecurity;
  /**
   * «الاستوديو الإبداعي»: the owner and full-scope admins (docs/CREATIVE_STUDIO.md §1).
   * An assistant admin is refused by every studio route (403 CREATIVE_SCOPE_REQUIRED),
   * so the entry is hidden from them; the server decides regardless.
   */
  const canUseStudio = user?.isAdmin === true && user?.admin_scope !== 'assistant';
  /**
   * «اقتراح تصحيح» (F5, DECISIONS row 402): a financial admin (not an assistant) who cannot open the finance workspace
   * proposes corrections here; the owner proposes and approves inside «المال والأرباح». The server decides regardless.
   */
  const canProposeCorrections = user?.isAdmin === true && user?.admin_scope !== 'assistant' && !canSeeFinance && !ownerMustVerify;

  /** People waiting in the support console, for the sidebar badge. */
  const supportWaiting = supportTotal(useSupportCounts());
  /** What waits on the services desks (trade-in, price protection), for their badges. */
  const servicesWaiting = useServicesBadge();
  /** New price reports nobody has looked at (GET /api/admin/price-reports/badge: a count only). */
  const priceReportsWaiting = usePriceReportsBadge();
  /** Reviews waiting for a gift decision (GET /api/reviews/admin/badge: a count only). */
  const reviewsWaiting = useReviewsBadge();

  // Every label and section name carries its Sorani (DECISIONS row 183; GAP-MAP conflict 3):
  // `ckb` is required here, so a new group cannot fall back to the Arabic.
  const section = (id: string, ar: string, en: string, ckb: string) => ({ section: id, sectionLabel: loc(ar, en, ckb) });
  const sidebarItems = [
    { id: 'overview', icon: LayoutDashboard, label: loc('نظرة عامة', 'Overview', 'تێڕوانینی گشتی'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') },
    { id: 'orders', icon: ClipboardList, label: loc('الطلبات', 'Orders', 'داواکارییەکان'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') },
    ...(canSeeFinance || ownerMustVerify
      ? [{ id: 'finance', icon: TrendingUp, label: loc('الأرباح والتكاليف', 'Profit & costs', 'قازانج و تێچوون'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') }]
      : []),
    { id: 'earnings', icon: Wallet, label: loc('أرباحي', 'My earnings', 'قازانجەکانم'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') },
    ...(canProposeCorrections
      ? [{ id: 'corrections', icon: ClipboardList, label: loc('اقتراح تصحيح', 'Propose a correction', 'پێشنیاری ڕاستکردنەوە'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') }]
      : []),
    // «إدارة المخزون». Under Operations rather than Catalog on purpose: the
    // catalogue is what the shop SELLS, this is what it HOLDS, and the person
    // receiving a shipment is doing operations work. Deliberately NOT gated on
    // `canSeeFinance` — §52 has the assistant admin counting units all day and
    // the server strips the costs out of what they are sent.
    { id: 'inventory', icon: Warehouse, label: loc('إدارة المخزون', 'Inventory', 'بەڕێوەبردنی کۆگا'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') },
    { id: 'wallet_requests', icon: Bell, label: loc('طلبات المحفظة', 'Wallet requests', 'داواکارییەکانی جزدان'), ...section('operations', 'التشغيل', 'Operations', 'بەڕێوەبردن') },
    // «الخدمات» (Services V2 S-P2, spec §10.3): the trade-in desk and the price-protection claims —
    // services the desk runs on a customer's device — moved out of «التشغيل», each with what waits
    // on it (GET /api/admin/services/badge: counts only).
    { id: 'trade_in', icon: Repeat, label: loc('الاستبدال', 'Trade-in', 'گۆڕینەوە'), badge: servicesWaiting?.trade_in ?? 0, ...section('services', 'الخدمات', 'Services', 'خزمەتگوزارییەکان') },
    { id: 'price_protection', icon: ShieldCheck, label: loc('حماية السعر', 'Price protection', 'پاراستنی نرخ'), badge: servicesWaiting?.price_protection ?? 0, ...section('services', 'الخدمات', 'Services', 'خزمەتگوزارییەکان') },
    // «الطباعة السحابية»: renting the workshop's printers remotely. Every admin sees the workshop floor;
    // its money and cost screens are offered by scope inside, and the server refuses them regardless.
    { id: 'print_cloud', icon: Printer, label: loc('الطباعة السحابية', 'Print Cloud', 'چاپی هەوری'), ...section('services', 'الخدمات', 'Services', 'خزمەتگوزارییەکان') },
    { id: 'products', icon: Package, label: t('adminProducts'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') },
    ...(canSeeCatalogImport
      ? [{ id: 'catalog_import', icon: Package, label: loc('استيراد Bambu Lab', 'Bambu Lab import', 'هاوردەکردنی Bambu Lab'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') }]
      : []),
    ...(canSeePricing || pricingMustVerify
      ? [{ id: 'pricing', icon: Calculator, label: loc('التسعير والشحن', 'Pricing & shipping', 'نرخدانان و ناردنی بەرهەم'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') }]
      : []),
    { id: 'bundles', icon: Boxes, label: loc('الباقات', 'Bundles', 'پاکێجەکان'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') },
    { id: 'mystery', icon: Dice5, label: loc('العروض العشوائية', 'Mystery offers', 'ئۆفەرە نهێنییەکان'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') },
    { id: 'mystery_pools', icon: Layers, label: loc('مجموعات السحب', 'Mystery pools', 'کۆمەڵەکانی هەڵبژاردن'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') },
    { id: 'taxonomy', icon: Tag, label: loc('التصنيفات', 'Taxonomy', 'پۆلێنکردن'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') },
    { id: 'warranties', icon: ShieldCheck, label: loc('الضمانات والأجهزة', 'Warranties & devices', 'گەرەنتی و ئامێرەکان'), ...section('catalog', 'الكتالوج', 'Catalog', 'کاتالۆگ') },
    { id: 'memberships', icon: Crown, label: loc('الأعضاء والدعم', 'Members & support', 'ئەندامان و پشتگیری'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') },
    { id: 'membership_benefits', icon: BadgePercent, label: loc('مزايا العضوية', 'Membership benefits', 'سوودەکانی ئەندامێتی'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') },
    { id: 'coupons', icon: Ticket, label: loc('أكواد الخصم', 'Promo codes', 'کۆدەکانی داشکاندن'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') },
    { id: 'rewards', icon: Gift, label: loc('المكافآت', 'Rewards', 'خەڵاتەکان'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') },
    { id: 'offers', icon: PercentIcon, label: loc('العروض الخاصة', 'Special offers', 'ئۆفەرە تایبەتەکان'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') },
    { id: 'ads', icon: Megaphone, label: loc('الإعلانات والنصوص', 'Ads & texts', 'ڕیکلام و دەقەکان'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') },
    ...(canUseStudio
      ? [{ id: 'creative_studio', icon: Palette, label: loc('الاستوديو الإبداعي', 'Creative Studio', 'ستۆدیۆی داهێنەرانە'), ...section('growth', 'العضويات والتسويق', 'Growth', 'گەشەکردن') }]
      : []),
    /* The word «الدعم» exists in this sidebar now, and it is first in the
       Administration group because answering a waiting customer outranks every
       other administrative errand under it. The Kurdish label is the queue's
       OWN existing wording (adminMemberships/strings.ts `tabQueue`), not a new
       translation. */
    /* «الرسائل» joined «التذاكر» and «الشكاوى» in this one console, so the
       label names what the owner went looking for — messages — and the badge
       says how many people are waiting across all three
       (components/adminSupport/supportCounts.ts). */
    { id: 'support', icon: LifeBuoy, label: loc('الدعم والرسائل', 'Support inbox', 'ڕیزی پشتگیری'), badge: supportWaiting, ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    { id: 'users', icon: Users, label: t('adminUsers'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    ...(canReviewKyc
      ? [{ id: 'kyc', icon: ShieldCheck, label: loc('التحقق والعناوين', 'KYC & addresses', 'پشتڕاستکردنەوە و ناونیشانەکان'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') }]
      : []),
    ...(canReviewMerchants
      ? [{ id: 'merchant_applications', icon: Store, label: loc('طلبات اعتماد التجار', 'Merchant applications', 'داواکارییەکانی پەسەندکردنی بازرگان'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') }]
      : []),
    { id: 'reviews', icon: Star, label: loc('المراجعات', 'Reviews', 'هەڵسەنگاندنەکان'), badge: reviewsWaiting, ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    // «الهدايا» (0175): five levels of real store products, grants to
    // customers and their journey to delivery — beside the reviews whose
    // approval grants one.
    { id: 'gifts', icon: Gift, label: loc('الهدايا', 'Gifts', 'دیارییەکان'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    /* «شكاوى الأسعار». /api/admin/price-reports has existed with a full list,
       a computed gap and an audited decision, and NOTHING in src/ called it —
       the only caller in the app was the customer's POST. An admin API with no
       sidebar entry is a feature that, to the person looking for it, is not
       there. Its Sorani is real Sorani, like every label here (DECISIONS row
       183: a ckb slot never carries the Arabic; GAP-MAP conflict 3). */
    { id: 'price_reports', icon: Tag, label: loc('شكاوى الأسعار', 'Price reports', 'سکاڵاکانی نرخ'), badge: priceReportsWaiting, ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    { id: 'delivery', icon: Truck, label: loc('التوصيل المحلي', 'Local delivery', 'گەیاندنی ناوخۆیی'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    { id: 'community', icon: Store, label: loc('مجتمع ليفو', 'Levo Community', 'کۆمەڵگەی لیڤۆ'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    { id: 'printer_farm', icon: Factory, label: loc('مزرعة الطابعات', 'Printer Farm', 'کێڵگەی چاپکەر'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') },
    ...(canSeeSecurity
      ? [{ id: 'security', icon: ShieldAlert, label: loc('الأمان', 'Security', 'ئاسایش'), ...section('administration', 'الإدارة', 'Administration', 'بەڕێوەبەرایەتی') }]
      : []),
    { id: 'home_settings', icon: LayoutList, label: loc('إعدادات الرئيسية', 'Home settings', 'ڕێکخستنەکانی پەڕەی سەرەکی'), ...section('settings', 'الإعدادات', 'Settings', 'ڕێکخستنەکان') },
    { id: 'wallet_settings', icon: Wallet, label: loc('إعدادات المحفظة', 'Wallet settings', 'ڕێکخستنەکانی جزدان'), ...section('settings', 'الإعدادات', 'Settings', 'ڕێکخستنەکان') },
    { id: 'store_settings', icon: Settings, label: loc('إعدادات المتجر', 'Store settings', 'ڕێکخستنەکانی فرۆشگا'), ...section('settings', 'الإعدادات', 'Settings', 'ڕێکخستنەکان') },
    { id: 'delivery_pricing', icon: Truck, label: loc('إدارة التوصيل', 'Delivery management', 'بەڕێوەبردنی گەیاندن'), ...section('settings', 'الإعدادات', 'Settings', 'ڕێکخستنەکان') },
    // Not "notification settings" — there is nothing to set here. It answers
    // one question the owner actually has: will an order confirmation reach
    // the customer today, on each of the three channels.
    { id: 'channels', icon: MessageCircle, label: loc('قنوات التواصل', 'Customer channels', 'کەناڵەکانی پەیوەندی'), ...section('settings', 'الإعدادات', 'Settings', 'ڕێکخستنەکان') },
  ];

  return (
    <AdminShell
      title="Levonis"
      topbarSlot
      sidebarItems={sidebarItems}
      activeTab={activeTab}
      onTabChange={(id) => {
        setPendingOrders(false);
        setActiveTab(id as AdminTab);
      }}
    >
      <Toaster />
      {/* EVERY TAB SITS ON THE CANVAS: its own panels are the bordered
          things. The shell centres the page at 1280 px (.adm-page). */}
      <div className="text-white">
        <React.Suspense fallback={<PanelFallback dir={dir} />}>

        {activeTab === 'overview' && (
          <AdminOverview onNavigateTab={(tab, filter) => {
            setPendingOrders(filter === 'pending');
            setActiveTab(tab as AdminTab);
          }} />
        )}

        {activeTab === 'orders' && (
          <OrdersBoard pendingOnly={pendingOrders} />
        )}

        {activeTab === 'trade_in' && <AdminTradeIn />}
        {activeTab === 'price_protection' && <AdminPriceProtection />}
        {activeTab === 'print_cloud' && <AdminPrintCloud />}

        {activeTab === 'finance' && canSeeFinance && (
          <AdminFinance />
        )}

        {/* No cost value is fetched here: the card only offers the email. */}
        {activeTab === 'finance' && ownerMustVerify && <OwnerCostVerifyCard />}

        {activeTab === 'earnings' && <MyEarnings />}

        {activeTab === 'corrections' && canProposeCorrections && <CorrectionsDeskPage />}

        {activeTab === 'inventory' && (
          <AdminInventory />
        )}

        {activeTab === 'products' && (
          <AdminProducts />
        )}

        {activeTab === 'catalog_import' && canSeeCatalogImport && <CatalogImportTab />}

        {activeTab === 'pricing' && canSeePricing && <AdminPricing />}

        {/* No cost value is fetched here either: the card only offers the email. */}
        {activeTab === 'pricing' && pricingMustVerify && <OwnerCostVerifyCard />}

        {activeTab === 'bundles' && <AdminBundles />}
        {activeTab === 'mystery' && <AdminMystery />}
        {activeTab === 'mystery_pools' && <AdminMysteryPools />}
        {activeTab === 'offers' && <AdminOffers />}
        {activeTab === 'taxonomy' && <AdminTaxonomy />}
        {activeTab === 'warranties' && <AdminWarranties />}
        {activeTab === 'ads' && (
          <AdminAds />
        )}

        {activeTab === 'home_settings' && (
          <AdminHomeSettings />
        )}

        {activeTab === 'users' && (
          <AdminUsers onNavigateTab={(tab) => setActiveTab(tab as AdminTab)} />
        )}

        {activeTab === 'wallet_requests' && (
           <AdminWalletRequests />
        )}

        {activeTab === 'wallet_settings' && (
           <AdminWalletSettings />
        )}

        {activeTab === 'store_settings' && (
           <AdminStoreSettings />
        )}

        {activeTab === 'delivery_pricing' && (
           <DeliveryManagement />
        )}

        {activeTab === 'channels' && (
           <AdminChannels />
        )}

        {/* «الأجهزة والتسلسلات» is merged into «الضمانات والأجهزة»; an old
            link to it opens that tab on its order-units view. */}
        {activeTab === 'serials' && <AdminWarranties initialView="units" />}

        {activeTab === 'reviews' && (
           <AdminReviews
             onOpenGifts={(view) => {
               setGiftsView(view);
               setActiveTab('gifts');
             }}
           />
        )}

        {activeTab === 'gifts' && <AdminGifts initialView={giftsView} />}

        {activeTab === 'kyc' && (
           <AdminKyc />
        )}

        {activeTab === 'merchant_applications' && canReviewMerchants && (
           <AdminMerchantApplications />
        )}

        {activeTab === 'memberships' && (
           <AdminMemberships />
        )}

        {activeTab === 'support' && (
           <SupportQueue onNavigateTab={(tab) => setActiveTab(tab as AdminTab)} />
        )}

        {activeTab === 'price_reports' && <PriceReportsPanel />}

        {activeTab === 'security' && canSeeSecurity && <AdminSecurity />}

        {activeTab === 'membership_benefits' && <AdminBenefits />}

        {activeTab === 'coupons' && <AdminCoupons owner={user?.is_owner === true && user?.owner_email_unverified !== true} />}
        {activeTab === 'rewards' && <AdminRewards />}

        {activeTab === 'delivery' && <AdminDelivery dir={dir} />}

        {activeTab === 'community' && <AdminCommunity dir={dir} />}

        {activeTab === 'printer_farm' && <AdminFarmConfig />}

        {activeTab === 'creative_studio' && canUseStudio && <StudioLauncher />}
        </React.Suspense>
      </div>
    </AdminShell>
  );
}
