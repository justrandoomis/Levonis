import { MotionCharacterHome, useCharacterBusy } from '../components/bloub/MotionCharacterAnchor';
import OrderCelebration from '../components/bloub/OrderCelebration';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
// The standalone `loc` — this helper runs outside the component, and the
// module-level translator is exactly what LanguageContext documents it for.
import { loc, useLanguage } from '../LanguageContext';
import {
  ArrowLeft, ArrowRight, Truck, Store,
  CreditCard, Wallet, Banknote,
  Check, Sparkles, MapPin, AlertCircle,
  Lock, CheckCircle2, Plus, Receipt, ShoppingCart, CalendarClock, Tag, Info, Gift
} from 'lucide-react';
import ProAddressNotice from '../components/membership/ProAddressNotice';
import { useWallet } from '../WalletContext';
import { api, ApiAddress, ApiError, ApiOrder, CartItem, newIdempotencyKey, usdCentsToIqd, formatIqd } from '../lib/api';
import { methodDesc, methodTitle } from '../lib/methodText';
import { couponPoolLabel } from '../../packages/contracts/src/couponPool';
import type { CartColourTag, CheckoutEstimateBlock, DeliveryDayOption } from '../lib/api';
/**
 * «سعر تقديري» — THE WORDS OF AN ESTIMATED PRICE (docs/SMART_PRICING.md §5.5,
 * §6.1–6.2; WP11): the notice, the acknowledgement, the button, the cancel
 * line, the refusals and the version the acknowledgement binds to. The
 * contract is imported only by lazy chunks and the server (§5.5); this page is
 * one — a route chunk that is not prefetched — and it needs the words in the
 * same render as the quote that asks for them, because the box it draws is
 * what the order's `price_estimate_ack` swears to.
 */
import {
  ESTIMATE_NOTICE_VERSION,
  ESTIMATE_STRINGS,
  estimateRefusalText,
  type EstimateLang,
} from '../../packages/contracts/src/priceEstimates';
import { groupCartLines } from '../lib/cartGroups';
import { colourLang, colourStrings, groupSummaryText } from '../lib/colourQuantities';
import { choiceName, unnamedChoice } from '../lib/choiceNames';
import { ColourTag } from '../components/product/ColourTag';
import DeliveryDayPicker from '../components/orders/DeliveryDayPicker';
/**
 * THE SAME THREE PURE FUNCTIONS THE SERVER USES, not a second implementation
 * of them — see `offeredCheckoutDays` below for why this one screen computes a
 * day at all. Both modules are leaves with no imports beyond each other, so
 * nothing of the Worker runtime enters the bundle; the precedent is
 * `src/lib/policyReader.ts`, which imports the search fold for the same
 * reason — one table cannot drift from a copy that does not exist.
 */
import { baghdadDay } from '../../worker/lib/baghdadTime';
import { dayLabel, deliveryWindow, resolveDeliveryDayPolicy } from '../../worker/lib/deliveryDay';
/**
 * «تُسلَّم كل الطلبات لمندوب شركة التوصيل الساعة ٧ مساءً» — the courier note's
 * clock, tiers and words (DECISIONS row 324). A leaf beside the two above, read
 * by this screen alone; it never feeds the day picker.
 */
import {
  deliveryEta,
  etaArrivalLine,
  etaDetails,
  etaHandoverKind,
  etaHandoverLine,
  etaLang,
  ETA_TEXT,
  leavesWithCourier,
  resolveDeliveryHandover,
} from '../../worker/lib/deliveryEta';
import { useRerenderAt } from '../lib/useRerenderAt';
import { useFreshOnReturn, changedPrices } from '../lib/useFreshOnReturn';
import PromoCodeField, { readStoredPromo, storePromo } from '../components/PromoCodeField';
import { CheckoutCouponsRow } from '../components/rewards/CartCoupons';
import Note from '../components/ui/Note';
import SummaryInfo from '../components/ui/SummaryInfo';
/**
 * THE TAX RATE THE «!» QUOTES IS THE RATE THE SERVER CHARGES.
 *
 * The delivery-company tax is explained to the customer in two numbers, and
 * those two numbers have to be the ones the server divides by. Typing «3,000
 * لكل 500,000» into a sentence here would make this screen a second, silent
 * copy of a rate nobody would remember to change.
 *
 * THE RATE IS THE ADMINISTRATOR'S NOW, so the constants are no longer the
 * answer — they are the FALLBACK, for a client talking to a server older than
 * the setting. The live pair comes from `/api/settings/public`, which is also
 * where the printer note and the exchange rate come from. The module stays
 * imported for that fallback and for nothing else; it is a pure leaf with no
 * imports at all, so nothing of the Worker runtime enters the bundle.
 */
import { COD_TAX_BLOCK_IQD, COD_TAX_PER_BLOCK_IQD } from '../../packages/shipping/src/codTax';
import { WINTER_EVENT_TEXT } from '../../packages/pricing/src/winterEventText';
import { WINTER_FREE, WinterFreeDeliveryBar, WinterWaived } from '../components/winter/WinterStrike';
import { formatMoney } from '../lib/money';
import { chooseDeliveryMethod } from '../../packages/shipping/src/printerDeliveryPolicy';
/**
 * THE SIX DIGITS, FROM THE MODULE THAT ALSO REFUSES THEM AT THE DOOR.
 *
 * `computeCheckout` tests this exact expression before it will allocate an
 * order, and `orders.gini_order_no` carries a matching CHECK. Importing it
 * rather than re-typing `/^\d{6}$/` here is what keeps the field's verdict and
 * the server's from drifting — a client that accepted five digits would spend
 * the customer's tap on a refusal it could have explained in place.
 */
import { GINI_ORDER_NO_RE } from '../../packages/pricing/src/paymentPolicy';
import GiniCheckoutOption from '../components/checkout/GiniCheckoutOption';
import BundleContents, { type BundleContentLine } from '../components/bundles/BundleContents';
import { OfferSaving } from '../components/ui/OfferBadge';
import AddressForm from '../components/address/AddressForm';
/**
 * THE ORDER IS PLACED; THIS IS ABOUT WHAT HAPPENS NEXT.
 *
 * An order produces a stream of later messages — confirmed, in production, out
 * for delivery — and for an account with no outbound channel every one of them
 * lands only in the in-app inbox, a page the customer has to remember to open.
 * The window is rendered on the SUCCESS screen alone and is non-blocking; it
 * asks nothing before the payment and interrupts nothing after it.
 */
import ChannelNudge from '../components/notify/ChannelNudge';
import { apiRefusal, filamentLimitRefusal } from '../lib/refusalStrings';
import { PS_STRINGS, servicesErrorText } from '../components/product/printerServicesStrings';
import { OPEN_MAP_LABEL, noteWithoutLinks } from '../lib/noteLinks';
import { NoteText } from '../components/ui/NoteLinks';
import type { CartMembershipQuote, CartMembershipRefusal } from '../lib/api';
import { CELEBRATION_MOTION_MS, mascot } from '../lib/mascot';
import { duringBackgroundRefresh } from '../lib/mascotRequest';
import { createIntentMark, useBusy } from '../lib/busy';
import { useMotion } from '../lib/motion';
import { motion } from 'motion/react';
/**
 * The tier's CUSTOMER-FACING NAME. `prime` is PREMIUM on every screen in the
 * store, and `tierMeta` is the one table that says so — nothing here branches
 * on a tier id or spells a label out.
 */
import { isPaidTier, tierLabel } from '../components/subscription/tierMeta';
import { pairedUsd, scaleUsdLine, unitUsdBase, useMoney, type UnitUsdFigures, type UsdLine } from '../CurrencyContext';
import VariantImg from '../components/ui/VariantImg';

/** Its own chunk: fetched only after an order is placed, drawn only for a printer with parts. */
const PlacedOrderParts = React.lazy(() => import('../components/product/PlacedOrderParts'));

/**
 * The refusal codes validateCoupon can produce. A quote that fails with one
 * of these failed BECAUSE OF THE CODE, so the code is dropped and the quote
 * retried; anything else is a real quote failure and must be shown as one.
 * Kept as a literal rather than "any 4xx": swallowing an unrelated error as
 * "bad coupon" would hide a genuine problem behind a wrong explanation.
 */
const COUPON_FAILURES = new Set([
  'CODE_REQUIRED', 'CODE_NOT_FOUND', 'INACTIVE', 'NOT_STARTED', 'EXPIRED',
  'MIN_TOTAL_NOT_MET', 'TIER_REQUIRED', 'GLOBAL_LIMIT_REACHED',
  'PER_USER_LIMIT_REACHED', 'NO_DISCOUNT', 'COUPON_INVALID',
]);

// ---------------------------------------------------------------- server quote

interface ShippingQuoteDto {
  components: Array<{
    kind: string;
    fee_iqd: number;
    waived: boolean;
    units: number;
    advance_required: boolean;
    product_id?: string;
    product_name?: string;
    delivery_method?: 'standard' | 'personal' | 'vip';
    quantity_step?: number;
    /** «إدارة التوصيل» group components: the group's name and how it charges. */
    rule_name?: { ar: string; en: string; ckb: string };
    mode?: 'flat' | 'per_piece' | 'per_block' | 'stopped';
    block_size?: number;
    fee_per_step_iqd?: number;
  }>;
  total_iqd: number;
  total_before_waiver_iqd: number;
  advance_due_iqd: number;
  pro_waiver_applied: boolean;
  prime_waiver_applied: boolean;
  waiver_source: 'none' | 'pro' | 'prime' | 'wallet' | 'promotion';
  waiver_basis_iqd: number;
  /** What «توصيل عادي مجاني — للدفع الكامل من محفظة Levo» took off. */
  wallet_waiver_iqd?: number;
  needs_config: string[];
  assumptions: string[];
  reasons: string[];
}

/** One priced line of the quote — the number the order will actually charge. */
interface CheckoutQuoteLineDto {
  /** Phase 2 (0235): a line of the owner's filament kit, packed with its printer line (drawn under it). */
  kit_line?: { printer_cart_item_id: string; kit_id: string; qty_per_printer: number } | null;
  /** Phase 4 (0242): a discounted add-on packed with its printer line (drawn under it, like a kit line). */
  addon_line?: { printer_cart_item_id: string; addon_id: string; qty_per_printer: number } | null;
  cart_item_id: string;
  product_id: string;
  name: string;
  name_ar: string;
  image?: string;
  variant: string;
  /**
   * docs/ux/COLOUR-QUANTITIES.md §4.6 — the colour as a field, and `variant`
   * without it. Absent from an older Worker (the cart line, then `variant`,
   * stand in); null on a line with no colour.
   */
  color_tag?: CartColourTag | null;
  options_label?: string;
  qty: number;
  unit_price_iqd: number;
  line_total_iqd: number;
  is_printer: boolean;
  /**
   * A BUNDLE'S PARTS, NESTED UNDER THE PRICED LINE (docs/BUNDLES_MYSTERY.md
   * §6.3). They are never quote lines of their own: this screen maps
   * `quote.lines` 1:1 with `key={l.cart_item_id}`, so a four-component bundle
   * arriving as five lines would render four extra 0 IQD rows naming the member
   * products under four duplicate React keys, on the last screen before
   * payment. `is_printer` is carried up onto the parent by the server so the
   * printer delivery note below still fires for a printer inside a bundle.
   */
  included?: Array<{ product_id: string | null; name: string; name_ar: string; image?: string; variant: string; qty: number; value_iqd: number }>;
  /** The disclosure's struck total and saving badge, on THIS line's basis —
   *  so the review screen never mixes a cart-basis figure with a quote-basis
   *  one on a pre-order bundle the quote re-priced. */
  component_total_iqd?: number | null;
  saving_percent?: number | null;
  /** A MYSTERY line says how many spools and nothing else (§8.2 row 20). */
  mystery?: { revealed: boolean; spools: number } | null;
  /** A GIFT line (0175): priced 0 by the server, which names the gift and its value. */
  kind?: string;
  gift?: { id: string; level: number; value_iqd: number } | null;
  /** Final numbers only (worker/lib/customerPricing.ts, V2-0 C5). */
  breakdown?: {
    applied_iqd: number;
    unit_subtotal_iqd: number;
    transport?: { method: string } | null;
    offer_before_iqd?: number | null;
    offer_saving_percent?: number | null;
    applied_usd_cents?: number;
    unit_subtotal_usd_cents?: number;
    offer_before_usd_cents?: number;
    offer_saving_percent_usd?: number | null;
    /** «سعر تقديري»: the line's price is an estimate (worker/lib/customerPricing.ts). Present only when true. */
    price_estimate?: true;
  };
  /**
   * «سعر تقديري» (docs/SMART_PRICING.md §5.3, §6.1–6.3): this line is at an
   * estimated pre-order price — its chip in the summary, and one of the lines
   * the order records. A label, never a figure. Present only when true.
   */
  price_estimate?: true;
  /** A live offer lowered this line (docs/ux/PRODUCT-DISCOUNT.md §8.5): the struck UNIT before price and its percent. */
  offer_before_iqd?: number | null;
  offer_saving_percent?: number | null;
  /**
   * The line in the shop's dollars (DECISIONS row 248), whole cents: its unit and line total, and the
   * struck unit price with the percent of the dollar pair. Absent = converted.
   */
  unit_price_usd_cents?: number;
  line_total_usd_cents?: number;
  offer_before_usd_cents?: number;
  offer_saving_percent_usd?: number | null;
}

/**
 * WHAT THE MEMBERSHIP IS WORTH ON THIS ORDER (docs/MEMBERSHIP_BENEFITS.md §11).
 *
 * Every figure here is the server's. Nothing on this screen knows a
 * percentage, a threshold, a ceiling or a tier's entitlements — the rules live
 * in `membership_benefit_rules` and the resolver answers with the money.
 *
 * THE TWO DISCOUNT FIGURES ARE NOT INTERCHANGEABLE (§2).
 * `unit_discount_iqd` is already inside the line prices — and therefore inside
 * `subtotal_iqd`. `order_discount_iqd` is the part deducted AFTER the
 * subtotal, the way a coupon is. `discount_total_iqd` is their sum: the whole
 * saving, which is what the customer is told they saved, and which the running
 * column must never subtract — doing so would take the unit part off twice.
 */
interface MembershipBenefitsDto {
  tier: string;
  active: boolean;
  /** The whole saving on merchandise — the headline, never a summary row. */
  discount_total_iqd: number;
  /** The part already inside the line prices above. */
  unit_discount_iqd: number;
  /** The part deducted after the subtotal — the only part a row may subtract. */
  order_discount_iqd: number;
  lines: Array<{
    product_id: string;
    rule_id: string | null;
    scope: string | null;
    per_unit_iqd: number;
    eligible_qty: number;
    total_iqd: number;
    capped_by: 'none' | 'per_unit' | 'per_order' | 'quantity';
    applied_at: 'unit' | 'line';
  }>;
  shipping: {
    rule_id: string | null;
    eligible: boolean;
    reason: 'applied' | 'no_rule' | 'below_threshold' | 'method_not_covered';
    threshold_iqd: number | null;
    basis_iqd: number;
    methods: string[] | null;
    max_subsidy_iqd: number | null;
    /** The delivery fee as quoted, before the membership touched it. */
    fee_before_benefit_iqd: number;
    /** What the customer actually pays for delivery. */
    fee_paid_iqd: number;
    /** What the membership covered of it. */
    subsidy_iqd: number;
    /** A ceiling bit: the member pays the rest, and nothing is "free" (§3). */
    subsidy_capped: boolean;
  };
  cod_tax: {
    rule_id: string | null;
    exempt: boolean;
    before_exemption_iqd: number;
    exemption_iqd: number;
    charged_iqd: number;
    /** Who waived it — a membership rule or «مهرجان الشتاء» (DECISIONS row 386). Absent on an older server. */
    exemption_source?: 'membership' | 'winter_event' | null;
  };
}

interface CheckoutQuoteDto {
  /**
   * THE PRICE AUTHORITY once it exists. The cart prices a pre-order line as
   * prepaid; these lines are priced for the payment method actually chosen
   * (cash on delivery prices a pre-order like a direct sale), so the summary
   * renders them — not the cart's numbers — the moment a quote is loaded.
   */
  lines: CheckoutQuoteLineDto[];
  merchandise_iqd: number;
  /**
   * Phase 2 (0235): the membership bought with a ticked printer — its own order line, already inside
   * `subtotal_iqd` (never in merchandise, coupons, points or free delivery). POST /api/orders sends its
   * `charge_iqd` back as `membershipChargeIqd`; a different figure is refused MEMBERSHIP_PRICE_CHANGED.
   */
  membership?: (CartMembershipQuote & { printer_cart_item_id?: string; refundable_after_activation?: false }) | null;
  subtotal_iqd: number;
  /** §1: the journey this cart is on — unchanged by how it is paid. */
  shipping_type?: 'direct' | 'preorder_air' | 'preorder_sea' | 'preorder_land' | string;
  /** The payment ids the server allows for this cart; the screen offers exactly these. */
  allowed_payment_methods?: string[];
  bnpl?: {
    eligible: boolean;
    available_iqd?: number;
    outstanding_iqd?: number;
    financed_iqd?: number;
    due_at?: string | null;
  };
  /**
   * «أقساط عبر تطبيق جني» as the SERVER priced this cart.
   *
   * `paid_iqd` and `delivery_due_iqd` are produced inside the one function
   * that prices the order and always sum to the payable, so the screen prints
   * both instead of subtracting one from the other and arriving at a third
   * number. They are 0 until Gini is actually the chosen method — a preview of
   * another method must not show a door amount that method will not charge —
   * which is why nothing here is ever used as a fallback for the generic
   * `due_on_delivery_iqd` row.
   */
  gini?: {
    available: boolean;
    selected: boolean;
    /** Settled inside the app. Never collected by us, never from the wallet. */
    paid_iqd: number;
    /** The ONLY money this order owes at the door: the delivery fee plus a
     *  membership bought with the order (cash, outside Gini's part). */
    delivery_due_iqd: number;
    /** Its two named parts (sum = delivery_due_iqd). Absent from an older server. */
    delivery_fee_due_iqd?: number;
    membership_due_iqd?: number;
    conditions: { ar: string; en: string; ckb: string };
    app_url: string;
    /** «يبقى الطلب معلقا حتى ٢٤ ساعه» — how long before the sweep cancels it. */
    hold_hours: number;
  };
  priority_delivery?: { eligible: boolean; max_hours: 12; due_at: string | null; reason: string | null };
  /** 'direct' = priced by the direct-sale rule (a direct cart, or a pre-order
   *  paid cash on delivery); 'preorder' = the transport commission applies. */
  pricing_basis?: 'direct' | 'preorder';
  /** Cash on delivery changes a line's price on this cart (a pre-order line
   *  with a direct premium this customer pays). False → nothing to explain. */
  cod_reprices?: boolean;
  /** How much MORE the LINES cost paid cash at the door than prepaid from the
   *  wallet. The number the cash option prints, so «الفرق» is readable before
   *  it is chosen rather than after it is re-quoted. 0 = the two cost the same. */
  cod_surcharge_iqd?: number;
  /** A cash order the wallet settled in full was priced as the PREPAID
   *  pre-order it is — nothing is collected at the door. */
  prepaid_by_wallet?: boolean;
  /** Informational notes — never part of any total. */
  notes?: { printer_home_delivery_iqd: number | null; printer_home_delivery_waived_iqd?: number | null };
  /**
   * «مهرجان الشتاء» (DECISIONS row 386) as the server priced THIS quote with it — null with no event,
   * absent on an older server. The labels below read it; the amounts are the quote's own.
   */
  winter_event?: {
    active: true;
    starts_at: string;
    ends_at: string | null;
    perks: Record<string, boolean>;
    /** The free-delivery minimum (owner, 2026-12-05) and this order against it — the server's own figures. */
    free_delivery_min_iqd?: number;
    free_delivery_basis_iqd?: number;
    free_delivery_applies?: boolean;
    free_delivery_short_iqd?: number;
  } | null;
  /** Every configured delivery method priced for THIS cart by the server —
   *  so a card can print a true fee before anything is selected.
   *  `fee_iqd: null` + `available: false` = the cart cannot use that method. */
  delivery_method_fees?: Array<{ id: string; fee_iqd: number | null; available: boolean; reason?: 'needs_configuration' | 'governorate_stopped' | 'printer_personal_paused'; message?: { ar: string; en: string; ckb: string } }>;
  shipping: ShippingQuoteDto;
  is_pickup: boolean;
  /**
   * Phase 6 (DECISIONS row 362): a printer line chose «استلام من المخزن». Present only then; the order
   * must go by the store's pickup method (the server refuses another one with SERVICES_PICKUP_METHOD).
   */
  printer_pickup?: { required: boolean; satisfied: boolean; delivery_method_id: string; cart_item_ids?: string[] };
  /** The delivery a delivery code may take (a printer's Personal delivery excluded). Absent from an older server. */
  coupon_delivery_iqd?: number;
  /** The protected-delivery add-on: offered only when the owner priced it. */
  protected_delivery?: {
    available: boolean;
    selected: boolean;
    fee_iqd: number | null;
    waived: boolean;
  };
  coupon: { code?: string; automatic?: boolean; discount_iqd?: number; pool?: Array<{ coupon_id: string; code: string }> } | null;
  /**
   * Phase 5 (DECISIONS row 358): the Levo Care part offers the server applied by itself. Already inside the
   * totals AND inside `coupon.discount_iqd` — named apart so the screen can say «خصم ليفو كير» without
   * taking it twice. Absent from an older server.
   */
  care_offers?: Array<{ grant_id: string; product_id: string; cart_item_id: string; discount_iqd: number }>;
  care_offer_discount_iqd?: number;
  /** §3.3 attribution — always `discount_iqd: 0`; it is not a discount. */
  support: { referrer_username: string; ref: string; discount_iqd: number } | null;
  /**
   * The server sends all of this on every quote; the screen read two fields of
   * it and rendered one read-only line. `eligible_merchandise_iqd` is the
   * redemption CAP (points pay for merchandise, never shipping or fees), and
   * the `earn_*` fields are what this order pays back — none of which the
   * customer could see at the moment they were deciding.
   */
  points: {
    balance: number;
    applied_iqd: number;
    eligible_merchandise_iqd?: number;
    earn_eligible_iqd?: number;
    earn_pending?: number;
    iqd_per_point?: number;
    hold_days?: number;
  };
  wallet: { balance_iqd: number; applied_iqd: number; required_advance_iqd: number };
  /** Authoritative server-side COD tax, already included in total_iqd. */
  cod_tax_iqd: number;
  /**
   * §14 — THE TAX AS CALCULATED, AND AS WAIVED, AS TWO NUMBERS. The engine
   * runs on every order and the membership then exempts it; a single zero
   * would tell the customer nothing about what happened. Optional here only
   * so a worker that predates the benefit rules still renders a correct
   * screen — the fallback is the charged figure, never an invented one.
   */
  cod_tax_before_exemption_iqd?: number;
  cod_tax_exemption_iqd?: number;
  /** §11 — what the membership is worth on this order, itemised. */
  membership_benefits?: MembershipBenefitsDto;
  /** «توصيل عادي مجاني — للدفع الكامل من محفظة Levo»: applied to this quote,
   *  or — when not — whether paying the whole order from the wallet would. */
  wallet_free_delivery?: {
    applied: boolean;
    waived_iqd: number;
    rule: { catalog_id: string; min_products_iqd: number } | null;
    available_with_wallet: boolean;
  };
  total_iqd: number;
  due_on_delivery_iqd: number;
  tier: { tier: string; active: boolean; at_approved_default_address: boolean; pro_benefits_context: boolean };
  policies: Array<{ key: string; version: number }>;
  /**
   * «سعر تقديري» (docs/SMART_PRICING.md §6.1–6.2), present only when a line is
   * at an estimated price: the estimated cart lines and the notice version the
   * order's `price_estimate_ack` must equal. `ordering_paused` while the owner
   * has paused ordering at estimated prices (then also a blocker). The payment
   * list above already holds only the wallet and cash on delivery.
   */
  estimate?: CheckoutEstimateBlock & { ordering_paused?: boolean };
  blockers: string[];
  /** «حد الفلامنت الشهري» (0245): the FILAMENT_LIMIT details when a filament kind is over its limit. */
  filament_limit?: Record<string, unknown> | null;
  can_checkout: boolean;
}

// Local trilingual strings for the new quote/consent UI (page-scoped — the
// global dictionary is owned elsewhere).
const STRINGS = {
  ar: {
    quoteLoading: 'جارٍ حساب التوصيل...',
    quoteError: 'تعذّر حساب عرض السعر — سيُعاد التحقق عند تأكيد الطلب.',
    needsConfig: 'رسوم توصيل جزء من هذا الطلب (طابعة/كرتونة إضافية) لم تُهيَّأ من الإدارة بعد، لذلك لا يمكن إتمام الطلب حالياً. لا نختلق رسوماً.',
    // The day was refused at the door; the order itself is untouched and one
    // press away, so the sentence says what happens if they press again.
    dayRefused: 'لم يعد يوم التوصيل الذي اخترته متاحًا، فأُلغي الاختيار. اضغط «إتمام الطلب» مرة أخرى ليصلك في أقرب وقت، أو اختر يومًا آخر.',
    advanceDue: (v: string) => `رسوم توصيل الطابعة (${v}) تُدفع مقدماً من المحفظة.`,
    freeShipping: 'مجاناً',
    codTax: 'ضريبة شركة التوصيل',
    whyTitle: 'تفاصيل التوصيل',
    policyTitle: 'الموافقة على السياسات',
    policyAgree: 'قرأتُ وأوافق على:',
    policyRequired: 'الموافقة على السياسات المنشورة مطلوبة لإتمام الطلب.',
    blockEmpty: 'سلتك فارغة.',
    blockAddress: 'اختر عنوان التوصيل أولاً.',
    blockDelivery: 'اختر طريقة التوصيل.',
    blockPayment: 'اختر طريقة الدفع.',
    blockAdvance: 'الرصيد غير كافٍ للدفعة المقدمة المطلوبة — اشحن محفظتك أو اختر الاستلام من المخزن.',
    blockQuote: 'تعذّر تسعير هذا الطلب الآن. راجع التنبيه أعلاه — قد يكون أحد المنتجات غير متوفر.',
    blockedLabel: 'لا يمكن إتمام الطلب:',
    policyReset: 'تغيّر ملخص الطلب — يرجى تأكيد الموافقة مجدداً.',
    policyNames: { terms: 'شروط الاستخدام والبيع', privacy: 'سياسة الخصوصية' } as Record<string, string>,
    version: 'نسخة',
    invoiceNo: 'رقم الفاتورة',
    implicitNote: 'لا توجد سياسات منشورة تتطلب الموافقة حالياً.',
    supportLine: (name: string) => `كود دعم: ${name}`,
    supportZero: 'لا يغيّر سعر طلبك (0 د.ع)',
    protectedTitle: 'توصيل محمي',
    protectedDesc: 'تغليف وحماية إضافية للطرد أثناء النقل.',
    protectedFree: 'مجاني مع اشتراكك',
    paymentHint: {
      wallet: 'الدفع مقدمًا بالكامل من محفظتك',
      cash: 'تدفع المبلغ نقدًا عند الاستلام',
      bnpl: 'حصري لـ PRO المؤهل — يُسجّل المبلغ والموعد في حسابك',
    } as Record<string, string>,
    payCheapest: 'الأرخص',
    payCodMore: (v: string) => `+${v} د.ع عند الدفع عند الاستلام`,
    codDirectPricing: 'اختيار الدفع عند الاستلام يُسعَّر كبيع مباشر؛ يبقى طلبك طلبًا مسبقًا بمراحله ووسيلة نقله كما هي.',
    prepaidPreorder: 'الدفع مقدمًا يُبقي تسعير الطلب المسبق كما هو مُعدّ.',
    prepaidByWallet: 'مدفوع بالكامل من محفظتك — يُطبَّق تسعير الطلب المسبق.',
    printerNote: (v: string) => `عند طلب توصيل الطابعات إلى المنزل يُدفع ${v} لكل طابعة مقدماً من المحفظة.`,
    printerAdvanceShort: (need: string, have: string) => `رصيد محفظتك ${have} ولا يغطي الدفعة المقدمة ${need}. اشحن المحفظة أو اختر الاستلام من المتجر.`,
    // ── «خدمه اقساطي على تطبيق جني» ───────────────────────────────────────
    giniRow: 'طلبتها أقساط من تطبيق جني؟',
    giniRowHint: 'سعر المنتج محسوب داخل التطبيق — تدفع التوصيل فقط.',
    giniOrderNoLabel: 'رقم الطلب في تطبيق جني',
    giniOrderNoHelp: 'ستة أرقام كما تظهر في تطبيق جني.',
    giniOrderNoBlock: 'اكتب رقم الطلب في تطبيق جني (٦ أرقام).',
    giniPaidRow: 'مدفوع عبر تطبيق جني',
    giniDoorRow: 'يُدفع عند الاستلام — كلفة التوصيل فقط',
    giniPickupRow: 'استلام من المخزن — لا يوجد مبلغ عند الاستلام',
    giniDoorCashRow: 'يُدفع نقداً عند الاستلام',
    giniPickupCashRow: 'استلام من المخزن — يُدفع نقداً عند الاستلام',
    giniDoorFeePart: 'كلفة التوصيل',
    giniDoorMembershipPart: 'العضوية — نقداً، لا يموّلها تطبيق جني',
    giniWarning: (hours: string) =>
      `طلبك لا يُعتبر مؤكداً إلا بعد شرائه من تطبيق جني ومسح باركود الاستلام. بدون ذلك يبقى الطلب معلقاً ${hours} ساعة ثم يُلغى تلقائياً.`,
    giniPlacedTitle: 'بقي مسح باركود الاستلام',
    // ── «سعر تقديري» (docs/SMART_PRICING.md §6.2): the page's own two sentences; every other estimate word is the contract's.
    estimateAckBlock: 'أكّد ملاحظة السعر التقديري أعلاه لإتمام الطلب.',
    estimateStale: 'تغيّرت ملاحظة السعر التقديري منذ فتحت هذه الصفحة — أعد تحميلها لتقرأ الملاحظة الحالية قبل الطلب.',
    reload: 'إعادة التحميل',
  },
  en: {
    quoteLoading: 'Calculating delivery...',
    quoteError: 'The price quote could not be calculated — it will be re-checked when you place the order.',
    needsConfig: 'Delivery fees for part of this order (printer / extra carton) are not configured by the store yet, so the order cannot be completed right now. We never invent a fee.',
    dayRefused: 'The delivery day you chose is no longer available, so the choice was cleared. Press Place order again to have it as soon as possible, or pick another day.',
    advanceDue: (v: string) => `Printer delivery fees (${v}) are paid in advance from your wallet.`,
    freeShipping: 'Free',
    codTax: 'Delivery company tax',
    whyTitle: 'Delivery details',
    policyTitle: 'Policy consent',
    policyAgree: 'I have read and agree to:',
    policyRequired: 'Accepting the published policies is required to place the order.',
    blockEmpty: 'Your cart is empty.',
    blockAddress: 'Choose a delivery address first.',
    blockDelivery: 'Choose a delivery method.',
    blockPayment: 'Choose a payment method.',
    blockAdvance: 'Your balance does not cover the required advance — top up your wallet or choose store pickup.',
    blockQuote: 'This order could not be priced right now. See the notice above — an item may be out of stock.',
    blockedLabel: 'Cannot place the order:',
    policyReset: 'The order summary changed — please confirm your agreement again.',
    policyNames: { terms: 'Terms of Use & Sale', privacy: 'Privacy Policy' } as Record<string, string>,
    version: 'v',
    invoiceNo: 'Invoice number',
    implicitNote: 'No published policies currently require acceptance.',
    supportLine: (name: string) => `Support code: ${name}`,
    supportZero: 'does not change your price (0 IQD)',
    protectedTitle: 'Protected delivery',
    protectedDesc: 'Extra packaging and handling so the parcel survives the trip.',
    protectedFree: 'Free with your membership',
    paymentHint: {
      wallet: 'Pay the full amount in advance from your wallet',
      cash: 'Pay in cash when the order is delivered',
      bnpl: 'For eligible PRO members — amount and due date are recorded on your account',
    } as Record<string, string>,
    payCheapest: 'Cheapest',
    payCodMore: (v: string) => `+${v} IQD when paid cash on delivery`,
    codDirectPricing: 'Cash on delivery is priced as a direct sale; your order stays a pre-order, on its journey and its stages.',
    prepaidPreorder: 'Paying in advance keeps the configured pre-order pricing.',
    prepaidByWallet: 'Paid in full from your wallet — pre-order pricing applies.',
    printerNote: (v: string) => `When home delivery is requested for printers, ${v} per printer is paid in advance from your wallet.`,
    printerAdvanceShort: (need: string, have: string) => `Your wallet holds ${have}, which does not cover the ${need} advance. Top up your wallet, or choose store pickup.`,
    // ── Gini instalments (Qi Card / Rafidain Bank) ────────────────────────
    giniRow: 'Ordered it in instalments from the Gini app?',
    giniRowHint: 'The product price is settled inside the app — you only pay for delivery.',
    giniOrderNoLabel: 'Gini app order number',
    giniOrderNoHelp: 'Six digits, exactly as the Gini app shows them.',
    giniOrderNoBlock: 'Enter your 6-digit order number from the Gini app.',
    giniPaidRow: 'Paid through the Gini app',
    giniDoorRow: 'Due on delivery — the delivery fee only',
    giniPickupRow: 'Store pickup — nothing is due on collection',
    giniDoorCashRow: 'Due in cash on delivery',
    giniPickupCashRow: 'Store pickup — due in cash on collection',
    giniDoorFeePart: 'Delivery fee',
    giniDoorMembershipPart: 'Membership — in cash, not financed by Gini',
    giniWarning: (hours: string) =>
      `Your order is not confirmed until you buy it in the Gini app and the receipt barcode is scanned. Without that it stays pending for ${hours} hours and is then cancelled automatically.`,
    giniPlacedTitle: 'The receipt barcode still has to be scanned',
    estimateAckBlock: 'Confirm the estimated-price note above to place the order.',
    estimateStale: 'The estimated-price note has changed since this page opened — reload it to read the current note before ordering.',
    reload: 'Reload',
  },
  ckb: {
    quoteLoading: 'حسابکردنی گەیاندن...',
    quoteError: 'نرخی گەیاندن حساب نەکرا — لە کاتی تەواوکردنی داواکاری دووبارە پشکنین دەکرێت.',
    needsConfig: 'کرێی گەیاندنی بەشێک لەم داواکارییە (پرینتەر/کارتۆنی زیادە) هێشتا لەلایەن بەڕێوەبەرایەتییەوە ڕێکنەخراوە، بۆیە ئێستا داواکارییەکە تەواو ناکرێت.',
    dayRefused: 'ئەو ڕۆژەی گەیاندن کە هەڵتبژاردبوو چیتر بەردەست نییە، بۆیە هەڵبژاردنەکە سڕایەوە. دووبارە «تەواوکردنی داواکاری» دابگرە بۆ ئەوەی لە زووترین کاتدا بگات، یان ڕۆژێکی تر هەڵبژێرە.',
    advanceDue: (v: string) => `کرێی گەیاندنی پرینتەر (${v}) پێشوەخت لە جزدانەکەتەوە دەدرێت.`,
    freeShipping: 'بەخۆڕایی',
    /* The Arabic and English names were changed to say WHO takes this tax
       («ضريبة شركة التوصيل»). The Sorani below is hand-written and still names
       the same charge; it is left exactly as a Kurdish speaker wrote it rather
       than machine-renamed to match, which is the store's standing rule. */
    codTax: 'باجی پارەدان لە کاتی گەیاندن',
    whyTitle: 'وردەکاری گەیاندن',
    policyTitle: 'ڕەزامەندی لەسەر سیاسەتەکان',
    policyAgree: 'خوێندمەوە و ڕازیم بە:',
    policyRequired: 'ڕەزامەندی لەسەر سیاسەتە بڵاوکراوەکان پێویستە بۆ تەواوکردنی داواکاری.',
    blockEmpty: 'سەبەتەکەت بەتاڵە.',
    blockAddress: 'سەرەتا ناونیشانی گەیاندن هەڵبژێرە.',
    blockDelivery: 'شێوازی گەیاندن هەڵبژێرە.',
    blockPayment: 'شێوازی پارەدان هەڵبژێرە.',
    blockAdvance: 'باڵانست پارەدانی پێشەکی پێویست ناگرێتەوە — جزدانەکەت پڕ بکەرەوە یان وەرگرتن لە فرۆشگا هەڵبژێرە.',
    blockQuote: 'ئێستا نرخی ئەم داواکارییە دیاری نەکرا. سەیری ئاگاداری سەرەوە بکە — لەوانەیە بەرهەمێک بەردەست نەبێت.',
    blockedLabel: 'داواکاری تەواو ناکرێت:',
    policyReset: 'پوختەی داواکارییەکە گۆڕا — تکایە دووبارە ڕەزامەندی دەربڕە.',
    policyNames: { terms: 'مەرجەکانی بەکارهێنان و فرۆشتن', privacy: 'سیاسەتی تایبەتمەندی' } as Record<string, string>,
    version: 'وەشان',
    invoiceNo: 'ژمارەی پسوولە',
    implicitNote: 'لە ئێستادا هیچ سیاسەتێکی بڵاوکراوە پێویستی بە ڕەزامەندی نییە.',
    supportLine: (name: string) => `کۆدی پاڵپشتی: ${name}`,
    supportZero: 'نرخەکەت ناگۆڕێت (0 د.ع)',
    protectedTitle: 'گەیاندنی پارێزراو',
    protectedDesc: 'پاکەتکردن و پاراستنی زیاتر بۆ پاکەتەکە لە کاتی گواستنەوە.',
    protectedFree: 'بێبەرامبەر لەگەڵ ئەندامێتییەکەت',
    paymentHint: {
      wallet: 'تەواوی بڕەکە پێشوەخت لە جزدانەکەتەوە بدە',
      cash: 'پارەکە بە کاش لە کاتی گەیاندن بدە',
      bnpl: 'تایبەت بە ئەندامی PRO ی شیاو — بڕ و بەرواری دانەوە تۆمار دەکرێت',
    } as Record<string, string>,
    payCheapest: 'هەرزانترین',
    payCodMore: (v: string) => `+${v} د.ع لە پارەدان لە کاتی گەیاندن`,
    codDirectPricing: 'پارەدان لە کاتی گەیاندن وەک فرۆشتنی ڕاستەوخۆ نرخ دەکرێت؛ داواکارییەکەت وەک پێش-داواکاری دەمێنێتەوە بە قۆناغەکانی و شێوازی گواستنەوەی خۆی.',
    prepaidPreorder: 'پارەدانی پێشوەخت نرخی پێش-داواکاری وەک ڕێکخراوە دەهێڵێتەوە.',
    prepaidByWallet: 'بە تەواوی لە جزدانەکەتەوە دراوە — نرخی پێش-داواکاری جێبەجێ دەبێت.',
    printerNote: (v: string) => `کاتێک گەیاندنی پرینتەر بۆ ماڵەوە داوا دەکرێت، بۆ هەر پرینتەرێک ${v} پێشوەخت لە جزدانەکەتەوە دەدرێت.`,
    printerAdvanceShort: (need: string, have: string) => `جزدانەکەت ${have} هەیە، کە ${need}ی پێشەکی ناگرێتەوە. جزدان پڕ بکەرەوە یان وەرگرتن لە فرۆشگا هەڵبژێرە.`,
    // ── قیست لە ڕێگەی ئەپی جینی ───────────────────────────────────────────
    giniRow: 'بە قیست لە ئەپی جینی داوات کردووە؟',
    giniRowHint: 'نرخی بەرهەمەکە لە ناو ئەپەکەدا حساب دەکرێت — تەنها کرێی گەیاندن دەدەیت.',
    giniOrderNoLabel: 'ژمارەی داواکاری لە ئەپی جینی',
    giniOrderNoHelp: 'شەش ژمارە، هەروەک لە ئەپی جینیدا دەردەکەوێت.',
    giniOrderNoBlock: 'ژمارەی داواکاری لە ئەپی جینی بنووسە (٦ ژمارە).',
    giniPaidRow: 'لە ڕێگەی ئەپی جینی درا',
    giniDoorRow: 'لە کاتی وەرگرتن دەدرێت — تەنها کرێی گەیاندن',
    giniPickupRow: 'وەرگرتن لە فرۆشگا — لە کاتی وەرگرتن هیچ پارەیەک نادرێت',
    giniDoorCashRow: 'لە کاتی وەرگرتن بە پارەی نەختینە دەدرێت',
    giniPickupCashRow: 'وەرگرتن لە فرۆشگا — لە کاتی وەرگرتن بە نەختینە دەدرێت',
    giniDoorFeePart: 'کرێی گەیاندن',
    giniDoorMembershipPart: 'ئەندامێتی — بە نەختینە، جینی پارەی نادات',
    giniWarning: (hours: string) =>
      `داواکارییەکەت دڵنیا ناکرێتەوە تا لە ئەپی جینی نەیکڕیت و باڕکۆدی وەرگرتن سکان نەکرێت. بەبێ ئەوە داواکارییەکە ${hours} کاتژمێر چاوەڕوان دەمێنێتەوە و پاشان خۆکارانە هەڵدەوەشێتەوە.`,
    giniPlacedTitle: 'هێشتا دەبێت باڕکۆدی وەرگرتن سکان بکرێت',
    estimateAckBlock: 'بۆ تەواوکردنی داواکاری، تێبینیی نرخی خەمڵێنراوی سەرەوە پشتڕاست بکەرەوە.',
    estimateStale: 'تێبینیی نرخی خەمڵێنراو لەو کاتەوەی ئەم پەڕەیەت کردەوە گۆڕاوە — پێش داواکردن پەڕەکە دووبارە باربکە بۆ ئەوەی تێبینییە نوێیەکە بخوێنیتەوە.',
    reload: 'دووبارە باربکە',
  },
};

/** What the server offers when no quote has answered yet (worker/lib/paymentPolicy.ts). */
const DEFAULT_OFFERED_PAYMENT_IDS = ['wallet', 'cash'];

/**
 * A MATERIAL change of the quote (§7) — the totals and the policy versions:
 * the consent resets on it, whether the quote came back from the quote door
 * or with a refusal (an estimate acknowledgement's fresh quote, §6.2).
 */
function quoteSignature(q: Pick<CheckoutQuoteDto, 'total_iqd' | 'shipping' | 'due_on_delivery_iqd' | 'policies'>): string {
  return [q.total_iqd, q.shipping.total_iqd, q.due_on_delivery_iqd, q.policies.map((p) => `${p.key}:${p.version}`).join('|')].join('~');
}

/**
 * 0075 — WHICH COUNTER MOVED, AT THE LAST SCREEN BEFORE PAYMENT.
 *
 * Two counters sit behind one order: the shelf a direct sale comes off, and
 * the import quota a pre-order consumes. `apiRefusal` already gives the
 * customer the server's own sentence in their language; this adds the one fact
 * that sentence cannot carry — WHICH of the two ran out — because "sold out"
 * and "this month's pre-order quota is full" have different answers.
 *
 * `loc` is the app's translator. Both sentences carry their own Sorani
 * (DECISIONS row 183: a Sorani slot never carries the Arabic).
 */
/**
 * A LIVE OFFER ON A SUMMARY LINE (docs/ux/PRODUCT-DISCOUNT.md §8.5): the struck total is the server's unit
 * before price × the quantity, beside the line total, and the badge is the line's own percent.
 */
function offerLineOf(beforeUnit: number | null | undefined, percent: number | null | undefined, qty: number): { offerBeforeIqd: number | null; offerSavingPercent: number | null } {
  return typeof beforeUnit === 'number' && beforeUnit > 0
    ? { offerBeforeIqd: beforeUnit * Math.max(1, qty), offerSavingPercent: typeof percent === 'number' ? percent : null }
    : { offerBeforeIqd: null, offerSavingPercent: null };
}

/**
 * THE SAME LINE IN THE SHOP'S DOLLARS (DECISIONS row 248): its dollar base × qty (`unitUsdBase` — the unit's
 * own twin, or its applied price under a warranty or a route fee, which is then converted once), the line
 * total that base gives, the applied price × qty the struck total is paired with, and the struck total with
 * the percent of the dollar pair. Null where the server sent no dollar price — and always on a gift, which
 * is charged 0.
 */
function usdLineOf(
  line: {
    gift: boolean;
    unitIqd: number;
    lineIqd: number;
    qty: number;
    unitUsd?: number | null;
    figures?: UnitUsdFigures | null;
    beforeUnitUsd?: number | null;
    percentUsd?: number | null;
  },
  usdWith: (iqd: number, base: UsdLine | null | undefined) => number | null
): {
  lineUsdBase: UsdLine | null;
  lineTotalUsd: number | null;
  lineAppliedUsd: number | null;
  offerBeforeUsd: number | null;
  offerSavingPercentUsd: number | null;
} {
  const none = { lineUsdBase: null, lineTotalUsd: null, lineAppliedUsd: null, offerBeforeUsd: null, offerSavingPercentUsd: null };
  const n = Math.max(1, line.qty);
  if (line.gift || line.lineIqd !== line.unitIqd * n) return none;
  const unitBase =
    typeof line.unitUsd === 'number'
      ? unitUsdBase({ unit_subtotal_iqd: line.unitIqd, unit_subtotal_usd_cents: line.unitUsd })
      : unitUsdBase(line.figures, line.unitIqd);
  const lineUsdBase = scaleUsdLine(unitBase, n);
  const applied = line.figures?.applied_usd_cents;
  return {
    lineUsdBase,
    lineTotalUsd: usdWith(line.lineIqd, lineUsdBase),
    lineAppliedUsd: typeof applied === 'number' ? applied * n : typeof line.unitUsd === 'number' ? line.unitUsd * n : null,
    offerBeforeUsd: typeof line.beforeUnitUsd === 'number' ? line.beforeUnitUsd * n : null,
    offerSavingPercentUsd: typeof line.percentUsd === 'number' ? line.percentUsd : null,
  };
}

/**
 * A line's total in dollars beside a struck total: the struck total is paired with the APPLIED total it is
 * compared with (a warranty on top never decides it); both in dollars, or both converted.
 */
function struckLineUsd(line: { lineTotalUsd: number | null; lineAppliedUsd: number | null; offerBeforeUsd: number | null; offerBeforeIqd?: number | null }): {
  price: number | null;
  struck: number | null;
} {
  if (!line.offerBeforeIqd) return { price: line.lineTotalUsd, struck: null };
  const pair = pairedUsd(line.lineAppliedUsd, line.offerBeforeUsd, true);
  return pair.struck === null ? { price: null, struck: null } : { price: line.lineTotalUsd, struck: pair.struck };
}

function counterNamed(code: string): string {
  if (code === 'PREORDER_CAPACITY_EXHAUSTED') {
    return loc(
      'العدّاد: حصة الطلب المسبق لهذا الاختيار — وليس مخزون البيع المباشر.',
      'The counter: this selection’s pre-order quota — not direct-sale stock.',
      'ژمێرەر: بەشی پێش-داواکاریی ئەم هەڵبژاردنە — نەک کۆگای فرۆشتنی ڕاستەوخۆ.'
    );
  }
  if (code === 'OUT_OF_STOCK' || code === 'QTY_UNAVAILABLE') {
    return loc('العدّاد: مخزون البيع المباشر لهذا الاختيار.', 'The counter: direct-sale stock for this selection.', 'ژمێرەر: کۆگای فرۆشتنی ڕاستەوخۆی ئەم هەڵبژاردنە.');
  }
  return '';
}

/** The reader's language for a «سعر تقديري» word: ar / en / ckb, never the Arabic for a Sorani reader. */
const estimateLangOf = (lang: string): EstimateLang => (lang === 'en' || lang === 'ckb' ? lang : 'ar');

/**
 * The refusal as the server said it, followed by the counter it names. An
 * estimate refusal (PRICE_ESTIMATE_*: the acknowledgement, the payment, the
 * pre-order rule, the owner's pause) is said from the contract first, in the
 * reader's language (docs/SMART_PRICING.md §5.5).
 */
function refusalWithCounter(err: unknown, lang: string, fallback: string): string {
  const estimateSaid = estimateRefusalText(err, estimateLangOf(lang));
  if (estimateSaid) return estimateSaid;
  const said = apiRefusal(err, lang as 'ar' | 'en' | 'ckb', fallback);
  const code = err instanceof ApiError ? err.code ?? '' : '';
  const counter = counterNamed(code);
  return counter ? `${said} ${counter}` : said;
}

/**
 * THE DAYS THIS CHECKOUT MAY OFFER — the one place in the app where the
 * browser works out a calendar day, and the reason is that there is nothing
 * yet to ask.
 *
 * Everywhere else the offer arrives ready-made: `GET /api/orders/:id` answers
 * with `delivery_date.days[]`, labels included, because the order exists and
 * the server knows its frozen ceiling. Before the order exists there is no row
 * to read a ceiling off, which is exactly why `deliveryDayPolicy` is on
 * `PUBLIC_SETTING_KEYS` — its comment there names this screen.
 *
 * WHAT IS AND IS NOT RISKED BY COMPUTING IT HERE. The bug the house rule
 * guards against is TIMEZONE-DEPENDENT parsing and formatting:
 * `new Date('2026-09-23')` is UTC midnight and renders as the twenty-second
 * west of Baghdad, and `toLocaleDateString` answers in the device's calendar.
 * Neither happens below. `baghdadDay` takes epoch milliseconds — a value with
 * no timezone in it — and adds Iraq's fixed +3, so a correct phone in New York
 * and a correct phone in Basra produce the same string. The only remaining
 * input is whether the DEVICE CLOCK is right to within a day, and the server
 * re-checks the chosen day against its own clock at the door
 * (`refuseUnlessOffered`), so a wrong clock produces a loud refusal we handle,
 * never a promise we cannot keep.
 *
 * The window is anchored on TODAY on both sides, which is what
 * `checkoutDeliveryDay` does with `baghdadDayOf(created_at)` a moment later:
 * an order is anchored on the day it is placed, so the offer here and the
 * ceiling frozen on the row are the same seven days.
 */
function offeredCheckoutDays(
  policy: { enabled: boolean; max_days: number; allow_same_day: boolean } | undefined,
  todayDay: string,
  lang: string
): DeliveryDayOption[] {
  const resolved = resolveDeliveryDayPolicy(policy);
  if (!resolved.enabled || !todayDay) return [];
  const window = deliveryWindow({ anchorDay: todayDay, todayDay, policy: resolved });
  return window.days.map((day) => ({ day, ...dayLabel(day, todayDay, lang) }));
}

export default function Checkout() {
  const { money, moneyBoth, walletMoney, walletCharge, usdTotal, usdWith } = useMoney();
  const navigate = useNavigate();
  const location = useLocation();
  const { lang, dir, loc } = useLanguage();
  const psLang = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  /** The house motion kit. Used only by the confirmation panel below, which
   *  is the one thing on this page that has an entrance. */
  const m = useMotion();
  const {
    checkoutDeliveryMethods,
    checkoutPaymentMethods,
    balanceUsdCents,
    balanceIqd: walletBalanceIqdFromServer,
    pointBalance,
    exchangeRate,
    refreshWallet,
    settings,
  } = useWallet();

  /**
   * THE RATE THE SENTENCE QUOTES — the administrator's, or the compiled
   * default when the server has not sent one.
   *
   * A positive integer or nothing: a zero block would make the explanation
   * «عن كل 0» and a negative one is not a rate. The server normalises the
   * same way before it charges, so the two cannot disagree about a value
   * either of them would refuse.
   */
  const settingRate = (value: unknown, fallback: number): number => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
  };
  const codTaxPerBlockIqd = settingRate(settings?.codTaxPerBlockIqd, COD_TAX_PER_BLOCK_IQD);
  const codTaxBlockIqd = settingRate(settings?.codTaxBlockIqd, COD_TAX_BLOCK_IQD);

  // Selected cart line ids and points choice arrive from the Cart page via
  // router state; with no state we fall back to the whole cart.
  const routeState = (location.state ?? {}) as { itemIds?: string[]; usePoints?: boolean; supportRef?: string };
  const requestedItemIds = Array.isArray(routeState.itemIds) ? routeState.itemIds : null;
  /**
   * POINTS ARE A DECISION, AND THIS IS WHERE IT IS MADE.
   *
   * This was a constant read once from router state and never settable: the
   * only control lived behind a collapsed accordion in the cart, a screen back.
   * Its sibling discount — the promo code — has always been on this page. The
   * customer could see a "Points Discount" line with no way to turn it off, no
   * way to turn it on if they arrived without it, and no sight of their balance
   * or of what this order would earn them.
   */
  const [usePoints, setUsePoints] = useState(routeState.usePoints === true);
  // §3.3 — the support code the cart resolved and the buyer kept. It is an
  // ATTRIBUTION, never a price input: it rides along to the quote and to the
  // order, the server re-resolves it and freezes it into
  // orders.support_snapshot, and it is worth exactly 0 IQD here. Nothing on
  // this page subtracts anything for it.
  const supportRef = typeof routeState.supportRef === 'string' ? routeState.supportRef.trim().slice(0, 60) : '';

  const [items, setItems] = useState<CartItem[]>([]);
  const [addresses, setAddresses] = useState<ApiAddress[]>([]);
  const [loading, setLoading] = useState(true);
  useCharacterBusy(loading);
  const [loadError, setLoadError] = useState('');

  const [placedOrder, setPlacedOrder] = useState<ApiOrder | null>(null);
  /** True once the confirmation's celebration has finished MOVING. Work that
   *  nobody is waiting for starts after it, not on top of it. */
  const [celebrated, setCelebrated] = useState(false);
  useEffect(() => {
    if (!placedOrder) return;
    const timer = window.setTimeout(() => setCelebrated(true), CELEBRATION_MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [placedOrder]);
  const [submitting, setSubmitting] = useState(false);
  // True once a line's price moved while this screen was open, so the customer
  // is told rather than left to spot the total changing on its own.
  const [pricesMoved, setPricesMoved] = useState(false);
  const [submitError, setSubmitError] = useState('');
  /** Bumped to ask for a fresh quote with nothing else changed (MEMBERSHIP_PRICE_CHANGED). */
  const [quoteNonce, setQuoteNonce] = useState(0);
  /** Phase 2: the membership's removal from its printer line (checkout) is on its way / was refused. */
  const [memberRemoving, setMemberRemoving] = useState(false);
  const [memberRemoveError, setMemberRemoveError] = useState('');
  /** The clean start (DECISIONS row 222): the product of a line is not for sale now — the way out is the cart. */
  const [unavailableInCart, setUnavailableInCart] = useState(false);

  const [selectedAddressId, setSelectedAddressId] = useState('');
  const [deliveryMethod, setDeliveryMethod] = useState('');
  /**
   * THE DAY, AND IT IS OPTIONAL. `null` means «في أقرب وقت» and is where every
   * checkout starts, because that is what the great majority of orders want —
   * forcing a choice would add a sixth required step to a checkout that
   * already has five, to collect an answer the customer did not need to give.
   * It is sent as `requestedDeliveryDate` and the server freezes it onto the
   * row; it changes no price, which is why it is deliberately nowhere near the
   * quote.
   */
  const [requestedDay, setRequestedDay] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState('');
  /**
   * «رقم الطلب في تطبيق جني» — the six digits, kept as the string that was
   * typed rather than a number, because leading zeros are part of it and
   * `Number('000123')` is not.
   *
   * It is NOT cleared when the customer moves away from Gini and back: a
   * mis-tap on the wallet row should not throw away a number they copied out
   * of another app. Nothing reads it while another method is selected, and
   * nothing sends it (see `placeOrder`).
   */
  const [giniOrderNo, setGiniOrderNo] = useState('');
  /**
   * THE «استخدام كود خاص» DISCLOSURE. Closed by default — most orders carry no
   * code, and an empty input in the middle of a price column is a question
   * nobody asked. `promoOpen` below forces it open when the order already has
   * a code on it, so a customer who wants to REMOVE one is never hunting for
   * a field that collapsed itself.
   */
  const [showPromoField, setShowPromoField] = useState(false);
  const [useWalletBalance, setUseWalletBalance] = useState(false);

  // Server-authoritative quote (POST /api/orders/quote): re-fetched whenever
  // the address, cart lines, delivery/payment method or points choice change.
  // The promo code the SERVER has accepted for this quote — set only after a
  // quote came back priced with it, never straight from the input. A code
  // carried over from the cart still has to survive that check here.
  const [couponCode, setCouponCode] = useState<string>(() => readStoredPromo());
  const [couponError, setCouponError] = useState('');
  const [quote, setQuote] = useState<CheckoutQuoteDto | null>(null);
  /** The protected-delivery add-on. The SERVER prices and charges it; this is
   *  only the customer's answer to "do you want it?", sent with every quote. */
  const [protectedDelivery, setProtectedDelivery] = useState(false);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState('');

  /**
   * THE TWO WAITS ON THIS PAGE THAT DESERVE THE WHOLE SCREEN.
   *
   * THE ORDER. `submitting` is already the authority — it disables the button
   * and `finally` clears it on every exit, including the 401 that navigates
   * to /auth before the `finally` runs, because `useBusy` releases on its
   * layout effect's cleanup and an unmount IS a cleanup. The overlay is a
   * SECOND line of defence and never a precondition: it does not gate
   * `placeOrder`, it does not touch `idempotencyKeyRef`, and if it failed to
   * mount entirely every order would still be placeable.
   *
   * THE RE-QUOTE THE CUSTOMER ASKED FOR, AND ONLY THAT ONE. `quote !== null`
   * separates the first quote — a page-load state that belongs to the loading
   * screen below — from the re-quotes. But not every re-quote was asked for:
   * this page moves the payment method to the wallet BY ITSELF once the first
   * quote shows the balance covers the cart, and a price refresh on return
   * re-quotes too. Those used to take the whole screen with «جارٍ حساب
   * التوصيل...» on page load, for a switch nobody had touched. So the controls
   * that re-price the cart mark their change (`customerQuote.mark()`), the
   * quote effect takes the mark into `quoteAskedFor`, and only a marked quote
   * holds the screen. `canCompleteOrder` still refuses during EVERY quote —
   * the button's own dimmed state is enough for a change the page made — and
   * the 140ms threshold still swallows the fast ones.
   */
  const [customerQuote] = useState(createIntentMark);
  const [quoteAskedFor, setQuoteAskedFor] = useState(false);
  useBusy(submitting, 'order');
  useBusy(quoteLoading && quote !== null && quoteAskedFor, 'quote');
  // Versioned-policy consent: ALWAYS starts unchecked; any material quote
  // change (totals / shipping / required versions) resets it.
  const [policyAccepted, setPolicyAccepted] = useState(false);
  useEffect(() => { setPolicyAccepted(false); }, [lang]);
  /**
   * «سعر تقديري» — THE ACKNOWLEDGEMENT (docs/SMART_PRICING.md §6.2; invariant
   * I3). Like the consent above: unticked by default, and required whenever the
   * quote holds an estimated line. It swears to the words this screen shows, so
   * the order sends THIS bundle's `ESTIMATE_NOTICE_VERSION` — never the quote's
   * number — and a new set of estimated lines, another notice version or
   * another language asks again.
   */
  const [estimateAck, setEstimateAck] = useState(false);
  const estimateAckKey = quote?.estimate
    ? `${quote.estimate.notice_version}|${[...quote.estimate.lines].sort().join(',')}`
    : '';
  useEffect(() => { setEstimateAck(false); }, [estimateAckKey, lang]);
  /** A financed method was refused because the cart holds an estimated line: said in the estimate box for the visit. */
  const [estimatePaymentRefused, setEstimatePaymentRefused] = useState(false);
  const [consentResetNote, setConsentResetNote] = useState(false);
  const quoteSignatureRef = useRef('');
  const quoteSeqRef = useRef(0);
  /**
   * Whether the BUYER chose the payment method, as opposed to this screen
   * resting on a default. The wallet-first rule below moves the selection
   * exactly once, and never over an answer the buyer has already given.
   */
  const paymentPickedRef = useRef(false);
  const [placedInvoiceNo, setPlacedInvoiceNo] = useState<string | null>(null);

  const S = STRINGS[lang as keyof typeof STRINGS] ?? STRINGS.ar;

  // One stable idempotency key per checkout visit: retries after a network
  // failure can never create a duplicate order.
  const idempotencyKeyRef = useRef(newIdempotencyKey());

  const handleBack = () => navigate(-1);

  /**
   * ADDING AN ADDRESS NO LONGER EJECTS THE CUSTOMER FROM CHECKOUT.
   *
   * The button used to `navigate('/addresses')` — a bare push, no state, no
   * `next`. That unmounted this whole screen, so the delivery method, the
   * payment method, the coupon, the protected-delivery tick, the wallet toggle
   * and the policy acceptance were all discarded; and on return the mount
   * effect re-selected the OLD default, so the address they had just gone away
   * to create was not even the one being shipped to. The form is rendered here
   * instead, and its `onSaved` selects the new address — the pattern the
   * merchant checkout already used one file over.
   */
  const [addingAddress, setAddingAddress] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [cartData, addressData] = await Promise.all([
          api.get<{ items: CartItem[] }>('/api/cart'),
          api.get<{ addresses: ApiAddress[] }>('/api/addresses'),
        ]);
        if (cancelled) return;
        const all = cartData.items || [];
        const filtered =
          requestedItemIds && requestedItemIds.length > 0
            ? all.filter((i) => requestedItemIds.includes(i.id))
            : all;
        setItems(filtered);
        const addrs = addressData.addresses || [];
        setAddresses(addrs);
        const preferred = addrs.find((a) => a.is_default) ?? addrs[0];
        if (preferred) setSelectedAddressId(preferred.id);
      } catch (err) {
        if (!cancelled) setLoadError(apiRefusal(err, lang as 'ar' | 'en' | 'ckb', 'Failed to load checkout'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * COMING BACK TO CHECKOUT RE-READS THE LINES.
   *
   * This screen matters more than the cart: the order is priced on the server
   * at the moment it is placed, so a stale total here would show one number
   * and charge another. Only the LINES are re-read — the address, delivery and
   * payment choices the customer has already made are theirs and are never
   * touched, and the quote effect below re-runs on its own once a price moves.
   *
   * Paused while an order is being placed, so nothing shifts under a customer
   * who has already pressed the button.
   */
  const refreshLines = useCallback(async () => {
    const data = await api.get<{ items: CartItem[] }>('/api/cart');
    const all = data.items || [];
    const filtered =
      requestedItemIds && requestedItemIds.length > 0 ? all.filter((i) => requestedItemIds.includes(i.id)) : all;
    setItems((prev) => {
      const moved = changedPrices(prev, filtered);
      if (moved.size) setPricesMoved(true);
      return filtered;
    });
  }, [requestedItemIds]);

  useFreshOnReturn(refreshLines, { enabled: !submitting, minIntervalMs: 8_000, pollWhileVisibleMs: 60_000 });

  // Product delivery options are an allow-list. A method disabled by any
  // selected physical line is not presented as valid; pickup remains a
  // separate no-last-mile choice. The server repeats this check at the door.
  const quoteMatchesItems = quote?.lines.length === items.length && quote.lines.every((line) =>
    items.some((item) => item.id === line.cart_item_id && item.productId === line.product_id && item.qty === line.qty));
  const availableDeliveryMethods = checkoutDeliveryMethods.filter((method) => {
    if (method.id === 'pickup') return true;
    // Phase 7 follow-up: a method the server answers as paused for a serviced printer is never a card to choose.
    if (quote?.delivery_method_fees?.some((fee) => fee.id === method.id && fee.reason === 'printer_personal_paused')) return false;
    // «توصيل VIP» (DECISIONS row 386) goes wherever standard delivery goes: a product the store does not deliver
    // by courier is not delivered by VIP either. The server repeats this at the door.
    if (method.id === 'vip') return items.every((item) => item.delivery_availability?.standard !== false);
    if (method.id !== 'standard' && method.id !== 'personal') {
      return !items.some((item) => item.delivery_availability !== undefined);
    }
    return items.every((item) => item.delivery_availability?.[method.id] !== false);
  });
  const availableDeliveryKey = availableDeliveryMethods.map((method) => method.id).join(',');
  // Phase 7 (DECISIONS row 363): a serviced printer whose delivery is decided HERE — the home method is named
  // «توصيل إلى المنزل» for this order (its fee is the quote's: the printer's class at the Economy price).
  const printerHomeDelivery = items.some((item) => (item.printer_services?.offer?.delivery as { choose_at?: string } | null | undefined)?.choose_at === 'checkout');
  // …and the owner's warehouse-pickup line for such a printer (row 365): drawn on the store-pickup card, its map
  // address as a link. Empty when no printer here carries one, and the card is then exactly what it was.
  const printerPickupLine = (() => {
    for (const item of items) {
      const d = item.printer_services?.offer?.delivery as
        | { choose_at?: string; pickup?: { note?: Partial<Record<'ar' | 'en' | 'ckb', string>> | null } | null }
        | null
        | undefined;
      const line = d?.choose_at === 'checkout' ? d.pickup?.note?.[psLang] : null;
      if (typeof line === 'string' && line.trim()) return line.trim();
    }
    return '';
  })();
  const quotedDeliveryFees = quoteMatchesItems ? quote?.delivery_method_fees : undefined;
  const quotedDeliveryKey = quotedDeliveryFees?.map((fee) => `${fee.id}:${fee.available}`).join(',') ?? '';

  // Default the selector once settings/items arrive, and move away from a
  // method that became unavailable after a quantity/cart refresh.
  useEffect(() => {
    if (!items.length) return;
    if (availableDeliveryMethods.length === 0) {
      if (deliveryMethod) setDeliveryMethod('');
      return;
    }
    const next = chooseDeliveryMethod(deliveryMethod,
      availableDeliveryMethods.map((method) => method.id), quotedDeliveryFees);
    if (next !== deliveryMethod) setDeliveryMethod(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableDeliveryKey, quotedDeliveryKey, deliveryMethod, items.length]);

  // Phase 6: a printer the customer chose to collect from the warehouse is ordered by the store's
  // pickup method. The quote says so (`printer_pickup`), and the page takes that method — at the
  // first quote and again if another method is picked, because the order would be refused with it.
  const pickupWanted = quote?.printer_pickup?.required && !quote.printer_pickup.satisfied ? quote.printer_pickup.delivery_method_id : '';
  useEffect(() => {
    if (pickupWanted && deliveryMethod !== pickupWanted && availableDeliveryMethods.some((method) => method.id === pickupWanted)) setDeliveryMethod(pickupWanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickupWanted, deliveryMethod, availableDeliveryKey]);

  // THE SCREEN OFFERS EXACTLY WHAT THE SERVER ALLOWS. The owner's rule is two
  // ways to pay — in advance from the wallet, or cash on delivery — for every
  // shipping type; the quote names them and the settings rows supply the
  // owner's own titles. An id the settings still list but the server does not
  // offer (a half advance) is simply not drawn. Cash is the resting default
  // because the wallet method REQUIRES the whole total to be covered, and a
  // screen that opens on a refusal is a poor first impression.
  const offeredPaymentIds = quote?.allowed_payment_methods ?? DEFAULT_OFFERED_PAYMENT_IDS;
  const filteredPaymentMethods = checkoutPaymentMethods.filter((m) => offeredPaymentIds.includes(m.id));
  const offeredKey = filteredPaymentMethods.map((m) => m.id).join(',');
  /**
   * GINI IS OFFERED FROM THIS LIST BUT NOT DRAWN IN IT.
   *
   * «خيار ناعم وبسيط ليس ضخما» — the owner asked for a quiet line under cash
   * on delivery, not a fourth card of equal weight. So it stays a member of
   * `filteredPaymentMethods` (which is what the default-selection effect above
   * and the server's allow-list agree on) and is skipped by the map below,
   * which draws it as a soft row instead.
   *
   * THE ANCHOR IS CASH, and falls back to the last card rather than
   * disappearing: a shop that deleted the cash row from its settings would
   * otherwise lose the Gini option with it, silently — the same class of bug
   * `normalizedSetting` exists to stop on the server side.
   */
  const giniOffered = filteredPaymentMethods.some((m) => m.id === 'gini');
  const giniAnchorId = filteredPaymentMethods.some((m) => m.id === 'cash')
    ? 'cash'
    : filteredPaymentMethods.filter((m) => m.id !== 'gini').slice(-1)[0]?.id ?? '';
  useEffect(() => {
    if (filteredPaymentMethods.length === 0) return;
    if (!paymentMethod || !filteredPaymentMethods.some((m) => m.id === paymentMethod)) {
      setPaymentMethod(filteredPaymentMethods.find((m) => m.id === 'cash')?.id ?? filteredPaymentMethods[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offeredKey, paymentMethod]);

  // Re-quote on every relevant selection change. The response is the ONLY
  // source of truth for shipping/waivers/policies — local math is a fallback
  // while the request is in flight.
  // The lines AND their prices. Keying on ids alone meant a price that moved
  // while this screen was open never re-quoted: the same lines were still the
  // same lines, so shipping, the coupon and the waiver kept answering for a
  // total that no longer existed. Quantity belongs here for the same reason.
  const itemIdsKey = items.map((i) => `${i.id}:${i.qty}:${i.unit_price_iqd}`).join(',');
  useEffect(() => {
    if (!selectedAddressId || !deliveryMethod || items.length === 0) {
      // No request, so nothing to hold the screen for — and a mark left
      // standing here would be taken by whatever quote comes next.
      customerQuote.take();
      setQuote(null);
      return;
    }
    const seq = ++quoteSeqRef.current;
    setQuoteLoading(true);
    // Taken HERE and nowhere else, so the mark belongs to exactly the quote
    // it caused and cannot leak onto the next one.
    setQuoteAskedFor(customerQuote.take());
    setQuoteError('');
    api
      .post<{ quote: CheckoutQuoteDto }>('/api/orders/quote', {
        addressId: selectedAddressId,
        deliveryMethodId: deliveryMethod,
        paymentMethodId: paymentMethod || undefined,
        itemIds: items.map((i) => i.id),
        usePoints,
        useWallet: useWalletBalance,
        protectedDelivery,
        supportCode: supportRef || undefined,
        couponCode: couponCode || undefined,
      })
      .then((data) => {
        if (seq !== quoteSeqRef.current) return;
        setQuote(data.quote);
        setCouponError('');
        // Material-change detection → consent reset (§7).
        const sig = quoteSignature(data.quote);
        if (quoteSignatureRef.current && quoteSignatureRef.current !== sig) {
          setPolicyAccepted((prev) => {
            if (prev) setConsentResetNote(true);
            return false;
          });
        }
        quoteSignatureRef.current = sig;
      })
      .catch((err) => {
        if (seq !== quoteSeqRef.current) return;
        // A coupon that stopped being valid between the cart and here must
        // not take the whole quote down with it: drop the code, say why, and
        // the effect re-runs without it. Everything else is a real quote
        // failure and is reported as one.
        const code = err instanceof ApiError ? err.code ?? '' : '';
        if (couponCode && COUPON_FAILURES.has(code)) {
          setCouponError(apiRefusal(err, lang as 'ar' | 'en' | 'ckb', ''));
          setCouponCode('');
          storePromo('');
          return;
        }
        // «سعر تقديري» (docs/SMART_PRICING.md §6.1): a financed method chosen before the cart held an estimated
        // line. The list falls back to the wallet and cash on delivery and re-quotes; the estimate box says why.
        if (code === 'PRICE_ESTIMATE_PAYMENT_NOT_ALLOWED') setEstimatePaymentRefused(true);
        setQuote(null);
        setUnavailableInCart(code === 'PRODUCT_CURRENTLY_UNAVAILABLE');
        setQuoteError(refusalWithCounter(err, lang, 'quote failed'));
      })
      .finally(() => {
        if (seq === quoteSeqRef.current) setQuoteLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAddressId, deliveryMethod, paymentMethod, usePoints, useWalletBalance, protectedDelivery, itemIdsKey, supportRef, couponCode, quoteNonce]);

  /**
   * THE PRE-QUOTE BALANCE, IN DINARS, AS THE SERVER COMPUTED IT (0108).
   *
   * It used to be `usdCentsToIqd(balanceUsdCents, exchangeRate)` — the same
   * floor that turned a paid 50,000 د.ع into 49,994 and made this screen grey
   * its own confirm button out before the server was ever asked. The decisive
   * figure is still `quote.wallet.*` below; this one only chooses the default
   * payment method, and it must not disagree with the quote about whether the
   * wallet covers the cart.
   */
  const walletBalanceIQD = walletBalanceIqdFromServer || usdCentsToIqd(balanceUsdCents, exchangeRate);

  /**
   * THE WALLET IS THE DEFAULT AS SOON AS IT IS A REAL ONE.
   *
   * The owner's rule for a pre-order is that the wallet is the cheaper door
   * and the one to land on. The paragraph above explains why the resting
   * default is still cash: the wallet method requires the WHOLE total to be
   * covered, and a screen that opens on a refusal is a poor first impression.
   * Both are true, so the choice is made from a fact instead of a preference —
   * once a quote has priced this cart, the wallet is selected if and only if
   * the balance covers that total.
   *
   * Read against the total the screen is CURRENTLY quoting, which is the cash
   * one while cash is selected and therefore the higher of the two: a balance
   * that covers the cash total certainly covers the wallet total, so this can
   * move the selection but can never oscillate. It is deliberately
   * conservative the other way — a balance that covers only the cheaper
   * wallet total leaves the selection alone, and the buyer is told about it by
   * the «الأرخص» badge and the `+N` on cash rather than by a refusal.
   *
   * `paymentPickedRef` makes it a DEFAULT and not an override: the moment the
   * buyer touches the radios this stops having an opinion, including if they
   * deliberately move back to cash.
   */
  useEffect(() => {
    if (paymentPickedRef.current) return;
    if (quoteLoading || !quote) return;
    if (paymentMethod === 'wallet') return;
    if (!filteredPaymentMethods.some((m) => m.id === 'wallet')) return;
    if (walletBalanceIQD < quote.total_iqd) return;
    setPaymentMethod('wallet');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote, quoteLoading, offeredKey, paymentMethod, walletBalanceIQD]);

  const getMethodIcon = (iconName: string, className: string = "w-5 h-5") => {
    switch (iconName) {
      case 'Truck': return <Truck className={className} strokeWidth={1.5} />;
      case 'Store': return <Store className={className} strokeWidth={1.5} />;
      case 'CreditCard': return <CreditCard className={className} strokeWidth={1.5} />;
      case 'Wallet': return <Wallet className={className} strokeWidth={1.5} />;
      case 'Banknote': return <Banknote className={className} strokeWidth={1.5} />;
      case 'CalendarClock': return <CalendarClock className={className} strokeWidth={1.5} />;
      case 'Sparkles': return <Sparkles className={className} strokeWidth={1.5} />;
      default: return <CheckCircle2 className={className} strokeWidth={1.5} />;
    }
  };

  // Preview math mirrors the server's order pricing (worker/routes/orders.ts):
  // subtotal + delivery, minus points, then wallet. The authoritative amounts
  // come from the server quote whenever one is loaded; the order itself is
  // always recomputed server-side when placed.
  //
  // THE QUOTE'S LINES ARE THE PRICE AUTHORITY. The cart prices a pre-order
  // line as prepaid, but the server re-prices it for the payment method the
  // customer picked (cash on delivery prices a pre-order like a direct sale),
  // so once a quote exists both the per-line totals and the subtotal come from
  // it — showing cart-basis prices beside a quote-basis total would be two
  // different orders on one screen.
  /**
   * THE COLOUR OF A CHECKOUT LINE (docs/ux/COLOUR-QUANTITIES.md §6): the
   * quote line's `color_tag`; before a quote, or from an older Worker, the cart
   * line's, else the cart line's colour by id. Null: the plain `variant`
   * stands alone, as before.
   */
  const colourWords = colourStrings(lang);
  const colourTagOf = (fromQuote: CartColourTag | null | undefined, cartLine: CartItem | undefined): CartColourTag | null => {
    if (fromQuote !== undefined) return fromQuote;
    if (!cartLine) return null;
    if (cartLine.color_tag !== undefined) return cartLine.color_tag;
    const colours = cartLine.colors ?? [];
    const at = cartLine.color_id ? colours.findIndex((c) => c.id === cartLine.color_id) : -1;
    const col = at >= 0 ? colours[at] : undefined;
    // By name (the product page's rule), never the id: a V2 colour carries no V1 `name` (src/lib/choiceNames.ts).
    return col ? { id: col.id, name: choiceName(col, colourLang(lang)) || unnamedChoice('colour', at + 1, colourLang(lang)), hex: col.hex ?? '', image: '' } : null;
  };
  const cartSubtotal = items.reduce((sum, item) => sum + item.unit_price_iqd * item.qty, 0);
  const total = quote ? quote.subtotal_iqd : cartSubtotal;
  const cartById = new Map(items.map((i) => [i.id, i] as const));
  const summaryLines: Array<{
    key: string;
    /** Phase 2: the printer line this filament-kit line is packed with (drawn under it). */
    kitOf?: string | null;
    /** Phase 4: the line under its printer is an add-on, not a filament-kit line. */
    addonOf?: boolean;
    productId: string;
    image: string;
    name: string;
    variant: string;
    /** The line's colour (§6): the quote's, else the cart line's, else the plain `variant` stands alone. */
    colourTag: CartColourTag | null;
    optionsLabel: string;
    /** The product's colour order, for grouping several colours under it. */
    colourOrder: Array<{ id: string }>;
    qty: number;
    lineTotal: number;
    /**
     * The line in the shop's dollars (DECISIONS row 248): its dollar base (for the totals), its total, the
     * applied price × qty a struck total is paired with, and the struck total of a live offer.
     */
    lineUsdBase: UsdLine | null;
    lineTotalUsd: number | null;
    lineAppliedUsd: number | null;
    offerBeforeUsd: number | null;
    offerSavingPercentUsd: number | null;
    isPrinter: boolean;
    /** A bundle's parts, for the same disclosure the cart uses. */
    included?: BundleContentLine[];
    componentTotalIqd?: number | null;
    savingPercent?: number | null;
    /** A live offer (§8.5): the struck LINE total before it (unit × qty) and its percent. */
    offerBeforeIqd?: number | null;
    offerSavingPercent?: number | null;
    mysterySpools?: number | null;
    /** A gift line (0175): the server priced it at 0; the «هدية» chip and its value are shown. */
    gift?: { level: number; value_iqd: number } | null;
    /** «سعر تقديري» (0218): the line is at an estimated pre-order price — its chip, beside the figure. */
    estimate?: boolean;
  }> = kitsUnderPrinters(
    quote
      ? quote.lines.map((l) => {
          const cartLine = cartById.get(l.cart_item_id);
          const tag = colourTagOf(l.color_tag, cartLine);
          return {
            // The quote's own word for its line, or its estimate block naming it (§6.2).
            estimate: l.price_estimate === true || l.breakdown?.price_estimate === true || (quote.estimate?.lines ?? []).includes(l.cart_item_id),
            // The server alone marks a gift line, in the quote and in the cart.
            gift: l.gift ?? (cartLine?.kind === 'gift' ? cartLine.gift ?? { level: 0, value_iqd: 0 } : null),
            key: l.cart_item_id,
            productId: l.product_id,
            colourTag: tag,
            optionsLabel: l.color_tag !== undefined ? l.options_label ?? '' : tag ? cartLine?.options_label ?? '' : '',
            colourOrder: cartLine?.colors ?? [],
            image: l.image ?? cartLine?.image ?? '',
            name: l.name,
            variant: l.variant,
            qty: l.qty,
            lineTotal: l.line_total_iqd,
            isPrinter: l.is_printer,
            // A MYSTERY line's parts are spools whose contents are not told
            // yet, so there is nothing to disclose and — since they all carry
            // the offer's own name and a null product id — nothing that would
            // even produce distinct React keys.
            included: l.mystery
              ? []
              : (l.included ?? []).map((k, n) => ({
                  key: `${l.cart_item_id}:${k.product_id ?? n}`,
                  name: k.name,
                  name_ar: k.name_ar,
                  variant: k.variant,
                  qty: k.qty,
                  value_iqd: k.value_iqd,
                })),
            // ONE BASIS PER SCREEN. The struck "bought separately" figure and
            // the saving badge come from the QUOTE, beside the quote's own line
            // total — reading them off the cart line put a cart-basis number
            // next to a quote-basis one on a pre-order bundle the quote had
            // re-priced for cash on delivery. The cart is only the fallback for
            // a payload that predates these two fields.
            componentTotalIqd: l.component_total_iqd ?? cartLine?.composition?.component_total_iqd ?? null,
            savingPercent: l.saving_percent ?? cartLine?.composition?.saving_percent ?? null,
            // The same rule for a live offer: the quote's figures, the cart line only as the fallback.
            ...offerLineOf(l.offer_before_iqd ?? cartLine?.breakdown?.offer_before_iqd ?? null, l.offer_saving_percent ?? cartLine?.breakdown?.offer_saving_percent ?? null, l.qty),
            // The quote's dollars only, beside the quote's own dinars — never the cart line's (one basis per screen).
            ...usdLineOf(
              {
                gift: !!l.gift || l.kind === 'gift' || cartLine?.kind === 'gift',
                unitIqd: l.unit_price_iqd,
                lineIqd: l.line_total_iqd,
                qty: l.qty,
                unitUsd: l.unit_price_usd_cents,
                figures: l.breakdown,
                beforeUnitUsd: l.offer_before_usd_cents,
                percentUsd: l.offer_saving_percent_usd,
              },
              usdWith
            ),
            mysterySpools: l.mystery ? l.mystery.spools : (cartLine?.composition?.mystery?.spool_qty ?? null),
            kitOf: l.kit_line?.printer_cart_item_id ?? cartLine?.kit_line?.printer_cart_item_id ?? l.addon_line?.printer_cart_item_id ?? (cartLine as { addon_line?: { printer_cart_item_id: string } | null } | undefined)?.addon_line?.printer_cart_item_id ?? null,
            addonOf: !!(l.addon_line ?? (cartLine as { addon_line?: unknown } | undefined)?.addon_line),
          };
        })
      : items.map((i) => ({
          gift: i.kind === 'gift' ? i.gift ?? { level: 0, value_iqd: 0 } : null,
          // Before the first quote, the cart line's own label (worker/routes/cart.ts).
          estimate: i.price_estimate === true || i.breakdown?.price_estimate === true,
          key: i.id,
          productId: i.productId,
          colourTag: colourTagOf(undefined, i),
          optionsLabel: i.options_label ?? '',
          colourOrder: i.colors ?? [],
          // §3/§12: the product name is English in every language and is never translated.
          image: i.image,
          name: i.name,
          variant: i.variantLabel,
          qty: i.qty,
          lineTotal: i.unit_price_iqd * i.qty,
          isPrinter: i.is_printer === true,
          included: (i.composition?.components ?? [])
            .filter((k) => k.included)
            .map((k) => ({
              key: k.component_id,
              name: k.product.name,
              name_ar: k.product.name_ar,
              // «لون عشوائي» (0241): the store picks this colour.
              variant: [k.variant, k.editable?.random_color ? loc('لون عشوائي', 'Random colour', 'ڕەنگی هەڕەمەکی') : '']
                .filter(Boolean)
                .join(' · '),
              qty: k.qty_per_bundle,
              value_iqd: k.value_iqd,
            })),
          componentTotalIqd: i.composition?.component_total_iqd ?? null,
          savingPercent: i.composition?.saving_percent ?? null,
          ...offerLineOf(i.breakdown?.offer_before_iqd ?? null, i.breakdown?.offer_saving_percent ?? null, i.qty),
          ...usdLineOf(
            {
              gift: i.kind === 'gift',
              unitIqd: i.unit_price_iqd,
              lineIqd: i.unit_price_iqd * i.qty,
              qty: i.qty,
              unitUsd: i.unit_price_usd_cents,
              figures: i.breakdown,
              beforeUnitUsd: i.breakdown?.offer_before_usd_cents,
              percentUsd: i.breakdown?.offer_saving_percent_usd,
            },
            usdWith
          ),
          kitOf: i.kit_line?.printer_cart_item_id ?? (i as { addon_line?: { printer_cart_item_id: string } | null }).addon_line?.printer_cart_item_id ?? null,
          addonOf: !!(i as { addon_line?: unknown }).addon_line,
        })));
  /**
   * Phase 2 (0235): the membership bought with a ticked printer, drawn UNDER that printer (after its kit
   * lines). The server's figure, already inside the subtotal when it can be bought; a plan that no longer
   * can (`ok:false`) is out of the total, says why, and is removed here (PUT extras membershipPlanId null).
   * Drawn here, not with the cart's PrinterExtrasLines: a module shared by the two lazy pages becomes a
   * chunk the entry names, and the product page opens with the entry (its budget).
   */
  const memberPrinter = quote?.membership?.printer_cart_item_id ?? null;
  const memberAfter = memberPrinter && summaryLines.some((l) => l.key === memberPrinter)
    ? [...summaryLines].reverse().find((l) => l.key === memberPrinter || l.kitOf === memberPrinter)?.key ?? null
    : null;
  const removeMembership = async () => {
    if (!memberPrinter || memberRemoving) return;
    setMemberRemoving(true);
    setMemberRemoveError('');
    try {
      await api.put(`/api/cart/items/${encodeURIComponent(memberPrinter)}/extras`, { membershipPlanId: null });
      setSubmitError('');
      setQuoteNonce((n) => n + 1);
    } catch (err) {
      setMemberRemoveError(apiRefusal(err, psLang, loc('تعذّرت إزالة العضوية', 'Could not remove the membership', 'ئەندامێتییەکە لانەبرا')));
    } finally {
      setMemberRemoving(false);
    }
  };
  const renderMembership = () => {
    const m = quote?.membership;
    if (!m) return null;
    const w = PS_STRINGS[psLang];
    const refusal = m.ok ? null : (m as CartMembershipRefusal);
    const plan = refusal ? refusal.plan ?? null : m.plan;
    return (
      <div key="checkout-membership" className={`rounded-xl border border-border-subtle p-2.5 ${memberAfter ? 'ms-6' : ''}`} data-checkout-membership={plan?.id ?? refusal?.plan_id ?? ''} data-checkout-membership-of={memberPrinter ?? undefined}>
        <p className="flex items-center justify-between gap-3 text-[12px] font-bold text-text-primary">
          <span className="min-w-0 truncate">{plan ? w.memberLine(tierLabel(plan.tier), w.months(plan.duration_months)) : w.membership}</span>
          <span className="shrink-0 tabular-nums" dir="auto">{m.ok ? `+${money(m.charge_iqd)}` : '—'}</span>
        </p>
        {m.ok ? (
          <p className="mt-0.5 text-[11px] leading-snug text-text-secondary tabular-nums" dir="auto">
            {m.kind === 'upgrade' ? w.memberUpgrade : w.memberNew}
            {m.credit_iqd > 0 ? ` · ${money(m.price_iqd)} · ${w.memberCredit(String(money(m.credit_iqd)))}` : ''}
          </p>
        ) : (
          <p role="alert" className="mt-0.5 text-[11px] text-text-primary" data-checkout-membership-refused={refusal?.code}>{servicesErrorText(refusal?.code, psLang) || w.memberBlocked[refusal?.code ?? ''] || w.unavailable}</p>
        )}
        <p className="mt-1 text-[11px] leading-snug text-text-secondary">{w.memberStarts}</p>
        <p className="text-[11px] leading-snug text-text-secondary">{w.memberFinal}</p>
        {memberPrinter ? (
          <button type="button" disabled={memberRemoving || submitting} onClick={() => void removeMembership()} className="inline-flex min-h-11 items-center text-[12px] font-semibold text-text-primary underline disabled:opacity-50" data-checkout-membership-remove>
            {w.removeMembership}
          </button>
        ) : null}
        {memberRemoveError ? <p role="alert" className="text-[11px] text-text-primary">{memberRemoveError}</p> : null}
      </div>
    );
  };
  /** Draws the membership right after the entry that holds the last line of its printer. */
  const withMembership = (entry: { kind: string; item?: { key: string }; items?: Array<{ key: string }> }, el: React.ReactElement) =>
    memberAfter && (entry.item?.key === memberAfter || entry.items?.some((l) => l.key === memberAfter)) ? [el, renderMembership()] : el;
  // A pre-order cart: which pricing rule is in force, said once, in one line,
  // and ONLY when there is something to say. Read from the quote, never
  // inferred here: a cash order the wallet settled in full is a prepaid one
  // (`prepaid_by_wallet`); cash on delivery priced the lines as a direct sale
  // (`pricing_basis`); paying in advance kept the pre-order price where cash
  // WOULD have changed it (`cod_reprices`). A pre-order whose lines carry no
  // direct premium says nothing — the number is the same either way.
  const isPreorderCart = !!quote?.shipping_type && quote.shipping_type.startsWith('preorder_');
  const codDirectPricing = isPreorderCart && quote?.pricing_basis === 'direct';
  const prepaidByWallet = isPreorderCart && quote?.prepaid_by_wallet === true;
  const pricingBasisLine = !isPreorderCart || !quote || prepaidByWallet
    ? null
    : codDirectPricing
      ? S.codDirectPricing
      : quote.cod_reprices === true
        ? S.prepaidPreorder
        : null;
  // The printer note — the server echoes the amount only when a line is a
  // printer, a home delivery is requested and the owner configured a number.
  const printerNoteIqd = quote?.notes?.printer_home_delivery_iqd ?? null;
  /**
   * The printer advance is now a REQUIREMENT, not only a printed term: the
   * server folds it into `wallet.required_advance_iqd`, so an order it cannot
   * cover is refused at the door. `isBalanceSufficient` below already disables
   * the Complete button from the same field — this flag exists so the note can
   * say WHICH requirement is unmet rather than leaving a dead button and no
   * explanation.
   */
  const printerAdvanceUnmet =
    printerNoteIqd !== null &&
    quote !== null &&
    quote.wallet.applied_iqd < quote.wallet.required_advance_iqd;
  const selectedDelivery = checkoutDeliveryMethods.find(m => m.id === deliveryMethod);

  /**
   * WHO IS OFFERED A DAY — the same two facts `checkoutDeliveryDay` decides
   * from on the server, so the screen cannot draw a picker the door refuses.
   *
   *   1. THE METHOD MUST END AT THE CUSTOMER'S DOOR. `home_delivery` is what
   *      the method declares; `id !== 'pickup'` is only the fallback for a
   *      method stored before the flag existed. Testing the id alone is what
   *      breaks the day the owner adds «استلام من الفرع الثاني».
   *   2. THE CART MUST BE A DIRECT SALE. A pre-order earns its window later,
   *      at `at_levo_warehouse` — the first moment a last-mile day is a real
   *      choice rather than a guess about a container — so asking now would be
   *      collecting an answer the server is about to refuse.
   */
  const dayPolicy = settings?.deliveryDayPolicy;
  const todayDay = baghdadDay(Date.now());
  const offeredDays = useMemo(
    () => offeredCheckoutDays(dayPolicy, todayDay, lang),
    [dayPolicy, todayDay, lang]
  );
  const endsAtTheDoor = selectedDelivery
    ? typeof selectedDelivery.home_delivery === 'boolean'
      ? selectedDelivery.home_delivery
      : selectedDelivery.id !== 'pickup'
    : false;
  /**
   * BEFORE THE FIRST QUOTE, THE CART'S OWN LINES ANSWER (2). The server types
   * a cart by its first line (`cartShippingType`, packages/pricing/src/
   * shippingType.ts — '' is direct, air/sea/land a pre-order) and a cart never
   * mixes the two, so the lines already on this screen say what the quote
   * will. Waiting for `quote.shipping_type` drew the picker ~150 ms after the
   * page and pushed the payment section and the phone's action bar down under
   * the reader (a layout shift of 0.05 at 390 px, Release A browser walk).
   * Once a quote has answered, its word is the only one, exactly as before;
   * a picked day the quote then refuses is cleared by the effect below, and
   * no order is placed before a quote exists.
   */
  const firstLineTransport = String(items[0]?.transport_method ?? '');
  const cartLooksDirect = items.length > 0 && firstLineTransport !== 'air' && firstLineTransport !== 'sea' && firstLineTransport !== 'land';
  const dayChoiceOffered =
    settings !== null && endsAtTheDoor && offeredDays.length > 0 &&
    (quote ? quote.shipping_type === 'direct' : cartLooksDirect);

  // A pick the offer no longer contains must not survive to the POST: the
  // customer switching to pickup, or leaving the tab open past midnight, would
  // otherwise send a day the server refuses at the very last button.
  useEffect(() => {
    if (!dayChoiceOffered) {
      setRequestedDay(null);
      return;
    }
    setRequestedDay((prev) => (prev && !offeredDays.some((d) => d.day === prev) ? null : prev));
  }, [dayChoiceOffered, offeredDays]);

  /**
   * «تُسلَّم كل الطلبات لمندوب شركة التوصيل الساعة ٧ مساءً» — THE COURIER NOTE
   * (owner, 2026-11-11; DECISIONS row 324). Under the chosen card, above the
   * day picker: whether the order still makes today's handover, and when it
   * should reach the chosen address's governorate, named, as an estimate.
   *
   *   * ONLY A COURIER METHOD: not pickup, and not the store's own same-day
   *     «توصيل شخصي», which leaves with our driver (`leavesWithCourier`).
   *   * ONLY A DIRECT CART, read exactly as the picker reads it: a pre-order's
   *     journey is weeks of freight, not tonight's handover.
   *   * NEVER BESIDE THE PRO 12-HOUR STRIP. `priority_delivery.eligible` is a
   *     promise of delivery within 12 hours of the order, and «tomorrow
   *     10 am – 3 pm» under it would contradict it; the strip is that order's
   *     promise, so the note steps aside (by default PRO covers only
   *     «توصيل شخصي», which has no note anyway).
   *   * NOT FOR A CARD THE SERVER CALLS UNAVAILABLE (a stopped governorate):
   *     no timing, short or long, for a delivery that will not happen (the
   *     review: the long version and its widened «!» question stayed).
   *
   * THE PICKER IS UNTOUCHED — the owner's «only add the note»: the offered
   * days above and the server's checks are exactly what they were. The note
   * is WORDED FOR THE DAY PICKED in it (the independent review): a later day
   * goes to the courier the evening before it, as the board prepares it, and
   * an estimate that lands after the picked day says so. Paid through Gini,
   * the order waits for its receipt barcode, so the first line says the next
   * handover after that instead of «before 7 pm, today».
   *
   * THE CLOCK IS READ AT EVERY RENDER, as the picker's «today» is, and
   * `useRerenderAt` renders again once the next change has passed — at the
   * handover hour «before 7 pm» turns into «tomorrow», at Baghdad's midnight
   * «tomorrow» into «today» — by its timer, or the moment the page comes back
   * from a sleeping phone, a frozen tab or the bfcache, whose timers ran on a
   * stopped clock. A clock kept in state (until the review) kept tonight's
   * handover on a page woken at 20:15. The device clock is the only input; the
   * note is an estimate and decides nothing.
   */
  const handoverPolicy = useMemo(() => resolveDeliveryHandover(settings?.deliveryHandover), [settings?.deliveryHandover]);
  const etaGovernorate = addresses.find((a) => a.id === selectedAddressId)?.governorate ?? '';
  const selectedDeliveryFee = quotedDeliveryFees?.find((f) => f.id === selectedDelivery?.id);
  const courierEta =
    settings !== null &&
    leavesWithCourier(selectedDelivery) &&
    selectedDeliveryFee?.available !== false &&
    (quote ? quote.shipping_type === 'direct' : cartLooksDirect) &&
    quote?.priority_delivery?.eligible !== true
      ? deliveryEta({ nowMs: Date.now(), governorate: etaGovernorate, policy: handoverPolicy, day: requestedDay })
      : null;
  useRerenderAt(courierEta?.next_change_ms ?? null);
  const etaGini = paymentMethod === 'gini';
  const etaWords = ETA_TEXT[etaLang(lang)];

  const deliveryPrice = selectedDelivery?.price_iqd || 0;
  const shippingIqd = quote ? quote.shipping.total_iqd : deliveryPrice;
  /** What the cash door costs over the wallet one, straight from the server.
   *  0 (and so nothing drawn) on a direct cart, or when the two are equal. */
  const codSurchargeIqd = quote?.cod_surcharge_iqd ?? 0;
  const codTaxIqd = quote?.cod_tax_iqd ?? 0;
  /**
   * §14 — THE CASH-ON-DELIVERY TAX IS CALCULATED, THEN EXEMPTED, AND BOTH
   * NUMBERS ARE SHOWN. The row carries what the tax engine worked out; the
   * exemption is its own row beneath it. Collapsing them into the charged
   * zero would hide the only place the customer ever sees what the exemption
   * was worth — and would leave a courier's cash sheet nothing to reconcile.
   */
  const codTaxBeforeExemption = quote?.cod_tax_before_exemption_iqd ?? codTaxIqd;
  const codTaxExemption = quote?.cod_tax_exemption_iqd ?? 0;

  /**
   * THE MEMBERSHIP, AS THE SERVER RESOLVED IT (§11).
   *
   * `active` is the entitlement answer from the memberships ledger — an
   * expired or admin-restricted membership comes back false and this screen
   * then says nothing about a membership at all, rather than advertising a
   * benefit the order will not carry.
   */
  const benefits = quote?.membership_benefits ?? null;
  const memberActive = !!benefits && benefits.active === true && isPaidTier(benefits.tier);
  const memberLabel = memberActive && benefits ? tierLabel(benefits.tier) : '';
  /**
   * §2 — WHICH FIGURE MAY GO IN THE COLUMN.
   *
   * Only `order_discount_iqd`: the part the server deducts after the subtotal.
   * `discount_total_iqd` also contains what `resolveUnitPrice` already took
   * off the line prices above, so putting it in the running total would
   * discount the same goods twice and the column would stop adding up.
   */
  const memberOrderDiscount = memberActive && benefits ? Math.max(0, benefits.order_discount_iqd) : 0;
  /** The whole saving — the headline, and never a row. */
  const memberSavingTotal = memberActive && benefits ? Math.max(0, benefits.discount_total_iqd) : 0;
  /** The part already inside the prices above, named when the two differ. */
  const memberUnitDiscount = memberActive && benefits ? Math.max(0, benefits.unit_discount_iqd) : 0;
  /** The membership's half of the delivery fee, when it has one. */
  const memberShipping =
    memberActive && benefits && benefits.shipping.eligible && benefits.shipping.subsidy_iqd > 0
      ? benefits.shipping
      : null;
  /**
   * THE TWO TAX ROWS ARE ONE DECISION, NOT TWO.
   *
   * The exemption is shown as its own row only when this screen is also
   * naming the membership that earned it, so the row ABOVE must carry the
   * figure the two net against — and the CHARGED figure whenever that row is
   * not going to appear. Reading the gross figure from one condition and the
   * exemption from another is how a column ends up overstating the total by
   * an exemption it never displayed: the three quote fields above are
   * deliberately optional, so a payload carrying the tax pair without a
   * resolvable `membership_benefits` is exactly the skew they exist to
   * survive.
   */
  // A tax the WINTER EVENT waived (DECISIONS row 386) is not the membership's to claim.
  const showCodExemption = memberActive && codTaxExemption > 0 && benefits?.cod_tax?.exemption_source !== 'winter_event';
  const codTaxRowIqd = showCodExemption ? codTaxBeforeExemption : codTaxIqd;
  const shippingWaived = !!quote && quote.shipping.total_iqd < quote.shipping.total_before_waiver_iqd;
  const shippingNeedsConfig = !!quote && quote.shipping.needs_config.length > 0;
  const requiredPolicies = quote?.policies ?? [];
  const beforeDiscounts = total + shippingIqd;
  // THE SERVER'S NUMBER WINS THE MOMENT THERE IS ONE.
  //
  // The local arithmetic below is a placeholder for the second before the
  // first quote lands, and it is not the shop's pricing: it never subtracts
  // the coupon, so a customer with a valid code was shown the discount as a
  // line and then a total that ignored it — more than the server would
  // actually charge. `total_iqd` and `due_on_delivery_iqd` come from the same
  // function that prices the order at creation, so showing them is the only
  // way the screen and the charge can agree.
  const localPoints = usePoints ? Math.min(pointBalance, beforeDiscounts) : 0;
  const pointsDiscount = quote ? quote.points.applied_iqd : localPoints;
  const orderTotal = quote ? quote.total_iqd : beforeDiscounts - localPoints;
  /**
   * THE TOTALS IN THE SHOP'S DOLLARS (DECISIONS row 248): Σ each line's dollar price, plus ONE
   * conversion of what the dinar figure holds beyond them (delivery, COD tax, warranty, points, a
   * coupon, a membership, lines without one). Null while prices are read in dinars. The order total is
   * still printed in dinars first (`moneyBoth`): the dinar is what is charged.
   */
  // Each line's dollar BASE: every fee on top of it, and every line without one, is the converted remainder.
  const usdLines = summaryLines.map((l) => (l.gift ? null : l.lineUsdBase)).filter((l): l is UsdLine => l !== null);
  const subtotalUsd = usdTotal(total, usdLines);
  const orderTotalUsd = usdTotal(orderTotal, usdLines);
  /** A colour group's total in dollars: the sum of its lines' (they are its whole dinar total). */
  const groupUsd = (lines: ReadonlyArray<{ lineTotal: number; lineUsdBase: UsdLine | null; gift?: unknown }>) =>
    usdTotal(
      lines.reduce((n, l) => n + l.lineTotal, 0),
      lines.map((l) => (l.gift ? null : l.lineUsdBase)).filter((l): l is UsdLine => l !== null)
    );

  // Advance payment logic: "pay in advance" is the wallet method (the legacy
  // `full_advance` id means the same thing), and it covers the whole total —
  // the server refuses a half advance (worker/lib/paymentPolicy.ts).
  /**
   * THE PROMO FIELD IS OPEN WHEN THERE IS SOMETHING TO SEE IN IT.
   *
   * A customer who already has a code on this order must be able to find it
   * and take it off; hiding the field behind a link they have no reason to
   * press would strand them. So the disclosure is a floor, not a gate: they
   * can open it, and a live coupon opens it for them.
   */
  const promoOpen = showPromoField || !!quote?.coupon || !!couponCode;
  /**
   * «خصم ليفو كير» (row 358). The server's coupon figure holds the typed code AND the Care offers; the two
   * rows of the summary split it — the code's row carries what is left after the Care part, so the column
   * still adds up to the server's total and nothing is subtracted twice.
   */
  const careOfferOff = Math.min(Math.max(0, Number(quote?.care_offer_discount_iqd) || 0), Math.max(0, Number(quote?.coupon?.discount_iqd) || 0));
  const codeOff = Math.max(0, (Number(quote?.coupon?.discount_iqd) || 0) - careOfferOff);
  const careOffByLine = new Map<string, number>();
  for (const o of quote?.care_offers ?? []) careOffByLine.set(o.cart_item_id, (careOffByLine.get(o.cart_item_id) ?? 0) + (Number(o.discount_iqd) || 0));
  /**
   * What the order would come to with this code on it: the page's own question, asked aside.
   * Silent, and it touches neither the page's quote nor its busy state.
   */
  const quoteWithCoupon = async (code: string, signal: AbortSignal) => {
    const { quote: withCode } = await api.post<{ quote: CheckoutQuoteDto }>(
      '/api/orders/quote',
      {
        addressId: selectedAddressId,
        deliveryMethodId: deliveryMethod,
        paymentMethodId: paymentMethod || undefined,
        itemIds: items.map((i) => i.id),
        usePoints,
        useWallet: useWalletBalance,
        protectedDelivery,
        supportCode: supportRef || undefined,
        couponCode: code,
      },
      { signal, mascot: 'silent' }
    );
    return { total_iqd: withCode.total_iqd, count: withCode.coupon?.pool?.length ?? 1 };
  };
  /** A code reaches the order here, from the box or from the reward coupons' row: the customer asked for that quote. */
  const applyCouponCode = (code: string) => {
    setCouponError('');
    // Only a code that CHANGES the quote marks it: re-applying
    // the code already in force starts no request, and a mark
    // left standing would be taken by the next background one.
    if (code !== couponCode) customerQuote.mark();
    setCouponCode(code);
  };

  const isPrepaidMethod = paymentMethod === 'wallet' || paymentMethod === 'full_advance';
  const isBnplMethod = paymentMethod === 'bnpl';
  const isGiniMethod = paymentMethod === 'gini';
  /**
   * THE NUMBER IS VALID OR IT IS NOT — the same expression the server tests.
   * Trimmed because a number pasted out of the Gini app arrives with the
   * whitespace around it, and refusing that would be a refusal about a space.
   */
  const giniOrderNoTrimmed = giniOrderNo.trim();
  const giniOrderNoValid = GINI_ORDER_NO_RE.test(giniOrderNoTrimmed);
  /**
   * THE TWO GINI FIGURES ARE THE SERVER'S OR THEY DO NOT EXIST.
   *
   * There is no local fallback on purpose. The split is computed inside the
   * one function that prices the order, where it is carved OUT of the payable
   * the delivery fee is already inside; any arithmetic repeated here would be
   * a second opinion about how much is due at a customer's door. Until a quote
   * lands the rows read 0 — and the button is blocked on the missing quote
   * anyway, so no order can be placed against them.
   */
  const giniPaidIqd = isGiniMethod ? quote?.gini?.paid_iqd ?? 0 : 0;
  const giniDeliveryDueIqd = isGiniMethod ? quote?.gini?.delivery_due_iqd ?? 0 : 0;
  // The door amount's two parts, as the server named them (never subtracted
  // here). A membership on a Gini order is cash at the door with the fee.
  const giniFeeDueIqd = isGiniMethod ? quote?.gini?.delivery_fee_due_iqd ?? 0 : 0;
  const giniMembershipDueIqd = isGiniMethod ? quote?.gini?.membership_due_iqd ?? 0 : 0;
  /**
   * How long the order waits for its receipt scan, in the warning's sentence.
   * Unlike the two figures above this DOES fall back — to «٢٤ ساعه», the
   * owner's own number and the shipped default — because it is a promise
   * about time, not an amount of money, and a sentence with a hole in it
   * explains nothing at all.
   */
  const giniHoldHours = (() => {
    const h = quote?.gini?.hold_hours;
    return typeof h === 'number' && Number.isFinite(h) && h > 0 ? Math.trunc(h) : 24;
  })();
  const requiredAdvance = isPrepaidMethod ? orderTotal : 0;
  const isAdvanceRequired = requiredAdvance > 0;

  // Force wallet usage if advance is required
  useEffect(() => {
    if (isAdvanceRequired) {
      setUseWalletBalance(true);
    }
  }, [isAdvanceRequired]);

  // Calculate wallet discount
  const isWalletActive = isAdvanceRequired || useWalletBalance;
  const walletDiscount = quote
    ? quote.wallet.applied_iqd
    : isWalletActive
      ? Math.min(walletBalanceIQD, orderTotal)
      : 0;

  /**
   * THE WALLET FIGURE MUST BE THE ONE THE SERVER WILL CHARGE FROM.
   *
   * `walletDiscount` above already prefers the quote. The BALANCE shown beside
   * the toggle, and the toggle's own disabled test, still read
   * `balanceUsdCents` — the SETTLED balance out of `WalletContext`, with no
   * hold accounting at all. The server charges from the SPENDABLE balance
   * (`getAvailableBalances`: "pending deposits and pending points are NEVER
   * spendable") and refuses with INSUFFICIENT_BALANCE when the advance is not
   * covered. A customer with an open hold — a checkout they abandoned twenty
   * minutes ago — was shown a sufficient balance and an enabled button, and
   * was refused at the last step.
   *
   * `quote.wallet` carries the spendable balance, what was applied and what
   * the advance requires, all computed by the same function that prices the
   * order at creation. The context value survives only as the placeholder for
   * the second before the first quote lands.
   */
  const walletBalanceShown = quote ? quote.wallet.balance_iqd : walletBalanceIQD;
  const isBalanceSufficient = quote
    ? quote.wallet.applied_iqd >= quote.wallet.required_advance_iqd
    : walletDiscount >= requiredAdvance;
  const consentSatisfied = requiredPolicies.length === 0 || policyAccepted;
  /**
   * THE SERVER ALREADY ANSWERED "MAY THIS BE BOUGHT?".
   *
   * `can_checkout` comes back on every quote and was declared in the DTO but
   * never read, while the client re-derived the same verdict from its own
   * pieces. Two implementations of one rule is how a screen comes to enable a
   * button the door will refuse. The client conditions stay — they are what
   * disables the button BEFORE the first quote lands, and what explains why —
   * but the server's answer is the last word.
   */
  const serverAllows = quote ? quote.can_checkout !== false : true;

  /**
   * «سعر تقديري» (docs/SMART_PRICING.md §6.1–6.2). The quote says which lines
   * are at an estimated price (`estimate`); this screen knows which words it
   * shows. Nothing here decides a price: the box, the button and the refusals
   * only follow the server's answer.
   */
  const estimateLang = estimateLangOf(lang);
  const estimate = quote?.estimate ?? null;
  /** The quote's notice is newer than this bundle's words: a tab cannot acknowledge words it does not show. */
  const estimateStale = !!estimate && estimate.notice_version !== ESTIMATE_NOTICE_VERSION;
  /** The owner's emergency brake (`price_estimate_control.ordering_enabled = 0`): the order door refuses it too. */
  const estimatePaused = !!quote && (quote.blockers.includes('PRICE_ESTIMATE_ORDERING_PAUSED') || estimate?.ordering_paused === true);

  /**
   * ═══ «عند الضغط على تأكيد الطلب لا يحدث شيء» ═══
   *
   * THE BUTTON AND THE REASON ARE NOW ONE EXPRESSION, and that is the whole
   * fix. There were eight conjuncts deciding whether the order could be
   * placed, the button was `disabled` on their conjunction, and `placeOrder`
   * ALSO early-returned on it — so any one of them going false produced a
   * grey button that did nothing and said nothing.
   *
   * The commonest way in was the printer advance. A cart with a printer going
   * to a home address folds 50,000 IQD into `required_advance_iqd`
   * (worker/routes/orders.ts, `printerHomeDeliveryAdvanceIqd`), so a customer
   * whose Levo wallet holds less than that fails `isBalanceSufficient` and can
   * never place the order. There WAS a sentence for it — in the document flow,
   * on a wide screen. On a phone the button lives in a fixed bottom bar and
   * the explanation was somewhere above the fold, which is indistinguishable
   * from a broken button.
   *
   * ORDER MATTERS: the list runs from what the customer can fix soonest to
   * what they can fix last, so the sentence names the NEXT thing to do rather
   * than the last thing that happens to be wrong.
   *
   * `quoteLoading` deliberately returns null: it disables the button (below)
   * but it is not a refusal, it is a wait, and the button already says
   * «جارٍ…» for it.
   */
  const blockReason: string | null = (() => {
    if (submitting || quoteLoading) return null;
    if (items.length === 0) return S.blockEmpty;
    if (!selectedAddressId) return S.blockAddress;
    if (!deliveryMethod) return S.blockDelivery;
    if (!paymentMethod) return S.blockPayment;
    /**
     * «بعد وضع رقم الطلب داخل تطبيق جني المكون من ٦ ارقام» — a CONJUNCT, and
     * never an early return in `placeOrder`.
     *
     * It sits here, immediately after the payment choice, because it is part
     * of that choice: the field it names is open on screen the moment Gini is
     * selected, so this is the thing the customer can fix soonest of all the
     * refusals below it. The server refuses the same order with
     * GINI_ORDER_NO_REQUIRED; this is what stops the tap that would earn that
     * refusal, and says which six digits are missing.
     */
    if (isGiniMethod && !giniOrderNoValid) return S.giniOrderNoBlock;
    if (shippingNeedsConfig) return S.needsConfig;
    // Phase 2: a membership that can no longer be bought is left out of the total and refused at the door —
    // said here with its fix (remove it under the printer), so the press is never the first to learn it.
    if (quote?.membership && !quote.membership.ok) {
      const code = (quote.membership as CartMembershipRefusal).code;
      return servicesErrorText(code, psLang) || PS_STRINGS[psLang].memberBlocked[code] || PS_STRINGS[psLang].unavailable;
    }
    /**
     * «سعر تقديري» (§6.1–6.2): two refusals the box cannot answer come before
     * it — a tab older than the notice reloads, and the owner's pause is said
     * in the contract's words (never «تعذّر تسعير هذا الطلب», which it is not)
     * — and the acknowledgement itself is required, beside the consent.
     */
    if (estimateStale) return S.estimateStale;
    if (estimatePaused) return estimateRefusalText('PRICE_ESTIMATE_ORDERING_PAUSED', estimateLang) ?? S.blockQuote;
    if (!consentSatisfied) return S.policyRequired;
    if (estimate && !estimateAck) return S.estimateAckBlock;
    /**
     * The full-advance method with a short balance is not the printer-advance
     * refusal (`S.blockAdvance` sends the customer to store pickup). It is the
     * owner's own case — «لديه في الرصيد عشرين ألف» — and the answer is the
     * partial path: cash on delivery with the wallet switch on.
     */
    if (!isBalanceSufficient && isPrepaidMethod && filteredPaymentMethods.some((m) => m.id === 'cash')) {
      return loc(
        'رصيدك لا يغطي كامل المبلغ — اختر الدفع عند الاستلام مع «استخدام رصيد المحفظة» ليُخصم رصيدك ويُدفع الباقي عند الاستلام.',
        'Your balance does not cover the full amount — choose cash on delivery with «Use wallet balance» to deduct your balance and pay the rest on delivery.',
        'باڵانسەکەت هەموو بڕەکە ناگرێتەوە — پارەدان لە کاتی گەیاندن هەڵبژێرە لەگەڵ «بەکارهێنانی باڵانسی جزدان» بۆ ئەوەی باڵانسەکەت ببڕدرێت و ئەوەی دەمێنێتەوە لە کاتی وەرگرتن بدرێت.'
      );
    }
    if (!isBalanceSufficient) return S.blockAdvance;
    // «حد الفلامنت الشهري» (0245): the limit, what is left and the plan that raises it — before the generic refusal.
    if (quote?.filament_limit) {
      return filamentLimitRefusal({ code: 'FILAMENT_LIMIT', details: quote.filament_limit }, lang as 'ar' | 'en' | 'ckb')
        ?? apiRefusal({ code: 'FILAMENT_LIMIT' }, lang as 'ar' | 'en' | 'ckb');
    }
    if (!serverAllows) return S.blockQuote;
    /**
     * A QUOTE THAT NEVER ARRIVED IS A REFUSAL, NOT A PERMISSION.
     *
     * `serverAllows` read `quote ? … : true` — open by default — so a quote
     * the server had REFUSED (an out-of-stock line makes it 400 rather than
     * price) left `quote === null` and the guard waved the order through to a
     * door that would throw. Closed by default is the honest direction: the
     * screen cannot claim an order is placeable when the only authority on
     * that question failed to answer.
     */
    if (!quote) return S.blockQuote;
    return null;
  })();

  const canCompleteOrder = blockReason === null && !submitting && !quoteLoading;

  /** One sentence, rendered wherever the button is — including the phone's
   *  fixed bar, which is the screen the owner reported this from. */
  const blockNotice =
    blockReason && !submitError ? (
      <p
        role="alert"
        data-checkout-block-reason
        className="text-[12px] leading-snug text-danger font-medium flex items-start gap-1.5"
      >
        <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 shrink-0 mt-px" />
        <span>
          <span className="sr-only">{S.blockedLabel} </span>
          {blockReason}
        </span>
      </p>
    ) : null;

  /**
   * THE SERVER'S REFUSAL TRAVELS WITH THE BUTTON TOO.
   *
   * `blockNotice` above answers «why is the button grey». This answers the
   * harder half of the same complaint — «عند الضغط على تأكيد الطلب لا يحدث
   * شيء» — the press that WAS allowed and that the server then refused: a
   * coupon that hit its per-user limit, a delivery day that closed overnight,
   * a BNPL eligibility that changed since the quote. Every one of those lands
   * in `submitError`, and `submitError` was printed in ONE place: the document
   * flow at the tail of the summary column, which on a phone is a viewport or
   * more below the fixed bar the customer just tapped. Worse, `blockNotice`
   * is suppressed while `submitError` is set — so the bar went from one
   * message to NONE at the exact moment there was most to say, and the tap
   * read as «لا يحدث شيء» for every server-side refusal.
   *
   * It renders in the bar, and the flow copy below it is `hidden lg:` — so a
   * phone customer gets exactly one `role="alert"`, next to the thumb that
   * caused it, and a wide screen keeps the centred sentence under the rail.
   */
  const submitNotice = submitError ? (
    <p
      role="alert"
      data-checkout-submit-error
      className="text-[12px] leading-snug text-danger font-medium flex items-start gap-1.5"
    >
      <AlertCircle aria-hidden="true" className="w-3.5 h-3.5 shrink-0 mt-px" />
      <span>{submitError}</span>
      {unavailableInCart ? (
        <button type="button" data-checkout-back-to-cart onClick={() => navigate('/cart')} className="shrink-0 underline underline-offset-2">
          {loc('العودة إلى السلة', 'Back to cart', 'گەڕانەوە بۆ سەبەتە')}
        </button>
      ) : null}
    </p>
  ) : null;

  const amountRemainingOnDelivery = quote ? quote.due_on_delivery_iqd : orderTotal - walletDiscount;
  const bnplFinancedIqd = isBnplMethod
    ? quote?.bnpl?.financed_iqd ?? Math.max(0, orderTotal - walletDiscount)
    : 0;

  /**
   * THE WALLET ROW'S STATE, in one place (see the row's own comment).
   *
   * Locked on a Gini order (the server applies 0 there), on the full-advance
   * method (the wallet already pays everything, so the switch is forced on),
   * and on an empty balance. `walletLockReason` is the sentence printed beside
   * a locked switch; the full-advance case has its own note (short or not),
   * so it carries none here.
   */
  const walletSwitchOn = isWalletActive && !isGiniMethod;
  const walletSwitchLocked = isGiniMethod || isAdvanceRequired || walletBalanceShown === 0;
  const walletLockReason: string | null = isGiniMethod
    ? loc(
        'لا يُستخدم رصيد المحفظة مع جني: قيمة المنتج تُموَّل داخل تطبيق جني، ويُدفع رسم التوصيل فقط عند الاستلام.',
        'Your wallet balance cannot be used with Gini: the purchase is financed inside the Gini app, and only the delivery fee is paid on delivery.',
        'باڵانسی جزدان لەگەڵ جینی بەکارناهێنرێت: نرخی بەرهەمەکە لە ناو ئەپی جینی دابین دەکرێت، و تەنها کرێی گەیاندن لە کاتی وەرگرتن دەدرێت.'
      )
    : !isAdvanceRequired && walletBalanceShown === 0
      ? loc('لا يوجد رصيد في محفظتك لاستخدامه.', 'Your wallet has no balance to use.', 'هیچ باڵانسێک لە جزدانەکەتدا نییە بۆ بەکارهێنان.')
      : null;
  /** Where «use part of the balance, pay the rest at the door» sends a
   *  customer whose balance is short of the full-advance method: cash, when
   *  the server offers it on this cart. */
  const partialWalletMethodId = filteredPaymentMethods.some((m) => m.id === 'cash') ? 'cash' : null;
  /** What is left after the wallet — the SERVER's figure for the chosen method. */
  const walletRemainderIqd = isBnplMethod ? bnplFinancedIqd : amountRemainingOnDelivery;

  const placeOrder = async () => {
    if (!canCompleteOrder) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const data = await api.post<{ order: ApiOrder; invoice_no?: string | null }>('/api/orders', {
        addressId: selectedAddressId,
        deliveryMethodId: deliveryMethod,
        protectedDelivery,
        paymentMethodId: paymentMethod,
        // The Gini order the customer already placed in the app — the only
        // handle we have on a purchase Levonis did not process. Sent ONLY on a
        // Gini order: on any other method it is not part of the input the
        // server parses, and a stray value there would be a number attached to
        // an order nobody can reconcile against Gini.
        giniOrderNo: isGiniMethod ? giniOrderNoTrimmed : undefined,
        useWallet: isWalletActive,
        usePoints,
        itemIds: items.map((i) => i.id),
        // The customer's day, or absent for «في أقرب وقت». It reaches the
        // server ONLY here: it changes no price, so putting it on the quote
        // would re-price the whole cart on every tap of a chip.
        requestedDeliveryDate: requestedDay || undefined,
        idempotencyKey: idempotencyKeyRef.current,
        // §3.3: attribution only — the server answers with the frozen
        // support snapshot and an unchanged total.
        supportCode: supportRef || undefined,
        // Only the code the QUOTE was already priced with, so the total the
        // customer just agreed to is the total the server computes.
        couponCode: couponCode || undefined,
        // What the code took on this screen: a pool of reward coupons that has since
        // shrunk is refused with the new total, never charged quietly (row 295).
        couponDiscountSeen: quote?.coupon ? Number(quote.coupon.discount_iqd) || 0 : undefined,
        // Phase 5: the Levo Care part offers THIS screen showed and their total. An offer that ended, was revoked
        // or was spent since is refused (CARE_OFFER_CHANGED) with the new total, never charged quietly.
        careOffersSeen: quote ? (quote.care_offers ?? []).map((o) => o.grant_id) : undefined,
        careOfferDiscountSeen: quote ? Number(quote.care_offer_discount_iqd) || 0 : undefined,
        // Phase 2 (0235): the membership charge THIS screen showed; a different live figure is refused
        // (MEMBERSHIP_PRICE_CHANGED) instead of charged quietly.
        membershipChargeIqd: quote?.membership?.ok ? quote.membership.charge_iqd : undefined,
        // Versioned consent (§7): only sent once the customer explicitly
        // checked the unchecked-by-default box for these exact versions.
        policyLocale: lang,
        policyAcceptance: policyAccepted
          ? requiredPolicies.map((p) => ({ key: p.key, version: p.version }))
          : [],
        // «سعر تقديري» (§6.2): the version of the notice THIS screen showed and the customer ticked — sent only
        // then; the server requires it to equal its own whenever a line is estimated.
        price_estimate_ack: estimate && estimateAck ? ESTIMATE_NOTICE_VERSION : undefined,
      });
      setPlacedInvoiceNo(data.invoice_no ?? null);
      setPlacedOrder(data.order);
      // The order took its code with it. Remembered, the next checkout in this tab
      // would send it again, and a spent reward code still opens this customer's
      // later coupons: they would go on an order nobody asked them for (DECISIONS row 295).
      storePromo('');
      /**
       * NOBODY ASKED FOR THIS REQUEST, SO THE CHARACTER MUST NOT PERFORM IT.
       *
       * The balance changed, so it is re-read — but the customer pressed
       * «تأكيد الطلب», not «refresh my wallet». Unwrapped, this `GET
       * /api/wallet` went through the ordinary request funnel:
       * `requestFeedbackPolicy` marks a GET silent only for the poll routes
       * and the two auth reads, so 120ms later `mascot.begin('loading')` took
       * the `loading` WORK state at priority 80 — and `celebrate` is a
       * reaction at 65. For the whole wallet round trip the character wore the
       * loading face, on top of the one moment in this application that is
       * supposed to be merry.
       *
       * `duringBackgroundRefresh` raises the flag around the SYNCHRONOUS start
       * of the call only, and `beginRequestFeedback` runs synchronously inside
       * `request`, so this lands on exactly this GET and on nothing the
       * promise starts later. It is preferred to adding `/api/wallet` to the
       * silent list: the wallet page's own refresh IS foreground work and
       * should keep its loading face.
       *
       * AND IT WAITS FOR THE CELEBRATION. Started here, it ran its request,
       * its JSON parse and a WalletProvider re-render on the same frames as
       * the confirmation mounting and the character popping onto its stage —
       * main-thread work nobody was waiting for, at the one moment the owner
       * saw «lagging». Nothing on the confirmation shows the balance, so it
       * loses nothing by starting CELEBRATION_MOTION_MS later. Not cancelled
       * on unmount: the provider it refreshes outlives this page, and a
       * customer who taps «طلباتي» straight away still gets a fresh balance.
       */
      window.setTimeout(() => {
        duringBackgroundRefresh(() => refreshWallet()).catch(() => {});
      }, CELEBRATION_MOTION_MS);
      /**
       * §15 — THE ONE MOMENT THAT DESERVES MORE THAN THE HOUSE SUCCESS.
       *
       * Every mutation in the app already drives a small success face through
       * the request funnel, which is right for adding a filament to the cart
       * and much too small for the order it has been building towards. The
       * page names what happened; the controller decides what that looks like
       * and outranks the generic reaction it has already queued.
       */
      mascot.outcome('ordered');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        navigate('/auth');
        return;
      }
      /**
       * THE LAST SCREEN BEFORE PAYMENT SPEAKS THE CUSTOMER'S LANGUAGE (§15.3).
       *
       * `HttpError` carries one untranslated sentence, and this branch rendered
       * it verbatim — so an Arabic or Sorani customer read English prose
       * wrapped around an Arabic product name, with the machine code in
       * parentheses and no bidi isolation, at the highest-stakes moment in the
       * app. `apiRefusal` decodes the CODE from the trilingual table and falls
       * back to the server's sentence only for codes that already had one.
       */
      const msg = refusalWithCounter(err, lang, 'Order could not be placed. Please try again.');
      setUnavailableInCart(err instanceof ApiError && err.code === 'PRODUCT_CURRENTLY_UNAVAILABLE');
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_BALANCE') {
        /* `dir === 'rtl'` is true for Arabic AND for Kurdish, so the ternary
           this replaces was a DIRECTION test wearing a language test's clothes
           and handed every Sorani reader the Arabic prefix — the exact trap
           the comment above the summary column narrates. `S.blockAdvance` is
           hand-written in ar/en/ckb and is already what line ~1343 shows for
           this same condition BEFORE the press, so the sentence no longer
           changes its mind between the block and the refusal. */
        setSubmitError(`${S.blockAdvance} — ${msg}`);
      } else if (err instanceof ApiError && err.code === 'POLICY_ACCEPTANCE_REQUIRED') {
        setPolicyAccepted(false);
        setConsentResetNote(true);
        setSubmitError(S.policyRequired);
      } else if (err instanceof ApiError && err.code === 'SHIPPING_NEEDS_CONFIG') {
        setSubmitError(S.needsConfig);
      } else if (err instanceof ApiError && err.code === 'PRICE_ESTIMATE_ACK_REQUIRED') {
        /**
         * «سعر تقديري» (§6.2): the order holds an estimated line this screen had
         * not acknowledged — a label that landed after the quote, or a tab that
         * never showed it. The server answers with the FRESH quote: it is drawn
         * at once (the notice and the box appear, the box unticked), and the
         * contract's sentence says what to do. Nothing was written.
         */
        const fresh = err.details?.quote as CheckoutQuoteDto | undefined;
        if (fresh && Array.isArray(fresh.lines) && fresh.shipping && Array.isArray(fresh.policies)) {
          const sig = quoteSignature(fresh);
          if (quoteSignatureRef.current && quoteSignatureRef.current !== sig) {
            setPolicyAccepted((prev) => {
              if (prev) setConsentResetNote(true);
              return false;
            });
          }
          quoteSignatureRef.current = sig;
          setQuote(fresh);
        }
        setEstimateAck(false);
        setSubmitError(msg);
      } else if (err instanceof ApiError && err.code === 'MEMBERSHIP_PRICE_CHANGED') {
        /**
         * Phase 2 (0235): the membership's price or upgrade credit moved between the quote and the press.
         * Nothing was written. The screen re-quotes (the new figure and total are drawn), the consent is
         * asked again as on any moved total, and the customer presses again knowing it.
         */
        setPolicyAccepted((prev) => {
          if (prev) setConsentResetNote(true);
          return false;
        });
        setQuoteNonce((n) => n + 1);
        setSubmitError(msg);
      } else if (err instanceof ApiError && err.code === 'CARE_OFFER_CHANGED') {
        // Phase 5: a Levo Care part offer ended, was revoked or was spent since this screen's quote. Nothing was
        // written; the fresh quote is drawn exactly as for a reward pool that shrank (the branch below).
        const fresh = err.details?.quote as CheckoutQuoteDto | undefined;
        if (fresh && Array.isArray(fresh.lines) && fresh.shipping && Array.isArray(fresh.policies)) {
          const sig = quoteSignature(fresh);
          if (quoteSignatureRef.current && quoteSignatureRef.current !== sig) {
            setPolicyAccepted((prev) => {
              if (prev) setConsentResetNote(true);
              return false;
            });
          }
          quoteSignatureRef.current = sig;
          setQuote(fresh);
        } else {
          setQuoteNonce((n) => n + 1);
        }
        setSubmitError(msg);
      } else if (err instanceof ApiError && err.code === 'COUPON_POOL_CHANGED') {
        /**
         * THE COUPONS TAKE LESS THAN THIS SCREEN SAID (one ended while the page was
         * open, or another tab spent it; DECISIONS row 295). Nothing was written. The
         * server answers with the fresh quote: the new total is drawn at once, a
         * total that moved resets the consent as any re-quote does, and the customer
         * presses again knowing it.
         */
        const fresh = err.details?.quote as CheckoutQuoteDto | undefined;
        if (fresh && Array.isArray(fresh.lines) && fresh.shipping && Array.isArray(fresh.policies)) {
          const sig = quoteSignature(fresh);
          if (quoteSignatureRef.current && quoteSignatureRef.current !== sig) {
            setPolicyAccepted((prev) => {
              if (prev) setConsentResetNote(true);
              return false;
            });
          }
          quoteSignatureRef.current = sig;
          setQuote(fresh);
        }
        setSubmitError(msg);
      } else if (err instanceof ApiError && couponCode && COUPON_FAILURES.has(err.code ?? '')) {
        /**
         * THE CODE STOPPED BEING VALID BETWEEN THE QUOTE AND THE PRESS (switched
         * off, spent, not this buyer's). The same answer the quote path gives:
         * said beside the code field in the reader's language, and the code is
         * dropped so the quote re-runs without it and a second press does not
         * meet the same refusal.
         */
        setCouponError(apiRefusal(err, lang as 'ar' | 'en' | 'ckb', ''));
        setCouponCode('');
        storePromo('');
        setSubmitError(msg);
      } else if (err instanceof ApiError && (err.code ?? '').startsWith('DELIVERY_DAY_')) {
        /**
         * THE DAY WAS REFUSED, AND THE ORDER IS ONE TAP FROM GOING THROUGH.
         *
         * The server checks the requested day against ITS Baghdad day and the
         * ceiling it is about to freeze, so this is what a device clock a day
         * out — or a checkout left open across midnight — arrives at. Clearing
         * the pick rather than retrying silently is the honest half: the
         * customer is told their day was not taken and that the order will now
         * go out as soon as possible, and they press the button again.
         */
        setRequestedDay(null);
        setSubmitError(S.dayRefused);
      } else {
        setSubmitError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Versioned-policy consent block (§7): unchecked by default, links to the
  // published documents, resets on material quote changes. Rendered above
  // both CTAs. Nothing renders while no policy is published (honest empty).
  /**
   * ONE PLACE-ORDER BUTTON.
   *
   * There were two, and they had drifted: the mobile copy was missing the
   * "insufficient balance" explanation and the implicit-policy note, so a
   * phone customer got a disabled button and no reason for it. Worse, the
   * mobile copy lived INSIDE the form column, and below `lg` the root is
   * `flex-col` — so DOM order was visual order and the button rendered ABOVE
   * the entire order summary. The customer confirmed the purchase before ever
   * seeing the price; its own warning even read "the total above has been
   * updated" while the total was below it.
   *
   * The messages stay in the document flow, where they can be read and
   * scrolled to. The button is in the rail on a wide screen and in a fixed
   * bottom bar on a phone, so it is always after the summary and always
   * reachable.
   */
  const orderButton = (
    <button
      type="button"
      data-testid="checkout-place-order"
      onClick={placeOrder}
      disabled={!canCompleteOrder}
      /* A disabled button is a refusal a screen reader never hears; `aria-busy`
         is what says the two waits above are waits. */
      aria-busy={submitting || quoteLoading}
      className="lv-button lv-button-primary w-full min-h-[52px] text-base"
    >
      {/* `blockReason` returns null for `quoteLoading` BECAUSE OF THIS LINE —
          a re-quote is a wait, not a refusal, and must not be drawn in the red
          `role="alert"` block. That bargain was only half kept: the label never
          read `quoteLoading`, so a customer who flipped the wallet switch or
          picked «الدفع عند الاستلام» and tapped straight away met a dimmed
          button that still said «تأكيد الطلب» and explained nothing — the dead
          button again. `S.quoteLoading` is the same sentence the delivery row
          shows, already hand-written in all three languages. */}
      {/* «اطلب بالسعر التقديري» (§5.3): an order holding an estimated line says so on the verb itself. */}
      {submitting
        ? loc('جارٍ تأكيد الطلب…', 'Placing order…', 'داواکاری دەنێردرێت…')
        : quoteLoading
        ? S.quoteLoading
        : estimate
        ? ESTIMATE_STRINGS.checkoutButton[estimateLang]
        : loc('تأكيد الطلب', 'Place order', 'دڵنیاکردنەوەی داواکاری')}
    </button>
  );

  const consentBlock =
    requiredPolicies.length > 0 ? (
      <div className="mt-4 mb-4 p-4 rounded-lg border border-border-subtle space-y-3">
        <div className="text-xs uppercase tracking-widest text-text-muted">{S.policyTitle}</div>
        <label className="flex items-start gap-3 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={policyAccepted}
            onChange={(e) => {
              setPolicyAccepted(e.target.checked);
              if (e.target.checked) setConsentResetNote(false);
            }}
            className="mt-0.5 w-4 h-4 shrink-0 accent-white"
          />
          <span className="text-xs text-text-secondary font-light leading-relaxed">
            {S.policyAgree}{' '}
            {requiredPolicies.map((p, i) => (
              <React.Fragment key={p.key}>
                {i > 0 && <span className="text-text-muted"> · </span>}
                <a
                  href={`/policies/${encodeURIComponent(p.key)}?version=${p.version}&lang=${lang}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline text-text-primary hover:text-text-secondary"
                >
                  {S.policyNames[p.key] ?? p.key}
                </a>
                <span className="text-text-muted text-[10px]"> ({S.version} {p.version})</span>
              </React.Fragment>
            ))}
          </span>
        </label>
        {/* «مهرجان الشتاء» (DECISIONS row 386): the delivery policy says the delivery costs, the courier
            tax and the printer advance fall on the customer; while the event waives them the published
            text stays as it is (an edit would force a new version and a re-acceptance —
            tests/policyHashLedger.test.ts), and this line beside its link says what the event changes. */}
        {quote?.winter_event && (quote.winter_event.perks.freeHomeDelivery || quote.winter_event.perks.noCourierTax || quote.winter_event.perks.noPrinterAdvance) && (
          <p className="text-[11px] text-emerald-400 font-light leading-relaxed" data-checkout-winter-policy-note>
            {loc(
              'خلال مهرجان الشتاء يتحمل المتجر ما تُسقطه هذه الفاتورة من أجور التوصيل وضريبة شركة التوصيل وعربون الطابعة، رغم ما تذكره سياسة التوصيل.',
              'During the Winter Event the store bears the delivery fee, courier tax and printer advance this invoice drops, whatever the delivery policy says.',
              'لە ماوەی فێستیڤاڵی زستاندا فرۆشگاکە ئەو کرێی گەیاندن و باجی کۆمپانیای گەیاندن و پارەی پێشەکی پرینتەرە دەگرێتە ئەستۆ کە ئەم پسوولەیە لای دەبات، هەرچەندە سیاسەتی گەیاندن شتێکی تر دەڵێت.'
            )}
          </p>
        )}
        {consentResetNote && (
          <p className="text-xs text-amber-400/90 font-light flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
            {S.policyReset}
          </p>
        )}
        {!policyAccepted && !consentResetNote && (
          <p className="text-[11px] text-text-muted font-light">{S.policyRequired}</p>
        )}
      </div>
    ) : null;

  /**
   * «سعر تقديري» — THE NOTICE AND THE BOX (docs/SMART_PRICING.md §5.3, §6.1–6.2;
   * invariant I3). Drawn only when the quote holds an estimated line, beside
   * the consent and above the button: the notice (the price is an estimate,
   * the final price may differ, a change is sent to approve or cancel, nothing
   * extra is charged without approval), the REQUIRED box in the contract's
   * words, and the line that says the order can be cancelled — and what was
   * paid returned — until the final price is confirmed. A tab older than the
   * notice is told to reload instead of being handed a box it cannot honour.
   */
  const estimateBlock = estimate ? (
    <div data-checkout-estimate className="mt-4 mb-4 p-4 rounded-lg border border-warning/40 bg-warning/10 space-y-3">
      <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-text-secondary" data-checkout-estimate-notice>
        <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-warning" strokeWidth={1.5} />
        <span>{ESTIMATE_STRINGS.notice[estimateLang]}</span>
      </p>
      {estimatePaymentRefused && (
        <p className="text-[12px] leading-relaxed text-text-secondary" data-checkout-estimate-payment>
          {estimateRefusalText('PRICE_ESTIMATE_PAYMENT_NOT_ALLOWED', estimateLang)}
        </p>
      )}
      {estimateStale ? (
        <div className="flex flex-wrap items-center gap-3" data-checkout-estimate-stale>
          <p className="min-w-0 flex-1 text-[12px] font-medium leading-relaxed text-warning">{S.estimateStale}</p>
          <button type="button" onClick={() => window.location.reload()} className="lv-button lv-button-secondary lv-button-sm">
            {S.reload}
          </button>
        </div>
      ) : (
        <label className="flex items-start gap-3 cursor-pointer select-none">
          <input
            type="checkbox"
            data-checkout-estimate-ack
            checked={estimateAck}
            aria-required="true"
            onChange={(e) => setEstimateAck(e.target.checked)}
            className="mt-0.5 w-4 h-4 shrink-0 accent-white"
          />
          <span className="text-xs text-text-primary leading-relaxed">{ESTIMATE_STRINGS.checkoutAck[estimateLang]}</span>
        </label>
      )}
      <p className="text-[11.5px] text-text-muted font-light leading-relaxed" data-checkout-estimate-cancel>
        {ESTIMATE_STRINGS.checkoutCancel[estimateLang]}
      </p>
    </div>
  ) : null;

  if (placedOrder) {
    return (
      <div className="h-full min-h-0 w-full overflow-y-auto text-text-primary flex flex-col font-sans selection:bg-white/20">
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          {/*
            THE CHARACTER APPEARS; NOTHING FLIES DOWN THE PAGE.

            This was first a white disc with an `animate-ping` ring — a loop
            that said nothing and never stopped — and then a `stage` anchor the
            character FLEW to: a journey from the header down the page, with a
            wind-up against the direction of travel and a growth from header
            size to stage size on the way. The owner's verdict on that descent:
            «غير مناسب وغير مرح ويظهر الانيميشن عندما ينتقل من فوق الى الاسفل
            بشكل خاطئ وبشكل يظهر فيه lagging».

            So the stage is now APPEARED AT (`appearsInsteadOfTravelling` in
            src/components/bloub/anchors.ts): the character leaves the header
            and pops into being here, overshoots, and hops twice for joy, while
            a burst of confetti goes off behind it — all of it transform and
            opacity on the compositor (OrderCelebration, character/entrance.ts).
            It lands on the frame this panel mounts, so `celebrate` is played
            by the arrival (`mascot.navigationComplete('stage')`) and the
            news and the joy are the same moment.

            THIS SLOT STILL HAS NO ENTRANCE OF ITS OWN. It is the box the
            character measures; a panel that moved it would move the character
            with it. Everything BELOW it animates instead, and `y` is a
            transform, so none of it changes where this box is.

            UNDER REDUCED MOTION there is no burst, no pop and no hop: the
            character fades in on the stage wearing its celebrate face, and the
            heading says the rest.
          */}
          <div className="mb-8 flex items-center justify-center">
            <OrderCelebration />
          </div>

          {/*
            THE PAGE ARRIVES INSTEAD OF BEING FOUND ALREADY FINISHED.

            These carried `animate-in fade-in zoom-in-95 duration-700`, which
            emits no CSS in this build at all: Tailwind v4 here has no
            `tailwindcss-animate` plugin and `src/index.css` is a bare
            `@import "tailwindcss"`, so those four classes were inert and the
            whole panel appeared instantly and completely — while the mascot
            was still a second away from it. A finished page plus a late
            walking ball is most of «الحركة خاطئة».

            A short stagger on the house spring puts it right without making
            anybody wait for the one thing they came here for: the order
            number is on screen inside a fifth of a second, and the sequence is
            finished long before the character lands on it. `useMotion()`
            collapses the spring to a cross-fade and `m.travel()` to zero under
            prefers-reduced-motion, so the reduced path is an opacity fade with
            no offset and no stagger to sit through.
          */}
          <motion.h2
            className="text-2xl md:text-4xl font-normal mb-3 tracking-tight"
            initial={{ opacity: 0, y: m.travel(12) }}
            animate={{ opacity: 1, y: 0 }}
            transition={m.spring('ui')}
          >
            {loc('تم استلام طلبك بنجاح', 'Order Successfully Placed', 'داواکارییەکەت بە سەرکەوتوویی وەرگیرا')}
          </motion.h2>

          <motion.p
            className="text-text-muted max-w-md mx-auto mb-10 text-base font-light"
            initial={{ opacity: 0, y: m.travel(12) }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...m.spring('ui'), delay: m.reduced ? 0 : 0.06 }}
          >
            {loc(
              'شكراً لك. سنقوم بمعالجة طلبك وإعلامك بآخر التحديثات قريباً.',
              'Thank you. We will process your order and notify you with updates soon.',
              'سوپاس. داواکارییەکەت ئامادە دەکەین و بەم زووانە لە نوێترین هەواڵەکانی ئاگادارت دەکەینەوە.'
            )}
          </motion.p>

          <motion.div
            className="lv-surface-raised p-6 max-w-xs w-full mb-10"
            initial={{ opacity: 0, y: m.travel(12) }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...m.spring('ui'), delay: m.reduced ? 0 : 0.12 }}
          >
            <div className="text-xs text-text-muted mb-1 font-light">{loc('رقم الطلب', 'Order Number', 'ژمارەی داواکاری')}</div>
            <div className="text-lg font-mono tracking-widest text-text-primary">{placedOrder.id}</div>
            {placedInvoiceNo && (
              <div className="mt-4 pt-4 border-t border-border-subtle">
                <div className="text-xs text-text-muted mb-1 font-light">{S.invoiceNo}</div>
                <div className="text-sm font-mono tracking-wider text-text-primary">{placedInvoiceNo}</div>
              </div>
            )}
          </motion.div>

          {/*
            THE ORDER IS PLACED AND IT IS NOT YET CONFIRMED.

            «ملاحظه مهمه هنا للمستخدم ان الطلب لم يتم تاكيده الا بعد طلب من
            تطبيق جني وتاكيد مسح باركود الاستلام». The heading above this says
            «تم استلام طلبك بنجاح», which is true of every other method and
            only half true of this one — a Gini order sits at `pending` until
            the receipt barcode is scanned, and is cancelled if it never is.
            Leaving the customer with the general success line alone would be
            telling them the thing is done while a clock runs against it.

            Drawn off the SERVER'S state, not off the method the screen had
            selected: `awaiting_receipt` is the only state this sentence is
            true in, and an order that somehow arrived already scanned must
            not be handed a warning about a scan.
          */}
          {placedOrder.gini?.state === 'awaiting_receipt' ? (
            <div
              data-gini-pending
              className="lv-alert lv-alert-warning mb-10 w-full max-w-sm p-4 text-start"
            >
              <p className="flex items-start gap-2 text-[13px] font-medium text-warning">
                <AlertCircle aria-hidden="true" className="mt-px w-4 h-4 shrink-0" strokeWidth={1.5} />
                {S.giniPlacedTitle}
              </p>
              <p className="mt-2 text-[12px] font-light leading-relaxed text-text-secondary">
                {S.giniWarning(String(giniHoldHours))}
              </p>
              {placedOrder.gini.order_no ? (
                <p className="mt-2 text-[12px] text-text-muted">
                  {S.giniOrderNoLabel}:{' '}
                  <span dir="ltr" className="font-mono tracking-widest text-text-secondary">
                    {placedOrder.gini.order_no}
                  </span>
                </p>
              ) : null}
            </div>
          ) : null}

          {/*
            «سعر تقديري» (docs/SMART_PRICING.md §5.3, §6.4): the order includes
            lines at an estimated price, so it waits at «تم الاستلام» until the
            final price is confirmed. Said here in the contract's words — the
            same sentence the order-placed message carries — with the line that
            the customer may still cancel. Drawn off the SERVER'S order (its
            lines' `price_estimate`), not off what this screen had quoted.
          */}
          {placedOrder.items.some((it) => !!it.price_estimate) ? (
            <div data-estimate-placed className="lv-alert lv-alert-warning mb-10 w-full max-w-sm p-4 text-start">
              <p className="flex items-start gap-2 text-[13px] font-medium text-text-primary">
                <Info aria-hidden="true" className="mt-px w-4 h-4 shrink-0 text-warning" strokeWidth={1.5} />
                {ESTIMATE_STRINGS.orderPlaced[estimateLang]}
              </p>
              <p className="mt-2 text-[12px] font-light leading-relaxed text-text-secondary">{ESTIMATE_STRINGS.checkoutCancel[estimateLang]}</p>
            </div>
          ) : null}

          <motion.div
            className="flex items-center gap-3"
            initial={{ opacity: 0, y: m.travel(12) }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...m.spring('ui'), delay: m.reduced ? 0 : 0.18 }}
          >
            <button
              onClick={() => navigate('/orders')}
              className="lv-button lv-button-secondary px-8"
            >
              {loc('طلباتي', 'My Orders', 'داواکارییەکانم')}
            </button>
            <button
              onClick={() => navigate('/')}
              className="lv-button lv-button-primary px-8"
            >
              {loc('العودة للرئيسية', 'Back to Home', 'گەڕانەوە بۆ سەرەکی')}
            </button>
          </motion.div>

          {/* «مواد الصيانة لطابعتك» (0148) — only when the order holds a
              printer with parts, and only once the celebration has settled. */}
          {celebrated ? (
            <React.Suspense fallback={null}>
              <PlacedOrderParts orderId={placedOrder.id} />
            </React.Suspense>
          ) : null}
        </div>

        {/* Last in the tree and non-blocking by construction: it portals to
            document.body, carries no scrim and takes no scroll lock, so the
            order number above stays readable and copyable underneath it. It
            decides for itself whether to appear at all — a customer who
            already has Telegram linked never sees it.

            Activated only once the celebration has finished moving: `active`
            is what starts its channel read, and that request and its render
            used to land on the same frames as the character's entrance. */}
        <ChannelNudge context="order" active={celebrated} />
      </div>
    );
  }

  if (loading) {
    return (
      <div
        className="grid h-full min-h-0 w-full flex-1 place-items-center text-text-primary"
        data-testid="checkout-loading"
        aria-live="polite"
        aria-busy="true"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-text-muted border-t-transparent" aria-hidden="true" />
          <p className="text-sm text-text-secondary">
            {loc('جارٍ تجهيز صفحة الدفع…', 'Preparing checkout…', 'ئامادەکردنی پارەدان…')}
          </p>
        </div>
      </div>
    );
  }

  if (!loading && items.length === 0) {
    return (
      <div className="h-full min-h-0 w-full overflow-y-auto text-text-primary flex flex-col items-center justify-center p-6 text-center font-sans">
        <div className="w-16 h-16 rounded-full bg-white/5 border border-white/10 flex items-center justify-center mb-6">
          <ShoppingCart className="w-7 h-7 text-text-muted" strokeWidth={1.5} />
        </div>
        <h2 className="text-xl font-normal mb-2 tracking-tight">
          {loc('لا توجد منتجات لإتمام الطلب', 'Nothing to check out', 'هیچ بەرهەمێک نییە بۆ تەواوکردنی داواکاری')}
        </h2>
        <p className="text-text-muted max-w-sm mx-auto mb-8 text-sm font-light">
          {loadError
            ? loadError
            : loc(
                'اختر المنتجات من سلتك أولاً ثم عد لإتمام الطلب.',
                'Select items in your cart first, then come back to check out.',
                'سەرەتا بەرهەمەکان لە سەبەتەکەت هەڵبژێرە، پاشان بگەڕێوە بۆ تەواوکردنی داواکاری.'
              )}
        </p>
        <button
          onClick={() => navigate('/cart')}
          className="lv-button lv-button-primary px-8"
        >
          {loc('العودة إلى السلة', 'Back to Cart', 'گەڕانەوە بۆ سەبەتە')}
        </button>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 w-full overflow-y-auto text-text-primary font-sans selection:bg-white/20 flex flex-col lg:flex-row lg:overflow-hidden" data-checkout-viewport>

      {/* Left Form Area */}
      <div className="relative z-10 flex min-w-0 flex-col lg:h-full lg:min-h-0 lg:flex-1 lg:overflow-y-auto custom-scrollbar">
        <header className="lv-character-header sticky top-0 z-20 flex items-center justify-between border-b border-border-subtle bg-canvas px-4 py-3 sm:px-6 lg:px-12 lg:py-6">
          <button
            onClick={handleBack}
            className="lv-button lv-button-secondary size-11 shrink-0 px-0"
          >
            {dir === 'rtl' ? <ArrowRight className="w-5 h-5 text-text-primary" strokeWidth={1.5} /> : <ArrowLeft className="w-5 h-5 text-text-primary" strokeWidth={1.5} />}
          </button>
          <MotionCharacterHome />
          <div className="flex items-center gap-2 text-text-secondary px-2 py-2">
            <Lock className="w-4 h-4" strokeWidth={1.5} />
            <span className="text-xs font-semibold tracking-widest uppercase">
              {loc('دفع آمن', 'Secure Checkout', 'پارەدانی پارێزراو')}
            </span>
          </div>
        </header>

        <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-5 pb-10 sm:px-6 lg:space-y-10 lg:px-12 lg:pb-16">

          <div>
            <h1 className="text-2xl lg:text-3xl font-semibold tracking-tight mb-2">
              {loc('إتمام الطلب', 'Checkout', 'تەواوکردنی داواکاری')}
            </h1>
            <p className="text-sm text-text-muted font-light">
              {loc('يرجى مراجعة وتأكيد تفاصيل طلبك أدناه.', 'Please review and confirm your order details below.', 'تکایە وردەکارییەکانی داواکارییەکەت لە خوارەوە پێداچوونەوە بۆ بکە و پشتڕاستی بکەرەوە.')}
            </p>
          </div>

          {/* Section: Address */}
          <section>
            <h2 className="text-xl font-normal text-text-primary flex items-center gap-3 mb-5">
              <span className="w-6 h-6 rounded-full lv-well text-text-secondary flex items-center justify-center text-xs font-semibold tabular-nums">1</span>
              {loc('عنوان التوصيل', 'Shipping Address', 'ناونیشانی گەیاندن')}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {addresses.map(addr => (
                <label key={addr.id} data-selected={selectedAddressId === addr.id} className="lv-choice relative flex cursor-pointer flex-col gap-2 p-4">
                  <input type="radio" name="address" className="sr-only" checked={selectedAddressId === addr.id} onChange={() => { customerQuote.mark(); setSelectedAddressId(addr.id); }} />
                  <div className="flex justify-between items-start">
                    <div className="flex items-center gap-2">
                      <MapPin className="w-4 h-4 text-text-muted" strokeWidth={1.5} />
                      <span className="font-normal text-text-primary text-base">{addr.label}</span>
                    </div>
                    <span className="lv-choice-mark"><Check className="h-3 w-3" aria-hidden="true" /></span>
                  </div>
                  <p className="text-xs text-text-muted leading-relaxed pl-1 font-light">
                    {addr.name} — {addr.phone}
                    <br />
                    {addr.address}
                    {addr.landmark ? ` (${addr.landmark})` : ''}
                  </p>
                </label>
              ))}
              {!addingAddress ? (
                <button
                  type="button"
                  onClick={() => setAddingAddress(true)}
                  className="relative flex min-h-[100px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border-subtle bg-transparent p-4 text-text-muted transition-colors hover:bg-white/[0.03] hover:text-text-primary [touch-action:manipulation] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <span className="w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center">
                    <Plus aria-hidden="true" className="w-4 h-4" strokeWidth={1.5} />
                  </span>
                  <span className="text-xs font-normal">
                    {loc('إضافة عنوان جديد', 'Add a new address', 'زیادکردنی ناونیشانی نوێ')}
                  </span>
                </button>
              ) : null}
            </div>
            {addingAddress ? (
              <div className="lv-surface mt-3 p-4">
                <AddressForm
                  savedAddresses={addresses ?? []}
                  dense
                  defaultWhenFirst={addresses.length === 0}
                  onCancel={() => setAddingAddress(false)}
                  onSaved={async (id) => {
                    // Re-read, then select the address that was just created —
                    // the step whose absence was the whole defect.
                    const d = await api.get<{ addresses: ApiAddress[] }>('/api/addresses');
                    setAddresses(d.addresses || []);
                    customerQuote.mark();
                    setSelectedAddressId(id);
                    setAddingAddress(false);
                  }}
                />
              </div>
            ) : null}
            {addresses.length === 0 && (
              <p className="text-xs text-amber-400/80 mt-3 font-light flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                {loc('أضف عنوان توصيل لإتمام الطلب.', 'Add a delivery address to place your order.', 'ناونیشانێکی گەیاندن زیاد بکە بۆ تەواوکردنی داواکاری.')}
              </p>
            )}
          </section>

          {/* Section: Delivery Method */}
          <section>
            <h2 className="text-xl font-normal text-text-primary flex items-center gap-3 mb-5">
              <span className="w-6 h-6 rounded-full lv-well text-text-secondary flex items-center justify-center text-xs font-semibold tabular-nums">2</span>
              {loc('طريقة الشحن', 'Delivery Method', 'شێوازی گەیاندن')}
            </h2>
            {/* A PRO member quoted outside their PRO context is charged the
                ordinary price and delivery — say why, where they choose. */}
            {quote?.tier?.tier === 'pro' && quote.tier.active && !quote.tier.pro_benefits_context ? (
              <ProAddressNotice className="mb-3" />
            ) : null}
            <div className="grid grid-cols-1 gap-3">
              {availableDeliveryMethods.map(method => {
                const selected = deliveryMethod === method.id;
                const selectedQuote = selected && quoteMatchesItems ? quote?.shipping : null;
                /**
                 * THE SERVER'S FIGURE FOR *THIS* METHOD, not for the selected
                 * one and not a flat rate from settings.
                 *
                 * This line used to read `selectedQuote?.total_iqd ??
                 * method.price_iqd`: the selected card showed the real quote
                 * and every other card showed the configured base rate. On a
                 * cart whose delivery is priced per product and per quantity
                 * those differ, so choosing a method made its price jump and
                 * dropped the previous one back to its placeholder — two
                 * options appearing to swap prices. The server now prices
                 * every method in the same pass, with the same function that
                 * prices the order.
                 */
                const serverFee = quotedDeliveryFees?.find((f) => f.id === method.id);
                const unavailable = serverFee ? !serverFee.available : false;
                const displayedPrice = serverFee?.fee_iqd ?? selectedQuote?.total_iqd ?? null;
                const memberWaiver = selectedQuote?.waiver_source === 'pro' || selectedQuote?.waiver_source === 'prime';
                // The wallet rule waives the CHOSEN method's tariff only, so
                // its sentence belongs on the selected card alone.
                const walletWaiver = selected && selectedQuote?.waiver_source === 'wallet';
                // «مهرجان الشتاء» (DECISIONS row 386): the event's free home delivery reaches the engine as its
                // 'promotion' waiver — named here, never left as an unexplained «مجاناً».
                const eventWaiver = selected && selectedQuote?.waiver_source === 'promotion' && !!quote?.winter_event;
                /**
                 * A method that does NOT end at the customer's door — read
                 * through the method's own `home_delivery` flag, with the
                 * legacy `id !== 'pickup'` only as the fallback for rows
                 * written before the flag existed. A bare id test is what
                 * breaks the day the owner adds «استلام من الفرع الثاني».
                 */
                const isPickupMethod =
                  typeof method.home_delivery === 'boolean' ? !method.home_delivery : method.id === 'pickup';
                const pickupMapUrl = isPickupMethod ? (method.map_url || '').trim() : '';
                return (
                <React.Fragment key={method.id}>
                <label data-selected={selected} className={`lv-choice relative flex items-center gap-3 p-4 sm:gap-4 ${unavailable ? 'cursor-not-allowed opacity-65' : 'cursor-pointer'}`}>
                  <input type="radio" name="delivery" className="sr-only" checked={selected} disabled={unavailable} onChange={() => { customerQuote.mark(); setDeliveryMethod(method.id); }} />
                  <div className="flex-1 flex justify-between items-center">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-sm lv-well text-text-secondary">
                        {getMethodIcon(method.icon || '', "w-5 h-5")}
                      </div>
                      <div className="min-w-0">
                        <h3 className={`font-normal text-base ${selected ? 'text-text-primary' : 'text-text-secondary'}`} data-printer-home-delivery={printerHomeDelivery && method.id === 'standard' ? '' : undefined}>
                          {printerHomeDelivery && method.id === 'standard' ? PS_STRINGS[psLang].homeDelivery : methodTitle(method, lang)}
                        </h3>
                        <p className="text-xs text-text-muted mt-0.5 font-light">{methodDesc(method, lang)}</p>
                        {/* The printer's pickup line (row 365). Its own map link is drawn only when the method
                            has none configured below — one way to the map, never two. */}
                        {method.id === 'pickup' && printerPickupLine ? (
                          <p data-printer-pickup-note className="mt-1 text-[11px] leading-relaxed text-text-secondary">
                            <NoteText text={pickupMapUrl ? noteWithoutLinks(printerPickupLine) : printerPickupLine} label={OPEN_MAP_LABEL[psLang]} />
                          </p>
                        ) : null}
                        {/*
                          «بدل عرض كلمة محسوب حسب القطع بالكمية اجعل هناك
                           ملاحظة يظهر فيها عرض مكان المخزن على الخريطة».

                          «محسوب حسب القطع والكمية» explains a FEE, and a
                          pickup has none — on that card it was a sentence
                          about arithmetic that never happened. What the
                          customer needs from a method that asks them to drive
                          somewhere is WHERE, so the fee line gives way to the
                          address.

                          The link is drawn only when the owner has configured
                          one on this method (`map_url`, admin). Nothing here
                          knows the shop's address, and a guessed pin would
                          send customers to a place that does not exist — so
                          an unconfigured pickup card simply says nothing,
                          which is the honest version of not knowing.

                          `stopPropagation` because this sits inside the
                          <label> for the radio: without it, tapping the map
                          link would also select the method, which is a
                          delivery choice the customer did not make.
                        */}
                        {serverFee?.reason === 'governorate_stopped' ? (
                          <p data-governorate-stopped className="mt-1 text-[11px] font-medium text-text-secondary">
                            {loc(
                              'التوصيل متوقف حالياً إلى هذه المحافظة — اختر عنواناً آخر أو الاستلام من المتجر',
                              'Delivery to this governorate is currently stopped — choose another address or store pickup',
                              'گەیاندن بۆ ئەم پارێزگایە ئێستا ڕاگیراوە — ناونیشانێکی تر یان وەرگرتن لە فرۆشگا هەڵبژێرە'
                            )}
                          </p>
                        ) : pickupMapUrl ? (
                          <a
                            href={pickupMapUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-pickup-map
                            onClick={(e) => e.stopPropagation()}
                            className="mt-1 inline-flex items-center gap-1.5 text-[11px] font-medium text-gold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded"
                          >
                            <MapPin aria-hidden="true" className="w-3.5 h-3.5" />
                            {loc('عرض مكان المخزن على الخريطة', 'See the pickup location on the map', 'شوێنی وەرگرتن لەسەر نەخشە ببینە')}
                          </a>
                        ) : selectedQuote && !isPickupMethod ? (
                          <p
                            data-wallet-free-delivery={walletWaiver ? '' : undefined}
                            data-winter-free-delivery={eventWaiver ? '' : undefined}
                            className={`mt-1 text-[11px] font-medium ${memberWaiver || walletWaiver || eventWaiver ? 'text-emerald-400' : 'text-text-secondary'}`}
                          >
                            {eventWaiver
                              ? loc(WINTER_EVENT_TEXT.freeDelivery.ar, WINTER_EVENT_TEXT.freeDelivery.en, WINTER_EVENT_TEXT.freeDelivery.ckb)
                              : walletWaiver
                              ? loc('توصيل عادي مجاني — للدفع الكامل من محفظة Levo', 'Free standard delivery — paid in full from Levo Wallet', 'گەیاندنی ئاسایی بەخۆڕایی — بۆ پارەدانی تەواو لە جزدانی Levo')
                              : memberWaiver
                              ? loc('ميزة توصيل الأعضاء مطبّقة', 'Member delivery benefit applied', 'سوودی گەیاندنی ئەندام جێبەجێ کرا')
                              : method.id === 'standard'
                                ? loc('محسوب حسب قواعد التوصيل', 'Calculated by the delivery rules', 'بەپێی یاساکانی گەیاندن هەژمار کراوە')
                                : loc('محسوب حسب القطع والكمية', 'Calculated for items and quantity', 'بەپێی پارچە و بڕ هەژمار کراوە')}
                          </p>
                        ) : selected && !isPickupMethod && !quoteError ? (
                          /* The line above arrives with the quote. Its height is
                             held until then, so the chosen card does not grow
                             under the reader and push everything below it. */
                          <p aria-hidden="true" data-fee-line-placeholder className="mt-1 text-[11px] font-medium">&nbsp;</p>
                        ) : null}
                      </div>
                    </div>
                    {/* A fee we do not have yet is shown as a placeholder, never
                        as a number. Printing a stale or base figure here is the
                        defect this card is fixing. */}
                    <span
                      className={`font-medium text-sm shrink-0 tabular-nums ${
                        unavailable ? 'text-text-muted' : displayedPrice === 0 ? 'text-emerald-400' : 'text-text-primary'
                      }`}
                      data-delivery-fee={method.id}
                    >
                      {unavailable
                        ? serverFee?.reason === 'needs_configuration'
                          ? loc('غير مهيأ', 'Not configured', 'ڕێکنەخراوە')
                          : serverFee?.reason === 'governorate_stopped'
                            ? loc('متوقف لهذه المحافظة', 'Stopped for this governorate', 'بۆ ئەم پارێزگایە ڕاگیراوە')
                            : loc('غير متاح', 'Unavailable', 'بەردەست نییە')
                        : displayedPrice === null
                          ? '—'
                          : displayedPrice === 0
                            ? loc('مجاناً', 'Free', 'بەخۆڕایی')
                            : money(displayedPrice)}
                    </span>
                  </div>
                  <span className="lv-choice-mark ms-1"><Check className="h-3 w-3" aria-hidden="true" /></span>
                </label>
                {/*
                  THE COURIER NOTE (DECISIONS row 324), under the chosen card
                  and its fee, above the day it may be delivered on: the
                  handover line, then the arrival in the address's governorate.
                  Inert — it mounts with the card, so nothing rises under the
                  reader — and `Note`'s quiet tone, the house margin note.
                */}
                {selected && courierEta && !unavailable ? (
                  <Note
                    tone="zinc"
                    compact
                    animate={false}
                    icon={<CalendarClock className="w-4 h-4" strokeWidth={1.5} />}
                    testId="checkout-courier-note"
                  >
                    <span className="block font-light" data-courier-handover={etaHandoverKind(courierEta, { gini: etaGini })}>
                      {etaHandoverLine(courierEta, lang, { gini: etaGini })}
                    </span>
                    <span
                      className="mt-1 block font-light"
                      data-courier-arrival={courierEta.tier ?? 'generic'}
                      data-courier-after-picked-day={courierEta.after_requested ? '' : undefined}
                    >
                      {etaArrivalLine(courierEta, lang)}
                    </span>
                  </Note>
                ) : null}
                {/*
                  UNDER THE CHOSEN METHOD, and only that one. The day is a
                  property of the delivery that was just picked, so it belongs
                  against that card rather than in a section of its own — and
                  drawing a picker under every method would ask the same
                  question three times.
                */}
                {selected && dayChoiceOffered && (
                  <DeliveryDayPicker
                    days={offeredDays}
                    selected={requestedDay}
                    canChange
                    reason={null}
                    onPick={setRequestedDay}
                  />
                )}
                </React.Fragment>
                );
              })}
            </div>
            {quote?.priority_delivery?.eligible && (
              <div className="mt-3 rounded-xl border border-gold/35 bg-gradient-to-r from-gold/10 to-crimson/10 p-3 flex items-start gap-3">
                <Sparkles className="w-5 h-5 text-wheat shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-wheat">
                    {loc('توصيل أولوية PRO خلال 12 ساعة', 'PRO priority delivery within 12 hours', 'گەیاندنی پێشینەیی PRO لە ١٢ کاتژمێردا')}
                  </p>
                  <p className="text-xs text-text-secondary mt-0.5">
                    {loc('تم التحقق من العنوان وطريقة التوصيل لهذا الطلب.', 'Address and delivery method are eligible for this order.', 'ناونیشان و شێوازی گەیاندن بۆ ئەم داواکارییە شیاون.')}
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* Section: Payment Method */}
          <section>
            <h2 className="text-xl font-normal text-text-primary flex items-center gap-3 mb-5">
              <span className="w-6 h-6 rounded-full lv-well text-text-secondary flex items-center justify-center text-xs font-semibold tabular-nums">3</span>
              {loc('طريقة الدفع', 'Payment Method', 'شێوازی پارەدان')}
            </h2>
            <div className="grid grid-cols-1 gap-3">
              {filteredPaymentMethods.map(method => (
                /* Offered, but drawn as the soft row below cash rather than as
                   a fourth card of equal weight. */
                method.id === 'gini' ? null : (
                <React.Fragment key={method.id}>
                <label data-selected={paymentMethod === method.id} className="lv-choice relative flex cursor-pointer items-center gap-4 p-4">
                  <input
                    type="radio"
                    name="payment"
                    className="sr-only"
                    checked={paymentMethod === method.id}
                    onChange={() => {
                      // From here on the wallet-first default has no opinion:
                      // the buyer has one.
                      paymentPickedRef.current = true;
                      customerQuote.mark();
                      setPaymentMethod(method.id);
                    }}
                  />
                  <div className="flex-1 flex items-center gap-4">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-sm lv-well text-text-secondary">
                      {getMethodIcon(method.icon || '', 'w-5 h-5')}
                    </div>
                    <div className="min-w-0">
                      <h3 className={`font-normal text-base ${paymentMethod === method.id ? 'text-text-primary' : 'text-text-secondary'}`}>
                          {methodTitle(method, lang)}
                      </h3>
                      {S.paymentHint[method.id] && (
                        <p className="text-xs text-text-muted mt-0.5 font-light">{S.paymentHint[method.id]}</p>
                      )}
                      {/*
                        «يجب توضيح هذا الفرق قبل أن يختار» — the difference, on
                        the two doors it is a difference between, before either
                        is opened. Drawn only when the server says the cart
                        actually prices differently, so a cart where the two
                        cost the same stays quiet instead of carrying a 0.

                        One cue per option and no second one: the amount on
                        cash, the word on the wallet. Both are quiet type
                        rather than a tinted block — the price of the order is
                        what this screen is for, and a badge that outshouts it
                        would be the wrong hierarchy.
                      */}
                      {codSurchargeIqd > 0 && method.id === 'cash' && (
                        <p data-cod-surcharge className="text-xs text-wheat mt-1 font-normal tabular-nums">
                          {S.payCodMore(codSurchargeIqd.toLocaleString('en-US'))}
                        </p>
                      )}
                      {codSurchargeIqd > 0 && method.id === 'wallet' && (
                        <p data-cod-cheapest className="text-xs text-emerald-300/90 mt-1 font-normal">
                          {S.payCheapest}
                        </p>
                      )}
                      {/*
                        «توصيل عادي مجاني — للدفع الكامل من محفظة Levo». Said on
                        the wallet card, before the choice, only when the server
                        says paying the whole order from the wallet would earn
                        it — and, when the wallet is already chosen, why it is
                        not applied yet (points make the payment mixed).
                      */}
                      {method.id === 'wallet' && quote?.wallet_free_delivery?.available_with_wallet && (
                        <p data-wallet-free-hint className="text-xs text-emerald-300/90 mt-1 font-normal">
                          {isPrepaidMethod && usePoints
                            ? loc(
                                'استخدام النقاط يجعل الدفع مختلطاً — ادفع الطلب كاملاً من المحفظة ليصبح التوصيل العادي مجانياً',
                                'Points make the payment mixed — pay the whole order from your wallet for free standard delivery',
                                'خاڵەکان پارەدانەکە تێکەڵ دەکەن — هەموو داواکارییەکە لە جزدان بدە بۆ گەیاندنی ئاسایی بەخۆڕایی'
                              )
                            : isPrepaidMethod
                              ? loc(
                                  'التوصيل العادي مجاني عند الدفع الكامل من المحفظة',
                                  'Standard delivery is free when you pay in full from your wallet',
                                  'گەیاندنی ئاسایی بەخۆڕاییە کاتێک بە تەواوی لە جزدان پارە دەدەیت'
                                )
                              : loc(
                                  'ادفع الطلب كاملاً من محفظة Levo ليصبح التوصيل العادي مجانياً',
                                  'Pay the whole order from your Levo Wallet for free standard delivery',
                                  'هەموو داواکارییەکە لە جزدانی Levo بدە بۆ گەیاندنی ئاسایی بەخۆڕایی'
                                )}
                        </p>
                      )}
                    </div>
                  </div>
                  <span className="lv-choice-mark"><Check className="h-3 w-3" aria-hidden="true" /></span>
                </label>
                {giniOffered && method.id === giniAnchorId ? (
                  <GiniCheckoutOption
                    selected={isGiniMethod}
                    orderNo={giniOrderNo}
                    onOrderNoChange={setGiniOrderNo}
                    onChoose={() => {
                      // The same two lines the radios above run: the buyer has
                      // an opinion now, so the wallet-first default stops
                      // having one.
                      // Only a tap that CHANGES the method marks it: the row
                      // fires again when Gini is already chosen, and that
                      // starts no quote to take the mark — the next background
                      // re-quote would, and hold the screen for nothing.
                      paymentPickedRef.current = true;
                      if (paymentMethod !== 'gini') customerQuote.mark();
                      setPaymentMethod('gini');
                    }}
                    strings={{
                      row: S.giniRow,
                      hint: S.giniRowHint,
                      label: S.giniOrderNoLabel,
                      help: S.giniOrderNoHelp,
                      warning: S.giniWarning(String(giniHoldHours)),
                    }}
                  />
                ) : null}
                </React.Fragment>
                )
              ))}
            </div>
          </section>

        </div>
      </div>

      {/* Right Summary Area. The phone's fixed action bar overlaps THIS column
          (it is last in the flow below `lg`), so the clearance belongs here. */}
      <div className="relative z-20 flex w-full shrink-0 flex-col bg-surface-raised shadow-lg pb-[calc(84px+env(safe-area-inset-bottom))] lg:pb-0 lg:h-full lg:min-h-0 lg:w-[460px] lg:border-s lg:border-border-subtle">
        {/*
          THE SUMMARY COLUMN SCROLLS AS A WHOLE.

          It used to scroll only its ITEM LIST: the list carried
          `lg:flex-1 lg:overflow-y-auto` inside a `lg:h-full` column, and
          everything after it — the totals, the promo field, the points and
          wallet switches, the delivery breakdown, the consent checkbox and the
          place-order button — sat in the same fixed-height column with no
          overflow of its own. Whenever that tail was taller than the space the
          list left over, it ran past the bottom of the column and the root's
          `lg:overflow-hidden` clipped it. On an iPad the customer saw the
          policy checkbox at the very edge of the screen and the confirm button
          below the fold, with nothing to scroll.

          The fix is to put the scroll on THIS container and let the list take
          its natural height, so every row in the summary is reachable. The
          root stays `lg:overflow-hidden` on purpose — the two columns are
          independent panes, which is what keeps the form from scrolling the
          summary away.

          The button is NOT made sticky: the refusal messages under it
          (insufficient balance, a price that moved, the implicit-policy note)
          have to be readable, and the comment on `orderButton` records why
          they were moved out from under a fixed bar in the first place.
        */}
        <div className="flex min-h-0 flex-col p-4 sm:p-6 lg:h-full lg:overflow-y-auto lg:p-10 custom-scrollbar">

          <h2 className="text-xl font-normal text-text-primary flex items-center gap-3 mb-6">
            <Receipt className="w-5 h-5 text-text-secondary" strokeWidth={1.5} />
            {loc('ملخص الطلب', 'Order Summary', 'پوختەی داواکاری')}
          </h2>

          {/* Natural height now — the column above owns the scrolling. A nested
              scroll area here would trap the wheel inside the item list and
              leave the totals below it unreachable all over again. */}
          <div className="mb-6 space-y-2">
            {groupCartLines(
              summaryLines.map((l) => ({
                ...l,
                id: l.key,
                // Gift, bundle and mystery lines are never grouped (§6); nor a kit line (it sits under its printer).
                kind: l.gift ? 'gift' : (l.included?.length ?? 0) > 0 || l.mysterySpools || l.kitOf ? 'composition' : undefined,
                color_id: l.colourTag?.id ?? '',
                colors: l.colourOrder,
                options_label: l.optionsLabel,
              }))
            ).map((entry) => withMembership(entry,
              entry.kind === 'group' ? (
                <div key={`group-${entry.productId}`} role="group" aria-label={entry.items[0].name} data-checkout-colour-group={entry.productId} className="flex gap-3 py-3 border-b border-border-subtle last:border-0">
                  <div className="w-16 h-16 rounded-lg bg-black overflow-hidden shrink-0">
                    {entry.items[0].image ? (
                      <VariantImg sizes="64px" referrerPolicy="no-referrer" src={entry.items[0].image} alt="" className="w-full h-full object-cover opacity-80" />
                    ) : (
                      <div className="w-full h-full bg-surface-raised" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-normal text-text-primary line-clamp-2">{entry.items[0].name}</h4>
                    <p className="text-[12px] tabular-nums text-text-muted">
                      {groupSummaryText(colourLang(lang), entry.items.map((l) => ({ colourId: l.colourTag?.id ?? '', qty: l.qty })))}
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {entry.items.map((line) => (
                        <li key={line.key} data-checkout-line={line.key} className="text-[13px]">
                          <div className="flex items-center justify-between gap-2">
                            {line.colourTag ? (
                              <ColourTag name={line.colourTag.name} hex={line.colourTag.hex} image={line.colourTag.image} qty={line.qty} a11yPrefix={colourWords.colourA11y('').trim()} />
                            ) : (
                              <span className="min-w-0 truncate text-text-secondary">{line.variant} × {line.qty}</span>
                            )}
                            {/* The server's line total, never recomputed from a unit price. */}
                            <span className="shrink-0 font-medium tabular-nums text-text-primary">{money(line.lineTotal, line.lineTotalUsd)}</span>
                          </div>
                          {line.colourTag && line.optionsLabel ? <p className="ps-5 text-[12px] text-text-muted truncate">{line.optionsLabel}</p> : null}
                          {/* «سعر تقديري» (§5.3): this colour's figure is an estimated pre-order price. */}
                          {line.estimate ? (
                            <span
                              data-checkout-line-estimate={line.key}
                              className="ms-5 inline-flex w-max items-center rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] font-bold leading-normal text-warning"
                            >
                              {ESTIMATE_STRINGS.label[estimateLang]}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1.5 text-sm font-medium tabular-nums text-text-primary">{money(entry.items.reduce((n, l) => n + l.lineTotal, 0), groupUsd(entry.items))}</p>
                  </div>
                </div>
              ) : (
              ((line) => (
                <div key={line.key} data-checkout-line={line.key} data-checkout-kit-line={line.kitOf || undefined} className={`group relative flex gap-3 overflow-hidden py-3 border-b border-border-subtle last:border-0 ${line.kitOf ? 'ms-6' : ''}`}>
                  <div className="w-16 h-16 rounded-lg bg-black overflow-hidden relative shrink-0">
                    {line.image ? (
                      <VariantImg sizes="64px" referrerPolicy="no-referrer" src={line.image} alt={line.name} className="w-full h-full object-cover opacity-80 group-hover:scale-110 transition-transform duration-500" />
                    ) : (
                      <div className="w-full h-full bg-surface-raised" />
                    )}
                    <span className="absolute top-1 end-1 w-5 h-5 bg-white text-black rounded flex items-center justify-center text-[10px] font-medium shadow-md">{line.qty}</span>
                  </div>
                  <div className="flex-1 min-w-0 flex flex-col justify-center">
                    <h4 className="text-sm font-normal text-text-primary line-clamp-2 mb-0.5">{line.name}</h4>
                    {/* Phase 2: a filament-kit line follows its printer — no quantity of its own. */}
                    {line.kitOf && !line.addonOf ? <p className="text-xs text-text-muted mb-0.5">{PS_STRINGS[psLang].filament} · {PS_STRINGS[psLang].kitFollows}</p> : null}
                    {line.colourTag ? (
                      // THE COLOUR, AS A SWATCH AND A NAME, WITH ITS COUNT (§6) — the last screen
                      // where 56 pieces of the wrong colour can still be seen.
                      <div className="flex min-w-0 items-center gap-2 mb-0.5" data-checkout-colour={line.key}>
                        <ColourTag name={line.colourTag.name} hex={line.colourTag.hex} image={line.colourTag.image} a11yPrefix={colourWords.colourA11y('').trim()} />
                        <span className="shrink-0 text-[13px] font-bold tabular-nums text-text-primary">× {line.qty}</span>
                      </div>
                    ) : null}
                    {line.colourTag ? (
                      line.optionsLabel ? <p className="text-xs text-text-muted mb-1.5 font-light">{line.optionsLabel}</p> : null
                    ) : line.variant ? (
                      <p className="text-xs text-text-muted mb-1.5 font-light">{line.variant}</p>
                    ) : null}
                    {/* A struck pair in dollars only when both have one (DECISIONS row 248). */}
                    <span className="text-sm font-medium text-text-primary tabular-nums">
                      {money(line.lineTotal, struckLineUsd(line).price)}
                    </span>
                    {/* «سعر تقديري» (§5.3): the figure above is an estimated pre-order price. */}
                    {line.estimate && (
                      <span
                        data-checkout-line-estimate={line.key}
                        className="mt-0.5 inline-flex w-max items-center rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] font-bold leading-normal text-warning"
                      >
                        {ESTIMATE_STRINGS.label[estimateLang]}
                      </span>
                    )}
                    {line.offerBeforeIqd ? (
                      <OfferSaving
                        className="mt-0.5"
                        beforeIqd={line.offerBeforeIqd}
                        percent={line.offerSavingPercent}
                        beforeUsdCents={struckLineUsd(line).struck}
                        percentUsd={line.offerSavingPercentUsd}
                      />
                    ) : null}
                    {(careOffByLine.get(line.key) ?? 0) > 0 && (
                      <span className="mt-1 text-[11.5px] font-semibold tabular-nums text-emerald-400" data-checkout-line-care={line.key}>
                        {loc('خصم ليفو كير', 'Levo Care discount', 'داشکاندنی لیڤۆ کێر')} -{money(careOffByLine.get(line.key) ?? 0)}
                      </span>
                    )}
                    {line.gift && (
                      <span className="mt-1 flex flex-wrap items-center gap-1.5" data-checkout-gift-line={line.key}>
                        <span className="inline-flex items-center gap-1 rounded px-2 py-0.5 w-max bg-gold/10 text-gold text-[11px] font-bold">
                          <Gift className="w-3 h-3 shrink-0" aria-hidden="true" />
                          {loc('هدية', 'Gift', 'دیاری')}
                        </span>
                        {line.gift.value_iqd > 0 && (
                          <span className="text-[11.5px] text-text-muted tabular-nums">
                            {loc(`قيمتها ${money(line.gift.value_iqd)}`, `Worth ${money(line.gift.value_iqd)}`, `بەهاکەی ${money(line.gift.value_iqd)}`)}
                          </span>
                        )}
                      </span>
                    )}
                    {line.mysterySpools ? (
                      <p className="mt-1 text-[11.5px] text-text-secondary">
                        {loc(
                          `${line.mysterySpools} قطعة عشوائية — يُكشف المحتوى لاحقًا`,
                          `${line.mysterySpools} random item(s) — revealed later`,
                          `${line.mysterySpools} دانەی هەڕەمەکی — دواتر ئاشکرا دەکرێت`
                        )}
                      </p>
                    ) : null}
                    {line.included && line.included.length > 0 && (
                      <BundleContents
                        className="mt-2"
                        lines={line.included}
                        componentTotalIqd={line.componentTotalIqd ?? null}
                        savingPercent={line.savingPercent ?? null}
                      />
                    )}
                  </div>
                </div>
              ))(entry.item)
              )
            ))}
            {/* A membership whose printer line is not on this screen (or not named) still shows, last. */}
            {quote?.membership && !memberAfter ? renderMembership() : null}
          </div>

          <div className="space-y-4 pt-6 border-t border-white/5 mt-auto text-sm">
            {/* ═══════════════════════════════════════════════════════════════
                §15 — THE MONEY COLUMN, IN THE ORDER A CUSTOMER READS IT.

                It used to run: subtotal, shipping, a note, the coupon FIELD,
                the points CARD, another note, the wallet. Three different
                KINDS of thing — figures, explanations and controls —
                interleaved, so nobody could tell where the price stopped and
                the choices began, and each note landed between two numbers it
                had nothing to do with. «هذا السلوك غير مناسب ويسبب ارتباك.»

                It now runs in four bands, and each band answers one question:

                  1. WHAT THE GOODS COST       subtotal, and what came off it
                  2. WHAT IT COSTS TO ARRIVE   delivery, its tax, its commission
                  3. WHAT YOU SHOULD KNOW      every note, together, once
                  4. WHAT SETTLES IT           the code, the wallet, the points

                Bands 1 and 2 carry the figures that add up to the total
                below — plus the one control that changes a fee in band 2
                itself, protected delivery, which is kept beside the delivery
                row it prices rather than exiled to band 4 away from its own
                number. Band 3 adds nothing to any total and is styled so it
                can never be mistaken for a row. Band 4 holds the three ways to
                settle the bill and no summed figure at all.

                Two figures carry a «!» — the delivery and the delivery
                company's tax — because they are the two the customer neither
                chose nor could predict. `SummaryInfo` opens its answer UNDER
                the row, so it never covers the next number.
                ═══════════════════════════════════════════════════════════════ */}

            {/* ── 1. WHAT THE GOODS COST ──────────────────────────────────── */}
            {/*
              THE MONEY LABELS BELOW READ `loc(ar, en)`, NOT `dir === 'rtl'`.

              `dir` is 'rtl' for Arabic AND for Kurdish, so the old ternary
              handed a Sorani reader the Arabic string while looking, in the
              source, like a language choice. It was not one: it was a
              DIRECTION choice standing in for a language, and every Kurdish
              gap in this column was invisible because of it.

              `loc` with two arguments falls back to Arabic for ckb by
              documented design (LanguageContext.tsx), so what renders today is
              byte-for-byte what rendered before — the missing Sorani is simply
              a visible empty slot now, which a Kurdish speaker can fill,
              rather than a ternary nobody would think to look inside. No
              Kurdish is invented here; the store writes its own.
            */}

            <div className="flex justify-between items-center text-text-secondary">
              <span className="font-light">{loc('المجموع الفرعي', 'Subtotal', 'کۆی لاوەکی')}</span>
              <span className="text-text-primary font-normal tabular-nums">{money(total, subtotalUsd)}</span>
            </div>

            {/*
              §11 — THE MEMBERSHIP, NAMED, IN THE COLUMN THAT ADDS UP.

              The ROW carries `order_discount_iqd` and nothing else: the rest of
              the saving is already inside the subtotal above, and a row
              carrying the whole figure would take it off a second time (§2).
              The SENTENCE under it carries `discount_total_iqd` — the whole
              saving — precisely because it is not a row and cannot be summed;
              when both halves exist the unit half is named, so the smaller row
              above is not read as a contradiction.

              The Sorani is the store's own: «داشکاندنی» from the promo field,
              «ئەندامێتی PRO» from the product page, «پاشەکەوتت کرد … ئەندامێتی»
              from the product page's member saving. The two-part sentence has
              no existing Sorani, so it reads in Arabic there rather than in
              invented Kurdish. Only the Latin tier name is ever a variable, and
              it comes from `tierMeta` — «PREMIUM», never `prime`.
            */}
            {memberActive && (memberOrderDiscount > 0 || memberSavingTotal > 0) && (
              <div>
                {memberOrderDiscount > 0 && (
                  <div className="flex justify-between items-center text-gold/90" data-checkout-member-discount>
                    <span className="font-light">
                      {loc(
                        `خصم عضوية ${memberLabel}`,
                        `${memberLabel} membership discount`,
                        `داشکاندنی ئەندامێتی ${memberLabel}`
                      )}
                    </span>
                    <span className="font-normal tabular-nums">-{money(memberOrderDiscount)}</span>
                  </div>
                )}
                {memberSavingTotal > 0 && memberSavingTotal !== memberOrderDiscount && (
                  <p
                    className="mt-1 text-[11.5px] leading-relaxed text-gold/90 tabular-nums"
                    data-checkout-member-saving
                  >
                    {memberOrderDiscount > 0 && memberUnitDiscount > 0
                      ? loc(
                          `وفّرت ${money(memberSavingTotal)} بعضوية ${memberLabel} — منها ${money(memberUnitDiscount)} مطبّقة في أسعار المنتجات أعلاه`,
                          `Saved ${money(memberSavingTotal)} with your ${memberLabel} membership — ${money(memberUnitDiscount)} of it is already in the prices above`,
                          `پاشەکەوتت کرد ${money(memberSavingTotal)} — ئەندامێتی ${memberLabel}؛ ${money(memberUnitDiscount)} لەوە پێشتر لە نرخی بەرهەمەکانی سەرەوەدا جێبەجێ کراوە`
                        )
                      : loc(
                          `وفّرت ${money(memberSavingTotal)} بعضوية ${memberLabel}`,
                          `Saved ${money(memberSavingTotal)} with ${memberLabel} membership`,
                          `پاشەکەوتت کرد ${money(memberSavingTotal)} — ئەندامێتی ${memberLabel}`
                        )}
                  </p>
                )}
              </div>
            )}

            {quote?.coupon && codeOff > 0 && (
              <div className="flex justify-between items-center text-emerald-400">
                <span className="font-light">
                  {(quote.coupon.pool?.length ?? 0) > 1 ? (
                    couponPoolLabel(quote.coupon.pool!.length, lang)
                  ) : (
                    <>
                      {quote.coupon.automatic ? loc('خصم تلقائي', 'Automatically applied', 'داشکاندنی خۆکار') : loc('خصم الكود', 'Promo discount', 'داشکاندنی کۆد')}{' '}
                      <span dir="ltr" className="text-text-muted text-xs">{quote.coupon.code}</span>
                    </>
                  )}
                </span>
                <span className="font-normal">-{money(codeOff)}</span>
              </div>
            )}

            {/* The Levo Care part offer: applied by the server, on one unit of the part it was offered for. */}
            {careOfferOff > 0 && (
              <div className="flex justify-between items-center text-emerald-400" data-checkout-care-offer>
                <span className="font-light">{loc('خصم ليفو كير', 'Levo Care discount', 'داشکاندنی لیڤۆ کێر')}</span>
                <span className="font-normal tabular-nums">-{money(careOfferOff)}</span>
              </div>
            )}

            {pointsDiscount > 0 && (
              <div className="flex justify-between items-center text-gold/90">
                <span className="font-light">{loc('خصم النقاط', 'Points Discount', 'داشکاندنی خاڵ')}</span>
                <span className="font-normal tabular-nums">-{money(pointsDiscount)}</span>
              </div>
            )}

            {/* §3.3/§5 — the support code appears in the money view with an
                explicit ZERO. The server echoes it from the resolved snapshot,
                so this line can never claim an attribution the order will not
                actually carry. */}
            {quote?.support && (
              <div
                data-testid="checkout-support-line"
                className="flex justify-between items-center gap-3 text-[13px] text-sky-300"
              >
                <span className="font-light truncate">{S.supportLine(quote.support.referrer_username || quote.support.ref)}</span>
                <span className="font-normal shrink-0 text-text-secondary">{S.supportZero}</span>
              </div>
            )}

            {/* ── 2. WHAT IT COSTS TO ARRIVE ──────────────────────────────── */}

            {/*
              «تكلفة التوصيل إلى البيت» — NOT «الشحن», by owner instruction, and
              the rename is the smaller half of the fix. The word «الشحن» is
              what a shop says when one flat fee covers the parcel; this fee is
              summed per product and per piece, which is why the customer could
              not reconcile it with anything and why the breakdown that explains
              it used to sit in a permanent box below, pushing the rest of the
              column down for every customer whether they wondered or not.

              The breakdown is now the ANSWER to the «!» — the same server
              components and the same server reasons, moved inside, shown to
              whoever asks and to nobody else.
            */}
            <SummaryInfo
              testId="delivery"
              label={loc('تكلفة التوصيل إلى البيت', 'Home delivery cost', 'تێچووی گەیاندن بۆ ماڵ')}
              question={courierEta ? etaWords.question : loc('كيف حُسبت تكلفة التوصيل؟', 'How is the delivery cost calculated?', 'تێچووی گەیاندن چۆن هەژمار کرا؟')}
              value={
                quoteLoading ? (
                  <span className="text-text-muted font-light text-xs">{S.quoteLoading}</span>
                ) : shippingIqd === 0 && quote?.shipping.waiver_source === 'promotion' && quote.winter_event && quote.shipping.total_before_waiver_iqd > 0 ? (
                  // «مهرجان الشتاء»: the normal fee struck in ice, then «مجاني» (owner, 2026-12-05).
                  <WinterWaived amount={money(quote.shipping.total_before_waiver_iqd)} free={WINTER_FREE[lang === 'en' ? 'en' : lang === 'ckb' ? 'ckb' : 'ar']} />
                ) : quote?.shipping.waiver_source === 'promotion' && quote.winter_event && quote.shipping.total_before_waiver_iqd > shippingIqd ? (
                  // VIP during the event: the normal part is free, the VIP extra is still paid — struck total, then the extra.
                  <WinterWaived amount={money(quote.shipping.total_before_waiver_iqd)} free={money(shippingIqd)} />
                ) : shippingIqd === 0 ? (
                  <span className="text-emerald-400 font-normal">
                    {shippingWaived && quote && quote.shipping.total_before_waiver_iqd > 0 && (
                      <span className="text-text-muted line-through font-light mx-2 text-xs">
                        {money(quote.shipping.total_before_waiver_iqd)}
                      </span>
                    )}
                    {S.freeShipping}
                  </span>
                ) : (
                  <span className="text-text-primary font-normal tabular-nums">{money(shippingIqd)}</span>
                )
              }
              note={
                /*
                  §11 — WHOSE MEMBERSHIP DID IT, said under the figure it
                  explains, and ALWAYS visible: a ceiling that BINDS means the
                  customer paid part of the fee, so nothing here may call it
                  free (§3). What the membership covered, the fee it came off
                  and what is left to pay are all stated, and all three are the
                  server's own numbers. This is a fact about the price, not an
                  answer to a question, so it is not behind the «!».

                  The Sorani «گەیاندنی بێبەرامبەری PREMIUM» is the membership
                  ledger's own line; the covered-in-part sentence has no Sorani
                  equivalent in the store, so it reads in Arabic there rather
                  than in invented Kurdish.
                */
                <>
                  {memberShipping && !quoteLoading ? (
                    <p
                      className="mt-1 text-[11.5px] leading-relaxed text-gold/90 tabular-nums"
                      data-checkout-member-delivery={
                        memberShipping.fee_paid_iqd === 0 ? 'free' : memberShipping.subsidy_capped ? 'capped' : 'partial'
                      }
                    >
                      {memberShipping.fee_paid_iqd === 0
                        ? loc(
                            `التوصيل مجاني بفضل عضوية ${memberLabel}`,
                            `Delivery is free thanks to your ${memberLabel} membership`,
                            `گەیاندنی بێبەرامبەری ${memberLabel}`
                          )
                        : loc(
                            `عضوية ${memberLabel} غطّت ${money(memberShipping.subsidy_iqd)} من أجرة التوصيل البالغة ${money(memberShipping.fee_before_benefit_iqd)}، وتدفع ${money(memberShipping.fee_paid_iqd)}`,
                            `Your ${memberLabel} membership covered ${money(memberShipping.subsidy_iqd)} of the ${money(memberShipping.fee_before_benefit_iqd)} delivery fee — you pay ${money(memberShipping.fee_paid_iqd)}`,
                            `ئەندامێتی ${memberLabel} ${money(memberShipping.subsidy_iqd)}ی لە کرێی گەیاندنی ${money(memberShipping.fee_before_benefit_iqd)} گرتەوە — تۆ ${money(memberShipping.fee_paid_iqd)} دەدەیت`
                          )}
                    </p>
                  ) : null}
                  {/* «توصيل عادي مجاني — للدفع الكامل من محفظة Levo»: the
                      rule that waived it, under the figure it explains. */}
                  {quote?.wallet_free_delivery?.applied && !quoteLoading ? (
                    <p className="mt-1 text-[11.5px] leading-relaxed text-emerald-400" data-checkout-wallet-delivery>
                      {loc('توصيل عادي مجاني — للدفع الكامل من محفظة Levo', 'Free standard delivery — paid in full from Levo Wallet', 'گەیاندنی ئاسایی بەخۆڕایی — بۆ پارەدانی تەواو لە جزدانی Levo')}
                    </p>
                  ) : null}
                  {/* «مهرجان الشتاء» (DECISIONS row 386): the event waived it — the engine's 'promotion'. */}
                  {quote?.shipping.waiver_source === 'promotion' && quote.winter_event && !quoteLoading ? (
                    <p className="mt-1 text-[11.5px] leading-relaxed text-emerald-400" data-checkout-winter-delivery>
                      {loc(WINTER_EVENT_TEXT.freeDelivery.ar, WINTER_EVENT_TEXT.freeDelivery.en, WINTER_EVENT_TEXT.freeDelivery.ckb)}
                    </p>
                  ) : null}
                  {/* The event's free delivery has a minimum (owner, 2026-12-05): the server's figures, filling toward it. */}
                  {quote?.winter_event?.perks.freeHomeDelivery && quote.winter_event.free_delivery_min_iqd !== undefined && !quoteLoading &&
                  !quote.is_pickup ? (
                    <div className="mt-2" data-checkout-winter-min>
                      <WinterFreeDeliveryBar
                        basis={quote.winter_event.free_delivery_basis_iqd ?? 0}
                        min={quote.winter_event.free_delivery_min_iqd}
                        lang={lang === 'en' ? 'en' : lang === 'ckb' ? 'ckb' : 'ar'}
                        money={money}
                      />
                    </div>
                  ) : null}
                </>
              }
            >
              <p>{loc(
                'التوصيل يُحسب حسب كل منتج وعدد قطعه، لا مبلغاً واحداً للطلب — لذلك يتغيّر المبلغ كلما تغيّرت السلة.',
                'Delivery is charged per product and per number of pieces, not as one flat fee for the order — so it moves whenever the cart does.',
                'گەیاندن بەپێی هەر بەرهەمێک و ژمارەی پارچەکانی هەژمار دەکرێت، نەک یەک بڕ بۆ هەموو داواکارییەکە — بۆیە هەر کاتێک سەبەتەکە بگۆڕێت بڕەکەش دەگۆڕێت.'
              )}</p>

              {quote && quote.shipping.components.length > 0 && (
                <div className="space-y-1.5 border-t border-white/5 pt-2">
                  {quote.shipping.components.map((component, index) => {
                    const names: Record<string, [string, string, string]> = {
                      ordinary: ['توصيل الطلب', 'Order delivery', 'گەیاندنی داواکاری'],
                      protected: ['حماية وتغليف', 'Protected handling', 'پاراستن و پاکەتکردن'],
                      printer_small: ['توصيل طابعة صغيرة', 'Small printer delivery', 'گەیاندنی پرینتەری بچووک'],
                      printer_large: ['توصيل طابعة كبيرة', 'Large printer delivery', 'گەیاندنی پرینتەری گەورە'],
                      carton: ['كرتونة كمية إضافية', 'Extra quantity carton', 'کارتۆنی بڕی زیادە'],
                      product: ['توصيل حسب المنتج', 'Product delivery', 'گەیاندن بەپێی بەرهەم'],
                      rule: ['توصيل حسب قاعدة التوصيل', 'Delivery rule', 'گەیاندن بەپێی یاسای گەیاندن'],
                      // «توصيل VIP» (owner, 2026-12-05): the extra on top of the normal delivery lines above it.
                      vip: ['إضافة توصيل VIP', 'VIP delivery extra', 'زیادەی گەیاندنی VIP'],
                    };
                    const name: [string, string, string] = component.rule_name
                      ? [component.rule_name.ar, component.rule_name.en, component.rule_name.ckb]
                      : component.product_name
                        ? [component.product_name, component.product_name, component.product_name]
                        : names[component.kind] ?? names.ordinary;
                    // How the rule charges: «5,000 لكل 10 قطع» / «10,000 لكل قطعة».
                    const step = component.kind === 'rule' && component.fee_per_step_iqd !== undefined
                      ? component.mode === 'per_block' && (component.block_size ?? 0) > 1
                        ? loc(
                            `${money(component.fee_per_step_iqd)} لكل ${component.block_size} قطع`,
                            `${money(component.fee_per_step_iqd)} per ${component.block_size} pieces`,
                            `${money(component.fee_per_step_iqd)} بۆ هەر ${component.block_size} پارچە`
                          )
                        : component.mode === 'per_piece'
                          ? loc(
                              `${money(component.fee_per_step_iqd)} لكل قطعة`,
                              `${money(component.fee_per_step_iqd)} per piece`,
                              `${money(component.fee_per_step_iqd)} بۆ هەر پارچەیەک`
                            )
                          : ''
                      : '';
                    return (
                      <div key={`${component.kind}:${index}`} className="flex items-center justify-between gap-3">
                        <span className="text-text-muted">
                          {loc(name[0], name[1], name[2])}
                          {step ? ` — ${step}` : ''}
                          {component.units > 1 ? ` × ${component.units}` : ''}
                        </span>
                        <span className={`tabular-nums ${component.waived ? 'text-emerald-400' : 'text-text-secondary'}`}>
                          {component.waived ? S.freeShipping : money(component.fee_iqd)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Server quote transparency: WHY a fee/waiver applies (§6.3). */}
              {quote && quote.shipping.reasons.length > 0 && (
                <div className="border-t border-white/5 pt-2 space-y-1">
                  <div className="text-[11px] uppercase tracking-widest text-text-muted">{S.whyTitle}</div>
                  {quote.shipping.reasons.map((r, i) => (
                    <p key={i} className="leading-relaxed">{r}</p>
                  ))}
                </div>
              )}

              {/* «متى يصل طلبك؟» — the long version of the courier note
                  (DECISIONS row 324): the 7 pm rule, the three time groups as
                  the owner's table stands, the Baghdad example, the estimate. */}
              {courierEta && (
                <div className="space-y-1 border-t border-white/5 pt-2" data-courier-details>
                  <div className="text-[11px] font-medium text-text-muted">{etaWords.title}</div>
                  {etaDetails(handoverPolicy, lang).lines.map((line, i) => (
                    <p key={i} className="leading-relaxed">{line}</p>
                  ))}
                </div>
              )}
            </SummaryInfo>

            {/* Protected delivery — offered only when the owner priced it, so
                the customer never sees a switch that cannot be honoured. */}
            {quote?.protected_delivery?.available && (
              <label
                className="flex items-start gap-3 rounded-lg bg-surface-raised p-3 cursor-pointer"
                data-checkout="protected-delivery"
              >
                <input
                  type="checkbox"
                  className="mt-1 shrink-0 accent-scarlet"
                  checked={protectedDelivery}
                  onChange={(e) => {
                    customerQuote.mark();
                    setProtectedDelivery(e.target.checked);
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-text-primary font-normal">{S.protectedTitle}</span>
                    <span className="text-xs font-normal shrink-0">
                      {quote.protected_delivery.waived ? (
                        <span className="text-emerald-400">{S.protectedFree}</span>
                      ) : (
                        <span className="text-text-secondary">
                          + {money(quote.protected_delivery.fee_iqd ?? 0)}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="block text-xs text-text-secondary font-light mt-0.5">{S.protectedDesc}</span>
                </span>
              </label>
            )}

            {/*
              §14 — THE DELIVERY COMPANY'S TAX, AND ITS EXEMPTION, AS TWO ROWS.

              «ضريبة شركة التوصيل» — renamed by owner instruction from «ضريبة
              الدفع عند الاستلام». The old name said WHEN it is taken and never
              WHO takes it, so a customer reading it could only conclude the
              shop had invented a charge. It is the courier's, on a high cash
              amount, and the «!» now says so with the policy's own two numbers.

              The row shows what the tax engine calculated, which is the figure
              on the courier's cash sheet. The exemption beneath it is what the
              membership waived, and the two together come to what is charged —
              so the column still reaches the total, and the customer can see
              what the membership was worth instead of a silent zero.
            */}
            {codTaxRowIqd > 0 && (
              <SummaryInfo
                testId="cod-tax"
                label={S.codTax}
                question={loc('لماذا توجد ضريبة على التوصيل؟', 'Why is there a delivery tax?', 'بۆچی باج لەسەر گەیاندن هەیە؟')}
                value={<span className="text-text-primary font-normal tabular-nums">{money(codTaxRowIqd)}</span>}
              >
                <p>{loc(
                  'شركة التوصيل تأخذ ضريبة على الطلبات ذات المبلغ العالي المدفوع عند الاستلام — وهي ليست من المتجر.',
                  'The delivery company charges a tax on high amounts collected at the door — it is not the store’s.',
                  'کۆمپانیای گەیاندن باج لەسەر ئەو داواکارییانە وەردەگرێت کە بڕێکی زۆریان لە کاتی وەرگرتن دەدرێت — ئەم باجە هی فرۆشگاکە نییە.'
                )}</p>
                {/* The two numbers come from the policy module the server
                    charges by, never from a sentence typed here: if the rate
                    ever changes, this explanation changes with it instead of
                    quietly becoming a lie. */}
                <p className="tabular-nums">{loc(
                  /* A RATE, NOT A PRICE — so it does not follow the currency
                     switch. «3 الف لكل 500 الف» is how the charge is DEFINED —
                     the ADMIN'S CONFIGURED RATE, in the unit it is legislated
                     and collected in, and
                     it is quoted from packages/shipping/src/codTax so the
                     sentence cannot drift from what the server actually
                     charges. Converting a definition would make the explanation
                     depend on a rate the shop can change tomorrow. */
                  `وقدرها ${formatIqd(codTaxPerBlockIqd)} عن كل ${formatIqd(codTaxBlockIqd)} من المبلغ المدفوع عند الاستلام.`,
                  `It is ${formatMoney(codTaxPerBlockIqd, 'en')} for every ${formatMoney(codTaxBlockIqd, 'en')} collected at the door.`,
                  `بۆ هەر ${formatIqd(codTaxBlockIqd)} کە لە کاتی وەرگرتن دەدرێت، ${formatIqd(codTaxPerBlockIqd)} وەردەگیرێت.`
                )}</p>
                <p>{loc(
                  'اختيار الدفع من المحفظة أو الدفع المسبق يُلغيها بالكامل.',
                  'Paying from your wallet or in advance removes it entirely.',
                  'هەڵبژاردنی پارەدان لە جزدان یان پارەدانی پێشوەخت ئەم باجە بە تەواوی لادەبات.'
                )}</p>
              </SummaryInfo>
            )}

            {showCodExemption && (
              <div>
                <div className="flex justify-between items-center text-gold/90" data-checkout-cod-tax-exemption>
                  <span className="font-light">
                    {loc(`إعفاء عضوية ${memberLabel}`, `${memberLabel} membership exemption`, `بەخشینی ئەندامێتی ${memberLabel}`)}
                  </span>
                  <span className="font-normal tabular-nums">-{money(codTaxExemption)}</span>
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-gold/90" data-checkout-member-cod>
                  {loc('تم إعفاؤك من ضريبة الدفع عند الاستلام', 'You are exempt from the cash-on-delivery tax', 'لە باجی پارەدان لە کاتی گەیاندن بەخشرایت')}
                </p>
              </div>
            )}

            {/* «مهرجان الشتاء» — noCourierTax (DECISIONS row 386): the event waived the courier's tax on this cash
                order. Nothing is charged, so no tax row is drawn above; one quiet line says why it is absent. */}
            {!showCodExemption && codTaxExemption > 0 && benefits?.cod_tax?.exemption_source === 'winter_event' && !quoteLoading && (
              <div className="space-y-1" data-checkout-winter-cod-tax>
                {/* The waived tax, struck in ice, then «مجاني» (owner, 2026-12-05). */}
                <div className="flex justify-between items-center gap-3">
                  <span className="font-light text-text-secondary">{loc('ضريبة شركة التوصيل', 'Delivery company tax', 'باجی کۆمپانیای گەیاندن')}</span>
                  <WinterWaived amount={money(codTaxExemption)} free={WINTER_FREE[lang === 'en' ? 'en' : lang === 'ckb' ? 'ckb' : 'ar']} />
                </div>
                <p className="text-[11.5px] leading-relaxed text-emerald-400">
                  {loc(WINTER_EVENT_TEXT.noCourierTax.ar, WINTER_EVENT_TEXT.noCourierTax.en, WINTER_EVENT_TEXT.noCourierTax.ckb)}
                </p>
              </div>
            )}

            {/*
              «عمولة الدفع عند الاستلام للطلب المسبق» — shown, by owner
              instruction, BUT NEVER SUMMED, and the distinction is the whole
              point of this block.

              A pre-order paid at the door is priced as a direct sale
              (`pricing_basis === 'direct'`), so the difference is ALREADY
              inside the line prices in the subtotal above. Adding it here as
              an ordinary row would charge it a second time on screen and the
              column would stop reaching the total — the exact confusion this
              reorder exists to end. So it is drawn in the quiet tone reserved
              for figures that are not summed, and the «!» says where the money
              actually is. The customer still sees the number they asked to
              see; the arithmetic stays true.
            */}
            {codDirectPricing && codSurchargeIqd > 0 && (
              <SummaryInfo
                testId="cod-commission"
                tone="quiet"
                label={loc('عمولة الدفع عند الاستلام', 'Cash-on-delivery commission', 'کۆمیسیۆنی پارەدان لە کاتی گەیاندن')}
                question={loc('ما هي عمولة الدفع عند الاستلام؟', 'What is the cash-on-delivery commission?', 'کۆمیسیۆنی پارەدان لە کاتی گەیاندن چییە؟')}
                value={
                  <span className="tabular-nums" data-checkout-cod-commission>
                    +{money(codSurchargeIqd)}
                  </span>
                }
              >
                <p>{loc(
                  'الطلب المسبق المدفوع عند الاستلام يُسعَّر كبيع مباشر، والفرق هو هذه العمولة.',
                  'A pre-order paid at the door is priced as a direct sale — this commission is the difference.',
                  'پێش-داواکارییەک کە لە کاتی گەیاندن پارەی دەدرێت وەک فرۆشتنی ڕاستەوخۆ نرخ دەکرێت، و جیاوازییەکە ئەم کۆمیسیۆنەیە.'
                )}</p>
                <p>{loc(
                  'المبلغ محسوب أصلاً داخل أسعار المنتجات في المجموع الفرعي أعلاه، فهو معروض للتوضيح فقط ولا يُضاف مرة ثانية.',
                  'It is already inside the product prices in the subtotal above — shown here for clarity, never added twice.',
                  'ئەم بڕە پێشتر لە ناو نرخی بەرهەمەکانی کۆی لاوەکیی سەرەوەدایە — تەنها بۆ ڕوونکردنەوە پیشان دەدرێت و دووجار زیاد ناکرێت.'
                )}</p>
                <p>{loc(
                  'الدفع من المحفظة أو الدفع المسبق يُعيد سعر الطلب المسبق ويُلغي هذه العمولة.',
                  'Paying from your wallet or in advance restores the pre-order price and removes it.',
                  'پارەدان لە جزدان یان پارەدانی پێشوەخت نرخی پێش-داواکاری دەگەڕێنێتەوە و ئەم کۆمیسیۆنە لادەبات.'
                )}</p>
              </SummaryInfo>
            )}

            {/* ── 3. WHAT YOU SHOULD KNOW ─────────────────────────────────── */}

            {/*
              EVERY NOTE, TOGETHER, ONCE. These used to be scattered through
              the figures — the pricing rule above the delivery, the printer
              term between the coupon and the points — so each one interrupted
              an addition the customer was in the middle of. None of them is a
              row and none of them is summed; gathered here they read as what
              they are, terms of the sale, and the money column above them is
              left to add up uninterrupted.
            */}

            {/* One line about the pricing rule in force on a pre-order cart:
                cash on delivery prices the lines as a direct sale while the
                order keeps its journey; paying in advance keeps the configured
                pre-order price. Read from the quote, never inferred here, and
                only when cash on delivery would change the number at all. */}
            {pricingBasisLine && quote && (
              <p
                className="text-[11.5px] text-text-muted font-light leading-relaxed"
                data-checkout-pricing-basis={quote.pricing_basis}
              >
                {pricingBasisLine}
              </p>
            )}

            {/* The wallet settled the whole cash order: nothing is collected at
                the door, so the server priced it as the prepaid pre-order it
                is — and the customer is told why the total moved. */}
            {prepaidByWallet && (
              <Note tone="gold" icon={<Wallet className="w-4 h-4" strokeWidth={1.5} />} testId="checkout-prepaid-by-wallet">
                <span className="font-light">{S.prepaidByWallet}</span>
              </Note>
            )}

            {/* NOT ON A GINI ORDER — «بدون طلب ٥٠ الف للطابعه».
                `advance_due_iqd` is the SECOND printer-advance figure on this
                screen. The first (`notes.printer_home_delivery_iqd`) is nulled
                for Gini by the server, so the note below stays quiet; this one
                is part of the raw shipping breakdown and arrives untouched. On
                a Gini order the printer fee is collected at the door and is
                already printed in the Gini row, the wallet toggle is hidden,
                and the server forces the applied balance to 0 — so «تُدفع
                مقدماً من المحفظة» demands money from a wallet this order does
                not use, and describes one figure two contradictory ways. */}
            {quote && !isGiniMethod && quote.shipping.advance_due_iqd > 0 && (
              <p className="text-xs text-amber-400/90 font-light flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                {S.advanceDue(money(quote.shipping.advance_due_iqd))}
              </p>
            )}

            {/* The printer home-delivery NOTE (owner mandate) — informational
                only, never added to a total. The amount is the server's
                (settings), echoed on the quote only for a printer line going
                to a home address; a store pickup gets no note. */}
            {printerNoteIqd !== null && summaryLines.some((l) => l.isPrinter) && (
              <Note
                tone={printerAdvanceUnmet ? 'amber' : 'zinc'}
                icon={<Truck className="w-4 h-4" strokeWidth={1.5} />}
                testId="checkout-printer-note"
              >
                <span className="font-light">{S.printerNote(money(printerNoteIqd))}</span>
                {/* Only once the quote says the balance cannot cover it. The
                    sentence above is a term of sale and stays quiet; this one
                    is the reason the Complete button is disabled, so it is
                    worth the tone change. */}
                {printerAdvanceUnmet && (
                  <span className="mt-1 block font-medium">
                    {S.printerAdvanceShort(money(printerNoteIqd), walletMoney(walletBalanceShown))}
                  </span>
                )}
              </Note>
            )}

            {/* «مهرجان الشتاء» — noPrinterAdvance: where the deposit note was, the deposit struck in ice, then «مجاني». */}
            {(quote?.notes?.printer_home_delivery_waived_iqd ?? 0) > 0 && summaryLines.some((l) => l.isPrinter) && (
              <div className="flex justify-between items-center gap-3 text-xs" data-checkout-winter-deposit>
                <span className="font-light text-text-secondary">{loc('عربون توصيل الطابعة', 'Printer delivery deposit', 'پێشەکیی گەیاندنی پرینتەر')}</span>
                <WinterWaived amount={money(quote?.notes?.printer_home_delivery_waived_iqd ?? 0)} free={WINTER_FREE[lang === 'en' ? 'en' : lang === 'ckb' ? 'ckb' : 'ar']} />
              </div>
            )}

            {shippingNeedsConfig && (
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 flex gap-2 text-amber-400">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                <p className="text-xs leading-relaxed font-light">{S.needsConfig}</p>
              </div>
            )}

            {/* THE SERVER'S OWN SENTENCE, not a constant about it.
                `setQuoteError(refusalWithCounter(err, lang, 'quote failed'))`
                already computes the reason the server gave — and this line
                then rendered `S.quoteError` instead, a fixed «تعذّر حساب عرض
                السعر — سيُعاد التحقق عند تأكيد الطلب». The real reason was
                fetched, stored and thrown away, so a customer whose cart was
                refused for a nameable cause was told only that something went
                wrong and invited to confirm an order whose price nobody had
                computed. The constant stays as the fallback for a failure with
                no sentence of its own (a dropped connection). */}
            {quoteError && !quoteLoading && (
              <p className="text-xs text-text-muted font-light flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                {typeof quoteError === 'string' && quoteError.trim() ? quoteError : S.quoteError}
                {unavailableInCart ? (
                  <button type="button" data-checkout-back-to-cart onClick={() => navigate('/cart')} className="shrink-0 underline underline-offset-2">
                    {loc('العودة إلى السلة', 'Back to cart', 'گەڕانەوە بۆ سەبەتە')}
                  </button>
                ) : null}
              </p>
            )}

            {/* ── 4. WHAT SETTLES IT ──────────────────────────────────────── */}

            {/*
              THE THREE WAYS TO PAY LESS OR PAY DIFFERENTLY, and nothing else.

              Each used to shout from inside the money column: a headed promo
              input, a bordered points card, the wallet block — three boxes
              competing with the figures they were supposed to adjust. They are
              controls, so they belong AFTER the price, in the order the owner
              asked for: the code, then the wallet, then the points.

              The code is a QUIET LINE that expands
              («سطر ناعم استخدام كود خاص من تنقر عليه يتوسع لادخال الكود»),
              because most orders do not carry one and an empty input is a
              question nobody asked. It opens by itself when the order already
              has a code on it, so a customer who wants to remove one finds it
              open, not hidden.
            */}
            {/* «لديك 3 كوبونات — وفّر X»: the customer's reward coupons, one press away, only while no
                code is on the order (DECISIONS row 298). The press does what the box does; the quote prices it. */}
            {quote && (
              <CheckoutCouponsRow
                enabled={!couponCode && !quoteLoading}
                itemIds={items.map((i) => i.id)}
                signature={[itemIdsKey, selectedAddressId, deliveryMethod, paymentMethod, usePoints, useWalletBalance, protectedDelivery, supportRef].join('~')}
                deliveryIqd={quote?.coupon_delivery_iqd ?? shippingIqd}
                plainTotalIqd={quote.total_iqd}
                quoteWith={quoteWithCoupon}
                onApply={(code) => {
                  storePromo(code);
                  applyCouponCode(code);
                }}
              />
            )}
            <div className="pt-1">
              {promoOpen ? (
                <div id="checkout-promo-field">
                  <PromoCodeField
                    lang={lang}
                    showLabel={false}
                    appliedCode={couponCode}
                    onApplied={applyCouponCode}
                  />
                  {couponError && (
                    <p role="alert" className="text-blush text-[11px] mt-2">
                      {couponError}
                    </p>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPromoField(true)}
                  aria-expanded={false}
                  aria-controls="checkout-promo-field"
                  data-checkout-promo-toggle
                  className="relative lv-hit inline-flex items-center gap-2 text-[13px] font-light text-text-muted hover:text-text-secondary transition-colors rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <Tag className="w-3.5 h-3.5" strokeWidth={1.5} aria-hidden="true" />
                  {loc('استخدام كود خاص', 'Use a special code', 'بەکارهێنانی کۆدی تایبەت')}
                </button>
              )}
            </div>

            {/*
              «استخدام الرصيد ليخصم من المبلغ» — THE WALLET PART-PAYS ANY ORDER.

              The server has always taken `min(balance, payable)` when this
              switch is on (worker/routes/orders.ts, `walletApplied`), so a
              100,000 order with 20,000 in the wallet was always a 20,000
              deduction and 80,000 at the door. The owner still experienced the
              wallet as all-or-nothing, because this screen said so: the
              payment method called «المحفظة» reads «الدفع مقدمًا بالكامل من
              محفظتك» and refuses a short balance, and this switch — the real
              partial path — was a bare «استخدام المحفظة» whose only feedback
              was a green «خصم N د.ع» that never named what was left to pay or
              how. The row now carries the balance in its own label, and once
              on, it prints the server's two figures: what the wallet takes and
              what remains, and by which method the remainder is paid.

              EVERY FIGURE HERE IS THE QUOTE'S. `quote.wallet.applied_iqd` is
              the deduction and `due_on_delivery_iqd` (or the BNPL financed
              amount) is the remainder; nothing is subtracted on this side.
              Until the first quote lands the breakdown is simply not drawn.

              ON A GINI ORDER THE ROW IS SHOWN LOCKED, WITH THE REASON. The
              goods are financed inside the Gini app and the server forces the
              applied balance to 0 there, so a live switch would offer a
              deduction that never appears. It used to vanish outright, which
              left a customer who had seen it a moment ago with no idea why.
            */}
            {/*
              WALLET FIGURES KEEP THE WALLET'S RATE (FX programme critique
              M2). The checkout quote knows the wallet only in dinars, so the
              balance, the deduction and the remainder below read in dinars in
              either currency (`walletMoney` with no cents is the dinars) —
              never through the market-rate `money()`, which would put a
              second dollar figure beside the ledger's own.
            */}
            <div data-checkout-wallet className="mt-4 pt-4 border-t border-white/5 transition-all">
                <div className="flex items-center justify-between gap-4 mb-2">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${walletSwitchOn ? 'bg-white text-black' : 'bg-surface-raised text-text-secondary'}`}>
                            <Wallet className="w-4 h-4" strokeWidth={1.5} />
                        </div>
                        <div className="min-w-0">
                            <span id="checkout-wallet-label" className="font-normal text-text-primary block text-sm">
                                {loc(
                                  `استخدام رصيد المحفظة (${walletMoney(walletBalanceShown)})`,
                                  `Use wallet balance (${walletMoney(walletBalanceShown)})`,
                                  `بەکارهێنانی باڵانسی جزدان (${walletMoney(walletBalanceShown)})`
                                )}
                            </span>
                            <span className="text-xs text-text-muted font-light block">
                                {loc(
                                  'يُخصم من إجمالي الطلب، والباقي بطريقة الدفع التي اخترتها',
                                  'Deducted from the order total; the rest is paid by the method you chose',
                                  'لە کۆی داواکارییەکە دەبڕدرێت، و ئەوەی دەمێنێتەوە بەو ڕێگەی پارەدانە دەدرێت کە هەڵتبژاردووە'
                                )}
                            </span>
                        </div>
                    </div>

                    <button
                        type="button"
                        role="switch"
                        aria-checked={walletSwitchOn}
                        aria-labelledby="checkout-wallet-label"
                        data-checkout-wallet-switch
                        disabled={walletSwitchLocked}
                        onClick={() => {
                            customerQuote.mark();
                            setUseWalletBalance(!useWalletBalance);
                        }}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                            walletSwitchOn ? 'bg-white border-transparent' : 'lv-well border-[var(--clay-field)]'
                        } ${walletSwitchLocked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-black transition-transform ${
                            walletSwitchOn ? (dir === 'rtl' ? '-translate-x-6' : 'translate-x-6') : (dir === 'rtl' ? '-translate-x-1' : 'translate-x-1')
                        } ${!walletSwitchOn && 'bg-zinc-400'}`} />
                    </button>
                </div>

                {/* Why the switch cannot be moved — said beside the switch. */}
                {walletLockReason && (
                    <p data-checkout-wallet-locked className="mt-2 text-xs leading-relaxed font-light text-text-muted flex items-start gap-2">
                        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} aria-hidden="true" />
                        <span>{walletLockReason}</span>
                    </p>
                )}

                {/*
                  «الرصيد غير كافٍ» ALONE WAS A DEAD END. The method that pays
                  the WHOLE total from the wallet is selected and the balance is
                  short — which is exactly the customer the owner described. So
                  the note names the partial path and takes them there in one
                  tap: cash on delivery with this switch on.
                */}
                {isAdvanceRequired && !isBalanceSufficient && (
                    <div data-checkout-wallet-short className="mt-3 p-3 rounded-lg bg-red-500/10 border border-red-500/20 flex gap-2 text-red-400">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                        <div className="text-xs leading-relaxed font-light">
                            <p>
                                {loc(
                                  `رصيدك (${walletMoney(walletBalanceShown)}) لا يغطي كامل المبلغ (${walletCharge(orderTotal)}) للدفع المقدم بالكامل.`,
                                  `Your balance (${walletMoney(walletBalanceShown)}) does not cover the full ${walletCharge(orderTotal)} for paying everything in advance.`,
                                  `باڵانسەکەت (${walletMoney(walletBalanceShown)}) هەموو بڕی (${walletCharge(orderTotal)}) بۆ پارەدانی تەواوی پێشوەختە داناپۆشێت.`
                                )}
                            </p>
                            {partialWalletMethodId && walletBalanceShown > 0 && (
                                <button
                                    type="button"
                                    data-checkout-wallet-partial
                                    onClick={() => {
                                        paymentPickedRef.current = true;
                                        customerQuote.mark();
                                        setUseWalletBalance(true);
                                        setPaymentMethod(partialWalletMethodId);
                                    }}
                                    className="mt-2 inline-flex items-center rounded-md border border-red-400/40 px-2.5 py-1 font-medium text-red-300 hover:text-text-primary hover:border-white/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                                >
                                    {loc(
                                      `استخدم ${walletMoney(walletBalanceShown)} من الرصيد وادفع الباقي عند الاستلام`,
                                      `Use ${walletMoney(walletBalanceShown)} from the balance and pay the rest on delivery`,
                                      `${walletMoney(walletBalanceShown)} لە باڵانسەکە بەکاربهێنە و ئەوەی دەمێنێتەوە لە کاتی وەرگرتندا بدە`
                                    )}
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/*
                  THE DEDUCTION AND THE REMAINDER, from the quote only. Drawn
                  whenever the wallet actually pays something on a method that
                  leaves a remainder to someone else — i.e. not the full-advance
                  method, whose remainder is 0 by definition and whose
                  shortfall is the red note above.
                */}
                {quote && walletSwitchOn && !isAdvanceRequired && quote.wallet.applied_iqd > 0 && (
                    <dl data-checkout-wallet-breakdown className="mt-3 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs space-y-1.5">
                        <div className="flex justify-between items-center gap-3 text-emerald-300">
                            <dt>{loc('يُخصم من المحفظة', 'Deducted from your wallet', 'لە جزدانەکەت دەبڕدرێت')}</dt>
                            <dd data-testid="checkout-wallet-applied" className="tabular-nums font-medium">−{walletMoney(quote.wallet.applied_iqd)}</dd>
                        </div>
                        <div className="flex justify-between items-center gap-3 text-text-primary">
                            <dt>
                                {walletRemainderIqd === 0
                                  ? loc('المتبقي — مدفوع بالكامل من المحفظة', 'Remaining — paid in full from your wallet', 'ماوە — بە تەواوی لە جزدانەکەتەوە دراوە')
                                  : isBnplMethod
                                    ? loc('المتبقي — يُموَّل عبر BNPL', 'Remaining — financed with BNPL', 'ماوە — بە BNPL دابین دەکرێت')
                                    : loc('المتبقي — يُدفع عند الاستلام', 'Remaining — paid on delivery', 'ماوە — لە کاتی وەرگرتندا دەدرێت')}
                            </dt>
                            <dd data-testid="checkout-wallet-remaining" className="tabular-nums font-bold">{walletMoney(walletRemainderIqd)}</dd>
                        </div>
                    </dl>
                )}
            </div>

            {/*
              POINTS, AS A QUIET LINE — «واسفله بسطر ناعم وهو استخدام النقاط».

              It was a bordered card the same weight as the wallet block above
              it, so two settlement controls of very different importance
              looked identical. The control is unchanged — the same switch, the
              same balance, the same cap — but it is now a line under the
              wallet rather than a second box beside it. Everything still comes
              from `quote.points`: the spendable balance, the redemption cap
              (points pay for merchandise, never for shipping or fees) and what
              this order earns back.

              A point is a dinar (1 pt = 1 IQD), so the balance and the cap read
              in DINARS whatever the display currency (`walletCharge`): at the
              market rate they were a dollar figure no point balance holds, and
              the wallet beside them reads at the wallet's own rate (owner
              decision 9).
            */}
            {(quote?.points.balance ?? pointBalance) > 0 || pointsDiscount > 0 ? (
              <div className="pt-1">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="min-w-0">
                    <span className="block text-[13px] font-light text-text-secondary">
                      {loc('استخدام النقاط', 'Use points', 'بەکارهێنانی خاڵ')}
                    </span>
                    <span className="block text-[11.5px] text-text-muted tabular-nums">
                      {loc('الرصيد', 'Balance', 'باڵانس')}: {walletCharge(quote?.points.balance ?? pointBalance)}
                      {quote?.points.eligible_merchandise_iqd != null
                        ? ` · ${loc('الحد الأقصى لهذا الطلب', 'Max for this order', 'زۆرترین بۆ ئەم داواکارییە')} ${walletCharge(quote.points.eligible_merchandise_iqd)}`
                        : ''}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={usePoints}
                    onChange={() => {
                      customerQuote.mark();
                      setUsePoints((v) => !v);
                    }}
                    disabled={(quote?.points.balance ?? pointBalance) === 0}
                  />
                  {/* The knob is a CHILD of the track, so `peer-checked:`
                      cannot reach it directly — the nested `[&>span]` selector
                      carries the state inward. It travels on
                      `inset-inline-start` rather than a translate so the switch
                      reads correctly in Arabic and Kurdish with one rule. */}
                  <span
                    aria-hidden="true"
                    className="relative shrink-0 w-11 h-6 rounded-full bg-surface-selected transition-colors duration-200 peer-checked:bg-white peer-checked:[&>span]:start-[22px] peer-checked:[&>span]:bg-black peer-focus-visible:ring-2 peer-focus-visible:ring-focus peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-canvas"
                  >
                    <span className="absolute top-1 start-1 w-4 h-4 rounded-full bg-zinc-400 transition-[inset-inline-start] duration-200 ease-out" />
                  </span>
                </label>
                {quote?.points.earn_pending ? (
                  <p className="mt-2 text-[11.5px] text-text-muted tabular-nums">
                    {loc('ستكسب', 'You will earn', 'دەستت دەکەوێت')} {quote.points.earn_pending.toLocaleString()}{' '}
                    {loc('نقطة من هذا الطلب', 'points from this order', 'خاڵ لەم داواکارییە')}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/*
              THE NUMBER THE CUSTOMER IS AGREEING TO PAY.

              It was not on this screen. The one headline figure was
              `due_on_delivery_iqd` (or the BNPL financed amount) at text-3xl —
              so a 100,000 order with 30,000 of wallet applied showed subtotal
              95,000, shipping 5,000, used balance −30,000, and then a 70,000
              headline. The 100,000 being committed to appeared nowhere and had
              to be summed by hand across six rows.

              The «رصيد مستخدم −30,000» row that used to sit directly above
              this block is gone (§15): it was the THIRD statement of
              `walletDiscount` on one screen — the wallet toggle announces it,
              and the settlement line below restates it as what it is, money
              already paid. Two places, each doing a different job.

              The total is the headline now, and what happens to it — paid from
              the wallet, financed, collected at the door — is the settlement
              block beneath it, which is what those numbers actually are.
            */}
            <div className="pt-5 mt-2 border-t border-border-subtle">
              <div className="flex justify-between items-baseline gap-3">
                <span className="text-text-primary font-bold text-[15px]">
                  {loc('إجمالي الطلب', 'Order total', 'کۆی داواکاری')}
                </span>
                {/*
                  THE ONE FIGURE THAT NEVER LEAVES DINARS.

                  Every price on this page follows the customer's chosen
                  currency (src/CurrencyContext.tsx), and this one does too —
                  but it keeps the dinar beside it, because the dinar is what
                  is actually charged. A converted figure, at a rate this shop
                  sets and can change tomorrow, is not the number the
                  customer's bank will see, and the screen with the pay button
                  on it is the last place to be approximate.
                */}
                <span data-testid="checkout-order-total" className="text-2xl font-black text-text-primary tabular-nums">
                  {moneyBoth(orderTotal, orderTotalUsd)}
                </span>
              </div>

              <div className="mt-3 space-y-1.5 text-[13px]">
                {walletDiscount > 0 ? (
                  <div className="flex justify-between items-center text-text-secondary">
                    <span>{loc('مدفوع من المحفظة', 'Paid from your wallet', 'لە جزدان درا')}</span>
                    <span className="tabular-nums">−{walletMoney(walletDiscount)}</span>
                  </div>
                ) : null}

                {/*
                  «ويظهر المبلغ الذي يدفع عند التوصيل فقط» — the Gini order in
                  two rows, both of them the server's own figures.

                  They are printed SEPARATELY and never subtracted from one
                  another: `paid_iqd` and `delivery_due_iqd` are carved out of
                  one payable inside the function that prices the order, so
                  they already sum to the total above. Deriving either one here
                  would be this screen's second opinion about how much money is
                  owed at a customer's door.
                */}
                {isGiniMethod ? (
                  <>
                    <div className="flex justify-between items-center">
                      <span className="text-text-secondary">{S.giniPaidRow}</span>
                      <span data-testid="checkout-gini-paid" className="tabular-nums font-bold text-text-primary">
                        {money(giniPaidIqd)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className={giniDeliveryDueIqd === 0 ? 'text-gold' : 'text-text-secondary'}>
                        {giniDeliveryDueIqd === 0
                          ? S.giniPickupRow
                          : giniMembershipDueIqd > 0
                            ? quote?.is_pickup
                              ? S.giniPickupCashRow
                              : S.giniDoorCashRow
                            : S.giniDoorRow}
                      </span>
                      <span
                        data-testid="checkout-gini-door"
                        className={`tabular-nums font-bold ${giniDeliveryDueIqd === 0 ? 'text-gold' : 'text-text-primary'}`}
                      >
                        {money(giniDeliveryDueIqd)}
                      </span>
                    </div>
                    {giniMembershipDueIqd > 0 ? (
                      <>
                        {giniFeeDueIqd > 0 ? (
                          <div className="flex justify-between items-center text-xs text-text-secondary ps-3">
                            <span>{S.giniDoorFeePart}</span>
                            <span data-testid="checkout-gini-door-fee" className="tabular-nums">{money(giniFeeDueIqd)}</span>
                          </div>
                        ) : null}
                        <div className="flex justify-between items-center text-xs text-text-secondary ps-3">
                          <span>{S.giniDoorMembershipPart}</span>
                          <span data-testid="checkout-gini-door-membership" className="tabular-nums">{money(giniMembershipDueIqd)}</span>
                        </div>
                      </>
                    ) : null}
                  </>
                ) : isBnplMethod ? (
                  <>
                    <div className="flex justify-between items-center">
                      <span className="text-text-secondary">
                        {loc('المبلغ المموّل عبر BNPL', 'Financed with BNPL', 'دابین کراو بە BNPL')}
                      </span>
                      <span data-testid="checkout-bnpl-financed" className="tabular-nums font-bold text-text-primary">
                        {money(bnplFinancedIqd)}
                      </span>
                    </div>
                    {quote?.bnpl?.due_at ? (
                      <div className="flex items-center gap-1.5 text-text-muted">
                        <CalendarClock aria-hidden="true" className="w-4 h-4" />
                        {loc('موعد السداد', 'Due', 'کاتی دانەوە')}{' '}
                        {new Date(quote.bnpl.due_at).toLocaleDateString(lang === 'ar' ? 'ar-IQ' : 'en-US')}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="flex justify-between items-center">
                    <span className={amountRemainingOnDelivery === 0 ? 'text-gold' : 'text-text-secondary'}>
                      {amountRemainingOnDelivery === 0
                        ? loc('مدفوع بالكامل', 'Fully paid', 'بە تەواوی درا')
                        : loc('يُدفع عند الاستلام', 'Due on delivery', 'لە کاتی وەرگرتن دەدرێت')}
                    </span>
                    <span
                      data-testid="checkout-due-on-delivery"
                      className={`tabular-nums font-bold ${amountRemainingOnDelivery === 0 ? 'text-gold' : 'text-text-primary'}`}
                    >
                      {money(amountRemainingOnDelivery)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* THE FLOW HALF: consent, and every reason the button might refuse.
              These stay in the document so they can be read and scrolled to —
              a message under a fixed bar is a message nobody sees. */}
          <div className="pt-6">
            {/* «سعر تقديري» (§6.2): the notice and its required box first — what the consent below agrees to
                includes the purchase policy's estimated-price clause. */}
            {estimateBlock}
            {consentBlock}
            {/* A price moved while this screen was open. It sits ABOVE the
                button, because a warning underneath the control it warns about
                is read after the tap. The order is priced on the server when
                it is placed, so the total shown is now the real one. */}
            {pricesMoved && (
              <p
                className="text-sm text-warning mb-3 font-medium flex items-center justify-center gap-2 text-center"
                data-prices-moved
              >
                <AlertCircle aria-hidden="true" className="w-4 h-4 shrink-0" />
                {loc(
                  'تغيّر سعر أحد المنتجات وحُدِّث المجموع. راجعه قبل التأكيد.',
                  'A price changed and the total has been updated. Please review it before confirming.',
                  'نرخی بەرهەمێک گۆڕا و کۆی گشتی نوێ کرایەوە. پێش دڵنیاکردنەوە پێداچوونەوەی بۆ بکە.'
                )}
              </p>
            )}

            {/* The wide-screen button sits here, at the end of the rail, with
                the reason DIRECTLY above it — above, because a warning printed
                underneath the control it warns about is read after the tap. */}
            <div className="hidden lg:block space-y-2">
              {blockNotice}
              {orderButton}
            </div>

            {/* Wide screen only. On a phone the same sentence rides in the
                fixed bar with the button (`submitNotice`), so this copy is
                hidden there rather than duplicated — two `role="alert"`
                paragraphs carrying one refusal is one refusal read twice. */}
            {submitError && (
              <p role="alert" className="text-center text-sm text-danger mt-4 font-medium hidden lg:flex items-center justify-center gap-2">
                <AlertCircle aria-hidden="true" className="w-4 h-4 shrink-0" />
                {submitError}
              </p>
            )}
            {requiredPolicies.length === 0 && (
              <p className="text-center text-xs text-text-muted mt-5 max-w-xs mx-auto leading-relaxed">
                {S.implicitNote}
              </p>
            )}
          </div>
        </div>
      </div>

      {/*
        THE PHONE'S ACTION BAR. Fixed, so it is outside the column order
        entirely and can never render above the summary again — and it carries
        the total, so the figure being agreed to is on screen at the moment of
        agreeing. The summary column reserves its height below.
      */}
      <div className="lg:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border-subtle bg-surface-raised shadow-dock px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto w-full max-w-[640px] space-y-2">
          {/* THE REASON TRAVELS WITH THE BUTTON. On a phone this bar is fixed
              and outside the document order, so a message left in the flow
              above is a message the customer never scrolls back to — which is
              exactly how a refusal reads as «لا يحدث شيء».
              BOTH sentences ride here: the server's refusal first, because it
              is the fresher answer and the one that follows a tap, and the
              pre-press block reason second. `blockNotice` already yields to
              `submitError`, so only one of the two is ever on screen. */}
          {submitNotice}
          {blockNotice}
          <div className="flex items-center gap-3">
            <div className="min-w-0 basis-[8.5rem] shrink-0">
              <div className="text-[11px] text-text-muted">{loc('إجمالي الطلب', 'Order total', 'کۆی داواکاری')}</div>
              <div className="text-text-primary font-black text-[15px] tabular-nums truncate">{money(orderTotal, orderTotalUsd)}</div>
            </div>
            <div className="flex-1 min-w-0">{orderButton}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Phase 2 (0235): each filament-kit line right after its printer line (a kit whose printer is absent stays where it was). */
function kitsUnderPrinters<L extends { key: string; kitOf?: string | null }>(lines: L[]): L[] {
  const present = new Set(lines.map((l) => l.key));
  const out: L[] = [];
  for (const l of lines) {
    if (l.kitOf && present.has(l.kitOf)) continue;
    out.push(l);
    for (const k of lines) if (k.kitOf === l.key) out.push(k);
  }
  return out;
}
