import { Hono, type Context } from 'hono';
import type { AppContext } from '../lib/types';
import { HttpError } from '../lib/http';
import { rateLimit, rateLimitRetryAfter } from '../lib/ratelimit';
import { countedBody } from '../lib/bodyLimit';
import { IMAGE_MAX_BYTES, photoOf } from '../lib/search/imageSearch';
import { searchPhoto } from '../lib/search/photoCatalog';
import { barcodeItems } from '../lib/visual/choices';
import { colourItems } from '../lib/visual/colour';
import { IndexError } from '../lib/visual/indexer';

export { IMAGE_DAY_KEY, imageDayUsed, takeDaySlot } from '../lib/search/photoCatalog';
const CROP_BYTES = 2 * 1024 * 1024;
export const searchImageRoutes = new Hono<AppContext>();

async function bytes(c:Context<AppContext>,cap:number) {
  const length=Number(c.req.header('content-length') ?? 0);
  if (!Number.isSafeInteger(length) || length<0) throw new HttpError(411,'Bad length','BAD_IMAGE');
  if (length>cap) throw new HttpError(413,'Too large','BAD_IMAGE');
  if (!c.req.raw.body) throw new HttpError(400,'Missing data','BAD_IMAGE');
  return new Uint8Array(await new Response(countedBody(c.req.raw.body,cap)).arrayBuffer());
}
async function json(c:Context<AppContext>,cap=2048) {
  const buf=await bytes(c,cap);
  const body=JSON.parse(new TextDecoder().decode(buf));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SyntaxError();
  return body;
}
searchImageRoutes.get('/visual/status',c => {
  c.header('Cache-Control','no-store');
  return c.json({enabled:c.env.VISUAL_ENABLED==='1'});
});

searchImageRoutes.post('/visual/:mode',handle);
searchImageRoutes.post('/image',handle);

async function handle(c:Context<AppContext>) {
  c.header('Cache-Control','private, no-store');
  if (c.env.VISUAL_ENABLED!=='1') return c.json({code:'DISABLED'},404);
  const mode=c.req.param('mode');
  try {
    if (mode==='barcode'||mode==='colour') {
      await rateLimit(c, `visual-${mode}`, 30, 60);
      const data=await json(c);
      return c.json(mode==='barcode' ? await barcodeItems(c,data.code,data.format) : await colourItems(c,data.hex,data.filters,data.cursor));
    }
    if (mode==='product') {
      const type=(c.req.header('Content-Type')||'').split(';')[0].toLowerCase();
      if (!['image/jpeg','image/webp','image/png'].includes(type)) return c.json({code:'BAD_IMAGE'},415);
      const data=await bytes(c,CROP_BYTES);
      return c.json(await searchPhoto(c,data,type,c.req.header('X-Product-Code')));
    }
    if (mode) return c.json({code:'DISABLED'},404);
    const body=await json(c,Math.ceil(IMAGE_MAX_BYTES*4/3)+4096);
    const photo=photoOf(body.image);
    if (!photo || body.mode==='translate') return c.json({code:'BAD_IMAGE'},400);
    const answer=await searchPhoto(c,Uint8Array.from(atob(photo.data),v=>v.charCodeAt(0)),photo.mime,body.photoCode);
    return c.json({success:true,...answer,verdict:answer.status==='match'?'same':answer.status,
      products:answer.items.map(i=>i.product),matched:Object.fromEntries(answer.items.filter(i=>i.selection).map(i=>[String(i.product.id),i.selection]))});
  } catch (e) {
    if (e instanceof IndexError) return c.json({code:e.code==='index_not_ready'?'INDEX_NOT_READY':e.status<500?'BAD_IMAGE':'UNAVAILABLE'},e.status as 503);
    if (e instanceof HttpError) {
      const retry = e.status === 429 ? rateLimitRetryAfter(e) : null;
      if (retry !== null) c.header('Retry-After', String(retry));
      return c.json({code:e.status===429?'RATE_LIMIT':e.status===413?'BAD_IMAGE':e.code},e.status as 400);
    }
    if (e instanceof SyntaxError) return c.json({code:'INVALID_INPUT'},400);
    return c.json({code:'UNAVAILABLE'},503);
  }
}
