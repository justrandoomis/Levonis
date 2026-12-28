/**
 * Public storefront product API — served from the canonical ProductDoc
 * (worker/lib/productModel.ts) through projectPublic, so cost fields
 * (cost_iqd / product_cost_iqd) NEVER appear in any response here.
 *
 * Backward compatibility: route paths and legacy response field names are
 * preserved (name/name_ku/description/images/membership_prices/…), with the
 * v2 fields added alongside. Selling prices shown to the viewer come from
 * the central resolver at the viewer's SERVER-SIDE tier — the charged price
 * is always recomputed at checkout.
 */

import { notDemoSql } from '../lib/communityDemo';
import {
  listing as listingOf,
  optimisticSellable,
  optimisticSellableFlag,
  optimisticVisible,
  priceNotAvailable,
  runListed,
  visibleProductBySlug,
} from '../lib/listing';
import {
  checkSelection,
  namesUnpricedChoice,
  offeredPastLimitKeys,
  productEstimated,
  selectionEstimated,
  sellableNowOf,
  selectionKey,
  selectionUnoffered,
  skuPriced,
  unofferedSkuKeys,
  unpricedSkuKeys,
} from '../lib/commercialState';
import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { safeParse, localeToApi } from '../lib/types';
import { dailyUserHash, emitBestEffort, eventsEnabled, waitUntilFrom } from '../lib/eventBus';
import { ProductViewedV1 } from '@levonis/contracts/events/v1/ProductViewed';
import { isOfferOccasionKey, OFFER_OCCASION_KEYS, type OccasionName } from '@levonis/contracts/offerOccasions';
import { HttpError, badRequest, notFound, int, str } from '../lib/http';
import { getSetting, getSettings, PUBLIC_SETTING_KEYS, projectPublicSettings, publicPrintServiceRates } from '../lib/settings';
import { getPublicDisplayRate } from '../lib/fx/displayRate';
import { normalizeHomeBanners, normalizeSectionItems } from '../lib/homeContent';
import { DIMENSION_FIELDS, parseProductRow, projectPublic, projectAdmin, publicProductMetadata, publicSpecFields } from '../lib/productModel';
import { customerAvailability, customerLinePrice, customerUsdTwins, offerFigures, offerLabelTier } from '../lib/customerPricing';
import { isUsdCents } from '@levonis/pricing/usdCents';
import type { ProductDoc } from '../lib/productModel';
import { resolveUnitPrice, proPolicyFrom, DEFAULT_PRO_POLICY, type MemberFallback } from '../lib/pricing';
import type { Tier, ProPricingPolicy, ResolvedPrice } from '../lib/pricing';
import { SNAPMAKER_U1, type AutomaticCoupon } from '@levonis/pricing/automaticCoupon';
import { promotionForSelection, type PromotionPrice } from '../lib/automaticPromotion';
import { pricingTierContext } from '../lib/entitlements';
import { ancestryFor, degradeIfSchemaMissing, fallbackFor, pricingInputsFor } from '../lib/membershipBenefits';
import { activeEventFrom, eventPerk } from '@levonis/pricing/winterEvent';
import { anonymousCached, type EdgeLifetime } from '../lib/edgePolicy';
import { trustedOrigin } from '../lib/appOrigin';
import { categoryRanks, onShelfNow, priceFeedCsv, type PriceFeedProduct, type ShelfPrice, type ShelfSale } from '../lib/priceFeed';
import { cardLeadPhoto } from '../lib/cardPhoto';
import { loadProductKnowledge } from '../lib/knowledge/productKnowledge';
import { EMPTY_TRANSLATIONS, importedSlots, loadProductTranslationMap, overlayImportedText } from '../lib/translate/memory';
import { withCardKnowledge } from '../lib/knowledge/cards';
import { cardGallery } from '../lib/cardGallery';
import { isConditionColumnMissing } from '../lib/conditionProjection';
import { catalogSubtreeFilter, homeCategoryTree } from '../lib/catalogMembership';
import { FACET_FIELD_IDS, parseListingParams, type ListingState } from '@levonis/catalog/discovery';
import type { FacetSet } from '@levonis/catalog/discoveryTypes';
import {
  applyFilters,
  facetCounts,
  filtersReadResolved,
  runListing,
  sortItems,
  sortReadsResolved,
  storedKeyFilters,
  type BrandInfo,
  type ListingItem,
  type PrinterInfo,
} from '../lib/listingFacets';
import {
  catalogIdForRetiredSlug,
  catalogIndexFor,
  productTypeOf,
  type CatalogIndex,
} from '../lib/catalogPresentation';
import { jsonStrings, searchProducts } from '../lib/search/store';
import type { RankFacts } from '../lib/search/rank';
import { resolveIdentifier, type IdentifierAnswer } from '../lib/search/identifiers';
import { isKitNumber } from '../lib/search/kitNumbers';
import { nlApply, nlChipKey, nlJudgesProducts, nlKeeps, parseNlQuery, type NlChip, type NlProduct, type NlQuery } from '@levonis/catalog/nlQuery';
import { suggestCompletion } from '../lib/search/complete';
import {
  SHELF_LIMIT,
  bestSellerIds,
  featuredIds,
  filamentCandidateIds,
  flashDealIds,
  seededShuffle,
  shuffleSeed,
} from '../lib/homeShelves';
import { isUnitExpressible, withinWindow } from '@levonis/pricing/membershipBenefits';
import { LINE_QTY_MAX, QTY_INPUT_MAX } from '@levonis/pricing/quantity';
import type { BenefitRule } from '@levonis/pricing/membershipBenefits';
import type { TierStatus } from '../lib/entitlements';
import { rateLimit } from '../lib/ratelimit';
import { resolveStock, isLowStock, resolveCapacity } from '../lib/inventory';
import { COMPOSITION_LOW_BUNDLES } from '../lib/bundleComposition';
import type { SaleModeName } from '../lib/bundleComposition';
import type { CapacitySnapshot, InventorySnapshot, OrderType } from '../lib/inventory';
import { colorVisibility } from '../lib/productRelations';
import type { ColorLinkRow, GroupSelection } from '../lib/productRelations';
import {
  applyRelations,
  EMPTY_RELATIONS,
  loadRelationsView,
  loadRelationsViews,
  loadRelationsViewsForIds,
  publicRelations,
  capacityFrom,
  snapshotFrom,
} from '../lib/productOverlay';
import type { ProductRelationsView } from '../lib/productOverlay';
import {
  bundleCard,
  componentViews,
  compositionMaxQty,
  cover,
  displayOverride,
  loadCompositionBySlug,
  lockedCard,
  offerBlock,
  publicAvailability,
  resolveCompositionLines,
  resolveCompositionPage,
  type ComponentChoice,
  type CompositionViewer,
  type ResolvedBundle,
} from '../lib/bundleRead';
import { loadBundleComponents } from '../lib/bundleComposition';
import {
  applyMysteryToBundles,
  loadCompositionRows,
  parseBundleChoices,
  resolveChoiceSet,
} from '../lib/bundleCart';
import { publicMysteryBlock, resolveMysteryLines, type MysteryContext } from '../lib/mysteryLine';
import { activePoolProductIds } from '../lib/mysteryDraw';
import { applyOfferToResolved, loadOffers, OFFER_NOT_SUSPENDED_SQL, occasionOf, offerEligible, offerKey, scheduleState, subjectOf, type OfferView } from '../lib/offers';
import { offerSavingPercent } from '../lib/offerUsd';
import { isPrinterProduct } from '../lib/printerIdentity';
import { sellableSkus } from '../lib/pricingEngine/legacy';
import { skuLevelResolveInput, skuLevelSelections, skuPreorderTwins, type SkuLevelSelection } from '../lib/skuLevels';
import { activeFitsFor, MAINTENANCE_ROOT_ID, maintenanceFor, printerFitsInstalled, type FitPrinter } from '../lib/printerFits';
import { resolveSiteMedia } from '../lib/siteMedia';
import { normalizeHomeBento } from '../lib/homeBento';
import { conditionSaving, parseConditionDoc } from '../lib/condition';
import { salesBadgeFor } from '../lib/salesBadge';
import { pricedPlans, WARRANTY_NOT_PRINTER } from '../lib/warrantyPlans';
import { enrolledClasses, offerForLine, pricedServicesView, productEnrolled, publishedFromSetting, publishedPrinterServices } from '../lib/printerServices';
import { settleServicesAnchor } from '../lib/pricing';
import { addonPublic, kitPricing, kitPublic, resolveAddon, resolveKit, type ColourWishes } from '../lib/printerKits';
import { winterPacksPublic, withWinterPacks } from '../lib/winterFilamentPack';
import { storeBundlesFor } from '../lib/printerOffers';
import { addonsForPrinter, kitsForPrinter, parseSelection, servicesOfferFor, SERVICES_WITH_LEGACY_WARRANTY } from '@levonis/pricing/printerServices';
import {
  canonicalOptionValueIds as canonicalSelectionOptionValueIds,
  optionValueIdsInRelationOrder,
} from '../lib/cartSelectionIdentity';
import { merchantPublicSql, storePublicSql, withApprovalSchema } from '../lib/merchantApproval';
import { estimateClause, runWithEstimateClause } from '../lib/priceEstimateLabel';

export const productRoutes = new Hono<AppContext>();

// ---------------------------------------------------------------- helpers

/**
 * Normalize a quote request's complete option selection in the same two
 * phases as the cart: first give the set one order-independent identity, then
 * restore the catalogue's authored group order for pricing. The latter is
 * important because the first authored group is the price-bearing model;
 * client array order must never be allowed to choose a different override.
 */
export function quoteOptionValueIds(
  submitted: unknown,
  legacyOptionId: unknown,
  relations: Pick<ProductRelationsView, 'groups' | 'values'>
): string[] {
  const canonical = canonicalSelectionOptionValueIds(
    Array.isArray(submitted) ? submitted : [],
    legacyOptionId
  ).slice(0, 12);
  return optionValueIdsInRelationOrder(canonical, relations);
}

/** Sanitizes the preorderTransportDefaults setting for the resolver:
 *  only methods with an explicitly configured integer commission survive. */
export function transportDefaultsFrom(value: unknown): Array<{ method: string; commission_iqd: number }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ method: string; commission_iqd: number }> = [];
  for (const item of value) {
    const d = item as Record<string, unknown>;
    if (
      d &&
      typeof d === 'object' &&
      typeof d.method === 'string' &&
      Number.isInteger(d.commission_iqd) &&
      (d.commission_iqd as number) >= 0
    ) {
      out.push({ method: d.method, commission_iqd: d.commission_iqd as number });
    }
  }
  return out;
}

export interface PricingCtx {
  /** Request-only eligibility check, never a serialized viewer identifier. */
  promotion?: (row: Record<string, unknown>, ids: readonly string[], color: string | null, price: PromotionPrice) =>
    Promise<AutomaticCoupon | undefined>;
  tier: Tier;
  /** What the resolver is told: the membership's activity, except that a PRO
   *  is active for PRICING only inside the PRO purchase context (approved
   *  default address, benefits not restricted) — the checkout's own gate. */
  tierActive: boolean;
  /** The membership itself is active (a PRO outside the context still IS a
   *  PRO — the page must not ask them to subscribe). */
  membershipActive: boolean;
  /** PRO purchase benefits apply to this viewer's quotes. */
  proContext: boolean;
  proPolicy: ProPricingPolicy;
  transportDefaults: Array<{ method: string; commission_iqd: number }>;
  /**
   * The membership itself, resolved ONCE per request.
   *
   * `offerEligible` (§9) needs the whole `TierStatus` — the tier, whether it
   * is active, and which benefits an admin restriction case has paused — and
   * `getTierStatus` performs two writes per call. Carrying it here is what
   * keeps §14's "per-request, never per-row" true for a page of bundles: the
   * alternative is one membership resolution per card. `null` = a signed-out
   * visitor, who is eligible for anything that requires no tier.
   */
  tierStatus: TierStatus | null;
  /**
   * THE CONFIGURED MEMBERSHIP BENEFITS (migration 0074), so a product page
   * quotes the member price the cart and the checkout will charge.
   *
   * Empty for a signed-out visitor and for an inactive membership: the rules
   * are a benefit, and a benefit without a membership is the regular price.
   * `ancestry` lets a rule written on "Printers" reach a product filed under a
   * sub-section of it.
   */
  benefitRules: readonly BenefitRule[];
  catalogAncestry: Map<string, string[]> | null;
  /** Frozen per request so two quotes in one response cannot disagree about
   *  whether a dated rule was live. */
  benefitNowIso: string;
  /** «مهرجان الشتاء»: the winter filament pack is offered now (worker/lib/winterFilamentPack.ts). */
  winterPack?: boolean;
  /**
   * PRO, PAUSED (migration 0145, worker/lib/tierPause.ts): no PRO price is
   * published — not on a card's teaser, not in the product page's «سعر أعضاء
   * PRO». Absent = not paused (older callers and tests).
   */
  proPaused?: boolean;
}

/** The rule that applies to ONE product for this viewer, in the shape
 *  `resolveUnitPrice` consults. The section comes from the product ROW. */
export function benefitFallbackFor(
  ctx: PricingCtx,
  doc: { id?: string | null; category_id?: string | null; sub_category_id?: string | null }
): MemberFallback {
  if (!ctx.tierStatus) return { pro: null, prime: null };
  return fallbackFor(
    ctx.benefitRules,
    ctx.tierStatus,
    {
      product_id: doc.id ?? null,
      category_id: doc.category_id ?? null,
      sub_category_id: doc.sub_category_id ?? null,
      ancestry: ancestryFor(ctx.catalogAncestry, doc.category_id ?? null, doc.sub_category_id ?? null),
    },
    ctx.benefitNowIso
  );
}

/* --------------------------------------------- «المخفَّضة» — what is on offer */

/**
 * WHICH PRODUCTS THE WORD «مخفّض» NAMES — ONE ANSWER, FOR BOTH SURFACES.
 *
 * THE DEFECT THIS EXISTS FOR. Two places decide it: the home page's
 * «المخفَّضة» strip and `/api/products?type=discounted` behind its «عرض الكل».
 * Both asked the same obsolete question —
 *
 *     (pro_price_iqd IS NOT NULL AND pro_price_iqd < price_iqd)
 *  OR (prime_price_iqd IS NOT NULL AND prime_price_iqd < price_iqd)
 *
 * — "is there a TYPED tier price below the regular one?". That was the whole
 * truth while the only way to state a membership discount was to type a number
 * on every product. It stopped being the whole truth at migration 0074, when
 * `membership_benefit_rules` let the owner say «PRO 10% على الطابعات» ONCE —
 * which is how this shop actually states BOTH memberships. Live,
 * `/api/products/bambu-lab-a1` returns `pro_price_iqd: null` and
 * `prime_price_iqd: null` while its `membership_preview` carries a PRIME
 * saving of 15,000 and a PRO saving of 67,500. The only product in the
 * catalogue has two real discounts, both queries matched zero rows, and a
 * customer opening the shop concluded it runs no offers at all.
 *
 * THE OLD QUESTION IS KEPT, NOT REPLACED — the owner asked for this in so many
 * words. A typed `pro_price_iqd` below the regular price is the owner stating
 * a discount for that exact product, and it OUTRANKS any rule (`memberPrice`
 * in packages/pricing/src/pricing.ts). Dropping it to gain the rules would
 * trade one empty shelf for another. The predicate is the UNION.
 *
 * AND IT IS ONE FUNCTION, called from both places, because a fix applied to
 * one of them leaves the strip and the listing behind its own «عرض الكل»
 * disagreeing about what the word means — which is worse than being
 * consistently wrong, and impossible to report.
 *
 * WHAT IT COSTS: NOTHING. No new query, on either surface. `pricingCtx` already
 * loads every enabled rule and the whole `catalogs` ancestry ONCE per request
 * — it has to, because the product page's membership teaser needs them — so
 * the rules are already in memory before either statement is built. Asking D1
 * per product instead would be N+1 on the shop's first screen; asking it once
 * per request is what this reuses. The rules are turned into ONE `WHERE`
 * fragment carrying AT MOST TWO bound parameters (a JSON array each), so the
 * 100-parameter ceiling D1 refuses past is not approached however many rules
 * the owner writes.
 */

/**
 * Whether a rule still describes a real saving a CARD can print.
 *
 * `unitDiscountIqd` returns 0 for a percent/fixed of zero and for a per-unit
 * ceiling of zero, so a rule configured that way reaches products without
 * discounting them. Putting such a product on the offers shelf would be the
 * same empty promise from the other direction.
 */
function quotableDiscount(rule: BenefitRule): boolean {
  if (rule.cap_scope === 'per_unit' && rule.max_discount_iqd !== null && rule.max_discount_iqd <= 0) return false;
  if (rule.discount_mode === 'percent') return rule.percent !== null && Number.isFinite(rule.percent) && rule.percent > 0;
  if (rule.discount_mode === 'fixed') return rule.fixed_iqd !== null && Number.isFinite(rule.fixed_iqd) && rule.fixed_iqd > 0;
  return false;
}

/**
 * The rules that may put a product on the offers shelf.
 *
 * A SCHEDULED OR EXPIRED RULE IS NOT A DISCOUNT TODAY. `withinWindow` is the
 * same test `selectRule` applies when the cart prices the line, judged against
 * `ctx.benefitNowIso` — the clock frozen once per request — so a rule that
 * ended last week cannot badge a product, and one that starts next month
 * cannot either. Two shelves in one response can never disagree about whether
 * a dated rule was live, for the same reason.
 *
 * `isUnitExpressible` is the other filter, and it is what keeps the badge
 * honest. A rule whose effect depends on the ORDER — «أول قطعتين», a per-order
 * ceiling, a minimum subtotal — cannot be written as a unit price, so
 * `fallbackFor` deliberately keeps it out of the price resolver and the card
 * has no number to print for it. Letting it onto the shelf would put a card
 * there that looks exactly like every un-discounted card.
 *
 * Only PRIME and PRO. `membership_benefit_rules.tier` also accepts 'plus', but
 * PLUS is an offer-scoped rung (§4.4) that no ordinary product emits and no
 * card teases, so a PLUS rule has nothing to show here.
 */
export function shelfDiscountRules(ctx: Pick<PricingCtx, 'benefitRules' | 'benefitNowIso'>): BenefitRule[] {
  return ctx.benefitRules.filter(
    (rule) =>
      rule.enabled &&
      rule.benefit_type === 'product_discount' &&
      (rule.tier === 'prime' || rule.tier === 'pro') &&
      withinWindow(rule, ctx.benefitNowIso) &&
      isUnitExpressible(rule) &&
      quotableDiscount(rule)
  );
}

/** The typed half of the union — the question both surfaces asked before. */
const TYPED_TIER_DISCOUNT =
  '(products.pro_price_iqd IS NOT NULL AND products.pro_price_iqd < products.price_iqd)' +
  ' OR (products.prime_price_iqd IS NOT NULL AND products.prime_price_iqd < products.price_iqd)';

/**
 * The whole `«مخفّض»` predicate as a parenthesised `WHERE` fragment, with its
 * own bindings.
 *
 * WHY THE SECTION RULES BECOME A RECURSIVE CTE AND NOT A LIST OF IDS. A rule
 * written on «الطابعات» reaches a product filed under «الطابعات ← FDM ←
 * Bambu»: `scopeMatches` tests the rule's catalog against the product's whole
 * ANCESTRY, not against the id on the row. Expanding that branch in TypeScript
 * would mean binding one parameter per descendant catalog, and a taxonomy that
 * grows past ~90 of them would start being refused by D1 mid-request — a
 * failure that arrives with the shop's growth and not with this change. The
 * CTE walks DOWN from the rule's own catalog inside SQLite instead, so the
 * whole set costs ONE parameter however deep the tree gets. `UNION` (not
 * `UNION ALL`) terminates a cycle, exactly as `catalogSubtreeFilter` does.
 *
 * It matches `category_id` / `sub_category_id` ONLY — deliberately NOT
 * `product_catalogs`. A placement says which shelves list a product; the rule
 * engine reads the CLASSIFICATION columns and nothing else
 * (`ancestryFor`), so folding placements in here would badge products the
 * resolver then refuses to discount.
 *
 * A KNOWN, BOUNDED IMPRECISION, stated rather than hidden: `selectRule` picks
 * the MOST SPECIFIC matching rule, so a product-scoped «اشترِ اثنتين» rule can
 * shadow a section-wide percentage that would otherwise have priced it. This
 * fragment tests "is any quotable rule reaching this product", which cannot see
 * that shadowing, so such a product appears on the shelf with no member number
 * on its card. It is a SUPERSET, never a wrong amount — the card prints only
 * what `resolveUnitPrice` returns, and for that product it returns nothing. A
 * sharper test would have to be per product, which is the N+1 this design
 * exists to avoid.
 */
/**
 * A live, active, priced, unsuspended special-offer window on the product (F7). Two bindings: the
 * request's instant, twice. `offer_windows` (0060) predates every database this Worker supports.
 */
const LIVE_PRICED_OFFER = `EXISTS (SELECT 1 FROM offer_windows w
        WHERE w.subject_type = 'product' AND w.subject_id = products.id
          AND w.active = 1 AND w.offer_price_mode <> ''
          AND (w.starts_at IS NULL OR w.starts_at <= ?)
          AND (w.ends_at IS NULL OR w.ends_at >= ?)
          AND ${OFFER_NOT_SUSPENDED_SQL})`;

export function discountedWhere(
  ctx: Pick<PricingCtx, 'benefitRules' | 'benefitNowIso'>,
  /**
   * F7 (docs/ux/PRODUCT-DISCOUNT.md §8.8): with `offersAt` (the request's instant), a product with a
   * LIVE, active, PRICED, unsuspended special-offer window is discounted too — the flash board's «عرض
   * الكل» listed membership discounts and never a live offer. A members-only window lists the product;
   * its card shows the lock to whoever is not eligible, as the flash board already does.
   */
  opts: { offersAt?: string } = {}
): { sql: string; params: string[] } {
  const rules = shelfDiscountRules(ctx);
  /**
   * A GLOBAL RULE REACHES EVERY PRODUCT, so the predicate is simply true and
   * the shelf is the catalogue. Not a special case being clever — it is what
   * «خصم على كل شيء» means, and narrowing it would hide products that really
   * are discounted.
   */
  if (rules.some((rule) => rule.scope === 'global')) return { sql: '(1 = 1)', params: [] };

  const ids = (pick: (r: BenefitRule) => string | null) => [
    ...new Set(rules.map(pick).filter((id): id is string => typeof id === 'string' && id !== '')),
  ];
  const productIds = ids((r) => (r.scope === 'product' ? r.product_id : null));
  // Both section scopes resolve against the SAME ancestry union in
  // `scopeMatches`, so one branch walk answers both.
  const catalogIds = ids((r) =>
    r.scope === 'category' ? r.category_id : r.scope === 'sub_category' ? r.sub_category_id : null
  );

  const parts = [TYPED_TIER_DISCOUNT];
  const params: string[] = [];
  if (opts.offersAt) {
    parts.push(LIVE_PRICED_OFFER);
    params.push(opts.offersAt, opts.offersAt);
  }
  if (productIds.length > 0) {
    parts.push('products.id IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(productIds));
  }
  if (catalogIds.length > 0) {
    parts.push(`products.id IN (
      WITH RECURSIVE benefit_branch(id) AS (
        SELECT value FROM json_each(?)
        UNION
        SELECT c.id FROM catalogs c JOIN benefit_branch b ON c.parent_id = b.id
      )
      SELECT p.id FROM products p JOIN benefit_branch b ON b.id = p.category_id
      UNION
      SELECT p.id FROM products p JOIN benefit_branch b ON b.id = p.sub_category_id
    )`);
    params.push(JSON.stringify(catalogIds));
  }
  return { sql: `(${parts.join('\n      OR ')})`, params };
}

// ------------------------------------------------- sale mode / availability
/**
 * SELLABLE-STOCK AND SALE-MODE SEMANTICS (integrated mandate §7.2).
 *
 * What the storefront is allowed to claim about a product is derived here,
 * server-side, from the REAL stock model — never guessed in the browser:
 *
 *  - Stock comes from ONE authoritative level per product, chosen by
 *    `products.inventory_mode` (BASE / OPTION / COLOR / VARIANT_COMBINATION,
 *    migration 0018) and resolved by worker/lib/inventory.ts. `scope` reports
 *    which level actually answered, and `reserved` is the real held count from
 *    the inventory ledger — units held for a live order are NOT sellable.
 *    Levels are never summed: an exhausted colour blocks the sale no matter
 *    what the base row says. A product with no relational rows resolves at
 *    BASE, which is exactly what it did before.
 *  - Zero is never "unlimited": untracked (NULL) and 0 are different states.
 *  - A product may offer SEVERAL sale types at once (§6). Each is reported in
 *    `modes` with whether it is usable and why not. The default follows the
 *    mandate: direct sale when it is enabled and stock is actually available,
 *    otherwise pre-order when that is enabled and usable.
 *  - Pre-order is NOT invented for every out-of-stock product. It exists only
 *    where an admin enabled it AND at least one active transport offer
 *    resolves to a real integer commission (own value, else the admin
 *    default). Otherwise the honest answer is "unavailable" plus the machine
 *    reason.
 *  - A required option/color must be chosen before any price or stock claim:
 *    every active option REPLACES the base price (worker/lib/pricing.ts), so
 *    an unchosen option means the page has no authoritative unit price yet.
 *
 * These are display/validation facts. Cart and checkout re-derive price,
 * transport and stock server-side from the same DB row and reject anything
 * that disagrees — the client's `is_preorder`/`price` are never trusted.
 */

export type SaleMode = 'direct_sale' | 'preorder' | 'unavailable';

export interface TransportOptionView {
  method: string;
  commission_iqd: number | null; // resolved (own value, else admin default)
  configured: boolean; // false = no integer commission anywhere → unusable
}

/**
 * 0075 — PRE-ORDER CAPACITY, PER ROUTE. A SECOND ARRAY, NOT THREE MORE FIELDS
 * ON `TransportOptionView`.
 *
 * `transports` is the PRICE answer and several screens and tests read it as an
 * exact shape; capacity is a different question with a different lifetime (a
 * commission changes when the admin edits the product, a quota changes on every
 * sale). Keeping them apart means a client can cache one and re-read the other,
 * and it keeps the older shape byte-identical for callers that only price.
 *
 * `available: null` = untracked, which is unlimited and is what every catalogue
 * carried before 0075. `0` = tracked and full.
 *
 * `scope` says WHOSE number it is, and it is the field that makes the
 * shared-versus-independent rule visible instead of guessable: 'preorder'
 * means this route is spending from the model's SHARED pool (so air, sea and
 * land all show the same figure, and selling one by air lowers what sea can
 * sell), 'preorder_transport' means this route holds its OWN quota. `null` =
 * no counter at all.
 */
export interface PreorderRouteCapacity {
  method: string;
  available: number | null;
  scope: 'preorder' | 'preorder_transport' | null;
  scope_id: string;
  /** Commission configured AND a counter with room. */
  usable: boolean;
  reason: string | null;
}

export interface SaleAvailability {
  mode: SaleMode;
  /** Machine reason when mode = 'unavailable' (null otherwise). */
  reason: string | null;
  selling_type: string;
  stock: {
    tracked: boolean;
    /** Which level actually answered — never a guess. 'composition' is a
     *  bundle or mystery row, whose own stock column is NULL by design and
     *  whose answer is computed from its members (§2.4). */
    scope: 'product' | 'base' | 'option' | 'color' | 'variant' | 'composition';
    on_hand: number | null; // null = untracked
    reserved: number; // units held for live orders — not sellable
    available: number | null; // sellable now; null = untracked
    max_qty: number; // 0 when nothing is sellable
    low: boolean; // at or below the configured warning level
  };
  selection: {
    option_required: boolean;
    color_required: boolean;
    option_id: string | null;
    /** The full multi-group selection (§7). */
    option_value_ids: string[];
    color_id: string | null;
    complete: boolean;
    errors: string[];
  };
  /** §6: every sale type the product offers, with whether it can be used. */
  modes: Array<{ type: 'direct_sale' | 'pre_order'; usable: boolean; reason: string | null }>;
  preorder: {
    enabled: boolean;
    usable: boolean;
    reason: string | null;
    transports: TransportOptionView[];
    /** 0075 — one entry per offered route. See `PreorderRouteCapacity`. */
    routes: PreorderRouteCapacity[];
    /**
     * 0075 — THE COUNTER A PRE-ORDER OF THIS LINE WOULD CONSUME. It is NEVER
     * the `stock` block above: that is the shelf, and a pre-order does not
     * come off the shelf. `available: null` = untracked = unlimited, exactly
     * as a NULL `stock` means untracked.
     *
     * `scope_id` names the row so an admin screen can say WHICH counter, and
     * so a client never has to re-derive the shared-versus-independent rule.
     */
    capacity: {
      tracked: boolean;
      scope: 'preorder' | 'preorder_transport' | null;
      scope_id: string;
      available: number | null;
      max_qty: number;
    };
  };
  /** Requested qty (when supplied) fits inside max_qty. */
  qty_ok: boolean;
}

type AvailabilityDoc = Pick<
  ProductDoc,
  'selling_type' | 'stock' | 'options' | 'colors' | 'preorder_transports'
> & { sale_types?: string[]; composition?: string };

/** The per-line storage ceiling (`cart_items.qty <= 99`), one constant for every door. */
const QTY_CEILING = LINE_QTY_MAX;

/** The per-line cap a product in an ACTIVE mystery pool is sold under, so its
 *  exact remaining stock is never published as a quantity limit (§8.2 row 18). */
export const POOL_MEMBER_MAX_QTY = 10;


/**
 * THE EMPTY OFFER MAP, typed off `loadOffers` itself so it cannot drift.
 *
 * An absent `offer_windows` (migration 0060) means NO OFFER IS RUNNING, and a
 * product with no offer is priced at its ordinary price — which is exactly
 * what every reader does with an empty map. Degrading here is what stops one
 * uninstalled optional feature from taking the whole catalogue down, which is
 * the failure mode that actually happened on this shop.
 */
const EMPTY_OFFERS = (): Awaited<ReturnType<typeof loadOffers>> => new Map();

export function saleAvailability(
  doc: AvailabilityDoc,
  input: {
    /** Legacy single-option selection; folded into option_value_ids. */
    optionId?: string | null;
    /** §7 multi-group selection: one value per option group. */
    optionValueIds?: string[];
    colorId?: string | null;
    qty?: number;
    transportDefaults?: Array<{ method: string; commission_iqd: number }>;
    /** When supplied, THE authority on stock (worker/lib/inventory.ts). */
    inventory?: InventorySnapshot;
    /** Colour→option links, for the OR-within / AND-across visibility rule. */
    links?: ColorLinkRow[];
    /**
     * §8.2 ROW 18 — THE PUBLICATION RULE FOR A MYSTERY-POOL MEMBER.
     *
     * Levonis publishes EXACT sellable counts per option value and per colour
     * to anonymous callers. A buyer snapshots the catalogue, checks out, and
     * snapshots again: exactly one colour row has dropped by exactly
     * `spool_qty × qty`. Two unauthenticated GETs defeat `'confirmed'`,
     * `'preparing'`, `'shipped'` and `'delivered'` completely and
     * deterministically — every other defence in the reveal design is
     * downstream of a channel that is already open.
     *
     * So membership of an ACTIVE mystery pool is a publication rule: the
     * customer sees the coarse state and a CLAMPED `max_qty`, and admins keep
     * the exact counts. §17 decision 10 is the owner's trade.
     */
    coarseStock?: boolean;
    /** Which sale type the buyer asked for, when both are offered. */
    preferredType?: string | null;
    /**
     * 0075 — THE PRE-ORDER COUNTER FOR THE CHOSEN MODEL (`capacityFrom`).
     * Absent or null = the model has no pre-order cell, which is UNTRACKED and
     * is how every product behaved before 0075: unlimited pre-orders. It is
     * never derived from `inventory`, because the two describe different
     * physical facts.
     */
    capacity?: CapacitySnapshot | null;
    /** The route the buyer chose, when they have. It selects WHICH capacity
     *  counter answers — never WHICH ORDER TYPE the line is (DECISION 4). */
    transportMethod?: string | null;
    /**
     * A COMPOSITION ROW'S ANSWER, and the reason this function fails CLOSED.
     *
     * `products.stock` is NULL on a bundle for ever, and NULL means "untracked
     * → sell 99" everywhere else in this function. There are six call sites; a
     * single one that forgot to thread these would advertise 99 units of a
     * bundle whose real availability may be 0. So a composition row that
     * arrives with `compositionMax` undefined is UNAVAILABLE with
     * `COMPOSITION_MAX_REQUIRED` and `max_qty: 0` — never an untracked 99.
     *
     * `bundleAvailability().max_bundles` / `.modes`, and the offer's own
     * `bundle_config.max_qty_per_order`.
     */
    compositionMax?: number | null;
    compositionModes?: SaleModeName[];
    maxQtyPerOrder?: number;
  } = {}
): SaleAvailability {
  const defaults = input.transportDefaults ?? [];
  const colorId = input.colorId || '';
  const selectedValueIds = [
    ...new Set([...(input.optionValueIds ?? []), ...(input.optionId ? [input.optionId] : [])]),
  ].filter(Boolean);

  // ---- selection (a hidden option/color is not selectable)
  const declaredActiveOptions = doc.options.filter((o) => o.active !== false);
  const inventoryGroupOf = new Map(
    (input.inventory?.option_values ?? []).map((value) => [value.id, value.group_id] as const)
  );
  const activeInventoryGroups = new Set(input.inventory?.group_ids ?? []);
  const hasRelationalGroupRows = input.inventory?.has_group_rows === true;
  const activeOptions =
    input.inventory && (hasRelationalGroupRows || input.inventory.group_ids.length > 0)
      ? declaredActiveOptions.filter((option) => {
          const groupId = inventoryGroupOf.get(option.id);
          return !!groupId && activeInventoryGroups.has(groupId);
        })
      : declaredActiveOptions;
  const activeColors = doc.colors.filter((c) => c.active !== false);
  const errors: string[] = [];

  const chosenOptions = selectedValueIds
    .map((id) => activeOptions.find((o) => o.id === id) ?? null)
    .filter((o): o is (typeof activeOptions)[number] => o !== null);
  for (const id of selectedValueIds) {
    if (!activeOptions.some((o) => o.id === id)) {
      errors.push(doc.options.some((o) => o.id === id) ? 'OPTION_INACTIVE' : 'OPTION_NOT_FOUND');
    }
  }
  const option = chosenOptions[0] ?? null;

  const color = colorId ? (activeColors.find((c) => c.id === colorId) ?? null) : null;
  if (colorId && !color) {
    errors.push(doc.colors.some((c) => c.id === colorId) ? 'COLOR_INACTIVE' : 'COLOR_NOT_FOUND');
  }

  // Colour visibility. With relational links present the real algebra decides
  // (OR inside a group, AND across groups); otherwise the legacy single
  // option_id field does, exactly as before.
  const links = input.links ?? [];
  const groupSelection: GroupSelection = {};
  if (links.length && input.inventory) {
    const groupOf = new Map(input.inventory.option_values.map((v) => [v.id, v.group_id] as const));
    for (const chosen of chosenOptions) {
      const groupId = groupOf.get(chosen.id);
      if (groupId) groupSelection[groupId] = chosen.id;
    }
  }
  const colorSelectable = (c: { id: string; option_id: string | null }): boolean =>
    links.length
      ? colorVisibility(c.id, links, groupSelection).visible
      : !c.option_id || selectedValueIds.includes(c.option_id);

  if (color && !colorSelectable(color)) errors.push('COLOR_OPTION_MISMATCH');
  const selectableColors = activeColors.filter(colorSelectable);

  const optionRequired = activeOptions.length > 0;
  // Colour is a per-selection dimension. A mixed product may have colours for
  // model A while model B is intentionally colourless; only colours visible
  // for the current complete tuple make a colour mandatory.
  const colorRequired = selectableColors.length > 0;
  if (optionRequired && chosenOptions.length === 0) errors.push('OPTION_REQUIRED');
  if (input.inventory && input.inventory.group_ids.length > 0) {
    const groupOf = inventoryGroupOf;
    const requiredGroups = new Set(
      activeOptions
        .map((o) => groupOf.get(o.id))
        .filter((id): id is string => !!id && activeInventoryGroups.has(id))
    );
    const selectedPerGroup = new Map<string, number>();
    for (const id of selectedValueIds) {
      const groupId = groupOf.get(id);
      // A stale value under an inactive group is already rejected as
      // OPTION_INACTIVE above. Hidden groups do not also participate in the
      // public one-value-per-group completeness rule.
      if (!groupId || !activeInventoryGroups.has(groupId)) continue;
      selectedPerGroup.set(groupId, (selectedPerGroup.get(groupId) ?? 0) + 1);
    }
    if ([...selectedPerGroup.values()].some((count) => count > 1)) {
      errors.push('OPTION_GROUP_DUPLICATE_SELECTION');
    }
    if ([...requiredGroups].some((groupId) => (selectedPerGroup.get(groupId) ?? 0) === 0)) {
      errors.push('OPTION_GROUP_REQUIRED');
    }
  }
  if (colorRequired && !color) errors.push('COLOR_REQUIRED');

  // ---- stock: the ONE authoritative level for this selection
  let tracked: boolean;
  let onHand: number | null;
  let reserved: number;
  let available: number | null;
  let scope: SaleAvailability['stock']['scope'];
  let low = false;

  if (input.inventory) {
    const res = resolveStock(input.inventory, {
      option_value_ids: selectedValueIds,
      color_id: color ? color.id : null,
    });
    tracked = res.tracked;
    // `resolveStock` only ever answers with a SHELF scope; the two capacity
    // scopes are reached through `resolveCapacity`, which this block never
    // calls and whose answer lives in `preorder.capacity` below. Narrowed
    // here rather than widened in the response type, so `stock.scope` cannot
    // start meaning "a pre-order quota" to a client that reads it.
    const answered = res.targets[0]?.scope;
    scope =
      answered && answered !== 'preorder' && answered !== 'preorder_transport'
        ? answered
        : input.inventory.inventory_mode === 'BASE'
          ? 'base'
          : input.inventory.inventory_mode === 'OPTION'
            ? 'option'
            : input.inventory.inventory_mode === 'COLOR'
              ? 'color'
              : 'variant';
    onHand = res.targets.length
      ? res.targets.reduce<number>((m, t) => Math.min(m, t.stock ?? Infinity), Infinity)
      : null;
    if (onHand === Infinity) onHand = null;
    reserved = res.targets.reduce<number>((m, t) => Math.max(m, t.reserved ?? 0), 0);
    available = res.available;
    low = isLowStock(res);
    if (res.error === 'VARIANT_NOT_MODELLED') errors.push('VARIANT_NOT_MODELLED');
  } else {
    tracked = doc.stock !== null && doc.stock !== undefined;
    onHand = tracked ? Math.trunc(doc.stock as number) : null;
    reserved = 0;
    available = onHand === null ? null : Math.max(0, onHand - reserved);
    scope = 'product';
  }

  // ---- a composition row answers from its MEMBERS, or not at all ----------
  const isComposition = (doc.composition ?? '') !== '';
  const compositionUnanswered =
    isComposition && (input.compositionMax === undefined || input.compositionModes === undefined);
  if (isComposition) {
    scope = 'composition';
    reserved = 0;
    if (compositionUnanswered) {
      // FAIL CLOSED. The bundle row's own NULL stock is never read as untracked.
      available = 0;
      onHand = 0;
      tracked = true;
      low = false;
    } else {
      available = input.compositionMax ?? null;
      onHand = available;
      tracked = available !== null;
      low = available !== null && available > 0 && available <= COMPOSITION_LOW_BUNDLES;
    }
  }

  // ---- sale types (§6): a product may offer more than one at a time
  const saleTypes =
    doc.sale_types && doc.sale_types.length ? doc.sale_types : [doc.selling_type || 'direct_sale'];
  /**
   * A COMPOSITION ROW'S MODES COME FROM ITS COMPONENTS, NEVER FROM THE 'bundle'
   * TOKEN. `sale_types = ["bundle","pre_order"]` would otherwise turn direct
   * sale on for a pre-order bundle — a direct-sale button, a direct price basis
   * with no transport commission, and a five-stage delivery promise on a bundle
   * that has no stock at all.
   */
  const compositionModes = input.compositionModes ?? [];
  /**
   * `sale_types` is derived by TWO different doors — `saleTypesFromCells` in
   * adminProductRelations.ts and `deriveSaleTypes` in productPersistence.ts —
   * so it can lag behind a model whose own cell says otherwise. The cell is
   * the more specific statement, so it counts as well.
   *
   * BEFORE A MODEL IS PICKED, THE ANSWER IS THE PRODUCT'S — WHICH IS THE UNION.
   *
   * The pre-order half of this filtered on `selectedValueIds` alone, so on the
   * FIRST PAINT — no option chosen, which is every visitor's first second on
   * the page — the set was empty and no cell was ever consulted. A product
   * whose every model offers pre-order with a priced route came back
   * `PREORDER_NOT_ENABLED`, `modes: [direct_sale]`, `transports: []`: the page
   * was told the product has no pre-order at all, so it drew no order-type
   * chooser, and the buyer had to guess that picking a model would reveal one.
   *
   * With nothing selected the honest answer is what the product OFFERS —
   * anywhere in its models. The moment a model is chosen the set narrows to
   * that model and every later answer is about it alone, exactly as before.
   */
  const cellScope = activeOptions.filter(
    (o) => selectedValueIds.length === 0 || selectedValueIds.includes(o.id)
  );
  const anyCellSays = (type: 'direct_sale' | 'pre_order') =>
    cellScope.some((o) => o.fulfillments?.some((f) => f.fulfillment_type === type && f.enabled !== false));
  /**
   * Every selected value that explicitly declares fulfilment participates in
   * the verdict. Modern cells win for their own value; a legacy
   * `availability_type` is still an explicit declaration; a value with
   * neither is neutral and inherits the selection/product answer.
   *
   * This matters for multi-group selections: [modern direct model + legacy
   * pre-order-only size] is NOT direct, while [modern direct model + neutral
   * size] is. Looking only at `selectedHasCells` used to erase the legacy
   * declaration as soon as any sibling group had a modern cell.
   */
  const selectedDeclarations = selectedValueIds.length > 0
    ? cellScope.filter(
        (o) =>
          (o.fulfillments?.length ?? 0) > 0 ||
          o.availability_type === 'direct_sale' ||
          o.availability_type === 'pre_order'
      )
    : [];
  const declarationAllows = (
    option: (typeof cellScope)[number],
    type: 'direct_sale' | 'pre_order'
  ): boolean => {
    const cells = option.fulfillments ?? [];
    if (cells.length > 0) {
      return cells.some((f) => f.fulfillment_type === type && f.enabled !== false);
    }
    return option.availability_type === type;
  };
  const selectedDeclarationsAllow = (type: 'direct_sale' | 'pre_order') =>
    selectedDeclarations.length > 0 && selectedDeclarations.every((o) => declarationAllows(o, type));
  const productDirect = saleTypes.includes('direct_sale') || saleTypes.includes('bundle');
  const productPreorder = saleTypes.includes('pre_order');

  const directEnabled = isComposition
    ? compositionModes.includes('direct_sale')
    : selectedDeclarations.length > 0
      ? selectedDeclarationsAllow('direct_sale')
      : productDirect || anyCellSays('direct_sale');
  const preorderEnabled = isComposition
    ? compositionModes.includes('pre_order')
    : selectedDeclarations.length > 0
      ? selectedDeclarationsAllow('pre_order')
      : productPreorder || anyCellSays('pre_order');

  /**
   * 0075 — WHAT ONE ROUTE'S COUNTER SAYS. `resolveCapacity` holds the whole
   * shared-versus-independent rule, so this function never re-implements it:
   * ask it per method and it answers with the route's own quota if there is
   * one and the model's shared pool otherwise.
   */
  // Pre-order is availability only. Legacy capacity columns may remain while
  // old reservations drain, but they no longer limit a customer-facing route
  // and are never presented as pre-order stock.
  const capacityFor = (_method: string) => resolveCapacity(null, '');

  /**
   * THE ROUTES THIS MODEL ACTUALLY OFFERS — the model's own first, the
   * product's list as the fallback it was always meant to be.
   *
   * THE BUG THIS FIXES. 0073 moved pre-order transports onto the MODEL, and
   * the admin's «نوع الطلب لكل موديل» door writes `product_option_fulfillment`
   * / `product_option_transports` and mirrors only `sale_types` back to the
   * product row — it never writes `products.preorder_transports`. This reader
   * consulted the product column alone, so a shop that enabled pre-order on a
   * model and gave it a LAND route got `transports.length === 0`, hence
   * `NO_TRANSPORT_OFFERED`, hence `preorderUsable === false`, hence no
   * order-type selector on the product page at all. Direct sale was the only
   * thing left standing and pre-order was unreachable — with the route sitting
   * configured in the admin the whole time.
   *
   * Reader and writer now agree. The ladder is FIRST-MATCH, never a sum, and
   * it is the same one `packages/pricing` applies when the line is quoted, so
   * the pill the page paints is the price the cart will charge:
   *
   *   1. this MODEL's row for this route (`surcharge_iqd`)
   *   2. the PRODUCT's commission for the method
   *   3. the admin default for the method
   */
  /**
   * THE ROUTES ARE READ OVER THE SAME SCOPE AS THE ORDER TYPES.
   *
   * `chosenOptions` is empty before a model is picked, so this produced no
   * cells, hence no `modelRoutes`, hence `offeredMethods` fell back to a
   * product column the per-model door never writes — `transports: []` and
   * `NO_TRANSPORT_OFFERED`. Answering "this product has no pre-order route"
   * while every one of its models has a priced LAND route is the same untruth
   * as the one above, one step further down.
   *
   * `cellScope` IS `chosenOptions` once anything is selected, so the priced
   * answer for a real selection is byte for byte what it was; only the
   * unselected first paint changes, from a false negative to the union.
   */
  const preorderCells = cellScope
    .map((o) => o.fulfillments?.find((f) => f.fulfillment_type === 'pre_order' && f.enabled !== false) ?? null)
    .filter((f): f is NonNullable<typeof f> => f !== null);
  const modelRoutes = preorderCells
    .flatMap((f) => f.transports ?? [])
    .filter((t) => t.enabled !== false);

  const productRoutes = doc.preorder_transports.filter((t) => t.active !== false);
  const commissionFor = (method: string): number => {
    const own = modelRoutes.find((t) => t.method === method)?.surcharge_iqd;
    if (own !== null && own !== undefined && Number.isInteger(own) && own >= 0) return own;
    const fromProduct = productRoutes.find((t) => t.method === method)?.commission_iqd;
    if (Number.isInteger(fromProduct)) return fromProduct as number;
    const fallback = defaults.find((d) => d.method === method);
    // An enabled route with no surcharge is a zero-increase route, not a
    // broken configuration. Availability is the checkbox; the amount is an
    // optional addition.
    return fallback ? fallback.commission_iqd : 0;
  };

  // A model that declares its own routes REPLACES the product list for this
  // selection; with none declared the product's list is what is on offer.
  const offeredMethods = modelRoutes.length
    ? [...new Set(modelRoutes.map((t) => t.method))]
    : productRoutes.map((t) => t.method);

  const transports: TransportOptionView[] = offeredMethods.map((method) => {
    const commission = commissionFor(method);
    return { method, commission_iqd: commission, configured: true };
  });
  const routes: PreorderRouteCapacity[] = transports.map((t) => {
    const cap = capacityFor(t.method);
    const target = cap.targets[0] ?? null;
    // UNTRACKED IS SELLABLE. `available === null` means no limit was claimed,
    // so the route is usable on the strength of its commission alone — exactly
    // how every pre-order in the catalogue behaved before 0075. Zero is a
    // tracked counter that is empty, and it refuses. `COALESCE(capacity, 0)`
    // here would close the whole catalogue.
    const hasRoom = cap.available === null || cap.available > 0;
    return {
      method: t.method,
      available: cap.available,
      scope:
        target && (target.scope === 'preorder' || target.scope === 'preorder_transport') ? target.scope : null,
      scope_id: target?.scope_id ?? '',
      usable: t.configured && hasRoom,
      reason: !t.configured ? 'TRANSPORT_COMMISSION_UNCONFIGURED' : hasRoom ? null : 'PREORDER_CAPACITY_EXHAUSTED',
    };
  });
  const preorderUsable = preorderEnabled && routes.some((r) => r.usable);
  const preorderReason = preorderEnabled
    ? preorderUsable
      ? null
      : transports.length === 0
        ? 'NO_TRANSPORT_OFFERED'
        : // A route that is priced but has no units left is a DIFFERENT refusal
          // from one nobody priced, and the customer is owed the difference:
          // "we are not selling this by sea" versus "this month's sea quota is
          // full". Reported only when at least one route really is priced.
          transports.some((t) => t.configured)
          ? 'PREORDER_CAPACITY_EXHAUSTED'
          : 'TRANSPORT_COMMISSION_UNCONFIGURED'

    : 'PREORDER_NOT_ENABLED';

  /**
   * THE COUNTER THIS LINE WOULD CONSUME AS A PRE-ORDER, for the route the
   * buyer chose. With no route chosen the shared pool answers, which is the
   * honest "before you pick air/sea/land" figure: it is what every route that
   * has no quota of its own will spend from.
   */
  const chosenCapacity = capacityFor(String(input.transportMethod ?? ''));
  const capacityTarget = chosenCapacity.targets[0] ?? null;

  // A direct sale must name a real shelf. NULL used to mean “unlimited” and
  // let a misconfigured product sell without stock; it now fails closed. The
  // admin writers require either 0 (sold out) or a positive integer.
  const directUsable = directEnabled && tracked && available !== null && available > 0;
  const directReason = directEnabled ? (directUsable ? null : 'OUT_OF_STOCK') : 'DIRECT_SALE_NOT_ENABLED';

  const modes: SaleAvailability['modes'] = [];
  if (directEnabled) modes.push({ type: 'direct_sale', usable: directUsable, reason: directReason });
  if (preorderEnabled) modes.push({ type: 'pre_order', usable: preorderUsable, reason: preorderReason });

  // §6 default: direct sale when it is enabled AND stock is really available;
  // otherwise pre-order when that is enabled and usable. A buyer who asked for
  // a specific type gets it when it is usable.
  let mode: SaleMode;
  let reason: string | null = null;
  const wants = input.preferredType;
  if (wants === 'pre_order' && preorderUsable) {
    mode = 'preorder';
  } else if (wants === 'direct_sale' && directUsable) {
    mode = 'direct_sale';
  } else if (directUsable) {
    mode = 'direct_sale';
  } else if (preorderUsable) {
    mode = 'preorder';
  } else {
    mode = 'unavailable';
    reason = directEnabled ? directReason : preorderReason;
  }

  if (compositionUnanswered) {
    mode = 'unavailable';
    reason = 'COMPOSITION_MAX_REQUIRED';
  }

  /**
   * The pre-order branch discards the SHELF `available`, and that is right: a
   * pre-order is bought from a supplier, not off a shelf. What it does NOT
   * discard, since 0075, is the pre-order's OWN counter — an untracked
   * capacity still gives the old unlimited ceiling, a tracked one caps the
   * stepper at what is really left, and the two are told apart by null-versus-
   * zero and never by `COALESCE`.
   *
   * A composition row is clamped on BOTH branches, by its own
   * `max_qty_per_order` as well: it may be a pre-order bundle carrying tracked
   * direct components that reserve normally.
   */
  const compositionCap = Math.min(QTY_CEILING, Math.max(0, Math.trunc(input.maxQtyPerOrder ?? QTY_CEILING)));
  const preorderCap = chosenCapacity.available === null ? QTY_CEILING : Math.min(QTY_CEILING, chosenCapacity.available);
  const maxQty =
    mode === 'unavailable'
      ? 0
      : isComposition
        ? Math.min(compositionCap, available === null ? QTY_CEILING : available)
        : mode === 'preorder'
          ? preorderCap
          : available === null
            ? QTY_CEILING
            : Math.min(QTY_CEILING, available);

  return {
    mode,
    reason,
    selling_type: doc.selling_type,
    stock: input.coarseStock
      ? {
          tracked,
          scope,
          on_hand: null,
          reserved: 0,
          available: null,
          // A FLAT CAP WHILE IT IS IN STOCK, 0 WHEN IT IS NOT.
          // `min(maxQty, cap)` would have been the obvious clamp and is
          // exactly wrong: with nine in stock it publishes nine, and the
          // difference between two anonymous reads is the size of the
          // purchase — which is the whole attack §8.2 row 18 describes. So the
          // number the customer sees does not move as stock moves. A request
          // above what is really there is refused honestly at the door with
          // OUT_OF_STOCK, which publishes nothing.
          //
          // A COMPOSITION ROW KEEPS ITS OWN CAP. `max_qty` there is already
          // clamped by `bundle_config.max_qty_per_order` (§2.4), and §10
          // requires it so the stepper disables at the limit — flattening it
          // would let the stepper offer more than the door will sell. What is
          // suppressed for a mystery offer is the COUNT beside it: `on_hand`
          // and `available` were the eligible pool's whole sellable supply,
          // published to an anonymous caller with `max-age=60` and moving with
          // every mystery purchase, against §8.2 row 13 and §10's "coarse
          // availability state only, no counts".
          max_qty: maxQty <= 0 ? 0 : isComposition ? maxQty : POOL_MEMBER_MAX_QTY,
          low,
        }
      : { tracked, scope, on_hand: onHand, reserved, available, max_qty: maxQty, low },
    selection: {
      option_required: optionRequired,
      color_required: colorRequired,
      option_id: option ? option.id : null,
      option_value_ids: selectedValueIds,
      color_id: color ? color.id : null,
      complete: errors.length === 0,
      errors: [...new Set(errors)],
    },
    modes,
    preorder: {
      enabled: preorderEnabled,
      usable: preorderUsable,
      reason: preorderReason,
      transports,
      routes,
      capacity: {
        tracked: chosenCapacity.tracked,
        scope:
          capacityTarget && (capacityTarget.scope === 'preorder' || capacityTarget.scope === 'preorder_transport')
            ? capacityTarget.scope
            : null,
        scope_id: capacityTarget?.scope_id ?? '',
        available: chosenCapacity.available,
        max_qty: preorderCap,
      },
    },
    qty_ok: input.qty === undefined ? true : input.qty >= 1 && input.qty <= maxQty,
  };
}

export interface InitialDirectSaleSelection {
  option_id: string | null;
  /** Complete relational choice; `option_id` remains for legacy clients. */
  option_value_ids: string[];
  color_id: string | null;
  fulfillment_type: 'direct_sale';
  availability: SaleAvailability;
}

interface ActiveOptionLayout {
  /** Active value ids, one array per represented group, in catalogue order. */
  groups: string[][];
  groupByOptionId: Map<string, string>;
  activeOptionIds: Set<string>;
}

/** Joins the public active option list to the inventory snapshot's group ids. */
function activeOptionLayout(
  doc: AvailabilityDoc,
  inventory: InventorySnapshot,
  allowedGroupIds?: ReadonlySet<string>
): ActiveOptionLayout {
  const declaredActiveOptionIds = new Set(doc.options.filter((o) => o.active !== false).map((o) => o.id));
  // `group_ids: []` is ambiguous by itself: it is both the old flat-option
  // shape and the result when every relational group is inactive. The
  // snapshot marker (or an explicit group set from the route) makes the
  // latter strict, so values from hidden groups cannot be rediscovered by the
  // rolling-deploy fallback below.
  const constrainedGroupIds = allowedGroupIds ?? (
    inventory.has_group_rows === true || inventory.group_ids.length > 0
      ? new Set(inventory.group_ids)
      : undefined
  );
  const activeOptionIds = constrainedGroupIds
    ? new Set(
        inventory.option_values
          .filter((row) => constrainedGroupIds.has(row.group_id) && declaredActiveOptionIds.has(row.id))
          .map((row) => row.id)
      )
    : declaredActiveOptionIds;
  const groupByOptionId = new Map<string, string>();
  const idsByGroup = new Map<string, string[]>();

  for (const row of inventory.option_values) {
    if (
      !activeOptionIds.has(row.id) ||
      !row.group_id ||
      (constrainedGroupIds && !constrainedGroupIds.has(row.group_id))
    ) continue;
    groupByOptionId.set(row.id, row.group_id);
    const ids = idsByGroup.get(row.group_id) ?? [];
    if (!ids.includes(row.id)) ids.push(row.id);
    idsByGroup.set(row.group_id, ids);
  }

  // `group_ids` is already in the admin's display order. Include a defensive
  // discovered tail for rolling-deploy fixtures/snapshots that predate it.
  const orderedGroupIds = [
    ...new Set([
      ...inventory.group_ids.filter((id) => idsByGroup.has(id)),
      ...idsByGroup.keys(),
    ]),
  ];
  return {
    groups: orderedGroupIds.map((id) => idsByGroup.get(id) ?? []).filter((ids) => ids.length > 0),
    groupByOptionId,
    activeOptionIds,
  };
}

function completeActiveOptionSelection(ids: string[], layout: ActiveOptionLayout): boolean {
  if (layout.groups.length === 0) {
    // Legacy flat options are one chooser even though no group row exists.
    return layout.activeOptionIds.size === 0
      ? ids.length === 0
      : ids.length === 1 && layout.activeOptionIds.has(ids[0]);
  }
  const counts = new Map<string, number>();
  for (const id of ids) {
    if (!layout.activeOptionIds.has(id)) return false;
    const groupId = layout.groupByOptionId.get(id);
    if (!groupId) return false;
    counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
  }
  return layout.groups.every((group) => {
    const groupId = layout.groupByOptionId.get(group[0]);
    return !!groupId && counts.get(groupId) === 1;
  });
}

interface ParsedVariantSelection {
  optionValueIds: string[];
  colorId: string | null;
  normalizedKey: string;
}

type DirectDeclaration = 'allow' | 'block' | 'neutral';

/** The same per-value declaration rule used by canonical availability. */
function directDeclarationForOption(
  option: AvailabilityDoc['options'][number] | undefined
): DirectDeclaration {
  if (!option) return 'block';
  const cells = option.fulfillments ?? [];
  if (cells.length > 0) {
    return cells.some(
      (cell) => cell.fulfillment_type === 'direct_sale' && cell.enabled !== false
    )
      ? 'allow'
      : 'block';
  }
  if (option.availability_type === 'direct_sale') return 'allow';
  if (option.availability_type === 'pre_order') return 'block';
  return 'neutral';
}

/** Strict parser: stale/ambiguous variant rows are not public inventory. */
function parseVariantSelection(combo: string): ParsedVariantSelection | null {
  const optionValueIds: string[] = [];
  let colorId: string | null = null;
  for (const token of combo.split('|').filter(Boolean)) {
    if (token.startsWith('o:')) {
      const id = token.slice(2);
      if (!id || optionValueIds.includes(id)) return null;
      optionValueIds.push(id);
      continue;
    }
    if (token.startsWith('c:')) {
      const id = token.slice(2);
      if (!id || colorId !== null) return null;
      colorId = id;
      continue;
    }
    return null;
  }
  const normalizedKey = [
    ...[...optionValueIds].sort().map((id) => `o:${id}`),
    ...(colorId ? [`c:${colorId}`] : []),
  ].join('|');
  return { optionValueIds, colorId, normalizedKey };
}

/**
 * The first complete selection that the SAME availability engine proves can
 * be sold from the shelf. This is the product page's opening selection; it is
 * intentionally server-derived so OPTION, COLOR, VARIANT_COMBINATION,
 * reservations, colour links and disabled fulfilment cells cannot drift from
 * what cart/checkout will enforce.
 */
export function firstUsableDirectSelection(
  sourceDoc: AvailabilityDoc,
  input: {
    inventory: InventorySnapshot;
    links?: ColorLinkRow[];
    /** Active relation groups; inactive groups never demand a storefront choice. */
    activeGroupIds?: ReadonlySet<string>;
    transportDefaults?: Array<{ method: string; commission_iqd: number }>;
    coarseStock?: boolean;
    /**
     * DECISIONS row 240 (per-SKU): a candidate the page may OPEN on. A product
     * whose engine priced some SKUs and not others never opens on an unpriced
     * one — the page would show a selection it cannot sell as its first screen.
     */
    accept?: (optionValueIds: readonly string[], colorId: string | null) => boolean;
  }
): InitialDirectSaleSelection | null {
  const declaredOptions = sourceDoc.options.filter((o) => o.active !== false);
  const colors = sourceDoc.colors.filter((c) => c.active !== false);
  const layout = activeOptionLayout(sourceDoc, input.inventory, input.activeGroupIds);
  const relationalGroupsKnown =
    input.activeGroupIds !== undefined || input.inventory.has_group_rows === true;
  const options = relationalGroupsKnown
    ? declaredOptions.filter((option) => layout.activeOptionIds.has(option.id))
    : declaredOptions;
  const doc = relationalGroupsKnown
    ? { ...sourceDoc, options: sourceDoc.options.filter((option) => layout.activeOptionIds.has(option.id)) }
    : sourceDoc;
  const activeColorIds = new Set(colors.map((c) => c.id));
  const optionById = new Map(options.map((option) => [option.id, option] as const));
  const inventoryOptionById = new Map(
    input.inventory.option_values.map((row) => [row.id, row] as const)
  );

  // A relational chooser whose groups/values are all hidden is not a legacy
  // no-option product. There is no customer selection to default to.
  if (
    relationalGroupsKnown &&
    input.inventory.option_values.length > 0 &&
    layout.groups.length === 0
  ) return null;

  const MAX_OPENING_SELECTIONS = 4096;
  let evaluatedSelections = 0;
  const evaluate = (
    optionValueIds: string[],
    colorId: string | null,
    inventory = input.inventory
  ): InitialDirectSaleSelection | null => {
    if (evaluatedSelections >= MAX_OPENING_SELECTIONS) return null;
    evaluatedSelections += 1;
    if (input.accept && !input.accept(optionValueIds, colorId)) return null;
    const availability = saleAvailability(doc, {
      optionValueIds,
      colorId,
      inventory,
      links: input.links,
      transportDefaults: input.transportDefaults,
      coarseStock: input.coarseStock,
      preferredType: 'direct_sale',
    });
    const direct = availability.modes.find((m) => m.type === 'direct_sale');
    if (!availability.selection.complete || availability.mode !== 'direct_sale' || !direct?.usable) return null;
    return {
      option_id: optionValueIds[0] ?? null,
      option_value_ids: optionValueIds,
      color_id: colorId,
      fulfillment_type: 'direct_sale',
      availability,
    };
  };

  if (input.inventory.inventory_mode === 'VARIANT_COMBINATION') {
    // Iterate actual modelled rows rather than an exponential Cartesian
    // product. A stale row is rejected unless all options/colour are active,
    // the selection covers every active group, and the canonical availability
    // engine proves direct sale is usable.
    const seen = new Set<string>();
    for (const variant of input.inventory.variants) {
      if (!variant.active) continue;
      const parsed = parseVariantSelection(variant.combo_key);
      if (!parsed || seen.has(parsed.normalizedKey)) continue;
      seen.add(parsed.normalizedKey);
      if (!completeActiveOptionSelection(parsed.optionValueIds, layout)) continue;
      if (parsed.colorId && !activeColorIds.has(parsed.colorId)) {
        continue;
      }
      // A direct opening choice needs a finite shelf with at least one unit.
      // Empty/untracked rows can never pass `evaluate`, so they must not burn
      // the bounded search budget ahead of a later stocked combination.
      if (sellableRemainder(variant.stock, variant.reserved) <= 0) continue;
      // Variant keys are canonicalised lexically for identity, while pricing
      // deliberately uses the first OPTION GROUP. Restore the catalogue's
      // group order before the selection reaches either the legacy option_id
      // field or the price resolver.
      const orderedIds = layout.groups.length
        ? layout.groups
            .map((group) => group.find((id) => parsed.optionValueIds.includes(id)) ?? '')
            .filter(Boolean)
        : parsed.optionValueIds;
      // Avoid resolveStock's linear variant lookup for every candidate. The
      // candidate has already been strictly parsed and de-duplicated, so a
      // one-row canonical snapshot is the same stock question in O(1).
      const candidateInventory: InventorySnapshot = {
        ...input.inventory,
        variants: [{ ...variant, combo_key: parsed.normalizedKey }],
      };
      const result = evaluate(orderedIds, parsed.colorId, candidateInventory);
      if (result) return result;
      if (evaluatedSelections >= MAX_OPENING_SELECTIONS) return null;
    }
    return null;
  }

  // Try real colours first. When a complete option selection owns no
  // selectable colour, the final null candidate is valid and intentional.
  const openingColors = input.inventory.inventory_mode === 'COLOR'
    ? colors.filter((color) => {
        const row = input.inventory.colors.find((candidate) => candidate.id === color.id);
        return !!row && sellableRemainder(row.stock, row.reserved) > 0;
      })
    : colors;
  const evaluateOptions = (optionValueIds: string[]): InitialDirectSaleSelection | null => {
    const selectedByGroup: GroupSelection = {};
    for (const id of optionValueIds) {
      const groupId = layout.groupByOptionId.get(id);
      if (groupId) selectedByGroup[groupId] = id;
    }
    const visible = colors.filter((color) =>
      (input.links?.length ?? 0) > 0
        ? colorVisibility(color.id, input.links ?? [], selectedByGroup).visible
        : !color.option_id || optionValueIds.includes(color.option_id)
    );
    const visibleIds = new Set(visible.map((color) => color.id));
    const colorIds: Array<string | null> = visible.length > 0
      ? openingColors.filter((color) => visibleIds.has(color.id)).map((color) => color.id)
      : [null];
    for (const colorId of colorIds) {
      if (evaluatedSelections >= MAX_OPENING_SELECTIONS) return null;
      const result = evaluate(optionValueIds, colorId);
      if (result) return result;
    }
    return null;
  };

  if (layout.groups.length > 0) {
    // Explicit pre-order-only values can never participate in a direct-sale
    // witness. In OPTION mode, a tracked empty row can never participate
    // either because the resolver takes the minimum across selected rows.
    // Pruning these before the Cartesian walk both preserves semantics and
    // prevents a valid last-in-order 10×10×10×10 witness from sitting beyond
    // the safety cap.
    const candidateGroups = layout.groups.map((group) =>
      group
        .filter((id) => directDeclarationForOption(optionById.get(id)) !== 'block')
        .filter((id) => {
          if (input.inventory.inventory_mode !== 'OPTION') return true;
          const row = inventoryOptionById.get(id);
          return !!row && (row.stock === null || sellableRemainder(row.stock, row.reserved) > 0);
        })
        .sort((left, right) => {
          const rank = (id: string) => directDeclarationForOption(optionById.get(id)) === 'allow' ? 0 : 1;
          return rank(left) - rank(right);
        })
    );
    if (candidateGroups.some((group) => group.length === 0)) return null;
    if (
      input.inventory.inventory_mode === 'OPTION' &&
      !candidateGroups.some((group) =>
        group.some((id) => {
          const row = inventoryOptionById.get(id);
          return !!row && row.stock !== null && sellableRemainder(row.stock, row.reserved) > 0;
        })
      )
    ) return null;

    const chosen: string[] = [];
    // Product data is admin-authored, but an accidental 12×12×12×12 matrix
    // must not turn a detail GET into an unbounded search. Failing closed here
    // leaves the ordinary chooser available; it never invents a default.
    const visit = (depth: number): InitialDirectSaleSelection | null => {
      if (evaluatedSelections >= MAX_OPENING_SELECTIONS) return null;
      if (depth === candidateGroups.length) {
        return evaluateOptions([...chosen]);
      }
      for (const id of candidateGroups[depth]) {
        chosen.push(id);
        const result = visit(depth + 1);
        chosen.pop();
        if (result) return result;
      }
      return null;
    };
    return visit(0);
  }

  if (options.length === 0) return evaluateOptions([]);
  for (const option of options) {
    const result = evaluateOptions([option.id]);
    if (result) return result;
  }
  return null;
}

const sellableRemainder = (stock: number | null | undefined, reserved: number | null | undefined): number =>
  stock === null || stock === undefined
    ? 0
    : Math.max(0, Math.trunc(stock) - Math.max(0, Math.trunc(reserved ?? 0)));

/**
 * Product cards are computed for a whole catalogue page inside one Worker
 * request. A malformed 10×10×10×10 option graph must not turn one card into
 * ten thousand availability resolutions (then repeat that per value/colour).
 * The proof below is memoized and shares this strict per-product budget; if a
 * catalogue exceeds it we fail closed and publish no exact direct-stock count.
 */
export const DIRECT_STOCK_SELECTION_EVALUATION_CAP = 512;

/**
 * Exact direct-sale units for a PRODUCT CARD.
 *
 * Only the level selected by `inventory_mode` is summed. In particular we
 * never add option stock to colour or variant stock. Rows with NULL stock are
 * not unlimited, reservations are removed row-by-row, and a combination is
 * counted once even when it contains several option tokens.
 *
 * `null` means either “direct sale is not offered” or “the exact count is
 * intentionally hidden for a mystery-pool member”; `0` means direct sale is
 * configured but every authoritative shelf is empty/untracked.
 */
export function directStockAvailable(
  doc: ProductDoc,
  view: ProductRelationsView,
  base: { stock: number | null; reserved: number },
  coarseStock = false
): number | null {
  if (coarseStock || (doc.composition ?? '') !== '') return null;

  const saleTypes = doc.sale_types?.length ? doc.sale_types : [doc.selling_type || 'direct_sale'];
  const productDirect = saleTypes.includes('direct_sale') || saleTypes.includes('bundle');
  const activeOptions = doc.options.filter((o) => o.active !== false);
  const optionById = new Map(activeOptions.map((o) => [o.id, o] as const));
  const directDeclaration = (id: string): DirectDeclaration => {
    return directDeclarationForOption(optionById.get(id));
  };
  const anyDirect = productDirect || activeOptions.some((option) => directDeclaration(option.id) === 'allow');
  if (!anyDirect) return null;

  const activeGroupIds = new Set(
    view.groups
      .filter((group) => group.active !== 0 && group.active !== false)
      .map((group) => group.id)
  );
  const hasGroupRows = view.groups.length > 0;
  const activeValueRows = view.values.filter(
    (value) =>
      value.active !== 0 &&
      value.active !== false &&
      optionById.has(value.id) &&
      (!hasGroupRows || activeGroupIds.has(value.group_id))
  );
  const valueById = new Map(activeValueRows.map((value) => [value.id, value] as const));
  const idsByGroup = new Map<string, string[]>();
  for (const value of activeValueRows) {
    const groupId = value.group_id || '__legacy_option_group__';
    const ids = idsByGroup.get(groupId) ?? [];
    ids.push(value.id);
    idsByGroup.set(groupId, ids);
  }
  let groupIds = hasGroupRows
    ? view.groups
        .filter((group) => group.active !== 0 && group.active !== false && idsByGroup.has(group.id))
        .map((group) => group.id)
    : [...idsByGroup.keys()];
  // BASE products and legacy fixtures may still carry flat JSON options with
  // no relation rows. They are one chooser, not N required groups.
  if (groupIds.length === 0 && activeOptions.length > 0 && !hasGroupRows) {
    const legacyGroupId = '__legacy_option_group__';
    idsByGroup.set(legacyGroupId, activeOptions.map((option) => option.id));
    groupIds = [legacyGroupId];
  }
  // Relational groups that are all inactive (or have no public active value)
  // are not a legacy flat chooser. No hidden row may make the card claim
  // direct stock, regardless of which inventory level owns its counter.
  if (hasGroupRows && groupIds.length === 0) return 0;

  const inventory = snapshotFrom(view, {
    stock: base.stock,
    reserved: base.reserved,
    low_stock_threshold: null,
  });
  const activeColors = doc.colors.filter((color) => color.active !== false);
  const colorById = new Map(activeColors.map((color) => [color.id, color] as const));
  const directSelectionMemo = new Map<string, boolean>();
  let directSelectionEvaluations = 0;
  let directSelectionEvaluationCapped = false;

  /**
   * Proves a real, complete selection exists. It fixes one value per active
   * group, applies the colour's AND-across/OR-within links, and then delegates
   * the final mode/stock verdict to the canonical availability engine.
   * `forcedOptionId` lets OPTION totals count only rows that can participate
   * in at least one complete direct-sale selection.
   */
  const hasCompleteDirectSelection = (
    colorId: string | null,
    forcedOptionId: string | null = null
  ): boolean => {
    if (directSelectionEvaluationCapped) return false;
    const memoKey = JSON.stringify([colorId, forcedOptionId]);
    const memoized = directSelectionMemo.get(memoKey);
    if (memoized !== undefined) return memoized;
    const remember = (result: boolean): boolean => {
      if (!directSelectionEvaluationCapped) directSelectionMemo.set(memoKey, result);
      return result;
    };

    const color = colorId ? colorById.get(colorId) ?? null : null;
    if (colorId && !color) return remember(false);

    const linksForColor = colorId ? view.links.filter((link) => link.color_id === colorId) : [];
    const groupIdSet = new Set(groupIds);
    if (linksForColor.some((link) => !groupIdSet.has(link.group_id))) return remember(false);

    let forcedGroupId: string | null = null;
    if (forcedOptionId) {
      for (const groupId of groupIds) {
        if ((idsByGroup.get(groupId) ?? []).includes(forcedOptionId)) {
          forcedGroupId = groupId;
          break;
        }
      }
      if (!forcedGroupId) return remember(false);
    }

    const candidatesByGroup: string[][] = [];
    for (const groupId of groupIds) {
      const linkedIds = new Set(
        linksForColor
          .filter((link) => link.group_id === groupId)
          .map((link) => link.option_value_id)
      );
      let candidates = [...(idsByGroup.get(groupId) ?? [])];
      if (forcedGroupId === groupId && forcedOptionId) {
        candidates = candidates.filter((id) => id === forcedOptionId);
      }
      if (linkedIds.size > 0) candidates = candidates.filter((id) => linkedIds.has(id));

      // The legacy single-link field predates relation rows. Keep it truthful
      // for BASE products and rolling-deploy data that has no link table yet.
      if (color && linksForColor.length === 0 && color.option_id) {
        const legacyOptionGroup = groupIds.find((id) => (idsByGroup.get(id) ?? []).includes(color.option_id!));
        if (!legacyOptionGroup) return remember(false);
        if (legacyOptionGroup === groupId) candidates = candidates.filter((id) => id === color.option_id);
      }

      candidates = candidates.filter((id) => directDeclaration(id) !== 'block');
      if (view.inventory_mode === 'OPTION') {
        candidates = candidates.filter((id) => {
          const row = valueById.get(id);
          return !row || row.stock === null || sellableRemainder(row.stock, row.reserved) > 0;
        });
      }
      // Try explicit direct declarations before neutral values. A neutral
      // secondary value may inherit a direct model chosen in another group,
      // but cannot create direct sale by itself when the product union is stale.
      candidates.sort((a, b) => {
        const rank = (id: string) => directDeclaration(id) === 'allow' ? 0 : 1;
        return rank(a) - rank(b);
      });
      if (candidates.length === 0) return remember(false);
      candidatesByGroup.push(candidates);
    }

    const selected: string[] = [];
    const visit = (depth: number): boolean => {
      if (directSelectionEvaluationCapped) return false;
      if (depth === candidatesByGroup.length) {
        if (directSelectionEvaluations >= DIRECT_STOCK_SELECTION_EVALUATION_CAP) {
          directSelectionEvaluationCapped = true;
          return false;
        }
        directSelectionEvaluations += 1;
        const availability = saleAvailability(doc, {
          optionValueIds: selected,
          colorId,
          inventory,
          links: view.links,
          preferredType: 'direct_sale',
        });
        const direct = availability.modes.find((mode) => mode.type === 'direct_sale');
        return availability.selection.complete && availability.mode === 'direct_sale' && direct?.usable === true;
      }
      for (const id of candidatesByGroup[depth]) {
        selected.push(id);
        const usable = visit(depth + 1);
        selected.pop();
        if (usable) return true;
        if (directSelectionEvaluationCapped) return false;
      }
      return false;
    };
    return remember(visit(0));
  };

  // Null is a real candidate for an option tuple to which no active colour is
  // linked. saleAvailability rejects it when that tuple does expose colours.
  const activeColorIds: Array<string | null> = [
    ...activeColors.map((color) => color.id),
    null,
  ];
  const hasCompleteDirectForAnyColor = (forcedOptionId: string | null = null): boolean =>
    activeColorIds.some((colorId) => hasCompleteDirectSelection(colorId, forcedOptionId));

  switch (view.inventory_mode) {
    case 'OPTION': {
      /**
       * One order consumes one selected row from every tracked group and the
       * inventory resolver answers with their minimum. The card's catalogue-
       * wide capacity is therefore: sum the selectable rows *within* each
       * tracked group, then take the minimum *across* groups. Adding every row
       * across every group double-counted the same physical sales.
       */
      const totals = new Map<string, number>();
      for (const value of activeValueRows) {
        // NULL is an untracked row, not a finite quantity to include in an
        // exact stock badge. A group becomes constraining once it has a real
        // counter, exactly like resolveStock's tracked-target filter.
        if (value.stock === null || value.stock === undefined) continue;
        // A finite counter on an explicitly pre-order-only value is not a
        // direct-sale counter. Do not let it make an otherwise-untracked
        // direct group look tracked; the complete-selection proof below still
        // makes a product with no direct value in a required group resolve 0.
        if (directDeclaration(value.id) === 'block') continue;
        const groupId = value.group_id || '__legacy_option_group__';
        if (!totals.has(groupId)) totals.set(groupId, 0);
        const remaining = sellableRemainder(value.stock, value.reserved);
        if (remaining > 0 && hasCompleteDirectForAnyColor(value.id)) {
          totals.set(groupId, (totals.get(groupId) ?? 0) + remaining);
        }
        if (directSelectionEvaluationCapped) return 0;
      }
      return totals.size > 0 ? Math.min(...totals.values()) : 0;
    }

    case 'COLOR': {
      let total = 0;
      for (const color of view.colors) {
        if (color.active === 0 || color.active === false) continue;
        const remaining = sellableRemainder(color.stock, color.reserved);
        if (remaining > 0 && hasCompleteDirectSelection(color.id)) total += remaining;
        if (directSelectionEvaluationCapped) return 0;
      }
      return total;
    }

    case 'VARIANT_COMBINATION': {
      const variantActiveGroupIds = view.groups.length > 0
        ? new Set(
            view.groups
              .filter((group) => group.active !== 0 && group.active !== false)
              .map((group) => group.id)
          )
        : undefined;
      const layout = activeOptionLayout(doc, inventory, variantActiveGroupIds);
      const variantActiveColorIds = new Set(activeColors.map((color) => color.id));
      const seen = new Set<string>();
      let total = 0;
      let checked = 0;

      for (const variant of view.variants) {
        if (!variant.active) continue;
        const parsed = parseVariantSelection(variant.combo_key);
        if (!parsed || seen.has(parsed.normalizedKey)) continue;
        seen.add(parsed.normalizedKey);
        if (!completeActiveOptionSelection(parsed.optionValueIds, layout)) continue;
        if (parsed.colorId && !variantActiveColorIds.has(parsed.colorId)) {
          continue;
        }
        const remaining = sellableRemainder(variant.stock, variant.reserved);
        // Zero and NULL cannot contribute to an exact direct-stock total and
        // cannot pass canonical direct availability. Skip them before the
        // proof budget so a late stocked witness remains discoverable.
        if (remaining <= 0) continue;
        if (checked >= DIRECT_STOCK_SELECTION_EVALUATION_CAP) return 0;
        checked += 1;
        // Every explicit selected fulfilment cell must permit direct sale;
        // saleAvailability also validates links and the exact active variant.
        // Use the already-validated row as a one-entry canonical index so
        // resolveStock does not linearly scan the whole variant table once
        // per row (O(V²) on a large catalogue).
        const candidateInventory: InventorySnapshot = {
          ...inventory,
          variants: [{
            id: variant.id,
            combo_key: parsed.normalizedKey,
            stock: variant.stock,
            reserved: variant.reserved ?? 0,
            low_stock_threshold: variant.low_stock_threshold,
            active: true,
          }],
        };
        const availability = saleAvailability(doc, {
          optionValueIds: parsed.optionValueIds,
          colorId: parsed.colorId,
          inventory: candidateInventory,
          links: view.links,
          preferredType: 'direct_sale',
        });
        const direct = availability.modes.find((m) => m.type === 'direct_sale');
        if (!availability.selection.complete || availability.mode !== 'direct_sale' || !direct?.usable) continue;
        total += remaining;
      }
      return total;
    }

    case 'BASE':
    default: {
      // Legacy flat products only. New direct-sale products are written with
      // OPTION/COLOR/VARIANT_COMBINATION, but a numeric legacy shelf remains
      // a truthful finite count and must not be relabelled “unlimited”.
      const complete = hasCompleteDirectForAnyColor();
      return directSelectionEvaluationCapped
        ? 0
        : complete
          ? sellableRemainder(base.stock, base.reserved)
          : 0;
    }
  }
}

/**
 * THE ORDER TYPE ONE CART LINE ALREADY IS — the checkout's own rule, in the one
 * place both doors read it from (0073/0075, DECISION 4).
 *
 * `POST /api/orders` types every bare line as: the stored `fulfillment_type`
 * when the customer stated one, else pre-order when the line carries a
 * transport method, else direct sale. That chain decided which counter the
 * sale moves while `GET /api/cart` knew only the FIRST step of it, so a LEGACY
 * line — `cart_items.fulfillment_type = ''` with a stored `transport_method`,
 * exactly the shape migration 0073 leaves behind — was described by the cart
 * as a direct sale off the shelf and then judged and refused by the door as a
 * pre-order against a full import quota. Two answers about two different
 * counters for one line.
 *
 * `''` IS RETURNED WHEN THE LINE ITSELF SAYS NOTHING — no stored type and no
 * transport — because this function answers about the ROW's own two columns
 * and nothing else. That absence is a DEFAULT to apply, not a fact to invent
 * here, and applying it is `lineOrderType` below: one function, so the cart
 * and the checkout cannot default the same row two different ways.
 */
export function statedOrderType(stated: string, transportMethod: string): '' | OrderType {
  if (stated === 'pre_order' || stated === 'direct_sale') return stated;
  return transportMethod ? 'pre_order' : '';
}

/**
 * THE ORDER TYPE ONE ROW IS, WITH THE DEFAULT APPLIED — the ONE answer the
 * read model, the cart doors and the checkout all judge a line by (DECISION 4).
 *
 * `statedOrderType` above answers only about the row's own two columns, and
 * returns '' for a row that states NEITHER a type NOR a transport. That '' was
 * then resolved twice, in two places, into two different answers: `GET
 * /api/cart` left `saleAvailability`'s DESCRIPTIVE fallback standing (direct
 * sale when the shelf has units, else pre-order), while `POST /api/orders`
 * applied `|| 'direct_sale'` and judged the SHELF. On a dual-mode model with
 * an empty shelf and an open import quota that is a live pre-order counter in
 * the cart and an out-of-stock shelf at the door — one row, two counters.
 *
 * So the DEFAULT is taken from the same description both sides already hold:
 * `saleAvailability`'s own fallback, which is the answer a page gets and the
 * answer the cart shows. The caller passes the availability it computed for
 * that row — same selection, same inventory, same capacity — so both sides ask
 * one question of one function instead of two that happen to agree.
 *
 * '' IS STILL RETURNED for a row the description cannot type at all (`mode:
 * "unavailable"`): there is no usable counter to default to, the line is
 * refused either way, and inventing a type there would only change which
 * refusal is named. The checkout keeps its `|| 'direct_sale'` for that case,
 * byte for byte what it did before.
 */
export function lineOrderType(a: SaleAvailability, stated: string, transportMethod: string): '' | OrderType {
  const declared = statedOrderType(stated, transportMethod);
  if (declared) return declared;
  return a.mode === 'preorder' ? 'pre_order' : a.mode === 'direct_sale' ? 'direct_sale' : '';
}

/**
 * THE ORDER TYPE THE CUSTOMER STATED IS NOT A PREFERENCE THE DOOR MAY OVERRULE.
 *
 * `saleAvailability` DESCRIBES a product: with no stated type it falls back
 * from direct sale to pre-order so a page can still show a buy button, and
 * that fallback is right for a page. It is wrong for a DOOR. A customer who
 * chose "buy now" on a model whose last unit has just gone must be told it is
 * gone — not handed a pre-order with a different price, a different wait and a
 * different counter behind their back. The same in reverse: a pre-order whose
 * import quota is full must not become a direct sale off a shelf the customer
 * never asked about.
 *
 * Returns the refusal for a stated type that cannot be used, or null when the
 * line may proceed. `stated` empty — a legacy line, or a product that sells
 * exactly one way — returns null and keeps the old behaviour untouched.
 */
export function unusableOrderType(
  a: SaleAvailability,
  stated: string
): { code: string; message: string } | null {
  if (stated !== 'direct_sale' && stated !== 'pre_order') return null;
  // THE ROUTE THE CUSTOMER CHOSE, NOT THE PRODUCT'S BEST ROUTE. `modes` says
  // whether the product can be pre-ordered AT ALL — true while any one route
  // has room — so a customer who picked the one full route would otherwise be
  // told "only 0 left" (a quantity problem) instead of "this route's quota is
  // full" (a route problem they can solve by choosing another).
  if (stated === 'pre_order' && a.preorder.capacity.tracked && (a.preorder.capacity.available ?? 0) <= 0) {
    return { code: 'PREORDER_CAPACITY_EXHAUSTED', message: 'The pre-order quota for this selection is full.' };
  }
  const mode = a.modes.find((m) => m.type === stated);
  if (mode?.usable) return null;
  const code = mode?.reason ?? (stated === 'pre_order' ? 'PREORDER_NOT_ENABLED' : 'DIRECT_SALE_NOT_ENABLED');
  return {
    code,
    message:
      code === 'OUT_OF_STOCK'
        ? 'That selection is out of stock.'
        : code === 'PREORDER_CAPACITY_EXHAUSTED'
          ? 'The pre-order quota for this selection is full.'
          : stated === 'pre_order'
            ? `This item cannot be pre-ordered right now (${code})`
            : `This item cannot be bought directly right now (${code})`,
  };
}

/**
 * Community listings live in `community_products` — a table with no stock,
 * no options and no cart path (POST /api/cart/items resolves `products`
 * only). Saying anything else on the product page would be a fake buy button,
 * so the shape is returned with an explicit reason instead.
 */
export function communityAvailability(): SaleAvailability {
  return {
    mode: 'unavailable',
    reason: 'COMMUNITY_LISTING_NOT_SELLABLE',
    selling_type: 'direct_sale',
    stock: {
      tracked: false,
      scope: 'product',
      on_hand: null,
      reserved: 0,
      available: null,
      max_qty: 0,
      low: false,
    },
    selection: {
      option_required: false,
      color_required: false,
      option_id: null,
      option_value_ids: [],
      color_id: null,
      complete: true,
      errors: [],
    },
    modes: [],
    preorder: {
      enabled: false,
      usable: false,
      reason: 'PREORDER_NOT_ENABLED',
      transports: [],
      routes: [],
      capacity: { tracked: false, scope: null, scope_id: '', available: null, max_qty: 0 },
    },
    qty_ok: false,
  };
}

/**
 * Viewer tier comes ONLY from the server-side session/memberships ledger —
 * through the SAME PRO purchase context the cart and the checkout use
 * (worker/lib/entitlements.ts `pricingTierContext`), judged at the viewer's
 * default address. So a PRO whose default address is not the approved one is
 * shown the surcharge here, exactly as the door will charge it.
 */
export async function pricingCtx(c: Context<AppContext>): Promise<PricingCtx> {
  return pricingCtxForUser(c.env.DB, c.get('user')?.id ?? null);
}

/**
 * THE SAME CONTEXT FOR A NAMED CUSTOMER, when the request is not theirs.
 *
 * A trade-in's new device is priced for the CUSTOMER who will buy it — at an
 * admin's approval and at the customer's Telegram «موافق» alike, neither of
 * which is a request the customer's session made (worker/lib/tradeIn.ts).
 * `pricingCtx` is this with the session's user, so there is one construction.
 */
export async function pricingCtxForUser(db: D1Database, userId: string | null): Promise<PricingCtx> {
  /**
   * Loaded for EVERY viewer, member or not. A guest earns no benefit, but §9
   * asks this page to say what a membership would be worth on this exact
   * product — and a teaser computed from anything other than the live rules is
   * the hardcoded promise this whole system exists to remove. Both tables are
   * a few rows.
   *
   * ONE WAVE, AND USUALLY NONE (P2a). The four shared inputs — the policy
   * settings, the rules, the section ancestry, the PRO pause — come from
   * `pricingInputsFor`: read together with the viewer's tier on a cold
   * isolate (they used to wait for the settings first, a second D1 round trip
   * on every hot route), and from memory for the next thirty seconds.
   */
  const [tierInfo, inputs] = await Promise.all([
    userId ? pricingTierContext(db, userId) : Promise.resolve(null),
    pricingInputsFor(db),
  ]);
  const s = inputs.settings;
  const { benefitRules, catalogAncestry: ancestry, proPause } = inputs;
  /**
   * «مهرجان الشتاء» (DECISIONS row 386), judged from the memoised settings (no statement of its own):
   * while the event pauses every membership no PRO price is TEASED — a PRO card cannot be bought to
   * reach it, and the page would advertise a door that is shut.
   */
  const eventNow = activeEventFrom(s.winterEvent, Date.now());
  const eventPausesMemberships = eventPerk(eventNow, 'pauseMemberships');
  return {
    promotion: (row, ids, color, price) => promotionForSelection(db, userId, row, ids, color, price),
    winterPack: eventPerk(eventNow, 'winterFilamentPack'),
    proPaused: proPause.paused || eventPausesMemberships,
    benefitRules,
    catalogAncestry: ancestry,
    benefitNowIso: new Date().toISOString(),
    tier: tierInfo ? tierInfo.tierStatus.tier : 'free',
    tierActive: tierInfo ? tierInfo.pricingTierActive : false,
    membershipActive: tierInfo ? tierInfo.tierStatus.active : false,
    proContext: tierInfo ? tierInfo.proContext : false,
    proPolicy: 'proPricingPolicy' in s ? proPolicyFrom(s.proPricingPolicy) : DEFAULT_PRO_POLICY,
    transportDefaults: transportDefaultsFrom(s.preorderTransportDefaults),
    tierStatus: tierInfo ? tierInfo.tierStatus : null,
  };
}

/** The viewer's tier as the storefront may know it — never a browser input. */
function viewerTier(ctx: PricingCtx) {
  return {
    tier: ctx.tier,
    active: ctx.membershipActive,
    /** The tier the figures on this response were priced with. */
    pricing_active: ctx.tierActive,
    pro_benefits_context: ctx.proContext,
  };
}

/**
 * §8 AND §9 — WHAT EACH MEMBERSHIP WOULD PAY FOR THIS EXACT SELECTION.
 *
 * A member sees their own price everywhere else on this page; this is the
 * OTHER half — the honest, specific number that makes "PRO price 1,665,000,
 * you save 185,000" a fact rather than a slogan. It is resolved through
 * `resolveUnitPrice` with the same rules the checkout reads, so the figure a
 * visitor is shown before subscribing is the figure they will be charged
 * after.
 *
 * `null` for a tier means there is nothing to promise: no explicit member
 * price on the line and no rule that fits in a unit price. Nothing here
 * invents an "up to" number.
 *
 * PREMIUM IS ALWAYS NULL since 2026-09-27 — «اشتراك البريميوم لا يحمل خصومات»
 * (migration 0145) — and PRO is null while PRO is paused.
 */
export interface MembershipPreviewTier {
  unit_iqd: number;
  regular_iqd: number;
  saving_iqd: number;
  rule_id: string | null;
}

function previewStatus(tier: 'prime' | 'pro'): TierStatus {
  return { tier, active: true, expires_at: null, pending_launch: null, gated_benefits: [] };
}

export function membershipPreview(
  ctx: PricingCtx,
  doc: ProductDoc,
  sel: { optionId: string | null; colorId: string | null; transportMethod?: string | null; optionValueIds?: readonly string[] },
  isPrinter: boolean
): { prime: MembershipPreviewTier | null; pro: MembershipPreviewTier | null } {
  const target = {
    product_id: doc.id,
    category_id: doc.category_id,
    sub_category_id: doc.sub_category_id,
    ancestry: ancestryFor(ctx.catalogAncestry, doc.category_id, doc.sub_category_id),
  };
  const forTier = (tier: 'prime' | 'pro'): MembershipPreviewTier | null => {
    const r = resolveUnitPrice({
      product: doc,
      optionId: sel.optionId,
      optionValueIds: sel.optionValueIds,
      colorId: sel.colorId,
      transportMethod: sel.transportMethod ?? null,
      tier,
      tierActive: true,
      proPolicy: ctx.proPolicy,
      transportDefaults: ctx.transportDefaults,
      memberFallback: fallbackFor(ctx.benefitRules, previewStatus(tier), target, ctx.benefitNowIso),
      isPrinter,
    });
    if (r.errors.length > 0) return null;
    const saving = r.regular_iqd - r.applied_iqd;
    if (saving <= 0) return null;
    return {
      unit_iqd: r.applied_iqd,
      regular_iqd: r.regular_iqd,
      saving_iqd: saving,
      rule_id: tier === 'pro' ? r.member_rule.pro : r.member_rule.prime,
    };
  };
  return { prime: null, pro: ctx.proPaused ? null : forTier('pro') };
}

/**
 * A LIVE OFFER, APPLIED EXACTLY AS THE CART AND THE CHECKOUT APPLY IT (Pricing
 * V2 step V2-0, C2; DECISIONS row 225).
 *
 * The level grid and the card priced a live window; the quote, the pills and
 * the public API `purchase` block called the resolver bare. So during an offer
 * the page first painted the offer price from the grid and then, the moment
 * the quote landed, replaced it with the HIGHER ladder price — a number the
 * cart did not charge. Every customer price on this route now goes through this
 * one rule, which is the cart's (`resolveCartLine`): an ordinary product, a
 * window the viewer may take (`offerEligible`), `applyOfferToResolved`.
 */
export function withLiveOffer(
  r: ResolvedPrice,
  doc: ProductDoc,
  ctx: PricingCtx,
  offer: OfferView | null | undefined,
  now: number
): ResolvedPrice {
  if (!offer || (doc.composition ?? '') !== '' || !offerEligible(ctx.tierStatus, offer, now).ok) return r;
  return applyOfferToResolved(r, offer, ctx.tier, ctx.tierActive, now, doc).resolved;
}

/**
 * THE FINAL PRICE OF EVERY WAY TO GET THIS SELECTION, computed here so the
 * product page never does its own "applied + surcharge" arithmetic: the
 * direct pill, each pre-order journey (as paid in advance, and as paid cash
 * on delivery) and whether cash on delivery changes the number at all — with
 * the PRO exemptions exactly as the checkout applies them. The warranty plan
 * is left out on purpose: these are the prices of the WAYS TO BUY, and the
 * chooser adds its fee beside them. Selection-validity errors (a colour on
 * the wrong option) are not this function's business — only the numbers.
 */
/**
 * One way to buy: its unit price, and the shop's dollar price of it when it has one (DECISIONS row 248).
 * With a dinar fee on top of a dollar price (a route commission, a direct premium) the unit has no twin
 * of its own: the applied price and its twin travel instead, and the client converts only the fee.
 */
export interface ModePrice {
  unit_subtotal_iqd: number;
  unit_subtotal_usd_cents?: number;
  applied_iqd?: number;
  applied_usd_cents?: number;
}

export interface PricingModes {
  /** A direct sale of this selection, or null when the line cannot be fulfilled from stock. */
  direct: ModePrice | null;
  preorder: Array<{
    method: string;
    /** Paid in advance: the configured pre-order price. null = commission unconfigured. */
    prepaid: ModePrice | null;
    /** Paid cash on delivery: priced as a direct sale WHEN the product has a direct premium. */
    cod: ModePrice | null;
    /** The two figures above differ. */
    cod_reprices: boolean;
  }>;
  /** Any journey on which cash on delivery changes the price. */
  cod_reprices: boolean;
}

/**
 * FINAL NUMBERS ONLY (V2-0, C5): each way to buy carries its unit price and
 * nothing it was built from — the premium, the route commission and the rule
 * that priced a cash-on-delivery line stay on the server. A LIVE OFFER prices
 * every one of them (C2), so a pill can never read higher than the cart.
 */
export function pricingModes(
  doc: ProductDoc,
  ctx: PricingCtx,
  sel: { optionId: string | null; colorId: string | null; optionValueIds?: readonly string[] },
  isPrinter: boolean,
  offer?: OfferView | null,
  now: number = Date.now()
): PricingModes {
  const resolve = (transportMethod: string | null, preorderPricing: 'prepaid' | 'cod') =>
    withLiveOffer(resolveUnitPrice({
      product: doc,
      optionId: sel.optionId,
      optionValueIds: sel.optionValueIds,
      colorId: sel.colorId,
      transportMethod,
      tier: ctx.tier,
      tierActive: ctx.tierActive,
      proPolicy: ctx.proPolicy,
      transportDefaults: ctx.transportDefaults,
      memberFallback: benefitFallbackFor(ctx, doc),
      preorderPricing,
      isPrinter,
    }), doc, ctx, offer, now);
  // The unit price of one way to buy, with its dollar twin where it has one (DECISIONS row 248).
  const modePrice = (r: ResolvedPrice): ModePrice =>
    isUsdCents(r.unit_subtotal_usd_cents)
      ? { unit_subtotal_iqd: r.unit_subtotal_iqd, unit_subtotal_usd_cents: r.unit_subtotal_usd_cents }
      : isUsdCents(r.applied_usd_cents) && r.applied_iqd > 0 && r.applied_iqd < r.unit_subtotal_iqd
        ? { unit_subtotal_iqd: r.unit_subtotal_iqd, applied_iqd: r.applied_iqd, applied_usd_cents: r.applied_usd_cents }
        : { unit_subtotal_iqd: r.unit_subtotal_iqd };
  const d = resolve(null, 'prepaid');
  const direct = d.errors.includes('TRANSPORT_REQUIRED') ? null : modePrice(d);
  const unusable = new Set(['TRANSPORT_NOT_APPLICABLE', 'TRANSPORT_NOT_OFFERED', 'TRANSPORT_COMMISSION_UNCONFIGURED']);
  const preorder: PricingModes['preorder'] = [];
  /**
   * The SAME merged route list `saleAvailability` offers — the selected
   * model's own routes first, the product's as fallback. Iterating only
   * `doc.preorder_transports` here priced nothing for a model that declares
   * its routes itself, so the page had a pill with no price behind it.
   */
  const selected = doc.options.find((o) => o.id === sel.optionId && o.active !== false) ?? null;
  const modelPreRoutes = (
    selected?.fulfillments?.find((f) => f.fulfillment_type === 'pre_order' && f.enabled !== false)?.transports ?? []
  ).filter((t) => t.enabled !== false);
  const methods = modelPreRoutes.length
    ? [...new Set(modelPreRoutes.map((t) => t.method))]
    : doc.preorder_transports.filter((t) => t.active !== false).map((t) => t.method);
  for (const method of methods) {
    const t = { method };
    const prepaid = resolve(t.method, 'prepaid');
    if (prepaid.errors.some((e) => unusable.has(e))) {
      preorder.push({ method: t.method, prepaid: null, cod: null, cod_reprices: false });
      continue;
    }
    const cod = resolve(t.method, 'cod');
    preorder.push({
      method: t.method,
      prepaid: modePrice(prepaid),
      cod: modePrice(cod),
      cod_reprices: cod.unit_subtotal_iqd !== prepaid.unit_subtotal_iqd,
    });
  }
  return { direct, preorder, cod_reprices: preorder.some((m) => m.cod_reprices) };
}

/** Legacy flat [{key,value}] view of the v2 spec groups (old UI compatibility). */
function legacySpecs(doc: ProductDoc): Array<{ key: string; value: string }> {
  return doc.spec_groups.flatMap((g) =>
    g.rows.map((r) => ({ key: r.label_ar || r.label_en, value: r.value_ar || r.value_en }))
  );
}

/** Field aliases the pre-v2 UI reads. All non-sensitive. */
function legacyAliases(doc: ProductDoc) {
  return {
    name: doc.name_en,
    name_ku: doc.name_ckb,
    description: doc.description_en,
    description_ku: doc.description_ckb,
    // Old UI plan-price shape; sourced from the canonical PRO price so the
    // display can never disagree with what the resolver charges.
    membership_prices: doc.pro_price_iqd !== null ? { pro: doc.pro_price_iqd } : {},
    subcategory_id: doc.legacy.subcategory_id,
    categories: doc.legacy.categories,
    brand: doc.legacy.brand_text,
    shipping_methods: doc.legacy.shipping_methods,
    features: doc.legacy.features,
    description_images: doc.legacy.description_images,
    description_videos: doc.legacy.description_videos,
    stores: doc.legacy.stores,
    specifications: legacySpecs(doc),
  };
}

/**
 * THE SPEC TABLE IS SENT ONCE (speed audit 2026-10-16, finding 24).
 *
 * `specifications` is the flat legacy view of `doc.spec_groups`, and the public
 * `spec_groups` (`projectPublic`) is `doc.spec_groups` plus the family fields'
 * groups — so every row the flat list would hold is already in the answer, its
 * label and value in three languages. The product page draws the flat list
 * only when `spec_groups` has no row (src/pages/Product.tsx: `specGroups.length
 * > 0 ? … : legacySpecs`), and an older bundle did the same, so on every
 * product with a table it was a second copy nobody drew, on the critical
 * download beside the page's code: the live bambu-lab-h2d detail 237.4 → 193.6
 * KB of JSON, 34.2 → 30.3 KB brotli (H2C −4.2 KB, P1S −2.4 KB).
 *
 * So it rides only when the groups have no row — where the page would read it —
 * and is otherwise an empty list: the key stays, so a reader that iterates it
 * (`ApiProduct.specifications`, a cached bundle) still gets an array. The
 * admin document keeps the flat view (`adminShape`); the public API builds its
 * own table from `spec_groups`.
 */
export function publicSpecifications(
  groups: ReadonlyArray<{ rows?: readonly unknown[] }>,
  doc: ProductDoc
): Array<{ key: string; value: string }> {
  return groups.some((g) => (g.rows ?? []).length > 0) ? [] : legacySpecs(doc);
}

function publicShape(doc: ProductDoc, coarse = false): Record<string, unknown> {
  const projected = projectPublic(doc, coarse);
  const aliases = publicProductMetadata({
    ...legacyAliases(doc),
    specifications: publicSpecifications(projected.spec_groups, doc),
  });
  return { ...projected, ...aliases };
}

function adminShape(doc: ProductDoc): Record<string, unknown> {
  const projected = projectAdmin(doc);
  return {
    ...projected, // full document incl. cost fields + translation meta
    ...legacyAliases(doc),
    images: projected.media.map((m) => m.url), // legacy string[] view
    algorithm_tags: doc.legacy.algorithm_tags,
    updated_at: doc.updated_at,
  };
}

/**
 * Project an already parsed/overlaid product document without parsing it a
 * second time as a database row. Relation-aware readers use this after
 * `applyRelations`; feeding the document back through `parseProductRow` would
 * reinterpret its in-memory arrays as legacy JSON columns and could silently
 * discard the authoritative overlay.
 */
export function productDocumentPublic(
  doc: ProductDoc,
  opts: { includeInternal?: boolean } = {}
): Record<string, unknown> {
  return opts.includeInternal ? adminShape(doc) : publicShape(doc);
}

/**
 * Public product projection. Kept as the stable export other routes import
 * (misc/home, admin listings): parses the row into the canonical doc, then
 * projects publicly (cost-free) or, with includeInternal, as the full admin
 * document. Legacy field names are preserved either way.
 */
export function productPublic(
  p: Record<string, unknown>,
  opts: { includeInternal?: boolean } = {}
): Record<string, unknown> {
  return productDocumentPublic(parseProductRow(p), opts);
}

/**
 * EVERY PRICE THE CUSTOMER CAN REACH IN ONE TAP, RESOLVED ONCE, ON THE SERVER.
 *
 * THE DEFECT THIS CLOSES. The product page had exactly one source for a price:
 * `POST /api/products/:slug/quote`, behind a 220 ms debounce. So every touch of
 * an option or a colour cost a debounce plus a network round trip before the
 * figure could change — and while that was in flight the page had nothing to
 * show. On an Iraqi mobile connection that is most of a second of «يجري تحديث
 * السعر…» on every single tap of the control whose entire job is to set the
 * price.
 *
 * WHY THE ANSWER IS HERE AND NOT IN THE BROWSER. The obvious fix is to run the
 * resolver client-side. It is the wrong one. `applyOfferToResolved` can replace
 * the whole ladder while a scheduled window is live (§9), `offerEligible` gates
 * that window on a membership the browser cannot verify, and `proPolicy` is a
 * store setting that is deliberately not public. A browser resolver would be
 * right until the day an offer went live and then quietly disagree with the
 * checkout — the page/cart/door split §15.4 case 9 exists to prevent.
 *
 * So the server answers all of them at once, with the code that already prices
 * the door, and the page reads the answer. `publicWithDisplayPrice` ALREADY
 * walks base + every option + every colour on this same request (that loop is
 * where `display_price_iqd` and `display_from` come from) and throws away
 * everything but the minimum and the maximum. This keeps the numbers.
 *
 * COST. `resolveUnitPrice` is a pure function over a document already in
 * memory: no D1 query, no await, no I/O. The extra work is the COMBINATIONS —
 * bounded by `MAX_LEVELS` below — and the payload, which is three integers per
 * reachable selection.
 *
 * WHAT A LEVEL PRICE MEANS. It is the selection priced with NO transport and
 * NO extended-warranty plan: the state the page opens in, and the one it is in
 * for all but the last tap before checkout. When a transport or a plan IS
 * chosen the quote's `unit_subtotal_iqd` is the authority and the page marks
 * the level figure provisional until it lands. `applied_iqd` is never
 * provisional — a transport does not move the ladder.
 */

/** One selection's prices, as the door would charge them today. */
export interface PriceLevel {
  /** The unit ladder price at the viewer's tier, offer applied. */
  applied_iqd: number;
  /** The same selection's regular price — the member strikethrough. */
  regular_iqd: number;
  /** applied + the direct-sale premium: what the page multiplies by quantity. */
  unit_subtotal_iqd: number;
  /** Which rung won — the page's PRO/PRIME badge, never inferred in the browser. */
  applied_tier: ResolvedPrice['applied_tier'];
  /**
   * A live offer lowered this level for this viewer (docs/ux/PRODUCT-DISCOUNT.md §8.1): the struck
   * published price and its «−N٪». Present only then — an absent pair reads as null.
   */
  offer_before_iqd?: number | null;
  offer_saving_percent?: number | null;
  /**
   * THE SHOP'S DOLLAR PRICES OF THIS LEVEL (DECISIONS row 248), whole cents: the twins of the figures
   * above, each present only where it has a dollar base; the struck pair in dollars only when both
   * twins exist. A level without them is converted at the display rate.
   */
  regular_usd_cents?: number;
  applied_usd_cents?: number;
  unit_subtotal_usd_cents?: number;
  offer_before_usd_cents?: number;
  offer_saving_percent_usd?: number | null;
}

export interface PriceLevels {
  base: PriceLevel;
  /** By option id. */
  option: Record<string, PriceLevel>;
  /** By colour id. */
  color: Record<string, PriceLevel>;
  /** By `optionId + '|' + colorId` — the page's own selection key. */
  combo: Record<string, PriceLevel>;
  /**
   * FALSE when the combination grid was too large to publish and only the
   * single-level prices are here. The page must not present a combination
   * price as final while this is false — it waits for the quote, exactly as
   * it did before this field existed. Honest by construction: a missing key
   * and a wrong key are not the same thing.
   */
  complete: boolean;
  /** `base` is the cheapest of several options that differ in price: the page says «يبدأ من» (DECISIONS row 275). */
  base_from?: boolean;
}

/**
 * THE PRICE BEFORE A MODEL IS CHOSEN (DECISIONS row 275). A product with an
 * active option cannot be bought without one (`OPTION_REQUIRED`), so its base
 * row is a price nobody is charged: every unchosen figure of the product page
 * (the quote, the ways to buy, `price_levels.base`) is the option of the first
 * group with the lowest effective price, its live offer included, and
 * «يبدأ من» when the options differ. These are the candidates: the active,
 * unmerged values of the first group, in the document order. Empty for a
 * product without options, which keeps its base price.
 */
export function standInOptionIds(doc: Pick<ProductDoc, 'options'>): string[] {
  const live = doc.options.filter((o) => o.active !== false && !o.merged_into);
  if (!live.length) return [];
  const group = live[0]!.group_en ?? '';
  return live.filter((o) => (o.group_en ?? '') === group).map((o) => o.id);
}

/** The cheapest candidate among priced levels, and whether the candidates differ. Null when none is priced. */
export function cheapestStandIn(ids: readonly string[], levelOf: (id: string) => PriceLevel | null | undefined): { optionId: string; level: PriceLevel; from: boolean } | null {
  let low: { optionId: string; level: PriceLevel } | null = null;
  let high = 0;
  for (const id of ids) {
    const level = levelOf(id);
    if (!level) continue;
    if (!low || level.unit_subtotal_iqd < low.level.unit_subtotal_iqd) low = { optionId: id, level };
    high = Math.max(high, level.unit_subtotal_iqd);
  }
  return low ? { ...low, from: high > low.level.unit_subtotal_iqd } : null;
}

/** The unchosen selection's stand-in option (DECISIONS row 275), each candidate priced as the page prices it. */
export function unchosenStandIn(doc: ProductDoc, ctx: PricingCtx, offer: OfferView | null | undefined, now: number) {
  return cheapestStandIn(standInOptionIds(doc), (id) => levelPrice(doc, ctx, offer, id, null, now));
}

/**
 * The ceiling on published selections. A catalogue with 12 options and 12
 * colours reaches 144 combinations, ~9 KB of JSON — still cheap against the
 * round trip it removes. Past this the payload stops paying for itself and
 * the page falls back to the quote for combinations only; base, option and
 * colour prices are always published, because those are what the first tap
 * reaches.
 */
const MAX_LEVELS = 240;

/**
 * Resolve one selection exactly as `publicWithDisplayPrice` and the quote do —
 * same resolver, same context, same offer rule, same eligibility check.
 *
 * `isPrinter` is deliberately not threaded: it feeds `effectiveBaseMonths` for
 * warranty totals only (packages/pricing/src/pricing.ts:721) and cannot move a
 * unit price, and no level here carries a warranty plan.
 */
export function levelPrice(
  doc: ProductDoc,
  ctx: PricingCtx,
  offer: OfferView | null | undefined,
  optionId: string | null,
  colorId: string | null,
  now: number,
  /** FX-7: one SKU of the rung — its whole selection and the line its figure is read on (`skuLevels.ts`). */
  sku?: SkuLevelSelection
): PriceLevel {
  let r = resolveUnitPrice({
    product: doc,
    ...(sku ? skuLevelResolveInput(sku) : { optionId, colorId }),
    tier: ctx.tier,
    tierActive: ctx.tierActive,
    proPolicy: ctx.proPolicy,
    transportDefaults: ctx.transportDefaults,
    memberFallback: benefitFallbackFor(ctx, doc),
  });
  r = withLiveOffer(r, doc, ctx, offer, now);
  const figures = offerFigures(r.offer_before_iqd, r.applied_iqd, r.offer_before_usd_cents, r.applied_usd_cents);
  return {
    applied_iqd: r.applied_iqd,
    regular_iqd: r.regular_iqd,
    unit_subtotal_iqd: r.unit_subtotal_iqd,
    // The F5 label (display only, §9.4); `r.applied_tier` stays the price class.
    applied_tier: offerLabelTier(r),
    ...(figures.offer_before_iqd !== null ? figures : {}),
    // The shop's dollars (DECISIONS row 248), where this level has them.
    ...customerUsdTwins(r),
  };
}

/**
 * Every selection the choosers can reach, priced. Pure and synchronous.
 *
 * A colour that is sold with only some options contributes only those pairs —
 * `option_ids` is the link the relational rows carry, and an empty/absent one
 * means the colour is offered with every option.
 */
export function priceLevels(
  doc: ProductDoc,
  ctx: PricingCtx,
  offer: OfferView | null | undefined,
  now: number,
  /** The relational view, for the SKUs' option order (`lowestSkuLevels`); optional. */
  view?: ProductRelationsView
): PriceLevels {
  /**
   * A V2 PRODUCT (sku_strict) SELLS SKUs ONLY: an option or a colour alone names none, so its own
   * resolution is the rollback ladder beneath the rung (the model's HIGHEST SKU) and no SKU's sale —
   * a dollar sale (`fixed_usd`) is priced per SKU and never reaches it. The owner's eSUN PLA+: every
   * SKU 27,250 on a $15.00 sale = 24,000, yet the page opened on 27,250 until a colour was tapped.
   * So, exactly as on a partly priced product (`partialPriceLevels`, DECISIONS row 240) and on the
   * card, each option's and colour's level is the LOWEST of the SKUs it is part of, sale included;
   * the base (row 275) follows. One without a SKU keeps its own level. Combinations are unchanged,
   * and a partial selection's quote on such a product is refused (VARIANT_UNAVAILABLE), so no quote
   * ever repaints a different figure over these.
   */
  return levelsWith(doc, ctx, offer, now, doc.sku_strict === true ? lowestSkuLevels(doc, view, ctx, offer, now) : null);
}

/** `priceLevels` with each option's and colour's lowest SKU level already in hand (null: none used). */
function levelsWith(
  doc: ProductDoc,
  ctx: PricingCtx,
  offer: OfferView | null | undefined,
  now: number,
  lowest: LowestSkuLevels | null
): PriceLevels {
  const options = doc.options.filter((o) => o.active !== false);
  const colors = doc.colors.filter((c) => c.active !== false);
  const at = (optionId: string | null, colorId: string | null) =>
    levelPrice(doc, ctx, offer, optionId, colorId, now);
  const option: Record<string, PriceLevel> = {};
  for (const o of options) option[o.id] = lowest?.option[o.id]?.level ?? at(o.id, null);
  const color: Record<string, PriceLevel> = {};
  for (const c of colors) color[c.id] = lowest?.color[c.id]?.level ?? at(null, c.id);

  const pairs: Array<[string, string]> = [];
  for (const o of options) {
    for (const c of colors) {
      const links = c.option_ids && c.option_ids.length > 0 ? c.option_ids : c.option_id ? [c.option_id] : [];
      if (links.length > 0 && !links.includes(o.id)) continue;
      pairs.push([o.id, c.id]);
    }
  }
  const complete = 1 + options.length + colors.length + pairs.length <= MAX_LEVELS;
  const combo: Record<string, PriceLevel> = {};
  if (complete) for (const [o, c] of pairs) combo[`${o}|${c}`] = at(o, c);

  // DECISIONS row 275: with options, the base is the cheapest option's level — never the unbuyable base row.
  const stand = cheapestStandIn(standInOptionIds(doc), (id) => option[id]);
  return { base: stand ? stand.level : at(null, null), option, color, combo, complete, ...(stand ? { base_from: stand.from } : {}) };
}

/** `PriceLevels` where a level can be null: a selection the engine has not priced (DECISIONS row 240). */
export interface PartialPriceLevels {
  base: PriceLevel;
  option: Record<string, PriceLevel | null>;
  color: Record<string, PriceLevel | null>;
  combo: Record<string, PriceLevel | null>;
  complete: boolean;
  base_from?: boolean;
}

/**
 * THE LEVELS OF A PRODUCT PRICED FOR SOME SKUs AND NOT OTHERS (DECISIONS row
 * 240). An option's and a colour's figure come from the PRICED SKUs only — the
 * lowest of them (`lowestSkuLevels`), null when none carries it — and an
 * option × colour pair no priced SKU carries is null. Alone, either would
 * resolve to the ladder: another SKU's price, or the archived dinars.
 */
export function partialPriceLevels(
  doc: ProductDoc,
  view: ProductRelationsView | undefined,
  ctx: PricingCtx,
  offer: OfferView | null | undefined,
  now: number
): PartialPriceLevels {
  const lowest = lowestSkuLevels(doc, view, ctx, offer, now);
  const full = levelsWith(doc, ctx, offer, now, doc.sku_strict === true ? lowest : null);
  const priced = skuLevelSelections(doc, view);
  const option: Record<string, PriceLevel | null> = {};
  for (const id of Object.keys(full.option)) option[id] = lowest.option[id]?.level ?? null;
  const color: Record<string, PriceLevel | null> = {};
  for (const id of Object.keys(full.color)) color[id] = lowest.color[id]?.level ?? null;
  const combo: Record<string, PriceLevel | null> = {};
  for (const [key, level] of Object.entries(full.combo)) {
    const [o, c] = key.split('|');
    combo[key] = priced.some((sku) => sku.option_value_ids.includes(o) && sku.color_id === c) ? level : null;
  }
  // DECISIONS row 275: the base is the cheapest PRICED option, as on a fully priced product.
  const stand = cheapestStandIn(standInOptionIds(doc), (id) => option[id]);
  return { base: stand ? stand.level : full.base, option, color, combo, complete: full.complete, ...(stand ? { base_from: stand.from } : full.base_from !== undefined ? { base_from: full.base_from } : {}) };
}

/**
 * «كل خيار آلة مختلفة» — THE PRICE OF EVERY WAY TO BUY A MACHINE, for the
 * comparison and the printer finder, from the SAME resolver the product page
 * paints `price_levels` with (`levelPrice`: per-field inheritance, the
 * model's direct-sale cell, PRO policy, PRIME clamps, a live offer). Neither
 * caller may do this arithmetic itself: a comparison that disagreed with the
 * product page by one dinar would be a page whose whole job is «أي وحدة أشتري»
 * quoting a price the cart does not charge.
 *
 * `rows` must be full `products` rows (SELECT *): the ladder reads the member
 * and cost columns. Nothing from them is returned but prices and the options'
 * public facts.
 */
export interface VariantPricing {
  doc: ProductDoc;
  /** The product priced with no option chosen. */
  base: PriceLevel;
  /**
   * Every ACTIVE option, priced alone, in the admin's order. On a product the
   * engine prices per colour or variant (FX-7, 0183) an option is several SKUs:
   * its level is then the LOWEST of the SKUs it is part of, read through the
   * rung exactly as the cart reads each one, and `from` says they differ — never
   * the model's highest, which is what the ladder beneath the rung holds.
   */
  options: Array<{ option: ProductDoc['options'][number]; level: PriceLevel; available: number | null; from: boolean }>;
}

/**
 * FX-7: an option's single figure on a product priced per SKU — the lowest of
 * its SKUs (unit subtotal, the figure the comparison and the finder show), and
 * whether they differ. `priced` is every SKU of the rung priced once
 * (`levelPrice` with its selection). Null when no SKU carries the option.
 */
export function lowestSkuLevel(
  priced: ReadonlyArray<{ sku: SkuLevelSelection; level: PriceLevel }>,
  optionId: string
): { level: PriceLevel; from: boolean } | null {
  return lowestSkuLevelWhere(priced, (sku) => sku.option_value_ids.includes(optionId));
}

/** The same rule for any slice of the rung — an option's SKUs, or a colour's. */
function lowestSkuLevelWhere(
  priced: ReadonlyArray<{ sku: SkuLevelSelection; level: PriceLevel }>,
  belongs: (sku: SkuLevelSelection) => boolean
): { level: PriceLevel; from: boolean } | null {
  let low: PriceLevel | null = null;
  let high = 0;
  for (const { sku, level } of priced) {
    if (!belongs(sku)) continue;
    if (!low || level.unit_subtotal_iqd < low.unit_subtotal_iqd) low = level;
    high = Math.max(high, level.unit_subtotal_iqd);
  }
  return low ? { level: low, from: high > low.unit_subtotal_iqd } : null;
}

/**
 * EVERY OPTION'S AND EVERY COLOUR'S «FROM» FIGURE ON A PRODUCT PRICED PER SKU
 * (Pricing V2 step V2-0, C3; the "from lowest" rule of DECISIONS row 202).
 *
 * An option alone resolves to the ladder beneath the rung, which holds its
 * model's HIGHEST SKU; a colour alone resolves to the product's base, which the
 * engine writes as the lowest price across every channel — another colour's sea
 * pre-order. Neither is a price of that option or colour. So each is priced the
 * way the card and the comparison already price a model: every SKU it is part
 * of, read through the rung exactly as the cart reads that line (offer
 * included), the LOWEST shown, and `from` when they differ. Empty maps on a
 * product priced per model or a database without 0183 — callers then keep the
 * single-level figure, which is exact there.
 */
export interface LowestSkuLevels {
  option: Record<string, { level: PriceLevel; from: boolean }>;
  color: Record<string, { level: PriceLevel; from: boolean }>;
}

export function lowestSkuLevels(
  doc: ProductDoc,
  view: ProductRelationsView | undefined,
  ctx: PricingCtx,
  offer: OfferView | null | undefined,
  now: number
): LowestSkuLevels {
  const out: LowestSkuLevels = { option: {}, color: {} };
  const priced = skuLevelSelections(doc, view).map((sku) => ({ sku, level: levelPrice(doc, ctx, offer, sku.option_id, sku.color_id, now, sku) }));
  if (!priced.length) return out;
  for (const o of doc.options) {
    if (o.active === false) continue;
    const low = lowestSkuLevelWhere(priced, (sku) => sku.option_value_ids.includes(o.id));
    if (low) out.option[o.id] = low;
  }
  for (const c of doc.colors) {
    if (c.active === false) continue;
    const low = lowestSkuLevelWhere(priced, (sku) => sku.color_id === c.id);
    if (low) out.color[c.id] = low;
  }
  return out;
}

export async function resolveVariantPricing(
  db: D1Database,
  rows: Record<string, unknown>[],
  ctx: PricingCtx
): Promise<Map<string, VariantPricing>> {
  const out = new Map<string, VariantPricing>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => String(r.id));
  const [views, offers] = await Promise.all([
    loadRelationsViews(db, rows.map((r) => ({ id: String(r.id), inventory_mode: r.inventory_mode }))),
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(db, ids.map((id) => subjectOf(id))), EMPTY_OFFERS()),
  ]);
  const now = Date.now();
  for (const r of rows) {
    const id = String(r.id);
    const view = views.get(id);
    const doc = view ? applyRelations(parseProductRow(r), view) : parseProductRow(r);
    const offer = offers.get(offerKey(subjectOf(id)));
    const snap = view
      ? snapshotFrom(view, { stock: doc.stock, reserved: Number(r.stock_reserved ?? 0), low_stock_threshold: null })
      : null;
    // FX-7: the SKUs the rung names, each priced once (none on a product priced per model, or without 0183).
    const priced = skuLevelSelections(doc, view).map((sku) => ({ sku, level: levelPrice(doc, ctx, offer, sku.option_id, sku.color_id, now, sku) }));
    // Per SKU (DECISIONS row 240): an option no priced SKU carries is not offered at a price (alone it would
    // read the ladder — another SKU's price, or the archive).
    const partial = doc.sku_strict === true && priced.length > 0 && unpricedSkuKeys(doc, view).length > 0;
    const options = doc.options
      .filter((o) => o.active !== false)
      .filter((o) => !partial || priced.some((p) => p.sku.option_value_ids.includes(o.id)))
      .map((option) => {
        const stock = snap ? resolveStock(snap, { option_value_ids: [option.id], color_id: null }) : null;
        const sku = priced.length ? lowestSkuLevel(priced, option.id) : null;
        return {
          option,
          level: sku ? sku.level : levelPrice(doc, ctx, offer, option.id, null, now),
          available: stock && stock.tracked && stock.available !== null ? Math.max(0, stock.available) : null,
          from: sku?.from ?? false,
        };
      });
    out.set(id, { doc, base: levelPrice(doc, ctx, offer, null, null, now), options });
  }
  return out;
}

/**
 * WHAT THE SHELF SELLS NOW, AND AT WHICH DIRECT-SALE PRICE — for the price feed
 * (worker/lib/priceFeed.ts), which may quote nothing else (the owner's rule for
 * Meta Business Agent: a price only for a direct sale in stock, never a
 * pre-order or an estimated price).
 *
 * The card cannot say it: `display_price_iqd` is the cheapest way to buy, and on
 * a product sold both ways that is a pre-order route's price («يبدأ من 825,000»
 * — the P1S by land, tests/productDiscountSurfaces.test.ts). So every SKU the
 * rung prices on its DIRECT line (`skuLevelSelections`; the product itself when
 * it has no option and no colour) is asked the product page's own question —
 * could the page open on exactly this selection as a direct sale from the shelf
 * (`firstUsableDirectSelection`: the availability engine cart and checkout
 * enforce) — and each one that can is priced as the card prices its SKU levels
 * (`levelPrice`: the same resolver, the viewer's tier, a live offer), with its
 * «سعر تقديري» label (`selectionEstimated`).
 *
 * Batched like the listing: one wave of relations, offers and pools. `rows` are
 * full `products` rows read VISIBLE with `sellable_now`; one that is not
 * sellable, a composition or an active mystery-pool member (its shelf is
 * withheld, §8.2 row 18) gets no entry.
 */
export async function shelfInputs(db: D1Database, listed: Record<string, unknown>[]) {
  const ids = listed.map((r) => String(r.id));
  const [views, offers, pooled] = await Promise.all([
    loadRelationsViews(db, listed.map((r) => ({ id: String(r.id), inventory_mode: r.inventory_mode }))),
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(db, ids.map((id) => subjectOf(id))), EMPTY_OFFERS()),
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(db, ids), new Set<string>()),
  ]);
  const now = Date.now();
  const usedUp = await usedUpOfferLimits(db, ids, offers);
  return { views, offers, pooled, usedUp, now };
}

/** A guest must also be allowed to buy under the current window. */
export function guestWindowAllows(offer: OfferView | undefined, ctx: PricingCtx, now: number) {
  return !membersOnlyForReader(offer, ctx, now);
}

export async function shelfDirectPrices(
  db: D1Database,
  rows: Record<string, unknown>[],
  ctx: PricingCtx,
  inputs?: Awaited<ReturnType<typeof shelfInputs>>
): Promise<Map<string, ShelfPrice[]>> {
  const out = new Map<string, ShelfPrice[]>();
  const listed = rows.filter((r) => sellableNowOf(r) && String(r.composition ?? '') === '');
  if (listed.length === 0) return out;
  const { views, offers, pooled, usedUp, now } = inputs ?? await shelfInputs(db, listed);
  for (const row of listed) {
    const id = String(row.id);
    const view = views.get(id);
    if (!view || pooled.has(id)) continue;
    const doc = applyRelations(parseProductRow(row), view);
    const offer = offers.get(offerKey(subjectOf(id)));
    // AN OFFER THAT REFUSES THE PURCHASE ITSELF sells nothing to the feed's reader, whatever the shelf holds:
    // a live members-only window, for a guest (add to cart and the checkout answer MEMBERSHIP_REQUIRED —
    // worker/lib/cartAdd.ts, worker/routes/orders.ts), or a saved window whose global quantity is used up
    // (`usedUpOfferLimits`: the checkout refuses GLOBAL_LIMIT_REACHED in every state of that window).
    if (membersOnlyForReader(offer, ctx, now) || usedUp.has(id)) {
      out.set(id, []);
      continue;
    }
    const inventory = snapshotFrom(view, {
      stock: doc.stock,
      reserved: Number(row.stock_reserved ?? 0),
      low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
    });
    const activeGroupIds = view.has_relations
      ? new Set(view.groups.filter((group) => group.active !== 0 && group.active !== false).map((group) => group.id))
      : undefined;
    const direct = skuLevelSelections(doc, view).filter((sku) => sku.transport_method === null);
    const plain = !doc.options.some((o) => o.active !== false) && !doc.colors.some((c) => c.active !== false);
    const candidates: Array<SkuLevelSelection | null> = direct.length ? direct : plain ? [null] : [];
    const prices: ShelfPrice[] = [];
    for (const sku of candidates) {
      const key = sku ? sku.combo_key : selectionKey([], null);
      const opening = firstUsableDirectSelection(doc, {
        inventory,
        links: view.links,
        activeGroupIds,
        transportDefaults: ctx.transportDefaults,
        accept: (optionValueIds, colorId) => selectionKey(optionValueIds, colorId) === key,
      });
      if (!opening) continue;
      const level = levelPrice(doc, ctx, offer, sku?.option_id ?? null, sku?.color_id ?? null, now, sku ?? undefined);
      // A live offer's struck price is exactly what the product page strikes: `offer_before_iqd` as it is
      // (src/pages/Product.tsx, `OfferSaving`). It is paired with `applied_iqd`, so it is printed only where
      // the figure IS the applied price — a line with a fee on top (none can be sold today: Pricing V2
      // retired the direct premium) gets no struck price rather than one the page never shows.
      const before =
        typeof level.offer_before_iqd === 'number' && level.unit_subtotal_iqd === level.applied_iqd && level.offer_before_iqd > level.unit_subtotal_iqd
          ? level.offer_before_iqd
          : null;
      const estimate = selectionEstimated(doc, opening.option_value_ids, opening.color_id);
      const promotion = !estimate && id === SNAPMAKER_U1
        ? await ctx.promotion?.(row, opening.option_value_ids, opening.color_id, level) : undefined;
      prices.push({
        price_iqd: promotion?.after_iqd ?? level.unit_subtotal_iqd,
        estimate,
        ...(promotion
          ? { before_iqd: promotion.before_iqd, sale: { occasion: null, ends_at: null, promotion } }
          : before !== null ? { before_iqd: before, ...saleOf(offer) } : {}),
      });
    }
    out.set(id, prices);
  }
  return out;
}

/** Only one allowlisted model. Check its real shelf inventory and SKU price before
 * decorating a card. A card may otherwise describe a preorder or an estimate. */
async function cardPromotion(
  db: D1Database,
  rows: Record<string, unknown>[],
  ctx: PricingCtx,
  inputs: Pick<Awaited<ReturnType<typeof shelfInputs>>, 'views' | 'offers' | 'pooled'>
) {
  // Reuse the card batch. No inventory re-read, and no coupon lookup for a
  // catalogue without the targeted option, even when it carries an older U1.
  if (!inputs.views.get(SNAPMAKER_U1)?.values.some(v => v.id === 'u1') || inputs.pooled.has(SNAPMAKER_U1)) return;
  const row = rows.find(r => r.id === SNAPMAKER_U1);
  if (!row || (row.sellable_now !== undefined && !sellableNowOf(row))) return;
  const usedUp = await usedUpOfferLimits(db, [SNAPMAKER_U1], inputs.offers);
  // Commercial shelves already use the sellable predicate and omit its column.
  const shelf = await shelfDirectPrices(db, [{ sellable_now: 1, ...row }], ctx, { ...inputs, usedUp, now: Date.now() });
  return shelf.get(SNAPMAKER_U1)?.find(s => s.sale?.promotion)?.sale?.promotion;
}

function showPromotion(card: Record<string, unknown> | undefined, promo?: AutomaticCoupon) {
  if (card && promo && card.id === SNAPMAKER_U1 && card.price_status === 'priced' && !card.price_estimate &&
      !card.display_from && card.display_price_iqd === promo.before_iqd) card.automatic_coupon = promo;
}

/**
 * THE WINDOW BEHIND A STRUCK PRICE, for the feed's «المناسبة» and «ينتهي العرض» (DECISIONS row 296): the
 * occasion it is named by (`occasionOf`, the same allow-list the product page's offer block reads — the key,
 * and the owner's name for 'custom') and its end. Asked only where the window lowered the price, so it is
 * the live window this reader may take; on a database before 0224 the window has no occasion.
 */
function saleOf(offer: OfferView | undefined): { sale?: ShelfSale } {
  const w = offer?.window;
  return w ? { sale: { occasion: occasionOf(w), ends_at: w.ends_at ?? null } } : {};
}

/**
 * A live, active, members-only window this reader may not take — exactly when add to cart and the checkout
 * answer MEMBERSHIP_REQUIRED (`offerEligible` says so only for such a window).
 */
function membersOnlyForReader(offer: OfferView | undefined, ctx: PricingCtx, now: number): boolean {
  return !!offer?.window && offerEligible(ctx.tierStatus, offer, now).reason === 'MEMBERSHIP_REQUIRED';
}

/**
 * The products whose saved offer window carries a global quantity limit that is used up. The checkout
 * refuses them GLOBAL_LIMIT_REACHED whatever the window's state — during the sale, before it opens and
 * after it ends — because it writes a redemption for any order of a product with a saved window
 * (worker/routes/orders.ts) and the 0065 trigger counts every ACTIVE redemption of the product against
 * `max_global`. One grouped read, the cap taken from the window already loaded; a failing read hides
 * nothing, so the feed stays up.
 */
async function usedUpOfferLimits(db: D1Database, ids: readonly string[], offers: ReadonlyMap<string, OfferView>): Promise<Set<string>> {
  const capOf = (id: string) => {
    const offer = offers.get(offerKey(subjectOf(id)));
    const cap = offer?.window ? offer.limits?.max_global : null;
    return typeof cap === 'number' ? cap : null;
  };
  const capped = ids.filter((id) => capOf(id) !== null);
  const out = new Set<string>();
  for (let i = 0; i < capped.length; i += 90) {
    const part = capped.slice(i, i + 90);
    try {
      const rows = await db
        .prepare(
          `SELECT subject_id, COALESCE(SUM(qty), 0) AS n FROM offer_redemptions
            WHERE subject_type = 'product' AND state = 'active' AND subject_id IN (${part.map(() => '?').join(',')})
            GROUP BY subject_id`
        )
        .bind(...part)
        .all<{ subject_id: string; n: number }>();
      const used = new Map((rows.results ?? []).map((r) => [String(r.subject_id), Number(r.n) || 0]));
      for (const id of part) if ((used.get(id) ?? 0) + 1 > (capOf(id) as number)) out.add(id);
    } catch {
      // The same counts the checkout reads; on a failed read the products keep their prices.
    }
  }
  return out;
}

/**
 * THE CATALOG-ONLY CARD (DECISIONS rows 239 (3) and 240): what a customer
 * receives for a product they may SEE but not BUY — no V2 price yet, or a
 * commercial completeness gap.
 *
 * AN ALLOW-LIST, NEVER A STRIP. Migration 0190 left every old product's dinar
 * ladder in its row and its relation rows (`price_iqd`, the member rungs, the
 * option and colour columns, the routes), so this card is built from the keys
 * below and nothing else, and the resolver never runs over those columns: no
 * `display_*`, no member price, no stock or sale type («نفد المخزون» is never
 * said of stock nobody configured), no offer, no route fee, no condition, no
 * payment or delivery option. `price_iqd` and `display_price_iqd` are NULL —
 * never 0 — and `price_status: 'unpriced'` says why.
 */
const CATALOG_ONLY_KEYS = [
  'id', 'slug', 'status', 'name', 'name_ar', 'name_en', 'name_ckb', 'name_ku',
  'description', 'description_ar', 'description_en', 'description_ckb', 'description_ku',
  'composition', 'brand', 'brand_id', 'category_id', 'sub_category_id', 'subcategory_id', 'categories',
  'template_family', 'sku', 'spec_fields', 'spec_groups', 'specifications', 'dimensions',
  'media', 'images', 'light_image', 'labels', 'hashtags', 'features',
  'description_images', 'description_videos', 'content_blocks', 'usage_guide',
  'how_to_use', 'how_to_use_ar', 'how_to_use_ckb', 'gini_url', 'is_featured', 'display_order', 'created_at',
] as const;
/**
 * What a chooser draws for an option or a colour of a catalog-only product: names, pictures and the ids
 * that bind them (the value id, the colour's option links; `media[]` keeps each picture's
 * `option_value_id` / `color_id` / `variant_id`). No price, no stock, no route. Every other key the priced
 * card shows is kept too, so a structural key added later is never silently dropped here
 * (tests/catalogOnlyProjectionKeys.test.ts; the Bambu import spec §K.1 D-2).
 */
const CATALOG_ONLY_OPTION_KEYS = [
  'id', 'name_ar', 'name_en', 'name_ckb', 'image', 'order', 'active', 'variant_key', 'variant_label', 'merged_into', 'group_en', ...DIMENSION_FIELDS,
] as const;
const CATALOG_ONLY_COLOR_KEYS = [
  'id', 'name_ar', 'name_en', 'name_ckb', 'hex', 'gradient', 'image', 'option_id', 'option_ids', 'order', 'active', ...DIMENSION_FIELDS,
] as const;

const pickKeys = (x: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (x[k] !== undefined) out[k] = x[k];
  return out;
};

export function catalogOnlyCard(doc: ProductDoc, coarse = false): Record<string, unknown> {
  const shaped = publicShape(doc, coarse);
  const out = pickKeys(shaped, CATALOG_ONLY_KEYS);
  out.options = (Array.isArray(shaped.options) ? (shaped.options as Record<string, unknown>[]) : []).map((o) => pickKeys(o, CATALOG_ONLY_OPTION_KEYS));
  out.colors = (Array.isArray(shaped.colors) ? (shaped.colors as Record<string, unknown>[]) : []).map((c) => pickKeys(c, CATALOG_ONLY_COLOR_KEYS));
  out.price_status = 'unpriced';
  out.price_iqd = null;
  out.display_price_iqd = null;
  return out;
}

/**
 * Public shape + the viewer-tier resolved display price.
 *
 * THE CARD PRICE IS THE CHEAPEST WAY TO BUY THE PRODUCT, not the base row's
 * price (the owner's rule: «يعرض السعر الأساسي للمنتج — الذي يكون غالبًا أقل
 * سعر للخيار أو اللون»). Every active option and colour is resolved through
 * the SAME resolver that prices checkout — per-field inheritance, PRO
 * policy, PRIME clamps — and the minimum applied price wins; its own
 * regular price rides along so a member's strikethrough compares the same
 * variant, never two different ones. display_prime/pro_iqd are the cheapest
 * member prices across levels, for the card's faint tier teasers; null =
 * that tier has no explicit price anywhere on the product.
 */
/** The card's dollar twins (DECISIONS row 248): what a composition's own display block replaces. */
const CARD_USD_KEYS = [
  'display_price_usd_cents',
  'display_regular_usd_cents',
  'display_offer_before_usd_cents',
  'display_offer_saving_percent_usd',
] as const;

export function publicWithDisplayPrice(
  row: Record<string, unknown>,
  ctx: PricingCtx,
  /**
   * THE ROW'S COMMERCIAL STATE (DECISIONS row 240), decided by the SELLABLE
   * predicate (worker/lib/listing.ts) — never by the row's money columns.
   * Required, so the compiler names every caller. Not sellable: the
   * catalog-only card below, with no resolver run at all.
   */
  state: { sellable: boolean },
  view?: ProductRelationsView,
  /**
   * A COMPOSITION ROW'S OWN DISPLAY BLOCK (§4.3, §4.4), and the two reasons it
   * cannot be computed below.
   *
   * A derived-mode bundle's charged price comes from the LIVE component total,
   * while `products.price_iqd` is a cached copy the admin save wrote; resolving
   * the row would quote a number the cart does not charge, with only a
   * client-side "the price moved" note as protection. And the shared resolver
   * has three rungs and no PLUS, so a PLUS member would be shown the regular
   * price on the grid, the home shelf and search, then charged the PLUS price
   * at the door — the page/cart/door identity §15.4 case 9 asserts.
   *
   * `worker/lib/bundleRead.ts` computes both from the same pass that produced
   * `component_total_iqd`, and hands them here. No product row ever supplies
   * this argument, and none ever emits `display_applied_tier: 'plus'`.
   */
  composition?: {
    display_price_iqd: number;
    display_regular_iqd: number;
    display_prime_iqd: number | null;
    display_pro_iqd: number | null;
    display_applied_tier: 'regular' | 'plus' | 'prime' | 'pro';
    display_from: boolean;
    /** Its own V2 row's dollars, only where its figure is that row's (`compositionUsdTwins`, DECISIONS row 251). */
    display_price_usd_cents?: number;
    display_regular_usd_cents?: number;
  },
  /**
   * A SCHEDULED SPECIAL OFFER ON AN ORDINARY PRODUCT (§9, §10, §12).
   *
   * The same `offer_windows` row a bundle uses, on the same subject key — the
   * dividend of putting bundles in `products`. While the window is LIVE its
   * price replaces the ladder here and at the door, both through
   * `resolveOfferPrice`; while it is `upcoming` or `ended` it changes no price
   * and contributes only its schedule, so a countdown can be attached to a
   * product without touching what it costs today.
   *
   * A composition row never takes this argument: its price already came from
   * the one resolution pass, which consulted the same window.
   */
  offer?: OfferView | null,
  /** §8.2 row 18: this product is in an ACTIVE mystery pool, so the exact
   *  counters are suppressed here as well as inside `publicRelations`. The
   *  base `stock` field is the one a card reads, and it moves by exactly the
   *  size of a mystery purchase. */
  coarseStock = false,
  /**
   * THE PRODUCT PAGE'S OCCASION RULE (DECISIONS row 294). A card names a sale's occasion only when the
   * sale lowered the card's own «from» (`price_source: 'offer'`); the product page paints per selection
   * (`offerBefore`), so its payload names the occasion when the sale lowers ANY level for this viewer —
   * a Combo-only sale above the card's «from» is labelled on the page, on the Combo, and never on the card.
   */
  opts: { occasionOnAnyLevel?: boolean } = {}
): Record<string, unknown> {
  const doc = view ? applyRelations(parseProductRow(row), view) : parseProductRow(row);
  if (!state.sellable) return catalogOnlyCard(doc, coarseStock);
  // The coarse rule is applied by the ONE projector, so `options[].stock` and
  // `colors[].stock` are blanked with the base counter rather than beside it.
  const out = publicShape(doc, coarseStock);
  // §7: the stock a buyer sees is what they can still buy — the base units
  // minus the holds open checkouts have taken. Raw stock (and the holds
  // themselves) stay admin-side numbers.
  const heldBase = Number(row.stock_reserved ?? 0);
  if (!coarseStock && doc.stock !== null && heldBase > 0) out.stock = Math.max(0, doc.stock - heldBase);
  const directStock = directStockAvailable(
    doc,
    view ?? EMPTY_RELATIONS,
    { stock: doc.stock, reserved: heldBase },
    coarseStock
  );
  if (directStock !== null) out.direct_stock_available = directStock;
  // DECISIONS row 378 (migration 0247): a product following a supplier that states in / out only — the
  // count is the sync's stand-in, so the card says «متوفر الآن» without it. Absent column = 0.
  if (directStock !== null && Number(row.stock_count_hidden ?? 0) === 1) out.stock_count_hidden = true;
  const levels: Array<{ optionId?: string; colorId?: string; sku?: SkuLevelSelection; twin?: true }> = [{}];
  const skuLevels = skuLevelSelections(doc, view);
  /**
   * PER SKU (DECISIONS row 240): on a V2 product whose engine priced some SKUs
   * and not others, an option or a colour that no PRICED SKU carries is not a
   * level — alone it would resolve to the ladder, which is another SKU's price
   * (or the archive). Fully priced and per-model products keep today's
   * arithmetic exactly.
   */
  const partial = doc.sku_strict === true && unpricedSkuKeys(doc, view).length > 0;
  const pricedOptionIds = new Set(skuLevels.flatMap((sku) => sku.option_value_ids));
  const pricedColorIds = new Set(skuLevels.map((sku) => sku.color_id).filter((id): id is string => !!id));
  for (const o of doc.options) if (o.active !== false && (!partial || pricedOptionIds.has(o.id))) levels.push({ optionId: o.id });
  for (const col of doc.colors) if (col.active !== false && (!partial || pricedColorIds.has(col.id))) levels.push({ colorId: col.id });
  // FX-7 (0183): every SKU the rung names, read with its whole selection as the cart reads it, so a
  // product priced per colour or variant is shown «from» its lowest SKU — an option or a colour alone
  // reads the ladder beneath the rung, which holds each model's HIGHEST SKU.
  for (const sku of skuLevels) levels.push({ sku });
  /**
   * A SCHEDULED SPECIAL OFFER IS APPLIED PER LEVEL (docs/ux/PRODUCT-DISCOUNT.md §8.2, F2), exactly as
   * the cart applies it to the line it prices: a percent is monotone and gives today's numbers, but a
   * dollar sale price is per model — applying it to the cheapest level alone would show one model's
   * sale on another's price.
   *
   * ELIGIBILITY GATES THE PRICE, not only the purchase. Showing an ineligible viewer the members-only
   * offer price and then refusing them at the door is exactly the page/cart/door disagreement §15.4
   * case 9 exists to prevent — so an ungated window prices for everyone, guests included, and a gated
   * one prices only for whoever may actually buy it.
   */
  const offerNow = Date.now();
  const offerOn = !!offer && (doc.composition ?? '') === '';
  const offerCheck = offerOn ? offerEligible(ctx.tierStatus, offer!, offerNow) : null;
  const priceWithOffer = offerOn && offerCheck!.ok;
  // A dollar sale reads each direct SKU on its cheapest pre-order route too (`skuPreorderTwins`): the
  // basis «يبدأ من» has from the option and base levels, which a dollar sale leaves out (below).
  const usdWindow = priceWithOffer && offer!.window?.offer_price_mode === 'fixed_usd';
  if (usdWindow) for (const sku of skuPreorderTwins(doc, skuLevels)) levels.push({ sku, twin: true });
  const results: Array<{ r: ResolvedPrice; base: ResolvedPrice; sku: boolean; twin: boolean; source: 'ladder' | 'offer'; plus: number | null }> = [];
  for (const sel of levels) {
    // Selection-validity errors (a colour linked to an unchosen option, a
    // pre-order product with no transport picked) do not disturb the price
    // arithmetic — only the numbers are read here, never the errors.
    const base = resolveUnitPrice({
      product: doc,
      ...(sel.sku ? skuLevelResolveInput(sel.sku) : { optionId: sel.optionId ?? null, colorId: sel.colorId ?? null }),
      tier: ctx.tier,
      tierActive: ctx.tierActive,
      proPolicy: ctx.proPolicy,
      transportDefaults: ctx.transportDefaults,
      memberFallback: benefitFallbackFor(ctx, doc),
    });
    const applied = priceWithOffer
      ? applyOfferToResolved(base, offer!, ctx.tier, ctx.tierActive, offerNow, doc)
      : { resolved: base, source: 'ladder' as const, plus_iqd: null };
    results.push({ r: applied.resolved, base, sku: !!sel.sku, twin: !!sel.twin, source: applied.source, plus: applied.plus_iqd });
  }
  /**
   * When a dollar sale priced at least one SKU level, the non-SKU levels (base, option-only,
   * colour-only) leave «يبدأ من» and its range: they read the rollback ladder and name no purchasable
   * SKU, so the dollar price never reaches them, and counting them would claim a spread that does not
   * exist (§8.2). The SKU levels are then read on their direct line AND their cheapest pre-order route
   * (the twins), so «يبدأ من» keeps the pre-order basis it has without the sale. Otherwise the twins
   * are left out and the card is exactly today's.
   */
  const usdPriced = usdWindow && results.some((x) => x.sku && x.source === 'offer');
  const counted = usdPriced ? results.filter((x) => x.sku) : results.filter((x) => !x.twin);
  let bestLevel: (typeof results)[number] | null = null;
  let maxApplied = 0;
  let primeMin: number | null = null;
  let proMin: number | null = null;
  // THE STRIKE'S BASIS: the card's «from» regular price before the sale and after it, over the SAME
  // levels (review of §8.2, O4) — never one level's own before price beside another level's figure.
  let preRegular: number | null = null;
  let postRegular: number | null = null;
  /**
   * THE DOLLAR TWINS OF THE CARD'S FIGURES (DECISIONS row 248), carried with the figures they belong
   * to. Two levels that reach the same dinar figure with different dollars (SKUs a few cents apart under
   * one 250-IQD step) give the LOWEST — a real SKU's dollar price at the dinar figure shown, as the
   * «from» is. One with dollars and one without is ambiguous: no twin, and the card converts it —
   * never a figure no level has.
   */
  const AMBIGUOUS = -1;
  const twinOf = (held: number | undefined | null, next: number | undefined): number | null => {
    if (held === undefined) return next ?? null;
    if (held === AMBIGUOUS) return AMBIGUOUS;
    if (held === null || next === undefined) return held === null && next === undefined ? null : AMBIGUOUS;
    return Math.min(held, next);
  };
  let bestApplied: number | null | undefined;
  let bestRegular: number | null | undefined;
  let preRegularUsd: number | null | undefined;
  for (const x of counted) {
    const r = x.r;
    if (!bestLevel || r.applied_iqd < bestLevel.r.applied_iqd) {
      bestLevel = x;
      bestApplied = undefined;
      bestRegular = undefined;
    }
    if (r.applied_iqd === bestLevel.r.applied_iqd) {
      bestApplied = twinOf(bestApplied, r.applied_usd_cents);
      if (r.regular_iqd === bestLevel.r.regular_iqd) bestRegular = twinOf(bestRegular, r.regular_usd_cents);
    }
    if (r.applied_iqd > maxApplied) maxApplied = r.applied_iqd;
    if (r.prime_iqd !== null) primeMin = primeMin === null ? r.prime_iqd : Math.min(primeMin, r.prime_iqd);
    if (r.pro_iqd !== null) proMin = proMin === null ? r.pro_iqd : Math.min(proMin, r.pro_iqd);
    if (preRegular === null || x.base.regular_iqd < preRegular) preRegularUsd = undefined;
    if (preRegular === null || x.base.regular_iqd <= preRegular) preRegularUsd = twinOf(preRegularUsd, x.base.regular_usd_cents);
    preRegular = preRegular === null ? x.base.regular_iqd : Math.min(preRegular, x.base.regular_iqd);
    postRegular = postRegular === null ? r.regular_iqd : Math.min(postRegular, r.regular_iqd);
  }
  const usdTwin = (v: number | null | undefined): number | null => (typeof v === 'number' && v !== AMBIGUOUS && isUsdCents(v) ? v : null);
  const resolved = bestLevel!.r;
  /**
   * THE SALE LOWERED THE CARD'S OWN «FROM» (O4): a level the window priced, and the card's regular
   * «from» after the sale strictly below the one before it. Then — and only then — the card strikes
   * the pre-sale «from» and badges the two numbers it prints. A sale on a model dearer than the card's
   * «from» (a Combo-only sale that stays above the P1S's pre-order price) strikes nothing and
   * counts down nothing here; the product page shows it on the Combo.
   */
  const offerLowered =
    priceWithOffer &&
    counted.some((x) => x.source === 'offer') &&
    preRegular !== null &&
    postRegular !== null &&
    postRegular < preRegular &&
    resolved.applied_iqd < preRegular;
  /** A LIVE OFFER PRICED THE CARD'S OWN FIGURE — read by the membership teaser below. */
  const offerPriced = bestLevel!.source === 'offer';
  /**
   * THE SALE'S OCCASION («بلاك فرايدي», «رمضان», the owner's own name — DECISIONS row 294, migration 0224):
   * named in the offer block only while the window is live, active, unsuspended, priced and eligible for
   * THIS viewer and actually lowers the price — the card's own «from» (`offerLowered`, the card shows it
   * with `price_source: 'offer'`), or any level on the product page (`occasionOnAnyLevel`). Never before
   * the sale starts, after it ends, on a members-only sale to whoever it does not cover (`priceWithOffer`
   * is the eligibility verdict), or on a composition (`offerOn`). An explicit allow-list (`occasionOf`):
   * the key, and the owner's name for `custom` — no preset's words travel.
   */
  const occasionShown =
    offerLowered || (opts.occasionOnAnyLevel === true && priceWithOffer && results.some((x) => x.source === 'offer'));
  if (offerOn) {
    const w = offer!.window;
    if (w) {
      const occasion = occasionShown ? occasionOf(w) : null;
      out.offer = {
        offer_id: w.id,
        required_tiers: w.required_tiers,
        starts_at: w.starts_at,
        ends_at: w.ends_at,
        schedule_state: scheduleState(w.starts_at, w.ends_at, offerNow),
        price_source: offerLowered ? 'offer' : 'ladder',
        /** The window carries a price (§8.2): a priced window that lowers nothing here shows no clock. */
        priced: w.offer_price_mode !== '',
        /** The card badges the gate; the door re-checks it independently. */
        locked: !offerCheck!.ok && offerCheck!.reason === 'MEMBERSHIP_REQUIRED',
        ...(occasion ?? {}),
      };
      if (offerLowered && offerPriced && bestLevel!.plus !== null) out.display_plus_iqd = bestLevel!.plus;
    }
  }
  /**
   * THE FAINT «PRIME … / PRO … للمشتركين» LINE, WHEN THE SAVING IS A RULE
   * RATHER THAN A TYPED NUMBER.
   *
   * THE OTHER HALF OF THE EMPTY-SHELF DEFECT, and the half that would have made
   * fixing the query pointless. `display_prime_iqd` / `display_pro_iqd` are
   * read straight out of the loop above, and that loop resolves with
   * `benefitFallbackFor(ctx, doc)` — the fallback for THE VIEWER, which is
   * `{ pro: null, prime: null }` for anyone signed out. So on a shop whose
   * memberships live entirely in `membership_benefit_rules`, both came back
   * null for every visitor and `CardPrice` drew no teaser at all. Repairing the
   * shelf alone would have filled it with cards that look exactly like every
   * un-discounted card — the same complaint, one screen later.
   *
   * WHAT A SIGNED-OUT VISITOR SEES, and why it is not a member price. These two
   * fields are TIER-LABELLED advertisements — `CardPrice` prints them as
   * «PRIME 660,000 (للمشتركين)», under the regular price the guest actually
   * pays. `display_price_iqd` and `display_applied_tier` are NOT touched here:
   * the guest's own price stays the regular price and their own tier stays
   * 'regular'. Nothing below prices this viewer as a member — it prices the
   * MEMBERSHIP, exactly as `membershipPreview` already does for the same
   * product on `/api/products/:slug`, with the same rules and the same frozen
   * clock. Those two answers disagreed before this: the product page told a
   * guest PRO saves 67,500 while the card beside it said nothing.
   *
   * ONE TIER AT A TIME, IN ITS OWN RESOLUTION. `fallbackFor` fills only the
   * tier it is asked about, and the result is read back from that tier's rung
   * alone, because `clampMemberLadder` fills an empty PRO rung DOWN from PRIME.
   * Folding both fallbacks into the loop above would be the inversion
   * `fallbackFor`'s own comment warns about — a PRO member handed a PREMIUM
   * discount larger than their own — and it would be doing it on the price the
   * viewer is charged.
   *
   * IT NEVER RUNS FOR A PRODUCT NO RULE REACHES. `fallbackFor` is pure
   * in-memory work over rules `pricingCtx` already loaded, and it returns
   * nothing unless a rule genuinely selects for this product, so the extra
   * price resolutions happen only on the handful of cards that have something
   * to say. No query, on any card.
   *
   * A LIVE OFFER SUPPRESSES IT. When `applyOfferToResolved` priced this line the
   * offer replaced the whole ladder, and what a membership would then be worth
   * on top of it is not a question this function can answer. It prints nothing
   * rather than a number the door might not honour.
   */
  if (!offerPriced && (primeMin === null || proMin === null)) {
    const benefitTarget = {
      product_id: doc.id,
      category_id: doc.category_id,
      sub_category_id: doc.sub_category_id,
      ancestry: ancestryFor(ctx.catalogAncestry, doc.category_id, doc.sub_category_id),
    };
    for (const tier of ['prime', 'pro'] as const) {
      // A price the owner TYPED on this product already won in the loop above
      // and outranks any rule (`memberPrice`), so that tier is left alone.
      if (tier === 'prime' ? primeMin !== null : proMin !== null) continue;
      const memberFallback = fallbackFor(ctx.benefitRules, previewStatus(tier), benefitTarget, ctx.benefitNowIso);
      if (memberFallback.prime === null && memberFallback.pro === null) continue;
      let cheapest: number | null = null;
      for (const sel of levels) {
        const r = resolveUnitPrice({
          product: doc,
          ...(sel.sku ? skuLevelResolveInput(sel.sku) : { optionId: sel.optionId ?? null, colorId: sel.colorId ?? null }),
          tier,
          tierActive: true,
          proPolicy: ctx.proPolicy,
          transportDefaults: ctx.transportDefaults,
          memberFallback,
        });
        const rung = tier === 'prime' ? r.prime_iqd : r.pro_iqd;
        /**
         * Strictly below the regular price of the SAME level, so a rung the
         * ladder merely clamped level with the regular price is not advertised
         * as a discount — AND STRICTLY ABOVE ZERO.
         *
         * `quotableDiscount` validates the RULE (a percent above zero, a fixed
         * amount above zero, a per-unit cap above zero) but nothing can
         * validate it against a PRICE it has not met yet. A fixed rule of
         * 50,000 reaching a product that costs 20,000 makes `unitDiscountIqd`
         * clamp the discount at the price and the rung comes back 0 — which is
         * "strictly below the regular price" and would have printed «PRO 0
         * (للمشتركين)» on every card, to every signed-out visitor. Before the
         * teaser existed a misconfigured rule was visible only to the member it
         * affected; it is now published store-wide, so the guard belongs here.
         */
        if (rung !== null && rung > 0 && rung < r.regular_iqd) {
          cheapest = cheapest === null ? rung : Math.min(cheapest, rung);
        }
      }
      if (tier === 'prime') primeMin = cheapest;
      else proMin = cheapest;
    }
  }
  out.price_status = 'priced';
  // THE ESTIMATE LABEL (migration 0218; docs/SMART_PRICING.md §5.2–5.3): read off the very row the price was
  // read with, and only when a priced SKU is an estimate, so every other card is byte-identical.
  if (productEstimated(doc)) out.price_estimate = true;
  out.display_price_iqd = resolved.applied_iqd;
  // The F5 label (display only, §9.4): a member clamped up to the offer reads «سعر العرض».
  out.display_applied_tier = offerLabelTier(resolved);
  // §4: no compare-at. The regular price is exposed so a member can see what
  // their membership saved — a real comparison, not a fabricated one.
  out.display_regular_iqd = resolved.regular_iqd;
  // THE STRUCK PRICE OF A LIVE OFFER (docs/ux/PRODUCT-DISCOUNT.md §8.1, F1): the card's regular «from»
  // before the sale, over the same levels as the figure printed beside it, and the «−N٪» of those two
  // numbers (D9). Null unless the live window lowered this viewer's «from».
  const offerBefore = offerLowered ? preRegular : null;
  out.display_offer_before_iqd = offerBefore;
  out.display_offer_saving_percent = offerSavingPercent(offerBefore, resolved.applied_iqd);
  /**
   * THE SAME FIGURES IN THE SHOP'S DOLLARS (DECISIONS row 248), each present only where it has a
   * dollar base: what a customer reading dollars is shown instead of the dinars divided by a rate. The
   * struck dollar price and the dollar «−N٪» only as a pair. No dollar for a member teaser (a PRO price
   * comes from dinar rules) — the card converts that one.
   */
  const priceUsd = usdTwin(bestApplied);
  const regularUsd = usdTwin(bestRegular);
  const beforeUsd = offerBefore !== null ? usdTwin(preRegularUsd) : null;
  if (priceUsd !== null) out.display_price_usd_cents = priceUsd;
  if (regularUsd !== null) out.display_regular_usd_cents = regularUsd;
  if (beforeUsd !== null && priceUsd !== null && beforeUsd > priceUsd) {
    out.display_offer_before_usd_cents = beforeUsd;
    out.display_offer_saving_percent_usd = offerSavingPercent(beforeUsd, priceUsd);
  }
  // The card's faint member teasers: never PREMIUM (it carries no discount
  // since 0145), and no PRO while PRO is paused — «إخفاء السعر البرو في بطاقة
  // المنتجات».
  void primeMin;
  out.display_prime_iqd = null;
  out.display_pro_iqd = ctx.proPaused ? null : proMin;
  // True when variants genuinely differ in price — the card may say «يبدأ من».
  out.display_from = maxApplied > resolved.applied_iqd;
  // A composition row's block is OVERWRITTEN, never merged: the freshly derived
  // figures and the offer-scoped PLUS rung replace the cached ladder entirely.
  if (composition && (doc.composition ?? '') !== '') {
    // None of the twins above describes the composition's figures: it carries its own, where its figure has a
    // dollar base (its V2 row's, DECISIONS row 251) — so the card, the detail and the cart line agree.
    for (const k of CARD_USD_KEYS) delete out[k];
    Object.assign(out, composition);
    // The same two rules for a bundle's own ladder.
    out.display_prime_iqd = null;
    if (ctx.proPaused) out.display_pro_iqd = null;
  }
  return out;
}

/**
 * THE COMPOSITION VIEWER — one membership resolution, passed down (§14).
 *
 * `pricingCtx` already performed it for this request; nothing below resolves a
 * tier per card, and `getTierStatus` (two writes per call) is never reached
 * from inside a loop.
 */
export function compositionViewer(ctx: PricingCtx, nowMs = Date.now()): CompositionViewer {
  return {
    tier: ctx.tier,
    tierActive: ctx.tierActive,
    proPolicy: ctx.proPolicy,
    transportDefaults: ctx.transportDefaults,
    // The COMPONENTS carry the member's configured rule; the bundle's own
    // price does not (see `CompositionViewer.memberFallbackFor`).
    memberFallbackFor: (doc) => benefitFallbackFor(ctx, doc),
    status: ctx.tierStatus,
    nowMs,
  };
}

/**
 * ONE BUNDLE, FULLY RESOLVED, AS A CUSTOMER MAY SEE IT (§10, §14).
 *
 * Lives here rather than in `worker/routes/bundles.ts` because it needs
 * `saleAvailability`, `pricingModes` and `publicWithDisplayPrice`, and because
 * BOTH doors serve it: `GET /api/bundles/:slug`, and `GET /api/products/:slug`
 * for an old link to a composition slug. One builder means the two can never
 * answer differently — which is the whole point of the redirect existing.
 *
 * A LOCKED viewer gets the §9 allow-list and nothing else: no components, no
 * counts, no member prices, no saving. The lock is a 200 so the page renders
 * an honest lock rather than an error, and `POST /api/cart/items` and
 * `POST /api/orders` re-check the same verdict independently.
 */
/**
 * A PAGE OF COMPOSITION ROWS, WITH THE MYSTERY PRE-PASS APPLIED.
 *
 * A mystery offer has no `bundle_components`, so the composition pass alone
 * resolves it to `unconfigured` and the listing would drop it. The pool's
 * verdict is what makes it sellable, and it is loaded here — once per pool for
 * the whole page — so the card, the detail page, the cart and the door all
 * read the same availability (§2.3, §7).
 */
export async function resolveCompositionPageWithMystery(
  db: D1Database,
  rows: Record<string, unknown>[],
  ctx: PricingCtx,
  nowMs = Date.now()
): Promise<{ resolved: Map<string, ResolvedBundle>; mystery: Map<string, MysteryContext> }> {
  const resolved = await resolveCompositionPage(db, rows, compositionViewer(ctx, nowMs));
  const requests = rows
    .map((r) => ({ key: String(r.id), bundle: resolved.get(String(r.id)) }))
    .filter((x): x is { key: string; bundle: ResolvedBundle } => !!x.bundle && x.bundle.doc.composition === 'mystery')
    .map((x) => ({ key: x.key, bundle: x.bundle }));
  if (requests.length === 0) return { resolved, mystery: new Map() };
  const mystery = await resolveMysteryLines(db, requests, nowMs);
  applyMysteryToBundles(mystery, resolved);
  return { resolved, mystery };
}

export function compositionDetailBody(
  b: ResolvedBundle,
  ctx: PricingCtx,
  mystery?: MysteryContext
): Record<string, unknown> {
  // A composition is shown only while SELLABLE (DECISIONS row 240, default D6): its content is its price.
  const publicRow = publicWithDisplayPrice(b.row, ctx, { sellable: true }, b.view, displayOverride(b));
  if (b.locked) return { ...lockedCard(b, publicRow), viewer_tier: viewerTier(ctx) };

  // Bound to `doc` deliberately: `tests/bundleAvailability.test.ts` pins that
  // every one of the six call sites hands this function the WHOLE product
  // document, because the fail-closed branch reads `doc.composition` and a
  // partial object assembled at a call site would defeat it silently.
  const doc = b.doc;
  const availability = saleAvailability(doc, {
    transportDefaults: ctx.transportDefaults,
    inventory: snapshotFrom(EMPTY_RELATIONS, { stock: doc.stock, reserved: 0, low_stock_threshold: null }),
    // The two inputs `saleAvailability` fails CLOSED without (§2.4). A bundle's
    // own stock column is NULL by design, and NULL means "sell 99" everywhere
    // else in that function.
    compositionMax: b.availability.max_bundles,
    compositionModes: b.availability.modes,
    maxQtyPerOrder: b.config.max_qty_per_order,
    // §8.2 row 13 / §10: a MYSTERY offer reports a coarse state and never a
    // candidate count. `publicAvailability` already drops every count from the
    // `composition` block; this one is the `availability` block beside it,
    // which was publishing `floor(Σ eligible available ÷ spool_qty)` — the
    // live sellable supply of the whole pool — to anonymous callers.
    coarseStock: doc.composition === 'mystery',
  });

  return {
    ...bundleCard(b, publicRow),
    images: publicRow.images,
    description_images: (publicRow as { description_images?: unknown }).description_images ?? [],
    spec_groups: (publicRow as { spec_groups?: unknown }).spec_groups ?? [],
    composition: {
      kind: doc.composition,
      component_total_iqd: b.pricing.component_total_iqd,
      discount_iqd: b.pricing.discount_iqd,
      saving_percent: b.pricing.saving_percent,
      price_source: b.pricing.source,
      max_qty_per_order: b.config.max_qty_per_order,
      max_qty: compositionMaxQty(b),
      ...publicAvailability(b),
      availability_state: b.availability.state,
      components: componentViews(b),
      main_items: (bundleCard(b, publicRow) as { composition: { main_items: unknown } }).composition.main_items,
    },
    /**
     * §10's mystery detail block: `{ spool_qty, families[], modes[],
     * reveal_stage, odds? }` — AND NEVER A POOL. `odds` appears only when the
     * admin switched disclosure on, and even then it is aggregated by family,
     * so it names no product, no colour and no entry.
     */
    ...(mystery ? { mystery: publicMysteryBlock(mystery) } : {}),
    availability,
    pricing_modes: pricingModes(doc, ctx, { optionId: null, colorId: null }, false),
    offer: offerBlock(b),
    viewer_tier: viewerTier(ctx),
  };
}

/** The whole detail read for one slug: the joined row, the three composition
 *  reads, and the payload. Returns null when no composition row owns the slug. */
export async function compositionDetail(
  db: D1Database,
  slug: string,
  ctx: PricingCtx
): Promise<Record<string, unknown> | null> {
  const row = await loadCompositionBySlug(db, slug);
  if (!row || String(row.status ?? '') !== 'active') return null;
  const { resolved, mystery } = await resolveCompositionPageWithMystery(db, [row], ctx);
  const b = resolved.get(String(row.id));
  return b ? compositionDetailBody(b, ctx, mystery.get(String(row.id))) : null;
}

/** The listing card for one already-resolved bundle. Exported so
 *  `worker/routes/bundles.ts` serializes through the same two functions the
 *  detail does — a card and a page that disagree is the bug this prevents. */
/**
 * WHAT A CARD ACTUALLY NEEDS — and it is not the whole product.
 *
 * THE DEFECT. `/api/home` returns 30 products and `/api/products` up to 50,
 * and every one of them was serialized through the FULL public projection: 42
 * keys from `projectPublic` plus 14 legacy aliases plus the six display keys —
 * the complete option ladder, every colour with its four price columns, the
 * spec groups, the usage guide with its per-step media, the description in
 * three languages, the warranty plans, the content blocks. A printer document
 * measures tens of kilobytes on its own; a home page shipped hundreds of
 * kilobytes to megabytes of JSON so that a grid could draw a picture, a name
 * and a price.
 *
 * Every consumer was enumerated before this list was written — `Home.tsx`,
 * `Products.tsx`, `Profile.tsx`, `ProductCard.tsx`, `CardPrice.tsx` and
 * `productImage.ts` — and between them they read exactly the fields below.
 * (`Bundles.tsx` reads only `categories` from `/api/home`; it was paying for
 * thirty product documents it never opened.)
 *
 * WHAT THIS DELIBERATELY DOES NOT CHANGE. The SQL stays `SELECT *` and the
 * resolver still runs over the whole document: `display_price_iqd` is computed
 * by walking every option and colour (that loop is what makes the card price
 * the cheapest way to buy the product), so narrowing the QUERY would change
 * prices. This narrows only what is SERIALIZED, after the price is resolved.
 * No number moves.
 *
 * It is also never applied to a composition row: `compositionCard` already
 * returns its own deliberately narrow shape, and a locked bundle's card strips
 * member prices there. Running this over it instead would be a different bug.
 */
const CARD_FIELDS = [
  'id',
  'slug',
  // Open box / used / refurbished. A card that does not say so is a card that
  // sells a used printer as a new one, so the grade travels with the shelf
  // entry rather than waiting for the product page.
  'condition',
  // A composition links to /bundles/<product_slug>; an ordinary row has none.
  'product_slug',
  'name',
  'status',
  // `productImage.ts` prefers the primary media entry and falls back to the
  // published `images` list, so a card needs both — but only the ONE picture
  // the card draws, never the gallery: `cardShape` projects both through
  // `cardGallery` (worker/lib/cardGallery.ts).
  'media',
  'images',
  // «الصورة الرئيسية للوضع الفاتح» (0138): the light-theme main image, present
  // only when the product has one — the card shows it on the light theme and
  // the gallery primary on the dark one.
  'light_image',
  // DECISIONS row 240: 'priced' or 'unpriced' (the catalog-only card: every price below is null).
  'price_status',
  // «سعر تقديري» (migration 0218; docs/SMART_PRICING.md §5.3): `true` on a PRICED card when any priced SKU
  // is an estimate (`productEstimated`), absent otherwise — a boolean, never a figure, source or flag. The
  // catalog-only card never carries it.
  'price_estimate',
  'price_iqd',
  'display_price_iqd',
  'display_regular_iqd',
  'display_prime_iqd',
  'display_pro_iqd',
  'display_applied_tier',
  'display_from',
  // Exact sellable direct-sale units from the ONE authoritative inventory
  // level. Cards render it only when positive; zero remains a truthful API
  // answer for a configured but exhausted shelf.
  'direct_stock_available',
  // DECISIONS row 378: `true` when the count above is a supplier-feed stand-in (the card hides the number).
  'stock_count_hidden',
  // Set alongside `offer` when a live window has a PLUS rung.
  'display_plus_iqd',
  // A live offer's struck before price and its «−N٪» (docs/ux/PRODUCT-DISCOUNT.md §8.1).
  'display_offer_before_iqd',
  'display_offer_saving_percent',
  // The shop's dollar prices of the figures above (DECISIONS row 248): whole cents, each present only
  // where the figure has a dollar base — what a customer reading dollars is shown instead of the dinars
  // divided back by a rate. Never the rate, `usd_ceil6` or the typed model rows.
  'display_price_usd_cents',
  'display_regular_usd_cents',
  'display_offer_before_usd_cents',
  'display_offer_saving_percent_usd',
  // The countdown and the members-only lock chip.
  'offer',
  /**
   * WHICH SECTION AND WHICH BRAND — two id strings, for the «مختارات لك» tile.
   *
   * That tile ranks products against what THIS BROWSER has recently opened,
   * entirely on the client (src/lib/recentlyViewed.ts), because the shop
   * records no browsing telemetry and none was added for one tile. The
   * ranking needs something to match on, and "same section" is the signal
   * that actually predicts interest.
   *
   * Two short ids are not what this projection exists to keep out: it exists
   * to stop the option ladder, the colour matrix, the spec groups, the usage
   * guide and three languages of description riding on every tile.
   */
  'category_id',
  /**
   * The SECOND consumer, and the reason this one joined the projection: the
   * category rails on the home page key a representative photo off the
   * sub-section a product is filed under. `catalogs` has no image column and
   * never has had, so the alternative to this id was a monogram on every
   * card or a second query per section.
   *
   * WHAT IT DOES NOT PROMISE. This is the CLASSIFICATION column, while a
   * section's `product_count` rolls up through the union of classification
   * and `product_catalogs` across every descendant
   * (worker/lib/catalogMembership.ts). A sub-section can therefore truthfully
   * say «4 منتجات» and still have no product here to take a picture from. The
   * card is built to be correct with no picture; the count and the artwork
   * are allowed to disagree.
   */
  'sub_category_id',
  'brand_id',
  /*
   * CATALOG DISCOVERY (docs/ux/CATALOG_DISCOVERY.md §0, §4, §11). A card could
   * not say «طلب مسبق» because the listing never told it, and the compare
   * toggle cannot be offered only on comparable types without the type. Three
   * short values; the heavy fields stay out.
   *   sale_types   — ['direct_sale', 'pre_order', …], the product's own list.
   *   created_at   — «الأحدث», and the «جديد» the card may one day draw.
   *   compare_type — the product type its branch resolves to (`printer`,
   *                  `laser`, `filament`, …), set by `withCompareType` where
   *                  the taxonomy is at hand; absent when nothing names one.
   * (No `card_name`: owner answer Q2 — the card shows the part of the name
   * before the first « / », derived on the client; no new column.)
   */
  'sale_types',
  'created_at',
  'compare_type',
] as const;

export function cardShape(out: Record<string, unknown>): Record<string, unknown> {
  const card: Record<string, unknown> = {};
  for (const k of CARD_FIELDS) {
    if (out[k] !== undefined) card[k] = out[k];
  }
  // The card's picture, not the product's gallery (speed audit 2026-10-16):
  // the entry and the URL every card reader picks, nothing else.
  if (card.media !== undefined || card.images !== undefined) {
    const gallery = cardGallery(out.media, out.images);
    if (card.media !== undefined) card.media = gallery.media;
    if (card.images !== undefined) card.images = gallery.images;
  }
  return card;
}

export function compositionCard(b: ResolvedBundle, ctx: PricingCtx): Record<string, unknown> {
  return bundleCard(b, publicWithDisplayPrice(b.row, ctx, { sellable: true }, b.view, displayOverride(b)));
}

/**
 * `compare_type` on an ordinary product card, from the product ROW (its
 * classification and `template_family`) and the taxonomy index — the compare
 * page's own rule (`productTypeOf`), so a card never offers a comparison the
 * page would refuse as a type mismatch. Never set on a composition card.
 *
 * With the same index and the same row, the card's knowledge line (the Bambu
 * import spec §G.5; worker/lib/knowledge/cards.ts): `section_name` and
 * `key_specs` — no query of their own, so every route that resolves a card's
 * type (the listing, the catalog pages, the printer finder) carries them too.
 */
export function withCompareType(
  card: Record<string, unknown>,
  row: Record<string, unknown>,
  idx: CatalogIndex | null
): Record<string, unknown> {
  if (!idx) return card;
  const t = productTypeOf(row, idx);
  if (t) card.compare_type = t;
  return withCardKnowledge(card, row, idx, t);
}

/**
 * ORDINARY product rows → cards, through the ONE pricing path every listing
 * uses: batched relations, batched offers, the mystery-pool coarse rule, then
 * `publicWithDisplayPrice` and the card projection. Composition rows are the
 * caller's (they have their own builder). Exported for the catalog pages and
 * the printer finder, so neither can quote a price the product page does not.
 */
export async function resolveProductCards(
  db: D1Database,
  rows: Record<string, unknown>[],
  ctx: PricingCtx,
  idx: CatalogIndex | null,
  /**
   * How each row's commercial state is known (DECISIONS row 240): `'flag'` — the
   * rows were read VISIBLE with `… AS sellable_now` (absent reads as NOT
   * sellable: fail closed); `'sellable'` — they were read through the SELLABLE
   * predicate itself (a commercial shelf).
   */
  state: 'flag' | 'sellable'
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => String(r.id));
  const [views, offers, pooled] = await Promise.all([
    loadRelationsViews(db, rows.map((r) => ({ id: String(r.id), inventory_mode: r.inventory_mode }))),
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(db, ids.map((id) => subjectOf(id))), EMPTY_OFFERS()),
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(db, ids), new Set<string>()),
  ]);
  for (const r of rows) {
    const id = String(r.id);
    const sellable = state === 'sellable' || sellableNowOf(r);
    const card = cardShape(
      publicWithDisplayPrice(r, ctx, { sellable }, views.get(id), undefined, offers.get(offerKey(subjectOf(id))), pooled.has(id))
    );
    out.set(id, withCompareType(card, r, idx));
  }
  showPromotion(out.get(SNAPMAKER_U1), await cardPromotion(db, rows, ctx, { views, offers, pooled }));
  return out;
}

/**
 * VISIBLE rows of EITHER kind → the cards the storefront listing draws for
 * them, for a caller that reads a mixed result and must say what the grid says
 * (the support assistant's product search). The same two builders the listing
 * uses, in the same order: a composition row through its own builder
 * (`resolveCompositionPageWithMystery` → `compositionCard`, so a locked bundle
 * carries no price and an unlocked one its live display block), and every
 * other row — including a composition the builder did not resolve, exactly as
 * the listing falls through — through `resolveProductCards`. Nothing is priced
 * here.
 *
 * A COMPOSITION THAT IS NOT SELLABLE GETS NO CARD (default D6): the listing
 * never selects one (`composition = '' OR sellable`), and the composition
 * builder does not re-check sellability — `compositionCard` prices it as
 * sellable — so a caller that read it VISIBLE (`'flag'`, `sellable_now` 0 or
 * absent) must not hand it on. It is left out of the map, not drawn as a
 * catalog-only product.
 */
export async function resolveListingCards(
  db: D1Database,
  rows: Record<string, unknown>[],
  ctx: PricingCtx,
  idx: CatalogIndex | null,
  state: 'flag' | 'sellable'
): Promise<Map<string, Record<string, unknown>>> {
  const isComposition = (r: Record<string, unknown>) => String(r.composition ?? '') !== '';
  const listed = rows.filter((r) => !isComposition(r) || state === 'sellable' || sellableNowOf(r));
  const compositionIds = listed.filter(isComposition).map((r) => String(r.id));
  const compositions = compositionIds.length
    ? (await resolveCompositionPageWithMystery(db, [...(await loadCompositionRows(db, compositionIds)).values()], ctx)).resolved
    : new Map<string, ResolvedBundle>();
  const out = await resolveProductCards(
    db,
    listed.filter((r) => !compositions.has(String(r.id))),
    ctx,
    idx,
    state
  );
  for (const [id, b] of compositions) out.set(id, compositionCard(b, ctx));
  return out;
}

/**
 * The parameters that turn `/api/products` into the specialised listing
 * (docs/ux/CATALOG_DISCOVERY.md §11). A request carrying NONE of them takes the
 * old path — same SQL, same ORDER BY, same paging — so every existing caller
 * (the home rails, search, «عرض المزيد», saved links) is untouched.
 */
const LISTING_PARAM_KEYS = [
  'sort', 'avail', 'sale', 'price', 'brand', 'fits', 'offer', 'member', 'facets',
  ...FACET_FIELD_IDS.map((f) => `f.${f}`),
];

/**
 * How many candidates one listing request puts through the pricing path to
 * order, filter or count them. The price a filter or a sort reads is the
 * VIEWER'S resolved price (and «المتوفر الآن» the stock proved over the option
 * graph), which SQL does not hold — so those need each candidate resolved first.
 *
 * WHAT IT BOUNDS NOW (owner, 2026-10-19: «browse ALL products»). The listing
 * reads every candidate's KEYS first (`LISTING_KEYS_CAP`: id, name, date,
 * brand, the SELLABLE flag — no price) and prices only what it must
 * (`pagedListing`):
 *   - a stored-key order (newest, name) with stored-key filters prices the
 *     PAGE shown and nothing else, however long the list;
 *   - a catalog-only product is never resolved to be ordered or counted: its
 *     listing item is exact from its keys (no price, no stock, no sale type —
 *     DECISIONS row 240), so it is priced only when it is on the page;
 *   - a resolved order (relevance, price, available, direct) or a resolved
 *     filter resolves the SELLABLE candidates that pass the stored-key filters
 *     (brand, «يناسب طابعة», specs) — at most this many, in the shelf order,
 *     the same set with or without the counts — and `partial_order: true`
 *     says when more were sellable than that;
 *   - the facet counts resolve the first this-many sellable candidates of the
 *     whole scope beside them (so at most twice this many with a brand or
 *     printer chip), and `partial_counts: true` says when more were sellable.
 * Measured (tests/listingPaging.test.ts notes; docs/PERFORMANCE_LOG.md): with
 * the offers and the mystery-pool reads one statement each, the resolve is a
 * constant number of statements and ONE wave at any size, and its cost is the
 * rows and the CPU — ~1,000 sellable candidates stay one bounded request. The
 * search (the engine returns ≤ 200 ids) and `type=bundle` keep the one-read
 * path under the same cap.
 */
export const LISTING_CANDIDATE_CAP = 1_000;

/** The ids a search answer ranks: the engine looks at three times as many when hidden products are in the way. */
export const SEARCH_RESULT_LIMIT = 200;

/**
 * THE IDENTIFIER LANE'S PART OF A SEARCH ANSWER, for the products this answer
 * returns (`shown`) — so `exact` and `matched` never name a product that is
 * not on the page, and never a hidden one:
 *
 *   exact       [{ product_id, key, kind, scope: { kind, id } }] — a code
 *               typed whole that this product carries (worker/lib/search/
 *               identifiers.ts `IdentifierHit`).
 *   matched     { [product_id]: { option_value_ids, color_id, variant_id } } —
 *               the selection its codes and sizes name, for the card's link.
 *   exact_miss  [the codes as typed] — no product the shopper may see carries
 *               them. Data, not wording: the search UI says it in ar, en and
 *               ckb («no exact match for …», smart search 1.7).
 *
 * Each key is present only when it has something in it, so an answer without
 * a code is exactly what it was.
 */
function identifierFields(ident: IdentifierAnswer | null, shown: readonly string[]): Record<string, unknown> {
  if (!ident) return {};
  const on = new Set(shown);
  const exact = ident.exact.filter((h) => on.has(h.product_id));
  const matched = Object.fromEntries([...ident.matched].filter(([id]) => on.has(id)));
  return {
    ...(exact.length > 0 ? { exact } : {}),
    ...(Object.keys(matched).length > 0 ? { matched } : {}),
    ...(ident.miss.length > 0 ? { exact_miss: ident.miss } : {}),
  };
}

/**
 * How many candidate KEYS one listing reads — the deepest `offset` the route
 * accepts. Past it the rest are not listed, and the listing says
 * `cut_off: true` (and `truncated: true`).
 */
export const LISTING_KEYS_CAP = 10_000;

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A resolved card (ordinary or composition) → what the listing filters read. */
export function listingItemOf(
  row: Record<string, unknown>,
  card: Record<string, unknown>,
  rank: number,
  brandSlug: string | null,
  fits: string[] = []
): ListingItem {
  /**
   * NEVER THE ROW'S OWN PRICE (DECISIONS row 240): a catalog-only card carries
   * no number, and the row still holds the archived dinar ladder. A priced card
   * always carries `display_price_iqd`; a missing one is null, never the row.
   */
  const unpriced = card.price_status === 'unpriced';
  const price = unpriced ? null : numOrNull(card.display_price_iqd) ?? numOrNull(card.price_iqd);
  // No stock and no sale type is claimed for a catalog-only product: the direct and pre-order filters exclude it.
  const saleTypes = unpriced
    ? []
    : Array.isArray(card.sale_types)
      ? (card.sale_types as unknown[]).map(String)
      : safeParse<unknown[]>(String(row.sale_types ?? '[]'), []).map(String);
  const offer = card.offer as { schedule_state?: string; priced?: boolean; price_source?: string; locked?: boolean } | null | undefined;
  /**
   * A LIVE, PRICED WINDOW THAT LOWERS NOTHING HERE IS NOT A SCHEDULED OFFER (docs/ux/PRODUCT-DISCOUNT.md
   * §8.8): a dollar sale on a model this card does not show, or one that rounds to the current price,
   * neither strikes nor counts down. An upcoming window, an unpriced (countdown-only) window and an
   * older card without `priced` keep today's answer — and so does a members-only window this viewer is
   * locked out of (`locked`): it prices nothing for them, but it is an offer on the product, its card
   * wears the lock and keeps its clock, exactly as before the dollar sale.
   */
  const liveButNotLowering =
    !!offer && offer.schedule_state === 'live' && offer.priced === true && offer.price_source !== 'offer' && offer.locked !== true;
  const specs = safeParse<Record<string, unknown>>(String(row.spec_fields ?? '{}'), {});
  return {
    id: String(row.id),
    card,
    name: String(card.name ?? row.name ?? ''),
    price,
    // A live offer's struck price is the regular one here, so «عليها عرض» (`onOffer`) sees the sale
    // through `price < regular` (§8.8).
    regular: price === null ? null : numOrNull(card.display_offer_before_iqd) ?? numOrNull(card.display_regular_iqd) ?? price,
    prime: price === null ? null : numOrNull(card.display_prime_iqd),
    pro: price === null ? null : numOrNull(card.display_pro_iqd),
    available: unpriced ? 0 : Math.max(0, numOrNull(card.direct_stock_available) ?? 0),
    saleTypes: unpriced ? [] : saleTypes.length ? saleTypes : [String(row.selling_type || 'direct_sale')],
    priced: !unpriced,
    brandId: row.brand_id ? String(row.brand_id) : null,
    brandSlug,
    fits,
    createdAt: String(row.created_at ?? ''),
    rank,
    scheduledOffer: !!offer && (offer.schedule_state === 'live' || offer.schedule_state === 'upcoming') && !liveButNotLowering,
    specs: specs && typeof specs === 'object' && !Array.isArray(specs) ? specs : {},
  };
}

/** One candidate's KEYS: what the listing's first read returns (`pagedListing`) — never a price. */
export interface ListingKeyRow {
  id: string;
  name: unknown;
  created_at: unknown;
  brand_id: unknown;
  inventory_mode: unknown;
  composition: unknown;
  sellable_now: unknown;
  /** Read only when a spec facet is filtered or counted. */
  spec_fields?: unknown;
  brand_slug?: unknown;
  /** JSON of the brand (id, slug, three names) on ONE row per brand, only when facets are counted. */
  brand_info?: unknown;
  /** 1 when it fits one of the chosen printers — read only with the counts and a «يناسب طابعة» chip. */
  fits_chosen?: unknown;
}

/**
 * A candidate's listing item from its KEYS alone — no card, no relation, no price.
 *
 * EXACT FOR A CATALOG-ONLY ROW: it is what `listingItemOf` makes of the row's
 * `catalogOnlyCard` (tests/listingPaging.test.ts compares the two field by
 * field) — no price, no stock, no sale type, no offer (DECISIONS row 240), the
 * name the card carries (`parseProductRow`: the row's `name`, cut at 300), the
 * row's own date, brand and spec sheet. So a catalog-only product is ordered,
 * filtered and counted without ever being resolved.
 *
 * For a SELLABLE row it is exact only in what a stored-key order and the
 * stored-key filters read (name, date, rank, brand, fits, specs), and the
 * listing uses it for nothing else.
 */
export function keyedListingItem(row: ListingKeyRow, rank: number, brandSlug: string | null, fits: string[] = []): ListingItem {
  const specs = safeParse<Record<string, unknown>>(String(row.spec_fields ?? '{}'), {});
  return {
    id: String(row.id),
    card: {},
    name: typeof row.name === 'string' ? row.name.slice(0, 300) : '',
    price: null,
    regular: null,
    prime: null,
    pro: null,
    available: 0,
    saleTypes: [],
    priced: false,
    brandId: row.brand_id ? String(row.brand_id) : null,
    brandSlug,
    fits,
    createdAt: String(row.created_at ?? ''),
    rank,
    scheduledOffer: false,
    specs: specs && typeof specs === 'object' && !Array.isArray(specs) ? specs : {},
  };
}

export { cover as compositionCover };

// ---------------------------------------------------------------- routes

/**
 * What the print-price calculator needs: the shop's REAL filaments, with a
 * real price per gram, and the owner's service rates.
 *
 * WHY THE PRICE PER GRAM IS DERIVED AND NOT TYPED IN. A calculator seeded
 * with made-up material prices is worse than no calculator: a customer plans
 * around the number and then meets a different one at checkout. Every figure
 * here comes from a product the shop actually sells — its price, divided by
 * the net weight on its own spec sheet. A filament with no net weight, or no
 * price, is simply not offered rather than guessed at.
 *
 * The service rates are the owner's decision and start unset — and they stay
 * the owner's (owner rule 2026-10-10, DECISIONS row 220): the machine-hour
 * rate, the setup fee and the margin are inputs of how a print is priced, not
 * a final price, so this answer says only WHETHER they are configured. The
 * filament figures stay: they are the shop's own published sale prices.
 */
productRoutes.get('/print-calculator', async (c) => {
  const L = await listingOf(c.env.DB);
  // «سعر تقديري» (migration 0218; docs/SMART_PRICING.md §5.3, §8): a labelled filament's price is an estimate,
  // so it is never published here as a per-gram figure — the print quote's materials skip it too
  // (worker/lib/printQuote/repository.ts `loadMaterialPrices`). Without 0218 the clause is dropped.
  const { results } = await runWithEstimateClause(
    c.env.DB,
    `SELECT id, slug, name, name_ar, name_ku, price_iqd, spec_fields, images, template_family
       FROM products
      WHERE ${L.sellable('products')} AND template_family = 'materials' AND price_iqd > 0${estimateClause('products')}
      ORDER BY price_iqd
      LIMIT 200`,
    (sql) => c.env.DB.prepare(sql).all<Record<string, unknown>>()
  );

  const filaments: Array<Record<string, unknown>> = [];
  for (const row of results ?? []) {
    const specs = publicSpecFields(row.spec_fields);
    // The materials template stores net weight in grams (templateFamilies.ts).
    // Accepts "1000", "1000 g", "1,000g" — and refuses anything else rather
    // than coercing a stray value into a price.
    const raw = String(specs.net_weight ?? '').replace(/[,\s]/g, '');
    const grams = Number(raw.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(grams) || grams <= 0) continue;
    const price = Number(row.price_iqd) || 0;
    if (price <= 0) continue;
    filaments.push({
      id: row.id,
      slug: row.slug,
      name: row.name,
      name_ar: row.name_ar,
      name_ku: row.name_ku,
      price_iqd: price,
      net_weight_g: grams,
      // Rounded to the dinar because that is the smallest unit anyone pays in.
      iqd_per_gram: Math.round((price / grams) * 100) / 100,
      material_type: specs.material_type ?? specs.material ?? '',
    });
  }

  const rates = publicPrintServiceRates(await getSetting(c.env.DB, 'printServicePricing'));
  return c.json({
    success: true,
    filaments,
    // Whether the owner priced the service — never the rate, the fee or the
    // margin themselves (DECISIONS row 220).
    rates: {
      configured: rates.machine_iqd_per_hour !== null,
    },
  });
});

/**
 * The catalog a listing was filtered by, as this endpoint resolves it.
 *
 * Deliberately NOT the home page's `HomeTaxon`: that type carries a
 * descendant-inclusive `product_count` computed by the home tree's counting
 * CTE, and this is one primary-key probe that knows no count. A zero there
 * would be read as a number rather than as an absence.
 */
interface ResolvedCategoryRow {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  name_ckb: string;
  /** The canonical storefront path (catalog discovery); absent when unknown. */
  path?: string;
}

/**
 * THE CATALOGUE LISTING — what `GET /api/products` answers, as a function of
 * its query, so the storefront route and the public API
 * (worker/routes/publicApi.ts) share ONE path: the same search, the same
 * section subtree, the same prices, the same listing grammar. Two copies of
 * this orchestration would drift, and the first sign would be the API
 * quoting a price the shop does not.
 *
 * `ctxPromise` is the viewer's pricing context, started by the caller before
 * this runs (see the note at its first use). `rows` hands back the product
 * rows the cards were built from, by id, for a caller that needs more than
 * the card; the route ignores it. `withTotal` counts a plain page's matches —
 * one COUNT over the same WHERE — which the storefront never asks for.
 */
export interface CatalogListing {
  /** Exactly what `GET /api/products` answers, without `success`. */
  body: Record<string, unknown>;
  rows: Map<string, Record<string, unknown>>;
}

/**
 * LISTED ROWS → CARDS, through the one pricing path (batched relations, batched
 * offers, the mystery-pool coarse rule, the composition builder for a bundle
 * row) — what the listing has always done for its candidates, as one step both
 * of its reads share.
 *
 * `keys` names the rows (id, inventory_mode, composition) and `rowsOf` brings
 * the full rows: the relations, the offers, the pools and a bundle's joined row
 * need only the keys, so when the rows are a read of their own
 * (`pagedListing`) all of it is ONE wave, not two.
 */
async function listedCards(
  db: D1Database,
  keys: ReadonlyArray<{ id?: unknown; inventory_mode?: unknown; composition?: unknown }>,
  rowsOf: Promise<Record<string, unknown>[]>,
  ctxPromise: Promise<PricingCtx>,
  idxPromise: Promise<CatalogIndex | null>
): Promise<Map<string, { row: Record<string, unknown>; card: Record<string, unknown> }>> {
  const out = new Map<string, { row: Record<string, unknown>; card: Record<string, unknown> }>();
  const ids = keys.map((k) => String(k.id));
  const compositionIds = keys.filter((k) => String(k.composition ?? '') !== '').map((k) => String(k.id));
  // One batched read for the whole set rather than N+1 per card — and one read of
  // every scheduled offer on it, so a special offer costs the listing one query,
  // not one per card (§14).
  const [rows, views, offers, pooled, compositionJoined, ctx, idx] = await Promise.all([
    rowsOf,
    loadRelationsViews(db, keys.map((k) => ({ id: String(k.id), inventory_mode: k.inventory_mode }))),
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(db, ids.map((id) => subjectOf(id))), EMPTY_OFFERS()),
    // §8.2 row 18, for the LISTING too: a card carries `stock`, and a grid
    // captured before and after a purchase is the same two GETs.
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(db, ids), new Set<string>()),
    // The JOINED rows: `bundle_config` and `offer_windows` are what decide the
    // price mode and the lock, and the bare `products` row carries neither.
    compositionIds.length ? loadCompositionRows(db, compositionIds).then((m) => [...m.values()]) : Promise.resolve([]),
    ctxPromise,
    idxPromise,
  ]);
  /**
   * A COMPOSITION ROW IS SERIALIZED BY THE COMPOSITION BUILDER, HERE TOO (§9).
   *
   * `?type=bundle` and the search branch both select composition rows, and
   * handing them to `publicWithDisplayPrice` published `price_iqd`,
   * `display_price_iqd`, `display_prime_iqd` and `display_pro_iqd` for a
   * GATED offer to a viewer who may not buy it — the exact keys §9's locked
   * ALLOW-LIST names as the ones that must be stripped, and which
   * `GET /api/bundles/:slug` already strips. One builder for both doors is
   * the stated point of §10's redirect, so the listing uses it: a locked row
   * comes back as `lockedCard`, an unlocked one as the same card the bundles
   * grid renders, and neither can quote a member price a non-member cannot
   * get.
   */
  const compositions = compositionJoined.length
    ? (await resolveCompositionPageWithMystery(db, compositionJoined, ctx)).resolved
    : new Map<string, ResolvedBundle>();
  const cardOf = (p: Record<string, unknown>): Record<string, unknown> => {
    const id = String(p.id);
    const b = compositions.get(id);
    // A composition card has its own narrow shape, and a LOCKED one has its
    // member prices stripped in there. `cardShape` must not touch it.
    if (b) return compositionCard(b, ctx);
    return withCompareType(
      cardShape(
        publicWithDisplayPrice(
          p,
          ctx,
          { sellable: sellableNowOf(p) },
          views.get(id),
          undefined,
          offers.get(offerKey(subjectOf(id))),
          pooled.has(id)
        )
      ),
      p,
      idx
    );
  };
  for (const p of rows) out.set(String(p.id), { row: p, card: cardOf(p) });
  showPromotion(out.get(SNAPMAKER_U1)?.card, await cardPromotion(db, rows, ctx, { views, offers, pooled }));
  return out;
}

/**
 * The long text of a product row — descriptions, guides, content blocks, spec
 * groups, the translation memory — which a listing CARD never carries
 * (`CARD_FIELDS`: «it exists to stop … the usage guide and three languages of
 * description riding on every tile») and which moves no price, stock, sale
 * type or offer. The paged listing reads its rows without them, so pricing a
 * thousand sellable candidates to order them does not haul their descriptions
 * out of D1 (tests/listingPaging.test.ts: the cards are identical either way).
 * The rule tests/cardProjection.test.ts pins still holds — the resolver sees
 * every column that can move a price, the option ladder included; only text no
 * resolver reads is left out, and only in the long card reads (`cardRowColumns`:
 * this listing and a category page).
 */
const LISTING_UNREAD_COLUMNS: ReadonlySet<string> = new Set([
  'description', 'description_ar', 'description_ku',
  'how_to_use', 'how_to_use_ar', 'how_to_use_ckb', 'usage_guide',
  'content_blocks', 'description_images', 'description_videos',
  'features', 'specifications', 'translation_meta',
]);
const SAFE_COLUMN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The `products` columns, LEARNED from the first whole row a listing read on
 * this binding (`SELECT *` names every column, NULL ones included) — so leaving
 * the long text out costs no PRAGMA and no statement. Until then a row is read
 * whole. A column added by a migration arrives with a fresh deploy, and so with
 * fresh isolates.
 */
const LEARNED_PRODUCT_COLUMNS = new WeakMap<object, string[]>();
export function learnProductColumns(db: D1Database, row: Record<string, unknown> | undefined): void {
  if (!row || LEARNED_PRODUCT_COLUMNS.has(db as object)) return;
  const cols = Object.keys(row).filter((c) => c !== 'sellable_now');
  if (cols.includes('id') && cols.every((c) => SAFE_COLUMN.test(c))) LEARNED_PRODUCT_COLUMNS.set(db as object, cols);
}

/**
 * The select list of a long card read — every learned `products` column but the long text no card carries
 * (`LISTING_UNREAD_COLUMNS`), as `products."<column>"` — or null until this binding has read one whole row
 * (`learnProductColumns`), when the caller reads `*` and learns from it. The paged listing's row read, and a
 * category page's (worker/routes/catalog.ts, up to a thousand rows of one section).
 */
export function cardRowColumns(db: D1Database): string | null {
  const learned = LEARNED_PRODUCT_COLUMNS.get(db as object);
  return learned
    ? learned
        .filter((c) => !LISTING_UNREAD_COLUMNS.has(c))
        .map((c) => `products."${c}"`)
        .join(', ')
    : null;
}

/**
 * THE LISTING, PAGED OVER EVERY CANDIDATE (owner, 2026-10-19: «browse ALL
 * products»; it stopped at 300 of the ~1,100 Bambu Lab products).
 *
 * READ 1 — THE KEYS of every candidate (≤ `LISTING_KEYS_CAP`), in the shelf
 * order made total by the id, with nothing a card needs: id, name, date,
 * brand (its slug, and its names on one row per brand when facets are
 * counted), the SELLABLE flag, the spec sheet only when a spec facet is
 * filtered or counted, and — with the counts and a «يناسب طابعة» chip —
 * whether it fits one of the chosen printers.
 *
 * Then the listing knows, before it prices anything, what it must resolve:
 *   - a stored-key order (newest, name) over stored-key filters (brand, fits,
 *     specs): the order of ALL candidates comes from their keys, sorted ONCE,
 *     and only the PAGE is resolved — 24 cards at any depth;
 *   - a resolved order (relevance, price, available, direct) or a resolved
 *     filter: THE HEAD — the first `LISTING_CANDIDATE_CAP` SELLABLE candidates,
 *     in the shelf order, that PASS THE STORED-KEY FILTERS — is resolved. The
 *     head is the same whether those filters ran in SQL (no counts) or in
 *     memory (`facets=1`, so the brand and printer counts see the others): the
 *     client's page 1 carries the counts and its «عرض المزيد» does not, and two
 *     heads would rank two different sets (products skipped and repeated).
 *     A CATALOG-ONLY candidate is exact from its keys (`keyedListingItem`) and
 *     is resolved only when it is on the page. In the shelf order every
 *     sellable row comes before every catalog-only one and every resolved order
 *     keeps it so (R1, R3), so which catalog-only rows are on the page is known
 *     from the keys;
 *   - the facet counts: the first `LISTING_CANDIDATE_CAP` sellable candidates
 *     of the whole scope (the brand and printer counts must see the brands and
 *     printers not chosen), beside the head. They move no order: under a
 *     resolved order every one of them that passes the stored-key filters is
 *     in the head already, and a stored-key order is the keys' own.
 *
 * PAST THE CAP NOTHING IS HIDDEN. A sellable candidate beyond the head is kept
 * as its keyed item: an order puts it after the resolved ones, in the shelf
 * order, before the catalog-only ones; a resolved filter cannot vouch for it
 * and leaves it out. The answer says which (`partial_order`: the price/stock
 * order or filter covered the head only; `partial_counts`: the counts did not
 * see every sellable price; `cut_off`: more candidates than the keys read, the
 * rest not listed). Paging stays exact: the order of a request never depends
 * on `facets`, `limit` or `offset`, so consecutive pages neither repeat nor
 * skip a product — BELOW `LISTING_KEYS_CAP`. Past it (`cut_off: true`) a
 * brand or printer chip with the counts keeps the first keys of the WHOLE
 * scope and filters them in memory, while «عرض المزيد» (no counts) narrows in
 * SQL and keeps the first keys of the chosen brand: two different subsets, so
 * page 2 on can repeat or skip a product of page 1. The live catalogue is far
 * below the cap; reaching it means a narrowed second keys read for the order.
 *
 * READ 2 — the resolve: the chosen rows (without the long text no card
 * carries, `LISTING_UNREAD_COLUMNS`), their relations, offers and pools, and
 * (with facets) the printers each candidate fits, in ONE wave. The row read
 * asks the scope's own predicate again (`listedScope`), and the printers are
 * read starting from the id list (`activeFitsSql`: every candidate's id, so it
 * must not walk the catalogue once per id). A third wave happens only when a
 * card on the page was not foreseen (a row that changed between the reads).
 *
 * `total` is every match, `has_more` whether another page exists.
 */
async function pagedListing(
  db: D1Database,
  o: {
    /** The candidates' SQL, `selectList` + WHERE, before any ORDER BY. */
    whereSql: string;
    whereParams: unknown[];
    selectList: string;
    /**
     * Who may be listed at all (visible, a composition only while sellable;
     * sellable only for a commercial list) — no parameters. The row read asks
     * it again: a row an admin hid between the keys and the rows is not listed.
     */
    listedScope: string;
    state: ListingState;
    wantsFacets: boolean;
    limit: number;
    offset: number;
    ctxPromise: Promise<PricingCtx>;
    idxPromise: Promise<CatalogIndex | null>;
    categoryField: Record<string, unknown>;
    candidateCap: number;
    keysCap: number;
    /**
     * The words judged per product (`nl=1`: a colour, a material, an exclusion), read from the
     * KEYS: the names, the spec mirror and the colour and option names ride in the first read, so
     * a judged answer walks the whole scope like any listing and prices only what it must.
     */
    keep?: ((row: Record<string, unknown>) => boolean) | null;
    /**
     * «العروض» (`type=offers`, /offers — DECISIONS row 294): the candidates are already the products a
     * live priced sale reaches (narrowed in SQL); each is RESOLVED and kept only when its card says the
     * sale lowers this viewer's «from» (`price_source: 'offer'`). `occasion` (a key or 'custom') then
     * keeps that occasion's sales; the per-occasion counts are taken before it, so the chips stay.
     */
    offerGate?: { occasion: string | null };
  }
): Promise<CatalogListing> {
  const { state, wantsFacets, limit, offset, candidateCap, keysCap } = o;
  const keep = o.keep ?? null;
  const gated = !!o.offerGate;
  const specFiltered = Object.values(state.specs ?? {}).some((v) => Array.isArray(v) && v.length > 0);
  const resolvedFilter = filtersReadResolved(state);
  const resolvedSort = sortReadsResolved(state.sort, false);
  /** The order or a filter reads a price or a stock — or the offers gate reads the card: the head is resolved to answer it. */
  const orderResolved = resolvedFilter || resolvedSort || gated;
  /**
   * «يناسب طابعة» WITH THE COUNTS is applied in memory (its own counts must see
   * the other printers), so the keys say whether each candidate fits a chosen
   * printer — the SQL narrowing's own predicate — and the head is chosen with
   * it. Before 0148 nothing fits (the narrowing answers nothing either).
   */
  const fitsFlagged = wantsFacets && state.fits.length > 0;
  const fitsReadable = fitsFlagged && (await printerFitsInstalled(db));

  const keyCols = [
    'products.id AS id',
    'products.name AS name',
    'products.created_at AS created_at',
    'products.brand_id AS brand_id',
    'products.inventory_mode AS inventory_mode',
    'products.composition AS composition',
    `${optimisticSellableFlag(db)} AS sellable_now`,
    // The slug the brand filter is re-applied with in memory (one primary-key probe per row).
    '(SELECT kb.slug FROM brands kb WHERE kb.id = products.brand_id) AS brand_slug',
  ];
  // Bound before the WHERE's own parameters: the select list comes first.
  const selectParams: unknown[] = [];
  if (fitsReadable) {
    keyCols.push(
      'products.id IN (SELECT f.product_id FROM product_printer_fits f JOIN products pr ON pr.id = f.printer_id' +
        ` WHERE ${optimisticVisible(db, 'pr')} AND pr.slug IN (SELECT value FROM json_each(?))) AS fits_chosen`
    );
    selectParams.push(JSON.stringify(state.fits));
  }
  if (wantsFacets || specFiltered || keep) keyCols.push('products.spec_fields AS spec_fields');
  if (keep) keyCols.push('products.name_ar AS name_ar', 'products.name_ku AS name_ku', 'products.colors AS colors', 'products.options AS options');
  // The brand facet's names, on ONE row per brand — the facet costs no statement of its own.
  if (wantsFacets) {
    keyCols.push(
      "CASE WHEN products.brand_id IS NOT NULL AND ROW_NUMBER() OVER (PARTITION BY products.brand_id) = 1 THEN (SELECT json_object('id', ib.id, 'slug', ib.slug, 'name_ar', ib.name_ar, 'name_en', ib.name_en, 'name_ckb', ib.name_ckb) FROM brands ib WHERE ib.id = products.brand_id) END AS brand_info"
    );
  }
  // R1's shelf order (sellable first), made TOTAL by the id: two requests for two pages walk one order.
  const keysSql =
    o.whereSql.replace(o.selectList, `SELECT ${keyCols.join(', ')} FROM products`) +
    ' ORDER BY sellable_now DESC, products.display_order ASC, products.created_at DESC, products.id ASC LIMIT ?';
  const keysParams = [...selectParams, ...o.whereParams, keysCap + 1];
  const { results: fetchedKeys } = await runListed(db, keysSql, (q) => db.prepare(q).bind(...keysParams).all<ListingKeyRow>());
  const keysOverflow = fetchedKeys.length > keysCap;
  const walked = keysOverflow ? fetchedKeys.slice(0, keysCap) : fetchedKeys;
  // Judged before the head, the counts and the order are chosen: a product the words leave out takes no place.
  const keys = keep ? walked.filter((k) => keep(k as unknown as Record<string, unknown>)) : walked;

  const sellable = (k: ListingKeyRow) => sellableNowOf(k as unknown as Record<string, unknown>);
  const all = keys.map((key, rank) => ({ key, rank, id: String(key.id), sellable: sellable(key) }));
  const brandSlugOf = (k: ListingKeyRow) => (typeof k.brand_slug === 'string' && k.brand_slug ? k.brand_slug : null);
  // «يناسب طابعة» without facets was applied IN SQL — the same predicate as the in-memory one — so every
  // candidate fits one of the chosen printers. With facets the keys' flag says it.
  const keyedFits = !wantsFacets && state.fits.length > 0 ? state.fits : [];
  const filterFitsOf = (c: (typeof all)[number]): string[] =>
    fitsFlagged ? (Number(c.key.fits_chosen) === 1 ? state.fits : []) : keyedFits;
  // Every candidate's keyed item, made ONCE (its spec sheet parsed once), in the shelf order.
  const keyedItems = all.map((c) => keyedListingItem(c.key, c.rank, brandSlugOf(c.key), filterFitsOf(c)));
  // The candidates the stored-key filters keep — decided from the keys, wherever those filters ran.
  const passing = new Set(applyFilters(keyedItems, storedKeyFilters(state)).map((i) => i.id));

  // THE HEAD: the first sellable candidates, in the shelf order, that pass the stored-key filters.
  const head = new Set<string>();
  let sellablePassing = 0;
  // THE COUNTS' SET: the first sellable candidates of the whole scope (every brand, every printer).
  const counted = new Set<string>();
  let sellableAll = 0;
  for (const c of all) {
    if (!c.sellable) continue;
    sellableAll += 1;
    if (wantsFacets && counted.size < candidateCap) counted.add(c.id);
    if (!orderResolved || !passing.has(c.id)) continue;
    sellablePassing += 1;
    if (head.size < candidateCap) head.add(c.id);
  }
  // Every counted candidate that passes the stored-key filters is in the head (it has fewer sellable
  // passing ones before it than the cap), so resolving the counted ones moves no order.
  const resolvedSet = new Set([...head, ...counted]);
  const partialOrder = sellablePassing > head.size;
  const partialCounts = wantsFacets && (sellableAll > resolvedSet.size || keysOverflow);

  /**
   * THE ORDER AND THE PAGE, FROM THE KEYS. A stored-key order is the whole
   * order (sorted once, and the answer's own list). Under a resolved one the
   * head comes first however it sorts or filters; then, in the shelf order, the
   * sellable candidates past it and the catalog-only ones — which a resolved
   * filter leaves out (R3).
   */
  let keyedOrder: ListingItem[] | null = null;
  let foreseen: string[];
  if (!orderResolved) {
    keyedOrder = sortItems(
      keyedItems.filter((i) => passing.has(i.id)),
      state.sort,
      false
    );
    foreseen = keyedOrder.slice(offset, offset + limit).map((i) => i.id);
  } else if (resolvedFilter || gated) {
    // Only head rows can be on the page, and every head row is resolved anyway.
    foreseen = [];
  } else {
    const tail = keyedItems.filter((i) => passing.has(i.id) && !head.has(i.id));
    foreseen = tail.slice(Math.max(0, offset - head.size), Math.max(0, offset + limit - head.size)).map((i) => i.id);
  }

  const byId = new Map(all.map((c) => [c.id, c] as const));
  type Resolved = Map<string, { row: Record<string, unknown>; card: Record<string, unknown> }>;
  // The row read: every column but the long text no card carries, once the columns are known.
  const learned = cardRowColumns(db);
  const rowSelect = learned ? `SELECT ${learned}, ${optimisticSellableFlag(db)} AS sellable_now FROM products` : o.selectList;
  const resolveIds = (ids: string[]): Promise<Resolved> =>
    ids.length === 0
      ? Promise.resolve(new Map())
      : listedCards(
          db,
          ids.map((id) => byId.get(id)!.key),
          runListed(db, `${rowSelect} WHERE products.id IN (SELECT value FROM json_each(?)) AND ${o.listedScope}`, (q) =>
            db.prepare(q).bind(JSON.stringify(ids)).all<Record<string, unknown>>()
          ).then((r) => {
            const rows = r.results ?? [];
            if (!learned) learnProductColumns(db, rows[0]);
            return rows;
          }),
          o.ctxPromise,
          o.idxPromise
        );

  // READ 2: the resolve and (with facets) every candidate's printers, side by side.
  const [resolved, fitsByProduct] = await Promise.all([
    resolveIds([...new Set([...resolvedSet, ...foreseen])]),
    wantsFacets ? activeFitsFor(db, all.map((c) => c.id)) : Promise.resolve(new Map<string, FitPrinter[]>()),
  ]);
  const fitsOf = (id: string) => (wantsFacets ? (fitsByProduct.get(id) ?? []).map((p) => p.slug) : keyedFits);

  /**
   * What the resolved order and the counts read: a resolved candidate is its
   * resolved item; every other one is exact from its keys for what this request
   * reads (with facets, with the printers it really fits, for their counts). A
   * row that left between the two reads (an admin hid it, a composition stopped
   * selling) is not listed: the row read asks `listedScope` again, so it has no
   * row and no card — and a page it was on comes back one card short (the
   * client pages from the server's cursor).
   */
  let items: ListingItem[] = [];
  if (orderResolved || wantsFacets) {
    all.forEach((c, i) => {
      if (resolvedSet.has(c.id)) {
        const r = resolved.get(c.id);
        if (r && (!gated || offerLoweredCard(r.card))) items.push(listingItemOf(r.row, r.card, c.rank, brandSlugOf(c.key), fitsOf(c.id)));
      } else if (!gated) {
        // The offers gate lists only what it proved on a resolved card; a candidate past the cap is said by `partial_order`.
        items.push(wantsFacets ? { ...keyedItems[i], fits: fitsOf(c.id) } : keyedItems[i]);
      }
    });
  }
  // «العروض»: the occasions on this viewer's sales (the chips), then the chosen one.
  const occasions = gated ? occasionCounts(items) : null;
  if (gated && o.offerGate!.occasion !== null) items = items.filter((i) => cardOccasionKey(i.card) === o.offerGate!.occasion);

  const brands = new Map<string, BrandInfo>();
  if (wantsFacets) {
    // Every walked row: a brand's one row carrying its names may be a product the words left out.
    for (const k of walked) {
      const b = safeParse<BrandInfo | null>(typeof k.brand_info === 'string' ? k.brand_info : 'null', null);
      if (b && typeof b.id === 'string') brands.set(b.id, b);
    }
  }
  const printers = new Map<string, PrinterInfo>();
  for (const list of fitsByProduct.values()) {
    for (const p of list) {
      if (!printers.has(p.slug)) printers.set(p.slug, { id: p.id, slug: p.slug, name_ar: p.name_ar, name_en: p.name_en, name_ckb: p.name_ckb });
    }
  }
  // A stored-key order is the keys' order, already sorted — never sorted a second time.
  let listed: ListingItem[];
  let facets: FacetSet | undefined;
  if (keyedOrder) {
    listed = keyedOrder;
    if (wantsFacets) facets = facetCounts(items, state, brands, printers);
  } else {
    const run = runListing(items, state, { facets: wantsFacets, brands, printers });
    listed = run.items;
    facets = run.facets;
  }
  const page = listed.slice(offset, offset + limit);

  // Only when the page was not foreseen: its cards not resolved yet, in a third wave.
  const pageCards: Resolved = new Map();
  for (const i of page) {
    const r = resolved.get(i.id);
    if (r) pageCards.set(i.id, r);
  }
  const missing = page.map((i) => i.id).filter((id) => !pageCards.has(id));
  if (missing.length) for (const [id, r] of await resolveIds(missing)) pageCards.set(id, r);

  const products = page.map((i) => pageCards.get(i.id)?.card).filter((c): c is Record<string, unknown> => !!c);
  return {
    body: {
      ...o.categoryField,
      products,
      total: listed.length,
      // The LIST is not exact: a partial price/stock order or filter, or candidates past the keys' cap.
      truncated: partialOrder || keysOverflow,
      partial_order: partialOrder,
      cut_off: keysOverflow,
      has_more: offset + page.length < listed.length,
      sort: state.sort,
      ...(facets ? { facets, partial_counts: partialCounts } : {}),
      ...(occasions ? { occasions } : {}),
    },
    rows: new Map([...pageCards].map(([id, r]) => [id, r.row] as const)),
  };
}

/** The card shows a live sale that lowered this viewer's «from» (`price_source: 'offer'`, the same rule as its strike). */
function offerLoweredCard(card: Record<string, unknown>): boolean {
  const o = card.offer as { price_source?: unknown } | null | undefined;
  return !!o && o.price_source === 'offer';
}

/** The occasion key a card's offer block names ('' = a sale with none). */
function cardOccasionKey(card: Record<string, unknown>): string {
  const o = card.offer as { badge?: unknown } | null | undefined;
  return o && typeof o.badge === 'string' ? o.badge : '';
}

/**
 * THE OCCASIONS ON THE LISTED SALES, for «العروض»'s chips: each key with how many cards carry it, in the
 * presets' order (the owner's own names last, as one 'custom' entry that carries the name when they all
 * share one). A sale with no occasion is in «الكل» only.
 */
function occasionCounts(items: readonly ListingItem[]): Array<{ key: string; count: number; badge_text?: OccasionName }> {
  const counts = new Map<string, number>();
  const customNames = new Map<string, OccasionName>();
  for (const i of items) {
    const key = cardOccasionKey(i.card);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (key === 'custom') {
      const name = (i.card.offer as { badge_text?: OccasionName } | undefined)?.badge_text;
      if (name?.ar) customNames.set(name.ar, name);
    }
  }
  return OFFER_OCCASION_KEYS.filter((k) => counts.has(k)).map((k) => ({
    key: k,
    count: counts.get(k)!,
    ...(k === 'custom' && customNames.size === 1 ? { badge_text: [...customNames.values()][0]! } : {}),
  }));
}

export async function listCatalogProducts(
  db: D1Database,
  q: Record<string, string>,
  ctxPromise: Promise<PricingCtx>,
  opts: {
    withTotal?: boolean;
    /**
     * TESTS ONLY — the caps at a size a test can seed (`LISTING_CANDIDATE_CAP`,
     * `LISTING_KEYS_CAP`); no request reaches them.
     */
    caps?: { candidates?: number; keys?: number };
  } = {}
): Promise<CatalogListing> {
  const typed = str(q.search, 'search', { max: 100, required: false });
  /**
   * THE WORDS AS CONSTRAINTS (smart search 1.6, `nl=1`; @levonis/catalog/nlQuery). «فلامنت اسود
   * اقل من 30 الف» searches «فلامنت» under a black colour and a price of at most 30,000; «طابعة بدون
   * AMS» searches «طابعة» and leaves out every AMS and combo. Price, sale, spool and diameter join
   * the listing state (an explicit URL value wins); colours, materials and exclusions are judged
   * per product before the listing step (`nlKeep`). Without `nl=1` the search is exactly as before, and
   * so it is with `nl=1` when nothing applied (the precision rule, docs/SEARCH.md §4e: a bare number, a
   * dollar bound with no shop rate, a chip the URL already sets). Deterministic code only: no model is asked.
   */
  const parsedNl: NlQuery | null = q.nl === '1' && typed ? parseNlQuery(typed) : null;
  // A slug as long as /api/catalog/:slug takes (80): the admin's taxonomy
  // slugs reach 63 (slugify's 60 + uniqueSlug's "-2"…"-50").
  const category = str(q.category, 'category', { max: 80, required: false });
  const type = str(q.type, 'type', { max: 20, required: false }); // 'bundle' | 'discounted' | 'featured' | 'offers'
  /**
   * «العروض» BY OCCASION (`type=offers`): a preset key or 'custom'. A value no occasion has lists nothing —
   * an honest empty answer for a stale link, never the whole catalogue.
   */
  const occasionParam = type === 'offers' ? str(q.occasion, 'occasion', { max: 32, required: false }) : '';
  const occasion = occasionParam ? (isOfferOccasionKey(occasionParam) ? occasionParam : '!') : null;
  const limit = int(q.limit, 'limit', { min: 1, max: 50, def: 20 });
  /**
   * `offset` is the paging parameter. `page` (1-based) is read only when no
   * `offset` was sent — «?brand=bambu-lab&page=3» is what a person types, and it
   * was silently ignored. Both land on the same depth bound (10,000).
   */
  const offset =
    (q.offset === undefined || q.offset === '') && q.page !== undefined && q.page !== ''
      ? Math.min(10_000, (int(q.page, 'page', { min: 1, max: 10_001, def: 1 }) - 1) * limit)
      : int(q.offset, 'offset', { min: 0, max: 10_000, def: 0 });

  /**
   * THE SPECIALISED LISTING (catalog discovery S1). Parsed by the one grammar
   * the page writes its URL with (@levonis/catalog/discovery); an unknown value
   * is dropped there, never thrown. `listing` is false for every request that
   * existed before it, and those keep the exact path below.
   */
  let listingState = parseListingParams((k) => (k === 'search' ? typed : q[k]), 'api');
  /**
   * What the words narrowed, as data for the search chips (smart search 1.7
   * says it in ar, en and ckb). Each chip carries `drop`: the search text with
   * that chip's words taken out, which is what removing the chip puts in the
   * field, so a removed chip is just another search.
   */
  let nlField: { understood?: { text: string; chips: Array<NlChip & { drop: string }> } } = {};
  /** The words as constraints when they narrowed something; null when nothing applied, and the request is the plain one. */
  let nl: NlQuery | null = null;
  if (parsedNl) {
    // A dollar bound («اقل من 5 ورقات», "under $500") is converted at the shop rate; without one it is not applied.
    const usdIqd = parsedNl.price?.currency === 'USD' ? ((await getPublicDisplayRate(db)).exchangeRate ?? null) : null;
    const applied = nlApply(listingState, parsedNl, { usdIqd });
    // Nothing applied: the typed search, said back with no chips.
    nlField = { understood: { text: typed, chips: [] } };
    if (applied.understood.length) {
      const words = parsedNl;
      nl = words;
      listingState = applied.state;
      nlField = { understood: { text: words.text, chips: applied.understood.map((c) => ({ ...c, drop: words.without[nlChipKey(c)] ?? words.text })) } };
    }
  }
  const search = nl ? nl.text : typed;
  const nlKeep = nl && nlJudgesProducts(nl) ? (row: Record<string, unknown>) => nlKeeps(nl, nlProductOf(row)) : null;
  /**
   * `nl=1` takes the listing path only when the words narrowed something: a chip joined the listing
   * state or a product is judged (`nlKeep`). A search they understood nothing in («pla» while it is
   * typed, a product name) keeps the plain read, a page of rows priced, exactly as without `nl=1`.
   */
  // «العروض» (`type=offers`) is always a listing: its card gate pages in memory, after the resolve.
  const listing =
    (nlField.understood?.chips.length ?? 0) > 0 || nlKeep !== null || LISTING_PARAM_KEYS.some((k) => q[k] !== undefined) || type === 'offers';
  const wantsFacets = q.facets === '1';
  // The taxonomy index: card `compare_type` and the category's `path`. Memoised
  // per isolate (catalogPresentation.ts), so this is usually free.
  const idxPromise = catalogIndexFor(db);
  idxPromise.catch(() => {});

  /**
   * STARTED BY THE CALLER, before this runs, because `type=discounted` now BUILDS ITS WHERE
   * CLAUSE out of the membership rules this carries (`discountedWhere`), and
   * that clause has to exist before the ORDER BY and the LIMIT are appended.
   *
   * Moving it up costs nothing and saves a round trip: it runs alongside the
   * category probe and the search-index read below — both of which this route
   * already awaited before touching `pricingCtx` — so by the time the filter
   * block needs it, it is almost always resolved. Every other listing awaits it
   * exactly where it always did, in the wave with the main statement, and its
   * behaviour is unchanged.
   *
   * THE `catch` IS NOT DECORATION. The search branch below RETURNS from inside
   * itself when the index matches nothing, leaving this promise in flight; a
   * rejection with no handler attached surfaces as an unhandled rejection on
   * the isolate rather than as this request's error. The handler discards
   * nothing — every path that needs the value still awaits the promise itself
   * and still sees the rejection.
   */
  ctxPromise.catch(() => {});

  /**
   * WHAT THE CUSTOMER IS LOOKING AT, NOT WHICH ROW WE FILTERED ON.
   *
   * The storefront heading read «الفئة: cat_printers_fdm» — the owner reported
   * it from their phone, with a screenshot. The page had no honest
   * alternative: this listing echoed nothing about the category, so the only
   * string it could print was the URL parameter.
   *
   * WHY THE CLIENT CANNOT LOOK IT UP ITSELF. The only public source of catalog
   * names is /api/home's tree, and that tree is deliberately partial —
   * `homeCategoryTree` caps at 12 roots and 8 children, drops every catalog
   * whose roll-up count is zero, excludes inactive ones and dedupes by display
   * name (worker/lib/catalogMembership.ts). A perfectly valid deep link can
   * therefore name a catalog that list does not contain, and a client-side
   * lookup would be right most of the time and silently wrong on exactly the
   * links nobody tests.
   *
   * WHY IT IS RESOLVED HERE, twenty lines early. The search branch below
   * returns from inside itself when the index matches nothing, long before the
   * category clause. Resolving at the bottom would answer a
   * `?search=…&category=…` request with the field missing — a fix that works
   * on three links out of four is the kind that gets reported again.
   *
   * ONE PROBE ON A PRIMARY KEY (or on the UNIQUE `slug`) returning one short
   * row is the whole cost. `active` is deliberately NOT filtered:
   * `catalogSubtreeFilter` does not check it either, so a deactivated catalog
   * still lists its products, and an unnamed heading over a full grid is worse
   * than the name.
   */
  let categoryRef: ResolvedCategoryRow | null = null;
  if (category) {
    categoryRef =
      (await db.prepare(
        // `id` first in the tiebreak: the id is the identifier this API
        // documents, and accepting the slug as well is what makes a
        // hand-typed /products?category=fdm-printers work.
        'SELECT id, slug, name_ar, name_en, name_ckb FROM catalogs WHERE id = ?1 OR slug = ?1 ORDER BY (id = ?1) DESC LIMIT 1'
      )
        .bind(category)
        .first<ResolvedCategoryRow>()) ?? null;
    // A SLUG THE ADMIN RENAMED AWAY FROM (0136, owner Q11) still names its
    // section, so an old shared link keeps listing and can be replaced to the
    // new path. Only consulted when nothing live matched.
    if (!categoryRef) {
      const retired = await catalogIdForRetiredSlug(db, category);
      if (retired) {
        categoryRef =
          (await db.prepare('SELECT id, slug, name_ar, name_en, name_ckb FROM catalogs WHERE id = ?')
            .bind(retired)
            .first<ResolvedCategoryRow>()) ?? null;
      }
    }
    /**
     * WHERE THIS CATALOG LIVES NOW — `/categories/printers/fdm-printers` — so
     * the storefront can `replace` an old `/products?category=` link with the
     * canonical category URL (docs/ux/CATALOG_DISCOVERY.md §2 «Routes»).
     */
    if (categoryRef) {
      const idx = await idxPromise.catch(() => null);
      if (idx?.byId.has(categoryRef.id)) categoryRef = { ...categoryRef, path: idx.path(categoryRef.id) };
    }
  }
  /**
   * ABSENT vs NULL, because they are different facts and the heading renders
   * them differently: no key at all means "no filter was applied", and an
   * explicit null means "a filter was applied and it names no catalog we can
   * put a word to". The second is a SUPPORTED live state, not an error —
   * `products.subcategory_id` still holds free-text tokens from before the
   * taxonomy existed, and tests/homeCategories.test.ts pins that those rows
   * keep listing.
   */
  const categoryField = category ? { category: categoryRef } : {};

  /**
   * VISIBLE to customers, with each row's SELLABLE flag (worker/lib/listing.ts;
   * DECISIONS row 240) — optimistic, no probe: the first screen's wave count
   * stands. A catalog-only product is listed with no price; a composition only
   * while sellable (default D6). The commercial lists — discounted, featured,
   * bundles — are SELLABLE only. The count below rewrites the SELECT list.
   */
  const commercialList = type === 'discounted' || type === 'featured' || type === 'bundle' || type === 'offers';
  const selectList = `SELECT *, ${optimisticSellableFlag(db)} AS sellable_now FROM products`;
  /** Who may be listed at all — the paged listing's row read asks it again (`pagedListing`). */
  const listedScope = commercialList
    ? optimisticSellable(db)
    : `${optimisticVisible(db)} AND (products.composition = '' OR ${optimisticSellable(db)})`;
  let sql = `${selectList} WHERE ${listedScope}`;
  const params: unknown[] = [];
  /**
   * THE SEARCH THAT COULD NOT FIND THIS SHOP'S OWN FLAGSHIP.
   *
   * This was `name LIKE '%q%' OR name_ar LIKE '%q%' OR name_ku LIKE '%q%' OR
   * description LIKE '%q%'` — four unindexed substring scans, no tokenisation,
   * no ranking. A customer typing «بامبو» or «بمبو» or «اكس تو دي» or «طابعه»
   * got nothing, because none of those is a substring of "Bambu Lab X2D
   * Combo". The owner's brief was «مهما كتب يظهر الذي يريده».
   *
   * It is an INDEX now — see worker/lib/search/ for the whole design: Arabic
   * normalisation, romanisation so «بامبو» and "bambu" meet, a dictionary the
   * owner can extend for «طابعة» → printer, bounded typo tolerance, and
   * weighted ranking. The engine returns ids, best first; this route keeps
   * that order and resolves them through the same pricing path every other
   * listing uses, so a search result can never quote a price the product page
   * does not.
   *
   * A SEARCH THAT MATCHES NOTHING RETURNS NOTHING. There is no substring
   * fallback: one would quietly hand back whatever happened to contain the
   * letters, which is how a search engine starts showing people things they
   * did not ask for. An honest empty state is the better answer.
   *
   * DEGRADES TO THE OLD BEHAVIOUR while migration 0089 has not been applied:
   * a missing `search_tokens` TABLE genuinely holds no postings, which is the
   * sanctioned reading in worker/lib/membershipBenefits.ts — and answering
   * "no results" for every search on a shop that is mid-deploy would be worse
   * than the substring scan it replaces, so that one case falls back.
   */
  let searchOrder: string[] | null = null;
  /** What the identifier lane answered for this search (null: no search, no 0206, or the lane failed). */
  let identity: IdentifierAnswer | null = null;
  /**
   * WHETHER THE SHOPPER IS STILL TYPING THE LAST WORD. `str()` trims, so the
   * one signal that says "that word is finished" — a trailing space — is read
   * off the raw parameter. "hot" is still on its way to "Hotend"; "hot " is
   * the word hot. See `completing` in worker/lib/search/index.ts.
   */
  const rawSearch = typeof q.search === 'string' ? q.search : '';
  // A last word the words turned into a constraint is finished: nothing to complete.
  const typingLastWord = !/\s$/u.test(rawSearch) && !nl?.tailConsumed;
  if (search) {
    /**
     * HIDDEN PRODUCTS TAKE NO RANKING SLOT (docs/SEARCH.md). The engine
     * ranks every product it indexed, and this route's WHERE drops the ones a
     * shopper may not see — so a hidden product in the top 200 cost a visible
     * one its place. When more than 200 match, the engine asks this which of
     * its best 600 are listed (the same `listedScope` as the read below), and
     * cuts to 200 after.
     */
    const listedIds = async (ids: string[]): Promise<ReadonlySet<string>> => {
      const { results } = await runListed(db, `SELECT id FROM products WHERE ${listedScope} AND id IN (SELECT value FROM json_each(?))`, (q) =>
        db.prepare(q).bind(JSON.stringify(ids)).all<{ id: string }>()
      );
      return new Set((results ?? []).map((r) => String(r.id)));
    };
    /**
     * THE SECOND PASS (worker/lib/search/rank.ts): what each of the best 600
     * IS — its names, a printer or not, on the shelf or not — read for the
     * listed ones only, so it is the visibility cut as well. «a1» answered
     * with a hundred spare parts before the A1 printer, because every one of
     * them carries «A1» in its name. One read per search, on primary keys.
     *
     * ON THE SHELF is the cheap reading of the card's `direct_stock_available`
     * (`directStockAvailable`, which needs every relation row): a direct-sale
     * product, sellable now, with a positive remainder at any active stock
     * level. It decides an ORDER, never what a card says.
     */
    const rankFacts = async (ids: string[]): Promise<ReadonlyMap<string, RankFacts>> => {
      const shelf = (t: string, alias: string) =>
        `EXISTS (SELECT 1 FROM ${t} ${alias} WHERE ${alias}.product_id = products.id AND ${alias}.active = 1 AND ${alias}.stock > ${alias}.reserved)`;
      const [{ results }, idx] = await Promise.all([
        runListed(
          db,
          `SELECT id, name, name_ar, name_ku, template_family, category_id, sub_category_id, selling_type, sale_types,
                  ${optimisticSellableFlag(db)} AS sellable_now,
                  (COALESCE(products.stock, 0) - COALESCE(products.stock_reserved, 0) > 0
                    OR ${shelf('product_option_values', 'v')} OR ${shelf('product_colors', 'c')} OR ${shelf('product_variants', 'pv')}) AS on_shelf
             FROM products WHERE ${listedScope} AND id IN (SELECT value FROM json_each(?))`,
          (q) => db.prepare(q).bind(JSON.stringify(ids)).all<Record<string, unknown>>()
        ),
        idxPromise.catch(() => null),
      ]);
      const out = new Map<string, RankFacts>();
      for (const r of results ?? []) {
        const saleTypes = jsonStrings(r.sale_types);
        const direct = saleTypes.includes('direct_sale') || (saleTypes.length === 0 && r.selling_type === 'direct_sale');
        const sellable = Number(r.sellable_now) === 1;
        out.set(String(r.id), {
          names: [r.name, r.name_ar, r.name_ku].filter((n): n is string => typeof n === 'string'),
          printer: idx ? productTypeOf(r, idx) === 'printer' : false,
          stock: !sellable ? 'unavailable' : direct && Number(r.on_shelf) === 1 ? 'in_stock' : 'orderable',
        });
      }
      return out;
    };
    /**
     * THE IDENTIFIER LANE (worker/lib/search/identifiers.ts, migration 0206),
     * beside the ranked search and in the same wave: a code typed whole —
     * «10101», «FAP035», a SKU — is answered EXACTLY. Its products head the
     * list (`exact`), the selection it names rides along (`matched`, the
     * colour or option value the page opens on), and a code-like chunk that
     * no product the shopper may see carries is said so (`exact_miss`). A
     * database without 0206, or a lane that fails, says nothing either way:
     * the ranked search answers alone, as before.
     */
    const [hits, ident] = await Promise.all([
      degradeIfSchemaMissing(
        'search index (migration 0089)',
        () => searchProducts(db, search, { limit: SEARCH_RESULT_LIMIT, completeLast: typingLastWord, visible: listedIds, facts: rankFacts }),
        null as { ids: string[]; indexReady: boolean } | null
      ),
      // A missing 0206 is answered null inside the lane without throwing; anything that reaches here
      // is a real failure (a statement D1 refused), logged so a silently lost `exact` can be found.
      resolveIdentifier(db, search, { typing: typingLastWord, visible: listedIds }).catch((e: unknown) => {
        console.error('search identifier lane failed:', e instanceof Error ? e.message : String(e));
        return null;
      }),
    ]);
    identity = ident;
    const exactIds = [...new Set((ident?.exact ?? []).map((h) => h.product_id))];
    // A missing TABLE, or a table that exists and is still empty because the
    // backfill has not caught up — both mean "the index cannot answer yet",
    // and both fall back rather than telling every shopper there is nothing.
    if (hits === null || !hits.indexReady) {
      const like = likePattern(search);
      if (exactIds.length > 0) {
        sql += ` AND ((${sqlLikeClause(['name', 'name_ar', 'name_ku', 'description'])}) OR id IN (SELECT value FROM json_each(?)))`;
        params.push(like, like, like, like, JSON.stringify(exactIds));
      } else {
        sql += ` AND (${sqlLikeClause(['name', 'name_ar', 'name_ku', 'description'])})`;
        params.push(like, like, like, like);
      }
    } else if (exactIds.length === 0 && (hits.ids.length === 0 || (ident?.miss.length && isKitNumber(search)))) {
      // For an unknown kit number, matching only its digits can suggest an
      // unrelated part. Keep the explicit miss and invite a photo instead.
      // The category block rides this exit as well — see the note above.
      return { body: {
        products: [],
        ...categoryField,
        ...identifierFields(ident, []),
        ...nlField,
        ...(listing ? { total: 0, truncated: false, partial_order: false, cut_off: false, has_more: false, sort: listingState.sort } : {}),
      }, rows: new Map() };
    } else if (exactIds.length > 0) {
      // The exact answers first, in the order their codes were typed; then the ranking, without them —
      // unless the query was nothing but codes, all carried: then the exact answer is the whole answer,
      // with the products that write the code in their own text after it (`spelled`, in the ranking's
      // order). Only the near matches — the cutting mats one character away — are left out.
      const exactSet = new Set(exactIds);
      if (isKitNumber(search) && ident?.exact.some(hit => hit.scope.kind !== 'product')) {
        // A whole option number names its listing, even when unrelated
        // descriptions mention the same letters and size separately.
        searchOrder = exactIds;
      } else if (ident?.whole) {
        const spelled = new Set(ident.spelled.filter((id) => !exactSet.has(id)));
        const ranked = hits.ids.filter((id) => spelled.has(id));
        const rankedSet = new Set(ranked);
        searchOrder = [...exactIds, ...ranked, ...[...spelled].filter((id) => !rankedSet.has(id))];
      } else {
        searchOrder = [...exactIds, ...hits.ids.filter((id) => !exactSet.has(id))];
      }
      sql += ' AND id IN (SELECT value FROM json_each(?))';
      params.push(JSON.stringify(searchOrder));
    } else {
      /**
       * ONE BOUND PARAMETER FOR THE WHOLE HIT LIST — and the same again for
       * the ORDER BY below.
       *
       * This bound every id twice, once here and once in the `CASE` that keeps
       * the ranking, and the engine returns up to 200 ids. D1 refuses a
       * statement with more than 100 bound parameters, so any search that
       * ranked fifty products or more — «H», a brand the home tiles link to,
       * "hotend" on a real catalogue — answered 500 and the page showed its
       * error card instead of results. node:sqlite allows 32766, which is why
       * nothing in the suite noticed. `json_each` keeps the count constant
       * however many products match.
       */
      searchOrder = hits.ids;
      sql += ' AND id IN (SELECT value FROM json_each(?))';
      params.push(JSON.stringify(hits.ids));
    }
  }
  if (category) {
    /**
     * A CATEGORY MEANS THAT CATALOG AND EVERYTHING UNDER IT.
     *
     * This used to be `subcategory_id = ? OR id IN (SELECT product_id FROM
     * product_catalogs WHERE catalog_id = ?)`, which missed both halves of the
     * membership relation: the classification columns the product form
     * actually writes, and every descendant catalog. Tapping "Printers" — the
     * main section the owner put three products under — listed nothing,
     * because the products are classified under "FDM Printers" and the
     * placement table was empty. See worker/lib/catalogMembership.ts.
     */
    /**
     * The RESOLVED id when the parameter named a catalog, the parameter itself
     * when it did not. The fallback is not padding: a pre-taxonomy free-text
     * `products.subcategory_id` token has no `catalogs` row at all and those
     * products must keep listing. Binding the resolved id is also what makes
     * accepting a SLUG safe — otherwise the slug would name a heading over a
     * grid the subtree filter left empty.
     */
    const subtree = catalogSubtreeFilter(categoryRef?.id ?? category, 'products');
    sql += ` AND ${subtree.sql}`;
    params.push(...subtree.params);
  }
  /**
   * COMPOSITION ROWS ARE NOT ORDINARY CATALOGUE PRODUCTS (§10).
   *
   * A bundle's `products.stock` is NULL for ever and its availability is
   * computed from its members, so listing one beside real products would put a
   * card on the grid whose stock question this endpoint cannot answer — and
   * `saleAvailability` deliberately fails CLOSED for it (§2.4), so it would
   * read as permanently unavailable. The default listing therefore excludes
   * them, `type=bundle` FLIPS the filter to show only them, and a SEARCH still
   * finds them on purpose: someone typing the bundle's name is looking for the
   * bundle, and the card links to /bundles/<slug> where it can be bought.
   */
  if (type === 'bundle') {
    // The existing multi-valued filter, unchanged — a composition row is pinned
    // to selling_type 'bundle' with 'bundle' at sale_types[0] (§1.2), so it
    // matches without a second clause, and a legacy row that carried the token
    // before this feature keeps matching too.
    sql += " AND (selling_type = 'bundle' OR EXISTS (SELECT 1 FROM json_each(products.sale_types) st WHERE st.value = 'bundle'))";
  } else if (!search) {
    sql += " AND composition = ''";
  }
  if (type === 'preorder') {
    sql += " AND (selling_type = 'pre_order' OR EXISTS (SELECT 1 FROM json_each(products.sale_types) st WHERE st.value = 'pre_order'))";
  }
  /**
   * 'discounted' used to mean "has a compare-at price above the selling
   * price". Compare-at was retired in §4, and the replacement — "a TYPED tier
   * price below the regular one" — went stale in its turn at migration 0074,
   * when a membership discount became a RULE the owner writes once instead of
   * a number typed on every product. Both readings are true at once now, and
   * `discountedWhere` is the single place that says so, shared with the home
   * page's «المخفَّضة» strip so the strip and this listing behind its «عرض
   * الكل» cannot drift apart again.
   */
  if (type === 'discounted') {
    const reach = discountedWhere(await ctxPromise, { offersAt: new Date().toISOString() });
    sql += ` AND ${reach.sql}`;
    params.push(...reach.params);
  }
  /**
   * «العروض» (/offers, DECISIONS row 294): every ordinary product a LIVE, active, PRICED, unsuspended sale
   * reaches — narrowed IN SQL (`LIVE_PRICED_OFFER`, the same predicate as `type=discounted`'s offer half),
   * so the candidate cap walks sales only and the whole catalogue can never push one out. The card gate
   * (`pagedListing`'s `offerGate`) then keeps the cards whose sale lowers this viewer's «from»: a
   * members-only sale lists for the members it covers, never for a guest.
   */
  if (type === 'offers') {
    const at = new Date().toISOString();
    sql += ` AND products.composition = '' AND ${LIVE_PRICED_OFFER}`;
    params.push(at, at);
  }
  if (type === 'featured') sql += ' AND is_featured = 1';
  /**
   * BRAND NARROWS IN SQL — as ONE bound parameter however many brands are
   * ticked (json_each), so the statement stays far under D1's 100 — but only
   * when no facet counts were asked for: the brand facet's own counts must see
   * the other brands (disjunctive), so with `facets=1` the brand filter is
   * applied in memory like every other one. Memory always re-applies it, so the
   * two paths cannot disagree.
   */
  if (listing && !wantsFacets && listingState.brands.length) {
    sql += ' AND brand_id IN (SELECT b.id FROM brands b WHERE b.slug IN (SELECT value FROM json_each(?)))';
    params.push(JSON.stringify(listingState.brands));
  }
  /**
   * «يناسب طابعة» (0148) NARROWS IN SQL on the same terms as the brand: one
   * bound list, and only when no counts were asked for. It matters more here
   * than for a brand — a printer page's shelf asks for its parts across the
   * whole catalogue, and a 300-candidate cap applied BEFORE the link would
   * lose parts the in-memory filter never got to see. Before 0148 the table
   * is absent: nothing can match, and the empty answer below is the truth.
   */
  if (listing && !wantsFacets && listingState.fits.length) {
    if (!(await printerFitsInstalled(db))) {
      return {
        body: { products: [], ...categoryField, ...nlField, total: 0, truncated: false, partial_order: false, cut_off: false, has_more: false, sort: listingState.sort },
        rows: new Map(),
      };
    }
    sql +=
      ' AND id IN (SELECT f.product_id FROM product_printer_fits f JOIN products pr ON pr.id = f.printer_id' +
      ` WHERE ${optimisticVisible(db, 'pr')} AND pr.slug IN (SELECT value FROM json_each(?)))`;
    params.push(JSON.stringify(listingState.fits));
  }
  /**
   * A SEARCH RESULT IS ORDERED BY RELEVANCE, NOT BY THE SHELF ORDER.
   *
   * `IN (...)` has no order at all, and `display_order` is the merchandiser's
   * order — right for browsing a section, wrong for a query, where the whole
   * point is that the best match comes first. So a search keeps the ranking
   * the engine produced and pages through it, and everything else keeps the
   * shelf order it always had.
   */
  /**
   * THE LISTING OVER A SECTION, A BRAND OR THE WHOLE SHOP PAGES EVERY CANDIDATE
   * (`pagedListing`): its keys first, then only what it must price. A search
   * (the engine returns ≤ 200 ids, already ranked) and `type=bundle` (bundle
   * rows only) keep the one read below.
   */
  // Words judged per product (a colour, a material, an exclusion) with no search words left are judged
  // on the KEYS (`keep`): the whole scope is walked, and only the page is priced.
  if (listing && (!search || type === 'offers') && type !== 'bundle') {
    const paged = await pagedListing(db, {
      ...(type === 'offers' ? { offerGate: { occasion } } : {}),
      keep: nlKeep,
      whereSql: sql,
      whereParams: params,
      selectList,
      listedScope,
      state: listingState,
      wantsFacets,
      limit,
      offset,
      ctxPromise,
      idxPromise: idxPromise.catch(() => null),
      categoryField,
      candidateCap: opts.caps?.candidates ?? LISTING_CANDIDATE_CAP,
      keysCap: opts.caps?.keys ?? LISTING_KEYS_CAP,
    });
    return parsedNl ? { ...paged, body: { ...paged.body, ...nlField } } : paged;
  }
  // One COUNT over the same WHERE, before ORDER BY and paging are appended.
  const countSql = !listing && opts.withTotal ? sql.replace(selectList, 'SELECT COUNT(*) AS n FROM products') : null;
  const countParams = countSql ? [...params] : [];
  if (searchOrder) {
    // The id's position in the engine's ranking — `key` is the array index
    // `json_each` reports — rather than a `CASE` with one bound id per branch.
    sql += ' ORDER BY (SELECT CAST(r.key AS INTEGER) FROM json_each(?) r WHERE r.value = products.id) LIMIT ? OFFSET ?';
    params.push(JSON.stringify(searchOrder));
  } else if (search) {
    // R2 (DECISIONS row 240, default D3): a search — here the substring fallback while the index cannot
    // answer — keeps today's order whatever the price state; each card says whether it is priced.
    sql += ' ORDER BY display_order ASC, created_at DESC LIMIT ? OFFSET ?';
  } else {
    // R1 (DECISIONS row 240): browsing puts the sellable first, so the candidate cap keeps priced items.
    sql += ' ORDER BY sellable_now DESC, display_order ASC, created_at DESC LIMIT ? OFFSET ?';
  }
  // A search or a bundle listing pages in MEMORY, after the viewer's prices are
  // known, so SQL hands back the whole capped candidate set in its natural order
  // (+1 row to learn whether the cap bit).
  const candidateCap = opts.caps?.candidates ?? LISTING_CANDIDATE_CAP;
  if (listing) params.push(candidateCap + 1, 0);
  else params.push(limit, offset);

  const [{ results: fetched }, counted] = await Promise.all([
    runListed(db, sql, (q) => db.prepare(q).bind(...params).all<Record<string, unknown>>()),
    countSql ? runListed(db, countSql, (q) => db.prepare(q).bind(...countParams).first<{ n: number }>()) : Promise.resolve(null),
  ]);
  learnProductColumns(db, fetched[0]);
  const truncated = listing && fetched.length > candidateCap;
  const capped = truncated ? fetched.slice(0, candidateCap) : fetched;
  // The words judged per product (`nl=1`) before anything is priced: a row they leave out costs no card,
  // and the filters, the counts and the paging below all see the same rows.
  const results = nlKeep ? capped.filter(nlKeep) : capped;
  const rowsById = new Map(results.map((r) => [String(r.id), r]));
  const resolved = await listedCards(db, results, Promise.resolve(results), ctxPromise, idxPromise.catch(() => null));
  /**
   * THE GREY COMPLETION IN THE SEARCH BOX («اقتراحات بلون رصاصي في الشريط
   * الكتابي نفسه»): the word the shopper is still typing, completed from the
   * names of the products this very answer ranked first — so the grey word
   * always names something on the list under it. Only on a search, and never
   * after a trailing space. worker/lib/search/complete.ts. On the listing path
   * it is chosen after the filters (a price the words set leaves a product
   * out, and its name must not complete the word).
   */
  const suggestionFrom = (rows: ReadonlyArray<Record<string, unknown> | undefined>) =>
    search
      ? {
          suggestion: typingLastWord
            ? suggestCompletion(
                search,
                rows.flatMap((r) => (r ? [r.name, r.name_ar, r.name_ku] : []))
              )
            : null,
        }
      : {};
  const cards = results.map((p) => resolved.get(String(p.id))!.card);
  if (!listing) {
    return { body: {
      ...categoryField,
      ...suggestionFrom(results),
      ...nlField,
      products: cards,
      ...(search ? identifierFields(identity, results.map((r) => String(r.id))) : {}),
      ...(counted ? { total: Number(counted.n) || 0 } : {}),
    }, rows: rowsById };
  }

  /**
   * THE LISTING STEP: filter, sort and count over the resolved candidates
   * (worker/lib/listingFacets.ts), then page. The brand names for the facet
   * come from ONE read keyed by a json_each list.
   */
  const brandIds = [...new Set(results.map((r) => String(r.brand_id ?? '')).filter(Boolean))];
  // Read only for what reads it: the brand facet's names, and the brand filter (by slug, in memory).
  const brandRows =
    (wantsFacets || listingState.brands.length > 0) && brandIds.length
    ? ((
        await db.prepare(
          'SELECT id, slug, name_ar, name_en, name_ckb FROM brands WHERE id IN (SELECT value FROM json_each(?))'
        )
          .bind(JSON.stringify(brandIds))
          .all<BrandInfo>()
      ).results ?? [])
    : [];
  const brands = new Map(brandRows.map((b) => [b.id, b]));
  // 0148 — each candidate's ACTIVE printers, for the «يناسب طابعة» filter and
  // its facet: one read for the whole candidate set, and none at all when the
  // request neither filters nor counts by printer (every rail and shelf).
  const fitsByProduct =
    wantsFacets || listingState.fits.length > 0
      ? await activeFitsFor(db, results.map((r) => String(r.id)))
      : new Map<string, FitPrinter[]>();
  const printers = new Map<string, PrinterInfo>();
  for (const list of fitsByProduct.values()) {
    for (const p of list) {
      if (!printers.has(p.slug)) printers.set(p.slug, { id: p.id, slug: p.slug, name_ar: p.name_ar, name_en: p.name_en, name_ckb: p.name_ckb });
    }
  }
  const items = results.map((row, i) =>
    listingItemOf(
      row,
      cards[i],
      i,
      brands.get(String(row.brand_id ?? ''))?.slug ?? null,
      (fitsByProduct.get(String(row.id)) ?? []).map((p) => p.slug)
    )
  );
  const run = runListing(items, listingState, { facets: wantsFacets, brands, printers });
  const page = run.items.slice(offset, offset + limit);
  return { body: {
    ...categoryField,
    ...suggestionFrom(run.items.map((i) => rowsById.get(i.id))),
    ...nlField,
    ...(search ? identifierFields(identity, page.map((i) => i.id)) : {}),
    products: page.map((i) => i.card),
    total: run.items.length,
    truncated,
    // A search or a bundle listing reads its candidates whole up to the cap: past it they are not listed.
    partial_order: false,
    cut_off: truncated,
    has_more: offset + page.length < run.items.length,
    sort: listingState.sort,
    ...(run.facets ? { facets: run.facets, partial_counts: truncated } : {}),
  }, rows: rowsById };
}

/**
 * One listed row as the words' per-product judge reads it (`nlKeeps`): its names in every language,
 * its spec mirror, and the names of the colours and option values it is sold in.
 */
function nlProductOf(row: Record<string, unknown>): NlProduct {
  const named = (json: unknown): string[] =>
    safeParse<unknown[]>(String(json ?? '[]'), []).flatMap((e) => {
      if (!e || typeof e !== 'object') return [];
      const rec = e as Record<string, unknown>;
      if (rec.active === false || rec.active === 0) return [];
      return ['name', 'name_en', 'name_ar', 'name_ckb', 'name_ku'].map((k) => rec[k]).filter((v): v is string => typeof v === 'string');
    });
  return {
    names: [row.name, row.name_ar, row.name_ku],
    specs: safeParse<Record<string, unknown>>(String(row.spec_fields ?? '{}'), {}),
    colours: [...named(row.colors), ...named(row.options)],
  };
}

/**
 * The query parameters that may change a listing answer — the edge cache key
 * is built from these and nothing else (worker/lib/edgePolicy.ts). Every key
 * `listCatalogProducts` reads is here; a parameter it ignores cannot mint an
 * entry.
 */
export const LISTING_CACHE_PARAMS: readonly string[] = ['search', 'category', 'type', 'limit', 'offset', 'page', 'nl', 'occasion', ...LISTING_PARAM_KEYS];

productRoutes.get('/', (c) =>
  // A GUEST'S listing is the same for every guest and is served from the
  // colo's cache (P2a); a signed-in customer's carries their membership's
  // prices and is built for them alone, exactly as before.
  anonymousCached(c, { params: LISTING_CACHE_PARAMS, perViewer: true }, async () => {
    // Started before the listing so it runs alongside the category probe and the
    // search-index read (see `listCatalogProducts`).
    const ctxPromise = pricingCtx(c);
    ctxPromise.catch(() => {});
    const { body } = await listCatalogProducts(c.env.DB, c.req.query(), ctxPromise);
    return c.json({ success: true, ...body });
  })
);

/**
 * THE PRICE FEED FOR META BUSINESS AGENT (worker/lib/priceFeed.ts): every
 * product the public catalogue lists by default, as one CSV the owner's Google
 * Sheet imports (`=IMPORTDATA(…)`) and Meta re-reads twice a day. Registered
 * before `/:slug`, which would take «price-feed.csv» for a slug.
 *
 * THE LISTING ITSELF, PAGE AFTER PAGE: `GET /api/products?limit=50&offset=…`
 * as the storefront's /products reads it and «عرض المزيد» pages it — the same
 * visibility, the same set (the shop's own products: merchants' listings are
 * `community_products`, and the default list carries no composition) and the
 * same cards. Then the direct-sale prices of what is on the shelf now
 * (`shelfDirectPrices`), the one figure the feed prints.
 *
 * A GUEST'S PRICES FOR EVERY CALLER (`pricingCtxForUser(db, null)`), so the
 * body is the same whoever asks, and the colo keeps a guest's copy under its
 * own lifetime: 15 minutes fresh, 15 more served stale while it rebuilds. No
 * catalogue write purges it; Meta reads it twice a day.
 */
export const PRICE_FEED_LIFETIME: EdgeLifetime = { maxAge: 300, sMaxAge: 900, staleWhileRevalidate: 900 };
/** The listing's own page ceiling (`limit` max 50) and deepest `offset`, and how many pages are read at once. */
const PRICE_FEED_PAGE = 50;
const PRICE_FEED_MAX_OFFSET = 10_000;
const PRICE_FEED_PAGES_AT_ONCE = 4;

productRoutes.get('/price-feed.csv', (c) =>
  anonymousCached(c, { lifetime: PRICE_FEED_LIFETIME }, async () => {
    const db = c.env.DB;
    const ctxPromise = pricingCtxForUser(db, null);
    ctxPromise.catch(() => {});
    const idxPromise = catalogIndexFor(db).catch(() => null);
    const products: PriceFeedProduct[] = [];
    const onShelf: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let done = false;
    for (let start = 0; !done && start <= PRICE_FEED_MAX_OFFSET; start += PRICE_FEED_PAGE * PRICE_FEED_PAGES_AT_ONCE) {
      const offsets = Array.from({ length: PRICE_FEED_PAGES_AT_ONCE }, (_, i) => start + i * PRICE_FEED_PAGE).filter((o) => o <= PRICE_FEED_MAX_OFFSET);
      const pages = await Promise.all(
        offsets.map((offset) => listCatalogProducts(db, { limit: String(PRICE_FEED_PAGE), offset: String(offset) }, ctxPromise))
      );
      for (const { body, rows } of pages) {
        const cards = Array.isArray(body.products) ? (body.products as Record<string, unknown>[]) : [];
        if (cards.length < PRICE_FEED_PAGE) done = true;
        for (const card of cards) {
          const id = String(card.id ?? '');
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const row = rows.get(id);
          products.push({ card, name_ar: typeof row?.name_ar === 'string' ? row.name_ar : '', shelf: [] });
          if (row && onShelfNow(card)) onShelf.push(row);
        }
      }
    }
    const [ctx, idx] = await Promise.all([ctxPromise, idxPromise]);
    const shelf = await shelfDirectPrices(db, onShelf, ctx);
    const csv = priceFeedCsv(
      products.map((p) => ({ ...p, shelf: shelf.get(String(p.card.id)) ?? [] })),
      { origin: trustedOrigin(c), categoryRanks: idx ? categoryRanks(idx.byId.values()) : new Map() }
    );
    return new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
  })
);

/**
 * THE CATALOGUE PRODUCT PAGE — what `GET /api/products/:slug` answers for an
 * ordinary (non-composition) product, as a function, shared by the storefront
 * route and the public API (worker/routes/publicApi.ts) so both describe the
 * product from the same resolver: the same price levels, the same
 * availability, the same relations. What belongs to ONE viewer — whether
 * they saved it, the `ProductViewed` event — stays in the route.
 */
export async function catalogProductDetail(
  db: D1Database,
  row: Record<string, unknown>,
  parsed: ProductDoc,
  ctxPromise: Promise<PricingCtx>,
  /**
   * `lowestSku`: also answer each option's and each colour's «from» figure on a
   * product priced per SKU (`lowestSkuLevels`) — the public API v1 asks; the
   * storefront page does not, and pays nothing for it.
   *
   * `sellable` (DECISIONS row 240): the row's SELLABLE flag (`sellable_now`).
   * Required, so no caller can forget it. Not sellable: the catalog-only body —
   * no price, no level, no mode, no availability, and the resolver never runs.
   */
  opts: { lowestSku?: boolean; sellable: boolean }
): Promise<{ ctx: PricingCtx; body: Record<string, unknown>; lowestSku?: LowestSkuLevels }> {
  // EVERYTHING THAT NEEDS ONLY THE ROW'S ID GOES OUT TOGETHER (P2a): the
  // pool membership, the offer window and the «يناسب» links used to be three
  // more awaits AFTER this wave — three dependent D1 round trips on every
  // product page, for reads that depend on nothing this wave returns.
  const productId = String(row.id);
  const printerPromise = isPrinterProduct(db, productId);
  // «خصص طابعتك» (DECISIONS row 339): answered as one flag from the shared pricing inputs (one
  // settings statement the page already spends; fresh within PRICING_INPUTS_TTL_MS). The quote reads it fresh.
  const servicesPromise = pricingInputsFor(db).then((i) => publishedFromSetting(i.settings.printerServices)).catch(() => null);
  // S-P2 (review F-33): the taxonomy says whether a trade-in credit can buy this device — memoised
  // per isolate, read beside the rest of the wave.
  const taxonomyPromise = catalogIndexFor(db).catch(() => null);
  // The maintenance shelf depends only on printer identity, not on pricing,
  // options or ratings. Its 2–3 reads used to start after that entire wave;
  // overlap them, and the shared taxonomy lookup, with the main detail work.
  const maintenancePromise = printerPromise.then(async (printer) => {
    if (!printer) return null;
    const [targets, idx] = await Promise.all([
      maintenanceFor(db, [productId]),
      catalogIndexFor(db).catch(() => null),
    ]);
    const target = targets.get(productId);
    return target ? {
      count: target.count,
      printer_slug: target.slug,
      path: idx?.byId.has(MAINTENANCE_ROOT_ID) ? `${idx.path(MAINTENANCE_ROOT_ID)}/all` : null,
    } : null;
  });
  const [ctx, brandRow, relations, isPrinter, salesBadge, ratingRow, poolMember, offer, fitsMap, maintenanceParts, translations] = await Promise.all([
    ctxPromise,
    parsed.brand_id
      ? db.prepare('SELECT id, name_ar, name_en, name_ckb FROM brands WHERE id = ? AND active = 1')
          .bind(parsed.brand_id)
          .first<{ id: string; name_ar: string; name_en: string; name_ckb: string }>()
      : Promise.resolve(null),
    // Options, colours, links, variants and images come from the TABLES.
    // Migration 0022 gave every existing product its rows, so this is the
    // single source of truth, not a second one.
    loadRelationsView(db, String(row.id), row.inventory_mode),
    // The owner's catalog flag: the page shows the printer home-delivery
    // note off it (worker/lib/printerIdentity.ts) — never off ops_policy.
    printerPromise,
    // The header's "how many have sold" tier. Joins this batch rather than
    // running after it, so the badge costs the page no extra round trip.
    salesBadgeFor(db, String(row.id)),
    // The header's score. Same aggregate the reviews tab computes, on the
    // same `status = 'published'` filter, so the two can never disagree.
    db.prepare(
      "SELECT COUNT(*) AS n, AVG(stars) AS avg_stars FROM reviews WHERE product_id = ? AND status = 'published'"
    )
      .bind(String(row.id))
      .first<{ n: number; avg_stars: number | null }>(),
    // §8.2 ROW 18. One indexed read (`idx_mystery_entries_product`), resolved
    // once per request and passed down — never once per option value or
    // colour. A product that is in no pool costs one empty query and the
    // payload is byte-identical to today's.
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(db, [productId]), new Set<string>()).then((set) => set.size > 0),
    // The SAME window has to price the display block and the per-selection
    // levels, or the page would paint an offer price on the card and a ladder
    // price the moment a variant was tapped.
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(db, [subjectOf(productId)]), EMPTY_OFFERS()).then((m) => m.get(offerKey(subjectOf(productId)))),
    // 0148 — the ACTIVE printers the admin linked (see `fits_printers` below).
    activeFitsFor(db, [productId]),
    maintenancePromise,
    // The catalogue translation memory (0196, docs/bambu-import/I18N-DESIGN.md §A.5): only for a product the
    // import wrote prose for — an ordinary product pays nothing. Empty without 0196; never fails the page.
    importedSlots(parsed.translation_meta, parsed.spec_groups) ? loadProductTranslationMap(db, productId) : Promise.resolve(EMPTY_TRANSLATIONS),
  ]);
  /**
   * The linked new product's live price, when this listing is a used copy.
   * One extra read, and only for a graded row — an ordinary product pays
   * nothing for this feature.
   */
  const ratingCount = Number(ratingRow?.n) || 0;
  const ratingSummary = ratingCount > 0
    ? { average: Math.round(Number(ratingRow?.avg_stars ?? 0) * 10) / 10, count: ratingCount }
    : null;
  // 0148 — «يناسب» and «مواد الصيانة لهذه الطابعة» (see below).
  const fitsPrinters = fitsMap.get(productId) ?? [];
  const fitsBody = fitsPrinters.map((p) => ({ id: p.id, slug: p.slug, name: p.name_en, name_ar: p.name_ar, name_ckb: p.name_ckb }));
  if (!opts.sellable) {
    /**
     * THE CATALOG-ONLY PAGE (DECISIONS rows 239 (3) and 240). Everything a
     * shopper reads about the product — names, pictures, options and colours,
     * specifications, documents, «يناسب», reviews — and nothing that prices,
     * stocks or sells it: `pricing`, `price_levels`, `pricing_modes`,
     * `membership_preview`, `availability` and `initial_selection` are null,
     * the plans empty, and the resolver never ran (the row still holds the
     * archived dinar ladder).
     */
    const catalogDoc = applyRelations(parsed, relations);
    const product = catalogOnlyCard(catalogDoc, poolMember);
    product.is_printer = isPrinter;
    product.warranty_plans = [];
    // The imported prose in Arabic and Sorani, on the outgoing body only (a slot a human approved stays).
    overlayImportedText(product, translations, parsed.translation_meta);
    // The combinations it does not sell: «not available», never «طلب السعر» (review r2-quote). Past
    // ENGINE_MAX_SKUS they are not listed: the SKUs it sells are, and a selection part of none is not offered.
    const unoffered = unofferedSkuKeys(catalogDoc, relations);
    const offered = offeredPastLimitKeys(catalogDoc, relations);
    return {
      ctx,
      ...(opts.lowestSku ? { lowestSku: { option: {}, color: {} } } : {}),
      body: {
        product,
        source: 'catalog',
        price_status: 'unpriced',
        ...(unoffered.length ? { unoffered_selections: unoffered } : {}),
        ...(offered.length ? { offered_selections: offered } : {}),
        brand: brandRow ?? null,
        sales_badge: salesBadge,
        rating: ratingSummary,
        condition_reference: null,
        fits_printers: fitsBody,
        maintenance_parts: maintenanceParts,
        relations: publicRelations(relations, poolMember, { catalogOnly: true }),
        initial_selection: null,
        pricing: null,
        membership_preview: null,
        price_levels: null,
        pricing_modes: null,
        warranty_plans: [],
        availability: null,
        viewer_tier: viewerTier(ctx),
      },
    };
  }
  let conditionReference: { reference_iqd: number; saving_iqd: number } | null = null;
  if (parsed.condition?.new_product_id) {
    const newId = parsed.condition.new_product_id;
    const ref = await runListed(db, `SELECT price_iqd FROM products WHERE id = ? AND ${optimisticSellable(db)}`, (q) =>
      db.prepare(q).bind(newId).first<{ price_iqd: number }>()
    );
    conditionReference = conditionSaving(Number(parsed.price_iqd) || 0, ref ? Number(ref.price_iqd) : null);
  }
  const doc = applyRelations(parsed, relations);
  // ONE FIELD, ONE MEANING. `display_price_iqd` is the CARD price — the
  // cheapest way to buy the product — everywhere else it appears, and this
  // endpoint used to set it to the base selection instead. A customer who
  // tapped a card reading 250,000 got a page whose own card field said
  // 400,000, and any surface reading the detail response (a share preview,
  // a saved-products row) repeated the higher number. The base-selection
  // quote is still returned, unchanged, as `pricing` — that is what the
  // page prices with until the customer picks an option.

  const inventory = snapshotFrom(relations, {
    stock: doc.stock,
    reserved: Number(row.stock_reserved ?? 0),
    low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
  });
  // DECISIONS row 240 (per SKU): the selections the engine has not priced yet — shown, requested, never sold.
  const unpricedKeys = unpricedSkuKeys(doc, relations);
  // The combinations it does not sell: «not available», never «طلب السعر» (review r2-quote); past
  // ENGINE_MAX_SKUS, the SKUs it sells instead.
  const unofferedKeys = unofferedSkuKeys(doc, relations);
  const offeredKeys = offeredPastLimitKeys(doc, relations);
  const unpricedSet = new Set(unpricedKeys);
  const initialSelection = firstUsableDirectSelection(doc, {
    inventory,
    links: relations.links,
    activeGroupIds: relations.has_relations
      ? new Set(
          relations.groups.filter((group) => group.active !== 0 && group.active !== false).map((group) => group.id)
        )
      : undefined,
    transportDefaults: ctx.transportDefaults,
    coarseStock: poolMember,
    ...(unpricedKeys.length ? { accept: (ids: readonly string[], colorId: string | null) => !unpricedSet.has(selectionKey(ids, colorId)) } : {}),
  });
  const initialOptionValueIds = initialSelection?.option_value_ids ?? [];
  const initialOptionId = initialOptionValueIds[0] ?? null;
  const initialColorId = initialSelection?.color_id ?? null;
  const now = Date.now();
  // DECISIONS row 275: with no opening selection on a product sold by option, the opening figures
  // are the cheapest option's (its sale included), never the base row nobody is charged.
  const openingStandIn = initialSelection ? null : unchosenStandIn(doc, ctx, offer, now);
  const openingValueIds = openingStandIn ? [openingStandIn.optionId] : initialOptionValueIds;
  const openingOptionId = openingValueIds[0] ?? null;
  // «سعر تقديري» of the opening selection (migration 0218; docs/SMART_PRICING.md §5.3): the page's chip and
  // notice on first paint — the quote answers each selection after it. A selection that names no single SKU
  // yet (a stand-in model, nothing chosen) is labelled while any SKU that could finish it is an estimate.
  const openingEstimate = selectionEstimated(doc, openingValueIds, initialColorId);
  const resolved = resolveUnitPrice({
    product: doc,
    optionId: openingOptionId,
    optionValueIds: openingValueIds,
    colorId: initialColorId,
    fulfillmentType: initialSelection ? 'direct_sale' : undefined,
    tier: ctx.tier,
    tierActive: ctx.tierActive,
    proPolicy: ctx.proPolicy,
    transportDefaults: ctx.transportDefaults,
    memberFallback: benefitFallbackFor(ctx, doc),
    isPrinter,
  });
  // C2: the page seeds its first quote with this answer, so it carries the
  // live offer the cart will charge — never the higher ladder price.
  const openingPrice = withLiveOffer(resolved, doc, ctx, offer, now);
  const auto = doc.id === SNAPMAKER_U1 && initialSelection && !openingEstimate && !openingPrice.errors.length &&
    !poolMember && guestWindowAllows(offer, ctx, now)
    ? await ctx.promotion?.(row, openingValueIds, initialColorId, openingPrice) : undefined;
  const out = publicWithDisplayPrice(row, ctx, { sellable: true }, relations, undefined, offer, poolMember, { occasionOnAnyLevel: true });
  showPromotion(out, auto);
  // A fact about the product, not a price: the storefront renders the
  // home-delivery note beside a printer's price block from this flag.
  out.is_printer = isPrinter;
  // A DEVICE A TRADE-IN CREDIT CAN BUY (S-P2, review F-33): an FDM or resin printer, a laser, an AMS
  // — the families `familyOfProduct` (worker/lib/tradeIn.ts) names as targets. The product page
  // mounts its «استبدله بهذا» entry on it (the entry still asks the server); a boolean fact, not a
  // price. Named `accepts_trade_in`, never `*target*`: the live probes forbid every key that reads as
  // a cost target (scripts/live-cost-probes.d/s1.json), and this one carries no money.
  {
    const idx = await taxonomyPromise;
    const type = idx ? productTypeOf(row, idx) : null;
    const names = `${String(row.name ?? '')} ${String(row.name_ar ?? '')}`;
    out.accepts_trade_in = isPrinter || type === 'printer' || type === 'laser' || (type === 'parts' && /\bAMS\b/i.test(names));
  }
  // The extended-warranty options with their fee resolved against the BASE
  // selection's regular price (the quote re-prices them per selection), and
  // the total months each yields — so "+12 months → 24 total · +67,425"
  // is the server's sentence, never the browser's arithmetic. Empty for a
  // non-printer: the cart would refuse the plan (WARRANTY_NOT_PRINTER).
  // A product enrolled in the published printer services (some selection of it
  // resolves) sells those instead: never the legacy plans (DECISIONS row 339).
  const servicesEnrolled = productEnrolled(await servicesPromise, { id: productId, condition: parsed.condition });
  out.warranty_plans = servicesEnrolled ? [] : pricedPlans(doc.warranty_plans, resolved.regular_iqd, doc.warranty_base_months, isPrinter);
  // The imported prose in Arabic and Sorani (0196): `out` is re-shaped from the row, so the overlay is applied here.
  overlayImportedText(out, translations, parsed.translation_meta);

  /**
   * 0148 — WHICH PRINTER THIS FITS, AND WHAT FITS THIS PRINTER.
   *
   * `fits_printers`: the ACTIVE printers the admin linked, in the admin's
   * order — the «يناسب» line under the title. `maintenance_parts`: for a
   * printer, how many active parts in «مواد الصيانة» fit it and the listing
   * that shows them; the page asks for its shelf only when there are some.
   * A used unit's parts are its MODEL's (`condition.new_product_id`, the
   * link a graded listing already carries). Both empty before 0148.
   */
  // Fits and optional printer maintenance now arrive in the initial wave (`fitsBody` above).
  return {
    ctx,
    ...(opts.lowestSku ? { lowestSku: lowestSkuLevels(doc, relations, ctx, offer, now) } : {}),
    body: {
    product: out,
    source: 'catalog',
    price_status: 'priced',
    // The opening selection's price is an estimate (`openingEstimate`) — absent otherwise; `product.price_estimate`
    // is the card's label (any priced SKU).
    ...(openingEstimate ? { price_estimate: true as const } : {}),
    brand: brandRow ?? null,
    /**
     * The two header signals the page could not previously show.
     *
     * `sales_badge` is the TIER, not the count — worker/lib/salesBadge.ts
     * explains why the exact figure must not leave the Worker. Null below
     * the first tier, so a new product shows nothing rather than "0+".
     *
     * `rating` was reachable only through GET /api/reviews/product/:slug,
     * which the reviews TAB fetches — so the header could not show a score
     * until the shopper scrolled to and opened that tab. One extra aggregate
     * here is cheaper than the page being unable to answer "is this any
     * good?" above the fold.
     */
    sales_badge: salesBadge,
    rating: ratingSummary,
    // True when this printer sells the printer services (new, and SOME selection
    // of it resolves a family and a class): the page then asks one quote
    // straight away, which carries the offer. Only when true.
    ...(servicesEnrolled ? { printer_services_enrolled: true as const } : {}),
    /**
     * The new product's CURRENT price, for the struck-through comparison on
     * a graded listing. Resolved server-side so the page never has to fetch
     * a second product to price the first, and omitted entirely when there
     * is nothing honest to show — no link, a hidden reference, or a used
     * price that is not actually lower.
     */
    condition_reference: conditionReference,
    // 0148 — «يناسب» and «مواد الصيانة لهذه الطابعة» (see above).
    fits_printers: fitsBody,
    maintenance_parts: maintenanceParts,
    // The structure the JSON model could not express: option GROUPS, the
    // real many-to-many colour links, modelled combinations and bound
    // images. Null when the product has no relational rows at all.
    relations: publicRelations(relations, poolMember),
    // When a shelf-backed direct selection exists, every first-paint block
    // below answers that SAME selection. Otherwise they retain the legacy
    // base/null answer until the customer chooses.
    initial_selection: initialSelection
      ? {
          option_id: initialOptionId,
          option_value_ids: initialOptionValueIds,
          color_id: initialColorId,
          fulfillment_type: 'direct_sale' as const,
        }
      : null,
    // The opening selection's price, final numbers only (V2-0, C5), with its estimate label (0218).
    pricing: { ...customerLinePrice(openingPrice, { estimate: openingEstimate }), ...(auto ? { automatic_coupon: auto } : {}) },
    // §8/§9: the opening selection's member prices, from the live rules, so the
    // page can state the benefit on first paint rather than waiting for the
    // debounced quote to say what a membership is worth here.
    membership_preview: membershipPreview(
      ctx,
      doc,
      { optionId: openingOptionId, colorId: initialColorId, optionValueIds: openingValueIds },
      isPrinter
    ),
    // EVERY SELECTION THE CHOOSERS CAN REACH, PRICED HERE (see `priceLevels`).
    // The page paints the exact figure on the same frame as the tap, and the
    // debounced quote becomes a confirmation rather than a prerequisite.
    // Per SKU (DECISIONS row 240): an unpriced selection's level is null, never another SKU's price.
    price_levels: unpricedKeys.length ? partialPriceLevels(doc, relations, ctx, offer, now) : priceLevels(doc, ctx, offer, now, relations),
    ...(unpricedKeys.length ? { unpriced_selections: unpricedKeys } : {}),
    ...(unofferedKeys.length ? { unoffered_selections: unofferedKeys } : {}),
    ...(offeredKeys.length ? { offered_selections: offeredKeys } : {}),
    // The final price of every way to get the opening selection (the quote
    // re-computes them per selection) — the page's fulfilment pills and
    // transport rows read these, and compute nothing. A live offer prices
    // them exactly as it prices the cart (C2).
    pricing_modes: pricingModes(
      doc,
      ctx,
      { optionId: openingOptionId, colorId: initialColorId, optionValueIds: openingValueIds },
      isPrinter,
      offer,
      now
    ),
    // §7.2 — the sale mode the page may DEFAULT to, derived from the real
    // stock model and the admin pre-order policy (never from the browser).
    //
    // NO `capacity` HERE, AND THAT IS THE HONEST ANSWER. Capacity is
    // configured per (model x pre-order) and this block describes the page
    // before any model has been chosen. Reporting the largest model's quota
    // would promise units of a model the customer has not picked; reporting
    // the smallest would hide a model that is wide open. The per-selection
    // quote below answers with the real counter the moment a model is
    // tapped, and the cart and the checkout re-derive it server-side
    // regardless of what this block said.
    availability: customerAvailability(
      initialSelection?.availability ??
        saleAvailability(doc, {
          coarseStock: poolMember,
          transportDefaults: ctx.transportDefaults,
          inventory,
          links: relations.links,
        })
    ),
    viewer_tier: viewerTier(ctx),
  },
  };
}

// The anonymous product page is one body for every guest — `favorite` is
// false and `viewer_tier` is «free» for all of them — so it is served from the
// colo's cache (P2a). A signed-in request builds its own page as before.
// (`ProductViewed` is sampled 1:5 for guests and best-effort; a cache hit
// emits none, which the sample already tolerates.)
productRoutes.get('/:slug', (c) => c.req.param('slug') === 'snapmaker-u1'
  ? productDetail(c) : anonymousCached(c, { perViewer: true }, () => productDetail(c)));

/**
 * THE KNOWLEDGE ANSWER (the Bambu import spec §G.1; worker/lib/knowledge/
 * productKnowledge.ts): the product's typed specifications with their sources
 * and statuses, logistics, the box, compatibility, documents and completeness —
 * read by the page's lazy tabs, never on first paint.
 *
 * VISIBLE-GATED, ONE 404: a missing slug, a hidden or catalog-held product, a
 * composition and a community listing all answer the same `NOT_FOUND`, so the
 * route says nothing about what exists. The answer is the same for every viewer
 * (no price, no stock, no viewer fact), so a guest's is served from the colo for
 * five minutes; the catalogue seam purges it with the product page
 * (`cataloguePaths`). Without 0194 it is 200 and empty.
 */
export const KNOWLEDGE_LIFETIME: EdgeLifetime = { maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 };

productRoutes.get('/:slug/knowledge', (c) => anonymousCached(c, { lifetime: KNOWLEDGE_LIFETIME }, () => productKnowledge(c)));

async function productKnowledge(c: Context<AppContext>): Promise<Response> {
  const slug = c.req.param('slug') ?? '';
  const row = await visibleProductBySlug(c.env.DB, slug);
  if (!row || String(row.composition ?? '') !== '') throw notFound('Product not found');
  return c.json({ success: true, ...(await loadProductKnowledge(c.env.DB, String(row.id))) });
}

async function productDetail(c: Context<AppContext>): Promise<Response> {
  const slug = c.req.param('slug') ?? '';
  // VISIBLE (DECISIONS row 240): a product held for a catalog gap answers exactly as a hidden one, 404;
  // one a customer may see but not buy yet answers the catalog-only body.
  const row = await visibleProductBySlug(c.env.DB, slug);
  if (row) {
    const user = c.get('user');
    const parsed = parseProductRow(row);

    /**
     * AN OLD LINK TO A COMPOSITION SLUG STILL WORKS (§10).
     *
     * A bundle is a real `products` row, so /product/<slug> resolves to it —
     * and the ordinary product payload is the wrong answer for one: its stock
     * column is NULL by design, it has no options or colours of its own, and
     * its price may be derived from its members. So the composition payload is
     * returned instead, with the canonical location beside it. The client
     * navigates; the payload is already correct if it does not.
     */
    if (parsed.composition !== '') {
      // A composition is shown only while SELLABLE (default D6): its content is its price.
      if (row.sellable_now !== 1) throw notFound('Product not found');
      const ctx = await pricingCtx(c);
      const bundle = await compositionDetail(c.env.DB, slug, ctx);
      if (!bundle) throw notFound('Product not found');
      return c.json({
        success: true,
        source: 'catalog',
        redirect: `/bundles/${slug}`,
        bundle,
        product: bundle,
        viewer_tier: viewerTier(ctx),
      });
    }

    const favPromise = user
      ? c.env.DB.prepare('SELECT 1 AS x FROM favorites WHERE user_id = ? AND product_id = ?')
          .bind(user.id, row.id)
          .first()
      : Promise.resolve(null);
    const [{ ctx, body }, favRow] = await Promise.all([
      catalogProductDetail(c.env.DB, row, parsed, pricingCtx(c), { sellable: row.sellable_now === 1 }),
      favPromise,
    ]);

    // `ProductViewed` (03-EVENTS.md §3.2) — `best_effort` and SAMPLED (1:1
    // signed in, 1:5 anonymous): it never touches the outbox and never adds a
    // D1 write to a page read. The viewer travels as a daily-salted hash, or
    // not at all when nobody is signed in.
    if (eventsEnabled(c.env) && (user || Math.random() < 0.2)) {
      await emitBestEffort(
        c.env.DB,
        ProductViewedV1,
        {
          product_id: String(row.id),
          slug,
          catalog_id: parsed.category_id ? String(parsed.category_id) : null,
          brand_id: parsed.brand_id ? String(parsed.brand_id) : null,
          lang: localeToApi(user?.locale ?? 'en'),
          host_kind: c.get('host').kind === 'merchant' ? 'merchant' : 'main',
          tier: ctx.tierActive ? ctx.tier : null,
          viewer_hash: user ? await dailyUserHash(user.id) : null,
        },
        { aggregateId: String(row.id), actorId: user?.id ?? null, waitUntil: waitUntilFrom(c) }
      );
    }

    const { product, source, ...rest } = body;
    return c.json({ success: true, product, source, favorite: !!favRow, ...rest });
  }

  /**
   * Community products share the product-detail page — UNDER THE FEED'S RULE.
   *
   * This read checked `cp.status` alone, so the old product link of a
   * suspended merchant or a suspended store kept serving its name, pictures
   * and price after every listing had dropped it (Community V3 gap §3.6, the
   * «old product link» leak; DECISIONS row 256). It now asks exactly what the
   * feed asks (`communityProductsVisible`): a live listing of a merchant who
   * is not suspended, in a store that is not suspended. Anything else is the
   * same plain 404 an unknown slug gets — the public never learns why.
   * Since push 1.4 the merchant must also be APPROVED and the product must
   * sit in a store (`merchantPublicSql`/`storePublicSql`, an inner join — the
   * feed's own rule); on a database without 0204 the second try finds
   * nothing (C11).
   */
  const cp = await withApprovalSchema((schema) =>
    c.env.DB.prepare(
      `SELECT cp.*, cm.name AS merchant_name, cm.verified AS merchant_verified, cm.id AS m_id
         FROM community_products cp
         JOIN community_merchants cm ON cm.id = cp.merchant_id
         JOIN merchant_stores s ON s.id = cp.store_id
        WHERE cp.slug = ? AND cp.status = 'active' AND cp.lifecycle = 'active'
          AND ${merchantPublicSql('cm', schema)} AND ${storePublicSql('s')}
          AND ${notDemoSql('cp.id')} AND ${notDemoSql('s.id')}`
    )
      .bind(slug)
      .first<Record<string, unknown>>()
  );
  if (!cp) throw notFound('Product not found');
  return c.json({
    success: true,
    source: 'community',
    favorite: false,
    availability: communityAvailability(),
    product: {
      id: cp.id,
      slug: cp.slug,
      name: cp.name,
      name_ar: cp.name_ar,
      description: cp.description,
      description_ar: cp.description_ar,
      images: safeParse(cp.images, []),
      price_iqd: cp.price_iqd,
      original_price_iqd: cp.original_price_iqd,
      merchant: { id: cp.m_id, name: cp.merchant_name, verified: !!cp.merchant_verified },
      options: [],
      colors: [],
      shipping_methods: [],
      membership_prices: {},
      specifications: [],
      selling_type: 'direct_sale',
      created_at: cp.created_at,
    },
  });
}

/**
 * THE QUOTE OF A PRODUCT SHOWN BUT NOT SOLD (DECISIONS row 240): 409
 * PRICE_NOT_AVAILABLE, the refusal of every purchase door. A combination the
 * product does not sell (`selectionUnoffered`, review r2-quote) carries that
 * verdict as well, `selection_errors: ['VARIANT_NOT_MODELLED']`: it is «not
 * available», and «طلب السعر» would refuse it. Only a VARIANT_COMBINATION
 * product asked about two choices or more can name one, so no other quote
 * reads anything; a failed read answers the plain refusal.
 */
async function catalogOnlyQuoteRefusal(db: D1Database, row: Record<string, unknown>, raw: unknown): Promise<HttpError> {
  const refusal = priceNotAvailable();
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const optionId = typeof body.optionId === 'string' && body.optionId ? body.optionId : null;
  const colorId = typeof body.colorId === 'string' && body.colorId ? body.colorId : null;
  const named = (Array.isArray(body.optionValueIds) ? body.optionValueIds.length : 0) + (optionId ? 1 : 0) + (colorId ? 1 : 0);
  if (row.inventory_mode !== 'VARIANT_COMBINATION' || named < 2) return refusal;
  try {
    const relations = await loadRelationsView(db, String(row.id), row.inventory_mode);
    const ids = quoteOptionValueIds(body.optionValueIds, optionId, relations);
    if (!selectionUnoffered(applyRelations(parseProductRow(row), relations), relations, ids, colorId)) return refusal;
  } catch {
    return refusal;
  }
  return new HttpError(refusal.status, refusal.message, refusal.code, { ...refusal.details, selection_errors: ['VARIANT_NOT_MODELLED'] });
}

/**
 * Live price quote for the product page (auth optional). The viewer's tier
 * comes exclusively from the session — a tier in the body is ignored. The
 * result never contains cost fields; checkout re-resolves server-side.
 */
/**
 * «الفيلامنت» IN THE PRINTER SHEET (phase 2; owner rulings 2026-11-17): the
 * owner's kits for this printer selection, each item judged and priced by the
 * cart's own door for THIS viewer (a guest: the guest price) at the printer's
 * quantity, shipping type and route — the kit's price is the sum of the live
 * item prices less the owner's printer discount (phase 4: before / after per
 * item and per printer), and an unavailable kit says which item and why.
 * Phase 4 (DECISIONS row 355) adds, additively, the printer's add-ons (same
 * pricing, per printer unit) and the store bundles linked to the printer
 * (their own price, read through the bundle page's door).
 *
 *   GET /api/products/:slug/kits?optionValueIds=a,b&fulfillmentType=direct_sale&transportMethod=&qty=1
 *       &colors=<productId|addonId>:<colorId|random>,…   (customer-colour items; absent = random)
 *
 * Answer: { kits, addons, store_bundles } — always three arrays. Nothing is
 * written; never cached (the prices are the viewer's).
 */
productRoutes.get('/:slug/kits', async (c) => {
  await rateLimit(c, 'product_kits', 60, 60);
  const row = await visibleProductBySlug(c.env.DB, c.req.param('slug'));
  if (!row) throw notFound('Product not found');
  const ids = (c.req.query('optionValueIds') ?? '').split(',').map((v) => v.trim()).filter((v) => v && v.length <= 60).slice(0, 12);
  const fulfillmentType = str(c.req.query('fulfillmentType'), 'fulfillmentType', { max: 20, required: false });
  const transportMethod = str(c.req.query('transportMethod'), 'transportMethod', { max: 30, required: false });
  const qty = int(c.req.query('qty'), 'qty', { min: 1, max: QTY_INPUT_MAX, def: 1 });
  const config = await publishedPrinterServices(c.env.DB);
  const classes = enrolledClasses(config, { id: String(row.id), condition: parseConditionDoc(String(row.condition_doc ?? '')) }, ids);
  c.header('Cache-Control', 'private, no-store');
  if (!config || !classes) return c.json({ success: true, kits: [], addons: [], store_bundles: [] });
  const colours: ColourWishes = {};
  for (const pair of (c.req.query('colors') ?? '').split(',').slice(0, 40)) {
    const [k, v] = pair.split(':').map((x) => x.trim());
    if (k && v && k.length <= 60 && v.length <= 60) colours[k] = v;
  }
  const printer = { productId: String(row.id), optionValueIds: ids, fulfillmentType, transportMethod, qty };
  // «مهرجان الشتاء» (round 2): while the winter pack is offered, its two sizes take the place of the owner's
  // kits (the memoised settings: no statement of its own); the owner's list is untouched and returns after.
  const winterPack = eventPerk(activeEventFrom((await pricingInputsFor(c.env.DB)).settings.winterEvent, Date.now()), 'winterFilamentPack');
  // One pricing context for every item of every kit and add-on (review S15).
  const offered = winterPack ? [] : kitsForPrinter(config, printer.productId, ids);
  const offeredAddons = addonsForPrinter(config, printer.productId, ids);
  const pricing = winterPack || offered.length || offeredAddons.length ? kitPricing(c) : null;
  const kits: unknown[] = winterPack ? await winterPacksPublic(c, printer, pricing!, colours) : [];
  for (const kit of offered) kits.push(kitPublic(await resolveKit(c, kit, printer, pricing!, colours)));
  const addons = [];
  for (const addon of offeredAddons) addons.push(addonPublic(await resolveAddon(c, addon, printer, pricing!, colours[addon.id])));
  const store_bundles = await storeBundlesFor(c, config, printer.productId);
  return c.json({ success: true, kits, addons, store_bundles });
});

productRoutes.post('/:slug/quote', async (c) => {
  await rateLimit(c, 'product_quote', 120, 60);
  const slug = c.req.param('slug');
  const row = await visibleProductBySlug(c.env.DB, slug);
  if (!row) throw notFound('Product not found');
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  // Shown but not sold (DECISIONS row 240): the door's own refusal. The page never asks for it. A composition
  // is never shown unless sellable (default D6), so it answers 404 exactly as before.
  if (row.sellable_now !== 1) {
    if (String(row.composition ?? '') !== '') throw notFound('Product not found');
    throw await catalogOnlyQuoteRefusal(c.env.DB, row, body);
  }

  // Read up to what the quantity field can hold; above the ceiling the answer
  // is `availability.qty_ok: false` with `max_qty`, never a VALIDATION error.
  const qty = int(body.qty, 'qty', { min: 1, max: QTY_INPUT_MAX, def: 1 });

  /**
   * A COMPOSITION ROW IS QUOTED BY THE COMPOSITION BUILDER (§10, §9).
   *
   * This endpoint is §10's composition quote, and it used to have no
   * composition branch at all: a bundle fell into the ordinary path, where
   * `resolveUnitPrice` published `price_iqd`, `prime_price_iqd` and
   * `pro_price_iqd` for a GATED offer to a viewer who may not buy it — the
   * keys §9's locked ALLOW-LIST exists to strip — while `saleAvailability`
   * failed closed with `COMPOSITION_MAX_REQUIRED` so the payload was
   * simultaneously a leak and useless. It also re-checked no offer
   * eligibility, which §6.1 requires of every door.
   *
   * `compositionDetailBody` is the one builder `GET /api/bundles/:slug` uses,
   * so a locked viewer gets `lockedCard` here too, and the choices, family and
   * mode from §5.2's body are honoured. NOTHING IS DRAWN: `resolveMysteryLines`
   * reports the pool's availability, and `allocate` is a checkout-only concept
   * (§7.4).
   */
  const parsedRow = parseProductRow(row);
  if (parsedRow.composition !== '') {
    await rateLimit(c, 'composition_quote', 60, 300);
    const ctx = await pricingCtx(c);
    const joined = await loadCompositionRows(c.env.DB, [String(row.id)]);
    const compRow = joined.get(String(row.id));
    if (!compRow) throw notFound('Product not found');
    const isMystery = parsedRow.composition === 'mystery';
    const components = (await loadBundleComponents(c.env.DB, [String(row.id)])).byBundle.get(String(row.id)) ?? [];
    const label = String(row.name_ar || row.name || row.slug);
    const choices = isMystery
      ? new Map<string, ComponentChoice>()
      : resolveChoiceSet(components, parseBundleChoices(body.bundleChoices), label);
    const resolvedMap = await resolveCompositionLines(
      c.env.DB,
      [{ key: String(row.id), row: compRow, choices }],
      compositionViewer(ctx)
    );
    const b = resolvedMap.get(String(row.id));
    if (!b) throw notFound('Product not found');
    let mysteryCtx: MysteryContext | undefined;
    if (isMystery) {
      const ctxs = await resolveMysteryLines(
        c.env.DB,
        [
          {
            key: String(row.id),
            bundle: b,
            familyId: str(body.mysteryFamilyId, 'mysteryFamilyId', { max: 60, required: false }),
            transportMethod: typeof body.transportMethod === 'string' ? body.transportMethod : '',
            requestedMode: typeof body.mysteryMode === 'string' ? body.mysteryMode : null,
          },
        ],
        Date.now()
      );
      applyMysteryToBundles(ctxs, resolvedMap);
      mysteryCtx = ctxs.get(String(row.id));
    }
    const built = compositionDetailBody(resolvedMap.get(String(row.id))!, ctx, mysteryCtx);
    // A locked payload is the §9 allow-list and carries no price at all, so it
    // gets no quote block either — the lock IS the answer.
    if ((built as { locked?: boolean }).locked) {
      return c.json({ success: true, product: built, bundle: built, quote: null, viewer_tier: viewerTier(ctx) });
    }
    const priced = resolvedMap.get(String(row.id))!;
    return c.json({
      success: true,
      product: built,
      bundle: built,
      quote: {
        applied_iqd: priced.pricing.applied_iqd,
        regular_iqd: priced.pricing.regular_iqd,
        applied_tier: priced.pricing.applied_tier,
        unit_subtotal_iqd: priced.pricing.unit_subtotal_iqd,
        component_total_iqd: priced.pricing.component_total_iqd,
        discount_iqd: priced.pricing.discount_iqd,
        saving_percent: priced.pricing.saving_percent,
        qty,
        line_total_iqd: priced.pricing.unit_subtotal_iqd * qty,
        errors: priced.pricing.errors,
      },
      viewer_tier: viewerTier(ctx),
    });
  }

  // The relational tables are the truth for options/colours/stock — exactly
  // as the detail endpoint reads them. Quoting from the bare row made every
  // option saved through the current admin form (whose structure lives ONLY
  // in the tables) answer OPTION_NOT_FOUND, and per-colour stock invisible.
  const [relations, ctx, isPrinter, offer, servicesConfig] = await Promise.all([
    loadRelationsView(c.env.DB, String(row.id), row.inventory_mode),
    pricingCtx(c), // tier ONLY from the session, never the body
    isPrinterProduct(c.env.DB, String(row.id)),
    // C2: the window the cart and the checkout price this line under. Absent
    // `offer_windows` (before 0060) means no offer is running.
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(c.env.DB, [subjectOf(String(row.id))]), EMPTY_OFFERS()).then(
      (m) => m.get(offerKey(subjectOf(String(row.id))))
    ),
    // «خصص طابعتك» (DECISIONS row 339): null until the owner publishes.
    publishedPrinterServices(c.env.DB),
  ]);
  const doc = applyRelations(parseProductRow(row), relations);
  const now = Date.now();

  const rawOptionId = typeof body.optionId === 'string' && body.optionId ? body.optionId : null;
  /**
   * §7: ONE VALUE PER OPTION GROUP — THE WHOLE SELECTION, exactly as the cart
   * add door parses it.
   *
   * This endpoint used to read `optionId` alone and hand `saleAvailability` a
   * single value, so on a MULTI-GROUP product the page published a different
   * counter from the one the add door charges: a product whose only tracked
   * pre-order quota lives on the SECOND group's value answered
   * `preorder.capacity {tracked: false, available: null, max_qty: 99}` and
   * `qty_ok: true` — a stepper to 99 — and `POST /api/cart/items` then refused
   * the same selection `QTY_UNAVAILABLE` "Only 1 left". A descriptive pass and
   * the door must answer about the SAME counter; the only way to guarantee
   * that is to ask with the same selection.
   *
   * The legacy single `optionId` is folded in (and kept first when it is the
   * only thing sent), so a client that has not learned the field is byte-for-
   * byte unaffected.
   */
  const optionValueIds = quoteOptionValueIds(body.optionValueIds, rawOptionId, relations);
  // The resolver prices ONE option and the first selected value carries the
  // override — `resolveCartLine`'s authored-group rule, so neither reversing
  // the request array nor adding a secondary group can select a different
  // price-bearing model. With only `optionId` sent this remains that id, which
  // is what every existing caller sends.
  const optionId = optionValueIds[0] ?? null;
  const colorId = typeof body.colorId === 'string' && body.colorId ? body.colorId : null;
  const transportMethod = typeof body.transportMethod === 'string' ? body.transportMethod : null;
  // 0073. The ORDER TYPE as its own answer. Absent = the page has not asked
  // (the product sells one way), and the resolver infers it exactly as before.
  const fulfillmentType =
    body.fulfillmentType === 'direct_sale' || body.fulfillmentType === 'pre_order' ? body.fulfillmentType : null;
  const warrantyPlanId = typeof body.warrantyPlanId === 'string' && body.warrantyPlanId ? body.warrantyPlanId : null;

  /**
   * PER SKU (DECISIONS row 240): a COMPLETE selection whose SKU the engine has
   * not priced — or ANY selection naming a value or colour no priced SKU
   * carries, so every way to finish it is unpriced — is answered with no
   * number at all, never the ladder, which is another SKU's price or the
   * archive. The page shows «السعر غير متوفر حالياً» and «طلب السعر» for this
   * selection; the others price and sell as before. A SKU priced on another
   * channel only keeps today's `VARIANT_UNAVAILABLE`. A combination the
   * product does not sell (`selectionUnoffered`) is not one: «طلب السعر» would
   * refuse it, so it takes the path below and answers VARIANT_NOT_MODELLED.
   */
  if (doc.sku_strict === true) {
    const key = selectionKey(optionValueIds, colorId);
    if (
      !skuPriced(doc, key) &&
      (namesUnpricedChoice(doc, relations, optionValueIds, colorId) || checkSelection(doc, relations, optionValueIds, colorId).ok) &&
      !selectionUnoffered(doc, relations, optionValueIds, colorId)
    ) {
      return c.json({
        success: true,
        price_status: 'unpriced',
        selection_key: key,
        quote: null,
        membership_preview: null,
        pricing_modes: null,
        warranty_plans: [],
        availability: null,
        viewer_tier: viewerTier(ctx),
      });
    }
  }

  // DECISIONS row 275: nothing chosen on a product sold by option — every figure below is the
  // cheapest option's (its sale included), never the base row nobody is charged. Availability
  // still answers the real, unchosen selection.
  const standIn = optionValueIds.length === 0 && !colorId ? unchosenStandIn(doc, ctx, offer, now) : null;
  const priceValueIds = standIn ? [standIn.optionId] : optionValueIds;
  const priceOptionId = standIn ? standIn.optionId : optionId;
  // PRINTER SERVICES: an enrolled printer (published list, mapped, new) is
  // quoted with the services the page sends, as a PREVIEW (the confirmation
  // and the no-warranty acknowledgment are the cart's to require). Resolved
  // for the SAME selection the price is (the stand-in when nothing is chosen),
  // so a version-only mapping answers the services there too.
  const servicesProduct = { id: String(row.id), condition: doc.condition };
  const servicesEnrolled = productEnrolled(servicesConfig, servicesProduct);
  const servicesClasses = enrolledClasses(servicesConfig, servicesProduct, priceValueIds);
  const servicesSelection = servicesClasses && body.services != null ? parseSelection(body.services) : null;
  if (servicesClasses && body.services != null && !servicesSelection) throw badRequest('services is malformed', 'SERVICES_INVALID');
  const resolved = resolveUnitPrice({
    product: doc,
    optionId: priceOptionId,
    // The whole selection names the exact SKU whose stored price (0183) applies.
    optionValueIds: priceValueIds,
    colorId,
    transportMethod,
    fulfillmentType,
    // An enrolled printer never prices a legacy plan (refused just below).
    warrantyPlanId: servicesEnrolled ? null : warrantyPlanId,
    printerServices: servicesClasses && servicesConfig && servicesSelection
      ? { config: servicesConfig, classes: servicesClasses, selection: servicesSelection, preview: true }
      : null,
    // Phase 6: the price anchor leaves the price AFTER the live offer (settled just below).
    deferServicesAnchor: true,
    tier: ctx.tier,
    tierActive: ctx.tierActive,
    proPolicy: ctx.proPolicy,
    transportDefaults: ctx.transportDefaults,
    memberFallback: benefitFallbackFor(ctx, doc),
    isPrinter,
  });
  // The same printers-only rule the cart enforces, reported the way the page
  // reports every other selection error — so the button disables here rather
  // than the add failing a moment later.
  if (warrantyPlanId && !isPrinter && !servicesEnrolled && !resolved.errors.includes(WARRANTY_NOT_PRINTER)) {
    resolved.errors.push(WARRANTY_NOT_PRINTER);
  }
  // A legacy plan on an enrolled printer is refused, services sent or not (never both, never instead).
  if (warrantyPlanId && servicesEnrolled && !resolved.errors.includes(SERVICES_WITH_LEGACY_WARRANTY)) {
    resolved.errors.push(SERVICES_WITH_LEGACY_WARRANTY);
  }
  // C2: priced under the live offer exactly as the cart line will be, so the
  // figure that lands here is never higher than the one the cart charges.
  const priced = settleServicesAnchor(withLiveOffer(resolved, doc, ctx, offer, now));
  // «سعر تقديري» FOLLOWS THE SELECTION (migration 0218; docs/SMART_PRICING.md §5.3): the SKU this request
  // names (`skuEstimated`) — a firm SKU of a mixed product carries none; a selection that names no single SKU
  // yet is labelled while any SKU that could finish it is an estimate.
  const estimate = selectionEstimated(doc, optionValueIds, colorId);
  // Availability for THIS selection — changing option/color re-checks it,
  // against the REAL inventory snapshot and colour links, and asking for a
  // transport is asking for the pre-order journey (same rule as the cart).
  // The routes and whether each is priced — never the route fee (C5).
  const availability = saleAvailability(doc, {
    coarseStock: (await degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(c.env.DB, [String(row.id)]), new Set<string>())).size > 0,
    optionValueIds,
    colorId,
    qty,
    transportDefaults: ctx.transportDefaults,
    inventory: snapshotFrom(relations, {
      stock: doc.stock,
      reserved: Number(row.stock_reserved ?? 0),
      low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
    }),
    links: relations.links,
    // THE ORDER TYPE THE CUSTOMER STATED WINS. The transport is only the
    // fallback for a client that has not learned to send `fulfillmentType`
    // yet (0073's own rule), and it is an inference about the ORDER TYPE —
    // never about the payment method, which cannot change either (DECISION 4).
    preferredType: fulfillmentType ?? (transportMethod ? 'pre_order' : null),
    // 0075. The pre-order counter for the MODEL this selection names, and
    // the route it named, so the page's transport rows show what is really
    // left instead of an unconditional 99. THE WHOLE SELECTION, never one
    // value of it: `capacityFrom` scans the selected values for the one that
    // carries a tracked pre-order cell and REFUSES an ambiguous pair, and a
    // single value hides both the quota on another group's value and the
    // ambiguity the door would raise.
    capacity: capacityFrom(relations, optionValueIds),
    transportMethod,
  });
  const auto = doc.id === SNAPMAKER_U1 && !estimate && priced.fulfillment.type === 'direct_sale' && !priced.errors.length &&
    availability.selection.complete && availability.qty_ok && availability.modes.some(m => m.type === 'direct_sale' && m.usable) &&
    guestWindowAllows(offer, ctx, now)
    ? await ctx.promotion?.(row, optionValueIds, colorId, priced) : undefined;

  return c.json({
    success: true,
    price_status: 'priced',
    // Only when true: every other quote is byte-identical.
    ...(estimate ? { price_estimate: true as const } : {}),
    // C5: the final numbers only — no components, no fee, no rule.
    quote: {
      ...customerLinePrice(priced, { estimate }),
      ...(auto ? { automatic_coupon: auto } : {}),
      qty,
      line_total_iqd: priced.unit_subtotal_iqd * qty,
      // The line in the shop's dollars (DECISIONS row 248): exact integer cents × quantity.
      ...(isUsdCents(priced.unit_subtotal_usd_cents) ? { line_total_usd_cents: priced.unit_subtotal_usd_cents * qty } : {}),
    },
    // §8/§9: what PREMIUM and PRO pay for THIS selection, from the live rules.
    // The page shows the viewer's own line as a price, and the other tier's as
    // the one-line invitation §9 asks for — never a gold advertisement.
    membership_preview: membershipPreview(ctx, doc, { optionId: priceOptionId, colorId, transportMethod, optionValueIds: priceValueIds }, isPrinter),
    // The final price of every way to get THIS selection — direct, and each
    // pre-order journey paid in advance or cash on delivery — so the page's
    // pills show the server's numbers and never their own arithmetic.
    pricing_modes: pricingModes(doc, ctx, { optionId: priceOptionId, colorId, optionValueIds: priceValueIds }, isPrinter, offer, now),
    // Every extended-warranty option priced for THIS selection's regular price
    // (an option surcharge moves a percent fee), so the chooser can show the
    // exact dinar of each plan before one is picked.
    // An enrolled printer sells the printer services instead (never both).
    warranty_plans: servicesEnrolled || servicesClasses ? [] : pricedPlans(doc.warranty_plans, resolved.regular_iqd, doc.warranty_base_months, isPrinter),
    // Only on an enrolled printer: every other quote is byte-identical. The
    // offer is per unit; `selection` is the sent choice priced (preview).
    ...(servicesClasses && servicesConfig
      ? {
          printer_services: {
            // Phase 6: `offer.anchor` only when the anchor applies to THIS line's price; the selection then
            // carries `anchor_fee_iqd` and `net_fee_iqd` (the quote's unit already includes them).
            // «مهرجان الشتاء»: while the winter pack is offered, its two sizes stand in for the owner's kits.
            offer: offerForLine(withWinterPacks(servicesOfferFor(servicesConfig, servicesClasses, String(row.id), priceValueIds), ctx.winterPack), priced),
            selection: priced.services ? pricedServicesView(priced.services) : null,
          },
        }
      : {}),
    availability: customerAvailability(availability),
    viewer_tier: viewerTier(ctx),
  });
});

// ---------------------------------------------------------------- home

/** Aggregated payload for the storefront home page. */
/**
 * The graded shelf's rows — empty rather than fatal when migration 0085 has
 * not been applied yet.
 *
 * `'{}'` is `condition_doc`'s migration-declared DEFAULT and the value
 * `parseConditionDoc` reads as "not graded", so on a database without the
 * column EVERY row would fall outside `condition_doc <> '{}'`. An empty shelf
 * is therefore not a degraded answer that might be hiding listings; it is the
 * answer, one migration early. `isConditionColumnMissing` is what keeps that
 * true — a missing products TABLE, or any OTHER absent column, still throws.
 */
async function openBoxShelf(db: D1Database): Promise<Record<string, unknown>[]> {
  try {
    const r = await runListed(db, `SELECT * FROM products WHERE ${optimisticSellable(db)} AND condition_doc <> '{}' ORDER BY created_at DESC LIMIT 12`, (q) =>
      db.prepare(q).all<Record<string, unknown>>()
    );
    return r.results ?? [];
  } catch (e) {
    if (await isConditionColumnMissing(db, e)) return [];
    throw e;
  }
}

/** The home «وصل حديثاً» strip's length. */
export const HOME_LATEST_LIMIT = 20;
/**
 * R4 (DECISIONS row 240, default D13): catalog-only products may appear on the
 * home page but must not crowd it — they fill only the slots priced products
 * leave empty, and at most a quarter of the strip.
 */
export const HOME_CATALOG_ONLY_MAX = 5;

/** The new-arrivals rows (read `sellable_now DESC, created_at DESC`): every priced row, then the capped catalog-only fill. */
/**
 * ONE GETX ON THE LATEST SHELF (owner, 2026-12-05, DECISIONS row 388: «on
 * Latest product make the getex 2kv only [other getx do not show on Latest
 * product]»). The 26 GETX UPS units (row 378) were all created on one day, so
 * they filled every card of «أحدث المنتجات». Of that brand only the 2 kVA
 * online unit the owner picked stays on the shelf; the others are still
 * listed, searchable and in their UPS section — this filters the home shelf
 * only.
 */
export const HOME_LATEST_ONLY_OF_BRAND: Readonly<Record<string, string>> = {
  brd_48a5c3371229413989e3: 'prd_getx92202a19gxt2000c', // GETX → GXT-2000-CON, 2000VA (2kVA) online
};

function homeLatestBrandSql(): { sql: string; params: string[] } {
  const entries = Object.entries(HOME_LATEST_ONLY_OF_BRAND);
  if (entries.length === 0) return { sql: '', params: [] };
  return {
    sql: entries.map(() => ' AND (products.brand_id IS NULL OR products.brand_id <> ? OR products.id = ?)').join(''),
    params: entries.flat(),
  };
}

export function homeLatest<T extends Record<string, unknown>>(rows: readonly T[]): T[] {
  const priced = rows.filter((r) => sellableNowOf(r));
  const room = Math.max(0, Math.min(HOME_CATALOG_ONLY_MAX, HOME_LATEST_LIMIT - priced.length));
  const unpriced = rows.filter((r) => !sellableNowOf(r)).slice(0, room);
  return [...priced, ...unpriced].slice(0, HOME_LATEST_LIMIT);
}

export const homeRoutes = new Hono<AppContext>();

/**
 * WHERE D1 ACTUALLY LIVES — logged once per isolate, from the first home
 * answer (plan §B.2: the primary's region was never recorded; the D1 location
 * hint and Smart Placement decisions, DECISIONS row 171, are made from this
 * line). `served_by_region` and `served_by_primary` are D1's own metadata on
 * every result; `colo` is the PoP the Worker ran in. One structured line,
 * never per request: an isolate serves thousands.
 */
let regionLogged = false;
function logServedByRegion(c: Context<AppContext>, meta: D1Meta | undefined): void {
  if (regionLogged || !meta) return;
  regionLogged = true;
  const cf = (c.req.raw as Request & { cf?: { colo?: string; country?: string } }).cf;
  console.log(
    JSON.stringify({
      event: 'd1_region',
      served_by_region: meta.served_by_region ?? null,
      served_by_primary: meta.served_by_primary ?? null,
      colo: cf?.colo ?? null,
      country: cf?.country ?? null,
      host: c.req.header('Host') ?? null,
    })
  );
}

// A GUEST'S FIRST SCREEN IS ONE BODY FOR EVERY GUEST (P2a): served from the
// colo's cache; a signed-in customer's carries their prices and is built.
homeRoutes.get('/', (c) => anonymousCached(c, { perViewer: true }, () => homePage(c)));

/**
 * THE GRADED SHELF, COUNTED — `GET /api/home/graded` (speed audit 2026-10-16).
 * «كل الفئات» draws a «المستعمل» banner while graded stock exists: how many
 * (the home shelf's own rows, `openBoxShelf`, at most 12) and one photograph.
 * It read the WHOLE /api/home for those two facts — 10 KB on the wire and
 * 47 KB of JSON beside the page's own map. This answers them from the same
 * rows and the same cards (the photograph after the relational image
 * overlay): no price, no stock figure, nothing per viewer. Purged with
 * /api/home (worker/lib/edgePolicy.ts `cataloguePaths`).
 */
homeRoutes.get('/graded', (c) => anonymousCached(c, {}, () => gradedSummary(c)));

async function gradedSummary(c: Context<AppContext>): Promise<Response> {
  const rows = await openBoxShelf(c.env.DB);
  let photo: { src: string; product_id: string } | null = null;
  if (rows.length > 0) {
    const cards = await resolveProductCards(c.env.DB, rows, await pricingCtx(c), null, 'sellable');
    for (const r of rows) {
      const lead = cardLeadPhoto(cards.get(String(r.id)) ?? {});
      if (lead) {
        photo = { src: lead.src, product_id: String(r.id) };
        break;
      }
    }
  }
  return c.json({ success: true, count: rows.length, photo });
}

async function homePage(c: Context<AppContext>): Promise<Response> {
  const db = c.env.DB;
  const ctxPromise = pricingCtx(c);
  const settingsPromise = getSettings(db, PUBLIC_SETTING_KEYS);
  const displayRatePromise = getPublicDisplayRate(db);
  const cardIndexPromise = catalogIndexFor(db).catch(() => null);
  const L = {
    visible: (alias?: string) => optimisticVisible(db, alias),
    sellable: (alias?: string) => optimisticSellable(db, alias),
    sellableFlag: (alias?: string) => optimisticSellableFlag(db, alias),
  };

  // Shelf selection uses shared discount rules, never the viewer's tier. It
  // can start while their live membership is read; pricing still awaits ctx.
  // pricingInputsFor coalesces with pricingCtx's existing read on a cold isolate.
  const discountedPromise = pricingInputsFor(db).then((inputs) => {
    const nowIso = new Date().toISOString();
    const reach = discountedWhere({ benefitRules: inputs.benefitRules, benefitNowIso: nowIso }, { offersAt: nowIso });
    return runListed(
      db,
      `SELECT * FROM products
        WHERE ${L.sellable('products')} AND composition = ''
          AND ${reach.sql}
        ORDER BY created_at DESC LIMIT 10`,
      (q) => db.prepare(q).bind(...reach.params).all<Record<string, unknown>>()
    );
  });
  const latestBrand = homeLatestBrandSql();
  const latestPromise = runListed(
    db,
    `SELECT *, ${L.sellableFlag('products')} AS sellable_now FROM products
      WHERE ${L.visible('products')} AND (products.composition = '' OR ${L.sellable('products')})${latestBrand.sql}
      ORDER BY sellable_now DESC, created_at DESC LIMIT ${HOME_LATEST_LIMIT}`,
    (q) => db.prepare(q).bind(...latestBrand.params).all<Record<string, unknown>>()
  );

  // Only the product rows gate their relations. The old all-screen barrier
  // made every photo/price read wait for settings -> category counts as well.
  // Graded reference prices need only the graded rows, so join this wave too.
  const productsPromise = Promise.all([discountedPromise, latestPromise, openBoxShelf(db)]).then(
    async ([discounted, latest, openBoxRows]) => {
      logServedByRegion(c, latest.meta);
      const latestRows = homeLatest(latest.results ?? []);
      const homeRows = new Map<string, { id: string; inventory_mode: unknown }>();
      for (const r of [...discounted.results, ...latestRows, ...openBoxRows]) {
        homeRows.set(String(r.id), { id: String(r.id), inventory_mode: r.inventory_mode });
      }
      const ids = [...homeRows.keys()];
      const referenceIds = [...new Set(openBoxRows
        .map((r) => parseConditionDoc(r.condition_doc)?.new_product_id)
        .filter((id): id is string => typeof id === 'string' && id !== ''))];
      const referencePricesPromise = referenceIds.length
        ? runListed(
            db,
            `SELECT id, price_iqd FROM products WHERE ${L.sellable('products')} AND id IN (${referenceIds.map(() => '?').join(',')})`,
            (q) => db.prepare(q).bind(...referenceIds).all<{ id: string; price_iqd: number }>()
          ).then(({ results }) => {
            const referencePrices = new Map<string, number>();
            for (const r of results ?? []) referencePrices.set(String(r.id), Number(r.price_iqd) || 0);
            return referencePrices;
          })
        : Promise.resolve(new Map<string, number>());
      const [views, pooled, offers, referencePrices] = await Promise.all([
        loadRelationsViews(db, [...homeRows.values()]),
        degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(db, ids), new Set<string>()),
        degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(db, ids.map(subjectOf)), EMPTY_OFFERS()),
        referencePricesPromise,
      ]);
      return { discounted: discounted.results, latestRows, openBoxRows, views, pooled, offers, referencePrices };
    }
  );

  const [settings, categories, brands, ctx, display, cardIndex, products] = await Promise.all([
    settingsPromise,
    // Keep the owner's assigned bento sections even beyond the usual tree caps.
    settingsPromise.then((s) => homeCategoryTree(c.env.DB, {
      keep: new Set(Object.values(normalizeHomeBento(s.homeBento)).map((a) => a!.category)),
    })),
    runListed(
      db,
      `WITH counted AS (
         SELECT b.id, b.slug, b.name_ar, b.name_en, b.name_ckb,
                (SELECT COUNT(*) FROM products p
                  WHERE p.brand_id = b.id AND ${L.visible('p')}) AS n
           FROM brands b
          WHERE b.active = 1
       )
       SELECT id, slug, name_ar, name_en, name_ckb,
              SUM(n) OVER (PARTITION BY COALESCE(NULLIF(name_en,''), name_ar)) AS product_count
         FROM counted
        WHERE n = (SELECT MAX(n) FROM counted b2
                    WHERE COALESCE(NULLIF(b2.name_en,''), b2.name_ar)
                        = COALESCE(NULLIF(counted.name_en,''), counted.name_ar))
        GROUP BY COALESCE(NULLIF(name_en,''), name_ar)
        ORDER BY product_count DESC, name_en
        LIMIT 12`,
      (q) => db.prepare(q).all<Record<string, unknown>>()
    ),
    ctxPromise,
    displayRatePromise,
    cardIndexPromise,
    productsPromise,
  ]);

  const raw = projectPublicSettings(settings);
  const safeSettings = {
    ...raw,
    homeBanners: normalizeHomeBanners(raw.homeBanners),
    homeSectionItems: normalizeSectionItems(raw.homeSectionItems),
    ...display,
  };

  // A product often occurs in several shelves. Resolve its card once within
  // THIS response, keeping catalog-only and sellable projections distinct.
  // Nothing (including membership prices or stock) is cached across requests.
  const cards = new Map<string, Record<string, unknown>>();
  const featuredPromo = await cardPromotion(c.env.DB, [...products.discounted, ...products.latestRows], ctx, products);
  const cardFor = (row: Record<string, unknown>, sellable: boolean): Record<string, unknown> => {
    const id = String(row.id);
    const key = `${id}:${sellable}`;
    const found = cards.get(key);
    if (found) return found;
    const card = cardShape(publicWithDisplayPrice(
      row, ctx, { sellable }, products.views.get(id), undefined,
      products.offers.get(offerKey(subjectOf(id))), products.pooled.has(id)
    ));
    const result = cardIndex && String(row.composition ?? '') === '' ? withCardKnowledge(card, row, cardIndex) : card;
    if (sellable) showPromotion(result, featuredPromo);
    cards.set(key, result);
    return result;
  };
  const openBoxCards = products.openBoxRows.map((p) => {
    const card = cardFor(p, true);
    const condition = parseConditionDoc(p.condition_doc);
    const reference = condition?.new_product_id ? products.referencePrices.get(condition.new_product_id) : undefined;
    const saving = conditionSaving(Number(card.display_price_iqd ?? card.price_iqd ?? 0), reference);
    return saving ? { ...card, condition_reference: saving } : card;
  });

  return c.json({
    success: true,
    settings: safeSettings,
    discounted: products.discounted.map((p) => cardFor(p, true)),
    latest: products.latestRows.map((p) => cardFor(p, sellableNowOf(p))),
    categories,
    brands: brands.results.filter((r) => Number(r.product_count) > 0),
    siteMedia: resolveSiteMedia((safeSettings as Record<string, unknown>).mainPageMedia),
    open_box: openBoxCards,
  });
}

// ------------------------------------------------------- home shelves (§below the fold)

/**
 * THE SECOND REQUEST THE HOME PAGE MAKES, and the reason it is second.
 *
 * `/api/home` is what the first screen waits on. These shelves — best sellers,
 * flash deals, the combo rail, the filament shuffle, the two rotating tiles —
 * are all below the fold, so making the paint wait on them would slow the page
 * every visitor sees to serve the part most of them scroll past. They are
 * fetched after it, and a slow or failed answer here costs the shopper nothing
 * they are currently looking at.
 *
 * EVERY SHELF IS PRICED THROUGH ONE RESOLUTION. The queries in
 * worker/lib/homeShelves.ts return IDS; the rows are read once, the relational
 * overlay and the offer windows are loaded once for all of them together, and
 * every card goes through the same `publicWithDisplayPrice` the product page
 * and the cart use. No shelf computes a discount of its own — that is how a
 * page ends up quoting a number the checkout refuses.
 *
 * A SHELF THAT CANNOT BE BUILT IS ABSENT, NOT WRONG. Each one degrades to an
 * empty list only where the doctrine in worker/lib/membershipBenefits.ts
 * permits it: a missing TABLE genuinely holds no rows. `offer_windows`
 * (migration 0060) is the one that matters here, and "no offers table" really
 * does mean "no offer is running".
 */
homeRoutes.get('/sections', (c) => anonymousCached(c, { perViewer: true }, () => homeSections(c)));

async function homeSections(c: Context<AppContext>): Promise<Response> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  /**
   * The filament root, by SLUG rather than by the seeded id.
   *
   * Nothing else in the worker matches on a seed id, and an owner may rename,
   * re-parent or replace this branch. Looking it up by slug means a shop that
   * calls its materials section something else still gets a shelf, and one
   * that has no such section gets no shelf instead of an error.
   *
   * It is the ONLY read the filament shelf depends on, so it flies with the
   * first wave and only the shelf's own subtree query waits for it (P2a) —
   * the other three shelves and the pricing context no longer queue behind
   * one row.
   */
  const filamentRootPromise = c.env.DB
    .prepare("SELECT id FROM catalogs WHERE slug IN ('printing-materials','fdm-materials') AND active = 1 ORDER BY parent_id IS NOT NULL LIMIT 1")
    .first<{ id: string }>();
  // The cards' knowledge line (§G.5) names the section from the taxonomy: memoised, in the first wave.
  const cardIndexPromise = catalogIndexFor(c.env.DB).catch(() => null);

  const [bestIds, dealIds, filamentPool, featured, ctx] = await Promise.all([
    bestSellerIds(c.env.DB),
    degradeIfSchemaMissing('offers (migration 0060)', () => flashDealIds(c.env.DB, nowIso), [] as string[]),
    filamentRootPromise.then((root) => (root ? filamentCandidateIds(c.env.DB, root.id) : ([] as string[]))),
    featuredIds(c.env.DB),
    pricingCtx(c),
  ]);

  // The shuffle happens here, over ids, with a seed that is stable inside a
  // ten-minute bucket — see homeShelves.ts for why not ORDER BY RANDOM().
  const filament = seededShuffle(filamentPool, shuffleSeed(nowMs)).slice(0, SHELF_LIMIT);

  const wanted = [...new Set([...bestIds, ...dealIds, ...filament, ...featured])];
  if (wanted.length === 0) {
    return c.json({ success: true, best_sellers: [], flash_deals: [], filament: [], super_deals: [] });
  }

  const ph = wanted.map(() => '?').join(',');
  const rowsPromise = c.env.DB
    .prepare(`SELECT * FROM products WHERE id IN (${ph})`)
    .bind(...wanted)
    .all<Record<string, unknown>>()
    .then(({ results }) => results);

  const [rows, views, offers, pooled] = await Promise.all([
    rowsPromise,
    loadRelationsViewsForIds(c.env.DB, wanted, rowsPromise.then((rows) => rows.map((r) => ({ id: String(r.id), inventory_mode: r.inventory_mode })))),
    degradeIfSchemaMissing('offers (migration 0060)', () => loadOffers(c.env.DB, wanted.map(subjectOf)), EMPTY_OFFERS()),
    degradeIfSchemaMissing('mystery pools (migration 0061)', () => activePoolProductIds(c.env.DB, wanted), new Set<string>()),
  ]);

  const cardIndex = await cardIndexPromise;
  const cardById = new Map<string, Record<string, unknown>>();
  for (const p of rows) {
    const id = String(p.id);
    const card = cardShape(
      publicWithDisplayPrice(
        p,
        ctx,
        // Every shelf here is read through the SELLABLE predicate (homeShelves.ts, rule R4).
        { sellable: true },
        views.get(id),
        undefined,
        offers.get(offerKey(subjectOf(id))),
        pooled.has(id)
      )
    );
    // The same knowledge line as the listing's card (§G.5); never on a composition card.
    cardById.set(id, cardIndex && String(p.composition ?? '') === '' ? withCardKnowledge(card, p, cardIndex) : card);
  }
  showPromotion(cardById.get(SNAPMAKER_U1), await cardPromotion(c.env.DB, rows, ctx, { views, offers, pooled }));
  // `IN (...)` does not preserve the ranking each query established, so the
  // order is re-applied from the id lists rather than read off the rows.
  const pick = (ids: string[]) => ids.map((id) => cardById.get(id)).filter((x): x is Record<string, unknown> => !!x);

  return c.json({
    success: true,
    best_sellers: pick(bestIds),
    flash_deals: pick(dealIds),
    filament: pick(filament),
    super_deals: pick(featured),
  });
}

/** Enrich already-listed cards only. As in the quote route, prices and sales
 * modes come from the live relations for this viewer, never from the index. */
export async function visualQuotes(db: D1Database, rows: Record<string, unknown>[], ctx: PricingCtx) {
  const ids = rows.map(r => String(r.id));
  const [views, offers, pools] = await Promise.all([
    loadRelationsViews(db, rows.map(r => ({id:String(r.id),inventory_mode:r.inventory_mode}))),
    loadOffers(db, ids.map(id => subjectOf(id))),
    activePoolProductIds(db, ids),
  ]);
  const products = new Map(rows.map(row => {
    const id = String(row.id);
    const view = views.get(id);
    const doc = view ? applyRelations(parseProductRow(row), view) : parseProductRow(row);
    const variants = new Map((view?.variants ?? []).map(v => [v.combo_key,v]));
    const prices = new Map(skuLevelSelections(doc,view).map(s => [s.combo_key,s]));
    return [id, {row, view, doc, choices: sellableSkus(doc, view), variants, prices}];
  }));
  return (card: Record<string, unknown>, requested: string[], colour: string | null, expand: boolean) => {
    const id = String(card.id);
    const {row,view,doc,choices,variants,prices} = products.get(id)!;
    if (!view || row.composition || pools.has(id)) {
      return requested.length || colour || expand ? [] : [{product:card, ids:[], colour:null, label:''}];
    }
    const inventory = snapshotFrom(view, {stock:doc.stock,reserved:Number(row.stock_reserved ?? 0),low_stock_threshold:null});
    const matched = choices.skus.filter(s => requested.every(v => s.option_value_ids.includes(v)) && (!colour || s.color?.id === colour));
    if (!matched.length && !choices.overflow && (requested.length || colour)) return [];
    // Expand only genuine complete cells from the same bounded grid as pricing.
    // The caller paginates the results, including multiple packs of one shade.
    const targets = expand ? matched.map(s => ({values:s.option_value_ids, color:s.color?.id ?? null})) :
      [{values:requested, color:colour}];
    return targets.flatMap(({values, color}) => {
      const ids = quoteOptionValueIds(values, null, view);
      const key = selectionKey(ids,color);
      const variant = variants.get(key);
      if (expand && (variant ? !variant.active : view.inventory_mode === 'VARIANT_COMBINATION')) return [];
      const names = (o?: {name_en:string; name_ar?:string|null; name_ckb?:string|null}) =>
        o?.name_en.trim() || o?.name_ar?.trim() || o?.name_ckb?.trim() || '';
      const options = ids.map(v => view.values.find(o => o.id === v));
      const label = [...options.map(names), names(view.colors.find(o => o.id === color))].filter(Boolean).join(' / ');
      const pack = expand ? options.filter(o => {
        const group = view.groups.find(g => g.id === o?.group_id);
        return ['spool','pack','units','size'].includes(group?.kind ?? '') || (group?.kind !== 'color' &&
          /\b(?:spools?|refills?|packs?|rolls?|units?|\d+(?:[.,]\d+)?\s*(?:kg|g|pcs))\b|بكرة|بكرات|تعبئة|كغم|كغ/i.test(names(o)));
      }).map(names).filter(Boolean).join(' / ') : '';
      const product = { ...card };
      const base = { product, ids, colour:color, label, pack, variant_id:variant?.id };
      if (ids.length !== values.length) return [];
      if (choices.overflow && !checkSelection(doc,view,ids,color).ok && (ids.length || color)) return [];
      if (ids.length || color) {
        if (selectionUnoffered(doc, view, ids, color)) return [];
        if (doc.sku_strict && !skuPriced(doc, key) && namesUnpricedChoice(doc,view,ids,color)) return [];
      }
      const state = saleAvailability(doc, {
        optionValueIds:ids, colorId:color, qty:1, inventory, links:view.links,
        transportDefaults:ctx.transportDefaults, capacity:capacityFrom(view,ids),
      });
      if (!state.selection.complete) return expand ? [] : [base];
      const sellable = !!Number(row.sellable_now) && card.price_status === 'priced' && (!doc.sku_strict || skuPriced(doc,key));
      const available = sellable && state.modes.some(m => m.type === 'direct_sale' && m.usable);
      const preorder = sellable && !available && state.modes.some(m => m.type === 'pre_order' && m.usable);
      if (ids.length || color) {
        product.direct_stock_available = available ? state.stock.available : 0;
        product.sale_types = available ? ['direct_sale'] : preorder ? ['pre_order'] : [];
        product.selling_type = preorder ? 'pre_order' : 'direct_sale';
        if (Number(row.stock_count_hidden)) product.stock_count_hidden = true;
      }
      if (sellable && (ids.length || color)) {
        const sku = prices.get(key);
        const price = levelPrice(doc,ctx,offers.get(offerKey(subjectOf(id))),ids[0] ?? null,color,Date.now(),
          available || !sku ? {combo_key:key,option_id:ids[0] ?? null, option_value_ids:ids,color_id:color,transport_method:null} : sku);
        if (price.applied_iqd > 0) {
          for (const field of Object.keys(product)) if (field.startsWith('display_') && field.includes('usd')) delete product[field];
          Object.assign(product, {
            display_price_iqd:price.applied_iqd, display_regular_iqd:price.regular_iqd,
            display_offer_before_iqd:price.offer_before_iqd ?? null,
            display_offer_saving_percent:offerSavingPercent(price.offer_before_iqd ?? null,price.applied_iqd),
            display_prime_iqd:null, display_pro_iqd:null, display_from:false,
            display_applied_tier:price.applied_tier, price_estimate:selectionEstimated(doc,ids,color),
          });
          delete product.automatic_coupon;
        }
      }
      return [{...base,available,preorder}];
    });
  };
}
