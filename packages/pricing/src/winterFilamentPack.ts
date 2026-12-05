/**
 * «مهرجان الشتاء» — THE WINTER FILAMENT PACK (owner, 2026-12-05, round 2; DECISIONS row 386).
 *
 * While the event runs and its `winterFilamentPack` perk is on, ANY enrolled printer can be bought with
 * eSUN PLA+ 1 kg spools as a pack of 1 or 4, at EXACTLY 21,000 a spool (4 = 84,000), shown with 24,000
 * struck through per spool — fixed figures: the price never follows the eSUN product's own price or its
 * sale (owner: 21,000 for every printer, even where a printer's own kit is cheaper). The customer picks
 * the COLOUR OF EACH SPOOL from the colours eSUN has in stock; while the pack is offered it REPLACES the
 * owner's kits that carry eSUN, and when the event ends the owner's kits are offered again, unchanged
 * (nothing in the printer-services list is rewritten).
 *
 * IN THE CART it is a kit like the owner's (0235: lines linked to the printer line, following its
 * quantity), with its own id (`winter-pack-1` / `winter-pack-4`) and one line per colour: «red, red, blue,
 * white» is three lines — red ×2, blue ×1, white ×1 per printer unit (`winterPackItems`). The customer's
 * picks travel as `kitColors` keyed by spool (`spool1` … `spool4`; missing = «random», the system's pick).
 *
 * PURE: no D1, no clock. The Worker's half is worker/lib/winterFilamentPack.ts.
 */
import type { FilamentKit, KitItem, Text3 } from './printerServices';

/** The catalogue product: eSUN PLA+ 1 kg, by its stable slug (migrations 0231 name it so). */
export const WINTER_PACK_PRODUCT_SLUG = 'esun-pla-plus';
/** What a spool costs in the pack — fixed. */
export const WINTER_PACK_UNIT_IQD = 21_000;
/** The struck price shown beside it, per spool — fixed. */
export const WINTER_PACK_BEFORE_UNIT_IQD = 24_000;
/** The two pack sizes the owner sells. */
export const WINTER_PACK_SIZES = [1, 4] as const;
export type WinterPackSize = (typeof WINTER_PACK_SIZES)[number];

const PREFIX = 'winter-pack-';

/**
 * The refusal of an owner kit already in a cart while the pack is offered: the checkout refuses it and the
 * cart flags it (`kit.winter_pack_only`), asking for the winter pack instead (coordinator ruling, round 2).
 */
export const KIT_WINTER_PACK_ONLY = 'KIT_WINTER_PACK_ONLY' as const;

/** The kit id of a pack size. */
export const winterPackId = (size: WinterPackSize): string => `${PREFIX}${size}`;

/** The pack size a kit id names, or null for every other kit. */
export function winterPackSize(kitId: unknown): WinterPackSize | null {
  if (typeof kitId !== 'string' || !kitId.startsWith(PREFIX)) return null;
  const n = Number(kitId.slice(PREFIX.length));
  return (WINTER_PACK_SIZES as readonly number[]).includes(n) && kitId === `${PREFIX}${n}` ? (n as WinterPackSize) : null;
}

/** The colour key of the n-th spool (1-based) in `kitColors`. */
export const spoolKey = (n: number): string => `spool${n}`;

/** The pack's name in the three languages. */
export function winterPackTitle(size: WinterPackSize): Text3 {
  return size === 1
    ? { ar: 'باقة الشتاء: بكرة eSUN PLA+ ‏1 كغم', en: 'Winter pack: 1 × eSUN PLA+ 1 kg spool', ckb: 'پاکێجی زستان: 1 ڕۆڵی eSUN PLA+ ‏1 کگم' }
    : { ar: 'باقة الشتاء: 4 بكرات eSUN PLA+ ‏1 كغم', en: 'Winter pack: 4 × eSUN PLA+ 1 kg spools', ckb: 'پاکێجی زستان: 4 ڕۆڵی eSUN PLA+ ‏1 کگم' };
}

/**
 * The pack's name AFTER ordering — the admin order screens, the customer's order, the invoice and the
 * packing note (coordinator ruling, round 2): never the raw id; the colours are said by each line.
 */
export function winterPackOrderName(size: WinterPackSize): Text3 {
  return { ar: `باقة فلامنت الشتاء ×${size}`, en: `Winter filament pack ×${size}`, ckb: `پاکێجی فیلامێنتی زستان ×${size}` };
}

/** The same name for a kit id (null for every other kit). */
export function winterPackOrderNameOf(kitId: unknown): Text3 | null {
  const size = winterPackSize(kitId);
  return size === null ? null : winterPackOrderName(size);
}

/** The packs as the printer's offer lists them (ids and titles; priced by GET /api/products/:slug/kits). */
export function winterPackOffers(): Array<{ id: string; title: Text3 }> {
  return WINTER_PACK_SIZES.map((size) => ({ id: winterPackId(size), title: winterPackTitle(size) }));
}

/**
 * The pack's kit items for these per-spool colours: ONE fixed-colour item per colour, its count per
 * printer unit, in the order the colours first appear. `colourIds.length` is the pack size.
 */
export function winterPackItems(productId: string, colourIds: readonly string[]): KitItem[] {
  const counts = new Map<string, number>();
  for (const id of colourIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].map(([color_id, qty]) => ({ product_id: productId, option_value_ids: [], color_id, qty, color_mode: 'fixed' as const }));
}

/** The pack as a kit, for these per-spool colours. */
export function winterPackKit(size: WinterPackSize, productId: string, colourIds: readonly string[]): FilamentKit {
  return { id: winterPackId(size), active: true, sort: -1, title: winterPackTitle(size), items: winterPackItems(productId, colourIds), printers: null, discount: null };
}

/**
 * Do these cart lines still make this pack for a printer of `printerQty`? Every line is the pack's product
 * with no option, in a colour, holding a whole number of spools per printer unit, and the spools add up to
 * the pack's size per printer unit. (The colours are the customer's: any colour, each judged for stock as
 * an ordinary line.)
 */
export function winterPackLinesMatch(
  size: WinterPackSize,
  productId: string,
  printerQty: number,
  lines: ReadonlyArray<{ product_id: string; option_value_ids: readonly string[]; color_id: string; qty: number }>
): boolean {
  const units = Math.max(1, Math.trunc(printerQty) || 1);
  if (!lines.length || !productId) return false;
  let spools = 0;
  for (const l of lines) {
    if (l.product_id !== productId || l.option_value_ids.length !== 0 || !l.color_id) return false;
    if (!Number.isInteger(l.qty) || l.qty <= 0 || l.qty % units !== 0) return false;
    spools += l.qty / units;
  }
  return spools === size;
}
