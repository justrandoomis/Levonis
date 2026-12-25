/**
 * THE COUPON RESOLVER — which lines a coupon names, and what it takes off them.
 *
 * Pure: no database, no clock, no request. Everything it needs is passed in,
 * so every rule below is provable in a unit test and provable in the same way
 * at the cart, at the quote and at the till. `membershipBenefits.ts` next door
 * is the same shape for the same reason, and this file deliberately borrows
 * its vocabulary — scope with ancestry, percent-or-fixed, a cap that knows
 * whether it is per unit or per order — rather than inventing a second one.
 *
 * ========================= THE OWNER'S DECISIONS =========================
 *
 * Every rule here traces to an answer the owner gave. They are written down
 * because each of them is a different amount of money and none is guessable.
 *
 *  1. A SCOPED COUPON DISCOUNTS ONLY THE LINES IT NAMES.
 *     20% off filament, in a cart holding 100,000 of filament and 900,000 of
 *     printer, is 20,000 — not 200,000. An unscoped coupon names every line,
 *     which is what every coupon written before this file did.
 *
 *  2. A PERCENTAGE IS TAKEN OFF THE GOODS, NOT OFF THE FEES.
 *     A line's stored unit price is `applied + freight commission + direct
 *     surcharge + warranty fee` (pricing.ts). The last three are cash the shop
 *     owes a forwarder, a carrier and a warranty book — discounting them pays
 *     that money out of margin. On a 950,000 printer with a 200,000 warranty
 *     and 150,000 of air freight, "10% off" was really 13.8%. So the caller
 *     passes `unit_goods_iqd` and the fees never enter the arithmetic.
 *
 *  3. A FIXED AMOUNT IS ONE AMOUNT, NOT ONE PER UNIT.
 *     "خصم بقيمة تسعمائة ألف" is 950,000 off the order, so three A1 Combos on
 *     one line take 950,000 between them, not 2,850,000. A percentage is the
 *     opposite — it is inherently per unit — which is exactly why `cap_scope`
 *     has to exist and has to be stored rather than assumed.
 *
 *  4. THE CAP KNOWS WHAT IT CAPS. `per_unit` ceilings each unit's own
 *     discount, so two printers under a 100,000 cap save 200,000; `per_order`
 *     ceilings the coupon once. 0074 made this distinction first and its
 *     comment says why: getting it wrong is a real amount of money.
 *
 *  5. A COUPON CAN NAME THE DELIVERY INSTEAD OF THE GOODS, or both — the
 *     admin chooses per coupon. «خصم على التوصيل العادي» reduces the delivery
 *     fee and leaves the filament's price alone.
 *
 * ============================== WHAT IT IS NOT ==============================
 *
 * This file does not decide ELIGIBILITY — the audience, the window, the usage
 * limits and the personal assignment are the caller's, because each needs the
 * database or the clock. It decides only the two questions that are pure:
 * WHICH LINES, and HOW MUCH.
 */

/**
 * 'global' matches everything; the rest name a target the line must sit in.
 * 'products' names a LIST of products (`product_ids`) — the rewards
 * programme's filament coupon, «on the filaments the owner selected»
 * (migration 0220). An empty list names nothing: the scope fails closed.
 */
export type CouponScope = 'global' | 'category' | 'sub_category' | 'product' | 'products' | 'selections' | 'brand' | 'bundle';

/** A promo can name several products, each with its own optional filters. */
export interface CouponSelection {
  product_id: string;
  option_value_ids: string[];
  color_id: string | null;
}
export type CouponKind = 'fixed_iqd' | 'percent';
export type CapScope = 'per_unit' | 'per_order';
export type AppliesTo = 'merchandise' | 'delivery' | 'both';

export interface CouponRule {
  scope: CouponScope;
  category_id: string | null;
  sub_category_id: string | null;
  product_id: string | null;
  /**
   * The 'products' scope's list (0220). Read by no other scope. Optional so
   * every rule written before it stays a valid rule; absent or empty means a
   * 'products' coupon names no line at all.
   */
  product_ids?: readonly string[];
  selections?: readonly CouponSelection[];
  brand_id: string | null;
  bundle_product_id: string | null;
  /** The MODEL (a product_option_values id) — "A1 Combo", not "A1". */
  option_value_id: string | null;
  color_id: string | null;
  /** Allowed sets. EMPTY MEANS ANY — an unfiltered axis, not a closed door. */
  fulfillment_types: readonly string[];
  transport_methods: readonly string[];
  delivery_methods: readonly string[];
  kind: CouponKind;
  value: number;
  max_discount_iqd: number | null;
  cap_scope: CapScope;
  max_quantity: number | null;
  applies_to: AppliesTo;
  stacks: boolean;
}

export interface CouponLine {
  line_id: string;
  product_id: string;
  /** Every option value on the line, so a model filter can find one. */
  option_value_ids: readonly string[];
  color_id: string;
  brand_id: string | null;
  category_id: string | null;
  sub_category_id: string | null;
  /** Every section above this product, inclusive. See `inBranch`. */
  ancestry: readonly string[] | null;
  /** Set only when the line IS a bundle; a component line carries null. */
  bundle_product_id: string | null;
  fulfillment_type: string;
  transport_method: string;
  qty: number;
  /**
   * GOODS PER UNIT. The merchandise value alone — never the freight
   * commission, the direct-sale surcharge or the warranty fee. See decision 2.
   */
  unit_goods_iqd: number;
  /** True when a membership rule or an offer already discounted this line. */
  already_discounted: boolean;
  /**
   * WHO GOES FIRST WHEN TWO LINES TIE, in words every door shares: the cart line's own
   * id. The checkout's `line_id` is a new random id on every quote, so a tie broken on
   * it answered differently from press to press and from the cart's read (DECISIONS
   * row 298). Absent: `line_id`, which is what a caller with one set of ids has.
   */
  tie_key?: string;
}

/** The order of two lines that tie: their shared name first, then their own id, so it is total. */
function byTie(a: Pick<CouponLine, 'line_id' | 'tie_key'>, b: Pick<CouponLine, 'line_id' | 'tie_key'>): number {
  const x = a.tie_key ?? a.line_id;
  const y = b.tie_key ?? b.line_id;
  if (x !== y) return x < y ? -1 : 1;
  return a.line_id < b.line_id ? -1 : a.line_id > b.line_id ? 1 : 0;
}

export interface CouponContext {
  /** The chosen last-mile method, or null when it is not known yet (the cart). */
  delivery_method: string | null;
  /** The delivery fee a 'delivery' or 'both' coupon may reduce. */
  delivery_iqd: number;
}

/**
 * A SECTION NAMES THE WHOLE BRANCH BENEATH IT — the same rule, and the same
 * reasoning, as membershipBenefits.inBranch. The taxonomy has no fixed depth,
 * so matching only the id on the product row would leave a coupon on
 * "Printers" quietly skipping a product filed under "Printers → FDM → Bambu",
 * with nothing on any screen to say why.
 */
function inBranch(
  ruleId: string | null,
  exact: string | null | undefined,
  ancestry: readonly string[] | null | undefined
): boolean {
  if (!ruleId) return false;
  if (ruleId === (exact ?? null)) return true;
  return ancestry ? ancestry.includes(ruleId) : false;
}

/** An empty allowed set means the axis is not filtered at all. */
function axisAllows(allowed: readonly string[], actual: string | null): boolean {
  if (allowed.length === 0) return true;
  if (!actual) return false;
  return allowed.includes(actual);
}

/** Does this coupon's SCOPE name this line? Filters are applied separately. */
export function scopeNamesLine(rule: CouponRule, line: CouponLine): boolean {
  switch (rule.scope) {
    case 'product':
      return !!rule.product_id && rule.product_id === line.product_id;
    case 'products':
      return !!line.product_id && (rule.product_ids ?? []).includes(line.product_id);
    case 'selections':
      return !!line.product_id && !!rule.selections?.some(target =>
        target.product_id === line.product_id &&
        (target.color_id === null || target.color_id === line.color_id) &&
        target.option_value_ids.every(id => line.option_value_ids.includes(id))
      );
    case 'brand':
      return !!rule.brand_id && rule.brand_id === line.brand_id;
    case 'bundle':
      return !!rule.bundle_product_id && rule.bundle_product_id === line.bundle_product_id;
    case 'sub_category':
      return inBranch(rule.sub_category_id, line.sub_category_id, line.ancestry);
    case 'category':
      return inBranch(rule.category_id, line.category_id, line.ancestry);
    case 'global':
      return true;
    default:
      return false;
  }
}

/**
 * Does the coupon match this line in full — scope AND every filter?
 *
 * `delivery_method` is a property of the ORDER, not of a line, so it is tested
 * once here against the context. When it is not yet known (the cart page, which
 * runs before an address is chosen) a coupon that filters on it CANNOT MATCH —
 * it fails closed, exactly as membershipBenefits does for `min_subtotal_iqd`,
 * so a cart never advertises a discount the checkout then refuses.
 */
export function couponMatchesLine(rule: CouponRule, line: CouponLine, ctx: CouponContext): boolean {
  if (!scopeNamesLine(rule, line)) return false;
  if (rule.option_value_id && !line.option_value_ids.includes(rule.option_value_id)) return false;
  if (rule.color_id && rule.color_id !== line.color_id) return false;
  if (!axisAllows(rule.fulfillment_types, line.fulfillment_type || null)) return false;
  if (!axisAllows(rule.transport_methods, line.transport_method || null)) return false;
  if (rule.delivery_methods.length > 0 && !axisAllows(rule.delivery_methods, ctx.delivery_method)) return false;
  if (!rule.stacks && line.already_discounted) return false;
  return true;
}

/** True when the coupon filters on something the cart cannot know yet. */
export function needsDeliveryChoice(rule: CouponRule): boolean {
  return rule.delivery_methods.length > 0;
}

export interface CouponAllocation {
  /** Per line, the amount this coupon takes off it. Sums to merchandise_iqd. */
  lines: Array<{ line_id: string; amount_iqd: number }>;
  merchandise_iqd: number;
  delivery_iqd: number;
  total_iqd: number;
  /** Lines the coupon named, before any money was worked out. */
  matched_line_ids: string[];
  /** Goods value the coupon could draw on. 0 means nothing matched. */
  matched_goods_iqd: number;
}

const EMPTY: CouponAllocation = {
  lines: [],
  merchandise_iqd: 0,
  delivery_iqd: 0,
  total_iqd: 0,
  matched_line_ids: [],
  matched_goods_iqd: 0,
};

/** A whole number of dinars, never negative. */
const dinars = (n: number): number => Math.max(0, Math.floor(Number(n) || 0));

/**
 * WHAT THE COUPON TAKES OFF, AND FROM WHICH LINE.
 *
 * The per-line breakdown is not decoration: it is frozen onto `order_items`
 * so a later refund can give back what the customer ACTUALLY PAID for the line
 * being returned. Prorating an order-wide figure across lines — which is what
 * this codebase did before there was anything to prorate against — is wrong in
 * both directions the moment a coupon is targeted: return the untouched
 * filament from a 950,000-printer-coupon order and the customer is short-
 * changed; return the printer and the shop pays out more than it took.
 *
 * ALLOCATION IS LARGEST-REMAINDER. Integer division loses a dinar or two per
 * line; handing those to the largest remainders keeps the per-line figures
 * summing EXACTLY to the discount the customer was shown. A cent of drift here
 * becomes a receipt that does not add up.
 */
export function allocateCoupon(
  rule: CouponRule,
  lines: readonly CouponLine[],
  ctx: CouponContext
): CouponAllocation {
  const matched = lines.filter((l) => couponMatchesLine(rule, l, ctx));
  const wantsGoods = rule.applies_to === 'merchandise' || rule.applies_to === 'both';
  const wantsDelivery = rule.applies_to === 'delivery' || rule.applies_to === 'both';

  // A delivery-only coupon still has to NAME something in the cart: it is a
  // discount on delivering THESE goods, not a standing delivery subsidy.
  if (matched.length === 0) return EMPTY;

  // How many units qualify, taken in cart order so the answer is stable.
  let quota = rule.max_quantity === null ? Infinity : Math.max(0, Math.trunc(rule.max_quantity));
  const eligible = matched.map((l) => {
    const take = Math.max(0, Math.min(l.qty, quota));
    quota -= take;
    return { line: l, units: take };
  });
  const matchedGoods = eligible.reduce((s, e) => s + dinars(e.line.unit_goods_iqd) * e.units, 0);

  let goodsDiscount = 0;
  const perLine: Array<{ line_id: string; amount_iqd: number }> = [];

  if (wantsGoods && matchedGoods > 0) {
    if (rule.kind === 'percent') {
      // Per unit by nature, so a per-unit cap bites here, before quantity.
      for (const e of eligible) {
        if (e.units === 0) continue;
        let unit = Math.floor((dinars(e.line.unit_goods_iqd) * rule.value) / 100);
        if (rule.cap_scope === 'per_unit' && rule.max_discount_iqd !== null) {
          unit = Math.min(unit, dinars(rule.max_discount_iqd));
        }
        const amount = unit * e.units;
        if (amount > 0) perLine.push({ line_id: e.line.line_id, amount_iqd: amount });
        goodsDiscount += amount;
      }
      if (rule.cap_scope === 'per_order' && rule.max_discount_iqd !== null) {
        goodsDiscount = Math.min(goodsDiscount, dinars(rule.max_discount_iqd));
      }
    } else {
      // ONE amount off the matched goods — decision 3. Never multiplied by qty.
      goodsDiscount = dinars(rule.value);
      if (rule.max_discount_iqd !== null) goodsDiscount = Math.min(goodsDiscount, dinars(rule.max_discount_iqd));
    }
    // NEVER MORE THAN THE GOODS IT NAMED. This is the clamp that stops a
    // 950,000 coupon aimed at one printer from spilling onto the filament
    // beside it — the order total is not the ceiling, the matched goods are.
    goodsDiscount = Math.min(goodsDiscount, matchedGoods);
  }

  // Re-spread when a cap or the clamp moved the total, so the per-line figures
  // still sum to it exactly.
  const spread = spreadAcross(goodsDiscount, eligible);

  let deliveryDiscount = 0;
  if (wantsDelivery) {
    const fee = dinars(ctx.delivery_iqd);
    if (rule.kind === 'percent') {
      deliveryDiscount = Math.floor((fee * rule.value) / 100);
      if (rule.max_discount_iqd !== null && rule.cap_scope === 'per_order') {
        deliveryDiscount = Math.min(deliveryDiscount, Math.max(0, dinars(rule.max_discount_iqd) - goodsDiscount));
      }
    } else if (rule.applies_to === 'delivery') {
      deliveryDiscount = dinars(rule.value);
    } else {
      // 'both' with a fixed amount: the goods take what they can, delivery
      // takes only the remainder. One amount, spent once.
      deliveryDiscount = Math.max(0, dinars(rule.value) - goodsDiscount);
    }
    deliveryDiscount = Math.min(deliveryDiscount, fee);
  }

  return {
    lines: spread,
    merchandise_iqd: goodsDiscount,
    delivery_iqd: deliveryDiscount,
    total_iqd: goodsDiscount + deliveryDiscount,
    matched_line_ids: matched.map((l) => l.line_id),
    matched_goods_iqd: matchedGoods,
  };
}

/** Largest-remainder apportionment of `total` across the eligible lines. */
function spreadAcross(
  total: number,
  eligible: ReadonlyArray<{ line: CouponLine; units: number }>
): Array<{ line_id: string; amount_iqd: number }> {
  if (total <= 0) return [];
  const weights = eligible.map((e) => ({
    line_id: e.line.line_id,
    tie_key: e.line.tie_key,
    weight: dinars(e.line.unit_goods_iqd) * e.units,
  }));
  const basis = weights.reduce((s, w) => s + w.weight, 0);
  if (basis <= 0) return [];
  const exact = weights.map((w) => ({ ...w, raw: (total * w.weight) / basis }));
  const out = exact.map((e) => ({ line_id: e.line_id, tie_key: e.tie_key, amount_iqd: Math.floor(e.raw), rem: e.raw - Math.floor(e.raw) }));
  let left = total - out.reduce((s, o) => s + o.amount_iqd, 0);
  // Ties resolve by the line's shared name so two identical carts always allocate identically.
  out
    .slice()
    .sort((a, b) => b.rem - a.rem || byTie(a, b))
    .forEach((o) => {
      if (left <= 0) return;
      const target = out.find((x) => x.line_id === o.line_id)!;
      target.amount_iqd += 1;
      left -= 1;
    });
  return out.filter((o) => o.amount_iqd > 0).map((o) => ({ line_id: o.line_id, amount_iqd: o.amount_iqd }));
}

// ============================== THE COUPON POOL ==============================
//
// «the coupon is for 1 pic, 1 free shipping 5000, 2 coupon mean shipping discount
// 10000 and 2 pic of filament» (the owner, 2026-11-05; DECISIONS row 295). A
// customer with two printers holds two delivery coupons and two filament coupons
// in a week, and one order spends as many of them as it can use: the whole pool,
// worked out here, so that the checkout, the cart and a test can only ever agree.
//
// THE RULES, each a different amount of money:
//  1. EVERY COUPON KEEPS ITS OWN RULE. Nothing is merged into one big coupon: a
//     filament coupon names its own filaments at its own percentage and its own
//     `max_quantity`, and a delivery coupon its own amount. A coupon issued under
//     yesterday's terms spends on yesterday's terms.
//  2. THE GOODS FIRST, THE DEAREST PIECE FIRST. One piece is one coupon, and the
//     customer's coupon goes on the piece where it is worth the most. A piece a
//     coupon already took is gone: two coupons never discount one unit twice.
//  3. THEN THE DELIVERY, AGAINST WHAT IS LEFT OF THE FEE. A coupon is spent only
//     while there is fee left to take, so a 5,000 fee spends one 5,000 coupon and
//     leaves the second for another order. A delivery that came out free spends
//     nothing at all.
//  4. A DELIVERY COUPON'S MINIMUM IS TESTED ON THE GOODS AFTER EVERY DISCOUNT.
//     Row 223 #4, the owner's words: «فوق 75,000 بعد كل الخصومات». Never on the
//     delivery itself, so a fee cannot lift an order over its own threshold.
//  5. WHAT IS NOT SPENT IS NOT TOUCHED. `used` names only the coupons that took
//     something; the rest stay with the customer for the next order.
//  6. THE ORDER OF THE POOL IS THE CALLER'S, and the caller passes the soonest to
//     end first, so a coupon about to expire is the one spent.

export interface PoolCoupon {
  coupon_id: string;
  code: string;
  rule: CouponRule;
  /** The coupon's stored `min_total_iqd`. 0 means no minimum. */
  min_total_iqd: number;
}

export interface PoolUse {
  coupon_id: string;
  code: string;
  merchandise_iqd: number;
  delivery_iqd: number;
  total_iqd: number;
}

export interface PoolAllocation extends CouponAllocation {
  /** The coupons this order spends, in the order they were spent. Sums to `total_iqd`. */
  used: PoolUse[];
  /** The goods the minimums were tested on: after every discount, before the delivery. */
  goods_after_discount_iqd: number;
  /** The smallest minimum that kept a delivery coupon out of this order, or null. */
  blocked_min_total_iqd: number | null;
  /** The delivery is not known yet (the cart) and a delivery coupon is waiting for it. */
  delivery_waiting: boolean;
  /** Per coupon, the lines its goods part landed on: each sums to that coupon's `merchandise_iqd`. */
  lines_by_coupon: ReadonlyMap<string, ReadonlyArray<{ line_id: string; amount_iqd: number }>>;
}

export function allocateCouponPool(
  coupons: readonly PoolCoupon[],
  lines: readonly CouponLine[],
  ctx: CouponContext,
  options: { deliveryPending?: boolean } = {}
): PoolAllocation {
  const namesGoods = (r: CouponRule) => r.applies_to === 'merchandise' || r.applies_to === 'both';
  const namesDelivery = (r: CouponRule) => r.applies_to === 'delivery' || r.applies_to === 'both';

  // Rule 2: the dearest piece first; ties by the line's shared name (`tie_key`), so one
  // cart allocates one way at the cart, at every quote and on the order.
  const dearest = [...lines].sort((a, b) => dinars(b.unit_goods_iqd) - dinars(a.unit_goods_iqd) || byTie(a, b));
  const piecesLeft = new Map(lines.map((l) => [l.line_id, Math.max(0, Math.trunc(l.qty))]));
  const onLine = new Map<string, number>();
  const linesByCoupon = new Map<string, Array<{ line_id: string; amount_iqd: number }>>();
  const used = new Map<string, PoolUse>();
  const use = (c: PoolCoupon): PoolUse => {
    const u = used.get(c.coupon_id) ?? { coupon_id: c.coupon_id, code: c.code, merchandise_iqd: 0, delivery_iqd: 0, total_iqd: 0 };
    used.set(c.coupon_id, u);
    return u;
  };

  let goods = 0;
  for (const c of coupons) {
    if (!namesGoods(c.rule)) continue;
    const view = dearest.flatMap((l) => {
      const left = piecesLeft.get(l.line_id) ?? 0;
      return left > 0 ? [{ ...l, qty: left }] : [];
    });
    if (view.length === 0) break;
    const goodsOnly: CouponRule = { ...c.rule, applies_to: 'merchandise' };
    const a = allocateCoupon(goodsOnly, view, ctx);
    if (a.merchandise_iqd <= 0) continue;
    const u = use(c);
    u.merchandise_iqd += a.merchandise_iqd;
    u.total_iqd += a.merchandise_iqd;
    goods += a.merchandise_iqd;
    for (const l of a.lines) onLine.set(l.line_id, (onLine.get(l.line_id) ?? 0) + l.amount_iqd);
    linesByCoupon.set(c.coupon_id, a.lines);
    // The pieces this coupon spent are gone: the resolver's own quota, in its own order.
    let quota = c.rule.max_quantity === null ? Infinity : Math.max(0, Math.trunc(c.rule.max_quantity));
    for (const l of view) {
      if (!couponMatchesLine(goodsOnly, l, ctx)) continue;
      const take = Math.max(0, Math.min(l.qty, quota));
      quota -= take;
      piecesLeft.set(l.line_id, l.qty - take);
    }
  }

  const allGoods = lines.reduce((s, l) => s + dinars(l.unit_goods_iqd) * Math.max(0, Math.trunc(l.qty)), 0);
  const goodsAfter = Math.max(0, allGoods - goods);

  let delivery = 0;
  let feeLeft = dinars(ctx.delivery_iqd);
  let blocked: number | null = null;
  let waiting = false;
  for (const c of coupons) {
    if (!namesDelivery(c.rule)) continue;
    const min = dinars(c.min_total_iqd);
    if (goodsAfter < min) {
      blocked = blocked === null ? min : Math.min(blocked, min);
      continue;
    }
    if (options.deliveryPending) {
      // Valid here and worth what the checkout says, as long as it names a paid line.
      if (lines.some((l) => couponMatchesLine(c.rule, l, ctx))) waiting = true;
      continue;
    }
    if (feeLeft <= 0) continue;
    const a = allocateCoupon({ ...c.rule, applies_to: 'delivery' }, lines, { ...ctx, delivery_iqd: feeLeft });
    if (a.delivery_iqd <= 0) continue;
    const u = use(c);
    u.delivery_iqd += a.delivery_iqd;
    u.total_iqd += a.delivery_iqd;
    delivery += a.delivery_iqd;
    feeLeft -= a.delivery_iqd;
  }

  return {
    lines: [...onLine].map(([line_id, amount_iqd]) => ({ line_id, amount_iqd })),
    merchandise_iqd: goods,
    delivery_iqd: delivery,
    total_iqd: goods + delivery,
    matched_line_ids: [...onLine.keys()],
    matched_goods_iqd: allGoods,
    used: [...used.values()],
    goods_after_discount_iqd: goodsAfter,
    blocked_min_total_iqd: blocked,
    delivery_waiting: waiting,
    lines_by_coupon: linesByCoupon,
  };
}

// ============================ WHAT EACH COUPON DOES HERE ============================
//
// The cart lays the customer's coupons out one row at a time: what each takes off
// this basket and, when it takes nothing, why (owner, 2026-11-05: «from user side
// with apply on cart product»; DECISIONS row 298). None of this is a second sum:
// `allocateCouponPool` decides the money, and this only reads its answer back per
// coupon, so a row can never say what the order would not do.

/**
 *   applies      it takes something off this order now;
 *   waiting      a delivery coupon whose fee is not known yet;
 *   min_not_met  a delivery coupon whose order is short of its minimum (`short_of_iqd`);
 *   no_fee       a delivery coupon with nothing left to take: the fee came out free or
 *                other coupons used it up. It stays for the next order;
 *   no_piece     a goods coupon whose lines are all taken by other coupons. It stays too;
 *   on_offer     a goods coupon whose only lines already carry an offer or another discount,
 *                and it was minted not to join one (`stacks = 0`);
 *   no_gain      it would take something, but the pool brings back more of the delivery fee
 *                than it takes (`couponPoolOffer`), so it is not offered and it stays;
 *   no_target    no line of this order is one it names.
 */
export type PoolCouponState = 'applies' | 'waiting' | 'min_not_met' | 'no_fee' | 'no_piece' | 'on_offer' | 'no_gain' | 'no_target';

export interface PoolCouponFact {
  coupon_id: string;
  code: string;
  state: PoolCouponState;
  /** What it takes off this order. 0 unless `applies`. */
  take_iqd: number;
  merchandise_iqd: number;
  delivery_iqd: number;
  /** The lines its goods part lands on. */
  lines: ReadonlyArray<{ line_id: string; amount_iqd: number }>;
  /** What the goods are short of its minimum. 0 unless `min_not_met`. */
  short_of_iqd: number;
}

export interface PoolFacts {
  allocation: PoolAllocation;
  /** In the pool's own order: the soonest to end first. */
  facts: PoolCouponFact[];
  /** The code that opens this pool at the checkout: the first coupon that takes something, else the first coupon. */
  code: string | null;
  /** How many coupons this order would spend: those that take something and those waiting for the fee. */
  count: number;
}

export function couponPoolFacts(
  coupons: readonly PoolCoupon[],
  lines: readonly CouponLine[],
  ctx: CouponContext,
  options: { deliveryPending?: boolean } = {}
): PoolFacts {
  const allocation = allocateCouponPool(coupons, lines, ctx, options);
  const usedBy = new Map(allocation.used.map((u) => [u.coupon_id, u]));
  const facts = coupons.map((c): PoolCouponFact => {
    const use = usedBy.get(c.coupon_id);
    const fact: PoolCouponFact = {
      coupon_id: c.coupon_id,
      code: c.code,
      state: 'no_target',
      take_iqd: use?.total_iqd ?? 0,
      merchandise_iqd: use?.merchandise_iqd ?? 0,
      delivery_iqd: use?.delivery_iqd ?? 0,
      lines: allocation.lines_by_coupon.get(c.coupon_id) ?? [],
      short_of_iqd: 0,
    };
    if (use && use.total_iqd > 0) return { ...fact, state: 'applies' };
    const named = lines.some((l) => couponMatchesLine(c.rule, l, ctx));
    if (c.rule.applies_to === 'merchandise') {
      if (named) return { ...fact, state: 'no_piece' };
      // The line is here and only its offer keeps the coupon off: not the same as no such line.
      const onOffer = !c.rule.stacks && lines.some((l) => l.already_discounted && couponMatchesLine({ ...c.rule, stacks: true }, l, ctx));
      return { ...fact, state: onOffer ? 'on_offer' : 'no_target' };
    }
    // The delivery's own order of tests (`allocateCouponPool`): its minimum, then the fee.
    const short = dinars(c.min_total_iqd) - allocation.goods_after_discount_iqd;
    if (short > 0) return { ...fact, state: 'min_not_met', short_of_iqd: short };
    if (!named) return fact;
    return { ...fact, state: options.deliveryPending ? 'waiting' : 'no_fee' };
  });
  const opener = facts.find((f) => f.state === 'applies') ?? facts[0] ?? null;
  return {
    allocation,
    facts,
    code: opener ? opener.code : null,
    count: facts.filter((f) => f.state === 'applies' || f.state === 'waiting').length,
  };
}

// ============================== WHAT THE POOL IS WORTH ==============================
//
// The coupons' goods part can bring the delivery fee back. A member's free delivery is
// tested on the goods AFTER the coupons (row 223 #4), so a 3,600 coupon on a 76,000 order
// over a 75,000 line takes 3,600 and brings a 5,000 fee back: the order comes out 1,400
// dearer. So the offer is worked out in the checkout's own order (the goods, then the fee
// on what is left of them, then the delivery coupons on that fee), and what the customer
// is told is the difference it makes to what they pay.

export interface PoolOffer extends PoolFacts {
  /** The fee on the goods as they are. */
  fee_before_iqd: number;
  /** The fee on the goods after the coupons: what the delivery coupons draw on. */
  fee_after_iqd: number;
  /** What the coupons bring back of the fee. */
  fee_back_iqd: number;
  /** What the customer saves: everything the pool takes, less the fee it brings back. */
  net_iqd: number;
  /** It would take something and save nothing: every such coupon reads `no_gain`, and nothing opens. */
  no_gain: boolean;
}

export function couponPoolOffer(
  coupons: readonly PoolCoupon[],
  lines: readonly CouponLine[],
  ctx: CouponContext,
  options: {
    deliveryPending?: boolean;
    /** The goods the fee is tested on, before the coupons. */
    goodsIqd: number;
    /** What this customer is charged for delivery on goods of this value. */
    feeAt: (goodsIqd: number) => number;
  }
): PoolOffer {
  const pending = options.deliveryPending === true;
  const fee = (goods: number) => (pending ? 0 : dinars(options.feeAt(Math.max(0, goods))));
  const goodsPart = allocateCouponPool(coupons, lines, { ...ctx, delivery_iqd: 0 }).merchandise_iqd;
  const before = fee(options.goodsIqd);
  const after = fee(options.goodsIqd - goodsPart);
  const pool = couponPoolFacts(coupons, lines, { ...ctx, delivery_iqd: after }, { deliveryPending: pending });
  const feeBack = Math.max(0, after - before);
  const net = pool.allocation.total_iqd - feeBack;
  const worth = { fee_before_iqd: before, fee_after_iqd: after, fee_back_iqd: feeBack, net_iqd: Math.max(0, net) };
  if (pending || pool.allocation.total_iqd <= 0 || net > 0) return { ...pool, ...worth, no_gain: false };
  return {
    ...pool,
    ...worth,
    no_gain: true,
    count: 0,
    facts: pool.facts.map((f): PoolCouponFact => (f.state === 'applies' ? { ...f, state: 'no_gain', take_iqd: 0, merchandise_iqd: 0, delivery_iqd: 0, lines: [] } : f)),
  };
}
