/**
 * PRICING V2 IN THE PRODUCT FORM — THE PURE HALF (implementation spec §4.2,
 * §5.2 and its addendum of 2026-10-14; docs/PRICING-V2.md §2; DECISIONS row 222).
 *
 * The wire shapes of the V2 pricing API (worker/lib/pricingEngine/v2/api.ts,
 * dto.ts), the form's draft of what the reader typed, and the two
 * translations between them. NO PRICE IS COMPUTED HERE: every dinar the form
 * shows is the server's answer (`table`, `changes`), and every value the form
 * sends is what the reader typed. The server alone turns them into prices
 * (packages/pricing/src/priceV2.ts is server-only).
 *
 * ONE DRAFT FOR EVERY READER (the owner's answer Q2): the owner and the price
 * editors type DOLLARS — the direct price, a model's or a colour's
 * difference, a special price, the pre-order discounts. The owner alone also
 * types the method and the cost inputs and minimum profit; an editor's
 * request never carries them (the server refuses them by name), and on a
 * cost-first product an editor sends nothing at all (the prices are the
 * owner's: D = R + T).
 *
 * WHAT IS SENT. Only what the reader changed: the stored set is the server's,
 * and a field the request leaves out keeps it. The points and discounts go as
 * the FULL desired set once any of them changed (§4.2 «full desired set
 * (replace)»), rebuilt scope by scope from the stored rows so a row this form
 * cannot draw is never dropped by an edit elsewhere. A product with no method
 * yet (the clean start's «يحتاج تسعيرًا», add-product) always states its method.
 *
 * Pure: no React, no request.
 */
import type { ProductDimensionsV2 } from '../../../../lib/productTypes';
import type { RelationsState } from '../model';
import { toAscii, typingUsd } from './usdTyping';

/** A level's packaged measure as pricing reads it (the worker's `packagedMeasureOf`): the weight with packaging, the box. */
const packageKey = (d: ProductDimensionsV2 | null | undefined) => [d?.package_weight_g ?? null, d?.package_depth_mm ?? null, d?.package_width_mm ?? null, d?.package_height_mm ?? null];

/**
 * The priced part of the structure: «يُباع» and its routes, the models, colours, links, the variant rows — and the
 * model's (the first group's values) and every colour's packaged weight and box, their freight measure in every
 * model mode (row 247). Any of them edited, the preview prices the draft: the same document the save prices.
 */
export function pricedStructureKey(saleTypes: unknown, r: Pick<RelationsState, 'groups' | 'colors' | 'variants'>): string {
  return JSON.stringify({
    sale: saleTypes,
    groups: r.groups.map((g, i) => [
      g.id,
      g.values.map((v) => [v.id, v.active, v.fulfillments.map((f) => [f.fulfillment_type, f.enabled, f.transports.map((t) => [t.method, t.enabled])]), ...(i === 0 ? [packageKey(v.dimensions)] : [])]),
    ]),
    colors: r.colors.map((c) => [c.id, c.active, c.option_value_ids, packageKey(c.dimensions)]),
    variants: r.variants.map((v) => [v.option_value_ids, v.color_id, v.active]),
  });
}

export type V2Method = 'cost' | 'usd';
export type V2Scope = 'product' | 'option' | 'color' | 'sku';
export type V2Channel = 'direct_sale' | 'pre_order_land' | 'pre_order_sea' | 'pre_order_air';
/** Q1 (DECISIONS row 222): a floored route sells at the direct price — never lifted to its cost. */
export type V2Floor = 'none' | 'discount_withdrawn' | 'direct_min_profit';
export type StockRoute = 'GERMANY_LAND' | 'CHINA_AIR' | 'CHINA_SEA';
export type SupplierCurrency = 'USD' | 'EUR' | 'CNY';
/**
 * A cost's currency as the owner types it (DECISIONS row 254): a supplier currency, or Iraqi dinars — whole
 * dinars the server converts ONCE at the official rate (`supplier_cost_iqd`, stored IQD_CONVERTED). Another
 * currency needs its own rate source first (the FX tables know USD, EUR and CNY only).
 */
export type CostCurrency = SupplierCurrency | 'IQD';
export type V2Lang = 'ar' | 'en' | 'ckb';

/** The order channels are shown in, everywhere. */
export const V2_CHANNELS: readonly V2Channel[] = ['direct_sale', 'pre_order_land', 'pre_order_sea', 'pre_order_air'];
export const STOCK_ROUTES: readonly StockRoute[] = ['GERMANY_LAND', 'CHINA_SEA', 'CHINA_AIR'];
export const SUPPLIER_CURRENCIES: readonly SupplierCurrency[] = ['USD', 'EUR', 'CNY'];
/** The currencies a cost field offers: the supplier currencies, then Iraqi dinars (row 254). */
export const COST_CURRENCIES: readonly CostCurrency[] = [...SUPPLIER_CURRENCIES, 'IQD'];

// ------------------------------------------------------------------- wire --

export interface WirePoint {
  scope: V2Scope;
  id: string;
  kind: 'fixed' | 'delta';
  usd: string;
}
export interface WireDiscount {
  scope: V2Scope;
  id: string;
  usd: string;
}
/**
 * One scope's cost inputs (productInputs.ts `parseInputEntry`): absent keys are untouched, null clears. A cost
 * typed in dinars travels as `supplier_cost_iqd` (whole dinars) ALONE — never beside an amount or a currency.
 */
export interface WireInput {
  scope: 'base' | 'option' | 'color';
  scope_id?: string;
  supplier_cost_amount?: string | null;
  supplier_cost_currency?: SupplierCurrency | null;
  supplier_cost_iqd?: number;
  shipping_profile?: StockRoute | null;
  shipping_weight_g?: number | null;
  shipping_length_mm?: number | null;
  shipping_width_mm?: number | null;
  shipping_height_mm?: number | null;
  additional_cost_iqd?: number | null;
}
/**
 * One minimum-profit rule row (api.ts `minimumProfitRules`): the product's, or a model's own (DECISIONS
 * row 247). An empty amount is INHERIT; a target the request does not name is untouched.
 */
export interface WireRule {
  kind: 'target_profit';
  scope: 'product' | 'option';
  scope_id?: string;
  amount_usd: string;
}
/** The request's `pricing` block (§4.2 `V2DraftWire`). */
export interface V2DraftWire {
  method?: V2Method;
  points?: WirePoint[];
  discounts?: WireDiscount[];
  /** `minimum_profit`: the product's alone as text (null: inherit), or the changed rule rows once a model's changed. */
  cost?: { inputs?: WireInput[]; minimum_profit?: string | null | WireRule[] };
}

/** `stock` (the owner's alone, DECISIONS row 244): the direct price is read from the costliest batch on the shelf. */
/** `colour_cost` (row 254): cost-first, the SKU is priced from its colour's own supplier cost. */
export type V2Source = 'product' | 'model_fixed' | 'model_delta' | 'model_cost' | 'colour_delta' | 'colour_cost' | 'sku_fixed' | 'stock';
/** Why a channel is not sold (the owner's alone): the floor, or the shelf's (row 244). */
export type V2BlockCode = 'V2_ROUTE_BELOW_COST' | 'V2_ROUTE_NO_SUPPLIER' | 'V2_ROUTE_SHELF_CHEAPER' | 'V2_STOCK_SOLD_OUT';
export type V2DiscountFrom = 'product' | 'model' | 'colour' | 'sku' | 'none' | 'preorder_only';

/** The owner's private figures of one row (every key `v2_*`; FINANCIAL_FIELDS — never on a price editor's answer). */
export interface V2OwnerExtras {
  v2_exact_iqd: string;
  v2_usd_ceil6: string;
  v2_delta_usd: string;
  v2_discount_usd: string | null;
  v2_discount_scope: { scope: V2Scope; id: string } | null;
  v2_floor: V2Floor;
  v2_replacement_iqd: number | null;
  v2_profit_usd: string | null;
  v2_below_cost: boolean;
  /** Q3 (owner only): the direct price is below cost + the minimum profit (absent until the server states it). */
  v2_below_min_profit?: boolean;
  /** Row 244 (owner only): the direct price is read from the shelf — its costliest batch (dinars) and its units. */
  v2_shelf?: { cost_iqd: number; units: number } | null;
}

export interface V2Names {
  ar: string;
  en: string;
  ckb: string;
}

export interface V2TableRow {
  combo_key: string;
  option_value_ids: string[];
  color_id: string | null;
  names: V2Names;
  channel: V2Channel;
  price_iqd: number | null;
  old_iqd?: number | null;
  source: V2Source;
  discount_from?: V2DiscountFrom;
  blocked?: true;
  /** The owner only: why the channel is not sold. */
  v2_blocked?: V2BlockCode;
  /** Price-first: this channel's exact dollars (owner and price editors — typed figures, never a cost). */
  editor_usd_price?: string;
  owner?: V2OwnerExtras | null;
}

export interface V2Change {
  combo_key: string;
  names: V2Names;
  channel: V2Channel;
  old_iqd: number | null;
  new_iqd: number | null;
  change_percent: string | null;
  large: boolean;
  drop_flag: boolean;
}

export interface V2Missing {
  code: string;
  field: string | null;
  level: 'product' | 'model' | 'colour' | 'sku' | null;
  count: number;
  first_name: V2Names | null;
}

export type V2Status =
  | { kind: 'current' }
  | { kind: 'review'; count: number }
  | { kind: 'missing'; first: V2Missing | null }
  | { kind: 'held'; reason: 'FX_REVIEW_PENDING' | 'FX_RATE_MISSING' | 'ENGINE_PAUSED' };

export interface V2CostInputRow {
  scope: 'base' | 'option' | 'color' | 'sku';
  scope_id: string;
  supplier_cost_amount: string | null;
  supplier_cost_currency: SupplierCurrency | null;
  shipping_profile: StockRoute | null;
  shipping_weight_g: number | null;
  shipping_length_mm: number | null;
  shipping_width_mm: number | null;
  shipping_height_mm: number | null;
  manual_cbm?: string | null;
  additional_cost_iqd: number | null;
  /** IQD_CONVERTED: the cost was typed in dinars (`original_input_amount`), stored converted to USD at the rate of its save. */
  supplier_input_mode?: 'SOURCE_CURRENCY' | 'IQD_CONVERTED' | null;
  original_input_amount?: string | null;
}

/** GET /api/admin/products-v2/:id/pricing, the preview, and every 409's `details.preview` (§4.2). */
export interface V2Answer {
  product_id: string | null;
  /** The product has a V2 method (or is being created V2). */
  v2: boolean;
  /** The clean start: not V2-published yet (no method, or no complete write), so no customer sees it. */
  needs_pricing?: boolean;
  method: V2Method | null;
  /** A product with no method yet: the method it is shown in (the owner's from cost when the prefill prices it). */
  default_method?: V2Method;
  seq: { inputs_seq: number; write_seq: number };
  status: V2Status;
  can_edit: { money: boolean; cost: boolean; method?: boolean; structure: boolean };
  complete?: boolean;
  codes?: string[];
  table: V2TableRow[];
  changes?: V2Change[];
  missing: V2Missing[];
  large_change?: boolean;
  drop_flag?: boolean;
  needs_write?: boolean;
  /** C-14: binds versions and final prices only — the hash the apply sends back as `preview_hash`. */
  review_hash?: string | null;
  publishable?: boolean;
  /** Price-first: the dollar set every price editor (and the owner) edits — Q2; keys outside FINANCIAL_FIELDS. */
  editor_usd?: { points: WirePoint[]; discounts: WireDiscount[] };
  // the owner only:
  v2_rate?: { usd_iqd: string; version: number } | null;
  v2_points?: WirePoint[];
  v2_discounts?: WireDiscount[];
  v2_cost_inputs?: {
    inputs: V2CostInputRow[];
    minimum_profit: Array<{ scope: string; scope_id: string | null; state: string | null; amount_usd: string | null; amount_iqd?: number | null }>;
    /** §2.1 rule 2: what the product's minimum profit inherits (a category or the store-wide rule), or null. */
    inherited_minimum_profit?: { amount_usd: string | null; amount_iqd: number | null } | null;
    /** D1: a needs-pricing product's prefill carries this pending purchase review; its first complete write applies it. */
    purchase_review_id?: string;
  };
}

/** The product's pricing flag on `GET /api/admin/products-v2/:id` (a flag, never a figure). */
export interface V2ProductFlag {
  v2: boolean;
  method: V2Method | null;
  needs_pricing: boolean;
}

/** The dollar set an answer shows (the owner's private copy, or the block every price editor reads). */
export function dollarsOf(answer: V2Answer | null | undefined): { points: WirePoint[]; discounts: WireDiscount[] } {
  return {
    points: answer?.editor_usd?.points ?? answer?.v2_points ?? [],
    discounts: answer?.editor_usd?.discounts ?? answer?.v2_discounts ?? [],
  };
}

// ---------------------------------------------------------------- typing --

/**
 * A dollar amount as typed, cleaned to the server's grammar (≤ 6 decimals,
 * ≤ 100,000): `null` when it is empty or not a number yet ('.', '-').
 * `signed` allows a sign (a difference); `zero` allows 0 (a discount's
 * explicit «no discount»). A difference of 0 is «none» (null).
 */
export function cleanUsd(text: string, opts: { signed?: boolean; zero?: boolean } = {}): string | null {
  const t = toAscii(text).trim().replace(/,/g, '');
  const m = /^([+-]?)(\d{1,6})(?:\.(\d{1,6}))?\.?$/.exec(t);
  if (!m) return null;
  if (m[1] && !opts.signed) return null;
  const whole = m[2].replace(/^0+(?=\d)/, '');
  const frac = (m[3] ?? '').replace(/0+$/, '');
  const body = frac ? `${whole}.${frac}` : whole;
  const zero = /^0(\.0*)?$/.test(body);
  if (zero) return opts.zero ? '0' : null;
  if (Number(body) > 100_000) return null;
  return m[1] === '-' ? `-${body}` : body;
}

/** What a dollar input lets through while typing (./usdTyping.ts, a leaf module `UsdInput` shares). */
export { typingUsd };

/** Whole dinars as typed (Arabic-Indic digits are digits; every separator is dropped): null when empty. */
export function wholeIqd(raw: string, signed = false): number | null {
  const t = toAscii(raw).trim();
  const neg = signed && /^-/.test(t);
  const digits = t.replace(/[^\d]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  if (!Number.isSafeInteger(n)) return null;
  return neg ? -n : n;
}


// ------------------------------------------------------------- the draft --

export type ModelPriceMode = 'follow' | 'delta' | 'fixed';

export interface ModelDraft {
  price: ModelPriceMode;
  /** The difference (signed) or the special price, as typed. */
  usd: string;
  discount: 'follow' | 'exception';
  discount_usd: string;
  /**
   * «التكلفة: تتبع المنتج | تكلفة مختلفة» (the owner's, both methods — DECISIONS row 254): a choice of its own,
   * beside the price. Cost-first, a model on its own cost is priced from it (its price «يتبع المنتج»: cost + its
   * minimum profit; a difference on top; a special price never below them); price-first it moves no price — it
   * feeds the owner's profit reading and the below-minimum-profit warning.
   */
  cost: 'follow' | 'own';
  /** «تكلفة مختلفة»: the model's own supplier price, its currency, its weight and its box (§1.4: weight OR box). */
  supplier_amount: string;
  supplier_currency: CostCurrency | '';
  /** The option's packaged weight and box («أبعاد الخيار», `withOptionMeasure`) — the pricing row mirrors them. */
  weight_g: number | null;
  /** L × W × H in mm — one unit (a model shipped by sea is priced per CBM). */
  box: [number, number, number] | null;
  /**
   * «تكلفة مختلفة» only (DECISIONS row 247): the model's own minimum profit, or the product's. `kept`: a stored
   * option rule this field cannot draw in dollars — ACTIVE in dinars (`profit_iqd`) or BLOCKED (`profit_iqd`
   * null). It is shown as it is, and stays untouched until the owner picks another choice.
   */
  profit: 'follow' | 'exception' | 'kept';
  profit_usd: string;
  profit_iqd: number | null;
}
export interface ColourDraft {
  price: 'follow' | 'delta';
  usd: string;
  /**
   * The colour's own supplier cost (the owner's, row 254): it replaces the model's and the product's for every
   * model in this colour (the chain: SKU → colour → model → product). Its weight and box are the colour's
   * packaged dimensions (the measure chain), never fields here.
   */
  cost: 'follow' | 'own';
  supplier_amount: string;
  supplier_currency: CostCurrency | '';
}
export interface SkuDraft {
  fixed_usd: string;
  discount_usd: string;
}
export interface CostDraft {
  supplier_amount: string;
  supplier_currency: CostCurrency | '';
  route: StockRoute | '';
  weight_g: number | null;
  box: [number, number, number] | null;
  extras_iqd: number | null;
}
/** What the reader typed in sections ٣ and ٥ (dollars for everyone; cost for the owner alone). */
export interface PriceDraft {
  method: V2Method;
  product_usd: string;
  discount_usd: string;
  min_profit_usd: string;
  cost: CostDraft;
  models: Record<string, ModelDraft>;
  colours: Record<string, ColourDraft>;
  skus: Record<string, SkuDraft>;
}

export const EMPTY_COST: CostDraft = { supplier_amount: '', supplier_currency: '', route: '', weight_g: null, box: null, extras_iqd: null };
export const FOLLOW_MODEL: ModelDraft = {
  price: 'follow',
  usd: '',
  discount: 'follow',
  discount_usd: '',
  cost: 'follow',
  supplier_amount: '',
  supplier_currency: '',
  weight_g: null,
  box: null,
  profit: 'follow',
  profit_usd: '',
  profit_iqd: null,
};
export const FOLLOW_COLOUR: ColourDraft = { price: 'follow', usd: '', cost: 'follow', supplier_amount: '', supplier_currency: '' };
export const NO_SKU: SkuDraft = { fixed_usd: '', discount_usd: '' };

const boxOf = (r: Pick<V2CostInputRow, 'shipping_length_mm' | 'shipping_width_mm' | 'shipping_height_mm'> | undefined): [number, number, number] | null =>
  r && r.shipping_length_mm !== null && r.shipping_width_mm !== null && r.shipping_height_mm !== null
    ? [r.shipping_length_mm, r.shipping_width_mm, r.shipping_height_mm]
    : null;

/** A stored row's supplier cost as the owner typed it: dinars typed in dinars (IQD_CONVERTED), else the amount in its currency. */
const supplierOf = (r: V2CostInputRow | undefined): { supplier_amount: string; supplier_currency: CostCurrency | '' } =>
  r?.supplier_input_mode === 'IQD_CONVERTED' && r.original_input_amount
    ? { supplier_amount: r.original_input_amount, supplier_currency: 'IQD' }
    : { supplier_amount: r?.supplier_cost_amount ?? '', supplier_currency: r?.supplier_cost_currency ?? '' };

/**
 * The draft as the server stores it (`null`: add-product, nothing stored).
 * Nothing is invented: an absent row is «follows». The cost fields stay empty
 * for a price editor (their answer carries none).
 */
export function draftOf(answer: V2Answer | null, fallbackMethod: V2Method = 'cost'): PriceDraft {
  const { points, discounts } = dollarsOf(answer);
  const inputs = answer?.v2_cost_inputs?.inputs ?? [];
  const base = inputs.find((r) => r.scope === 'base');
  const models: Record<string, ModelDraft> = {};
  const model = (id: string) => (models[id] ??= { ...FOLLOW_MODEL });
  for (const r of inputs) {
    if (r.scope !== 'option' || !r.scope_id) continue;
    if (r.supplier_cost_amount === null && r.shipping_weight_g === null && boxOf(r) === null) continue;
    Object.assign(model(r.scope_id), { cost: 'own', ...supplierOf(r), weight_g: r.shipping_weight_g, box: boxOf(r) });
  }
  // Row 247: a model's own minimum profit is an «تكلفة مختلفة» choice (the points below decide the price mode,
  // apart — row 254). A rule the dollar field cannot draw (dinars, or BLOCKED) still decides the model's T:
  // shown as kept, never as «يتبع المنتج».
  for (const r of answer?.v2_cost_inputs?.minimum_profit ?? []) {
    if (r.scope !== 'option' || !r.scope_id) continue;
    if (r.state === 'ACTIVE' && r.amount_usd) Object.assign(model(r.scope_id), { cost: 'own', profit: 'exception', profit_usd: r.amount_usd });
    else if (r.state === 'ACTIVE' && typeof r.amount_iqd === 'number') Object.assign(model(r.scope_id), { cost: 'own', profit: 'kept', profit_iqd: r.amount_iqd });
    else if (r.state === 'BLOCKED') Object.assign(model(r.scope_id), { cost: 'own', profit: 'kept', profit_iqd: null });
  }
  for (const p of points) if (p.scope === 'option') Object.assign(model(p.id), { price: p.kind, usd: p.usd });
  for (const d of discounts) if (d.scope === 'option') Object.assign(model(d.id), { discount: 'exception', discount_usd: d.usd });
  const colours: Record<string, ColourDraft> = {};
  const colour = (id: string) => (colours[id] ??= { ...FOLLOW_COLOUR });
  // Row 254: a colour's own supplier cost (its weight and box are its packaged dimensions, never this row's).
  for (const r of inputs) if (r.scope === 'color' && r.scope_id && r.supplier_cost_amount !== null) Object.assign(colour(r.scope_id), { cost: 'own', ...supplierOf(r) });
  for (const p of points) if (p.scope === 'color') Object.assign(colour(p.id), { price: 'delta', usd: p.usd });
  const skus: Record<string, SkuDraft> = {};
  for (const p of points) if (p.scope === 'sku') skus[p.id] = { ...(skus[p.id] ?? NO_SKU), fixed_usd: p.usd };
  for (const d of discounts) if (d.scope === 'sku') skus[d.id] = { ...(skus[d.id] ?? NO_SKU), discount_usd: d.usd };
  const minimum = answer?.v2_cost_inputs?.minimum_profit.find((r) => r.scope === 'product');
  return {
    method: answer?.method ?? answer?.default_method ?? fallbackMethod,
    product_usd: points.find((p) => p.scope === 'product' && p.kind === 'fixed')?.usd ?? '',
    discount_usd: discounts.find((d) => d.scope === 'product')?.usd ?? '',
    min_profit_usd: minimum?.amount_usd ?? '',
    cost: {
      ...supplierOf(base),
      route: base?.shipping_profile ?? '',
      weight_g: base?.shipping_weight_g ?? null,
      box: boxOf(base),
      extras_iqd: base?.additional_cost_iqd ?? null,
    },
    models,
    colours,
    skus,
  };
}

/**
 * The form's package measure fills a cost-first product's EMPTY pricing
 * measure (docs/PRICING-V2.md §2.8, P4/P15): the weight and the box of
 * «الأبعاد والوزن» price the stock route until the owner types another. A
 * stored pricing measure is never overwritten silently.
 */
export function withPackageMeasure(cost: CostDraft, dims: ProductDimensionsV2 | null | undefined): CostDraft {
  if (!dims) return cost;
  const weight = cost.weight_g ?? (typeof dims.package_weight_g === 'number' && dims.package_weight_g > 0 ? dims.package_weight_g : null);
  const l = dims.package_depth_mm;
  const w = dims.package_width_mm;
  const h = dims.package_height_mm;
  const box = cost.box ?? (typeof l === 'number' && typeof w === 'number' && typeof h === 'number' && l > 0 && w > 0 && h > 0 ? ([l, w, h] as [number, number, number]) : null);
  return weight === cost.weight_g && box === cost.box ? cost : { ...cost, weight_g: weight, box };
}

/** An option's OWN packaged weight (grams), or null when it inherits the product's. */
export const optionPackageWeight = (dims: ProductDimensionsV2 | null | undefined): number | null =>
  typeof dims?.package_weight_g === 'number' && dims.package_weight_g > 0 ? dims.package_weight_g : null;

/** An option's OWN packaged box [L, W, H] = [depth, width, height] in mm (as `withPackageMeasure`), or null. */
export function optionPackageBox(dims: ProductDimensionsV2 | null | undefined): [number, number, number] | null {
  const l = dims?.package_depth_mm;
  const w = dims?.package_width_mm;
  const h = dims?.package_height_mm;
  return typeof l === 'number' && typeof w === 'number' && typeof h === 'number' && l > 0 && w > 0 && h > 0 ? [l, w, h] : null;
}

/**
 * «تكلفة مختلفة»'s weight and box ARE the option's packaged dimensions («أبعاد الخيار», DECISIONS row 247):
 * one source. The server prices every model mode on them (`chainOfUnit`'s packaged measure, the owner
 * 2026-10-18); this only keeps the own-cost fields and their stored row in step. For each own-cost model
 * whose option has its own package weight, that weight replaces the draft's; whose option has its own full
 * box, that box replaces the draft's — so the pricing row (`pricing_inputs`, scope option) is a mirror the
 * save writes in the same batch as the dimensions.
 *
 * An option that has no package of its own: a stored pricing value equal to the option's SAVED package
 * (`saved`, the form's baseline) is that mirror, and it follows the dimensions — cleared with them (the save
 * clears the pricing row, so «مسح التخصيص» reaches pricing). Any other stored value (one saved in pricing
 * only, never the option's) stays as it is — never cleared silently. Net weight is never used. The same
 * object comes back when nothing changes.
 */
export function withOptionMeasure(
  models: Record<string, ModelDraft>,
  optionPackages: Readonly<Record<string, ProductDimensionsV2 | null | undefined>>,
  saved: Readonly<Record<string, ProductDimensionsV2 | null | undefined>> = {}
): Record<string, ModelDraft> {
  let out: Record<string, ModelDraft> | null = null;
  for (const [id, m] of Object.entries(models)) {
    if (m.cost !== 'own') continue;
    const nowWeight = optionPackageWeight(optionPackages[id]);
    const wasWeight = optionPackageWeight(saved[id]);
    const weight = nowWeight ?? (wasWeight !== null && m.weight_g === wasWeight ? null : m.weight_g);
    const nowBox = optionPackageBox(optionPackages[id]);
    const wasBox = optionPackageBox(saved[id]);
    const box = nowBox ? (same(nowBox, m.box) ? m.box : nowBox) : wasBox && same(wasBox, m.box) ? null : m.box;
    if (weight === m.weight_g && box === m.box) continue;
    out ??= { ...models };
    out[id] = { ...m, weight_g: weight, box };
  }
  return out ?? models;
}

/**
 * The own-cost models whose measure on screen (the option's dimensions, `withOptionMeasure`) is not what the
 * pricing row stores (`base`, the stored draft before the fill): the preview prices them on it, and only a save
 * writes it — so the form counts them as unsaved (row 247).
 */
export function measurePendingOf(base: PriceDraft | null, shown: PriceDraft | null): Set<string> {
  const out = new Set<string>();
  if (!base || !shown || shown.method !== 'cost') return out;
  for (const [id, m] of Object.entries(shown.models)) {
    if (m.cost !== 'own') continue;
    const b = base.models[id] ?? FOLLOW_MODEL;
    if (m.weight_g !== b.weight_g || !same(m.box, b.box)) out.add(id);
  }
  return out;
}

/** The heading of an option's dimensions block as the form shows it (OptionsSection): hints quote it exactly. */
export function optionDimsHeading(nameEn: string | null | undefined, lang?: V2Lang): string {
  if (lang === 'en') return `${nameEn || 'Option'} dimensions`;
  if (lang === 'ckb') return `ڕەهەندەکانی ${nameEn || 'هەڵبژاردە'}`;
  return `أبعاد ${nameEn || 'الخيار'}${lang ? '' : ' / Option dimensions'}`;
}

/** The ids each scope may name on the product as the form holds it (the server's `scopeIdsOf`). */
export interface V2LiveIds {
  /** Every active option value. */
  options: ReadonlySet<string>;
  /** The values of the model group (the first group): a fixed price and a discount exception name a model only. */
  models: ReadonlySet<string>;
  colours: ReadonlySet<string>;
  /** The sellable SKUs of the last answer. */
  skus: ReadonlySet<string>;
}

const scopeKey = (scope: V2Scope, id: string) => `${scope}\u0000${id}`;
const sortRows = <T extends { scope: V2Scope; id: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => (scopeKey(a.scope, a.id) < scopeKey(b.scope, b.id) ? -1 : 1));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The point and discount rows ONE scope of the draft asks for. */
function draftRows(d: PriceDraft, scope: V2Scope, id: string): { points: WirePoint[]; discounts: WireDiscount[] } {
  const points: WirePoint[] = [];
  const discounts: WireDiscount[] = [];
  if (scope === 'product') {
    const fixed = d.method === 'usd' ? cleanUsd(d.product_usd) : null;
    if (fixed) points.push({ scope, id: '', kind: 'fixed', usd: fixed });
    const off = cleanUsd(d.discount_usd, { zero: true });
    if (off !== null && off !== '0') discounts.push({ scope, id: '', usd: off });
  } else if (scope === 'option') {
    const m = d.models[id] ?? FOLLOW_MODEL;
    if (m.price === 'delta') {
      const usd = cleanUsd(m.usd, { signed: true });
      if (usd) points.push({ scope, id, kind: 'delta', usd });
    } else if (m.price === 'fixed') {
      const usd = cleanUsd(m.usd);
      if (usd) points.push({ scope, id, kind: 'fixed', usd });
    }
    if (m.discount === 'exception') {
      const off = cleanUsd(m.discount_usd, { zero: true });
      if (off !== null) discounts.push({ scope, id, usd: off });
    }
  } else if (scope === 'color') {
    const c = d.colours[id] ?? FOLLOW_COLOUR;
    const usd = c.price === 'delta' ? cleanUsd(c.usd, { signed: true }) : null;
    if (usd) points.push({ scope, id, kind: 'delta', usd });
  } else {
    const s = d.skus[id] ?? NO_SKU;
    const fixed = cleanUsd(s.fixed_usd);
    if (fixed) points.push({ scope, id, kind: 'fixed', usd: fixed });
    const off = cleanUsd(s.discount_usd, { zero: true });
    if (off !== null) discounts.push({ scope, id, usd: off });
  }
  return { points, discounts };
}

/** Is this stored row's scope one the product (as the form holds it) still has? */
const liveRow = (live: V2LiveIds, scope: V2Scope, id: string, kind?: 'fixed' | 'delta' | 'discount'): boolean => {
  if (scope === 'product') return true;
  if (scope === 'option') return kind === 'delta' ? live.options.has(id) : live.models.has(id);
  if (scope === 'color') return live.colours.has(id);
  return live.skus.has(id);
};

/**
 * The cost entry of one scope: the fields that differ from the stored ones, or null. Dinars (`supplier_cost_iqd`)
 * travel alone, and the same dinars again are no change (the stored conversion stands); leaving dinars, the amount
 * — and its currency, when named — always travel, even an emptied one.
 */
function costEntry(scope: 'base' | 'option' | 'color', id: string, now: Partial<WireInput>, was: Partial<WireInput>): WireInput | null {
  const out: WireInput = { scope, ...(scope === 'base' ? {} : { scope_id: id }) };
  let any = false;
  const wasIqd = was.supplier_cost_iqd !== undefined;
  for (const k of Object.keys(now) as Array<keyof WireInput>) {
    if (k === 'scope' || k === 'scope_id') continue;
    const leavesIqd = wasIqd && (k === 'supplier_cost_amount' || k === 'supplier_cost_currency');
    if (leavesIqd || !same(now[k] ?? null, was[k] ?? null)) {
      (out as unknown as Record<string, unknown>)[k] = now[k] ?? null;
      any = true;
    }
  }
  // The box is one unit: its three axes travel together.
  if (any && ['shipping_length_mm', 'shipping_width_mm', 'shipping_height_mm'].some((k) => k in out)) {
    out.shipping_length_mm = now.shipping_length_mm ?? null;
    out.shipping_width_mm = now.shipping_width_mm ?? null;
    out.shipping_height_mm = now.shipping_height_mm ?? null;
  }
  return any ? out : null;
}

/** The server's ceiling on a cost typed in dinars (productInputs.ts `MAX_SUPPLIER_IQD`; 0181: 13 digits). */
const MAX_SUPPLIER_IQD = 1_000_000_000_000;

/** A supplier cost typed in dinars: whole dinars (thousands marks dropped, no fraction), 1 … 10¹²; null otherwise. */
export function cleanIqdAmount(text: string): number | null {
  const t = toAscii(text).trim().replace(/[,\s]/g, '');
  if (!/^\d{1,13}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= MAX_SUPPLIER_IQD ? n : null;
}

/** A supplier amount as typed in its currency: readable, or not (the field says so). Empty is not unreadable. */
export const unreadableAmount = (amount: string, currency: CostCurrency | ''): boolean =>
  amount.trim() !== '' && (currency === 'IQD' ? cleanIqdAmount(amount) === null : cleanUsdAmount(amount) === null);

/** A supplier cost on the wire: dinars as `supplier_cost_iqd` alone, else the amount and its currency. */
const supplierFields = (amount: string, currency: CostCurrency | ''): Partial<WireInput> => {
  if (currency !== 'IQD') return { supplier_cost_amount: cleanUsdAmount(amount), supplier_cost_currency: currency || null };
  const iqd = cleanIqdAmount(amount);
  return iqd !== null ? { supplier_cost_iqd: iqd } : { supplier_cost_amount: null, supplier_cost_currency: null };
};

/**
 * A model's or a colour's own supplier cost. An amount typed with the currency left at «يتبع المنتج» carries the
 * product's currency explicitly (the server refuses an amount without one, productInputs.ts) — dinars when the
 * product's cost is in dinars.
 */
const ownSupplierFields = (amount: string, own: CostCurrency | '', product: CostCurrency | ''): Partial<WireInput> => {
  const fields = supplierFields(amount, own || product);
  // «يتبع المنتج» names the product's currency only beside an amount: an empty (or unreadable) one names none.
  return !own && fields.supplier_cost_amount === null ? { supplier_cost_amount: null, supplier_cost_currency: null } : fields;
};

const baseFields = (c: CostDraft): Partial<WireInput> => ({
  ...supplierFields(c.supplier_amount, c.supplier_currency),
  shipping_profile: c.route || null,
  shipping_weight_g: c.weight_g,
  shipping_length_mm: c.box?.[0] ?? null,
  shipping_width_mm: c.box?.[1] ?? null,
  shipping_height_mm: c.box?.[2] ?? null,
  additional_cost_iqd: c.extras_iqd,
});

/** A supplier amount (any currency, up to 6 decimals as the inputs table holds it): null when empty or unreadable. */
export function cleanUsdAmount(text: string): string | null {
  const t = toAscii(text).trim().replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(t) || Number(t) <= 0) return null;
  return t;
}

/** A model's own cost fields («تكلفة مختلفة», both methods — row 254); «تتبع المنتج» clears them (INHERIT). */
export const modelCostFields = (m: ModelDraft | undefined, productCurrency: CostCurrency | '' = ''): Partial<WireInput> =>
  m && m.cost === 'own'
    ? {
        ...ownSupplierFields(m.supplier_amount, m.supplier_currency, productCurrency),
        shipping_weight_g: m.weight_g,
        shipping_length_mm: m.box?.[0] ?? null,
        shipping_width_mm: m.box?.[1] ?? null,
        shipping_height_mm: m.box?.[2] ?? null,
      }
    : { supplier_cost_amount: null, shipping_weight_g: null, shipping_length_mm: null, shipping_width_mm: null, shipping_height_mm: null };

/** A colour's own supplier cost (row 254): the amount and its currency only; «تتبع الموديل» clears it. */
export const colourCostFields = (c: ColourDraft | undefined, productCurrency: CostCurrency | '' = ''): Partial<WireInput> =>
  c && c.cost === 'own' ? ownSupplierFields(c.supplier_amount, c.supplier_currency, productCurrency) : { supplier_cost_amount: null };

/** A stored option rule the form keeps as it is (`profit: 'kept'`): never sent, compared only. */
const PROFIT_KEPT = 'kept';
/** A model's own minimum profit as the request states it (row 247): its exception, from «تكلفة مختلفة» only; else null. */
export const modelProfitRule = (m: ModelDraft | undefined): string | null =>
  m && m.cost === 'own' ? (m.profit === 'exception' ? cleanUsd(m.profit_usd) : m.profit === 'kept' ? PROFIT_KEPT : null) : null;

/**
 * The request block: what differs from the stored draft (`base`), the stored
 * rows (`stored`) kept for every scope the reader did not touch.
 *   - `needsMethod` (add-product, or a product with no method yet) always
 *     states the method, which such a product needs;
 *   - `cost: false` (a price editor) never sends a cost field — and a price
 *     editor never sends the method unless the product has none (then the
 *     dollar price: Q9);
 *   - `money: false` (a price editor on a cost-first product) sends nothing.
 */
export function draftWire(
  base: PriceDraft,
  draft: PriceDraft,
  stored: { points: readonly WirePoint[]; discounts: readonly WireDiscount[] },
  live: V2LiveIds,
  opts: { needsMethod: boolean; cost: boolean; money: boolean }
): V2DraftWire {
  if (!opts.money) return {};
  const isNew = opts.needsMethod;
  const wire: V2DraftWire = {};
  if (isNew || (opts.cost && draft.method !== base.method)) wire.method = opts.cost ? draft.method : 'usd';
  // Points and discounts: the stored set, with every TOUCHED scope rebuilt from the draft.
  const scopes = new Map<string, { scope: V2Scope; id: string }>();
  const touch = (scope: V2Scope, id: string) => scopes.set(scopeKey(scope, id), { scope, id });
  if (draft.method !== base.method || draft.product_usd !== base.product_usd || draft.discount_usd !== base.discount_usd) touch('product', '');
  for (const id of new Set([...Object.keys(draft.models), ...Object.keys(base.models)])) {
    const a = draft.models[id] ?? FOLLOW_MODEL;
    const b = base.models[id] ?? FOLLOW_MODEL;
    if (a.price !== b.price || a.usd !== b.usd || a.discount !== b.discount || a.discount_usd !== b.discount_usd) touch('option', id);
  }
  for (const id of new Set([...Object.keys(draft.colours), ...Object.keys(base.colours)])) {
    const a = draft.colours[id] ?? FOLLOW_COLOUR;
    const b = base.colours[id] ?? FOLLOW_COLOUR;
    if (a.price !== b.price || a.usd !== b.usd) touch('color', id);
  }
  for (const id of new Set([...Object.keys(draft.skus), ...Object.keys(base.skus)])) {
    if (!same(draft.skus[id] ?? NO_SKU, base.skus[id] ?? NO_SKU)) touch('sku', id);
  }
  // A stored row of a scope the form no longer has is dropped by the server itself when nothing is sent
  // (`desiredFor`), so it never makes a request on its own; a SENT set must leave it out (PRICING_V2_SCOPE_INVALID).
  const storedPoints = stored.points.filter((p) => liveRow(live, p.scope, p.id, p.kind));
  const storedDiscounts = stored.discounts.filter((d) => liveRow(live, d.scope, d.id, 'discount'));
  let points = storedPoints.filter((p) => !scopes.has(scopeKey(p.scope, p.id)));
  // A colour's discount is a row this form cannot draw: an edit of the colour's difference keeps it (row 247).
  let discounts = storedDiscounts.filter((d) => d.scope === 'color' || !scopes.has(scopeKey(d.scope, d.id)));
  for (const { scope, id } of scopes.values()) {
    if (!liveRow(live, scope, id, 'delta')) continue;
    const rows = draftRows(draft, scope, id);
    points = points.concat(rows.points);
    discounts = discounts.concat(rows.discounts);
  }
  // A product's own dollar price is the price-first anchor only: from cost it is refused (V2_SCOPE_INVALID).
  points = points.filter((p) => liveRow(live, p.scope, p.id, p.kind) && !(draft.method === 'cost' && p.scope === 'product'));
  discounts = discounts.filter((d) => liveRow(live, d.scope, d.id, 'discount'));
  const pointsChanged = !same(sortRows(points), sortRows(storedPoints));
  const discountsChanged = !same(sortRows(discounts), sortRows(storedDiscounts));
  if (isNew ? points.length > 0 : pointsChanged) wire.points = sortRows(points);
  if (isNew ? discounts.length > 0 : discountsChanged) wire.discounts = sortRows(discounts);
  if (!opts.cost) return wire;
  // The cost inputs (the owner's): the fields that differ, per scope.
  const inputs: WireInput[] = [];
  const baseEntry = costEntry('base', '', baseFields(draft.cost), baseFields(base.cost));
  if (baseEntry) inputs.push(baseEntry);
  // A model's own minimum profit (row 247): only the rows that changed — a target left out is untouched.
  const profitRows: WireRule[] = [];
  for (const id of new Set([...Object.keys(draft.models), ...Object.keys(base.models)])) {
    if (!live.models.has(id)) continue;
    // «تكلفة مختلفة» is the owner's in both methods (row 254): price-first it moves no price, and still saves.
    const mine = draft.models[id];
    const now = modelCostFields(mine, draft.cost.supplier_currency);
    const entry = costEntry('option', id, now, modelCostFields(base.models[id], base.cost.supplier_currency));
    if (entry) inputs.push(entry);
    const profit = modelProfitRule(mine);
    if (profit !== PROFIT_KEPT && profit !== modelProfitRule(base.models[id])) profitRows.push({ kind: 'target_profit', scope: 'option', scope_id: id, amount_usd: profit ?? '' });
  }
  // A colour's own supplier cost (row 254): the colour level of the chain, both methods.
  for (const id of new Set([...Object.keys(draft.colours), ...Object.keys(base.colours)])) {
    if (!live.colours.has(id)) continue;
    const entry = costEntry('color', id, colourCostFields(draft.colours[id], draft.cost.supplier_currency), colourCostFields(base.colours[id], base.cost.supplier_currency));
    if (entry) inputs.push(entry);
  }
  const minimum = draft.min_profit_usd !== base.min_profit_usd;
  if (inputs.length || minimum || profitRows.length) {
    wire.cost = {};
    if (inputs.length) wire.cost.inputs = inputs;
    // The product's alone keeps the text form; with a model's, the changed rows (the product's first).
    if (profitRows.length) {
      wire.cost.minimum_profit = [...(minimum ? [{ kind: 'target_profit' as const, scope: 'product' as const, amount_usd: cleanUsd(draft.min_profit_usd) ?? '' }] : []), ...profitRows];
    } else if (minimum) wire.cost.minimum_profit = cleanUsd(draft.min_profit_usd);
  }
  return wire;
}

/**
 * The old dinar money keys of a product document or its relations (the clean
 * start, DECISIONS row 222): kept by the save round-trip until the server
 * retires them (addendum A.6), and NEVER shown — the form's «البيانات
 * المرسلة» view drops them, at every depth.
 */
const LEGACY_MONEY_KEY = /(^|_)(price_iqd|adjust_iqd|cost_iqd|surcharge_iqd|commission_iqd)$|^membership_prices$|^direct_surcharge_iqd$/;
export function withoutLegacyMoney(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutLegacyMoney);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => !LEGACY_MONEY_KEY.test(k)).map(([k, v]) => [k, withoutLegacyMoney(v)]));
}

/**
 * THE SAVE NEVER CARRIES A DINAR PRICE (the clean start, addendum A.6): the
 * document's own legacy money keys and the route commissions are left out, so
 * the server keeps every stored value (a key the request does not carry keeps
 * the stored one; a differing one is 409 PRICING_V2_MANAGED). Top-level keys
 * only — the document's other nested objects are not money.
 */
export function docWithoutLegacyMoney<T extends Record<string, unknown>>(doc: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (LEGACY_MONEY_KEY.test(k)) continue;
    out[k] = k === 'preorder_transports' && Array.isArray(v) ? v.map((t) => (t && typeof t === 'object' ? withoutLegacyMoney(t) : t)) : v;
  }
  return out as Partial<T>;
}

/** Is there anything to send? */
export const wireIsEmpty = (w: V2DraftWire): boolean => Object.keys(w).length === 0;

/** The wire but the minimum profit: what a SKU's dollars without profit depend on (the final price's cost). */
export const withoutMinimumProfit = ({ cost, ...rest }: V2DraftWire): V2DraftWire => (cost?.inputs ? { ...rest, cost: { inputs: cost.inputs } } : rest);

// ---------------------------------------------------------- the table view --

export interface SkuLine {
  combo_key: string;
  model_id: string | null;
  option_value_ids: string[];
  color_id: string | null;
  names: V2Names;
  source: V2Source;
  /** Per channel: the row the server answered. */
  channels: Partial<Record<V2Channel, V2TableRow>>;
}

export interface ModelBlock {
  model_id: string | null;
  names: V2Names;
  lead: SkuLine;
  /** SKUs that differ from their model (a colour's difference, an SKU's own price, a blocked route). */
  shown: SkuLine[];
  /** SKUs that follow their model, folded under «▸ n صفوف أخرى تتبع موديلها». */
  folded: SkuLine[];
}

/** The server's rows as one line per SKU, in the server's order. */
export function skuLines(table: readonly V2TableRow[]): SkuLine[] {
  const out = new Map<string, SkuLine>();
  for (const r of table) {
    let line = out.get(r.combo_key);
    if (!line) {
      line = { combo_key: r.combo_key, model_id: r.option_value_ids[0] ?? null, option_value_ids: [...r.option_value_ids], color_id: r.color_id, names: r.names, source: r.source, channels: {} };
      out.set(r.combo_key, line);
    }
    line.channels[r.channel] = r;
    if (r.channel === 'direct_sale') line.source = r.source;
  }
  return [...out.values()];
}

/** The channels any row of the table sells on, in display order. */
export function channelsOf(table: readonly V2TableRow[]): V2Channel[] {
  const seen = new Set(table.map((r) => r.channel));
  return V2_CHANNELS.filter((c) => seen.has(c));
}

/** A line's price as the table compares it: its direct sale's, else its first channel's (in display order). */
const shownPrice = (l: SkuLine): number | null => V2_CHANNELS.map((c) => l.channels[c]).find(Boolean)?.price_iqd ?? null;

/**
 * A SKU priced apart from its model — a colour's difference, its own price, or a blocked channel; a colour on its own
 * cost (row 254) only when that cost moves its price off the block's lead (a purchase writes a colour row for every
 * colour it bought, most at the same cost: those still fold).
 */
const differs = (l: SkuLine, lead: SkuLine) =>
  l.source === 'colour_delta' ||
  l.source === 'sku_fixed' ||
  (l.source === 'colour_cost' && shownPrice(l) !== shownPrice(lead)) ||
  Object.values(l.channels).some((r) => r?.blocked);

/** One block per model: its first SKU leads, the SKUs that differ are shown, the rest fold (§2.2). */
export function modelBlocks(table: readonly V2TableRow[], modelNames: (id: string) => V2Names | null): ModelBlock[] {
  const blocks = new Map<string, ModelBlock>();
  for (const line of skuLines(table)) {
    const key = line.model_id ?? '';
    const block = blocks.get(key);
    if (!block) {
      blocks.set(key, { model_id: line.model_id, names: (line.model_id && modelNames(line.model_id)) || line.names, lead: line, shown: [], folded: [] });
    } else if (differs(line, block.lead)) block.shown.push(line);
    else block.folded.push(line);
  }
  return [...blocks.values()];
}

/** The server's canonical SKU key of a selection (options sorted, the colour last) — packages/pricing skuComboKey's shape. */
export function comboKeyOf(optionIds: readonly string[], colorId: string | null): string {
  const parts = [...optionIds].filter(Boolean).sort().map((id) => `o:${id}`);
  if (colorId) parts.push(`c:${colorId}`);
  return parts.join('|');
}

/** The lowest final price of the table (section ٨ «السعر» → «من … د.ع»), or null. */
export function lowestPrice(table: readonly V2TableRow[]): number | null {
  let low: number | null = null;
  for (const r of table) if (r.price_iqd !== null && !r.blocked && (low === null || r.price_iqd < low)) low = r.price_iqd;
  return low;
}

/** The first SKU of a model (its result line in section ٥): the model alone, else its first colour. */
export function firstLineOf(table: readonly V2TableRow[], modelId: string | null): SkuLine | null {
  return skuLines(table).find((l) => (l.model_id ?? null) === modelId) ?? null;
}

/**
 * The SKU line a model's (or any option value's) card shows: its own colour-less line, else a colour-less
 * line it is in, else a combination whose colour follows its model (no colour difference and no colour cost of
 * its own, row 254 — `colours`, the draft's, when given; else the server's source), else its first combination.
 * The card names the colour when the line has one, so a colour's price is never read as the model's.
 */
export function lineWithOption(table: readonly V2TableRow[], optionId: string, colours?: Readonly<Record<string, ColourDraft>>): SkuLine | null {
  const lines = skuLines(table).filter((l) => l.option_value_ids.includes(optionId));
  const follows = (l: SkuLine) => !colourApart(l, colours);
  // Else a colour with no difference (on its own cost: price-first that cost moves no price) before one with a difference.
  const noDelta = (l: SkuLine) => (colours ? (colours[l.color_id ?? '']?.price ?? 'follow') !== 'delta' : l.source !== 'colour_delta');
  return (
    lines.find((l) => l.model_id === optionId && l.color_id === null) ??
    lines.find((l) => l.color_id === null) ??
    lines.find(follows) ??
    lines.find(noDelta) ??
    lines[0] ??
    null
  );
}

/**
 * Is this line's colour priced apart from its model — a colour difference, or (row 254) the colour's own cost?
 * From the draft's colours when given, else the server's source.
 */
function colourApart(l: SkuLine, colours?: Readonly<Record<string, ColourDraft>>): boolean {
  if (!colours) return l.source === 'colour_delta' || l.source === 'colour_cost';
  const c = colours[l.color_id ?? ''];
  return (c?.price ?? 'follow') === 'delta' || (c?.cost ?? 'follow') === 'own';
}

/** The SKU lines a colour takes, one per model it shows with. */
export function colourLines(table: readonly V2TableRow[], colourId: string): SkuLine[] {
  return skuLines(table).filter((l) => l.color_id === colourId);
}

/** The first pre-order channel a line sells on (the 2×2 bar's «مسبق»), or null. */
export function firstPreorder(line: SkuLine | null): V2TableRow | null {
  if (!line) return null;
  for (const c of V2_CHANNELS) if (c !== 'direct_sale' && line.channels[c]) return line.channels[c]!;
  return null;
}

/** A name in the reader's language (English, then Arabic, when a slot is empty). */
export const nameIn = (n: V2Names | null | undefined, lang: V2Lang): string => (n ? n[lang] || n.en || n.ar || '' : '');

/** Whole dinars, grouped («1,500,000»). */
export const iqdText = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : new Intl.NumberFormat('en-US').format(n));

/**
 * The pre-order's discount the owner sees beside its price («بعد خصم $35.00», row 247): the dollars the server
 * says it took, when the route is priced below the direct price and the discount was not withdrawn; else null.
 */
export function preorderOffOf(pre: V2TableRow | null | undefined, direct: V2TableRow | null | undefined): string | null {
  const o = pre?.owner;
  if (!pre || pre.blocked || !o || o.v2_floor === 'discount_withdrawn' || !o.v2_discount_usd || Number(o.v2_discount_usd) <= 0) return null;
  if (pre.price_iqd === null || !direct || direct.price_iqd === null || pre.price_iqd >= direct.price_iqd) return null;
  return o.v2_discount_usd;
}

/** Row 244 (the owner's answer only): the shelf an SKU's direct price is read from, or null. */
export const shelfOf = (line: SkuLine | null | undefined): { cost_iqd: number; units: number } | null => line?.channels.direct_sale?.owner?.v2_shelf ?? null;

/**
 * §2.1 rule 2: the discount an SKU inherits when its own field is empty — its model's exception when the model
 * has one, else the product's. The SKU field shows it («الموديل: $25.00» / «المنتج: $40.00»).
 */
export function inheritedSkuDiscount(draft: Pick<PriceDraft, 'discount_usd' | 'models'>, modelId: string | null): { from: 'model' | 'product'; usd: string } {
  const m = modelId ? draft.models[modelId] : undefined;
  if (m?.discount === 'exception' && m.discount_usd) return { from: 'model', usd: m.discount_usd };
  return { from: 'product', usd: draft.discount_usd || '0' };
}

/** The owner's minimum-profit placeholder: «يرث ($40.00)» when something above decides, «يرث» alone otherwise. */
export function inheritPlaceholder(inherit: string, inherited: { amount_usd: string | null; amount_iqd: number | null } | null | undefined): string {
  if (inherited?.amount_usd) return `${inherit} (${usdText(inherited.amount_usd)})`;
  if (inherited && inherited.amount_iqd !== null) return `${inherit} (${iqdText(inherited.amount_iqd)})`;
  return inherit;
}

/** Preserve unit-price precision; ordinary dollar amounts still show at least two decimals. */
export function usdText(text: string | null | undefined): string {
  if (text === null || text === undefined || text === '') return '—';
  const n = Number(text);
  if (!Number.isFinite(n)) return text;
  const sign = n < 0 ? '−' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}

/* The final price (the owner's, 2026-10-18): dollars as whole micro-dollars, so no float decides a cent. */
const microsOf = (text: string | null | undefined): bigint | null => {
  const m = typeof text === 'string' ? /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(text.trim()) : null;
  return m ? BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0')) : null;
};
const centsUp = (micros: bigint): bigint => (micros + 9_999n) / 10_000n;
const centsText = (cents: bigint): string => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
const microsText = (micros: bigint): string => `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')}`;
/** A cost-first SKU's dollars as the customer reads them: its `usd_ceil6` rounded UP to the cent (row 248). */
export function usdCentsUp(text: string | null | undefined): string | null {
  const micros = microsOf(text);
  return micros === null ? null : centsText(centsUp(micros));
}

/**
 * THE FINAL PRICE — A TWO-WAY EDITOR OF THE MINIMUM PROFIT T (the owner's, 2026-10-18; T stays the one stored
 * figure). On a cost-first SKU the direct dollars are ceil6((R + T×U + differences×U) ÷ U), R the supplier route
 * or the shelf (row 244): T moves them one for one, so the dollars without profit (`base`) are the CURRENT
 * preview's figure less its own T. The editor keeps all six decimals, before the customer's display rounding. Null
 * when the SKU has no such figure (not priced yet, or its minimum profit is a dinar rule).
 */
export function finalUsdOf(line: SkuLine | null | undefined): { final: string; base: string; cost: string; profit: string } | null {
  const o = line?.channels.direct_sale?.owner;
  const total = microsOf(o?.v2_usd_ceil6);
  const t = microsOf(o?.v2_profit_usd);
  if (!o || total === null || t === null || t > total) return null;
  return { final: microsText(total), base: String(total - t), cost: microsText(total - t), profit: o.v2_profit_usd! };
}

/**
 * A typed final price → its exact minimum profit: T = final − base, in whole micro-dollars. Refused at or
 * below the base — the cost: T is never
 * 0 or less (an empty minimum profit inherits). Null while nothing is typed.
 */
export function profitForFinal(typed: string, base: string): { ok: true; usd: string } | { ok: false; reason: 'below_cost' | 'too_large' } | null {
  const t = toAscii(typed).trim().replace(/,/g, '');
  if (!/\d/.test(t)) return null;
  const x = cleanUsd(t, { zero: true });
  if (x === null) return { ok: false, reason: 'too_large' };
  const over = microsOf(x)! - BigInt(base);
  if (over <= 0n) return { ok: false, reason: 'below_cost' };
  const usd = cleanUsd(microsText(over));
  return usd === null ? { ok: false, reason: 'too_large' } : { ok: true, usd };
}

/**
 * A SKU whose direct dollars T moves one for one: priced from its cost, with no «سعر خاص» of its model or its own
 * (the draft's points, as `draftRows` sends them). On a special price the server takes max(the price, cost + T)
 * (C-9), so «final − T» there is not the cost.
 */
/** The draft a final price reads (`colours` optional: without it the server's source decides a colour's own cost). */
type FinalDraft = Pick<PriceDraft, 'models' | 'skus'> & { colours?: PriceDraft['colours'] };
/**
 * Is this line a final price's reference — priced from cost, on no special price? `strict` also refuses a colour on
 * its own cost (row 254): its price is read from that cost, so a reference it is only when no other line is (a
 * purchase writes a colour row for every colour it bought — every colour then has its own cost, and the field,
 * which names the line's colour, still opens).
 */
const finalFromCost = (draft: FinalDraft, l: SkuLine, strict = true): boolean => {
  const m = l.model_id ? draft.models[l.model_id] : undefined;
  if (m?.price === 'fixed' && cleanUsd(m.usd)) return false;
  if (strict && l.color_id !== null && (draft.colours ? (draft.colours[l.color_id]?.cost ?? 'follow') === 'own' : l.source === 'colour_cost')) return false;
  return !cleanUsd(draft.skus[l.combo_key]?.fixed_usd ?? '') && finalUsdOf(l) !== null;
};

/**
 * The product's reference SKU for its final price: the result bar's line when it takes the product's minimum
 * profit and is priced from cost, else the first that is — a model in «تكلفة مختلفة» with its own (or a kept)
 * minimum profit never is, nor a SKU on a special price, nor a colour on its own cost (row 254).
 */
export function productFinalLine(table: readonly V2TableRow[], lead: SkuLine | null, draft: FinalDraft): SkuLine | null {
  const pick = (strict: boolean) => {
    const follows = (l: SkuLine) => {
      const m = l.model_id ? draft.models[l.model_id] : undefined;
      return !(m && m.cost === 'own' && m.profit !== 'follow') && finalFromCost(draft, l, strict);
    };
    return lead && follows(lead) ? lead : (skuLines(table).find(follows) ?? null);
  };
  // A line whose colour follows first; else (every colour on its own cost) the first priced from cost.
  return pick(true) ?? pick(false);
}

/** A model's («تكلفة مختلفة») reference SKU for its own final price: its card's line when priced from cost, else its first that is. */
export function modelFinalLine(table: readonly V2TableRow[], line: SkuLine | null, modelId: string, draft: FinalDraft): SkuLine | null {
  const pick = (strict: boolean) =>
    line && line.model_id === modelId && finalFromCost(draft, line, strict) ? line : (skuLines(table).find((l) => l.model_id === modelId && finalFromCost(draft, l, strict)) ?? null);
  // A line whose colour follows first; else (every colour on its own cost) the first priced from cost.
  return pick(true) ?? pick(false);
}

/** A signed dollar difference as typed («+2», «−25»). Display only. */
export const signedUsd = (text: string): string => (text.startsWith('-') ? `−$${text.slice(1)}` : `+$${text.replace(/^\+/, '')}`);

/** The rows of a 409's `details.preview` (the review sheet's answer), or null. */
export function previewOf(details: unknown): V2Answer | null {
  const d = details && typeof details === 'object' ? (details as Record<string, unknown>).preview : null;
  return d && typeof d === 'object' && Array.isArray((d as V2Answer).table) ? (d as V2Answer) : null;
}

/** The section a refusal names (3 «الأسعار» or 5 «الخيارات والألوان»), or null. */
export function sectionOf(details: unknown): 3 | 5 | null {
  const s = details && typeof details === 'object' ? (details as Record<string, unknown>).section : null;
  return s === 3 || s === 5 ? s : null;
}

/**
 * A CONTENT SAVE OF A VISIBLE, UNPRICED PRODUCT (catalog-only, DECISIONS rows
 * 239–240; Bambu import spec §B.10): the product is stored ACTIVE, has no V2
 * method yet, is saved ACTIVE again («نشر») and no price was typed. Such a save
 * publishes nothing — the product stays visible and unpriced — so it sends no
 * `pricing_v2` block and the server takes its structure-only save. With a block
 * (the prefilled method alone) the server read it as publishing a price and
 * refused it (409 PRICING_V2_PRICE_MISSING), so the only save that landed was
 * «مسودة», which takes the product off the storefront: every translation fix
 * and every stock entry of the imported catalogue went through hiding it. A
 * hidden or draft product saved «نشر» keeps today's rule (its publish is
 * refused until it is priced); a typed price, or the review sheet's answer,
 * always travels.
 */
export function isContentOnlySave(o: {
  status: 'draft' | 'active';
  storedStatus: string;
  needsMethod: boolean;
  touched: boolean;
  confirming: boolean;
}): boolean {
  return o.status === 'active' && o.storedStatus === 'active' && o.needsMethod && !o.touched && !o.confirming;
}
