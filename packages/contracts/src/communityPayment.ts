/** The total includes delivery. The wallet only covers the part paid on Levo. */
export const COMMUNITY_PAYMENT_PLANS = ['full', 'half', 'quarter', 'fixed', 'direct', 'delivery'] as const;
export type CommunityPaymentPlan = (typeof COMMUNITY_PAYMENT_PLANS)[number];
export const COMMUNITY_COMMISSION_X100 = 170;

/** Split the one snapshotted fee between the refunded and completed parts.
 * Gross and award are integer dinars. A full refund never pays the seller. */
export function communityRefund(gross: number, fee: number, award = gross) {
  if (![gross, fee, award].every(Number.isSafeInteger) || gross < 0 || fee < 0 || fee > gross || award < 0 || award > gross) {
    throw new RangeError('Invalid community refund');
  }
  const refundFee = gross ? Number(BigInt(award) * BigInt(fee) / BigInt(gross)) : 0;
  return { customerIqd: award - refundFee, refundFee, sellerFee: fee - refundFee, sellerGross: gross - award };
}

export function isCommunityPaymentPlan(value: unknown): value is CommunityPaymentPlan {
  return COMMUNITY_PAYMENT_PLANS.some((plan) => plan === value);
}

export interface CommunityPaymentOptions {
  plans: CommunityPaymentPlan[];
  fixed_iqd?: number;
}

/** Canonical order for persistence, comparison and display. Full payment cannot be disabled. */
export function parsePaymentOptions(value: unknown, legacy?: unknown, total?: number): CommunityPaymentOptions {
  if (value == null) {
    if (legacy == null || legacy === 'full') return { plans: ['full'] };
    if (legacy === 'half' || legacy === 'direct') return { plans: ['full', legacy] };
    throw new RangeError('Invalid legacy payment plan');
  }
  if (typeof value !== 'object' || Array.isArray(value)) throw new RangeError('Invalid payment options');
  const { plans, fixed_iqd: fixed } = value as Record<string, unknown>;
  if (!Array.isArray(plans) || plans.length > COMMUNITY_PAYMENT_PLANS.length || !plans.every(isCommunityPaymentPlan)) {
    throw new RangeError('Invalid payment plans');
  }
  const result: CommunityPaymentOptions = { plans: COMMUNITY_PAYMENT_PLANS.filter((p) => p === 'full' || plans.includes(p)) };
  if (plans.includes('fixed')) {
    if (typeof fixed !== 'number' || !Number.isSafeInteger(fixed) || fixed <= 0 || fixed > 1_000_000_000 ||
        (total !== undefined && fixed >= total)) throw new RangeError('Invalid fixed payment');
    result.fixed_iqd = fixed;
  }
  return result;
}

/** A corrupt historical value must never enable a smaller deposit. */
export function readPaymentOptions(value: unknown, legacy?: unknown): CommunityPaymentOptions {
  try {
    return parsePaymentOptions(typeof value === 'string' ? JSON.parse(value) : value, legacy);
  } catch {
    return { plans: ['full'] };
  }
}

export function availablePaymentPlans(options: CommunityPaymentOptions, total: number, deliveryIqd: number): CommunityPaymentPlan[] {
  return COMMUNITY_PAYMENT_PLANS.filter((p) => {
    if (p === 'full') return true;
    if (!options.plans.includes(p)) return false;
    if (p === 'fixed') return Number.isSafeInteger(options.fixed_iqd) && (options.fixed_iqd ?? 0) > 0 && (options.fixed_iqd ?? 0) < total;
    if (p === 'delivery') return Number.isSafeInteger(deliveryIqd) && deliveryIqd > 0 && deliveryIqd < total;
    return p === 'direct' || total > 1;
  });
}

export function communityPayment(totalIqd: number, plan: CommunityPaymentPlan, percentX100 = COMMUNITY_COMMISSION_X100,
  terms: { fixedIqd?: number; deliveryIqd?: number } = {}) {
  if (!Number.isSafeInteger(totalIqd) || totalIqd < 0 || !isCommunityPaymentPlan(plan)) {
    throw new RangeError('Invalid community payment');
  }
  const paidIqd = plan === 'full' ? totalIqd
    : plan === 'half' ? Math.ceil(totalIqd / 2)
    : plan === 'quarter' ? Math.ceil(totalIqd / 4)
    : plan === 'fixed' ? terms.fixedIqd
    : plan === 'delivery' ? terms.deliveryIqd : 0;
  if (typeof paidIqd !== 'number' || !Number.isSafeInteger(paidIqd) || paidIqd < 0 || paidIqd > totalIqd ||
      ((plan === 'fixed' || plan === 'delivery') && paidIqd === 0)) {
    throw new RangeError('Invalid advance amount');
  }
  const feeIqd = Math.min(paidIqd, Math.max(0, Math.floor(paidIqd * percentX100 / 10_000)));
  return { paidIqd, remainingIqd: totalIqd - paidIqd, feeIqd, netIqd: paidIqd - feeIqd };
}
