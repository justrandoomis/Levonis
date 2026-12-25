import { emptyDimensions } from '../../../../lib/productTypes';
import { stockState } from '../../stockState';
import {
  combinationKey, directStockCombinations, emptyPrices, localId,
  type FormValue, type FormVariant, type RelationsState,
} from '../model';

export type Combination = Pick<FormVariant, 'option_value_ids' | 'color_id'>;
export type Stock = Pick<FormVariant, 'stock' | 'low_stock_threshold' | 'reserved'>;
export type ProductStock = Stock & { direct: boolean; name: string; update: (patch: Partial<Omit<Stock, 'reserved'>>) => void };
export type Tab = 'options' | 'colors' | 'inventory';
export type Jump = { key: string; message?: string };

export function tabFor(key: string): Tab | undefined {
  if (/^(option_stock|color_stock|variant|inventory_mode|stock|low_stock_threshold)(:|$)/.test(key)) return 'inventory';
  if (/^color(_hex)?(:|$)/.test(key)) return 'colors';
  if (/^(group|value|value_availability|sale_types)(:|$)/.test(key)) return 'options';
}

// The form validator retains its original keys and Arabic messages. Translate
// the local field feedback here only, leaving server refusal text untouched.
export function variantMessage(key: string, original: string, lang: string): string {
  if (lang !== 'en' && lang !== 'ckb') return original;
  const text = (en: string, ckb: string) => lang === 'en' ? en : ckb;
  switch (key.split(':')[0]) {
    case 'sale_types': return text('Select at least one sales method.', 'لانیکەم شێوازێکی فرۆشتن هەڵبژێرە.');
    case 'group': return text('Enter a group name.', 'ناوی گرووپ بنووسە.');
    case 'value': return text('Enter an option name.', 'ناوی هەڵبژاردە بنووسە.');
    case 'value_availability': return original.includes('طريقة')
      ? text('Choose at least one shipping method for pre-orders.', 'بۆ پێش‌داواکاری لانیکەم شێوازێکی گواستنەوە هەڵبژێرە.')
      : text('Enable direct sale or pre-order.', 'فرۆشتنی ڕاستەوخۆ یان پێش‌داواکاری چالاک بکە.');
    case 'color': return text('Enter a colour name.', 'ناوی ڕەنگ بنووسە.');
    case 'color_hex': return text('Enter a valid HEX colour.', 'کۆدی HEXی دروست بنووسە.');
    case 'option_stock': return text('Enter a direct-sale quantity for this option.', 'بڕی فرۆشتنی ڕاستەوخۆ بۆ ئەم هەڵبژاردەیە بنووسە.');
    case 'variant': return text('Choose an option or colour for this combination.', 'هەڵبژاردە یان ڕەنگێک بۆ پێکهاتەکە هەڵبژێرە.');
    case 'inventory_mode': return text('Add at least one combination.', 'لانیکەم یەک پێکهاتە زیاد بکە.');
    default: return original;
  }
}

// Resolve the server's relation paths against the same ordered arrays sent by relationsToWire.
export function refusalKey(rel: RelationsState, details: unknown, lines: string[]): string | undefined {
  const info = details && typeof details === 'object' ? details as Record<string, unknown> : {};
  const id = info.scope_id ?? info.option_id ?? info.color_id ?? info.id;
  if (id && rel.colors.some(c => c.id === id)) return `color:${id}`;
  if (id && rel.groups.some(g => g.values.some(v => v.id === id))) return `value:${id}`;
  for (const line of [String(info.field ?? ''), ...lines]) {
    const path = /(groups|colors|variants|values)\[(\d+)\](?:\.values\[(\d+)\])?/.exec(line);
    if (!path) {
      // The server also emits <English group name>[i].field and fulfillment.<id>.*.
      for (const g of rel.groups) {
        const start = line.indexOf(`${g.name_en}[`);
        if (start >= 0) {
          const index = /^\[(\d+)\]/.exec(line.slice(start + g.name_en.length));
          const value = index && g.values[Number(index[1])];
          if (value) return `${/stock|reserved/.test(line) ? 'option_stock' : 'value'}:${value.id}`;
        }
        const option = g.values.find(v => line.includes(`fulfillment.${v.id}.`));
        if (option) return `value_availability:${option.id}`;
      }
      if (/^(?:stock|low_stock_threshold):/.test(line)) return 'stock';
      continue;
    }
    const [, kind, index, sub] = path;
    const stock = /stock|reserved/.test(line);
    if (kind === 'variants') {
      const row = rel.variants[+index];
      if (row) return `variant:${row.id}`;
      return 'inventory_mode';
    }
    if (kind === 'colors') {
      const c = rel.colors[+index];
      if (c) return `${stock ? 'color_stock' : line.includes('.hex') ? 'color_hex' : 'color'}:${c.id}`;
      continue;
    }
    const group = rel.groups[+index];
    if (kind === 'groups' && !sub && group) return `group:${group.id}`;
    const v = kind === 'values' ? rel.groups.flatMap(g => g.values)[+index] : group?.values[+sub];
    if (v) return `${stock ? 'option_stock' : 'value'}:${v.id}`;
  }
}

export const directEnabled = (v: FormValue) =>
  v.fulfillments.some(f => f.fulfillment_type === 'direct_sale' && f.enabled);

export function copyOption(source: FormValue, id: string): FormValue {
  // A copy starts with a new identity and no stock, reservations or legacy capacity.
  const reset = { capacity: null, capacity_reserved: 0 };
  return {
    ...source, id, name_en: source.name_en ? `${source.name_en} (copy)` : '',
    name_ar: '', name_ckb: '', sku_part: '', variant_key: '', image: '',
    stock: null, reserved: 0,
    fulfillments: source.fulfillments.map(f => ({
      ...f, ...reset, transports: f.transports.map(t => ({ ...t, ...reset })),
    })),
  };
}

export function newVariant(combo: Combination): FormVariant {
  return {
    id: localId('pv'), ...combo, sku: '', active: true, stock: null, reserved: 0,
    low_stock_threshold: null, dimensions: emptyDimensions(), ...emptyPrices(),
  };
}

/** A single update for all selected colours. A temporarily incompatible shelf stays
 * bound to its own key, even when a filter, link or visibility change hides it. */
export function linkColors(rel: RelationsState, ids: ReadonlySet<string>, links: string[]): RelationsState {
  const next = { ...rel, colors: rel.colors.map(c => ids.has(c.id) ? { ...c, option_value_ids: [...links] } : c) };
  const known = new Set(rel.variants.map(combinationKey));
  const options = new Map(rel.groups.flatMap(g => g.values.map(v => [v.id, v] as const)));
  // Empty colour combinations are already materialised by the existing save
  // boundary. Don't create phantom rows for intermediate checkbox selections.
  const added = directStockCombinations(next).filter(c =>
    !c.color_id && c.option_value_ids.length === 1 && !known.has(combinationKey(c))
  ).map(combo => {
    const row = newVariant(combo);
    // Only a single colour-less option has an unambiguous existing shelf.
    const option = options.get(combo.option_value_ids[0]);
    return option ? { ...row, stock: option.stock, low_stock_threshold: option.low_stock_threshold } : row;
  });
  return { ...next, variants: [...rel.variants, ...added] };
}

export interface InventoryRow {
  key: string;
  combo: Combination;
  level: 'variant' | 'option' | 'color' | 'base';
  source: Stock;
  variant?: FormVariant;
}

export const statusOf = ({ stock, reserved, low_stock_threshold }: Stock) =>
  stockState({ stock, stock_reserved: reserved, low_stock_threshold });

/** Views of the existing counters, never a second set of quantities in component state. */
export function inventoryRows(rel: RelationsState, product: ProductStock): InventoryRow[] {
  const combos = directStockCombinations(rel);
  const values = rel.groups.flatMap(g => g.values);
  if (combos.length) {
    const byKey = new Map(rel.variants.map(v => [combinationKey(v), v]));
    return combos.map(combo => {
      const key = combinationKey(combo);
      const variant = byKey.get(key);
      return { key, combo, level: 'variant', variant, source: variant ?? { stock: null, reserved: 0, low_stock_threshold: null } };
    });
  }
  const rows: InventoryRow[] = [];
  if (rel.inventory_mode === 'VARIANT_COMBINATION') {
    // Older products can have exact shelves without any explicit colour links.
    for (const v of rel.variants) {
      if (!v.active || (v.color_id && !rel.colors.some(c => c.id === v.color_id && c.active))) continue;
      if (v.option_value_ids.length ? !v.option_value_ids.some(id => values.some(o => o.id === id && o.active && directEnabled(o))) : !product.direct) continue;
      rows.push({ key: combinationKey(v), level: 'variant', combo: v, source: v, variant: v });
    }
  }
  if (rel.inventory_mode === 'COLOR' && product.direct) {
    for (const c of rel.colors) {
      if (c.stock !== null) rows.push({ key: `color:${c.id}`, level: 'color', combo: { option_value_ids: [], color_id: c.id }, source: c });
    }
  }
  for (const v of values) {
    if (!directEnabled(v) || (!v.active && v.stock === null)) continue;
    if (rows.some(row => row.level === 'variant' && row.combo.option_value_ids.includes(v.id)) && v.stock !== null) continue;
    rows.push({ key: `option:${v.id}`, level: 'option', combo: { option_value_ids: [v.id], color_id: null }, source: v });
  }
  if (!values.length && !rows.length && product.direct && rel.inventory_mode === 'BASE') {
    rows.push({ key: 'base', level: 'base', combo: { option_value_ids: [], color_id: null }, source: product });
  }
  return rows;
}
