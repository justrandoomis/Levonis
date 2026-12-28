import type { Context } from 'hono';
import type { AppContext } from './types';
import { isPlatformAdmin } from './http';

// Only the release tree is uploaded. This prefix is already Worker-first
// (/api/*) and network-only in the service worker. Never proxy an arbitrary
// path, return an SPA fallback, or carry the asset layer's caching headers.
export async function serveAdminAsset(c: Context<AppContext>): Promise<Response> {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  });
  const missing = () => new Response(null, { status: 404, headers });
  const file = c.req.param('file');
  if (!isPlatformAdmin(c) || !file || !/^[a-f0-9]{24}\.(?:js|css)$/.test(file)) return missing();
  const url = new URL('/api/admin/ui/' + file, c.req.url);
  const asset = await c.env.ASSETS.fetch(new Request(url));
  const mime = asset.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  const css = file.endsWith('.css');
  if (asset.status !== 200 || (css ? mime !== 'text/css' : mime !== 'text/javascript' && mime !== 'application/javascript')) {
    return missing();
  }
  headers.set('Content-Type', css ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
  return new Response(asset.body, { headers });
}
