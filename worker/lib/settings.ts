import { normalizeHomeBento, type HomeBento } from './homeBento';
import { WALLET_FREE_DELIVERY_DEFAULT, normalizeWalletFreeDelivery, type WalletFreeDeliveryConfig } from './walletFreeDelivery';
import { FILAMENT_LIMITS_DEFAULT, normalizeFilamentLimits, type FilamentLimitsConfig } from './filamentLimits';
import { WINTER_EVENT_DEFAULT, normalizeWinterEvent, type WinterEventConfig } from '@levonis/pricing/winterEvent';
import { safeParse } from './types';
import { DELIVERY_POLICY_FALLBACK, normalizeDeliveryPolicy, type DeliveryPolicy } from './storeDelivery';
import { DEFAULT_WARRANTY_CONFIG, type WarrantyConfig } from './warrantyConfig';
import { DEFAULT_PRICING, DEFAULT_MATERIALS, type PrintPricingConfig, type PrintMaterial } from './printPricing';
import { DEFAULT_ACCESSORIES, type PrintAccessory } from './printAccessories';
import { DEFAULT_MATCH_WEIGHTS, type MatchWeights } from './printMatching';
import { DEFAULT_LINK_PROVIDERS, type LinkProviderConfig } from './externalModels';
import { FARM_CONFIG_DEFAULTS, type FarmConfig } from './farm/config';
import {
  DEFAULT_DELIVERY_DAY_POLICY,
  resolveDeliveryDayPolicy,
  type DeliveryDayPolicy,
} from './deliveryDay';
import { DEFAULT_DELIVERY_HANDOVER, resolveDeliveryHandover, type DeliveryHandoverPolicy } from './deliveryEta';

/** Typed access to the admin_settings key/value store, with safe defaults. */

/**
 * «توصيل VIP» REPLACES PERSONAL ON A CONFIGURED SHOP TOO (owner, 2026-12-05; DECISIONS row 386). A stored
 * method list is the owner's, so it is read as stored except for two things: the old Personal method
 * (`personal`, «توصيل شخصي») is no longer offered, and VIP is added right after standard delivery when the
 * list does not have it — at the shipped 8,000 until the owner prices it. A VIP row the owner edited is kept
 * exactly as edited. Anything that is not a list is passed through for the caller's own fallback.
 */
export function withVipDelivery(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const vip = (SETTING_DEFAULTS.checkoutDeliveryMethods as DeliveryMethod[]).find((m) => m.id === 'vip');
  const rows = value
    .filter((m) => !(m && typeof m === 'object' && (m as { id?: unknown }).id === 'personal'))
    // A VIP price that is not a whole, non-negative number of dinars reads as the shipped 8,000 — never as the
    // ordinary tariff the checkout would otherwise fall back to.
    .map((m) => {
      if (!m || typeof m !== 'object' || (m as { id?: unknown }).id !== 'vip') return m;
      const price = (m as { price_iqd?: unknown }).price_iqd;
      return Number.isInteger(price) && (price as number) >= 0 ? m : { ...(m as object), price_iqd: vip?.price_iqd ?? 8000 };
    });
  if (rows.some((m) => m && typeof m === 'object' && (m as { id?: unknown }).id === 'vip')) return rows;
  if (!vip) return rows;
  const at = rows.findIndex((m) => m && typeof m === 'object' && (m as { id?: unknown }).id === 'standard');
  const out = [...rows];
  out.splice(at >= 0 ? at + 1 : out.length, 0, { ...vip });
  return out;
}

export interface DeliveryMethod {
  id: string;
  titleAr: string;
  titleEn: string;
  /**
   * SORANI, OPTIONAL. A row stored before the field existed has none, and the
   * checkout then reads the Arabic — never a guess at the owner's own wording.
   * `withShippedSorani` (below) fills it at read time only for a row that
   * still carries the SHIPPED Arabic, word for word (DECISIONS row 183).
   */
  titleCkb?: string;
  descAr: string;
  descEn: string;
  descCkb?: string;
  price_iqd: number;
  icon: string;
  /**
   * Does this method end at the CUSTOMER'S DOOR? It decides whether an order
   * gets a delivery day at all — there is no "which day do you want it" for a
   * pickup, because nobody is driving anywhere.
   *
   * OPTIONAL, AND `undefined` MEANS "infer `id !== 'pickup'`". The existing
   * test for "no last mile" is the hardcoded `delivery.id === 'pickup'` at
   * checkout, and `checkoutDeliveryMethods` is an ADMIN-EDITABLE array: the
   * day the owner adds «استلام من الفرع الثاني» that test silently
   * misclassifies it as a home delivery and starts asking its customers which
   * day to drive to them. A method that carries the flag declares itself; one
   * that does not keeps exactly today's behaviour, so nothing stored before
   * this field existed changes meaning. Read it through `deliversToHome`.
   */
  home_delivery?: boolean;
  /**
   * WHERE THE CUSTOMER IS BEING ASKED TO COME.
   *
   * «عند الضغط على الاستلام من المخزن … اجعل هناك ملاحظة يظهر فيها عرض مكان
   *  المخزن على الخريطة».
   *
   * A pickup method asks somebody to drive somewhere, and the checkout could
   * not say where: the card said «محسوب حسب القطع والكمية», which is a
   * sentence about a FEE and is meaningless on a method that has none.
   *
   * OPTIONAL, AND ABSENT MEANS NO LINK IS DRAWN. The shop's address is not
   * something this repository knows or may guess — inventing a map pin for a
   * warehouse would send customers to a place that does not exist. The owner
   * pastes the link they already use (Google Maps, OpenStreetMap, anything
   * with an https URL) into the admin's delivery-method row, and only then
   * does the card offer it. `checkoutDeliveryMethods` is admin-editable, so
   * this belongs to the METHOD rather than to a single global setting: a shop
   * with two pickup points gives each its own.
   *
   * It is rendered as an ordinary external link and never embedded: an iframe
   * would put a third party's script inside the checkout, which the CSP
   * refuses and which nothing here needs.
   */
  map_url?: string;
}
export interface CheckoutPaymentMethod {
  id: string;
  titleAr: string;
  titleEn: string;
  /** Sorani, optional — see `DeliveryMethod.titleCkb`. */
  titleCkb?: string;
  icon: string;
}
/**
 * «خدمه اقساطي على تطبيق جني ( مصرف الرافدين )» — the instalments service the
 * customer takes out in the Gini app, financed entirely outside Levonis.
 *
 * THE TEXT IS HAND-WRITTEN IN THREE LANGUAGES and is the actual condition the
 * customer has to meet — «الشروط يكون موظفا على مصرف الرافدين». It lives in a
 * setting rather than in the bundle because it is a bank's rule: the day
 * Rafidain widens it past its own staff, the owner edits a form instead of
 * waiting for a deploy. Nothing here is machine-translated, and an owner who
 * clears one language is shown the next one they DID write (`pickText`),
 * never a placeholder.
 */
export interface GiniPolicy {
  enabled: boolean;
  /** Who Gini will finance, as the bank states it — shown in the popup. */
  conditions: { ar: string; en: string; ckb: string };
  /**
   * «يبقى الطلب معلقا حتى ٢٤ ساعه ويلغي في حال عدم الاستجابة» — how long an
   * order waits for the Gini receipt scan before the sweep releases its stock
   * and cancels it. Hours, not minutes: this is a bank's queue, not a
   * checkout timeout.
   */
  hold_hours: number;
  /**
   * Where «تريدها اقساط ؟» sends a customer whose product carries no
   * `gini_url` of its own — the app's own landing page. Empty means the note
   * is shown without a link rather than pointing at a page that cannot show
   * the product.
   */
  app_url: string;
}
export interface BnplPolicy {
  enabled: boolean;
  due_days: number;
  min_order_iqd: number;
  max_order_iqd: number | null;
  require_verified_identity: boolean;
  require_approved_address: boolean;
}
export interface ProPriorityDeliveryConfig {
  enabled: boolean;
  max_hours: 12;
  delivery_method_ids: string[];
  shipping_types: string[];
  /** Empty means every address already served by the selected method. */
  governorates: string[];
}
export interface CartShippingMethod {
  id: string;
  titleAr: string;
  titleEn: string;
  /** Sorani, optional — see `DeliveryMethod.titleCkb`. */
  titleCkb?: string;
  descAr: string;
  descEn: string;
  descCkb?: string;
}
export interface ManualPaymentMethod {
  id: string;
  name: string;
  details: string;
}
/**
 * A WITHDRAWAL PAYOUT CHANNEL — «كي كارد، الرافدين، زين كاش، استلام كاش».
 *
 * SEPARATE FROM `paymentMethods`, deliberately. Those are the SHOP's accounts a
 * customer transfers INTO, each with the shop's own account number and a copy
 * button; the withdrawal step used to borrow them, so the only way for the
 * owner to offer Ki Card as a payout was to publish it as a deposit account
 * too, and cash pickup could not exist at all — a deposit method is an account
 * number by definition. A payout channel is where the CUSTOMER receives money,
 * so it carries no shop account, only a name and one question:
 *
 * `requires_account` — does paying through it need the customer's own account
 * or card number? «استلام كاش» does not: the customer collects the cash, and
 * the request is filed without one (worker/routes/wallet.ts). Every other seed
 * does, and the route refuses those without an account of at least 3
 * characters, exactly as it always has.
 *
 * The NAME is the owner's own text, in the owner's language, like every
 * `paymentMethods` name — not trilingual, never machine translated. It is
 * snapshotted onto each request as `destination_label` at filing (migration
 * 0112), so renaming a channel cannot rewrite what an outstanding request says.
 */
export interface PayoutMethod {
  id: string;
  name: string;
  requires_account: boolean;
}

/** The four channels the owner named, in the owner's words and order. */
export const DEFAULT_PAYOUT_METHODS: PayoutMethod[] = [
  { id: 'ki_card', name: 'كي كارد', requires_account: true },
  { id: 'rafidain', name: 'مصرف الرافدين', requires_account: true },
  { id: 'zaincash', name: 'زين كاش', requires_account: true },
  { id: 'cash_pickup', name: 'استلام كاش', requires_account: false },
];

/**
 * THE ONE READER OF A STORED `payoutMethods` VALUE — the admin PUT validates
 * through it on the way in and `getSetting` normalises through it on the way
 * out, so what is stored is what the withdrawal step and the route see.
 *
 * An entry needs a non-empty id (≤ 40, the width `destination_kind` is cut to)
 * and a non-empty name (≤ 60); a duplicate id keeps its first occurrence;
 * `requires_account` is TRUE unless it is literally `false`, because the safe
 * mistake is to ask a customer for an account number the channel did not need,
 * never to file a transfer with no destination for one that did.
 *
 * AN EMPTY RESULT READS AS THE DEFAULTS. A withdrawal screen with no channel
 * cannot file anything at all, and the four seeds are the owner's own named
 * channels — so a stored `[]` (or garbage) is not honoured as "no way to be
 * paid". The admin PUT refuses to store an empty list in the first place.
 */
export function normalizePayoutMethods(value: unknown): PayoutMethod[] {
  if (!Array.isArray(value)) return DEFAULT_PAYOUT_METHODS.map((m) => ({ ...m }));
  const out: PayoutMethod[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, 20)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim().slice(0, 40) : '';
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, requires_account: r.requires_account !== false });
  }
  return out.length > 0 ? out : DEFAULT_PAYOUT_METHODS.map((m) => ({ ...m }));
}

/** Trade-in v2 policy (spec §4.4): every field an integer in its range, or the default. */
export interface TradeInPolicy {
  offer_valid_days: number;
  credit_valid_days: number;
  reissue_valid_days: number;
  pickup_fee_iqd: number;
  hours_tolerance_pct: number;
  hours_tolerance_abs: number;
  require_serial_match: boolean;
}

export const TRADE_IN_POLICY_DEFAULTS: Readonly<TradeInPolicy> = {
  offer_valid_days: 7,
  credit_valid_days: 7,
  reissue_valid_days: 30,
  pickup_fee_iqd: 5_000,
  hours_tolerance_pct: 10,
  hours_tolerance_abs: 50,
  require_serial_match: true,
};

/** The ranges an owner's edit must stay inside (PUT /api/admin/trade-in/policy). */
export const TRADE_IN_POLICY_RANGES: Readonly<Record<Exclude<keyof TradeInPolicy, 'require_serial_match' | 'reissue_valid_days'>, readonly [number, number]>> = {
  offer_valid_days: [1, 60],
  credit_valid_days: [1, 60],
  pickup_fee_iqd: [0, 1_000_000],
  hours_tolerance_pct: [0, 100],
  hours_tolerance_abs: [0, 10_000],
};

/** Any stored shape → a whole policy: each field in range, else the default. */
export function normalizeTradeInPolicy(value: unknown): TradeInPolicy {
  const o = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out: TradeInPolicy = { ...TRADE_IN_POLICY_DEFAULTS };
  for (const [k, [lo, hi]] of Object.entries(TRADE_IN_POLICY_RANGES) as Array<[keyof typeof TRADE_IN_POLICY_RANGES, readonly [number, number]]>) {
    const v = o[k];
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= lo && v <= hi) out[k] = v;
  }
  if (typeof o.require_serial_match === 'boolean') out.require_serial_match = o.require_serial_match;
  // 30 is written literally by 0192's re-issue trigger: a different number here would lie.
  out.reissue_valid_days = TRADE_IN_POLICY_DEFAULTS.reissue_valid_days;
  return out;
}

export const SETTING_DEFAULTS = {
  /**
   * The warranty receipt's printed wording and the shop's own details.
   * Editable from the admin so the terms can change without a deploy; every
   * issued receipt keeps the copy it was printed with (migration 0042).
   */
  warrantyConfig: DEFAULT_WARRANTY_CONFIG as WarrantyConfig,
  /**
   * 1 USD = 1,400 IQD — A CONFIRMED FIGURE, NOT A PLACEHOLDER.
   *
   * The owner answered the standing question on 2026-09-23 («نعم في سعر الصرف
   * أكمل وأطبق القرار») and docs/DECISIONS.md row 6 is now ✅: the rate stands
   * at 1,400 and the rounding policy stands exactly as written. This comment
   * exists because the number did not change — without it, the next reader
   * finds a bare literal on a money path and has no way to tell a decision
   * from a guess, which is how the same question gets asked a fourth time.
   *
   * THE ROUNDING, AS IT STANDS NOW — the dinar is the source, the dollar is
   * derived from it and FLOORED («وعند الدولار يقرب الى عدد صحيح اقل»).
   * `iqdToUsdCents` (src/lib/api.ts) floors a typed amount into cents, so
   * 50,000 د.ع is 3,571 cents = $35.71; the typed dinars are recorded beside
   * the cents (migrations 0105/0106/0108) and every balance is read back as
   * dinars by `walletIqdAvailable`, never by converting the cents alone. Every
   * dinar-priced WALLET SPEND — checkout, store cart, membership, BNPL
   * repayment, and the community-offer escrow hold — costs
   * `walletSpendCents(iqd)`: floored, and capped at the cents on hand, so a
   * wallet showing 50,000 can pay 50,000. The ceil that used to stand here
   * (`iqdToUsdCents` in worker/lib/escrowOps.ts, «a hold never
   * under-reserves») is gone from every money path: it asked for 3,572 cents
   * to pay a 50,000 د.ع offer out of the 3,571 that same 50,000 put in.
   * `usdCentsToIqd` still floors, and is now only the fallback for a row that
   * recorded no dinars. `corroboratedDeclaredIqd` (worker/lib/walletOps.ts)
   * accepts both `floor` and `floor + 1` so a client that has not reloaded
   * since the rate moved is not refused.
   *
   * IT IS STILL A SETTING, and confirming it did not freeze it. The admin
   * writes it through `PATCH` with `int(value, …, { min: 1, max: 1_000_000 })`
   * (worker/routes/admin.ts), and every operation stores an
   * `exchange_rate_snapshot` of the rate it actually used, so moving the rate
   * tomorrow cannot rewrite what somebody was charged today.
   */
  exchangeRate: 1400, // IQD per 1 USD — confirmed, DECISIONS.md row 6
  /**
   * THE COURIER'S CASH-HANDLING CHARGE, «قابله للتغير من قبل الادارة».
   *
   * 3,000 IQD for every complete 500,000 IQD collected at the door. It was two
   * constants compiled into packages/shipping until the owner halved the rate
   * and asked for it to be theirs; it is a setting so the next change is a
   * form field rather than a deploy.
   *
   * CHANGING IT IS NOT RETROACTIVE. `orders.cod_tax_iqd` is written at
   * placement and every read of a past order takes that stored figure, so
   * lowering the rate today cannot rewrite what somebody was charged last
   * month. Both halves are PUBLIC because the checkout has to print the rate
   * in a sentence before any quote exists — and a sentence quoting a
   * different number from the charge is the defect this replaces.
   */
  codTaxPerBlockIqd: 3_000,
  codTaxBlockIqd: 500_000,
  currency: 'IQD' as 'IQD' | 'USD',
  adVideoUrl: '',
  paymentMethods: [] as ManualPaymentMethod[],
  // Where a WITHDRAWAL is paid — see `PayoutMethod` above for why this is not
  // `paymentMethods`. Seeded with the four channels the owner named.
  payoutMethods: DEFAULT_PAYOUT_METHODS as PayoutMethod[],
  // The standard card names no duration (DECISIONS row 324): the courier note
  // right under it says when the parcel leaves and when it should reach the
  // customer's governorate, and «2-3 أيام عمل» beside it would contradict it.
  // A stored row keeps whatever the owner saved (EARLIER_SHIPPED below).
  checkoutDeliveryMethods: [
    { id: 'standard', titleAr: 'توصيل عادي', titleEn: 'Standard Delivery', titleCkb: 'گەیاندنی ئاسایی', descAr: 'عبر شركة التوصيل — الموعد حسب محافظتك', descEn: 'By courier — timing depends on your governorate', descCkb: 'لە ڕێگەی کۆمپانیای گەیاندنەوە — کاتەکەی بەپێی پارێزگاکەتە', price_iqd: 5000, icon: 'Truck', home_delivery: true },
    /**
     * «توصيل VIP» (owner, 2026-12-05; DECISIONS row 386) — replaces the paused Personal delivery, PERMANENTLY
     * and on every order (with a printer or without). An EXTRA on top of the normal delivery fee: the order is
     * priced as standard delivery (per governorate, a printer's own Economy fee, every waiver standard earns)
     * and `price_iqd` — the owner's one setting, 8,000 by default, edited where every method's price is (Admin →
     * store settings → delivery methods) — is added. Nothing waives the extra (packages/shipping `quoteShipping`,
     * the `vip` branch). Same speed as standard; it buys full outer-package protection and extra care, so the
     * «توصيل محمي» add-on is withdrawn while it is offered.
     */
    {
      id: 'vip',
      titleAr: 'توصيل VIP',
      titleEn: 'VIP Delivery',
      titleCkb: 'گەیاندنی VIP',
      descAr: 'إضافة فوق سعر التوصيل العادي: حماية كاملة للطرد الخارجي وعناية إضافية',
      descEn: 'Added on top of the normal delivery fee: full outer-package protection and extra care',
      descCkb: 'زیادە لەسەر نرخی گەیاندنی ئاسایی: پاراستنی تەواوی پاکێجی دەرەوە و ئاگاداری زیاتر',
      price_iqd: 8000,
      icon: 'Sparkles',
      home_delivery: true,
    },
    { id: 'pickup', titleAr: 'استلام من المخزن', titleEn: 'Store Pickup', titleCkb: 'وەرگرتن لە کۆگا', descAr: 'جاهز خلال ساعتين', descEn: 'Ready in 2 hours', descCkb: 'لە ماوەی دوو کاتژمێردا ئامادەیە', price_iqd: 0, icon: 'Store', home_delivery: false },
  ] as DeliveryMethod[],
  checkoutPaymentMethods: [
    { id: 'wallet', titleAr: 'محفظة ليفو', titleEn: 'Levo Wallet', titleCkb: 'جزدانی Levo', icon: 'Wallet' },
    { id: 'cash', titleAr: 'الدفع عند الاستلام', titleEn: 'Cash on Delivery', titleCkb: 'پارەدان لە کاتی گەیاندن', icon: 'Banknote' },
    { id: 'bnpl', titleAr: 'اشترِ الآن وادفع لاحقًا', titleEn: 'Buy Now, Pay Later', titleCkb: 'ئێستا بکڕە و دواتر بدە', icon: 'CalendarClock' },
    // «خيار ناعم وبسيط ليس ضخما» — it sits under cash on delivery, and it is
    // a row here for one reason only: checkout intersects this setting with
    // the server's allowed list, so an id missing from it is invisible with no
    // error at all. `normalizedSetting` rescues it on a configured shop.
    { id: 'gini', titleAr: 'أقساط عبر تطبيق جني', titleEn: 'Instalments via Gini', titleCkb: 'قیست لە ڕێگەی ئەپی جینی', icon: 'Landmark' },
    { id: 'full_advance', titleAr: 'الدفع مقدما بالكامل', titleEn: 'Full Payment in Advance', titleCkb: 'پارەدانی تەواو بە پێشوەخت', icon: 'CreditCard' },
    { id: 'half_advance', titleAr: 'دفع نصف المبلغ مقدما', titleEn: '50% Payment in Advance', titleCkb: 'پارەدانی نیوەی بڕەکە بە پێشوەخت', icon: 'CreditCard' },
  ] as CheckoutPaymentMethod[],
  // PRO-only financing. Access also requires an individually approved account,
  // verified identity and the approved default address; no fee is invented.
  // OFF until its books exist (INV-15, DECISIONS row 395; row 10 is still open):
  // the admin PUT refuses `enabled: true` with BNPL_BOOKS_MISSING while
  // BNPL_BOOKS_READY (worker/lib/bnpl.ts) is false, and migration 0264 turned
  // the stored setting (seeded on by 0066) off.
  bnplPolicy: {
    enabled: false,
    due_days: 30,
    min_order_iqd: 10000,
    max_order_iqd: null,
    require_verified_identity: true,
    require_approved_address: true,
  } as BnplPolicy,
  /**
   * Gini instalments (Qi Card / Rafidain Bank). SHIPS ENABLED because the
   * owner asked for the service itself, not for a switch to find later — and
   * enabling it adds one soft row to checkout and one note on the product
   * page, neither of which can move a dinar on an order that does not choose
   * it.
   *
   * THE HOLD IS THE OWNER'S NUMBER, WRITTEN DOWN. Twenty-four hours is the
   * wait a Gini order gets before `giniSweep.ts` releases its stock; changing
   * it here changes the sweep, and never an order already placed, whose
   * `gini_hold_until` was frozen at checkout.
   */
  giniPolicy: {
    enabled: true,
    conditions: {
      ar: 'خدمة التقسيط عبر تطبيق جني متاحة لموظفي مصرف الرافدين. يتم شراء المنتج وتقسيطه داخل تطبيق جني، ويُدفع سعر التوصيل فقط عند الاستلام.',
      en: 'Gini instalments are available to Rafidain Bank employees. The product is bought and financed inside the Gini app; only the delivery fee is paid on receipt.',
      ckb: 'خزمەتگوزاری قیستی ئەپی جینی بۆ فەرمانبەرانی بانکی ڕافیدەین بەردەستە. بەرهەمەکە لە ناو ئەپی جینی دەکڕدرێت و قیست دەکرێت، تەنها کرێی گەیاندن لە کاتی وەرگرتن دەدرێت.',
    },
    hold_hours: 24,
    app_url: '',
  } as GiniPolicy,
  // The existing same-day personal-delivery method is the initially supported
  // 12-hour service area. Admin configuration can add methods/regions later.
  proPriorityDelivery: {
    enabled: true,
    max_hours: 12,
    delivery_method_ids: ['personal'],
    shipping_types: ['direct'],
    governorates: [],
  } as ProPriorityDeliveryConfig,
  /**
   * «يستطيع اختيار وتغيير يوم التوصيل في أي وقت يريد ولكن بحد أقصى أسبوع» —
   * the customer names their delivery day, up to a week out.
   *
   * SHIPS ENABLED, at 7 days, AGAINST the house rule that a new policy ships
   * off (orderExpiryConfig, printerGiftConfig, preorderGiftConfig all do). The
   * owner asked for this one directly and named the number — «الأسبوع أقصد به
   * مدة سبعة أيام من تاريخ الطلب» — so it is a decision, not an oversight, and
   * it is written down in both places rather than left to be discovered.
   *
   * Deployed behaviour still does not change: migration 0094 backfills
   * nothing, so every existing order stays `delivery_day_schedulable = 0` with
   * a NULL day and the policy first applies to the next new checkout.
   *
   * The shape and the 1..30 clamp live in worker/lib/deliveryDay.ts, and
   * `normalizedSetting` reads through the same `resolveDeliveryDayPolicy` the
   * admin route validates with — so what is stored is what runs.
   */
  deliveryDayPolicy: DEFAULT_DELIVERY_DAY_POLICY as DeliveryDayPolicy,
  /**
   * «تُسلَّم كل الطلبات لمندوب شركة التوصيل الساعة ٧ مساءً» (owner,
   * 2026-11-11; DECISIONS row 324): the daily courier handover hour, the
   * governorates moved off the owner's time-group table, the closed weekdays
   * (none) and the off switch — what the checkout note under a courier method
   * says. It changes no price, no order and no offered day (the picker stays
   * exactly as it is: the owner's «only add the note»). Shape, clamp and words
   * in worker/lib/deliveryEta.ts; read through `resolveDeliveryHandover`,
   * written through the strict `validateDeliveryHandover` in
   * `PUT /api/admin/settings/deliveryHandover` from «إدارة التوصيل».
   */
  deliveryHandover: DEFAULT_DELIVERY_HANDOVER as DeliveryHandoverPolicy,
  /**
   * «توصيل عادي مجاني — للدفع الكامل من محفظة Levo» (owner brief 2026-10-06
   * §2): which orders paid in full from the Levo wallet get their delivery
   * tariff waived — on/off, the 100%-wallet condition, the covered methods
   * (standard only by default) and one minimum per catalog section (printers
   * from 500,000 IQD, FDM filament from the first dinar). Read through
   * `normalizeWalletFreeDelivery`, written through the strict validator in
   * `PUT /api/admin/settings/walletFreeDelivery`; the rule itself is
   * worker/lib/walletFreeDelivery.ts.
   */
  walletFreeDelivery: WALLET_FREE_DELIVERY_DEFAULT as WalletFreeDeliveryConfig,
  /**
   * «حد الفلامنت الشهري» (owner 2026-11-19; migration 0245): pieces of ONE
   * filament product per rolling `window_days`, per plan (null = unlimited) —
   * pooled by account and delivery phone. Read through
   * `normalizeFilamentLimits`, written through `validateFilamentLimits` in
   * `PUT /api/admin/settings/filamentMonthlyLimits`; the rule is
   * worker/lib/filamentLimits.ts.
   */
  filamentMonthlyLimits: FILAMENT_LIMITS_DEFAULT as FilamentLimitsConfig,
  /**
   * «مهرجان الشتاء» (owner 2026-12-05; DECISIONS row 386): the master switch,
   * the window and the six perks. Read through `normalizeWinterEvent`
   * (anything unreadable = no event) and judged by `activeEventFrom`
   * (packages/pricing/src/winterEvent.ts); written ONLY through
   * PUT /api/memberships/admin/winter-event, the owner's, which also freezes
   * and thaws the memberships — the generic settings door refuses it.
   */
  winterEvent: WINTER_EVENT_DEFAULT as WinterEventConfig,
  /**
   * «إدارة التوصيل» (owner, 2026-10-18): the store's standard-delivery
   * policy — default price, governorate exceptions and the rule groups by
   * section / product. Read through `normalizeDeliveryPolicy`, written through
   * the strict validator in `PUT /api/admin/settings/deliveryPolicy`. Missing
   * row → the fallback, which is the pre-policy tariff. Not public.
   */
  deliveryPolicy: DELIVERY_POLICY_FALLBACK as DeliveryPolicy,
  /**
   * §19 THE SERIAL PREPARATION GATE — «تبقى أرقام تسلسلية غير مرتبطة لهذا
   * الطلب» (serial-scan brief 2026-10-07, worker/lib/serialAssignments.ts).
   * When on, an order created at or after `since` cannot move into
   * out_for_delivery / delivered, nor get a courier shipment, while a unit that
   * requires a serial has none linked. SHIPS OFF (owner default): the owner
   * switches it on, and switching it on stamps `since` = now when none is
   * given, so orders already in flight are never blocked. Owner-only to write
   * (PUT /api/admin/settings/serialPrepGate).
   */
  serialPrepGate: { enabled: false, since: null } as SerialPrepGate,
  /**
   * «إخفاء المنتجات الناقصة عن الزبائن» (owner brief 2026-10-10, migration
   * 0184). When on, every customer surface leaves out an ordinary product that
   * misses a field of the central list (worker/lib/productCompleteness.ts) —
   * the listing, search, home, sections, the product page, the public API, the
   * sitemap, the cart and checkout — exactly as if it were hidden, until it is
   * completed. SHIPS OFF: the owner reads how many products it hides before
   * turning it on. NOT PUBLIC, and NOT writable through the generic settings
   * PUT: the owner's own route (PUT /api/admin/products-v2/completeness/hide)
   * is the only writer, because it flips every product's `held` in the same
   * batch and audits the count.
   */
  catalogHideIncomplete: { enabled: false, since: null, by: null } as CatalogHideIncomplete,
  cartShippingMethods: [
    { id: 'direct', titleAr: 'شحن مباشر', titleEn: 'Direct Shipping', titleCkb: 'گەیاندنی ڕاستەوخۆ', descAr: 'يصل خلال 3-5 أيام عمل', descEn: 'Arrives in 3-5 business days', descCkb: 'لە ماوەی 3-5 ڕۆژی کاردا دەگات' },
    { id: 'preorder_air', titleAr: 'طلب مسبق (شحن جوي)', titleEn: 'Pre-order (Air Freight)', titleCkb: 'پێش-داواکاری (گواستنەوەی ئاسمانی)', descAr: 'يصل خلال 10-14 يوم عمل', descEn: 'Arrives in 10-14 business days', descCkb: 'لە ماوەی 10-14 ڕۆژی کاردا دەگات' },
    { id: 'preorder_sea', titleAr: 'طلب مسبق (شحن بحري)', titleEn: 'Pre-order (Sea Freight)', titleCkb: 'پێش-داواکاری (گواستنەوەی دەریایی)', descAr: 'يصل خلال 30-45 يوم عمل', descEn: 'Arrives in 30-45 business days', descCkb: 'لە ماوەی 30-45 ڕۆژی کاردا دەگات' },
    { id: 'preorder_land', titleAr: 'طلب مسبق (شحن بري)', titleEn: 'Pre-order (Land Freight)', titleCkb: 'پێش-داواکاری (گواستنەوەی وشکانی)', descAr: 'يصل خلال 20-30 يوم عمل', descEn: 'Arrives in 20-30 business days', descCkb: 'لە ماوەی 20-30 ڕۆژی کاردا دەگات' },
  ] as CartShippingMethod[],
  homeSections: [] as Array<{ id: string; titleEn: string; titleAr: string; isVisible: boolean }>,
  homeBanners: {} as Record<string, Array<{ id: string; image: string; link: string }>>,
  homeSectionItems: {} as Record<string, Array<{ id: string; title: string; subtitle: string; image: string; link: string }>>,
  homeAds: [] as Array<{ id: string; text: string; animation: string }>,
  /**
   * Main-page artwork the owner replaces from the admin: slot id → the object
   * name inside `UiUx/MainPage/`. Empty means every slot uses the seeded
   * default, which is why the brand strip works before anyone touches this.
   * Written only by POST/DELETE /api/admin/site-media/:slot — see
   * worker/lib/siteMedia.ts for why an upload mints a new object name instead
   * of overwriting one.
   */
  mainPageMedia: {} as Record<string, string>,
  /**
   * Which section sits in which square of the home bento, and the owner's
   * title for it — worker/lib/homeBento.ts. Empty means every square keeps the
   * automatic matching. Validated on write by PUT /api/admin/settings/homeBento.
   */
  homeBento: {} as HomeBento,
  // PRO pricing fallback when no explicit PRO price exists on a product/option/color.
  // 'explicit_only' = no fabricated discount (default until the owner approves a rule).
  proPricingPolicy: { mode: 'explicit_only', percent: null } as { mode: 'explicit_only' | 'global_percent'; percent: number | null },
  /**
   * §13 profit guard. The smallest gross margin (percent of the SELLING price)
   * the admin wants to be warned below. null = no floor configured, so only
   * "price below cost" warns — a number invented here would fire on healthy
   * products and train the owner to click through the warning.
   *
   * It WARNS, it does not veto: the quick-edit and bulk endpoints refuse the
   * write only until an explicit confirm flag arrives, so a deliberate
   * clearance price is still one confirmation away.
   */
  minMarginPercent: null as number | null,
  // Admin defaults for preorder transport commissions (IQD), inherited by
  // products whose offer has commission_iqd = null. Unset (null) = unconfigured.
  preorderTransportDefaults: [
    { method: 'air', commission_iqd: null },
    { method: 'sea', commission_iqd: null },
    { method: 'land', commission_iqd: null },
  ] as Array<{ method: string; commission_iqd: number | null }>,
  // LEVO Community commission and lifecycle timings (§30, §34, §75).
  // Percentages are held in HUNDREDTHS of a percent so the split stays
  // integer arithmetic all the way to the ledger — 500 = 5.00%. The seeded
  // values are conservative starting points, not a business decision; the
  // owner sets the real rates in the community admin, and whatever they are
  // at the moment of sale is snapshot onto that order forever.
  communityFeeRequestPercentX100: 500,
  communityFeeStorePercentX100: 500,
  communityFeeMinIqd: 0,
  // Days a customer has to confirm or dispute before work auto-completes.
  // 0 disables automatic release entirely — the safe default for a policy
  // that has not been decided yet, because it means money only ever moves
  // when a human says so.
  communityAutoCompleteDays: 7,
  communityRequestExpiryDays: 30,
  // The platform's maximum merchant delivery fee, in IQD (owner decision
  // 2026-09-25, review W2-5 finding 2): commission is on the goods, so an
  // uncapped delivery fee was a way around it. Bounds every fee a store saves
  // and every fee a checkout charges (a stored fee above it is charged at it).
  // Mirrors DEFAULT_MERCHANT_DELIVERY_FEE_MAX_IQD in packages/shipping.
  merchantDeliveryFeeMaxIqd: 25_000,
  // Owner-configured launch event for memberships (mandate §8.1). LIVE by
  // default — the site is running, and a default of `false` sold every card as
  // a reservation that granted nothing (see DEFAULT_LAUNCH in entitlements.ts,
  // which is what the membership code actually reads; migration 0109 writes
  // the stored row).
  launchConfig: { launch_at: null, activated: true, activated_at: null } as {
    launch_at: string | null; activated: boolean; activated_at: string | null;
  },
  // PLUS gift on printer purchase: owner decisions pending (duration/milestone).
  printerGiftConfig: { enabled: false, plan_id: 'plus_1mo', milestone: 'delivered' } as {
    enabled: boolean; plan_id: string; milestone: 'paid' | 'delivered';
  },
  /**
   * «PRO + طلب مسبق مدفوع مقدمًا = فلمنت هدية» — a spool ships with a
   * pre-order that an active PRO paid in full at checkout.
   *
   * DISABLED WITH NOTHING CHOSEN, deliberately. The rule names a benefit but
   * not which filament it means, and a default here would be the store giving
   * away stock nobody approved. While `enabled` is false or `product_id` is
   * empty, no order records a gift and nothing is promised to a customer.
   * `label_ar` is what the customer is told when the product itself is not
   * the whole answer ("بكرة PLA بلون من اختيارك").
   */
  preorderGiftConfig: { enabled: false, product_id: '', label_ar: '', qty: 1 } as {
    enabled: boolean; product_id: string; label_ar: string; qty: number;
  },
  // Last-mile shipping policy (final-phase brief §6.3). Confirmed values are
  // filled; unresolved parts stay null and produce honest needs_config
  // states instead of invented fees.
  shippingPolicy: {
    ordinary_iqd: 5000,
    printer_small_iqd: null,      // 25,000 or 50,000 mapping pending owner (decision log)
    printer_large_iqd: null,
    pro_threshold_iqd: 75000,     // STRICTLY greater-than qualifies (75,000 does NOT)
    threshold_basis: 'merchandise_after_coupon', // pending owner confirmation
    pro_waiver_covers: 'all',     // 'all' | 'ordinary_only' — pending owner confirmation
    // LEVO PREMIUM: «التوصيل العادي مجاني للمبلغ فوق 75 ألف» (owner,
    // 2026-09-27; migration 0145 writes the stored row and the PREMIUM rule to
    // the same figure). STRICTLY greater-than qualifies (75,000 does NOT).
    prime_threshold_iqd: 75000,
    // §5 gives PRIME no PRO benefit beyond this waiver, so it covers the
    // ordinary delivery fee only — printer and carton surcharges stay payable.
    prime_waiver_covers: 'ordinary_only',
    carton_threshold_spools: null, // >10 spools MAY incur a carton fee — amount pending
    carton_fee_iqd: null,
    printer_advance_required: true,
    // Protected (boxed/insured) delivery as an opt-in add-on ON TOP of the
    // ordinary tariff. null = the owner has not priced it, so the option is
    // not offered at checkout at all — an unpriced benefit is not a benefit,
    // and inventing a number here would charge a fee nobody set.
    protected_iqd: null,
  } as {
    ordinary_iqd: number;
    printer_small_iqd: number | null;
    printer_large_iqd: number | null;
    pro_threshold_iqd: number;
    threshold_basis: 'merchandise_after_coupon' | 'merchandise_before_coupon';
    pro_waiver_covers: 'all' | 'ordinary_only';
    prime_threshold_iqd: number;
    prime_waiver_covers: 'all' | 'ordinary_only';
    carton_threshold_spools: number | null;
    carton_fee_iqd: number | null;
    printer_advance_required: boolean;
    protected_iqd: number | null;
  },
  /**
   * THE PRINTER HOME-DELIVERY NOTE — «for printers, show a note stating that
   * 50,000 IQD must be paid when requesting home delivery — only as a note».
   *
   * An amount shown beside a printer on the product page, in the cart, at
   * checkout and on the order; it is never added to any total by any code
   * path, and it is not the printer delivery FEE mapping (shippingPolicy
   * printer_small/large_iqd, decision row 16), which stays unconfigured. The
   * owner named the number, so 50,000 is a real default, editable here.
   */
  printerHomeDeliveryNoteIqd: 50000,
  // Points for approved NON-printer product reviews (final-phase §5). The
  // value is an owner decision (decision row 20) — disabled and unpriced
  // until configured; reviews.ts reads it and shows an honest pending state.
  reviewPointsConfig: { enabled: false, points: null } as {
    enabled: boolean; points: number | null;
  },
  // How long an order waits in each AUTOMATIC tracking stage, in minutes.
  // The owner asked for every automatic transition to be editable "وخاصة
  // Air / Sea / Land", so the three freight waits are separate keys rather
  // than one shared number. The defaults live in worker/lib/orderStages.ts
  // (DEFAULT_STAGE_DURATIONS) and this stays {} until an owner overrides
  // something — an empty object means "use the defaults", not "wait zero".
  orderStageDurations: {} as Record<string, number>,
  // WHEN AN ABANDONED CHECKOUT LETS GO OF ITS STOCK (owner decision 5).
  // Ships OFF and at zero: until an owner turns it on, nothing is expired and
  // the behaviour is identical to before the feature existed. The shape and
  // the clamps live in worker/lib/orderExpiry.ts, and the admin route
  // validates through the same function the sweep reads with. Internal ops
  // policy — deliberately NOT in PUBLIC_SETTING_KEYS.
  orderExpiryConfig: { enabled: false, ttl_minutes: 0, batch_limit: 100 } as {
    enabled: boolean; ttl_minutes: number; batch_limit: number;
  },
  /**
   * TRADE-IN V2 POLICY (Services S-P2, DECISIONS row 238; spec §4.4): how long an
   * offer waits for the device, how long a fixed credit lasts, the collection
   * fee, the hours tolerance at intake and the serial rule. The owner's —
   * written only through PUT /api/admin/trade-in/policy (the generic settings
   * door refuses it) and deliberately NOT in PUBLIC_SETTING_KEYS. The
   * re-issue validity is 30 days, literal in migration 0192's trigger.
   */
  tradeInPolicy: { ...TRADE_IN_POLICY_DEFAULTS } as TradeInPolicy,
  // «خصص طابعتك» (DECISIONS row 339): { draft, published, … }. Written ONLY by
  // /api/admin/printer-services (worker/lib/printerServices.ts); published = null
  // until the owner publishes, which keeps every printer on the legacy flow.
  printerServices: { draft: null, published: null, published_at: null, published_by: null } as unknown,
  /**
   * The local courier's wire format — endpoint paths and the map from our
   * field names to theirs. NOT credentials: those are Worker secrets
   * (ALWASEET_*) and never a settings row, because a settings row is
   * readable by every admin screen and the owner's rule is that no token or
   * login ever reaches the frontend.
   *
   * Empty until someone reads the Merchant API documentation — see the long
   * note at the top of worker/lib/delivery/alwaseet.ts. Until then the
   * integration reports itself as unconfigured rather than sending guesses.
   */
  deliveryConfig: {} as Record<string, unknown>,
  /**
   * The print-service rates the price calculator adds on top of material.
   *
   * NOT SEEDED WITH GUESSES. Material cost the calculator can work out
   * honestly — it divides a real spool's real price by its real net weight —
   * but what LEVONIS charges for machine time, setup and margin is the
   * owner's business decision, and inventing a number would produce a quote
   * a customer might act on. Null means "not configured", and the calculator
   * says so instead of filling the gap.
   */
  printServicePricing: {
    machine_iqd_per_hour: null,
    setup_fee_iqd: null,
    margin_percent: null,
  } as { machine_iqd_per_hour: number | null; setup_fee_iqd: number | null; margin_percent: number | null },

  /**
   * THE PRINT-REQUEST COST MODEL. Every rate, factor and threshold the estimate
   * is built from — labour, machine hours, energy, waste, supports, purge,
   * failure risk, complexity, the margin floor and the minimum job.
   *
   * NOT PUBLIC — and neither, since DECISIONS row 220, is `printServicePricing`
   * above: a competitor should not be able to download the owner's cost
   * structure by opening the site.
   */
  printPricingConfig: DEFAULT_PRICING as PrintPricingConfig,

  /**
   * The material catalogue: reference price, density, waste factor, support
   * factor and minimum economic cost per filament and resin, exactly as the
   * owner listed them. Also NOT public — a merchant's buying price is not
   * customer-facing. The wizard receives a stripped projection (names and ids
   * only) from the print API instead.
   */
  printMaterials: DEFAULT_MATERIALS as PrintMaterial[],
  /**
   * «إكسسوارات ميكر وورد» — the magnets, motors, LEDs and keyrings a printed
   * model calls for. A catalogue and not a material: priced per piece, and the
   * count comes from the model's instructions rather than from its geometry.
   * worker/lib/printAccessories.ts says why that distinction is load-bearing.
   */
  printAccessories: DEFAULT_ACCESSORIES as PrintAccessory[],

  /** What each matching signal is worth. Tuning these re-ranks who hears about
   *  a request; it can never make an incompatible merchant eligible. */
  printMatchWeights: DEFAULT_MATCH_WEIGHTS as MatchWeights,

  /** How many merchants one published request may notify. A cap, not a filter:
   *  everyone eligible can still find it on the public board. */
  printMatchNotifyLimit: 25,

  /**
   * External model providers. `api_url` is EMPTY by default on purpose: Levonis
   * knows what a MakerWorld permalink looks like, and the owner decides whether
   * and where to ask MakerWorld about it. Nothing is scraped, ever.
   */
  printLinkProviders: DEFAULT_LINK_PROVIDERS as LinkProviderConfig[],

  /**
   * LEVO PRINTER FARM — every number the game runs on (docs/PRINTER_FARM.md
   * §5): prices, rates, probabilities, rewards, deadlines, thresholds, limits.
   * One versioned document; defaults live in worker/lib/farm/config.ts (a leaf
   * module) and are normalised on every read.
   *
   * NOT PUBLIC: `limits` and `rewards` are anti-abuse and Points budgets, and
   * the game serves players `publicFarmConfig(cfg)` from its own route.
   * NOT WRITABLE through the generic PUT /api/admin/settings/:key either — the
   * farm admin route (/api/admin/farm/config) is the only write path, because
   * it is the one that normalises, checks `farmConfigProblems`, bumps `version`
   * and audits before/after per section.
   */
  printerFarmConfig: FARM_CONFIG_DEFAULTS as FarmConfig,

  /**
   * THE UPLOAD CEILINGS (docs/COMMUNITY_ECOSYSTEM.md §9.4). Megabytes per kind
   * of file, the multipart part size and how long an open upload session
   * lives. Read by POST /api/uploads and /api/uploads/sessions on every
   * request, written by PATCH /api/admin/community/settings — no financial
   * scope, an `admin.upload_limits` audit row per change. `chunk_mb` is never
   * read below 5: R2 refuses a non-final multipart part under 5 MiB.
   */
  uploadLimits: {
    image_mb: 25,
    video_mb: 100,
    model_mb: 300,
    archive_mb: 500,
    document_mb: 25,
    chunk_mb: 8,
    session_hours: 24,
  } as UploadLimits,
  /**
   * Per-owner storage quotas in GiB, by upload PURPOSE, counted as the sum of
   * `file_objects.byte_size` over the owner's LIVE rows with that purpose. A
   * purpose absent here has no quota beyond the per-file ceiling.
   */
  uploadQuotas: { post_gb: 2, product_file_gb: 5, request_gb: 1 } as UploadQuotas,
};

export interface UploadLimits {
  image_mb: number;
  video_mb: number;
  model_mb: number;
  archive_mb: number;
  document_mb: number;
  chunk_mb: number;
  session_hours: number;
}

export interface UploadQuotas {
  post_gb: number;
  product_file_gb: number;
  request_gb: number;
}

/**
 * The printer note amount as stored, or null when nothing usable is
 * configured. The admin settings endpoint stores this key generically, so the
 * read side is where a blank, a zero or a stray string becomes "no note"
 * rather than a fabricated figure on a customer's screen.
 */
export function printerNoteIqdFrom(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Does this delivery method end at the customer's door?
 *
 * THE ONE PLACE THE INFERENCE LIVES. An explicit `home_delivery` wins; absent,
 * it falls back to the existing hardcoded test — `id !== 'pickup'` — so every
 * method configured before the flag existed keeps behaving exactly as it does
 * today. Callers use this instead of re-testing the id, which is how a method
 * the owner adds tomorrow gets to declare itself.
 *
 * MERCHANT ORDERS DO NOT PASS THROUGH HERE AT ALL. They insert into the same
 * `orders` table with `delivery_method_id = 'merchant'`, which is not a row in
 * this array, so a caller resolving a method by id gets `undefined` and must
 * decide for itself — it must not fall through to "true".
 */
export function deliversToHome(method: Pick<DeliveryMethod, 'id' | 'home_delivery'>): boolean {
  return typeof method.home_delivery === 'boolean' ? method.home_delivery : method.id !== 'pickup';
}

export type SettingKey = keyof typeof SETTING_DEFAULTS;
export const SETTING_KEYS = Object.keys(SETTING_DEFAULTS) as SettingKey[];

// Settings a signed-out storefront visitor may read.
export const PUBLIC_SETTING_KEYS: SettingKey[] = [
  'exchangeRate',
  // The checkout explains the door charge before it can quote one, so the
  // rate the sentence quotes has to be readable without an order.
  'codTaxPerBlockIqd',
  'codTaxBlockIqd',
  'currency',
  'adVideoUrl',
  'paymentMethods',
  // The withdrawal step draws the channel list before any request exists.
  // Names and one boolean — no account number of anybody's is in it.
  'payoutMethods',
  'checkoutDeliveryMethods',
  'checkoutPaymentMethods',
  'cartShippingMethods',
  'homeSections',
  'homeBanners',
  'homeSectionItems',
  'homeAds',
  // Brand marks and service icons on the first screen a signed-out visitor
  // sees. Public by nature; the bytes themselves are already anonymous.
  'mainPageMedia',
  // Which section each square of «تسوق حسب الفئة» opens — the storefront
  // draws the bento from it on the first screen.
  'homeBento',
  // NOT `printServicePricing` (owner rule 2026-10-10, DECISIONS row 220): its
  // margin, machine-hour rate and setup fee are inputs of the print price, the
  // owner's alone (COST_SETTING_KEYS in worker/routes/admin.ts), and no screen
  // ever read them off the public settings.
  // The printer note is customer-facing copy: the product page and the cart
  // read it before any quote exists.
  'printerHomeDeliveryNoteIqd',
  // «تريدها اقساط ؟» is drawn on the product page, which a signed-out visitor
  // sees, and the popup has to state the Rafidain condition there — before
  // any cart, any quote or any account exists. The three fields are the offer
  // itself, in the bank's own words; nothing internal is in them.
  'giniPolicy',
  // Checkout has to draw the day picker BEFORE an order exists, so it needs
  // `max_days` and `allow_same_day` with nothing to read them off. The three
  // values are the offer itself — the same thing the picker puts on screen —
  // not internal policy.
  'deliveryDayPolicy',
  // The checkout note «تُسلَّم الطلبات للمندوب الساعة ٧ مساءً» is drawn before
  // an order exists, signed in or not yet quoted: the hour, the time group of
  // each governorate the owner moved and the switch — the published estimate
  // itself, nothing internal.
  'deliveryHandover',
  // The offer «توصيل عادي مجاني — للدفع الكامل من محفظة Levo» as the checkout
  // explains it before a quote exists: switches, methods, section ids and
  // minimums — the published offer, nothing internal.
  'walletFreeDelivery',
  // «مهرجان الشتاء» (DECISIONS row 386): the switch, the window and the perks —
  // the storefront hides the fees, the advance and the limits it waives and
  // dims the membership page from it. The published offer, nothing internal.
  'winterEvent',
  // NOTE: proPricingPolicy, preorderTransportDefaults, launchConfig and
  // printerGiftConfig are intentionally NOT public — internal policy data.
];

/**
 * The owner's print-service rates, read as numbers (a historical numeric
 * string counts; anything else is "not set"). The calculator asks it only
 * whether the service is priced: the rates themselves, like the margin, are
 * inputs of the print price and are never published (DECISIONS row 220).
 */
export function publicPrintServiceRates(value: unknown) {
  const rates = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const tariff = (raw: unknown): number | null => {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  return {
    machine_iqd_per_hour: tariff(rates.machine_iqd_per_hour),
    setup_fee_iqd: tariff(rates.setup_fee_iqd),
  };
}

/**
 * The last fence before a public settings payload leaves: `printServicePricing`
 * is not a public key (DECISIONS row 220), and if a later list ever carries
 * it again, its rates and margin still never reach a visitor.
 */
export function projectPublicSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const { printServicePricing: _private, ...published } = settings;
  // The Winter Event card keeps who last moved it and when; a visitor gets the offer only
  // (switch, window, perks, minimum), never the admin id behind it (DECISIONS row 386).
  const winter = published.winterEvent;
  if (winter && typeof winter === 'object' && !Array.isArray(winter)) {
    const { updated_by: _by, updated_at: _at, ...offer } = winter as Record<string, unknown>;
    published.winterEvent = offer;
  }
  return published;
}

/** The serial preparation gate as stored: a switch and its cutover. */
export interface SerialPrepGate {
  enabled: boolean;
  /** ISO timestamp; orders created before it are never gated. null = every order. */
  since: string | null;
}

/** The owner's «hide incomplete products» switch, as stored. */
export interface CatalogHideIncomplete {
  enabled: boolean;
  /** ISO timestamp of the last switch-on; null while it was never on. */
  since: string | null;
  /** The admin id that last moved it (or null). */
  by: string | null;
}

/** Any stored shape → a well-formed switch. Unknown or broken input reads as OFF. */
export function normalizeCatalogHideIncomplete(value: unknown): CatalogHideIncomplete {
  const o = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const since = typeof o.since === 'string' && Number.isFinite(Date.parse(o.since)) ? new Date(Date.parse(o.since)).toISOString() : null;
  const by = typeof o.by === 'string' && o.by.trim() ? o.by.trim().slice(0, 64) : null;
  return { enabled: o.enabled === true, since, by };
}

/** Any stored shape → a well-formed gate. Unknown or broken input reads as OFF. */
export function normalizeSerialPrepGate(value: unknown): SerialPrepGate {
  const o = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const since = typeof o.since === 'string' && Number.isFinite(Date.parse(o.since)) ? new Date(Date.parse(o.since)).toISOString() : null;
  return { enabled: o.enabled === true, since };
}

/**
 * THE SHIPPED SORANI FOR A ROW THAT STILL SAYS WHAT WE SHIPPED (DECISIONS row 183).
 *
 * The three method lists are admin-editable WHOLE ARRAYS, so a shop that saved
 * them before `titleCkb`/`descCkb` existed has rows with no Sorani at all — and
 * a Sorani reader saw «توصيل عادي», «محفظة ليفو» at the checkout. The default's
 * Sorani is lent to a stored row only when that row's Arabic is still the
 * default's Arabic, word for word: an owner who renamed «توصيل عادي» wrote
 * something this file has never seen, and translating the OLD name over their
 * new one would be a lie. Such a row keeps no Sorani until the owner writes one
 * in the admin's Sorani field, and the checkout reads its Arabic meanwhile.
 *
 * Read time only. A Sorani the owner wrote is never replaced, and nothing is
 * written back; the admin form shows the lent text, so saving it keeps it.
 */
function withShippedSorani(
  value: unknown,
  defaults: ReadonlyArray<Record<string, unknown>>,
  earlier: ReadonlyArray<EarlierShippedDescription> = []
): unknown {
  if (!Array.isArray(value)) return value;
  const byId = new Map(defaults.map((d) => [d.id, d]));
  const same = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.trim() === b.trim();
  const blank = (v: unknown) => typeof v !== 'string' || v.trim() === '';
  return value.map((row) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) return row;
    let r = row as Record<string, unknown>;
    const d = byId.get(r.id);
    if (!d) return row;
    // OUR EARLIER WORDS IN EVERY LANGUAGE (EARLIER_SHIPPED below) read as what
    // we ship now: the Arabic word for word, and the English and the Sorani
    // either ours too or left empty. One word the owner wrote keeps the row theirs.
    const old = earlier.find((e) => e.id === r.id);
    if (
      old &&
      same(r.descAr, old.descAr) &&
      (blank(r.descEn) || same(r.descEn, old.descEn)) &&
      (blank(r.descCkb) || same(r.descCkb, old.descCkb)) &&
      typeof d.descAr === 'string' &&
      typeof d.descEn === 'string' &&
      typeof d.descCkb === 'string'
    ) {
      r = { ...r, descAr: d.descAr, descEn: d.descEn, descCkb: d.descCkb };
    }
    let out = r;
    if (blank(r.titleCkb) && typeof d.titleCkb === 'string' && same(r.titleAr, d.titleAr)) out = { ...out, titleCkb: d.titleCkb };
    if (blank(r.descCkb) && typeof d.descCkb === 'string' && same(r.descAr, d.descAr)) out = { ...out, descCkb: d.descCkb };
    else if (blank(r.descCkb)) {
      const old = earlier.find((e) => e.id === r.id && same(r.descAr, e.descAr));
      if (old) out = { ...out, descCkb: old.descCkb };
    }
    return out;
  });
}

/**
 * WORDS WE SHIPPED BEFORE, still sitting in stored rows. A shop that saved its
 * methods while the standard card said «2-3 أيام عمل» still carries OUR words
 * there, not the owner's — saving a price or another method's title writes the
 * whole list, our description with it — and the card printed «2-3 أيام عمل»
 * straight above the courier note's «الوصول المتوقع إلى بغداد: غدًا» (DECISIONS
 * row 324, the independent review). So a row whose description is still
 * exactly ours, in every language it has (the Arabic and English since the
 * first commit, the Sorani since 2026-10-14), reads as the description we ship
 * now. A row the owner wrote in, even one language of it, keeps their words,
 * and a Sorani reader of such a row still gets the Sorani we shipped with the
 * old Arabic rather than the Arabic. Read time only, as the Sorani above: the
 * admin form shows the current words, so saving keeps them.
 */
interface EarlierShippedDescription {
  id: string;
  descAr: string;
  descEn: string;
  descCkb: string;
}
const EARLIER_SHIPPED_DELIVERY_DESCRIPTIONS: ReadonlyArray<EarlierShippedDescription> = [
  { id: 'standard', descAr: '2-3 أيام عمل', descEn: '2-3 business days', descCkb: '2-3 ڕۆژی کار' },
];

function normalizedSetting<K extends SettingKey>(key: K, value: unknown): (typeof SETTING_DEFAULTS)[K] {
  if (key === 'tradeInPolicy') {
    return normalizeTradeInPolicy(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'serialPrepGate') {
    return normalizeSerialPrepGate(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'catalogHideIncomplete') {
    return normalizeCatalogHideIncomplete(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'homeBento') {
    return normalizeHomeBento(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'checkoutPaymentMethods') {
    /**
     * THE STORED ARRAY IS A WHOLE ANSWER, NOT A PATCH — which is why a method
     * added to the defaults after a shop was configured is INVISIBLE there
     * rather than new. Checkout offers the intersection of this setting with
     * the server's allowed ids, so an id the owner's saved array predates is
     * simply not drawn, with no error anywhere to explain it. That is exactly
     * what happened to BNPL, and `gini` would have repeated it on every shop
     * whose settings row was written before today.
     *
     * Re-injected by id, never by position: an owner who deliberately deleted
     * a row keeps it deleted only if the row is genuinely theirs to delete —
     * these two are server-gated (PRO eligibility, `giniPolicy.enabled`), so
     * the switch that turns them off is the policy, not this list.
     */
    const configured = Array.isArray(value) ? value : [];
    const hasId = (id: string) =>
      configured.some((m) => typeof m === 'object' && m !== null && (m as { id?: unknown }).id === id);
    const missing = SETTING_DEFAULTS.checkoutPaymentMethods.filter((m) => m.id === 'bnpl' || m.id === 'gini').filter((m) => !hasId(m.id));
    return withShippedSorani(
      missing.length === 0 ? configured : [...configured, ...missing],
      SETTING_DEFAULTS.checkoutPaymentMethods as unknown as Record<string, unknown>[]
    ) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'checkoutDeliveryMethods' || key === 'cartShippingMethods') {
    return withShippedSorani(
      key === 'checkoutDeliveryMethods' ? withVipDelivery(value) : value,
      SETTING_DEFAULTS[key] as unknown as Record<string, unknown>[],
      key === 'checkoutDeliveryMethods' ? EARLIER_SHIPPED_DELIVERY_DESCRIPTIONS : []
    ) as (typeof SETTING_DEFAULTS)[K];
  }
  // Merged over the defaults like `bnplPolicy` below, but through the policy
  // module's own resolver rather than a bare spread: a stored `max_days` of 0
  // would otherwise reach the picker as an empty window with no error, and a
  // stored 10_000 would let a customer park an order thirty years out. The
  // clamp belongs to the policy, so the read side calls it.
  if (key === 'deliveryDayPolicy') {
    return resolveDeliveryDayPolicy(value) as (typeof SETTING_DEFAULTS)[K];
  }
  // The same contract: the admin PUT refuses junk on the way in, and the read
  // side clamps whatever a row holds, so what is stored is what the note says.
  if (key === 'deliveryHandover') {
    return resolveDeliveryHandover(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'payoutMethods') {
    return normalizePayoutMethods(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'deliveryPolicy') {
    return normalizeDeliveryPolicy(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'walletFreeDelivery') {
    return normalizeWalletFreeDelivery(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'filamentMonthlyLimits') {
    return normalizeFilamentLimits(value) as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'winterEvent') {
    return normalizeWinterEvent(value) as (typeof SETTING_DEFAULTS)[K];
  }
  /**
   * Merged like `bnplPolicy`, and then once more one level down. The stored
   * value is a whole object, so a shop that saved `{ enabled: false }` before
   * the text existed would otherwise read back with three EMPTY conditions —
   * a popup that states no condition at all. The three languages are merged
   * key by key so an owner who rewrote only the Arabic keeps the English and
   * the Sorani they never touched.
   */
  if (key === 'giniPolicy') {
    const object: Record<string, unknown> =
      typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const storedText: Record<string, unknown> =
      typeof object.conditions === 'object' && object.conditions !== null && !Array.isArray(object.conditions)
        ? (object.conditions as Record<string, unknown>)
        : {};
    return {
      ...SETTING_DEFAULTS.giniPolicy,
      ...object,
      conditions: { ...SETTING_DEFAULTS.giniPolicy.conditions, ...storedText },
    } as (typeof SETTING_DEFAULTS)[K];
  }
  // The upload ceilings and quotas are merged over their defaults field by
  // field, so a shop that stored `{ chunk_mb: 16 }` before a new limit existed
  // reads every other ceiling at its default rather than as `undefined`.
  if (key === 'uploadLimits' || key === 'uploadQuotas') {
    const object: Record<string, unknown> =
      typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const merged: Record<string, unknown> = { ...(SETTING_DEFAULTS[key] as Record<string, unknown>) };
    for (const [k, v] of Object.entries(object)) {
      if (k in merged && typeof v === 'number' && Number.isFinite(v) && v >= 0) merged[k] = v;
    }
    return merged as (typeof SETTING_DEFAULTS)[K];
  }
  if (key === 'bnplPolicy' || key === 'proPriorityDelivery') {
    const object: Record<string, unknown> =
      typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    return { ...(SETTING_DEFAULTS[key] as Record<string, unknown>), ...object } as (typeof SETTING_DEFAULTS)[K];
  }
  return value as (typeof SETTING_DEFAULTS)[K];
}

export async function getSettings(db: D1Database, keys?: SettingKey[]): Promise<Record<string, unknown>> {
  const wanted = keys ?? SETTING_KEYS;
  const placeholders = wanted.map(() => '?').join(',');
  const { results } = await db
    .prepare(`SELECT key, value FROM admin_settings WHERE key IN (${placeholders})`)
    .bind(...wanted)
    .all<{ key: string; value: string }>();
  const map = new Map(results.map((r) => [r.key, r.value]));
  const out: Record<string, unknown> = {};
  for (const k of wanted) {
    const value = map.has(k) ? safeParse(map.get(k), SETTING_DEFAULTS[k]) : SETTING_DEFAULTS[k];
    out[k] = normalizedSetting(k, value);
  }
  return out;
}

export async function getSetting<K extends SettingKey>(db: D1Database, key: K): Promise<(typeof SETTING_DEFAULTS)[K]> {
  const row = await db.prepare('SELECT value FROM admin_settings WHERE key = ?').bind(key).first<{ value: string }>();
  if (!row) return SETTING_DEFAULTS[key];
  return normalizedSetting(key, safeParse(row.value, SETTING_DEFAULTS[key]));
}

export async function setSetting(db: D1Database, key: SettingKey, value: unknown): Promise<void> {
  await db
    .prepare('INSERT INTO admin_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value))
    .run();
}
