import { benefitFallbackFor, guestWindowAllows, pricingCtxForUser, quoteOptionValueIds, saleAvailability, shelfInputs, withLiveOffer } from '../routes/products';
import { ancestryFor, resolveProductBenefits } from './membershipBenefits';
import { offerKey, offerLimitAdvice, subjectOf } from './offers';
import { isEstimateRow } from './priceEstimateLabel';
import { resolveUnitPrice } from './pricing';
import { printerProductIds } from './printerIdentity';
import { parseProductRow } from './productModel';
import { applyRelations, capacityFrom, snapshotFrom, type ProductRelationsView } from './productOverlay';

type Quote =
  | { ok: true; price: number; optionValueIds: string[] }
  | { ok: false; reason: string; errors?: string[]; referencePrice?: number };

export interface DirectTarget {
  doc: ReturnType<typeof parseProductRow>;
  relations: ProductRelationsView;
  quote: (ids: readonly string[], colorId: string | null) => Quote;
}

/**
 * The exact selection and the search result use the same one-device checkout.
 * A live product sale and the customer's membership apply before the credit.
 * The credit uses checkout's coupon slot, so no second code may lower this price.
 */
export async function loadDirectTargets(db: D1Database, userId: string, rows: Record<string, unknown>[]): Promise<Map<string, DirectTarget>> {
  const [ctx, shelf, printers] = await Promise.all([
    pricingCtxForUser(db, userId),
    shelfInputs(db, rows),
    printerProductIds(db, rows.map((row) => String(row.id))),
  ]);
  const targets = new Map<string, DirectTarget>();
  await Promise.all(rows.map(async (row) => {
    const id = String(row.id);
    const relations = shelf.views.get(id);
    const offer = shelf.offers.get(offerKey(subjectOf(id)));
    if (!relations || isEstimateRow(row) || row.composition || shelf.pooled.has(id) || shelf.usedUp.has(id) || !guestWindowAllows(offer, ctx, shelf.now)) return;
    if (offer?.window && offer.limits?.max_per_user != null && !(await offerLimitAdvice(db, subjectOf(id), userId, 1)).ok) return;
    const doc = applyRelations(parseProductRow(row), relations);
    const known = new Set(doc.options.filter((o) => o.active !== false && !o.merged_into).map((o) => o.id));
    const inventory = snapshotFrom(relations, { stock: doc.stock, reserved: Number(row.stock_reserved ?? 0), low_stock_threshold: null });
    const memberFallback = benefitFallbackFor(ctx, doc);

    const quote = (ids: readonly string[], colorId: string | null): Quote => {
      if (!ids.every((key) => known.has(key))) return { ok: false, reason: 'option' };
      if (colorId && !doc.colors.some((c) => c.id === colorId && c.active !== false)) return { ok: false, reason: 'color' };
      const optionValueIds = quoteOptionValueIds(ids, null, relations);
      const availability = saleAvailability(doc, {
        optionValueIds, colorId, qty: 1, preferredType: 'direct_sale', transportMethod: null,
        transportDefaults: ctx.transportDefaults, inventory, links: relations.links, capacity: capacityFrom(relations, optionValueIds),
      });
      if (!availability.selection.complete) return { ok: false, reason: 'selection', errors: availability.selection.errors };
      const direct = availability.modes.find((m) => m.type === 'direct_sale');
      const available = direct?.usable && availability.qty_ok;
      if (!available && direct?.reason !== 'OUT_OF_STOCK') return { ok: false, reason: direct?.reason ?? 'no_direct_sale' };

      const unit = resolveUnitPrice({
        product: doc, optionId: optionValueIds[0] ?? null, optionValueIds, colorId,
        fulfillmentType: 'direct_sale', transportMethod: null, warrantyPlanId: null,
        tier: ctx.tier, tierActive: ctx.tierActive, proPolicy: ctx.proPolicy,
        transportDefaults: ctx.transportDefaults, memberFallback, isPrinter: printers.has(id),
      });
      const priced = withLiveOffer(unit, doc, ctx, offer, shelf.now);
      if (priced.errors.length) return { ok: false, reason: 'price', errors: priced.errors };

      // Unit benefits are already in the resolved subtotal. Checkout only
      // subtracts the extra line saving, after the sale's existing reduction.
      const lineSaving = ctx.tierStatus?.active ? resolveProductBenefits({
        rules: ctx.benefitRules,
        status: ctx.tierStatus,
        nowIso: ctx.benefitNowIso,
        lines: [{
          product_id: id, category_id: doc.category_id, sub_category_id: doc.sub_category_id,
          ancestry: ancestryFor(ctx.catalogAncestry, doc.category_id, doc.sub_category_id),
          regular_unit_iqd: priced.regular_iqd, applied_unit_iqd: priced.applied_iqd,
          applied_rule_id: ctx.tier === 'pro' ? priced.member_rule.pro : priced.member_rule.prime,
          offer_before_unit_iqd: priced.offer_before_iqd ?? null,
          qty: 1,
        }],
      }).line_discount_iqd : 0;
      const price = priced.unit_subtotal_iqd - Math.min(lineSaving, priced.applied_iqd);
      if (!Number.isSafeInteger(price) || price <= 0) return { ok: false, reason: 'price' };
      // Search may display a priced device while it is out of stock.
      // A reference never authorizes quoting or submitting that selection.
      if (!available) return { ok: false, reason: 'OUT_OF_STOCK', referencePrice: price };
      return { ok: true, price, optionValueIds };
    };
    targets.set(id, { doc, relations, quote });
  }));
  return targets;
}
