/**
 * «عرض آمن للمتجر» — THE STORE-SAFE TRADE-IN OFFER (owner decision 1, DECISIONS
 * rows 223 and 238; Services V2 S-P2 spec §4).
 *
 * PURE, INTEGERS ONLY. No I/O, no clock, no float: every product of two large
 * figures is a BigInt, every division rounds DOWN (against the store never, for
 * the store always — an offer that rounds up promises a dinar the rules did not
 * give). The Worker (worker/lib/tradeInOffer.ts) gathers the facts — today's
 * public price, what was paid, the condition answers — and this module turns
 * them into ONE figure.
 *
 * PRIVATE. The parameters below (resale share, handling, warranty reserve,
 * margin, the store's cap) are the owner's: this module is imported by the
 * Worker and the tests only, never by a client file (the customer's chunk must
 * not download them — the tradeInDefaults.ts rule, DECISIONS row 219).
 *
 * ─── ONE COMPONENT ─────────────────────────────────────────────────────────
 *
 *   base   = min(paid_c, now_c)                       never more than what was paid, nor than new today
 *   v      = the condition engine (valuateComponent) on that base, with no
 *            floor and no «market» factor, clamped to cap_bp
 *   q_bp   = (base + Σ factor amounts) / base         the condition as a share of new
 *   cond   = v.value_iqd                              the condition value
 *   E      = now × resale_bp × q_bp / 10^8            what the shop expects to resell it for
 *   K      = handling + now × warranty_reserve_bp × warranty months left / 10^4
 *   M      = max(E × margin_bp / 10^4, margin_min)    the store's margin
 *   cap    = E − K − M                                the most the shop can pay without a loss
 *   maxo   = now × max_offer_bp / 10^4                never more than this share of new
 *   offer  = max(0, min(cond, cap, maxo))
 *
 * ─── THE REQUEST ───────────────────────────────────────────────────────────
 *
 *   raw    = Σ offer_c   (a whole Combo also ≤ combo_now × max_offer_bp)
 *   offer  = raw rounded DOWN to `offer_rounding_iqd`; below `min_offer_iqd` → no offer.
 *
 * ─── SMART VALUE (owner, 2026-11-18; DECISIONS row 353) ──────────────────────
 *
 *   resale_bp   per MODEL: the owner's figure for the model, else the family's
 *               blended with what traded-in units of the model really resold for
 *               (`learnedResaleBp`: k phantom sales at the family's share, so a
 *               few sales move it a little); a newer generation on sale lowers it
 *               by `superseded_bp`.
 *   age         the age line is reduced by the share today's new price already
 *               fell below what was paid — the fall IS the age, not twice.
 *   hours       (superseded by the fair model below: every hour counts, no allowance).
 *
 * ─── THE FAIR MODEL (owner, 2026-11-26: «the trade-in gives the customer very low
 *     price … make every hour affect the price»; DECISIONS row 369) ─────────────
 *
 *   The 0192 model took the used-market haircut THREE times on top of each other:
 *   resale 80% of new, then −1.5% per month of age (−18% a year, linear, to −45%),
 *   then a 15% margin of what was left, then 50,000 / 25,000 flat — a 12-month A1
 *   in good order landed near 52% of today's price, a 2-year one near 38%. The
 *   hours counted in steps of hundreds (0–300 beyond the allowance was all one
 *   figure) and the offer was rounded down to 5,000, so 239 h and 240 h were the
 *   same dinar.
 *
 *   q      = 1 + Σ condition answers (the owner's rule set: cleanliness, exterior,
 *            scratches, faults, repairs, parts, accessories, warranty left)
 *            − age(months)  − hours(h)                          (parts per million)
 *   age(m) = A × (1 − e^(−m / τa)) × the rule's weight, less the share today's new
 *            price already fell (smart value: the fall IS the age)
 *   hours  = H × (1 − e^(−h / τh)) × the rule's weight — smooth, strictly rising in
 *            every hour, flattening towards H (a 3,000 h printer is not worth zero)
 *   E      = now × resale × q                                  what it resells for
 *   K      = handling + warranty reserve                        what readying it costs
 *   M      = max(E × margin, margin_min)                        THE STORE'S MARGIN (10% ≥ 30,000 FDM)
 *   offer  = min(E − K − M, now × max_offer, cond), rounded DOWN to ≤ 250 (10 by
 *            default) — so one hour moves the figure.
 *
 *   FAIR_CURVES and DEFAULT_OFFER_PARAMS below are the whole of it, in one place.
 *   The rule set's `usage_age` / `operating_hours` FACTORS keep their switch and
 *   weight (the owner's «نسبة التأثير» scales the curve); their per-month figure
 *   and hour bands no longer price a v2 offer (the v1 estimate still reads them).
 */
import {
  blankInputs,
  valuateComponent,
  type ComponentInputs,
  type ComponentRole,
  type TradeInFamily,
  type TradeInRuleSet,
  type TradeInSettlement,
} from './tradeIn';

export interface OfferParams {
  /** Expected used resale price as a share of new, in basis points (at a perfect condition). */
  resale_bp: number;
  /** Cleaning, checking and listing one device, dinars. */
  handling_iqd: number;
  /** Reserve per month of warranty the device still carries, basis points of new. */
  warranty_reserve_bp: number;
  /** The store's margin on the expected resale, basis points … */
  margin_bp: number;
  /** … and never less than this, dinars. */
  margin_min_iqd: number;
  /** The offer never exceeds this share of today's new price (≤ 9,500 by CHECK). */
  max_offer_bp: number;
  /** The condition engine's ceiling (the rule set's existing `cap_bp`). */
  cap_bp: number;
  /** The offer is rounded DOWN to a multiple of this. */
  offer_rounding_iqd: number;
  /** Below this, no offer. */
  min_offer_iqd: number;
}

/** The columns a rule set may override (0192); `cap_bp` is the rule set's own. */
export const OFFER_PARAM_COLUMNS = [
  'resale_bp',
  'handling_iqd',
  'warranty_reserve_bp',
  'margin_bp',
  'margin_min_iqd',
  'max_offer_bp',
  'offer_rounding_iqd',
  'min_offer_iqd',
] as const;
export type OfferParamColumn = (typeof OFFER_PARAM_COLUMNS)[number];

/** The CHECK ranges of migration 0192, so a save is refused before the database does. */
export const OFFER_PARAM_RANGES: Readonly<Record<OfferParamColumn, readonly [number, number]>> = {
  resale_bp: [0, 10_000],
  handling_iqd: [0, 10_000_000],
  warranty_reserve_bp: [0, 1_000],
  margin_bp: [0, 10_000],
  margin_min_iqd: [0, 100_000_000],
  max_offer_bp: [0, 9_500],
  offer_rounding_iqd: [1, 1_000_000],
  min_offer_iqd: [0, 100_000_000],
};

const P = (
  resale_bp: number,
  handling_iqd: number,
  warranty_reserve_bp: number,
  margin_bp: number,
  margin_min_iqd: number,
  max_offer_bp: number,
  cap_bp: number,
  min_offer_iqd: number
): OfferParams => ({ resale_bp, handling_iqd, warranty_reserve_bp, margin_bp, margin_min_iqd, max_offer_bp, cap_bp, offer_rounding_iqd: OFFER_ROUNDING_DEFAULT_IQD, min_offer_iqd });

/**
 * THE FINAL ROUNDING. Default 10 IQD; the owner may set any step up to 250 IQD — a coarser
 * step would swallow the hour curve again (one hour on a 700,000 printer is ~50 IQD).
 */
export const OFFER_ROUNDING_DEFAULT_IQD = 10;
export const OFFER_ROUNDING_MAX_IQD = 250;

/**
 * THE DEFAULTS until the owner saves a version of a family (the fair model, row 369; the 0192
 * figures were resale 80%, margin 15% ≥ 50,000, highest offer 70%, rounding 5,000).
 *
 *   resale      a mint unit of the model resold by the shop, as a share of new: 88% for FDM
 *               (Bambu-class printers hold their price — import makes new ones dear)
 *   handling    inspection, cleaning, a test print, photos and listing
 *   reserve     warranty the resold unit still carries, per month left
 *   margin      THE STORE'S MARGIN on the resale, and its floor in dinars
 *   max_offer   never more than this share of today's new price, however new the unit
 *
 * P(resale, handling, reserve per month, margin, margin min, max offer, condition cap, min offer).
 */
export const DEFAULT_OFFER_PARAMS: Readonly<Record<TradeInFamily, OfferParams>> = {
  // Owner, 2026-11-26: «Higher for customer» — margin 10% (30,000 at least, so a cheap printer such as
  // an A1 mini is not eaten by the floor), highest offer 80% of new; the other families −2 / +5 points.
  fdm: P(8_800, 25_000, 25, 1_000, 30_000, 8_000, 8_500, 50_000),
  resin: P(8_000, 25_000, 25, 1_100, 30_000, 7_500, 8_000, 50_000),
  laser: P(8_400, 30_000, 25, 1_100, 30_000, 7_700, 8_000, 50_000),
  ams: P(8_800, 10_000, 25, 1_000, 15_000, 8_000, 8_000, 20_000),
  accessory: P(7_000, 5_000, 0, 1_300, 10_000, 6_500, 7_000, 10_000),
};

/** A saturating wear curve: loss(x) = max × (1 − e^(−x / scale)), parts per million of new. */
export interface WearCurve {
  max_ppm: number;
  scale: number;
}

/**
 * THE FAIR MODEL'S CURVES (row 369) — age in whole months since delivery, hours as the
 * machine's counter reads. FDM: 6 months −6.2%, 12 −11.3%, 24 −19.5%; 240 h −1.75%,
 * 500 h −3.5%, 1,500 h −9.4%, 3,000 h −15.8% (towards −30%).
 */
export const FAIR_CURVES: Readonly<Record<TradeInFamily, { age: WearCurve; hours: WearCurve | null }>> = {
  fdm: { age: { max_ppm: 400_000, scale: 36 }, hours: { max_ppm: 300_000, scale: 4_000 } },
  resin: { age: { max_ppm: 450_000, scale: 30 }, hours: { max_ppm: 350_000, scale: 2_500 } },
  laser: { age: { max_ppm: 400_000, scale: 36 }, hours: { max_ppm: 350_000, scale: 3_000 } },
  ams: { age: { max_ppm: 400_000, scale: 36 }, hours: null },
  accessory: { age: { max_ppm: 500_000, scale: 24 }, hours: null },
};

/**
 * loss(x) in ppm — an integer, 0 at x = 0, NON-DECREASING in x (the floor of a rising curve),
 * and strictly rising per unit while max/scale × e^(−x/scale) ≥ 1 ppm (FDM hours: to ~17,000 h).
 */
export function wearLossPpm(x: number, c: WearCurve): number {
  const v = Math.max(0, Math.trunc(x));
  if (v === 0 || c.max_ppm <= 0 || c.scale <= 0) return 0;
  return Math.min(c.max_ppm, Math.floor(c.max_ppm * -Math.expm1(-v / c.scale)));
}

/** A stored rule set as far as the offer reads it: each 0192 column may be NULL (= the default). */
export type StoredRuleSetLike = Pick<TradeInRuleSet, 'family' | 'cap_bp'> & Partial<Record<OfferParamColumn, number | null>>;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** The parameters in force: each stored column, or the family's default; `cap_bp` from the rule set. */
export function paramsOf(rules: StoredRuleSetLike): OfferParams {
  const d = DEFAULT_OFFER_PARAMS[rules.family];
  const out = { ...d, cap_bp: isInt(rules.cap_bp) ? rules.cap_bp : d.cap_bp };
  for (const k of OFFER_PARAM_COLUMNS) {
    const v = rules[k];
    const [lo, hi] = OFFER_PARAM_RANGES[k];
    if (isInt(v) && v >= lo && v <= hi) out[k] = v;
  }
  // Row 369: every hour moves the offer — a stored coarser step (a 5,000 from before) reads as 250.
  out.offer_rounding_iqd = Math.min(out.offer_rounding_iqd, OFFER_ROUNDING_MAX_IQD);
  return out;
}

/** An owner's parameter edit: every key present must be an integer inside its CHECK range, or null (= default). */
export function validateOfferParams(raw: unknown): { ok: true; value: Partial<Record<OfferParamColumn, number | null>> } | { ok: false; errors: string[] } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const value: Partial<Record<OfferParamColumn, number | null>> = {};
  for (const k of OFFER_PARAM_COLUMNS) {
    if (!(k in o)) continue;
    const v = o[k];
    if (v === null) {
      value[k] = null;
      continue;
    }
    const [lo, hi] = OFFER_PARAM_RANGES[k];
    if (!isInt(v) || v < lo || v > hi) errors.push(`params.${k}`);
    else value[k] = v;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

// ============================================================ integer helpers

const big = (n: number) => BigInt(Math.trunc(n));
/** floor(a × b × c / d) for non-negative integers, exact (BigInt). */
const mulDiv = (a: number, b: number, c: number, d: number): number => {
  if (a <= 0 || b <= 0 || c <= 0) return 0;
  return Number((big(a) * big(b) * big(c)) / big(d));
};
const floorTo = (n: number, step: number) => {
  const s = Math.max(1, Math.trunc(step) || 1);
  return n <= 0 ? 0 : Math.floor(n / s) * s;
};

// ============================================================ one component

/**
 * THE FAMILY'S SMART-VALUE KNOBS (owner-only; 0238 `trade_in_smart_params`, NULL = this default).
 *   hours_allowance_per_month  hours a normal owner prints a month (only the hours beyond count)
 *   last_price_decay_bp        a model off sale today: what was paid, less this per month since delivery …
 *   last_price_max_decay_bp    … at most this much
 *   superseded_bp              a newer generation of the model is on sale: the resale share less this
 *   learn_weight               phantom sales at the family's share (how gently real resales move a model)
 */
export interface SmartParams {
  hours_allowance_per_month: number;
  last_price_decay_bp: number;
  last_price_max_decay_bp: number;
  superseded_bp: number;
  learn_weight: number;
}
export const SMART_PARAM_COLUMNS = ['hours_allowance_per_month', 'last_price_decay_bp', 'last_price_max_decay_bp', 'superseded_bp', 'learn_weight'] as const;
export type SmartParamColumn = (typeof SMART_PARAM_COLUMNS)[number];
export const SMART_PARAM_RANGES: Readonly<Record<SmartParamColumn, readonly [number, number]>> = {
  hours_allowance_per_month: [0, 720],
  last_price_decay_bp: [0, 1_000],
  last_price_max_decay_bp: [0, 9_000],
  superseded_bp: [0, 5_000],
  learn_weight: [1, 50],
};
const S = (hours_allowance_per_month: number, last_price_decay_bp: number): SmartParams => ({
  hours_allowance_per_month,
  last_price_decay_bp,
  last_price_max_decay_bp: 6_000,
  superseded_bp: 1_000,
  learn_weight: 3,
});
export const DEFAULT_SMART_PARAMS: Readonly<Record<TradeInFamily, SmartParams>> = {
  fdm: S(40, 200),
  resin: S(30, 250),
  laser: S(20, 200),
  ams: S(0, 200),
  accessory: S(0, 300),
};

export function smartParamsOf(family: TradeInFamily, stored?: Partial<Record<SmartParamColumn, number | null>> | null): SmartParams {
  const out = { ...DEFAULT_SMART_PARAMS[family] };
  for (const k of SMART_PARAM_COLUMNS) {
    const v = stored?.[k];
    const [lo, hi] = SMART_PARAM_RANGES[k];
    if (isInt(v) && v >= lo && v <= hi) out[k] = v;
  }
  return out;
}

export function validateSmartParams(raw: unknown): { ok: true; value: Partial<Record<SmartParamColumn, number | null>> } | { ok: false; errors: string[] } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const value: Partial<Record<SmartParamColumn, number | null>> = {};
  for (const k of SMART_PARAM_COLUMNS) {
    if (!(k in o)) continue;
    const v = o[k];
    if (v === null) {
      value[k] = null;
      continue;
    }
    const [lo, hi] = SMART_PARAM_RANGES[k];
    if (!isInt(v) || v < lo || v > hi) errors.push(`smart.${k}`);
    else value[k] = v;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** A model's own resale share, as the owner may set it (0238 CHECK). */
export const MODEL_RESALE_RANGE = [1_000, 9_500] as const;
/** One real resale is read as at most / at least this share of new (an outlier moves nothing past it). */
export const LEARN_SAMPLE_RANGE = [3_000, 9_500] as const;
/** Only a model's newest resales teach; from this many on, the highest and the lowest are dropped. */
export const LEARN_MAX_SAMPLES = 20;
export const LEARN_TRIM_FROM = 5;

/** The samples that teach, newest first in: at most LEARN_MAX_SAMPLES, the extremes trimmed from LEARN_TRIM_FROM on. */
export function teachingSamples(newestFirst: readonly number[]): number[] {
  const kept = newestFirst.filter((x) => Number.isSafeInteger(x) && x > 0).slice(0, LEARN_MAX_SAMPLES);
  if (kept.length < LEARN_TRIM_FROM) return kept;
  const sorted = [...kept].sort((a, b) => a - b);
  return sorted.slice(1, -1);
}

/**
 * WHAT ONE TRADED-IN UNIT REALLY RESOLD FOR, as a resale share at a perfect condition:
 * sold ÷ (today's new price at intake × the condition share). null when it cannot be read.
 */
export function resaleSampleBp(soldIqd: number, nowAtIntakeIqd: number, qBp: number): number | null {
  const sold = Math.trunc(soldIqd);
  const now = Math.trunc(nowAtIntakeIqd);
  const q = Math.trunc(qBp);
  if (!(sold > 0) || !(now > 0) || !(q > 0)) return null;
  const bp = Number((big(sold) * 100_000_000n) / (big(now) * big(q)));
  return Math.min(LEARN_SAMPLE_RANGE[1], Math.max(LEARN_SAMPLE_RANGE[0], bp));
}

/**
 * THE MODEL'S LEARNED SHARE — gently: `weight` phantom sales at the family's share plus the real
 * ones, averaged (rounded DOWN). No sale → the family's share exactly.
 */
export function learnedResaleBp(familyBp: number, samples: readonly number[], weight: number): number {
  const k = Math.max(1, Math.trunc(weight));
  const fam = Math.max(0, Math.trunc(familyBp));
  const ok = samples.filter((x) => Number.isSafeInteger(x) && x > 0);
  if (ok.length === 0) return fam;
  return Math.floor((fam * k + ok.reduce((n, x) => n + x, 0)) / (k + ok.length));
}

export type ResaleSource = 'family' | 'learned' | 'owner';

/** The resale share in force for a model, and where it came from. */
export function modelResaleBp(
  familyBp: number,
  o: { ownerBp: number | null; samples: readonly number[]; weight: number; superseded: boolean; supersededBp: number }
): { resale_bp: number; source: ResaleSource; learned_bp: number; samples: number } {
  const valid = o.samples.filter((x) => Number.isSafeInteger(x) && x > 0);
  const learned = learnedResaleBp(familyBp, valid, o.weight);
  const owner = isInt(o.ownerBp) && o.ownerBp >= MODEL_RESALE_RANGE[0] && o.ownerBp <= MODEL_RESALE_RANGE[1] ? o.ownerBp : null;
  const source: ResaleSource = owner !== null ? 'owner' : valid.length > 0 ? 'learned' : 'family';
  const base = owner ?? learned;
  // A newer model on sale lowers the owner's or the type's share. A LEARNED share already carries it
  // (the old model's real resales sell lower once the new one is out) — not taken twice.
  const less = o.superseded && source !== 'learned' ? Math.max(0, Math.min(5_000, Math.trunc(o.supersededBp))) : 0;
  return {
    resale_bp: Math.max(0, base - Math.floor((base * less) / 10_000)),
    source,
    learned_bp: learned,
    samples: valid.length,
  };
}

/** A model with no price today: what was paid, less `decay_bp` per month since delivery, at most `max_bp`. */
export function lastPaidNowIqd(paidIqd: number, months: number, p: Pick<SmartParams, 'last_price_decay_bp' | 'last_price_max_decay_bp'>): number {
  const paid = Math.max(0, Math.trunc(paidIqd));
  const off = Math.min(Math.max(0, p.last_price_max_decay_bp), Math.max(0, Math.trunc(months)) * Math.max(0, p.last_price_decay_bp));
  return paid - mulDiv(paid, Math.min(10_000, off), 1, 10_000);
}

/**
 * THE ANSWER GROUPS a «why this price» line names (row 369). `neutral` prices a component as
 * if that group were at its neutral answer (no age, no hours, every score «good», no fault /
 * repair / replaced part, every accessory, no warranty left) — the difference to the real
 * offer is what that group moved it by.
 */
export const WHY_GROUPS = ['age', 'hours', 'condition', 'faults', 'accessories', 'warranty'] as const;
export type WhyGroup = (typeof WHY_GROUPS)[number];

export interface ComponentFacts {
  role: ComponentRole;
  family: TradeInFamily;
  /** Today's lowest public new price of the same SKU (worker/lib/tradeInToday.ts). */
  now_iqd: number;
  /** What was paid for this part (paid net, split by today's prices). */
  paid_iqd: number;
  usage_months: number;
  warranty_left_months: number;
  product_id: string;
  inputs: ComponentInputs;
  /** Smart value: the model's resale share in force (`modelResaleBp`); absent → the family's `resale_bp`. */
  resale_bp?: number;
  /** Smart value: the family's knobs; absent → no age credit (the 0192 formula's credit rule). */
  smart?: Pick<SmartParams, 'hours_allowance_per_month'>;
  /** «Why this price»: the groups priced at their neutral answer (see WHY_GROUPS). */
  neutral?: ReadonlySet<WhyGroup>;
}

export interface ComponentOffer {
  role: ComponentRole;
  family: TradeInFamily;
  now_iqd: number;
  paid_iqd: number;
  base_iqd: number;
  /** The condition as a share of new, basis points (kept for the resale samples, 0238) … */
  q_bp: number;
  /** … and in parts per million, which is what E is computed with (one hour is a few ppm). */
  q_ppm: number;
  cond_iqd: number;
  resale_iqd: number;
  costs_iqd: number;
  margin_iqd: number;
  store_cap_iqd: number;
  max_offer_iqd: number;
  offer_iqd: number;
  /** Smart value (owner only): the resale share used, the age already priced. */
  resale_bp: number;
  age_credit_bp: number;
  /** Row 369: the allowance no longer prices (every hour counts); kept 0 for the record's shape. */
  hours_allowance: number;
  /** The fair model's curves, after the rule's weight (owner only): age (after the credit) and hours. */
  age_loss_ppm: number;
  hours_loss_ppm: number;
}

/**
 * The condition engine with no floor, no «market» factor (the resale view is E's own business),
 * and — the fair model — no `usage_age` / `operating_hours` lines: their curves are applied
 * by `componentOffer` itself, at ppm, so every hour counts.
 */
export function conditionRules(rules: TradeInRuleSet, p: OfferParams): TradeInRuleSet {
  return {
    ...rules,
    floor_bp: 0,
    cap_bp: p.cap_bp,
    factors: rules.factors.map((f) => (f.factor === 'market' || f.factor === 'usage_age' || f.factor === 'operating_hours' ? { ...f, enabled: false } : f)),
  };
}

/** A rule's weight as the fair curve reads it: 0 when switched off or missing (basis points, 10,000 = as designed). */
function curveWeight(rules: TradeInRuleSet, id: 'usage_age' | 'operating_hours'): number {
  const r = rules.factors.find((x) => x.factor === id);
  return r && r.enabled ? Math.max(0, Math.trunc(r.weight_bp)) : 0;
}

/** The answers with the `neutral` groups set to their neutral value. */
function neutralised(inputs: ComponentInputs, neutral: ReadonlySet<WhyGroup> | undefined): ComponentInputs {
  if (!neutral || neutral.size === 0) return inputs;
  const out = { ...inputs };
  if (neutral.has('hours') && out.hours !== null) out.hours = 0;
  if (neutral.has('condition')) Object.assign(out, { cleanliness: 4, exterior: 4, scratches: 4 });
  if (neutral.has('faults')) Object.assign(out, { faults: [], repairs_count: 0, replaced_parts: [] });
  if (neutral.has('accessories')) Object.assign(out, { accessory_condition: 4, original_accessories: 'all' });
  return out;
}

export function componentOffer(rules: TradeInRuleSet, p: OfferParams, f: ComponentFacts): ComponentOffer {
  const neutral = f.neutral;
  const now = Math.max(0, Math.trunc(f.now_iqd));
  const paid = Math.max(0, Math.trunc(f.paid_iqd));
  const base = Math.min(paid, now);
  const months = neutral?.has('warranty') ? 0 : Math.max(0, Math.trunc(f.warranty_left_months));
  const used = neutral?.has('age') ? 0 : Math.max(0, Math.trunc(f.usage_months));
  const inputs = neutralised(f.inputs ?? blankInputs(f.family), neutral);
  // The fall of today's new price below what was paid, as a share of WHAT WAS PAID (not of the base:
  // the smaller credit of the two, for the store) — the age deduction already taken by the market.
  const ageCredit = f.smart && paid > now && paid > 0 ? Number((big(paid - now) * 10_000n) / big(paid)) : 0;
  const v = valuateComponent(
    conditionRules(rules, p),
    { base_iqd: base, usage_months: used, warranty_remaining_months: months, product_id: f.product_id },
    inputs
  );
  const raw = v.lines.filter((l) => l.factor !== 'clamp' && l.factor !== 'rounding').reduce((n, l) => n + l.amount_iqd, 0);
  // THE FAIR CURVES (row 369): age after the market's own fall, then every hour.
  const curves = FAIR_CURVES[f.family];
  const ageGross = Math.floor((wearLossPpm(used, curves.age) * curveWeight(rules, 'usage_age')) / 10_000);
  const ageLoss = Math.max(0, ageGross - ageCredit * 100);
  const hoursLoss =
    curves.hours && inputs.hours !== null ? Math.floor((wearLossPpm(inputs.hours, curves.hours) * curveWeight(rules, 'operating_hours')) / 10_000) : 0;
  const answersPpm = base > 0 && raw > 0 ? Number((big(raw) * 1_000_000n) / big(base)) : 0;
  // The answers and the age are capped at «as new» FIRST, and the hours come off after: a warranty
  // bonus can never hide an hour (the 239 h / 240 h rule holds on a three-month-old printer too).
  const q_ppm = base > 0 ? Math.max(0, Math.min(1_000_000, answersPpm - ageLoss) - hoursLoss) : 0;
  const q_bp = Math.floor(q_ppm / 100);
  const cond = Math.max(0, Math.min(mulDiv(base, q_ppm, 1, 1_000_000), mulDiv(base, p.cap_bp, 1, 10_000)));
  const resaleBp = isInt(f.resale_bp) && f.resale_bp >= 0 && f.resale_bp <= 10_000 ? f.resale_bp : p.resale_bp;
  const E = mulDiv(now, resaleBp, q_ppm, 10_000_000_000);
  const K = p.handling_iqd + mulDiv(now, p.warranty_reserve_bp, months, 10_000);
  const M = Math.max(mulDiv(E, p.margin_bp, 1, 10_000), p.margin_min_iqd);
  const cap = E - K - M;
  const maxo = mulDiv(now, p.max_offer_bp, 1, 10_000);
  const offer = Math.max(0, Math.min(cond, cap, maxo));
  return {
    role: f.role,
    family: f.family,
    now_iqd: now,
    paid_iqd: paid,
    base_iqd: base,
    q_bp,
    q_ppm,
    cond_iqd: cond,
    resale_iqd: E,
    costs_iqd: K,
    margin_iqd: M,
    store_cap_iqd: cap,
    max_offer_iqd: maxo,
    offer_iqd: offer,
    resale_bp: resaleBp,
    age_credit_bp: ageCredit,
    hours_allowance: 0,
    age_loss_ppm: ageLoss,
    hours_loss_ppm: hoursLoss,
  };
}


// ============================================================ the request

export interface RequestOffer {
  /** The one figure the customer reads, or null: «no offer» (below the minimum). */
  offer_iqd: number | null;
  /** Σ component offers (after the whole-Combo cap and the AI adjustment), before rounding. */
  raw_iqd: number;
  /** Σ (E − K) − offer: what the store expects to keep (owner only). */
  expected_margin_iqd: number;
  /** Σ store caps (owner only). */
  store_cap_iqd: number;
  /** The formula alone (after the whole-Combo cap), before the AI adjustment and the rounding. */
  formula_raw_iqd: number;
  /** The AI adjustment actually applied, basis points of the formula (0 = none, or none possible). */
  ai_applied_bp: number;
}

/**
 * THE AI ASSESSMENT'S BOUNDS (row 369) — enforced HERE, never by a prompt: whatever the model
 * answers (or a customer's note talks it into), the formula moves by −25% … +10% at most.
 * A rise also never passes today's highest share of new (Σ max offer, the whole Combo's cap)
 * and always leaves the store at least AI_MARGIN_KEEP_BP of its own margin.
 */
export const AI_ADJUST_MIN_BP = -2_500;
export const AI_ADJUST_MAX_BP = 1_000;
export const AI_MARGIN_KEEP_BP = 5_000;

/** Any value → an integer adjustment inside the bounds (not a finite number → 0). */
export function clampAiAdjustBp(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(AI_ADJUST_MIN_BP, Math.min(AI_ADJUST_MAX_BP, Math.trunc(v)));
}

export function requestOffer(
  parts: readonly ComponentOffer[],
  o: { wholeComboNowIqd: number | null; fdmParams: Pick<OfferParams, 'max_offer_bp'>; rounding: number; minOffer: number; aiAdjustBp?: number }
): RequestOffer {
  let raw = parts.reduce((n, c) => n + c.offer_iqd, 0);
  const comboCap = o.wholeComboNowIqd !== null && o.wholeComboNowIqd > 0 ? mulDiv(o.wholeComboNowIqd, o.fdmParams.max_offer_bp, 1, 10_000) : null;
  if (comboCap !== null) raw = Math.min(raw, comboCap);
  const formulaRaw = raw;
  const adj = clampAiAdjustBp(o.aiAdjustBp ?? 0);
  if (adj < 0 && raw > 0) {
    // Down: the deduction rounds UP (for the store), never below 0.
    raw = Math.max(0, raw - Math.ceil((raw * -adj) / 10_000));
  } else if (adj > 0 && raw > 0) {
    const share = parts.reduce((n, c) => n + c.max_offer_iqd, 0);
    const keep = parts.reduce((n, c) => n + (c.resale_iqd - c.costs_iqd) - mulDiv(c.margin_iqd, AI_MARGIN_KEEP_BP, 1, 10_000), 0);
    const upper = Math.min(share, comboCap ?? share, keep);
    raw = Math.max(raw, Math.min(raw + mulDiv(raw, adj, 1, 10_000), upper));
  }
  const applied = formulaRaw > 0 ? Math.trunc(((raw - formulaRaw) * 10_000) / formulaRaw) : 0;
  const rounded = floorTo(raw, o.rounding);
  const offer = rounded > 0 && rounded >= Math.max(0, o.minOffer) ? rounded : null;
  const kept = parts.reduce((n, c) => n + (c.resale_iqd - c.costs_iqd), 0) - (offer ?? 0);
  return {
    offer_iqd: offer,
    raw_iqd: raw,
    expected_margin_iqd: kept,
    store_cap_iqd: parts.reduce((n, c) => n + c.store_cap_iqd, 0),
    formula_raw_iqd: formulaRaw,
    ai_applied_bp: applied,
  };
}

/**
 * WHAT WAS PAID FOR EACH PART: floor(paid × now_c / Σ now), the LAST part the
 * rest — so the parts always sum to exactly what was paid. AMS first, printer last.
 */
export function splitPaid(paidNet: number, nows: readonly number[]): number[] {
  const paid = Math.max(0, Math.trunc(paidNet));
  const total = nows.reduce((n, x) => n + Math.max(0, Math.trunc(x)), 0);
  if (nows.length === 0) return [];
  if (total <= 0) return nows.map((_, i) => (i === nows.length - 1 ? paid : 0));
  const out: number[] = [];
  let used = 0;
  nows.forEach((x, i) => {
    if (i === nows.length - 1) out.push(paid - used);
    else {
      const share = mulDiv(paid, Math.max(0, Math.trunc(x)), 1, total);
      out.push(share);
      used += share;
    }
  });
  return out;
}

/**
 * THE CREDIT (decision 2): the final value less the collection fee when the
 * customer asked us to collect, never below 0, never above the new device's
 * price; the excess is never paid out. `trade_in_value_iqd` stays the value.
 */
export function settlement(target: number, finalValue: number, pickupFee: number): TradeInSettlement & { pickup_fee_iqd: number } {
  const t = Math.max(0, Math.trunc(target));
  const value = Math.max(0, Math.trunc(finalValue));
  const fee = Math.max(0, Math.trunc(pickupFee));
  const net = Math.max(0, value - fee);
  const credit = Math.min(net, t);
  return { target_price_iqd: t, trade_in_value_iqd: value, credit_iqd: credit, difference_iqd: t - credit, excess_iqd: net - credit, pickup_fee_iqd: fee };
}
