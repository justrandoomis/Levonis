/** Public discovery reads never run the product route, attach sessions or record views.
 * The only serialized objects are built below from individual public fields. */
import type { ShippingItem } from './shipping';
import { SNAPMAKER_U1, type AutomaticCoupon } from '@levonis/pricing/automaticCoupon';
import { promotionForSelection } from './automaticPromotion';
import { servicesOfferFor, WARRANTY_TOTAL_MONTHS } from '@levonis/pricing/printerServices';
import {
  guestWindowAllows,
  pricingCtxForUser,
  saleAvailability,
  shelfInputs,
  withLiveOffer,
  benefitFallbackFor,
  firstUsableDirectSelection,
} from '../routes/products';
import { catalogueSelections, selectionEstimated, selectionKey } from './commercialState';
import { parseProductRow } from './productModel';
import { applyRelations, snapshotFrom, capacityFrom } from './productOverlay';
import { resolveUnitPrice } from './pricing';
import { offerKey, subjectOf } from './offers';
import { publishedPrinterServices, enrolledClasses, offerForLine } from './printerServices';
import { shortDescription, absoluteImageUrl } from './socialPreview';

export type Locale = 'ar' | 'en' | 'ckb';
type Name = { name_ar: string; name_en: string; name_ckb: string };
export const local = (n: Name, locale: Locale) => n[`name_${locale}`] || n.name_en || n.name_ar || n.name_ckb || '';
export const unitCost = (price: number, grams: number, basis = 1000) =>
  Number.isSafeInteger(grams) && grams > 0 && Number.isSafeInteger(price) && price > 0
    ? Math.round((price * basis) / grams)
    : null;

export type PublicSelection = {
  id: string;
  key: string;
  sku: string | null;
  url: string;
  label: string;
  color: string;
  hex: string;
  image: string;
  grams: number | null;
  perKg: number | null;
  per100g: number | null;
  mode: 'direct_sale' | 'preorder' | 'unavailable' | 'unpriced' | 'estimate' | 'configure';
  buyable: boolean;
  price: number | null;
  promotion?: AutomaticCoupon;
  smart: boolean;
  lead: string;
  pack: 'spool' | 'refill' | null;
  options: { id: string; name: string }[];
  colorId: string | null;
  includedFee: number | null;
  warrantyMonths: number | null;
  care: boolean;
  extraPackaging: boolean;
  fullInspection: boolean;
};

const facts = [
  'model',
  'technology',
  'build_volume',
  'enclosure',
  'supported_materials',
  'material_type',
  'diameter',
  'finish',
  'quantity_per_pack',
  'compatibility',
  'in_the_box',
] as const;
export type Fact = (typeof facts)[number];

export async function publicOffers(
  db: D1Database,
  rows: Record<string, unknown>[],
  origin: string,
  lang: Locale,
  delivery?: Map<string, ShippingItem['printer_service']>
) {
  if (!rows.length) return [];
  if (rows.length > 48 || rows.some((r) => r.status !== 'active' || r.composition)) throw new Error('Unexpected discovery scope');
  const [{ views, pooled, offers, usedUp, now }, ctx, services] = await Promise.all([
    shelfInputs(db, rows),
    pricingCtxForUser(db, null),
    publishedPrinterServices(db),
  ]);
  return Promise.all(rows.map(async (row) => {
    const base = parseProductRow(row);
    const view = views.get(base.id);
    if (!view) throw new Error('Missing inventory');
    const doc = applyRelations(base, view);
    const offer = offers.get(offerKey(subjectOf(doc.id)));
    const canSell = row.sellable_now === 1 && !pooled.has(doc.id) && !usedUp.has(doc.id) && guestWindowAllows(offer, ctx, now);
    const inventory = snapshotFrom(view, {
      stock: doc.stock,
      reserved: Number(row.stock_reserved ?? 0),
      low_stock_threshold: null,
    });
    const { skus, overflow } = catalogueSelections(doc, view);
    const priced = new Set(skus.filter((s) => s.priced).map((s) => s.key));
    const common = { inventory, links: view.links, transportDefaults: ctx.transportDefaults };
    const initial = canSell
      ? firstUsableDirectSelection(doc, {
          ...common,
          activeGroupIds: view.has_relations
            ? new Set(view.groups.filter((g) => g.active !== 0 && g.active !== false).map((g) => g.id))
            : undefined,
          accept: (ids, color) => priced.has(selectionKey(ids, color)),
        })
      : null;
    const url = origin + '/product/' + encodeURIComponent(doc.slug);
    const filament = !!doc.spec_fields.material_type && !!doc.spec_fields.diameter && doc.template_family === 'materials';
    const selections: PublicSelection[] = [];
    // Never turn a truncated permutation grid into a price range.
    for (const sku of overflow || pooled.has(doc.id) ? [] : skus) {
      const { ids, colorId, key } = sku;
      const color = colorId ? doc.colors.find((c) => c.id === colorId) : undefined;
      const options = ids.map((id) => doc.options.find((o) => o.id === id)).filter((o) => !!o);
      const variant = view.variants.find((v) => v.active && v.combo_key === key);
      const exact =
        doc.media.find((i) => i.variant_id && i.variant_id === variant?.id) ??
        doc.media.find(
          (i) => !i.variant_id && i.color_id && i.color_id === colorId && (!i.option_value_id || ids.includes(i.option_value_id))
        ) ??
        doc.media.find((i) => !i.variant_id && !i.color_id && ids.includes(i.option_value_id || ''));
      const weight = variant?.net_weight_g ?? color?.net_weight_g ?? options[0]?.net_weight_g ?? doc.dimensions.net_weight_g;
      const grams = filament && weight && weight > 0 ? weight : null;
      let mode: PublicSelection['mode'] = 'unpriced';
      let price: number | null = null;
      let promotion: AutomaticCoupon | undefined;
      let packageOffer;
      const optionText = options.map((o) => o.name_en?.trim() || '');
      const refill = optionText.some((n) => /^(?:filament )?refill\b/i.test(n));
      const spool = optionText.some((n) => /^(?:filament )?with (?:a )?spool\b/i.test(n));
      if (canSell && sku.priced) {
        const available = saleAvailability(doc, {
          ...common,
          optionValueIds: ids,
          colorId,
          qty: 1,
          capacity: capacityFrom(view, ids),
        });
        mode = 'unavailable';
        if (available.selection.complete && available.modes.some((m) => m.type === 'direct_sale' && m.usable)) {
          const resolved = withLiveOffer(
            resolveUnitPrice({
              product: doc,
              optionId: ids[0] ?? null,
              optionValueIds: ids,
              colorId,
              fulfillmentType: 'direct_sale',
              tier: ctx.tier,
              tierActive: ctx.tierActive,
              proPolicy: ctx.proPolicy,
              transportDefaults: ctx.transportDefaults,
              memberFallback: benefitFallbackFor(ctx, doc),
            }),
            doc,
            ctx,
            offer,
            now
          );
          const classes = enrolledClasses(services, { id: doc.id, condition: doc.condition }, ids);
          packageOffer =
            services && classes ? offerForLine(servicesOfferFor(services, classes, doc.id, ids), resolved) : undefined;
          if (delivery && classes && packageOffer) {
            delivery.set(url + (key ? '?v=' + encodeURIComponent(key) : ''), {
              delivery: 'economy',
              delivery_class: classes.delivery_class,
              economy_iqd: packageOffer.delivery?.economy ?? null,
              personal_iqd: null,
            });
          }
          if (selectionEstimated(doc, ids, colorId)) mode = 'estimate';
          else if (classes && !(packageOffer?.anchor && packageOffer.packages.smart)) mode = 'configure';
          else if (
            !resolved.errors.length &&
            Number.isSafeInteger(resolved.unit_subtotal_iqd) &&
            resolved.unit_subtotal_iqd > 0
          ) {
            mode = 'direct_sale';
            if (doc.id === SNAPMAKER_U1) promotion = await promotionForSelection(db, null, row, ids, colorId, resolved);
            price = promotion?.after_iqd ?? resolved.unit_subtotal_iqd;
          } else mode = 'unpriced';
        } else if (available.selection.complete && available.preorder.usable) mode = 'preorder';
      }
      const lead = options[0];
      const included = packageOffer?.anchor && price ? packageOffer.packages.smart?.includes : null;
      const pack: PublicSelection['pack'] = !filament || refill === spool ? null : refill ? 'refill' : 'spool';
      selections.push({
        id: variant?.id || (key ? doc.id + '/' + key : doc.id),
        key,
        sku: variant?.sku || (!key || skus.length === 1 ? doc.sku : null),
        url: key ? url + '?v=' + encodeURIComponent(key) : url,
        label: [...options.map((o) => local(o, lang)), color && local(color, lang)].filter(Boolean).join(' · '),
        color: color ? local(color, lang) : '',
        hex: /^#[0-9a-f]{6}$/i.test(color?.hex || '') ? color!.hex : '',
        image: absoluteImageUrl(exact?.url || color?.image || lead?.image, origin),
        grams,
        perKg: grams && price ? unitCost(price, grams) : null,
        per100g: grams && price ? unitCost(price, grams, 100) : null,
        mode,
        buyable: mode === 'direct_sale',
        price,
        ...(promotion ? { promotion } : {}),
        smart: !!included,
        pack,
        options: options.map((o) => ({ id: o.id, name: local(o, lang) })),
        colorId,
        includedFee: included ? (packageOffer?.anchor?.fee_iqd ?? null) : null,
        warrantyMonths: included
          ? WARRANTY_TOTAL_MONTHS[included.warranty]
          : !packageOffer && price
            ? doc.warranty_base_months
            : null,
        care: included?.care === 'c12',
        extraPackaging: included?.packaging === 'extra',
        fullInspection: included?.inspection === 'full',
        lead:
          mode === 'preorder'
            ? (lang === 'ar' ? lead?.lead_time_text_ar : lang === 'ckb' ? lead?.lead_time_text_ckb : lead?.lead_time_text) || ''
            : '',
      });
    }
    const fields: Partial<Record<Fact, string>> = {};
    for (const key of facts) {
      const value = doc.spec_fields[key];
      if (typeof value === 'string' && value.trim()) fields[key] = shortDescription(value, 480);
    }
    const updated = String(row.updated_at || '');
    return {
      id: doc.id,
      url,
      name: local(doc, lang),
      lang,
      seller: 'LEVONIS',
      currency: 'IQD' as const,
      provenance: 'guest-catalog',
      updated: Number.isFinite(Date.parse(updated)) ? updated : null,
      condition: doc.condition?.kind ?? 'new',
      brand: String(row.public_brand || ''),
      description: shortDescription(doc[`description_${lang}`] || doc.description_en || doc.description_ar, 240),
      image: absoluteImageUrl((doc.media.find((i) => i.primary) ?? doc.media[0])?.url, origin),
      fields,
      initial: initial ? selectionKey(initial.option_value_ids, initial.color_id) : null,
      selections,
      overflow,
    };
  }));
}
export type PublicProduct = Awaited<ReturnType<typeof publicOffers>>[number];
