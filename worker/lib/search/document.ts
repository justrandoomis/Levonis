/**
 * WHAT OF A PRODUCT IS SEARCHABLE, AND HOW HEAVILY.
 *
 * The one decision here is which text goes in and under which weight, and it
 * is a decision about what a shopper actually types. Two things follow from
 * that, and both are the opposite of "index everything":
 *
 *   THE HASHTAGS ARE AMONG THE BEST SIGNALS IN THIS DATABASE, not an
 *   afterthought. The owner tags products richly — the X2D carries #x2d,
 *   #x2d-combo, #bambu-lab, #dual-nozzle, #ams-2-pro, #multi-material, #fdm,
 *   #3d-printer — which is a hand-written list of the exact words a customer
 *   would search for, already attached to the right product. They are weighted
 *   just below the brand.
 *
 *   THE DESCRIPTION IS WEIGHTED ALMOST TO NOTHING. Half the accessory
 *   catalogue says "compatible with Bambu Lab" somewhere in its copy. At an
 *   equal weight, searching «بامبو» would bury the Bambu printer under every
 *   product that mentions one — the classic failure of a naive index, and the
 *   reason weights exist at all.
 *
 * SECTION AND BRAND NAMES ARE INDEXED ON THE PRODUCT, not joined at query
 * time. «طابعات» is a word about the SECTION, and a shopper typing it means
 * "show me what is in there". Resolving that through a join on every search
 * would cost a read; folding the names in when the product is saved costs
 * nothing at query time and is correct for exactly as long as the names are.
 */

import { variantKeyFrom, variantLabelFallback } from '../availability';
import type { SearchDoc } from './index';
import type { IdentifierSelection } from './identifiers';

/** Just enough of a product to index it. Everything is optional: a draft row
 *  half-filled in by the admin form must not throw on the way to the index. */
export interface IndexableProduct {
  id: string;
  name?: unknown;
  name_ar?: unknown;
  name_ku?: unknown;
  name_ckb?: unknown;
  description?: unknown;
  /** The Arabic and Sorani descriptions (`#doc:6`): `products.description_ar`
   *  and `description_ku` (ProductDoc's `description_ckb`). */
  description_ar?: unknown;
  description_ku?: unknown;
  description_ckb?: unknown;
  hashtags?: unknown;
  sku?: unknown;
  /** Resolved by the caller — the index holds names, not ids. */
  brandName?: string | null;
  /** The brand's name in every language it is written in (`#doc:6`). */
  brandNames?: string[];
  /** Section names, every language of each. */
  categoryNames?: string[];
  /**
   * The SKUs of the product's active variants (`product_variants.sku`): the
   * code on the box of one colour or one size. Indexed at the option names'
   * weight, since a variant is what they name.
   */
  variantSkus?: string[];
  /** Option and colour names: "Combo", "Dual nozzle", "Jade White". */
  variantNames?: string[];
  /**
   * The product's search aliases (./aliases.ts, migration 0194): its
   * searchable external ids — a colour code «10101», a part code «FAP035», a
   * SKU code — and its identity model and series («H2D», «X1 Series»). Read by
   * the caller through `loadSearchAliases`, the one loader both index writers
   * use; indexed beside the option names, at their weight.
   */
  aliases?: string[];
}

const text = (v: unknown): string[] => (typeof v === 'string' && v.trim() ? [v] : []);

/** A JSON array column, read defensively — it is user data via the form. */
function list(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  if (typeof v === 'string' && v.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function toSearchDoc(p: IndexableProduct): SearchDoc {
  return {
    productId: String(p.id),
    fields: {
      // THE NAME IN EVERY LANGUAGE THE SHOP HOLDS IT IN. A product's English
      // name is never translated in this storefront (§3/§12), so the Arabic
      // and Kurdish names are the only place an Arabic-speaking customer's own
      // words for it are written down.
      name: [...text(p.name), ...text(p.name_ar), ...text(p.name_ku), ...text(p.name_ckb), ...text(p.sku)],
      brand: [...(p.brandName ? [p.brandName] : []), ...(p.brandNames ?? []).filter((b) => typeof b === 'string' && b.trim() !== '')],
      // Model and option names, the variants' own SKUs, and the aliases a
      // shopper types for the product itself (a colour code, a part code, the
      // model it belongs to).
      model: [
        ...(p.variantNames ?? []),
        ...(p.variantSkus ?? []).filter((v) => typeof v === 'string' && v.trim() !== ''),
        ...(p.aliases ?? []).filter((a) => typeof a === 'string' && a.trim() !== ''),
      ],
      hashtag: list(p.hashtags),
      category: (p.categoryNames ?? []).filter((c) => typeof c === 'string' && c.trim() !== ''),
      // EVERY LANGUAGE THE PRODUCT IS DESCRIBED IN (`#doc:6`). Only the English
      // description was read, so a shopper's Arabic or Sorani words for what a
      // product DOES («مقاوم للحرارة», «بۆ چاپکردن») found nothing the shop had
      // translated. Still weight 1, so prose never outranks a name.
      description: [...text(p.description), ...text(p.description_ar), ...text(p.description_ku), ...text(p.description_ckb)],
    },
  };
}

/** An array column that holds objects, read defensively: it is the JSON
 *  mirror on `products`, written by the save path and by nothing else. */
function objectList(v: unknown): Record<string, unknown>[] {
  const arr: unknown = Array.isArray(v)
    ? v
    : typeof v === 'string' && v.trim().startsWith('[')
      ? (() => {
          try {
            return JSON.parse(v) as unknown;
          } catch {
            return [];
          }
        })()
      : [];
  return Array.isArray(arr) ? arr.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
}

/**
 * The option and colour names of a stored product row — `variantNames` for
 * `toSearchDoc`, read straight out of the `options` / `colors` JSON mirror.
 *
 * WHY THIS EXISTS AT ALL. «كومبو» is an OPTION name on this shop's products,
 * not part of any product's name: "X2D Combo" is a selection under
 * "Bambu Lab X2D". A document built without these finds nothing for it. The
 * product save path had them and the cron backfill did not, so every product
 * the owner had not re-saved since the index landed was unfindable by the one
 * word half of them are sold under. One reader now, used by both.
 *
 * THE LEGACY SPELLINGS ARE READ TOO (`name`, `name_ku`). They are what
 * `upgradeOptions` falls back to for a row written before 0055 named the
 * three languages apart — and a backfill exists precisely for the rows nobody
 * has re-saved since, which are the rows most likely to be in the old shape.
 * Nothing is translated or invented here: only what is written down is
 * indexed.
 */
export function variantNamesFrom(options: unknown, colors: unknown): string[] {
  const out: string[] = [];
  for (const item of [...objectList(options), ...objectList(colors)]) {
    for (const key of ['name_en', 'name_ar', 'name_ckb', 'name', 'name_ku']) {
      const v = item[key];
      if (typeof v === 'string' && v.trim() !== '') out.push(v);
    }
  }
  return out;
}

/**
 * The option values or colours of a stored row's `options` / `colors` JSON
 * mirror as `{ id, names }` — what the identifier lane (./identifiers.ts)
 * reads a colour code «(10100)» or a size «0.4mm» from. Every spelling the
 * mirror holds, legacy ones included (see `variantNamesFrom`); an entry
 * without an id names no selection and is skipped.
 */
export function selectionNamesFrom(list: unknown, forIndex = false) {
  const out: IdentifierSelection[] = [];
  for (const item of objectList(list)) {
    const id = item.id;
    if (typeof id !== 'string' || id === '') continue;
    // The resolver rechecks live rows (including discontinued colour links).
    // Other users, like the assistant, only need active public choices.
    if (!forIndex && (item.active === false || item.active === 0)) continue;
    const names: string[] = [];
    for (const key of ['name_en', 'name_ar', 'name_ckb', 'name', 'name_ku']) {
      const v = item[key];
      if (typeof v === 'string' && v.trim() !== '') names.push(v);
    }
    if (typeof item.variant_label === 'string' && item.variant_label.trim() && !names.includes(item.variant_label)) names.push(item.variant_label);
    out.push({
      id, names,
      ...(forIndex && typeof item.variant_key === 'string' && item.variant_key ? { variantKey: item.variant_key } : {}),
      ...(forIndex && typeof item.sku_part === 'string' && item.sku_part ? { skuPart: item.sku_part } : {}),
    });
  }
  return out;
}

/**
 * Use the option rows that will exist after the write. Older imports left
 * some fields (often a translated name or a supplier label) only in the
 * JSON mirror. Fill those gaps by id, without restoring removed values or
 * giving an outdated spelling equal weight with a populated column.
 */
export function optionIdentifiersFrom(mirror: unknown, values: unknown): IdentifierSelection[] {
  const rows = objectList(values);
  if (!rows.length) return selectionNamesFrom(mirror, true);
  const byId = new Map(objectList(mirror).map((item) => [item.id, item]));
  const present = (value: unknown) => typeof value === 'string' && value.trim() !== '';
  const merged = rows.map((row) => {
    const old = byId.get(row.id);
    if (!old) return row;
    const item = { ...old };
    for (const key of ['name_en', 'name_ar', 'name_ckb', 'variant_label', 'variant_key', 'sku_part']) {
      if (present(row[key])) item[key] = row[key];
    }
    if (present(row.name_en)) delete item.name;
    if (present(row.name_ckb)) delete item.name_ku;
    // upgradeOptions derives missing labels and keys on a document save.
    // A derived copy of a superseded name must not reintroduce its code.
    const oldName = old.name_ar || old.name_en || old.name;
    if (typeof oldName === 'string' && !present(row.variant_label) && old.variant_label === variantLabelFallback(oldName)
        && oldName !== (item.name_ar || item.name_en || item.name)) {
      delete item.variant_label;
    }
    if (typeof old.variant_label === 'string' && old.variant_label !== item.variant_label
        && !present(row.variant_key) && old.variant_key === variantKeyFrom(old.variant_label)) {
      delete item.variant_key;
    }
    return item;
  });
  return selectionNamesFrom(merged, true);
}
