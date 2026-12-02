/**
 * ONE CEILING FOR EVERY REQUEST BODY (security round 2026-12-02, DECISIONS row 384).
 *
 * Cloudflare lets a request body through up to its plan limit (100 MB on this
 * zone's plan) and a Worker isolate has 128 MB. Most routes read their body
 * with `c.req.json()` / `jsonObject(c)` and no size check, so one anonymous
 * POST of ~100 MB of JSON to any of them — the sign-in door, the cart, a
 * webhook — made the isolate buffer and parse it, and an isolate that runs out
 * of memory takes every other request it is serving down with it. The routes
 * that take files already capped their own bodies; the rest had nothing.
 *
 * THE RULE. A body-carrying request may declare at most the ceiling of its
 * path: 4 MiB for an ordinary JSON door (the largest legitimate one is the
 * photo search's ~2 MB data URL), 9 MiB for the three single-photo doors,
 * 41 MiB for the file doors whose own cap is 40 MB (and for the platform
 * admin API, whose ZIP import, invoice reading and Creative Studio files stay
 * under it). Each route's own, tighter check still applies after this one.
 *
 *   - With `Content-Length` (every browser `fetch` / form post / sendBeacon):
 *     refused with 413 before anything reads a byte — no D1, no session.
 *   - Without it (a chunked stream): the body is counted as the route reads
 *     it and the read fails at the ceiling, so nothing past it is ever held.
 *     The stream is not buffered here: a guard that copied the body would
 *     itself be the memory problem it exists to prevent.
 *
 * Runs before the session load and the deception gate, so neither reads a
 * body the route would refuse.
 */
import type { Context, Next } from 'hono';
import { HttpError } from './http';
import type { AppContext } from './types';

const MiB = 1024 * 1024;

/** An ordinary JSON / text / form door. */
export const DEFAULT_BODY_MAX_BYTES = 4 * MiB;
/** The single-photo doors (8 MB pictures) plus the multipart envelope. */
export const PHOTO_BODY_MAX_BYTES = 9 * MiB;
/** The file doors (40 MB files) plus the multipart envelope. */
export const FILE_BODY_MAX_BYTES = 41 * MiB;

/**
 * The doors that take more than the default, by path. Exact shapes only, so a
 * new route under the same prefix starts at the default and has to be named
 * here to get more.
 */
const LARGER: ReadonlyArray<{ re: RegExp; max: number }> = [
  // The platform admin API (apex-only, staff-only): ZIP import (40 MB),
  // procurement invoice reading (22 MB of base64 pages), Creative Studio files,
  // template ZIPs, site media, admin trade-in intake photos.
  { re: /^\/api\/admin\//, max: FILE_BODY_MAX_BYTES },
  // The upload doors (worker/routes/uploads.ts SIMPLE_UPLOAD_HARD_CAP,
  // uploadSessions.ts parts: SESSION_PART_MAX_BYTES).
  { re: /^\/api\/uploads\/?$/, max: FILE_BODY_MAX_BYTES },
  { re: /^\/api\/uploads\/sessions\/[^/]+\/parts\/[^/]+$/, max: FILE_BODY_MAX_BYTES },
  { re: /^\/api\/devices\/claims\/upload$/, max: FILE_BODY_MAX_BYTES },
  { re: /^\/api\/reviews\/uploads$/, max: FILE_BODY_MAX_BYTES },
  { re: /^\/api\/print-quote\/uploads$/, max: FILE_BODY_MAX_BYTES },
  { re: /^\/api\/print-cloud\/v1\/files$/, max: FILE_BODY_MAX_BYTES },
  { re: /^\/api\/marketplace\/requests\/[^/]+\/files$/, max: FILE_BODY_MAX_BYTES },
  // Single photos (8 MB).
  { re: /^\/api\/kyc\/upload$/, max: PHOTO_BODY_MAX_BYTES },
  { re: /^\/api\/merchant-application\/photo$/, max: PHOTO_BODY_MAX_BYTES },
  { re: /^\/api\/trade-in\/requests\/[^/]+\/photos$/, max: PHOTO_BODY_MAX_BYTES },
];

export function bodyCeilingFor(path: string): number {
  for (const { re, max } of LARGER) if (re.test(path)) return max;
  return DEFAULT_BODY_MAX_BYTES;
}

export function payloadTooLarge(max: number): HttpError {
  return new HttpError(
    413,
    'الطلب أكبر من المسموح. / The request is too large. / داواکارییەکە لە ڕادەی ڕێگەپێدراو گەورەترە.',
    'PAYLOAD_TOO_LARGE',
    { limit_bytes: max }
  );
}

/** A stream that fails once more than `max` bytes have passed through it. */
export function countedBody(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) {
          controller.error(payloadTooLarge(max));
          return;
        }
        controller.enqueue(chunk);
      },
    })
  );
}

export function bodyLimit() {
  return async (c: Context<AppContext>, next: Next) => {
    const method = c.req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
    const raw = c.req.raw;
    const max = bodyCeilingFor(c.req.path);
    const declared = raw.headers.get('content-length');
    if (declared !== null && declared.trim() !== '') {
      const n = Number(declared);
      // A malformed length is the platform's to refuse; a declared one over the ceiling is ours.
      if (Number.isFinite(n) && n > max) throw payloadTooLarge(max);
      return next();
    }
    if (!raw.body) return next();
    // No declared length: count it as the route reads it. `cf` is carried
    // explicitly so nothing downstream loses the request's Cloudflare facts.
    const init: RequestInit & { duplex?: 'half'; cf?: unknown } = { body: countedBody(raw.body, max), duplex: 'half' };
    const cf = (raw as Request & { cf?: unknown }).cf;
    if (cf !== undefined) init.cf = cf;
    c.req.raw = new Request(raw, init as RequestInit);
    return next();
  };
}
