import {
  availablePaymentPlans, communityPayment, isCommunityPaymentPlan, readPaymentOptions,
  type CommunityPaymentOptions, type CommunityPaymentPlan,
} from '../../packages/contracts/src/communityPayment';
import { badRequest, HttpError } from './http';
import { isSchemaMissing } from './membershipBenefits';

const ready = new WeakSet<D1Database>();

/** Check the three columns together. Pre-0281 checkouts still accept the legacy terms. */
export async function storePaymentOptionsReady(db: D1Database): Promise<boolean> {
  if (ready.has(db)) return true;
  try {
    await db.prepare(
      'SELECT p.payment_options, s.payment_options, o.store_payment_snapshot FROM community_products p, merchant_stores s, orders o LIMIT 0'
    ).all();
    ready.add(db);
    return true;
  } catch (error) {
    if (isSchemaMissing(error)) return false;
    throw error;
  }
}

/** Only the plan id is client input. The seller owns the enabled plans and fixed deposit. */
export function readStoreSelections(raw: unknown): Map<string, CommunityPaymentPlan> {
  const selections = new Map<string, CommunityPaymentPlan>();
  if (raw === undefined) return selections;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('Invalid store payment choices', 'INVALID_PAYMENT_PLAN');
  }
  for (const [key, plan] of Object.entries(raw)) {
    if (!isCommunityPaymentPlan(plan) || !/^(store|product):.+$/.test(key)) {
      throw badRequest('Invalid store payment choice', 'INVALID_PAYMENT_PLAN');
    }
    selections.set(key, plan);
  }
  return selections;
}

export function unavailableStorePlan() {
  return new HttpError(409, 'Review the payment choices for this order', 'PAYMENT_PLAN_UNAVAILABLE');
}

export interface StorePaymentGroup {
  key: string;
  product_id: string | null;
  options: CommunityPaymentOptions;
  plan: CommunityPaymentPlan;
  total_iqd: number;
  delivery_iqd: number;
  paid_iqd: number;
}

export interface StorePaymentLine {
  payment_plan: CommunityPaymentPlan;
  /** These describe the stored seller terms, independent of the buyer's selection. */
  legacy_plan: string;
  payment_options_json: string | null;
  product_id: string;
  line_total_iqd: number;
}

/**
 * Price regular items once per shop and each private product under its own
 * agreement. Use cumulative integer shares so rounding a coupon or one shared
 * delivery charge never adds or drops a dinar. An all-delivery checkout pays
 * the delivery fee exactly once per shop.
 */
export function priceStorePayments(
  storeId: string,
  lines: StorePaymentLine[],
  privateIds: Set<string>,
  selections: ReadonlyMap<string, CommunityPaymentPlan>,
  subtotal: number,
  merchandise: number,
  delivery: number
) {
  const groups = new Map<string, StorePaymentLine[]>();
  for (const line of lines) {
    const key = privateIds.has(line.product_id) ? 'product:' + line.product_id : 'store:' + storeId;
    const group = groups.get(key) ?? [];
    group.push(line);
    groups.set(key, group);
  }
  const payments: StorePaymentGroup[] = [];
  const allocate = (value: number, gross: number) => Number(BigInt(value) * BigInt(gross) / BigInt(subtotal));
  let gross = 0;
  let goodsPaid = 0;
  let deliveryPaid = 0;
  for (const [key, members] of groups) {
    const first = members[0];
    const product = privateIds.has(first.product_id) ? first.product_id : null;
    const legacy = product && (first.legacy_plan === 'half' || first.legacy_plan === 'direct') ? first.legacy_plan : 'full';
    const options = readPaymentOptions(first.payment_options_json, legacy);
    const end = gross + members.reduce((sum, line) => sum + line.line_total_iqd, 0);
    const goods = allocate(merchandise, end) - allocate(merchandise, gross);
    const shipping = allocate(delivery, end) - allocate(delivery, gross);
    gross = end;
    const total = goods + shipping;
    const enabled = availablePaymentPlans(options, total, shipping);
    const fallback = first.payment_options_json === null && enabled.includes(legacy) ? legacy : 'full';
    const plan = selections.get(key) ?? fallback;
    if (!enabled.includes(plan)) throw unavailableStorePlan();
    const { paidIqd } = communityPayment(total, plan, undefined, { fixedIqd: options.fixed_iqd, deliveryIqd: shipping });
    const shippingPaid = plan === 'delivery' || plan === 'full' ? shipping
      : plan === 'fixed' ? Math.min(paidIqd, shipping)
      : paidIqd - communityPayment(goods, plan).paidIqd;
    deliveryPaid += shippingPaid;
    goodsPaid += paidIqd - shippingPaid;
    for (const line of members) line.payment_plan = plan;
    payments.push({ key, product_id: product, options, plan, total_iqd: total, delivery_iqd: shipping, paid_iqd: paidIqd });
  }
  return { payments, goodsPaid, deliveryPaid };
}
