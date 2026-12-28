import type { Env } from '../types';
import { getMediaObject } from '../mediaStorage';
import { catalog } from './indexing/catalog';
import { IndexError } from './indexing/engine';
import { fingerprint, distance, MAX_DISTANCE, RELATIVE_MARGIN } from './compactMatch';
import { decodeCrop } from './compactDecode';
import covers from './compactSeed.json' with { type: 'json' };

// Small, server-only fallback when no private native process is available.
// A release starts with digest-verified public covers. The existing scheduled
// job extends it to the live gallery in bounded batches. Never write queries.
type Ref = [product:string, origin:string, image:string];
type Entry = [key:string, signature:string, refs:Ref[]];
type Snapshot = { rows:Entry[]; cursor:number; checked:number };
const path = 'visual/compact-v1/gal.json';
const maxBytes = 6 * 1024 * 1024;
const capacity = 10_000;
const seed:Snapshot = { rows:covers as Entry[], cursor:0, checked:0 };

async function read(bucket:R2Bucket) {
  const obj = await bucket.get(path);
  if (!obj) return { snapshot:seed, etag:'' };
  if (obj.size > maxBytes) {
    await obj.body.cancel();
    throw new IndexError('compact_size');
  }
  const snapshot = await obj.json<Snapshot>();
  if (!Array.isArray(snapshot.rows) || snapshot.rows.length > capacity || !Number.isInteger(snapshot.cursor)) {
    throw new IndexError('compact_snapshot');
  }
  return { snapshot, etag:obj.etag };
}

interface Source { product_id:string; image_id:string; origin:string; object_key:string }
async function refreshRows(db:D1Database, previous:Entry[]) {
  const { results } = await db.prepare(`WITH `+catalog()+`
    SELECT product_id,image_id,origin,object_key FROM eligible
    ORDER BY object_key,product_id,origin,image_id LIMIT ?`).bind(capacity+1).all<Source>();
  if (results.length>capacity) throw new IndexError('compact_capacity');
  const cache=new Map(previous.map(([key,fp])=>[key,fp]));
  const byKey=new Map<string,Entry>();
  for (const {object_key:key,product_id,origin,image_id} of results) {
    // Only content-addressed references may reuse signatures indefinitely.
    const old = /\/[0-9a-f]{64}\.webp$/.test(key) ? cache.get(key) : '';
    const entry:Entry=byKey.get(key) ?? [key,old ?? '',[]];
    entry[2].push([product_id,origin,image_id]);
    byKey.set(key,entry);
  }
  return [...byKey.values()];
}

export async function compactTick(env:Env, now=Date.now()) {
  const bucket=env.R2_PRIVATE;
  if (!bucket || env.VISUAL_COMPACT!=='1' || env.VISUAL_ENABLED!=='1') return;
  const {snapshot,etag}=await read(bucket);
  let {rows,cursor,checked}=snapshot;
  if (!checked || cursor>=rows.length) {
    if (checked && now-checked < 6*3600_000) return;
    rows=await refreshRows(env.DB,rows);
    checked=now;
    cursor=0;
  }
  // Serial decode keeps wasm allocation bounded. A transient R2 exception
  // leaves the last good object and cursor in place, to retry next tick.
  let remaining=36;
  const end=Date.now()+18_000;
  for (;cursor<rows.length && remaining && Date.now()<end;cursor++) {
    const row=rows[cursor];
    if (row[1]) continue;
    remaining--;
    const object=await getMediaObject(env,'public',row[0]);
    if (!object) continue;
    if (object.size>8*1024*1024) {
      await object.body.cancel();
      continue;
    }
    try {
      row[1]=fingerprint(await decodeCrop(new Uint8Array(await object.arrayBuffer()),'image/webp'));
    } catch(error) {
      if (!(error instanceof IndexError && error.code==='invalid_image')) throw error;
    }
  }
  if (!rows.some(row=>row[1])) {
    if (!rows.length) return;
    if (cursor===rows.length) throw new IndexError('compact_empty');
  }
  const body=JSON.stringify({rows,cursor,checked});
  if (new TextEncoder().encode(body).length>maxBytes) throw new IndexError('compact_size');
  // Conditional single-object publication fences concurrent and stale ticks.
  await bucket.put(path,body,{ onlyIf:etag ? {etagMatches:etag} : {etagDoesNotMatch:'*'} });
}

// Re-check the exact association and every public visibility rule before
// hydrating cards. A stale cover can never select a hidden or moved product.
const verify = `WITH shortlist AS MATERIALIZED (
  SELECT CAST(key AS INTEGER) AS ranking,json_extract(value,'$[0]') AS product_id,
    json_extract(value,'$[1]') AS origin,json_extract(value,'$[2]') AS image_id,
    json_extract(value,'$[3]') AS object_key FROM json_each(?)
), `+catalog(true)+`
SELECT s.product_id,MIN(s.ranking) AS ranking FROM shortlist s
JOIN eligible e USING(product_id,origin,image_id,object_key)
GROUP BY s.product_id ORDER BY ranking LIMIT 10`;

let active=0;
export async function compactSearch(env:Env, bytes:Uint8Array, mime:string, signal:AbortSignal) {
  if (env.VISUAL_ENABLED!=='1'||env.VISUAL_COMPACT!=='1') throw new IndexError('index_not_ready');
  if (active>=2) throw new IndexError('busy');
  if (signal.aborted) throw new IndexError('aborted');
  active++;
  try {
    const query=fingerprint(await decodeCrop(bytes,mime));
    const empty={status:'none' as const,hits:[]};
    if (!query) return empty;
    const snapshot=env.R2_PRIVATE ? await read(env.R2_PRIVATE).then(r=>r.snapshot).catch(()=>seed) : seed;
    if (signal.aborted) throw new IndexError('aborted');
    const rows=snapshot.rows.some(row=>row[1]) ? snapshot.rows : seed.rows;
    if (!rows.length) throw new IndexError('index_not_ready');
    const best=rows.map(([key,fp,refs])=>({key,refs,d:distance(query,fp)}))
      .filter(item=>item.d<=MAX_DISTANCE).sort((a,b)=>a.d-b.d).slice(0,16);
    if (!best.length) return empty;
    const refs=best.filter(hit=>hit.d<=best[0].d+RELATIVE_MARGIN)
      .flatMap(hit=>hit.refs.map(ref=>[...ref,hit.key])).slice(0,48);
    const {results}=await env.DB.prepare(verify).bind(JSON.stringify(refs)).all<{product_id:string}>();
    if (signal.aborted) throw new IndexError('aborted');
    return results.length ? {status:'similar' as const,hits:results.map(({product_id})=>({product_id}))} : empty;
  } finally {
    active--;
  }
}
