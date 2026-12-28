import type { Context } from 'hono';
import { productCode } from '@levonis/catalog/visualCode';
import { parseSkuComboKey } from '@levonis/pricing/skuChannel';
import { isKitNumber } from '../search/kitNumbers';
import { identifierKey, resolveIdentifier } from '../search/identifiers';
import { HttpError } from '../http';
import { catalogByIds } from '../assist/tools/catalog';
import { pricingCtx, visualQuotes } from '../catalog/cardsRead';
import { visibleSql } from '../listing';
import type { Env, AppContext } from '../types';

export interface Swatch {
  code?: string;
  delta: number;
  hex: string;
  brand: string;
  material: string;
  finish: string;
  multicolour: boolean;
  source: 'official' | 'catalog' | 'label';
  colour_name: string;
  exact: boolean;
}

export interface Candidate {
  product_id: string;
  variant_id?: string;
  option_value_id?: string;
  color_id?: string;
  meta?: Swatch;
}

type KeepSelection = (hit:Candidate, ids:string[], colour:string|null, variant?:string) => boolean;

function fixedPack(title:string) {
  const packs = title.match(/\b(?:refills?|(?:(?:with(?:out)?|no)\s+)?spools?)\b/gi);
  return packs?.length === 1 ? packs[0] : undefined;
}

export async function visualItems(c: Context<AppContext>, hits: Candidate[], keep?: KeepSelection) {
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
      const variant = hit.meta
        ? ('variant_id' in row && typeof row.variant_id === 'string' ? row.variant_id : undefined)
        : hit.variant_id;
      if (hit.meta && hit.variant_id && hit.variant_id!==variant) return [];
      if (keep && !keep(hit,row.ids,row.colour,variant)) return [];
      const k = JSON.stringify([hit.product_id,row.ids,row.colour]);
      if (seen.has(k)) return [];
      seen.add(k);
      const selection = row.ids.length || row.colour || variant
        ? {option_value_ids:row.ids,color_id:row.colour,variant_id:variant ?? null} : undefined;
      const title = String(card.name ?? '');
      const pack = hit.meta
        ? ('pack' in row && typeof row.pack === 'string' && row.pack) || fixedPack(title)
        : /\b(refill|(?:with\s+)?spool)\b/i.exec(row.label+' '+title)?.[1];
      // An authored option name can contain an obsolete HEX. Present the selected
      // authoritative chip, keeping the actual names, codes and pack details.
      const label = hit.meta ? row.label.replace(/\(?#[a-f\d]{3}(?:[a-f\d]{3})?\b\)?/gi,'').replace(/\s+/g,' ').trim() : row.label;
      return [{product:row.product, selection, label:label || hit.meta?.colour_name || '', pack, ...hit.meta,
        available:'available' in row ? row.available === true : undefined,
        preorder:'preorder' in row ? row.preorder === true : undefined}];
    });
  });
}

// Each compound query stays below the D1 limit of five terms. The first
// gathers four independently indexed SKU sources, the next adds store codes.
const skuSources = `sku_matches(product_id,scope,id) AS (
      SELECT product_id,'variant',id FROM product_variants WHERE active=1 AND sku=?1 COLLATE NOCASE
      UNION SELECT product_id,scope_kind,scope_id FROM product_external_ids
        WHERE searchable=1 AND value=?1 COLLATE NOCASE AND id_type IN ('gtin','ean','upc','part_code','bambu_sku_code','mpn','color_code')
      UNION SELECT product_id,'option_value',id FROM product_option_values WHERE active=1 AND sku_part=?1 COLLATE NOCASE AND merged_into=''
      UNION SELECT product_id,'color',id FROM product_colors WHERE active=1 AND sku_part=?1 COLLATE NOCASE
    )`;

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
    WITH ${skuSources}, codes(product_id,scope,id) AS (
      SELECT product_id,scope,id FROM sku_matches
      UNION SELECT id,'product','' FROM products WHERE sku=?1 COLLATE NOCASE
      UNION SELECT product_id,scope_kind,scope_id FROM search_identifiers
        WHERE key IN (?2,?3) AND kind IN ('part_code','bambu_sku','color_code','sku','variant_sku') AND ?2<>''
    )
    SELECT codes.* FROM codes CROSS JOIN products p WHERE p.id=codes.product_id AND `+visibleSql('p',true)+`
    ORDER BY scope='variant' DESC,scope='product',codes.product_id,codes.id LIMIT 65`)
    .bind(checked.text,key,alias)
    .all<{product_id:string;scope:string;id:string}>();
  // Catalogues upgrading their identifiers may have the public kit number
  // solely in an option name or prefixed with B-. Use the same bounded,
  // live option verification as the store's text search on a miss.
  if (kit && !results.length) {
    const resolved = await resolveIdentifier(c.env.DB, checked.text);
    for (const hit of (resolved?.exact ?? []).slice(0,65)) {
      results.push({product_id:hit.product_id, scope:hit.scope.kind, id:hit.scope.id});
    }
  }
  const items = await visualItems(c,results.map(h => ({product_id:h.product_id,
    ...(h.scope === 'variant' ? {variant_id:h.id} : h.scope === 'color' ? {color_id:h.id}
      : h.scope === 'option_value' ? {option_value_id:h.id} : {})})));
  return {status: items.length > 1 || results.length > 64 ? 'choose' : items.length ? 'match' : 'none', items};
}

/**
 * A swatch belongs to its live product and selector. Public labels may
 * explicitly contain a HEX, but SKU parts, colour names and images are
 * never converted into colours. Product-wide HEX is safe only when no
 * shade selector exists, including a disabled or merged former choice.
 */
const colorGroup = `(g.kind='color' OR (g.kind IN ('','other') AND
  (lower(trim(g.name_en)) IN ('color','colour','colors','colours','shade','اللون','لون','ڕەنگ')
   OR trim(g.name_ar) IN ('اللون','لون') OR trim(g.name_ckb)='ڕەنگ')))`;
const liveOption = `v.active=1 AND v.merged_into='' AND g.id=v.group_id AND g.product_id=v.product_id AND g.active=1`;
const label = `COALESCE(NULLIF(trim(v.name_en),''),NULLIF(trim(v.name_ar),''),NULLIF(trim(v.name_ckb),''),v.variant_label)`;
const colorLabel = `COALESCE(NULLIF(trim(name_en),''),NULLIF(trim(name_ar),''),name_ckb)`;
const singleShade = `NOT EXISTS (SELECT 1 FROM product_colors c WHERE c.product_id=q.id)
  AND NOT EXISTS (SELECT 1 FROM product_option_groups g WHERE g.product_id=q.id
    AND (g.kind NOT IN ('spool','pack','size','units') OR ${colorGroup}))
  AND NOT EXISTS (SELECT 1 FROM product_option_value_swatches s WHERE s.product_id=q.id)`;
const colourKeys = `('color_hex','colour_hex','material.color_hex','material.colour_hex','color.hex','colour.hex','x.color_hex','x.colour_hex')`;

// Cloudflare D1 refuses a compound SELECT spanning all six sources.
// Keep indexed selector reads separate from product and verified specs.
const selectorSources = `selectors(product_id,id,kind,hex,label,code,source) AS MATERIALIZED (
    SELECT product_id,id,'c',hex,${colorLabel},sku_part,'catalog'
    FROM product_colors INDEXED BY visual_color_hex WHERE active=1 AND hex<>''
    UNION ALL
    SELECT product_id,id,'c',name_en||' '||name_ar||' '||name_ckb,${colorLabel},sku_part,'label'
    FROM product_colors INDEXED BY visual_color_code WHERE active=1 AND hex=''
      AND (name_en LIKE '%#%' OR name_ar LIKE '%#%' OR name_ckb LIKE '%#%')
    UNION ALL
    SELECT s.product_id,v.id,'o',s.published_hex,${label},v.sku_part,'official'
    FROM product_option_value_swatches s INDEXED BY visual_published_hex
    CROSS JOIN product_option_values v CROSS JOIN product_option_groups g
    WHERE s.published_hex<>'' AND v.id=s.option_value_id AND v.product_id=s.product_id AND ${liveOption}
    UNION ALL
    SELECT v.product_id,v.id,'o',v.name_en||' '||v.name_ar||' '||v.name_ckb||' '||v.variant_label,${label},v.sku_part,'label'
    FROM product_option_groups g JOIN product_option_values v ON v.group_id=g.id
    WHERE ${liveOption} AND ${colorGroup}
      AND (v.name_en LIKE '%#%' OR v.name_ar LIKE '%#%' OR v.name_ckb LIKE '%#%' OR v.variant_label LIKE '%#%')
  )`;
export const paletteQuery = (listed:string) => `WITH ${selectorSources}, colors AS (
    SELECT * FROM selectors
    UNION ALL
    SELECT q.id,'','p','','','','catalog' FROM products q
    WHERE q.spec_fields LIKE '%"color_hex"%' AND ${singleShade}
      AND NOT EXISTS (SELECT 1 FROM product_spec_values x WHERE x.product_id=q.id
        AND x.scope_kind='product' AND x.canonical_key IN ${colourKeys})
    UNION ALL
    SELECT x.product_id,x.scope_id,CASE x.scope_kind WHEN 'option_value' THEN 'o' WHEN 'variant' THEN 'v' ELSE 'p' END,
      x.value_text,${label},v.sku_part,
      CASE WHEN x.confidence IN ('official_variant','official_doc','official_page') THEN 'official' ELSE 'catalog' END
    FROM products q CROSS JOIN product_spec_values x INDEXED BY ux_psv_key
    LEFT JOIN product_option_values v ON x.scope_kind='option_value' AND v.id=x.scope_id AND v.product_id=q.id
    LEFT JOIN product_option_groups g ON g.id=v.group_id
    WHERE x.product_id=q.id AND x.canonical_key IN ${colourKeys} AND x.status='verified' AND x.visibility='public' AND x.conflict=''
      AND x.confidence<>'derived' AND x.source_kind<>'derived'
      AND x.value_text<>'' AND x.region IN ('','intl_220v')
      AND ((x.scope_kind='option_value' AND ${liveOption}) OR
        (x.scope_kind='product' AND x.scope_id='' AND ${singleShade}) OR
        (x.scope_kind='variant' AND EXISTS (SELECT 1 FROM product_variants z WHERE z.id=x.scope_id AND z.product_id=q.id AND z.active=1)))
  )
  SELECT colors.*,p.name,p.template_family,p.category_id,p.sub_category_id,p.spec_fields,
    COALESCE(NULLIF(b.name_en,''),b.name_ar,'') brand,
    (SELECT MIN(value) FROM product_external_ids e WHERE e.product_id=colors.product_id
      AND e.scope_kind=CASE colors.kind WHEN 'o' THEN 'option_value' WHEN 'v' THEN 'variant' WHEN 'p' THEN 'product' END
      AND e.scope_id=colors.id AND e.id_type='color_code' AND e.searchable=1 HAVING COUNT(*)=1) external_code
  FROM colors CROSS JOIN products p LEFT JOIN brands b ON b.id=p.brand_id AND b.active=1
  WHERE p.id=colors.product_id AND p.composition='' AND `+listed;

export function normalHex(value:unknown) {
  if (typeof value!=='string') return '';
  const m = /^#?([a-f0-9]{3}|[a-f0-9]{6})$/i.exec(value.trim());
  if (!m) return '';
  const rgb = m[1]!.toUpperCase();
  return '#'+(rgb.length===3 ? rgb.replace(/./g,'$&$&') : rgb);
}

function labelHex(value:string) {
  const values = new Set<string>();
  const token = /(?:^|[\s(/:،,-])(?:(hex)\s*[:=]?\s*)?#([a-f0-9]{6}|[a-f0-9]{3})(?![\w-])/gi;
  for (const match of value.matchAll(token)) {
    // A bare "#123" on a label may be a catalogue code. A dedicated
    // HEX field or a manual query has no such ambiguity.
    if (!match[1] && /^\d{3}$/.test(match[2]!)) continue;
    values.add(normalHex(match[2]));
  }
  return values.size===1 ? [...values][0] : '';
}

const materials = /\b(?:PLA|PETG|ABS|ASA|TPU|TPE|PVA|PPS|PA|PA6|PA12|PAHT|PCTG|PC|HIPS|PET|PPA|POM|nylon|filaments?)\b|فلمنت|فيلامنت|فلامنت/i;
export function isFilament(name:string,family:string,category?:string,subCategory?:string) {
  if (/\b(?:resin|dryer|holder|cutter|sensor|buffer|empty spool|reusable spool|swatches|swatch|laser)\b|ريزن|راتنج|مجفف|حامل|حساس/i.test(name)) return false;
  return family==='filament' || category==='cat_materials_fdm' || subCategory==='cat_materials_fdm' ||
    (family==='materials' && materials.test(name)) || /\bfilaments?\b|فلمنت|فيلامنت|فلامنت/i.test(name);
}

interface PaletteRow {
  product_id:string; id:string; kind:'o'|'c'|'p'|'v'; hex:string; label:string|null; code:string|null;
  external_code:string|null; source:Swatch['source']; brand:string; name:string; template_family:string;
  category_id:string; sub_category_id:string; spec_fields:string;
}

export const scopeKey = (product:string,kind:PaletteRow['kind'],id:string) => JSON.stringify([product,kind,id]);
export const field = (s:unknown) => typeof s==='string' ? s.trim().slice(0,80) : '';
export function specFields(value:string): Record<string,unknown> {
  try { return JSON.parse(value) || {}; } catch { return {}; }
}

export async function readPalette(db:D1Database,paletteSql:string) {
  const {results} = await db.prepare(paletteSql).all<PaletteRow>();
  const palette = new Map<string,PaletteRow & {type:string; finish:string; priority:number}>();
  for (const r of results) {
    const spec=specFields(r.spec_fields);
    const type=field(spec.material_type)||field(spec.material);
    if (!isFilament(r.name+' '+type,r.template_family,r.category_id,r.sub_category_id)) continue;
    const hex = r.source==='label' ? labelHex(r.hex) : normalHex(r.hex || spec.color_hex);
    if (!hex) continue;
    const key=scopeKey(r.product_id,r.kind,r.id);
    const priority = {official:0,catalog:10,label:20}[r.source] + {v:0,o:1,c:2,p:3}[r.kind];
    const old=palette.get(key);
    if (old && old.priority<=priority) continue;
    palette.set(key,{...r,hex,type,priority,label:r.label || (r.kind==='p' ? field(spec.color_name) : ''),
      finish:field(spec.finish)||field(spec.surface_finish)});
  }
  return palette;
}

export async function visualMissing(env: Env) {
  const listed=visibleSql('p',true);
  const {results} = await env.DB.prepare(`SELECT v.id,v.product_id,v.combo_key,p.template_family,p.category_id,p.sub_category_id,p.spec_fields,p.name,v.sku,
    EXISTS (SELECT 1 FROM product_external_ids e WHERE e.product_id=v.product_id AND e.scope_kind='variant'
      AND e.scope_id=v.id AND e.searchable=1 AND e.id_type IN ('gtin','ean','upc')) AS coded
    FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.active=1 AND `+listed).all<{
      id:string;combo_key:string;product_id:string;name:string;template_family:string;category_id:string;sub_category_id:string;
      spec_fields:string;sku:string|null;coded:number}>();
  const palette = await readPalette(env.DB,paletteQuery(listed));
  let without_colour = 0, without_barcode = 0;
  for (const v of results) {
    if (!v.sku && !v.coded) without_barcode++;
    const choice = parseSkuComboKey(v.combo_key);
    const spec = specFields(v.spec_fields);
    if (!isFilament(v.name+' '+(field(spec.material_type)||field(spec.material)),v.template_family,v.category_id,v.sub_category_id)) continue;
    if (palette.has(scopeKey(v.product_id,'p','')) || palette.has(scopeKey(v.product_id,'v',v.id))) continue;
    if (!(choice && ((choice.color_id && palette.has(scopeKey(v.product_id,'c',choice.color_id))) ||
      choice.option_value_ids.some(k => palette.has(scopeKey(v.product_id,'o',k)))))) without_colour++;
  }
  return { variants:results.length, without_colour, without_barcode };
}
