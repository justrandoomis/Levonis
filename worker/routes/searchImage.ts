/**
 * POST /api/search/image accepts a photo scaled on the device. The camera and
 * support assistant share photo analysis, quota, listing rules and pricing.
 * Label translation uses one vision call under the same photo quota.
 */
import { Hono } from 'hono';
import type { AppContext } from '../lib/types';
import { HttpError, badRequest } from '../lib/http';
import { countedBody } from '../lib/bodyLimit';
import { pricingCtx } from '../lib/catalog/cardsRead';
import { IMAGE_MAX_BYTES, photoOf } from '../lib/search/imageSearch';
import { limitPhotoSearch, preparePhoto, searchPhoto } from '../lib/search/photoCatalog';
import { translateLabel } from '../lib/search/translateLabel';

export { IMAGE_DAY_KEY, imageDayUsed, takeDaySlot, type ImageAnswer } from '../lib/search/photoCatalog';

export const searchImageRoutes = new Hono<AppContext>();

searchImageRoutes.post('/image', async (c) => {
  c.header('Cache-Control', 'no-store');
  await limitPhotoSearch(c);
  // A forwarding proxy can omit Content-Length. Count the bytes as they
  // arrive even when the client does provide a length.
  const cap = Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 4096;
  const declaredRaw = c.req.header('content-length');
  const declared = Number(declaredRaw ?? 0);
  if (!Number.isSafeInteger(declared) || declared < 0) throw new HttpError(411, 'Invalid Content-Length.', 'LENGTH_REQUIRED');
  if (declared > cap) throw new HttpError(413, 'The photo is too large.', 'IMAGE_TOO_LARGE');
  const stream = c.req.raw.body;
  if (!stream) throw badRequest('An image is required.', 'INVALID_INPUT');
  const bytes = await new Response(countedBody(stream, cap)).arrayBuffer();
  if (bytes.byteLength > cap) throw new HttpError(413, 'The photo is too large.', 'IMAGE_TOO_LARGE');
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    body = null;
  }
  const photo = photoOf(body && typeof body === 'object' ? body.image : null);
  if (!photo) throw badRequest('image: a JPEG, WebP or PNG data URL is required', 'INVALID_INPUT');

  const source = { camera: c, lang: body?.lang };
  if (body?.mode === 'translate') {
    const { ask, photoBlock } = await preparePhoto(c.env, photo, source);
    const translation = await translateLabel(ask, photoBlock, body.lang);
    return c.json({ success: true, translation });
  }
  const caption = typeof body?.caption === 'string' ? body.caption : undefined;
  const answer = await searchPhoto(c.env, photo, () => pricingCtx(c), caption, source, body?.photoCode);
  return c.json({ success: true, ...answer });
});
