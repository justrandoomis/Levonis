/**
 * «مهرجان الشتاء» — THE WINTER FILAMENT PACK, the Worker's half (owner, 2026-12-05, round 2; DECISIONS row 386).
 * The rules and the fixed figures: packages/pricing/src/winterFilamentPack.ts.
 *
 *   · OFFERED while the event runs and its `winterFilamentPack` perk is on (`PricingContext.winterPack`,
 *     judged from the same settings read as the prices) — with every enrolled printer, in place of the
 *     owner's kits. The owner's list is never rewritten: when the event ends its kits are offered again.
 *   · THE PRODUCT is the catalogue's eSUN PLA+ 1 kg, found by its slug (`esun-pla-plus`).
 *   · EACH SPOOL'S COLOUR is the customer's (`kitColors.spool1` … `spool4`) among the product's active
 *     colours, judged for stock at the spools that colour takes × the printer's quantity: a sold-out or
 *     unknown colour is refused (KIT_COLOR_UNAVAILABLE), never swapped; a spool left on «random» takes the
 *     system's pick (`pickRandomColour`, with the room the other spools leave).
 *   · THE LINES are ordinary kit lines (0235), one per colour, written by the cart's kit statements; the
 *     price is fixed by `printerLineDiscount` (worker/lib/printerOffers.ts) from the kit id alone.
 */
import type { Context } from 'hono';
import type { AppContext } from './types';
import { HttpError } from './http';
import { RANDOM_COLOUR, resolveKit, kitUnavailable, type ColourWishes, type KitPricing, type KitPrinter, type ResolvedColour, type ResolvedKit, type ResolvedKitItem } from './printerKits';
import { kitColourUnavailable, pickRandomColour, type ColourCandidate } from './printerOffers';
import { KIT_NOT_OFFERED, type FilamentKit, type Text3 } from '@levonis/pricing/printerServices';
import {
  spoolKey, winterPackKit, winterPackOffers, winterPackTitle,
  WINTER_PACK_BEFORE_UNIT_IQD, WINTER_PACK_PRODUCT_SLUG, WINTER_PACK_SIZES, WINTER_PACK_UNIT_IQD,
  type WinterPackSize,
} from '@levonis/pricing/winterFilamentPack';

/** The eSUN PLA+ product's id (null when the catalogue holds none, or the read fails). */
export async function winterPackProductId(db: D1Database): Promise<string | null> {
  try {
    const row = await db.prepare('SELECT id FROM products WHERE slug = ? LIMIT 1').bind(WINTER_PACK_PRODUCT_SLUG).first<{ id: string }>();
    return row?.id ? String(row.id) : null;
  } catch {
    return null;
  }
}

/** The printer's offer while the pack is offered: its kits are the two packs (ids and titles); else unchanged. */
export function withWinterPacks<T extends { kits: Array<{ id: string; title: Text3 }> }>(offer: T, on: boolean | undefined): T {
  return on ? { ...offer, kits: winterPackOffers() } : offer;
}

/** One spool: its colour key, the colour it takes (null = none can be served) and who picked it. */
export interface WinterPackSpool {
  n: number;
  key: string;
  color_id: string | null;
  chosen: 'chosen' | 'random';
  refusal: { color_id: string; reason: string } | null;
}

export interface ResolvedWinterPack {
  size: WinterPackSize;
  productId: string;
  /** The printer's quantity (each spool is bought once per printer unit). */
  units: number;
  /** The product's colours, judged for ONE spool per printer unit. */
  colours: ResolvedColour[];
  spools: WinterPackSpool[];
  product: { slug: string; name: string; name_ar: string; image: string };
  available: boolean;
  /** Why it cannot be added (the first spool's refusal, or the product's own door). */
  reason: string | null;
  /** The pack as a kit (one item per colour) once every spool has a colour. */
  kit: FilamentKit | null;
  /** That kit judged and priced at the cart's door (only when asked: the add and the re-choose). */
  resolved: ResolvedKit | null;
}

/** The product's colours for one spool per printer unit: a one-item customer-colour kit, judged once and shared by both sizes. */
export async function probeWinterPack(c: Context<AppContext>, productId: string, printer: KitPrinter, pricing: KitPricing): Promise<ResolvedKitItem> {
  const probe: FilamentKit = {
    id: 'winter-pack-probe', active: true, sort: 0, title: winterPackTitle(1), printers: null, discount: null,
    items: [{ product_id: productId, option_value_ids: [], color_id: null, qty: 1, color_mode: 'customer' }],
  };
  const r = await resolveKit(c, probe, { ...printer }, pricing, {});
  return r.items[0];
}

const SOLD_OUT_REASONS = new Set(['OUT_OF_STOCK', 'PREORDER_CAPACITY_EXHAUSTED']);

/**
 * Gives every spool its colour. The customer's picks first (refused when not a colour of the product, or
 * when the spools that chose it do not fit its free stock), then each «random» spool the system's pick
 * among the colours with room left.
 */
export function assignWinterPack(size: WinterPackSize, productId: string, probe: ResolvedKitItem, printerQty: number, wishes: ColourWishes): ResolvedWinterPack {
  const units = Math.max(1, Math.trunc(printerQty) || 1);
  const colours = probe.colors ?? [];
  const used = new Map<string, number>();
  const room = (x: ResolvedColour, count: number) => x.ok && x.free >= count * units;
  const spools: WinterPackSpool[] = [];
  for (let n = 1; n <= size; n++) {
    const key = spoolKey(n);
    const wish = wishes[key];
    if (!wish || wish === RANDOM_COLOUR) {
      spools.push({ n, key, color_id: null, chosen: 'random', refusal: null });
      continue;
    }
    const col = colours.find((x) => x.id === wish);
    const count = (used.get(wish) ?? 0) + 1;
    if (!col || !room(col, count)) {
      const reason = !col ? 'NOT_A_COLOUR' : !col.ok && !SOLD_OUT_REASONS.has(col.reason ?? '') ? col.reason ?? 'UNAVAILABLE' : 'SOLD_OUT';
      spools.push({ n, key, color_id: wish, chosen: 'chosen', refusal: { color_id: wish, reason } });
      continue;
    }
    used.set(wish, count);
    spools.push({ n, key, color_id: wish, chosen: 'chosen', refusal: null });
  }
  for (const s of spools) {
    if (s.chosen !== 'random') continue;
    const open = colours.filter((x) => room(x, (used.get(x.id) ?? 0) + 1));
    const id = pickRandomColour(open.map((x): ColourCandidate => ({
      id: x.id, unit_iqd: x.unit_iqd ?? 0, free: x.free - (used.get(x.id) ?? 0) * units, sort: x.sort,
    })));
    if (!id) continue;
    s.color_id = id;
    used.set(id, (used.get(id) ?? 0) + 1);
  }
  const bad = spools.find((s) => s.refusal || !s.color_id);
  const reason = probe.reason && !probe.colors ? probe.reason : bad ? (bad.refusal ? 'KIT_COLOR_UNAVAILABLE' : 'NO_COLOUR_IN_STOCK') : null;
  const ids = spools.map((s) => s.color_id).filter((x): x is string => !!x);
  return {
    size, productId, units, colours, spools,
    product: { slug: probe.slug, name: probe.name, name_ar: probe.name_ar, image: probe.image },
    available: reason === null,
    reason,
    kit: reason === null ? winterPackKit(size, productId, ids) : null,
    resolved: null,
  };
}

/** The pack for these picks, its colour groups judged and priced at the cart's own door (the add). */
export async function resolveWinterPack(
  c: Context<AppContext>, size: WinterPackSize, productId: string, printer: KitPrinter, pricing: KitPricing, wishes: ColourWishes
): Promise<ResolvedWinterPack> {
  const probe = await probeWinterPack(c, productId, printer, pricing);
  const pack = assignWinterPack(size, productId, probe, printer.qty, wishes);
  if (!pack.kit) return pack;
  const resolved = await resolveKit(c, pack.kit, printer, pricing, {});
  return { ...pack, resolved, available: resolved.available, reason: resolved.available ? null : resolved.items.find((i) => !i.ok)?.reason ?? 'UNAVAILABLE' };
}

/** The refusal of a pack that cannot be added now. */
export function winterPackUnavailable(pack: ResolvedWinterPack): HttpError {
  const bad = pack.spools.find((s) => s.refusal);
  const kitId = `winter-pack-${pack.size}`;
  if (bad?.refusal) return kitColourUnavailable({ kit_id: kitId, product_id: pack.productId, color_id: bad.refusal.color_id, reason: bad.refusal.reason });
  if (pack.resolved && !pack.resolved.available) return kitUnavailable(pack.resolved);
  return new HttpError(409, 'An item of this filament kit cannot be sold right now — choose another kit or skip it.', 'KIT_UNAVAILABLE', {
    kit_id: kitId, product_id: pack.productId, reason: pack.reason,
  });
}

/** The pack while it is not offered (the event ended, its perk is off, or the catalogue holds no eSUN PLA+). */
export function winterPackNotOffered(kitId: string): HttpError {
  return new HttpError(409, 'This filament kit is not offered with this printer.', KIT_NOT_OFFERED, { kit_id: kitId });
}

const spoolTitle = (n: number): Text3 => ({ ar: `البكرة ${n}`, en: `Spool ${n}`, ckb: `ڕۆڵی ${n}` });

/**
 * What the printer page shows of a pack — the kits answer's own shape (`kitPublic`), its figures the
 * fixed ones, and ONE customer-colour item per spool keyed `colour_key` (spool1 …), whose colours say
 * whether they can still take this spool with the others' picks.
 */
export function winterPackPublic(pack: ResolvedWinterPack) {
  const per = WINTER_PACK_UNIT_IQD * pack.size;
  const before = WINTER_PACK_BEFORE_UNIT_IQD * pack.size;
  const room = (x: ResolvedColour, s: WinterPackSpool) => {
    const others = pack.spools.filter((o) => o.n !== s.n && !o.refusal && o.color_id === x.id).length;
    return x.ok && x.free >= (others + 1) * pack.units;
  };
  return {
    id: `winter-pack-${pack.size}`,
    title: winterPackTitle(pack.size),
    available: pack.available,
    discount: null,
    winter_pack: { size: pack.size, unit_iqd: WINTER_PACK_UNIT_IQD, before_unit_iqd: WINTER_PACK_BEFORE_UNIT_IQD },
    price_per_printer_iqd: per,
    before_per_printer_iqd: before,
    discount_per_printer_iqd: before - per,
    total_iqd: per * pack.units,
    before_total_iqd: before * pack.units,
    discount_iqd: (before - per) * pack.units,
    saving_percent: Math.round(((before - per) / before) * 100),
    items: pack.spools.map((s) => ({
      product_id: pack.productId,
      colour_key: s.key,
      title: spoolTitle(s.n),
      slug: pack.product.slug,
      name: pack.product.name,
      name_ar: pack.product.name_ar,
      variant: '',
      option_value_ids: [],
      color_id: s.color_id,
      color_mode: 'customer' as const,
      chosen: s.chosen,
      qty_per_printer: 1,
      qty: pack.units,
      unit_price_iqd: WINTER_PACK_UNIT_IQD,
      before_unit_price_iqd: WINTER_PACK_BEFORE_UNIT_IQD,
      discount_unit_iqd: WINTER_PACK_BEFORE_UNIT_IQD - WINTER_PACK_UNIT_IQD,
      available: !s.refusal && !!s.color_id,
      reason: s.refusal ? 'KIT_COLOR_UNAVAILABLE' : s.color_id ? null : 'NO_COLOUR_IN_STOCK',
      colors: pack.colours.map((x) => ({
        id: x.id, name: x.name, name_ar: x.name_ar, name_ku: x.name_ku, hex: x.hex,
        available: room(x, s), unit_price_iqd: WINTER_PACK_UNIT_IQD, before_unit_price_iqd: WINTER_PACK_BEFORE_UNIT_IQD,
      })),
      random: {
        available: pack.colours.some((x) => room(x, s)),
        color_id: s.chosen === 'random' ? s.color_id : null,
        unit_price_iqd: WINTER_PACK_UNIT_IQD,
        before_unit_price_iqd: WINTER_PACK_BEFORE_UNIT_IQD,
      },
    })),
  };
}

/** Both packs for the kits answer, from ONE look at the product's colours. [] when the catalogue holds no eSUN PLA+. */
export async function winterPacksPublic(c: Context<AppContext>, printer: KitPrinter, pricing: KitPricing, wishes: ColourWishes) {
  const productId = await winterPackProductId(c.env.DB);
  if (!productId) return [];
  const probe = await probeWinterPack(c, productId, printer, pricing);
  return WINTER_PACK_SIZES.map((size) => winterPackPublic(assignWinterPack(size, productId, probe, printer.qty, wishes)));
}
