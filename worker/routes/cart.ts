import { Hono } from 'hono';
import { listing, priceNotAvailable } from '../lib/listing';
import { checkSelection, namesUnpricedChoice, selectionKey, skuEstimated, skuPriced } from '../lib/commercialState';
import { isEstimateRow } from '../lib/priceEstimateLabel';
import { serverMessage } from '@levonis/contracts/costRefusals';
import { cartShippingType, typeForTransport, type ShippingType } from '../lib/shippingType';
import {
  cartSellerScope,
  sellerConflict,
  conflictDetails,
  merchantScope,
  PLATFORM_SCOPE,
  CART_SELLER_CONFLICT,
  isCartSellerAbort,
  type SellerLine,
  type SellerScope,
} from '../lib/cartSeller';
import { storeById } from '../lib/merchantAuth';
import { isOwnStore, merchantVariantLabel, refuseDemoStorePurchase, storeTakesOrders } from '../lib/storeOrderOps';
import { isSchemaMissing } from '../lib/membershipBenefits';
import { storeThreadOf } from '../lib/chatThread';
import { productPaymentPlansReady, buyablePrivateIds } from '../lib/privateProducts';
import { storePaymentOptionsReady } from '../lib/storeCheckoutPayment';
import { readPaymentOptions } from '../../packages/contracts/src/communityPayment';
import { LINE_VARIANT_COLUMNS, LINE_VARIANT_JOIN, resolveCatalogLine } from '../lib/catalog/lines';
import type { Context } from 'hono';
import { cartLineSelect } from '../lib/cartLineProjection';
import type { AppContext } from '../lib/types';
import { safeParse } from '../lib/types';
import {
  canonicalOptionValueIds,
  optionValueIdsJson,
  optionValueIdsInRelationOrder,
  sameOptionValueIds,
} from '../lib/cartSelectionIdentity';
import { requireAuth, badRequest, conflict, notFound, int, str, oneOf, HttpError } from '../lib/http';
import { newId } from '../lib/crypto';
import { dailyUserHash, emitBestEffort, eventsEnabled, waitUntilFrom } from '../lib/eventBus';
import { queueMetaAddToCart } from '../lib/metaCapi';
import { AddToCartV1 } from '@levonis/contracts/events/v1/AddToCart';
import { getSetting, getSettings } from '../lib/settings';
import { activeEvent as activeWinterEvent } from '../lib/winterEvent';
import { activeEventFrom, eventPerk } from '@levonis/pricing/winterEvent';
import { resolveDeliveryGroup, type DeliveryPolicy, type DeliveryRuleGroup } from '../lib/storeDelivery';
import { normalizeGovernorate } from '../lib/iraqGovernorates';
import { canonicalProductMediaUrl, parseProductRow, publicColor, publicOption, publicPreorderRoutes, type ProductDoc } from '../lib/productModel';
import { customerAvailability, customerLinePrice, withoutUsdTwins, type CustomerLinePrice } from '../lib/customerPricing';
import { isUsdCents } from '@levonis/pricing/usdCents';
import {
  applyRelations,
  capacityFrom,
  EMPTY_RELATIONS,
  isActiveProductImageRow,
  loadRelationsViews,
  publicRelations,
  snapshotFrom,
} from '../lib/productOverlay';
import type { ProductRelationsView } from '../lib/productOverlay';
import { validateSelection } from '../lib/productRelations';
import { automaticCoupon, validateCoupon } from '../lib/membershipOps';
import { isU1Selection } from '@levonis/pricing/automaticCoupon';
import { couponLinesOf, productCouponFacts } from '../lib/couponLines';
import { allocateCareOffers, type LiveCareOffer } from '../lib/carePartGrants';
import { spendableCareOffers } from '../lib/carePartOfferCaps';
import { couponPoolFacts, couponPoolOffer } from '@levonis/pricing/coupons';
import { grantViewsOfCoupons, couponTargets } from '../lib/rewards/coupons';
import { livePool } from '../lib/rewards/pool';
import { rateLimit } from '../lib/ratelimit';
import { lineOrderType, saleAvailability, unusableOrderType } from './products';
import {
  estimateLineRefusal,
  estimateOrderingOf,
  isComposition,
  judgeLevonisLine,
  judgeLevonisLineOrThrow,
  lineStockTargets,
  loadAddContext,
  loadAddProduct,
  servicesFromBody,
  type AddLine,
  type AddShared,
  type JudgedLine,
} from '../lib/cartAdd';
import { demandByCounter } from '../lib/aggregateDemand';
import type { SaleAvailability } from './products';

/**
 * The one rule for an incomplete selection, shared by add, update and the
 * checkout revalidation in routes/orders.ts: a product that has active
 * options demands one (OPTION_REQUIRED), one that has active colours demands
 * a colour (COLOR_REQUIRED). The code is the first selection error so the
 * client can point at the right control.
 */
export function refuseIncompleteSelection(availability: SaleAvailability, label?: string): void {
  if (availability.selection.complete) return;
  const errors = availability.selection.errors;
  throw badRequest(
    `${label ? `"${label}": ` : ''}Choose ${errors.includes('OPTION_REQUIRED') ? 'an option' : 'a colour'} before adding this item (${errors.join(', ')})`,
    errors[0] ?? 'SELECTION_INCOMPLETE'
  );
}
import {
  resolveUnitPrice,
  SKU_STRICT_ERROR,
  proPolicyFrom,
  type PreorderPricing,
  type ProPricingPolicy,
  type ResolvedPrice,
  type Tier,
} from '../lib/pricing';
import { getTierStatus, pricingTierContext, shippingEntitlementContext, type TierStatus } from '../lib/entitlements';
import { evaluateFilamentLimits, filamentLimitError, filamentTierKey, readFilamentUsage } from '../lib/filamentLimits';
import { applyOfferToResolved, loadOffers, offerEligible, offerKey, offerPriceRefusal, subjectOf, type OfferView } from '../lib/offers';
import {
  activeBenefitRules,
  ancestryFor,
  catalogAncestry,
  degradeIfSchemaMissing,
  fallbackFor,
  resolveMembershipBenefits,
  resolveProductBenefits,
  shippingAfterBenefit,
  resolveOrderBenefits,
} from '../lib/membershipBenefits';
import type { BenefitLineInput } from '../lib/membershipBenefits';
import type { BenefitRule } from '@levonis/pricing/membershipBenefits';
import type { MemberFallback } from '@levonis/pricing/pricing';
import { LINE_QTY_MAX, QTY_INPUT_MAX } from '@levonis/pricing/quantity';

import { compositionKey, loadBundleComponents, type BundleComponentRow } from '../lib/bundleComposition';
import {
  resolveCompositionLines,
  compositionMaxQty,
  compositionUsdTwins,
  type ComponentChoice,
  type CompositionLineInput,
  type ResolvedBundle,
} from '../lib/bundleRead';
import {
  applyMysteryToBundles,
  cartChoiceStatements,
  cartCompositionBlock,
  componentFeesIqd,
  keyInput,
  loadCartChoices,
  loadCompositionRows,
  mysteryFamilyOf,
  mysteryKeyInput,
  parseBundleChoices,
  physicalLines,
  refuseComposition,
  refusePhysicalLines,
  resolveCartMystery,
  resolveChoiceSet,
  resolveLineTransport,
} from '../lib/bundleCart';
import {
  mysteryPhysicalLines,
  refuseMystery,
  resolveMysteryLines,
  type MysteryContext,
} from '../lib/mysteryLine';
import { activePoolProductIds } from '../lib/mysteryDraw';
import { randomSeedHex } from '../lib/farm/rng';
import { bumpMetric, metricStatement } from '../lib/compositionAnalytics';

/** The refusal codes that mean "there is not enough of it", and only those.
 *  A membership lock or a closed window is not a stock problem and must not
 *  be counted as one (§12). */
const OOS_REFUSALS = new Set(['OUT_OF_STOCK', 'QTY_UNAVAILABLE', 'MYSTERY_NO_ELIGIBLE_STOCK', 'BUNDLE_OPTIONAL_UNAVAILABLE']);
import { supportEligibleProductIds } from '../lib/membershipOps';
import { isPrinterProduct, printerProductIds, productCatalogPlacements } from '../lib/printerIdentity';
import { pricedPlans, refuseNonPrinterWarranty } from '../lib/warrantyPlans';
import { productImageForSelection } from '../lib/productSelectionImage';
import {
  giftEntitlementIdOf,
  giftLineDiscriminator,
  giftShelfUnitIqd,
  giftUnitValueOf,
  giftVerdictRefusal,
  GIFT_LINE_COLUMNS,
  giftLineLevel,
  unpricedGiftResolved,
  verifyGiftCartLines,
  zeroGiftPrice,
  type GiftLineVerdict,
} from '../lib/gifts/cartLine';
import { giftSelectionOf, selectionFromColumns, type GiftSelection } from '../lib/gifts/selection';
import { changedExactlyOne, isLostRace } from '../lib/gifts/fence';
import { auditStatements } from '../lib/audit';
import { enrolledClasses, offerForLine, pricedServicesView, productEnrolled, publishedFromSetting, publishedPrinterServices } from '../lib/printerServices';
import { goodsBaseUnitIqd, settleServicesAnchor } from '../lib/pricing';
import { parseConditionDoc } from '../lib/condition';
import { addonLinesMatch, addonUnavailableOf, kitLinesMatch, kitNotOffered, kitPricing, kitUnavailable, offeredAddon, offeredKit, resolveAddon, resolveKit, RANDOM_COLOUR, type ColourWishes, type ResolvedAddon, type ResolvedKit } from '../lib/printerKits';
import { addonNotOffered, addonUnavailable, applyPrinterDiscount, attachedLineOf, benefitRegularUnit, printerDiscountView, printerLineDiscount, repickRandomColour, type AppliedPrinterDiscount } from '../lib/printerOffers';
import { membershipPlanById, orderMembershipQuotePayload, quoteOrderMembership } from './memberships';
import { resolveWinterPack, winterPackNotOffered, winterPackProductId, winterPackUnavailable, withWinterPacks } from '../lib/winterFilamentPack';
import { spoolKey, winterPackId, winterPackLinesMatch, winterPackSize, winterPackTitle, type WinterPackSize } from '@levonis/pricing/winterFilamentPack';
import { addonsOf, anchorFeeFor, parseSelection, settledSelectionText, servicesOfferFor, kitsForPrinter, offeredMembershipTiers, CART_MEMBERSHIP_CONFLICT, EXTRAS_NOT_PRINTER, KIT_LINE_LOCKED, KIT_UNAVAILABLE, MEMBERSHIP_NOT_OFFERED, type FilamentKit, SERVICES_CODES, SERVICES_NOT_OFFERED, SERVICES_REQUIRED, type PrinterClasses, type PrinterServicesConfig } from '@levonis/pricing/printerServices';
import { sameAccount } from '../lib/chatAccount';

/** The cart line's printer-services block (absent for every other line). */
function cartServicesView(
  productId: string,
  config: PrinterServicesConfig | null,
  /** From resolveCartLine — the same relation-ordered value ids pricing used. */
  classes: PrinterClasses | null,
  sel: CartSelection,
  resolved: ResolvedPrice,
  /** «مهرجان الشتاء»: the winter pack stands in for the owner's kits. */
  winterPack?: boolean
): Record<string, unknown> {
  if (!config || !classes) return {};
  const p = resolved.services;
  // Phase 7: the stored choice as the owner's delivery switches read it (the same text without them).
  const stored = sel.services ? parseSelection(settledSelectionText(config, sel.services)) : null;
  return {
    printer_services: {
      offer: offerForLine(withWinterPacks(servicesOfferFor(config, classes, productId, sel.optionValueIds ?? []), winterPack), resolved),
      // Phase 6: a line with no choice that the price anchor priced as the Smart package shows that package.
      selection: stored ?? (p?.defaulted ? p.selection : null),
      priced: p ? pricedServicesView(p) : null,
      needs_choice: !p,
      ...(p?.defaulted ? { defaulted: true as const } : {}),
    },
  };
}

/** A second add of a printer whose line already holds a different services choice. */
export const CART_SERVICES_CONFLICT = 'CART_SERVICES_CONFLICT';

/** True when a stored, non-empty services choice differs from the posted one (delivery preference included). */
export function servicesClash(posted: string, stored: string | null | undefined): boolean {
  const held = String(stored ?? '');
  return held !== '' && held !== posted;
}


export const cartRoutes = new Hono<AppContext>();
cartRoutes.use('*', requireAuth);
// «أضف إلى السلة» from a chat card names the account its screen was drawn for (src/components/chat/cards/useAddToCart.tsx).
cartRoutes.use('/merchant-items', sameAccount);

/** 409 when a re-add would silently change the line's extended-warranty choice. */
export const CART_WARRANTY_CONFLICT = 'CART_WARRANTY_CONFLICT';

/**
 * The tier the cart prices with — the SAME PRO purchase context the product
 * page and the checkout use (worker/lib/entitlements.ts), judged at the
 * customer's default address: an active PRO whose default address is not the
 * approved one sees the surcharge here exactly as the door will charge it.
 */
async function cartTier(c: Context<AppContext>): Promise<{ tier: Tier; active: boolean; status: TierStatus; atApprovedDefault: boolean }> {
  const user = c.get('user');
  // A guest (the public kits endpoint prices kit items through the cart's own
  // judgement, worker/lib/printerKits.ts): no membership, no PRO context.
  if (!user) return { tier: 'free', active: false, status: { tier: 'free', active: false, expires_at: null, pending_launch: null, gated_benefits: [] } as TierStatus, atApprovedDefault: false };
  const ctx = await pricingTierContext(c.env.DB, user.id);
  // The whole TierStatus rides along because `offerEligible` (§9) needs the
  // tier, whether it is active AND which benefits an admin restriction case
  // has paused — and `getTierStatus` performs two writes per call, so it is
  // resolved once per request and passed down, never once per line (§14).
  return { tier: ctx.tierStatus.tier, active: ctx.pricingTierActive, status: ctx.tierStatus, atApprovedDefault: ctx.atApprovedDefault };
}

/**
 * SUPPORT CODES AND THIS FILE (integrated mandate §3.3).
 *
 * A support code has ZERO monetary effect, so nothing in the cart's pricing
 * path knows about one: no line, subtotal, discount or delivery figure below
 * reads a support ref, and the cart stores none. The ref lives in the
 * browser until checkout, where it rides the order body (`supportCode`) and
 * is resolved + frozen server-side into orders.support_snapshot
 * (worker/lib/supportCode.ts). The only thing added here is a per-line
 * DISPLAY flag — `support_gift_eligible` — so the cart can say truthfully
 * which line is the one the gift program looks at, resolved from explicit
 * admin flags (never a name match) exactly like the gift engine does.
 */

/**
 * @deprecated Legacy check against the users.* subscription cache. New code
 * must use effectiveTier / getTierStatus (worker/lib/entitlements), which
 * read the memberships ledger — the server-side source of truth.
 */
export function planIsActive(plan: string, expiry: number): boolean {
  return plan !== 'free' && (expiry === 0 || expiry > Date.now());
}

// ------------------------------------------------------------ pricing context

export interface PricingContext {
  proPolicy: ProPricingPolicy;
  transportDefaults: Array<{ method: string; commission_iqd: number }>;
  /**
   * THE CONFIGURED MEMBERSHIP BENEFITS (migration 0074), loaded once per
   * request and applied per line.
   *
   * `status` is the SERVER's resolved membership, never a tier from a request
   * body, and it is null for a guest or an admin preview — in which case no
   * rule applies and every price is the regular one. The rules travel with the
   * context rather than being re-queried per line because `priceLines` is a
   * synchronous pure function the checkout calls up to three times.
   */
  benefitRules: readonly BenefitRule[];
  benefitStatus: TierStatus | null;
  /**
   * The section tree as an ancestor index, so a rule written on "Printers"
   * reaches a product filed three levels down. Null where the caller had no
   * reason to read it, which degrades to exact section matching.
   */
  catalogAncestry: Map<string, string[]> | null;
  /** Frozen per request so three passes over the same cart cannot disagree
   *  about whether a dated rule was live. */
  nowIso: string;
  /**
   * The PUBLISHED printer-services price list (DECISIONS row 339), or null =
   * the feature is off and every printer prices as before. Read with the
   * other settings, so the add, the cart read and the checkout price an
   * enrolled printer against the same list.
   */
  printerServices?: PrinterServicesConfig | null;
  /**
   * «مهرجان الشتاء» — the winter filament pack is offered now (the event runs and its
   * `winterFilamentPack` perk is on), judged from the same settings read; false when the read
   * did not carry `winterEvent`.
   */
  winterPack?: boolean;
}

/**
 * The rule that applies to ONE product for this member, in the shape
 * `resolveUnitPrice` consults where a line has no explicit member price.
 *
 * The product's section and sub-section come from the product ROW. A cart
 * payload could name any category it liked, and a discount that trusts the
 * browser's word for what a product is would be a discount anyone can grant
 * themselves.
 */
export function memberFallbackFor(
  ctx: PricingContext,
  doc: { category_id?: string | null; sub_category_id?: string | null; id?: string | null }
): MemberFallback {
  if (!ctx.benefitStatus) return { pro: null, prime: null };
  return fallbackFor(
    ctx.benefitRules,
    ctx.benefitStatus,
    {
      product_id: doc.id ?? null,
      category_id: doc.category_id ?? null,
      sub_category_id: doc.sub_category_id ?? null,
      ancestry: ancestryFor(ctx.catalogAncestry, doc.category_id ?? null, doc.sub_category_id ?? null),
    },
    ctx.nowIso
  );
}

/** Keeps only defaults an admin actually configured (integer IQD >= 0). */
export function transportDefaultsFrom(value: unknown): PricingContext['transportDefaults'] {
  const arr = Array.isArray(value) ? value : [];
  const out: PricingContext['transportDefaults'] = [];
  for (const item of arr) {
    const d = item as Record<string, unknown>;
    if (
      d &&
      typeof d.method === 'string' &&
      typeof d.commission_iqd === 'number' &&
      Number.isInteger(d.commission_iqd) &&
      d.commission_iqd >= 0
    ) {
      out.push({ method: d.method, commission_iqd: d.commission_iqd });
    }
  }
  return out;
}

export function pricingContextFrom(
  settings: Record<string, unknown>,
  benefits?: {
    rules: readonly BenefitRule[];
    status: TierStatus | null;
    ancestry?: Map<string, string[]> | null;
    nowIso?: string;
  }
): PricingContext {
  return {
    proPolicy: proPolicyFrom(settings.proPricingPolicy),
    transportDefaults: transportDefaultsFrom(settings.preorderTransportDefaults),
    benefitRules: benefits?.rules ?? [],
    benefitStatus: benefits?.status ?? null,
    catalogAncestry: benefits?.ancestry ?? null,
    nowIso: benefits?.nowIso ?? new Date().toISOString(),
    printerServices: publishedFromSetting(settings.printerServices),
    winterPack: 'winterEvent' in settings && eventPerk(activeEventFrom(settings.winterEvent, Date.now()), 'winterFilamentPack'),
  };
}

export async function loadPricingContext(db: D1Database, status?: TierStatus | null): Promise<PricingContext> {
  const member = !!status && status.active;
  const [settings, rules, ancestry] = await Promise.all([
    getSettings(db, ['proPricingPolicy', 'preorderTransportDefaults', 'printerServices', 'winterEvent']),
    // A guest earns no benefit, so their request does not pay for either query.
    member ? activeBenefitRules(db) : Promise.resolve([] as BenefitRule[]),
    member ? catalogAncestry(db) : Promise.resolve(null),
  ]);
  return pricingContextFrom(settings, { rules, status: status ?? null, ancestry });
}

/**
 * THE SAME TWO LOADS, STARTED BEFORE THE TIER IS KNOWN.
 *
 * `loadPricingContext` needs the membership to decide whether the rules are
 * worth querying, which would serialise it behind `cartTier`. Every cart door
 * is authenticated, so the member is not hypothetical and the rules table is
 * small and cached: starting both in the same `Promise.all` as the tier costs
 * one query and saves a round trip on the hot path.
 */
async function loadPricingParts(db: D1Database) {
  const [settings, rules, ancestry] = await Promise.all([
    getSettings(db, ['proPricingPolicy', 'preorderTransportDefaults', 'printerServices', 'winterEvent']),
    activeBenefitRules(db),
    catalogAncestry(db),
  ]);
  return { settings, rules, ancestry };
}

/**
 * THE ONE CART PRICING PREAMBLE: who the member is, and what the admin has
 * configured for them — resolved once per request and passed down.
 *
 * Both halves are server-side reads. Nothing here is taken from the request
 * body, so a browser cannot name its own tier, its own category or its own
 * discount (§24).
 */
export async function cartPricing(
  c: Context<AppContext>
): Promise<{ tier: Tier; active: boolean; status: TierStatus; atApprovedDefault: boolean; ctx: PricingContext }> {
  const [t, parts] = await Promise.all([cartTier(c), loadPricingParts(c.env.DB)]);
  return {
    ...t,
    ctx: pricingContextFrom(parts.settings, {
      // An expired or paused membership earns nothing, and `resolveMembershipBenefits`
      // says so through the entitlement gate — but keeping the rules out of the
      // context as well means a stale `status` can never leak one.
      rules: t.status.active ? parts.rules : [],
      status: t.status,
      ancestry: parts.ancestry,
    }),
  };
}

export interface CartSelection {
  optionId: string;
  colorId: string;
  transportMethod: string;
  /**
   * 0073. THE ORDER TYPE THE CUSTOMER CHOSE, stored on the line instead of
   * being read back out of "did they pick a transport?". '' = a legacy line,
   * or a product that sells one way, and both resolve exactly as before.
   */
  fulfillmentType: string;
  warrantyPlanId: string;
  /**
   * The printer services chosen for this line (canonical JSON,
   * packages/pricing/src/printerServices.ts), '' = none. Only an ENROLLED
   * printer may carry one, and an enrolled printer must (DECISIONS row 339).
   */
  services?: string;
  /**
   * True when `services` is the line's STORED choice (the cart row), not one
   * posted now. A stored choice the published list no longer offers
   * (unpublished, unmapped, the listing became used) is ignored — the line
   * falls back to the legacy flow and the next write clears it — instead of
   * blocking the cart; a POSTED one is refused (SERVICES_NOT_OFFERED).
   */
  servicesStored?: boolean;
  /** §7 multi-group selection. `optionId` stays as the authored first-group
   *  value so every pre-0018 reader keeps seeing the price-bearing model. */
  optionValueIds?: string[];
}

/**
 * Resolves one cart/checkout line through the central resolver — the ONLY
 * pricing path. Never trusts a client-sent price.
 *
 * `preorderPricing` is the checkout's knowledge of HOW the customer pays: a
 * pre-order line paid cash on delivery is priced as a direct sale (owner
 * mandate). The cart itself never knows a payment method, so it always prices
 * 'prepaid' — the configured pre-order price — and the checkout quote is the
 * authority the moment a method is chosen.
 *
 * `isPrinter` is the owner's catalog flag for the line's product: a printer
 * with no configured warranty base is priced with the 12-month default, so
 * the plan's total months here are the ones its delivered unit will record.
 */
export function resolveCartLine(
  row: Record<string, unknown>,
  sel: CartSelection,
  tier: Tier,
  tierActive: boolean,
  ctx: PricingContext,
  view?: ProductRelationsView,
  preorderPricing: PreorderPricing = 'prepaid',
  isPrinter = false,
  /**
   * A SCHEDULED SPECIAL OFFER ON THIS ORDINARY PRODUCT (§4.6, §9). The card,
   * this line and the checkout door all price it through the same
   * `resolveOfferPrice`, so a live window cannot quote one number on the grid
   * and another in the cart. Eligibility is judged by the caller, which is the
   * only place that holds the viewer's membership.
   */
  offer?: { view: OfferView | null; eligible: boolean; nowMs: number }
): {
  doc: ProductDoc;
  resolved: ResolvedPrice;
  variantLabel: string;
  selectionErrors: string[];
  offerId: string | null;
  /** docs/ux/COLOUR-QUANTITIES.md §4.6: the line's colour as a field, or null. */
  colorTag: ColorTag | null;
  /** `variantLabel` without the colour part. */
  optionsLabel: string;
  /**
   * The printer's services classes under the published list, judged on the
   * relation-ordered value ids pricing used (a legacy optionId included); null
   * when the services do not apply to this line.
   */
  servicesClasses: PrinterClasses | null;
  /** The line's stored services choice is no longer offered: ignored, cleared on the next write. */
  servicesStale: boolean;
} {
  // Options and colours come from the relational tables when the product has
  // them (migration 0022 gave every existing product its rows), so the cart
  // prices exactly what the storefront showed.
  const doc = view ? applyRelations(parseProductRow(row), view) : parseProductRow(row);
  // One deterministic order for pricing, labels, persistence and identity.
  // A request may list option groups in any order; it must never change which
  // value supplies the inherited price or create a second cart line.
  const storedIds = canonicalOptionValueIds(sel.optionValueIds ?? []);
  const identityIds = storedIds.length ? storedIds : canonicalOptionValueIds([], sel.optionId);
  const valueIds = optionValueIdsInRelationOrder(identityIds, view);
  const servicesClasses = enrolledClasses(ctx.printerServices ?? null, { id: String(row.id), condition: doc.condition }, valueIds);
  const servicesSelection = servicesClasses && sel.services ? parseSelection(sel.services) : null;
  // Phase 6 (DECISIONS row 362): under the price anchor a line with NO choice is still handed to the
  // resolver, which prices it as the Smart package when the anchor applies to its price.
  const servicesAnchored = !!servicesClasses && !!ctx.printerServices && anchorFeeFor(ctx.printerServices, servicesClasses) !== null;

  // The resolver prices ONE option; with several groups the first selected
  // value carries the price override, and per-field inheritance fills the
  // rest — the same rule the admin form previews.
  const resolved = resolveUnitPrice({
    product: doc,
    optionId: valueIds[0] || null,
    // The full selection names the exact SKU whose stored price (0183) applies.
    optionValueIds: valueIds,
    colorId: sel.colorId || null,
    transportMethod: sel.transportMethod || null,
    fulfillmentType:
      sel.fulfillmentType === 'direct_sale' || sel.fulfillmentType === 'pre_order' ? sel.fulfillmentType : null,
    warrantyPlanId: sel.warrantyPlanId || null,
    printerServices: servicesClasses && ctx.printerServices && (servicesSelection || servicesAnchored)
      ? { config: ctx.printerServices, classes: servicesClasses, selection: servicesSelection }
      : null,
    // The anchor leaves the price AFTER the live offer below (settleServicesAnchor).
    deferServicesAnchor: true,
    tier,
    tierActive,
    proPolicy: ctx.proPolicy,
    memberFallback: memberFallbackFor(ctx, doc),
    transportDefaults: ctx.transportDefaults,
    preorderPricing,
    isPrinter,
  });
  // An enrolled printer is bought WITH a confirmed choice (Just Printer is a
  // choice too). A choice POSTED for a product the list does not offer is
  // refused; a STORED one the list no longer offers (unpublished, unmapped, the
  // listing became used) is stale: the line prices and sells as before, nothing
  // of the services is charged or frozen, and the next write clears it.
  const servicesStale = !servicesClasses && !!sel.services && sel.servicesStored === true;
  if (servicesClasses && !resolved.services) resolved.errors.push(SERVICES_REQUIRED);
  if (!servicesClasses && sel.services && !servicesStale) resolved.errors.push(SERVICES_NOT_OFFERED);

  // With relational links present, the real AND/OR algebra decides whether the
  // colour may be bought with these options — the resolver's single-option
  // check cannot express it.
  const selectionErrors =
    view && view.has_relations
      ? validateSelection({
          groups: view.groups,
          values: view.values,
          colors: view.colors,
          links: view.links,
          selectedValueIds: valueIds,
          selectedColorId: sel.colorId || null,
        })
      : [];

  const labels: string[] = [];
  // The colour, when it is an option group's value (0194 `kind = 'color'`),
  // is part of the option labels; it is left out of `optionsLabel` so a screen
  // that draws the colour as its own tag does not print it twice.
  const colourValue = sel.colorId ? null : colourGroupValue(view, valueIds);
  const optionLabels: string[] = [];
  for (const id of valueIds) {
    const o = doc.options.find((x: { id: string }) => x.id === id);
    const label = o ? o.name_en || o.name_ar || o.id : id;
    labels.push(label);
    if (id !== colourValue?.id) optionLabels.push(label);
  }
  let colorTag: ColorTag | null = colourValue
    ? {
        id: colourValue.id,
        name: colourValue.name_en || colourValue.name_ar || colourValue.id,
        // The same allow-list the product page's swatch passes (productOverlay `swatchOf`).
        hex: /^#[0-9A-F]{6}$/.test(String(colourValue.swatch?.published_hex ?? '')) ? String(colourValue.swatch?.published_hex) : '',
        image: canonicalProductMediaUrl(colourValue.swatch?.url),
      }
    : null;
  if (sel.colorId) {
    const col = doc.colors.find((x: { id: string }) => x.id === sel.colorId);
    const name = col ? col.name_en || col.name_ar || col.id : sel.colorId;
    labels.push(name);
    colorTag = { id: sel.colorId, name, hex: cssHex(col?.hex), image: colourImageOf(view, sel.colorId) };
  }
  const withOffer =
    offer && offer.eligible && (doc.composition ?? '') === ''
      ? applyOfferToResolved(resolved, offer.view, tier, tierActive, offer.nowMs, doc)
      : { resolved, offer_id: offer?.view?.window?.id ?? null, source: 'ladder' as const, plus_iqd: null };

  // Phase 6: the anchor is settled on the price actually applied — the offer's, when one is live. A line
  // with NO choice that the offer took below the anchor loses the Smart package the anchor would have
  // given it, and is refused like every enrolled printer with no choice.
  let settled = settleServicesAnchor(withOffer.resolved);
  if (servicesClasses && withOffer.resolved.services && !settled.services) {
    settled = { ...settled, errors: [...settled.errors, SERVICES_REQUIRED] };
  }

  return {
    doc,
    resolved: settled,
    variantLabel: labels.join(' / '),
    selectionErrors,
    // The offer this line was priced under, frozen into the order snapshot by
    // the checkout so "which offer produced this price" is answerable years
    // later (§12).
    offerId: withOffer.source === 'offer' ? withOffer.offer_id : null,
    colorTag,
    optionsLabel: optionLabels.join(' / '),
    servicesClasses,
    servicesStale,
  };
}

/**
 * THE COLOUR AS A FIELD (docs/ux/COLOUR-QUANTITIES.md §4.6). The cart and the
 * checkout drew the colour as the last word of a 12px grey label; they now draw
 * a swatch and a name. ADDITIVE: `variantLabel` keeps its exact value, because
 * invoices, emails and `option_snapshot` read it, and an older client ignores
 * this field.
 */
export interface ColorTag {
  id: string;
  /** English in every language (the product-form mandate §7). */
  name: string;
  /** '' when none is known. */
  hex: string;
  /** The colour's own picture, '' when none is bound. */
  image: string;
}

/** A colour's hex as the page may paint it, or '' (an admin field is never trusted into CSS). */
const cssHex = (v: unknown): string => (typeof v === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim()) ? v.trim() : '');

/**
 * The first active relational image bound to this colour — the same rows the
 * product page's gallery reads, never the legacy colour image column.
 */
function colourImageOf(view: ProductRelationsView | undefined, colorId: string): string {
  if (!view || !Array.isArray(view.images)) return '';
  const bound = view.images
    .filter((i) => isActiveProductImageRow(i) && i.color_id === colorId)
    .sort((a, b) => (b.is_primary === 1 ? 1 : 0) - (a.is_primary === 1 ? 1 : 0) || a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  return bound[0]?.url ?? '';
}

/**
 * The selected value of the option group whose kind is 'color'. Only a
 * database with 0194 carries a group `kind` (`SELECT *` returns no such key
 * before it), so before 0194 this is null and every screen keeps today's label
 * (CLAUDE.md rule 2).
 */
function colourGroupValue(view: ProductRelationsView | undefined, valueIds: readonly string[]) {
  if (!view) return null;
  const groups = new Set(view.groups.filter((g) => g.kind === 'color').map((g) => g.id));
  if (groups.size === 0) return null;
  return view.values.find((v) => groups.has(v.group_id) && valueIds.includes(v.id)) ?? null;
}

/**
 * Public per-line breakdown — the cart line's and the checkout line's.
 *
 * FINAL NUMBERS ONLY (Pricing V2 step V2-0, C5; DECISIONS row 225): the shared
 * customer allow-list (`customerLinePrice`). This used to send the route
 * commission, the direct-sale premium, `pricing_basis`, `price_source` and the
 * member prices beside the final figure; no cart or checkout screen rendered
 * any of them, and together they were the arithmetic of the line. Compare-at
 * is gone (mandate §4): the struck `regular_iqd` is the only saving shown.
 *
 * `opts.estimate`: the line's SKU is an estimated price (migration 0218,
 * `skuEstimated`) — the breakdown then carries `price_estimate: true`, a fact
 * about the figures and never a step of them; absent otherwise, so every other
 * line is byte-identical (docs/SMART_PRICING.md §5.1, §5.3).
 */
export function publicBreakdown(r: ResolvedPrice, opts: { estimate?: boolean } = {}): CustomerLinePrice {
  return customerLinePrice(r, opts);
}

/**
 * «سعر تقديري» ON THE CART (docs/SMART_PRICING.md §5.3): `has_estimates: true`
 * when any line's price is an estimate — the page's one note under the total —
 * and absent otherwise, so every other cart answer is byte-identical. Read off
 * the lines themselves (each carries `price_estimate`), so every answer that
 * returns the cart's lines says it the same way.
 */
export function cartEstimateFlag(items: readonly unknown[]): { has_estimates?: true } {
  return items.some((i) => !!i && typeof i === 'object' && (i as { price_estimate?: unknown }).price_estimate === true)
    ? { has_estimates: true }
    : {};
}

/**
 * The storefront's own option and colour projection, not a local one.
 *
 * This used to remove `cost_iqd` from the option or colour object and stop;
 * then it reused `stripCostFields`, which still let the whole ladder through —
 * every rung's selling prices, adjustments and a route's surcharge. It is now
 * the allow-list `projectPublic` uses (`publicOption` / `publicColor`): names,
 * pictures, order types, routes, lead times and stock — never a price step
 * (V2-0, C5).
 */

/** §8.2 row 18 at option-value and colour level: a pool member's per-level
 *  counters are not published, in the cart any more than in the catalogue. */
const coarseLevel = <T extends Record<string, unknown>>(x: T, coarse: boolean): T =>
  coarse ? ({ ...x, stock: null, low_stock_threshold: null } as T) : x;

/**
 * The selection one cart row carries — and an EMPTY one for a composition row.
 *
 * A bundle line stores its `compositionKey` in `option_id` for line identity
 * (§5.1), and that key is line identity and NOTHING ELSE. Blanking `optionId`
 * alone is not sufficient: this function returns
 * `optionValueIds: ids.length ? ids : legacy ? [legacy] : []`, so a composition
 * row — `option_value_ids = '[]'`, `option_id = 'bx_…'` — would carry
 * `optionValueIds: ['bx_…']` anyway, `resolveCartLine` would rebuild
 * `optionId: valueIds[0]` from it, and BOTH `resolveUnitPrice` and
 * `saleAvailability` would push `OPTION_NOT_FOUND` — the first turning every
 * bundle checkout into a 400 VALIDATION, the second making
 * `refuseIncompleteSelection` throw the nonsense "Choose a colour before adding
 * this item (OPTION_NOT_FOUND)".
 *
 * It is decided HERE, from `products.composition`, rather than at each caller:
 * the one function that derives a selection from a row is the one place that
 * knows the row is a composition, and `products.composition` rides on every
 * cart and checkout SELECT (`p.*`) for exactly this purpose.
 */
export function selectionFromCartRow(row: Record<string, unknown>): CartSelection {
  const transportMethod = String(row.transport_method ?? '');
  // 0073. The stored order type, when the line has one. A composition has no
  // model and therefore no cell, so it keeps the inference it always had.
  const stored = String(row.fulfillment_type ?? '');
  const fulfillmentType = stored === 'direct_sale' || stored === 'pre_order' ? stored : '';
  if (String(row.composition ?? '') !== '') {
    return { optionId: '', optionValueIds: [], colorId: '', transportMethod, fulfillmentType: '', warrantyPlanId: '' };
  }
  const storedIds = safeParse<unknown[]>(String(row.option_value_ids ?? '[]'), []);
  const legacy = String(row.option_id ?? '');
  const fullIds = canonicalOptionValueIds(storedIds);
  const ids = fullIds.length ? fullIds : canonicalOptionValueIds([], legacy);
  return {
    optionId: ids[0] ?? '',
    optionValueIds: ids,
    colorId: String(row.color_id ?? ''),
    transportMethod,
    fulfillmentType,
    warrantyPlanId: String(row.warranty_plan_id ?? ''),
    // 0234: '' on every row before it and on every unenrolled line.
    services: String(row.services ?? ''),
    servicesStored: true,
  };
}

// ----------------------------------------------------------- bundle lines

/**
 * Every composition line in the cart, resolved against the buyer's OWN stored
 * choices, in three reads for the whole cart.
 *
 * Keyed by `cart_items.id` and not by product id, deliberately: two lines of
 * one bundle with different colours are two independent answers (§5.1), and a
 * map keyed by product would price one of them with the other's components.
 */
export async function resolveCartBundles(
  db: D1Database,
  rows: Record<string, unknown>[],
  tier: Tier,
  tierActive: boolean,
  ctx: PricingContext,
  status: TierStatus | null,
  nowMs = Date.now(),
  /** How the customer pays, when the caller knows. The cart never does — it
   *  prices every pre-order line as prepaid and lets the checkout quote be the
   *  authority the moment a payment method is chosen. */
  preorderPricing: PreorderPricing = 'prepaid'
): Promise<Map<string, ResolvedBundle>> {
  if (rows.length === 0) return new Map();
  const [joined, choices] = await Promise.all([
    loadCompositionRows(db, rows.map((r) => String(r.id))),
    loadCartChoices(db, rows.map((r) => String(r.cart_item_id))),
  ]);
  const lines: CompositionLineInput[] = [];
  for (const r of rows) {
    const row = joined.get(String(r.id));
    if (row)
      lines.push({
        key: String(r.cart_item_id),
        row,
        choices: choices.get(String(r.cart_item_id)),
        // 0075. The line's OWN route, so the ceiling the cart publishes is the
        // counter the checkout will actually spend — the shared pool and a
        // route's own quota are different counters, not different numbers.
        transportMethod: String(r.transport_method ?? ''),
      });
  }
  return resolveCompositionLines(db, lines, {
    tier,
    tierActive,
    proPolicy: ctx.proPolicy,
    transportDefaults: ctx.transportDefaults,
    // The COMPONENTS carry the member's configured rule; the bundle's own
    // price does not (see `CompositionViewer.memberFallbackFor`).
    memberFallbackFor: (doc) => memberFallbackFor(ctx, doc),
    status,
    nowMs,
    preorderPricing,
  });
}

/**
 * ONE MAIN ITEM WITH EXPANDABLE CONTENTS (§5.2, case 10).
 *
 * The components live under `composition.components` and are never top-level
 * `items[]` entries, so the cart's own totals and the coupon merchandise sum
 * cannot double-count them. The unit price is the bundle's own — merchandise
 * plus the fees the components' journeys really cost (§2.2) — and every figure
 * on it is the server's.
 */
function compositionCartItem(
  row: Record<string, unknown>,
  b: ResolvedBundle,
  printerIds: Set<string>,
  mystery?: MysteryContext,
  /** The customer's own language, for the ONE server-rendered sentence a
   *  mystery line carries — the reveal milestone in words (§13.3). */
  lang = 'ar',
  /** The delivery-policy group that prices a product (null = the default). */
  deliveryGroupOf: (doc: ProductDoc) => DeliveryRuleGroup | null = () => null
) {
  const unit = b.pricing.unit_subtotal_iqd + componentFeesIqd(b);
  const usd = compositionUsdTwins(b, unit);
  const qty = Number(row.qty) || 1;
  // Fixed bundles ship their included components, each priced by its own
  // group; a mystery offer by the OFFER's (the anti-leak rule in orders.ts).
  const deliveryDocs: Array<{ doc: ProductDoc; units: number }> =
    b.doc.composition === 'mystery'
      ? [{ doc: b.doc, units: 1 }]
      : b.components.filter((k) => k.included).map((k) => ({ doc: k.doc, units: Math.max(1, k.qty_per_bundle) }));
  const deliveryParts = deliveryDocs.map(({ doc, units }) => {
    const group = deliveryGroupOf(doc);
    return { product_id: doc.id, rule_id: group?.id ?? null, units_per_line: units, stopped: group?.mode === 'stopped' };
  });
  const deliveryAvailability = {
    standard: deliveryParts.every((d) => !d.stopped),
    personal: false,
  };
  return {
    id: row.cart_item_id,
    kind: b.doc.composition === 'mystery' ? 'mystery' : 'bundle',
    productId: b.doc.id,
    slug: b.doc.slug,
    name: b.doc.name_en,
    name_ar: b.doc.name_ar,
    name_ku: b.doc.name_ckb,
    image: productImageForSelection(b.doc, { optionValueIds: [], colorId: null }, b.view),
    qty,
    // Line identity, echoed as it is stored. Nothing derives a selection from
    // it — `selectionFromCartRow` returns an empty selection for this row.
    option_id: row.option_id,
    color_id: '',
    transport_method: row.transport_method ?? '',
    warranty_plan_id: '',
    shipping_method_id: '',
    selling_type: b.doc.selling_type,
    variantLabel: '',
    support_gift_eligible: false,
    /** True when any COMPONENT is a printer: the note belongs on the line the
     *  customer sees, and the parent row carries no catalog of its own. */
    is_printer: b.components.some((k) => k.included && printerIds.has(k.member_product_id)),
    cod_reprices: false,
    unit_price_iqd: unit,
    // The same unit in the shop's dollars (DECISIONS rows 248, 251), where it has a dollar base.
    ...(usd.unit_subtotal_usd_cents !== undefined ? { unit_price_usd_cents: usd.unit_subtotal_usd_cents } : {}),
    // The same shape an ordinary line carries — `publicBreakdown`, with the
    // figures actually charged written over the resolver's. `applied_tier`
    // stays inside the shared three-value union: the PLUS rung is
    // offer-scoped and is named on the composition block, never on a field
    // every other line in the cart also carries (§4.4). The dollar twins are
    // the composition's own (`compositionUsdTwins`), never the resolver's
    // beside figures written over them.
    breakdown: {
      ...withoutUsdTwins(publicBreakdown(b.pricing.resolved)),
      ...usd,
      applied_iqd: b.pricing.applied_iqd,
      applied_tier: b.pricing.applied_tier === 'plus' ? 'regular' : b.pricing.applied_tier,
      regular_iqd: b.pricing.regular_iqd,
      unit_subtotal_iqd: unit,
      errors: b.pricing.errors,
    },
    stock: null,
    composition: cartCompositionBlock(b, mystery, lang),
    availability: {
      mode: b.availability.state === 'sold_out' ? 'unavailable' : 'available',
      reason: b.availability.state === 'sold_out' ? 'OUT_OF_STOCK' : null,
      state: b.availability.state,
      scope: 'composition',
      max_qty: compositionMaxQty(b),
      shipping_type: b.availability.shipping_type,
      modes: b.availability.modes,
    },
    selection_errors: b.components.flatMap((k) => k.choice_errors),
    option_value_ids: [],
    relations: null,
    options: [],
    colors: [],
    warranty_plans: [],
    preorder_transports: [],
    shipping_methods: [],
    delivery_availability: deliveryAvailability,
    delivery_parts: deliveryParts.map(({ product_id, rule_id, units_per_line }) => ({ product_id, rule_id, units_per_line })),
  };
}

// ------------------------------------------------------------ the cart rows

/**
 * THE SELECTION COLUMNS ON A CART LINE, AND THE VALUE EACH ONE HAS WHEN ITS
 * MIGRATION HAS NOT RUN.
 *
 * `cart_items` has been widened four times since 0001 — `transport_method`
 * and `warranty_plan_id` (0002), `option_value_ids` (0023), `fulfillment_type`
 * (0073) — and `loadCart` names every one of them. Name a column a database
 * does not have and SQLite refuses the WHOLE statement, so on a deployment
 * that is one migration ahead of its database this single SELECT took the
 * cart screen down with `no such column: ci.fulfillment_type` while the
 * orders, points, farm and home screens — which never read a cart line —
 * carried on working. That is the shape of the reported defect exactly.
 *
 * THE DEFAULT HERE IS NOT A GUESS. Each one is the DEFAULT the migration
 * itself declares, and SQLite can only answer `no such column` for a column
 * that is not in the table — which means no row has ever stored a value for
 * it, which means the default is the value every row holds. `selectionFromCartRow`
 * already reads exactly these defaults for a line written before the column
 * existed, so a cart read this way is priced by the same code, down the same
 * branch, as a legacy line: nothing is approximated and no price moves.
 */
const cartLineSql = (projection: string) =>
  `SELECT ci.id AS cart_item_id, ci.qty, ${projection}, p.*
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
    WHERE ci.user_id = ? ORDER BY ci.created_at DESC`;

/** The cart's lines, read with the columns this database actually has. The
 *  registry, the retry and the reasoning all live in
 *  worker/lib/cartLineProjection.ts, which the checkout reads through too. */
const cartLineRows = (db: D1Database, userId: string) => cartLineSelect(db, cartLineSql, [userId]);

// ------------------------------------------------------------------- routes

/**
 * A cart line whose product a customer may no longer see or buy (the clean start, spec addendum A.5):
 * the line's own ids, the product's names and its picture — never a price, a fee or a legacy number.
 */
export interface UnavailableCartLine {
  cart_item_id: string;
  product_id: string;
  name: { ar: string; en: string; ckb: string };
  image: string;
  /**
   * DECISIONS row 240: `PRICE_NOT_AVAILABLE` while the product is still shown without a price (catalog-only,
   * or a sellable product whose chosen SKU has none yet) — the page links it to the product to ask for it.
   */
  code: 'PRODUCT_CURRENTLY_UNAVAILABLE' | 'PRICE_NOT_AVAILABLE';
  /** The product page to ask for the price on: a `PRICE_NOT_AVAILABLE` line only (a hidden product has none). */
  slug: string | null;
  /** 0235: an unavailable filament-kit line names its printer line and kit (it is removed with the kit, never alone). */
  kit_line?: { printer_cart_item_id: string; kit_id: string; qty_per_printer: number };
  /** 0242: an unavailable add-on line names its printer line and add-on (it can be removed alone). */
  addon_line?: { printer_cart_item_id: string; addon_id: string; qty_per_printer: number };
}

function unavailableCartLine(row: Record<string, unknown>, catalogOnly = false): UnavailableCartLine {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  let image = '';
  try {
    image = productImageForSelection(parseProductRow(row), { optionValueIds: [], colorId: null });
  } catch {
    image = '';
  }
  const en = text(row.name);
  const ar = text(row.name_ar) || en;
  return {
    cart_item_id: String(row.cart_item_id),
    product_id: String(row.id ?? ''),
    name: { ar, en: en || ar, ckb: text(row.name_ku) || ar },
    image,
    code: catalogOnly ? 'PRICE_NOT_AVAILABLE' : 'PRODUCT_CURRENTLY_UNAVAILABLE',
    slug: catalogOnly ? text(row.slug) || null : null,
    ...(row.kit_parent_id
      ? row.addon_id
        ? { addon_line: { printer_cart_item_id: String(row.kit_parent_id), addon_id: String(row.addon_id), qty_per_printer: Number(row.kit_unit_qty) || 0 } }
        : { kit_line: { printer_cart_item_id: String(row.kit_parent_id), kit_id: String(row.kit_id ?? ''), qty_per_printer: Number(row.kit_unit_qty) || 0 } }
      : {}),
  };
}

/** What the cart page needs to estimate standard delivery with `deliveryCharge`. */
function deliveryTariffFor(policy: DeliveryPolicy, governorate: string) {
  const gr = governorate ? policy.governorates[governorate] : undefined;
  return {
    default_fee_iqd: gr && 'fee_iqd' in gr ? gr.fee_iqd : policy.default_fee_iqd,
    governorate,
    governorate_stopped: !!gr && 'stopped' in gr,
    groups: policy.groups
      .filter((g) => g.enabled)
      .map((g) => ({ id: g.id, mode: g.mode, fee_iqd: g.fee_iqd, block_size: g.block_size, name: g.name })),
  };
}

async function loadCart(c: Context<AppContext>) {
  const user = c.get('user')!;
  const { tier, active: tierActive, status, atApprovedDefault, ctx } = await cartPricing(c);
  const results = await cartLineRows(c.env.DB, user.id);
  // A line whose product the owner's «hide incomplete» switch holds is read
  // exactly as a hidden product's (worker/lib/listing.ts) — it drops out of the
  // view below. In memory only; no row is touched. A granted gift's line is
  // honoured as granted and keeps its own status.
  // SELLABLE, with each product's state in ONE statement (DECISIONS row 240): a line whose product is still
  // shown but has no price yet is listed apart with code PRICE_NOT_AVAILABLE, never priced.
  const L = await listing(c.env.DB);
  const cartStates = await L.sellableAndCatalogOnly(results.map((r) => String(r.id ?? '')));
  const catalogOnlyInCart = new Set<string>();
  for (const r of results) {
    const id = String(r.id ?? '');
    if (cartStates.sellable.has(id) || giftEntitlementIdOf(r)) continue;
    if (cartStates.catalogOnly.has(id) && r.status === 'active') catalogOnlyInCart.add(String(r.cart_item_id));
    r.status = 'hidden';
  }

  // Display-only: which lines carry the explicit support-gift eligibility
  // flag. One extra query for the whole cart, never per line, and it feeds
  // no price anywhere.
  const activeIds = results.filter((r) => r.status === 'active').map((r) => String(r.id ?? ''));
  const [eligibleIds, printerIds, poolMemberIds, giftVerdicts] = await Promise.all([
    // A DISPLAY FLAG IS NOT WORTH A 500 (the `soft` pattern in
    // worker/routes/admin.ts, added after one `chats.order_id` lookup took the
    // whole fulfilment modal down). §3.3 says a support code has ZERO monetary
    // effect, so an unflagged line is a missing sentence, never a wrong price.
    degradeIfSchemaMissing('support gift eligibility (migration 0016)', () => supportEligibleProductIds(c.env.DB, activeIds), new Set<string>()),
    /**
     * Which lines are printers (owner's catalog flag), so the cart can show
     * the home-delivery note beside them.
     *
     * NOT DEGRADED, and the asymmetry with the two reads around it is the
     * whole point: `isPrinter` is handed to `resolveUnitPrice` and to
     * `pricedPlans`, where it decides the warranty base months a percent plan
     * is charged on. It is a PRICE input, so an unreadable answer must stop
     * the screen rather than quietly reprice an extended warranty. It reads
     * `catalogs`/`product_catalogs` (0002) — required schema — which is the
     * same line drawn from the other side.
     */
    printerProductIds(c.env.DB, activeIds),
    /**
     * §8.2 ROW 18 IS A PUBLICATION RULE, NOT A CATALOGUE-ROUTE RULE.
     *
     * `coarseStock` was threaded only through `worker/routes/products.ts`,
     * while `GET /api/cart` reads the same four stock tables and published
     * `stock: 9` and `availability.stock.available: 9` for a pool member. Since
     * `reserve` bumps `stock_reserved` inside the order's own batch, a buyer
     * could snapshot the candidates through their own cart before and after
     * checkout and read the drawn product AND the spool count off the delta —
     * defeating every milestone including 'paid', the one §17 decision 10
     * promises is deliverable even if coarse counts are rejected.
     *
     * One indexed read for the whole cart (`idx_mystery_entries_product`),
     * resolved once and passed down beside the tier context (§14).
     *
     * THIS ONE IS A DISCLOSURE GATE, so degrading it needs its own argument
     * rather than the general one: masking exists to hide WHICH products a
     * live pool draws from, and 0061's tables are where a pool is stored. If
     * `mystery_pool_entries` is not in the database then no pool has ever been
     * created, no product is a candidate for one, and there is nothing for the
     * mask to hide. A pool that DOES exist behind a locked or unreadable table
     * is a different matter entirely, and `isSchemaMissing` refuses to absorb
     * that: it still throws, and the stock count stays unpublished.
     */
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(c.env.DB, activeIds), new Set<string>()),
    /**
     * THE GIFT LINES (0175), re-verified on EVERY read: a gift line is priced
     * at 0 only while its gift is this customer's, redeemed and frozen to
     * exactly this row. One read for the whole cart, and none at all for a
     * cart without one — the common case costs nothing.
     */
    verifyGiftCartLines(c.env.DB, user.id, results),
  ]);

  // One batched read of every product's relational structure — never N+1.
  const views = await loadRelationsViews(
    c.env.DB,
    results.filter((r) => r.status === 'active').map((r) => ({ id: String(r.id), inventory_mode: r.inventory_mode }))
  );

  // THE COMPOSITION LINES, RESOLVED IN ONE PASS FOR THE WHOLE CART (§5.2).
  // The bundle rows are re-read with `bundle_config` and `offer_windows`
  // joined on, their stored choices come back in one chunked query, and the
  // resolution runs through the SAME functions the card, the detail page and
  // the door use — so no screen can quote a different price or a different
  // state from another. A cart with no bundle in it costs nothing extra.
  const compositionRows = results.filter((r) => r.status === 'active' && String(r.composition ?? '') !== '');
  const resolvedBundles = await resolveCartBundles(c.env.DB, compositionRows, tier, tierActive, ctx, status);
  // THE MYSTERY PRE-PASS (§7): one candidate query per pool for the whole
  // cart, and the pool's verdict written over each mystery line's (empty)
  // component availability.
  const mysteryCtxs = await resolveCartMystery(c.env.DB, compositionRows, resolvedBundles);
  // Scheduled special offers on the ORDINARY lines — one chunked read for the
  // whole cart. The same `offer_windows` row a bundle uses, on the same
  // subject key, resolved by the same function the card and the door use.
  // A store with no 0060 has no offer window and no offer limit, so every
  // line prices at the ladder price — which is the price it would get from an
  // empty `offer_windows` anyway. An offer that EXISTS but cannot be read is
  // not absorbed (see `isSchemaMissing`): quoting the ladder price over a live
  // discount would overcharge the customer, and that is worth an error page.
  const lineOffers = await degradeIfSchemaMissing(
    'special offers (migration 0060)',
    () =>
      loadOffers(
        c.env.DB,
        // A gift line looks up no offer (S8): no window can price or refuse it.
        results
          .filter((r) => r.status === 'active' && String(r.composition ?? '') === '' && !giftEntitlementIdOf(r))
          .map((r) => subjectOf(String(r.id)))
      ),
    new Map<string, OfferView>()
  );
  // A gift line's offer prices nothing: it only says what the gift is worth today, the sale price under a
  // live offer (row 303, `giftShelfUnitIqd`). One read, only when the cart holds a gift.
  const giftRows = results.filter((r) => !!giftEntitlementIdOf(r));
  const giftOffers = giftRows.length
    ? await degradeIfSchemaMissing('special offers (migration 0060)', () => loadOffers(c.env.DB, giftRows.map((r) => subjectOf(String(r.id)))), new Map<string, OfferView>())
    : new Map<string, OfferView>();
  const nowMs = Date.now();
  // A bundle's printers are its COMPONENTS' — the parent row is never in a
  // printer catalog itself — so the home-delivery note fires for a printer
  // bought inside a bundle exactly as it does for one bought alone. One extra
  // query, and only when the cart actually holds a composition line.
  const bundlePrinterIds = resolvedBundles.size
    ? await printerProductIds(
        c.env.DB,
        [...resolvedBundles.values()].flatMap((b) => b.components.map((k) => k.member_product_id))
      )
    : new Set<string>();

  const items = [];
  /**
   * §10 — WHAT THE MEMBERSHIP IS WORTH ON THIS CART, computed HERE.
   *
   * The cart page used to work its own saving out of `regular − applied` per
   * line, which can only ever see the part that fits in a unit price: a
   * quantity limit or a per-order ceiling was invisible there, so the page
   * promised a number the checkout then reduced. One server answer removes
   * the possibility.
   *
   * Composition lines are left out on purpose — a bundle's price is already a
   * composed discount and its components were resolved with the member's own
   * rule inside them.
   */
  const benefitLines: BenefitLineInput[] = [];
  /** The cart line behind each entry of `benefitLines`: the resolver answers in input order. */
  const benefitLineIds: string[] = [];
  /**
   * WHAT THE COUPON RESOLVER MUST KNOW ABOUT A LINE, INTERNAL (never in a JSON answer):
   * already discounted, and the membership saving still to come off it. The same four
   * tests as the checkout's `couponLines` (worker/routes/orders.ts), so the cart can
   * never promise a filament coupon on a line the checkout refuses it on. This map holds
   * what does not depend on the other lines; `couponFactsOver` below adds the membership,
   * which does.
   */
  const couponLineFacts = new Map<string, CouponLineFact>();
  const unavailableDelivery = {
    standard: new Set<string>(),
    personal: new Set<string>(),
  };
  /**
   * «إدارة التوصيل»: which group prices a product, from the product ROW's
   * sections (never the browser's word). A «لا يُوصَّل» group makes standard
   * unavailable for it; personal delivery is cancelled.
   */
  const deliveryProductIds = [
    ...results.map((r) => String(r.id ?? '')),
    ...[...resolvedBundles.values()].flatMap((b) => [String(b.doc.id), ...b.components.map((k) => String(k.doc.id))]),
  ];
  const [deliveryPolicy, deliveryAncestry, defaultGovernorate, placements] = await Promise.all([
    getSetting(c.env.DB, 'deliveryPolicy'),
    ctx.catalogAncestry ? Promise.resolve(ctx.catalogAncestry) : catalogAncestry(c.env.DB),
    c.env.DB.prepare('SELECT governorate FROM addresses WHERE user_id = ? AND is_default = 1 LIMIT 1')
      .bind(user.id)
      .first<{ governorate: string | null }>()
      .then((r) => normalizeGovernorate(r?.governorate))
      .catch(() => ''),
    productCatalogPlacements(c.env.DB, deliveryProductIds),
  ]);
  const deliveryGroupOf = (doc: Pick<ProductDoc, 'id' | 'category_id' | 'sub_category_id'>) =>
    resolveDeliveryGroup(
      {
        product_id: doc.id,
        category_path: [
          ...(ancestryFor(deliveryAncestry, doc.category_id ?? null, doc.sub_category_id ?? null) ?? []),
          ...(placements.get(doc.id) ?? []).flatMap((id) => deliveryAncestry.get(id) ?? [id]),
        ],
        // The owner's printer flag: a printer no group names is priced by the printers group.
        is_printer: printerIds.has(doc.id) || bundlePrinterIds.has(doc.id),
      },
      deliveryPolicy
    );
  const constrainDelivery = (doc: Pick<ProductDoc, 'id' | 'category_id' | 'sub_category_id'>) => {
    if (deliveryGroupOf(doc)?.mode === 'stopped') unavailableDelivery.standard.add(doc.id);
    unavailableDelivery.personal.add(doc.id);
  };
  const singlePart = (doc: Pick<ProductDoc, 'id' | 'category_id' | 'sub_category_id'>) => {
    const group = deliveryGroupOf(doc);
    return {
      delivery_parts: [{ product_id: doc.id, rule_id: group?.id ?? null, units_per_line: 1 }],
      delivery_availability: { standard: group?.mode !== 'stopped', personal: false },
    };
  };
  const unavailableLines: UnavailableCartLine[] = [];
  for (const row of results) {
    // A GIFT LINE, BEFORE the inactive skip: a gift whose product was hidden
    // shows as blocked with its reason instead of vanishing from the cart.
    if (giftEntitlementIdOf(row)) {
      const gift = giftCartItem(row, giftVerdicts.get(String(row.cart_item_id)), {
        ctx,
        view: views.get(String(row.id)),
        isPrinter: printerIds.has(String(row.id ?? '')),
        coarseStock: poolMemberIds.has(String(row.id ?? '')),
        offer: giftOffers.get(offerKey(subjectOf(String(row.id)))) ?? null,
      });
      if (row.status === 'active') constrainDelivery(gift.doc);
      items.push({ ...gift.item, ...singlePart(gift.doc) });
      continue;
    }
    if (row.status !== 'active') {
      // The clean start (DECISIONS row 222, spec addendum A.5): a line a customer may no longer see or
      // buy — hidden, held, or not yet priced in dollars — is no longer dropped silently. It is listed
      // apart, with no price and no old number, and is excluded from every total; the checkout
      // refuses it (409 PRODUCT_CURRENTLY_UNAVAILABLE). The page shows «غير متاح حاليًا — أزله من السلة».
      unavailableLines.push(unavailableCartLine(row, catalogOnlyInCart.has(String(row.cart_item_id))));
      continue;
    }
    const composition = String(row.composition ?? '');
    if (composition !== '') {
      const b = resolvedBundles.get(String(row.cart_item_id));
      if (!b) continue; // the composition rows vanished under us; nothing honest to render
      // Fixed bundles ship their included components; mystery offers expose
      // only the offer row's shipping facts, matching the checkout anti-leak
      // rule in orders.ts.
      if (b.doc.composition === 'mystery') constrainDelivery(b.doc);
      else b.components.filter((k) => k.included).forEach((k) => constrainDelivery(k.doc));
      // The checkout's test on a composition parent: a saving on the bundle is a discount.
      couponLineFacts.set(String(row.cart_item_id), { already_discounted: Number(b.pricing.saving_percent ?? 0) > 0, member_line_discount_iqd: 0 });
      items.push(
        compositionCartItem(row, b, bundlePrinterIds, mysteryCtxs.get(String(row.cart_item_id)), user.locale ?? 'ar', deliveryGroupOf)
      );
      continue;
    }
    const view = views.get(String(row.id));
    const isPrinter = printerIds.has(String(row.id ?? ''));
    const coarseStock = poolMemberIds.has(String(row.id ?? ''));
    const offerView = lineOffers.get(offerKey(subjectOf(String(row.id)))) ?? null;
    const offerCheck = offerEligible(status, offerView, nowMs);
    const offerInput = { view: offerView, eligible: offerCheck.ok, nowMs };
    // Phase 4: a «random» colour that can no longer serve this line is re-picked IN MEMORY by the same rule the
    // add used (nothing is written; the checkout picks again for the order).
    const sel = selectionFromCartRow(randomColourRow(row, view, ctx, (r) => resolveCartLine(r, selectionFromCartRow(r), tier, tierActive, ctx, view, 'prepaid', isPrinter, offerInput)));
    const priced = resolveCartLine(
      row,
      sel,
      tier,
      tierActive,
      ctx,
      view,
      'prepaid',
      isPrinter,
      offerInput
    );
    const { doc, variantLabel, selectionErrors, offerId, colorTag, optionsLabel, servicesClasses } = priced;
    // THE OWNER'S PRINTER DISCOUNT, INSIDE THE UNIT PRICE (phase 4) — the cart's one call point, right after the
    // line is priced, so the coupon facts, the benefits, the unit and every total below read the after price.
    const { resolved, applied: printerDiscount } = applyPrinterDiscount(priced.resolved, printerLineDiscount(ctx.printerServices ?? null, row));
    // PER SKU (DECISIONS row 240): a line whose own SKU has no live V2 price — a colour added after publication,
    // a line saved while its SKU was priced — is never priced from the ladder, which is another SKU's figure.
    // It is listed apart with no number and kept out of every total; the checkout refuses it as well
    // (VARIANT_UNAVAILABLE). PRICE_NOT_AVAILABLE when the customer can ask for that price on the page.
    if (resolved.errors.includes(SKU_STRICT_ERROR)) {
      const ids = sel.optionValueIds ?? [];
      const colour = sel.colorId || null;
      const askable =
        !skuPriced(doc, selectionKey(ids, colour)) && (namesUnpricedChoice(doc, view, ids, colour) || checkSelection(doc, view, ids, colour).ok);
      unavailableLines.push(unavailableCartLine(row, askable));
      continue;
    }
    constrainDelivery(doc);
    // An offer window priced it, or a membership rule set this price below regular.
    // The saving a rule applies at the line joins it below, once the rules have answered.
    couponLineFacts.set(String(row.cart_item_id), {
      already_discounted: (!!offerId && !!offerView?.window) || resolved.applied_iqd < resolved.regular_iqd || !!printerDiscount,
      member_line_discount_iqd: 0,
    });
    benefitLineIds.push(String(row.cart_item_id));
    benefitLines.push({
      product_id: String(row.id),
      category_id: doc.category_id ?? null,
      sub_category_id: doc.sub_category_id ?? null,
      ancestry: ancestryFor(ctx.catalogAncestry, doc.category_id ?? null, doc.sub_category_id ?? null),
      // A printer-discounted line is read like an offer-priced one (D10): the rule sees the price before.
      // Phase 6 (rule C): an anchored printer line bought below the Smart package is read at what it charges
      // (goodsBaseUnitIqd) — both figures move together, so a rule's saving is unchanged. Every other line: 0.
      regular_unit_iqd: benefitRegularUnit(resolved, printerDiscount) - (resolved.applied_iqd - goodsBaseUnitIqd(resolved)),
      applied_unit_iqd: goodsBaseUnitIqd(resolved),
      // Which rule the resolver actually credited — a typed member price or a
      // live offer beats one, and a rule that did not set this price must not
      // be reported as having saved anything.
      applied_rule_id: tier === 'pro' ? resolved.member_rule.pro : resolved.member_rule.prime,
      // D10: a line-applied rule is worked out on the price before a live offer, never on top of it.
      offer_before_unit_iqd: typeof resolved.offer_before_iqd === 'number' ? resolved.offer_before_iqd : null,
      qty: Number(row.qty) || 0,
      tie_key: String(row.cart_item_id),
      // «مهرجان الشتاء»: the winter pack is a fixed price — no membership rule touches it.
      ...(printerDiscount?.fixed_price ? { fixed_price: true } : {}),
    });
    // Would cash on delivery change THIS line's price? Only when the product
    // carries a direct premium this customer pays — the same rule the checkout
    // applies — so the cart explains the cash rule only where it bites.
    const codReprices = sel.transportMethod
      ? resolveCartLine(row, sel, tier, tierActive, ctx, view, 'cod', isPrinter, offerInput).resolved.unit_subtotal_iqd !==
        priced.resolved.unit_subtotal_iqd
      : false;
    // What this exact line can actually be sold as, from the authoritative
    // stock level — not from products.stock when the product tracks elsewhere.
    //
    // 0075 — AND AS THE ORDER TYPE IT WAS STORED WITH. `statedAvailability`
    // applies the same guard the add and patch doors apply, so a pre-order
    // line whose quota filled up is reported against ITS counter instead of
    // being quietly re-described as a direct sale off a shelf the customer
    // never asked about.
    const availability = statedAvailability(
      saleAvailability(doc, {
        optionValueIds: sel.optionValueIds ?? [],
        colorId: sel.colorId || null,
        qty: Number(row.qty) || 1,
        coarseStock,
        transportDefaults: ctx.transportDefaults,
        inventory: view
          ? snapshotFrom(view, {
              stock: doc.stock,
              reserved: Number(row.stock_reserved ?? 0),
              low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
            })
          : undefined,
        links: view?.links,
        // 0073. What the customer CHOSE, falling back to the old inference for a
        // line written before the order type was a field of its own.
        preferredType: sel.fulfillmentType || (sel.transportMethod ? 'pre_order' : null),
        // 0075. The pre-order counter for THIS line's model and route, so a cart
        // line whose quota filled up while it sat there says so before the
        // customer reaches the door.
        capacity: view ? capacityFrom(view, sel.optionValueIds ?? []) : null,
        transportMethod: sel.transportMethod,
      }),
      sel.fulfillmentType,
      sel.transportMethod
    );
    // «سعر تقديري» (migration 0218; docs/SMART_PRICING.md §5.2–5.3): this line's own SKU — the label is read
    // off the product row the price was read with, and a SKU the owner made firm carries none. No statement.
    const estimate = skuEstimated(doc, selectionKey(sel.optionValueIds ?? [], sel.colorId || null));
    items.push({
      id: row.cart_item_id,
      productId: row.id,
      // A hint to request a preview for the selected lines, never a grant.
      ...(row.fulfillment_type !== 'pre_order' && !row.transport_method && isU1Selection(row.id, sel.optionValueIds ?? [], sel.colorId)
        ? { automatic_coupon_candidate: true } : {}),
      slug: row.slug,
      name: row.name,
      name_ar: row.name_ar,
      image: productImageForSelection(doc, {
        optionValueIds: sel.optionValueIds ?? [],
        colorId: sel.colorId || null,
      }, view),
      // docs/ux/COLOUR-QUANTITIES.md §5.2: a colour group's header shows the PRODUCT's own main photo — no
      // selection — and each colour line its own colour once. `image` above is the selection's picture
      // (the colour's photo), which made the group's header the first colour a third time. Additive.
      product_image: productImageForSelection(doc, { optionValueIds: [], colorId: null }, view),
      qty: row.qty,
      option_id: row.option_id,
      color_id: sel.colorId || row.color_id,
      transport_method: row.transport_method,
      // The order type the row states ('' = a legacy row / a product that sells one way), so the page reads it
      // instead of guessing a pre-order from the route (0235 review). Additive.
      fulfillment_type: String(row.fulfillment_type ?? ''),
      warranty_plan_id: row.warranty_plan_id,
      shipping_method_id: row.shipping_method_id, // legacy column, no longer priced
      selling_type: doc.selling_type,
      variantLabel,
      // docs/ux/COLOUR-QUANTITIES.md §4.6 — the colour as its own field, and
      // the label without it. Additive: `variantLabel` above is unchanged.
      color_tag: colorTag,
      options_label: optionsLabel,
      // §3.3/§3.4 display flag — NOT a price, NOT a promise of a gift to the
      // buyer: it marks the line the support-gift program evaluates for the
      // REFERRER after delivery and payment settlement.
      support_gift_eligible: eligibleIds.has(String(row.id ?? '')),
      /** From catalogs.is_printer_catalog — the printer home-delivery note keys off this. */
      is_printer: isPrinter,
      // «خصص طابعتك» (0234): an enrolled printer's offer, its chosen package and
      // what that adds — or `needs_choice` when the line has none yet.
      ...cartServicesView(String(row.id), ctx.printerServices ?? null, servicesClasses, sel, resolved, ctx.winterPack),
      // 0235: a filament-kit line names its printer line and kit (its quantity follows the printer); 0242: an
      // add-on line its add-on; both say who picked the colour and the owner's discount inside the unit price.
      ...attachedLineView(row, printerDiscount),
      /** Cash on delivery would change this pre-order line's price (it carries
       *  a direct premium this customer pays). False on a direct line and on a
       *  pre-order line with no premium — the cart says nothing there. */
      cod_reprices: codReprices,
      // Legacy field kept for existing UI: the full per-unit amount. The cart
      // prices a pre-order line as PREPAID (its configured pre-order price);
      // the checkout quote re-prices it once a payment method is chosen.
      unit_price_iqd: resolved.unit_subtotal_iqd,
      // The same unit in the shop's dollars (DECISIONS row 248), where it has a dollar base.
      ...(isUsdCents(resolved.unit_subtotal_usd_cents) ? { unit_price_usd_cents: resolved.unit_subtotal_usd_cents } : {}),
      breakdown: publicBreakdown(resolved, { estimate }),
      // Phase 6 (rule C): present ONLY on an anchored printer line bought below the Smart package — what a
      // coupon and the goods thresholds read for it (it charges less than its catalogue price).
      ...(goodsBaseUnitIqd(resolved) < resolved.applied_iqd ? { goods_base_unit_iqd: goodsBaseUnitIqd(resolved) } : {}),
      // «سعر تقديري»: the line's price is an estimate (its chip) — only when true, never a figure or a source.
      ...(estimate ? { price_estimate: true as const } : {}),
      // Legacy field: the base row. `availability.stock` is the authoritative
      // figure for THIS selection. Null for a mystery-pool member — the cart
      // is a customer payload like any other (§8.2 row 18).
      stock: coarseStock ? null : row.stock,
      low_stock_threshold: coarseStock ? null : ((row.low_stock_threshold as number | null) ?? null),
      availability: customerAvailability(availability),
      selection_errors: selectionErrors,
      option_value_ids: sel.optionValueIds ?? [],
      relations: publicRelations(view ?? EMPTY_RELATIONS, coarseStock),
      options: doc.options.filter((o) => o.active).map(publicOption).map((o) => coarseLevel(o, coarseStock)),
      colors: doc.colors.filter((col) => col.active).map(publicColor).map((col) => coarseLevel(col, coarseStock)),
      // The extended-warranty options for THIS line, each with its fee already
      // resolved against the line's regular price (a percent plan) and the
      // total it yields — what the cart's "Extended Warranty" disclosure
      // shows before the customer picks one. Printers only; the cart refuses
      // a plan on anything else (WARRANTY_NOT_PRINTER).
      // A printer enrolled in the PUBLISHED printer services sells those instead — never the legacy plans
      // (DECISIONS rows 339, 358; the product page hides them the same way, `productEnrolled`).
      warranty_plans: productEnrolled(ctx.printerServices ?? null, { id: String(row.id), condition: doc.condition })
        ? []
        : pricedPlans(doc.warranty_plans, resolved.regular_iqd, doc.warranty_base_months, isPrinter),
      // Which routes exist — never their commission (V2-0, C5).
      preorder_transports: publicPreorderRoutes(doc.preorder_transports),
      shipping_methods: safeParse(row.shipping_methods, []), // legacy UI compatibility
      ...singlePart(doc),
    });
  }
  /**
   * The same resolver the checkout runs, over the cart as it stands. The
   * delivery half is answered PER METHOD rather than for one chosen method,
   * because the cart is where a customer is still deciding — "free with
   * standard delivery" is the sentence that belongs on this screen.
   */
  const merchandise = benefitLines.reduce((n, l) => n + l.applied_unit_iqd * l.qty, 0);
  const membership = ctx.benefitStatus
    ? (() => {
        const resolvedBenefits = resolveMembershipBenefits({
          rules: ctx.benefitRules,
          status: ctx.benefitStatus!,
          lines: benefitLines,
          shippingBasisIqd: merchandise,
          deliveryMethod: null,
          nowIso: ctx.nowIso,
        });
        const perMethod = (['standard', 'personal'] as const).map((method) => ({
          method,
          ...resolveOrderBenefits({
            rules: ctx.benefitRules,
            status: ctx.benefitStatus!,
            shippingBasisIqd: merchandise,
            deliveryMethod: method,
            nowIso: ctx.nowIso,
          }).shipping,
        }));
        return {
          tier: ctx.benefitStatus!.tier,
          active: ctx.benefitStatus!.active,
          /** The saving already inside the unit prices above, plus the part
           *  the checkout takes off the order — named apart so the page can
           *  show a line total that adds up. */
          discount_total_iqd: resolvedBenefits.discount_total_iqd,
          order_discount_iqd: resolvedBenefits.line_discount_iqd,
          merchandise_iqd: Math.max(0, merchandise - resolvedBenefits.line_discount_iqd),
          lines: resolvedBenefits.lines,
          free_shipping: perMethod,
          cod_tax_exempt: resolvedBenefits.tax.cod_exempt,
        };
      })()
    : null;

  /**
   * THE MEMBERSHIP OVER THE LINES BEING BOUGHT. A rule's quantity limit, per-order ceiling and
   * minimum belong to the ORDER, and the order is the ticked lines: the checkout resolves them
   * over exactly those, so the same must be done here, or a line the whole cart's budget passed
   * over reads as free for a coupon the checkout then refuses (and the other way round).
   */
  const couponFactsOver = (ticked: ReadonlySet<string>): ReadonlyMap<string, CouponLineFact> => {
    const facts = new Map([...couponLineFacts].map(([id, fact]) => [id, { ...fact }]));
    if (!ctx.benefitStatus) return facts;
    const picked = benefitLines.flatMap((line, i) => (ticked.has(benefitLineIds[i]) ? [{ id: benefitLineIds[i], line }] : []));
    resolveProductBenefits({ rules: ctx.benefitRules, status: ctx.benefitStatus, lines: picked.map((p) => p.line), nowIso: ctx.nowIso }).lines.forEach((member, i) => {
      const fact = facts.get(picked[i].id);
      if (!fact) return;
      if (member.applied_at === 'line') fact.member_line_discount_iqd = member.total_iqd;
      if (member.total_iqd > 0) fact.already_discounted = true;
    });
    return facts;
  };

  /**
   * WHAT THIS CUSTOMER IS CHARGED FOR DELIVERY ON GOODS OF THIS VALUE: the fee, less what their
   * membership waives on them (standard delivery at the default address: what the page's estimate
   * prices). The tests are the final quote's (`quoteShipping`): PRO at the approved default address,
   * PREMIUM anywhere, and the rule's own line, which the coupons can push the goods under. PREMIUM's
   * line is tested after the points as well (§5): the customer's own toggle, if they switched it on.
   */
  const memberFeeAt = (feeIqd: number, goodsIqd: number, pointsIqd: number): number => {
    const member = ctx.benefitStatus;
    if (!member) return feeIqd;
    const entitled = shippingEntitlementContext(member);
    const holds = member.tier === 'pro' ? entitled.proShippingEntitled && atApprovedDefault : member.tier === 'prime' && entitled.premiumShippingEntitled;
    if (!holds) return feeIqd;
    const basis = member.tier === 'prime' ? Math.max(0, goodsIqd - pointsIqd) : goodsIqd;
    const { shipping } = resolveOrderBenefits({ rules: ctx.benefitRules, status: member, shippingBasisIqd: basis, deliveryMethod: 'standard', nowIso: ctx.nowIso });
    return shippingAfterBenefit(feeIqd, shipping).paid_iqd;
  };

  // 0235: the printer's membership choice and each printer line's kit.
  const printer_extras = await cartPrinterExtras(c, items as Array<Record<string, unknown>>, ctx.printerServices ?? null, ctx.winterPack);
  return {
    items,
    unavailable_lines: unavailableLines,
    tier,
    tierActive,
    membership,
    printer_extras,
    couponFactsOver,
    memberFeeAt,
    delivery_methods: {
      standard: { available: unavailableDelivery.standard.size === 0, unavailable_product_ids: [...unavailableDelivery.standard] },
      personal: { available: unavailableDelivery.personal.size === 0, unavailable_product_ids: [...unavailableDelivery.personal] },
      pickup: { available: true, unavailable_product_ids: [] as string[] },
    },
    /**
     * The cart page's delivery ESTIMATE inputs (the checkout quote stays the
     * authority): the default after the default address's governorate, and
     * every group the lines' `delivery_parts` can name.
     */
    delivery_tariff: deliveryTariffFor(deliveryPolicy, defaultGovernorate),
  };
}

/** What `loadCart` knows about a line that its JSON never says: see `couponFactsOver` there. */
export interface CouponLineFact {
  already_discounted: boolean;
  member_line_discount_iqd: number;
}

/** A cart line as the coupon lines read it. */
interface CartCouponItem {
  id?: unknown;
  kind?: unknown;
  productId?: unknown;
  qty?: unknown;
  unit_price_iqd?: unknown;
  option_value_ids?: unknown;
  color_id?: unknown;
  transport_method?: unknown;
  breakdown?: { applied_iqd?: unknown } | null;
  /** Phase 6 (rule C): only on an anchored printer line bought below the Smart package — the unit a discount may read. */
  goods_base_unit_iqd?: unknown;
  /** 0235: a filament-kit line's kit (a winter pack's id makes the line coupon-exempt). */
  kit_line?: { kit_id?: unknown } | null;
}

/** The ticked line ids a request names: a list (a body) or comma-separated (a query). */
function itemIdsFrom(raw: unknown): ReadonlySet<string> {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return new Set(list.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 200));
}

/** The ticked lines. An id not in the cart is ignored; none (absent, empty, or all unknown) means every line. */
function tickedLines(items: readonly CartCouponItem[], ids: ReadonlySet<string>): CartCouponItem[] {
  const picked = items.filter((it) => ids.has(String(it.id ?? '')));
  return picked.length > 0 ? picked : [...items];
}

/** The page's delivery estimate, whole dinars 0…10,000,000. Anything else: the fee is pending (null). */
function deliveryEstimateFrom(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000 ? n : null;
}

/**
 * THE ONE BUILDER OF A CART'S COUPON LINES, for the code check and the coupons read,
 * so the two can never differ. A price here is the line's goods price as the checkout
 * reads it, and what `loadCart` learned about each line is what the checkout's
 * `couponLines` works out: offers, membership prices and bundle savings are discounts.
 * The membership is resolved over THESE lines, the ones being bought.
 */
async function cartCouponLines(
  db: D1Database,
  views: readonly CartCouponItem[],
  factsOver: (ticked: ReadonlySet<string>) => ReadonlyMap<string, CouponLineFact>
) {
  const lineFacts = factsOver(new Set(views.map((it) => String(it.id ?? ''))));
  const [facts, ancestry] = await Promise.all([
    productCouponFacts(db, views.map((it) => String(it.productId ?? ''))),
    catalogAncestry(db),
  ]);
  const preorder = views.some((it) => typeof it.transport_method === 'string' && it.transport_method !== '');
  return couponLinesOf(
    views.map((it) => {
      const fact = lineFacts.get(String(it.id ?? ''));
      return {
        id: String(it.id ?? ''),
        product_id: String(it.productId ?? ''),
        option_value_ids: Array.isArray(it.option_value_ids) ? it.option_value_ids.map(String) : [],
        color_id: String(it.color_id ?? ''),
        qty: Number(it.qty) || 0,
        applied_iqd: Number(it.goods_base_unit_iqd ?? it.breakdown?.applied_iqd ?? it.unit_price_iqd ?? 0) || 0,
        transport_method: String(it.transport_method ?? ''),
        is_parent: it.kind === 'bundle' || it.kind === 'mystery',
        is_component: false,
        is_gift: it.kind === 'gift',
        // «مهرجان الشتاء»: the winter pack's fixed 21,000 a spool — no coupon takes anything off it.
        is_fixed_price: winterPackSize(it.kit_line?.kit_id) !== null,
        member_line_discount_iqd: fact?.member_line_discount_iqd ?? 0,
        already_discounted: fact?.already_discounted ?? false,
        tie_key: String(it.id ?? ''),
      };
    }),
    facts,
    ancestry,
    preorder ? 'pre_order' : 'direct_sale'
  );
}

type CartCareItem = CartCouponItem & { kit_line?: unknown; addon_line?: unknown };

/**
 * THE CART'S LEVO CARE PART OFFERS (phase 5): each live offer of this customer whose product has an eligible
 * line here, with what it takes off ONE unit. Eligible = an ordinary line: never a kit or add-on attached to a
 * printer, a bundle / mystery offer, or a gift — the same lines the checkout leaves out. [] when he has none
 * (one small read) and on a database without 0243.
 */
async function cartCareOffers(
  db: D1Database,
  offers: readonly LiveCareOffer[],
  items: readonly CartCareItem[],
  factsOver: (ticked: ReadonlySet<string>) => ReadonlyMap<string, CouponLineFact>
) {
  if (!offers.length) return [];
  const wanted = new Set(offers.map((o) => o.product_id));
  const eligible = items.filter(
    (it) => wanted.has(String(it.productId ?? '')) && !it.kit_line && !it.addon_line && it.kind !== 'bundle' && it.kind !== 'mystery' && it.kind !== 'gift'
  );
  if (!eligible.length) return [];
  // Every line of the cart prices the membership's line saving; only the eligible ones may take an offer.
  const lines = await cartCouponLines(db, items, factsOver);
  const ids = new Set(eligible.map((it) => String(it.id ?? '')));
  return allocateCareOffers(
    offers,
    lines.filter((l) => ids.has(l.line_id)).map((l) => ({
      line_id: l.line_id, tie_key: l.tie_key ?? l.line_id, product_id: l.product_id, qty: l.qty, unit_goods_iqd: l.unit_goods_iqd, taken_iqd: 0,
    }))
  ).map((o) => ({
    grant_id: o.grant_id, claim_id: o.claim_id, product_id: o.product_id, cart_item_id: o.cart_item_id,
    discount_pct: o.discount_pct, discount_iqd: o.discount_iqd, expires_at: o.expires_at,
  }));
}

/** The goods a free-delivery line is tested on: the prices, less what the membership takes at the line. A gift pays nothing. */
function cartGoodsBasis(views: readonly CartCouponItem[], factsOver: (ticked: ReadonlySet<string>) => ReadonlyMap<string, CouponLineFact>): number {
  const facts = factsOver(new Set(views.map((it) => String(it.id ?? ''))));
  const goods = views.reduce((sum, it) => {
    if (it.kind === 'gift') return sum;
    const applied = Number(it.goods_base_unit_iqd ?? it.breakdown?.applied_iqd ?? it.unit_price_iqd ?? 0) || 0;
    return sum + applied * (Number(it.qty) || 0) - (facts.get(String(it.id ?? ''))?.member_line_discount_iqd ?? 0);
  }, 0);
  return Math.max(0, goods);
}

/**
 * Is this promo code real, and may THIS customer use it?
 *
 * WHY IT LIVES ON THE CART AND NOT ON THE QUOTE. The final discount depends
 * on the payable total, which needs an address and a delivery method the
 * customer has not chosen yet while they are still looking at their cart. The
 * checkout quote stays the authority on the AMOUNT. This answers the question
 * the cart can actually ask — does the code exist, is it live, is it for my
 * tier, have I used it up — against the merchandise total the SERVER computes
 * from the cart rows, never a number the browser sent.
 *
 * Delivery is deliberately excluded from that total, so a code whose minimum
 * this cart only clears once delivery is added reads as "minimum not met"
 * here rather than being promised and then refused at checkout.
 *
 * The cart also shows an accepted code where it lands (DECISIONS row 298): it may
 * name the ticked lines (`item_ids`) and its delivery estimate (`delivery_iqd`), and
 * a valid answer says what the code takes from each line and from the delivery.
 *
 * It redeems nothing, and it says nothing about a code the customer did not
 * type: the minimum spend is only returned for a code that exists and is
 * live, because returning it for one that does not would confirm which codes
 * are real to anyone guessing.
 */
cartRoutes.post('/coupon-check', async (c) => {
  await rateLimit(c, 'coupon_check', 30, 300);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const code = body.automatic === true ? '' : str(body.code, 'code', { max: 60 });

  const { items, couponFactsOver } = await loadCart(c);
  if (items.length === 0) throw badRequest('Your cart is empty', 'CART_EMPTY');
  // The ticked lines, when the page names them; every line otherwise.
  const views = tickedLines(items as unknown as CartCouponItem[], itemIdsFrom(body.item_ids));
  const merchandise = views.reduce((sum, it) => sum + Number(it.unit_price_iqd ?? 0) * Number(it.qty ?? 0), 0);

  // The same resolver the checkout runs, over the cart's own lines: what a
  // scoped code names, on the goods alone. Without the page's delivery estimate
  // a delivery code is valid here and worth what the checkout says.
  const lines = await cartCouponLines(c.env.DB, views, couponFactsOver);
  const delivery = deliveryEstimateFrom(body.delivery_iqd);
  const ctx = { delivery_method: null, delivery_iqd: delivery ?? 0 };
  const target = { lines, ctx, deliveryPending: delivery === null };
  const check = body.automatic === true
    ? await automaticCoupon(c.env.DB, user.id, merchandise, target)
    : await validateCoupon(c.env, user.id, code, merchandise, target);
  if (!check) return c.json({ success: true, valid: false, reason: 'CODE_NOT_FOUND' });
  if (!check.ok) {
    // ONE ANSWER FOR EVERY CODE THIS CUSTOMER CANNOT SEE (offers B4): the
    // minimum and the tier come from `validateCoupon` itself, and only for a
    // live code that is theirs to use — never from a second look-up that
    // would tell a stranger's personal code apart from one that does not exist.
    return c.json({
      success: true,
      valid: false,
      reason: check.reason ?? 'COUPON_INVALID',
      min_total_iqd: check.min_total_iqd ?? null,
      tier_required: check.tier_required ?? null,
      cart_total_iqd: merchandise,
      // Only for this customer's own reward code: the page forgets one that opens nothing.
      ...(check.reward_code ? { reward_code: true } : {}),
    });
  }
  // What the code does to these lines, for the cart to show it where it lands. A
  // trade-in credit (payment in kind) has no lines: the checkout caps it at one unit
  // of its own line, so only the box's estimate names it here.
  const allocation = check.pool?.allocation ?? check.allocation ?? null;
  return c.json({
    success: true,
    valid: true,
    code: check.code,
    // An ESTIMATE on the goods only, and named for what it is. The checkout
    // quote is the authority and adds any delivery part. A delivery code has
    // no goods part, so it carries no figure here rather than a misleading 0.
    ...(check.discount_iqd ? { estimated_discount_iqd: check.discount_iqd } : {}),
    cart_total_iqd: merchandise,
    lines: allocation?.lines ?? [],
    merchandise_iqd: allocation?.merchandise_iqd ?? 0,
    delivery_iqd: allocation?.delivery_iqd ?? 0,
    pool: !!check.pool,
    pool_count: check.pool ? couponPoolFacts(check.pool.coupons, lines, ctx, { deliveryPending: delivery === null }).count : 0,
  });
});

/**
 * THE CUSTOMER'S REWARD COUPONS ON THIS CART (owner, 2026-11-05: «from user side
 * with apply on cart product»; DECISIONS row 298): what each takes off these lines,
 * and why not when it takes nothing. A preview: it spends nothing, and the checkout
 * quote stays the authority.
 *
 *   ?item_ids=a,b       the ticked lines; an id not in the cart is ignored, and none
 *                       means every line.
 *   ?delivery_iqd=5000  the delivery estimate the page already shows, whole dinars.
 *                       Absent, empty or invalid: the fee is pending, so a delivery
 *                       coupon waits. The cart's estimate is the raw fee, so the
 *                       member's free-delivery line is tested here, on the goods
 *                       after the coupons: a coupon that brings the fee back says so,
 *                       and one that saves nothing is not offered.
 *   ?delivery_final=1   the fee is a quote's, every waiver already in it (the checkout).
 *   ?points_iqd=3000    the points the customer has switched on: PREMIUM's line is tested
 *                       after them.
 *
 * A CUSTOMER WHO HOLDS NO COUPON COSTS ONE QUERY. The pool is read first and an empty
 * pool answers at once: no limiter write and no `loadCart`, on a read every cart
 * view makes. Before 0220/0225 it answers the same, with `installed: false`.
 */
cartRoutes.get('/reward-coupons', async (c) => {
  const user = c.get('user')!;
  const db = c.env.DB;
  const nowIso = new Date().toISOString();
  const answer = (installed: boolean, coupons: unknown[], preview: unknown) =>
    c.json({ success: true, installed, server_time: nowIso, coupons, preview });

  let pool: Awaited<ReturnType<typeof livePool>>;
  try {
    pool = await livePool(db, user.id, nowIso);
  } catch (e) {
    if (isSchemaMissing(e)) return answer(false, [], null);
    throw e;
  }
  if (pool.length === 0) return answer(true, [], null);

  await rateLimit(c, 'cart_reward_coupons', 120, 300);
  const { items, couponFactsOver, memberFeeAt, tier } = await loadCart(c);
  const views = tickedLines(items as unknown as CartCouponItem[], itemIdsFrom(c.req.query('item_ids')));
  const lines = await cartCouponLines(db, views, couponFactsOver);
  const delivery = deliveryEstimateFrom(c.req.query('delivery_iqd'));
  const deliveryPending = delivery === null;
  const feeIsFinal = c.req.query('delivery_final') === '1';
  const points = deliveryEstimateFrom(c.req.query('points_iqd')) ?? 0;
  const goodsIqd = cartGoodsBasis(views, couponFactsOver);
  // The owner can test PRO's line on the goods before the coupons (`threshold_basis`): then no coupon can bring its fee back.
  const proBeforeCoupon = tier === 'pro' && !feeIsFinal && (await getSetting(db, 'shippingPolicy') as { threshold_basis?: unknown } | null)?.threshold_basis === 'merchandise_before_coupon';
  const { allocation, facts, code, count, fee_back_iqd, net_iqd, no_gain } = couponPoolOffer(
    pool,
    lines,
    { delivery_method: null, delivery_iqd: delivery ?? 0 },
    { deliveryPending, goodsIqd, feeAt: (goods) => (feeIsFinal ? delivery ?? 0 : memberFeeAt(delivery ?? 0, proBeforeCoupon ? goodsIqd : goods, points)) }
  );

  const grants = await grantViewsOfCoupons(db, pool.map((p) => p.coupon_id), nowIso);
  const stateOf = new Map(facts.map((f) => [f.coupon_id, f.state]));
  const targets = await couponTargets(db, pool.flatMap((p) => {
    const grant = grants.get(p.coupon_id);
    return grant && stateOf.get(p.coupon_id) === 'no_target' ? [grant] : [];
  }));
  const coupons = facts.flatMap((f) => {
    const g = grants.get(f.coupon_id);
    if (!g) return [];
    return [
      {
        id: g.id,
        code: f.code,
        kind: g.kind,
        percent: g.percent,
        amount_iqd: g.amount_iqd,
        min_total_iqd: g.min_total_iqd,
        max_discount_iqd: g.max_discount_iqd,
        max_quantity: g.max_quantity,
        on_offer: g.on_offer,
        expires_at: g.expires_at,
        printer: g.printer,
        take_iqd: f.take_iqd,
        lines: f.lines,
        state: f.state,
        short_of_iqd: f.short_of_iqd,
        ...(targets.has(g.id) ? { targets: targets.get(g.id) } : {}),
      },
    ];
  });
  const opens = !no_gain && (allocation.total_iqd > 0 || allocation.delivery_waiting);
  return answer(
    true,
    coupons,
    opens
      ? {
          code,
          count,
          merchandise_iqd: allocation.merchandise_iqd,
          delivery_iqd: allocation.delivery_iqd,
          total_iqd: allocation.total_iqd,
          // What it takes is not always what it saves: it can bring the delivery fee back.
          fee_back_iqd,
          net_iqd,
          lines: allocation.lines,
          goods_after_discount_iqd: allocation.goods_after_discount_iqd,
          blocked_min_total_iqd: allocation.blocked_min_total_iqd,
          short_of_iqd: allocation.blocked_min_total_iqd === null ? 0 : Math.max(0, allocation.blocked_min_total_iqd - allocation.goods_after_discount_iqd),
          delivery_waiting: allocation.delivery_waiting,
        }
      : null
  );
});

cartRoutes.get('/', async (c) => {
  const user = c.get('user')!;
  // `loadCart` prices the PLATFORM lines — it joins `products`, so a store
  // line never appears in `items`. The scope and the badge count therefore
  // come from EVERY line of the user (B1): computed from `items` alone, a cart
  // holding only a store's goods answered `scope: null`, the cart page never
  // rendered the store cart — the only way to /store-checkout — and the badge
  // was reset to 0 over a full cart.
  const readLines = c.env.DB
    .prepare('SELECT seller_type, merchant_id, store_id, qty FROM cart_items WHERE user_id = ? ORDER BY created_at, id')
    .bind(user.id)
    .all<{ seller_type: string; merchant_id: string | null; store_id: string | null; qty: number }>();
  // Only the full cart page requests this projection. For a community cart,
  // skip platform pricing altogether and send the priced groups in one trip.
  if (c.req.query('view') === 'cart') {
    const { results } = await readLines;
    if (results.length && results.every((l) => l.seller_type === 'merchant')) {
      const merchant = await loadMerchantCart(c);
      return c.json({ success: true, items: [], scope: merchant.scope, merchant,
        item_count: merchant.items.reduce((n, line) => n + line.qty, 0) });
    }
  }
  const [{ items, unavailable_lines, tier, tierActive, delivery_methods, delivery_tariff, membership, printer_extras, couponFactsOver }, liveOffers, allLines] = await Promise.all([
    loadCart(c),
    // Phase 5: the customer's live Levo Care part offers, read beside the cart (no extra round trip). FAIL OPEN:
    // a Care read must never break the cart — any error here is logged and the cart answers without offers.
    spendableCareOffers(c.env.DB, user.id).catch((e: unknown) => {
      console.error('cart: Levo Care part offers not read', e instanceof Error ? e.message : String(e));
      return [] as LiveCareOffer[];
    }),
    readLines,
  ]);
  const lines = allLines.results ?? [];
  const merchantUnits = lines
    .filter((l) => l.seller_type === 'merchant')
    .reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const platformUnits = (items as Array<{ qty?: unknown }>).reduce((n, it) => n + (Number(it.qty) || 0), 0);
  // §1: the type the cart is locked to, so the storefront can say so before
  // the customer discovers it by being refused. null = empty, so any type may
  // still be started.
  const shippingType = cartShippingType(items as Array<{ transport_method?: unknown }>);
  // Phase 5 (0243; DECISIONS row 358): the customer's live Levo Care part offers that land on a line of this
  // cart — the same arithmetic the quote and the order apply (`allocateCareOffers`). Display only: the cart
  // prints no total with coupons, and the checkout quote is the authority.
  const careOffers = await cartCareOffers(c.env.DB, liveOffers, items as CartCareItem[], couponFactsOver).catch((e: unknown) => {
    console.error('cart: Levo Care part offers not applied', e instanceof Error ? e.message : String(e));
    return [];
  });
  // WHOSE CART THIS IS, answered from the rows already in hand.
  //
  // The page used to ask `/cart/scope` in a second request — the same table,
  // the same user, for columns this handler had already read — and could not
  // decide which cart screen to render until it landed. That is a whole extra
  // round trip on the critical path, and a visible two-stage flash for a
  // merchant cart: the platform cart rendered first, then swapped.
  //
  // `/cart/scope` stays exactly as it is: it also resolves the STORE, which
  // this response has no business carrying.
  return c.json({
    success: true,
    items,
    // The clean start (spec addendum A.5): lines whose product is not for sale now — names and ids only.
    unavailable_lines,
    tier,
    tierActive,
    // §10: the server's own answer about what this membership saved, so the
    // page states it instead of subtracting two numbers and hoping.
    membership,
    // 0235: the membership chosen with a printer (its order quote, or the refusal) — kits ride on the lines.
    printer_extras,
    care_offers: careOffers,
    // «سعر تقديري» (docs/SMART_PRICING.md §5.3): `has_estimates: true` when a line is an estimate — absent otherwise.
    ...cartEstimateFlag(items),
    delivery_methods,
    delivery_tariff,
    shipping_type: shippingType,
    scope: cartSellerScope(lines),
    /**
     * Every unit in the cart, from either seller — what the badge shows.
     * `items` alone is the platform half, and counting it zeroed the badge
     * over a store cart (src/lib/cartCount.ts prefers this field).
     */
    item_count: platformUnits + merchantUnits,
  });
});

/**
 * ONE SHIPPING TYPE PER CART, and ONE SELLER PER CART — the two rules every
 * add path obeys, held in one function so a bundle line cannot slip past
 * either of them.
 *
 * Direct, air, sea and land are four different journeys with four different
 * timelines and four different tracking paths, and a basket holding two of
 * them has no honest delivery date to show. The first item decides; a mismatch
 * is refused with both types named, so the client can offer the only two real
 * ways out (empty the cart and start this type, or keep what is there).
 *
 * `replaceCart: true` is that first choice arriving as one request: the caller
 * has already confirmed, and doing it in a single call means a cart can never
 * be left emptied with nothing added because the second request failed.
 *
 * THE EMPTYING IS RETURNED, NOT RUN (B15). It used to be a `DELETE` of its
 * own, executed here — before the caller had written anything — so a refusal
 * or a failure after this point (a racing store add refused by the 0114
 * trigger, a transient D1 error) left the customer's cart emptied with nothing
 * added, the one outcome the comment above promised could not happen. The
 * caller now runs these statements IN THE SAME BATCH as its insert: the cart
 * is emptied exactly when the new line lands, or not at all.
 */
async function enforceCartScope(
  c: Context<AppContext>,
  incomingType: ShippingType,
  replaceCart: boolean
): Promise<D1PreparedStatement[]> {
  const user = c.get('user')!;
  const { results: existingLines } = await c.env.DB
    .prepare('SELECT transport_method, seller_type, merchant_id, store_id FROM cart_items WHERE user_id = ?')
    .bind(user.id)
    .all<{ transport_method: string; seller_type: string; merchant_id: string | null; store_id: string | null }>();
  const currentType = cartShippingType(existingLines);
  const emptyCart = c.env.DB.prepare('DELETE FROM cart_items WHERE user_id = ?').bind(user.id);

  // This is a Levonis product; if the cart is currently a merchant's, the two
  // cannot settle as one order — different fulfilment, different commission,
  // different party responsible. Refused the same way whether or not the
  // client showed the customer a dialogue first.
  const sellerClash = sellerConflict(existingLines as SellerLine[], PLATFORM_SCOPE);
  if (sellerClash && !replaceCart) throw await sellerConflictRefusal(c, PLATFORM_SCOPE, 'LEVONIS');
  if (sellerClash && replaceCart) return [emptyCart];

  if (currentType !== null && currentType !== incomingType) {
    if (!replaceCart) {
      throw badRequest(
        'Your cart holds items with a different shipping type. It must be emptied to add this one.',
        'CART_SHIPPING_CONFLICT',
        { cart_shipping_type: currentType, incoming_shipping_type: incomingType }
      );
    }
    return [emptyCart];
  }
  return [];
}

/**
 * The 400 CART_SELLER_CONFLICT, naming BOTH shops, built from the cart as it
 * is NOW — for the read-then-decide refusal and for the 0114 trigger's, so
 * a customer cannot tell which of the two stopped them and never needs to.
 */
async function sellerConflictRefusal(
  c: Context<AppContext>,
  incoming: SellerScope,
  incomingName: string
): Promise<HttpError> {
  const user = c.get('user')!;
  const { results: lines } = await c.env.DB
    .prepare('SELECT seller_type, merchant_id, store_id FROM cart_items WHERE user_id = ? ORDER BY created_at, id')
    .bind(user.id)
    .all<SellerLine>();
  // A clash the read cannot see any more (the other line was removed in the
  // meantime) is still reported as what it was: another seller got there first.
  const clash = sellerConflict(lines, incoming) ?? { current: cartSellerScope(lines) ?? incoming, incoming };
  const currentName =
    clash.current.seller_type === 'levonis'
      ? 'LEVONIS'
      : clash.current.merchant_id
        ? ((await c.env.DB.prepare('SELECT name FROM community_merchants WHERE id = ?')
            .bind(clash.current.merchant_id)
            .first<{ name: string }>())?.name ?? null)
        : null;
  return badRequest(
    incoming.seller_type === 'levonis'
      ? 'Your cart holds items from another store. Empty it to shop from LEVONIS.'
      : 'Your cart holds items from a different seller. Empty it to shop from this store.',
    CART_SELLER_CONFLICT,
    conflictDetails(clash, { current: currentName, incoming: incomingName })
  );
}

function parseTransportMethod(v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  return oneOf(v, 'transportMethod', ['air', 'sea', 'land'] as const);
}

/**
 * 0073. THE ORDER TYPE, AS AN INDEPENDENT ANSWER.
 *
 * Absent means "not stated", which is what every client sent before this
 * existed — the resolver then infers it exactly as it always did. Only a word
 * it actually knows is accepted; anything else is a bad request rather than a
 * silent fallback, because guessing here would sell the wrong thing.
 */
export function parseFulfillmentType(v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  return oneOf(v, 'fulfillmentType', ['direct_sale', 'pre_order'] as const);
}

/**
 * ADD ONE BUNDLE LINE (§5.1, §5.2, §6.1).
 *
 * The client sends the bundle's product id, a quantity, a transport method for
 * a pre-order bundle and — only where the admin allows a choice — a
 * `bundleChoices[]` array of ids. A price, a component total, a saving, a
 * discount, a stock number, a membership flag, a composition key, the component
 * LIST, a pool, a weight or a drawn item in that body is IGNORED: none of them
 * is read here, and the server owns every one of them.
 *
 * The line is an ORDINARY `cart_items` row whose `option_id` carries the
 * server-computed `compositionKey`. The partial `idx_cart_levonis_line` also
 * includes canonical option_value_ids JSON (0082), so ordinary products
 * distinguish every group while composition keys still distinguish choices.
 * Two bundles with different colours are two lines; two with identical choices
 * merge into one line at qty 2.
 *
 * The upsert and the `cart_bundle_choices` rows go in ONE batch, so a line can
 * never exist without the composition that explains it.
 */
async function addCompositionLine(
  c: Context<AppContext>,
  product: Record<string, unknown>,
  qty: number,
  transportMethod: string,
  body: Record<string, unknown>
) {
  const user = c.get('user')!;
  const productId = String(product.id);
  const label = String(product.name_ar || product.name || productId);

  const isMystery = String(product.composition) === 'mystery';

  /**
   * §7.5 AND §15.1 RULE 9: THE COMPOSITION DOORS ARE RATE-LIMITED PER USER.
   *
   * Both sections record the residual enumeration risk as an ACCEPTED BOUND on
   * the basis that this limiter exists — and it did not. `POST /api/cart/items`
   * and `PATCH /api/cart/items/:id` were unlimited, and removing a mystery line
   * and re-adding it writes a fresh `randomSeedHex()` and therefore a fresh
   * draw. On its own that is harmless; combined with any availability oracle it
   * turned a deterministic seed into a free, unbounded grinder for a favourable
   * roll, which is exactly the property §7.3 says the seed alone cannot
   * protect. The bound is the one the contract names, under the name it names.
   */
  await rateLimit(c, 'composition_quote', 60, 300);

  const [{ tier, active: tierActive, status, ctx }, loaded] = await Promise.all([
    cartPricing(c),
    loadBundleComponents(c.env.DB, [productId]),
  ]);
  const components: BundleComponentRow[] = loaded.byBundle.get(productId) ?? [];
  // A MYSTERY offer has no components by design — its contents are drawn, not
  // composed — so the empty list is a fault only for a bundle.
  if (components.length === 0 && !isMystery) {
    throw badRequest(`"${label}" is not available right now`, 'OFFER_INACTIVE');
  }

  // The complete choice set — the admin's pins plus the customer's picks,
  // refused rather than guessed at where one is missing or not permitted. A
  // mystery line has nothing to choose: `bundleChoices` on it is ignored, not
  // echoed (§5.2).
  const choices = isMystery
    ? new Map<string, ComponentChoice>()
    : resolveChoiceSet(components, parseBundleChoices(body.bundleChoices), label);

  const joined = await loadCompositionRows(c.env.DB, [productId]);
  const row = joined.get(productId);
  if (!row) throw notFound('Product not found or unavailable');
  const resolvedMap = await resolveCompositionLines(
    c.env.DB,
    // The route the customer is asking for, so the door judges the counter it
    // is about to spend rather than the shared pool.
    [{ key: productId, row, choices, transportMethod }],
    { tier, tierActive, proPolicy: ctx.proPolicy, transportDefaults: ctx.transportDefaults, status, nowMs: Date.now() }
  );

  // THE MYSTERY PRE-PASS (§7). The pool's verdict replaces the (empty)
  // component list's, so the ONE availability every screen reads is the
  // eligible pool's — the same function the admin preview uses.
  let mysteryCtx: MysteryContext | null = null;
  let familyId = '';
  if (isMystery) {
    const ctxs = await resolveMysteryLines(
      c.env.DB,
      [
        {
          key: productId,
          bundle: resolvedMap.get(productId)!,
          familyId: str(body.mysteryFamilyId, 'mysteryFamilyId', { max: 60, required: false }),
          transportMethod,
          requestedMode: typeof body.mysteryMode === 'string' ? body.mysteryMode : null,
        },
      ],
      Date.now()
    );
    applyMysteryToBundles(ctxs, resolvedMap);
    mysteryCtx = ctxs.get(productId) ?? null;
    familyId = mysteryCtx?.family_id ?? '';
  }
  const b = resolvedMap.get(productId)!;

  // THE DOOR. Everything §6.1 lists, on the server's own resolution: the
  // offer, the schedule, the tier, the price floor, the choices, the shipping
  // type, an opted-in optional component, the per-order cap and the stock.
  const method = isMystery
    ? mysteryCtx?.mode === 'preorder'
      ? transportMethod || 'air'
      : ''
    : resolveLineTransport(b, transportMethod, label);
  try {
    if (mysteryCtx) refuseMystery(mysteryCtx, label);
    refuseComposition(b, qty, label, isMystery ? {} : { transportMethod: method });
    refusePhysicalLines(mysteryCtx ? mysteryPhysicalLines(mysteryCtx, qty) : physicalLines(b, qty));
  } catch (e) {
    // §12's `oos_blocks`: the one fact no table records — that availability
    // refused a purchase. Counted only for a genuine availability refusal, so
    // a membership lock or a schedule does not inflate a stock figure, and
    // never allowed to change the refusal the customer receives.
    if (e instanceof HttpError && OOS_REFUSALS.has(e.code ?? '')) {
      await bumpMetric(c.env.DB, productId, 'oos_blocks');
    }
    throw e;
  }

  const replacing = await enforceCartScope(c, typeForTransport(method), body.replaceCart === true);

  const key = compositionKey(isMystery ? mysteryKeyInput(familyId) : keyInput(choices));
  const identityIds = canonicalOptionValueIds(familyId ? [familyId] : []);
  const identityJson = optionValueIdsJson(identityIds);

  // A MERGE IS AN ADD, AND THE CAP APPLIES TO WHAT THE LINE WILL HOLD. Two
  // adds of the same bundle land on one line (identical choices ⇒ identical
  // key), so the cap is judged against the merged quantity and refused with
  // the number — never clamped afterwards, which would silently rewrite the
  // one number the customer is touching.
  // A cart about to be emptied (`replacing`) holds no line to merge into.
  const merged = replacing.length
    ? null
    : await c.env.DB
        .prepare(
          `SELECT id, qty FROM cart_items
            WHERE user_id = ? AND product_id = ? AND option_id = ? AND option_value_ids = ?
              AND color_id = '' AND shipping_method_id = ''`
        )
        .bind(user.id, productId, key, identityJson)
        .first<{ id: string; qty: number }>();
  if (merged) refuseComposition(b, (Number(merged.qty) || 0) + qty, label);

  const lineId = newId('ci');
  // `draw_salt` is written by the SERVER when a mystery line is created and
  // rewritten never (§1.5): it is the only variable input to the draw seed, and
  // it exists so that no value the client chooses — least of all the checkout
  // idempotency key — can be ground for a favourable roll.
  const salt = isMystery ? randomSeedHex() : '';
  const addMetric = metricStatement(c.env.DB, productId, 'adds');

  // Intentionally no conflict target. Release A must run against 0032's
  // five-column index before 0082, both v1+v2 during the rolling deploy, and
  // 0083's six-column index afterwards. Naming either shape would strand the
  // Worker on one side of that expand/contract boundary.
  try {
    await c.env.DB.batch([
      // The confirmed "empty the cart first", in the same transaction as the
      // line that replaces it (B15).
      ...replacing,
      c.env.DB.prepare(
        `INSERT INTO cart_items (id, user_id, product_id, option_id, option_value_ids, color_id,
                                 shipping_method_id, transport_method, warranty_plan_id, qty, draw_salt)
         VALUES (?, ?, ?, ?, ?, '', '', ?, '', ?, ?)
         ON CONFLICT DO UPDATE SET qty = MIN(${LINE_QTY_MAX}, qty + excluded.qty),
                       transport_method = excluded.transport_method`
      ).bind(lineId, user.id, productId, key, identityJson, method, qty, salt),
      ...cartChoiceStatements(c.env.DB, user.id, productId, key, identityIds, choices),
      // §12's `adds`, in the SAME batch as the line it counts — so a counted add
      // is an add that happened, and a tap costs no extra round trip.
      ...(addMetric ? [addMetric] : []),
    ]);
  } catch (e) {
    // A store line landed between this door's read and its write; the 0114
    // trigger refused the mix inside the statement.
    if (isCartSellerAbort(e)) throw await sellerConflictRefusal(c, PLATFORM_SCOPE, 'LEVONIS');
    throw e;
  }

  const { items, tier: t, tierActive: ta } = await loadCart(c);
  // A bundle or mystery line carries no options and no colour.
  queueCartAddForMeta(c, items, [{ productId, canonical: [], colorId: '', qty }]);
  return c.json({ success: true, items, tier: t, tierActive: ta, ...cartEstimateFlag(items) });
}

/**
 * THE STORED ORDER TYPE SURVIVES THE READ PATH TOO (0075).
 *
 * `saleAvailability` DESCRIBES a product. Its descriptive fallback — no direct
 * sale? then pre-order; no pre-order? then direct sale — is right for a page
 * that has not been told what the buyer wants, and it is what lets a product
 * card still show a buy button. It is wrong for a LINE THAT IS ALREADY IN A
 * BASKET, because that line has an order type already: a stored fact, priced
 * on that basis, that decides which counter it will consume at the door.
 *
 * The add door and the patch door both refuse the fallback through
 * `unusableOrderType`. `GET /api/cart` did not. So when a pre-order line's
 * quota filled up while it sat in the basket, the fallback silently re-typed
 * it: the response came back `mode: "direct_sale"`, `reason: null` and the
 * SHELF's count, the cart screen showed no warning at all, and the `+` button
 * offered to raise the quantity to a number of units that line will never be
 * sold from. The customer found out at the checkout, which re-checks properly.
 *
 * This keeps the line's own order type, names the refusal, and publishes a
 * ceiling of zero — so the counter a client reads (`preorder.capacity` for a
 * pre-order line, `stock` for a direct one) is the counter that actually
 * limits it. The counters themselves are NOT rewritten: the shelf still says
 * what is on the shelf and the quota still says what is in the quota. Nothing
 * is summed, and neither is zeroed to mean "sold out" — `max_qty` is the one
 * number that says how many of THIS line may still be bought, and it is 0.
 *
 * AND IT TYPES THE LINE THE WAY THE DOOR DOES, NOT ONLY BY `fulfillment_type`.
 * `unusableOrderType` answers null for any stated value that is not exactly
 * `direct_sale` or `pre_order`, so a LEGACY line — `fulfillment_type = ''` with
 * a stored `transport_method`, exactly the shape migration 0073 leaves behind —
 * came back untouched while `POST /api/orders` typed that same line `pre_order`
 * from its transport. The cart described a direct sale off the shelf and the
 * door refused a pre-order against a full import quota: two answers about two
 * different counters for one line. `lineOrderType` is the checkout's own
 * chain, so there is one rule and it lives in one place.
 *
 * A line whose own row states NOTHING — no stored type and no transport — is
 * typed by `lineOrderType` from this very description, which is the same
 * default `POST /api/orders` now applies to that row. The two used to differ:
 * the cart left the fallback standing (an open import quota) and the door
 * defaulted to `direct_sale` and judged the shelf. The counters are still not
 * rewritten and no refusal is invented — a row the description cannot type at
 * all comes back exactly as `saleAvailability` described it.
 */
export function statedAvailability(
  a: SaleAvailability,
  stated: string,
  transportMethod: string
): SaleAvailability {
  const effective = lineOrderType(a, stated, transportMethod);
  const refusal = unusableOrderType(a, effective);
  if (!refusal) return a;
  return {
    ...a,
    // NOT `unavailable`: the mode is how every client learns which counter
    // this line spends, and erasing it is the same defect one step along.
    mode: effective === 'pre_order' ? 'preorder' : 'direct_sale',
    reason: refusal.code,
    stock: { ...a.stock, max_qty: 0 },
    preorder: { ...a.preorder, capacity: { ...a.preorder.capacity, max_qty: 0 } },
    qty_ok: false,
  };
}

/**
 * "MORE THAN WE HAVE" — FROM THE COUNTER THAT ACTUALLY LIMITS THIS LINE.
 *
 * A pre-order's limit is its IMPORT QUOTA, not the shelf, so quoting
 * `stock.available` on a pre-order line was doubly wrong: it named a number
 * that does not constrain the line, and on a model that is merely sold out for
 * direct sale it read "Only 0 left" for a pre-order the shop was happy to take.
 * `max_qty` is already the clamp `saleAvailability` computed from whichever
 * counter answered, so it is the honest ceiling in both modes.
 *
 * AND THE NUMBER TRAVELS AS DATA, NOT ONLY INSIDE THE ENGLISH SENTENCE.
 *
 * «يجب التاكد بان المخزون يتحدث ويعطيه اشعارا بان المتبقي فقط 2.» This is the
 * owner's race one screen EARLIER than the order door: the add-to-cart and the
 * quantity stepper refuse here, and the remainder used to exist only inside
 * `Only 2 left` — English prose, which no client can translate. An Arabic or
 * Sorani customer read that sentence on an RTL page at the moment they lost
 * the last unit, and `src/pages/Cart.tsx` appended its Arabic counter note to
 * it, producing one line in two languages.
 *
 * `details` is the same channel `OUT_OF_STOCK` and `worker/lib/bundleCart.ts`
 * already use, and `src/lib/refusalStrings.ts` builds the counted sentence
 * from it in all three languages.
 *
 * WHICH KEY IS SENT SAYS WHICH ANSWER IT IS.
 *   · `available` — a real remainder off the counter that limits this line.
 *   · `max_qty`   — there is NO remainder to name (untracked stock, or a
 *                   mystery-pool member whose exact count is suppressed by
 *                   §8.2 row 18); the client falls back to the count-free
 *                   sentence and this is only the per-order ceiling, which is
 *                   already published in `availability.stock.max_qty`.
 *   · `preorder`  — the counter is the IMPORT QUOTA, not the shelf, so the
 *                   client must not say «لم يبقَ سوى n من هذا المنتج» about a
 *                   product whose shelf may be untouched. Same reason the
 *                   remainder above is read from `preorder.capacity`.
 */
/**
 * ABOVE THE PER-LINE CEILING, with enough stock to cover it: the same code a
 * short shelf gets, naming the number to set instead (`details.max_qty`), so
 * the client sets it rather than showing a generic VALIDATION error. The
 * platform doors reach this through `availability.qty_ok` / `refuseQty`; the
 * store doors, which have no availability block, through here.
 */
function lineCeilingRefusal() {
  return badRequest(`At most ${LINE_QTY_MAX} per order`, 'QTY_UNAVAILABLE', { max_qty: LINE_QTY_MAX, preorder: false });
}

export function refuseQty(availability: SaleAvailability) {
  const preorder = availability.mode === 'preorder';
  const remaining = preorder ? availability.preorder.capacity.available : availability.stock.available;
  return badRequest(
    remaining === null ? `At most ${availability.stock.max_qty} per order` : `Only ${remaining} left`,
    'QTY_UNAVAILABLE',
    remaining === null ? { max_qty: availability.stock.max_qty, preorder } : { available: remaining, preorder }
  );
}

// ------------------------------------------------------------- gift lines
//
// THE GIFT AS A LINE OF THE REAL CART (owner brief 2026-10-06 §1;
// docs/GIFTS_QUICK_BUY.md §1.2, D4, D6). A redeemed gift grants ONE real
// catalogue product — model, colour, quantity, sale type and route frozen on
// the gift — and it reaches the customer through this cart and the ordinary
// checkout, never a copy of either. What makes it a gift is a server-written
// column (`cart_items.gift_entitlement_id`) re-verified on every read; nothing
// a client sends can make a line free.

/** A refusal a gift line answers with; `code` is the client's key (src/lib/refusalStrings.ts). */
export interface GiftLineRefusal {
  status: 400 | 409;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

const giftRefusal = (status: 400 | 409, code: string, message: string, details?: Record<string, unknown>): GiftLineRefusal => ({
  status,
  code,
  message,
  ...(details ? { details } : {}),
});

/** The refusal as the error a door throws. */
export function giftRefusalError(r: GiftLineRefusal): HttpError {
  return new HttpError(r.status, r.message, r.code, r.details);
}

/** A line that cannot be bought, said with its own code — the counters are left as they are. */
function blockedAvailability(a: SaleAvailability, code: string): SaleAvailability {
  return {
    ...a,
    mode: 'unavailable',
    reason: code,
    stock: { ...a.stock, max_qty: 0 },
    preorder: { ...a.preorder, capacity: { ...a.preorder.capacity, max_qty: 0 } },
    qty_ok: false,
  };
}

export interface GiftLineFacts {
  doc: ProductDoc;
  /** The resolver's answer for the frozen selection; its `regular_iqd` is the gift's unit value. */
  resolved: ResolvedPrice;
  /** What the customer pays: the product and every line fee at 0 (`zeroGiftPrice`). */
  zeroed: ResolvedPrice;
  variantLabel: string;
  selectionErrors: string[];
  /** `saleAvailability` asked about the frozen type and quantity, before any refusal is written over it. */
  described: SaleAvailability;
  /** What the cart shows: the stated type's availability, or the refusal written over it. */
  availability: SaleAvailability;
  refusal: GiftLineRefusal | null;
}

/**
 * ONE RULE FOR A GIFT LINE — the cart read, the add door and the checkout all
 * run it, so the three can never disagree about whether a gift can be ordered.
 *
 * It is the ordinary line's own chain on the gift's FROZEN selection:
 * `resolveCartLine` (model, colour, type and route rungs plus the relational
 * `validateSelection`) at the REGULAR rung — a gift is valued at the regular
 * price and charged nothing — then `saleAvailability` asked about the frozen
 * type and quantity, then `unusableOrderType`: a stated type is honoured or
 * refused, never swapped. No offer is consulted (S8).
 *
 * PURE: the checkout's `priceLines` runs it up to three times per request.
 */
export function giftLineFacts(input: {
  row: Record<string, unknown>;
  sel: GiftSelection;
  ctx: PricingContext;
  view?: ProductRelationsView;
  preorderPricing: PreorderPricing;
  isPrinter: boolean;
  coarseStock: boolean;
}): GiftLineFacts {
  const { row, sel, view } = input;
  const cartSel: CartSelection = {
    optionId: sel.optionValueIds[0] ?? '',
    optionValueIds: sel.optionValueIds,
    colorId: sel.colorId,
    transportMethod: sel.transportMethod,
    fulfillmentType: sel.saleType,
    warrantyPlanId: '',
  };
  const { doc, resolved, variantLabel, selectionErrors } = resolveCartLine(
    row,
    cartSel,
    'free',
    false,
    input.ctx,
    view,
    input.preorderPricing,
    input.isPrinter
  );
  const described = saleAvailability(doc, {
    optionValueIds: sel.optionValueIds,
    colorId: sel.colorId || null,
    qty: sel.qty,
    coarseStock: input.coarseStock,
    transportDefaults: input.ctx.transportDefaults,
    inventory: snapshotFrom(view ?? EMPTY_RELATIONS, {
      stock: doc.stock,
      reserved: Number(row.stock_reserved ?? 0),
      low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
    }),
    links: view?.links,
    // The type the gift was GRANTED as — stated, never inferred.
    preferredType: sel.saleType,
    capacity: view ? capacityFrom(view, sel.optionValueIds) : null,
    transportMethod: sel.transportMethod,
  });
  const refusal = giftLineRefusalFor(row, sel, resolved, selectionErrors, described);
  return {
    doc,
    resolved,
    zeroed: zeroGiftPrice(resolved),
    variantLabel,
    selectionErrors,
    described,
    availability: refusal ? blockedAvailability(described, refusal.code) : statedAvailability(described, sel.saleType, sel.transportMethod),
    refusal,
  };
}

function giftLineRefusalFor(
  row: Record<string, unknown>,
  sel: GiftSelection,
  resolved: ResolvedPrice,
  selectionErrors: string[],
  a: SaleAvailability
): GiftLineRefusal | null {
  // A hidden product, or one that became a bundle: the gift cannot be sold as
  // granted, and the customer can only ask support about it.
  if (String(row.status ?? '') !== 'active' || String(row.composition ?? '') !== '') {
    return giftRefusal(409, 'GIFT_NOT_AVAILABLE', 'This gift is no longer available.');
  }
  // «سعر تقديري» (migration 0218; docs/SMART_PRICING.md §6.3, §8; owner question 282(h)): a gift never rides
  // an estimate — its value would be a price nobody confirmed, and a gift line is never an estimate line at
  // the checkout. A gift granted before its product became an estimate is refused here, at the cart, the add
  // door and the checkout alike (all three run this), with the hidden product's own sentence: support decides.
  if (isEstimateRow(row)) {
    return giftRefusal(409, 'GIFT_NOT_AVAILABLE', 'This gift is no longer available.', { errors: ['PRICE_ESTIMATE'] });
  }
  if (sel.saleType === 'pre_order' && !sel.transportMethod) {
    return giftRefusal(400, 'TRANSPORT_REQUIRED', 'This pre-order gift has no shipping route.');
  }
  if (resolved.errors.length > 0) {
    // The granted order type or route is no longer offered for this model.
    if (resolved.errors.some((e) => e.startsWith('FULFILLMENT_') || e.startsWith('TRANSPORT_') || e.endsWith('_NOT_ENABLED'))) {
      return giftRefusal(409, 'GIFT_SALE_TYPE_UNAVAILABLE', 'The sale type of this gift is not available right now.', { errors: resolved.errors });
    }
    return giftRefusal(409, 'GIFT_NOT_AVAILABLE', 'This gift is no longer available.', { errors: resolved.errors });
  }
  if (selectionErrors.length > 0 || !a.selection.complete) {
    return giftRefusal(409, 'GIFT_NOT_AVAILABLE', 'This gift is no longer available.', { errors: [...selectionErrors, ...a.selection.errors] });
  }
  const stated = unusableOrderType(a, sel.saleType);
  if (stated) return giftRefusal(400, stated.code, stated.message);
  if (a.mode === 'unavailable') {
    return giftRefusal(400, a.reason ?? 'UNAVAILABLE', `This gift cannot be ordered right now (${a.reason ?? 'UNAVAILABLE'})`);
  }
  if (!a.qty_ok) {
    const preorder = sel.saleType === 'pre_order';
    const remaining = preorder ? a.preorder.capacity.available : a.stock.available;
    return giftRefusal(400, preorder ? 'PREORDER_CAPACITY_EXHAUSTED' : 'OUT_OF_STOCK', preorder ? 'The pre-order quota for this gift is full.' : 'That selection is out of stock.', {
      requested: sel.qty,
      ...(remaining === null ? {} : { available: remaining }),
    });
  }
  return null;
}

/**
 * ONE GIFT LINE AS `GET /api/cart` SHOWS IT: `kind: 'gift'`, `locked`, the
 * product at 0 with its value beside it, and nothing to edit — no quantity
 * stepper, no option, colour, route or warranty editor, no membership line,
 * no support-gift flag. Removing it is the one thing a customer can do, and
 * that returns the gift to «redeemed» by itself.
 */
function giftCartItem(
  row: Record<string, unknown>,
  verdict: GiftLineVerdict | undefined,
  input: { ctx: PricingContext; view?: ProductRelationsView; isPrinter: boolean; coarseStock: boolean; offer?: OfferView | null }
) {
  const sel: GiftSelection =
    verdict?.selection ??
    selectionFromColumns({
      product_id: row.id,
      option_value_ids: row.option_value_ids,
      color_id: row.color_id,
      qty: row.qty,
      sale_type: row.fulfillment_type,
      transport_method: row.transport_method,
    }) ?? {
      productId: String(row.id ?? ''),
      optionValueIds: [],
      colorId: '',
      qty: Number(row.qty) || 1,
      saleType: 'direct_sale',
      transportMethod: '',
    };
  const facts = giftLineFacts({ row, sel, ...input, preorderPricing: 'prepaid' });
  const verified = !!verdict?.ok;
  const availability = verified ? facts.availability : blockedAvailability(facts.described, giftVerdictRefusal(verdict));
  const { doc } = facts;
  return {
    doc,
    item: {
      id: row.cart_item_id,
      kind: 'gift' as const,
      locked: true,
      productId: row.id,
      slug: row.slug,
      name: row.name,
      name_ar: row.name_ar,
      image: productImageForSelection(doc, { optionValueIds: sel.optionValueIds, colorId: sel.colorId || null }, input.view),
      qty: sel.qty,
      option_id: row.option_id,
      color_id: row.color_id,
      transport_method: row.transport_method,
      warranty_plan_id: '',
      // The `gift:` discriminator is server identity, not something to echo.
      shipping_method_id: '',
      selling_type: doc.selling_type,
      variantLabel: facts.variantLabel,
      support_gift_eligible: false,
      is_printer: input.isPrinter,
      cod_reprices: false,
      unit_price_iqd: 0,
      // The clean start: a gift on a product still «يحتاج تسعيرًا» shows the value frozen at its grant, never the old ladder.
      breakdown: publicBreakdown(doc.sku_strict === true ? facts.zeroed : unpricedGiftResolved(facts.zeroed, giftUnitValueOf(false, 0, verdict?.frozenValueIqd, sel.qty))),
      gift: {
        id: giftEntitlementIdOf(row),
        level: verdict?.fromPointsShop ? 0 : (verdict?.level ?? 0),
        // What it is worth today: the sale price under a live offer (row 303), never charged.
        value_iqd: giftUnitValueOf(doc.sku_strict === true, giftShelfUnitIqd(facts.resolved, input.offer, doc), verdict?.frozenValueIqd, sel.qty) * sel.qty,
      },
      stock: input.coarseStock ? null : row.stock,
      low_stock_threshold: input.coarseStock ? null : ((row.low_stock_threshold as number | null) ?? null),
      availability: customerAvailability(availability),
      selection_errors: facts.selectionErrors,
      option_value_ids: sel.optionValueIds,
      relations: null,
      options: [],
      colors: [],
      warranty_plans: [],
      preorder_transports: [],
      shipping_methods: [],
      // delivery_parts / delivery_availability are added by the caller,
      // which holds the delivery policy.
    },
  };
}

/** The non-redeemed states, as the add door answers them. */
function giftStateRefusal(state: string): HttpError | null {
  if (state === 'redeemed') return null;
  if (state === 'ordered' || state === 'fulfilled') {
    return conflict('This gift has already been ordered and cannot be ordered again.', 'GIFT_ALREADY_ORDERED');
  }
  if (state === 'granted' || state === 'ready_to_redeem') return conflict('Redeem the gift first, then add it to the cart.', 'GIFT_NOT_REDEEMED');
  // Cancelled, or a legacy review box — neither is ordered through the cart.
  return conflict('This gift is no longer available.', 'GIFT_NOT_AVAILABLE');
}

/**
 * «أضف إلى السلة» FOR A REDEEMED GIFT.
 *
 * The body is `{ giftId, replaceCart? }` and NOTHING ELSE is read: the
 * product, model, colour, quantity, sale type and route come from the gift the
 * server froze; a price, a quantity or a flag in the body does not exist here.
 *
 * In order: the gift is this customer's (404 GIFT_NOT_FOUND otherwise — a
 * foreign id and an unknown one answer alike), it is redeemed, it is not
 * already in the cart (a second press or a replayed call answers
 * `already_in_cart` and writes nothing), the frozen line is valid and sellable
 * now (`giftLineFacts`, the checkout's own rule), and the cart's one-seller /
 * one-shipping-type rules hold (`replaceCart` empties it in the same batch,
 * exactly as for any add).
 *
 * A GUARDED INSERT, never an upsert: a gift line must not merge into
 * anything, and this file keeps exactly two `ON CONFLICT … SET qty`
 * statements. Its WHERE re-reads the gift inside the batch and the fence after
 * it rolls the whole batch back — the emptied cart included — when the gift
 * stopped being redeemed in between; the UNIQUE index on
 * `gift_entitlement_id` turns a concurrent second add into `already_in_cart`.
 */
cartRoutes.post('/gift-items', async (c) => {
  await rateLimit(c, 'gift_cart_add', 30, 300);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const giftId = str(body?.giftId ?? body?.entitlementId, 'giftId', { min: 1, max: 80 });
  const replaceCart = body?.replaceCart === true;

  const readGift = () =>
    c.env.DB.prepare(`SELECT ${GIFT_LINE_COLUMNS} FROM gift_entitlements WHERE id = ? AND user_id = ?`)
      .bind(giftId, user.id)
      .first<Record<string, unknown>>();
  const readLine = () =>
    c.env.DB.prepare('SELECT id FROM cart_items WHERE gift_entitlement_id = ? AND user_id = ?')
      .bind(giftId, user.id)
      .first<{ id: string }>();
  const answer = async (alreadyInCart: boolean) => {
    const { items, tier, tierActive } = await loadCart(c);
    return c.json({ success: true, items, tier, tierActive, ...cartEstimateFlag(items), ...(alreadyInCart ? { already_in_cart: true } : {}) });
  };

  const g = await readGift();
  if (!g) throw new HttpError(404, 'We could not find this gift on your account.', 'GIFT_NOT_FOUND');
  if (String(g.grant_mode ?? 'legacy') === 'legacy') throw conflict('This gift is not ordered through the cart.', 'GIFT_NOT_AVAILABLE');
  const stateRefusal = giftStateRefusal(String(g.state ?? ''));
  if (stateRefusal) throw stateRefusal;
  const sel = giftSelectionOf(g);
  if (!sel) throw conflict('The gift cannot be ordered right now.', 'GIFT_NOT_ORDERABLE');

  // IDEMPOTENT: the line exists → the cart as it is, nothing written.
  if (await readLine()) return answer(true);

  const product = await c.env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(sel.productId).first<Record<string, unknown>>();
  if (!product) throw conflict('This gift is no longer available.', 'GIFT_NOT_AVAILABLE');
  const [{ ctx }, views, printers, poolIds] = await Promise.all([
    cartPricing(c),
    loadRelationsViews(c.env.DB, [{ id: sel.productId, inventory_mode: product.inventory_mode }]),
    printerProductIds(c.env.DB, [sel.productId]),
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(c.env.DB, [sel.productId]), new Set<string>()),
  ]);
  const facts = giftLineFacts({
    row: product,
    sel,
    ctx,
    view: views.get(sel.productId),
    preorderPricing: 'prepaid',
    isPrinter: printers.has(sel.productId),
    coarseStock: poolIds.has(sel.productId),
  });
  if (facts.refusal) throw giftRefusalError(facts.refusal);

  // ONE SHIPPING TYPE PER CART and ONE SELLER PER CART — the same function
  // every other add obeys, typed by the gift's own route.
  const replacing = await enforceCartScope(c, typeForTransport(sel.transportMethod), replaceCart);
  // «في السلة» is a step of the gift's timeline: the audit row rides in the
  // batch, so a refused or lost add leaves none. (Its way back out — any door
  // that deletes the line while the gift is still redeemed — is written by
  // trigger trg_cart_gift_line_removed, migration 0175.)
  const audit = await auditStatements(c.env.DB, user.id, 'gift.cart_add', giftId, {
    user_id: user.id,
    actor: user.id,
    level: giftLineLevel(g) || null,
    product_id: sel.productId,
    option_value_ids: sel.optionValueIds,
    color_id: sel.colorId,
    qty: sel.qty,
    sale_type: sel.saleType,
    transport_method: sel.transportMethod,
    emptied_cart: replacing.length > 0,
  });
  try {
    await c.env.DB.batch([
      ...replacing,
      c.env.DB.prepare(
        `INSERT INTO cart_items (id, user_id, product_id, option_id, option_value_ids, color_id,
                                 shipping_method_id, transport_method, fulfillment_type, warranty_plan_id, qty,
                                 gift_entitlement_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?
          WHERE EXISTS (SELECT 1 FROM gift_entitlements
                         WHERE id = ? AND user_id = ? AND state = 'redeemed' AND gift_product_id = ?)`
      ).bind(
        newId('ci'), user.id, sel.productId, sel.optionValueIds[0] ?? '', optionValueIdsJson(sel.optionValueIds), sel.colorId,
        giftLineDiscriminator(giftId), sel.transportMethod, sel.saleType, sel.qty, giftId,
        giftId, user.id, sel.productId
      ),
      ...changedExactlyOne(c.env.DB),
      ...audit.statements,
    ]);
  } catch (e) {
    // A store line landed between this door's read and its write; the 0114
    // trigger refused the mix inside the statement.
    if (isCartSellerAbort(e)) throw await sellerConflictRefusal(c, PLATFORM_SCOPE, 'LEVONIS');
    const msg = e instanceof Error ? e.message : String(e);
    // A concurrent press landed the line first: one line, and this answer says so.
    if (msg.includes('UNIQUE') && (await readLine())) return answer(true);
    // The gift changed state between the read and the write (ordered on another
    // device, cancelled by the store): answered with what it is now.
    if (isLostRace(e)) {
      const now = await readGift();
      if (await readLine()) return answer(true);
      throw (now && giftStateRefusal(String(now.state ?? ''))) || conflict('The gift cannot be ordered right now.', 'GIFT_NOT_ORDERABLE');
    }
    throw e;
  }
  return answer(false);
});

/**
 * THE ORDINARY UPSERT — one statement for the single door and the batch door
 * (docs/ux/COLOUR-QUANTITIES.md §4.2).
 *
 * shipping_method_id stays '' — legacy column kept for the UNIQUE key only,
 * pricing is entirely resolver-driven now. Intentionally targetless for the
 * same three-schema rollout as the bundle upsert above: old-only, v1+v2, then
 * v2-only. Stage C enables the multi-group UI only after the separate 0083
 * contract deployment completes.
 *
 * A SECOND ADD OF THE SAME LINE IS HELD TO THE SAME CEILING (`judged.ceiling`).
 * The door judged `qty` alone against `max_qty`; the merge adds what the line
 * already holds, and used to stop only at the storage limit — so two adds of
 * 600 on a shelf of 1,000 left a line the checkout refuses. The merged line
 * becomes the most this selection sells (the owner's rule: set the most, never
 * say no), never less than this add.
 */
export function upsertStatement(
  db: D1Database,
  userId: string,
  productId: string,
  judged: JudgedLine,
  line: AddLine,
  shared: AddShared,
  /**
   * The line this add merges into holds a stored services choice although this
   * add carries none AND the selection is no longer enrolled: the stale choice
   * is cleared (0234). While it IS enrolled the stored choice stays — under the
   * price anchor an add without services is legal (the default), and it must
   * never turn a stored Just Printer / Complete / custom line into the default
   * (DECISIONS row 363, follow-up): only the quantity merges.
   */
  opts: { clearServices?: boolean } = {}
): D1PreparedStatement {
  // The services column (0234) is named only when the line carries a choice (or
  // clears a stale one), so every other add still works on a database one
  // migration behind (CLAUDE.md rule 2).
  const withServices = shared.services !== '' || opts.clearServices === true;
  // ONE SERVICES CHOICE PER LINE, decided INSIDE the write: a merge into a line
  // that holds a different choice updates nothing (changes = 0), so two
  // concurrent adds with different packages cannot both land — the loser is
  // answered CART_SERVICES_CONFLICT by its door. Clearing a stale choice
  // (excluded.services = '') always applies.
  return db
    .prepare(
      `INSERT INTO cart_items (id, user_id, product_id, option_id, option_value_ids, color_id,
                               shipping_method_id, transport_method, fulfillment_type, warranty_plan_id${withServices ? ', services' : ''}, qty)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?${withServices ? ', ?' : ''}, ?)
       ON CONFLICT DO UPDATE SET qty = MIN(?, qty + excluded.qty),
                     option_value_ids = excluded.option_value_ids,
                     transport_method = excluded.transport_method,
                     fulfillment_type = excluded.fulfillment_type,
                     warranty_plan_id = CASE WHEN excluded.warranty_plan_id = ''
                                             THEN cart_items.warranty_plan_id
                                             ELSE excluded.warranty_plan_id END${withServices
         ? `, services = excluded.services
       WHERE excluded.services = '' OR cart_items.services = '' OR cart_items.services = excluded.services`
         : ''}`
    )
    .bind(
      newId('ci'),
      userId,
      productId,
      judged.primaryOption,
      judged.canonicalJson,
      line.colorId,
      shared.transportMethod,
      shared.fulfillmentType,
      shared.warrantyPlanId,
      ...(withServices ? [shared.services] : []),
      line.qty,
      judged.ceiling
    );
}

// ------------------------------------------------- the printer's extras (0235)

/** `membershipPlanId` / `kitId` as posted: undefined = leave as it is, null or '' = remove, a string = choose. */
function extrasChoice(v: unknown, field: string): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return str(v, field, { min: 1, max: 60 });
}

/**
 * Phase 4: `addonIds` as posted — undefined = leave the add-ons as they are, null or [] = remove them all, an array
 * (≤ 12, unique) = exactly these add-ons.
 */
function addonIdsChoice(v: unknown): string[] | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!Array.isArray(v) || v.length > MAX_ADDONS_PER_PRINTER) throw badRequest(`addonIds: a list of at most ${MAX_ADDONS_PER_PRINTER} add-on ids`, 'VALIDATION');
  const ids = v.map((x, n) => str(x, `addonIds[${n}]`, { min: 1, max: 60 }));
  if (new Set(ids).size !== ids.length) throw badRequest('addonIds: an add-on is listed twice', 'VALIDATION');
  return ids;
}

/** Phase 4: `kitColors` / `addonColors` as posted — { productId | addonId: colourId | 'random' } (≤ 40 entries). */
function colourWishes(v: unknown, field: string): ColourWishes | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw badRequest(`${field}: { id: colour id | "random" }`, 'VALIDATION');
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > 40) throw badRequest(`${field}: at most 40 entries`, 'VALIDATION');
  const out: ColourWishes = {};
  for (const [k, raw] of entries) {
    if (!k || k.length > 60) throw badRequest(`${field}: a key is not an id`, 'VALIDATION');
    out[k] = str(raw, `${field}.${k}`, { min: 1, max: 60 });
  }
  return out;
}

const MAX_ADDONS_PER_PRINTER = 12;

/** What a body may say about one printer line's extras (POST /items, PUT extras). */
interface ExtrasChoice {
  membershipPlanId?: string | null;
  kitId?: string | null;
  kitColors?: ColourWishes;
  addonIds?: string[] | null;
  addonColors?: ColourWishes;
}

function extrasChoiceOf(body: Record<string, unknown>): ExtrasChoice {
  return {
    membershipPlanId: extrasChoice(body.membershipPlanId, 'membershipPlanId'),
    kitId: extrasChoice(body.kitId, 'kitId'),
    kitColors: colourWishes(body.kitColors, 'kitColors'),
    addonIds: addonIdsChoice(body.addonIds),
    addonColors: colourWishes(body.addonColors, 'addonColors'),
  };
}

interface PlannedExtras {
  membership?: { planId: string } | null;
  kit?: { kit: FilamentKit; resolved: ResolvedKit } | null;
  /** Phase 4: undefined = leave; [] = none; else exactly these add-ons, resolved (plus `keepAddonIds`). */
  addons?: ResolvedAddon[];
  /** Phase 4: add-ons already on the printer and left untouched (their lines are neither deleted nor re-written). */
  keepAddonIds?: string[];
}

/** The most units of one kit item a line may hold (the cart's storage ceiling). */
const KIT_LINE_QTY_CEILING = 9999;

/**
 * ONE KIT PER PRINTER UNIT, AND NO KIT LINE PAST THE CART'S CEILING (review
 * S14): printer qty × an item's per-unit count above 9,999 is refused up
 * front — clamping it would leave lines that never match the kit again
 * (a permanent KIT_CHANGED). 409 KIT_UNAVAILABLE, `details.reason`
 * 'KIT_QTY_LIMIT' with the most printers this kit allows.
 */
function kitQtyRefusal(kitId: string, perUnit: number): HttpError {
  return new HttpError(409, 'A filament kit cannot follow this many printers — lower the quantity or remove the kit.', KIT_UNAVAILABLE, {
    kit_id: kitId, product_id: null, reason: 'KIT_QTY_LIMIT', max_printer_qty: Math.max(1, Math.floor(KIT_LINE_QTY_CEILING / Math.max(1, perUnit))),
  });
}

/** Refuses a printer quantity its kit lines (already in the cart) could not follow. Nothing on a database without 0235. */
async function assertKitFollowsQty(c: Context<AppContext>, printerCartItemId: string, printerQty: number): Promise<void> {
  let row: { u: number | null; kit_id: string | null } | null = null;
  try {
    row = await c.env.DB.prepare('SELECT MAX(kit_unit_qty) AS u, MAX(kit_id) AS kit_id FROM cart_items WHERE user_id = ? AND kit_parent_id = ?')
      .bind(c.get('user')!.id, printerCartItemId).first<{ u: number | null; kit_id: string | null }>();
  } catch (e) {
    if (isSchemaMissing(e)) return;
    throw e;
  }
  const perUnit = Number(row?.u) || 0;
  if (perUnit > 0 && perUnit * printerQty > KIT_LINE_QTY_CEILING) throw kitQtyRefusal(String(row?.kit_id ?? ''), perUnit);
}

/**
 * «العضوية» and «الفيلامنت» of ONE enrolled printer line (phase 2), validated
 * BEFORE anything is written: the membership through the order quote (the
 * refusals the checkout would give), the kit through every item's own cart
 * door at the printer's quantity and its RESOLVED order type and route (review
 * S11: a kit ships the way its printer ships).
 */
async function planPrinterExtras(
  c: Context<AppContext>,
  printer: { productId: string; optionValueIds: string[]; fulfillmentType: string; transportMethod: string; qty: number; services: string; cartItemId: string | null },
  choice: ExtrasChoice,
  /** The add empties the cart first (`replaceCart`): no other line holds the membership after it (review S16). */
  opts: { cartEmptied?: boolean } = {}
): Promise<PlannedExtras> {
  const out: PlannedExtras = {};
  // Phase 4: colours alone re-choose the printer's CURRENT kit (a sold-out chosen colour → «random», E4); the items
  // not named keep the colour (and who chose it) stored on their line.
  let kitColors: ColourWishes = choice.kitColors ?? {};
  let kitId = choice.kitId;
  if (kitId === undefined && choice.kitColors && printer.cartItemId) {
    const stored = await storedKitColours(c, printer.cartItemId);
    if (!stored.kitId) throw badRequest('kitColors: this printer carries no filament kit', 'VALIDATION');
    kitId = stored.kitId;
    kitColors = { ...stored.colours, ...choice.kitColors };
  }
  if (choice.membershipPlanId === undefined && kitId === undefined && choice.addonIds === undefined) return out;
  const choosing = (choice.membershipPlanId ?? null) !== null || (kitId ?? null) !== null || (choice.addonIds?.length ?? 0) > 0;
  const config = choosing ? await publishedPrinterServices(c.env.DB) : null;
  if (choosing) {
    const product = await c.env.DB.prepare('SELECT id, condition_doc FROM products WHERE id = ?').bind(printer.productId).first<{ id: string; condition_doc: string | null }>()
      .catch(async () => c.env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(printer.productId).first<{ id: string; condition_doc: string | null }>());
    const classes = product ? enrolledClasses(config, { id: product.id, condition: parseConditionDoc(product.condition_doc ?? '') }, printer.optionValueIds) : null;
    if (!classes || !printer.services) {
      throw badRequest('A membership or a filament kit is chosen with an enrolled printer and its package', EXTRAS_NOT_PRINTER);
    }
  }
  if (choice.membershipPlanId !== undefined) {
    if (choice.membershipPlanId === null) out.membership = null;
    else {
      const plan = await membershipPlanById(c.env.DB, choice.membershipPlanId);
      if (!plan || !plan.active || !offeredMembershipTiers(config!).includes(plan.tier)) {
        throw badRequest('This membership is not offered with a printer', MEMBERSHIP_NOT_OFFERED);
      }
      // The refusals the checkout would give (downgrade, prepaid, another order's membership waiting…).
      await quoteOrderMembership(c.env.DB, c.get('user')!.id, plan, new Date().toISOString());
      const held = opts.cartEmptied
        ? null
        : await c.env.DB.prepare('SELECT printer_cart_item_id FROM cart_membership_choice WHERE user_id = ?')
            .bind(c.get('user')!.id).first<{ printer_cart_item_id: string }>();
      if (held && held.printer_cart_item_id !== printer.cartItemId) {
        throw conflict('Another printer in your cart already carries the membership — change it there.', CART_MEMBERSHIP_CONFLICT);
      }
      out.membership = { planId: plan.id };
    }
  }
  const pricing = (kitId ?? null) !== null || (choice.addonIds?.length ?? 0) > 0 ? kitPricing(c) : null;
  if (kitId !== undefined) {
    if (kitId === null) out.kit = null;
    else if (winterPackSize(kitId) !== null) {
      out.kit = await planWinterPack(c, winterPackSize(kitId) as WinterPackSize, printer, pricing!, kitColors);
    } else {
      // «مهرجان الشتاء»: while the winter pack is offered it takes the place of the owner's kits.
      const kit = (await pricing!).ctx.winterPack ? null : offeredKit(config, printer, kitId);
      if (!kit) throw kitNotOffered(kitId);
      const perUnit = Math.max(0, ...kit.items.map((i) => i.qty));
      if (perUnit * Math.max(1, printer.qty) > KIT_LINE_QTY_CEILING) throw kitQtyRefusal(kit.id, perUnit);
      const resolved = await resolveKit(c, kit, printer, pricing!, kitColors);
      if (!resolved.available) throw kitUnavailable(resolved);
      out.kit = { kit, resolved };
    }
  }
  // Phase 4: the add-ons, each judged and priced like a kit item, at the printer's quantity, type and route.
  if (choice.addonIds !== undefined) {
    out.addons = [];
    out.keepAddonIds = [];
    // An add-on already on this printer that the body does not re-colour is LEFT AS IT IS (its lines, its colour and
    // who chose it): removing or adding another add-on never re-plans it, and one of them selling out since never
    // blocks the change. When its stored line no longer matches (the owner changed it, or the printer quantity
    // moves), it is re-planned with the colour wish its line holds ('chosen' → that colour, 'random' → random).
    const stored = (choice.addonIds?.length ?? 0) > 0 && printer.cartItemId ? await storedAddonLines(c, printer.cartItemId) : new Map<string, StoredAddonLine[]>();
    for (const addonId of choice.addonIds ?? []) {
      const addon = offeredAddon(config, printer, addonId);
      if (!addon) throw addonNotOffered(addonId);
      if (addon.qty * Math.max(1, printer.qty) > KIT_LINE_QTY_CEILING) {
        throw addonUnavailable(addon.id, addon.product_id, 'ADDON_QTY_LIMIT', { max_printer_qty: Math.max(1, Math.floor(KIT_LINE_QTY_CEILING / Math.max(1, addon.qty))) });
      }
      const held = stored.get(addon.id);
      const explicit = choice.addonColors?.[addon.id];
      if (held && explicit === undefined && addonLinesMatch(addon, Math.max(1, printer.qty), held)) {
        out.keepAddonIds.push(addon.id);
        continue;
      }
      const wish = explicit ?? (held?.length === 1 ? storedColourWish(held[0]) : undefined);
      const resolved = await resolveAddon(c, addon, printer, pricing!, wish);
      if (!resolved.available) throw addonUnavailableOf(resolved);
      out.addons.push(resolved);
    }
  }
  return out;
}

/**
 * «مهرجان الشتاء» — the winter filament pack on one printer (worker/lib/winterFilamentPack.ts): offered only
 * while the event and its perk are on and the catalogue holds eSUN PLA+; each spool's colour as posted
 * (`kitColors.spool1` …, missing = random), the colour groups judged at the printer's quantity, type and route.
 */
async function planWinterPack(
  c: Context<AppContext>, size: WinterPackSize, printer: Parameters<typeof resolveWinterPack>[3], pricing: ReturnType<typeof kitPricing>, colours: ColourWishes
): Promise<{ kit: FilamentKit; resolved: ResolvedKit }> {
  const kitId = winterPackId(size);
  const productId = (await pricing).ctx.winterPack ? await winterPackProductId(c.env.DB) : null;
  if (!productId) throw winterPackNotOffered(kitId);
  if (size * Math.max(1, printer.qty) > KIT_LINE_QTY_CEILING) throw kitQtyRefusal(kitId, size);
  const pack = await resolveWinterPack(c, size, productId, printer, pricing, colours);
  if (!pack.available || !pack.kit || !pack.resolved) throw winterPackUnavailable(pack);
  return { kit: pack.kit, resolved: pack.resolved };
}

type StoredAddonLine = { product_id: string; option_value_ids: string[]; color_id: string; qty: number; mode: string };

/** The colour wish a stored attached line carries: 'chosen' → its colour, 'random' → random, else none. */
function storedColourWish(l: { color_id: string; mode: string }): string | undefined {
  if (l.mode === 'chosen' && l.color_id) return l.color_id;
  if (l.mode === 'random') return RANDOM_COLOUR;
  return undefined;
}

/** The add-on lines a printer line holds now, by add-on id (nothing on a database without 0242). */
async function storedAddonLines(c: Context<AppContext>, printerCartItemId: string): Promise<Map<string, StoredAddonLine[]>> {
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = (await c.env.DB.prepare('SELECT product_id, option_value_ids, color_id, qty, addon_id, kit_color_mode FROM cart_items WHERE user_id = ? AND kit_parent_id = ? AND addon_id IS NOT NULL')
      .bind(c.get('user')!.id, printerCartItemId).all<Record<string, unknown>>()).results ?? [];
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
  }
  const out = new Map<string, StoredAddonLine[]>();
  for (const r of rows) {
    const ids = safeParse<unknown[]>(String(r.option_value_ids ?? '[]'), []);
    const line: StoredAddonLine = {
      product_id: String(r.product_id), option_value_ids: Array.isArray(ids) ? ids.map(String) : [],
      color_id: String(r.color_id ?? ''), qty: Number(r.qty) || 0, mode: String(r.kit_color_mode ?? ''),
    };
    const id = String(r.addon_id);
    out.set(id, [...(out.get(id) ?? []), line]);
  }
  return out;
}

/** The kit on a printer line and the colour each customer-colour item holds ('random' when the system picked it). */
async function storedKitColours(c: Context<AppContext>, printerCartItemId: string): Promise<{ kitId: string | null; colours: ColourWishes }> {
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = (await c.env.DB.prepare('SELECT product_id, color_id, kit_id, kit_color_mode, kit_unit_qty FROM cart_items WHERE user_id = ? AND kit_parent_id = ? AND kit_id IS NOT NULL ORDER BY rowid')
      .bind(c.get('user')!.id, printerCartItemId).all<Record<string, unknown>>()).results ?? [];
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
  }
  const colours: ColourWishes = {};
  // «مهرجان الشتاء»: a winter pack's spools keep their colours — each line gives its colour to as many spools as
  // it holds per printer, in the order the lines were written (the order the spools were first picked in).
  const packSize = rows.length ? winterPackSize(String(rows[0].kit_id ?? '')) : null;
  if (packSize !== null) {
    let n = 0;
    for (const r of rows) for (let k = 0; k < (Number(r.kit_unit_qty) || 0) && n < packSize; k++) colours[spoolKey(++n)] = String(r.color_id ?? '');
    return { kitId: String(rows[0].kit_id), colours };
  }
  for (const r of rows) {
    if (r.kit_color_mode === 'chosen' && r.color_id) colours[String(r.product_id)] = String(r.color_id);
    else if (r.kit_color_mode === 'random') colours[String(r.product_id)] = RANDOM_COLOUR;
  }
  return { kitId: rows.length ? String(rows[0].kit_id ?? '') || null : null, colours };
}

/**
 * The printer line a write addresses: by id (PUT extras), or — inside the add's
 * own batch, before the line exists — by its unique key (review S12).
 */
type PrinterRef = { sql: string; binds: unknown[] };

/**
 * The statements that store planned extras on the printer line `printer`. They
 * ride the SAME batch as the printer's own write (POST /items: review S12), so
 * the printer, its kit and its membership land together or not at all.
 */
function printerExtrasStatements(db: D1Database, userId: string, printer: PrinterRef, planned: PlannedExtras): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  if (planned.membership === null) {
    out.push(db.prepare(`DELETE FROM cart_membership_choice WHERE user_id = ? AND printer_cart_item_id = (${printer.sql})`).bind(userId, ...printer.binds));
  } else if (planned.membership) {
    // One per cart, decided inside the write: a choice another printer line holds is never moved here.
    out.push(db.prepare(
      `INSERT INTO cart_membership_choice (user_id, plan_id, printer_cart_item_id)
       SELECT ?, ?, p.id FROM cart_items p WHERE p.id = (${printer.sql}) AND p.user_id = ? AND p.kit_parent_id IS NULL
       ON CONFLICT(user_id) DO UPDATE SET plan_id = excluded.plan_id
        WHERE cart_membership_choice.printer_cart_item_id = excluded.printer_cart_item_id`
    ).bind(userId, planned.membership.planId, ...printer.binds, userId));
    out.push(...changedExactlyOne(db));
  }
  if (planned.kit !== undefined) {
    // Only the kit's own lines: the printer's add-on lines are another choice (phase 4).
    out.push(db.prepare(`DELETE FROM cart_items WHERE user_id = ? AND kit_parent_id = (${printer.sql}) AND kit_id IS NOT NULL`).bind(userId, ...printer.binds));
    for (const it of planned.kit?.resolved.items ?? []) {
      const judged = it.judged!;
      // The kit line's quantity is the printer line's AS WRITTEN × the per-unit count (the 0235 trigger
      // keeps it so); its type and route are the printer's resolved ones (review S11). A customer-colour item
      // records who picked its colour (0242); a fixed one writes nothing new, as before phase 4.
      const mode = it.color_mode === 'customer' ? it.chosen : null;
      out.push(db.prepare(
        `INSERT INTO cart_items (id, user_id, product_id, option_id, option_value_ids, color_id, shipping_method_id,
                                 transport_method, fulfillment_type, warranty_plan_id, qty, kit_parent_id, kit_id, kit_unit_qty${mode ? ', kit_color_mode' : ''})
         SELECT ?, ?, ?, ?, ?, ?, 'kit:' || p.id, ?, ?, '', MIN(${KIT_LINE_QTY_CEILING}, p.qty * ?), p.id, ?, ?${mode ? ', ?' : ''}
           FROM cart_items p WHERE p.id = (${printer.sql}) AND p.user_id = ? AND p.kit_parent_id IS NULL`
      ).bind(
        newId('ci'), userId, it.item.product_id, judged.primaryOption, judged.canonicalJson, it.line.colorId,
        it.shared.transportMethod, it.shared.fulfillmentType, it.item.qty, planned.kit!.kit.id, it.item.qty,
        ...(mode ? [mode] : []),
        ...printer.binds, userId
      ));
      out.push(...changedExactlyOne(db));
    }
  }
  if (planned.addons !== undefined) {
    // Only the add-ons that go or are re-planned: a kept add-on's line stays exactly as it is.
    const keep = planned.keepAddonIds ?? [];
    out.push(db.prepare(
      `DELETE FROM cart_items WHERE user_id = ? AND kit_parent_id = (${printer.sql}) AND addon_id IS NOT NULL${keep.length ? ` AND addon_id NOT IN (${keep.map(() => '?').join(', ')})` : ''}`
    ).bind(userId, ...printer.binds, ...keep));
    for (const a of planned.addons) {
      const it = a.resolved;
      const judged = it.judged!;
      const mode = it.color_mode === 'customer' ? it.chosen : '';
      // An add-on line is attached like a kit line (0235 triggers: it follows the printer's quantity, type and
      // removal) and carries its own discriminator, so it never merges with the same product bought otherwise.
      out.push(db.prepare(
        `INSERT INTO cart_items (id, user_id, product_id, option_id, option_value_ids, color_id, shipping_method_id,
                                 transport_method, fulfillment_type, warranty_plan_id, qty, kit_parent_id, addon_id, kit_unit_qty, kit_color_mode)
         SELECT ?, ?, ?, ?, ?, ?, 'addon:' || p.id || ':' || ?, ?, ?, '', MIN(${KIT_LINE_QTY_CEILING}, p.qty * ?), p.id, ?, ?, ?
           FROM cart_items p WHERE p.id = (${printer.sql}) AND p.user_id = ? AND p.kit_parent_id IS NULL`
      ).bind(
        newId('ci'), userId, it.item.product_id, judged.primaryOption, judged.canonicalJson, it.line.colorId, a.addon.id,
        it.shared.transportMethod, it.shared.fulfillmentType, a.addon.qty, a.addon.id, a.addon.qty, mode,
        ...printer.binds, userId
      ));
      out.push(...changedExactlyOne(db));
    }
  }
  return out;
}

const printerById = (id: string): PrinterRef => ({ sql: '?', binds: [id] });

/** Runs the planned extras alone (PUT extras); a membership another printer line took meanwhile is CART_MEMBERSHIP_CONFLICT. */
async function writePrinterExtras(c: Context<AppContext>, printerCartItemId: string, planned: PlannedExtras): Promise<void> {
  const stmts = printerExtrasStatements(c.env.DB, c.get('user')!.id, printerById(printerCartItemId), planned);
  if (!stmts.length) return;
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    if (isLostRace(e)) throw conflict('Another printer in your cart already carries the membership — change it there.', CART_MEMBERSHIP_CONFLICT);
    throw e;
  }
}

/**
 * The type and route a printer line RESOLVES to (review S11): the kit is judged
 * against these, never against the raw fields (a row that states no type is a
 * direct sale or a pre-order by the read model's own rule, `lineOrderType`).
 */
async function printerResolvedShipping(
  c: Context<AppContext>,
  printer: { productId: string; optionValueIds: string[]; colorId: string; fulfillmentType: string; transportMethod: string; qty: number; services: string }
): Promise<{ fulfillmentType: string; transportMethod: string }> {
  try {
    const product = await loadAddProduct(c, printer.productId);
    const actx = await loadAddContext(c, product, { warrantyPlanId: '' });
    const verdict = judgeLevonisLine(actx, { optionValueIds: printer.optionValueIds, colorId: printer.colorId, qty: printer.qty },
      { transportMethod: printer.transportMethod, fulfillmentType: printer.fulfillmentType, warrantyPlanId: '', services: printer.services });
    if (verdict.ok && verdict.judged.lineType) return { fulfillmentType: verdict.judged.lineType, transportMethod: printer.transportMethod };
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
  }
  return { fulfillmentType: printer.fulfillmentType || (printer.transportMethod ? 'pre_order' : 'direct_sale'), transportMethod: printer.transportMethod };
}

/**
 * PHASE 4 — A «RANDOM» COLOUR THAT CAN NO LONGER SERVE ITS LINE (owner ruling 2026-11-18, default 1). The system
 * picked the colour when the line was added; when that colour can no longer cover the line's quantity on its
 * counter, the same rule picks again (`repickRandomColour`: cheapest, most free stock, colour order, id). The row
 * is returned with the new colour — never written here: GET /api/cart shows it, the checkout orders it. A colour
 * the customer CHOSE is never touched (its line is refused like any short line), and so is every other row.
 */
export function randomColourRow(
  row: Record<string, unknown>,
  view: ProductRelationsView | undefined,
  ctx: PricingContext,
  price: (r: Record<string, unknown>) => { doc: ProductDoc; resolved: ResolvedPrice; selectionErrors: string[] }
): Record<string, unknown> {
  if (!row.kit_parent_id || row.kit_color_mode !== 'random') return row;
  const sel = selectionFromCartRow(row);
  const qty = Math.max(1, Number(row.qty) || 1);
  const { doc } = price(row);
  const serves = (colorId: string) => {
    const a = statedAvailability(
      saleAvailability(doc, {
        optionValueIds: sel.optionValueIds ?? [],
        colorId,
        qty,
        transportDefaults: ctx.transportDefaults,
        inventory: view
          ? snapshotFrom(view, { stock: doc.stock, reserved: Number(row.stock_reserved ?? 0), low_stock_threshold: (row.low_stock_threshold as number | null) ?? null })
          : undefined,
        links: view?.links,
        preferredType: sel.fulfillmentType || (sel.transportMethod ? 'pre_order' : null),
        capacity: view ? capacityFrom(view, sel.optionValueIds ?? []) : null,
        transportMethod: sel.transportMethod,
      }),
      sel.fulfillmentType,
      sel.transportMethod
    );
    const left = a.mode === 'preorder' ? a.preorder.capacity.available : a.stock.available;
    return { ok: a.mode !== 'unavailable' && a.qty_ok, free: typeof left === 'number' ? left : Number.POSITIVE_INFINITY };
  };
  const priceOf = (colorId: string) => {
    const p = price({ ...row, color_id: colorId });
    return p.resolved.errors.length || p.selectionErrors.length ? null : p.resolved.unit_subtotal_iqd;
  };
  const pick = repickRandomColour({ colours: doc.colors, optionValueIds: sel.optionValueIds ?? [], storedColorId: sel.colorId, serves, priceOf });
  return pick === sel.colorId ? row : { ...row, color_id: pick };
}

/** The cart / quote view of an attached line: `kit_line` or `addon_line` (0235, 0242), with who picked its colour
 *  and the owner's discount inside its unit price. {} for every other line. */
export function attachedLineView(row: Record<string, unknown>, applied: AppliedPrinterDiscount | null) {
  const a = attachedLineOf(row);
  if (!a) return {};
  return a.kind === 'addon'
    ? { addon_line: { printer_cart_item_id: a.parentId, addon_id: a.id, qty_per_printer: a.unitQty, color_mode: a.colorMode, ...printerDiscountView(applied) } }
    : { kit_line: { printer_cart_item_id: a.parentId, kit_id: a.id, qty_per_printer: a.unitQty, color_mode: a.colorMode, ...printerDiscountView(applied) } };
}

/** The printer line's extras as GET /api/cart shows them (0235); {} on a database without them. */
async function cartPrinterExtras(c: Context<AppContext>, items: Array<Record<string, unknown>>, config: PrinterServicesConfig | null, winterPack?: boolean) {
  const user = c.get('user')!;
  let choice: { plan_id: string; printer_cart_item_id: string } | null = null;
  try {
    choice = await c.env.DB.prepare('SELECT plan_id, printer_cart_item_id FROM cart_membership_choice WHERE user_id = ?').bind(user.id)
      .first<{ plan_id: string; printer_cart_item_id: string }>();
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
  }
  let membership: Record<string, unknown> | null = null;
  if (choice) {
    const plan = await membershipPlanById(c.env.DB, choice.plan_id);
    let quote: Record<string, unknown>;
    try {
      if (!plan || !config || !offeredMembershipTiers(config).includes(plan.tier)) throw badRequest('Not offered', MEMBERSHIP_NOT_OFFERED);
      quote = orderMembershipQuotePayload(await quoteOrderMembership(c.env.DB, user.id, plan, new Date().toISOString()));
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      quote = { ok: false, code: e.code ?? 'REFUSED', message: e.message, plan_id: choice.plan_id, printer_cart_item_id: choice.printer_cart_item_id };
    }
    membership = { plan_id: choice.plan_id, printer_cart_item_id: choice.printer_cart_item_id, quote };
  }
  // Each printer line's kit (its kit lines only) and its add-ons: which, their lines, and whether they still
  // match the owner's list. Totals are AFTER the owner's discount (it is inside the unit prices); before = the
  // same lines at their price before it.
  const byParent = new Map<string, Array<Record<string, unknown>>>();
  const addonsByParent = new Map<string, Array<Record<string, unknown>>>();
  for (const it of items) {
    const parent = (it.kit_line as { printer_cart_item_id?: string } | undefined)?.printer_cart_item_id;
    if (parent) byParent.set(parent, [...(byParent.get(parent) ?? []), it]);
    const addonParent = (it.addon_line as { printer_cart_item_id?: string } | undefined)?.printer_cart_item_id;
    if (addonParent) addonsByParent.set(addonParent, [...(addonsByParent.get(addonParent) ?? []), it]);
  }
  const money = (lines: Array<Record<string, unknown>>, key: 'kit_line' | 'addon_line') => {
    const total = lines.reduce((s, l) => s + (Number(l.unit_price_iqd) || 0) * (Number(l.qty) || 0), 0);
    const off = lines.reduce((s, l) => s + (Number((l[key] as { printer_discount?: { discount_unit_iqd?: number } }).printer_discount?.discount_unit_iqd) || 0) * (Number(l.qty) || 0), 0);
    return { total_iqd: total, before_iqd: total + off, discount_iqd: off };
  };
  const asAttached = (l: Record<string, unknown>) => ({
    product_id: String(l.productId), option_value_ids: (l.option_value_ids as string[]) ?? [], color_id: String(l.color_id ?? ''), qty: Number(l.qty) || 0,
  });
  for (const it of items) {
    const lines = byParent.get(String(it.id));
    if (lines?.length) {
      const kitId = String((lines[0].kit_line as { kit_id?: string }).kit_id ?? '');
      // «مهرجان الشتاء»: the winter pack is current only while it is offered (its lines: any colours, the pack's spools).
      const packSize = winterPackSize(kitId);
      const kit = packSize === null && config ? kitsForPrinter(config, String(it.productId), (it.option_value_ids as string[]) ?? []).find((k) => k.id === kitId) ?? null : null;
      it.kit = {
        kit_id: kitId,
        title: packSize !== null ? winterPackTitle(packSize) : kit?.title ?? null,
        line_ids: lines.map((l) => l.id),
        ...money(lines, 'kit_line'),
        // false = the owner changed or withdrew this kit: the checkout refuses (KIT_CHANGED) until it is chosen again.
        current: packSize !== null
          ? !!winterPack && winterPackLinesMatch(packSize, String(lines[0].productId), Number(it.qty) || 1, lines.map(asAttached))
          : !winterPack && !!kit && kitLinesMatch(kit, Number(it.qty) || 1, lines.map(asAttached)),
        // An owner kit while the winter pack is offered: the checkout refuses it (KIT_WINTER_PACK_ONLY).
        ...(packSize === null && winterPack ? { winter_pack_only: true } : {}),
      };
    }
    const addonLines = addonsByParent.get(String(it.id));
    if (addonLines?.length) {
      const byAddon = new Map<string, Array<Record<string, unknown>>>();
      for (const l of addonLines) {
        const id = String((l.addon_line as { addon_id?: string }).addon_id ?? '');
        byAddon.set(id, [...(byAddon.get(id) ?? []), l]);
      }
      // In the owner's add-on order (sort, then id), whatever order the lines were read in.
      const rank = (id: string) => {
        const a = config ? addonsOf(config).find((x) => x.id === id) : undefined;
        return a ? a.sort : Number.MAX_SAFE_INTEGER;
      };
      it.addons = [...byAddon].sort(([x], [y]) => rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0)).map(([addonId, ls]) => {
        const addon = config ? offeredAddon(config, { productId: String(it.productId), optionValueIds: (it.option_value_ids as string[]) ?? [] }, addonId) : null;
        return {
          addon_id: addonId,
          title: addon?.title ?? (config ? addonsOf(config).find((a) => a.id === addonId)?.title ?? null : null),
          line_ids: ls.map((l) => l.id),
          ...money(ls, 'addon_line'),
          // false = the owner changed or withdrew this add-on: the checkout refuses (ADDON_CHANGED).
          current: !!addon && addonLinesMatch(addon, Number(it.qty) || 1, ls.map(asAttached)),
        };
      });
    }
  }
  return { membership };
}

/**
 * «حد الفلامنت الشهري» AT THE CART (owner 2026-11-19; migration 0245).
 *
 * The checkout is the authority (worker/routes/orders.ts) — it also pools by
 * the DELIVERY phone, which the cart does not know yet. Here the same rule is
 * judged on what is known: this account's orders of the window and the
 * account's verified phone, plus what the cart will hold of the product after
 * this change (`after(held)`: `held` = the product's ordinary lines now, every
 * colour). Over the limit → 409 FILAMENT_LIMIT, nothing written. Nothing is
 * read for an admin, an unlimited plan or a rule switched off; a product that
 * is not filament costs one query.
 */
async function assertCartFilamentLimit(c: Context<AppContext>, productId: string, after: number | ((held: number) => number)): Promise<void> {
  const user = c.get('user')!;
  if (user.role === 'admin') return;
  const db = c.env.DB;
  const [config, tierStatus, heldRow, winter] = await Promise.all([
    getSetting(db, 'filamentMonthlyLimits'),
    getTierStatus(db, user.id),
    typeof after === 'number'
      ? Promise.resolve(null)
      : db.prepare(`SELECT COALESCE(SUM(qty), 0) AS qty FROM cart_items WHERE user_id = ? AND product_id = ? AND shipping_method_id = ''`)
          .bind(user.id, productId)
          .first<{ qty: number }>(),
    activeWinterEvent(c.env),
  ]);
  const tier = filamentTierKey(tierStatus);
  if (!config.enabled || config.per_tier[tier] === null) return;
  // «مهرجان الشتاء» (DECISIONS row 386): no filament limit while the event's perk is on — as if the rule were off.
  if (eventPerk(winter, 'noFilamentLimit')) return;
  const wanted = typeof after === 'number' ? after : after(Number(heldRow?.qty) || 0);
  if (wanted <= 0) return;
  const sinceIso = new Date(Date.now() - config.window_days * 86_400_000).toISOString();
  const { filament, used } = await readFilamentUsage(db, { userId: user.id, productIds: [productId], phoneKeys: [], sinceIso });
  if (filament.size === 0) return;
  const verdict = evaluateFilamentLimits({ config, tier, requested: new Map([[productId, wanted]]), filament, used });
  if (verdict.over.length > 0) throw filamentLimitError(verdict);
}

/**
 * «حدّك الشهري من هذا النوع» — the product page's note (0245): the limit this
 * account has on a filament product, what the window holds and what is left.
 * `{ applies: false }` for a product that is not filament, a rule that is off,
 * or an admin; `limit: null` for an unlimited plan (PRO).
 */
cartRoutes.get('/filament-limit', async (c) => {
  const user = c.get('user')!;
  const productId = str(c.req.query('productId'), 'productId', { min: 1, max: 60 });
  const db = c.env.DB;
  const [config, tierStatus, winter] = await Promise.all([getSetting(db, 'filamentMonthlyLimits'), getTierStatus(db, user.id), activeWinterEvent(c.env)]);
  if (!config.enabled || user.role === 'admin') return c.json({ success: true, applies: false });
  // «مهرجان الشتاء» (DECISIONS row 386): the product page shows no limit while none is enforced.
  if (eventPerk(winter, 'noFilamentLimit')) return c.json({ success: true, applies: false });
  const tier = filamentTierKey(tierStatus);
  const sinceIso = new Date(Date.now() - config.window_days * 86_400_000).toISOString();
  const { filament, used } = await readFilamentUsage(db, { userId: user.id, productIds: [productId], phoneKeys: [], sinceIso });
  if (filament.size === 0) return c.json({ success: true, applies: false });
  const verdict = evaluateFilamentLimits({ config, tier, requested: new Map([[productId, 0]]), filament, used });
  const p = verdict.products[0];
  return c.json({
    success: true,
    applies: true,
    tier,
    window_days: config.window_days,
    limit: verdict.limit,
    used: p?.used ?? 0,
    remaining: p?.remaining ?? null,
    next_tier: verdict.next_tier,
  });
});

cartRoutes.post('/items', async (c) => {
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const productId = str(body.productId, 'productId', { min: 1, max: 60 });
  const qty = int(body.qty, 'qty', { min: 1, max: QTY_INPUT_MAX, def: 1 });
  const legacyOptionId = str(body.optionId, 'optionId', { max: 60, required: false });
  // §7: one value per option group. The legacy single `optionId` is folded in
  // so an older client keeps working unchanged.
  const rawValueIds: unknown[] = Array.isArray(body.optionValueIds) ? body.optionValueIds : [];
  const optionValueIds = canonicalOptionValueIds(rawValueIds, legacyOptionId).slice(0, 12);
  const colorId = str(body.colorId, 'colorId', { max: 60, required: false });
  const transportMethod = parseTransportMethod(body.transportMethod);
  const fulfillmentType = parseFulfillmentType(body.fulfillmentType);
  const warrantyPlanId = str(body.warrantyPlanId, 'warrantyPlanId', { max: 60, required: false });
  // What the page believes THIS line holds (docs/ux/COLOUR-QUANTITIES.md §3.7),
  // optional: an older client sends none and keeps the old behaviour exactly.
  const inCart =
    body.inCart === undefined || body.inCart === null ? null : int(body.inCart, 'inCart', { min: 0, max: LINE_QTY_MAX });
  const shared: AddShared = { transportMethod, fulfillmentType, warrantyPlanId, services: servicesFromBody(body.services) };
  const line: AddLine = { optionValueIds, colorId, qty };

  // THE RULES ARE worker/lib/cartAdd.ts, shared with the batch door below
  // (docs/ux/COLOUR-QUANTITIES.md §4.2): the product read, the product-level
  // refusals, then every line-level refusal in the order this door always
  // spoke them.
  const product = await loadAddProduct(c, productId);

  // A COMPOSITION ROW TAKES ITS OWN DOOR (§5). It has no options, no colours,
  // no warranty plan and no stock of its own, so none of the ordinary
  // resolution below applies to it — and every figure it needs comes from the
  // same resolution pass the card and the detail page ran.
  if (isComposition(product)) {
    return await addCompositionLine(c, product, qty, transportMethod, body);
  }

  const actx = await loadAddContext(c, product, { warrantyPlanId });
  // Phase 7 (DECISIONS row 363): the posted choice is stored as the owner's delivery switches read it
  // (no delivery when the checkout decides it; Economy for a disabled Personal). Unchanged without them.
  shared.services = settledSelectionText(actx.ctx.printerServices ?? null, shared.services);
  const judged = judgeLevonisLineOrThrow(actx, line, shared);
  // The full selection is stored canonically sorted (judgeLevonisLineOrThrow):
  // option_id is the lexically first canonical value, never the authored
  // group order, because it participates in the unique key.
  const { canonical, canonicalJson } = judged;
  const primaryOption = canonical[0] ?? '';

  // ONE SHIPPING TYPE PER CART and ONE SELLER PER CART, checked before
  // anything is written — the same two rules, in the same function, for an
  // ordinary product and for a bundle.
  const replacing = await enforceCartScope(c, typeForTransport(transportMethod), body.replaceCart === true);

  // ONE PLAN PER LINE, AND THE LINE'S PLAN IS THE CUSTOMER'S TO CHANGE. The
  // merge key (user, product, option, colour) says nothing about the warranty,
  // so a second add of the same printer lands on the existing line — and must
  // not rewrite its extended-warranty choice on the way in: a chosen +24 would
  // vanish from both units, or a plan would be applied to a unit the customer
  // never picked it for. An add that names a DIFFERENT plan than the line
  // holds (including a line with none) is refused, naming the fix; an add that
  // names none keeps the line's plan (the CASE in the upsert).
  // A cart about to be emptied (`replacing`) holds no line to merge into —
  // but the line is read all the same: `inCart` is what the page saw BEFORE
  // the emptying (the same colour may sit there under another shipping type).
  const colourRows =
    replacing.length && inCart === null
      ? []
      : ((
          await c.env.DB
            .prepare(
              `SELECT * FROM cart_items
                WHERE user_id = ? AND product_id = ? AND color_id = ? AND shipping_method_id = ''`
            )
            .bind(user.id, productId, colorId)
            .all<{ id: string; option_id: string | null; option_value_ids: string | null; color_id: string | null; qty: number; warranty_plan_id: string | null; services?: string | null }>()
        ).results ?? []);
  const lineNow = colourRows.find((row) => String(row.option_id ?? '') === primaryOption && String(row.option_value_ids ?? '[]') === canonicalJson) ?? null;
  // A PRESS WHOSE ANSWER WAS LOST IS SAFE TO PRESS AGAIN. The upsert ADDS the
  // quantities, so a second press of 50 after a lost answer made 100. When the
  // page says what it believed the line held, a cart that holds something else
  // is refused with nothing written, and the page re-reads it.
  const inCartNow = heldLikeThePage(colourRows, canonical, colorId);
  if (inCart !== null && inCart !== inCartNow) {
    throw new HttpError(409, 'Your cart changed since this page read it, so nothing was added.', 'CART_LINES_CHANGED', {
      in_cart: inCartNow,
    });
  }
  const existingLine = replacing.length ? null : lineNow;
  if (existingLine && warrantyPlanId && warrantyPlanId !== String(existingLine.warranty_plan_id ?? '')) {
    throw conflict(
      'This printer is already in your cart with a different extended-warranty choice — change it from the cart.',
      CART_WARRANTY_CONFLICT
    );
  }
  // Phase 7: a line stored BEFORE the owner's switch may still say a delivery the switch now ignores. The same
  // purchase is not «a different package»: this add keeps the line's own text (every fence below compares text).
  if (existingLine && shared.services && String(existingLine.services ?? '') !== shared.services
    && settledSelectionText(actx.ctx.printerServices ?? null, String(existingLine.services ?? '')) === shared.services) {
    shared.services = String(existingLine.services);
  }
  // ONE SERVICES CHOICE PER LINE, the warranty plan's rule: a line already
  // holding a choice is never rewritten by another add (DECISIONS row 339).
  if (existingLine && shared.services && servicesClash(shared.services, existingLine.services)) {
    throw conflict('This printer is already in your cart with a different package — change it from the cart.', CART_SERVICES_CONFLICT);
  }
  // THE PRINTER'S MEMBERSHIP AND KIT (0235), judged before anything is written,
  // at the quantity the line will hold after this add.
  const extrasWanted = extrasChoiceOf(body);
  const lineQtyAfter = Math.min(judged.ceiling, (existingLine ? Number(existingLine.qty) || 0 : 0) + qty);
  // A kit (or add-on) already on this line must be able to follow the new quantity (review S14).
  if (existingLine && extrasWanted.kitId === undefined && extrasWanted.addonIds === undefined) await assertKitFollowsQty(c, String(existingLine.id), lineQtyAfter);
  const plannedExtras = await planPrinterExtras(c, {
    productId, optionValueIds: canonical,
    // The kit is judged against the type this printer row RESOLVES to (review S11).
    fulfillmentType: judged.lineType || fulfillmentType, transportMethod, qty: lineQtyAfter, services: shared.services,
    cartItemId: existingLine ? String(existingLine.id) : null,
  }, extrasWanted, { cartEmptied: replacing.length > 0 });
  // THE PRINTER AND ITS EXTRAS IN ONE BATCH (review S12): the extras find the
  // printer line by its unique key, so a new line and its kit land together.
  const extrasStatements = printerExtrasStatements(c.env.DB, user.id, {
    sql: `SELECT id FROM cart_items WHERE user_id = ? AND product_id = ? AND option_id = ? AND option_value_ids = ? AND color_id = ? AND shipping_method_id = ''`,
    binds: [user.id, productId, primaryOption, canonicalJson, colorId],
  }, plannedExtras);
  // «حد الفلامنت الشهري» (0245): every colour of this kind in the cart after this add, plus the window's orders.
  await assertCartFilamentLimit(c, productId, (held) => (replacing.length ? 0 : held) + qty);

  try {
    const written = await c.env.DB.batch([
      // The confirmed "empty the cart first", in the same transaction as the
      // line that replaces it (B15).
      ...replacing,
      upsertStatement(c.env.DB, user.id, productId, judged, line, shared, {
        clearServices: !!existingLine && !shared.services && String(existingLine.services ?? '') !== '' && !judged.servicesEnrolled,
      }),
      ...(extrasStatements.length && shared.services
        ? [
            // A concurrent add stored a different package on this line: its extras do not land either.
            c.env.DB.prepare(`UPDATE cart_items SET qty = qty WHERE id = (SELECT id FROM cart_items WHERE user_id = ? AND product_id = ? AND option_id = ? AND option_value_ids = ? AND color_id = ? AND shipping_method_id = '') AND services = ?`)
              .bind(user.id, productId, primaryOption, canonicalJson, colorId, shared.services),
            ...changedExactlyOne(c.env.DB),
          ]
        : []),
      ...extrasStatements,
    ]);
    // A concurrent add stored a different package on this line between the read above and this write.
    if (shared.services && (written[replacing.length]?.meta?.changes ?? 1) === 0) {
      throw conflict('This printer is already in your cart with a different package — change it from the cart.', CART_SERVICES_CONFLICT);
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (extrasStatements.length && isLostRace(e)) {
      // The package differs (a concurrent add) or another printer line took the membership meanwhile.
      const now = await c.env.DB.prepare(`SELECT services FROM cart_items WHERE user_id = ? AND product_id = ? AND option_id = ? AND option_value_ids = ? AND color_id = ? AND shipping_method_id = ''`)
        .bind(user.id, productId, primaryOption, canonicalJson, colorId).first<{ services: string | null }>();
      if (now && shared.services && servicesClash(shared.services, now.services)) {
        throw conflict('This printer is already in your cart with a different package — change it from the cart.', CART_SERVICES_CONFLICT);
      }
      throw conflict('Another printer in your cart already carries the membership — change it there.', CART_MEMBERSHIP_CONFLICT);
    }
    // A store line landed between this door's read and its write; the 0114
    // trigger refused the mix inside the statement.
    if (isCartSellerAbort(e)) throw await sellerConflictRefusal(c, PLATFORM_SCOPE, 'LEVONIS');
    throw e;
  }

  const { items, tier: t, tierActive: ta } = await loadCart(c);

  // `AddToCart` (03-EVENTS.md §3.5) — `best_effort` BY DESIGN: it is fired at
  // the subscribers over RPC in `waitUntil` and never written to the outbox,
  // because five D1 writes per add-to-cart in the customer database would buy
  // nothing a dropped telemetry event costs. The price is the one the cart
  // just resolved, not a second lookup.
  if (eventsEnabled(c.env)) {
    await emitAddToCart(c, items, productId, canonical, canonicalJson, colorId, qty);
  }
  queueCartAddForMeta(c, items, [{ productId, canonical, colorId, qty }]);

  return c.json({ success: true, items, tier: t, tierActive: ta, ...cartEstimateFlag(items) });
});

/**
 * Meta Conversions API: one AddToCart for what this request added, at the
 * dollar unit price the cart just resolved (the same line `emitAddToCart` reads).
 * Main site only; nothing waits on it (worker/lib/metaCapi.ts).
 */
function queueCartAddForMeta(
  c: Context<AppContext>,
  items: Array<Record<string, unknown>>,
  adds: Array<{ productId: string; canonical: string[]; colorId: string; qty: number }>
): void {
  const user = c.get('user');
  if (!user) return;
  const lines = adds.map((a) => {
    const line = items.find(
      (it) =>
        String(it.productId) === a.productId &&
        String(it.kind ?? '') !== 'gift' &&
        sameOptionValueIds(Array.isArray(it.option_value_ids) ? (it.option_value_ids as string[]) : [], a.canonical) &&
        String(it.color_id ?? '') === a.colorId
    );
    // The shop's own dollar price for the line (DECISIONS row 248); none on a line the cart cannot price in dollars.
    const cents = Number(line?.unit_price_usd_cents);
    return { product_id: a.productId, qty: a.qty, unit_usd_cents: line && Number.isInteger(cents) && cents >= 0 ? cents : null };
  });
  queueMetaAddToCart(c, user, lines);
}

/** One `AddToCart` event for one added line (best effort; see the single door). */
async function emitAddToCart(
  c: Context<AppContext>,
  items: Array<Record<string, unknown>>,
  productId: string,
  canonical: string[],
  canonicalJson: string,
  colorId: string,
  qty: number
) {
  const user = c.get('user')!;
  const line = items.find(
    (it) =>
      String(it.productId) === productId &&
      sameOptionValueIds(Array.isArray(it.option_value_ids) ? (it.option_value_ids as string[]) : [], canonical) &&
      String(it.color_id ?? '') === colorId
  );
  await emitBestEffort(
    c.env.DB,
    AddToCartV1,
    {
      user_hash: await dailyUserHash(user.id),
      product_id: productId,
      line_key: `${productId}:${canonicalJson}:${colorId}`,
      qty,
      seller_type: 'platform',
      price_iqd_snapshot: Math.max(0, Math.round(Number(line?.unit_price_iqd ?? 0))),
    },
    { aggregateId: user.id, actorId: user.id, waitUntil: waitUntilFrom(c) }
  );
}

/**
 * WHAT THE PAGE CALLS «THIS LINE» when it sends `inCart` (src/lib/colourQuantities.ts
 * `lineQtyIn`): every ordinary row of the product with the same selection AS
 * A SET (the legacy `option_id` when the column is empty) and the same colour,
 * summed. The guard compares like with like: a row written before `option_id`
 * was canonical is still «in the cart» to the page, and must be here too, or
 * the press is refused every time.
 */
function heldLikeThePage(
  rows: ReadonlyArray<{ option_id: string | null; option_value_ids: string | null; color_id: string | null; qty: number }>,
  canonical: readonly string[],
  colorId: string
): number {
  const want = [...canonical].sort().join(',');
  return rows.reduce((sum, row) => {
    const stored = safeParse<unknown>(row.option_value_ids, []);
    const ids = Array.isArray(stored) && stored.length ? stored.map(String) : row.option_id ? [String(row.option_id)] : [];
    if ([...ids].sort().join(',') !== want || String(row.color_id ?? '') !== colorId) return sum;
    return sum + (Number(row.qty) || 0);
  }, 0);
}

// ------------------------------------------------------- several colours, one add
//
// docs/ux/COLOUR-QUANTITIES.md §4. «50 of this colour, 5 of that»: one product,
// one shared selection (route, order type, warranty), up to forty lines that
// differ in their colour (or any option), added ALL OR NOTHING. Every line is
// judged by the single door's own rules (worker/lib/cartAdd.ts); the lines that
// draw on one stock counter are judged on their sum; and every write — the
// confirmed emptying of the cart included — lands in ONE D1 batch, which D1
// runs as one transaction. A customer never gets the black added and the white
// refused without being told: a refusal adds nothing.

/** The most lines one batch carries: the largest colour list in the catalogue is 30. */
export const BATCH_MAX_LINES = 40;

interface BatchLineInput extends AddLine {
  /** What the page believes the cart holds of this exact line; null = not sent. */
  inCart: number | null;
}

/** Refusal details for one line, carrying only what the single door's `details` already carries. */
function lineRefusal(index: number, line: AddLine, error: HttpError) {
  return {
    index,
    color_id: line.colorId,
    option_value_ids: line.optionValueIds,
    code: error.code ?? 'VALIDATION',
    message: error.message,
    ...(error.details ?? {}),
  };
}

function parseBatchLines(raw: unknown): BatchLineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw badRequest('lines must hold at least one line', 'VALIDATION');
  if (raw.length > BATCH_MAX_LINES) {
    throw badRequest(`At most ${BATCH_MAX_LINES} lines can be added at once`, 'BATCH_TOO_MANY_LINES', { max_lines: BATCH_MAX_LINES });
  }
  const lines = raw.map((entry, i): BatchLineInput => {
    const l = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const rawIds: unknown[] = Array.isArray(l.optionValueIds) ? l.optionValueIds : [];
    return {
      // No legacy `optionId`: the batch door has only new clients.
      optionValueIds: canonicalOptionValueIds(rawIds).slice(0, 12),
      colorId: str(l.colorId, `lines[${i}].colorId`, { max: 60, required: false }),
      qty: int(l.qty, `lines[${i}].qty`, { min: 1, max: QTY_INPUT_MAX }),
      inCart:
        l.inCart === undefined || l.inCart === null
          ? null
          : int(l.inCart, `lines[${i}].inCart`, { min: 0, max: LINE_QTY_MAX }),
    };
  });
  const sent = lines.filter((l) => l.inCart !== null).length;
  if (sent !== 0 && sent !== lines.length) {
    throw badRequest('inCart is sent on every line or on none', 'VALIDATION');
  }
  // TWO LINES WITH ONE IDENTITY WOULD MERGE INSIDE THE SAME TRANSACTION, and
  // one line would hold both quantities with nobody having asked for that.
  const seen = new Map<string, number>();
  for (const [i, l] of lines.entries()) {
    const key = `${optionValueIdsJson(l.optionValueIds)}|${l.colorId}`;
    const first = seen.get(key);
    if (first !== undefined) {
      throw badRequest('The same selection appears twice in this add', 'BATCH_DUPLICATE_LINE', { line_indexes: [first, i] });
    }
    seen.set(key, i);
  }
  return lines;
}

cartRoutes.post('/items/batch', async (c) => {
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  // 1. Parse with the single door's parsers, then the rate limit: a batch does
  //    up to forty times the validation work of one add.
  const productId = str(body.productId, 'productId', { min: 1, max: 60 });
  const transportMethod = parseTransportMethod(body.transportMethod);
  const fulfillmentType = parseFulfillmentType(body.fulfillmentType);
  const warrantyPlanId = str(body.warrantyPlanId, 'warrantyPlanId', { max: 60, required: false });
  const lines = parseBatchLines(body.lines);
  const shared: AddShared = { transportMethod, fulfillmentType, warrantyPlanId, services: servicesFromBody(body.services) };
  await rateLimit(c, 'cart_batch', 20, 60);

  // 2. The product-level refusals, once, with the single door's codes.
  const product = await loadAddProduct(c, productId);
  if (isComposition(product)) {
    throw badRequest('This product cannot be added in several lines at once — add it from its page.', 'BATCH_NOT_SUPPORTED');
  }
  const actx = await loadAddContext(c, product, { warrantyPlanId });
  // Phase 7: the posted choice as the owner's delivery switches read it (see the single add).
  shared.services = settledSelectionText(actx.ctx.printerServices ?? null, shared.services);

  // 3. Every line through the single door's rules. ALL refusals are collected,
  //    not only the first, so the page can mark every colour that needs fixing.
  const verdicts = lines.map((l) => judgeLevonisLine(actx, l, shared));
  const refused = verdicts.flatMap((v, i) => (v.ok ? [] : [lineRefusal(i, lines[i], v.error)]));
  if (refused.length > 0) {
    const first = verdicts.find((v) => !v.ok) as { ok: false; error: HttpError };
    throw new HttpError(first.error.status, first.error.message, first.error.code, { lines: refused });
  }
  const judged = verdicts.map((v) => (v as { ok: true; judged: JudgedLine }).judged);

  // 4. SHARED COUNTERS. Lines that draw on one stock counter are judged on
  //    their sum, keyed exactly as the checkout keys them — three colours on
  //    one shelf of 52 would otherwise each pass alone (50, 5 and 1) and reach
  //    a cart the checkout refuses.
  const demandLines = judged.map((j, i) => ({
    product_id: productId,
    qty: lines[i].qty,
    stock_targets: lineStockTargets(actx, j, lines[i], shared).targets,
  }));
  for (const [, counter] of demandByCounter(demandLines)) {
    if (counter.indexes.length < 2 || counter.available === null || counter.needed <= counter.available) continue;
    throw badRequest(
      actx.coarseStock ? 'There is not enough stock for these quantities together' : `Only ${counter.available} left for these colours together`,
      'QTY_UNAVAILABLE',
      {
        // A mystery-pool member's refusal names no count (§8.2 row 18).
        ...(actx.coarseStock ? {} : { available: counter.available }),
        preorder: counter.preorder,
        shared: true,
        line_indexes: counter.indexes,
      }
    );
  }

  // 5. ONE scope check for the whole batch: every line shares the route.
  const replacing = await enforceCartScope(c, typeForTransport(transportMethod), body.replaceCart === true);

  // 6. What the cart already holds of this product — one read, two bound
  //    parameters, never an IN list. It is read EVEN WHEN THE CART IS ABOUT TO
  //    BE EMPTIED: the page's `inCart` is what it saw in the cart before the
  //    press, and «empty the cart and add» over the same colour under another
  //    shipping type (3 Black by air, now 5 Black on the shelf) must compare
  //    with those 3 — against an emptied 0 it was refused on every press.
  const held = (
    (
      await c.env.DB
        .prepare(
          `SELECT * FROM cart_items
            WHERE user_id = ? AND product_id = ? AND shipping_method_id = ''`
        )
        .bind(user.id, productId)
        .all<{ id: string; option_id: string; option_value_ids: string; color_id: string; qty: number; warranty_plan_id: string | null; services?: string | null }>()
    ).results ?? []
  );
  const heldFor = (j: JudgedLine, l: AddLine) =>
    held.find(
      (row) =>
        String(row.option_id ?? '') === j.primaryOption &&
        String(row.option_value_ids ?? '[]') === j.canonicalJson &&
        String(row.color_id ?? '') === l.colorId
    ) ?? null;
  const inCartNow = judged.map((j, i) => heldLikeThePage(held, j.canonical, lines[i].colorId));
  // A cart about to be emptied holds no line to merge into: each line starts from 0.
  const existingFor = (j: JudgedLine, l: AddLine) => (replacing.length ? null : heldFor(j, l));
  const before = replacing.length ? judged.map(() => 0) : inCartNow;

  // A PRESS WHOSE ANSWER WAS LOST IS SAFE TO PRESS AGAIN. The page sends what
  // it believes each line holds; a second identical press after a lost answer
  // meets the doubled-up cart and is refused instead of adding 50 more
  // (CART_LINES_CHANGED — the store checkout's CART_CHANGED is another door's code).
  const changed = lines.flatMap((l, i) => (l.inCart !== null && l.inCart !== inCartNow[i] ? [{ index: i, in_cart: inCartNow[i] }] : []));
  if (changed.length > 0) {
    throw new HttpError(409, 'Your cart changed since this page read it, so nothing was added.', 'CART_LINES_CHANGED', { lines: changed });
  }

  // 6b. A SHARED SHELF COUNTS WHAT THE CART ALREADY HOLDS ON IT. Step 4 summed
  //     the batch's own lines; with Black 30 already in the cart, Black 20 +
  //     White 20 on one shelf of 52 passed it (40) and left a cart of 70 the
  //     checkout refuses. Here every line of this product that draws on a
  //     counter — the batch's (merged with what its own line holds) and the
  //     cart's other lines — is summed. A counter only ONE line draws on is a
  //     merge with itself, held to the ceiling as the single door holds it
  //     («set the most, never say no»), never refused here.
  if (!replacing.length) {
    const matched = new Set(judged.map((j, i) => heldFor(j, lines[i])?.id).filter(Boolean));
    const others = held.flatMap((row) => {
      if (matched.has(row.id)) return [];
      const stored = safeParse<unknown>(row.option_value_ids, []);
      const ids = canonicalOptionValueIds(Array.isArray(stored) ? stored : [], String(row.option_id ?? '')).slice(0, 12);
      const probe: AddLine = { optionValueIds: ids, colorId: String(row.color_id ?? ''), qty: 1 };
      // Judged at 1 only to find its counters; a line that can no longer be judged names none.
      const v = judgeLevonisLine(actx, probe, shared);
      return v.ok ? [{ product_id: productId, qty: Number(row.qty) || 0, stock_targets: lineStockTargets(actx, v.judged, probe, shared).targets }] : [];
    });
    const withCart = [
      ...demandLines.map((d, i) => ({ ...d, qty: d.qty + before[i] })),
      ...others,
    ];
    for (const [, counter] of demandByCounter(withCart)) {
      if (counter.lines.length < 2 || counter.available === null || counter.needed <= counter.available) continue;
      const mine = counter.indexes.filter((i) => i < lines.length);
      if (mine.length === 0) continue;
      const inCartHere = counter.lines.reduce((sum, l, k) => sum + (counter.indexes[k] < lines.length ? before[counter.indexes[k]] : l.qty), 0);
      const left = Math.max(0, counter.available - inCartHere);
      throw badRequest(
        actx.coarseStock ? 'There is not enough stock for these quantities together' : `Only ${left} more can be added for these colours together`,
        'QTY_UNAVAILABLE',
        {
          ...(actx.coarseStock ? {} : { available: left }),
          preorder: counter.preorder,
          shared: true,
          line_indexes: mine,
        }
      );
    }
  }
  // ONE PLAN PER LINE (the single door's rule, per line).
  if (warrantyPlanId) {
    const clashes = judged.flatMap((j, i) => {
      const row = existingFor(j, lines[i]);
      return row && warrantyPlanId !== String(row.warranty_plan_id ?? '')
        ? [{ index: i, color_id: lines[i].colorId, option_value_ids: lines[i].optionValueIds, code: CART_WARRANTY_CONFLICT }]
        : [];
    });
    if (clashes.length > 0) {
      throw new HttpError(
        409,
        'This printer is already in your cart with a different extended-warranty choice — change it from the cart.',
        CART_WARRANTY_CONFLICT,
        { lines: clashes }
      );
    }
  }
  if (shared.services) {
    const clashes = judged.flatMap((j, i) => {
      const row = existingFor(j, lines[i]);
      return row && servicesClash(shared.services, row.services)
        ? [{ index: i, color_id: lines[i].colorId, option_value_ids: lines[i].optionValueIds, code: CART_SERVICES_CONFLICT }]
        : [];
    });
    if (clashes.length > 0) {
      throw new HttpError(409, 'This printer is already in your cart with a different package — change it from the cart.', CART_SERVICES_CONFLICT, { lines: clashes });
    }
  }

  // 6c. «حد الفلامنت الشهري» (0245): the whole product after this add — every colour — plus the window's orders.
  await assertCartFilamentLimit(
    c,
    productId,
    (replacing.length ? 0 : held.reduce((sum, row) => sum + (Number(row.qty) || 0), 0)) + lines.reduce((sum, l) => sum + l.qty, 0)
  );

  // 7. Every write in ONE batch: the confirmed emptying and every line, or none.
  try {
    const written = await c.env.DB.batch([
      ...replacing,
      ...judged.map((j, i) => {
        const row = existingFor(j, lines[i]);
        return upsertStatement(c.env.DB, user.id, productId, j, lines[i], shared, {
          clearServices: !!row && !shared.services && String(row.services ?? '') !== '' && !j.servicesEnrolled,
        });
      }),
    ]);
    // The upsert's own fence (a concurrent add stored a different package on a line): refused, named per line.
    if (shared.services) {
      const lost = judged.flatMap((_, i) =>
        (written[replacing.length + i]?.meta?.changes ?? 1) === 0
          ? [{ index: i, color_id: lines[i].colorId, option_value_ids: lines[i].optionValueIds, code: CART_SERVICES_CONFLICT }]
          : []
      );
      if (lost.length > 0) {
        throw new HttpError(409, 'This printer is already in your cart with a different package — change it from the cart.', CART_SERVICES_CONFLICT, { lines: lost });
      }
    }
  } catch (e) {
    if (isCartSellerAbort(e)) throw await sellerConflictRefusal(c, PLATFORM_SCOPE, 'LEVONIS');
    throw e;
  }

  // 8. The cart as it now is, and what each line became — a merge held to the
  //    ceiling is reported, never silent.
  const { items, tier: t, tierActive: ta } = await loadCart(c);
  const added = judged.map((j, i) => {
    const line = (items as Array<Record<string, unknown>>).find(
      (it) =>
        String(it.productId) === productId &&
        String(it.kind ?? '') !== 'gift' &&
        sameOptionValueIds(Array.isArray(it.option_value_ids) ? (it.option_value_ids as string[]) : [], j.canonical) &&
        String(it.color_id ?? '') === lines[i].colorId
    );
    const after = Number(line?.qty ?? 0);
    return {
      index: i,
      line_id: line ? String(line.id) : null,
      option_value_ids: j.canonical,
      color_id: lines[i].colorId,
      requested: lines[i].qty,
      before: before[i],
      after,
      capped: after < before[i] + lines[i].qty,
    };
  });

  // 9. `AddToCart` per line, best effort, under the single door's gate.
  if (eventsEnabled(c.env)) {
    for (const [i, j] of judged.entries()) {
      await emitAddToCart(c, items, productId, j.canonical, j.canonicalJson, lines[i].colorId, lines[i].qty);
    }
  }
  queueCartAddForMeta(c, items, judged.map((j, i) => ({ productId, canonical: j.canonical, colorId: lines[i].colorId, qty: lines[i].qty })));

  return c.json({ success: true, items, tier: t, tierActive: ta, ...cartEstimateFlag(items), added });
});

/**
 * EDIT ONE BUNDLE LINE — a quantity, or a different set of choices (§10).
 *
 * A quantity above `min(max_bundles, max_qty_per_order, 99)` is REFUSED with
 * `BUNDLE_QTY_LIMIT` naming the number, never silently clamped: the cart
 * already refuses a quantity rather than rewriting the one number the customer
 * is touching, and the composition availability exposes `max_qty` so the
 * stepper disables at the limit before they get there.
 *
 * A CHOICE EDIT RECOMPUTES THE LINE IDENTITY, which may merge this line into
 * another one that already holds the same choices — and the response says so
 * (`merged_into`), rather than leaving the customer with two lines they cannot
 * tell apart or one that silently swallowed the other.
 */
async function patchCompositionLine(
  c: Context<AppContext>,
  existing: Record<string, unknown>,
  product: Record<string, unknown>,
  body: Record<string, unknown>
) {
  const user = c.get('user')!;
  const id = String(existing.id);
  const productId = String(product.id);
  const label = String(product.name_ar || product.name || productId);
  const qty = body.qty !== undefined ? int(body.qty, 'qty', { min: 1, max: QTY_INPUT_MAX }) : Number(existing.qty) || 1;

  // §7.5 / §15.1 rule 9 — the same per-user bound as the add and the quote.
  await rateLimit(c, 'composition_quote', 60, 300);

  const [{ tier, active: tierActive, status, ctx }, loaded, storedChoices] = await Promise.all([
    cartPricing(c),
    loadBundleComponents(c.env.DB, [productId]),
    loadCartChoices(c.env.DB, [id]),
  ]);
  const isMystery = String(product.composition) === 'mystery';
  const components: BundleComponentRow[] = loaded.byBundle.get(productId) ?? [];
  if (components.length === 0 && !isMystery) throw badRequest(`"${label}" is not available right now`, 'OFFER_INACTIVE');

  // An edit that names no choices keeps the ones the line already holds; one
  // that names them is re-validated from scratch against the admin's rows.
  // A mystery line has nothing to edit but its quantity.
  const editing = !isMystery && body.bundleChoices !== undefined;
  const choices = isMystery
    ? new Map<string, ComponentChoice>()
    : editing
      ? resolveChoiceSet(components, parseBundleChoices(body.bundleChoices), label)
      : restoreChoiceSet(components, storedChoices.get(id));

  const joined = await loadCompositionRows(c.env.DB, [productId]);
  const row = joined.get(productId);
  if (!row) throw notFound('Cart item not found');
  const method = String(existing.transport_method ?? '');
  const resolvedMap = await resolveCompositionLines(
    c.env.DB,
    // The line's STORED route — the same one the mystery pre-pass below reads,
    // and the one the checkout will resolve this line with.
    [{ key: productId, row, choices, transportMethod: method }],
    { tier, tierActive, proPolicy: ctx.proPolicy, transportDefaults: ctx.transportDefaults, status, nowMs: Date.now() }
  );
  let mysteryCtx: MysteryContext | null = null;
  if (isMystery) {
    const ctxs = await resolveMysteryLines(
      c.env.DB,
      [{ key: productId, bundle: resolvedMap.get(productId)!, familyId: mysteryFamilyOf(existing), transportMethod: method }],
      Date.now()
    );
    applyMysteryToBundles(ctxs, resolvedMap);
    mysteryCtx = ctxs.get(productId) ?? null;
  }
  const b = resolvedMap.get(productId)!;
  if (mysteryCtx) refuseMystery(mysteryCtx, label);
  refuseComposition(b, qty, label, isMystery ? {} : { transportMethod: method });
  refusePhysicalLines(mysteryCtx ? mysteryPhysicalLines(mysteryCtx, qty) : physicalLines(b, qty));

  const key = isMystery
    ? compositionKey(mysteryKeyInput(mysteryFamilyOf(existing)))
    : compositionKey(keyInput(choices));
  const identityIds = canonicalOptionValueIds(isMystery ? [mysteryFamilyOf(existing)] : []);
  const identityJson = optionValueIdsJson(identityIds);
  const currentKey = String(existing.option_id ?? '');
  let mergedInto: string | null = null;
  if (key !== currentKey) {
    const twin = await c.env.DB
      .prepare(
        `SELECT id, qty FROM cart_items
          WHERE user_id = ? AND product_id = ? AND option_id = ? AND option_value_ids = ?
            AND color_id = '' AND shipping_method_id = '' AND id <> ?`
      )
      .bind(user.id, productId, key, identityJson, id)
      .first<{ id: string; qty: number }>();
    if (twin) {
      // The same bundle with the same choices is the same line. The two are
      // merged rather than left as two rows that render identically, and the
      // merged quantity is judged against the cap like any other add.
      const total = Math.min(LINE_QTY_MAX, (Number(twin.qty) || 0) + qty);
      refuseComposition(b, total, label);
      mergedInto = twin.id;
      await c.env.DB.batch([
        c.env.DB.prepare('UPDATE cart_items SET qty = ? WHERE id = ? AND user_id = ?').bind(total, twin.id, user.id),
        c.env.DB.prepare('DELETE FROM cart_items WHERE id = ? AND user_id = ?').bind(id, user.id),
        ...cartChoiceStatements(c.env.DB, user.id, productId, key, identityIds, choices),
      ]);
      const cart = await loadCart(c);
      return c.json({
        success: true,
        items: cart.items,
        tier: cart.tier,
        tierActive: cart.tierActive,
        ...cartEstimateFlag(cart.items),
        merged_into: mergedInto,
      });
    }
  }

  await c.env.DB.batch([
    c.env.DB
      .prepare('UPDATE cart_items SET qty = ?, option_id = ?, option_value_ids = ? WHERE id = ? AND user_id = ?')
      .bind(qty, key, identityJson, id, user.id),
    ...cartChoiceStatements(c.env.DB, user.id, productId, key, identityIds, choices),
  ]);

  const { items, tier: t, tierActive: ta } = await loadCart(c);
  return c.json({ success: true, items, tier: t, tierActive: ta, ...cartEstimateFlag(items) });
}

/** The stored choices, re-checked against the components as they are TODAY. A
 *  component the admin pinned or removed since the line was written makes the
 *  stored row illegal, and it is refused by name rather than carried on. */
function restoreChoiceSet(
  components: BundleComponentRow[],
  stored: Map<string, ComponentChoice> | undefined
): Map<string, ComponentChoice> {
  const submitted = components
    .filter((c) => c.customer_picks_option || c.customer_picks_color || c.optional)
    .map((c) => {
      const ch = stored?.get(c.id);
      return {
        componentId: c.id,
        optionValueIds: c.customer_picks_option ? (ch?.option_value_ids ?? []) : [],
        colorId: c.customer_picks_color ? (ch?.color_id ?? '') : '',
        included: ch ? ch.included : true,
      };
    });
  return resolveChoiceSet(components, submitted, '');
}

cartRoutes.patch('/items/:id', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));

  const existing = await c.env.DB.prepare('SELECT * FROM cart_items WHERE id = ? AND user_id = ?')
    .bind(id, user.id)
    .first<Record<string, unknown>>();
  if (!existing) throw notFound('Cart item not found');
  // A GIFT LINE IS FIXED (0175): its quantity, model, colour, type and route
  // are the gift's. Nothing on it is editable from the cart — it can only be
  // removed (DELETE), which returns the gift to «redeemed» by itself.
  if (giftEntitlementIdOf(existing)) {
    throw conflict('A gift line is fixed: its quantity and options cannot change. You can only remove it.', 'GIFT_LINE_LOCKED');
  }
  // A FILAMENT-KIT LINE FOLLOWS ITS PRINTER (0235): its quantity is the printer's × the kit's count. So does
  // an add-on line (phase 4): remove it, or change it on the printer.
  if (existing.kit_parent_id) {
    throw conflict('A filament-kit line follows its printer — change the printer or its kit.', KIT_LINE_LOCKED);
  }

  const lineProduct = await c.env.DB.prepare('SELECT id, name, name_ar, composition FROM products WHERE id = ?')
    .bind(existing.product_id)
    .first<Record<string, unknown>>();
  if (lineProduct && String(lineProduct.composition ?? '') !== '') {
    return await patchCompositionLine(c, existing, lineProduct, body);
  }

  // SELLABLE, BEFORE ANYTHING IS RESOLVED OR STOCKED (DECISIONS row 240): a line whose product is not for sale
  // is never edited, and this door makes no stock claim for it («Only N left», OUT_OF_STOCK) — none exists for
  // a product nobody priced. 409 PRICE_NOT_AVAILABLE while it is still shown, else 409
  // PRODUCT_CURRENTLY_UNAVAILABLE (the checkout's answer). The row is not written.
  const lineProductId = String(existing.product_id ?? '');
  const lineState = await (await listing(c.env.DB)).sellableAndCatalogOnly([lineProductId]);
  if (!lineState.sellable.has(lineProductId)) {
    if (lineState.catalogOnly.has(lineProductId)) throw priceNotAvailable();
    throw new HttpError(409, serverMessage('PRODUCT_CURRENTLY_UNAVAILABLE'), 'PRODUCT_CURRENTLY_UNAVAILABLE', { product_ids: [lineProductId] });
  }

  const qty = body.qty !== undefined ? int(body.qty, 'qty', { min: 1, max: QTY_INPUT_MAX }) : (existing.qty as number);
  // A printer's kit follows its quantity (0235): refused up front when it could not (review S14).
  if (body.qty !== undefined) await assertKitFollowsQty(c, id, qty);
  // «حد الفلامنت الشهري» (0245): judged only when the line grows — lowering a quantity is never refused.
  const qtyBefore = Number(existing.qty) || 0;
  if (qty > qtyBefore) await assertCartFilamentLimit(c, lineProductId, (held) => held - qtyBefore + qty);
  const submittedOptionId =
    body.optionId !== undefined ? str(body.optionId, 'optionId', { max: 60, required: false }) : null;
  const patchRawIds: unknown[] = Array.isArray(body.optionValueIds) ? body.optionValueIds : [];
  const optionValueIds =
    body.optionValueIds !== undefined
      ? canonicalOptionValueIds(patchRawIds, submittedOptionId ?? '').slice(0, 12)
      : submittedOptionId !== null
        ? canonicalOptionValueIds([], submittedOptionId)
        : canonicalOptionValueIds(selectionFromCartRow(existing).optionValueIds ?? []);
  const optionId = optionValueIds[0] ?? '';
  const colorId =
    body.colorId !== undefined ? str(body.colorId, 'colorId', { max: 60, required: false }) : String(existing.color_id);
  const transportMethod =
    body.transportMethod !== undefined
      ? parseTransportMethod(body.transportMethod)
      : String(existing.transport_method ?? '');
  const fulfillmentType =
    body.fulfillmentType !== undefined
      ? parseFulfillmentType(body.fulfillmentType)
      : String(existing.fulfillment_type ?? '');
  const warrantyPlanId =
    body.warrantyPlanId !== undefined
      ? str(body.warrantyPlanId, 'warrantyPlanId', { max: 60, required: false })
      : String(existing.warranty_plan_id ?? '');
  // The cart's «change package» sends a new choice; otherwise the line keeps its own.
  const servicesPosted = body.services !== undefined;
  let services = servicesPosted ? servicesFromBody(body.services) : String(existing.services ?? '');

  // The one-type rule has a second door. POST /items guards the ADD, but
  // editing an existing line's transport changes its type in place — and in a
  // two-line cart that is exactly the mix the rule forbids, arrived at from
  // the cart screen instead of the product screen. Only the OTHER lines are
  // consulted: re-typing the only line in the cart re-types the whole cart,
  // which is legal and is how a customer switches air to sea.
  const incomingType = typeForTransport(transportMethod);
  if (typeForTransport(existing.transport_method) !== incomingType) {
    const { results: otherLines } = await c.env.DB
      .prepare('SELECT transport_method FROM cart_items WHERE user_id = ? AND id != ?')
      .bind(user.id, id)
      .all<{ transport_method: string }>();
    const otherType = cartShippingType(otherLines);
    if (otherType !== null && otherType !== incomingType) {
      throw badRequest(
        'Your cart holds items with a different shipping type. It must be emptied to add this one.',
        'CART_SHIPPING_CONFLICT',
        { cart_shipping_type: otherType, incoming_shipping_type: incomingType }
      );
    }
  }

  const product = await c.env.DB.prepare('SELECT * FROM products WHERE id = ?')
    .bind(existing.product_id)
    .first<Record<string, unknown>>();
  // A vanished product can never be validated — reject instead of skipping
  // validation (previous behavior silently accepted any selection here).
  if (!product) throw badRequest('This product no longer exists — please remove it from your cart');

  const [{ tier, active: tierActive, ctx }, views, isPrinter, estimateOrdering] = await Promise.all([
    cartPricing(c),
    loadRelationsViews(c.env.DB, [{ id: String(existing.product_id), inventory_mode: product.inventory_mode }]),
    // Setting or changing the plan from the cart's disclosure runs the same
    // printers-only gate as the add; clearing it ('') needs no check.
    warrantyPlanId ? isPrinterProduct(c.env.DB, String(existing.product_id)) : Promise.resolve(false),
    // «سعر تقديري» (migration 0218): the owner's ordering switch, read for a LABELLED product only — the add
    // door's own read (worker/lib/cartAdd.ts), so the two doors cannot disagree about it.
    estimateOrderingOf(c.env.DB, product),
  ]);
  refuseNonPrinterWarranty(isPrinter, warrantyPlanId);
  // Phase 7: a posted choice is stored as the owner's delivery switches read it (see the add door).
  if (servicesPosted) services = settledSelectionText(ctx.printerServices ?? null, services);
  const view = views.get(String(existing.product_id));
  const { doc, resolved, selectionErrors, servicesStale } = resolveCartLine(
    product,
    { optionId, optionValueIds, colorId, transportMethod, fulfillmentType, warrantyPlanId, services, servicesStored: !servicesPosted },
    tier,
    tierActive,
    ctx,
    view,
    'prepaid',
    isPrinter
  );
  // A stored choice the list no longer offers is cleared by this write (the line is a legacy line now).
  if (servicesStale) services = '';
  if (offerPriceRefusal(resolved.errors)) {
    throw badRequest('This offer is not available right now', 'OFFER_INACTIVE');
  }
  const servicesRefusal = resolved.errors.find((e) => SERVICES_CODES.has(e));
  if (servicesRefusal) throw badRequest('Choose and confirm how you want this printer', servicesRefusal);
  if (resolved.errors.includes(SKU_STRICT_ERROR)) {
    refuseIncompleteSelection(saleAvailability(doc, { optionValueIds, colorId: colorId || null, qty: 1 }));
    throw badRequest('That option is not available right now', SKU_STRICT_ERROR);
  }
  if (resolved.errors.length > 0) {
    throw badRequest(`Invalid selection: ${resolved.errors.join(', ')}`, 'VALIDATION');
  }
  if (selectionErrors.length > 0) {
    throw badRequest(`Invalid selection: ${selectionErrors.join(', ')}`, 'VALIDATION');
  }

  // §8.2 row 18, on the PATCH door as well: "Only N left" from a qty bump is
  // the same oracle the add path carried.
  const coarseStock =
    (
      await degradeIfSchemaMissing(
        'mystery pools (migration 0061)',
        () => activePoolProductIds(c.env.DB, [String(existing.product_id)]),
        new Set<string>()
      )
    ).size > 0;
  const availability = saleAvailability(doc, {
    optionValueIds,
    colorId: colorId || null,
    qty,
    coarseStock,
    transportDefaults: ctx.transportDefaults,
    inventory: view
      ? snapshotFrom(view, {
          stock: doc.stock,
          reserved: Number(product.stock_reserved ?? 0),
          low_stock_threshold: (product.low_stock_threshold as number | null) ?? null,
        })
      : undefined,
    links: view?.links,
    // The same rule as the add door: the stored/incoming ORDER TYPE decides
    // which counter this line is judged against (DECISION 4).
    preferredType: fulfillmentType || (transportMethod ? 'pre_order' : null),
    capacity: view ? capacityFrom(view, optionValueIds) : null,
    transportMethod,
  });
  // An update may also CLEAR a chosen option (an explicit empty list is the
  // new selection) — the same rule as an add.
  refuseIncompleteSelection(availability);
  const patchType = lineOrderType(availability, fulfillmentType, transportMethod);
  // «سعر تقديري» (docs/SMART_PRICING.md §6.1): the line update refuses as the add does — an estimated SKU by
  // pre-order only, and nothing while the owner has paused ordering at estimates — in the add's own order.
  const estimate = estimateLineRefusal(doc, { optionValueIds, colorId }, patchType, estimateOrdering);
  if (estimate) throw estimate;
  // The same rule on the edit door, typed the same way: changing the quantity
  // of a pre-order must not silently re-type the line when its quota filled up,
  // and a PATCH that carries a transport with no stated type is the same row
  // the add door writes.
  const statedPatch = unusableOrderType(availability, patchType);
  if (statedPatch) throw badRequest(statedPatch.message, statedPatch.code);
  if (availability.mode === 'unavailable') {
    throw badRequest(
      availability.reason === 'PREORDER_CAPACITY_EXHAUSTED'
        ? 'The pre-order quota for this selection is full.'
        : `This item cannot be updated right now (${availability.reason ?? 'UNAVAILABLE'})`,
      availability.reason ?? 'UNAVAILABLE'
    );
  }
  if (!availability.qty_ok) throw refuseQty(availability);

  const canonical = canonicalOptionValueIds(optionValueIds);
  const canonicalJson = optionValueIdsJson(canonical);
  // Stable line identity, never the mutable authored group order. The price
  // was resolved above through resolveCartLine, which orders this same set by
  // active relation groups without changing what is stored or indexed.
  const primaryOption = canonical[0] ?? '';
  const shippingMethodId = String(existing.shipping_method_id ?? '');

  // Editing a line into an already-existing complete selection must be a
  // named conflict, not a UNIQUE-index exception and generic 500.
  const identityTwin = await c.env.DB
    .prepare(
      `SELECT id FROM cart_items
        WHERE user_id = ? AND product_id = ? AND option_id = ? AND option_value_ids = ?
          AND color_id = ? AND shipping_method_id = ? AND id <> ?`
    )
    .bind(user.id, existing.product_id, primaryOption, canonicalJson, colorId, shippingMethodId, id)
    .first<{ id: string }>();
  if (identityTwin) {
    throw conflict(
      'This exact option and colour combination is already in your cart.',
      'CART_LINE_ALREADY_EXISTS'
    );
  }
  await c.env.DB.prepare(
    `UPDATE cart_items SET qty = ?, option_id = ?, option_value_ids = ?, color_id = ?,
            transport_method = ?, fulfillment_type = ?, warranty_plan_id = ?${'services' in existing ? ', services = ?' : ''}
      WHERE id = ? AND user_id = ?`
  )
    .bind(
      qty, primaryOption, canonicalJson, colorId,
      transportMethod, fulfillmentType, warrantyPlanId, ...('services' in existing ? [services] : []), id, user.id
    )
    .run();

  const { items, tier: t, tierActive: ta } = await loadCart(c);
  return c.json({ success: true, items, tier: t, tierActive: ta, ...cartEstimateFlag(items) });
});

/**
 * Empties the cart.
 *
 * Exists for the shipping-type conflict: "empty the cart and add this item"
 * is one confirmed intent, and POST /items with `replaceCart: true` does it
 * atomically. This is the plain version for a customer who just wants to
 * start over, and it never touches anything but their own rows.
 */
/**
 * THE PRINTER'S MEMBERSHIP AND KIT, CHANGED FROM THE CART (0235):
 *   PUT /api/cart/items/:id/extras   { membershipPlanId?: string | null, kitId?: string | null,
 *                                     kitColors?: { productId: colourId | 'random' },
 *                                     addonIds?: string[] | null, addonColors?: { addonId: colourId | 'random' } }
 * An omitted field is left as it is; null removes it. Only an enrolled
 * printer line that holds a package may carry any. `kitColors` without
 * `kitId` re-chooses the printer's current kit with those colours (phase 4).
 */
cartRoutes.put('/items/:id/extras', async (c) => {
  // Each call re-prices a kit item by item through the cart's own door (review S10).
  await rateLimit(c, 'cart_printer_extras', 30, 60);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const row = await c.env.DB.prepare('SELECT * FROM cart_items WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).first<Record<string, unknown>>();
  if (!row) throw notFound('Cart item not found');
  if (row.kit_parent_id) throw conflict('A filament-kit line follows its printer — change the kit on the printer.', KIT_LINE_LOCKED);
  const sel = selectionFromCartRow(row);
  const choice = extrasChoiceOf(body);
  const optionValueIds = canonicalOptionValueIds(sel.optionValueIds ?? []);
  const services = String(row.services ?? '');
  const qty = Number(row.qty) || 1;
  // The kit is judged against the type this printer row RESOLVES to (review S11).
  const shipping = choice.kitId || choice.kitColors || choice.addonIds?.length
    ? await printerResolvedShipping(c, { productId: String(row.product_id), optionValueIds, colorId: sel.colorId, fulfillmentType: sel.fulfillmentType, transportMethod: sel.transportMethod, qty, services })
    : { fulfillmentType: sel.fulfillmentType, transportMethod: sel.transportMethod };
  const planned = await planPrinterExtras(c, {
    productId: String(row.product_id), optionValueIds, ...shipping, qty, services, cartItemId: String(row.id),
  }, choice);
  await writePrinterExtras(c, String(row.id), planned);
  const cart = await loadCart(c);
  return c.json({ success: true, items: cart.items, unavailable_lines: cart.unavailable_lines, tier: cart.tier, tierActive: cart.tierActive, printer_extras: cart.printer_extras, ...cartEstimateFlag(cart.items) });
});

cartRoutes.delete('/', async (c) => {
  const user = c.get('user')!;
  const res = await c.env.DB.prepare('DELETE FROM cart_items WHERE user_id = ?').bind(user.id).run();
  return c.json({ success: true, removed: res.meta.changes ?? 0 });
});

cartRoutes.delete('/items/:id', async (c) => {
  const user = c.get('user')!;
  // A filament-kit line follows its printer (0235): the kit is removed from the printer, never one item of it.
  // An add-on line (phase 4) is the customer's own tick: it may be removed alone.
  const line = await c.env.DB.prepare('SELECT * FROM cart_items WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).first<Record<string, unknown>>();
  if (line?.kit_parent_id && !line.addon_id) throw conflict('A filament-kit line follows its printer — remove the kit from the printer.', KIT_LINE_LOCKED);
  await c.env.DB.prepare('DELETE FROM cart_items WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), user.id)
    .run();
  const { items, unavailable_lines, tier, tierActive } = await loadCart(c);
  return c.json({ success: true, items, unavailable_lines, tier, tierActive, ...cartEstimateFlag(items) });
});

// ---------------------------------------------------------------------------
// MERCHANT PRODUCTS IN THE SAME CART
//
// The same cart table, the same customer, the same checkout — one cart
// infrastructure (§14). What differs is the seller, and the seller is what
// decides whether two lines can sit together.
//
// PRICE IS NEVER TAKEN FROM THE BROWSER (§17). The client sends an id and a
// quantity; everything that costs money is read from D1 here. A client that
// posts `price_iqd` is ignored, not trusted and not rejected-with-a-hint.
// ---------------------------------------------------------------------------

/**
 * Loads a merchant product that is actually buyable right now — by THIS
 * customer, from a store that may take THIS order (B11, B17).
 *
 * Each refusal names only what a shopper needs to know. "This store is not
 * taking orders" is true whether the merchant paused it, an admin suspended
 * it, or their subscription lapsed — a customer has no business being told
 * which, and a probe learns nothing about another account's billing. The
 * rule itself is the store's owner's own (`storeTakesOrders`), the one the
 * checkout asks too, so the cart and the checkout cannot disagree.
 */
async function loadBuyableMerchantProduct(c: Context<AppContext>, productId: string) {
  const user = c.get('user')!;
  const row = await c.env.DB.prepare(
    `SELECT p.*, s.id AS s_id, s.slug AS s_slug, s.name AS s_name, s.status AS s_status,
            m.id AS m_id, m.name AS m_name, m.status AS m_status
       FROM community_products p
       JOIN merchant_stores s ON s.id = p.store_id
       JOIN community_merchants m ON m.id = p.merchant_id
      WHERE p.id = ?`
  ).bind(productId).first<Record<string, unknown>>();

  if (!row) throw notFound('Product not found');
  // A PRIVATE product (0152) is its one customer's: published but never public.
  // To that customer it is buyable until it expires; to anyone else — another
  // customer, the store itself, a guessed id — it does not exist.
  const privateFor = typeof row.audience_user_id === 'string' && row.audience_user_id ? String(row.audience_user_id) : null;
  if (privateFor) {
    const now = new Date().toISOString();
    const expired = typeof row.custom_expires_at === 'string' && row.custom_expires_at !== '' && row.custom_expires_at <= now;
    if (privateFor !== user.id || row.lifecycle !== 'active' || row.publish_state !== 'published' || row.admin_hidden_at || expired) {
      throw notFound('Product not found');
    }
  } else if (row.lifecycle !== 'active' || row.status !== 'active') throw notFound('Product not found');
  const ctx = await storeById(c.env.DB, String(row.s_id));
  if (!ctx || ctx.merchant.id !== String(row.m_id)) {
    throw badRequest('This store is not taking orders right now', 'STORE_CLOSED');
  }
  if (isOwnStore(ctx, user.id)) {
    throw new HttpError(403, 'A store cannot buy from itself', 'OWN_STORE_PURCHASE');
  }
  refuseDemoStorePurchase(ctx);
  if (!(await storeTakesOrders(c.env.DB, ctx)).ok) {
    throw badRequest('This store is not taking orders right now', 'STORE_CLOSED');
  }
  return row;
}

cartRoutes.post('/merchant-items', async (c) => {
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const productId = str(body.productId, 'productId', { min: 1, max: 60 });
  const qty = int(body.qty, 'qty', { min: 1, max: QTY_INPUT_MAX, def: 1 });
  let optionId = str(body.optionId, 'optionId', { max: 60, required: false });
  let colorId = str(body.colorId, 'colorId', { max: 60, required: false });
  const variantId = str(body.variantId, 'variantId', { max: 64, required: false });
  const replaceCart = body.replaceCart === true;

  const product = await loadBuyableMerchantProduct(c, productId);

  /*
   * THE CONVERSATION THIS ADD CAME FROM (0152) — so the order it becomes is
   * announced there («تم إنشاء الطلب»). A private product carries its own; a
   * product card names its thread, accepted only when that thread IS this
   * customer's with this store. A thread that is not is simply not recorded:
   * the add itself stands, and nothing about the price depends on it.
   */
  let originChatId: string | null =
    typeof product.origin_chat_id === 'string' && product.origin_chat_id ? String(product.origin_chat_id) : null;
  if (!originChatId && typeof body.origin_chat_id === 'string' && body.origin_chat_id) {
    const claimed = str(body.origin_chat_id, 'origin_chat_id', { min: 1, max: 60 });
    const thread = await storeThreadOf(c.env.DB, claimed);
    if (thread && thread.store_id === String(product.s_id) && thread.customer_id === user.id) originChatId = claimed;
  }

  /**
   * A PRODUCT WITH VARIANTS IS BOUGHT AS ONE OF THEM (merchant platform W2-F).
   * The variant must be an ACTIVE variant of THIS product; its stock is its
   * own; its price is decided at checkout from the database (never here, and
   * never from the body). The line's identity is (product, option_id =
   * variant id), so the same variant added twice is one line.
   */
  let variantStock: number | null = null;
  if (product.variant_mode === 'variants') {
    if (!variantId) throw badRequest('Choose one of the options first', 'VARIANT_REQUIRED');
    const v = await c.env.DB.prepare(
      'SELECT id, active, stock FROM community_product_variants WHERE id = ? AND product_id = ?'
    ).bind(variantId, productId).first<{ id: string; active: number; stock: number }>();
    if (!v) throw badRequest('That option is not offered for this product', 'VARIANT_INVALID');
    if (Number(v.active) !== 1) throw badRequest('That option is not available right now', 'VARIANT_UNAVAILABLE');
    variantStock = Number(v.stock) || 0;
    optionId = variantId;
    colorId = '';
  } else if (variantId) {
    throw badRequest('That option is not offered for this product', 'VARIANT_INVALID');
  } else {
    // AN OPTION OR COLOUR IS AN ENTRY THE MERCHANT PUT ON THE PRODUCT (B16).
    // These ids used to be any 60 characters a client sent, and reached the
    // merchant's order as the chosen variant — «GOLD PLATED (paid +20000)» at
    // the base price. Nothing chosen is still fine: a simple product sells as
    // itself, and a legacy product as it always did.
    const variant = merchantVariantLabel(product.options, product.colors, optionId, colorId);
    if (!variant.ok) {
      throw badRequest(
        `That ${variant.which} is not offered for this product`,
        variant.which === 'option' ? 'OPTION_INVALID' : 'COLOR_INVALID'
      );
    }
  }

  const incoming = merchantScope(String(product.m_id), String(product.s_id));
  const { results: existingLines } = await c.env.DB
    .prepare('SELECT seller_type, merchant_id, store_id, community_product_id, option_id, qty FROM cart_items WHERE user_id = ? ORDER BY created_at, id')
    .bind(user.id)
    .all<SellerLine & { community_product_id: string | null; option_id: string | null; qty: number }>();

  // Name BOTH shops. "Items from another store" leaves the customer guessing
  // which of the shops they were browsing is in the way.
  const clash = sellerConflict(existingLines, incoming);
  if (clash && !replaceCart) throw await sellerConflictRefusal(c, incoming, String(product.m_name));
  // A legacy client may still ask explicitly to replace another shop. A
  // normal add from a different community shop always keeps existing items.
  const replacing = replaceCart && existingLines.some((l) => l.store_id !== product.s_id);

  // STOCK, OVER EVERY LINE OF THIS PRODUCT (B5). Two colours of a product with
  // one unit left were two lines of one unit each, and each passed a check
  // that only looked at itself. After a replace the cart holds nothing else.
  const alreadyInCart = replacing
    ? 0
    : existingLines
        .filter((l) => String(l.community_product_id ?? '') === productId)
        .reduce((n, l) => n + (Number(l.qty) || 0), 0);
  if (product.track_stock && Number(product.stock) < alreadyInCart + qty) {
    throw badRequest('Not enough stock for that quantity', 'OUT_OF_STOCK', {
      available: Math.max(0, Number(product.stock) - alreadyInCart),
    });
  }
  // And over this VARIANT's own units (its lines are the one line keyed by it).
  if (variantStock !== null && product.track_stock) {
    const sameVariant = replacing
      ? 0
      : existingLines
          .filter((l) => String(l.community_product_id ?? '') === productId && String(l.option_id ?? '') === optionId)
          .reduce((n, l) => n + (Number(l.qty) || 0), 0);
    if (variantStock < sameVariant + qty) {
      throw badRequest('Not enough stock for that quantity', 'OUT_OF_STOCK', {
        available: Math.max(0, variantStock - sameVariant),
      });
    }
  }

  if (qty > LINE_QTY_MAX) throw lineCeilingRefusal();

  // VALIDATED FIRST, EMPTIED IN THE SAME BATCH AS THE ADD (B15). The confirmed
  // "empty the cart and shop here" used to delete the cart before the stock
  // check above, so a refused add left the customer with no cart at all —
  // the one outcome SellerConflictDialog promises cannot happen.
  const id = newId('ci');
  // `origin_chat_id` (0152) is named only when there is one, and dropped on a
  // database behind that migration — the line is the purchase; its thread is
  // only where the order will be announced.
  const addBatch = (withOrigin: boolean) =>
    c.env.DB.batch([
      ...(replacing ? [c.env.DB.prepare('DELETE FROM cart_items WHERE user_id = ?').bind(user.id)] : []),
      withOrigin
        ? c.env.DB.prepare(
            `INSERT INTO cart_items
               (id, user_id, seller_type, merchant_id, store_id, community_product_id, option_id, color_id, qty, variant_id, origin_chat_id)
             VALUES (?, ?, 'merchant', ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, community_product_id, option_id, color_id)
               WHERE community_product_id IS NOT NULL
             DO UPDATE SET qty = MIN(${LINE_QTY_MAX}, cart_items.qty + excluded.qty),
                           origin_chat_id = COALESCE(excluded.origin_chat_id, cart_items.origin_chat_id)`
          ).bind(id, user.id, product.m_id, product.s_id, productId, optionId, colorId, qty, variantStock !== null ? variantId : null, originChatId)
        : c.env.DB.prepare(
            `INSERT INTO cart_items
               (id, user_id, seller_type, merchant_id, store_id, community_product_id, option_id, color_id, qty, variant_id)
             VALUES (?, ?, 'merchant', ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, community_product_id, option_id, color_id)
               WHERE community_product_id IS NOT NULL
             DO UPDATE SET qty = MIN(${LINE_QTY_MAX}, cart_items.qty + excluded.qty)`
          ).bind(id, user.id, product.m_id, product.s_id, productId, optionId, colorId, qty, variantStock !== null ? variantId : null),
    ]);
  try {
    try {
      await addBatch(!!originChatId);
    } catch (e) {
      if (!originChatId || !isSchemaMissing(e)) throw e;
      await addBatch(false);
    }
  } catch (e) {
    // Another seller's line landed between the read above and this write; the
    // 0114 trigger refused the mix inside the statement (B8).
    if (isCartSellerAbort(e)) throw await sellerConflictRefusal(c, incoming, String(product.m_name));
    throw e;
  }

  const cart = await loadMerchantCart(c);
  return c.json({ success: true, ...cart }, 201);
});

/** Why a merchant cart line cannot be bought right now — the reason the cart shows beside it. */
type MerchantLineBlock = 'unavailable' | 'out_of_stock' | 'option_gone' | 'store_closed' | 'own_store' | 'other_store';

/**
 * The merchant half of the cart, priced from the database.
 *
 * Kept separate from `loadCart` rather than folded into it: `loadCart` runs
 * the whole platform pricing resolver — membership pricing, transport
 * defaults, warranty plans, support-gift eligibility — none of which applies
 * to a merchant's own goods. Forcing one function to do both would make the
 * platform path harder to read in order to serve a path that needs almost
 * none of it. Community shops are grouped by the seller on each line.
 *
 * `available` IS THE CHECKOUT'S OWN ANSWER, asked early (B25): a hidden
 * product, a store that stopped taking orders, a choice the merchant removed,
 * or too few units across the product's lines — each one the checkout would
 * refuse, now said beside the line with its reason instead of discovered at
 * the last tap.
 */
async function loadMerchantCart(c: Context<AppContext>) {
  const [plans, optionsReady] = await Promise.all([productPaymentPlansReady(c.env.DB), storePaymentOptionsReady(c.env.DB)]);
  const user = c.get('user')!;
  const { results } = await c.env.DB.prepare(
    `SELECT ci.id AS cart_item_id, ci.qty, ci.option_id, ci.color_id, ci.created_at AS added_at,
            p.id, p.name, p.name_ar, p.images, p.price_iqd, p.original_price_iqd,
            p.stock, p.track_stock, p.lifecycle, p.status AS product_status, p.prep_days,
            p.options, p.colors, p.store_id AS product_store_id, p.merchant_id AS product_merchant_id,
            ${plans ? 'p.payment_plan' : "'full' AS payment_plan"}, p.sku,
            ${optionsReady ? 'p.payment_options AS private_options, s.payment_options AS store_options,' : ''}
            ${LINE_VARIANT_COLUMNS},
            s.id AS store_id, s.slug AS store_slug, s.name AS store_name,
            m.id AS merchant_id, m.name AS merchant_name
       FROM cart_items ci
       JOIN community_products p ON p.id = ci.community_product_id
       ${LINE_VARIANT_JOIN}
       JOIN merchant_stores s ON s.id = ci.store_id
       JOIN community_merchants m ON m.id = ci.merchant_id
      WHERE ci.user_id = ? AND ci.seller_type = 'merchant'
      ORDER BY ci.created_at DESC, ci.id DESC`
  ).bind(user.id).all<Record<string, unknown>>();

  const oldest = results.at(-1);
  const stores = new Map(results.map((r) => [String(r.store_id), {
    id: String(r.store_id), slug: String(r.store_slug), name: String(r.store_name), merchant_id: String(r.merchant_id),
  }]));
  // One eligibility check per shop, independent of the number of lines.
  const blocks = new Map<string, MerchantLineBlock>();
  await Promise.all([...stores.values()].map(async (store) => {
    const ctx = await storeById(c.env.DB, store.id);
    if (!ctx || ctx.merchant.id !== store.merchant_id) blocks.set(store.id, 'store_closed');
    else if (isOwnStore(ctx, user.id)) blocks.set(store.id, 'own_store');
    else if (!(await storeTakesOrders(c.env.DB, ctx)).ok) blocks.set(store.id, 'store_closed');
  }));

  const unitsPerProduct = new Map<string, number>();
  for (const r of results) {
    unitsPerProduct.set(String(r.id), (unitsPerProduct.get(String(r.id)) ?? 0) + (Number(r.qty) || 0));
  }
  // A private product (0152) is `status = 'hidden'` to everyone — and buyable
  // by its one customer: the same answer the checkout will give.
  const privateOk = await buyablePrivateIds(c.env.DB, results.map((r) => String(r.id)), user.id);

  // A variant line draws on its variant's own units (W2-F).
  const unitsPerVariant = new Map<string, number>();
  for (const r of results) {
    if (r.v_id) unitsPerVariant.set(String(r.v_id), (unitsPerVariant.get(String(r.v_id)) ?? 0) + (Number(r.qty) || 0));
  }

  let subtotal = 0;
  const items = results.map((r) => {
    const priced = resolveCatalogLine(r);
    const unit = priced.ok ? priced.unit : Number(r.price_iqd) || 0;
    const qty = Number(r.qty) || 1;
    const line = unit * qty;
    subtotal += line;
    const tracked = !!Number(r.track_stock);
    const eligible = (r.lifecycle === 'active' && r.product_status === 'active') || privateOk.has(String(r.id));
    const matches = r.product_store_id === r.store_id && r.product_merchant_id === r.merchant_id;
    const block: MerchantLineBlock | null = blocks.get(String(r.store_id)) ?? (
      !eligible || !matches ? 'unavailable'
        : !priced.ok ? 'option_gone'
          : tracked && Number(r.stock) < (unitsPerProduct.get(String(r.id)) ?? qty) ? 'out_of_stock'
            : tracked && priced.variantId && priced.stock < (unitsPerVariant.get(priced.variantId) ?? qty) ? 'out_of_stock'
              : null
    );
    const variant = priced.ok ? { ok: true as const, label: priced.label } : { ok: false as const };
    return {
      cart_item_id: r.cart_item_id,
      product_id: r.id,
      name: r.name,
      name_ar: r.name_ar,
      images: safeParse(r.images, []),
      qty,
      option_id: r.option_id,
      color_id: r.color_id,
      variant_id: priced.ok ? priced.variantId : null,
      /** The merchant's own words for the choice, never an id a client typed. */
      variant: variant.ok ? variant.label : '',
      unit_price_iqd: unit,
      original_price_iqd: r.original_price_iqd,
      line_total_iqd: line,
      prep_days: r.prep_days,
      store_name: r.store_name,
      store_id: r.store_id,
      payment_plan: r.payment_plan,
      payment_options: privateOk.has(String(r.id)) ? readPaymentOptions(r.private_options, r.payment_plan) : readPaymentOptions(r.store_options),
      // Whether this line can still be bought. A product hidden or sold out
      // after it was added stays visible in the cart, flagged, rather than
      // vanishing without explanation.
      available: block === null,
      unavailable_reason: block,
      // The variant's own units when the line is a variant — never another's.
      stock: tracked ? (priced.ok && priced.variantId ? priced.stock : Number(r.stock)) : null,
    };
  });

  return {
    scope: cartSellerScope(
      [...results].reverse().map((r) => ({ seller_type: 'merchant', merchant_id: r.merchant_id, store_id: r.store_id }))
    ),
    stores: [...stores.values()],
    store: oldest
      ? { id: oldest.store_id, slug: oldest.store_slug, name: oldest.store_name, merchant_id: oldest.merchant_id }
      : null,
    items,
    subtotal_iqd: subtotal,
  };
}

/**
 * What is in the cart, and whose it is.
 *
 * The frontend calls this to decide which cart view to render. A cart is one
 * seller, so the answer is one shape or the other, never both.
 */
cartRoutes.get('/scope', async (c) => {
  const user = c.get('user')!;
  const { results } = await c.env.DB
    .prepare('SELECT seller_type, merchant_id, store_id FROM cart_items WHERE user_id = ?')
    .bind(user.id)
    .all<SellerLine>();
  const scope = cartSellerScope(results);
  if (!scope || scope.seller_type === 'levonis') {
    return c.json({ success: true, scope, store: null, count: results.length });
  }
  const store = await c.env.DB.prepare(
    `SELECT s.id, s.slug, s.name, m.id AS merchant_id, m.name AS merchant_name
       FROM merchant_stores s JOIN community_merchants m ON m.id = s.merchant_id
      WHERE s.id = ?`
  ).bind(scope.store_id).first();
  return c.json({ success: true, scope, store, count: results.length });
});

/** The merchant cart, priced. Returns an empty cart rather than 404 for a platform cart. */
cartRoutes.get('/merchant', async (c) => {
  return c.json({ success: true, ...(await loadMerchantCart(c)) });
});

/**
 * Change a merchant line's quantity. The platform PATCH cannot serve these
 * lines — it validates against the Levonis catalogue resolver, which a
 * community product deliberately never enters (§15) — so the merchant cart
 * gets its own two verbs with the same ownership rule: the WHERE clause.
 */
cartRoutes.patch('/merchant-items/:id', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const qty = int(body.qty, 'qty', { min: 1, max: QTY_INPUT_MAX });

  const line = await c.env.DB.prepare(
    `SELECT ci.id, ci.community_product_id, p.stock, p.track_stock, p.lifecycle, p.status,
            p.variant_mode, v.stock AS v_stock, v.active AS v_active, ci.variant_id,
            (SELECT COALESCE(SUM(o.qty), 0) FROM cart_items o
              WHERE o.user_id = ci.user_id AND o.community_product_id = ci.community_product_id
                AND o.id <> ci.id) AS other_units
       FROM cart_items ci JOIN community_products p ON p.id = ci.community_product_id
       LEFT JOIN community_product_variants v ON v.id = ci.variant_id AND v.product_id = p.id
      WHERE ci.id = ? AND ci.user_id = ? AND ci.seller_type = 'merchant'`
  ).bind(id, user.id).first<Record<string, unknown>>();
  if (!line) throw notFound('Cart item not found');
  if (line.lifecycle !== 'active' || (line.status !== 'active' &&
      !(await buyablePrivateIds(c.env.DB, [String(line.community_product_id)], user.id)).has(String(line.community_product_id)))) {
    throw badRequest('This product is no longer available', 'UNAVAILABLE');
  }
  // The product's OTHER lines (another colour, another option) hold units of
  // the same stock (B5): the new quantity is judged together with them.
  const otherUnits = Number(line.other_units) || 0;
  if (line.track_stock && Number(line.stock) < otherUnits + qty) {
    throw badRequest('Not enough stock for that quantity', 'OUT_OF_STOCK', {
      available: Math.max(0, Number(line.stock) - otherUnits),
    });
  }
  // A variant line is judged against its own variant (W2-F): it is the only
  // line that variant has, so its new quantity is the whole demand on it.
  if (line.variant_mode === 'variants') {
    if (!line.variant_id || line.v_stock === null || Number(line.v_active) !== 1) {
      throw badRequest('This option is no longer available', 'VARIANT_UNAVAILABLE');
    }
    if (line.track_stock && Number(line.v_stock) < qty) {
      throw badRequest('Not enough stock for that quantity', 'OUT_OF_STOCK', { available: Math.max(0, Number(line.v_stock)) });
    }
  }

  if (qty > LINE_QTY_MAX) throw lineCeilingRefusal();

  await c.env.DB.prepare("UPDATE cart_items SET qty = ? WHERE id = ? AND user_id = ? AND seller_type = 'merchant'")
    .bind(qty, id, user.id).run();
  return c.json({ success: true, ...(await loadMerchantCart(c)) });
});

cartRoutes.delete('/merchant-items/:id', async (c) => {
  const user = c.get('user')!;
  await c.env.DB.prepare(
    `DELETE FROM cart_items WHERE id = ? AND user_id = ? AND seller_type = 'merchant'`
  ).bind(c.req.param('id'), user.id).run();
  return c.json({ success: true, ...(await loadMerchantCart(c)) });
});
