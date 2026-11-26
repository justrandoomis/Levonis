/**
 * THE PRICE BEFORE A CHOICE ON A V2 PRODUCT UNDER A DOLLAR SALE (owner, 2026-11-26: «with price like
 * eSUN PLA plus show 27250 instead of 24000 before he select the option»).
 *
 * The live product, its real numbers: eSUN PLA+ 1 kg, one option «With spool — 1 kg», three colours,
 * Pricing V2 (sku_strict) — every SKU (option × colour) 27,250 IQD direct ($16.99), and a live
 * `fixed_usd` sale at $15.00 = 24,000. A dollar sale prices a SKU only (`fixedUsdAnswerFor` needs the
 * resolved line's SKU), so the option alone, a colour alone and the unchosen base used to resolve the
 * rollback ladder with no sale: 27,250 on the page until a colour was tapped. The card already said
 * 24,000 (its SKU levels). Now every non-SKU level of a V2 product is the lowest of its SKUs, sale
 * included; combinations — what the cart charges — are unchanged.
 *
 * Run: npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PRO_POLICY, resolveUnitPrice, type SkuPriceRow } from '../worker/lib/pricing';
import { applyOfferToResolved, type OfferView } from '../worker/lib/offers';
import type { ProductDoc } from '../worker/lib/productModel';
import { priceLevels, type PricingCtx } from '../worker/routes/products';

const NOW = Date.parse('2026-11-26T12:00:00Z');

const ctx: PricingCtx = {
  tier: 'free',
  tierActive: false,
  membershipActive: false,
  proContext: false,
  proPolicy: DEFAULT_PRO_POLICY,
  transportDefaults: [],
  tierStatus: null,
  benefitRules: [],
  catalogAncestry: null,
  benefitNowIso: '2026-11-26T12:00:00Z',
};

const OPT = 'with-spool';
const COLOURS = ['black', 'grey', 'peach'];

const sku = (colour: string, iqd = 27_250): SkuPriceRow => ({
  combo_key: `o:${OPT}|c:${colour}`,
  channel: 'direct_sale',
  regular_price_iqd: iqd,
  v2: true,
  usd_iqd_rate: '1600',
  usd_cents: 1699,
});

function esun(rows: SkuPriceRow[] = COLOURS.map((c) => sku(c))): ProductDoc {
  return {
    price_iqd: 27_250,
    prime_price_iqd: null,
    pro_price_iqd: null,
    product_cost_iqd: null,
    composition: '',
    selling_type: 'direct_sale',
    sale_types: ['direct_sale'],
    options: [{ id: OPT, name_en: 'With spool — 1 kg', name_ar: 'مع البكرة', active: true, group_en: 'نوع العبوة' }],
    colors: COLOURS.map((id, order) => ({ id, hex: '#000000', order, active: true, option_id: OPT, option_ids: [OPT] })),
    preorder_transports: [],
    warranty_plans: [],
    sku_strict: true,
    sku_prices: rows,
  } as unknown as ProductDoc;
}

const sale: OfferView = {
  window: {
    id: 'ofw_esun',
    starts_at: null,
    ends_at: null,
    required_tiers: [],
    offer_price_mode: 'fixed_usd',
    offer_price_iqd: null,
    discount_percent: null,
    discount_iqd: null,
    plus_price_iqd: null,
    locked_preview: false,
    active: true,
    usd_prices: [{ model_id: '', cents: 1500 }],
  },
  limits: null,
};

/** What the cart charges for one SKU: the resolver with the whole selection, the sale applied. */
const cartLine = (doc: ProductDoc, colour: string) =>
  applyOfferToResolved(
    resolveUnitPrice({ product: doc as never, optionId: OPT, optionValueIds: [OPT], colorId: colour, tier: 'free', tierActive: false }),
    sale,
    'free',
    false,
    NOW,
    doc
  ).resolved;

test('eSUN PLA+: before any choice the page opens on 24,000 (struck 27,250), the price every SKU is charged', () => {
  const doc = esun();
  for (const c of COLOURS) assert.equal(cartLine(doc, c).unit_subtotal_iqd, 24_000, `the cart charges ${c} at 24,000`);

  const levels = priceLevels(doc, ctx, sale, NOW);
  assert.equal(levels.base.unit_subtotal_iqd, 24_000, 'the unchosen figure is the sale price, not 27,250');
  assert.equal(levels.base.offer_before_iqd, 27_250);
  assert.equal(levels.base.offer_saving_percent, 12);
  assert.equal(levels.base_from, false, 'one option, one price: no «يبدأ من»');
  assert.equal(levels.option[OPT]!.unit_subtotal_iqd, 24_000, 'the option chosen, no colour yet');
  for (const c of COLOURS) {
    assert.equal(levels.color[c]!.unit_subtotal_iqd, 24_000, `a colour alone (${c})`);
    assert.equal(levels.combo[`${OPT}|${c}`]!.unit_subtotal_iqd, cartLine(doc, c).unit_subtotal_iqd, `the pair ${c} is the cart's figure`);
  }
});

test('no sale: every level stays 27,250 — the fix moves no figure the ladder already had right', () => {
  const levels = priceLevels(esun(), ctx, null, NOW);
  assert.equal(levels.base.unit_subtotal_iqd, 27_250);
  assert.equal(levels.option[OPT]!.unit_subtotal_iqd, 27_250);
  assert.equal(levels.base.offer_before_iqd, undefined);
});

test('colours priced apart: the option level is its cheapest SKU, never the ladder’s highest', () => {
  // Without a sale: black 27,250, grey 25,000, peach 29,000. The option alone names no SKU.
  const doc = esun([sku('black', 27_250), sku('grey', 25_000), sku('peach', 29_000)]);
  const levels = priceLevels(doc, ctx, null, NOW);
  assert.equal(levels.option[OPT]!.unit_subtotal_iqd, 25_000);
  assert.equal(levels.base.unit_subtotal_iqd, 25_000);
  assert.equal(levels.color.peach!.unit_subtotal_iqd, 29_000, 'a colour of one option is its one SKU');
});

test('a product that is not V2 keeps its single-level arithmetic', () => {
  const doc = { ...esun(), sku_strict: undefined, sku_prices: [] } as unknown as ProductDoc;
  const levels = priceLevels(doc, ctx, null, NOW);
  assert.equal(levels.option[OPT]!.unit_subtotal_iqd, 27_250);
});
