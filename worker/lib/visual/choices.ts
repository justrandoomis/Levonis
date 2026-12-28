import type { Context } from 'hono';
import { productCode } from '@levonis/catalog/visualCode';
import { parseSkuComboKey } from '@levonis/pricing/skuChannel';
import { isKitNumber } from '../search/kitNumbers';
import { identifierKey } from '../search/identifiers';
import { HttpError } from '../http';
import { catalogByIds } from '../assist/tools/catalog';
import { pricingCtx, visualQuotes } from '../catalog/cardsRead';
import { visibleSql } from '../listing';
import type { Env, AppContext } from '../types';

export interface Candidate {
  product_id: string;
  variant_id?: string;
  option_value_id?: string;
  color_id?: string;
  meta?: { code?: string; delta: number; hex: string; brand: string; material: string; finish: string; multicolour: boolean };
}

export async function visualItems(c: Context<AppContext>, hits: Candidate[]) {
  const ids = [...new Set(hits.map(h => h.product_id))];
  const db = c.env.DB;
  if (!ids.length) return [];
  const pricing = pricingCtx(c);
  const cards = await catalogByIds(db, {pricing}, ids);
  const listed = new Map(cards.map(item => [item.id, item.card]));
  if (!cards.length) return [];
  const variants = hits.flatMap(h => h.variant_id ? [h.variant_id] : []);
  const combos = new Map<string, string>();
  if (variants.length) {
    const {results} = await db.prepare(`SELECT product_id,id,combo_key FROM product_variants
      WHERE active=1 AND id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(variants)).all<{product_id:string;id:string;combo_key:string}>();
    for (const v of results) combos.set(JSON.stringify([v.product_id,v.id]), v.combo_key);
  }
  const quote = await visualQuotes(db,cards.map(item => item.row),await pricing);
  const seen = new Set<string>();
  return hits.flatMap(hit => {
    const card = listed.get(hit.product_id);
    if (!card) return [];
    const combo = hit.variant_id && combos.get(JSON.stringify([hit.product_id,hit.variant_id]));
    const sel = combo ? parseSkuComboKey(combo) : null;
    if (hit.variant_id && !sel) return [];
    const keys = sel?.option_value_ids ?? (hit.option_value_id ? [hit.option_value_id] : []);
    const colour = sel?.color_id ?? hit.color_id ?? null;
    return quote(card,keys,colour,!!hit.meta).flatMap(row => {
      const k = JSON.stringify([hit.product_id,row.ids,row.colour]);
      if (seen.has(k)) return [];
      seen.add(k);
      const selection = row.ids.length || row.colour || hit.variant_id
        ? {option_value_ids:row.ids,color_id:row.colour,variant_id:hit.variant_id ?? null} : undefined;
      const pack = /\b(refill|(?:with\s+)?spool)\b/i.exec(row.label+' '+String(card.name ?? ''))?.[1];
      return [{product:row.product, selection, label:row.label, pack, ...hit.meta,
        available:'available' in row ? row.available === true : undefined,
        preorder:'preorder' in row ? row.preorder === true : undefined}];
    });
  });
}

// Compare the exact text against live rows, including zeros. No substring,
// normalised-GTIN, internal device/receipt number or serial-number lookup.
export async function barcodeItems(c: Context<AppContext>, code: unknown, format: unknown) {
  const checked = typeof code === 'string' && typeof format === 'string' && productCode({text:code,format});
  if (!checked) throw new HttpError(400,'Invalid product code','INVALID_CODE');
  // Query the same indexed option keys used by text and support search.
  // Never shorten a serial, GTIN or a numeric kit suffix into a sibling.
  const kit = isKitNumber(checked.text);
  const key = kit || /^\d{5}$/.test(checked.text) ? identifierKey(checked.text) : '';
  const alias = kit && /^b[-_]/i.test(checked.text) ? key.slice(1) : '';
  const {results} = await c.env.DB.prepare(`
    WITH sku_matches(product_id,scope,id) AS (
      SELECT product_id,'variant',id FROM product_variants WHERE active=1 AND sku=?1 COLLATE NOCASE
      UNION SELECT product_id,scope_kind,scope_id FROM product_external_ids
        WHERE searchable=1 AND value=?1 COLLATE NOCASE AND id_type IN ('gtin','ean','upc','part_code','bambu_sku_code','mpn','color_code')
      UNION SELECT product_id,'option_value',id FROM product_option_values WHERE active=1 AND sku_part=?1 COLLATE NOCASE AND merged_into=''
      UNION SELECT product_id,'color',id FROM product_colors WHERE active=1 AND sku_part=?1 COLLATE NOCASE
    ), codes(product_id,scope,id) AS (
      SELECT product_id,scope,id FROM sku_matches
      UNION SELECT id,'product','' FROM products WHERE sku=?1 COLLATE NOCASE
      UNION SELECT product_id,scope_kind,scope_id FROM search_identifiers
        WHERE key IN (?2,?3) AND kind IN ('part_code','bambu_sku','color_code','sku','variant_sku') AND ?2<>''
    )
    SELECT codes.* FROM codes CROSS JOIN products p WHERE p.id=codes.product_id AND `+visibleSql('p',true)+`
    ORDER BY scope='variant' DESC,scope='product',codes.product_id,codes.id LIMIT 65`)
    .bind(checked.text,key,alias)
    .all<{product_id:string;scope:string;id:string}>();
  const items = await visualItems(c,results.map(h => ({product_id:h.product_id,
    ...(h.scope === 'variant' ? {variant_id:h.id} : h.scope === 'color' ? {color_id:h.id}
      : h.scope === 'option_value' ? {option_value_id:h.id} : {})})));
  return {status: items.length > 1 || results.length > 64 ? 'choose' : items.length ? 'match' : 'none', items};
}

export async function visualMissing(env: Env) {
  const {results} = await env.DB.prepare(`SELECT v.id,v.product_id,v.combo_key,p.template_family,p.name,v.sku,
    EXISTS (SELECT 1 FROM product_external_ids e WHERE e.product_id=v.product_id AND e.scope_kind='variant'
      AND e.scope_id=v.id AND e.searchable=1 AND e.id_type IN ('gtin','ean','upc')) AS coded
    FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.active=1 AND `+visibleSql('p',true)).all<{
      combo_key:string;product_id:string;name:string;template_family:string;sku:string|null;coded:number}>();
  const colors = await env.DB.prepare(`SELECT product_id,id,'c' kind FROM product_colors WHERE active=1 AND hex<>''
    UNION ALL SELECT product_id,option_value_id,'o' FROM product_option_value_swatches WHERE published_hex<>''`)
    .all<{product_id:string;id:string;kind:string}>();
  const palette = new Set(colors.results.map(r => JSON.stringify([r.product_id,r.kind,r.id])));
  let without_colour = 0, without_barcode = 0;
  for (const v of results) {
    if (!v.sku && !v.coded) without_barcode++;
    const choice = parseSkuComboKey(v.combo_key);
    if (isFilament(v.name,v.template_family) && !(choice && (palette.has(JSON.stringify([v.product_id,'c',choice.color_id])) ||
      choice.option_value_ids.some(k => palette.has(JSON.stringify([v.product_id,'o',k])))))) without_colour++;
  }
  return { variants:results.length, without_colour, without_barcode };
}

const materials = /\b(?:PLA|PETG|ABS|ASA|TPU|TPE|PVA|PPS|PA6|PA12|PAHT|PCTG|PC|HIPS|PET|PPA|POM|nylon|filament)\b|فلمنت|فيلامنت/i;
export function isFilament(name:string,family:string) {
  return (family === 'materials' || family === 'filament' || /\bfilament\b/i.test(name))
    && materials.test(name) && !/\b(resin|dryer|holder|cutter|sensor|buffer|empty spool)\b/i.test(name);
}
