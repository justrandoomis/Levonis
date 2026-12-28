import Color from 'colorjs.io';
import type { Context } from 'hono';
import { HttpError } from '../http';
import { visibleSql } from '../listing';
import type { AppContext } from '../types';
import { isFilament, visualItems, type Candidate } from './choices';

const swatches = new Map<string, Color>();
const lab = (hex:string) => new Color(hex).to('lab'); // sRGB -> adapted D50 for both inputs
export function difference(sample:Color, hex:string) {
  let color = swatches.get(hex);
  if (!color) {
    if (swatches.size >= 4096) swatches.clear();
    color=lab(hex);
    swatches.set(hex,color);
  }
  return sample.deltaE(color,'2000');
}

interface Row {
  id:string; product_id:string; hex:string; label:string; code:string; source:string;
  brand:string; name:string; template_family:string; spec_fields:string;
}

// Walk only the partial index of specified palette entries. CROSS JOIN keeps
// products on the lookup side. No image or arbitrary colour inferred from a box.
export const paletteSql = `WITH colors AS (
    SELECT product_id,id,hex,name_en label,sku_part code,'color' source
    FROM product_colors INDEXED BY visual_color_hex WHERE active=1 AND hex<>''
    UNION ALL
    SELECT s.product_id,v.id,s.published_hex,v.name_en,
      COALESCE((SELECT value FROM product_external_ids e WHERE e.product_id=s.product_id AND e.scope_kind='option_value'
        AND e.scope_id=v.id AND e.id_type='color_code' AND searchable=1 LIMIT 1),v.sku_part),'official'
    FROM product_option_value_swatches s INDEXED BY visual_published_hex
    CROSS JOIN product_option_values v CROSS JOIN product_option_groups g
    WHERE s.published_hex<>'' AND v.id=s.option_value_id AND v.product_id=s.product_id
      AND v.active=1 AND v.merged_into='' AND g.id=v.group_id AND g.product_id=s.product_id AND g.active=1
  )
  SELECT colors.*,p.name,p.template_family,p.spec_fields,COALESCE(NULLIF(b.name_en,''),b.name_ar,'') brand
  FROM colors CROSS JOIN products p LEFT JOIN brands b ON b.id=p.brand_id AND b.active=1
  WHERE p.id=colors.product_id AND p.composition='' AND `+visibleSql('p',true);

const field = (s:unknown) => typeof s==='string' ? s.trim().slice(0,80) : '';
type Facet = 'brand'|'material'|'finish';
export async function colourItems(c: Context<AppContext>, hex: unknown, raw:unknown) {
  if (typeof hex !== 'string' || !/^#[a-f0-9]{6}$/i.test(hex)) throw new HttpError(400,'Bad swatch','BAD_COLOUR');
  const filter = raw && typeof raw==='object' ? raw as Partial<Record<Facet|'available',unknown>> : {};
  const sample = lab(hex);
  const choices: Record<Facet,Set<string>> = {brand:new Set(),material:new Set(),finish:new Set()};
  const candidates: Candidate[] = [];
  const {results} = await c.env.DB.prepare(paletteSql).all<Row>();
  for (const r of results) {
    if (!/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(r.hex)) continue;
    let spec: Record<string,unknown> = {};
    try { spec=JSON.parse(r.spec_fields) || {}; } catch { /* old optional field */ }
    const type=field(spec.material_type)||field(spec.material);
    if (!isFilament(r.name+' '+type,r.template_family)) continue;
    const name=r.name+' '+r.label;
    const material=type || name.match(/\b(PLA|PETG|ABS|ASA|TPU|PVA|PA6|PA12|PAHT|PPS|PCTG|HIPS|PET|PPA|PC|nylon)\b/i)?.[1].toUpperCase() || '';
    const finish=field(spec.finish)||field(spec.surface_finish)||name.match(/\b(Matte|Silk|Basic|Glossy|Metallic|Galaxy|Sparkle|Marble|Transparent|Translucent|Velvet)\b/i)?.[1]||'';
    const facets = {brand:r.brand,material,finish};
    const keys = Object.keys(choices) as Facet[];
    for (const key of keys) if (facets[key]) choices[key].add(facets[key]);
    if (keys.some(k => field(filter[k]) && facets[k]!==field(filter[k]))) continue;
    candidates.push({product_id:r.product_id,...(r.source==='official'?{option_value_id:r.id}:{color_id:r.id}),
      meta:{...facets,hex:r.hex,code:r.code || r.label.match(/\((\d{5})\)/)?.[1],
        multicolour:/multi.?colou?r|gradient|rainbow|dual|tricolou?r|تدرج|متعدد/i.test(name),
        delta:difference(sample,r.hex)}});
  }
  candidates.sort((a,b) => a.meta!.delta-b.meta!.delta || Number(!!b.option_value_id)-Number(!!a.option_value_id)
    || a.product_id.localeCompare(b.product_id));
  const items: Awaited<ReturnType<typeof visualItems>> = [];
  for (let i=0; i<candidates.length && items.length<12; i+=24) {
    const batch=await visualItems(c,candidates.slice(i,i+24));
    items.push(...batch.filter(i => filter.available!==true || i.available));
  }
  return {status: items.length ? 'similar' : 'none', items:items.slice(0,12),
    facets:{brand:[...choices.brand].sort(),material:[...choices.material].sort(),finish:[...choices.finish].sort()}};
}
