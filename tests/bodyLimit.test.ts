/**
 * ONE CEILING FOR EVERY REQUEST BODY (worker/lib/bodyLimit.ts; security round
 * 2026-12-02, DECISIONS row 384).
 *
 * Before: no global check. Any route that reads its body with `c.req.json()`
 * accepted whatever Cloudflare let through (100 MB) and buffered and parsed it
 * in a 128 MB isolate — the sign-in door included, before any session. Now a
 * declared length over the path's ceiling is a 413 before the session load,
 * the deception gate or the route touch the body, and an undeclared (chunked)
 * body fails its read at the ceiling.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { freshDb, asD1, ctx, APEX } from './fixtures/app';
import worker from '../worker/index';
import {
  DEFAULT_BODY_MAX_BYTES,
  FILE_BODY_MAX_BYTES,
  PHOTO_BODY_MAX_BYTES,
  bodyCeilingFor,
  bodyLimit,
  countedBody,
} from '../worker/lib/bodyLimit';
import { HttpError } from '../worker/lib/http';
import { SIMPLE_UPLOAD_HARD_CAP } from '../worker/routes/uploads';
import { SESSION_PART_MAX_BYTES } from '../worker/lib/uploadEntity';
import { MODEL_UPLOAD_CEILING_BYTES } from '../worker/lib/printCloud/settings';
import { WHOLE_BODY_MAX_BYTES } from '../packages/contracts/src/requestFiles';
import { MAX_IMPORT_TOTAL_BYTES } from '../worker/lib/procurementInvoiceImport';
import { IMAGE_MAX_BYTES as SEARCH_IMAGE_MAX_BYTES } from '../worker/lib/search/imageSearch';
import { MAX_BODY_BYTES as CATALOG_IMPORT_MAX_BYTES } from '../worker/lib/catalogImport/auth';
import { MAX_REQUEST_BYTES as STORE_LAYOUT_MAX_BYTES } from '../packages/storeLayout/src/schema';

function realWorker() {
  const raw = freshDb();
  let statements = 0;
  const db = asD1(raw) as unknown as { prepare: (sql: string) => unknown };
  const counting = new Proxy(db, {
    get(target, prop, recv) {
      if (prop === 'prepare') return (sql: string) => { statements++; return target.prepare(sql); };
      if (prop === 'batch') return (...a: unknown[]) => { statements++; return (target as never as { batch: (...x: unknown[]) => unknown }).batch(...a); };
      return Reflect.get(target, prop, recv);
    },
  });
  const env = {
    DB: counting,
    STORE_ROOT_DOMAIN: APEX,
    APP_ORIGIN: `https://${APEX}`,
    EXTRA_ALLOWED_ORIGINS: '',
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
  };
  const call = (path: string, init: RequestInit & { duplex?: 'half' }) =>
    worker.fetch(new Request(`https://${APEX}${path}`, init), env as never, ctx);
  return { call, statements: () => statements };
}

const headers = (len: number, type = 'application/json') => ({
  Host: APEX,
  'CF-Connecting-IP': '9.9.9.9',
  'content-type': type,
  'content-length': String(len),
});

test('an anonymous sign-in with a declared 5 MiB body is a 413 before any database statement', async () => {
  const w = realWorker();
  const res = await w.call('/api/auth/login', { method: 'POST', headers: headers(5 * 1024 * 1024), body: '{}' });
  assert.equal(res.status, 413);
  const body = (await res.json()) as { code?: string; error?: string; details?: { limit_bytes?: number } };
  assert.equal(body.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(body.details?.limit_bytes, DEFAULT_BODY_MAX_BYTES);
  assert.match(String(body.error), /The request is too large/);
  assert.equal(w.statements(), 0, 'no session load, no rate-limit row, no route read');
  // The refusal still carries the security headers (securityHeaders() is outermost).
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.ok(res.headers.get('Strict-Transport-Security'));
});

test('the cart and checkout doors are capped the same way', async () => {
  const w = realWorker();
  for (const path of ['/api/cart/items', '/api/orders', '/api/telegram/webhook', '/api/support/messages']) {
    const res = await w.call(path, { method: 'POST', headers: headers(DEFAULT_BODY_MAX_BYTES + 1), body: '{}' });
    assert.equal(res.status, 413, path);
  }
});

test('a body at or under the ceiling is not refused by the guard', async () => {
  const w = realWorker();
  const res = await w.call('/api/auth/login', { method: 'POST', headers: headers(2), body: '{}' });
  assert.notEqual(res.status, 413);
  const up = await w.call('/api/uploads', { method: 'POST', headers: headers(FILE_BODY_MAX_BYTES, 'multipart/form-data; boundary=x'), body: '--x--' });
  assert.notEqual(up.status, 413, 'a file door keeps its 40 MB files');
  const over = await w.call('/api/uploads', { method: 'POST', headers: headers(FILE_BODY_MAX_BYTES + 1, 'multipart/form-data; boundary=x'), body: '--x--' });
  assert.equal(over.status, 413);
});

test('the ceilings sit above every door\'s own cap, so no legitimate upload is refused', () => {
  const envelope = 64 * 1024;
  for (const [path, own] of [
    ['/api/uploads', SIMPLE_UPLOAD_HARD_CAP],
    ['/api/uploads/sessions/ups_1/parts/3', SESSION_PART_MAX_BYTES],
    ['/api/devices/claims/upload', 40 * 1024 * 1024],
    ['/api/reviews/uploads', 40 * 1024 * 1024],
    ['/api/print-quote/uploads', 40 * 1024 * 1024],
    ['/api/print-cloud/v1/files', MODEL_UPLOAD_CEILING_BYTES],
    ['/api/marketplace/requests/req_1/files', WHOLE_BODY_MAX_BYTES],
    ['/api/admin/import/products', 40 * 1024 * 1024],
    ['/api/admin/procurement/invoice-import', Math.ceil((MAX_IMPORT_TOTAL_BYTES * 4) / 3)],
    ['/api/kyc/upload', 8 * 1024 * 1024],
    ['/api/merchant-application/photo', 8 * 1024 * 1024],
    ['/api/trade-in/requests/tri_1/photos', 8 * 1024 * 1024],
    ['/api/search/image', Math.ceil((SEARCH_IMAGE_MAX_BYTES * 4) / 3) + 4096],
    ['/api/ops/catalog-import/batch', CATALOG_IMPORT_MAX_BYTES],
    ['/api/merchant/store/layout/draft', STORE_LAYOUT_MAX_BYTES],
  ] as const) {
    assert.ok(bodyCeilingFor(path) >= own + envelope, `${path}: ceiling ${bodyCeilingFor(path)} < own cap ${own}`);
  }
  assert.equal(bodyCeilingFor('/api/kyc/upload'), PHOTO_BODY_MAX_BYTES);
  // Exact shapes: a neighbour of a file door stays at the default.
  for (const path of ['/api/auth/login', '/api/uploads/sessions', '/api/uploads/sessions/ups_1/complete', '/api/kyc/submit', '/api/trade-in/requests', '/api/cart/items', '/api/admin']) {
    assert.equal(bodyCeilingFor(path), DEFAULT_BODY_MAX_BYTES, path);
  }
});

test('an undeclared (chunked) body fails its read at the ceiling and is never buffered whole', async () => {
  const app = new Hono();
  app.use('*', bodyLimit() as never);
  let readBytes = -1;
  app.post('/api/echo', async (c) => {
    const text = await c.req.text();
    readBytes = text.length;
    return c.json({ n: text.length });
  });
  app.onError((err, c) => (err instanceof HttpError ? c.json({ code: err.code }, err.status as 413) : c.json({ code: 'X' }, 500)));
  const chunk = new Uint8Array(256 * 1024).fill(0x61);
  let pulled = 0;
  const stream = (total: number) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= total) return controller.close();
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
  const res = await app.request('/api/echo', { method: 'POST', body: stream(DEFAULT_BODY_MAX_BYTES * 3), duplex: 'half' } as RequestInit);
  assert.equal(res.status, 413);
  assert.equal(readBytes, -1, 'the route never held the body');
  assert.ok(pulled <= DEFAULT_BODY_MAX_BYTES + 2 * chunk.byteLength, `pulled ${pulled} bytes, not the whole stream`);

  pulled = 0;
  const ok = await app.request('/api/echo', { method: 'POST', body: stream(chunk.byteLength * 2), duplex: 'half' } as RequestInit);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { n: chunk.byteLength * 2 });
});

test('countedBody passes bytes through untouched below the ceiling', async () => {
  const src = new Response('hello world').body!;
  const out = await new Response(countedBody(src, 11)).text();
  assert.equal(out, 'hello world');
  await assert.rejects(new Response(countedBody(new Response('hello world!').body!, 11)).text(), (e: unknown) => e instanceof HttpError && e.status === 413);
});
