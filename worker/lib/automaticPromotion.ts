import { isU1Selection, SNAPMAKER_U1, type AutomaticCoupon } from '@levonis/pricing/automaticCoupon';
import { automaticCoupon } from './membershipOps';

export interface PromotionPrice {
  unit_subtotal_iqd: number;
  applied_iqd: number;
  regular_iqd: number;
  offer_before_iqd?: number | null;
}

/** A single, available, firm direct-sale selection. Keep coupon savings separate
 * from the product subtotal used by cart, services and order accounting. */
export async function promotionForSelection(
  db: D1Database,
  userId: string | null,
  row: Record<string, unknown>,
  optionIds: readonly string[],
  colorId: string | null,
  price: PromotionPrice,
): Promise<AutomaticCoupon | undefined> {
  if (!isU1Selection(row.id, optionIds, colorId)) return;
  const before = price.unit_subtotal_iqd;
  const check = await automaticCoupon(db, userId, before, {
    lines: [{
      line_id: SNAPMAKER_U1,
      product_id: SNAPMAKER_U1,
      option_value_ids: optionIds,
      color_id: '',
      brand_id: typeof row.brand_id === 'string' ? row.brand_id : null,
      category_id: typeof row.category_id === 'string' ? row.category_id : null,
      sub_category_id: typeof row.sub_category_id === 'string' ? row.sub_category_id : null,
      ancestry: null,
      bundle_product_id: null,
      fulfillment_type: 'direct_sale',
      transport_method: '',
      qty: 1,
      unit_goods_iqd: price.applied_iqd,
      already_discounted: !!price.offer_before_iqd || price.applied_iqd < price.regular_iqd,
    }],
    ctx: { delivery_method: null, delivery_iqd: 0 },
  });
  if (!check?.code || !check.discount_iqd || before <= check.discount_iqd) return;
  return {
    automatic: true,
    code: check.code,
    before_iqd: before,
    discount_iqd: check.discount_iqd,
    after_iqd: before - check.discount_iqd,
  };
}
