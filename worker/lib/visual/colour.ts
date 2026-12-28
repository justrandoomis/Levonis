import Color from 'colorjs.io';
import type { Context } from 'hono';
import { HttpError } from '../http';
import { visibleSql } from '../listing';
import type { AppContext } from '../types';
import { field, normalHex, paletteQuery, readPalette, scopeKey, visualItems, type Candidate } from './choices';

export const paletteSql = paletteQuery(visibleSql('p',true));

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

type Facet = 'brand'|'material'|'finish';
const facets:Facet[] = ['brand','material','finish'];
const pageSize = 12;
const chunk = 36;

// Literal bounds only. A cursor can skip a chunk and its complete SKU rows,
// never trigger a read of all preceding pages or introduce untrusted SQL.
function pagePosition(cursor:unknown) {
  if (cursor == null) return [0,0] as const;
  if (typeof cursor==='string' && cursor.length<=32) {
    try {
      const match=/^(\d{1,8}):(\d{1,8})$/.exec(atob(cursor));
      if (match && Number(match[1])%chunk===0) return [Number(match[1]),Number(match[2])] as const;
    } catch { /* rejected below */ }
  }
  throw new HttpError(400,'Bad page cursor','BAD_CURSOR');
}

function colourName(value:string) {
  return value.replace(/(?:\(\s*\d{5}\s*\)|\(?#[\da-f]{3}(?:[\da-f]{3})?\b\)?)/gi,'').trim();
}

export async function colourItems(c: Context<AppContext>, input: unknown, raw:unknown, cursor?:unknown) {
  const hex=normalHex(input);
  if (!hex) throw new HttpError(400,'Bad swatch','BAD_COLOUR');
  const [start,offset] = pagePosition(cursor);
  const filter = raw && typeof raw==='object' ? raw as Partial<Record<Facet|'available',unknown>> : {};
  const sample = lab(hex);
  const choices: Record<Facet,Set<string>> = {brand:new Set(),material:new Set(),finish:new Set()};
  const palette=await readPalette(c.env.DB,paletteSql);
  const ranked: Array<{key:string; priority:number; hit:Candidate}> = [];
  for (const [key,r] of palette) {
    const material=r.type || r.name.match(/\b(PLA|PETG|ABS|ASA|TPU|TPE|PVA|PA|PA6|PA12|PAHT|PPS|PCTG|HIPS|PET|PPA|PC|POM|nylon)\b/i)?.[1].toUpperCase() || '';
    const finish=r.finish || r.name.match(/\b(Matte|Silk|Basic|Glossy|Metallic|Galaxy|Sparkle|Marble|Transparent|Translucent|Velvet)\b/i)?.[1] || '';
    const values = {brand:field(r.brand),material,finish};
    for (const k of facets) if (values[k]) choices[k].add(values[k]);
    if (facets.some(k => field(filter[k]) && values[k]!==field(filter[k]))) continue;
    const label = r.label || '';
    const code = r.external_code || label.match(/\((\d{5})\)/)?.[1] || (r.code && /^\d{5}$/.test(r.code) ? r.code : undefined);
    const hit:Candidate = {
      product_id:r.product_id,
      ...(r.kind==='o'?{option_value_id:r.id}:r.kind==='c'?{color_id:r.id}:r.kind==='v'?{variant_id:r.id}:{}),
      meta:{...values,hex:r.hex,code,colour_name:colourName(label) || r.hex,exact:r.hex===hex,source:r.source,
        multicolour:/multi.?colou?r|gradient|rainbow|dual|tri.?colou?r|تدرج|متعدد/i.test(r.name+' '+label),
        delta:difference(sample,r.hex)}
    };
    ranked.push({key,priority:r.priority,hit});
  }
  ranked.sort((a,b) => a.hit.meta!.delta-b.hit.meta!.delta || a.priority-b.priority || a.key.localeCompare(b.key));

  // Resolve each concrete SKU against *all* its sources, even across pages.
  // A closer, weaker source must never displace a published shade.
  const window=ranked.slice(start,start+chunk);
  const keys = new Map(window.map(r=>[r.hit,r.key]));
  const rows=await visualItems(c,window.map(r=>r.hit),(hit,ids,color,variant) => {
    const p=hit.product_id;
    const scopes=[scopeKey(p,'p',''),...ids.map(id=>scopeKey(p,'o',id))];
    if (color) scopes.push(scopeKey(p,'c',color));
    if (variant) scopes.push(scopeKey(p,'v',variant));
    let winner='',priority=Infinity;
    for (const key of scopes) {
      const swatch=palette.get(key);
      if (swatch && swatch.priority<priority) {
        priority=swatch.priority;
        winner=key;
      }
    }
    return keys.get(hit)===winner;
  });

  const items:typeof rows=[];
  let next_cursor:string|null=start+chunk<ranked.length ? btoa((start+chunk)+':0') : null;
  for (let i=offset; i<rows.length; i++) {
    const row=rows[i]!;
    if (filter.available===true && !row.available) continue;
    if (items.length===pageSize) {
      next_cursor=btoa(start+':'+i);
      break;
    }
    items.push(row);
  }
  return {status: items.length ? 'similar' : 'none', items, hex, next_cursor,
    facets:{brand:[...choices.brand].sort(),material:[...choices.material].sort(),finish:[...choices.finish].sort()}};
}
