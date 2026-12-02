/**
 * A CUSTOMER'S PHOTO OR CLIP SAYS NOTHING ABOUT WHERE IT WAS TAKEN — ON EVERY
 * DOOR, WHATEVER ITS FORMAT OR VISIBILITY (security round 2026-12-02,
 * DECISIONS row 384; worker/lib/imageMetadata.ts `stripCustomerMediaMetadata`).
 *
 * Before: only a PUBLIC WebP on the simple door lost its EXIF. A phone JPEG
 * larger than the simple door takes went through the resumable session door
 * byte for byte (a public community post), a request's reference photo
 * reached every eligible workshop with its GPS, and a private WebP, a phone
 * video's location boxes or a JPEG the Images binding could not convert were
 * stored as they came. Each door test below fails on the old code.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import type { AppContext } from '../worker/lib/types';
import { HttpError } from '../worker/lib/http';
import { asD1, ctx, freshDb, json, memoryBucket, pending, post, stubApp, type App, type StubUser } from './fixtures/app';
import { R2Double, imagesDouble } from './fixtures/imageDoubles';
import { uploadRoutes } from '../worker/routes/uploads';
import { uploadSessionRoutes } from '../worker/routes/uploadSessions';
import { storeMedia } from '../worker/lib/mediaStorage';
import { stripCustomerMediaMetadata, stripJpegMetadata, stripMp4Metadata, stripPngMetadata } from '../worker/lib/imageMetadata';

const enc = (s: string) => new TextEncoder().encode(s);
const GPS = 'GPSLatitude=33.315200N;GPSLongitude=44.366100E';
const hasGps = (b: Uint8Array) => new TextDecoder('latin1').decode(b).includes('GPSLatitude=33.3152');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const seg = (marker: number, payload: number[]) => [0xff, marker, ...be16(payload.length + 2), ...payload];

/** A phone-shaped JPEG: JFIF, Exif (Orientation 6 + a GPS IFD), XMP with GPS, ICC, MPF, a scan, EOI, then a secondary picture with its own Exif. */
function phoneJpeg(): Uint8Array {
  // Big-endian TIFF: IFD0 with Orientation=6 and a GPS pointer; the GPS text after it.
  const gpsText = [...enc(GPS)];
  const tiff = [
    ...enc('MM'), 0, 0x2a, ...be32(8),
    ...be16(2),
    ...be16(0x0112), ...be16(3), ...be32(1), ...be16(6), 0, 0,
    ...be16(0x8825), ...be16(4), ...be32(1), ...be32(38),
    ...be32(0),
    ...gpsText,
  ];
  const exif = seg(0xe1, [...enc('Exif\0\0'), ...tiff]);
  const xmp = seg(0xe1, [...enc('http://ns.adobe.com/xap/1.0/\0'), ...enc(`<x:xmpmeta exif:${GPS}/>`)]);
  const jfif = seg(0xe0, [...enc('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const icc = seg(0xe2, [...enc('ICC_PROFILE\0'), 1, 1, 9, 9, 9]);
  const mpf = seg(0xe2, [...enc('MPF\0'), 1, 2, 3, 4]);
  const sof = seg(0xc0, [8, ...be16(30), ...be16(40), 1, 1, 0x11, 0]);
  const sos = seg(0xda, [1, 1, 0, 0, 0x3f, 0]);
  const scan = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
  const secondary = [0xff, 0xd8, ...seg(0xe1, [...enc('Exif\0\0'), ...enc(GPS)]), 0xff, 0xd9];
  return new Uint8Array([0xff, 0xd8, ...jfif, ...exif, ...xmp, ...icc, ...mpf, ...sof, ...sos, ...scan, 0xff, 0xd9, ...secondary]);
}

function markers(b: Uint8Array): string[] {
  const out: string[] = [];
  for (let i = 2; i + 4 <= b.length; ) {
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    const payload = b.subarray(i + 4, i + 2 + len);
    const tag = m === 0xe1 ? `APP1:${String.fromCharCode(...payload.subarray(0, 4))}` : m === 0xe2 ? `APP2:${String.fromCharCode(...payload.subarray(0, 3))}` : m.toString(16);
    out.push(tag);
    if (m === 0xda) break;
    i += 2 + len;
  }
  return out;
}

test('stripJpegMetadata: GPS, XMP, MPF and the secondary picture go; Orientation, JFIF, ICC, the frame and the scan stay', () => {
  const src = phoneJpeg();
  assert.equal(hasGps(src), true);
  const out = stripJpegMetadata(src);
  assert.equal(hasGps(out), false);
  assert.deepEqual(markers(out), ['e0', 'APP1:Exif', 'APP2:ICC', 'c0', 'da']);
  // The new Exif holds exactly one tag: Orientation = 6.
  const exifAt = out.indexOf(0xe1) - 1;
  assert.deepEqual([...out.subarray(exifAt + 20, exifAt + 30)], [0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 6]);
  assert.deepEqual([...out.subarray(out.length - 2)], [0xff, 0xd9], 'ends at the main picture');
  const scan = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
  assert.deepEqual([...out.subarray(out.length - 2 - scan.length, out.length - 2)], scan, 'entropy data untouched');
  // A JPEG with nothing to drop, and a malformed one, are returned as they are.
  const plain = new Uint8Array([0xff, 0xd8, ...seg(0xe0, [1, 2]), ...seg(0xda, [0]), 1, 2, 0xff, 0xd9]);
  assert.equal(stripJpegMetadata(plain), plain);
  const broken = src.subarray(0, 30);
  assert.equal(stripJpegMetadata(broken), broken);
});

test('stripPngMetadata drops eXIf / tEXt / iTXt / zTXt / tIME and keeps the picture chunks in order', () => {
  const chunk = (type: string, data: number[]) => [...be32(data.length), ...enc(type), ...data, 0, 0, 0, 0];
  const src = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', new Array(13).fill(1)), ...chunk('tEXt', [...enc(GPS)]), ...chunk('eXIf', [...enc(GPS)]),
    ...chunk('iCCP', [1]), ...chunk('IDAT', [5, 5, 5]), ...chunk('tIME', [1, 2, 3, 4, 5, 6, 7]), ...chunk('IEND', []),
  ]);
  const out = stripPngMetadata(src);
  assert.equal(hasGps(out), false);
  const types: string[] = [];
  for (let at = 8; at < out.length; ) {
    const len = (out[at] << 24) | (out[at + 1] << 16) | (out[at + 2] << 8) | out[at + 3];
    types.push(String.fromCharCode(...out.subarray(at + 4, at + 8)));
    at += 12 + len;
  }
  assert.deepEqual(types, ['IHDR', 'iCCP', 'IDAT', 'IEND']);
});

function phoneMp4(): Uint8Array {
  const box = (type: string, body: number[]) => [...be32(body.length + 8), ...enc(type), ...body];
  const xyz = box('©xyz', [0, 17, 0x15, 0xc7, ...enc('+33.3152+044.3661/')]);
  const moov = box('moov', [
    ...box('mvhd', new Array(20).fill(0)),
    ...box('udta', xyz),
    ...box('meta', [0, 0, 0, 0, ...enc(`com.apple.quicktime.location.ISO6709 ${GPS}`)]),
    ...box('trak', [...box('tkhd', new Array(12).fill(0)), ...box('udta', [...enc(GPS)])]),
  ]);
  return new Uint8Array([...box('ftyp', [...enc('isom'), 0, 0, 2, 0]), ...moov, ...box('mdat', [9, 9, 9, 9])]);
}

test('stripMp4Metadata empties the movie\'s and the track\'s udta / meta into free boxes of the same length', () => {
  const src = phoneMp4();
  const out = stripMp4Metadata(src);
  assert.equal(out.length, src.length, 'no sample offset moves');
  assert.equal(hasGps(out), false);
  assert.equal(new TextDecoder('latin1').decode(out).includes('+33.3152'), false);
  assert.equal(new TextDecoder('latin1').decode(out).includes('udta'), false);
  assert.deepEqual([...out.subarray(out.length - 4)], [9, 9, 9, 9], 'the media data is untouched');
  assert.equal(stripCustomerMediaMetadata(src, 'video/quicktime').length, src.length);
  assert.equal(stripCustomerMediaMetadata(src, 'application/pdf'), src, 'other types pass through');
});

// ------------------------------------------------------------ the doors

test('the simple door strips a PRIVATE picture too (a receipt WebP used to keep its GPS)', async () => {
  const raw = freshDb();
  raw.exec("INSERT INTO users (id,name,email,password_hash,role) VALUES ('eve','Eve','eve@x.co','h','customer')");
  const pub = new R2Double();
  const priv = new R2Double();
  const images = imagesDouble();
  const app = new Hono<AppContext>();
  app.use('*', async (c, next) => {
    c.env = { DB: asD1(raw), BUCKET: pub, R2_PUBLIC: pub, R2_PRIVATE: priv, IMAGES: images.binding } as never;
    c.set('user', { id: 'eve', role: 'customer', email: 'eve@x.co', admin_scope: null, username: 'eve', email_verified_at: '2026-01-01T00:00:00.000Z' } as never);
    c.set('sessionCreatedAt', new Date().toISOString());
    await next();
  });
  app.route('/api/uploads', uploadRoutes);
  app.onError((error, c) => (error instanceof HttpError ? c.json({ code: error.code, error: error.message }, error.status as 400) : c.json({ error: String(error) }, 500)));
  const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
  const vp8x = [...enc('VP8X'), ...le32(10), 0x08, 0, 0, 0, ...le24(799), ...le24(599)];
  const vp8 = [...enc('VP8 '), ...le32(64), ...new Array(64).fill(7)];
  const exifPayload = [...enc(`Exif\0\0MM\0*${GPS}`)];
  if (exifPayload.length % 2) exifPayload.push(0);
  const body = [...enc('WEBP'), ...vp8x, ...vp8, ...enc('EXIF'), ...le32(exifPayload.length), ...exifPayload];
  const webp = new Uint8Array([...enc('RIFF'), ...le32(body.length), ...body]);
  const form = new FormData();
  form.set('purpose', 'receipt');
  form.set('file', new File([webp as unknown as BlobPart], 'transfer.webp', { type: 'image/webp' }));
  const res = await app.request('/api/uploads', { method: 'POST', body: form, headers: { 'CF-Connecting-IP': '1.2.3.4' } }, undefined, ctx);
  await Promise.all(pending.splice(0));
  const out = (await res.json()) as { key: string };
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.match(out.key, /^receipts\//);
  const stored = await priv.get(out.key);
  assert.ok(stored, 'stored in the private bucket');
  assert.equal(hasGps(new Uint8Array(await stored!.arrayBuffer())), false);
});

test('storeMedia (reviews, KYC, claims): a JPEG the Images binding could not convert is stored without its GPS', async () => {
  const raw = freshDb();
  const bucket = new R2Double();
  const stored = await storeMedia({ DB: asD1(raw), BUCKET: bucket, R2_PUBLIC: bucket, R2_PRIVATE: bucket } as never, {
    placement: { visibility: 'private', domain: 'kyc', entityId: 'eve', kind: 'documents', objectId: 'obj1' },
    bytes: phoneJpeg(),
    mime: 'image/jpeg',
    ownerId: 'eve',
  } as never);
  assert.equal(stored.converted, false, 'no binding: kept as JPEG');
  const obj = await bucket.get(stored.key);
  assert.equal(hasGps(new Uint8Array(await obj!.arrayBuffer())), false);
});

const U1: StubUser = { id: 'u1', role: 'customer', email: 'u1@x.co' };

function sessionApp(): { a: App; bucket: ReturnType<typeof memoryBucket>; raw: DatabaseSync } {
  const raw = freshDb();
  raw.exec("INSERT INTO users (id,name,email,password_hash,role) VALUES ('u1','U','u1@x.co','h','customer')");
  const bucket = memoryBucket();
  const a = stubApp(asD1(raw), U1, (x) => {
    x.route('/api/uploads/sessions', uploadSessionRoutes);
  }, { env: { BUCKET: bucket, R2_PUBLIC: bucket, R2_PRIVATE: bucket } });
  return { a, bucket, raw };
}

test('the resumable session door: a public post photo lands without its GPS, and the ledger records the stored bytes', async () => {
  const { a, bucket, raw } = sessionApp();
  const bytes = phoneJpeg();
  const opened = await post(a, '/api/uploads/sessions', { purpose: 'post', file_name: 'IMG_0001.jpg', bytes: bytes.length, mime: 'image/jpeg', sha256: sha(bytes) });
  const o = await json(opened);
  assert.equal(opened.status, 201, JSON.stringify(o));
  const part = await a.request(`/api/uploads/sessions/${o.session_id}/parts/1`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'CF-Connecting-IP': '1.2.3.4' }, body: bytes as unknown as BodyInit }, undefined, ctx);
  assert.equal(part.status, 200, await part.text());
  const done = await post(a, `/api/uploads/sessions/${o.session_id}/complete`, {});
  const body = await json(done);
  assert.equal(done.status, 200, JSON.stringify(body));
  assert.match(body.key, /^users\/u1\/posts\//, 'a public post picture');
  const stored = bucket.objects.get(body.key)!;
  assert.equal(hasGps(stored.bytes), false, 'the public object carries no GPS');
  assert.ok(stored.bytes.length < bytes.length);
  assert.equal(body.bytes, stored.bytes.length);
  const ledger = raw.prepare('SELECT byte_size, sha256 FROM file_objects WHERE object_key = ?').get(body.key) as { byte_size: number; sha256: string };
  assert.deepEqual({ ...ledger }, { byte_size: stored.bytes.length, sha256: sha(stored.bytes) });
});
