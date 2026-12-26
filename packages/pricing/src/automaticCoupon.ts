/** Public campaign identity only. The server decides eligibility and price. */
export const SNAPMAKER_U1 = 'prd_34302590d3494fba8411';
export const U1_CODE = 'SNAPU1';
export const U1_SAVING = 100_000;

export function isU1Selection(productId: unknown, ids: readonly string[], colorId?: string | null) {
  return productId === SNAPMAKER_U1 && !colorId && ids.length === 1 && ids[0] === 'u1';
}

export interface AutomaticCoupon {
  code: string;
  automatic: true;
  before_iqd: number;
  discount_iqd: number;
  after_iqd: number;
}

/** Read only the public fields of a verified direct-sale card. */
export function promotionOnCard(card: Record<string, unknown>): AutomaticCoupon | null {
  const promo = card.automatic_coupon as Partial<AutomaticCoupon> | undefined;
  if (card.id !== SNAPMAKER_U1 || promo?.automatic !== true || promo.code !== U1_CODE ||
    promo.discount_iqd !== U1_SAVING || typeof promo.before_iqd !== 'number' ||
    promo.before_iqd !== card.display_price_iqd || promo.after_iqd !== promo.before_iqd - U1_SAVING ||
    promo.after_iqd <= 0 || card.price_status !== 'priced' || card.price_estimate || card.display_from || card.locked) return null;
  return { automatic: true, code: U1_CODE, before_iqd: promo.before_iqd, discount_iqd: U1_SAVING, after_iqd: promo.after_iqd };
}
