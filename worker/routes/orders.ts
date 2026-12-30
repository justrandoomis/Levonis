import { Hono } from 'hono';
import { customerInspectionReports } from '../lib/serviceTasks';
import { listing } from '../lib/listing';
import { announceStoreOrder } from '../lib/chatCards';
import { notifyOrderCreditAvailable } from '../lib/merchantNotify';
import type { Context } from 'hono';
import type { AppContext, Env, SessionUser } from '../lib/types';
import { rootDomainFrom, storeUrl } from '../lib/hosts';
import { safeParse } from '../lib/types';
import { orderBreakdown } from '../lib/orderBreakdown';
import { stripFinancials } from '../lib/adminScope';
import { stripInventoryProvenance } from '../lib/inventoryProvenancePrivacy';
import { SESSION_CACHE_CONTROL } from '../lib/edgePolicy';
import { OrderFilesNotFound, orderFilesFor } from '../lib/orderFiles';
import { customerOrderPricing, customerOrderTransport, customerWarranty, withoutUsdTwins } from '../lib/customerPricing';
import { isUsdCents } from '@levonis/pricing/usdCents';
import { requireAuth, badRequest, conflict, notFound, str, int, unavailable, HttpError, isPlatformAdmin } from '../lib/http';
import { assertFinancialScope } from '../lib/walletAdjust';
import { cartLineSelect } from '../lib/cartLineProjection';
import { newId, newOrderId } from '../lib/crypto';
import { productImageForSelection } from '../lib/productSelectionImage';
import {
  EMPTY_PHYSICAL_DIMENSIONS,
  resolveSelectionPhysicalDimensions,
  type PhysicalDimensions,
} from '../lib/physicalDimensions';
import { deliversToHome, getSetting, getSettings, printerNoteIqdFrom } from '../lib/settings';
import { getOfficialUsdRate } from '../lib/fx/officialRate';
import type { DeliveryMethod, CheckoutPaymentMethod, ProPriorityDeliveryConfig, GiniPolicy } from '../lib/settings';
import { addDays, baghdadDay, baghdadDayOf, isDay } from '../lib/baghdadTime';
import { COMPOSED_SNAPSHOT, costSnapshot, type CostBasis } from '../lib/financeLedger';
import { orderInsertStatement, orderItemInsertStatement } from '../lib/orderRows';
import { checkFilamentLimits, filamentLimitDetails, filamentLimitError, phoneKey, type FilamentLimitVerdict, type FilamentLimitsConfig } from '../lib/filamentLimits';
import { tableColumns } from '../lib/schemaColumns';
import { engineBasisOf, v2EstimateOf } from '../lib/pricingEngine/orderBasis';
import { cleanStartInstalled } from '../lib/engineInstalled';
import {
  MAX_DELIVERY_DAYS,
  dayLabel,
  deliveryWindow,
  validateDeliveryDay,
  type DeliveryDayPolicy,
} from '../lib/deliveryDay';
import {
  randomColourRow,
  resolveCartLine,
  pricingContextFrom,
  publicBreakdown,
  resolveCartBundles,
  selectionFromCartRow,
  refuseIncompleteSelection,
  giftLineFacts,
  giftRefusalError,
  type ColorTag,
} from './cart';
import {
  giftCheckoutRefusalCode,
  giftEntitlementIdOf,
  giftPricingBlock,
  giftShelfUnitIqd,
  giftTransportSnapshot,
  giftUnitValueOf,
  unpricedGiftResolved,
  giftVerdictRefusal,
  verifyGiftCartLines,
  type GiftPricingBlock,
} from '../lib/gifts/cartLine';
import { voidReviewGiftsOfOrder } from '../lib/gifts/reviewCode';
import { compositionUsdTwins, type ResolvedBundle } from '../lib/bundleRead';
import {
  allocateComponentValue,
  loadCompositionMembers,
  memberSnapshot,
  resolveComponentCounter,
} from '../lib/bundleComposition';
import { applyMysteryToBundles, resolveCartMystery } from '../lib/bundleCart';
import {
  drawMysteryLine,
  refuseMystery,
  type MysteryContext,
  type MysteryDraw,
} from '../lib/mysteryLine';
import {
  activePoolProductIds,
  allocationStatement,
  drawAuditStatement,
} from '../lib/mysteryDraw';
import { mysteryRefusal } from '../lib/mystery/issues';
import {
  isRevealed,
  loadAllocations,
  mysteryProjection,
  paidOrderIds,
  revealStampStatement,
  type AllocationRow,
} from '../lib/mysteryReveal';

/** One mystery cart line, resolved and drawn ONCE in the checkout pre-pass and
 *  read by all three `priceLines` passes and by the quote (§5.3, §7.4). */
interface MysteryLineResolution {
  ctx: MysteryContext;
  draw: MysteryDraw;
  cartItemId: string;
}
import {
  componentFeeBreakdown,
  componentFeesIqd,
  componentVariantLabel,
  compositionOptionSnapshot,
  includedComponents,
  refuseComposition,
  refusePhysicalLines,
} from '../lib/bundleCart';
import { loadOffers, offerEligible, offerKey, offerPriceRefusal, offerRedemptionStatement, offerUsdSnapshot, subjectOf } from '../lib/offers';
import {
  allowedPaymentMethods,
  isBnpl,
  isCod,
  isFinancedPaymentMethod,
  isPaymentMethodAllowed,
  isGini,
  GINI_ORDER_NO_RE,
  isPrepaid,
  preorderPricingFor,
  PAYMENT_METHOD_NOT_ALLOWED,
  PRICE_ESTIMATE_PAYMENT_NOT_ALLOWED,
} from '../lib/paymentPolicy';
import { selectionKey, skuEstimated } from '../lib/commercialState';
import { isEstimateRow } from '../lib/priceEstimateLabel';
import { ESTIMATE_NOTICE_VERSION, estimateServerMessage } from '@levonis/contracts/priceEstimates';
import {
  attachEstimateStates,
  estimateChannelOf,
  estimateCheckoutStatements,
  estimateOrderingEnabled,
  isEstimateCheckoutAbort,
  withEstimateSnapshot,
  type EstimateChannel,
  type EstimateCheckoutLine,
} from '../lib/orderEstimates';
import { SKU_STRICT_ERROR, goodsBaseUnitIqd, type PreorderPricing } from '../lib/pricing';
import { printerProductIds } from '../lib/printerIdentity';
import { catalogIndexFor } from '../lib/catalogPresentation';
import { MAINTENANCE_ROOT_ID, maintenanceFor, type MaintenanceTarget } from '../lib/printerFits';
import { printerHomeDeliveryAdvanceIqd } from '../lib/printerAdvance';
// «مهرجان الشتاء» (DECISIONS row 386): delivery, courier tax and printer advance perks.
import { activeEventFromSettings, eventGrantAllowed, eventPerk, type ActiveWinterEvent } from '../lib/winterEvent';
import { winterPackProductId } from '../lib/winterFilamentPack';
import { winterPackLinesMatch, winterPackOrderNameOf, winterPackSize, KIT_WINTER_PACK_ONLY } from '@levonis/pricing/winterFilamentPack';

/** «مهرجان الشتاء»: a winter-pack kit line carries the pack's readable name (`title`, ar/en/ckb); {} otherwise. */
const winterPackTitled = (kitId: unknown) => {
  const title = winterPackOrderNameOf(kitId);
  return title ? { title } : {};
};
import { giniSplit, giniHoldUntil, giniStateOf } from '../lib/gini';
import { refuseNonPrinterWarranty } from '../lib/warrantyPlans';
import { lineOrderType, saleAvailability } from './products';
import { capacityFrom, EMPTY_RELATIONS, loadRelationsViews, snapshotFrom } from '../lib/productOverlay';
import { demandByCounter } from '../lib/aggregateDemand';
import {
  planInventory,
  reservationFenceStatement,
  resolveForOrderType,
  stockRowKey,
  type OrderType,
} from '../lib/inventory';
import { dailyUserHash, emitFromRequest, eventsEnabled, outboxStatement, pumpAfter, waitUntilFrom } from '../lib/eventBus';
import { queueMetaInitiateCheckout, queueMetaPurchase } from '../lib/metaCapi';
import { serverMessage } from '@levonis/contracts/costRefusals';
import { CheckoutStartedV1 } from '@levonis/contracts/events/v1/CheckoutStarted';
import { OrderCreatedV1 } from '@levonis/contracts/events/v1/OrderCreated';
import { planOrderReturn } from '../lib/orderInventory';
import { planOrderFinanceSnapshot } from '../lib/orderFinance';
import { cancelledOrderRefundStatements, orderReturnMoved, returnedOrderCancelRefusal, storeCancellationTerms } from '../lib/orderCancelOps';
import { voidPendingPriceAdjustmentStatement } from '../lib/orderPriceAdjust';
import {
  cancelStoreOrder,
  confirmStoreOrderReceipt,
  notifyMerchantOfStoreOrder,
  STORE_RELEASE_DAYS,
} from '../lib/storeOrderOps';
import type { StockMove, StockResolution, StockTarget } from '../lib/inventory';
import { benefits, pricingTierContext, preorderGiftFor, shippingEntitlementContext } from '../lib/entitlements';
import {
  activeBenefitRules,
  ancestryFor,
  catalogAncestry,
  currentBenefitVersionId,
  degradeIfSchemaMissing,
  isSchemaMissing,
  resolveOrderBenefits,
  resolveProductBenefits,
} from '../lib/membershipBenefits';
import type { BenefitLineInput, ProductBenefits } from '../lib/membershipBenefits';
import {
  walletFreeDeliveryPublic,
  walletFreeDeliveryVerdict,
  type WalletFreeDeliveryConfig,
  type WalletFreeDeliveryLine,
  type WalletFreeDeliveryOutcome,
} from '../lib/walletFreeDelivery';
import type { ShippingBenefit, TaxBenefit } from '@levonis/pricing/membershipBenefits';
import type { Tier as PricingTier } from '../lib/pricing';
import type { PreorderGiftConfig, TierStatus } from '../lib/entitlements';
import {
  bnplCancellationStatement,
  bnplChargeStatement,
  bnplDueAt,
  bnplEligibility,
  type BnplEligibility,
} from '../lib/bnpl';
import { priorityDeliveryVerdict, type PriorityDeliveryVerdict } from '../lib/priorityDelivery';
import { addMonths, automaticCoupon, validateCoupon } from '../lib/membershipOps';
import { allocateCoupon, allocateCouponPool, type CouponContext, type CouponRule, type PoolCoupon, type PoolUse } from '@levonis/pricing/coupons';
import { couponDeliveryMethod, couponLinesOf, couponNamesDelivery, productCouponFactsFromRows, transportOf } from '../lib/couponLines';
import { TradeInError, isTradeInCreditFenceAbort, tradeInCouponLine, tradeInCreditFence } from '../lib/tradeIn';
import { tradeInV2Installed } from '../lib/tradeInSchema';
import {
  getAvailableBalances,
  readWalletDust,
  usdSpendStatement,
  walletIqdAvailable,
  walletSpendCents,
} from '../lib/walletOps';
import { buildSupportSnapshot } from '../lib/supportCode';
import {
  eligibleMerchandiseIqd,
  netEligibleIqd,
  pointsForEligibleIqd,
  capRedeemablePoints,
  resolvePointsRule,
  getPointsRuleConfig,
  buildPurchaseAccrual,
  buildSettlementStatements,
  recordOrderSettlement,
  releaseAccrualForOrder,
  getOrderPointsSnapshots,
} from '../lib/pointsOps';
import type { PointsRule, OrderPointsSnapshot } from '../lib/pointsOps';
import { audit, auditStatements } from '../lib/audit';
import { rateLimit } from '../lib/ratelimit';
import { couponDeliveryBase, quoteShipping } from '../lib/shipping';
import { allocateCareOffers, careOffersOfSnapshot, type AppliedCareOffer } from '../lib/carePartGrants';
import { spendableCareOffers } from '../lib/carePartOfferCaps';
import { careRefusal } from '../lib/careClaims';
import { deliveryCharge, type DeliveryPolicy } from '../lib/storeDelivery';
import { normalizeGovernorate } from '../lib/iraqGovernorates';
import { productCatalogPlacements } from '../lib/printerIdentity';
import type { ProductDeliveryMethod, ShippingConfig, ShippingItem, ShippingQuote } from '../lib/shipping';
import { codDeliveryTaxIqd } from '../lib/codTax';
import { getRequiredCheckoutPolicies, preparePolicyAcceptance, isPolicyAcceptanceConflict } from '../lib/policyOps';
import { cartShippingType, typeForTransport, SHIPPING_TYPE_LABELS } from '../lib/shippingType';
import { initOrderStage, orderEndsAtTheDoor, stagePath, stageRowFrom } from '../lib/orderStageOps';
import { stageLabel, stagesFor, stageForLegacyStatus } from '../lib/orderStages';
import type { OrderStage } from '../lib/orderStages';
import { maskSerial } from '../lib/deviceOps';
import { serialAssignmentsInstalled } from '../lib/serialPolicy';
import { tradedInSql, unitCoverage, unitIdentity } from '../lib/deviceCustody';
import type { ShippingType } from '../lib/shippingType';
import type { PolicyRef } from '../lib/policyOps';
import { createInvoiceForOrder } from '../lib/invoices';
import { announceAfterResponse, orderAnnouncement, orderTopic } from '../lib/adminTopicRouting';
import { orderConfirmKeyboard } from '../lib/orderTelegramConfirm';
import { notifyOrderPlaced } from '../lib/orderNotify';
import { SERVICES_CODES, servicesAtCheckout, deliveryChooseAtOf, personalActiveOf, KIT_CHANGED, KIT_WITHOUT_PRINTER, MEMBERSHIP_NOT_OFFERED, MEMBERSHIP_NOT_WITH_BNPL, MEMBERSHIP_PRICE_CHANGED, offeredMembershipTiers } from '@levonis/pricing/printerServices';
import { activateOrderMembership, orderMembershipPublic, orderMembershipPurchases } from '../lib/orderMembershipSale';
import { addonLinesMatch, kitLinesMatch, offeredAddon, offeredKit } from '../lib/printerKits';
import { addonChanged, addonWithoutPrinter, applyPrinterDiscount, attachedLineOf, benefitRegularUnit, printerDiscountView, printerLineDiscount, type AppliedPrinterDiscount } from '../lib/printerOffers';
import { membershipPlanById, orderMembershipPendingRefusal, orderMembershipQuotePayload, quoteOrderMembership, tierLabel, type MembershipPlanRow } from './memberships';
import { publishedFromSetting } from '../lib/printerServices';
import { PRINTER_PERSONAL_PAUSED_TEXT, courierDeliveryOf, orderServicesView, serviceTaskStatements, servicesForMethod, SERVICES_DELIVERY_METHOD_MESSAGE, SERVICES_DELIVERY_METHOD_TEXT, SERVICES_PICKUP_METHOD, SERVICES_PICKUP_METHOD_MESSAGE, SERVICES_PICKUP_METHOD_TEXT, withAttachedLink, withServicesSnapshot } from '../lib/printerServices';
import { sameAccount } from '../lib/chatAccount';

/**
 * 409 PRODUCT_CURRENTLY_UNAVAILABLE naming the products (the clean start, spec addendum A.5): a line
 * whose product is hidden, held or not V2-published. Ids only — never a price or a legacy number.
 */
export function productsUnavailable(productIds: readonly string[]): HttpError {
  return new HttpError(409, serverMessage('PRODUCT_CURRENTLY_UNAVAILABLE'), 'PRODUCT_CURRENTLY_UNAVAILABLE', { product_ids: [...productIds] });
}

export const orderRoutes = new Hono<AppContext>();
orderRoutes.use('*', requireAuth);
// «استلمت طلبي» from a chat card names the account its screen was drawn for (src/lib/chatCommerceApi.ts).
orderRoutes.use('/:id/confirm-receipt', sameAccount);

/**
 * THE CEIL THAT USED TO LIVE HERE IS GONE, AND THIS IS WHERE IT WENT.
 *
 * `function iqdToUsdCents(iqd, rate) { return Math.ceil((iqd * 100) / rate); }`
 * — «rounded up so the wallet never undercharges» — had exactly two callers,
 * both of them the wallet's share of a checkout. It is the SECOND door that
 * refused the customer in «الرصيد غير كافي»: a wallet credited by the owner's
 * floor holds 3,571 cents for a typed 50,000 د.ع, and applying 50,000 د.ع
 * through the ceil asked for 3,572 — one cent more than the same 50,000 د.ع
 * put in. Raising the reported balance alone would have moved the refusal from
 * one line to the next and downgraded its message from the explicit Arabic
 * printer sentence to a bare English one.
 *
 * The rule it expressed is NOT abandoned: a RESERVATION must never under-hold
 * the debt it guarantees, and worker/lib/escrowOps.ts still ceils for every
 * hold. A wallet application is not a reservation. It spends in the unit the
 * wallet is denominated in, at the same floor the credit used, and records the
 * dinars on the debit (migration 0108) so the balance falls by the figure the
 * customer was shown. That conversion is `walletSpendCents`
 * (worker/lib/walletOps.ts), shared now with the community store checkout and
 * the membership purchase so the three cannot disagree about whether a wallet
 * covers a dinar price.
 */

/**
 * The id as ANALYTICS sees it — and the enum swallows anything it has no
 * name for. This used to fall through to 'wallet' for every id that was
 * neither BNPL nor cash, so a Gini order would have been published as a
 * wallet purchase: a payment method that moved no Levo money at all counted
 * as the one that moves nothing but. The contract enum
 * (packages/contracts/src/events/common.ts) carries 'gini' now, and this
 * tests for it before the fallback rather than after.
 */
const eventPaymentMethod = (id: string): 'wallet' | 'cash' | 'bnpl' | 'gini' =>
  isBnpl(id) ? 'bnpl' : isGini(id) ? 'gini' : isCod(id) ? 'cash' : 'wallet';

/**
 * §5 unified financial snapshot: ONE server-computed money view every cart,
 * checkout, order-detail, admin-prep and invoice screen reads — no screen
 * recomputes totals on its own.
 *
 * Honesty rules encoded here:
 *  - merchandise is separated from fees; shipping/transport/warranty never
 *    earn points and are never covered by them.
 *  - the wallet is a PAYMENT MEANS, not a discount: wallet_applied never
 *    reduces the merchandise price, it settles part of the total.
 *  - a COD balance is never "paid" at creation. payment_state is derived from
 *    RECORDED collections when they were loaded, otherwise from what was
 *    actually prepaid — never from the order merely existing.
 *  - the support code is attribution only: it appears with an explicit
 *    zero monetary effect, never as a discount line.
 *
 * `points` and `settlement` require the accrual/settlement snapshot; callers
 * that do not load it (e.g. the admin order list) receive null there rather
 * than a fabricated zero.
 */
function financialSnapshot(
  o: Record<string, unknown>,
  items: Record<string, unknown>[],
  snap?: OrderPointsSnapshot
) {
  const coupon = safeParse<{ discount_iqd?: number } | null>(o.coupon_snapshot, null);
  const couponDiscount = coupon ? Number(coupon.discount_iqd) || 0 : 0;
  const subtotal = Number(o.subtotal_iqd) || 0;
  // Legacy orders (pre-0014) have no stored merchandise column — recompute it
  // from the per-line pricing snapshots instead of pretending 0 is real.
  const merchandise =
    o.merchandise_iqd === null || o.merchandise_iqd === undefined
      ? eligibleMerchandiseIqd(
          items.map((it) => ({
            qty: Number(it.qty) || 0,
            unit_price_iqd: Number(it.unit_price_iqd) || 0,
            pricing_snapshot: (it.pricing_snapshot as string | null) ?? null,
            warranty_snapshot: (it.warranty_snapshot as string | null) ?? null,
            transport_snapshot: (it.transport_snapshot as string | null) ?? null,
          }))
        )
      : Number(o.merchandise_iqd) || 0;
  const pointsUsed = Number(o.points_discount_iqd) || 0;
  const walletIqd = Number(o.wallet_applied_iqd) || 0;
  const codTax = Number(o.cod_tax_iqd) || 0;
  const total = Number(o.total_iqd) || 0;
  const due = Number(o.due_on_delivery_iqd) || 0;
  const bnplDue = Number(o.bnpl_due_iqd) || 0;
  /**
   * WHAT GINI ALREADY SETTLED, WHICH THIS VIEW WOULD OTHERWISE NEVER SEE.
   *
   * `paid` below is "wallet money, or what the courier actually collected" —
   * and a Gini order has neither for its goods. Gini paid them, outside
   * Levonis, before the order existed. Without this term the order reports
   * its FULL price outstanding for ever: at first only after a collection is
   * recorded (the delivery fee), which is the worst version of the bug,
   * because the number looks right on the order-detail screen until the
   * courier hands the fee in and then jumps to the whole product price.
   *
   * It is READ FROM THE STORED COLUMN, not inferred as `total - due`. The
   * subtraction happens to give the same answer today and stops doing so the
   * first time anything else is collected against the order.
   */
  const giniPaid = Number(o.gini_paid_iqd) || 0;
  const collected = snap ? snap.collected_iqd : null;
  const paid = giniPaid + (collected === null ? walletIqd : collected);
  const outstanding = Math.max(0, total - paid);
  const support = safeParse<Record<string, unknown> | null>(o.support_snapshot, null);
  /**
   * «مهرجان الشتاء» (owner, 2026-12-05): what the event waived on THIS order, read from its own frozen benefit
   * snapshot — the normal delivery fee and the courier tax — so the order screen strikes them in ice, then
   * «مجاني». Absent on every order the event did not touch.
   */
  const benefitSnap = safeParse<{
    shipping?: { promotion?: string; fee_before_benefit_iqd?: number };
    cod_tax?: { exemption_iqd?: number; exemption_source?: string };
  } | null>(o.benefit_snapshot, null);
  // The fee before the event, struck; on «توصيل VIP» the order still paid the VIP extra (shipping_iqd > 0).
  const winterBefore = Math.max(0, Math.trunc(Number(benefitSnap?.shipping?.fee_before_benefit_iqd) || 0));
  const winterDelivery =
    benefitSnap?.shipping?.promotion === 'winter_event' && winterBefore > (Number(o.shipping_iqd) || 0) ? winterBefore : 0;
  const winterCodTax =
    benefitSnap?.cod_tax?.exemption_source === 'winter_event' ? Math.max(0, Math.trunc(Number(benefitSnap.cod_tax.exemption_iqd) || 0)) : 0;

  return {
    // Goods vs fees — the points-eligible basis is merchandise only.
    merchandise_iqd: merchandise,
    fees_iqd: Math.max(0, subtotal - merchandise), // transport commissions + warranty fees
    subtotal_iqd: subtotal,
    coupon_discount_iqd: couponDiscount,
    // 1 point = exactly 1 IQD, applied to merchandise only.
    points_used: pointsUsed,
    points_value_iqd: pointsUsed,
    shipping_iqd: Number(o.shipping_iqd) || 0,
    cod_tax_iqd: codTax,
    delivery_waived: !!o.delivery_waived,
    ...(winterDelivery > 0 || winterCodTax > 0 ? { winter_waived: { delivery_iqd: winterDelivery, cod_tax_iqd: winterCodTax } } : {}),
    /** Signed sum of customer-approved price adjustments (migration 0140) — a line, never folded into the items. */
    price_adjustment_iqd: Math.trunc(Number(o.price_adjustment_iqd) || 0),
    total_iqd: total,
    // Payment means, with its ledger reference.
    wallet_applied_iqd: walletIqd,
    wallet_tx_id: walletIqd > 0 ? `wtx_ord_${String(o.id)}_usd` : null,
    points_tx_id: pointsUsed > 0 ? `wtx_ord_${String(o.id)}_pts` : null,
    due_on_delivery_iqd: due,
    bnpl_due_iqd: bnplDue,
    /** Settled inside the Gini app — a payment, never a discount. */
    gini_paid_iqd: giniPaid,
    bnpl_due_at: o.bnpl_due_at ?? null,
    collected_iqd: collected,
    outstanding_iqd: bnplDue > 0 ? bnplDue : collected === null ? due : outstanding,
    payment_state:
      bnplDue > 0
        ? 'bnpl_due'
        : outstanding <= 0 && (collected !== null || due <= 0)
          ? 'paid'
          : paid > 0
            ? 'partial'
            : 'cod_due',
    settlement: snap
      ? { collected_iqd: snap.collected_iqd, settled_at: snap.settled_at, fully_settled: snap.settled_at !== null }
      : null,
    // Earned points: pending amount and the date it becomes releasable.
    points: snap
      ? {
          state: snap.state,
          pending: snap.pending,
          released: snap.released,
          available_at: snap.available_at,
          eligible_iqd: snap.eligible_iqd,
          iqd_per_point: snap.iqd_per_point,
          rule_version: snap.rule_version,
          redeemed: snap.redeemed,
          redemption_state: snap.redemption_state,
        }
      : null,
    // Attribution only — explicitly zero money for the buyer (§3.3).
    support: support
      ? { referrer_username: support.referrer_username ?? '', ref: support.ref ?? '', discount_iqd: 0 }
      : null,
    /**
     * «تفاصيل السعر» (DECISIONS row 364): every part of the total named — goods, the printer's services, the
     * membership bought, the member's discount, the code, the Levo Care part discount, delivery — signed, and
     * adding up to `total_iqd` (worker/lib/orderBreakdown.ts). Customer figures only.
     */
    breakdown: orderBreakdown(o, items, merchandise),
  };
}

/**
 * How far along its path an order is, as a fraction the customer's card can
 * draw without holding a copy of the path itself: `index` stages reached out
 * of `total`. A cancelled order (or a stage the path does not know) reports
 * 0 — the card draws nothing rather than a guessed position.
 */
function stageProgress(o: Record<string, unknown>, shippingType: ShippingType): { index: number; total: number } {
  const path = stagesFor(shippingType);
  const status = String(o.status ?? '');
  if (status === 'cancelled') return { index: 0, total: path.length };
  const raw = String(o.stage || '');
  // An order written before 0028 may carry no stage; its legacy status still
  // places it on the path honestly instead of at the start.
  const stage: OrderStage = (path as string[]).includes(raw)
    ? (raw as OrderStage)
    : stageForLegacyStatus(status, shippingType);
  const idx = path.indexOf(stage);
  return { index: idx < 0 ? 0 : idx + 1, total: path.length };
}

/**
 * THE CUSTOMER SEES ONE LINE PER THING THEY BOUGHT (§6.3).
 *
 * A bundle's components are real `order_items` rows — they must be, they are
 * the physical truth the reservation, the return and the warranty clock all key
 * on — but they are never top-level items in a customer payload: four extra
 * 0 IQD rows naming the member products would double the item count, break the
 * "one main item with expandable contents" rule the mandate states, and make
 * `Σ line` on the screen disagree with the order's own subtotal.
 */
export const topLevelItems = (items: Record<string, unknown>[]) =>
  items.filter((it) => !it.bundle_parent_item_id);

/** The parts of one bundle line, nested under it, from the rows already read —
 *  never a second query, and never a second price. */
function bundleBlock(parent: Record<string, unknown>, items: Record<string, unknown>[]) {
  const kids = items.filter((it) => String(it.bundle_parent_item_id ?? '') === String(parent.id));
  if (kids.length === 0) return null;
  const snapshot = safeParse<{ composition?: Record<string, unknown> } | null>(parent.pricing_snapshot, null);
  const composition = snapshot?.composition ?? null;
  // A MYSTERY line has no contents to expand — its spools are the physical
  // truth behind it, not a list the customer chose — so the components array
  // is empty here exactly as it is in the cart (§5.2, §8.2 row 12). What the
  // customer may see about the picks comes from `mysteryProjection` and
  // nothing else.
  if (composition && composition.kind === 'mystery') {
    return {
      kind: 'mystery',
      component_total_iqd: null,
      bundle_price_iqd: composition.bundle_price_iqd ?? null,
      bundle_discount_iqd: null,
      saving_percent: null,
      components: [] as Array<Record<string, unknown>>,
    };
  }
  return {
    kind: composition ? composition.kind : 'bundle',
    component_total_iqd: composition ? composition.component_total_iqd : null,
    bundle_price_iqd: composition ? composition.bundle_price_iqd : null,
    bundle_discount_iqd: composition ? composition.bundle_discount_iqd : null,
    saving_percent: composition ? composition.saving_percent : null,
    components: kids.map((k) => ({
      order_item_id: k.id,
      product_id: k.product_id,
      product_slug: (k.product_slug as string | null | undefined) ?? null,
      name: k.name_snapshot,
      image: k.image_snapshot,
      variant: k.option_snapshot,
      qty: k.qty,
      /** The component's own share of the bundle price — what a return of it
       *  refunds (§6.4). Never a second charge: its `line_total_iqd` is 0. */
      alloc_iqd: k.component_alloc_iqd ?? null,
      value_iqd: k.component_value_iqd ?? null,
    })),
  };
}

/**
 * The reveal inputs one order needs. Absent = no mystery block is emitted at
 * all, which is the safe default: a caller that forgot to load the
 * allocations shows the customer nothing rather than showing them everything.
 */
export interface MysteryView {
  allocations: Map<string, AllocationRow[]>;
  /** The orders whose recorded collections cover their total — the `'paid'`
   *  milestone. A SET, not a boolean: a page of orders holds paid and unpaid
   *  ones together, and one shared flag would reveal the unpaid ones. */
  paid: Set<string>;
  viewer: 'customer' | 'admin';
  lang?: string;
}

// ====================================================== the delivery day

/**
 * WHY THE PICKER IS NOT ON THE SCREEN — one of six sentences, never a
 * disabled control with nothing beside it.
 *
 *   PICKUP               there is no last mile of ours to schedule at all.
 *   PREORDER_NOT_ARRIVED the goods are still in transit; the window opens when
 *                        they reach the LEVO warehouse.
 *   WITH_COURIER         the parcel is already at the courier, and a day
 *                        changed now cannot reach the driver.
 *   FINISHED             delivered or cancelled — there is nothing left to
 *                        schedule.
 *   WINDOW_CLOSED        the frozen ceiling has passed, or this row predates
 *                        the feature and never had a window.
 */
export type DeliveryDateReason =
  | 'PICKUP'
  | 'PREORDER_NOT_ARRIVED'
  | 'WITH_COURIER'
  | 'FINISHED'
  | 'WINDOW_CLOSED';

/** One chip in the picker, with the words already on it. */
interface OfferedDay {
  day: string;
  label: string;
  is_today: boolean;
  is_tomorrow: boolean;
}

/**
 * The days still on offer for an order whose ceiling is ALREADY FROZEN.
 *
 * DELIBERATELY NOT `deliveryWindow()`. That function derives the ceiling from
 * an ANCHOR, which is the question checkout asks once. Asking it again later
 * with today as the anchor is the rolling window migration 0094 exists to
 * prevent: each hop looks legal on its own and the customer walks the order
 * forward for ever in weekly steps. Here the ceiling is a stored fact and
 * only the FLOOR moves, because yesterday cannot be offered however generous
 * the policy is.
 *
 * `policy.enabled` is read LIVE, not off the row: the flag on the order says
 * whether this order could ever have a day, and the policy says whether one is
 * being offered today. An owner switching the picker off closes it for every
 * order at once and switching it back on re-opens the same windows.
 */
function offeredDays(windowEnd: string, todayDay: string, policy: DeliveryDayPolicy, lang: string): OfferedDay[] {
  if (!policy.enabled || !isDay(windowEnd) || !isDay(todayDay)) return [];
  const start = policy.allow_same_day ? todayDay : addDays(todayDay, 1);
  const out: OfferedDay[] = [];
  // Bounded by the policy's own maximum, so a corrupt ceiling cannot become an
  // unbounded loop building a JSON array on a request thread.
  for (let d = start; d && d <= windowEnd && out.length <= MAX_DELIVERY_DAYS; d = addDays(d, 1)) {
    out.push({ day: d, ...dayLabel(d, todayDay, lang) });
  }
  return out;
}

export interface DeliveryDateVerb {
  can_change: boolean;
  /** The day the customer already asked for, or null for "as soon as possible". */
  selected: string | null;
  /** The frozen ceiling, reported even when shut so the screen can name it. */
  window_end: string | null;
  reason: DeliveryDateReason | null;
  days: OfferedDay[];
}

/**
 * THE THIRD VERB ON THE ORDER SCREEN, beside `can_cancel` and `can_review`.
 *
 * THE ORDER OF THE CHECKS IS THE ORDER OF THE SENTENCES. Pickup comes first
 * because it is permanent and true at every stage: a customer collecting from
 * the warehouse must not be told «تم التوصيل» is the reason there is no day
 * picker — there was never going to be one. After that the checks run from the
 * most final fact to the least.
 */
function deliveryDateVerb(
  o: Record<string, unknown>,
  policy: DeliveryDayPolicy,
  nowMs: number,
  lang: string
): DeliveryDateVerb {
  const selected = isDay(o.delivery_due_day) ? String(o.delivery_due_day) : null;
  const window_end = isDay(o.delivery_day_window_end) ? String(o.delivery_day_window_end) : null;
  const shut = (reason: DeliveryDateReason): DeliveryDateVerb => ({
    can_change: false,
    selected,
    window_end,
    reason,
    days: [],
  });

  if (!orderEndsAtTheDoor(o)) return shut('PICKUP');

  const status = String(o.status ?? '');
  const stage = String(o.stage || 'received');
  if (status === 'delivered' || status === 'cancelled' || stage === 'delivered' || stage === 'cancelled') {
    return shut('FINISHED');
  }
  /**
   * THE SHIPMENT IS A HARD BOUNDARY, not a soft one. `DeliveryDriver` exposes
   * `listStatuses`, `createShipment` and `getShipment` — and NO
   * `updateShipment` — so once Al-Waseet holds the parcel a day changed here
   * can never reach the driver. A promise we cannot transmit is not a promise,
   * it is a screen that disagrees with a van.
   */
  if (stage === 'out_for_delivery' || String(o.delivery_remote_id ?? '')) return shut('WITH_COURIER');

  if (Number(o.delivery_day_schedulable) !== 1) {
    // A pre-order earns its window at `at_levo_warehouse` (orderStageOps).
    // Anything else unschedulable is a row from before migration 0094: it has
    // no window and never will, which is the same closed answer by a different
    // name.
    return shut(String(o.shipping_type ?? '').startsWith('preorder_') ? 'PREORDER_NOT_ARRIVED' : 'WINDOW_CLOSED');
  }

  const days = window_end ? offeredDays(window_end, baghdadDay(nowMs), policy, lang) : [];
  if (days.length === 0) return shut('WINDOW_CLOSED');
  return { can_change: true, selected, window_end, reason: null, days };
}

/**
 * THE LAST GUARD BEFORE A DAY IS WRITTEN — the same one on both doors, the
 * checkout and the customer's later change.
 *
 * TWO CHECKS, NOT ONE. `validateDeliveryDay` decides the two facts that hold
 * whatever the policy says (not in the past, not past the frozen ceiling) and
 * names which one failed, so the customer reads a reason instead of "invalid".
 * Membership of `offered` is the other half: it is what enforces
 * `allow_same_day` and the policy's off switch, neither of which the validator
 * is given — its own docstring says so, and says that a caller letting a day
 * through that the offer never contained has skipped the offer.
 */
function refuseUnlessOffered(requested: string, todayDay: string, windowEnd: string, offered: string[]): void {
  switch (validateDeliveryDay({ requested, todayDay, windowEnd })) {
    case 'BAD_FORMAT':
      throw badRequest('The delivery day must be a calendar day, as YYYY-MM-DD.', 'DELIVERY_DAY_INVALID');
    case 'PAST':
      throw badRequest('That delivery day has already passed.', 'DELIVERY_DAY_PAST');
    case 'BEYOND_WINDOW':
      throw badRequest(
        'That delivery day is past the latest this order can be scheduled for.',
        'DELIVERY_DAY_BEYOND_WINDOW',
        { window_end: windowEnd }
      );
    case 'ok':
      break;
  }
  if (!offered.includes(requested)) {
    throw badRequest('That delivery day is not on offer for this order.', 'DELIVERY_DAY_NOT_OFFERED', {
      days: offered,
    });
  }
}

/** The four delivery-day columns checkout freezes onto a brand new order. */
interface CheckoutDeliveryDay {
  schedulable: 0 | 1;
  window_end: string | null;
  day: string | null;
  source: string;
}

/**
 * THE THREE FACTS CHECKOUT FREEZES, and the one it refuses.
 *
 * SCHEDULABLE is decided from the METHOD and the SALE, once: a home delivery
 * on a direct sale. A pre-order gets 0 here and earns it later, at
 * `at_levo_warehouse` — the first moment a last-mile day is a real choice
 * rather than a guess about a container (see orderStageOps).
 *
 * THE CEILING IS FROZEN, and that is owner decision (ب): «الأسبوع أقصد به مدة
 * سبعة أيام من تاريخ الطلب». It is the same rule as the benefit snapshot this
 * INSERT already writes — «تغيير الإعدادات غدًا يجب ألا يغيّر طلب الأمس» — and
 * it is also what makes the limit un-gameable: recomputed as "today + 7" it
 * would let a customer roll the order forward for ever in weekly hops, each
 * one looking perfectly legal on its own. A pre-order carries NULL, because
 * there is no honest ceiling to name before the goods are in the country.
 *
 * A DAY IS OPTIONAL AND A REFUSAL IS LOUD. Absent means "as soon as possible"
 * and is the ordinary case. But a day sent for an order that can never have
 * one is not silently dropped: the customer who picked Thursday would be shown
 * a confirmation with no day on it and no explanation anywhere.
 */
function checkoutDeliveryDay(
  comp: Pick<CheckoutComputation, 'delivery' | 'isPickup' | 'deliveryDayPolicy'>,
  shippingType: ShippingType,
  requested: string,
  createdAt: string
): CheckoutDeliveryDay {
  const toTheDoor = !comp.isPickup && deliversToHome(comp.delivery);
  const schedulable = toTheDoor && shippingType === 'direct';
  if (!schedulable) {
    if (requested) {
      throw badRequest(
        'A delivery day cannot be chosen for this order yet.',
        'DELIVERY_DAY_NOT_OFFERED',
        // Named, so the screen says WHICH of the two it is rather than
        // «غير متاح» — the two have opposite answers to "will I ever be able
        // to choose one?".
        { reason: toTheDoor ? 'PREORDER_NOT_ARRIVED' : 'PICKUP' }
      );
    }
    return { schedulable: 0, window_end: null, day: null, source: '' };
  }

  /**
   * `baghdadDayOf(created_at)`, NEVER `created_at.slice(0, 10)`. An order
   * placed at 01:00 Baghdad carries a created_at of 22:00 UTC the PREVIOUS
   * day, and slicing that string anchors the window a day early — selling that
   * customer a six-day week, silently, for the first three hours of every day.
   */
  const anchorDay = baghdadDayOf(createdAt);
  const window = deliveryWindow({ anchorDay, todayDay: anchorDay, policy: comp.deliveryDayPolicy });
  const window_end = window.end || null;

  if (!requested) return { schedulable: 1, window_end, day: null, source: '' };
  refuseUnlessOffered(requested, anchorDay, window.end, window.days);
  return { schedulable: 1, window_end, day: requested, source: 'customer' };
}

export function orderPublic(
  o: Record<string, unknown>,
  items: Record<string, unknown>[],
  snap?: OrderPointsSnapshot,
  mystery?: MysteryView,
  /**
   * WHO READS THIS ORDER. A customer (the default — fail closed) receives each
   * line's price as final numbers only (`customerOrderPricing`, V2-0 C5); the
   * admin order screens keep the whole stored snapshot, as before. The stored
   * row is never rewritten either way.
   */
  audience: 'customer' | 'admin' = 'customer'
) {
  const coupon = safeParse<Record<string, unknown> | null>(o.coupon_snapshot, null);
  const terms = storeCancellationTerms(o);
  const careOfferByItem = new Map(careOffersOfSnapshot(coupon).map((x) => [x.order_item_id, { grant_id: x.grant_id, discount_iqd: x.discount_iqd }]));
  const shippingType = typeForTransport(
    String(o.shipping_type ?? '').startsWith('preorder_')
      ? String(o.shipping_type).slice('preorder_'.length)
      : ''
  );
  return {
    id: o.id,
    status: o.status,
    /** What made the order (0174, D15): the cart, a Quick Buy session, or gifts only. */
    order_kind: o.order_kind === 'quick_buy' || o.order_kind === 'gift' ? o.order_kind : 'normal',
    /** §1: which of the four journeys this order is on. */
    shipping_type: shippingType,
    /** §2/§3: where the order stands on that journey, and when it moved. */
    stage: String(o.stage || 'received'),
    /** Stages reached out of the path's length — the card's progress hairline. */
    progress: stageProgress(o, shippingType),
    stage_changed_at: o.stage_changed_at || o.updated_at || o.created_at,
    /**
     * The next stage and when it is expected — but ONLY when the clock owns
     * it. A stage waiting on an admin or on the courier carries no time, and
     * showing the customer a date we cannot keep would be worse than showing
     * none. The tracking numbers stay off this payload entirely; a customer
     * gets the stage, not the courier's internal ids.
     */
    next_stage: o.next_stage || null,
    next_stage_at: o.next_stage_at ?? null,
    /**
     * THE DELIVERY DAY, and it sits beside `next_stage_at` rather than inside
     * it. The two are deliberately different columns: `next_stage_at` is the
     * cron's alarm clock, which `sweepDueStages` selects on and then PROMOTES
     * the order by. A customer postponing 18-9 to 23-9 would, if the day lived
     * there, stop their own order being PREPARED for five days and receive it
     * unpacked. The day the box goes out and the clock that walks an order
     * through its stages are different facts (migration 0094).
     *
     * `null` means no day has been named — never "today", and nothing may
     * COALESCE it to one.
     */
    delivery_due_day: o.delivery_due_day ?? null,
    /** The frozen ceiling — «سبعة أيام من تاريخ الطلب» — never recomputed. */
    delivery_day_window_end: o.delivery_day_window_end ?? null,
    /** Could this order EVER have a day? A method fact, decided once. */
    delivery_day_schedulable: Number(o.delivery_day_schedulable) === 1,
    tracking_no: o.delivery_tracking_no || null,
    /**
     * A membership gift that ships WITH this order — today only «PRO + طلب
     * مسبق مدفوع مقدمًا = فلمنت هدية». It is worth 0 IQD on every total: the
     * customer paid the same price and a spool comes in the box, so it appears
     * beside the order rather than inside its arithmetic. Frozen at purchase,
     * so a membership that lapses later cannot take it back.
     */
    membership_gift: safeParse<Record<string, unknown> | null>(o.membership_gift, null),
    address: safeParse(o.address_snapshot, {}),
    delivery_method: safeParse(o.delivery_method_snapshot, {}),
    payment_method_id: o.payment_method_id,
    /**
     * «أقساط عبر تطبيق جني», as the customer's own screen needs to explain it:
     * what the app settled, where the order stands with the bank, and until
     * when it waits. Absent on every other payment method rather than a block
     * of zeroes, so a screen can test for it instead of for a state string.
     *
     * The barcode itself is deliberately NOT here. It is the token that tells
     * Gini the goods were handed over, and a customer's order payload is the
     * wrong place to publish it — staff scan it from the parcel, not from the
     * account page.
     */
    gini:
      String(o.payment_method_id ?? '') === 'gini'
        ? {
            order_no: String(o.gini_order_no ?? ''),
            state: giniStateOf(o.gini_state),
            paid_iqd: Number(o.gini_paid_iqd) || 0,
            hold_until: o.gini_hold_until ?? null,
            received_at: o.gini_received_at ?? null,
          }
        : null,
    subtotal_iqd: o.subtotal_iqd,
    shipping_iqd: o.shipping_iqd,
    cod_tax_iqd: Number(o.cod_tax_iqd) || 0,
    delivery_waived: !!o.delivery_waived,
    membership_tier_snapshot: o.membership_tier_snapshot ?? 'free',
    priority: Number(o.priority) || 0,
    fulfillment_service: o.fulfillment_service || 'standard',
    priority_due_at: o.priority_due_at ?? null,
    bnpl_due_iqd: Number(o.bnpl_due_iqd) || 0,
    bnpl_due_at: o.bnpl_due_at ?? null,
    coupon, // {coupon_id, code, discount_iqd} — never includes cost data
    coupon_discount_iqd: coupon ? Number(coupon.discount_iqd) || 0 : 0,
    points_discount_iqd: o.points_discount_iqd,
    wallet_applied_iqd: o.wallet_applied_iqd,
    ...(terms && { refund_fee_iqd: terms.refundFeeIqd, refundable_iqd: terms.refundableIqd }),
    total_iqd: o.total_iqd,
    due_on_delivery_iqd: o.due_on_delivery_iqd,
    /**
     * «بانتظار موافقة الزبون على السعر» — the open price proposal's id while the
     * order is held for the customer's decision (migration 0140), else null.
     * The proposal itself is read from /api/orders/:id/price-adjustment.
     */
    price_hold_id: (o.price_hold_id as string | null | undefined) ?? null,
    delivered_at: o.delivered_at ?? null,
    created_at: o.created_at,
    updated_at: o.updated_at,
    /** §5: the single money view — every screen reads this, none recomputes. */
    financial: financialSnapshot(o, items, snap),
    items: topLevelItems(items).map((it) => {
      const transport = safeParse<{ method?: unknown } | null>(it.transport_snapshot, null);
      const warranty = safeParse<{ plan_id?: unknown } | null>(it.warranty_snapshot, null);
      const bundle = bundleBlock(it, items);
      // EVERY MYSTERY ROW LEAVES THROUGH ONE PROJECTION (§8.2), rather than
      // relying on the NULL `product_id` to do the work. The allocations hang
      // off the SPOOL rows, so they are gathered under the parent the customer
      // actually sees.
      const allocs = mystery
        ? items
            .filter((k) => String(k.bundle_parent_item_id ?? '') === String(it.id))
            .flatMap((k) => mystery.allocations.get(String(k.id)) ?? [])
        : [];
      const mysteryBlock = allocs.length
        ? mysteryProjection(
            allocs,
            {
              order: { stage: String(o.stage || 'received'), status: String(o.status ?? ''), shipping_type: shippingType },
              paid: mystery!.paid.has(String(o.id)),
              lang: mystery!.lang,
            },
            mystery!.viewer
          )
        : null;
      return {
        id: it.id,
        ...(bundle ? { bundle } : {}),
        ...(mysteryBlock ? { mystery: mysteryBlock } : {}),
        product_id: it.product_id,
        /** Present when the items were loaded with the products join (the
         *  customer routes); the storefront links to /product/:slug with it. */
        product_slug: (it.product_slug as string | null | undefined) ?? null,
        /**
         * Printer or not, from the owner's catalog flag (ORDER_ITEMS_SELECT
         * computes it). Present ONLY when the loader asked: a caller that
         * selected the bare row gets no field rather than an assumed `false`,
         * because the customer's screen shows the home-delivery note off it.
         */
        ...(it.is_printer === undefined || it.is_printer === null
          ? {}
          : {
              // A bundle's PARENT row is never in a printer catalog itself —
              // its components are — so the flag is carried up from them, or
              // the printer delivery note goes silent the moment a printer is
              // sold inside a bundle (§6.3).
              is_printer:
                !!Number(it.is_printer) ||
                items.some(
                  (k) => String(k.bundle_parent_item_id ?? '') === String(it.id) && !!Number(k.is_printer)
                ),
            }),
        name: it.name_snapshot,
        image: it.image_snapshot,
        variant: it.option_snapshot,
        qty: it.qty,
        unit_price_iqd: it.unit_price_iqd,
        line_total_iqd: it.line_total_iqd,
        /**
         * A GIFT (0175): this line was granted, not bought — 0 IQD by design,
         * with its value in `pricing.gift.value_iqd`. Read from the row's own
         * column; a database behind 0175 has none, and every line is then an
         * ordinary one.
         */
        is_gift: typeof it.gift_entitlement_id === 'string' && it.gift_entitlement_id !== '',
        // Phase 5 (0243): the Levo Care part offer this line used — its discount is already inside the line's
        // coupon discount (`coupon_discount_iqd`); null on every other line.
        care_offer: careOfferByItem.get(String(it.id)) ?? null,
        gift_id: typeof it.gift_entitlement_id === 'string' && it.gift_entitlement_id !== '' ? it.gift_entitlement_id : null,
        /**
         * «سعر تقديري» (migration 0218; §5.3): a line sold at an estimated
         * price and where its final price stands — open, proposed, confirmed,
         * approved, rejected or void. Present only on such a line, and only
         * when the reader attached the states (`attachEstimateStates`); a
         * state, never a figure, source or flag.
         */
        ...(typeof it.price_estimate_state === 'string' ? { price_estimate: { state: it.price_estimate_state } } : {}),
        // Read-side projection also protects historical/imported snapshots
        // written before current checkout validation existed.
        // A customer reads the line's final numbers, its gift and — DEFERRED to
        // V2-7, because OrderDetail and PaymentBreakdown render them today —
        // `pricing_basis`, the direct-sale premium and the route commission.
        // No components, no rule ids, no offer arithmetic (V2-0, C5).
        ...(audience === 'admin'
          ? {
              pricing: stripInventoryProvenance(stripFinancials(safeParse(it.pricing_snapshot, null))),
              warranty: stripInventoryProvenance(stripFinancials(safeParse(it.warranty_snapshot, null))),
              transport: stripInventoryProvenance(stripFinancials(safeParse(it.transport_snapshot, null))),
            }
          : {
              pricing: customerOrderPricing(safeParse(it.pricing_snapshot, null)),
              warranty: customerWarranty(safeParse<Record<string, unknown> | null>(it.warranty_snapshot, null)),
              transport: customerOrderTransport(safeParse(it.transport_snapshot, null)),
            }),
        // The printer services bought with this line (0234) — the same view
        // for the customer and the admin: choices, fees, months. Absent on
        // every other line.
        ...(typeof it.services_snapshot === 'string' && it.services_snapshot
          ? { services: withServicesCover(orderServicesView(it.services_snapshot), o.delivered_at) }
          : {}),
        // 0235: the membership bought with the order is its own line (never returned), and a
        // filament-kit line names the printer line it was packed with. Absent on every other line.
        ...(it.line_kind === 'membership' ? { kind: 'membership' as const, line_kind: 'membership' as const, returnable: false } : {}),
        // 0242 (phase 4): an add-on line names its add-on instead; both say who picked the colour, and a line
        // the owner's printer discount lowered carries it (already inside its unit price — report-only).
        ...(typeof it.kit_parent_item_id === 'string' && it.kit_parent_item_id
          ? typeof it.addon_id === 'string' && it.addon_id
            ? { addon: { printer_item_id: it.kit_parent_item_id, addon_id: it.addon_id, color_mode: orderColourMode(it.kit_color_mode) } }
            : { kit: { printer_item_id: it.kit_parent_item_id, kit_id: it.kit_id ?? null, color_mode: orderColourMode(it.kit_color_mode), ...winterPackTitled(it.kit_id) } }
          : {}),
        ...orderPrinterDiscountView(it.printer_discount_iqd, it.pricing_snapshot),
        /**
         * The exact selection that was bought, in the shape POST /api/cart/items
         * accepts — so "buy again" repeats THIS line instead of the product's
         * default. Legacy items (pre-0008) carry empty ids and only the
         * display label; the cart then asks for a choice as it always has.
         */
        selection: {
          option_id: String(it.option_id ?? ''),
          option_value_ids: safeParse<unknown[]>(String(it.option_value_ids ?? '[]'), []).filter(
            (x): x is string => typeof x === 'string' && x.length > 0
          ),
          color_id: String(it.color_id ?? ''),
          transport_method:
            transport && (transport.method === 'air' || transport.method === 'sea' || transport.method === 'land')
              ? transport.method
              : '',
          warranty_plan_id: warranty && typeof warranty.plan_id === 'string' ? warranty.plan_id : '',
        },
      };
    }),
  };
}

/**
 * THE REVEAL INPUTS FOR A SET OF ORDERS — two queries for a whole page, never
 * one per order.
 *
 * Every route that serializes an order goes through this, so no screen can
 * accidentally omit the projection and show a mystery line as a nameless
 * zero-price row for ever. An order with no allocation costs one indexed read
 * and nothing else.
 */
/**
 * Refuses the customer's own cancellation once a mystery pick on the order has
 * been revealed. Admin cancellation is untouched: an admin cancelling a
 * revealed order is a support decision, not a re-roll.
 */
async function refuseRevealedCancel(
  db: D1Database,
  order: Record<string, unknown>,
  items: Record<string, unknown>[]
): Promise<void> {
  const orderId = String(order.id);
  const allocations = await loadAllocations(db, [orderId]);
  if (allocations.size === 0) return;
  const paid = (await paidOrderIds(db, [orderId])).has(orderId);
  const facts = {
    stage: String(order.stage || 'received'),
    status: String(order.status ?? ''),
    shipping_type: typeForTransport(
      String(order.shipping_type ?? '').startsWith('preorder_')
        ? String(order.shipping_type).slice('preorder_'.length)
        : ''
    ),
  };
  void items;
  for (const rows of allocations.values()) {
    for (const a of rows) {
      if (isRevealed(a, facts, paid)) throw mysteryRefusal('MYSTERY_REVEALED_NO_CANCEL');
    }
  }
}

/** The caller's language for a server-rendered stage label — the same
 *  `?lang=` the tracking route already reads, defaulted to Arabic. */
export const langOf = (c: Context<AppContext>): string =>
  ['ar', 'en', 'ckb'].includes(c.req.query('lang') ?? '') ? c.req.query('lang')! : 'ar';

export async function mysteryViewFor(
  db: D1Database,
  orderIds: string[],
  viewer: 'customer' | 'admin' = 'customer',
  lang?: string
): Promise<MysteryView | undefined> {
  const allocations = await loadAllocations(db, orderIds, { withSlug: viewer === 'admin' });
  if (allocations.size === 0) return undefined;
  return { allocations, paid: await paidOrderIds(db, orderIds), viewer, lang };
}

/** Items with the product's current slug beside the frozen snapshot, and
 *  whether the product is a printer (worker/lib/printerIdentity.ts — the
 *  same catalog flag, as one correlated EXISTS instead of a second round trip). */
export const ORDER_ITEMS_SELECT = `SELECT oi.*, p.slug AS product_slug,
            EXISTS (SELECT 1 FROM product_catalogs pc
                      JOIN catalogs c ON c.id = pc.catalog_id AND c.is_printer_catalog = 1
                     WHERE pc.product_id = oi.product_id) AS is_printer
       FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id`;

async function loadOrder(db: D1Database, orderId: string) {
  const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>();
  if (!order) return null;
  const { results: items } = await db.prepare(`${ORDER_ITEMS_SELECT} WHERE oi.order_id = ?`).bind(orderId).all();
  // Each estimated line's state (0218): `items[].price_estimate.state` on every order read.
  await attachEstimateStates(db, items as Array<Record<string, unknown>>);
  return { order, items };
}

/**
 * THE STORE AN ORDER CAME FROM (merchant platform V2, storefront A6 / K1):
 * «طلبك من {store}» on the list and a strip on the order that leads back to
 * the shop. Only what a visitor sees on the storefront anyway — the slug, the
 * name, the logo and the address — never the merchant's row (no phone, no
 * owner id, no delivery configuration). A platform order (`store_id` null)
 * carries `store: null`, and a database a migration behind carries it too.
 */
export interface OrderStoreIdentity {
  slug: string;
  name: string;
  logo_url: string | null;
  url: string;
}

export async function storesForOrders(
  db: D1Database,
  env: Env,
  orders: ReadonlyArray<Record<string, unknown>>
): Promise<Map<string, OrderStoreIdentity>> {
  const ids = [...new Set(orders.map((o) => (typeof o.store_id === 'string' && o.store_id ? o.store_id : '')).filter(Boolean))];
  const out = new Map<string, OrderStoreIdentity>();
  if (!ids.length) return out;
  try {
    const { results } = await db
      .prepare('SELECT id, slug, name, logo_key FROM merchant_stores WHERE id IN (SELECT value FROM json_each(?1))')
      .bind(JSON.stringify(ids))
      .all<{ id: string; slug: string; name: string; logo_key: string | null }>();
    const root = rootDomainFrom(env);
    for (const s of results ?? []) {
      out.set(String(s.id), {
        slug: String(s.slug),
        name: String(s.name ?? ''),
        logo_url: s.logo_key ? `/files/${String(s.logo_key)}` : null,
        url: storeUrl(String(s.slug), root, String(s.id)),
      });
    }
  } catch (e) {
    if (!isSchemaMissing(e)) throw e;
  }
  return out;
}

/** The order's store, or null — by the order's own `store_id`, never by anything the caller sent. */
export function orderStore(o: Record<string, unknown>, stores: Map<string, OrderStoreIdentity>): OrderStoreIdentity | null {
  return typeof o.store_id === 'string' && o.store_id ? (stores.get(o.store_id) ?? null) : null;
}

/**
 * Units the customer sees: sum of quantities, "8 items" on the card.
 *
 * A bundle counts ONCE, as the thing the customer bought — its component rows
 * are the physical truth behind it, not four more things in the basket, and
 * counting them would make the card say "5 items" for one bundle.
 */
function itemCount(items: Record<string, unknown>[]): number {
  return topLevelItems(items).reduce((n, it) => n + (Number(it.qty) || 0), 0);
}

// -------------------------------------------------- shipping configuration

const DEFAULT_SHIPPING_CONFIG: ShippingConfig = {
  ordinary_iqd: 5000,
  printer_small_iqd: null,
  printer_large_iqd: null,
  pro_threshold_iqd: 75000,
  threshold_basis: 'merchandise_after_coupon',
  pro_waiver_covers: 'all',
  prime_threshold_iqd: 150000,
  prime_waiver_covers: 'ordinary_only',
  carton_threshold_spools: null,
  carton_fee_iqd: null,
  printer_advance_required: true,
  protected_iqd: null,
};

/** Coerces the stored shippingPolicy setting (possibly partial) into a full config. */
export function shippingConfigFrom(raw: unknown): ShippingConfig {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<ShippingConfig>;
  const intOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
  return {
    ordinary_iqd: intOrNull(o.ordinary_iqd) ?? DEFAULT_SHIPPING_CONFIG.ordinary_iqd,
    printer_small_iqd: intOrNull(o.printer_small_iqd),
    printer_large_iqd: intOrNull(o.printer_large_iqd),
    pro_threshold_iqd: intOrNull(o.pro_threshold_iqd) ?? DEFAULT_SHIPPING_CONFIG.pro_threshold_iqd,
    threshold_basis:
      o.threshold_basis === 'merchandise_before_coupon' ? 'merchandise_before_coupon' : 'merchandise_after_coupon',
    pro_waiver_covers: o.pro_waiver_covers === 'ordinary_only' ? 'ordinary_only' : 'all',
    prime_threshold_iqd: intOrNull(o.prime_threshold_iqd) ?? DEFAULT_SHIPPING_CONFIG.prime_threshold_iqd,
    prime_waiver_covers: o.prime_waiver_covers === 'all' ? 'all' : 'ordinary_only',
    carton_threshold_spools: intOrNull(o.carton_threshold_spools),
    carton_fee_iqd: intOrNull(o.carton_fee_iqd),
    printer_advance_required: o.printer_advance_required !== false,
    protected_iqd: intOrNull(o.protected_iqd),
  };
}

/**
 * ONE `order_items` ROW AS THE DATABASE WILL HOLD IT — the reference shape the
 * `OrderCreated` outbox row publishes.
 *
 * It exists so the event and the INSERT cannot drift: a mystery spool's
 * `product_id` is NULL in both, and `item_kind` says why rather than leaving a
 * consumer to guess what a null product means.
 */
function persistedItemRef(l: ComputedLine, all: ComputedLine[]) {
  const kind: 'ordinary' | 'bundle_parent' | 'bundle_component' | 'mystery' = l.mystery_spool
    ? 'mystery'
    : l.bundle_parent_item_id
      ? 'bundle_component'
      : all.some((x) => x.bundle_parent_item_id === l.id)
        ? 'bundle_parent'
        : 'ordinary';
  return {
    order_item_id: l.id,
    product_id: l.mystery_spool ? null : l.product_id,
    qty: l.qty,
    unit_price_iqd: Math.max(0, Math.round(l.unit)),
    is_printer: !!l.is_printer,
    warranty_plan_id: safeParse<{ plan_id?: string } | null>(l.warranty_snapshot, null)?.plan_id ?? null,
    ops_policy_id: null,
    item_kind: kind,
  };
}

/**
 * products.ops_policy facts the shipping engine needs (explicit config only),
 * plus the line's RAW sections (sub-section first) for the category delivery
 * rules (0135). They are expanded to the full ancestry by
 * `expandCategoryPath` in `computeCheckout`, where the section tree is read.
 */
export function shippingFactsFrom(
  opsPolicyRaw: unknown,
  sections?: { category_id?: unknown; sub_category_id?: unknown }
): Pick<ShippingItem, 'size_class' | 'is_spool' | 'category_path'> {
  const o = safeParse<Record<string, unknown>>(
    typeof opsPolicyRaw === 'string' ? opsPolicyRaw : JSON.stringify(opsPolicyRaw ?? {}),
    {}
  );
  const sc = o.size_class;
  return {
    size_class: sc === 'printer_small' || sc === 'printer_large' || sc === 'ordinary' ? sc : null,
    is_spool: o.is_spool === true,
    category_path: [sections?.sub_category_id, sections?.category_id].filter(
      (id): id is string => typeof id === 'string' && id !== ''
    ),
  };
}

/** «التوصيل متوقف حالياً إلى هذه المحافظة» — the delivery policy's governorate stop. */
export const GOVERNORATE_STOPPED_MESSAGE = {
  ar: 'التوصيل متوقف حالياً إلى هذه المحافظة — اختر عنواناً آخر أو الاستلام من المتجر',
  en: 'Delivery to this governorate is currently stopped — choose another address or store pickup',
  ckb: 'گەیاندن بۆ ئەم پارێزگایە ئێستا ڕاگیراوە — ناونیشانێکی تر یان وەرگرتن لە فرۆشگا هەڵبژێرە',
} as const;

/** A line's raw sections → every section above them, nearest first. */
function expandCategoryPath(index: Map<string, string[]> | null, raw: string[] | undefined): string[] {
  const out = new Set<string>();
  for (const id of raw ?? []) for (const step of index?.get(id) ?? [id]) out.add(step);
  return [...out];
}

/**
 * ONE BUNDLE CART LINE → ONE PRICED PARENT AND ITS COMPONENT LINES (§5.3, §6.2).
 *
 * PURE, and deliberately so: `priceLines` runs up to three times per checkout
 * and `computeCheckout` may then swap the whole priced set, so anything that
 * read the database here would draw, price or judge differently between the
 * passes. Everything it needs was resolved once, before `priceLines` existed.
 *
 * THE MONEY SITS ON THE PARENT AND THE COMPONENTS ARE ZERO-PRICED, for three
 * reasons that are each a real defect otherwise:
 *
 *  - `Σ line_total_iqd` still equals `orders.subtotal_iqd`, so
 *    `financialSnapshot`'s legacy recomputation and the invoice totals stay
 *    consistent with no special case;
 *  - `unitMerchandiseIqd` prefers `pricing_snapshot.applied_iqd`, so points
 *    accrue on exactly what was paid — which is why a component's snapshot
 *    `applied_iqd` is pinned to 0 and the parent's to `bundle_price_iqd`;
 *  - device units, warranty coverage, return cases and price-protection claims
 *    all key on `order_items.id`, and the COMPONENT row is the one naming the
 *    real product — so a printer inside a bundle gets its unit and its warranty
 *    clock automatically.
 *
 * THE PARENT'S SNAPSHOT RUNGS ARE PINNED TO THE FIGURES ACTUALLY CHARGED. In a
 * derived price mode `resolveUnitPrice`'s `applied_iqd` comes from the
 * deliberately drift-allowed `products.price_iqd` (§4.3), and everything
 * downstream reads the snapshot rather than the line: the points reversal on a
 * refund, `financialSnapshot`'s legacy path and price protection would all use
 * the stale number.
 */
function priceCompositionLine(
  row: Record<string, unknown>,
  b: ResolvedBundle | undefined,
  printerIds: Set<string>,
  displayName: string,
  /**
   * 0075 — THE COUNTER EACH COMPONENT LINE CONSUMES, resolved by ORDER TYPE in
   * the async pre-pass (`componentCounters`) because this function is pure and
   * runs up to three times. Keyed `<cart_item_id>:<component_id>`, so two lines
   * of the same bundle with different choices are two independent answers and
   * the prepaid and cash-on-delivery passes read the SAME one — a payment
   * method is not an order type and may not re-target a counter.
   */
  counters: ReadonlyMap<string, StockResolution>,
  mystery?: MysteryLineResolution
): { lines: ComputedLine[]; subtotal: number; merchandise: number; shippingItems: ShippingItem[]; physicalLines: number } {
  const qty = Number(row.qty) || 1;
  if (!b) throw badRequest(`"${displayName}" is no longer available — please remove it from your cart`, 'OFFER_INACTIVE');

  // THE DOOR, AGAIN, ON THE STORED ROW — never on a client claim. Everything
  // §6.1 lists: active, the schedule, the tier gate, the price floor, every
  // stored choice still legal, the shipping type, the transport every
  // pre-order component offers, an opted-in optional component, the per-order
  // cap and the composition availability.
  const transportMethod = String(row.transport_method ?? '');
  // A mystery line's door is the pool's, and its transport is the mode's: the
  // components it would otherwise be judged against do not exist.
  if (mystery) refuseMystery(mystery.ctx, displayName);
  refuseComposition(b, qty, displayName, mystery ? {} : { transportMethod });

  const included = includedComponents(b);
  const componentFees = mystery ? 0 : componentFeesIqd(b);
  const bundlePrice = b.pricing.applied_iqd;
  const unit = b.pricing.unit_subtotal_iqd + componentFees;
  const line = unit * qty;
  const parentId = newId('oi');
  const basis: 'direct' | 'preorder' = transportMethod ? 'preorder' : 'direct';

  // The parent's snapshot: the composition block plus the rungs as charged.
  const composition = {
    kind: b.doc.composition,
    bundle_product_id: b.doc.id,
    bundle_name: { ar: b.doc.name_ar, en: b.doc.name_en, ckb: b.doc.name_ckb },
    component_total_iqd: b.pricing.component_total_iqd,
    bundle_price_iqd: bundlePrice,
    bundle_discount_iqd: b.pricing.discount_iqd,
    saving_percent: b.pricing.saving_percent,
    price_mode: b.config.price_mode,
    price_source: b.pricing.source,
    applied_tier: b.pricing.applied_tier,
    transport: {
      method: transportMethod,
      component_commission_iqd: componentFees,
      direct_surcharge_iqd: Math.max(0, b.pricing.unit_subtotal_iqd - bundlePrice),
      components: componentFeeBreakdown(b),
    },
    offer: b.window
      ? {
          offer_id: b.window.id,
          subject_type: 'product',
          subject_id: b.doc.id,
          required_tiers: b.offer.required_tiers,
          starts_at: b.window.starts_at,
          ends_at: b.window.ends_at,
          price_source: b.pricing.source,
          offer_price_mode: b.window.offer_price_mode,
          offer_discount_percent: b.window.discount_percent,
          offer_applied_iqd: bundlePrice,
        }
      : null,
    items: [] as Array<Record<string, unknown>>,
    /**
     * THE MYSTERY BLOCK ON THE PARENT'S SNAPSHOT — customer-safe by
     * construction. `items` above stays EMPTY for a mystery line: the parent's
     * whole `pricing_snapshot` is serialized into `orderPublic`'s `pricing`
     * field, so a single drawn product id written here would defeat every
     * milestone at once. The pick lives in `mystery_allocations` and reaches
     * the customer only through `mysteryProjection`.
     */
    mystery: mystery
      ? {
          spools: mystery.draw.spools.length,
          spool_qty: mystery.ctx.spool_qty,
          mode: mystery.draw.mode,
          reveal_stage: mystery.draw.reveal_stage,
          family_id: mystery.ctx.family_id,
        }
      : null,
  };

  // LARGEST-REMAINDER allocation of the PARENT's line total across the
  // components in proportion to their standalone line values, so
  // `Σ component_alloc_iqd === line_total_iqd` EXACTLY with no rounding left
  // over. It is stored, never re-derived, and it is what a return refunds.
  //
  // FOR A MYSTERY LINE the shares are UNIFORM and OFFER-DERIVED: every spool
  // is worth the same fraction of what the customer paid, and the drawn
  // item's own ladder appears nowhere (§6.2, §8.2 row 19). Pricing a spool at
  // the filament's standalone value would publish its price before the
  // reveal — a number an attacker reads straight off the invoice.
  const spools = mystery ? mystery.draw.spools : [];
  const values = mystery
    ? spools.map(() => 1)
    : included.map((k) => Math.max(0, k.unit.applied_iqd) * k.qty_per_bundle * qty);
  const allocs = allocateComponentValue(line, values);

  const lines: ComputedLine[] = [];
  const shippingItems: ShippingItem[] = [];
  spools.forEach((sp, i) => {
    const cand = sp.candidate;
    const childId = newId('oi');
    lines.push({
      cart_item_id: String(row.cart_item_id),
      id: childId,
      // The REAL drawn product: `planInventory` reserves against it and
      // `inventory_ledger.product_id` must name it. Only the order_items
      // INSERT binds NULL in its place (§7.7).
      product_id: cand.product_id,
      option_value_ids: [],
      /**
       * THE COUNTER THIS SPOOL SPENDS, picked by the POOL'S order type and
       * nothing else (0075, DECISION 4). `loadCandidates` resolves it through
       * `resolveForOrderType` + `capacityFrom`, so these are the drawn
       * member's SHELF rows in a direct pool and its (model x pre-order)
       * capacity — or the chosen route's own quota — in a pre-order one. They
       * used to be the shelf either way, which made a pre-order mystery take a
       * unit from under the direct buyer racing it while the import quota it
       * was really spending went uncounted.
       */
      stock_targets: cand.targets,
      // The OFFER's title and cover, never the filament's — the invoice, the
      // receipt, the courier payload and every e-mail read this field.
      name: b.doc.name_en || b.doc.name_ar || b.doc.id,
      name_ar: b.doc.name_ar,
      image: productImageForSelection(b.doc, { optionValueIds: [], colorId: null }, b.view),
      variant: '',
      option_id: '',
      color_id: '',
      shipping_method_id: '',
      qty: 1,
      unit: 0,
      line: 0,
      applied_iqd: 0,
      tracked: cand.available !== null,
      // NULL, not a redacted object: a snapshot that exists is a snapshot a
      // future reader fills in.
      pricing_snapshot: null as unknown as string,
      warranty_snapshot: null,
      transport_snapshot: null,
      breakdown: {
        applied_iqd: 0,
        applied_tier: 'regular',
        regular_iqd: 0,
        unit_subtotal_iqd: 0,
        fulfillment: null,
        transport: null,
        warranty: null,
        errors: [],
        offer_before_iqd: null,
        offer_saving_percent: null,
      } satisfies ReturnType<typeof publicBreakdown>,
      is_printer: printerIds.has(cand.product_id),
      pricing_basis: basis,
      bundle_parent_item_id: parentId,
      bundle_component_id: '',
      component_value_iqd: allocs[i] ?? 0,
      component_alloc_iqd: allocs[i] ?? 0,
      mystery_spool: {
        spool_index: sp.spool_index,
        pool_id: mystery!.draw.pool_id,
        pool_entry_id: cand.entry_id,
        sale_mode: mystery!.draw.mode,
        seed: mystery!.draw.seed,
        reveal_stage_snapshot: mystery!.draw.reveal_stage,
        candidates_sha256: mystery!.draw.candidates_sha256,
        name_snapshot: cand.name_snapshot,
        image_snapshot: cand.image_snapshot,
        variant_snapshot: cand.variant_snapshot,
        option_value_ids: cand.option_value_ids,
        color_id: cand.color_id,
      },
      // The order-item columns are internal and never enter quoteLines or
      // orderPublic. Freeze the drawn candidate's exact option/colour/active
      // variant facts here so fulfilment does not fall back to the offer's
      // generic carton after the catalogue changes.
      physical_dimensions: cand.physical_dimensions ?? EMPTY_PHYSICAL_DIMENSIONS(),
    });
    /**
     * A MYSTERY SPOOL SHIPS ON THE OFFER'S OWN FACTS, NOT THE PICK'S (§8.2).
     *
     * Feeding the DRAWN candidate's `ops_policy` into the shipping engine put
     * the pick's size class into `quote.shipping.components[].kind`, which is
     * published on `POST /api/orders/quote` and then frozen into
     * `delivery_method_snapshot` and served back on `GET /api/orders/:id` from
     * the first second — a customer payload reading `printer_large` for an
     * order whose reveal milestone is 'delivered'. §8.2's table stops at row
     * 20 and never listed the shipping quote, so nothing caught it.
     *
     * Worse, it was a PRE-PURCHASE oracle: the same block is on the quote,
     * which draws but writes nothing, so a caller could grind quotes and read
     * a partition of the candidate set off the fee alone. Redacting only the
     * breakdown would leave that half open, because the FEE is the oracle.
     *
     * So the offer row's own `ops_policy` decides — one fact for every spool of
     * that offer, whatever is drawn. A mystery offer over devices is out of
     * scope (§17 decision 7), so the pools are filament and the offer's own
     * `is_spool` is the honest fact; the owner sets it where they set every
     * other shipping fact.
     */
    // The OFFER's sections price it too (the delivery policy's rule groups),
    // never the drawn spool's — the same reason as the facts above.
    const facts = shippingFactsFrom(b.row.ops_policy, b.doc);
    shippingItems.push({ product_id: String(b.doc.id), qty: 1, is_printer: printerIds.has(String(b.doc.id)), ...facts });
  });
  included.forEach((k, i) => {
    const componentQty = k.qty_per_bundle * qty;
    /**
     * A COMPONENT LINE RESOLVES ITS COUNTER BY THE SAME RULE A STANDALONE LINE
     * DOES (0075, DECISION 4).
     *
     * `k.resolution` is the composition READ MODEL's answer and it is
     * `resolveStock` — the member's SHELF — whatever the line's order type is.
     * Used as the reservation target it made a pre-order bundle decrement
     * `products.stock`, taking a unit from under the direct buyer racing it,
     * while the import quota it should have spent was never consulted and could
     * be oversold without bound through the bundle door. The pre-pass re-asked
     * the question through `resolveForOrderType` + `capacityFrom`; the read
     * model's answer stays only as the fallback for a member row that vanished
     * between the resolve and here, which `refuseComposition` has already
     * refused as COMPONENT_UNAVAILABLE.
     */
    const counter = counters.get(`${String(row.cart_item_id)}:${k.component_id}`) ?? k.resolution;
    /**
     * THE COST LEAVES THE SNAPSHOT AND GOES ONTO THE ROW (migration 0095).
     *
     * The destructure still STRIPS `cost_iqd` from `snapshot`, and that has not
     * become optional: `pricing_snapshot` is serialized straight back to the
     * buyer by `orderPublic`, so a cost inside it is a cost published to the
     * customer. What changed is where the stripped value goes. It used to be
     * thrown away — and because `order_items` had no cost column either, the
     * cost at the moment of sale was recorded NOWHERE, so profit could only be
     * computed against the product's cost TODAY and editing one supplier price
     * silently rewrote last month's profit.
     *
     * It is now carried to `order_items.cost_iqd`, which no customer-facing
     * serializer selects. THE SAME resolved value, never re-derived from the
     * product: `k.unit` already walked this component's option and colour
     * rungs, and a second walk can disagree with the first.
     *
     * A COMPONENT IS WHERE A BUNDLE'S GOODS ARE, so this is the row that
     * carries the bundle's cost of goods sold. The parent carries none — see
     * `COMPOSED_SNAPSHOT` below.
     */
    const { cost_iqd, ...snapshot } = k.unit;
    const componentCost = costSnapshot(cost_iqd);
    // The component's own resolver output, with `applied_iqd` set to 0 AFTER
    // the cost strip: points accrue on the parent and on the number actually
    // charged, never a second time on an inflated component total.
    const componentSnapshot = { ...snapshot, applied_iqd: 0, unit_subtotal_iqd: 0 };
    lines.push({
      cart_item_id: String(row.cart_item_id),
      id: newId('oi'),
      product_id: k.member_product_id,
      option_value_ids: k.selection.option_value_ids,
      stock_targets: counter.targets,
      name: k.doc.name_en || k.doc.name_ar || k.member_product_id,
      name_ar: k.doc.name_ar,
      image: productImageForSelection(
        k.doc,
        { optionValueIds: k.selection.option_value_ids, colorId: k.selection.color_id },
        k.view
      ),
      variant: componentVariantLabel(k),
      option_id: k.selection.option_value_ids[0] ?? '',
      color_id: k.selection.color_id ?? '',
      shipping_method_id: '',
      qty: componentQty,
      unit: 0,
      line: 0,
      applied_iqd: 0,
      tracked: counter.tracked,
      pricing_snapshot: JSON.stringify(componentSnapshot),
      warranty_snapshot: null,
      transport_snapshot: k.unit.transport ? JSON.stringify(k.unit.transport) : null,
      breakdown: publicBreakdown(k.unit),
      is_printer: printerIds.has(k.member_product_id),
      pricing_basis: basis,
      // ADMIN-ONLY, never serialized to a customer (migration 0095).
      cost_iqd: componentCost.cost_iqd,
      cost_basis: componentCost.cost_basis,
      bundle_parent_item_id: parentId,
      bundle_component_id: k.component_id,
      component_value_iqd: Math.max(0, k.unit.applied_iqd),
      component_alloc_iqd: allocs[i] ?? 0,
      physical_dimensions: resolveSelectionPhysicalDimensions(
        k.doc,
        k.view ?? EMPTY_RELATIONS,
        { optionValueIds: k.selection.option_value_ids, colorId: k.selection.color_id }
      ),
    });
    // The shipping quote reads the COMPONENTS' own facts, so a bundle holding
    // a printer reaches the printer freight branch and twelve spools reach the
    // carton threshold inside the existing `quoteShipping` — a bundle judged on
    // its own (empty) ops_policy would be quoted as one ordinary parcel.
    const facts = shippingFactsFrom(k.doc.ops_policy, k.doc);
    shippingItems.push({
      product_id: k.member_product_id,
      qty: componentQty,
      is_printer: printerIds.has(k.member_product_id),
      ...facts,
    });
    composition.items.push({
      order_item_id: lines[lines.length - 1].id,
      component_id: k.component_id,
      product_id: k.member_product_id,
      name: k.doc.name_en || k.doc.name_ar || k.member_product_id,
      variant: componentVariantLabel(k),
      option_value_ids: k.selection.option_value_ids,
      color_id: k.selection.color_id ?? '',
      qty: componentQty,
      value_iqd: Math.max(0, k.unit.applied_iqd),
      alloc_iqd: allocs[i] ?? 0,
      // The component's `order_items.id` is ALSO the ledger `line_id` inside
      // `inventory_ledger.idempotency_key` — the inventory reservation
      // reference, with no new column and provably the same value the ledger
      // holds.
      reservation_line_id: lines[lines.length - 1].id,
      optional: k.optional,
    });
  });

  /**
   * THE PARENT RECORDS NO COST, AND THAT IS A DECISION, NOT AN OMISSION.
   *
   * The strip itself is unchanged and stays for the same reason as everywhere
   * else: `pricing_snapshot` is served back to the buyer.
   *
   * What is NOT carried onto the row is the bundle product's own `cost_iqd`,
   * even when the owner typed one. A bundle's goods are its COMPONENTS, and
   * each component is a separate `order_items` row in this same order already
   * carrying its own snapshotted cost. Recording a cost here as well would
   * count the same physical goods twice, and a gross margin that
   * double-subtracts is not merely wrong — it is wrong in the direction that
   * makes a profitable bundle look like a loss, which is the number that makes
   * an owner stop selling it.
   *
   * `COMPOSED_SNAPSHOT` says exactly that on the row, so the dashboard reads
   * "zero COGS by construction" rather than "cost unknown" and never estimates
   * a parent against the catalogue.
   */
  // The resolver's dollar twins describe ITS figures, which the snapshot writes over: the composition's
  // own (`compositionUsdTwins`, DECISIONS row 251) go in their place.
  const {
    cost_iqd,
    regular_usd_cents: _regularUsd,
    applied_usd_cents: _appliedUsd,
    unit_subtotal_usd_cents: _unitUsd,
    offer_before_usd_cents: _beforeUsd,
    ...bundleSnapshot
  } = b.pricing.resolved;
  void cost_iqd;
  const parent: ComputedLine = {
    cart_item_id: String(row.cart_item_id),
    id: parentId,
    product_id: b.doc.id,
    option_value_ids: [],
    // The bundle row itself is untracked and holds nothing: the components
    // carry every stock target, and this empty array is what keeps the parent
    // out of the `stockMoves` map with no filter of its own.
    stock_targets: [],
    name: b.doc.name_en || b.doc.name_ar || b.doc.id,
    name_ar: b.doc.name_ar,
    image: productImageForSelection(b.doc, { optionValueIds: [], colorId: null }, b.view),
    variant: compositionOptionSnapshot(b),
    /** The `bx_…` composition key, kept as provenance. Nothing derives a
     *  selection from it, and price protection refuses a parent claim by name
     *  rather than comparing it against a `price_history.variant_key` it can
     *  never match (§6.4). */
    option_id: String(row.option_id ?? ''),
    color_id: '',
    shipping_method_id: '',
    qty,
    unit,
    line,
    applied_iqd: bundlePrice,
    tracked: false,
    pricing_snapshot: JSON.stringify({
      ...bundleSnapshot,
      applied_iqd: bundlePrice,
      regular_iqd: b.pricing.regular_iqd,
      prime_iqd: b.pricing.prime_iqd,
      pro_iqd: b.pricing.pro_iqd,
      unit_subtotal_iqd: unit,
      ...compositionUsdTwins(b, unit),
      applied_tier: b.pricing.applied_tier === 'plus' ? 'regular' : b.pricing.applied_tier,
      composition,
    }),
    warranty_snapshot: null,
    transport_snapshot:
      transportMethod || componentFees > 0
        ? JSON.stringify({
            method: transportMethod,
            commission_iqd: componentFees,
            waived: false,
            source: 'components',
            components: componentFeeBreakdown(b),
          })
        : null,
    breakdown: {
      // The composition's own dollar twins (DECISIONS rows 248, 251), never the resolver's beside the
      // figures written over them: the same the cart line and the card carry.
      ...withoutUsdTwins(publicBreakdown(b.pricing.resolved)),
      ...compositionUsdTwins(b, unit),
      applied_iqd: bundlePrice,
      // `ResolvedPrice.applied_tier` is a SHARED type and is deliberately not
      // widened to carry PLUS (§4.4): the four-value tier lives on the
      // composition block and on the `display_*` projection only. A PLUS
      // member is charged the PLUS number here — `applied_iqd` above — and the
      // composition block is where that rung is named.
      applied_tier: b.pricing.applied_tier === 'plus' ? 'regular' : b.pricing.applied_tier,
      regular_iqd: b.pricing.regular_iqd,
      unit_subtotal_iqd: unit,
    },
    // A bundle holding a printer must still fire the checkout's printer
    // delivery note, and the note reads the PARENT line the customer sees.
    is_printer:
      included.some((k) => printerIds.has(k.member_product_id)) ||
      spools.some((sp) => printerIds.has(sp.candidate.product_id)),
    pricing_basis: basis,
    // Zero cost of goods sold BY CONSTRUCTION — the goods are the component
    // rows. See the strip site above.
    cost_iqd: COMPOSED_SNAPSHOT.cost_iqd,
    cost_basis: COMPOSED_SNAPSHOT.cost_basis,
    bundle_parent_item_id: null,
    bundle_component_id: null,
    component_value_iqd: null,
    component_alloc_iqd: null,
    mystery_spool: null,
    /**
     * THE DISCLOSURE'S OWN TWO FIGURES, ON THE LINE THAT CARRIES THE MONEY.
     *
     * `quoteLines` emitted `included[]` with per-part values but neither the
     * struck component total nor the saving percentage, so the checkout fell
     * back to the CART line for both — and on a pre-order bundle the quote
     * re-prices for cash on delivery, which put a cart-basis "bought
     * separately" figure and a cart-basis "Save X%" badge beside a quote-basis
     * line total. That is the "two different orders on one screen" the file's
     * own comment at `src/pages/Checkout.tsx` forbids.
     */
    composition_total_iqd: b.pricing.component_total_iqd,
    composition_saving_percent: b.pricing.saving_percent,
    // The parent is a commercial grouping, not a second physical parcel. Its
    // component rows below carry the resolved cartons that actually ship.
    physical_dimensions: EMPTY_PHYSICAL_DIMENSIONS(),
  };

  return {
    lines: [parent, ...lines],
    subtotal: line,
    // MERCHANDISE IS THE BUNDLE PRICE AND NOTHING ELSE. The components'
    // commissions and surcharges are real money and ride on the parent's
    // `unit_subtotal_iqd`, but merchandise never includes a fee — the points
    // basis, the coupon minimum and the accrual all read it.
    merchandise: bundlePrice * qty,
    shippingItems,
    // THE CONTRACT'S OWN FORMULA (§3.1): `Σ over lines of (components or
    // spools) × qty`. A bundle writes one `order_items` row per component
    // whatever its quantity, so this is deliberately CONSERVATIVE for a
    // bundle and exact for a mystery line, where each spool is its own row —
    // one ceiling, judged the same way at add-to-cart and at the door, rather
    // than two that can disagree about the same cart.
    // A mystery line's spool rows are already one per (spool × qty), so they
    // are counted once; a bundle writes one row per component whatever its
    // quantity, so the multiplication there is deliberately conservative.
    physicalLines: mystery ? lines.length : lines.length * qty,
  };
}

/**
 * AGGREGATED DEMAND PER STOCK ROW, ACROSS EVERY LINE OF THE ORDER (§3.2).
 *
 * Two component lines that resolve to one stock row stay two independent
 * guarded moves — collapsing them would lose the per-`order_item` trail returns
 * depend on — but their demand is summed before it is judged. Judging each move
 * against the full `available` independently would let a bundle needing two of
 * a colour sit beside a bare product needing two more of the same colour with
 * only three in stock: every per-line check passes, `planInventory` rejects
 * nothing, and the guards fail at commit with a permanent `CONFLICT_RETRY` on a
 * cart nobody is racing and no screen can explain.
 */
function refuseAggregateDemand(lines: ComputedLine[], poolMemberIds: ReadonlySet<string>): void {
  // The keying (`${scope}:${scope_id || product_id}`) and the sum live in
  // worker/lib/aggregateDemand.ts, shared with the cart's batch door so the
  // two can never judge one counter differently. A capacity row (0075) is
  // aggregated exactly like a stock row — two lines sharing one pre-order pool
  // sum before they are judged — but it is not a shelf, so the refusal below
  // must not call it one.
  for (const [, counter] of demandByCounter(lines)) {
    const first = counter.lines[0];
    const d = {
      needed: counter.needed,
      available: counter.available,
      name: first.name_ar || first.name,
      coarse: counter.lines.some((l) => poolMemberIds.has(l.product_id)),
      preorder: counter.preorder,
    };
    if (d.available !== null && d.needed > d.available) {
      if (d.preorder) {
        /**
         * COUNT-FREE FOR A MYSTERY-POOL MEMBER, ON THIS BRANCH TOO (§8.2 row
         * 18). Since 0075 reached the mystery door a PRE-ORDER spool reserves
         * the drawn member's import quota rather than its shelf, so this is
         * the branch a mystery line now lands on — and "Only 1 pre-order
         * place(s) left" would name a candidate's own counter, which is the
         * before-and-after oracle the coarse rule exists to close. The
         * `d.coarse` test below used to guard only the shelf sentences.
         */
        throw badRequest(
          d.coarse
            ? `The pre-order quota for "${d.name}" cannot cover this order`
            : d.available === 0
              ? `The pre-order quota for "${d.name}" is full`
              : `Only ${d.available} pre-order place(s) left for "${d.name}"`,
          'PREORDER_CAPACITY_EXHAUSTED'
        );
      }
      // A MYSTERY-POOL MEMBER'S REFUSAL CARRIES NO COUNT (§8.2 row 18, §15.1
      // rule 9). Naming the number here would let a buyer binary-search the
      // exact free stock of one candidate colour, before and after a mystery
      // purchase, without ever completing an order.
      if (d.coarse) throw badRequest(`"${d.name}" does not have enough stock for this order`, 'OUT_OF_STOCK');
      throw badRequest(`Only ${d.available} of "${d.name}" left in stock`, 'OUT_OF_STOCK');
    }
  }
}

// -------------------------------------------------- shared checkout compute
//
// The approved-default-address check and the PRO purchase context used to
// live here; they are worker/lib/entitlements.ts `pricingTierContext` now, so
// the product page, the cart and this checkout judge PRO with ONE function.

export interface CheckoutInput {
  addressId: string;
  deliveryMethodId: string;
  paymentMethodId: string; // '' allowed in quote mode
  itemIds: string[];
  couponCode: string;
  usePoints: boolean;
  useWallet: boolean;
  /** §3.3 support code — attribution only, never a discount. */
  supportRef: string;
  /** The customer asked for protected (boxed) delivery — a paid add-on on top
   *  of the standard tariff, free for an eligible PRO. */
  protectedDelivery: boolean;
  /**
   * «يستطيع اختيار وتغيير يوم التوصيل» — the day the customer would like the
   * box to arrive, as 'YYYY-MM-DD', or '' for "as soon as possible".
   *
   * ABSENT IS LEGAL and is the common case. Checkout already asks for five
   * things; a sixth REQUIRED choice to complete a purchase is a step, not a
   * convenience. An empty value is not "today" and is never coerced to one —
   * the order simply carries no promised day, exactly as every order did
   * before this field existed.
   */
  requestedDeliveryDate: string;
  /**
   * «رقم الطلب في تطبيق جني» — the six digits Gini gave the customer for the
   * purchase they made in the app. '' for every other payment method, and
   * '' is also legal on a QUOTE for a Gini cart: the preview prices the order
   * before the customer has gone to the app, and refusing there would hide
   * the delivery fee that tells them what they will owe at the door.
   */
  giniOrderNo: string;
  /**
   * 0235: the membership charge the customer saw (the quote's
   * `membership.charge_iqd`). Required on POST /api/orders when the cart
   * carries a membership: a different live figure is 409 MEMBERSHIP_PRICE_CHANGED.
   */
  membershipChargeIqd: number | null;
}

export interface ComputedLine {
  cart_item_id: string;
  id: string;
  product_id: string;
  name: string;
  name_ar: string;
  image: string;
  variant: string;
  /**
   * docs/ux/COLOUR-QUANTITIES.md §4.6: the colour as a field and the label
   * without it, for the checkout screen. DISPLAY ONLY — no column is written
   * from either; `variant` stays the order's authority. Absent on lines that
   * are not ordinary products.
   */
  color_tag?: ColorTag | null;
  options_label?: string;
  option_id: string;
  /** §7 full multi-group selection, stored on the order item. */
  option_value_ids: string[];
  color_id: string;
  shipping_method_id: string;
  qty: number;
  unit: number;
  line: number;
  applied_iqd: number;
  tracked: boolean;
  /** The authoritative stock rows this line consumes (worker/lib/inventory.ts).
   *  Empty when the line is untracked. */
  stock_targets: StockTarget[];
  pricing_snapshot: string;
  warranty_snapshot: string | null;
  /** The printer services priced and frozen for this line (0234), absent/null on every other line. */
  services_snapshot?: string | null;
  /** Phase 6: the customer chose to collect THIS printer from the warehouse — the order needs the store's pickup method. */
  printer_pickup?: true;
  /** Phase 7: a serviced printer whose delivery THIS order's method decides (home delivery = Economy, store pickup = free). */
  printer_delivery_at_checkout?: true;
  /**
   * Phase 6 (rule C): only on an anchored printer line bought below the Smart package — how far `applied_iqd`
   * (here the goods BASE, what the line charges) sits under the line's true applied price. `benefit.regular_unit_iqd`
   * and the frozen `pricing_snapshot` keep the true catalogue figures.
   */
  goods_shift_iqd?: number;
  transport_snapshot: string | null;
  breakdown: ReturnType<typeof publicBreakdown>;
  /** catalogs.is_printer_catalog — drives the home-delivery NOTE, never a fee. */
  is_printer: boolean;
  /** Which availability fee priced this line (worker/lib/pricing.ts). */
  pricing_basis: 'direct' | 'preorder';
  /** Immutable physical facts resolved for this exact selection. */
  physical_dimensions: PhysicalDimensions;
  /**
   * THE COST OF GOODS SOLD FOR THIS LINE, FROZEN (migration 0095) — and the
   * one field on this interface that must never reach a customer.
   *
   * It is the value the three `const { cost_iqd, ... }` strips above pull out
   * of the resolver output, carried here instead of discarded. Before 0095 it
   * was discarded and `order_items` had no cost column, so profit could only be
   * computed against the product's cost TODAY: editing a supplier price
   * rewrote the reported profit of sales already made and already banked.
   *
   * BOTH FIELDS ARE OPTIONAL, AND THAT IS LOAD-BEARING. A line that sets
   * neither — a mystery-box spool, whose draw carries no cost to snapshot and
   * whose `product_id` is bound NULL on purpose (§7.7) — falls through to the
   * `unrecorded` default at the INSERT, which is the honest answer for it. An
   * optional field cannot silently become a zero cost, which would report a
   * mystery box as pure margin.
   */
  cost_iqd?: number | null;
  /** Whether `cost_iqd` above is a recorded fact, a recorded absence, zero by
   *  construction, or nothing at all. See worker/lib/financeLedger.ts. */
  cost_basis?: CostBasis;
  /**
   * A GIFT LINE (0175, docs/GIFTS_QUICK_BUY.md §1.2) — the gift that makes this
   * ordinary product free, and the order attempt it is (`order_seq + 1`). Set
   * only after `verifyGiftCartLines` proved the gift is this buyer's, redeemed
   * and frozen to this line. It carries no `benefit` and no offer, so no
   * membership rule, coupon cap, offer or points accrual ever reaches it (S8);
   * its `stock_targets` are the real ones (D6).
   */
  gift?: (GiftPricingBlock & { order_seq: number }) | null;
  /**
   * WHAT THE MEMBERSHIP BENEFIT RESOLVER NEEDS FROM THIS LINE (§3).
   *
   * The section and sub-section come from the PRODUCT ROW, never from a cart
   * payload, and `regular_unit_iqd` is the price before any membership — the
   * figure every percentage and ceiling in a rule is computed from.
   *
   * Absent on a composition parent and on its components: a bundle's price is
   * already a composed discount over its parts, and those parts were resolved
   * with this member's own rule inside them (`resolveCartBundles` is handed
   * the same pricing context), so a second rule on the parent would be the
   * double discount §17 forbids.
   */
  benefit?: {
    category_id: string | null;
    sub_category_id: string | null;
    regular_unit_iqd: number;
    /** The rule the RESOLVER credited for this line's member price, or null
     *  when a typed price, an offer or nothing set it. See `BenefitLineInput`. */
    applied_rule_id: string | null;
    /** D10: the line's regular price before a live offer lowered it, or null. See `BenefitLineInput`. */
    offer_before_unit_iqd?: number | null;
    /** «مهرجان الشتاء»: the winter pack's fixed price — no rule applies. See `BenefitLineInput`. */
    fixed_price?: boolean;
  };
  /** What the membership actually took off this line, frozen onto the order. */
  membership_discount_iqd?: number;
  membership_rule_id?: string | null;
  /**
   * THE FOUR COMPOSITION FIELDS (§1.6, §5.3), and nothing else.
   *
   * A bundle produces one PARENT line carrying the money and no stock targets,
   * and one COMPONENT line per included component carrying the real product,
   * the real stock targets and a price of zero. Everything downstream — the
   * `order_items` INSERT, the `stockMoves` map, `orderPublic`, the quote
   * serializer and the invoice — either reads them or ignores them.
   */
  bundle_parent_item_id?: string | null;
  bundle_component_id?: string | null;
  /** A component's UNDISCOUNTED standalone value, per unit (§6.2). Price
   *  protection reads it as `originalUnit`, which is why it is per unit and
   *  not per line. */
  component_value_iqd?: number | null;
  /** This component's share of the PARENT's `line_total_iqd`, by
   *  largest-remainder allocation, so `Σ alloc === line_total_iqd` exactly.
   *  Stored, never re-derived, and it is what a return refunds (§6.4). */
  component_alloc_iqd?: number | null;
  /** A composition PARENT's struck component total and saving percentage, on
   *  the same line and the same basis as `line_total_iqd`, so the checkout's
   *  disclosure never mixes a cart-basis figure with a quote-basis one. */
  composition_total_iqd?: number | null;
  composition_saving_percent?: number | null;
  /**
   * A MYSTERY SPOOL (§7.7). `product_id` above carries the REAL drawn product
   * — `planInventory` and the shipping facts need it — and only the
   * `INSERT INTO order_items` binds NULL in its place, which is what makes
   * most of §8.2 structural rather than procedural: the `products` join yields
   * no slug, `GET /api/orders/:id/units` finds nothing, the invoice writes the
   * offer's name and the courier payload says the offer's name, with no
   * filtering code at all. The pick itself lives only in
   * `mystery_allocations`.
   */
  mystery_spool?: {
    spool_index: number;
    pool_id: string;
    pool_entry_id: string;
    sale_mode: string;
    seed: string;
    reveal_stage_snapshot: string;
    candidates_sha256: string;
    name_snapshot: string;
    image_snapshot: string;
    variant_snapshot: string;
    option_value_ids: string[];
    color_id: string;
  } | null;
  /**
   * «سعر تقديري» (migration 0218; docs/SMART_PRICING.md §6.1–6.3): set on an
   * ORDINARY pre-order line whose SKU is an estimate (`skuEstimated` on the
   * line's own selection) — the line the order batch records in
   * `order_price_estimates`, with the SKU's canonical key and the route's
   * channel. Never on a gift, a bundle part or a mystery spool. Not written to
   * any column and never a figure: the customer reads only `price_estimate:
   * true` (the quote) and the record's state (the order).
   */
  price_estimate?: { combo_key: string; channel: EstimateChannel } | null;
  /**
   * The line's PRODUCT ROW carries the label (`products.price_estimate`): the
   * order batch must hold the checkout token for its `order_items` row (T6),
   * whether or not the line is recorded (a gift line of a labelled product is
   * not — it is priced at 0).
   */
  estimate_label?: true;
  /** 0235: a filament-kit line — its printer's cart line, the kit, and the units per printer unit. */
  kit?: { parent_cart_item_id: string; kit_id: string; unit_qty: number } | null;
  /** 0242: a printer add-on line — its printer's cart line, the add-on, and the units per printer unit. */
  addon?: { parent_cart_item_id: string; addon_id: string; unit_qty: number } | null;
  /** 0242: who picked an attached line's colour ('chosen' = the customer, 'random' = the system); null = fixed. */
  kit_color_mode?: 'chosen' | 'random' | null;
  /** 0242: the owner's printer discount inside this line's unit price (report-only; never subtracted again). */
  printer_discount?: AppliedPrinterDiscount | null;
  /** 0235: the order type this row resolved to (`lineOrderType`) — a kit ships the way its printer ships. */
  order_type?: OrderType;
}

/**
 * 0235: THE MEMBERSHIP BOUGHT WITH THIS ORDER — an order line at the live plan
 * price less the upgrade credit frozen here, excluded from every coupon,
 * points, membership benefit and free-delivery basis (it only joins the total).
 */
export interface CheckoutMembership {
  order_item_id: string;
  printer_cart_item_id: string;
  plan: MembershipPlanRow;
  kind: 'new' | 'upgrade';
  price_iqd: number;
  credit_iqd: number;
  charge_iqd: number;
  base_membership_id: string | null;
  base_expires_at: string | null;
  payload: ReturnType<typeof orderMembershipQuotePayload>;
}

/** What the settlement resolved about this member, carried to the snapshot. */
interface CheckoutBenefits {
  tier: PricingTier;
  tier_active: boolean;
  /** The instant the rules were frozen for this settlement. */
  resolved_at: string;
  lines: ProductBenefits['lines'];
  /** The same rows keyed by ORDER ITEM id, for the per-item snapshot columns. */
  byLine: Map<string, ProductBenefits['lines'][number]>;
  /** The membership's whole saving on merchandise — what the customer is told
   *  they saved (§23). It is the sum of the next two. */
  discount_total_iqd: number;
  /** The part deducted AFTER the subtotal, the way a coupon is. */
  line_discount_iqd: number;
  /** The part already inside `subtotal_iqd`, because `resolveUnitPrice` put it
   *  in the unit prices. Recorded so the stored totals can be reconciled
   *  without re-running the resolver. */
  unit_discount_iqd: number;
  shipping: ShippingBenefit;
  tax: TaxBenefit;
}

export interface CheckoutComputation {
  /** «حد الفلامنت الشهري» (0245): set only when a filament kind would pass its limit — a blocker. */
  filamentLimit: FilamentLimitVerdict | null;
  address: Record<string, unknown>;
  delivery: DeliveryMethod;
  payment: CheckoutPaymentMethod | null;
  /** The owner's global shipping rules as this order actually saw them. */
  shippingConfig: ShippingConfig;
  exchangeRate: number;
  tierStatus: TierStatus;
  atApprovedDefault: boolean;
  proContext: boolean; // PRO purchase benefits apply to THIS order
  /** §1: the one journey every line in this cart is on. */
  shippingType: ShippingType;
  /** The payment ids the storefront may offer for this cart (worker/lib/paymentPolicy.ts). */
  allowedPaymentMethods: string[];
  /** Server-computed PRO financing; null means the account is not eligible. */
  bnpl: BnplEligibility | null;
  bnplAmount: number;
  bnplDueAt: string | null;
  /** «خدمه اقساطي على تطبيق جني» — the owner's switch, as this checkout read it. */
  giniEnabled: boolean;
  giniPolicy: GiniPolicy;
  /** Settled inside the Gini app. 0 on every other payment method. */
  giniPaidIqd: number;
  /** The only money a Gini order owes us — the delivery fee, 0 for a pickup. */
  giniDeliveryDueIqd: number;
  /** The two parts of `giniDeliveryDueIqd` (they sum to it): the delivery fee
   *  as charged, and the membership bought with the order (cash at the door,
   *  outside Gini's part). Both 0 on every other method. */
  giniDeliveryFeeDueIqd: number;
  giniMembershipDueIqd: number;
  /** Actual 12-hour service verdict for this method/address/cart. */
  priorityDelivery: PriorityDeliveryVerdict;
  /** 'direct' when the lines were priced by the direct-sale rule — a direct
   *  cart, or a pre-order cart paid cash on delivery; 'preorder' otherwise. */
  pricingBasis: 'direct' | 'preorder';
  /** Whether choosing cash on delivery changes ANY line's price on this
   *  pre-order cart (a line with a direct premium the customer would pay);
   *  false on a direct cart, and on a pre-order cart whose lines have no
   *  premium or whose customer is exempt from it. The screens explain the
   *  cash rule only when this is true. */
  codReprices: boolean;
  /** How much MORE this cart costs paid cash at the door than prepaid from
   *  the wallet, over the lines only — the number the screens show on the cash
   *  option so the difference is readable BEFORE it is chosen. 0 on a direct
   *  cart, and whenever `codReprices` is false. */
  codSurchargeIqd: number;
  /** A cash order the wallet settled in full: nothing is left to collect at
   *  the door, so it was priced as a PREPAID pre-order (H2) — whatever button
   *  was pressed. payment_method_id stays as sent. */
  prepaidByWallet: boolean;
  /** The printer home-delivery note amount (settings), or null when unset. */
  printerNoteIqd: number | null;
  /** The live delivery-day policy, as this checkout saw it. Its `max_days` is
   *  frozen onto the row as a ceiling and never re-read for this order again. */
  deliveryDayPolicy: DeliveryDayPolicy;
  lines: ComputedLine[];
  /** The composition products in this order — the offer subjects a redemption
   *  row is written for (§1.8). A bundle and a mystery offer share the subject
   *  key `('product', productId)` with an ordinary product, which is what makes
   *  this one promotion model rather than three. */
  compositionSubjects: Set<string>;
  /** The mystery lines this checkout drew, keyed by cart item id. Persisted
   *  only when `allocate` is true — the quote holds the same objects and
   *  writes none of them (§7.4). */
  mysteryLines: Map<string, MysteryLineResolution>;
  /** Whether this computation is allowed to persist its draw. */
  allocate: boolean;
  productIds: string[];
  subtotal: number; // Σ unit_subtotal × qty (incl. commissions/warranty fees)
  merchandise: number; // Σ applied price × qty (product prices only)
  shipping: ShippingQuote;
  /** What each configured delivery method would cost for THIS cart, priced by
   *  the same function that prices the order. `fee_iqd: null` with
   *  `available: false` means the cart cannot use that method at all. */
  deliveryMethodFees: Array<{ id: string; fee_iqd: number | null; available: boolean; reason?: string; message?: { ar: string; en: string; ckb: string } }>;
  isPickup: boolean;
  /** «توصيل VIP» is one of the shop's methods (DECISIONS row 386): the protected add-on is then withdrawn. */
  vipOffered: boolean;
  independentFreeDelivery: boolean;
  /** The items subtotal the event's free-delivery minimum was judged on (DECISIONS row 386). */
  winterFreeDeliveryBasisIqd: number;
  /** «توصيل عادي مجاني — للدفع الكامل من محفظة Levo»: the verdict the final
   *  quote was priced with, and whether paying in full from the wallet WOULD
   *  earn it (the checkout's hint). */
  walletFreeDelivery: WalletFreeDeliveryOutcome;
  couponId: string | null;
  /** `couponId` is a trade-in credit (0143): the order batch fences it (`tradeInCreditFence`). */
  couponTradeIn: boolean;
  couponDiscount: number;
  /**
   * What `coupon_redemptions.amount_iqd` holds: the coupon's own part. It is all
   * of `couponDiscount` unless the order spends several reward coupons, whose
   * others go in `couponExtras` (0225; DECISIONS row 295). The two always add up
   * to `couponDiscount`, so no reader of the order's figure sees a difference.
   */
  couponPrimaryAmount: number;
  couponExtras: ReadonlyArray<{ coupon_id: string; amount_iqd: number }>;
  /**
   * The Levo Care part offers this order spends (phase 5; migration 0243; DECISIONS row 358): each took
   * `discount_iqd` off ONE unit of its line. Already inside `couponDiscount`, `couponLineDiscounts` and
   * `couponExtras` — this list only names them for the quote and the snapshot.
   */
  careOffers: ReadonlyArray<AppliedCareOffer>;
  couponSnapshot: string | null;
  /**
   * What the coupon took off each order item (offers B2), keyed by item id —
   * written to `order_items.coupon_discount_iqd`. Sums to the goods part of
   * `couponDiscount`; empty for a trade-in credit, which is payment in kind.
   */
  couponLineDiscounts: Map<string, number>;
  pointsBalance: number;
  pointsDiscount: number;
  /** Eligible official-store merchandise AFTER coupon — the redemption cap. */
  eligibleMerchandise: number;
  /** Net eligible base the pending accrual is computed from (§4.2). */
  netEligible: number;
  pointsRule: PointsRule;
  /** Points this order will accrue as PENDING at purchase. */
  pointsEarnPending: number;
  supportSnapshot: { referrer_user_id: string; referrer_username: string; ref: string } | null;
  walletBalanceIqd: number;
  walletApplied: number;
  walletUsdCents: number;
  /** Whether `wallet_transactions` has migration 0108's dinar columns yet. */
  walletLedgerDinars: boolean;
  requiredAdvance: number;
  totalIqd: number; // payable after coupon+points (before wallet)
  dueOnDelivery: number;
  /** Frozen cash-on-delivery tax as CHARGED — after any membership exemption. */
  codTaxIqd: number;
  /** §14: what the existing tax engine calculated BEFORE the membership was
   *  consulted, and what the membership then waived. Both are recorded so a
   *  courier sheet, an invoice and a tax report can be reconciled against an
   *  order whose customer paid no tax. */
  codTaxBeforeExemptionIqd: number;
  codTaxExemptionIqd: number;
  codTaxExemptionRuleId: string | null;
  /**
   * WHO waived the cash-on-delivery tax: a membership benefit rule, «مهرجان
   * الشتاء» (DECISIONS row 386 — noCourierTax), or nobody. Recorded beside the
   * amounts so a zero on an invoice explains itself.
   */
  codTaxExemptionSource: 'membership' | 'winter_event' | null;
  /**
   * «مهرجان الشتاء» (DECISIONS row 386) as THIS checkout judged it, once, from
   * the settings batch it priced with — null when no event was in force. The
   * quote, the order row and Quick Buy read this one answer.
   */
  winterEvent: ActiveWinterEvent | null;
  /** §19: the membership's whole effect on this order, for the snapshot. */
  benefits: CheckoutBenefits;
  policies: PolicyRef[];
  printerGiftConfig: unknown;
  preorderGiftConfig: unknown;
  /**
   * «سعر تقديري» (migration 0218; §6.1–6.2): the cart items whose lines are at
   * an estimated price, and the owner's ordering switch as this checkout read
   * it — null when no line is estimated (the quote then carries no `estimate`
   * block and the order needs no acknowledgement).
   */
  estimate: { lines: string[]; ordering_paused: boolean } | null;
  /** Some line's product row is labelled: the order batch holds the checkout token (T6). */
  estimateLabelled: boolean;
  /** 0235: the membership bought with this order, or null. Its charge is inside `subtotal` and `totalIqd`. */
  membership: CheckoutMembership | null;
  /**
   * 0235: the cart's membership choice that cannot be bought now (review S17):
   * the quote shows it as `membership: { ok:false, code, plan_id, ... }` and the
   * total leaves it out; the order door refuses with `code`.
   */
  membershipUnavailable: UnavailableMembership | null;
}

/**
 * Options the two doors differ by. `allocate` is `false` for
 * `POST /api/orders/quote` and `true` for `POST /api/orders`: the quote is
 * READ-ONLY and must never draw a mystery allocation or write a row (§7.4).
 * It is an explicit flag rather than an inference from the caller, because
 * "the quote happens not to write anything today" is not a guarantee — a hard
 * one on top of determinism is.
 */
interface CheckoutOptions {
  allocate: boolean;
  /** Where the lines come from when they are not this user's cart. */
  source?: CheckoutSource;
}

/**
 * «الشراء السريع» (docs/GIFTS_QUICK_BUY.md §3): the SAME checkout, fed a Quick
 * Buy session instead of the cart. Nothing here is a second pricing rule —
 * each field narrows one input the cart path reads from the database:
 *
 *   lines            the session's items, read through the cart's own
 *                    projection (quick_buy_items carries the cart columns);
 *   address          the address frozen when the session opened (§15);
 *   reservedCredit   units the session already holds, so its own reservation
 *                    never refuses it (stockRowKey → units);
 *   walletCreditCents the session's own wallet hold, so the money it already
 *                    reserved counts as the customer's;
 *   unitCeilings     the unit price quoted when each line was added — the
 *                    order never charges more (§20, D12);
 *   shippingCeilingIqd the delivery fee quoted at the last change;
 *   exchangeRate     the rate the hold's cents were computed at.
 */
export interface CheckoutSource {
  lines?: { build: (projection: string) => string; params: unknown[] };
  address?: Record<string, unknown>;
  reservedCredit?: ReadonlyMap<string, number>;
  walletCreditCents?: number;
  unitCeilings?: ReadonlyMap<string, number>;
  shippingCeilingIqd?: number;
  exchangeRate?: number;
}

/** The Quick Buy price lock: a line never costs more than the unit it was
 *  quoted at; a lower live price is honoured. Only the product's own price
 *  moves — fees on top of it are untouched. */
function lockUnitPrice<T extends { applied_iqd: number; unit_subtotal_iqd: number }>(r: T, ceiling: number | undefined): T {
  if (ceiling === undefined || !Number.isFinite(ceiling) || r.unit_subtotal_iqd <= ceiling) return r;
  const cut = Math.min(r.unit_subtotal_iqd - Math.max(0, Math.trunc(ceiling)), r.applied_iqd);
  if (cut <= 0) return r;
  // The locked price is the dinar figure the buyer was quoted; the live dollar price describes the higher
  // price it replaced, so it leaves with it and the locked line is converted (DECISIONS row 248). The
  // regular twin stays: the regular price is unchanged.
  const { applied_usd_cents: _applied, unit_subtotal_usd_cents: _unit, offer_before_usd_cents: _before, ...live } = r as T & {
    applied_usd_cents?: number;
    unit_subtotal_usd_cents?: number;
    offer_before_usd_cents?: number;
  };
  return {
    ...live,
    applied_iqd: r.applied_iqd - cut,
    unit_subtotal_iqd: r.unit_subtotal_iqd - cut,
    quick_buy_lock: { live_unit_iqd: r.unit_subtotal_iqd, locked_unit_iqd: r.unit_subtotal_iqd - cut },
  } as unknown as T;
}

/** Credit a purchase's OWN reserved units back to the counters it holds them on. */
function creditReserved(res: StockResolution, productId: string, credit: ReadonlyMap<string, number> | undefined): StockResolution {
  if (!credit?.size || res.targets.length === 0) return res;
  let touched = false;
  const targets = res.targets.map((t) => {
    const units = credit.get(stockRowKey(productId, t)) ?? 0;
    if (units <= 0) return t;
    touched = true;
    return { ...t, reserved: Math.max(0, t.reserved - units) };
  });
  if (!touched) return res;
  const tracked = targets.filter((t) => t.stock !== null);
  const available =
    res.available === null || tracked.length === 0
      ? res.available
      : Math.min(...tracked.map((t) => Math.max(0, (t.stock as number) - t.reserved)));
  return { ...res, targets, available };
}

/**
 * «الضمان حتى … · ليفو كير حتى …» (DECISIONS row 364): once the order is delivered, the two dates the
 * months bought run to, counted from the delivery exactly as the unit's own cover is (addMonths). Absent
 * before delivery — the screens then say the months «من يوم التسليم». The unit page stays the authority
 * for a device whose cover was later changed by hand.
 */
function withServicesCover<T extends { warranty_months: number; care_total_months: number }>(view: T | null, deliveredAt: unknown) {
  if (!view || typeof deliveredAt !== 'string' || !deliveredAt || Number.isNaN(Date.parse(deliveredAt))) return view;
  return {
    ...view,
    cover: {
      from: deliveredAt,
      warranty_end_at: view.warranty_months > 0 ? addMonths(deliveredAt, view.warranty_months) : null,
      care_end_at: view.care_total_months > 0 ? addMonths(deliveredAt, view.care_total_months) : null,
    },
  };
}

/** 0242: who picked an attached order line's colour; null = the owner's fixed colour (or a line before 0242). */
const orderColourMode = (v: unknown): 'chosen' | 'random' | null => (v === 'chosen' || v === 'random' ? v : null);

/**
 * 0242: the owner's printer discount an order line's unit price holds — «السعر قبل الخصم» for the order screens.
 * Absent when none (or the column predates the line). Report-only: `unit_price_iqd` is already the after price.
 */
function orderPrinterDiscountView(totalIqd: unknown, pricingSnapshot: unknown) {
  const total = Math.trunc(Number(totalIqd) || 0);
  if (total <= 0) return {};
  const pd = safeParse<{ printer_discount?: { before_unit_iqd?: unknown; discount_unit_iqd?: unknown } } | null>(
    typeof pricingSnapshot === 'string' ? pricingSnapshot : null, null
  )?.printer_discount;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);
  return { printer_discount: { before_unit_iqd: num(pd?.before_unit_iqd), discount_unit_iqd: num(pd?.discount_unit_iqd), total_iqd: total } };
}

/**
 * The packing instruction of a printer line (0235, phase 4): the filament kit packed with it — each line with who
 * picked its colour — and its add-ons. '' when it has neither.
 *   «يُغلَّف معها باقة الفيلامنت: PLA أحمر ×2 (لون اختاره الزبون)، PETG أسود ×1 (لون عشوائي — اختاره النظام من المخزون)؛ الإضافات: فوهة 0.4 ×1»
 */
export function printerPackingNote(lines: readonly ComputedLine[], printerCartItemId: string): string {
  const label = (l: ComputedLine) => `${l.name_ar || l.name}${l.variant ? ` (${l.variant})` : ''} ×${l.qty}${
    l.kit_color_mode === 'chosen' ? ' (لون اختاره الزبون)' : l.kit_color_mode === 'random' ? ' (لون عشوائي — اختاره النظام من المخزون)' : ''}`;
  const kitLines = lines.filter((l) => l.kit?.parent_cart_item_id === printerCartItemId);
  const kit = kitLines.map(label).join('، ');
  const addons = lines.filter((l) => l.addon?.parent_cart_item_id === printerCartItemId).map(label).join('، ');
  // «مهرجان الشتاء»: the winter pack is named as such (never its id); each line says its colour.
  const pack = winterPackOrderNameOf(kitLines[0]?.kit?.kit_id);
  const parts = [kit ? `يُغلَّف معها ${pack ? pack.ar : 'باقة الفيلامنت'}: ${kit}` : '', addons ? `${kit ? 'الإضافات' : 'يُغلَّف معها من الإضافات'}: ${addons}` : ''].filter(Boolean);
  return parts.join('؛ ');
}

/**
 * 0235 — THE PRINTER'S KIT AND MEMBERSHIP AT THE DOOR.
 *
 * Kits: every kit line is bought with its printer line (KIT_WITHOUT_PRINTER),
 * and the kit is still the owner's kit for that printer — the same items at
 * their per-unit counts × the printer's quantity (KIT_CHANGED otherwise; the
 * customer chooses it again). Its lines were priced and their stock judged
 * above like any line, so the kit costs the sum of its live prices.
 *
 * Membership: the cart's choice is bought only with the printer line it was
 * chosen with, when that line is among the lines checked out; it is quoted
 * NOW (`quoteOrderMembership`: live price, upgrade credit frozen here, the
 * refusals), and the order door refuses a figure the customer did not see
 * (409 MEMBERSHIP_PRICE_CHANGED with the fresh quote).
 */
async function checkoutPrinterExtras(
  c: Context<AppContext>,
  user: SessionUser,
  input: CheckoutInput,
  lines: ComputedLine[],
  setting: unknown,
  allocate: boolean,
  /** «مهرجان الشتاء»: the winter filament pack is offered (this checkout's one event answer). */
  winterPack = false
): Promise<{ membership: CheckoutMembership | null; unavailable: UnavailableMembership | null }> {
  const config = publishedFromSetting(setting);
  const isAttached = (l: ComputedLine) => !!l.kit || !!l.addon;
  const groups = new Map<string, ComputedLine[]>();
  for (const l of lines) if (l.kit) groups.set(l.kit.parent_cart_item_id, [...(groups.get(l.kit.parent_cart_item_id) ?? []), l]);
  // Phase 4: each add-on is bought with its printer and is still the owner's add-on for it (the same product and
  // selection, its colour rule, its count × the printer's quantity), shipping the way the printer ships.
  const addonGroups = new Map<string, ComputedLine[]>();
  for (const l of lines) if (l.addon) addonGroups.set(`${l.addon.parent_cart_item_id}\u0000${l.addon.addon_id}`, [...(addonGroups.get(`${l.addon.parent_cart_item_id}\u0000${l.addon.addon_id}`) ?? []), l]);
  for (const addonLines of addonGroups.values()) {
    const { parent_cart_item_id: parentId, addon_id: addonId } = addonLines[0].addon!;
    const printer = lines.find((l) => l.cart_item_id === parentId && !isAttached(l));
    if (!printer) throw addonWithoutPrinter(addonLines[0].cart_item_id);
    const addon = printer.services_snapshot ? offeredAddon(config, { productId: printer.product_id, optionValueIds: printer.option_value_ids }, addonId) : null;
    const shipsLikePrinter = addonLines.every((l) => (l.order_type ?? null) === (printer.order_type ?? null)
      && transportOf(l.transport_snapshot) === transportOf(printer.transport_snapshot));
    if (!addon || !shipsLikePrinter
      || !addonLinesMatch(addon, printer.qty, addonLines.map((l) => ({ product_id: l.product_id, option_value_ids: l.option_value_ids, color_id: l.color_id, qty: l.qty })))) {
      throw addonChanged(parentId, addonId);
    }
  }
  for (const [parentId, kitLines] of groups) {
    const printer = lines.find((l) => l.cart_item_id === parentId && !isAttached(l));
    if (!printer) {
      throw badRequest('A filament kit is bought together with its printer — tick the printer too.', KIT_WITHOUT_PRINTER, { cart_item_id: kitLines[0].cart_item_id });
    }
    const packSize = winterPackSize(kitLines[0].kit!.kit_id);
    const kit = packSize === null && printer.services_snapshot ? offeredKit(config, { productId: printer.product_id, optionValueIds: printer.option_value_ids }, kitLines[0].kit!.kit_id) : null;
    // The kit ships the way its printer ships (review S11): the same resolved order type and route.
    const shipsLikePrinter = kitLines.every((l) => (l.order_type ?? null) === (printer.order_type ?? null)
      && transportOf(l.transport_snapshot) === transportOf(printer.transport_snapshot));
    if (packSize !== null) {
      // «مهرجان الشتاء»: the winter pack, bought only while it is offered — eSUN PLA+ lines in any colours
      // making the pack's spools per printer unit (worker/lib/winterFilamentPack.ts); its price is fixed.
      const packProduct = winterPack && printer.services_snapshot ? await winterPackProductId(c.env.DB) : null;
      if (!packProduct || !shipsLikePrinter || new Set(kitLines.map((l) => l.kit!.kit_id)).size !== 1
        || !winterPackLinesMatch(packSize, packProduct, printer.qty, kitLines.map((l) => ({ product_id: l.product_id, option_value_ids: l.option_value_ids, color_id: l.color_id, qty: l.qty })))) {
        throw new HttpError(409, 'The filament kit of this printer changed — choose it again.', KIT_CHANGED, { cart_item_id: parentId });
      }
      continue;
    }
    // An owner kit chosen before the event: while the pack is offered it is not sold — choose the pack instead.
    if (winterPack) {
      throw new HttpError(409, 'During the Winter Festival the winter filament pack replaces the filament kits — remove this kit and choose the winter pack.', KIT_WINTER_PACK_ONLY, {
        cart_item_id: parentId, kit_id: kitLines[0].kit!.kit_id,
      });
    }
    if (!kit || !shipsLikePrinter || new Set(kitLines.map((l) => l.kit!.kit_id)).size !== 1
      || !kitLinesMatch(kit, printer.qty, kitLines.map((l) => ({ product_id: l.product_id, option_value_ids: l.option_value_ids, color_id: l.color_id, qty: l.qty })))) {
      throw new HttpError(409, 'The filament kit of this printer changed — choose it again.', KIT_CHANGED, { cart_item_id: parentId });
    }
  }

  let choice: { plan_id: string; printer_cart_item_id: string } | null = null;
  try {
    choice = await c.env.DB.prepare('SELECT plan_id, printer_cart_item_id FROM cart_membership_choice WHERE user_id = ?').bind(user.id)
      .first<{ plan_id: string; printer_cart_item_id: string }>();
  } catch (e) {
    if (!/no such table/i.test(String((e as Error)?.message ?? e))) throw e;
  }
  if (!choice) return { membership: null, unavailable: null };
  const printer = lines.find((l) => l.cart_item_id === choice!.printer_cart_item_id && !l.kit && !l.addon);
  if (!printer) return { membership: null, unavailable: null }; // its printer is not bought now: the choice stays in the cart with it
  /*
   * A MEMBERSHIP THAT CANNOT BE BOUGHT NOW DOES NOT TAKE THE CHECKOUT DOWN
   * (review S17): the quote answers it as `{ ok:false, code, plan_id }` and
   * prices the order without it; only the order door refuses, with that code.
   * The customer removes it (PUT /api/cart/items/:id/extras {membershipPlanId:null}).
   */
  const unavailable = (e: HttpError): UnavailableMembership => {
    if (allocate) throw e;
    return { ok: false, code: e.code ?? 'REFUSED', message: e.message, plan_id: choice!.plan_id, printer_cart_item_id: printer.cart_item_id };
  };
  const plan = await membershipPlanById(c.env.DB, choice.plan_id);
  if (!printer.services_snapshot || !plan || !plan.active || !config || !offeredMembershipTiers(config).includes(plan.tier)) {
    return { membership: null, unavailable: unavailable(new HttpError(409, 'This membership is no longer offered with the printer — remove it from the printer.', MEMBERSHIP_NOT_OFFERED, { cart_item_id: printer.cart_item_id })) };
  }
  // BNPL AND A MEMBERSHIP DO NOT MIX (owner ruling 2026-11-17 ~10:20).
  if (isBnpl(input.paymentMethodId)) {
    return { membership: null, unavailable: unavailable(new HttpError(409,
      'العضوية مع الطابعة لا تُشترى بالتقسيط (اشترِ الآن وادفع لاحقا) — احذف العضوية أو اختر طريقة دفع أخرى / A membership with the printer is not bought with Buy Now Pay Later — remove the membership or choose another payment method',
      MEMBERSHIP_NOT_WITH_BNPL, { cart_item_id: printer.cart_item_id })) };
  }
  let q: Awaited<ReturnType<typeof quoteOrderMembership>>;
  try {
    q = await quoteOrderMembership(c.env.DB, user.id, plan, new Date().toISOString());
  } catch (e) {
    if (e instanceof HttpError && (e.status === 400 || e.status === 409)) return { membership: null, unavailable: unavailable(e) };
    throw e;
  }
  const payload = orderMembershipQuotePayload(q);
  if (allocate && input.membershipChargeIqd !== q.charge_iqd) {
    throw new HttpError(
      409,
      'تغير سعر العضوية أو رصيد الترقية منذ عرض الملخص — راجع الرقم الجديد ثم أكد / The membership price or upgrade credit changed since the summary — review the new figure and confirm',
      MEMBERSHIP_PRICE_CHANGED,
      { membership: payload }
    );
  }
  return {
    unavailable: null,
    membership: {
      order_item_id: newId('oi'),
      printer_cart_item_id: printer.cart_item_id,
      plan,
      kind: q.kind,
      price_iqd: q.price_iqd,
      credit_iqd: q.credit_iqd,
      charge_iqd: q.charge_iqd,
      base_membership_id: q.base ? q.base.id : null,
      base_expires_at: q.base ? q.base.expires_at : null,
      payload,
    },
  };
}

/** 0235: a cart membership the checkout cannot sell now (review S17). */
export interface UnavailableMembership {
  ok: false;
  code: string;
  message: string;
  plan_id: string;
  printer_cart_item_id: string;
}

export async function computeCheckout(
  c: Context<AppContext>,
  user: SessionUser,
  input: CheckoutInput,
  options: CheckoutOptions = { allocate: false }
): Promise<CheckoutComputation> {
  const address =
    options.source?.address ??
    (await c.env.DB.prepare('SELECT * FROM addresses WHERE id = ? AND user_id = ?')
      .bind(input.addressId, user.id)
      .first<Record<string, unknown>>());
  if (!address) throw badRequest('Please choose a valid delivery address');

  // The ONE official rate the products are priced at (DECISIONS row 252), read beside the settings.
  const officialRate = options.source?.exchangeRate === undefined ? getOfficialUsdRate(c.env.DB) : null;
  const settings = await getSettings(c.env.DB, [
    'checkoutDeliveryMethods',
    'checkoutPaymentMethods',
    'proPricingPolicy',
    'preorderTransportDefaults',
    // The published printer-services list (DECISIONS row 339): omitted, an
    // enrolled printer would be priced WITHOUT its services at checkout.
    'printerServices',
    'printerGiftConfig',
    'preorderGiftConfig',
    'shippingPolicy',
    'printerHomeDeliveryNoteIqd',
    'bnplPolicy',
    'proPriorityDelivery',
    // THE DOOR CHARGE'S RATE, in the same batch as the fees it is charged on
    // top of. Omitting it here would not fail: `normalizeCodTaxRate` falls
    // back to the compiled default, so the quote would keep working and would
    // quietly ignore whatever the owner had set — a silent wrong number on an
    // invoice, which is the worst shape a bug can take here.
    'codTaxPerBlockIqd',
    'codTaxBlockIqd',
    // Read in the SAME batch as the other eleven: checkout has to freeze the
    // day ceiling onto the row, and a second round trip for one small object
    // would be one more thing between the customer and a placed order.
    'deliveryDayPolicy',
    // Whether «أقساط عبر تطبيق جني» may be offered at all, and how long a
    // Gini order waits for its receipt scan. Read here with the payment
    // methods it gates, so the offered list and the hold frozen onto the row
    // come from one snapshot of the owner's settings.
    'giniPolicy',
    // «توصيل عادي مجاني — للدفع الكامل من محفظة Levo»: read with the fees it
    // waives, so the rule and the tariff come from one snapshot.
    'walletFreeDelivery',
    // «إدارة التوصيل»: the standard tariff itself (default, governorates,
    // rule groups). A missing row reads as the pre-policy tariff.
    'deliveryPolicy',
    // «حد الفلامنت الشهري» (0245): pieces of one filament kind per window, per plan.
    'filamentMonthlyLimits',
    // «مهرجان الشتاء» (DECISIONS row 386): judged ONCE below, from this batch, so the delivery waiver, the
    // courier tax and the printer advance cannot read the switch at two different instants.
    'winterEvent',
  ]);
  /** The event in force for THIS checkout (null = none). Every perk below reads this one answer. */
  const winterEvent = activeEventFromSettings(settings);
  const delivery = (settings.checkoutDeliveryMethods as DeliveryMethod[]).find((m) => m.id === input.deliveryMethodId);
  if (!delivery) throw badRequest('Please choose a valid delivery method');
  let payment: CheckoutPaymentMethod | null = null;
  if (input.paymentMethodId) {
    payment = (settings.checkoutPaymentMethods as CheckoutPaymentMethod[]).find((m) => m.id === input.paymentMethodId) ?? null;
    if (!payment) throw badRequest('Please choose a valid payment method');
  }
  const exchangeRate = options.source?.exchangeRate ?? (await officialRate) ?? 1400;
  /**
   * «مهرجان الشتاء» — noPrinterAdvance (DECISIONS row 386): the engine's printer delivery-fee advance
   * (`printer_advance_required`) is switched off for the event's orders, so no fee component asks to be
   * paid beforehand and `advance_due_iqd` is 0. The 50,000 printer advance is zeroed below.
   */
  const shippingConfig: ShippingConfig = eventPerk(winterEvent, 'noPrinterAdvance')
    ? { ...shippingConfigFrom(settings.shippingPolicy), printer_advance_required: false }
    : shippingConfigFrom(settings.shippingPolicy);

  // Effective tier from the memberships ledger — never the client, never the
  // legacy users.* cache — and the PRO purchase context judged at the address
  // the customer SELECTED (worker/lib/entitlements.ts `pricingTierContext`,
  // the same function the product page and the cart use at the default
  // address): CONFIRMED §6.3, PRO purchase benefits exist only at the single
  // approved default PRO address, and an active restriction case on
  // 'proPricing' / 'noPreorderCommission' pauses the whole pricing context.
  // 'freeDelivery' gates only the shipping waiver below.
  const [{ tierStatus, atApprovedDefault, proContext, pricingTierActive }, benefitRules, benefitAncestry] = await Promise.all([
    pricingTierContext(c.env.DB, user.id, address),
    /**
     * THE CONFIGURED MEMBERSHIP BENEFITS (migration 0074), read ONCE for the
     * whole settlement and frozen onto the order below.
     *
     * Read here, beside the tier, because everything downstream is either
     * synchronous (`priceLines` runs up to three times) or inside the atomic
     * write batch. `activeBenefitRules` returns only enabled rows; whether
     * THIS member earns one is decided per line by the entitlement gate.
     */
    activeBenefitRules(c.env.DB),
    // The section tree, so a rule on "Printers" reaches a product filed under
    // a sub-section of it (`catalogAncestry`).
    catalogAncestry(c.env.DB),
  ]);
  const deliveryPolicy = settings.deliveryPolicy as DeliveryPolicy;
  const deliveryGovernorate = normalizeGovernorate((address as { governorate?: unknown }).governorate);
  /**
   * The rules the ORDER was priced with, frozen at this instant. Every pass
   * below reads this one context, so the requested-basis pass, the prepaid
   * pass and the cash-on-delivery pass cannot disagree about whether a dated
   * rule was live, and §21's version id recorded on the order names exactly
   * the configuration these figures came from.
   */
  const benefitNowIso = new Date().toISOString();
  const pricingCtx = pricingContextFrom(settings, {
    rules: tierStatus.active ? benefitRules : [],
    status: tierStatus,
    ancestry: benefitAncestry,
    nowIso: benefitNowIso,
  });
  // Load and price the cart lines server-side.
  //
  // THROUGH THE SAME DOOR THE CART READS. This statement names the same
  // `cart_items` columns, so it fails in the same window — and it used to
  // fail ALONE, leaving a customer with a cart that rendered correctly and a
  // checkout that 500'd the moment they opened it. See
  // worker/lib/cartLineProjection.ts for why an absent column is filled with
  // its own migration's DEFAULT rather than degraded away.
  const params: unknown[] = [user.id];
  const filter =
    input.itemIds.length > 0 ? ` AND ci.id IN (SELECT value FROM json_each(?))` : '';
  // A PRINTER'S KIT IS BOUGHT WITH IT (0235): ticking the printer ticks its kit
  // lines. Read only for a ticked cart; nothing on a database without 0235.
  const kitChildren = input.itemIds.length > 0 && !options.source?.lines
    ? await c.env.DB.prepare('SELECT id FROM cart_items WHERE user_id = ? AND kit_parent_id IN (SELECT value FROM json_each(?))')
        .bind(user.id, JSON.stringify(input.itemIds)).all<{ id: string }>().then((r) => (r.results ?? []).map((x) => x.id)).catch(() => [] as string[])
    : [];
  // One json_each parameter, not one per line: the user id + 100 item ids
  // would pass the live D1's 100-parameter cap (review F1).
  if (input.itemIds.length > 0) params.push(JSON.stringify([...new Set([...input.itemIds, ...kitChildren])]));
  const rows = await cartLineSelect(
    c.env.DB,
    options.source?.lines?.build ??
      ((projection) =>
        `SELECT ci.id AS cart_item_id, ci.qty, ${projection}, p.*
           FROM cart_items ci JOIN products p ON p.id = ci.product_id
          WHERE ci.user_id = ?${filter}`),
    options.source?.lines?.params ?? params
  );
  if (rows.length === 0) throw badRequest('Your cart is empty');
  // Listed to customers (worker/lib/listing.ts): a line whose product the
  // owner's «hide incomplete» switch holds is refused below exactly like a
  // hidden product's. A granted gift's line is honoured as granted.
  const listingNow = await listing(c.env.DB);
  const heldLines = await listingNow.unsellableIds(rows.map((r) => String(r.id ?? '')));
  // The clean start (DECISIONS row 222, spec addendum A.5): a line whose product a customer may not see or
  // buy — hidden, held, or never V2-published (every product until its dollar price is published) — is
  // refused before anything is priced, naming every such product: 409 PRODUCT_CURRENTLY_UNAVAILABLE, the
  // sentence the client shows in ar/en/ckb. A granted gift's line is honoured as granted (below).
  const unavailableIds = [...new Set(rows.filter((r) => !giftEntitlementIdOf(r) && !listingNow.isSellableRow(r, heldLines)).map((r) => String(r.id ?? '')))];
  if (unavailableIds.length) throw productsUnavailable(unavailableIds);

  // §1: the cart rule guarantees one shipping type across the lines, so the
  // first line speaks for the cart — the same derivation POST / freezes onto
  // the order. It decides which payment methods may be offered, and how a
  // pre-order line is priced once the method is known.
  const shippingType: ShippingType = cartShippingType(rows) ?? 'direct';
  // The brand and sections a coupon's scope may name, from the same product rows.
  const couponProductFacts = productCouponFactsFromRows(rows);
  // BNPL is added to the offered ids only after the server resolves an active
  // PRO membership, account approval, KYC, approved address and available
  // credit. A client-supplied `bnpl` id cannot put itself on this list.
  const bnplBase = await bnplEligibility(c.env.DB, user.id, address);
  // «خدمه اقساطي على تطبيق جني» is offered only while the owner has it on.
  // It is not an eligibility question — the bank decides who it finances, and
  // it decides inside its own app, which is why nothing here asks about this
  // customer at all.
  const giniPolicy = settings.giniPolicy as GiniPolicy;
  const giniEnabled = giniPolicy.enabled === true;
  const methodOptions = { bnplEligible: bnplBase.eligible, giniEnabled };
  const allowedMethods = allowedPaymentMethods(shippingType, methodOptions);
  // The owner's rule: pay in advance from the wallet, or cash on delivery.
  // An id the settings still list but the policy does not accept (a
  // half-advance) is refused with the offered list beside the refusal, so
  // the client can repaint its choices instead of guessing. Quote mode with
  // no id yet stays allowed and prices as prepaid.
  if (
    input.paymentMethodId &&
    !isPaymentMethodAllowed(input.paymentMethodId, shippingType, methodOptions)
  ) {
    throw badRequest(
      isBnpl(input.paymentMethodId)
        ? `BNPL is not available for this checkout (${bnplBase.reason ?? 'NOT_ELIGIBLE'}).`
        : 'This payment method is not available for this order — pay in advance from your wallet or choose cash on delivery.',
      isBnpl(input.paymentMethodId) ? bnplBase.reason ?? 'BNPL_NOT_ELIGIBLE' : PAYMENT_METHOD_NOT_ALLOWED,
      { payment_method_id: input.paymentMethodId, allowed_payment_methods: allowedMethods, shipping_type: shippingType }
    );
  }
  /**
   * «رقم الطلب في تطبيق جني — رقم مكون من ٦ ارقام», CHECKED SERVER-SIDE.
   *
   * It is the only handle we have on a purchase Levonis did not process:
   * without it nobody here can find the order in Gini, tell the platform the
   * customer received the goods, or answer a dispute with the bank. The shape
   * is checked in the client's ordered blocker list, here, and again by the
   * CHECK on `orders.gini_order_no` (migration 0103).
   *
   * ONLY AT THE ORDER DOOR. A quote is a preview: it prices, it does not
   * refuse (see the long note inside `settle` on why throwing here once took
   * the whole checkout screen down). A customer who has selected Gini and not
   * yet typed the number gets a correct quote showing the delivery fee, which
   * is exactly the number that helps them decide.
   */
  if (options.allocate && isGini(input.paymentMethodId) && !GINI_ORDER_NO_RE.test(input.giniOrderNo)) {
    throw badRequest(
      'أدخل رقم الطلب في تطبيق جني المكوّن من ٦ أرقام. / Enter the 6-digit Gini order number.',
      'GINI_ORDER_NO_REQUIRED'
    );
  }
  // «If the customer chooses Cash on Delivery, the price must follow the same
  // pricing rules as Direct Sale.» The resolver is told how the customer pays
  // and answers with the right availability fee; the transport method itself
  // is untouched, so the order below is still a pre-order on its journey.
  const requestedPricing = preorderPricingFor(input.paymentMethodId);
  const isPreorderCart = shippingType !== 'direct';

  // One batched read of every product's relational structure. Options,
  // colours and the authoritative stock level all come from here — checkout
  // and the storefront cannot disagree because they read the same rows.
  //
  // THE COMPOSITION PRE-PASS RUNS HERE TOO (§5.3). `priceLines` is a
  // synchronous pure function over already-loaded rows, and that is
  // load-bearing: `computeCheckout` calls it up to THREE times (requested
  // basis, prepaid, cash on delivery) and may then swap the whole priced set.
  // So every database read a bundle line needs — its components, its stored
  // choices, its config, its window and its members' stock — happens once,
  // here, and all three passes then read the same resolution.
  // A gift line (0175) is never a composition: it is priced by its own branch
  // in `priceLines`, so it never enters the bundle or mystery pre-passes.
  const compositionRows = rows.filter((r) => String(r.composition ?? '') !== '' && !giftEntitlementIdOf(r));
  /**
   * SCHEDULED SPECIAL OFFERS ON THE ORDINARY LINES (§9, §12) — read here, in
   * the pre-pass, for the same reason the composition is: `priceLines` is
   * synchronous and runs three times.
   *
   * The window is the same row a bundle uses, on the same subject key, and
   * `applyOfferToResolved` is the same function the card called. That is what
   * makes "the card, the cart and the door quote the offer price" a property
   * of the code rather than of three call sites agreeing by luck.
   */
  // A gift line looks up no offer (S8): no window can price, gate or count it.
  const ordinaryRows = rows.filter((r) => String(r.composition ?? '') === '' && !giftEntitlementIdOf(r));
  const offerNow = Date.now();
  /**
   * AN OFFER IS OPTIONAL; BEING ABLE TO PAY IS NOT.
   *
   * The cart learned to survive a shop whose optional feature tables are not
   * installed — but the CHECKOUT has its own reads, and a customer who reaches
   * a cart that renders and then cannot pay is worse served than one who was
   * told at the door. An absent `offer_windows` means no offer is running, and
   * a line with no offer prices at its ordinary price, which is exactly what
   * this map answers with when it is empty. It is NOT degraded when the table
   * exists and the query fails for any other reason: that is a real fault and
   * must stay loud rather than quietly dropping a discount the customer was
   * shown in their cart.
   */
  const lineOffers = await degradeIfSchemaMissing(
    'offers (migration 0060)',
    () => loadOffers(c.env.DB, ordinaryRows.map((r) => subjectOf(String(r.id)))),
    new Map<string, Awaited<ReturnType<typeof loadOffers>> extends Map<string, infer V> ? V : never>()
  );
  // A gift line's offer prices nothing: it says only what the gift is worth today, frozen on its line (row 303,
  // `giftShelfUnitIqd`). One read, only when the order holds a gift.
  const giftOfferRows = rows.filter((r) => !!giftEntitlementIdOf(r));
  const giftOffers = giftOfferRows.length
    ? await degradeIfSchemaMissing(
        'offers (migration 0060)',
        () => loadOffers(c.env.DB, giftOfferRows.map((r) => subjectOf(String(r.id)))),
        new Map<string, Awaited<ReturnType<typeof loadOffers>> extends Map<string, infer V> ? V : never>()
      )
    : new Map<string, Awaited<ReturnType<typeof loadOffers>> extends Map<string, infer V> ? V : never>();
  /** Which ordinary subjects contributed a live offer price or gate to this
   *  order — the subjects a redemption row is written for, so `offer_limits`
   *  works on an ordinary product with no new machinery at all. */
  const offerSubjects = new Set<string>();
  const resolveBundlesFor = (basis: PreorderPricing) =>
    resolveCartBundles(c.env.DB, compositionRows, tierStatus.tier, pricingTierActive, pricingCtx, tierStatus, Date.now(), basis);
  // ONE RESOLUTION PER PRICING BASIS, and the second one only when a pre-order
  // cart could actually be priced the other way. The owner's rule is that a
  // pre-order paid CASH ON DELIVERY follows the direct-sale pricing rules, and
  // for a bundle the money that changes is its COMPONENTS' transport
  // commissions — which ride on the parent (§2.2). Resolving only at the
  // prepaid basis would charge an air-freight commission on an order paying
  // cash at the door, and `cod_reprices` would tell the customer the price was
  // the same either way.
  const bundlesByBasis: Record<PreorderPricing, Map<string, ResolvedBundle>> = {
    prepaid: await resolveBundlesFor('prepaid'),
    cod:
      compositionRows.length && isPreorderCart
        ? await resolveBundlesFor('cod')
        : new Map<string, ResolvedBundle>(),
  };
  const bundles = bundlesByBasis.prepaid;

  /**
   * THE MYSTERY PRE-PASS (§5.3, §7.4), beside the composition one and for the
   * same reason: `priceLines` is synchronous and runs up to three times, so
   * the candidate query, the seed and the DRAW all happen exactly once, here,
   * and every pass — and the quote — sees the same filament.
   *
   * The draw is a pure function of (the offer's server-held secret, the
   * server-written `cart_items.draw_salt`, the candidate list, the weights and
   * the duplicate policy). No value the client chooses is an input, the
   * checkout idempotency key least of all. `allocate` decides whether the
   * result is PERSISTED, never whether it is computed — which is how the
   * quote can price and reserve-check the same spools it will sell while
   * writing nothing (§7.4).
   */
  const mysteryCtxs = await resolveCartMystery(c.env.DB, compositionRows, bundlesByBasis.prepaid, Date.now());
  applyMysteryToBundles(mysteryCtxs, bundlesByBasis.cod);
  const mysteryLines = new Map<string, MysteryLineResolution>();
  for (const row of compositionRows) {
    const key = String(row.cart_item_id);
    const ctx = mysteryCtxs.get(key);
    if (!ctx) continue;
    mysteryLines.set(key, {
      ctx,
      cartItemId: key,
      draw: await drawMysteryLine(c.env.DB, ctx, {
        cartItemId: key,
        drawSalt: String(row.draw_salt ?? ''),
        qty: Number(row.qty) || 1,
        label: String(row.name_ar || row.name),
      }),
    });
  }
  const drawnIds = [...mysteryLines.values()].flatMap((m) => m.draw.spools.map((sp) => sp.candidate.product_id));

  // A bundle's printers are its COMPONENTS' — the parent row is never in a
  // printer catalog itself — so the member ids join the same one query. Without
  // them the checkout's printer delivery note would go silent the moment a
  // printer was sold inside a bundle.
  const memberIds = [...bundles.values()].flatMap((b) => b.components.map((k) => k.member_product_id));
  const [views, printerIds, poolMemberIds, members, giftVerdicts] = await Promise.all([
    loadRelationsViews(
      c.env.DB,
      rows.map((r) => ({ id: String(r.id), inventory_mode: r.inventory_mode }))
    ),
    // Which lines are printers (catalog flag) — for the home-delivery NOTE on
    // the quote and the order, the printers-only warranty gate, and the
    // printer's 12-month warranty base. One query for the whole cart; never
    // a fee.
    printerProductIds(c.env.DB, [...rows.map((r) => String(r.id)), ...memberIds, ...drawnIds]),
    /**
     * §8.2 ROW 18 AT THE CHECKOUT DOOR.
     *
     * The two stock refusals below quote an exact `available` — "Only 7 of
     * \"X\" left in stock" — and `priceLines` is synchronous, so the pool
     * membership set is resolved here, once, and passed down beside the tier
     * context (§14). Without it a buyer could bump a quantity until the
     * refusal named the count of a candidate's colour row, before and after a
     * mystery purchase, and read the pick off the difference — with the money
     * never leaving their wallet.
     */
    // A shop with no mystery pools installed has no pool members, which is what
    // an empty set says. The §14 leak this guards against needs a pool to leak
    // FROM, so the guard is vacuous — not weakened — when 0061 is absent.
    degradeIfSchemaMissing(
      'mystery pools (migration 0061)',
      () => activePoolProductIds(c.env.DB, [...rows.map((r) => String(r.id)), ...memberIds, ...drawnIds]),
      new Set<string>()
    ),
    /**
     * THE MEMBER PRODUCTS WITH THEIR RELATIONAL OVERLAY — the pre-order cells
     * and route quotas included. The composition read model loads them to
     * PRICE and DESCRIBE the components; the door needs them to answer a
     * different question the read model never asks, so it is asked here where
     * awaiting is still allowed (`priceLines` is synchronous and runs up to
     * three times).
     */
    loadCompositionMembers(c.env.DB, memberIds, { customer: true }),
    /**
     * THE GIFT LINES (0175), verified in ONE read and re-verified here at the
     * door whatever the cart said a minute ago: the gift is this buyer's,
     * redeemed, and frozen to exactly the row in the cart. No read at all
     * when the cart holds no gift. `priceLines` is synchronous, so the
     * verdicts are resolved here, once, for every pass.
     */
    verifyGiftCartLines(c.env.DB, user.id, rows),
  ]);

  /**
   * 0075 AT THE BUNDLE DOOR — ONE COUNTER PER COMPONENT, PICKED BY ORDER TYPE.
   *
   * `resolveComponentCounter` is `resolveForOrderType` + `capacityFrom`, the
   * same pair a bare product line goes through a few hundred lines below, so
   * the bundle door and the ordinary door cannot aim at different rows for the
   * same product. A direct component keeps its shelf; a pre-order component
   * spends its (model x pre-order) cell, or the chosen route's own quota, and
   * NEVER `products.stock`.
   *
   * Resolved ONCE, from `bundlesByBasis.prepaid`, and shared by both pricing
   * passes: the components, their selections and the line's transport are
   * identical under either basis, and re-resolving per basis would be an
   * invitation to let the payment method change the counter — which it must
   * never do. A member row that failed to load keeps no entry: the read model
   * has already marked that component COMPONENT_UNAVAILABLE and
   * `refuseComposition` refuses the line before any of this is read.
   *
   * These targets then flow into `refuseAggregateDemand` with every other
   * line's, so a bundle and a bare pre-order of the same model SUM against one
   * quota before either is judged, and into `planInventory`, which reserves
   * capacity rows through the same guards and the same UNIQUE idempotency key
   * as a shelf — so the release stays exactly-once with no new lifecycle.
   */
  const componentCounters = new Map<string, StockResolution>();
  for (const cartRow of compositionRows) {
    const cartItemId = String(cartRow.cart_item_id);
    const resolvedBundle = bundles.get(cartItemId);
    if (!resolvedBundle) continue;
    // The ROUTE is the buyer's own, off the bundle's cart row — the column
    // `resolveLineTransport` already proved every pre-order component offers.
    // The read model's per-component `shipping_type` is the FIRST method they
    // share, so reading the route off it would spend air's pool for a bundle
    // the customer put on land.
    const lineTransport = String(cartRow.transport_method ?? '');
    for (const k of includedComponents(resolvedBundle)) {
      const member = members.get(k.member_product_id);
      if (!member) continue;
      componentCounters.set(
        `${cartItemId}:${k.component_id}`,
        resolveComponentCounter(k, memberSnapshot(member), member.view, lineTransport)
      );
    }
  }

  interface PricedLines {
    lines: ComputedLine[];
    subtotal: number;
    merchandise: number;
    productIds: string[];
    shippingItems: ShippingItem[];
    /** One cart, one type, one payment method — so every line shares a basis;
     *  reading it back off the lines keeps this true by construction. */
    pricingBasis: 'direct' | 'preorder';
  }

  /**
   * Prices every cart line for ONE pre-order pricing basis. Pure over the rows
   * already loaded (the resolver, the stock check and the selection guards are
   * all synchronous), so the checkout can price the cart under the requested
   * basis AND under the alternative — to say honestly whether cash on
   * delivery changes the price at all, and to re-price a cash order the
   * wallet settled in full as the prepaid order it actually is.
   */
  const priceLines = (preorderPricing: PreorderPricing): PricedLines => {
    let subtotal = 0;
    let merchandise = 0;
    const productIds: string[] = [];
    const lines: ComputedLine[] = [];
    const shippingItems: ShippingItem[] = [];
    /** Physical `order_items` rows this order would write (§3.1). */
    let physical = 0;
    for (const row of rows) {
      const displayName = String(row.name_ar || row.name);

      // ---- A GIFT LINE (0175, docs/GIFTS_QUICK_BUY.md §1.2, D6) ----------
      // An ordinary product at 0 IQD — ONLY because the gift was re-verified
      // above (this buyer's, redeemed, frozen to this row); a row that fails
      // that is refused here, never priced. Everything else is the ordinary
      // line's own chain on the FROZEN selection: the real stock targets of
      // the stated type (reserved, deducted and released through the ledger
      // like any line), the route and its lead time kept, the stated type never
      // swapped, the weight and delivery facts counted. No benefit, no offer,
      // no points (S7, S8).
      if (giftEntitlementIdOf(row)) {
        const verdict = giftVerdicts.get(String(row.cart_item_id));
        if (!verdict || !verdict.ok || !verdict.selection) {
          const code = giftVerdictRefusal(verdict);
          throw new HttpError(
            409,
            code === 'GIFT_ALREADY_ORDERED'
              ? `"${displayName}": this gift has already been ordered and cannot be ordered again.`
              : `"${displayName}": the gift cannot be ordered right now. Refresh your gifts page and try again.`,
            code
          );
        }
        const sel = verdict.selection;
        const view = views.get(String(row.id));
        const isPrinter = printerIds.has(String(row.id));
        const coarse = poolMemberIds.has(String(row.id));
        const facts = giftLineFacts({ row, sel, ctx: pricingCtx, view, preorderPricing, isPrinter, coarseStock: coarse });
        if (facts.refusal) throw giftRefusalError(facts.refusal);
        const stockRes = resolveForOrderType(
          sel.saleType,
          snapshotFrom(view ?? EMPTY_RELATIONS, {
            stock: facts.doc.stock,
            reserved: Number(row.stock_reserved ?? 0),
            low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
          }),
          { option_value_ids: sel.optionValueIds, color_id: sel.colorId || null },
          view ? capacityFrom(view, sel.optionValueIds) : null,
          sel.transportMethod
        );
        if (stockRes.error === 'VARIANT_NOT_MODELLED') {
          throw badRequest(`"${displayName}": that combination is not available for sale`, 'VARIANT_NOT_MODELLED');
        }
        if (stockRes.available !== null && stockRes.available < sel.qty) {
          const details = { product_id: String(row.id), requested: sel.qty, coarse, ...(coarse ? {} : { available: stockRes.available }) };
          if (sel.saleType === 'pre_order') {
            throw badRequest(`The pre-order quota for "${displayName}" is full`, 'PREORDER_CAPACITY_EXHAUSTED', details);
          }
          throw badRequest(`"${displayName}" is out of stock`, 'OUT_OF_STOCK', details);
        }
        // The clean start (DECISIONS row 222): a gift on a product still «يحتاج تسعيرًا» (no V2 document) keeps
        // no figure of the old ladder — its value is the one frozen at the grant, its cost unknown (`unpriced`,
        // no estimate: the product has no V2 result). A V2 product's gift is valued at its V2 regular price.
        const v2Gift = facts.doc.sku_strict === true;
        // Its value is what a customer pays for it today: the sale price under a live offer (row 303).
        const giftUnit = giftUnitValueOf(v2Gift, giftShelfUnitIqd(facts.resolved, giftOffers.get(offerKey(subjectOf(String(row.id)))) ?? null, facts.doc), verdict.frozenValueIqd, sel.qty);
        const giftResolved = v2Gift ? facts.zeroed : unpricedGiftResolved(facts.zeroed, giftUnit);
        const block = giftPricingBlock(verdict, giftUnit, sel.qty);
        // The cost leaves the customer's snapshot and lands on the row (0095):
        // a gift is a promotional cost, recorded like every other sale.
        const { cost_iqd: giftCost, ...giftSnapshot } = giftResolved;
        const giftLineCost = costSnapshot(giftCost);
        lines.push({
          cart_item_id: String(row.cart_item_id),
          id: newId('oi'),
          product_id: String(row.id),
          option_value_ids: sel.optionValueIds,
          stock_targets: stockRes.targets,
          name: String(row.name),
          name_ar: String(row.name_ar ?? ''),
          image: productImageForSelection(facts.doc, { optionValueIds: sel.optionValueIds, colorId: sel.colorId || null }, view),
          variant: facts.variantLabel,
          option_id: sel.optionValueIds[0] ?? '',
          color_id: sel.colorId,
          // '' like every ordinary line: the cart's `gift:` discriminator is
          // cart identity, and `order_items.shipping_method_id` is read
          // downstream as a delivery hint.
          shipping_method_id: '',
          qty: sel.qty,
          unit: 0,
          line: 0,
          applied_iqd: 0,
          tracked: stockRes.tracked,
          pricing_snapshot: JSON.stringify({ ...giftSnapshot, gift: block }),
          warranty_snapshot: null,
          transport_snapshot: giftTransportSnapshot(giftResolved),
          breakdown: publicBreakdown(giftResolved),
          is_printer: isPrinter,
          pricing_basis: giftResolved.pricing_basis,
          cost_iqd: giftLineCost.cost_iqd,
          cost_basis: giftLineCost.cost_basis,
          physical_dimensions: resolveSelectionPhysicalDimensions(facts.doc, view ?? EMPTY_RELATIONS, {
            optionValueIds: sel.optionValueIds,
            colorId: sel.colorId || null,
          }),
          gift: { ...block, order_seq: verdict.nextOrderSeq },
          // A gift is never an estimate line (it is priced at 0), but its row still needs the token (T6).
          ...(isEstimateRow(row) ? { estimate_label: true as const } : {}),
        });
        productIds.push(String(row.id));
        shippingItems.push({ product_id: String(row.id), qty: sel.qty, is_printer: isPrinter, ...shippingFactsFrom(row.ops_policy, row) });
        continue;
      }

      // ---- A COMPOSITION LINE (§5.3, §6.1) --------------------------------
      // One PARENT line carrying the money and no stock targets, plus one
      // COMPONENT line per included component carrying the real product, the
      // real stock targets and a price of zero. Nothing is drawn, read or
      // awaited here: the pre-pass above already resolved this line, so all
      // three pricing passes see the same components and the same figures.
      if (String(row.composition ?? '') !== '') {
        const resolvedForBasis =
          preorderPricing === 'cod' && bundlesByBasis.cod.size ? bundlesByBasis.cod : bundlesByBasis.prepaid;
        const priced = priceCompositionLine(
          row,
          resolvedForBasis.get(String(row.cart_item_id)),
          printerIds,
          displayName,
          componentCounters,
          mysteryLines.get(String(row.cart_item_id))
        );
        lines.push(...priced.lines);
        subtotal += priced.subtotal;
        merchandise += priced.merchandise;
        productIds.push(String(row.id));
        shippingItems.push(...priced.shippingItems);
        physical += priced.physicalLines;
        continue;
      }

      if (!listingNow.isSellableRow(row, heldLines)) throw productsUnavailable([String(row.id)]);
      const view = views.get(String(row.id));
      // PHASE 4: a «random» colour that can no longer serve this line is picked again for the order, by the rule
      // the cart used (cheapest, most free stock, colour order, id) — the order and its reservation take the new
      // colour. A colour the customer CHOSE is never swapped: a short one is refused below like any line.
      if (row.kit_color_mode === 'random') {
        const repickOffer = lineOffers.get(offerKey(subjectOf(String(row.id)))) ?? null;
        const repickInput = { view: repickOffer, eligible: offerEligible(tierStatus, repickOffer, offerNow).ok, nowMs: offerNow };
        row.color_id = randomColourRow(row, view, pricingCtx, (r) =>
          resolveCartLine(r, selectionFromCartRow(r), tierStatus.tier, pricingTierActive, pricingCtx, view, preorderPricing, printerIds.has(String(row.id)), repickInput)
        ).color_id;
      }
      const sel = selectionFromCartRow(row);
      const isPrinter = printerIds.has(String(row.id));
      // THE DOOR RE-CHECKS THE OFFER, independently of the list and of the
      // cart (§15.1 rule 6). A window that expired, was switched off or gates
      // a tier this buyer does not hold refuses HERE with its own named code
      // — never silently falls back to the ladder price the customer was not
      // shown, and never sells a members-only price to a non-member.
      const offerView = lineOffers.get(offerKey(subjectOf(String(row.id)))) ?? null;
      const offerCheck = offerEligible(tierStatus, offerView, offerNow);
      // AN ORDINARY PRODUCT OUTLIVES ITS PROMOTIONS. A window that has ended,
      // has not started or was switched off contributes no price and no
      // refusal here: the product is still an ordinary catalogue product and
      // an expired promo must not make it permanently unbuyable. What a LIVE
      // window can still do is gate who may take its price, and that refusal
      // is the one this door raises. (A COMPOSITION row is different — there
      // the window IS the offer, and `refuseComposition` refuses it.)
      if (offerView?.window && !offerCheck.ok && offerCheck.reason === 'MEMBERSHIP_REQUIRED') {
        throw new HttpError(403, `"${displayName}" is available to members only`, 'MEMBERSHIP_REQUIRED', {
          required_tiers: offerCheck.required_tiers,
        });
      }
      const { doc, resolved: resolvedPriced, variantLabel, selectionErrors, offerId, colorTag, optionsLabel } = resolveCartLine(
        row,
        sel,
        tierStatus.tier,
        pricingTierActive,
        pricingCtx,
        view,
        preorderPricing,
        isPrinter,
        { view: offerView, eligible: offerCheck.ok, nowMs: offerNow }
      );
      // THE OWNER'S PRINTER DISCOUNT, INSIDE THE UNIT PRICE (phase 4) — the checkout's one call point, right after
      // the line is priced and before its stock, benefits, coupon facts and totals: unit × qty is what is charged.
      const { resolved: resolvedLive, applied: printerDiscount } = applyPrinterDiscount(resolvedPriced, printerLineDiscount(pricingCtx.printerServices ?? null, row));
      const attached = attachedLineOf(row);
      // Quick Buy's price lock (§20, D12); the cart path passes no ceilings.
      const resolved = lockUnitPrice(resolvedLive, options.source?.unitCeilings?.get(String(row.cart_item_id)));
      // A window with LIMITS but no price still needs its redemption row, or
      // `max_per_user` on an ordinary product would never count anything.
      if (offerView?.window && (offerId || offerView.limits)) offerSubjects.add(String(row.id));
      if (offerPriceRefusal(resolved.errors)) {
        throw badRequest(`"${displayName}" is not available right now`, 'OFFER_INACTIVE');
      }
      // Pricing V2 strict (spec C-13): a SKU × channel not priced yet is not for sale.
      if (resolved.errors.includes(SKU_STRICT_ERROR)) throw badRequest(`"${displayName}" is not available right now`, SKU_STRICT_ERROR);
      // The clean start's order-line guard (spec addendum A.4.2), belt and braces behind the listing
      // predicate: an ordinary line is sold only from a V2 document's own SKU row — never from a legacy
      // ladder number, even if some surface forgot the predicate.
      if (doc.sku_strict !== true || resolvedLive.price_source !== 'sku') throw productsUnavailable([String(row.id)]);
      // PRINTER SERVICES (DECISIONS row 339): its own code, so the cart can open the chooser for this line.
      const servicesRefusal = resolved.errors.find((e) => SERVICES_CODES.has(e));
      if (servicesRefusal) {
        throw badRequest(`"${displayName}": choose and confirm how you want this printer`, servicesRefusal, { cart_item_id: String(row.cart_item_id ?? '') });
      }
      if (resolved.errors.length > 0) {
        throw badRequest(`"${displayName}": ${resolved.errors.join(', ')}`, 'VALIDATION');
      }
      if (selectionErrors.length > 0) {
        throw badRequest(`"${displayName}": ${selectionErrors.join(', ')}`, 'VALIDATION');
      }
      const qty = Number(row.qty);

      // §7: the ONE authoritative stock level for this exact selection. The
      // base row is not consulted when the product tracks stock elsewhere, so
      // an exhausted colour stops the order even with base stock in hand.
      const snapshot = snapshotFrom(view ?? EMPTY_RELATIONS, {
        stock: doc.stock,
        reserved: Number(row.stock_reserved ?? 0),
        low_stock_threshold: (row.low_stock_threshold as number | null) ?? null,
      });
      /**
       * WHICH COUNTER THIS LINE CONSUMES — DECIDED BY THE ORDER TYPE ALONE
       * (0075, DECISION 4).
       *
       * The stored `fulfillment_type` is the customer's own answer; the
       * transport is only the fallback for a line written before that column
       * existed. `preorderPricing` — which is CASH ON DELIVERY versus PREPAID —
       * is deliberately not consulted here and is not in scope of this
       * expression: a payment method is how the money arrives, not what the
       * order is, and a COD pre-order must consume the pre-order capacity and
       * leave the shelf alone exactly as a prepaid one does. `priceLines` runs
       * twice, once per basis, and both passes resolve the same targets.
       */
      // `lineOrderType` IS this whole chain, and it is the same function
      // `GET /api/cart` types the line with — one rule, one place, so the read
      // model and this door cannot answer about different counters for one row.
      //
      // ITS THIRD STEP — the DEFAULT for a row that states neither a type nor a
      // transport — is the description this door has already computed, which is
      // the one the cart shows. A bare `|| 'direct_sale'` here was the second
      // half of the defect: on a dual-mode model with an empty shelf and an
      // open import quota the cart described a live pre-order counter and this
      // door refused about the shelf. `|| 'direct_sale'` survives only for a
      // row nothing can type (`mode: "unavailable"`), where it is byte for byte
      // what it did before and the line is refused on its counter below anyway.
      const capacity = view ? capacityFrom(view, sel.optionValueIds ?? []) : null;
      // The DESCRIPTION of this exact row, asked with the line's own declared
      // preference — the same inputs `GET /api/cart` asks with.
      const described = saleAvailability(doc, {
        optionValueIds: sel.optionValueIds ?? [],
        colorId: sel.colorId || null,
        qty,
        // §8.2 row 18: the checkout is a customer payload too.
        coarseStock: poolMemberIds.has(String(row.id)),
        transportDefaults: pricingCtx.transportDefaults,
        inventory: snapshot,
        links: view?.links,
        preferredType: sel.fulfillmentType || (sel.transportMethod ? 'pre_order' : null),
        capacity,
        transportMethod: sel.transportMethod,
      });
      const orderType: OrderType = lineOrderType(described, sel.fulfillmentType, sel.transportMethod) || 'direct_sale';
      // The checkout must not trust a cart row written before the cart refused
      // incomplete selections (or one a product acquired options after): a
      // legacy JSON-column line with no option is refused here with the same
      // rule the cart applies, instead of being priced at the base and stored
      // with an empty option_id.
      refuseIncompleteSelection(described, displayName);
      /**
       * «سعر تقديري» (migration 0218; §6.1, §6.3). The label is on the product
       * row this line was priced from (`p.*`) and the owner's firm SKUs on the
       * overlay view it was priced with, so the line's own SKU decides —
       * `skuEstimated` on the canonical key of the line's selection, which
       * covers a line priced under an offer window too. An estimated SKU is
       * sold ONLY as a pre-order on a route (the cart refuses the same first):
       * its record needs the route's channel, and a direct-sale line would
       * carry a price nobody has confirmed against a shelf.
       */
      const estimateKey = selectionKey(sel.optionValueIds ?? [], sel.colorId || null);
      const estimated = skuEstimated(doc, estimateKey);
      let estimateChannel: EstimateChannel | null = null;
      if (estimated) {
        const routeMethod = (resolved.transport as { method?: unknown } | null | undefined)?.method ?? sel.transportMethod;
        estimateChannel = orderType === 'pre_order' ? estimateChannelOf(routeMethod) : null;
        if (!estimateChannel) {
          throw new HttpError(409, estimateServerMessage('PRICE_ESTIMATE_PREORDER_ONLY'), 'PRICE_ESTIMATE_PREORDER_ONLY', {
            product_id: String(row.id),
          });
        }
      }
      // An extended warranty is a PRINTER's option (owner mandate). The cart
      // already refuses it elsewhere; the checkout re-checks the stored row so
      // a line written before the rule, or a product that left the printer
      // catalog since, cannot buy one at the door. The order is the last
      // moment a plan can be attached — nothing after this writes
      // warranty_snapshot.
      refuseNonPrinterWarranty(isPrinter, sel.warrantyPlanId, displayName);
      // THE ONE COUNTER, and the ONE authority. A direct sale reads the shelf
      // `resolveStock` already returns; a pre-order reads its capacity and
      // never the shelf — so a model that is sold out for direct sale is still
      // pre-orderable, and a pre-order can never eat the units a direct buyer
      // is about to take.
      const stockRes = creditReserved(
        resolveForOrderType(
          orderType,
          snapshot,
          { option_value_ids: sel.optionValueIds ?? [], color_id: sel.colorId || null },
          capacity,
          sel.transportMethod
        ),
        String(row.id),
        options.source?.reservedCredit
      );
      if (stockRes.error === 'VARIANT_NOT_MODELLED') {
        throw badRequest(`"${displayName}": that combination is not available for sale`, 'VARIANT_NOT_MODELLED');
      }
      if (stockRes.available !== null && stockRes.available < qty) {
        // A PRE-ORDER IS NOT "OUT OF STOCK". There is no shelf; the import
        // quota is full, which is a different fact and a different wait, and
        // the existing code would have named the wrong one.
        /**
         * THE REMAINDER TRAVELS AS DATA, NOT ONLY AS ENGLISH PROSE.
         *
         * «المستخدم الثاني يريد التاكيد … يجب التاكد بان المخزون يتحدث ويعطيه
         *  اشعارا بان المتبقي فقط 2.»
         *
         * The sentence here has always carried the number — in English, with
         * the product name interpolated into it. An Arabic customer read
         * `Only 2 of "بي إل إيه" left in stock`, because the client can only
         * translate a CODE and this refusal's only machine-readable part was
         * the code. `details` is the existing channel for exactly this
         * (worker/lib/http.ts), so the count goes there and the client builds
         * «لم يبقَ سوى 2» in the customer's own language.
         *
         * `coarse` IS THE MYSTERY-POOL RULE, carried into the data.
         * docs/BUNDLES_MYSTERY.md §8.2 row 18: a pool member's refusal must
         * name no count, because "only 2 left" is a before/after oracle on the
         * draw. So the count is OMITTED rather than sent-and-hidden — a client
         * cannot leak a number it was never given.
         */
        const coarse = poolMemberIds.has(String(row.id));
        const stockDetails: Record<string, unknown> = {
          // The PRODUCT, not the cart line: `CartSelection` carries no line id,
          // and the product is what the customer recognises anyway — it is
          // already named in the sentence.
          product_id: String(row.id),
          requested: qty,
          coarse,
          ...(coarse ? {} : { available: stockRes.available }),
          // Phase 4: a kit / add-on line names its colour and its printer — a chosen colour is never swapped.
          ...(attached
            ? { cart_item_id: String(row.cart_item_id), color_id: String(row.color_id ?? ''), printer_cart_item_id: attached.parentId, [attached.kind === 'addon' ? 'addon_id' : 'kit_id']: attached.id }
            : {}),
        };
        if (orderType === 'pre_order') {
          // A PRE-ORDER IS NOT "OUT OF STOCK": there is no shelf, the import
          // quota is full, and that is a different fact and a different wait.
          throw badRequest(
            coarse
              ? `The pre-order quota for "${displayName}" cannot cover this order`
              : stockRes.available === 0
                ? `The pre-order quota for "${displayName}" is full`
                : `Only ${stockRes.available} pre-order place(s) left for "${displayName}"`,
            'PREORDER_CAPACITY_EXHAUSTED',
            stockDetails
          );
        }
        if (coarse) {
          throw badRequest(`"${displayName}" does not have enough stock for this order`, 'OUT_OF_STOCK', stockDetails);
        }
        throw badRequest(
          `Only ${stockRes.available} of "${displayName}" left in stock`,
          'OUT_OF_STOCK',
          stockDetails
        );
      }
      const unit = resolved.unit_subtotal_iqd;
      const line = unit * qty;
      subtotal += line;
      // Phase 6 (rule C): the goods base — the applied price on every line; on an anchored printer line bought
      // below the Smart package, what the line charges (so no discount can exceed it).
      const goodsUnit = goodsBaseUnitIqd(resolved);
      merchandise += goodsUnit * qty;
      productIds.push(String(row.id));
      const facts = shippingFactsFrom(row.ops_policy, row);
      /**
       * THE PRINTER'S DELIVERY FOLLOWS THE CHECKOUT METHOD (owner ruling
       * 2026-11-17). Its Economy / Personal choice is a STANDARD delivery
       * component. Store pickup has no last mile: the choice is dropped, no fee
       * is charged for it and the frozen snapshot says «pickup» — so what the
       * order records and what it charged always agree. Any other method would
       * price the printer by a tariff the customer never chose: refused, so they
       * use the standard delivery step.
       */
      // Phase 7 (DECISIONS row 363): with «delivery is decided at checkout» the line carries no delivery of its
      // own — THIS method supplies it: home delivery = Economy at the class's fee, written where the customer's
      // own Economy choice would be (the shipping quote charges it, the snapshot records it); the store's pickup
      // method then drops it and records «pickup» as it always did. Untouched under the product-page choice.
      const atCheckout = !!resolved.services && !!pricingCtx.printerServices && deliveryChooseAtOf(pricingCtx.printerServices) === 'checkout';
      const lineServices = resolved.services ? servicesAtCheckout(pricingCtx.printerServices ?? null, resolved.services) : null;
      const servicesFrozen = lineServices ? servicesForMethod(lineServices, delivery.id) : null;
      if (resolved.services && !servicesFrozen) {
        throw badRequest(
          `"${displayName}": ${SERVICES_DELIVERY_METHOD_MESSAGE}`,
          'SERVICES_DELIVERY_METHOD',
          { cart_item_id: String(row.cart_item_id ?? ''), delivery_method_id: delivery.id, message: SERVICES_DELIVERY_METHOD_TEXT }
        );
      }
      shippingItems.push({
        product_id: String(row.id), qty, is_printer: isPrinter, ...facts,
        // An enrolled printer is delivered by its own class and the customer's choice (DECISIONS row 339).
        // Charged only by the standard quote (store pickup quotes nothing); kept on
        // the item so the other methods' preview fees price it the same way.
        ...(resolved.services && lineServices
          ? {
              printer_service: {
                // Phase 6: a warehouse pickup is no courier choice — the standard quote reads it as «not chosen».
                // Phase 7: decided at checkout, it is Economy for every home-delivery figure (this method's and the
                // other methods' preview fees alike).
                delivery: courierDeliveryOf(lineServices),
                delivery_class: resolved.services.classes.delivery_class,
                economy_iqd: resolved.services.delivery_options.economy_iqd,
                personal_iqd: resolved.services.delivery_options.personal_iqd,
                // PRO services discount (subscriptions session, 2026-11-19): Personal's list price, for the before/after.
                ...(resolved.services.pro_discount ? { personal_before_discount_iqd: resolved.services.pro_discount.personal_before_iqd } : {}),
              },
            }
          : {}),
      });
      // Persisted resolver snapshot: cost fields must NEVER be stored on the
      // order (it is served back to the buyer). It carries `direct.waived`,
      // `transport.waived_by` and `pricing_basis`, so an invoice, a refund or
      // an admin can later explain WHY this line's fee is what it is — a
      // cash-on-delivery pre-order priced as a direct sale must stay legible
      // after the cart that produced it is gone.
      const { cost_iqd, ...pricingSnapshot } = resolved;
      /**
       * …AND THE STRIPPED COST GOES ONTO THE ROW, NOT INTO THE BIN (0095).
       *
       * `void cost_iqd` used to stand here, and it was the whole defect: the
       * order snapshot correctly refused to publish the cost to the buyer, and
       * `order_items` had no cost column, so THE COST AT THE MOMENT OF SALE WAS
       * RECORDED NOWHERE. Every profit figure was therefore computed against
       * the product's CURRENT cost, and one edit to a supplier price silently
       * rewrote the profit of every order ever placed for that product. A
       * history that moves behind the owner cannot be reconciled with anything.
       *
       * `costSnapshot` takes THIS resolver's answer — the one that priced the
       * line, having already walked the option, colour, fulfilment and
       * transport rungs — and never re-derives it from the product row. Two
       * derivations of one sale can disagree, and then neither is evidence.
       *
       * A NULL here is stored as `unpriced`, a RECORDED FACT meaning "there was
       * no cost configured when this sold". That is deliberately not the same
       * as the `unrecorded` default every pre-0095 row carries: only the latter
       * may be estimated against today's catalogue, and only with the word
       * «تقدير» beside it on screen.
       */
      const lineCost = costSnapshot(cost_iqd);
      /**
       * WHICH OFFER PRODUCED THIS PRICE, frozen (§12). Without the id and its
       * figures on the row, "why was this line 40,000 when the product is
       * 50,000" is unanswerable the moment the window is edited or deleted —
       * and an offer window is a mutable row an admin will edit.
       */
      const offerSnapshot =
        offerId && offerView?.window
          ? {
              offer_id: offerId,
              subject_type: 'product',
              subject_id: String(row.id),
              required_tiers: offerView.window.required_tiers,
              starts_at: offerView.window.starts_at,
              ends_at: offerView.window.ends_at,
              offer_price_mode: offerView.window.offer_price_mode,
              offer_discount_percent: offerView.window.discount_percent,
              offer_applied_iqd: resolved.applied_iqd,
              price_source: 'offer',
              // A DOLLAR SALE PRICE (docs/ux/PRODUCT-DISCOUNT.md §8.1, §12): the typed price and the
              // model row it came from, frozen — the window is a mutable row. Admin-side only:
              // `customerOrderPricing` serves the buyer `offer_before_iqd` and the percent, never this.
              ...(offerView.window.offer_price_mode === 'fixed_usd' ? offerUsdSnapshot(offerView.window, resolved) : {}),
            }
          : null;
      lines.push({
        cart_item_id: String(row.cart_item_id),
        id: newId('oi'),
        product_id: String(row.id),
        option_value_ids: sel.optionValueIds ?? [],
        stock_targets: stockRes.targets,
        name: String(row.name),
        name_ar: String(row.name_ar ?? ''),
        image: productImageForSelection(doc, {
          optionValueIds: sel.optionValueIds ?? [],
          colorId: sel.colorId || null,
        }, view),
        variant: variantLabel,
        // docs/ux/COLOUR-QUANTITIES.md §4.6 — display only, never written to the order row.
        color_tag: colorTag,
        options_label: optionsLabel,
        option_id: String(row.option_id ?? ''),
        color_id: String(row.color_id ?? ''),
        shipping_method_id: String(row.shipping_method_id ?? ''),
        qty,
        unit,
        line,
        applied_iqd: goodsUnit,
        ...(goodsUnit < resolved.applied_iqd ? { goods_shift_iqd: resolved.applied_iqd - goodsUnit } : {}),
        tracked: stockRes.tracked,
        pricing_snapshot: JSON.stringify({
          ...pricingSnapshot,
          ...(offerSnapshot ? { offer: offerSnapshot } : {}),
          // Phase 4: the owner's printer discount this unit price already holds — report-only, never subtracted again.
          ...(printerDiscount ? { printer_discount: printerDiscount } : {}),
        }),
        warranty_snapshot: resolved.warranty ? JSON.stringify(resolved.warranty) : null,
        services_snapshot: servicesFrozen ? JSON.stringify(servicesFrozen) : null,
        ...(resolved.services?.selection.delivery === 'pickup' ? { printer_pickup: true as const } : {}),
        ...(atCheckout ? { printer_delivery_at_checkout: true as const } : {}),
        transport_snapshot: resolved.transport ? JSON.stringify(resolved.transport) : null,
        breakdown: publicBreakdown(resolved),
        is_printer: isPrinter,
        pricing_basis: resolved.pricing_basis,
        // ADMIN-ONLY. Stored on the row, stripped from the snapshot above, and
        // selected by no customer-facing serializer (migration 0095).
        cost_iqd: lineCost.cost_iqd,
        cost_basis: lineCost.cost_basis,
        benefit: {
          category_id: (row.category_id as string | null) ?? null,
          sub_category_id: (row.sub_category_id as string | null) ?? null,
          // A printer-discounted line is read like an offer-priced one (D10): a rule sees the price before.
          regular_unit_iqd: benefitRegularUnit(resolved, printerDiscount),
          applied_rule_id: tierStatus.tier === 'pro' ? resolved.member_rule.pro : resolved.member_rule.prime,
          offer_before_unit_iqd: typeof resolved.offer_before_iqd === 'number' ? resolved.offer_before_iqd : null,
          ...(printerDiscount?.fixed_price ? { fixed_price: true } : {}),
        },
        physical_dimensions: resolveSelectionPhysicalDimensions(
          doc,
          view ?? EMPTY_RELATIONS,
          { optionValueIds: sel.optionValueIds ?? [], colorId: sel.colorId || null }
        ),
        // 0218: the estimate record's SKU and channel (only on an estimated line), and the label's token.
        ...(estimated && estimateChannel ? { price_estimate: { combo_key: estimateKey, channel: estimateChannel } } : {}),
        ...(isEstimateRow(row) ? { estimate_label: true as const } : {}),
        // 0235: a filament-kit line names its printer's CART line; the order links it to the printer's order line.
        ...(attached?.kind === 'kit' ? { kit: { parent_cart_item_id: attached.parentId, kit_id: attached.id, unit_qty: attached.unitQty } } : {}),
        // 0242: an add-on line, who picked an attached line's colour, and the discount inside its unit price.
        ...(attached?.kind === 'addon' ? { addon: { parent_cart_item_id: attached.parentId, addon_id: attached.id, unit_qty: attached.unitQty } } : {}),
        ...(attached && attached.colorMode !== 'fixed' ? { kit_color_mode: attached.colorMode } : {}),
        ...(printerDiscount ? { printer_discount: printerDiscount } : {}),
        order_type: orderType,
      });
    }
    // THE PHYSICAL-LINE CEILING (§3.1) — a door refusal naming the limit, not a
    // clamp. `max_qty_per_order` reaches 99, so one order could otherwise ask
    // one D1 batch for thousands of `order_items` and inventory statements and
    // meet an opaque bound-parameter error instead of a sentence.
    refusePhysicalLines(physical + lines.filter((l) => !l.bundle_parent_item_id).length);

    // AGGREGATED DEMAND PER STOCK ROW, ACROSS EVERY LINE (§3.2). Two lines that
    // resolve to one row stay two independent guarded moves — the per-item
    // trail returns depend on — but their demand is SUMMED before it is judged.
    // Without this a bundle and a bare product of the same colour pass every
    // per-line check, `planInventory` rejects nothing, and the sequential
    // guards fail at commit: a permanent, deterministic "a stock level changed"
    // on a cart nobody is racing.
    refuseAggregateDemand(lines, poolMemberIds);

    return {
      lines,
      subtotal,
      merchandise,
      productIds,
      shippingItems,
      pricingBasis: lines.some((l) => l.pricing_basis === 'preorder') ? 'preorder' : 'direct',
    };
  };

  // The cart under the requested basis, and — for a pre-order cart — under
  // the other one, so the screens can say whether cash on delivery changes a
  // single dinar here (it does not when no line carries a direct premium, or
  // when this customer is exempt from it).
  let priced = priceLines(requestedPricing);
  /**
   * «سعر تقديري» (migration 0218; §6.1). Which lines are estimates is a fact
   * of the product rows and the selections, never of the pricing basis, so the
   * requested pass answers for every pass.
   *
   *   - NEVER FINANCED: wallet or cash on delivery only. A posted `bnpl` /
   *     `gini` is refused here — a financed order could never be settled
   *     (0140 refuses PRICE_ADJUST_FINANCED) — with the list this cart may use.
   *   - THE OWNER'S BRAKE: `price_estimate_control.ordering_enabled`, read only
   *     for a cart with an estimated line (fail closed: 503 when unreadable).
   *     The quote reports a pause as a blocker; the order door refuses it.
   */
  const estimatedLines = priced.lines.filter((l) => l.price_estimate);
  const hasEstimate = estimatedLines.length > 0;
  const estimateMethodOptions = { ...methodOptions, hasEstimate };
  if (hasEstimate && isFinancedPaymentMethod(input.paymentMethodId)) {
    throw badRequest(estimateServerMessage('PRICE_ESTIMATE_PAYMENT_NOT_ALLOWED'), PRICE_ESTIMATE_PAYMENT_NOT_ALLOWED, {
      payment_method_id: input.paymentMethodId,
      allowed_payment_methods: allowedPaymentMethods(shippingType, estimateMethodOptions),
      shipping_type: shippingType,
    });
  }
  const estimateOrdering = hasEstimate ? await estimateOrderingEnabled(c.env.DB) : true;
  const prepaidPriced = isPreorderCart ? (requestedPricing === 'prepaid' ? priced : priceLines('prepaid')) : priced;
  const codPriced = isPreorderCart ? (requestedPricing === 'cod' ? priced : priceLines('cod')) : priced;
  /**
   * THE SECTIONS THE DELIVERY POLICY MATCHES A LINE ON: its own sections, then
   * every catalog its product is placed in, each with every section above it.
   */
  const placements = await productCatalogPlacements(c.env.DB, priced.shippingItems.map((it) => it.product_id));
  const deliveryPath = (it: ShippingItem) =>
    expandCategoryPath(benefitAncestry, [...(it.category_path ?? []), ...(placements.get(it.product_id) ?? [])]);
  const codReprices =
    isPreorderCart && prepaidPriced.lines.some((l, i) => l.unit !== codPriced.lines[i].unit);
  /**
   * «كما أنه يجب توضيح هذا الفرق قبل أن يختار» — BY HOW MUCH, not just whether.
   *
   * `codReprices` is a boolean, so the screen could only ever say "cash is
   * priced as a direct sale" in the abstract, and only AFTER cash had already
   * been picked and re-quoted. The buyer has to be able to read the price of
   * each door before opening one, so the difference is published as a number
   * and both screens put it on the cash option itself.
   *
   * It is the LINES' difference alone, which is the whole of what the pricing
   * basis decides. The cash tax and the delivery fee are their own rows,
   * already itemised under the total, and folding them in here would make one
   * number mean three things.
   *
   * Always >= 0: the door is never cheaper than the wallet (pricing.ts pairs
   * the commission waiver with the direct ladder actually having supplied the
   * price). `Math.max` is a floor against a misconfiguration, not a hope —
   * a negative shown as a discount on cash would be the wrong way round.
   */
  const codSurchargeIqd = isPreorderCart
    ? Math.max(
        0,
        codPriced.lines.reduce((sum, l, i) => sum + (l.unit - prepaidPriced.lines[i].unit) * l.qty, 0)
      )
    : 0;

  /**
   * THE REFERRAL DELIVERY WAIVER IS WITHDRAWN. Owner's decision, on this
   * report: «ألغِ المكافأة تماماً».
   *
   * It used to call `referralFreeDeliveryApplies` — a referred friend buying
   * a printer had the WHOLE delivery fee waived, whichever method they chose,
   * and it asked for no subscription at all. That is how «لبعض المستخدمين»
   * saw «التوصيل مجاناً» on a 1,255,000 د.ع order against a 50,000 د.ع
   * personal tariff, and it is the answer to «المستخدم لم يكن مشتركا
   * بالاشتراك البرو وقد حصل على خصم»: nothing about it was ever a membership.
   *
   * A PRO subscriber's free delivery — standard AND personal, the owner's own
   * rule — is untouched by this: it comes from the benefit rules below, not
   * from here.
   *
   * The engine keeps its `independentFreeDelivery` input, because an
   * owner-approved promotion is a real thing a future rule may express. What
   * is gone is the one promotion that granted it without anybody deciding to.
   * The REFERRER's own reward (`referral_rewards`, campaign 'printer') is a
   * different payment to a different person and is not touched.
   */
  /**
   * «مهرجان الشتاء» IS SUCH A PROMOTION (owner, 2026-12-05; DECISIONS row 386 —
   * freeHomeDelivery): while it runs, «تكلفة التوصيل إلى البيت» is 0 for every
   * customer. The engine waives the method's tariff (and Economy printer
   * delivery) under `waiver_source: 'promotion'`; a printer's Personal delivery
   * stays a premium the customer chose, and the pre-order transport commission
   * is the goods' journey, priced on the line — neither is touched. An account
   * whose restriction case gates `freeDelivery` is not waived (`eventGrantAllowed`).
   */
  const independentFreeDelivery = eventPerk(winterEvent, 'freeHomeDelivery') && eventGrantAllowed(tierStatus, 'freeHomeDelivery');

  // Store pickup: no last-mile delivery happens, so no delivery fees at all.
  const isPickup = delivery.id === 'pickup';
  /**
   * «توصيل VIP» (DECISIONS row 386) includes the protected outer packaging, so while the shop offers it the
   * separate «توصيل محمي» add-on is withdrawn everywhere: not offered by the quote and never charged.
   */
  const vipOffered = (settings.checkoutDeliveryMethods as DeliveryMethod[]).some((m) => m.id === 'vip');
  /**
   * THE DELIVERY POLICY'S DOOR (every home-delivery method, not only
   * standard): a governorate where delivery is stopped, or a product in a
   * «لا يُوصَّل» group, cannot be delivered by any courier, so it refuses the
   * method — the same pure answer the standard quote below prices with.
   * Only a method that is not a home delivery (store pickup) stays open.
   */
  if (!isPickup && deliversToHome(delivery)) {
    const answer = deliveryCharge({
      parts: priced.shippingItems.map((it) => ({ ...it, category_path: deliveryPath(it) })),
      policy: deliveryPolicy,
      governorate: deliveryGovernorate,
    });
    if (answer.governorate_rule === 'stopped') {
      throw badRequest(
        `${GOVERNORATE_STOPPED_MESSAGE.ar} / ${GOVERNORATE_STOPPED_MESSAGE.en} / ${GOVERNORATE_STOPPED_MESSAGE.ckb}`,
        'DELIVERY_GOVERNORATE_STOPPED',
        { governorate: deliveryGovernorate, message: GOVERNORATE_STOPPED_MESSAGE }
      );
    }
    if (answer.stopped_product_ids.length) {
      throw badRequest(
        'The selected delivery method is unavailable for one or more products in the cart.',
        'DELIVERY_METHOD_UNAVAILABLE',
        { delivery_method_id: delivery.id, unavailable_product_ids: answer.stopped_product_ids }
      );
    }
  }

  // The selected delivery method's configured price is the ORDINARY tariff
  // for this order (standard = the confirmed 5,000 IQD default); printer and
  // carton components come from the owner-configured shippingPolicy on top.
  /**
   * «توصيل VIP» (owner, 2026-12-05): VIP's own `price_iqd` is the EXTRA on top of the normal delivery, never the
   * order's tariff — a VIP order is priced on the standard method's tariff and the extra is added by the engine.
   */
  const standardMethod = (settings.checkoutDeliveryMethods as DeliveryMethod[]).find((m) => m.id === 'standard');
  const tariffMethod = (m: DeliveryMethod): Partial<Pick<DeliveryMethod, 'price_iqd'>> => (m.id === 'vip' ? (standardMethod ?? {}) : m);
  const vipExtraOf = (m: DeliveryMethod): number =>
    m.id === 'vip' && Number.isInteger(m.price_iqd) && (m.price_iqd as number) >= 0 ? (m.price_iqd as number) : 0;
  const methodOrdinary = Number.isInteger(tariffMethod(delivery).price_iqd) && (tariffMethod(delivery).price_iqd as number) >= 0
    ? (tariffMethod(delivery).price_iqd as number)
    : shippingConfig.ordinary_iqd;
  const configForOrder: ShippingConfig = { ...shippingConfig, ordinary_iqd: methodOrdinary };
  /**
   * The same substitution for ANY method, so pricing a method other than the
   * selected one uses ITS tariff.
   *
   * `configForOrder` above bakes in the CHOSEN method's `price_iqd`. The
   * per-method preview below must not reuse it: on a cart with no per-product
   * delivery rule the ordinary tariff is the whole fee, so reusing one
   * method's config made every card print the selected method's number and the
   * figures still moved on every click — the very defect the preview exists to
   * remove.
   */
  const configForMethod = (method: DeliveryMethod): ShippingConfig => {
    const m = tariffMethod(method);
    const ordinary =
      Number.isInteger(m.price_iqd) && (m.price_iqd as number) >= 0
        ? (m.price_iqd as number)
        : shippingConfig.ordinary_iqd;
    return { ...shippingConfig, ordinary_iqd: ordinary };
  };

  const shippingEntitlements = shippingEntitlementContext(tierStatus);

  // Spendable balances only (mandate §11.1/§4.4: pending deposits and pending
  // points are NEVER spendable). getAvailableBalances is the wallet slice's
  // frozen contract — settled minus active holds/reservations. Read once —
  // the balance does not change with the pricing basis.
  /**
   * THE BALANCE IN DINARS — «يضاف كما هو ولكن يحول الى الدولار وليس العكس».
   *
   * This line used to be `Math.floor(usd_cents_available * exchangeRate / 100)`
   * and it is where a customer who paid 50,000 د.ع became 49,994. The printer
   * advance below is a NATIVE dinar figure (`printerHomeDeliveryNoteIqd`, read
   * verbatim by worker/lib/printerAdvance.ts), so the comparison at
   * `walletApplied < requiredAdvance` is dinars against dinars and the six
   * dinars the floor discarded refused a customer who had paid enough.
   *
   * `walletIqdAvailable` (worker/lib/walletOps.ts, contract in migration 0108)
   * adds back exactly the remainder the recorded testimony proves was paid,
   * clamped to one cent's worth. It is NEVER BELOW the old conversion, so no
   * order that quoted before can quote worse now.
   */
  const [availableLive, walletDust] = await Promise.all([
    getAvailableBalances(c.env, user.id),
    readWalletDust(c.env.DB, user.id),
  ]);
  // A Quick Buy session's own hold is money this purchase already reserved.
  const walletCreditCents = Math.max(0, Math.trunc(options.source?.walletCreditCents ?? 0));
  const available = walletCreditCents
    ? { ...availableLive, usd_cents_available: availableLive.usd_cents_available + walletCreditCents }
    : availableLive;
  const walletBalanceIqd = walletIqdAvailable(available.usd_cents_available, walletDust.dust_iqd, exchangeRate);

  // §4.2 accrual rule at the rate in force for THIS purchase instant, and the
  // §3.3 support attribution — resolved server-side, zero monetary effect.
  const ruleConfig = await getPointsRuleConfig(c.env);
  const pointsRule = resolvePointsRule(ruleConfig, new Date().toISOString());
  const supportSnapshot = await buildSupportSnapshot(c.env, user.id, input.supportRef || null);

  // 0235 — THE PRINTER'S KIT AND MEMBERSHIP, checked against the published list
  // and frozen here (cart path only: Quick Buy sells no enrolled printer).
  const extras = options.source?.lines
    ? { membership: null, unavailable: null }
    : await checkoutPrinterExtras(c, user, input, priced.lines, settings.printerServices, options.allocate === true, eventPerk(winterEvent, 'winterFilamentPack'));
  const orderMembership = extras.membership;
  const membershipIqd = orderMembership?.charge_iqd ?? 0;

  /**
   * Everything from the priced lines to the money due — shipping, coupon,
   * points, wallet — for ONE pricing of the cart. Kept as a function of the
   * priced lines so a cash order the wallet settles in full can be re-settled
   * as the prepaid order it is, with every dependent figure (coupon minimum,
   * PRIME waiver basis, accrual) recomputed on the price actually charged
   * rather than patched.
   */
  const settle = async (p: PricedLines) => {
    const { shippingItems } = p;

    /**
     * §3 / §10 — THE MEMBERSHIP'S EFFECT ON THE MERCHANDISE, resolved before
     * anything else touches the money.
     *
     * Most of it is already in the unit prices: `resolveUnitPrice` consulted
     * the same rules when it priced each line, which is what makes the product
     * page, the cart and this door quote one number. What is left here is the
     * part a unit price cannot carry — a quantity limit, a per-order ceiling,
     * a minimum order value — and it is subtracted ONCE, from the line totals,
     * before the coupon, the points and the delivery threshold are computed on
     * them (§12: the basis is merchandise AFTER product discounts).
     */
    const benefitLines: BenefitLineInput[] = p.lines.flatMap((l) =>
      l.benefit
        ? [{
            product_id: l.product_id,
            category_id: l.benefit.category_id,
            sub_category_id: l.benefit.sub_category_id,
            ancestry: ancestryFor(benefitAncestry, l.benefit.category_id, l.benefit.sub_category_id),
            // Both figures move together on a line read at its goods base (rule C): a rule's saving is unchanged.
            regular_unit_iqd: l.benefit.regular_unit_iqd - (l.goods_shift_iqd ?? 0),
            applied_unit_iqd: l.applied_iqd,
            applied_rule_id: l.benefit.applied_rule_id,
            offer_before_unit_iqd: l.benefit.offer_before_unit_iqd ?? null,
            qty: l.qty,
            tie_key: l.cart_item_id,
            ...(l.benefit.fixed_price ? { fixed_price: true } : {}),
          }]
        : []
    );
    const productBenefits = resolveProductBenefits({
      rules: pricingCtx.benefitRules,
      status: tierStatus,
      lines: benefitLines,
      nowIso: benefitNowIso,
    });
    /**
     * Keyed by ORDER ITEM id, not product id: two cart lines can hold the same
     * product with different options, and a map keyed by product would give
     * both of them one line's benefit. `resolveProductBenefits` answers in
     * input order, so zipping is exact.
     */
    const eligibleLines = p.lines.filter((l) => l.benefit);
    const benefitByLine = new Map<string, ProductBenefits['lines'][number]>();
    eligibleLines.forEach((l, i) => {
      const b = productBenefits.lines[i];
      if (b) benefitByLine.set(l.id, b);
    });

    /**
     * `subtotal` and `merchandise` STAY as the lines came out, because that is
     * what `orders.subtotal_iqd` and `merchandise_iqd` mean and what the
     * `order_items` rows add up to. The order-level part of the membership is
     * deducted the way a coupon is — after the subtotal, in its own column —
     * so the stored figures still reconcile line by line.
     */
    const { subtotal, merchandise } = p;
    const lineDiscount = Math.min(productBenefits.line_discount_iqd, merchandise);
    /** Merchandise as every downstream rule should see it (§12: after product
     *  discounts). */
    const memberMerchandise = Math.max(0, merchandise - lineDiscount);
    /**
     * «مهرجان الشتاء» free home delivery has a MINIMUM (owner, 2026-12-05): the items subtotal — after sale
     * prices and product/membership discounts, before delivery, VIP and the courier tax — must reach the
     * event's `freeDeliveryMinIqd` (100,000 by default). Below it the normal delivery fee is charged. One
     * figure for every method and every re-settle, so the cards and the order agree.
     */
    const eventFreeDelivery = independentFreeDelivery && memberMerchandise >= (winterEvent?.freeDeliveryMinIqd ?? 0);

    /**
     * «توصيل عادي مجاني — للدفع الكامل من محفظة Levo» (owner brief 2026-10-06
     * §2, docs/GIFTS_QUICK_BUY.md D7–D8). What the rule sees of each line: the
     * sections the product sits in and what the customer PAYS for it. A bundle
     * or mystery parent carries the money of its components, so the parent is
     * skipped and each component counts its stored share; a mystery spool is
     * judged by its OFFER's sections, never the drawn spool's (the quote would
     * otherwise leak the draw). A gift line pays nothing and never qualifies an
     * order on its own. The subtotal is the order's merchandise after product
     * and membership discounts, before coupon and delivery.
     */
    const walletSections = new Map<string, string[]>();
    for (const it of shippingItems) {
      const path = expandCategoryPath(benefitAncestry, it.category_path);
      if (path.length) walletSections.set(it.product_id, [...new Set([...(walletSections.get(it.product_id) ?? []), ...path])]);
    }
    const lineById = new Map(p.lines.map((l) => [l.id, l]));
    const parentLineIds = new Set(p.lines.flatMap((l) => (l.bundle_parent_item_id ? [l.bundle_parent_item_id] : [])));
    const walletRuleLines: WalletFreeDeliveryLine[] = p.lines.flatMap((l) => {
      if (parentLineIds.has(l.id)) return [];
      if (l.bundle_parent_item_id) {
        const parent = lineById.get(l.bundle_parent_item_id);
        const own = l.mystery_spool ? [] : (walletSections.get(l.product_id) ?? []);
        const offer = parent ? (walletSections.get(parent.product_id) ?? []) : [];
        return [{ ancestry: [...new Set([...own, ...offer])], paid_iqd: Math.max(0, Math.trunc(Number(l.component_alloc_iqd) || 0)) }];
      }
      const ancestry = l.benefit
        ? (ancestryFor(benefitAncestry, l.benefit.category_id, l.benefit.sub_category_id) ??
          [l.benefit.sub_category_id, l.benefit.category_id].filter((id): id is string => !!id))
        : (walletSections.get(l.product_id) ?? []);
      return [{ ancestry, paid_iqd: Math.max(0, Math.trunc(l.applied_iqd * l.qty)) }];
    });
    const walletRuleConfig = settings.walletFreeDelivery as WalletFreeDeliveryConfig;
    const walletVerdictAt = (methodId: string, pointsUsedIqd: number, paymentMethodId: string = input.paymentMethodId) =>
      walletFreeDeliveryVerdict({
        config: walletRuleConfig,
        // «توصيل VIP» (owner, 2026-12-05; DECISIONS row 386): the wallet rule judges VIP as standard delivery — it
        // may free VIP's normal part, never the extra (the engine's `walletTakes` leaves the `vip` component).
        deliveryMethodId: methodId === 'vip' ? 'standard' : methodId,
        paymentMethodId,
        pointsUsedIqd,
        lines: walletRuleLines,
        productsSubtotalIqd: memberMerchandise,
      });
    /**
     * Points are settled after the coupon, and the coupon is checked against
     * a first quote. Until the points are known the customer's own toggle
     * stands in for them; the final quote below uses the exact figure.
     */
    let walletRulePoints = input.usePoints && available.points_available > 0 ? 1 : 0;

    /** `primeBasisIqd` is the §5 basis — merchandise after product discounts,
     *  coupons AND points, before delivery — which is a different number from
     *  the PRO rule's configurable basis. */
    /**
     * The configured free-delivery rule, resolved against the SAME basis the
     * quote is about to compare. `deliveryMethodId` is the method the customer
     * actually chose, so a PREMIUM rule listing standard only refuses a
     * personal delivery here rather than in the UI.
     */
    const orderBenefitsAt = (basisIqd: number, methodId: string = delivery.id) =>
      resolveOrderBenefits({
        rules: pricingCtx.benefitRules,
        status: tierStatus,
        shippingBasisIqd: basisIqd,
        // «توصيل VIP»'s normal part is standard delivery: a member rule judges it as standard (never the extra).
        deliveryMethod: methodId === 'standard' || methodId === 'personal' ? methodId : methodId === 'vip' ? 'standard' : null,
        nowIso: benefitNowIso,
      });
    /**
     * `methodId` defaults to the method the customer chose, which is every
     * caller but one: `deliveryMethodFees` below re-runs this for EVERY
     * configured method so the checkout screen can print a real fee on each
     * card instead of a base rate that ignores the cart. It is a pure
     * function over figures already in hand, so N methods cost no queries.
     */
    // Every line carries its full section path: the delivery policy's rule
    // groups name sections at any depth.
    const quoteItems: ShippingItem[] = shippingItems.map((it) => ({ ...it, category_path: deliveryPath(it) }));
    const runQuote = (basisIqd: number, primeBasisIqd?: number, methodId: string = delivery.id): ShippingQuote =>
      quoteShipping({
        items: quoteItems,
        deliveryPolicy,
        governorate: deliveryGovernorate,
        // «توصيل VIP» (owner, 2026-12-05): priced as standard delivery, plus its never-waived extra.
        deliveryMethod:
          methodId === 'standard' || methodId === 'personal' || methodId === 'vip' ? (methodId as ProductDeliveryMethod) : undefined,
        merchandiseIqd: basisIqd,
        primeMerchandiseIqd: primeBasisIqd,
        tier: tierStatus.tier,
        tierActive: tierStatus.active,
        ...shippingEntitlements,
        atApprovedDefaultAddress: atApprovedDefault,
        independentFreeDelivery: eventFreeDelivery,
        // VIP: judged as standard by the wallet rule (`walletVerdictAt`), so it may free the normal part; the
        // extra is never taken (the engine's `walletTakes`).
        walletFreeDelivery: methodId !== 'pickup' && walletVerdictAt(methodId, walletRulePoints).eligible,
        vipExtraIqd: methodId === 'vip'
          ? vipExtraOf((settings.checkoutDeliveryMethods as DeliveryMethod[]).find((m) => m.id === 'vip') ?? delivery)
          : 0,
        // The PRO rule's own basis is `basisIqd`; PREMIUM's is the after-points
        // figure the caller passes as `primeMerchandiseIqd` (§5), so the rule
        // is tested against whichever number this member's tier is judged on.
        membershipShipping: orderBenefitsAt(
          tierStatus.tier === 'prime' ? (primeBasisIqd ?? basisIqd) : basisIqd,
          methodId
        ).shipping,
        // Store pickup has no last mile, so nothing to protect; the flag is
        // dropped rather than charged for a delivery that does not happen.
        // VIP already includes the protected outer packaging (DECISIONS row 386): never a second charge for it.
        protectedDelivery: input.protectedDelivery && methodId !== 'pickup' && methodId !== 'vip' && !vipOffered,
        config:
          methodId === delivery.id
            ? configForOrder
            : configForMethod(
                (settings.checkoutDeliveryMethods as DeliveryMethod[]).find((m) => m.id === methodId) ?? delivery
              ),
      });

    const emptyQuote: ShippingQuote = {
      components: [],
      total_iqd: 0,
      total_before_waiver_iqd: 0,
      advance_due_iqd: 0,
      pro_waiver_applied: false,
      prime_waiver_applied: false,
      membership_subsidy_iqd: 0,
      membership_subsidy_capped: false,
      membership_rule_id: null,
      waiver_source: 'none',
      wallet_waiver_iqd: 0,
      waiver_basis_iqd: merchandise,
      needs_config: [],
      assumptions: [],
      reasons: ['Store pickup — no delivery fee.'],
    };

    // Pass 1 (before coupon) prices the shipping used to validate the coupon;
    // the FINAL quote then applies the configured threshold basis.
    let shipping = isPickup ? emptyQuote : runQuote(memberMerchandise);

    // Coupon — its MINIMUM is tested against the honest payable total
    // (subtotal + the delivery actually charged); its AMOUNT comes from the
    // coupon resolver over the priced lines (offers B2/B3): a scoped code
    // discounts only the lines it names, a percentage is taken off the goods
    // and never off a fee or the delivery, a delivery code reduces only the
    // delivery. Applied FIRST: coupon, then points, then wallet.
    let couponDiscount = 0;
    /** The part of it that came off the goods (Σ of the per-line figures, or a trade-in credit). */
    let couponMerchandise = 0;
    /** The part that came off the delivery fee — settled on the FINAL quote below. */
    let couponDelivery = 0;
    /** Per order item: what the code took off that line, frozen on `order_items.coupon_discount_iqd`. */
    let couponLineDiscounts = new Map<string, number>();
    let couponRule: CouponRule | null = null;
    let couponId: string | null = null;
    let couponCode: string | null = null;
    let couponSnapshot: string | null = null;
    /** The code is a reward coupon: every coupon of this customer's this order can use (0225; DECISIONS row 295). */
    let couponPool: readonly PoolCoupon[] | null = null;
    let couponPoolUsed: readonly PoolUse[] = [];
    let couponPrimaryAmount = 0;
    let couponExtras: Array<{ coupon_id: string; amount_iqd: number }> = [];
    /** The coupon is a trade-in credit: the order batch re-checks it is still the request's (`tradeInCreditFence`). */
    let couponTradeIn = false;
    /** The line a trade-in credit pays for (`coupon_snapshot.trade_in_line_id`). */
    let tradeInLineId: string | null = null;
    const couponLines = couponLinesOf(
      p.lines.map((l) => {
        const member = benefitByLine.get(l.id);
        const offer = safeParse<{ offer?: unknown } | null>(l.pricing_snapshot, null)?.offer;
        return {
          id: l.id,
          product_id: l.product_id,
          option_value_ids: l.option_value_ids,
          color_id: l.color_id,
          qty: l.qty,
          applied_iqd: l.applied_iqd,
          transport_method: transportOf(l.transport_snapshot),
          is_parent: parentLineIds.has(l.id),
          is_component: !!l.bundle_parent_item_id,
          is_gift: !!l.gift,
          // «مهرجان الشتاء» (DECISIONS row 386): the winter pack is always exactly 21,000 a spool — no coupon,
          // stacking or not, takes anything off it.
          is_fixed_price: winterPackSize(l.kit?.kit_id) !== null,
          member_line_discount_iqd: member && member.applied_at === 'line' ? member.total_iqd : 0,
          already_discounted:
            !!offer ||
            // Phase 4: the owner's printer discount is an offer price (owner default 6).
            !!l.printer_discount ||
            (!!l.benefit && l.applied_iqd + (l.goods_shift_iqd ?? 0) < l.benefit.regular_unit_iqd) ||
            (member?.total_iqd ?? 0) > 0 ||
            (parentLineIds.has(l.id) && Number(l.composition_saving_percent ?? 0) > 0),
          // Not `l.id`: that is a new random id on every quote, and a tie decided on it flips.
          tie_key: l.cart_item_id,
        };
      }),
      couponProductFacts,
      benefitAncestry,
      shippingType === 'direct' ? 'direct_sale' : 'pre_order'
    );
    // A printer's Personal delivery is never discounted (couponDeliveryBase): the
    // callers pass the coupon's delivery base, not the whole fee.
    const couponCtx = (deliveryIqd: number): CouponContext => ({
      delivery_method: couponDeliveryMethod(delivery.id),
      delivery_iqd: isPickup ? 0 : deliveryIqd,
    });
    const couponBasis = Math.max(0, subtotal - lineDiscount) + shipping.total_iqd;
    const couponTarget = { lines: couponLines, ctx: couponCtx(couponDeliveryBase(shipping)) };
    // One code per order. An explicit choice always wins, including rewards and trade-ins.
    const check = input.couponCode
      ? await validateCoupon(c.env, user.id, input.couponCode, couponBasis, couponTarget)
      : await automaticCoupon(c.env.DB, user.id, couponBasis, couponTarget);
    if (check) {
      if (!check.ok || !check.coupon_id) {
        const reason = check.reason ?? 'COUPON_INVALID';
        throw badRequest(`Coupon could not be applied (${reason})`, reason);
      }
      couponId = check.coupon_id;
      couponCode = check.code ?? input.couponCode.toUpperCase();
      // ---- TRADE-IN CREDIT (0143) — the only trade-in code in this function.
      // A trade-in credit is a personal coupon bound to one request. The guard
      // refuses it unless this customer's cart holds the target line bought
      // directly, and caps it at ONE unit of that line: «cap the credit at the
      // new product's price». Ordinary coupons get null and are untouched.
      const tradeInPick = await tradeInCouponLine(c.env.DB, user.id, check.coupon_id, p.lines).catch((e: unknown) => {
        // S-P2: a credit whose device the shop has not received yet is a 409 with its own sentence.
        if (e instanceof TradeInError) throw new HttpError(e.code === 'TRADE_IN_DEVICE_NOT_RECEIVED' ? 409 : 400, e.message, e.code);
        throw e;
      });
      const tradeInCap = tradeInPick ? tradeInPick.cap : null;
      couponTradeIn = tradeInCap !== null;
      // The line the credit pays for, frozen on the order: a return of that line gives the credit back
      // and nets it from that line's refund only (S-P2 §6.9).
      tradeInLineId = tradeInPick?.lineId ?? null;
      // ---- end TRADE-IN CREDIT
      if (check.pool) {
        // The goods part does not depend on the delivery. The delivery part is
        // settled, with which coupons it spends, on the final fee below.
        couponPool = check.pool.coupons;
        couponMerchandise = check.pool.allocation.merchandise_iqd;
        couponDelivery = check.pool.allocation.delivery_iqd;
        couponLineDiscounts = new Map(check.pool.allocation.lines.map((l) => [l.line_id, l.amount_iqd]));
        couponDiscount = couponMerchandise + couponDelivery;
      } else if (check.payment_in_kind || !check.allocation || !check.rule) {
        // PAYMENT IN KIND (owner decision 5): the credit is one order-level
        // amount, never spread onto lines as if it were a promotion.
        couponDiscount = Math.max(0, Math.min(Math.floor(Number(check.discount_iqd) || 0), couponBasis));
        if (tradeInCap !== null) couponDiscount = Math.min(couponDiscount, tradeInCap);
        couponMerchandise = Math.min(couponDiscount, memberMerchandise);
        couponDelivery = 0;
      } else {
        couponRule = check.rule;
        couponMerchandise = check.allocation.merchandise_iqd;
        couponDelivery = check.allocation.delivery_iqd;
        couponLineDiscounts = new Map(check.allocation.lines.map((l) => [l.line_id, l.amount_iqd]));
        couponDiscount = couponMerchandise + couponDelivery;
      }
    }

    /**
     * ---- THE LEVO CARE PART OFFERS (phase 5; migration 0243; DECISIONS row 358).
     *
     * A live offer of THIS customer applies by itself — nothing is typed and the client sends nothing: the
     * server reads his offers at every door (cart read, quote, order) and takes each one off ONE unit of its
     * product. It rides BESIDE the order's own code (a promo code or the reward pool) and never replaces it.
     *
     * NEVER on a line attached to a printer (a kit or an add-on), a bundle / mystery parent or component, a
     * gift, or the membership line (which is not in `p.lines`); never for another account (`liveCareOffers`
     * reads by the session's user and the coupon's assigned_user_id); never twice (the use is one row of
     * `coupon_redemption_extras`, refused by its trigger when the coupon is already spent).
     *
     * NOT WITH A TRADE-IN CREDIT: that coupon is payment in kind and its snapshot figure IS the credit
     * (tradeInReissue, tradeInStock read it so) — the offer simply waits for the customer's next order.
     *
     * It is a coupon discount on the goods: it joins `couponMerchandise`, `couponDiscount` and the per-line
     * figures here, BEFORE the points cap and the free-delivery basis are worked out below, so every later
     * figure is computed on what the customer really pays.
     */
    let careOffers: AppliedCareOffer[] = [];
    let careDiscount = 0;
    if (!couponTradeIn) {
      // With each device's caps as they stand NOW (the money ceiling and the claim limit are re-checked here).
      const offers = (await spendableCareOffers(c.env.DB, user.id)).filter((o) => o.coupon_id !== couponId);
      if (offers.length) {
        const sourceById = new Map(p.lines.map((l) => [l.id, l]));
        careOffers = allocateCareOffers(
          offers,
          couponLines.flatMap((cl) => {
            const src = sourceById.get(cl.line_id);
            if (!src || src.kit || src.addon || src.gift || src.bundle_parent_item_id || parentLineIds.has(src.id)) return [];
            return [{
              line_id: cl.line_id,
              tie_key: cl.tie_key ?? cl.line_id,
              product_id: cl.product_id,
              qty: cl.qty,
              unit_goods_iqd: cl.unit_goods_iqd,
              taken_iqd: couponLineDiscounts.get(cl.line_id) ?? 0,
            }];
          })
        );
        careDiscount = careOffers.reduce((s, o) => s + o.discount_iqd, 0);
        if (careDiscount > 0) {
          couponLineDiscounts = new Map(couponLineDiscounts);
          for (const o of careOffers) couponLineDiscounts.set(o.line_id, (couponLineDiscounts.get(o.line_id) ?? 0) + o.discount_iqd);
          couponMerchandise += careDiscount;
          couponDiscount += careDiscount;
        }
      }
    }

    // §4.4 redemption: "use my points" applies ALL available points, capped at
    // the ELIGIBLE MERCHANDISE value after product/membership/coupon discounts —
    // never delivery, never transport commissions or warranty fees, never
    // community-store lines (community_products have no checkout path here; all
    // cart lines come from the official `products` catalogue). The amount is
    // EXACT: 739 available against a 75,000 basis redeems 739 IQD.
    //
    // Computed BEFORE the final shipping quote because the LEVO PRIME waiver is
    // tested against merchandise after coupons AND points (product-form §5).
    // There is no circularity: neither the coupon cap nor the points cap depends
    // on the delivery fee.
    const eligibleMerchandise = Math.max(0, memberMerchandise - Math.min(couponMerchandise, memberMerchandise));
    let pointsDiscount = 0;
    if (input.usePoints && available.points_available > 0) {
      pointsDiscount = capRedeemablePoints(available.points_available, eligibleMerchandise);
    }

    // Final quote with the configured threshold basis (decision row 17 default:
    // merchandise AFTER coupon discounts, before shipping) for the PRO rule, and
    // the after-coupon-and-points basis for the PRIME rule.
    walletRulePoints = pointsDiscount;
    if (!isPickup) {
      const basis =
        configForOrder.threshold_basis === 'merchandise_after_coupon'
          ? eligibleMerchandise
          : memberMerchandise;
      shipping = runQuote(basis, Math.max(0, eligibleMerchandise - pointsDiscount));
      // Quick Buy: the delivery fee quoted at the last change is kept (D12).
      const ceiling = options.source?.shippingCeilingIqd;
      if (ceiling !== undefined && shipping.total_iqd > Math.max(0, Math.trunc(ceiling))) {
        const kept = Math.max(0, Math.trunc(ceiling));
        shipping = {
          ...shipping,
          total_iqd: kept,
          advance_due_iqd: Math.min(shipping.advance_due_iqd, kept),
          reasons: [...shipping.reasons, 'Quick Buy keeps the delivery fee quoted when the items were added.'],
        };
      }
    }

    // THE DELIVERY PART, ON THE FEE ACTUALLY CHARGED. The goods part does not
    // depend on the delivery, but the fee can change between the first quote
    // and this one (a threshold the coupon itself moved), so a code that names
    // the delivery is re-applied to the final fee — never more than it. One
    // that has nothing left to take (delivery came out free) is refused and its
    // use is not spent (plan §1.1 ⑫).
    if (couponRule && couponNamesDelivery(couponRule)) {
      couponDelivery = allocateCoupon(couponRule, couponLines, couponCtx(couponDeliveryBase(shipping))).delivery_iqd;
      couponDiscount = couponMerchandise + couponDelivery;
      // Judged on the code's own part: a Care part offer beside it does not make a code that takes nothing «applied».
      if (couponDiscount - careDiscount <= 0) throw badRequest('Coupon could not be applied (NO_DISCOUNT)', 'NO_DISCOUNT');
    }
    if (couponPool) {
      // The same on the pool, and which coupons it spends is decided here: a fee
      // the coupons themselves moved may leave one of them with nothing to take,
      // and that one stays with the customer.
      const onFinalFee = allocateCouponPool(couponPool, couponLines, couponCtx(couponDeliveryBase(shipping)));
      couponDelivery = onFinalFee.delivery_iqd;
      couponDiscount = couponMerchandise + couponDelivery;
      couponPoolUsed = onFinalFee.used;
      if (couponDiscount <= 0 || onFinalFee.used.length === 0) throw badRequest('Coupon could not be applied (NO_DISCOUNT)', 'NO_DISCOUNT');
      // The code the customer chose heads the order when it was spent; any other first otherwise.
      const head = onFinalFee.used.find((u) => u.coupon_id === couponId) ?? onFinalFee.used[0];
      couponId = head.coupon_id;
      couponCode = head.code;
      couponPrimaryAmount = head.total_iqd;
      couponExtras = onFinalFee.used.filter((u) => u.coupon_id !== head.coupon_id).map((u) => ({ coupon_id: u.coupon_id, amount_iqd: u.total_iqd }));
    } else {
      // The order's own code took everything but the Care part offers, which are written beside it.
      couponPrimaryAmount = couponId ? couponDiscount - careDiscount : 0;
    }
    // A Care part offer is ALWAYS an extra (0243), with or without a typed code: `coupon_redemptions` stays
    // «the code the customer gave». Primary + extras still add up to `couponDiscount`.
    if (careOffers.length) couponExtras = [...couponExtras, ...careOffers.map((o) => ({ coupon_id: o.coupon_id, amount_iqd: o.discount_iqd }))];
    if (couponId) {
      couponSnapshot = JSON.stringify(
        couponPool
          ? {
              coupon_id: couponId,
              code: couponCode,
              discount_iqd: couponDiscount,
              merchandise_iqd: couponMerchandise,
              delivery_iqd: couponDelivery,
              // Every coupon this order spent, and what each took: the receipt's own record.
              pool: couponPoolUsed,
            }
          : couponRule
          ? {
              coupon_id: couponId,
              code: couponCode,
              discount_iqd: couponDiscount,
              ...(!input.couponCode ? { automatic: true } : {}),
              // The split, frozen: Σ order_items.coupon_discount_iqd is the
              // goods part, and the delivery part belongs to no line.
              merchandise_iqd: couponMerchandise,
              delivery_iqd: couponDelivery,
            }
          : { coupon_id: couponId, code: couponCode, discount_iqd: couponDiscount, ...(tradeInLineId ? { trade_in_line_id: tradeInLineId } : {}) }
      );
    }

    if (careOffers.length) {
      // The offers are named on the order's coupon record: with a typed code they sit beside it (its
      // `discount_iqd` already includes them); alone they ARE the record — no code, no coupon id.
      const base = couponSnapshot
        ? safeParse<Record<string, unknown>>(couponSnapshot, {})
        : { coupon_id: null, code: null, discount_iqd: couponDiscount, merchandise_iqd: couponMerchandise, delivery_iqd: couponDelivery };
      couponSnapshot = JSON.stringify({
        ...base,
        care_offer_discount_iqd: careDiscount,
        care_offers: careOffers.map((o) => ({
          grant_id: o.grant_id, claim_id: o.claim_id, product_id: o.product_id, order_item_id: o.line_id,
          cart_item_id: o.cart_item_id, discount_pct: o.discount_pct, discount_iqd: o.discount_iqd,
        })),
      });
    }

    // The membership bought with the order (0235) joins the total here, after
    // every coupon, membership-benefit and free-delivery basis above was
    // computed without it; the points cap (`eligibleMerchandise`) never sees it.
    const beforeDiscounts = Math.max(0, subtotal - lineDiscount + shipping.total_iqd - couponDiscount) + membershipIqd;
    const afterPoints = beforeDiscounts - pointsDiscount;

    // §4.2 accrual basis, computed on the ORDER TOTAL (lines summed first, one
    // floor at the end). Only the coupon's GOODS part comes off it: delivery
    // never earned points, so a delivery discount takes none away.
    const netEligible = netEligibleIqd(memberMerchandise, couponMerchandise, pointsDiscount);
    const pointsEarnPending = pointsForEligibleIqd(netEligible, pointsRule.iqd_per_point);

    // Advance-payment requirements are paid from the wallet: "pay in advance"
    // means the whole payable total (worker/lib/paymentPolicy.ts — a half
    // advance is refused above). Printer delivery fees are payable in advance
    // (§6.3) on top of the payment method's rule.
    let requiredAdvance = 0;
    if (isPrepaid(input.paymentMethodId)) requiredAdvance = afterPoints;

    /**
     * THE PRINTER HOME-DELIVERY ADVANCE IS NOW ENFORCED, NOT ANNOUNCED.
     *
     * `printerHomeDeliveryNoteIqd` was display-only: the product page, the cart
     * and this checkout all told the customer that 50,000 IQD is paid from the
     * wallet in advance, and no code path ever asked for it — a printer order
     * was accepted with an empty wallet. It now joins `shipping.advance_due_iqd`
     * in the same `max`, so the existing wallet machinery below debits it and
     * refuses with INSUFFICIENT_BALANCE when the balance cannot cover it.
     *
     * Deliberately NOT routed through the shipping fee engine's printer
     * components — see worker/lib/printerAdvance.ts for why that lever would
     * break every printer checkout instead of guarding it.
     */
    /**
     * AND IT IS 0 ON A GINI ORDER — «بدون طلب ٥٠ الف للطابعه».
     *
     * The advance exists because a printer sent to a home is a large,
     * awkward, non-returnable delivery and the shop wants skin in the game
     * before it loads one onto a van. A Gini printer has already been PAID
     * FOR IN FULL inside the app before this checkout ever happened; asking
     * its buyer for 50,000 from a Levo wallet they may not even use is asking
     * twice for commitment they have already given. Forced to 0 here rather
     * than only in `requiredAdvance` below, because this figure is ALSO what
     * the checkout screen prints to explain why money is wanted — and a
     * screen that announces an advance nothing will collect is the defect
     * this number was introduced to remove.
     */
    const isGiniOrder = isGini(input.paymentMethodId);
    // «مهرجان الشتاء» — noPrinterAdvance (DECISIONS row 386): no 50,000 is asked of anyone while it runs.
    const noPrinterAdvance = eventPerk(winterEvent, 'noPrinterAdvance');
    const printerAdvance = isGiniOrder || noPrinterAdvance
      ? 0
      : printerHomeDeliveryAdvanceIqd({
          hasPrinterLine: p.lines.some((l) => l.is_printer),
          printerUnits: p.lines.reduce((n, l) => n + (l.is_printer ? Math.max(0, Math.trunc(l.qty)) : 0), 0),
          isPickup,
          noteIqd: printerNoteIqdFrom(settings.printerHomeDeliveryNoteIqd),
        });

    // THE PRINTER ADVANCE IS PER PRINTER (the owner, 2026-10-18; DECISIONS row 253): the note's amount (50,000)
    // for each printer unit in the order — `printerUnits` above.
    // The engine's fee advance is 0 too under the event (`printer_advance_required` off above); read as 0 here
    // as well, so a quote computed from an older shipping figure can never ask for it.
    requiredAdvance = Math.min(Math.max(requiredAdvance, noPrinterAdvance ? 0 : shipping.advance_due_iqd, printerAdvance), afterPoints);
    /**
     * NOTHING IS REQUIRED IN ADVANCE FOR A GINI ORDER, from any rule.
     *
     * `requiredAdvance` is a MAX over several of them, so zeroing the printer
     * contributor alone is not enough — `shipping.advance_due_iqd` is the
     * other live one, and the next rule added to that max would silently
     * reach a Gini order too. The client greys its confirm button out on
     * `applied_iqd >= required_advance_iqd`, so anything surviving here is a
     * Gini checkout nobody can complete, refused with a balance message that
     * describes a payment Levonis is not taking.
     */
    if (isGiniOrder) requiredAdvance = 0;

    /**
     * AN ADVANCE TAKES THE ADVANCE, NOT THE WHOLE WALLET.
     *
     * This used to read `if (requiredAdvance > 0 || input.useWallet)` and then
     * apply `min(balance, afterPoints)` — the ENTIRE balance — in both cases.
     * For a prepaid method the two are the same number, because `requiredAdvance`
     * is `afterPoints` there, so the bug never showed: `shipping.advance_due_iqd`
     * is the only other contributor and it is always 0 while the printer fee
     * mapping stays unconfigured.
     *
     * The printer advance makes that path live, and the difference is the whole
     * point of the rule. Someone who chose cash on delivery and owes a 50,000
     * advance on a 904,000 order must lose 50,000 from the wallet and pay the
     * rest at the door. Sweeping the balance would silently convert their COD
     * order into a prepaid one and empty an account they never offered.
     */
    let walletApplied = 0;
    if (isGiniOrder) {
      /**
       * THE WALLET MUST NOT PART-PAY A GINI ORDER.
       *
       * `useWallet` takes `min(balance, afterPoints)` — the WHOLE payable, not
       * an advance — and a checkout screen that leaves its wallet toggle on
       * while the customer switches to Gini would hand us a price Qi Card has
       * already financed. The customer would be charged twice for one
       * product, once in their Levo balance and once in their instalments,
       * and the second charge is not one we could see to refund.
       *
       * Refused rather than ignored-on-the-client: the toggle is a client
       * fact and this is the only place that decides what the wallet pays.
       */
      walletApplied = 0;
    } else if (input.useWallet) {
      walletApplied = Math.min(walletBalanceIqd, afterPoints);
    } else if (requiredAdvance > 0) {
      walletApplied = Math.min(walletBalanceIqd, requiredAdvance);
    }
    if (walletApplied < requiredAdvance) {
      /**
       * A QUOTE IS A PREVIEW. IT PRICES; IT DOES NOT REFUSE.
       *
       * `computeCheckout` is shared by `POST /api/orders/quote` and
       * `POST /api/orders`, and `options.allocate` is the only thing that
       * separates them. Every other refusal in here is about whether the order
       * may EXIST — a sold-out line, a closed offer, a quota. This one is not:
       * it is about whether the customer has PAID YET, which is the one
       * question a preview must be allowed to answer with a number instead of
       * an error.
       *
       * Throwing it on the quote took the whole screen down, and four separate
       * reports were this one line:
       *   - «سعر التوصيل لا يظهر للخيارات» — every delivery card reads from
       *     the quote; with no quote all three render «—».
       *   - «الضريبة لا تعمل» — the COD tax row reads `quote.cod_tax_iqd`.
       *     No quote, no row. The rule was never broken.
       *   - «تعذر حساب عرض السعر» — the catch nulls the quote and shows that
       *     sentence.
       *   - «لا يوضح بأن الرصيد غير كافي» — and this is the cruel part. The
       *     client decides sufficiency from `quote.wallet.applied_iqd >=
       *     quote.wallet.required_advance_iqd`, and the panel that EXPLAINS a
       *     printer advance is gated on `quote !== null`. The condition that
       *     caused the refusal destroyed the quote that would have explained
       *     it, so the button stayed enabled and the customer learned only by
       *     pressing it.
       *
       * Store pickup hid all of it: `printerHomeDeliveryAdvanceIqd` returns 0
       * for a pickup, so that one configuration quoted fine — which is why the
       * screenshot with three real prices and the report of no prices are the
       * same cart.
       *
       * Not a new rule and not a relaxed one: the ORDER door still refuses on
       * exactly the same condition, one line below. The quote now returns
       * `requiredAdvance` and `walletApplied` as the data they always were,
       * and the screen it feeds already knows what to do with them.
       */
      if (options.allocate) {
        // Name the rule that is asking. "Insufficient balance" on a printer
        // order reads as a bug when the customer was never told an advance was
        // due; saying the amount and the reason turns it into an instruction.
        throw badRequest(
          printerAdvance > 0 && printerAdvance >= requiredAdvance
            ? `توصيل الطابعة إلى المنزل يتطلب دفع ${printerAdvance.toLocaleString('en-US')} د.ع مقدماً من المحفظة قبل إتمام الطلب. / Home delivery of a printer requires ${printerAdvance.toLocaleString('en-US')} IQD paid in advance from your wallet before the order can be placed.`
            : 'Insufficient wallet balance for the required advance payment',
          'INSUFFICIENT_BALANCE',
          { required_advance_iqd: requiredAdvance, printer_advance_iqd: printerAdvance, wallet_available_iqd: walletBalanceIqd }
        );
      }
    }
    /**
     * THE SECOND DOOR, AND WHY IT USED TO RE-REFUSE EVERY FIX TO THE FIRST.
     *
     * `iqdToUsdCents` at the top of this file CEILS — «rounded up so the
     * wallet never undercharges» — and that is still right for a HOLD, which
     * must not under-reserve the debt it exists to guarantee. IT IS WRONG FOR
     * A WALLET APPLICATION, and this is the arithmetic: a wallet credited by
     * the owner's floor holds 3,571 cents for a typed 50,000 د.ع. Applying
     * 50,000 د.ع through the ceil asks for 3,572 — one cent MORE than the same
     * 50,000 د.ع put in — so the line below scaled `walletApplied` back to
     * 49,994 and the order refused with the bare English «Insufficient wallet
     * balance», one screen after the explicit Arabic printer sentence.
     *
     * The wallet pays in the unit the wallet is denominated in.
     * `walletSpendCents` (worker/lib/walletOps.ts) is the one place that
     * converts a dinar-quoted payment into cents, it floors, and it never asks
     * for more cents than the wallet holds. The dinars are recorded on the
     * debit (migration 0108) so the balance falls by exactly `walletApplied`
     * and not by the cents' conversion. That is «وليس العكس» applied to the
     * spend side: the dinar is the source, the cent is derived from it.
     *
     * WHAT USED TO STAND HERE AND WAS WRONG. Two lines claimed to "scale back
     * to what the balance covers" by reassigning `walletApplied =
     * walletIqdAvailable(...)` — the identical figure `walletApplied` had just
     * been min()'d against, so nothing was ever scaled back and the refusal
     * re-tested a number that could not have changed. The cap belongs on the
     * CENTS, which is the side that can overflow, and `walletSpendCents` now
     * carries it.
     *
     * WHO PAYS THE REMAINDER, because the header this replaces claimed nobody
     * did. The dinar balance may stand up to one cent per testified deposit
     * above what its cents convert to, so an order that spends the whole
     * balance is credited up to one cent's worth — 13 د.ع at 1,400 — more than
     * leaves the wallet. THAT IS THE SHOP REPAYING ITS OWN UNDER-CREDIT: every
     * one of those dinars arrived by bank transfer and was floored away when
     * the deposit was approved. It is bounded by what was floored away, it is
     * cancelled on this very debit (which records `walletApplied` dinars, so
     * the remainder it spent stops being counted), and it is the mirror image
     * of the ceil that used to put the same cent on the customer.
     */
    const walletUsdCents = walletSpendCents(walletApplied, available.usd_cents_available, exchangeRate);
    /**
     * A WALLET PAYMENT WORTH LESS THAN A CENT IS NOT A WALLET PAYMENT.
     *
     * `CHECK (amount > 0)` on `wallet_transactions` means a zero-cent debit
     * cannot be written, and the checkout batch guards its own debit with
     * `if (comp.walletUsdCents > 0)`. So an application of, say, 10 د.ع at
     * 1,400 — floor(1,000 / 1,400) = 0 cents — used to reduce
     * `payableBeforeCodTax` by 10 د.ع against NO ledger row and NO balance
     * movement, on every order, for ever. Under the old ceil it was always at
     * least one cent and the hole did not exist.
     *
     * The wallet therefore pays nothing here rather than paying for free. The
     * customer owes those few dinars at the door, which is where they would
     * have owed them had they left the toggle off, and the balance they were
     * shown is untouched.
     */
    if (walletUsdCents <= 0) walletApplied = 0;
    const finalWalletUsdCents = walletUsdCents;
    const payableBeforeCodTax = Math.max(0, afterPoints - walletApplied);
    /**
     * §14 — THE TAX IS CALCULATED IN FULL, THEN EXEMPTED.
     *
     * The existing cash-on-delivery tax engine is untouched and still runs on
     * every order: `codTaxBeforeExemptionIqd` is what the courier's cash sheet
     * and the tax report see. The membership then waives it as a BENEFIT, and
     * both numbers are recorded, so an invoice can say "COD tax 12,000 / PRO
     * exemption -12,000" instead of a silent zero nobody can reconcile.
     *
     * Whether a tier is exempt is a CONFIGURED rule, never `tier === 'pro'`:
     * an owner who switches the PRO exemption off in the admin switches it off
     * here, and one who switches PREMIUM's on switches it on.
     */
    const codTaxBeforeExemptionIqd = codDeliveryTaxIqd(
      {
        paymentMethodId: input.paymentMethodId,
        deliveryMethodId: delivery.id,
        payableBeforeTaxIqd: payableBeforeCodTax,
      },
      // THE ADMINISTRATOR'S RATE, read with the rest of the settings this
      // quote is already built from. `settings` is the same object the
      // delivery methods and the printer note come out of, so the rate cannot
      // be read from a different snapshot than the fees beside it.
      { blockIqd: Number(settings.codTaxBlockIqd), perBlockIqd: Number(settings.codTaxPerBlockIqd) }
    );
    const taxBenefit = orderBenefitsAt(shipping.waiver_basis_iqd).tax;
    /**
     * «مهرجان الشتاء» — noCourierTax (DECISIONS row 386): «ضريبة شركة التوصيل» is 0 for every customer while
     * the event runs. Exempted the same way a membership exempts it — calculated in full, then waived, both
     * recorded — so the courier's cash sheet still reconciles; the source says it was the event.
     */
    // A restriction case on `codTaxExemption` still holds the account back (`eventGrantAllowed`).
    const eventCodExempt = eventPerk(winterEvent, 'noCourierTax') && eventGrantAllowed(tierStatus, 'noCourierTax') && codTaxBeforeExemptionIqd > 0;
    const codTaxExemptionIqd = taxBenefit.cod_exempt || eventCodExempt ? codTaxBeforeExemptionIqd : 0;
    const codTaxExemptionSource: CheckoutComputation['codTaxExemptionSource'] =
      codTaxExemptionIqd <= 0 ? null : taxBenefit.cod_exempt ? 'membership' : 'winter_event';
    const codTaxIqd = Math.max(0, codTaxBeforeExemptionIqd - codTaxExemptionIqd);
    const financedIqd = isBnpl(input.paymentMethodId) ? payableBeforeCodTax : 0;

    /**
     * THE GINI SPLIT — computed HERE, inside `settle`, and returned from it.
     *
     * `settle` runs up to THREE times for one checkout (the requested basis,
     * the prepaid re-settle, the cash-on-delivery re-price) and
     * `computeCheckout` may discard the winner and settle a different priced
     * set. A Gini figure calculated after this function returns belongs to a
     * pricing basis that did not win — the same reason `financedIqd` is
     * returned from here on the line above rather than derived outside.
     *
     * The invariant, which `giniSplit` enforces by construction:
     *     giniPaidIqd + giniDeliveryDueIqd === payableBeforeCodTax
     * The delivery fee is ALREADY inside `payableBeforeCodTax` (it entered
     * through `beforeDiscounts`), so the door amount is carved OUT of the
     * payable and never added to it, and it is clamped to the payable so a
     * coupon-and-points order that costs less than its own delivery cannot
     * produce a negative "paid by Gini". `shipping.total_iqd` is the fee AS
     * CHARGED — after the waiver and the membership subsidy — so a PRO whose
     * delivery was waived is asked for nothing at the door.
     */
    // A MEMBERSHIP BOUGHT WITH THE ORDER IS OUTSIDE GINI'S PART (owner ruling
    // 2026-11-17 ~10:20): Gini finances the goods; the courier collects the
    // membership charge in cash WITH the delivery fee, and the membership
    // starts once that collection settles the order (orderMembershipSale.ts).
    const { paidIqd: giniPaidIqd, deliveryDueIqd: giniDeliveryDueIqd } = isGiniOrder
      ? giniSplit(payableBeforeCodTax, Math.max(0, shipping.total_iqd - couponDelivery) + membershipIqd)
      : { paidIqd: 0, deliveryDueIqd: 0 };
    // The door amount in its two named parts, so the screen can say «delivery
    // fee X + membership Y» from server figures (never browser arithmetic).
    // The membership is carved first: it is always inside the payable, and a
    // clamp (coupon/points below the fee) can only shrink the delivery part.
    const giniMembershipDueIqd = isGiniOrder ? Math.min(membershipIqd, giniDeliveryDueIqd) : 0;
    const giniDeliveryFeeDueIqd = giniDeliveryDueIqd - giniMembershipDueIqd;

    /**
     * NO COURIER CASH CHARGE ON A GINI ORDER, AND THAT IS A DECISION.
     *
     * `codDeliveryTaxIqd` already answers 0 for this id, because it tests for
     * 'cash' and its two aliases — so today the outcome is right by string
     * matching rather than by intent, and the next id added to that test
     * would change this order's total without anyone meaning to.
     *
     * The rule is charged per COMPLETE 500,000 IQD collected at the door. A
     * Gini order's door amount is a delivery fee — five figures at the very
     * most — so a whole block can never be reached and the honest charge is 0
     * on the arithmetic as well as on the id. «ويظهر المبلغ الذي يدفع عند
     * التوصيل فقط»: the customer is told the fee and pays the fee.
     */
    const dueOnDelivery = isBnpl(input.paymentMethodId)
      ? 0
      : isGiniOrder
        ? giniDeliveryDueIqd
        : payableBeforeCodTax + codTaxIqd;

    /**
     * Priced for EVERY configured method, not just the chosen one. A method
     * the cart cannot use is reported as unavailable rather than priced, so
     * the screen can grey it out instead of quoting a delivery that would be
     * refused at the door.
     */
    const printerCourierOnlyHome = !!pricingCtx.printerServices
      && (!personalActiveOf(pricingCtx.printerServices) || deliveryChooseAtOf(pricingCtx.printerServices) === 'checkout')
      && priced.shippingItems.some((it) => !!it.printer_service);
    const deliveryMethodFees: Array<{
      id: string;
      fee_iqd: number | null;
      available: boolean;
      reason?: 'needs_configuration' | 'governorate_stopped' | 'printer_personal_paused';
      message?: typeof PRINTER_PERSONAL_PAUSED_TEXT;
    }> = (
      settings.checkoutDeliveryMethods as DeliveryMethod[]
    ).map((m) => {
      if (m.id === 'pickup') return { id: m.id, fee_iqd: 0, available: true };
      // Phase 7 follow-up (DECISIONS row 363): a serviced printer goes home (Economy) or is collected. While the
      // owner's list has Personal disabled — or decides the delivery at checkout — any other courier method would
      // be refused at the order (SERVICES_DELIVERY_METHOD), so it is answered here as unavailable, in words, never
      // priced as a card the customer can choose. A cart with no serviced printer, and a list without the two
      // switches, answer exactly as before.
      // «توصيل VIP» (DECISIONS row 386) is the courier upgrade a serviced printer MAY take: its Economy fee plus the extra.
      if (m.id !== 'standard' && m.id !== 'vip' && printerCourierOnlyHome) {
        return { id: m.id, fee_iqd: null, available: false, reason: 'printer_personal_paused' as const, message: PRINTER_PERSONAL_PAUSED_TEXT };
      }
      // The SAME basis the chosen method's own final quote uses, so the
      // card's figure and the summary's figure cannot disagree.
      const q = runQuote(memberMerchandise, undefined, m.id);
      // The same door the chosen method goes through above — asked here as a
      // question instead of thrown as a refusal.
      if (q.delivery_unavailable === 'governorate_stopped') {
        return { id: m.id, fee_iqd: null, available: false, reason: 'governorate_stopped' as const };
      }
      if (q.needs_config.some((n) => n.endsWith(':standard_unavailable'))) return { id: m.id, fee_iqd: null, available: false };
      return q.needs_config.length
        ? { id: m.id, fee_iqd: null, available: false, reason: 'needs_configuration' as const }
        : { id: m.id, fee_iqd: q.total_iqd, available: true };
    });

    const walletVerdict = walletVerdictAt(delivery.id, pointsDiscount);
    return {
      shipping,
      deliveryMethodFees,
      eventFreeDelivery,
      eventFreeDeliveryBasisIqd: memberMerchandise,
      walletFreeDelivery: {
        verdict: walletVerdict,
        // The QUOTE is the authority on what was waived: an eligible order
        // whose PRO/PREMIUM waiver already covered the fee shows the
        // membership, not this rule (PRO/PREMIUM keep precedence).
        applied: shipping.wallet_waiver_iqd > 0,
        waived_iqd: shipping.wallet_waiver_iqd,
        // Would paying the whole order from the wallet, without points, earn
        // it on a method the rule covers? The checkout's hint, nothing more.
        available_with_wallet: walletRuleConfig.methods.some((m) => walletVerdictAt(m, 0, 'wallet').eligible),
      },
      couponId,
      couponTradeIn,
      couponDiscount,
      couponPrimaryAmount,
      couponExtras,
      careOffers,
      couponSnapshot,
      couponLineDiscounts,
      pointsDiscount,
      eligibleMerchandise,
      netEligible,
      pointsEarnPending,
      walletApplied,
      walletUsdCents: finalWalletUsdCents,
      requiredAdvance,
      /**
       * Reported separately from `requiredAdvance` so the checkout screen can
       * say WHY money must be in the wallet. `requiredAdvance` is a max over
       * several rules, and "pay 50,000 in advance for the printer" is a very
       * different sentence from "this payment method is prepaid".
       */
      printerAdvance,
      totalIqd: afterPoints + codTaxIqd,
      dueOnDelivery,
      codTaxIqd,
      codTaxBeforeExemptionIqd,
      codTaxExemptionIqd,
      codTaxExemptionRuleId: codTaxExemptionSource === 'membership' ? taxBenefit.rule_id : null,
      codTaxExemptionSource,
      financedIqd,
      /**
       * §5 — WHAT GINI SETTLED AND WHAT IS LEFT FOR THE DOOR, from the basis
       * that actually won. Both are 0 on every other payment method, and
       * their sum is `payableBeforeCodTax` by construction.
       */
      giniPaidIqd,
      giniDeliveryDueIqd,
      giniDeliveryFeeDueIqd,
      giniMembershipDueIqd,
      /** §19 — everything the order freezes about this membership's effect. */
      benefits: {
        tier: tierStatus.tier,
        tier_active: tierStatus.active,
        resolved_at: benefitNowIso,
        lines: productBenefits.lines,
        byLine: benefitByLine,
        discount_total_iqd: productBenefits.discount_total_iqd,
        line_discount_iqd: lineDiscount,
        unit_discount_iqd: Math.max(0, productBenefits.discount_total_iqd - productBenefits.line_discount_iqd),
        shipping: orderBenefitsAt(shipping.waiver_basis_iqd).shipping,
        tax: taxBenefit,
      },
    };
  };

  let settled = await settle(priced);

  // «مدفوع مقدمًا» means nothing is left to collect at the door. A cash-on-
  // delivery pre-order whose wallet payment settles the WHOLE total is a
  // prepaid order whatever button was pressed, so it is re-priced under the
  // pre-order rule — the cheaper figure, which the wallet still covers — and
  // recorded as prepaid by wallet. payment_method_id stays as sent; the
  // lines' pricing_basis says 'preorder'. A cash order the wallet covers only
  // in part stays COD-priced: money is still collected at the door.
  let prepaidByWallet = false;
  if (isPreorderCart && isCod(input.paymentMethodId) && priced.pricingBasis === 'direct' && settled.dueOnDelivery === 0) {
    priced = prepaidPriced;
    settled = await settle(priced);
    prepaidByWallet = settled.dueOnDelivery === 0;
  }

  let finalBnpl: BnplEligibility | null = null;
  let finalBnplDueAt: string | null = null;
  if (isBnpl(input.paymentMethodId)) {
    if (settled.financedIqd <= 0) throw badRequest('There is no remaining amount to finance', 'BNPL_AMOUNT_TOO_LOW');
    finalBnpl = await bnplEligibility(c.env.DB, user.id, address, settled.financedIqd);
    if (!finalBnpl.eligible) {
      throw badRequest(`BNPL is not available for this amount (${finalBnpl.reason ?? 'NOT_ELIGIBLE'}).`, finalBnpl.reason ?? 'BNPL_NOT_ELIGIBLE');
    }
    finalBnplDueAt = bnplDueAt(new Date().toISOString(), finalBnpl.due_days);
  }

  const priorityDelivery = priorityDeliveryVerdict({
    status: tierStatus,
    atApprovedDefault,
    config: settings.proPriorityDelivery as ProPriorityDeliveryConfig,
    deliveryMethodId: delivery.id,
    shippingType,
    address,
    nowIso: new Date().toISOString(),
  });

  /**
   * «حد الفلامنت الشهري» (owner 2026-11-19; migration 0245): the units of each
   * filament kind this order adds to what the window already holds — by this
   * account, its verified phone, or THIS delivery phone. A printer's kit or
   * add-on line, a gift line and a mystery spool do not count; a bundle's
   * filament component does. The quote reports it as a blocker; the order door
   * refuses it (placeOrder). Nothing is read when the rule is off, the plan is
   * unlimited or the account is an admin.
   */
  const filamentVerdict = await checkFilamentLimits(c.env.DB, {
    config: settings.filamentMonthlyLimits as FilamentLimitsConfig,
    user,
    tierStatus,
    lines: priced.lines
      .filter((l) => l.product_id && !l.kit && !l.addon && !l.gift && !l.mystery_spool)
      .map((l) => ({ product_id: String(l.product_id), qty: l.qty })),
    phones: [(address as { phone?: unknown }).phone],
    // «مهرجان الشتاء» (DECISIONS row 386): `noFilamentLimit` — nothing is limited, no query is spent.
    event: winterEvent,
  });

  const policies = await getRequiredCheckoutPolicies(c.env);

  return {
    filamentLimit: filamentVerdict && filamentVerdict.over.length > 0 ? filamentVerdict : null,
    address,
    delivery,
    payment,
    shippingConfig: configForOrder,
    exchangeRate,
    tierStatus,
    atApprovedDefault,
    proContext,
    shippingType,
    // An estimated line takes the financed ids off the list (0218, §6.1): wallet or cash on delivery.
    allowedPaymentMethods: hasEstimate ? allowedPaymentMethods(shippingType, estimateMethodOptions) : allowedMethods,
    bnpl: hasEstimate ? null : finalBnpl ?? (bnplBase.eligible ? bnplBase : null),
    bnplAmount: settled.financedIqd,
    bnplDueAt: finalBnplDueAt,
    giniEnabled: giniEnabled && !hasEstimate,
    giniPolicy,
    // From `settled`, never recomputed out here: the basis that won is the
    // only one whose figures belong on this order.
    giniPaidIqd: settled.giniPaidIqd,
    giniDeliveryDueIqd: settled.giniDeliveryDueIqd,
    giniDeliveryFeeDueIqd: settled.giniDeliveryFeeDueIqd,
    giniMembershipDueIqd: settled.giniMembershipDueIqd,
    priorityDelivery,
    pricingBasis: priced.pricingBasis,
    codReprices,
    codSurchargeIqd,
    prepaidByWallet,
    printerNoteIqd: printerNoteIqdFrom(settings.printerHomeDeliveryNoteIqd),
    // Already clamped to 1..30 by `normalizedSetting` → `resolveDeliveryDayPolicy`.
    deliveryDayPolicy: settings.deliveryDayPolicy as DeliveryDayPolicy,
    lines: priced.lines,
    compositionSubjects: new Set([...compositionRows.map((r) => String(r.id)), ...offerSubjects]),
    mysteryLines,
    allocate: options.allocate === true,
    productIds: priced.productIds,
    // The stored subtotal is Σ of the order's lines, the membership line (0235) included.
    subtotal: priced.subtotal + membershipIqd,
    merchandise: priced.merchandise,
    membership: orderMembership,
    membershipUnavailable: extras.unavailable,
    shipping: settled.shipping,
    /**
     * WHAT EVERY OTHER DELIVERY METHOD WOULD COST, for the same cart.
     *
     * The checkout screen used to print `method.price_iqd` — the flat rate
     * configured in settings — on every card except the selected one, and the
     * SERVER's figure only on the selected one. For a cart whose fee is
     * per-product and per-quantity («محسوب حسب القطع والكمية») those are
     * different numbers, so selecting a method made its price jump and made
     * the previously-selected one drop back to its base rate. It read as two
     * options swapping prices; it was one real figure and one placeholder.
     *
     * `runQuote` is pure over figures already computed, so pricing all of them
     * costs no extra queries — and it is the SAME function that prices the
     * order, which is what stops the preview and the charge from drifting.
     */
    deliveryMethodFees: settled.deliveryMethodFees,
    isPickup,
    vipOffered,
    // «مهرجان الشتاء»: true only when the event's free delivery reached this order (its minimum met).
    independentFreeDelivery: settled.eventFreeDelivery,
    winterFreeDeliveryBasisIqd: settled.eventFreeDeliveryBasisIqd,
    walletFreeDelivery: settled.walletFreeDelivery,
    couponId: settled.couponId,
    couponTradeIn: settled.couponTradeIn,
    couponDiscount: settled.couponDiscount,
    couponPrimaryAmount: settled.couponPrimaryAmount,
    couponExtras: settled.couponExtras,
    careOffers: settled.careOffers,
    couponSnapshot: settled.couponSnapshot,
    couponLineDiscounts: settled.couponLineDiscounts,
    pointsBalance: available.points_available,
    pointsDiscount: settled.pointsDiscount,
    eligibleMerchandise: settled.eligibleMerchandise,
    netEligible: settled.netEligible,
    pointsRule,
    pointsEarnPending: settled.pointsEarnPending,
    supportSnapshot,
    walletBalanceIqd,
    walletApplied: settled.walletApplied,
    walletUsdCents: settled.walletUsdCents,
    walletLedgerDinars: walletDust.ledger_dinars,
    requiredAdvance: settled.requiredAdvance,
    totalIqd: settled.totalIqd,
    dueOnDelivery: settled.dueOnDelivery,
    codTaxIqd: settled.codTaxIqd,
    codTaxBeforeExemptionIqd: settled.codTaxBeforeExemptionIqd,
    codTaxExemptionIqd: settled.codTaxExemptionIqd,
    codTaxExemptionRuleId: settled.codTaxExemptionRuleId,
    codTaxExemptionSource: settled.codTaxExemptionSource,
    winterEvent,
    benefits: settled.benefits,
    policies,
    printerGiftConfig: settings.printerGiftConfig,
    preorderGiftConfig: settings.preorderGiftConfig,
    estimate: hasEstimate
      ? { lines: [...new Set(priced.lines.filter((l) => l.price_estimate).map((l) => l.cart_item_id))], ordering_paused: !estimateOrdering }
      : null,
    estimateLabelled: priced.lines.some((l) => l.estimate_label === true),
  };
}

export function checkoutInputFrom(body: Record<string, unknown>, requirePayment: boolean): CheckoutInput {
  return {
    addressId: str(body.addressId, 'addressId', { min: 1, max: 60 }),
    deliveryMethodId: str(body.deliveryMethodId, 'deliveryMethodId', { min: 1, max: 60 }),
    paymentMethodId: requirePayment
      ? str(body.paymentMethodId, 'paymentMethodId', { min: 1, max: 60 })
      : str(body.paymentMethodId, 'paymentMethodId', { max: 60, required: false }),
    itemIds: Array.isArray(body.itemIds) ? body.itemIds.map(String).slice(0, 100) : [],
    couponCode: str(body.couponCode, 'couponCode', { max: 60, required: false }),
    usePoints: body.usePoints === true,
    useWallet: body.useWallet === true,
    // Accepted from either field name; resolved server-side and worth exactly
    // 0 IQD to the buyer — it only attributes the order to a supporter.
    supportRef: str(body.supportCode ?? body.supportRef, 'supportCode', { max: 60, required: false }),
    protectedDelivery: body.protectedDelivery === true,
    // A civil day is ten characters; anything longer is not one, and the
    // shape itself is checked against the order's own window below rather
    // than here — this only keeps a megabyte out of the validator.
    requestedDeliveryDate: str(body.requestedDeliveryDate, 'requestedDeliveryDate', { max: 10, required: false }),
    // Six characters is the whole value; the SHAPE is judged in
    // `computeCheckout`, where the payment method is known and a quote is
    // still allowed to answer with a price instead of an error.
    giniOrderNo: str(body.giniOrderNo, 'giniOrderNo', { max: 6, required: false }),
    // 0235: the membership charge the page showed (absent = none shown).
    membershipChargeIqd:
      body.membershipChargeIqd === undefined || body.membershipChargeIqd === null
        ? null
        : int(body.membershipChargeIqd, 'membershipChargeIqd', { min: 0, max: 1_000_000_000 }),
  };
}

// ------------------------------------------------------------------ routes

const ORDER_STATUSES = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];

/**
 * The customer's own orders, newest first, one page at a time.
 *
 *   ?status=   one legacy status, or several comma-separated
 *              (`confirmed,processing` is the "to ship" view) — an unknown
 *              value yields an empty page, as the single-status filter always
 *              did, never the whole list.
 *   ?limit=    page size, default 20, at most 50.
 *   ?before=   cursor: the `created_at` of the last order already shown.
 *
 * `next_before` is the cursor for the following page and null on the last
 * one. Items for the whole page come from ONE query instead of one per
 * order — the list was the slowest thing on the account screen.
 */
orderRoutes.get('/', async (c) => {
  const user = c.get('user')!;
  const statusRaw = str(c.req.query('status'), 'status', { max: 80, required: false });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 50, def: 20 });
  // The cursor is `created_at|id` of the last order shown, so two orders
  // written in the same millisecond (or legacy rows with second-resolution
  // timestamps) are never skipped at a page boundary. A bare ISO timestamp is
  // still accepted for any client that stored the old cursor.
  const beforeRaw = str(c.req.query('before'), 'before', { max: 120, required: false });
  const sep = beforeRaw.indexOf('|');
  const beforeAt = sep >= 0 ? beforeRaw.slice(0, sep) : beforeRaw;
  const beforeId = sep >= 0 ? beforeRaw.slice(sep + 1) : '';
  if (beforeRaw && (!Number.isFinite(Date.parse(beforeAt)) || (sep >= 0 && !beforeId))) {
    throw badRequest('before must be an ISO timestamp, optionally followed by |<order id>');
  }

  let sql = 'SELECT * FROM orders WHERE user_id = ?';
  const params: unknown[] = [user.id];
  if (statusRaw && statusRaw !== 'All' && statusRaw !== 'null') {
    const wanted = statusRaw
      .toLowerCase()
      .split(',')
      .map((x) => x.trim())
      .filter((x) => ORDER_STATUSES.includes(x));
    // A filter that names no real status matches nothing — the same answer
    // the old `WHERE status = 'bogus'` gave, made explicit.
    if (wanted.length === 0) return c.json({ success: true, orders: [], next_before: null });
    sql += ` AND status IN (${wanted.map(() => '?').join(',')})`;
    params.push(...wanted);
  }
  if (beforeRaw) {
    if (beforeId) {
      // Same ordering as ORDER BY below: newest first, then id descending.
      sql += ' AND (created_at < ? OR (created_at = ? AND id < ?))';
      params.push(beforeAt, beforeAt, beforeId);
    } else {
      sql += ' AND created_at < ?';
      params.push(beforeAt);
    }
  }
  // One row past the page says whether a next page exists, without a COUNT.
  sql += ' ORDER BY created_at DESC, id DESC LIMIT ?';
  params.push(limit + 1);
  const { results: rows } = await c.env.DB.prepare(sql).bind(...params).all<Record<string, unknown>>();
  const hasMore = rows.length > limit;
  const orders = hasMore ? rows.slice(0, limit) : rows;
  const ids = orders.map((o) => String(o.id));

  // One snapshot query for the whole page — the §5 money view is never
  // recomputed per row, and never in the browser.
  const snaps = await getOrderPointsSnapshots(c.env, ids);
  const itemsByOrder = new Map<string, Record<string, unknown>[]>();
  if (ids.length > 0) {
    const { results: items } = await c.env.DB.prepare(
      `${ORDER_ITEMS_SELECT} WHERE oi.order_id IN (${ids.map(() => '?').join(',')}) ORDER BY oi.rowid`
    )
      .bind(...ids)
      .all<Record<string, unknown>>();
    for (const it of items) {
      const key = String(it.order_id);
      const list = itemsByOrder.get(key);
      if (list) list.push(it);
      else itemsByOrder.set(key, [it]);
    }
    // Each estimated line's state (0218), one read for the page: the card's «بانتظار تأكيد السعر النهائي».
    await attachEstimateStates(c.env.DB, items);
  }
  const mysteryView = await mysteryViewFor(c.env.DB, ids, 'customer', langOf(c));
  // One read for the page's stores (A6): «طلبك من {store}» on each merchant order.
  const stores = await storesForOrders(c.env.DB, c.env, orders);
  const out = orders.map((o) => {
    const items = itemsByOrder.get(String(o.id)) ?? [];
    return { ...orderPublic(o, items, snaps.get(String(o.id)), mysteryView), item_count: itemCount(items), store: orderStore(o, stores) };
  });
  return c.json({
    success: true,
    orders: out,
    next_before: hasMore ? `${String(orders[orders.length - 1].created_at)}|${String(orders[orders.length - 1].id)}` : null,
  });
});

orderRoutes.get('/counts', async (c) => {
  const user = c.get('user')!;
  const { results } = await c.env.DB.prepare(
    'SELECT status, COUNT(*) AS n FROM orders WHERE user_id = ? GROUP BY status'
  )
    .bind(user.id)
    .all<{ status: string; n: number }>();
  const counts: Record<string, number> = {};
  for (const r of results) counts[r.status] = r.n;
  return c.json({ success: true, counts });
});

/**
 * Server-authoritative pre-checkout quote (§6.3): the full money breakdown
 * for the CURRENT cart/address/method selection — per-line resolver
 * breakdowns, the shipping quote with human-readable reasons and honest
 * needs_config flags, points/wallet previews and the required policy list.
 * Read-only: nothing is reserved, charged or recorded.
 */
/**
 * THE QUOTE'S LINES — ONE PER CART LINE, WITH A BUNDLE'S PARTS NESTED (§6.3).
 *
 * `POST /api/orders/quote` never touches `order_items`, so the audit of every
 * `ORDER_ITEMS_SELECT` consumer misses it — and `priceLines` pushes one
 * component `ComputedLine` per component into this same array, each carrying
 * the PARENT's `cart_item_id`. The checkout screen maps `quote.lines` 1:1 with
 * `key={l.cart_item_id}`, so a four-component bundle would render the bundle
 * plus four extra 0 IQD rows under four duplicate React keys, naming the member
 * products, on the last screen before payment.
 *
 * `is_printer` is carried up onto the parent by `priceCompositionLine`, so the
 * printer delivery note still fires for a printer bought inside a bundle.
 */
function quoteLines(lines: ComputedLine[]) {
  const children = new Map<string, ComputedLine[]>();
  for (const l of lines) {
    if (!l.bundle_parent_item_id) continue;
    const arr = children.get(l.bundle_parent_item_id);
    if (arr) arr.push(l);
    else children.set(l.bundle_parent_item_id, [l]);
  }
  return lines
    .filter((l) => !l.bundle_parent_item_id)
    .map((l) => {
      const kids = children.get(l.id) ?? [];
      return {
        cart_item_id: l.cart_item_id,
        product_id: l.product_id,
        /** A mystery line says how many spools and nothing else — the quote is
         *  a CUSTOMER payload and §8.2 row 20 puts it on the leak list. */
        ...(kids.some((k) => k.mystery_spool) ? { mystery: { revealed: false, spools: kids.length } } : {}),
        name: l.name,
        name_ar: l.name_ar,
        image: l.image,
        variant: l.variant,
        ...(l.color_tag !== undefined ? { color_tag: l.color_tag, options_label: l.options_label ?? '' } : {}),
        qty: l.qty,
        unit_price_iqd: l.unit,
        line_total_iqd: l.line,
        // The line in the shop's dollars (DECISIONS row 248): only while the unit charged IS the
        // breakdown's unit (never a gift's 0 or a bundle's own figure), exact cents × quantity.
        ...(!l.gift && isUsdCents(l.breakdown?.unit_subtotal_usd_cents) && l.unit === l.breakdown.unit_subtotal_iqd && l.line === l.unit * l.qty
          ? { unit_price_usd_cents: l.breakdown.unit_subtotal_usd_cents, line_total_usd_cents: l.breakdown.unit_subtotal_usd_cents * l.qty }
          : {}),
        is_printer: l.is_printer,
        breakdown: l.breakdown,
        // «سعر تقديري» (0218): this line is at an estimated pre-order price — a label, never a figure.
        ...(l.price_estimate ? { price_estimate: true as const } : {}),
        // A live offer that lowered this line (docs/ux/PRODUCT-DISCOUNT.md §8.1, §8.5): the struck UNIT
        // before price and its «−N٪», beside the bundle's two figures — IQD only.
        ...(l.breakdown && typeof l.breakdown.offer_before_iqd === 'number'
          ? { offer_before_iqd: l.breakdown.offer_before_iqd, offer_saving_percent: l.breakdown.offer_saving_percent }
          : {}),
        // …and in the shop's dollars, only as the pair the breakdown carries (DECISIONS row 248).
        ...(l.breakdown && typeof l.breakdown.offer_before_iqd === 'number' && isUsdCents(l.breakdown.offer_before_usd_cents)
          ? { offer_before_usd_cents: l.breakdown.offer_before_usd_cents, offer_saving_percent_usd: l.breakdown.offer_saving_percent_usd ?? null }
          : {}),
        // A gift (0175): 0 IQD, with what it is worth and which gift it is.
        ...(l.gift ? { kind: 'gift' as const, is_gift: true, gift: { id: l.gift.gift_id, level: l.gift.level, value_iqd: l.gift.value_iqd } } : {}),
        // 0235: a filament-kit line of the printer line `printer_cart_item_id`.
        ...(l.kit ? { kit_line: { printer_cart_item_id: l.kit.parent_cart_item_id, kit_id: l.kit.kit_id, qty_per_printer: l.kit.unit_qty, color_mode: l.kit_color_mode ?? 'fixed', ...printerDiscountView(l.printer_discount ?? null) } } : {}),
        // 0242: a printer add-on line of the printer line `printer_cart_item_id`.
        ...(l.addon ? { addon_line: { printer_cart_item_id: l.addon.parent_cart_item_id, addon_id: l.addon.addon_id, qty_per_printer: l.addon.unit_qty, color_mode: l.kit_color_mode ?? 'fixed', ...printerDiscountView(l.printer_discount ?? null) } } : {}),
        ...(kids.length
          ? {
              // The two figures the disclosure struck through and badged. On
              // the QUOTE's basis, beside the quote's own line total.
              component_total_iqd: l.composition_total_iqd ?? null,
              saving_percent: l.composition_saving_percent ?? null,
              /** The bundle's parts, for the checkout's expandable disclosure.
               *  Never a top-level line, never a second price. */
              included: kids.map((k) => ({
                // THE DRAWN PRODUCT IS NOT PUBLISHED HERE (§8.2 row 20). The
                // spool's `ComputedLine.product_id` carries the real product
                // because `planInventory` needs it; the quote is the customer's
                // last screen before payment and gets the same NULL the
                // `order_items` row will be written with.
                product_id: k.mystery_spool ? null : k.product_id,
                name: k.name,
                name_ar: k.name_ar,
                image: k.image,
                variant: k.variant,
                qty: k.qty,
                value_iqd: k.component_value_iqd ?? 0,
              })),
            }
          : {}),
      };
    });
}

orderRoutes.post('/quote', async (c) => {
  await rateLimit(c, 'order_quote', 60, 300);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const input = checkoutInputFrom(body, false);
  // READ-ONLY: `allocate: false` — the quote prices and reports availability,
  // and nothing is drawn and nothing is written (§7.4).
  const comp = await computeCheckout(c, user, input, { allocate: false });
  // Meta Conversions API: InitiateCheckout, once per customer, cart and day, after the response.
  queueMetaInitiateCheckout(c, user, comp);
  return c.json({ success: true, quote: quotePayload(comp, input) });
});

/**
 * THE QUOTE'S BODY — what `POST /api/orders/quote` answers with, and the FRESH
 * quote a refused estimate checkout carries back (409 PRICE_ESTIMATE_ACK_REQUIRED,
 * docs/SMART_PRICING.md §6.2), so a tab that missed the estimate notice
 * re-renders from the server's own answer instead of guessing. Pure over the
 * computation: it reads and writes nothing.
 */
function quotePayload(comp: CheckoutComputation, input: CheckoutInput) {
  const blockers: string[] = [];
  if (comp.shipping.needs_config.length > 0) blockers.push('SHIPPING_NEEDS_CONFIG');
  /**
   * AN ADVANCE THE WALLET CANNOT COVER IS A BLOCKER, and it was not one.
   *
   * `can_checkout` is the server's answer to "may this be bought?", and
   * src/pages/Checkout.tsx's own header calls it "the last word". It was not:
   * a cart with a printer going to a home address requires 50,000 IQD in the
   * Levo wallet (`printerHomeDeliveryAdvanceIqd`), and the quote answered
   * `can_checkout: true` for a cart its own order door then refused with 400
   * INSUFFICIENT_BALANCE. The client had to re-derive the verdict from
   * `wallet.required_advance_iqd` to get it right, which is the second
   * implementation this field exists to remove.
   *
   * The INSUFFICIENT_BALANCE throw below is gated on `options.allocate`, so
   * the QUOTE never threw for this — it priced happily and said yes. Now it
   * prices happily and says no, which is what a preview that refuses nothing
   * but reports everything is supposed to do.
   */
  if (comp.requiredAdvance > comp.walletApplied) blockers.push('ADVANCE_NOT_COVERED');
  // «سعر تقديري» (0218): the owner paused ordering at estimated prices — the order door refuses it too.
  if (comp.estimate?.ordering_paused) blockers.push('PRICE_ESTIMATE_ORDERING_PAUSED');
  // «حد الفلامنت الشهري» (0245): the order door refuses it too (FILAMENT_LIMIT).
  if (comp.filamentLimit) blockers.push('FILAMENT_LIMIT');

  return {
      /**
       * THE PRICE AUTHORITY for the checkout screen. The cart prices a
       * pre-order line as prepaid; these lines are priced for the payment
       * method actually chosen, so the summary must render them — not the
       * cart's numbers — the moment a quote exists.
       */
      lines: quoteLines(comp.lines),
      merchandise_iqd: comp.merchandise,
      subtotal_iqd: comp.subtotal,
      // Phase 4: the owner's printer discounts this order's unit prices already hold (Σ per unit × qty).
      // Report-only — it is inside `subtotal_iqd`, never subtracted again.
      printer_discount_iqd: comp.lines.reduce((s, l) => s + (l.printer_discount ? l.printer_discount.discount_unit_iqd * l.qty : 0), 0),
      /**
       * 0235: the membership bought with this order — its own line, inside
       * `subtotal_iqd` and `total_iqd`, outside every coupon, points, benefit
       * and free-delivery basis. POST /api/orders sends `membershipChargeIqd`
       * = `membership.charge_iqd`; a different live figure is refused
       * (409 MEMBERSHIP_PRICE_CHANGED). It starts when the order is delivered
       * and fully paid, and is never refunded once it started.
       */
      membership: comp.membership
        ? { ...comp.membership.payload, printer_cart_item_id: comp.membership.printer_cart_item_id, refundable_after_activation: false }
        : comp.membershipUnavailable
          ? { ...comp.membershipUnavailable, refundable_after_activation: false }
          : null,
      /** §1: the journey this cart is on — unchanged by how it is paid. */
      shipping_type: comp.shippingType,
      /** The payment ids the storefront may offer for this cart. */
      allowed_payment_methods: comp.allowedPaymentMethods,
      bnpl: comp.bnpl
        ? {
            eligible: comp.bnpl.eligible,
            available_iqd: comp.bnpl.available_iqd,
            outstanding_iqd: comp.bnpl.outstanding_iqd,
            financed_iqd: comp.bnplAmount,
            due_at: comp.bnplDueAt,
          }
        : { eligible: false },
      /**
       * «أقساط عبر تطبيق جني» as this cart sees it.
       *
       * `paid_iqd` and `delivery_due_iqd` always sum to the payable, so the
       * screen can print «يُدفع عند الاستلام: كلفة التوصيل فقط» from the
       * server's own arithmetic instead of subtracting one figure from
       * another and arriving at a different number. They are 0 unless the
       * customer has actually chosen Gini — a preview of another method must
       * not show a door amount that method will not charge.
       */
      gini: {
        available: comp.giniEnabled,
        selected: comp.giniPaidIqd > 0 || comp.giniDeliveryDueIqd > 0,
        paid_iqd: comp.giniPaidIqd,
        delivery_due_iqd: comp.giniDeliveryDueIqd,
        // Its two parts (sum = delivery_due_iqd): the delivery fee and the
        // membership bought with the order, both collected in cash at the door.
        delivery_fee_due_iqd: comp.giniDeliveryFeeDueIqd,
        membership_due_iqd: comp.giniMembershipDueIqd,
        conditions: comp.giniPolicy.conditions,
        app_url: comp.giniPolicy.app_url,
        hold_hours: comp.giniPolicy.hold_hours,
      },
      priority_delivery: comp.priorityDelivery,
      /** 'direct' when the lines were priced by the direct-sale rule (a direct
       *  cart, or a pre-order cart paid cash on delivery); 'preorder' when the
       *  transport commission applies. */
      pricing_basis: comp.pricingBasis,
      /**
       * Does cash on delivery change a single dinar on THIS cart? False on a
       * direct cart, on a pre-order cart whose lines carry no direct premium
       * (the commission stays either way), and for a customer exempt from the
       * premium. The screen explains the cash rule only when this is true.
       */
      cod_reprices: comp.codReprices,
      cod_surcharge_iqd: comp.codSurchargeIqd,
      /**
       * A cash order the wallet settled in full was re-priced as the PREPAID
       * pre-order it is (nothing is collected at the door), so the lines
       * above carry the pre-order figure. The screen says so.
       */
      prepaid_by_wallet: comp.prepaidByWallet,
      /**
       * Informational notes, never part of any total. The printer note is
       * echoed only when a line is a printer AND a home delivery is requested
       * (no note for store pickup) AND the owner has an amount configured.
       *
       * AND NOT ON A GINI ORDER — «بدون طلب ٥٠ الف للطابعه». The note's own
       * sentence is «يدفع 50,000 د.ع مقدماً», and on a Gini printer nothing
       * will be asked for: the machine was paid for inside the app and
       * `requiredAdvance` is 0. Printing the note anyway would put a figure on
       * the screen that no step of this checkout ever collects, which is the
       * exact failure the advance was made enforceable to end.
       */
      notes: {
        // «مهرجان الشتاء» — noPrinterAdvance (DECISIONS row 386): nothing is asked, so nothing is announced.
        printer_home_delivery_iqd:
          !comp.isPickup && !isGini(input.paymentMethodId) && !eventPerk(comp.winterEvent, 'noPrinterAdvance') && comp.lines.some((l) => l.is_printer)
            ? comp.printerNoteIqd
            : null,
        // …and what the event waived in its place (owner, 2026-12-05): the screen strikes it in ice, then «مجاني».
        printer_home_delivery_waived_iqd:
          !comp.isPickup && !isGini(input.paymentMethodId) && eventPerk(comp.winterEvent, 'noPrinterAdvance') && comp.lines.some((l) => l.is_printer)
            ? comp.printerNoteIqd
            : null,
      },
      /**
       * «مهرجان الشتاء» (DECISIONS row 386) as this quote was priced with it: null with no event, else the
       * perks in force — the screen labels a 0 delivery fee «توصيل مجاني — مهرجان الشتاء» and a waived
       * courier tax from this, never from its own clock.
       */
      winter_event: comp.winterEvent
        ? {
            active: true as const,
            starts_at: comp.winterEvent.starts_at,
            ends_at: comp.winterEvent.ends_at,
            perks: comp.winterEvent.perks,
            // The free-delivery minimum (owner, 2026-12-05): what it is, the subtotal it was judged on, whether
            // this order reached it, and how much more would — the cart bar and the checkout read these.
            free_delivery_min_iqd: comp.winterEvent.freeDeliveryMinIqd,
            free_delivery_basis_iqd: comp.winterFreeDeliveryBasisIqd,
            free_delivery_applies: comp.independentFreeDelivery,
            free_delivery_short_iqd: comp.winterEvent.perks.freeHomeDelivery
              ? Math.max(0, comp.winterEvent.freeDeliveryMinIqd - comp.winterFreeDeliveryBasisIqd)
              : 0,
          }
        : null,
      shipping: comp.shipping,
      /** The part of the delivery fee a delivery code may take: all of it but a printer's
       *  Personal delivery (never discounted, DECISIONS row 339) — what the code preview is checked on. */
      coupon_delivery_iqd: couponDeliveryBase(comp.shipping),
      /** Every method's real fee for this cart — so the screen prints a true
       *  figure on every card before the customer has chosen anything. */
      delivery_method_fees: comp.deliveryMethodFees,
      is_pickup: comp.isPickup,
      // Phase 6: present only when a printer in this cart is set to «collect from the warehouse» — the page
      // preselects / requires the store's pickup method; the order is refused otherwise (SERVICES_PICKUP_METHOD).
      ...(comp.lines.some((l) => l.printer_pickup === true)
        ? {
            printer_pickup: {
              required: true as const,
              satisfied: comp.isPickup,
              delivery_method_id: 'pickup' as const,
              cart_item_ids: comp.lines.filter((l) => l.printer_pickup === true).map((l) => String(l.cart_item_id ?? '')),
            },
          }
        : {}),
      // Phase 7 (DECISIONS row 363): present only when a serviced printer's delivery is decided HERE — the page
      // names the home method «توصيل إلى المنزل» and asks for nothing else; `delivery` is what this quote recorded.
      ...(comp.lines.some((l) => l.printer_delivery_at_checkout === true)
        ? {
            printer_delivery: {
              choose_at: 'checkout' as const,
              // «توصيل VIP» (DECISIONS row 386): the printer rides the order's VIP delivery.
              delivery: comp.isPickup ? ('pickup' as const) : comp.delivery.id === 'vip' ? ('vip' as const) : ('economy' as const),
              cart_item_ids: comp.lines.filter((l) => l.printer_delivery_at_checkout === true).map((l) => String(l.cart_item_id ?? '')),
            },
          }
        : {}),
      /**
       * Whether the protected-delivery add-on can be offered at all, and what
       * it costs THIS customer. The fee is quoted even when the toggle is off,
       * because "protect my parcel for 4,000 IQD" is a decision the customer
       * makes from the price — and `waived` is how an eligible PRO learns the
       * answer is free rather than being shown a fee it will never pay.
       */
      protected_delivery: {
        available: comp.shippingConfig.protected_iqd !== null && !comp.isPickup && !comp.vipOffered,
        selected: input.protectedDelivery && !comp.isPickup && !comp.vipOffered,
        fee_iqd: comp.shippingConfig.protected_iqd,
        waived: comp.shipping.components.some((k) => k.kind === 'protected' && k.waived),
      },
      coupon: comp.couponSnapshot ? safeParse(comp.couponSnapshot, null) : null,
      // Phase 5 (DECISIONS row 358): the Levo Care part offers applied by themselves — already inside the
      // totals and inside `coupon.discount_iqd`; named here so the screen can say «خصم ليفو كير».
      care_offers: comp.careOffers.map((o) => ({
        grant_id: o.grant_id, claim_id: o.claim_id, product_id: o.product_id, cart_item_id: o.cart_item_id,
        discount_pct: o.discount_pct, discount_iqd: o.discount_iqd, expires_at: o.expires_at,
      })),
      care_offer_discount_iqd: comp.careOffers.reduce((s, o) => s + o.discount_iqd, 0),
      // §5 unified snapshot, preview edition: the eligible basis the cap and
      // the accrual both come from is shown, so the customer sees WHY the
      // discount is what it is before committing.
      points: {
        balance: comp.pointsBalance,          // spendable only — pending is excluded
        applied_iqd: comp.pointsDiscount,     // 1 point = exactly 1 IQD
        eligible_merchandise_iqd: comp.eligibleMerchandise, // the redemption cap
        earn_eligible_iqd: comp.netEligible,  // accrual basis after discounts + points
        earn_pending: comp.pointsEarnPending, // pending at purchase, released after 7 days + settlement
        iqd_per_point: comp.pointsRule.iqd_per_point,
        rule_version: comp.pointsRule.version,
        hold_days: 7,
      },
      // Attribution only: this code supports a user and changes no price.
      support: comp.supportSnapshot
        ? {
            referrer_username: comp.supportSnapshot.referrer_username,
            ref: comp.supportSnapshot.ref,
            discount_iqd: 0,
          }
        : null,
      wallet: {
        balance_iqd: comp.walletBalanceIqd,
        applied_iqd: comp.walletApplied,
        required_advance_iqd: comp.requiredAdvance,
      },
      merchandise_after_coupon_iqd: comp.eligibleMerchandise,
      total_iqd: comp.totalIqd,
      cod_tax_iqd: comp.codTaxIqd,
      /**
       * §11 / §14 — THE CASH-ON-DELIVERY TAX, AND ITS EXEMPTION, AS TWO
       * NUMBERS.
       *
       * The screen shows both: «ضريبة الدفع عند الاستلام 12,000» and
       * «إعفاء عضوية PRO −12,000». A single zero would be cheaper to render
       * and would tell the customer nothing about what their membership just
       * did for them — and would leave a courier's cash sheet with nothing to
       * reconcile against.
       */
      cod_tax_before_exemption_iqd: comp.codTaxBeforeExemptionIqd,
      cod_tax_exemption_iqd: comp.codTaxExemptionIqd,
      /**
       * §11 — WHAT THE MEMBERSHIP IS WORTH ON THIS ORDER, itemised.
       *
       * `discount_total_iqd` is the whole saving on merchandise: the part
       * already inside the line prices above plus `order_discount_iqd`, which
       * is deducted after the subtotal the way a coupon is. Naming them apart
       * is what lets the screen show a summary that adds up.
       */
      membership_benefits: {
        tier: comp.benefits.tier,
        active: comp.benefits.tier_active,
        discount_total_iqd: comp.benefits.discount_total_iqd,
        unit_discount_iqd: comp.benefits.unit_discount_iqd,
        order_discount_iqd: comp.benefits.line_discount_iqd,
        lines: comp.benefits.lines,
        shipping: {
          ...comp.benefits.shipping,
          fee_before_benefit_iqd: comp.shipping.total_before_waiver_iqd,
          fee_paid_iqd: comp.shipping.total_iqd,
          subsidy_iqd: comp.shipping.membership_subsidy_iqd,
          subsidy_capped: comp.shipping.membership_subsidy_capped,
        },
        cod_tax: {
          rule_id: comp.codTaxExemptionRuleId,
          exempt: comp.benefits.tax.cod_exempt,
          before_exemption_iqd: comp.codTaxBeforeExemptionIqd,
          exemption_iqd: comp.codTaxExemptionIqd,
          charged_iqd: comp.codTaxIqd,
          // 'membership' | 'winter_event' | null — who waived it (DECISIONS row 386).
          exemption_source: comp.codTaxExemptionSource,
        },
      },
      /**
       * «توصيل عادي مجاني — للدفع الكامل من محفظة Levo»: whether THIS quote's
       * delivery was waived by the wallet rule and, when it was not, whether
       * paying the whole order from the wallet would earn it.
       */
      wallet_free_delivery: walletFreeDeliveryPublic(comp.walletFreeDelivery),
      due_on_delivery_iqd: comp.dueOnDelivery,
      tier: {
        tier: comp.tierStatus.tier,
        active: comp.tierStatus.active,
        at_approved_default_address: comp.atApprovedDefault,
        pro_benefits_context: comp.proContext,
      },
      policies: comp.policies,
      /**
       * «سعر تقديري» (migration 0218; §6.2) — present only when a line is at an
       * estimated price: which cart lines, and the notice version the order's
       * `price_estimate_ack` must equal. The screen shows the notice, the
       * REQUIRED checkbox and «اطلب بالسعر التقديري»; the payment list above
       * already holds only the wallet and cash on delivery.
       */
      ...(comp.estimate
        ? {
            estimate: {
              lines: comp.estimate.lines,
              notice_version: ESTIMATE_NOTICE_VERSION,
              ...(comp.estimate.ordering_paused ? { ordering_paused: true } : {}),
            },
          }
        : {}),
      blockers,
      /** «حد الفلامنت الشهري» (0245): each filament kind over its limit, with the plan that raises it; null when none. */
      filament_limit: comp.filamentLimit ? filamentLimitDetails(comp.filamentLimit) : null,
      can_checkout: blockers.length === 0,
  };
}

orderRoutes.post('/', async (c) => {
  await rateLimit(c, 'checkout', 15, 300);
  const user = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  return placeOrder(c, user, body);
});

/**
 * What a Quick Buy session hands the order door when its 30 minutes end
 * (docs/GIFTS_QUICK_BUY.md §3.4). The order is the ordinary one — the same
 * rows, stock, wallet, finance and notices as a cart checkout — and these are
 * the only differences:
 *
 *   orderId        reserved when the session opened, so two finalisers racing
 *                  collide on orders.id and one rolls back;
 *   source         the session's lines, frozen address, locked prices and the
 *                  money and stock it already holds (CheckoutSource);
 *   before         statements that free the session's hold and reservation,
 *                  placed FIRST in the batch so the order's own spend and
 *                  reservation, further down, see the freed balance and units;
 *   reservedCredit the units `before` frees, credited to the order's plan;
 *   after          the session's flip to `submitted` and its money/stock trail;
 *   policyStatements consent: the versions the customer accepted when they
 *                  switched Quick Buy on, recorded against this order.
 */
export interface QuickBuyOrderHooks {
  sessionId: string;
  orderId: string;
  source: CheckoutSource;
  reservedCredit: ReadonlyMap<string, number>;
  before: D1PreparedStatement[];
  after: (comp: CheckoutComputation) => D1PreparedStatement[];
  policyStatements: (orderId: string) => Promise<D1PreparedStatement[]>;
  /** Refuses — before anything is written — an order the session cannot pay
   *  for out of what it held (D12: never charge more than the hold). */
  guard?: (comp: CheckoutComputation) => void;
}

/**
 * THE ORDER DOOR, as a function: `POST /api/orders` is this behind a rate
 * limit, and Quick Buy's finaliser calls it with `quickBuy` so a session ends
 * as exactly the order a cart would have made — never through a second
 * checkout.
 */
export async function placeOrder(
  c: Context<AppContext>,
  user: SessionUser,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the request body, read field by field below
  body: Record<string, any>,
  quickBuy?: QuickBuyOrderHooks
): Promise<Response> {
  const input = checkoutInputFrom(body, true);
  const idempotencyKey = str(body.idempotencyKey, 'idempotencyKey', { min: 8, max: 80 });

  // Idempotent replay: return the already-created order.
  //
  // Both arms on purpose (0064). `client_idempotency_key` is where every new
  // order stores the key and is unique PER USER; `idempotency_key` is the
  // legacy globally-unique column, still holding every key written before the
  // migration — so a retry that was in flight across the deploy still replays
  // its own order instead of being told it never happened.
  const existing = await c.env.DB.prepare(
    'SELECT id FROM orders WHERE user_id = ?1 AND (client_idempotency_key = ?2 OR idempotency_key = ?2)'
  )
    .bind(user.id, idempotencyKey)
    .first<{ id: string }>();
  if (existing) {
    const data = (await loadOrder(c.env.DB, existing.id))!;
    const inv = await c.env.DB.prepare('SELECT invoice_no FROM invoices WHERE order_id = ? AND revision = 1')
      .bind(existing.id)
      .first<{ invoice_no: string }>();
    const snaps = await getOrderPointsSnapshots(c.env, [existing.id]);
    return c.json({
      success: true,
      order: orderPublic(data.order, data.items, snaps.get(existing.id), await mysteryViewFor(c.env.DB, [existing.id], 'customer', langOf(c))),
      invoice_no: inv?.invoice_no ?? null,
      replay: true,
    });
  }

  const comp = await computeCheckout(c, user, input, { allocate: true, source: quickBuy?.source });
  quickBuy?.guard?.(comp);
  // «حد الفلامنت الشهري» (0245), before anything is written: authoritative here, whatever the page showed.
  if (comp.filamentLimit) throw filamentLimitError(comp.filamentLimit);

  // Phase 6 (DECISIONS row 362): a printer the customer chose to COLLECT FROM THE WAREHOUSE is ordered with the
  // store's pickup method — refused with its own code on any other, before the «never chosen» refusal below
  // (on the standard method such a line has no courier choice, which is exactly that state).
  const collected = comp.lines.filter((l) => l.printer_pickup === true).map((l) => String(l.cart_item_id ?? ''));
  if (collected.length > 0 && !comp.isPickup) {
    throw badRequest(SERVICES_PICKUP_METHOD_MESSAGE, SERVICES_PICKUP_METHOD, {
      cart_item_ids: collected, delivery_method_id: comp.delivery.id, required_delivery_method_id: 'pickup', message: SERVICES_PICKUP_METHOD_TEXT,
    });
  }
  // A printer whose delivery (Economy / Personal) was never chosen is refused
  // with its own code — never defaulted to either (DECISIONS row 339).
  const undecided = comp.shipping.needs_config.find((n) => n.endsWith(':printer_delivery_required'));
  if (undecided) {
    throw badRequest('Choose a delivery option for the printer', 'SERVICES_DELIVERY_REQUIRED', {
      product_id: undecided.split(':')[1] ?? null,
    });
  }
  // Honest blocker (§6.3): an unpriced fee component (printer size mapping /
  // carton fee not configured by the owner yet) can NEVER be silently waived
  // or invented — the order cannot complete until the owner configures it.
  if (comp.shipping.needs_config.length > 0) {
    throw badRequest(
      'Delivery fees for part of this order are not configured yet (printer/carton delivery mapping). Please contact support or try again later.',
      'SHIPPING_NEEDS_CONFIG'
    );
  }

  /**
   * «اطلب بالسعر التقديري» (migration 0218; docs/SMART_PRICING.md §6.1–6.2),
   * before anything is written:
   *   - the owner's emergency brake refuses every estimated line;
   *   - the buyer must have acknowledged THIS notice: `price_estimate_ack`
   *     equals ESTIMATE_NOTICE_VERSION, never a bare boolean — a tab on an
   *     older bundle, or one showing older words, is answered with the fresh
   *     quote to render (Quick Buy's finaliser carries no acknowledgement, so
   *     an estimated SKU cannot be ordered through it either).
   */
  if (comp.estimate) {
    if (comp.estimate.ordering_paused) {
      throw new HttpError(409, estimateServerMessage('PRICE_ESTIMATE_ORDERING_PAUSED'), 'PRICE_ESTIMATE_ORDERING_PAUSED', {
        lines: comp.estimate.lines,
      });
    }
    if (body.price_estimate_ack !== ESTIMATE_NOTICE_VERSION) {
      throw new HttpError(409, estimateServerMessage('PRICE_ESTIMATE_ACK_REQUIRED'), 'PRICE_ESTIMATE_ACK_REQUIRED', {
        quote: quotePayload(comp, input),
      });
    }
  }

  /**
   * THE COUPONS TAKE LESS THAN THE SCREEN SAID (0225; DECISIONS row 295). A
   * single code applies or is refused, but a pool just shrinks: one coupon ended
   * while the page was open, or another tab spent it, and the buyer would pay
   * more than they agreed to. `couponDiscountSeen` is the discount on the screen
   * they pressed. They are answered with the fresh quote, nothing is written, and
   * they press again knowing the total. A pool only, and only for less: a tab on
   * an older bundle sends nothing, and more off the order surprises nobody.
   */
  /**
   * THE CARE PART OFFERS ARE NOT WHAT THE SCREEN SHOWED (phase 5 review, 2026-11-18). An offer applies by
   * itself, so one that staff revoked, that ended, or that another tab spent between the quote and this press
   * would simply be absent — and the buyer would pay the full price without a word. The page sends what its
   * quote showed: the offers' ids (`careOffersSeen`) and their total (`careOfferDiscountSeen`). A different set
   * of offers, or less off than shown, is answered 409 CARE_OFFER_CHANGED with the fresh quote; nothing is
   * written and the buyer presses again knowing the total. More off with the same offers surprises nobody.
   * Absent fields (an older page) = no guard, as before.
   */
  const careSeenIds = Array.isArray(body.careOffersSeen) ? [...new Set((body.careOffersSeen as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 50))] : null;
  const careSeenTotal = body.careOfferDiscountSeen === undefined || body.careOfferDiscountSeen === null ? null : Number(body.careOfferDiscountSeen);
  if (careSeenIds !== null || careSeenTotal !== null) {
    const applied = new Set(comp.careOffers.map((o) => o.grant_id));
    const appliedTotal = comp.careOffers.reduce((s, o) => s + o.discount_iqd, 0);
    const sameSet = careSeenIds === null || (careSeenIds.length === applied.size && careSeenIds.every((id) => applied.has(id)));
    const lower = careSeenTotal !== null && Number.isFinite(careSeenTotal) && appliedTotal < careSeenTotal;
    if (!sameSet || lower) {
      const fresh = quotePayload(comp, input);
      throw careRefusal('CARE_OFFER_CHANGED', 409, { care_offers: fresh.care_offers, care_offer_discount_iqd: fresh.care_offer_discount_iqd, quote: fresh });
    }
  }

  const couponSeen = Number(body.couponDiscountSeen);
  if (
    Number.isInteger(couponSeen) &&
    comp.couponDiscount < couponSeen &&
    // An automatic code can disappear entirely between the quote and this press.
    (!input.couponCode || Array.isArray(safeParse<{ pool?: unknown } | null>(comp.couponSnapshot, null)?.pool))
  ) {
    throw new HttpError(409, 'The discount from your coupons changed. Please review the new total and confirm again.', 'COUPON_POOL_CHANGED', {
      quote: quotePayload(comp, input),
    });
  }

  // `CheckoutStarted` (03-EVENTS.md §3.6) — the quote step, keyed on the
  // checkout session (the idempotency key until `checkout_sagas` exists). At
  // most one per session: the outbox's UNIQUE (aggregate_type, aggregate_id,
  // aggregate_seq) enforces it, and a replay is a logged no-op rather than a
  // second event, because this is written on its own and never inside the
  // order's batch.
  if (eventsEnabled(c.env)) {
    await emitFromRequest(
      c,
      CheckoutStartedV1,
      {
        session_id: idempotencyKey,
        user_hash: await dailyUserHash(user.id),
        lines: comp.lines.map((l) => ({ product_id: l.product_id, qty: l.qty })),
        totals: {
          items_iqd: Math.max(0, comp.merchandise),
          delivery_iqd: Math.max(0, comp.shipping.total_iqd),
          discount_iqd: Math.max(0, comp.couponDiscount + comp.pointsDiscount),
          grand_iqd: Math.max(0, comp.totalIqd),
        },
        payment_method: eventPaymentMethod(input.paymentMethodId),
        seller_type: 'platform',
      },
      { aggregateId: idempotencyKey, actorId: user.id, aggregateSeq: 1 }
    );
  }

  const orderId = quickBuy?.orderId ?? newOrderId();
  const now = new Date().toISOString();
  // The cart rule guarantees a single type across the lines, so the first one
  // speaks for the order. Falls back to direct for an order with no transport,
  // which is what "no transport" has always meant.
  const orderShippingType: ShippingType = typeForTransport(
    comp.lines
      .map((l) => safeParse<{ method?: unknown } | null>(l.transport_snapshot, null)?.method)
      .find((m) => m === 'air' || m === 'sea' || m === 'land') ?? ''
  );

  // Versioned-policy consent (§7): required BEFORE anything is written. When
  // no checkout policy is published yet, the list is empty and nothing is
  // required (honest empty — enforcement turns on when the owner publishes).
  const acceptanceList = Array.isArray(body.policyAcceptance)
    ? (body.policyAcceptance as Array<{ key?: unknown; version?: unknown }>).slice(0, 20).map((a) => ({
        key: String(a?.key ?? ''),
        version: Number(a?.version),
      }))
    : undefined;
  // Quick Buy was switched on against these documents by version (§5); its
  // order records THAT consent rather than asking a closed browser for a new one.
  const policyAcceptance = quickBuy
    ? { statements: await quickBuy.policyStatements(orderId) }
    : await preparePolicyAcceptance(c.env, user.id, `order:${orderId}`, acceptanceList, {
        locale: body.policyLocale ?? langOf(c), orderId,
      });

  const shippingTotal = comp.shipping.total_iqd;
  const deliveryWaived = comp.shipping.total_iqd < comp.shipping.total_before_waiver_iqd ? 1 : 0;
  /**
   * The configuration version these figures were computed under. Read at
   * settlement rather than copied per rule so one integer answers "which set
   * of rules produced this order" for every column below at once.
   */
  const benefitVersionId = await currentBenefitVersionId(c.env.DB);
  const benefitSnapshot = JSON.stringify({
    version_id: benefitVersionId,
    tier: comp.benefits.tier,
    tier_active: comp.benefits.tier_active,
    resolved_at: comp.benefits.resolved_at,
    discount_total_iqd: comp.benefits.discount_total_iqd,
    line_discount_iqd: comp.benefits.line_discount_iqd,
    unit_discount_iqd: comp.benefits.unit_discount_iqd,
    lines: comp.benefits.lines,
    shipping: {
      ...comp.benefits.shipping,
      fee_before_benefit_iqd: comp.shipping.total_before_waiver_iqd,
      fee_paid_iqd: shippingTotal,
      subsidy_iqd: comp.shipping.membership_subsidy_iqd,
      subsidy_capped: comp.shipping.membership_subsidy_capped,
      waiver_source: comp.shipping.waiver_source,
      // The 'promotion' that waived it, when it was «مهرجان الشتاء» (DECISIONS row 386).
      ...(comp.independentFreeDelivery && comp.winterEvent ? { promotion: 'winter_event' as const } : {}),
    },
    /**
     * The wallet free-delivery rule as it decided THIS order — which rule,
     * on what subtotal, and what it took off — so a question about a free
     * delivery is answered from the row, whatever the setting says later.
     */
    wallet_free_delivery: {
      applied: comp.walletFreeDelivery.applied,
      waived_iqd: comp.walletFreeDelivery.waived_iqd,
      reason: comp.walletFreeDelivery.verdict.reason,
      rule: comp.walletFreeDelivery.verdict.rule,
      products_subtotal_iqd: comp.walletFreeDelivery.verdict.products_subtotal_iqd,
    },
    cod_tax: {
      rule_id: comp.codTaxExemptionRuleId,
      exempt: comp.benefits.tax.cod_exempt,
      before_exemption_iqd: comp.codTaxBeforeExemptionIqd,
      exemption_iqd: comp.codTaxExemptionIqd,
      charged_iqd: comp.codTaxIqd,
      // Who waived it: a membership rule or «مهرجان الشتاء» (DECISIONS row 386).
      exemption_source: comp.codTaxExemptionSource,
    },
  });
  // WHICH waiver produced the free delivery is recorded apart from the fact of
  // it. The referral waiver that used to set this is withdrawn, so the column
  // now only ever takes a 1 from a promotion the owner adds deliberately — and
  // the rows already carrying a 1 keep explaining the orders they belong to.
  const referralWaived = comp.shipping.waiver_source === 'promotion' ? 1 : 0;
  // PRO preparation/support priority is membership-wide. The 12-hour SLA is
  // narrower and is snapshot separately only where method/address/cart pass.
  const priority = benefits.priorityService(comp.tierStatus) ? 1 : 0;
  const fulfillmentService = comp.priorityDelivery.eligible ? 'pro_priority_12h' : priority ? 'pro_priority' : 'standard';

  // The delivery-method snapshot keeps its original fields (backward
  // compatible) and gains the authoritative shipping quote for transparency.
  const deliverySnapshot = JSON.stringify({
    ...comp.delivery,
    quote: comp.shipping,
    priority_delivery: comp.priorityDelivery,
  });

  /**
   * «PRO + طلب مسبق مدفوع مقدمًا = فلمنت هدية». The rule itself is in
   * worker/lib/entitlements.ts beside every other membership benefit; the
   * checkout only supplies the facts and FREEZES the answer onto the order, so
   * a membership that lapses next month cannot retract a spool already earned
   * — the same reason membership_tier_snapshot is written two lines above.
   */
  const gift = preorderGiftFor({
    config: comp.preorderGiftConfig as PreorderGiftConfig | null,
    proContext: comp.proContext,
    // A GIFT-ONLY order (0175, S8) buys nothing, so it earns no spool: a gift
    // triggers no other reward. One bought line restores it.
    isPreorder: orderShippingType.startsWith('preorder_') && comp.lines.some((l) => !l.gift),
    dueOnDeliveryIqd: comp.dueOnDelivery,
    now,
  });
  const membershipGift = gift ? JSON.stringify(gift) : '';

  /**
   * «يستطيع اختيار وتغيير يوم التوصيل في أي وقت يريد ولكن بحد أقصى أسبوع» —
   * resolved BEFORE the batch, because a day the customer may not have is a
   * refusal, and a refusal must happen before any row is written.
   */
  const deliveryDay = checkoutDeliveryDay(comp, orderShippingType, input.requestedDeliveryDate, now);

  /**
   * «ملاحظه مهمه ... ان الطلب لم يتم تاكيده الا بعد طلب من تطبيق جني وتاكيد
   * مسح باركود الاستلام، وبخلاف ذلك يبقى الطلب معلقا حتى ٢٤ ساعه ويلغي في
   * حال عدم الاستجابة» — the whole Gini contract, as four bound values.
   *
   * The order is created `pending` at `received` like every other order: there
   * is no 'gini_pending' status and there must not be one (migration 0103 says
   * why). `gini_state` is what tells a waiting-for-Gini order apart from a
   * waiting-for-an-admin one, and it is the flag the confirm gate and the
   * sweep both read.
   *
   * THE DEADLINE IS FROZEN HERE. `giniHoldUntil` is computed once, from the
   * policy as this checkout read it, so an owner who changes `hold_hours`
   * tomorrow cannot shorten a window a customer was already promised.
   */
  const isGiniPayment = isGini(input.paymentMethodId);
  const giniState = isGiniPayment ? 'awaiting_receipt' : '';
  const giniHoldUntilIso = isGiniPayment ? giniHoldUntil(now, comp.giniPolicy.hold_hours) : null;
  const giniOrderNo = isGiniPayment ? input.giniOrderNo : '';

  const giftLines = comp.lines.filter((l) => l.gift);
  const giftOnly = giftLines.length > 0 && comp.lines.every((l) => l.gift);
  // 0245: a database before the migration has no `delivery_phone_key` — the order is written without it.
  const ordersHavePhoneKey = (await tableColumns(c.env.DB, 'orders', ['delivery_phone_key']))?.has('delivery_phone_key') === true;
  const stmts = [
    // Quick Buy frees the session's hold and stock FIRST, so the spend and the
    // reservation below see the money and the units it was holding.
    ...(quickBuy?.before ?? []),
    orderInsertStatement(c.env.DB, {
      id: orderId, user_id: user.id, address_snapshot: JSON.stringify(comp.address),
      delivery_method_id: input.deliveryMethodId, delivery_method_snapshot: deliverySnapshot,
      payment_method_id: input.paymentMethodId, subtotal_iqd: comp.subtotal, shipping_iqd: shippingTotal,
      cod_tax_iqd: comp.codTaxIqd, points_discount_iqd: comp.pointsDiscount, wallet_applied_iqd: comp.walletApplied,
      wallet_applied_usd_cents: comp.walletUsdCents, exchange_rate: comp.exchangeRate, total_iqd: comp.totalIqd,
      due_on_delivery_iqd: comp.dueOnDelivery, client_idempotency_key: idempotencyKey,
      membership_tier_snapshot: comp.tierStatus.active ? comp.tierStatus.tier : 'free',
      delivery_waived: deliveryWaived, priority, coupon_snapshot: comp.couponSnapshot,
      // §5: merchandise is stored apart from fees so every screen and the
      // invoice read ONE basis. Support attribution is frozen here and can
      // never be re-pointed after purchase (§3.3) — worth 0 IQD to the buyer.
      merchandise_iqd: comp.merchandise, support_snapshot: comp.supportSnapshot ? JSON.stringify(comp.supportSnapshot) : null,
      // §1: the journey this order is on, frozen at purchase. A direct order
      // moves through five states and a pre-order through fourteen, so the
      // state machine must not have to re-derive the path from lines that can
      // change afterwards. The cart guarantees one type, so the first line
      // speaks for all of them.
      shipping_type: orderShippingType, membership_gift: membershipGift, referral_delivery_waived: referralWaived,
      fulfillment_service: fulfillmentService, priority_due_at: comp.priorityDelivery.due_at,
      bnpl_due_iqd: comp.bnplAmount, bnpl_due_at: comp.bnplDueAt,
      /**
       * §19 / §21 — THE MEMBERSHIP BENEFIT SNAPSHOT.
       *
       * Everything the membership was worth on THIS order, and the id of the
       * configuration version it was worth it under, frozen at this instant.
       * The owner may change a percentage, a threshold or a tax exemption
       * tomorrow; none of it reaches these columns, which is the whole
       * requirement — «تغيير الإعدادات غدًا يجب ألا يغيّر طلب الأمس». Nothing
       * re-reads the live rules to explain an order once this row exists.
       */
      benefit_version_id: benefitVersionId, membership_discount_iqd: comp.benefits.discount_total_iqd,
      shipping_before_benefit_iqd: comp.shipping.total_before_waiver_iqd,
      shipping_benefit_iqd: comp.shipping.total_before_waiver_iqd - shippingTotal,
      cod_tax_before_exemption_iqd: comp.codTaxBeforeExemptionIqd, cod_tax_exemption_iqd: comp.codTaxExemptionIqd,
      benefit_snapshot: benefitSnapshot,
      /**
       * THE DELIVERY DAY, frozen by the same rule as the benefit snapshot
       * above it. `delivery_day_changed_at` and `delivery_day_changes` are
       * deliberately left at their defaults: a choice made AT checkout is the
       * first value, not a change to one, and a support question about an
       * order whose day kept moving must be able to tell those apart.
       */
      delivery_day_schedulable: deliveryDay.schedulable, delivery_day_window_end: deliveryDay.window_end,
      delivery_due_day: deliveryDay.day, delivery_day_source: deliveryDay.source,
      /**
       * IN THE SAME BATCH AS THE ORDER — the four Gini columns are not a
       * follow-up write. `gini_paid_iqd` is what the money view and the
       * invoice read to know the goods were settled, and `gini_state` is what
       * the confirm gate reads before it lets stock be deducted; an order
       * that committed without them is an order whose price is outstanding
       * and whose receipt requirement does not exist. Both are facts about
       * this row, so they land with it or not at all.
       */
      gini_order_no: giniOrderNo, gini_paid_iqd: comp.giniPaidIqd, gini_state: giniState, gini_hold_until: giniHoldUntilIso,
      created_at: now, updated_at: now,
    // D15: a Quick Buy session's order is 'quick_buy' (it carries no gift
    // line); an order whose EVERY line is a gift is a gift order; a mixed one
    // stays 'normal' (the column's default, so nothing is written for it).
    }, {
      ...(quickBuy
        ? { order_kind: 'quick_buy', quick_buy_session_id: quickBuy.sessionId }
        : giftOnly
          ? { order_kind: 'gift' }
          : {}),
      // 0245: the delivery phone's pooling key (the filament limit) — written only where the column exists.
      ...(ordersHavePhoneKey ? { delivery_phone_key: phoneKey((comp.address as { phone?: unknown }).phone) } : {}),
    }),
  ];

  // Foreign-key order association and consent commit or roll back together.
  stmts.push(...policyAcceptance.statements);

  if (comp.bnplAmount > 0 && comp.bnplDueAt) {
    // The database trigger re-checks membership, approval, KYC, address and
    // remaining limit inside this same transaction.
    stmts.push(
      bnplChargeStatement(c.env.DB, {
        userId: user.id,
        orderId,
        amountIqd: comp.bnplAmount,
        dueAt: comp.bnplDueAt,
        createdAt: now,
      })
    );
  }

  if (comp.couponId && comp.couponTradeIn) {
    // A TRADE-IN CREDIT IS SPENT ONLY WHILE IT IS STILL THE REQUEST'S (plan
    // §1.3): a return or a cancel that landed after the checkout read it
    // retired the coupon and released the device, and the order rolls back.
    stmts.push(tradeInCreditFence(c.env.DB, comp.couponId, user.id, await tradeInV2Installed(c.env.DB)));
  }
  if (comp.couponId) {
    // UNIQUE(order_id) makes the redemption idempotent with the order itself.
    // The coupon's per-user and global limits are enforced by a BEFORE INSERT
    // trigger on this table (migration 0049), inside this same transaction —
    // validateCoupon's counts above are advice, this is the decision. A
    // refused redemption aborts the batch and the order with it.
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO coupon_redemptions (id, coupon_id, user_id, order_id, amount_iqd, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(newId('crd'), comp.couponId, user.id, orderId, comp.couponPrimaryAmount, now)
    );
  }
  // The other reward coupons this order spends (0225), and its Levo Care part offers (0243; with or without
  // a code of the order's own): their trigger takes the same decision, inside this same transaction, and
  // answers in the same words, so a coupon spent elsewhere a moment ago rolls the order back.
  for (const extra of comp.couponExtras) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO coupon_redemption_extras (id, coupon_id, user_id, order_id, amount_iqd, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(newId('crx'), extra.coupon_id, user.id, orderId, extra.amount_iqd, now)
    );
  }

  // ONE `offer_redemptions` ROW PER (SUBJECT, ORDER), with `qty` SUMMED across
  // every line of that subject in this order (§1.8, §3.1 step 3) — never one
  // row per line. An order may legitimately hold two lines of one bundle (two
  // different colour choices, §5.1), and a second INSERT would hit
  // `UNIQUE (subject_type, subject_id, order_id)` and abort the batch with a
  // message the catch block does not map: a permanent generic failure on a cart
  // that could never succeed. The read-time count is advice; the BEFORE INSERT
  // trigger on this table is the decision, inside this same transaction.
  const redemptions = new Map<string, number>();
  for (const it of comp.lines) {
    if (it.bundle_parent_item_id) continue; // a component redeems nothing of its own
    // A gift line takes no offer (S8) — not even when a bought line of the same
    // product does, so a gift never spends an offer allowance.
    if (it.gift) continue;
    if (!comp.compositionSubjects.has(it.product_id)) continue;
    redemptions.set(it.product_id, (redemptions.get(it.product_id) ?? 0) + it.qty);
  }
  for (const [productId, qty] of redemptions) {
    stmts.push(offerRedemptionStatement(c.env.DB, subjectOf(productId), user.id, orderId, qty));
  }

  /**
   * «سعر تقديري» — THE RECORD (migration 0218; §6.3). Every estimated line is
   * recorded in THIS batch: the checkout token goes in before the first
   * `order_items` row (T6 refuses a line of a labelled product without it),
   * and the records plus the token's removal follow the last one (T7 accepts
   * a record only here). Each record keeps the SKU, the route's channel, the
   * quantity, the regular unit price the line was sold at and the notice
   * version acknowledged; the line's snapshot gains `estimate: {v}`, which the
   * order read serves as its label. A gift, a bundle part or a mystery spool is
   * never recorded (none is estimated: §8 keeps labelled products out of
   * them) — but a gift of a labelled product still needs the token. An order
   * with no labelled product writes none of this: its batch is what it was.
   */
  const estimateRecords: EstimateCheckoutLine[] = comp.lines
    .filter((it) => it.price_estimate && !it.gift && !it.mystery_spool && !it.bundle_parent_item_id && it.benefit)
    .map((it) => ({
      order_item_id: it.id,
      product_id: it.product_id,
      combo_key: it.price_estimate!.combo_key,
      channel: it.price_estimate!.channel,
      qty: it.qty,
      estimate_unit_iqd: it.benefit!.regular_unit_iqd,
    }));
  const recordedIds = new Set(estimateRecords.map((r) => r.order_item_id));
  const estimateCheckout =
    comp.estimateLabelled || estimateRecords.length > 0
      ? estimateCheckoutStatements(c.env.DB, orderId, estimateRecords, ESTIMATE_NOTICE_VERSION, now)
      : null;
  if (estimateCheckout) stmts.push(...estimateCheckout.before);

  /**
   * OWNER DECISION 6: AN ENGINE-PRICED LINE CARRIES THE ENGINE PRICE AND THE
   * RATE IT WAS BOUGHT AT (migration 0181 §12; ODP §5.1 item 10). Only a line
   * whose regular price is exactly its model's stored engine price gets the six
   * columns; a gift, a bundle component, a mystery spool and every manual-priced
   * line keep the exact INSERT they always had. Feature-detected (no engine
   * tables, no snapshot). Written once, frozen by trigger, never read by
   * accounting — the price protection claim alone reads it.
   */
  const engineBasis = await engineBasisOf(
    c.env.DB,
    comp.lines
      .filter((it) => !it.gift && !it.mystery_spool && !it.bundle_parent_item_id && it.benefit)
      .map((it) => ({
        key: it.id,
        product_id: it.product_id,
        option_id: it.option_id,
        option_value_ids: it.option_value_ids,
        color_id: it.color_id || null,
        pricing_basis: it.pricing_basis,
        route: (safeParse<{ method?: unknown } | null>(it.transport_snapshot, null)?.method as string | undefined) ?? null,
        regular_iqd: it.benefit!.regular_unit_iqd,
      }))
  );

  // V2-6 (addendum A.9 step 1): a V2 line's frozen estimate — the replacement cost of its channel's
  // V2 result — for every line bought (and every gift line), never a legacy number.
  const estimates = await v2EstimateOf(
    c.env.DB,
    comp.lines
      .filter((it) => !it.mystery_spool && !it.bundle_parent_item_id && it.product_id)
      .map((it) => ({
        key: it.id,
        product_id: it.product_id,
        option_id: it.option_id,
        option_value_ids: it.option_value_ids,
        color_id: it.color_id || null,
        pricing_basis: it.pricing_basis,
        route: (safeParse<{ method?: unknown } | null>(it.transport_snapshot, null)?.method as string | undefined) ?? null,
      })),
    await cleanStartInstalled(c.env.DB)
  );

  // 0235: each printer's ORDER line by its cart line, so its kit lines link to it.
  const orderItemByCart = new Map(comp.lines.filter((l) => !l.kit && !l.addon).map((l) => [l.cart_item_id, l.id]));
  for (const it of comp.lines) {
    const basis = engineBasis.get(it.id);
    const estimate = estimates.get(it.id);
    const attachedTo = it.kit?.parent_cart_item_id ?? it.addon?.parent_cart_item_id ?? null;
    const kitParent = attachedTo ? orderItemByCart.get(attachedTo) ?? null : null;
    stmts.push(
      orderItemInsertStatement(c.env.DB, orderId, {
        ...it,
        // A kit line's cart discriminator ('kit:<cart line>') is not an order fact: the order line links to its
        // printer through kit_parent_item_id (review S13).
        ...(it.kit || it.addon ? { shipping_method_id: '' } : {}),
        // §7.7: a MYSTERY SPOOL binds NULL here on purpose — see OrderItemRow.
        // `ComputedLine.product_id` still carries the real product, which is
        // what `planInventory` reserves against below.
        product_id: it.mystery_spool ? null : it.product_id,
        // …and `pricing_snapshot = null`, never the drawn item's ladder
        // (§6.2, §8.2 row 19). The share it was worth is on
        // `component_value_iqd`, offer-derived. A recorded estimate line's
        // snapshot carries the acknowledged notice version (0218, §6.3).
        pricing_snapshot: it.mystery_spool
          ? null
          : recordedIds.has(it.id)
            ? withEstimateSnapshot(it.pricing_snapshot, ESTIMATE_NOTICE_VERSION)
            : it.pricing_snapshot,
        // §19 — WHAT THE MEMBERSHIP TOOK OFF THIS LINE, and under which rule.
        membership_discount_iqd: comp.benefits.byLine.get(it.id)?.total_iqd ?? 0,
        membership_rule_id: comp.benefits.byLine.get(it.id)?.rule_id ?? null,
        // WHAT THE COUPON TOOK OFF THIS LINE (0077's column, first written here).
        // Every reader subtracts it once and takes only the RESIDUAL of the
        // order-level coupon (Services V2 plan, correction 2).
        coupon_discount_iqd: comp.couponLineDiscounts.get(it.id) ?? 0,
      // The two 0175 columns, on a gift line only — and the six 0181 columns on an
      // engine-priced line only; every other line's INSERT is the statement it always was.
      }, withAttachedLink(withServicesSnapshot(it.gift ? { gift_entitlement_id: it.gift.gift_id, gift_order_seq: it.gift.order_seq, ...(estimate ?? {}) } : basis || estimate ? { ...(basis ?? {}), ...(estimate ?? {}) } : undefined, it.services_snapshot ?? null), kitParent, {
        // 0242 (phase 4): the add-on, who picked the colour, and the discount inside the unit price (report-only:
        // discount per unit × qty). A line carrying none of them writes the INSERT it always did.
        kitId: it.kit?.kit_id ?? null,
        addonId: it.addon?.addon_id ?? null,
        colorMode: it.kit_color_mode ?? null,
        discountIqd: it.printer_discount ? it.printer_discount.discount_unit_iqd * it.qty : 0,
      }))
    );
    // The warehouse's work for an enrolled printer, in the order's own batch (0234) —
    // its packing note names the filament kit packed with it (0235).
    stmts.push(...serviceTaskStatements(c.env.DB, orderId, it.id, it.services_snapshot ?? null, now, it.qty, it.services_snapshot ? printerPackingNote(comp.lines, it.cart_item_id) : ''));
    /**
     * THE GIFT IS CONSUMED HERE, IN THE ORDER'S OWN BATCH (0175, D4).
     *
     * One conditional UPDATE whose WHERE is the precondition: this buyer's gift,
     * still redeemed, still at the attempt this checkout priced. The gift fence
     * below counts the flips, and `idx_order_items_gift_line` holds one line per
     * attempt — so of two concurrent checkouts of one gift exactly one commits;
     * the other's WHOLE batch rolls back (no order, no wallet debit, no points,
     * no stock). `order_seq` moves on, so a new order after a cancellation
     * (which returns the gift, trigger `trg_orders_gift_cancelled`) is attempt
     * n + 1.
     */
    if (it.gift) {
      stmts.push(
        c.env.DB.prepare(
          `UPDATE gift_entitlements
              SET state = 'ordered', order_id = ?1, order_item_id = ?2, ordered_at = ?3,
                  order_seq = order_seq + 1, version = version + 1, updated_at = ?3
            WHERE id = ?4 AND user_id = ?5 AND state = 'redeemed' AND order_seq = ?6`
        ).bind(orderId, it.id, now, it.gift.gift_id, user.id, it.gift.order_seq - 1)
      );
      const giftAudit = await auditStatements(c.env.DB, user.id, 'gift.order', it.gift.gift_id, {
        user_id: user.id,
        actor: user.id,
        order_id: orderId,
        order_item_id: it.id,
        level: it.gift.level,
        product_id: it.product_id,
        option_value_ids: it.option_value_ids,
        color_id: it.color_id,
        qty: it.qty,
        value_iqd: it.gift.value_iqd,
        order_seq: it.gift.order_seq,
      });
      stmts.push(...giftAudit.statements);
    }
    // THE ALLOCATION, in the ORDER'S OWN BATCH — never a second batch and
    // never a post-response write. `PRIMARY KEY (order_item_id, spool_index)`
    // is the replay fence: a replay that somehow re-entered this path collides
    // and aborts the whole batch (§7.4).
    if (it.mystery_spool && comp.allocate) {
      stmts.push(
        allocationStatement(c.env.DB, {
          order_item_id: it.id,
          spool_index: it.mystery_spool.spool_index,
          order_id: orderId,
          offer_product_id: String(
            comp.lines.find((l) => l.id === it.bundle_parent_item_id)?.product_id ?? it.product_id
          ),
          pool_id: it.mystery_spool.pool_id,
          candidate: {
            entry_id: it.mystery_spool.pool_entry_id,
            product_id: it.product_id,
            option_value_ids: it.mystery_spool.option_value_ids,
            color_id: it.mystery_spool.color_id,
            family_id: '',
            weight: 0,
            available: null,
            targets: [],
            name_snapshot: it.mystery_spool.name_snapshot,
            image_snapshot: it.mystery_spool.image_snapshot,
            variant_snapshot: it.mystery_spool.variant_snapshot,
          },
          sale_mode: it.mystery_spool.sale_mode as 'direct' | 'preorder',
          seed: it.mystery_spool.seed,
          reveal_stage_snapshot: it.mystery_spool.reveal_stage_snapshot,
          candidates_sha256: it.mystery_spool.candidates_sha256,
        })
      );
    }
    // Stock moves through the inventory ledger AFTER this batch commits (see
    // below): it needs its own idempotency-keyed batch so a retry of the whole
    // checkout is a no-op rather than a second deduction.
  }
  // The estimate records, after their lines exist (T7), and the token's removal (0218, §6.3).
  if (estimateCheckout) stmts.push(...estimateCheckout.after);

  /**
   * THE GIFT FENCE (0175) — the reservation fence's idea, for the gift flips
   * above: each is a conditional UPDATE, and one that matches nothing does not
   * fail a batch. This counts the gifts the batch actually marked `ordered` for
   * this order; a shortfall fires the fence's CHECK and the whole order rolls
   * back. Only an order holding a gift writes it, so every other order's batch
   * is exactly what it was.
   */
  if (giftLines.length > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO order_reservation_fence (order_id, kind, expected, actual)
         SELECT ?1, 'gift', ?2, (SELECT COUNT(*) FROM gift_entitlements WHERE order_id = ?1 AND state = 'ordered')`
      ).bind(orderId, giftLines.length)
    );
  }

  // ONE `mystery_draw_audits` ROW PER LINE (never per spool): the candidate
  // list and the weights the draw actually ran against, so `(seed,
  // candidates, weightedIndex)` reproduces the winner years later. Nothing
  // about a randomised money mechanism can be audited without it.
  if (comp.allocate) {
    for (const [cartItemId, m] of comp.mysteryLines) {
      stmts.push(
        drawAuditStatement(c.env.DB, {
          order_id: orderId,
          offer_product_id: m.ctx.offer_product_id,
          cart_item_id: cartItemId,
          pool_id: m.draw.pool_id,
          canonical: m.draw.canonical,
          sha256: m.draw.candidates_sha256,
        })
      );
    }
  }

  // §4.4 points redemption: RESERVE and COMMIT inside this one batch. There is
  // no window in which the order exists without its spend and none in which
  // points are held without an order — a failed checkout rolls both back
  // together, which IS the release-on-failure path (no orphan reservation can
  // survive). Two concurrent orders cannot double-spend: the ledger amount
  // below is computed against the live balance INSIDE the statement, so the
  // loser's amount goes negative, violates CHECK (amount > 0) and aborts its
  // whole batch — order, stock, wallet and points together.
  if (comp.pointsDiscount > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO points_reservations (id, order_id, user_id, points, eligible_basis_iqd, state, wallet_tx_id, created_at)
         VALUES (?, ?, ?, ?, ?, 'committed', ?, ?)`
      ).bind(
        newId('prs'), orderId, user.id, comp.pointsDiscount, comp.eligibleMerchandise,
        `wtx_ord_${orderId}_pts`, now
      )
    );
    // Conditional amount: goes negative (violating CHECK amount > 0) when the
    // live balance no longer covers it, aborting the batch atomically.
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, ref, created_by, decided_at)
         SELECT ?1, ?2, 'withdrawal', 'POINT',
           CASE WHEN (SELECT COALESCE(SUM(CASE WHEN type='deposit' THEN amount ELSE -amount END),0)
                        FROM wallet_transactions WHERE user_id = ?2 AND currency='POINT' AND status='approved') >= ?3
                THEN ?3 ELSE -1 END,
           'approved', ?4, ?5, 'system', ?6`
      ).bind(`wtx_ord_${orderId}_pts`, user.id, comp.pointsDiscount, `Points used on order ${orderId}`, orderId, now)
    );
  }
  if (comp.walletUsdCents > 0) {
    // Guarded on the SPENDABLE balance (settled minus active holds) — the same
    // number getAvailableBalances showed a moment ago — so money reserved for
    // a withdrawal cannot also pay for this order (see usdSpendStatement).
    stmts.push(
      usdSpendStatement(c.env.DB, {
        txId: `wtx_ord_${orderId}_usd`,
        userId: user.id,
        amountCents: comp.walletUsdCents,
        note: `Wallet payment on order ${orderId}`,
        ref: orderId,
        nowIso: now,
        /**
         * THE DINARS THIS DEBIT WAS QUOTED IN (migration 0108). The order
         * charged `walletApplied` DINARS; the cents above are what that figure
         * floors to. Recording the pair is what makes the balance fall by the
         * figure the customer was shown rather than by its conversion — a
         * wallet filled with 50,000 د.ع and spent on a 50,000 د.ع advance
         * reads zero, not the six-dinar remainder of its own credit.
         *
         * Only when the database can hold it: `readWalletDust` above already
         * probed those columns, so a Worker live ahead of its migration writes
         * the row exactly as it always did instead of aborting a money batch.
         */
        amountIqd: comp.walletLedgerDinars ? comp.walletApplied : null,
        exchangeRateSnapshot: comp.walletLedgerDinars ? comp.exchangeRate : null,
      })
    );
  }

  // §4.3 purchase-points accrual, created PENDING in the SAME transaction that
  // confirms the purchase. purchase_at = `now` — the server instant this batch
  // commits the order (stock reserved, money and points debited). A failed
  // attempt writes nothing, so a cart or an aborted checkout can never start
  // the clock. available_at = purchase_at + 7×24h and never moves afterwards.
  const settledAtPurchase = comp.dueOnDelivery <= 0 && comp.bnplAmount <= 0;
  /**
   * THE AWAIT IS THE POINT. `buildPurchaseAccrualStatements` is synchronous and
   * therefore cannot look up the buyer's subscription, so the plan it returns
   * reports the PRE-multiplier base while the statement it returns writes the
   * multiplied value. Every customer-facing surface reads the ROW and was
   * always right; the `order.create` audit record below reads this plan, and
   * said 750 for a PRO purchase that accrued 1,500.
   *
   * Nobody was short-changed, which is why it survived. But the audit log is
   * where a points dispute is settled — an admin asked why a member holds
   * 1,500 points reads the record of the purchase — and it disagreed with the
   * ledger by a factor of two on every subscriber order. `buildPurchaseAccrual`
   * resolves the tier first, so the plan states what was really written.
   */
  const { statements: accrualStmts, accrual } = await buildPurchaseAccrual(c.env, {
    orderId,
    userId: user.id,
    purchaseAt: now,
    netEligibleIqd: comp.netEligible,
    rule: comp.pointsRule,
    settledAtPurchase,
  });
  stmts.push(...accrualStmts);

  // A FULLY PREPAID ORDER IS PAID THE INSTANT IT EXISTS — its purchase
  // settlement is written in this very batch — so a reveal-at-`'paid'` offer
  // is stamped here rather than waiting for a collection that will never be
  // recorded. It rides after the allocation INSERTs, in the same transaction,
  // so it can never stamp a row that did not commit.
  if (comp.allocate && settledAtPurchase) {
    const stamp = revealStampStatement(c.env.DB, orderId, ['paid'], now);
    if (stamp) stmts.push(stamp);
  }

  // §11.5 settlement ledger: what was actually PREPAID at purchase. A COD
  // balance is recorded as outstanding, never as collected — the order is
  // "paid" only when a collection is recorded later.
  stmts.push(
    ...buildSettlementStatements(c.env, orderId, {
      kind: 'prepaid_at_purchase',
      amountIqd: comp.walletApplied,
      eventKey: 'purchase',
      note: settledAtPurchase
        ? 'Paid in full at purchase'
        : comp.bnplAmount > 0
          ? 'Wallet portion collected; remaining balance financed by BNPL'
          : 'Advance paid at purchase; balance due on delivery',
      recordedBy: 'system',
      settledAt: now,
    })
  );

  /**
   * 0235 — THE MEMBERSHIP BOUGHT WITH THE ORDER: its own order line (no
   * product, no stock, cost 0 — so the sale journal books it as revenue at
   * delivery like any line) and its purchase record, 'pending' until the order
   * is delivered AND fully paid (worker/lib/orderMembershipSale.ts). One
   * waiting purchase per customer: a second one aborts this batch on the
   * unique index and is answered MEMBERSHIP_ORDER_PENDING.
   */
  if (comp.membership) {
    const m = comp.membership;
    const label = `Levo ${tierLabel(m.plan.tier)} — ${m.plan.duration_months} ${m.plan.duration_months === 1 ? 'month' : 'months'}`;
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO order_items (id, order_id, product_id, name_snapshot, image_snapshot, option_snapshot, shipping_method_id,
                                  qty, unit_price_iqd, line_total_iqd, pricing_snapshot, cost_iqd, cost_basis, line_kind)
         VALUES (?, ?, NULL, ?, '', ?, '', 1, ?, ?, ?, 0, 'snapshot', 'membership')`
      ).bind(
        m.order_item_id, orderId, label, m.kind, m.charge_iqd, m.charge_iqd,
        JSON.stringify({ kind: 'membership', plan_id: m.plan.id, tier: m.plan.tier, duration_months: m.plan.duration_months,
          purchase_kind: m.kind, price_iqd: m.price_iqd, credit_iqd: m.credit_iqd, charge_iqd: m.charge_iqd })
      ),
      c.env.DB.prepare(
        `INSERT INTO order_membership_purchases (id, order_id, order_item_id, printer_item_id, user_id, plan_id, tier, duration_months,
           kind, price_iqd, credit_iqd, charge_iqd, base_membership_id, base_expires_at, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
      ).bind(
        `omp_${m.order_item_id}`, orderId, m.order_item_id, orderItemByCart.get(m.printer_cart_item_id) ?? null, user.id, m.plan.id,
        m.plan.tier, m.plan.duration_months, m.kind, m.price_iqd, m.credit_iqd, m.charge_iqd, m.base_membership_id, m.base_expires_at, now, now
      )
    );
  }

  // Remove the purchased lines from the cart. A Quick Buy order never came
  // from the cart, so the customer's cart is left exactly as it was.
  if (!quickBuy) {
    for (const it of comp.lines) {
      stmts.push(c.env.DB.prepare('DELETE FROM cart_items WHERE id = ? AND user_id = ?').bind(it.cart_item_id, user.id));
    }
  }

  // §7 stock: RESERVE and DEDUCT are planned here and appended to THIS batch,
  // so the order and its stock movement commit or roll back together. The
  // ledger's UNIQUE idempotency_key is keyed on the order id, so a retried
  // checkout — the same idempotency key, the same order id — plans zero
  // statements and cannot deduct a second time.
  const stockMoves: StockMove[] = comp.lines
    .filter((it) => it.stock_targets.length > 0)
    .map((it) => ({
      product_id: it.product_id,
      qty: it.qty,
      line_id: it.id,
      targets: it.stock_targets,
      // §8.2 row 10: this move's `InventoryChanged` names the drawn product,
      // as it must, but not the order it belongs to — otherwise one join
      // against `OrderCreated` hands a bus consumer exactly the per-order fact
      // row 9 withheld.
      mystery: !!it.mystery_spool,
    }));
  /** The `InventoryChanged` ids this batch commits, delivered with the order's. */
  const inventoryEventIds: string[] = [];
  let plannedReserveRows = 0;
  if (stockMoves.length > 0) {
    const reservePlan = await planInventory(c.env.DB, stockMoves, {
      kind: 'reserve',
      operationId: orderId,
      orderId,
      actorUserId: user.id,
      reason: 'checkout',
      reservedCredit: quickBuy?.reservedCredit,
    });
    if (reservePlan.rejected.length > 0) {
      throw badRequest(
        'A stock level changed while you were checking out. Please review your cart and try again.',
        'CONFLICT_RETRY'
      );
    }
    // Only a HOLD is taken here. §7 puts the real decrement at confirmation
    // and the return at cancellation, so an order that is never confirmed
    // frees its units instead of permanently consuming them.
    stmts.push(...reservePlan.statements);
    inventoryEventIds.push(...reservePlan.eventIds);
    plannedReserveRows = reservePlan.plannedLedgerRows;
  }
  // THE RESERVATION FENCE (§3.3) — the last inventory statement of the batch,
  // for EVERY order, not only one holding a bundle. `planInventory`'s guards
  // are conditional: one that stops holding between the plan-time read and the
  // commit matches zero rows and the batch still commits, leaving an order
  // whose stock was never held. The fence counts the ledger rows this batch
  // actually wrote and its CHECK rolls everything back — order, wallet spend,
  // points and all — when the count is short. A line with nothing to reserve
  // (a pre-order, an untracked product) fences at expected = 0, which passes.
  stmts.push(reservationFenceStatement(c.env.DB, orderId, 'reserve', plannedReserveRows));

  // `OrderCreated` (03-EVENTS.md §3.7) — the outbox row rides in the ORDER'S
  // OWN BATCH, so the event exists if and only if the order does. References
  // only: no commission, no platform fee, no receivable, no address (its id),
  // no admin note. Returns null while the bus is off, and then this batch is
  // exactly the batch it is today.
  const orderEvent = await outboxStatement(
    c.env.DB,
    OrderCreatedV1,
    {
      order_id: orderId,
      user_id: user.id,
      user_hash: await dailyUserHash(user.id),
      seller_type: 'platform',
      merchant_id: null,
      store_id: null,
      payment_state: comp.bnplAmount > 0 ? 'financed' : comp.walletUsdCents > 0 ? 'authorized' : 'cod',
      // WHAT THE DATABASE WILL HOLD, not what the cart computed (§7.7). The
      // NULL a mystery spool's row is bound with is applied here through the
      // SAME helper the INSERT above uses, so the bus can never publish a
      // drawn product id the `order_items` row does not carry — and the event
      // can never silently vanish, which is what binding a bare null against
      // the old non-nullable `orderItemRef` would have caused.
      items: comp.lines.map((l) => persistedItemRef(l, comp.lines)),
      totals: {
        merchandise_iqd: Math.max(0, comp.merchandise),
        delivery_iqd: Math.max(0, shippingTotal),
        discount_iqd: Math.max(0, comp.couponDiscount + comp.pointsDiscount),
        total_iqd: Math.max(0, comp.totalIqd),
      },
      payment: {
        method: eventPaymentMethod(input.paymentMethodId),
        wallet_usd_cents: Math.max(0, comp.walletUsdCents),
        points: Math.max(0, comp.pointsDiscount),
        cod_iqd: Math.max(0, comp.dueOnDelivery),
        exchange_rate: comp.exchangeRate,
      },
      shipping_type: orderShippingType,
      address_snapshot_ref: String((comp.address as { id?: unknown }).id ?? input.addressId ?? orderId),
      coupon_code: comp.couponId ? String(comp.couponId) : null,
      membership_gift: membershipGift !== '',
      referral_delivery_waived: referralWaived === 1,
      idempotency_key: idempotencyKey,
      created_at: now,
    },
    { aggregateId: orderId, actorId: user.id, aggregateSeq: 1 }
  );
  if (orderEvent) stmts.push(orderEvent.statement);

  try {
    stmts.push(...await planOrderFinanceSnapshot(c.env.DB, orderId, comp.lines.map(l => ({ id: l.id, product_id: l.product_id })), now, comp.walletApplied));
    if (quickBuy) stmts.push(...quickBuy.after(comp));
    await c.env.DB.batch(stmts);
  } catch (e) {
    if (isPolicyAcceptanceConflict(e)) {
      throw badRequest('Policies changed; reload and review them again', 'POLICY_ACCEPTANCE_REQUIRED');
    }
    const msg = e instanceof Error ? e.message : String(e);
    // 0235: another order's membership began waiting between the quote and this batch (one per customer).
    if (msg.includes('UNIQUE') && msg.includes('order_membership_purchases.user_id')) {
      throw orderMembershipPendingRefusal('');
    }
    // The ORDERS key, and nothing else. `inventory_ledger.idempotency_key` is
    // in this very batch (the reservation rows) and is also globally UNIQUE,
    // so a bare `includes('idempotency_key')` catches a concurrent stock loss
    // — which this route deliberately answers with CONFLICT_RETRY — and would
    // report it as key reuse. Both order messages name the table: the legacy
    // column raises `orders.idempotency_key`, the per-user index raises
    // `orders.user_id, orders.client_idempotency_key`.
    if (msg.includes('UNIQUE') && (msg.includes('orders.idempotency_key') || msg.includes('orders.client_idempotency_key'))) {
      const replay = await c.env.DB.prepare(
        'SELECT id FROM orders WHERE user_id = ?1 AND (client_idempotency_key = ?2 OR idempotency_key = ?2)'
      )
        .bind(user.id, idempotencyKey)
        .first<{ id: string }>();
      if (replay) {
        const d = (await loadOrder(c.env.DB, replay.id))!;
        const snaps = await getOrderPointsSnapshots(c.env, [replay.id]);
        return c.json({
          success: true,
          order: orderPublic(d.order, d.items, snaps.get(replay.id), await mysteryViewFor(c.env.DB, [replay.id], 'customer', langOf(c))),
          replay: true,
        });
      }
      // The orders key collided and this user has no such order. Before 0064
      // that meant another account had spent the key and the request fell
      // through to a generic "please try again" it could never escape. It
      // should now be unreachable — which is exactly why it says so out loud
      // instead of hiding in the generic branch.
      throw conflict(
        'This checkout key was already used. Start the checkout again.',
        'IDEMPOTENCY_KEY_REUSED'
      );
    }
    /**
     * A LABEL THAT LANDED AFTER THIS CHECKOUT READ THE PRODUCT (0218, T6): the
     * database refused a line of a now-labelled product sold without the
     * estimate record. Nothing was written. The buyer is answered with the
     * fresh quote — which now carries the estimate notice — so the retry goes
     * through the acknowledgement; anything the fresh read refuses is thrown
     * as itself.
     */
    if (isEstimateCheckoutAbort(e)) {
      const fresh = await computeCheckout(c, user, input, { allocate: false, source: quickBuy?.source });
      if (fresh.estimate) {
        throw new HttpError(409, estimateServerMessage('PRICE_ESTIMATE_ACK_REQUIRED'), 'PRICE_ESTIMATE_ACK_REQUIRED', {
          quote: quotePayload(fresh, input),
        });
      }
      throw badRequest('Order could not be placed: a price changed. Please review your cart and try again.', 'CONFLICT_RETRY');
    }
    if (msg.includes('COUPON_PER_USER_LIMIT')) {
      throw badRequest('Coupon could not be applied (PER_USER_LIMIT_REACHED)', 'PER_USER_LIMIT_REACHED');
    }
    // 0192 (decision 2, «الجهاز أولاً»): the database refuses to spend a trade-in
    // credit before the shop has received the old device — a credit minted on
    // photos before S-P2, or a request whose intake was never recorded.
    if (msg.includes('TRADE_IN_DEVICE_NOT_RECEIVED')) {
      throw new HttpError(409, 'The credit can be used once we receive your old device.', 'TRADE_IN_DEVICE_NOT_RECEIVED');
    }
    // The trade-in request was cancelled (a return, or its owner) after the
    // checkout read it: the same answer a fresh checkout now gives.
    if (comp.couponTradeIn && isTradeInCreditFenceAbort(e)) {
      throw new HttpError(400, 'This trade-in credit applies only to its own new device, bought directly, by its owner.', 'TRADE_IN_COUPON_MISMATCH');
    }
    if (msg.includes('COUPON_GLOBAL_LIMIT')) {
      throw badRequest('Coupon could not be applied (GLOBAL_LIMIT_REACHED)', 'GLOBAL_LIMIT_REACHED');
    }
    // 0191: the limit trigger also refuses a coupon switched off after the
    // checkout read it, and (0077) a personal coupon that is not this buyer's.
    // The same uniform answers a fresh checkout gives (offers B4), never a 500.
    if (msg.includes('COUPON_INACTIVE')) {
      throw badRequest('Coupon could not be applied (INACTIVE)', 'INACTIVE');
    }
    if (msg.includes('COUPON_NOT_YOURS')) {
      throw badRequest('Coupon could not be applied (CODE_NOT_FOUND)', 'CODE_NOT_FOUND');
    }
    // The offer limits of §1.8. The read-time count is advice; this trigger is
    // the decision, and its ABORT rolls the whole checkout back — the same
    // two-layer contract the coupon limits above already follow.
    if (msg.includes('OFFER_PER_USER_LIMIT')) {
      throw badRequest('You have already used this offer the maximum number of times (PER_USER_LIMIT_REACHED)', 'PER_USER_LIMIT_REACHED');
    }
    if (msg.includes('OFFER_GLOBAL_LIMIT')) {
      throw badRequest('This offer has reached its limit (GLOBAL_LIMIT_REACHED)', 'GLOBAL_LIMIT_REACHED');
    }
    for (const [internalCode, publicCode] of [
      ['BNPL_PRO_REQUIRED', 'PRO_REQUIRED'],
      ['BNPL_RESTRICTED', 'BNPL_RESTRICTED'],
      ['BNPL_NOT_APPROVED', 'BNPL_NOT_APPROVED'],
      ['BNPL_IDENTITY_REQUIRED', 'IDENTITY_VERIFICATION_REQUIRED'],
      ['BNPL_APPROVED_ADDRESS_REQUIRED', 'APPROVED_ADDRESS_REQUIRED'],
      ['BNPL_LIMIT_EXCEEDED', 'BNPL_LIMIT_EXCEEDED'],
    ] as const) {
      if (msg.includes(internalCode)) {
        throw badRequest('BNPL eligibility changed. Please review checkout.', publicCode);
      }
    }
    /**
     * A GIFT ANOTHER CHECKOUT CONSUMED FIRST (0175). The gift fence's CHECK or
     * the per-attempt UNIQUE index means this whole order rolled back and
     * consumed nothing. Mapped BEFORE the generic CHECK branch, and only when
     * a gift is really no longer waiting — a stock race on an order that also
     * holds a gift is still CONFLICT_RETRY.
     */
    if (giftLines.length > 0 && (msg.includes('CHECK') || msg.includes('UNIQUE'))) {
      // The per-attempt index named in the error is a gift refusal even when
      // every gift still reads `redeemed` (a line of this attempt already
      // exists): never a generic «try again».
      const giftCode =
        (await giftCheckoutRefusalCode(
          c.env.DB,
          user.id,
          giftLines.map((l) => l.gift!.gift_id),
          new Map(giftLines.map((l) => [l.gift!.gift_id, l.gift!.order_seq]))
        )) ?? (msg.includes('order_items.gift_entitlement_id') ? 'GIFT_NOT_ORDERABLE' : null);
      if (giftCode) {
        throw new HttpError(
          409,
          giftCode === 'GIFT_ALREADY_ORDERED'
            ? 'This gift has already been ordered and cannot be ordered again.'
            : 'The gift cannot be ordered right now. Refresh your gifts page and try again.',
          giftCode
        );
      }
    }
    if (msg.includes('CHECK')) {
      throw badRequest('Order could not be placed: a balance or stock level changed. Please review your cart and try again.', 'CONFLICT_RETRY');
    }
    console.error('Order batch failed', msg);
    /**
     * A DEPLOYMENT AHEAD OF ITS DATABASE IS NOT THE CUSTOMER'S MISTAKE.
     *
     * Everything above this line is a 4xx because the customer can act on it:
     * review the cart, top up, choose another address. A missing table or
     * column is not in that class — no amount of retrying will add a column —
     * and answering "please try again" for it sends the one person who can
     * see the problem away, while the storefront around the checkout still
     * looks perfectly healthy. Migration 0076 produces exactly this state:
     * home, catalogue, cart and quote all answer 200, and not one order can
     * be placed.
     *
     * SERVICE_SETUP says so honestly, and src/components/ui/AsyncStates.tsx
     * renders it as «جزء من المتجر قيد التجهيز — إعادة المحاولة لن تفيد قبل
     * اكتماله». The 503 is deliberate: it is the shop's fault, not the
     * shopper's, and it is temporary.
     */
    if (isSchemaMissing(e)) {
      throw unavailable(
        'Checkout is unavailable while the shop finishes setting up. This is not a problem with your cart.',
        'SERVICE_SETUP'
      );
    }
    throw badRequest('Order could not be placed. Please try again.');
  }

  // Delivered after the response, and only the ids this request just wrote:
  // no lock and no "select everything pending" on the shared database.
  //
  // EVERY id, not only the order's. The same batch committed the reservation's
  // `InventoryChanged` rows; handing the pump one of the two left the stock
  // facts waiting for the cron — the highest-volume event in the system taking
  // up to fifteen minutes while the order event beside it went at once.
  pumpAfter(c.env.DB, [orderEvent?.eventId, ...inventoryEventIds], waitUntilFrom(c));

  // The order takes on its tracking stage the moment it exists. Deliberately
  // AFTER the batch, not inside it: the first stage's successor is manual
  // (an admin confirms), so nothing is scheduled yet and a failure here costs
  // the history row, not the order. Never fatal to a checkout that already
  // committed — reporting "order failed" for an order that exists would be
  // the worse lie.
  try {
    await initOrderStage(c.env, orderId, orderShippingType, now);
  } catch (e) {
    console.error('stage init failed for order', orderId, e);
  }

  await audit(c.env.DB, user.id, 'order.create', orderId, {
    total_iqd: comp.totalIqd, wallet_applied_iqd: comp.walletApplied, points: comp.pointsDiscount,
    payment: input.paymentMethodId, coupon_iqd: comp.couponDiscount,
    // Which availability rule priced the lines, beside the journey they are
    // on: a pre-order paid cash on delivery reads 'direct' + 'preorder_*';
    // one the wallet settled in full reads 'preorder' + prepaid_by_wallet.
    pricing_basis: comp.pricingBasis, shipping_type: orderShippingType,
    prepaid_by_wallet: comp.prepaidByWallet,
    tier: comp.tierStatus.active ? comp.tierStatus.tier : 'free',
    pro_context: comp.proContext, at_approved_default: comp.atApprovedDefault,
    shipping_iqd: shippingTotal, delivery_waived: deliveryWaived,
    cod_tax_iqd: comp.codTaxIqd,
    merchandise_iqd: comp.merchandise, points_eligible_iqd: comp.netEligible,
    points_pending: accrual.points, points_rule: comp.pointsRule.version,
    points_available_at: accrual.available_at, settled_at_purchase: settledAtPurchase,
    bnpl_iqd: comp.bnplAmount, bnpl_due_at: comp.bnplDueAt,
    fulfillment_service: fulfillmentService, priority_due_at: comp.priorityDelivery.due_at,
    support_referrer: comp.supportSnapshot?.referrer_user_id ?? null,
    // 0175: the gifts this order consumed — present only when there are some.
    ...(giftLines.length > 0 ? { gift_ids: giftLines.map((l) => l.gift!.gift_id), order_kind: giftOnly ? 'gift' : 'normal' } : {}),
  });

  // Invoice (§3D): created after the order stands; createInvoiceForOrder
  // NEVER throws — a failed invoice never undoes a valid purchase, and an
  // admin retry can re-issue it (idempotent per order+revision).
  const invoice = await createInvoiceForOrder(c.env, orderId);

  /*
   * THE PRINTER GIFT MEMBERSHIP IS NOT GRANTED HERE ANY MORE. Owner's
   * decision: «الهديه تعطى يدويا وليس تلقائيا».
   *
   * This door was the worse of the two: `milestone: 'paid'` fires the instant
   * the order ROW is written, which for cash on delivery is before a single
   * dinar has been collected — and nothing revoked the membership if the order
   * was then cancelled. A customer could place a printer order, cancel it, and
   * keep a live PRO or PLUS row that every benefit in the shop then honoured.
   * That is the other half of «المستخدم لم يكن مشتركا بالاشتراك البرو وقد حصل
   * على خصم»: by the ledger he WAS subscribed, and nobody had decided it.
   *
   * The gift now goes through a person. `POST /api/memberships/admin/grant`
   * already grants any plan to any account, the admin screen already calls it
   * (src/components/adminMemberships/actions.tsx), and an administrator can
   * see the order before deciding. `grantPrinterGiftIfEligible` stays in
   * worker/lib/membershipOps.ts with its idempotency intact so a manual path
   * can still use it; nothing calls it on a schedule.
   */
  // The CUSTOMER hears about their own order too — email, WhatsApp and
  // Telegram, on whichever of the three can reach them. Until this line the
  // only party told an order existed was the admin group below.
  c.executionCtx.waitUntil(notifyOrderPlaced(c.env, orderId));
  // Meta Conversions API: the Purchase, main site (and Quick Buy) only, after the response.
  queueMetaPurchase(c, user, { id: orderId, totalIqd: comp.totalIqd, exchangeRate: comp.exchangeRate, lines: comp.lines }, { quickBuy: !!quickBuy });
  /**
   * THE GROUP HEARS ABOUT IT IN THE QUEUE THE ORDER ACTUALLY BELONGS TO.
   *
   * This passed the flat literal `'orders'`, and that one word defeated the
   * whole reason the owner split the topic in two. The group has «📝 Orders
   * pre-order» and «📝 Orders direct», never a single «Orders»: while the old
   * `orders` binding survives, every pre-order and every same-day sale piled
   * into one thread; the moment that legacy row goes away the fallback chain
   * (`orders → orders_direct`) files EVERY order as a direct sale. Either way
   * the highest-volume notification on the platform was the one event the
   * split never applied to — a shipment six weeks out sitting in the queue the
   * owner scans for what to print this morning.
   *
   * `orderShippingType` is the value this handler already priced the cart with
   * (line 3326), so the topic cannot disagree with the order; `orderTopic`
   * derives the answer from the shared `isPreorder`, never a second copy of it.
   *
   * `announceAfterResponse` rather than a bare `waitUntil(notifyAdminTopic(…))`:
   * the router reads D1 twice before it reaches Telegram and a D1 error there
   * is a REJECTED promise, not the returned miss this call site assumed — an
   * unhandled rejection riding on the request of a customer who has just paid.
   * The wrapper cannot reject.
   *
   * AND THE TEXT IS NO LONGER WRITTEN HERE. It used to be one English template
   * literal on this line carrying seven facts — a username, a COUNT of items, a
   * total — so the owner learned that an order existed and nothing about what
   * was in it, and opened the admin panel every time to find out. The builder
   * lives in adminTopicRouting.ts beside the routing policy it belongs to, is
   * written in Arabic for the group that reads it, and is fed ONLY values this
   * handler has already computed and validated: `comp.lines` carry the product
   * names, the resolved «option / colour» text and the per-line money, and
   * `comp.address` is the row this checkout already read. Nothing here queries.
   *
   * «الاسم والرقم والعنوان» — the owner's own list for this message. The
   * delivery RECIPIENT (the address's own name), the full phone and the full
   * address, street line included, go to the private admin group; the account
   * holder rides beside the recipient when they differ. See the contract in
   * the header of adminTopicRouting.ts and docs/DECISIONS.md.
   *
   * AND THE BUTTON. «تم تأكيد الطلب» under the message confirms the order
   * through the same stage door as the panel (worker/lib/orderTelegramConfirm.ts),
   * with the panel link beneath it.
   */
  const confirmKeyboard = orderConfirmKeyboard(c.env, orderId);
  announceAfterResponse(
    c,
    orderTopic(orderShippingType),
    orderAnnouncement({
      orderId,
      customerName: user.name || user.username || `#${user.id}`,
      recipientName: comp.address?.name,
      phone: comp.address?.phone,
      governorate: comp.address?.governorate,
      area: comp.address?.area,
      address: comp.address?.address,
      landmark: comp.address?.landmark,
      shippingType: orderShippingType,
      paymentMethodId: input.paymentMethodId,
      fulfilmentService: fulfillmentService,
      totalIqd: comp.totalIqd,
      bnplIqd: comp.bnplAmount,
      bnplDueAt: comp.bnplDueAt,
      dueOnDeliveryIqd: comp.dueOnDelivery,
      lines: comp.lines,
      // 0218: «⚠️ يتضمن أسعارًا تقديرية — أكّد السعر النهائي قبل الطلب من المورّد».
      priceEstimate: estimateRecords.length > 0,
    }),
    confirmKeyboard ? { reply_markup: confirmKeyboard } : {}
  );
  const data = (await loadOrder(c.env.DB, orderId))!;
  const snaps = await getOrderPointsSnapshots(c.env, [orderId]);
  return c.json({
    success: true,
    order: orderPublic(data.order, data.items, snaps.get(orderId), await mysteryViewFor(c.env.DB, [orderId], 'customer', langOf(c))),
    invoice_no: invoice?.invoiceNo ?? null,
    shipping_quote: comp.shipping,
  });
}

orderRoutes.get('/:id', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const data = await loadOrder(c.env.DB, id);
  if (!data || (data.order.user_id !== user.id && !isPlatformAdmin(c))) throw notFound('Order not found');
  const snaps = await getOrderPointsSnapshots(c.env, [id]);
  // The LATEST revision: a corrected invoice supersedes the one before it,
  // and the customer prints the document that is currently true.
  const invoice = await c.env.DB.prepare(
    'SELECT id, invoice_no, revision, payment_status FROM invoices WHERE order_id = ? ORDER BY revision DESC LIMIT 1'
  )
    .bind(id)
    .first<{ id: string; invoice_no: string; revision: number; payment_status: string }>();
  const status = String(data.order.status);
  /**
   * «مواد الصيانة لطابعتك» (0148) — the printers on this order that have
   * maintenance parts, each read as its MODEL (a used unit is its model's), so
   * the page can offer the parts the moment the printer is bought. Nothing for
   * a cancelled order, and nothing for an order with no printer on it.
   */
  const maintenance =
    status === 'cancelled'
      ? new Map<string, MaintenanceTarget>()
      : await maintenanceFor(
          c.env.DB,
          data.items.map((it) => String((it as { product_id?: unknown }).product_id ?? '')).filter(Boolean)
        );
  const maintenanceModels = [...new Map([...maintenance.values()].map((m) => [m.id, m])).values()];
  const maintenanceIdx = maintenanceModels.length ? await catalogIndexFor(c.env.DB).catch(() => null) : null;
  // Sibling deliveries belong only to the buyer's detail view. The base
  // order lookup also serves staff, and older schemas have no checkout ID.
  const checkoutId = data.order.store_checkout_id;
  const ownCheckout = user.role === 'customer' && data.order.user_id === user.id &&
    data.order.seller_type === 'merchant' && typeof checkoutId === 'string' && checkoutId.length > 0;
  const [stores, siblings] = await Promise.all([
    storesForOrders(c.env.DB, c.env, [data.order]),
    ownCheckout ? c.env.DB.prepare(
      `SELECT id, CASE WHEN json_valid(delivery_method_snapshot)
           THEN json_extract(delivery_method_snapshot, '$.store') END AS store_name
         FROM orders
        WHERE user_id = ?1 AND store_checkout_id = ?2 AND seller_type = 'merchant'
          AND origin = 'store_product' AND id <> ?3
        ORDER BY created_at, id`
    ).bind(user.id, checkoutId, id).all<{ id: string; store_name: unknown }>() : null,
  ]);
  return c.json({
    success: true,
    order: {
      ...orderPublic(data.order, data.items, snaps.get(id), await mysteryViewFor(c.env.DB, [id], 'customer', langOf(c))),
      item_count: itemCount(data.items),
      store: orderStore(data.order, stores),
      ...(siblings?.results.length ? { sibling_deliveries: siblings.results.map((sibling) => ({
        id: sibling.id,
        store_name: typeof sibling.store_name === 'string' ? sibling.store_name : '',
      })) } : {}),
      invoice: invoice ?? null,
      // 0235: the membership bought with this order — pending until it is delivered AND fully paid, then active (final).
      membership_purchases: (await orderMembershipPurchases(c.env.DB, id)).map(orderMembershipPublic),
      // 0248 (stage 2): the passing pre-shipping inspection report of each inspected printer — checklist, photos, serial,
      // notes, «test object in your shipment». [] for every other order.
      inspection_reports: await customerInspectionReports(c.env.DB, id),
      maintenance_parts: maintenanceModels.map((m) => ({
        printer_slug: m.slug,
        name: m.name_en,
        name_ar: m.name_ar,
        name_ckb: m.name_ckb,
        count: m.count,
        path: maintenanceIdx?.byId.has(MAINTENANCE_ROOT_ID) ? `${maintenanceIdx.path(MAINTENANCE_ROOT_ID)}/all` : null,
      })),
      // The three verbs the detail screen offers, decided here so the page
      // never has to know which statuses permit which.
      can_cancel: status === 'pending',
      can_review: status === 'delivered',
      /**
       * A COMMUNITY-STORE ORDER'S RECEIPT (owner decision 2026-09-24): the
       * merchant is paid when THIS customer confirms receiving it, or on its
       * own three days after delivery unless a complaint is open. The page
       * offers the confirmation and says the date — null on every platform
       * order, which has no such step.
       */
      receipt:
        String(data.order.seller_type ?? '') === 'merchant'
          ? {
              can_confirm: status === 'delivered' && !data.order.receipt_confirmed_at,
              confirmed_at: (data.order.receipt_confirmed_at as string | null) ?? null,
              auto_confirms_at:
                status === 'delivered' && !data.order.receipt_confirmed_at && data.order.delivered_at
                  ? new Date(Date.parse(String(data.order.delivered_at)) + STORE_RELEASE_DAYS * 86_400_000).toISOString()
                  : null,
            }
          : null,
      /**
       * The day picker, as a whole answer rather than a boolean: which days
       * may be picked, which one is picked, where the ceiling is, and — when
       * none of it applies — WHY. A disabled control with no sentence beside
       * it is a support ticket.
       */
      delivery_date: deliveryDateVerb(
        data.order,
        await getSetting(c.env.DB, 'deliveryDayPolicy'),
        Date.now(),
        langOf(c)
      ),
    },
  });
});

/**
 * «يستطيع اختيار وتغيير يوم التوصيل في أي وقت يريد» — the customer moves their
 * own delivery day, or clears it back to "as soon as possible" with `null`.
 *
 * THE OWNER BOUND THE DESTINATION, NOT THE COUNT. «في أي وقت يريد» is the
 * whole instruction, so there is no quota here — every legal day inside the
 * frozen ceiling is reachable however many times the customer changes their
 * mind. `delivery_day_changes` is still incremented, because the first
 * question asked about an order the courier keeps missing is how often the day
 * moved, and a single `changed_at` cannot answer it.
 *
 * REFUSED ONCE THE PARCEL EXISTS, and that is a hard boundary rather than a
 * courtesy: `DeliveryDriver` has `listStatuses`, `createShipment` and
 * `getShipment`, and NO `updateShipment`. A day accepted after the shipment is
 * created would live on our screen and nowhere else.
 */
orderRoutes.patch('/:id/delivery-date', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  await rateLimit(c, 'order_delivery_date', 30, 300);

  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
  // `null` CLEARS the day — the customer changing their mind back to "as soon
  // as possible" is a change like any other, not a missing field. `undefined`
  // is the missing field, and it is refused rather than read as a clear.
  const raw = body.date;
  if (raw !== null && typeof raw !== 'string') {
    throw badRequest('date must be a day as YYYY-MM-DD, or null to clear it.', 'DELIVERY_DAY_INVALID');
  }
  const requested = raw === null ? '' : str(raw, 'date', { max: 10, required: false });

  const order = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  // OWNER ONLY, and 404 for everyone else — the same answer the cancel route
  // gives, so nobody learns an order exists by trying to reschedule it. An
  // admin does not get a back door here either: an admin changing a customer's
  // promised day is a support action with its own audit trail, not this route.
  if (!order || String(order.user_id) !== user.id) throw notFound('Order not found');

  const policy = await getSetting(c.env.DB, 'deliveryDayPolicy');
  const lang = langOf(c);
  const verb = deliveryDateVerb(order, policy, Date.now(), lang);
  if (!verb.can_change) {
    // The refusal carries the same vocabulary GET /:id reports, so the screen
    // that drew the picker and the error that closed it say the same word.
    throw conflict(
      'The delivery day for this order can no longer be changed.',
      `DELIVERY_DAY_${verb.reason ?? 'WINDOW_CLOSED'}`
    );
  }
  if (requested) {
    refuseUnlessOffered(requested, baghdadDay(Date.now()), verb.window_end ?? '', verb.days.map((d) => d.day));
  }

  const now = new Date().toISOString();
  /**
   * FENCED ON EVERYTHING THE VERB ABOVE WAS DECIDED FROM.
   * `POST /api/admin/orders/:id/delivery` can create the courier shipment in
   * the same second this request read the row, and an unfenced UPDATE would
   * write a day onto a parcel that is already on a waybill — the one outcome
   * the refusal above exists to prevent. Zero changes is not silence: it is
   * reported as a race, in words the customer can act on.
   */
  const res = await c.env.DB.prepare(
    `UPDATE orders
        SET delivery_due_day = ?, delivery_day_source = ?, delivery_day_changed_at = ?,
            delivery_day_changes = delivery_day_changes + 1,
            updated_at = ?
      WHERE id = ? AND delivery_day_schedulable = 1 AND delivery_remote_id = ''
        AND stage = ? AND status NOT IN ('delivered','cancelled')`
  )
    // The stage bound is the COLUMN as it was read, not the defaulted reading
    // of it — a fence that quietly substitutes a value is not fencing on what
    // it saw.
    .bind(
      requested || null, requested ? 'customer' : '', now, now,
      id, String(order.stage ?? '')
    )
    .run();
  if ((res as unknown as { meta: { changes: number } }).meta.changes === 0) {
    throw conflict(
      'This order moved while you were choosing — please reopen it and try again.',
      'DELIVERY_DAY_RACED'
    );
  }

  await audit(c.env.DB, user.id, 'order.delivery_date', id, {
    from: order.delivery_due_day ?? null,
    to: requested || null,
    // The running total AFTER this change — the number a support agent reads
    // when a customer says the courier keeps missing them.
    changes: (Number(order.delivery_day_changes) || 0) + 1,
    window_end: verb.window_end,
  });

  const after = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  return c.json({
    success: true,
    delivery_date: deliveryDateVerb(after ?? order, policy, Date.now(), lang),
  });
});

interface OrderUnitRow extends Record<string, unknown> {
  id: string;
  order_item_id: string;
  unit_index: number;
  product_id: string | null;
  delivered_at: string | null;
  warranty_start_at: string | null;
  warranty_end_at: string | null;
  replaced_by_unit_id: string | null;
  /** 0178: set when the device came back on a return; NULL before the migration. */
  warranty_closed_at: string | null;
  /** Owner decision 3: when the device was traded in to Levonis (derived), or null. */
  traded_in_at: string | null;
  policy_version: string | null;
  serial_raw: string | null;
  reg_user_id: string | null;
  receipt_no: string | null;
  name_snapshot: string | null;
  image_snapshot: string | null;
  slug: string | null;
  p_name: string | null;
  p_name_ar: string | null;
}

/**
 * The serialized devices inside ONE order, as the customer may see them.
 *
 * Owner or admin, 404 otherwise — the same answer as GET /:id, so nobody
 * learns an order exists by asking for its units. The serial is MASKED to
 * its last four characters; the full value is on the paper receipt and in
 * the admin's screen, not in a customer payload that ends up in a screenshot.
 *
 * `linked` says whether the buyer's own account holds the device, another
 * account does, or nobody does yet — and says nothing else. Which other
 * account is never revealed (deviceOps §4).
 */
orderRoutes.get('/:id/units', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const order = await c.env.DB.prepare('SELECT id, user_id FROM orders WHERE id = ?')
    .bind(id)
    .first<{ id: string; user_id: string }>();
  if (!order || (order.user_id !== user.id && !isPlatformAdmin(c))) throw notFound('Order not found');

  // 0178: a unit whose device came back on a return is CLOSED — its dates
  // stay on screen, its coverage reads «returned» (deploy-ahead: NULL before).
  const closedCol = (await serialAssignmentsInstalled(c.env.DB)) ? 'u.warranty_closed_at' : 'NULL AS warranty_closed_at';
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.order_item_id, u.unit_index, u.product_id, u.delivered_at, u.warranty_start_at,
            u.warranty_end_at, u.replaced_by_unit_id, ${closedCol}, ${tradedInSql('u')} AS traded_in_at, u.policy_version,
            s.serial_raw, r.user_id AS reg_user_id, wr.receipt_no,
            oi.name_snapshot, oi.image_snapshot,
            p.slug, p.name AS p_name, p.name_ar AS p_name_ar
       FROM order_item_units u
       LEFT JOIN device_serials s ON s.unit_id = u.id
       LEFT JOIN device_registrations r ON r.unit_id = u.id AND r.revoked_at IS NULL
       LEFT JOIN warranty_receipts wr ON wr.unit_id = u.id AND wr.status = 'active'
       LEFT JOIN order_items oi ON oi.id = u.order_item_id
       LEFT JOIN products p ON p.id = u.product_id
      WHERE u.order_id = ?
      ORDER BY u.order_item_id, u.unit_index`
  )
    .bind(id)
    .all<OrderUnitRow>();

  const units = results.map((r) => {
    const cov = unitCoverage(r, Date.now(), r.warranty_closed_at ?? null);
    const identity = unitIdentity(r.policy_version);
    return {
      unit_id: r.id,
      order_item_id: r.order_item_id,
      unit_index: Number(r.unit_index) || 0,
      product: {
        id: r.product_id,
        slug: r.slug ?? null,
        name: String(r.p_name ?? r.name_snapshot ?? ''),
        name_ar: String(r.p_name_ar ?? ''),
        // `image_snapshot` has existed since the initial order schema. An empty
        // string is therefore an authoritative "sold without an image" fact,
        // not permission to read mutable catalogue media later.
        image: String(r.image_snapshot ?? ''),
      },
      serial: r.serial_raw ? maskSerial(r.serial_raw) : null,
      delivered_at: r.delivered_at,
      warranty: {
        start_at: r.warranty_start_at,
        end_at: r.warranty_end_at,
        state: cov.state,
        remaining_days: cov.remaining_days,
        // The cover the state and the days are about, and its end — the
        // used-sale period once it outlasts the original (policy v4).
        covered_via: cov.via,
        cover_end_at: cov.end_at,
        // Owner decision 3: a resold device's warranty runs from its first
        // delivery; a used-sale period is shown apart from it.
        carried: identity.carried,
        origin_start_at: identity.origin_start_at,
        used_sale: identity.used_sale,
      },
      // Relative to the order's OWNER: for the customer that is themselves;
      // for an admin it says whether the buyer linked their own device.
      linked: r.reg_user_id ? (r.reg_user_id === order.user_id ? 'mine' : 'other') : 'none',
      receipt_no: r.receipt_no ?? null,
      // A replaced device's coverage lives on its replacement; the screen
      // offers no "register" for a unit that is no longer the customer's.
      replaced: !!r.replaced_by_unit_id,
      // The device came back on a return (0178): nothing to register.
      returned: !!r.warranty_closed_at,
      // Traded in to Levonis (owner decision 3): nothing to register either;
      // its warranty stays with the device until `warranty.end_at`.
      traded_in_at: r.traded_in_at ?? null,
    };
  });
  return c.json({ success: true, order_id: id, units });
});

/**
 * «ملفاتك» — the files the buyer paid for on THIS order (worker/lib/orderFiles.ts):
 * the one screen that leads to a purchased download when the shopfront is
 * hidden (push 1.4: a store not approved yet answers STORE_UNAVAILABLE to
 * its product page, while the download door stays open to its buyer). The
 * caller's own order only — anyone else's is the same «Order not found» a
 * missing id gets — and only rows the download and viewer doors would serve
 * to this buyer. Private: never cached anywhere.
 */
orderRoutes.get('/:id/files', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  c.header('Cache-Control', SESSION_CACHE_CONTROL);
  try {
    return c.json({ success: true, order_id: id, files: await orderFilesFor(c.env.DB, user.id, id) });
  } catch (e) {
    if (e instanceof OrderFilesNotFound) throw notFound('Order not found');
    throw e;
  }
});

/**
 * The customer's tracker: the whole path their order walks, which stages it
 * has reached, and when.
 *
 * Deliberately separate from the order payload — a customer opening their
 * order list does not need fourteen rows of history for every order, and the
 * list endpoint is already the slowest thing the account screen does.
 *
 * The labels are resolved SERVER-SIDE. The freight stage names the mode
 * ("جارٍ التجهيز للشحن البحري") and the browser would have to hold its own
 * copy of the path to build that, which is one more thing to drift.
 *
 * The courier's internal ids are not here. The tracking number is, because
 * that is the customer's to have; the merchant id and the raw provider status
 * are not.
 */
orderRoutes.get('/:id/tracking', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const lang = ['ar', 'en', 'ckb'].includes(c.req.query('lang') ?? '') ? c.req.query('lang')! : 'ar';
  const row = await c.env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!row || (row.user_id !== user.id && !isPlatformAdmin(c))) throw notFound('Order not found');
  const order = stageRowFrom(row);

  const { results: history } = await c.env.DB.prepare(
    'SELECT stage, changed_at FROM order_status_history WHERE order_id = ? ORDER BY changed_at'
  )
    .bind(id)
    .all<{ stage: string; changed_at: string }>();

  return c.json({
    success: true,
    order_id: id,
    shipping_type: order.shipping_type,
    shipping_type_label: SHIPPING_TYPE_LABELS[order.shipping_type][lang as 'ar' | 'en' | 'ckb'],
    stage: order.stage,
    stage_changed_at: order.stage_changed_at,
    // Only ever non-null when the clock owns the next move. A stage waiting
    // on a person or on the courier promises the customer nothing.
    next_stage_at: order.next_stage_at,
    tracking_no: row.delivery_tracking_no || null,
    steps: stagePath(order.shipping_type, order.stage, history ?? []).map((v) => ({
      stage: v.stage,
      label: stageLabel(v.stage, order.shipping_type, lang),
      reached: v.reached,
      current: v.current,
      at: v.at,
    })),
  });
});

orderRoutes.post('/:id/cancel', async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  const data = await loadOrder(c.env.DB, id);
  if (!data || data.order.user_id !== user.id) throw notFound('Order not found');
  if (data.order.status !== 'pending') {
    throw badRequest('Only pending orders can be cancelled — please contact support', 'ORDER_NOT_CANCELLABLE', { status: data.order.status });
  }
  /**
   * A REVEALED MYSTERY ORDER CANNOT BE SELF-CANCELLED (§7.3, §15.3).
   *
   * A reveal-at-`'paid'` offer is bought, revealed, and — without this — could
   * be cancelled and re-rolled until the expensive filament came up. The
   * redemption slot is deliberately NOT freed by a cancellation either (§17
   * decision 4), so the two together close the re-roll: the draw has been
   * shown, and it stands.
   */
  await refuseRevealedCancel(c.env.DB, data.order, data.items);

  /**
   * A COMMUNITY-STORE ORDER IS CANCELLED BY ITS OWN OPERATION (B7). This door
   * refunded the wallet and stopped there: the merchant's credit stayed
   * `pending` for a refunded order, and the store's stock, `sold_count` and
   * coupon use stayed spent. `cancelStoreOrder` does all of it in one batch —
   * the same one the merchant's and the admin's cancel run.
   */
  if (String(data.order.seller_type ?? '') === 'merchant') {
    const res = await cancelStoreOrder(c.env, { order: data.order, actor: 'customer', actorUserId: user.id });
    if (!res.ok) throw badRequest('This order was already cancelled or has progressed', 'ORDER_NOT_CANCELLABLE');
    // The conversation the purchase came from shows it (docs/COMMUNITY_COMMERCE_CHAT.md D8).
    await announceStoreOrder(c.env, id, 'cancelled', user.id);
    const tell = notifyMerchantOfStoreOrder(c.env, {
      merchantId: String(data.order.merchant_id ?? ''),
      orderId: id,
      event: 'cancelled_by_customer',
    });
    try {
      c.executionCtx.waitUntil(tell);
    } catch {
      await tell;
    }
    const cancelled = (await loadOrder(c.env.DB, id))!;
    const cancelledSnaps = await getOrderPointsSnapshots(c.env, [id]);
    return c.json({
      success: true,
      order: orderPublic(
        cancelled.order,
        cancelled.items,
        cancelledSnaps.get(id),
        await mysteryViewFor(c.env.DB, [id], 'customer', langOf(c))
      ),
    });
  }

  // «أُرجع، لا يُلغى» (Q7, DECISIONS row 319): a pending order may be one the team walked back
  // from delivered; when a return of it was already refunded, cancelling it would refund it twice.
  if (await orderReturnMoved(c.env.DB, id)) throw returnedOrderCancelRefusal();
  const now = new Date().toISOString();
  const walletCents = Number(data.order.wallet_applied_usd_cents) || 0;
  const points = Number(data.order.points_discount_iqd) || 0;
  // §7: the units this order was holding go back through the ledger — a
  // release when it was never confirmed, a restore when it had been. Planned
  // here (reads only) and executed in the batch below.
  const stock = await planOrderReturn(c.env.DB, id, user.id);

  // ONE transaction: the conditional status flip, the stock return, the
  // refund of wallet money and points, the reservation flip and the accrual
  // cancellation (see orderCancelOps). The flip used to be a `.run()` of its
  // own with the refund in a later batch — a failure between the two left a
  // cancelled, unrefunded order that the `status === 'pending'` guard above
  // then refused to retry for ever. Now a lost flip aborts the whole batch
  // (nothing is written), and a transient failure leaves the order pending so
  // the same request can simply be sent again.
  try {
    await c.env.DB.batch([
      // `price_hold_id = NULL` IN THE SAME WRITE (0140): a customer asked to
      // approve a new price may simply cancel instead, where the ordinary
      // «pending only» rule allows it; the hold trigger lets exactly this
      // statement through, and the open proposal is voided beside it.
      c.env.DB.prepare(
        `UPDATE orders SET status = 'cancelled', price_hold_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND status = 'pending'`
      ).bind(id),
      ...(stock.plan?.statements ?? []),
      ...(await cancelledOrderRefundStatements(c.env, data.order, 'system', now)),
      bnplCancellationStatement(c.env.DB, user.id, id, now),
      voidPendingPriceAdjustmentStatement(c.env.DB, id, user.id, now),
    ]);
  } catch (e) {
    // The fence aborts the batch when the flip matched no row — a concurrent
    // cancel or an admin transition won. Anything else is a genuine failure,
    // and the order is untouched: surface it and let the retry work.
    const again = await c.env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first<{ status: string }>();
    if (again && again.status !== 'pending') throw badRequest('This order was already cancelled or has progressed');
    // A return refunded between the read above and the batch: the refund's fence aborted it.
    if (await orderReturnMoved(c.env.DB, id)) throw returnedOrderCancelRefusal();
    throw e;
  }
  await audit(c.env.DB, user.id, 'order.cancel', id, {
    refund_usd_cents: walletCents,
    refund_points: points,
    stock_returned: stock.kind,
    stock_rows: stock.plan?.applied ?? 0,
  });
  // Row 303 R1 (policy 8.16): a pending order may be one the team walked back from delivered; cancelled,
  // it takes its printers' review codes and the waiting gifts they opened with it, as the team's doors do;
  // and a gift ordered here whose code died with its printer goes too, instead of coming back (L1).
  try {
    await voidReviewGiftsOfOrder(c.env, { orderId: id, actorId: user.id, ref: `order_cancelled:${id}` }, now);
  } catch (e) {
    console.error('review gifts not cancelled with order', id, e instanceof Error ? e.message : String(e));
  }
  const after = (await loadOrder(c.env.DB, id))!;
  const snaps = await getOrderPointsSnapshots(c.env, [id]);
  return c.json({
    success: true,
    order: orderPublic(after.order, after.items, snaps.get(id), await mysteryViewFor(c.env.DB, [id], 'customer', langOf(c))),
  });
});

/**
 * «استلمت طلبي» — the customer confirms a DELIVERED community-store order.
 *
 * The owner's completion rule (docs/MERCHANT_PLATFORM.md §2): the merchant's
 * «تم التسليم» no longer releases their money; the customer's confirmation
 * does, or three days after delivery with no open complaint (the cron,
 * worker/lib/storeOrderOps.ts). Idempotent — a second tap answers `replayed`.
 * Platform orders have no such step and are refused with a stable code.
 */
orderRoutes.post('/:id/confirm-receipt', async (c) => {
  await rateLimit(c, 'order-confirm-receipt', 30, 3600);
  const user = c.get('user')!;
  const id = c.req.param('id');
  const data = await loadOrder(c.env.DB, id);
  if (!data || data.order.user_id !== user.id) throw notFound('Order not found');
  const res = await confirmStoreOrderReceipt(c.env, { order: data.order, customerId: user.id });
  if (!res.ok) {
    if (res.reason === 'NOT_A_STORE_ORDER') {
      throw badRequest('This order has no receipt to confirm', 'RECEIPT_NOT_APPLICABLE');
    }
    throw conflict('The order has not been delivered yet', 'ORDER_NOT_DELIVERED');
  }
  // «صار مبلغ متاحًا» — the merchant's credit just became available (W2-E; one key with the 3-day sweep).
  if (res.released) await notifyOrderCreditAvailable(c.env, id);
  // «استلم الزبون الطلب» in the conversation the purchase came from (D8; once per order).
  if (!res.replayed) await announceStoreOrder(c.env, id, 'received', user.id);
  return c.json({ success: true, replayed: res.replayed, released: res.released });
});

/**
 * Record a payment collection against an order (mandate §11.5 / §4.3).
 *
 * ADMIN ONLY — the route group is auth-gated, so the role is re-checked here
 * server-side; a customer can never mark their own COD as collected.
 *
 * Delivery is NOT collection: this endpoint is the only thing that can settle
 * a COD order, and it is what makes a pending points accrual releasable. A
 * collection recorded on day 9 releases the accrual on day 9 — the seven-day
 * clock started at purchase and is never restarted. Idempotent per
 * (order_id, event_key): a replayed callback or a double-clicked button
 * records exactly one row and moves no money twice.
 */
orderRoutes.post('/:id/settlement', async (c) => {
  const user = c.get('user')!;
  // A platform admin on the platform's own host (the apex rule requireAdmin
  // carries), and MONEY: settling marks the order paid, releases its points
  // and starts a membership it bought — an assistant never moves money
  // (owner decision 3, row 223). Security round 2026-12-02.
  if (!isPlatformAdmin(c)) throw notFound('Order not found');
  assertFinancialScope(c);
  await rateLimit(c, 'order_settlement', 60, 300);
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));

  const amountIqd = int(body.amountIqd, 'amountIqd', { min: 0, max: 1_000_000_000 });
  const reference = str(body.reference, 'reference', { max: 200, required: false });
  const note = str(body.note, 'note', { max: 300, required: false });
  const kind = body.kind === 'adjustment' ? 'adjustment' : 'cod_collection';
  // The business event key: an explicit reference when the courier supplied
  // one (so the same receipt can never be booked twice), otherwise an
  // explicit client-supplied key. No key = no idempotency, so we require one.
  const eventKey = str(body.eventKey ?? (reference ? `${kind}:${reference}` : ''), 'eventKey', {
    min: 3,
    max: 120,
  });

  const result = await recordOrderSettlement(c.env, id, {
    kind,
    amountIqd,
    eventKey,
    reference,
    note,
    recordedBy: 'admin',
    actorId: user.id,
  });
  if (result.reason === 'order_not_found') throw notFound('Order not found');
  if (result.reason === 'order_cancelled') throw badRequest('A cancelled order cannot record a collection');

  await audit(c.env.DB, user.id, 'order.settlement', id, {
    kind, amount_iqd: amountIqd, event_key: eventKey, reference,
    duplicate: result.duplicate, collected_iqd: result.collected_iqd, fully_settled: result.fully_settled,
  });

  // THE `'paid'` MILESTONE (§8.1). Recording the collection is the only thing
  // that makes a cash-on-delivery order paid, so it is the only thing that can
  // cross this milestone for one. `revealed_at IS NULL` makes it idempotent
  // under a replayed courier callback, and the derivation would answer the
  // same either way — the stamp is what FREEZES it, so a later refund or an
  // edit of the offer cannot un-tell the customer what they bought.
  if (result.fully_settled) {
    const stamp = revealStampStatement(c.env.DB, id, ['paid'], new Date().toISOString());
    if (stamp) await stamp.run();
  }

  // Opportunistic release on the settlement EVENT (a server event, never a
  // page open). Fully idempotent and identical to what the durable job does,
  // so a day-9 collection does not wait for the next cron tick.
  const release = result.fully_settled ? await releaseAccrualForOrder(c.env, id) : null;
  // A membership bought with this order (0235) starts when it is delivered AND
  // fully paid: this collection may be the second half. Idempotent; the jobs
  // sweep retries one that failed here.
  if (result.fully_settled) {
    try {
      await activateOrderMembership(c.env, id, { trigger: 'settlement', actorId: user.id });
    } catch (e) {
      console.error('order membership activation failed', id, e instanceof Error ? e.message : String(e));
    }
  }

  const data = (await loadOrder(c.env.DB, id))!;
  const snaps = await getOrderPointsSnapshots(c.env, [id]);
  return c.json({
    success: true,
    settlement: {
      recorded: result.recorded,
      duplicate: result.duplicate,
      collected_iqd: result.collected_iqd,
      total_iqd: result.total_iqd,
      outstanding_iqd: Math.max(0, result.total_iqd - result.collected_iqd),
      fully_settled: result.fully_settled,
    },
    points_released: release ? { released: release.awarded, points: release.points, reason: release.reason ?? null } : null,
    order: orderPublic(data.order, data.items, snaps.get(id), await mysteryViewFor(c.env.DB, [id], 'customer', langOf(c))),
  });
});
