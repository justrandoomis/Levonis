/**
 * RESUMABLE UPLOADS — /api/uploads/sessions (docs/COMMUNITY_ECOSYSTEM.md §9.4).
 *
 * `POST /api/uploads` reads a whole body into memory, which is fine for a
 * photograph and impossible for a 300 MB print model over Iraqi mobile data.
 * A SESSION is one R2 multipart upload with a ledger row (0156):
 *
 *   POST   /                  declare the file — purpose, entity, name, size,
 *                             MIME (a hint), SHA-256 — get a session, a part
 *                             size and an expiry
 *   PUT    /:id/parts/:n      one fixed-size part (the last may be smaller);
 *                             idempotent per n, so a retry simply replaces
 *   GET    /:id               the resume point: which parts are in
 *   POST   /:id/complete      assemble, then PROVE the file before a row is
 *                             written: every part present and the sizes add
 *                             up; the quota asked again (open sessions count
 *                             towards it, this one excluded);
 *                             the head sniffed (a forged name is refused);
 *                             a ZIP's central directory bounded before it is
 *                             ever inflated; the object streamed through
 *                             SHA-256 and compared with what was declared —
 *                             a mismatch deletes the object
 *   DELETE /:id               abort
 *
 * Every step is owner-only and answers 404 for anyone else, so a session id
 * reveals nothing. The entity checks are the SAME functions the whole-body
 * route runs (worker/lib/uploadEntity.ts); the ceilings and the part size are
 * the admin's `uploadLimits`; the quotas are `uploadQuotas`.
 *
 * WHAT A CLIENT NEVER DECIDES: the key (built here from the purpose), the
 * visibility, the content type (from the bytes), whether the file lands.
 */
import { Hono } from 'hono';
import { sameAccount } from '../lib/chatAccount';
import type { AppContext, Env } from '../lib/types';
import { HttpError, requireAuth, badRequest, conflict, int, oneOf, str, isPlatformAdmin } from '../lib/http';
import { newId } from '../lib/crypto';
import { rateLimit } from '../lib/ratelimit';
import { getSetting, type UploadLimits } from '../lib/settings';
import { buildMediaKey, deleteMediaObject, getMediaObject, mediaBucket, type MediaDomain, type MediaVisibility } from '../lib/mediaStorage';
import {
  ZIP_MAX_ENTRIES,
  classifyAttachmentHead,
  extensionOf,
  mimeForExtension,
  safeFileName,
  uploadKindForMime,
  uploadKindForName,
  zipDirectoryTotals,
  zipEndOfDirectory,
  zipWithinBounds,
} from '../lib/attachments';
import { mp4IsFastStart, sniffStoredMp4, sniffVideo } from '../lib/videoSniff';
import { rasterDimensions, stripCustomerMediaMetadata } from '../lib/imageMetadata';
import { streamedStl } from '../lib/streamedStl';
import { chatPreviewKey, writePrintPreview } from '../lib/printPreview';
import { analyseModel, viewerMesh, type ModelAnalysis } from '../lib/modelGeometry';
import { MEASURE_MAX_BYTES, afterRequestFileAdded, insertRequestFile, outliveClient } from '../lib/requestFileHooks';
import { waitUntilFrom } from '../lib/eventBus';
import { assertRequestFileRoom, assertRequestTakesFiles } from '../lib/requestFileRoom';
import { HEIF_REFUSAL, isHeifBytes, sniff } from './uploads';
import { REQUEST_FILE_LIMITS, requestFileKind } from '../../packages/contracts/src/requestFiles';
import {
  KEY_PURPOSES,
  MiB,
  SESSION_PURPOSES,
  SESSION_PART_MAX_BYTES,
  assertQuota,
  assertRewardAdVideo,
  assertUploadEntity,
  uploadActorFor,
  chunkBytesFor,
  kindLimitBytes,
  placementFor,
  purposeAdmits,
  visibilityForKey,
} from '../lib/uploadEntity';

/** The head and the tail read for sniffing: enough for every magic number, a JPEG's SOF and a ZIP's end record plus its longest comment. */
const HEAD_BYTES = 64 * 1024;
/** The pictures whose metadata `complete` removes, and how large a one it reads back to do it. */
const STRIPPED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const STRIP_READ_MAX_BYTES = 32 * 1024 * 1024;
/** A central directory of 2 000 entries with long names fits in a fraction of this. */
const CENTRAL_DIRECTORY_CAP = 4 * MiB;
/** A glTF's JSON is parsed whole, so it has a ceiling of its own. */
const GLTF_JSON_CAP = 4 * MiB;
/**
 * `analyseModel` holds the mesh in memory; above this the file is stored
 * unmeasured. The same cap `/analyze` holds (worker/lib/requestFileHooks.ts, R3).
 */
const ANALYSIS_MAX_BYTES = MEASURE_MAX_BYTES;
/** R2's own ceiling on parts per upload. */
const MAX_PARTS = 10_000;
const SHA256_RE = /^[0-9a-f]{64}$/;

interface SessionRow {
  id: string;
  owner_id: string;
  purpose: string;
  entity_id: string;
  file_name: string;
  declared_bytes: number;
  declared_mime: string;
  sha256: string;
  chunk_bytes: number;
  r2_upload_id: string;
  object_key: string;
  parts_json: string;
  state: 'open' | 'completed' | 'aborted' | 'expired';
  expires_at: string;
  created_at: string;
  updated_at: string;
}

interface PartRecord {
  n: number;
  etag: string;
  bytes: number;
}

const nowIso = () => new Date().toISOString();

function parseParts(json: string): PartRecord[] {
  try {
    const v = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (p): p is PartRecord =>
        !!p && typeof p === 'object' && Number.isInteger((p as PartRecord).n) && typeof (p as PartRecord).etag === 'string' && Number.isInteger((p as PartRecord).bytes)
    );
  } catch {
    return [];
  }
}

const partsTotal = (s: Pick<SessionRow, 'declared_bytes' | 'chunk_bytes'>) => Math.ceil(s.declared_bytes / s.chunk_bytes);
const expectedPartBytes = (s: Pick<SessionRow, 'declared_bytes' | 'chunk_bytes'>, n: number) => {
  const total = partsTotal(s);
  return n < total ? s.chunk_bytes : s.declared_bytes - (total - 1) * s.chunk_bytes;
};
const bytesOf = (parts: PartRecord[]) => parts.reduce((sum, p) => sum + p.bytes, 0);

const sessionNotFound = () => new HttpError(404, 'Upload session not found or no longer open', 'UPLOAD_SESSION_NOT_FOUND');
const tooDeep = (details: Record<string, unknown>) =>
  badRequest('This archive expands too far or holds too many files', 'ARCHIVE_TOO_DEEP', details);

function resumeUpload(env: Env, s: Pick<SessionRow, 'object_key' | 'r2_upload_id'>) {
  return mediaBucket(env, visibilityForKey(s.object_key)).resumeMultipartUpload(s.object_key, s.r2_upload_id);
}

function markSessionStatement(db: D1Database, id: string, state: SessionRow['state'], from: SessionRow['state'] = 'open'): D1PreparedStatement {
  return db
    .prepare('UPDATE upload_sessions SET state = ?, updated_at = ? WHERE id = ? AND state = ?')
    .bind(state, nowIso(), id, from);
}

async function markSession(db: D1Database, id: string, state: SessionRow['state'], from: SessionRow['state'] = 'open'): Promise<boolean> {
  const r = await markSessionStatement(db, id, state, from).run();
  return (r.meta?.changes ?? 0) > 0;
}

/** Expire an open session: the multipart upload is aborted so its parts stop costing storage. */
async function expireSession(env: Env, s: SessionRow): Promise<void> {
  try {
    await resumeUpload(env, s).abort();
  } catch {
    // an upload R2 has already dropped: nothing left to abort
  }
  await markSession(env.DB, s.id, 'expired');
}

/** The session, if it is this owner's — 404 otherwise, whoever asked. */
async function loadSession(db: D1Database, id: string, ownerId: string): Promise<SessionRow> {
  const s = await db.prepare('SELECT * FROM upload_sessions WHERE id = ? AND owner_id = ?').bind(id, ownerId).first<SessionRow>();
  if (!s) throw sessionNotFound();
  return s;
}

/** The session, if it is this owner's AND still open. An expired one is expired on the spot. */
async function loadOpenSession(env: Env, id: string, ownerId: string): Promise<SessionRow> {
  const s = await loadSession(env.DB, id, ownerId);
  if (s.state !== 'open') throw sessionNotFound();
  if (s.expires_at <= nowIso()) {
    await expireSession(env, s);
    throw sessionNotFound();
  }
  return s;
}

function sessionPublic(s: SessionRow) {
  const parts = parseParts(s.parts_json);
  return {
    session_id: s.id,
    state: s.state,
    received: parts.map((p) => p.n).sort((a, b) => a - b),
    bytes_so_far: bytesOf(parts),
    declared_bytes: s.declared_bytes,
    chunk_bytes: s.chunk_bytes,
    parts_total: partsTotal(s),
    expires_at: s.expires_at,
  };
}

/**
 * Record one received part. Two parts in flight at once must not lose each
 * other's record, so the write is a compare-and-swap on `parts_json` and the
 * loser re-reads and tries again — never a blind read-modify-write.
 */
async function recordPart(db: D1Database, s: SessionRow, part: PartRecord): Promise<PartRecord[]> {
  let current = s;
  for (let attempt = 0; attempt < 8; attempt++) {
    const parts = parseParts(current.parts_json).filter((p) => p.n !== part.n);
    parts.push(part);
    parts.sort((a, b) => a.n - b.n);
    const r = await db
      .prepare(`UPDATE upload_sessions SET parts_json = ?, updated_at = ? WHERE id = ? AND state = 'open' AND parts_json = ?`)
      .bind(JSON.stringify(parts), nowIso(), current.id, current.parts_json)
      .run();
    if ((r.meta?.changes ?? 0) > 0) return parts;
    const fresh = await db.prepare('SELECT * FROM upload_sessions WHERE id = ?').bind(current.id).first<SessionRow>();
    if (!fresh || fresh.state !== 'open') throw sessionNotFound();
    current = fresh;
  }
  throw conflict('The upload changed while this part was being recorded — send it again');
}

// ------------------------------------------------------------ SHA-256

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * AN INCREMENTAL SHA-256, for the runtime that has no `DigestStream`.
 * Workers verify through the native `crypto.DigestStream`; the unit tests run
 * on Node, where `crypto.subtle.digest` is one-shot and would need the whole
 * object in memory — the very thing a streamed verify exists to avoid.
 */
const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

class Sha256 {
  private readonly h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  private readonly w = new Int32Array(64);
  private readonly buf = new Uint8Array(64);
  private bufLen = 0;
  private total = 0;

  private block(p: Uint8Array, off: number): void {
    const w = this.w;
    const h = this.h;
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = (p[j] << 24) | (p[j + 1] << 16) | (p[j + 2] << 8) | p[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }

  update(data: Uint8Array): this {
    let i = 0;
    this.total += data.length;
    if (this.bufLen > 0) {
      const take = Math.min(64 - this.bufLen, data.length);
      this.buf.set(data.subarray(0, take), this.bufLen);
      this.bufLen += take;
      i = take;
      if (this.bufLen < 64) return this;
      this.block(this.buf, 0);
      this.bufLen = 0;
    }
    for (; i + 64 <= data.length; i += 64) this.block(data, i);
    if (i < data.length) {
      this.buf.set(data.subarray(i));
      this.bufLen = data.length - i;
    }
    return this;
  }

  digestHex(): string {
    const bits = this.total * 8;
    const padded = new Uint8Array((this.bufLen + 9 + 63) & ~63);
    padded.set(this.buf.subarray(0, this.bufLen));
    padded[this.bufLen] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
    view.setUint32(padded.length - 4, bits >>> 0);
    for (let off = 0; off < padded.length; off += 64) this.block(padded, off);
    const out = new Uint8Array(32);
    for (let i = 0; i < 8; i++) {
      out[i * 4] = this.h[i] >>> 24; out[i * 4 + 1] = (this.h[i] >>> 16) & 0xff; out[i * 4 + 2] = (this.h[i] >>> 8) & 0xff; out[i * 4 + 3] = this.h[i] & 0xff;
    }
    return hex(out);
  }
}

type DigestStreamCtor = new (algorithm: string) => WritableStream<Uint8Array> & { readonly digest: Promise<ArrayBuffer> };

/** The object's SHA-256, streamed: never more than one chunk of it in memory. */
export async function sha256OfObject(
  env: Env, visibility: MediaVisibility, key: string, sample?: ReturnType<typeof streamedStl>
): Promise<string> {
  const obj = await getMediaObject(env, visibility, key);
  if (!obj) throw new Error('the assembled object vanished before it could be verified');
  const DigestStream = (crypto as unknown as { DigestStream?: DigestStreamCtor }).DigestStream;
  if (DigestStream) {
    const stream = new DigestStream('SHA-256');
    if (sample) {
      // Keep native hashing, and apply backpressure even if storage is faster.
      const writer = stream.getWriter();
      await obj.body.pipeTo(new WritableStream<Uint8Array>({
        write(chunk) {
          sample.update(chunk);
          return writer.write(chunk);
        },
        close: () => writer.close(),
        abort: (err) => writer.abort(err),
      }));
    } else await obj.body.pipeTo(stream);
    return hex(new Uint8Array(await stream.digest));
  }
  const hasher = new Sha256();
  const reader = obj.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sample?.update(value);
    hasher.update(value);
  }
  return hasher.digestHex();
}

async function readRange(env: Env, visibility: MediaVisibility, key: string, offset: number, length: number): Promise<Uint8Array> {
  if (length <= 0) return new Uint8Array(0);
  const obj = await getMediaObject(env, visibility, key, { range: { offset, length } });
  if (!obj) throw new Error('the assembled object vanished before it could be read');
  return new Uint8Array(await obj.arrayBuffer());
}

// ------------------------------------------------------------ the proof

interface Verdict {
  mime: string;
  ext: string;
  width: number | null;
  height: number | null;
  warnings: string[];
  analysis?: ModelAnalysis;
  /** The model's bytes, when they were read to be measured — a request stores the mesh from them. */
  modelBytes?: Uint8Array;
  streamedMesh?: Uint8Array;
}

/**
 * EVERYTHING THE FILE HAS TO PROVE BEFORE IT IS A FILE. Throws the refusal;
 * the caller deletes the object and closes the session on any throw.
 */
async function inspectStoredObject(env: Env, s: SessionRow, visibility: MediaVisibility, limits: UploadLimits): Promise<Verdict> {
  const key = s.object_key;
  const size = s.declared_bytes;
  const keyExt = extensionOf(key);
  const headLen = Math.min(HEAD_BYTES, size);
  const head = await readRange(env, visibility, key, 0, headLen);
  const tailOffset = Math.max(0, size - HEAD_BYTES);
  const tail = tailOffset === 0 ? head : await readRange(env, visibility, key, tailOffset, size - tailOffset);
  const warnings: string[] = [];

  // 1. THE BYTES NAME THE FORMAT. The extension the session was opened under
  //    only chose a ceiling and a key; the sniff decides, and a disagreement
  //    is a forged name (UPLOAD_KIND_NOT_ALLOWED, naming what was detected).
  let mime: string;
  let ext: string;
  const ebml = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  const base = sniff(head);
  if ((base && base.mime === 'video/mp4') || ebml) {
    const video = sniffVideo(head);
    if (video.ok) {
      mime = video.mime;
      ext = video.ext;
    } else if (video.reason === 'image_container' || video.reason === 'audio_only' || video.reason === 'not_video') {
      throw badRequest(
        'This video cannot be played in a browser — upload an MP4 (H.264, HEVC or AV1) or a WebM (VP8, VP9 or AV1) video.',
        'VIDEO_UNSUPPORTED',
        { reason: video.reason }
      );
    } else {
      // The head alone cannot always reach the track table (a phone's MP4
      // writes its index LAST); the container itself is proven, so the file is
      // stored as the video it declares and the fast-start hint says the rest.
      mime = ebml ? 'video/webm' : 'video/mp4';
      ext = ebml ? 'webm' : 'mp4';
    }
    if (mime === 'video/mp4' && !mp4IsFastStart(head)) warnings.push('VIDEO_NOT_FASTSTART');
    // An ad is refused where another clip is only warned: the caller deletes the object.
    if (s.purpose === 'reward_ad') {
      assertRewardAdVideo(mime, head);
      // As much as the whole-body door proves of an ad, from a few ranges of a file too large to read back.
      const film = await sniffStoredMp4(head, size, (offset, length) => readRange(env, visibility, key, offset, length));
      if (!film.ok) throw badRequest('This video cannot be played in a browser — upload an MP4 (H.264) video.', 'VIDEO_UNSUPPORTED', { reason: film.reason });
    }
  } else if (base) {
    mime = base.mime;
    ext = base.ext;
  } else {
    const cls = classifyAttachmentHead(head, s.file_name, size);
    if (!cls) {
      if (isHeifBytes(head)) throw badRequest(HEIF_REFUSAL, 'IMAGE_HEIC_UNSUPPORTED');
      throw badRequest('This file is not one of the formats accepted here', 'UPLOAD_KIND_NOT_ALLOWED', { declared: keyExt, detected: null });
    }
    mime = cls.mime;
    ext = cls.ext;
  }
  if (ext !== keyExt) {
    throw badRequest('The file\'s contents do not match its name', 'UPLOAD_KIND_NOT_ALLOWED', { declared: keyExt, detected: mime });
  }

  // 2. A ZIP IS BOUNDED BEFORE IT IS OPENED. The central directory declares
  //    every entry's inflated size; more entries than a model needs, a ratio
  //    no mesh reaches, or a total past the model ceiling, and the archive is
  //    refused without a byte of it inflated. ZIP64 is refused outright.
  if (ext === '3mf' || (ext === 'amf' && head[0] === 0x50 && head[1] === 0x4b)) {
    const eocd = zipEndOfDirectory(tail);
    if (eocd === null) throw tooDeep({ reason: 'no_directory' });
    if (eocd === 'zip64') throw tooDeep({ reason: 'zip64' });
    if (eocd.entries > ZIP_MAX_ENTRIES) throw tooDeep({ entries: eocd.entries, max_entries: ZIP_MAX_ENTRIES });
    if (eocd.cd_size > CENTRAL_DIRECTORY_CAP || eocd.cd_offset + eocd.cd_size > size) throw tooDeep({ reason: 'directory_out_of_bounds' });
    const directory = await readRange(env, visibility, key, eocd.cd_offset, eocd.cd_size);
    const totals = zipDirectoryTotals(directory, eocd.entries);
    if (!totals) throw tooDeep({ reason: 'directory_unreadable' });
    if (!zipWithinBounds(totals, kindLimitBytes(limits, 'model'))) throw tooDeep({ ...totals, max_entries: ZIP_MAX_ENTRIES });
  }

  // 3. A glTF IS JSON, PARSED WHOLE UNDER A CEILING OF ITS OWN.
  if (ext === 'gltf') {
    if (size > GLTF_JSON_CAP) throw badRequest('A glTF document may be at most 4 MB', 'UPLOAD_TOO_LARGE', { limit_bytes: GLTF_JSON_CAP });
    let ok = false;
    try {
      const doc = JSON.parse(new TextDecoder().decode(await readRange(env, visibility, key, 0, size))) as unknown;
      ok = !!doc && typeof doc === 'object' && 'asset' in (doc as Record<string, unknown>);
    } catch {
      ok = false;
    }
    if (!ok) throw badRequest('This glTF document cannot be read', 'UPLOAD_KIND_NOT_ALLOWED', { declared: 'gltf', detected: 'invalid json' });
  }

  // 4. THE CHECKSUM. The client hashed the file it chose; the object is what
  //    arrived. A difference — a file edited mid-upload, a part from another
  //    file, a corrupted transfer — is not stored under any name.
  const sample = (s.purpose === 'chat' || s.purpose === 'request') && ext === 'stl' && size > ANALYSIS_MAX_BYTES
    ? streamedStl(head, size)
    : null;
  const digest = await sha256OfObject(env, visibility, key, sample);
  if (digest !== s.sha256) {
    throw badRequest('The file changed during the upload — its checksum does not match', 'CHECKSUM_MISMATCH', { declared: s.sha256, actual: digest });
  }

  // 5. WHAT THE CONSUMERS WANT TO KNOW: a picture's size, a model's measurements.
  let width: number | null = null;
  let height: number | null = null;
  if (mime.startsWith('image/')) {
    try {
      const dims = rasterDimensions(head, mime);
      width = dims?.width ?? null;
      height = dims?.height ?? null;
    } catch {
      // a JPEG whose frame header sits past the head: stored without dimensions
    }
  }
  let analysis: ModelAnalysis | undefined;
  let modelBytes: Uint8Array | undefined;
  if (uploadKindForMime(mime) === 'model' && size <= ANALYSIS_MAX_BYTES) {
    try {
      modelBytes = await readRange(env, visibility, key, 0, size);
      analysis = analyseModel(modelBytes, s.file_name);
    } catch {
      analysis = undefined;
      modelBytes = undefined;
    }
  }
  return { mime, ext, width, height, warnings, analysis, modelBytes, streamedMesh: sample?.finish() ?? undefined };
}

// ------------------------------------------------------------ the routes

/**
 * THE CEILINGS A SESSION IS HELD TO. The admin's `uploadLimits` for every
 * purpose except request attachments and private chat models, which use
 * (packages/contracts/src/requestFiles.ts, R5), so the wizard, the request
 * page, the whole-body route and this door give one file one answer. The
 * part size and the session's lifetime stay the admin's.
 */
export function limitsForPurpose(purpose: string, admin: UploadLimits): UploadLimits {
  if (purpose === 'chat') return { ...admin, model_mb: REQUEST_FILE_LIMITS.maxBytes.model / MiB };
  if (purpose !== 'request') return admin;
  const mb = (bytes: number) => bytes / MiB;
  return {
    ...admin,
    image_mb: mb(REQUEST_FILE_LIMITS.maxBytes.image),
    model_mb: mb(REQUEST_FILE_LIMITS.maxBytes.model),
    document_mb: mb(REQUEST_FILE_LIMITS.maxBytes.document),
  };
}

/** Where a request file is read — the authorised route, never `/files/<key>` (R4). */
const requestFileUrl = (requestId: string, fileId: string) =>
  `/api/marketplace/requests/${encodeURIComponent(requestId)}/files/${encodeURIComponent(fileId)}`;

export const uploadSessionRoutes = new Hono<AppContext>();
uploadSessionRoutes.use('*', sameAccount, requireAuth);

uploadSessionRoutes.post('/', async (c) => {
  await rateLimit(c, 'upload-session', 30, 3600);
  const user = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const purpose = oneOf(body.purpose, 'purpose', SESSION_PURPOSES);
  const fileName = str(body.file_name, 'file_name', { min: 1, max: 200 });
  const declaredBytes = int(body.bytes, 'bytes', { min: 1, max: 1024 * 1024 * 1024 * 1024 });
  const declaredMime = typeof body.mime === 'string' ? body.mime.trim().slice(0, 120) : '';
  const sha256 = String(body.sha256 ?? '').trim().toLowerCase();
  if (!SHA256_RE.test(sha256)) throw badRequest('sha256 must be the 64 hex characters of the file\'s SHA-256 digest');

  // The name chooses a ceiling and a key prefix — nothing else. What the
  // bytes are is decided on complete.
  const named = uploadKindForName(fileName);
  if (!named || named.kind === 'archive' || !purposeAdmits(purpose, named.kind) || (purpose === 'request' && !requestFileKind(fileName))) {
    throw badRequest('This kind of file is not accepted here', 'UPLOAD_KIND_NOT_ALLOWED', {
      extension: named?.ext ?? extensionOf(fileName),
      purpose,
    });
  }
  // An ad's name is held to what it must turn out to be, before a byte travels.
  if (purpose === 'reward_ad' && named.kind === 'video' && named.ext !== 'mp4') throw badRequest('An ad must be an MP4 video', 'REWARD_AD_MP4_REQUIRED');
  const limits = limitsForPurpose(purpose, await getSetting(c.env.DB, 'uploadLimits'));
  const limitBytes = kindLimitBytes(limits, named.kind);
  if (declaredBytes > limitBytes) {
    throw badRequest(`File is too large (max ${Math.round(limitBytes / MiB)} MB)`, 'UPLOAD_TOO_LARGE', { limit_bytes: limitBytes, kind: named.kind });
  }

  const entityId = await assertUploadEntity(c.env.DB, uploadActorFor(user, isPlatformAdmin(c)), purpose, body.entity_id, c.env);
  if (purpose === 'request') await assertRequestFileRoom(c.env.DB, entityId);
  await assertQuota(c.env.DB, user.id, purpose, declaredBytes);

  const mime = mimeForExtension(named.ext);
  const placement = placementFor(purpose, named.kind, { userId: user.id, entityId, mime });
  const key = buildMediaKey({
    visibility: placement.visibility,
    domain: placement.domain,
    entityId: placement.entityId,
    kind: placement.kind,
    extension: named.ext,
    objectId: newId(),
  });
  const chunk = chunkBytesFor(limits);
  const partsTotalCount = Math.ceil(declaredBytes / chunk);
  if (partsTotalCount > MAX_PARTS) {
    throw badRequest('File is too large for this part size', 'UPLOAD_TOO_LARGE', { limit_bytes: MAX_PARTS * chunk, kind: named.kind });
  }
  const cacheControl = placement.visibility === 'public' ? 'public, max-age=31536000, immutable' : 'private, max-age=300';
  const upload = await mediaBucket(c.env, placement.visibility).createMultipartUpload(key, {
    httpMetadata: { contentType: mime, cacheControl },
  });

  const id = newId('ups');
  const ts = nowIso();
  const expiresAt = new Date(Date.now() + Math.max(1, Math.floor(limits.session_hours)) * 3_600_000).toISOString();
  try {
    await c.env.DB.prepare(
      `INSERT INTO upload_sessions
         (id, owner_id, purpose, entity_id, file_name, declared_bytes, declared_mime, sha256, chunk_bytes,
          r2_upload_id, object_key, parts_json, state, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'open', ?, ?, ?)`
    )
      .bind(id, user.id, purpose, entityId, safeFileName(fileName, named.ext), declaredBytes, declaredMime, sha256, chunk, upload.uploadId, key, expiresAt, ts, ts)
      .run();
  } catch (error) {
    // No row, no sweep will ever find this upload: it is aborted here, on the spot.
    await upload.abort().catch(() => undefined);
    throw error;
  }

  return c.json({ success: true, session_id: id, chunk_bytes: chunk, parts_total: partsTotalCount, expires_at: expiresAt }, 201);
});

uploadSessionRoutes.put('/:id/parts/:n', async (c) => {
  // Enough for a full quota at the default 8 MiB plus retries.
  await rateLimit(c, 'upload-part', 3600, 3600);
  const user = c.get('user')!;
  const s = await loadOpenSession(c.env, c.req.param('id'), user.id);
  const n = int(c.req.param('n'), 'part number', { min: 1, max: MAX_PARTS });
  const total = partsTotal(s);
  if (n > total) throw badRequest(`This upload has ${total} part(s)`);
  const expected = expectedPartBytes(s, n);
  const partTooLarge = () =>
    badRequest(`Part ${n} must be ${expected} bytes`, 'UPLOAD_PART_TOO_LARGE', { chunk_bytes: s.chunk_bytes, expected_bytes: expected, part: n });

  // Enforce the limit during the read too, including chunked requests that
  // arrived without a Content-Length. Memory stays bounded by a single part.
  const declaredLen = Number(c.req.header('content-length') ?? '');
  if (declaredLen > expected || expected > SESSION_PART_MAX_BYTES) throw partTooLarge();
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw badRequest('Missing upload part');
  const body = new Uint8Array(expected);
  let written = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (written + value.length > expected) {
      void reader.cancel().catch(() => undefined);
      throw partTooLarge();
    }
    body.set(value, written);
    written += value.length;
  }
  if (written !== expected) throw badRequest(`Part ${n} must be exactly ${expected} bytes`);

  let uploaded: { etag: string };
  try {
    uploaded = await resumeUpload(c.env, s).uploadPart(n, body);
  } catch (error) {
    // The upload is gone on the bucket's side — a `complete` that landed while
    // this part was in flight, or a sweep — so the session is closed to this
    // caller too: the same 404 every other closed-session path answers.
    const again = await c.env.DB.prepare('SELECT state FROM upload_sessions WHERE id = ?').bind(s.id).first<{ state: string }>();
    if (!again || again.state !== 'open') throw sessionNotFound();
    throw error;
  }
  const parts = await recordPart(c.env.DB, s, { n, etag: uploaded.etag, bytes: body.byteLength });
  return c.json({ success: true, received: parts.map((p) => p.n), bytes_so_far: bytesOf(parts), parts_total: total });
});

uploadSessionRoutes.get('/:id', async (c) => {
  await rateLimit(c, 'upload-session-read', 600, 3600);
  const user = c.get('user')!;
  const s = await loadSession(c.env.DB, c.req.param('id'), user.id);
  if (s.state === 'aborted' || s.state === 'expired') throw sessionNotFound();
  if (s.state === 'open' && s.expires_at <= nowIso()) {
    await expireSession(c.env, s);
    throw sessionNotFound();
  }
  // A REQUEST SESSION THAT COMPLETED answers with the file row it landed
  // (P1-06, acceptance 13): when the answer to «complete» was lost on the way,
  // the browser's retry finds the file here instead of opening a second
  // session and storing the same bytes twice.
  if (s.state === 'completed' && s.purpose === 'request') {
    const f = await c.env.DB.prepare(
      `SELECT id, file_name, content_type, size_bytes, kind FROM community_request_files WHERE request_id = ? AND file_key = ?`
    )
      .bind(s.entity_id, s.object_key)
      .first<{ id: string; file_name: string; content_type: string; size_bytes: number; kind: string }>();
    if (f) {
      const file = {
        id: f.id,
        file_name: f.file_name,
        content_type: f.content_type,
        size_bytes: Number(f.size_bytes ?? 0),
        kind: f.kind,
        inline: String(f.content_type).startsWith('image/'),
        url: requestFileUrl(s.entity_id, f.id),
      };
      return c.json({ success: true, ...sessionPublic(s), sha256: s.sha256, file });
    }
  }
  if (s.state === 'completed' && s.purpose === 'chat') {
    await assertUploadEntity(c.env.DB, user, 'chat', s.entity_id, c.env);
    const stored = await c.env.DB.prepare(
      `SELECT mime_type, byte_size FROM file_objects WHERE object_key = ? AND purpose = 'chat'
         AND owner_id = ? AND entity_id = ? AND deleted_at IS NULL`
    ).bind(s.object_key, user.id, s.entity_id).first<{ mime_type: string; byte_size: number }>();
    if (stored) return c.json({
      success: true, ...sessionPublic(s), sha256: s.sha256,
      file: { url: `/files/${s.object_key}`, content_type: stored.mime_type, size_bytes: stored.byte_size },
    });
  }
  return c.json({ success: true, ...sessionPublic(s) });
});

uploadSessionRoutes.post('/:id/complete', async (c) => {
  await rateLimit(c, 'upload-session-close', 120, 3600);
  const user = c.get('user')!;
  const s = await loadOpenSession(c.env, c.req.param('id'), user.id);
  const parts = parseParts(s.parts_json);
  const total = partsTotal(s);
  const have = new Set(parts.map((p) => p.n));
  const missing: number[] = [];
  for (let i = 1; i <= total; i++) if (!have.has(i)) missing.push(i);
  const bytesSoFar = bytesOf(parts);
  if (missing.length > 0 || bytesSoFar !== s.declared_bytes) {
    throw badRequest('Not every part of the file has arrived', 'UPLOAD_INCOMPLETE', {
      missing,
      bytes_so_far: bytesSoFar,
      declared_bytes: s.declared_bytes,
    });
  }

  const visibility = visibilityForKey(s.object_key);
  try {
    await resumeUpload(c.env, s).complete(parts.map((p) => ({ partNumber: p.n, etag: p.etag })));
  } catch (error) {
    // The storage's own error text stays in the log: it is the platform's
    // internals, not something the uploader can act on (security round, row 384).
    console.error('upload session: multipart complete failed', s.id, String(error instanceof Error ? error.message : error).slice(0, 200));
    throw badRequest('The storage could not assemble the parts — send the missing parts again', 'UPLOAD_INCOMPLETE', {
      missing: [],
      bytes_so_far: bytesSoFar,
      declared_bytes: s.declared_bytes,
    });
  }

  // FROM HERE THE OBJECT EXISTS, AND ANY REFUSAL DELETES IT: nothing below is
  // allowed to leave bytes in the bucket that no ledger row names.
  const limits = limitsForPurpose(s.purpose, await getSetting(c.env.DB, 'uploadLimits'));
  let verdict: Verdict;
  try {
    // A REQUEST IS ASKED AGAIN (DECISIONS row 258): the session was opened
    // while it took files and had room; since then an offer may have been
    // accepted, or another upload may have taken the sixth slot.
    if (s.purpose === 'request') await assertRequestTakesFiles(c.env.DB, s.entity_id, s.owner_id);
    if (s.purpose === 'chat') await assertUploadEntity(c.env.DB, user, 'chat', s.entity_id, c.env);
    // The quota, asked again with this session left out of the count: two
    // sessions opened in the same instant both passed it once; only the first
    // to complete may land (UPLOAD_QUOTA_EXCEEDED for the other).
    await assertQuota(c.env.DB, s.owner_id, s.purpose, s.declared_bytes, { excludeSessionId: s.id });
    verdict = await inspectStoredObject(c.env, s, visibility, limits);
    // The verification pass over a large file may outlast a cancellation.
    await loadOpenSession(c.env, s.id, user.id);
  } catch (error) {
    await deleteMediaObject(c.env, visibility, s.object_key).catch(() => undefined);
    await markSession(c.env.DB, s.id, 'aborted');
    throw error;
  }

  // A PHOTO LARGER THAN THE WHOLE-BODY DOOR TAKES IS STILL A PHOTO OF A ROOM.
  // This door stored the assembled bytes as they came — a phone's JPEG with
  // its GPS position on a public post, or on a request every workshop on the
  // board reads. A picture is read back once, its location and camera
  // metadata removed (worker/lib/imageMetadata.ts), and written over itself
  // when anything was removed; the ledger records what is actually stored.
  // A failure here keeps the upload (it is logged): the metadata is the risk,
  // not the file. Security round, DECISIONS row 384.
  let storedBytes = s.declared_bytes;
  let storedSha = s.sha256;
  if (STRIPPED_IMAGE_MIMES.has(verdict.mime) && s.declared_bytes <= STRIP_READ_MAX_BYTES) {
    try {
      const original = await readRange(c.env, visibility, s.object_key, 0, s.declared_bytes);
      const clean = stripCustomerMediaMetadata(original, verdict.mime);
      if (clean !== original) {
        const head = await mediaBucket(c.env, visibility).head(s.object_key);
        await mediaBucket(c.env, visibility).put(s.object_key, clean, head?.httpMetadata ? { httpMetadata: head.httpMetadata } : undefined);
        storedBytes = clean.byteLength;
        storedSha = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', clean)));
      }
    } catch (error) {
      console.error('upload session: metadata strip failed — stored as uploaded', s.object_key, error instanceof Error ? error.message : String(error));
    }
  }

  const domain = s.object_key.split('/')[0] as MediaDomain;
  const originalName = safeFileName(s.file_name, verdict.ext);
  const ledger = c.env.DB.prepare(
    `INSERT INTO file_objects
       (object_key, visibility, domain, owner_id, entity_id, mime_type, byte_size, width, height, original_name, sha256, purpose)
     VALUES (?, CASE WHEN EXISTS (SELECT 1 FROM upload_sessions WHERE id = ? AND state = 'open')
                     THEN ? END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(object_key) DO UPDATE SET
       visibility = excluded.visibility, domain = excluded.domain, mime_type = excluded.mime_type,
       byte_size = excluded.byte_size, width = excluded.width, height = excluded.height,
       sha256 = excluded.sha256, purpose = excluded.purpose, deleted_at = NULL`
  )
    .bind(
      s.object_key, s.id, visibility, domain, s.owner_id, s.entity_id || s.owner_id, verdict.mime, storedBytes,
      verdict.width, verdict.height, originalName, storedSha, s.purpose
    );

  // A request answers with its FILE ROW, the way the marketplace route does,
  // so the wizard lists it without ever holding a key — and the row lands
  // THE WAY THE MARKETPLACE'S DOES (DECISIONS row 258): guarded in SQL by the
  // request's state and room, in one batch with the ledger row, the revision,
  // the supersede, the re-match's queue row and the session's «completed»;
  // then the same hooks — the revision recorded, the workshops told, the match
  // decided again, and last the model's measurement stored.
  let file: Record<string, unknown> | null = null;
  if (s.purpose === 'request') {
    const kind = verdict.mime.startsWith('image/') ? 'reference' : verdict.mime === 'application/pdf' ? 'document' : 'model';
    const added = {
      id: newId('crf'),
      requestId: s.entity_id,
      ownerId: s.owner_id,
      key: s.object_key,
      name: originalName,
      mime: verdict.mime,
      bytes: storedBytes,
      kind,
    };
    try {
      // The session is «completed» in the same batch as its row: an invocation
      // that ends after the commit leaves no open session whose retry would
      // land the file a second time.
      await insertRequestFile(c.env.DB, added, [ledger, markSessionStatement(c.env.DB, s.id, 'completed')]);
    } catch (error) {
      // Refused where the row is written: nothing names the object, so it goes.
      await deleteMediaObject(c.env, visibility, s.object_key).catch(() => undefined);
      await markSession(c.env.DB, s.id, 'aborted');
      throw error;
    }
    // Under `waitUntil` and awaited: a dropped connection cannot cut off the
    // revision, the notices or the re-match; the measurement comes last.
    await outliveClient(
      waitUntilFrom(c),
      afterRequestFileAdded(
        c.env,
        added,
        user,
        kind === 'model' && verdict.modelBytes ? { bytes: verdict.modelBytes, analysis: verdict.analysis } : null,
        verdict.streamedMesh
      )
    );
    // The same shape the whole-body door answers: `{id, url, inline}` and the
    // rest, the url being the authorised route (R4).
    file = {
      id: added.id,
      file_name: originalName,
      content_type: verdict.mime,
      size_bytes: storedBytes,
      kind,
      inline: verdict.mime.startsWith('image/'),
      url: requestFileUrl(s.entity_id, added.id),
    };
  } else {
    try {
      await c.env.DB.batch([ledger, markSessionStatement(c.env.DB, s.id, 'completed')]);
    } catch (error) {
      await deleteMediaObject(c.env, visibility, s.object_key).catch(() => undefined);
      await markSession(c.env.DB, s.id, 'aborted');
      throw error;
    }
    if (s.purpose === 'chat' && uploadKindForMime(verdict.mime) === 'model') {
      try {
        const mesh = verdict.streamedMesh ?? (verdict.modelBytes && viewerMesh(verdict.modelBytes, s.file_name));
        if (mesh) await writePrintPreview(c.env, chatPreviewKey(s.object_key), mesh, s.owner_id, s.entity_id, 'chat');
      } catch {
        console.warn('chat preview unavailable', s.id);
      }
    }
  }

  return c.json({
    success: true,
    ...(KEY_PURPOSES.has(s.purpose) ? { key: s.object_key } : {}),
    // A request file is read through its authorised route; `/files/<key>`
    // refuses every `requests/` key, and naming it only leaked the key (R4).
    url: file ? String(file.url) : `/files/${s.object_key}`,
    visibility,
    mime: verdict.mime,
    bytes: storedBytes,
    sha256: s.sha256,
    width: verdict.width,
    height: verdict.height,
    ...(verdict.analysis !== undefined ? { analysis: verdict.analysis } : {}),
    ...(verdict.warnings.length ? { warnings: verdict.warnings } : {}),
    ...(file ? { file } : {}),
  });
});

uploadSessionRoutes.delete('/:id', async (c) => {
  await rateLimit(c, 'upload-session-close', 120, 3600);
  const user = c.get('user')!;
  const s = await loadSession(c.env.DB, c.req.param('id'), user.id);
  if (s.state === 'open') {
    try {
      await resumeUpload(c.env, s).abort();
    } catch {
      // already gone on the bucket's side
    }
    await markSession(c.env.DB, s.id, 'aborted');
    return c.json({ success: true, state: 'aborted' });
  }
  return c.json({ success: true, state: s.state });
});

// ------------------------------------------------------------ the sweep

/**
 * THE CRON'S SHARE (worker/index.ts `scheduled`): open sessions past
 * `expires_at` are aborted on the bucket — their parts stop costing storage —
 * and expired in the ledger, at most `limit` per tick; rows nobody can resume
 * any more are deleted a week after they closed. Idempotent under overlap:
 * an abort of an upload already gone is a no-op, and the expire is fenced on
 * `state = 'open'`.
 */
export async function sweepExpiredUploadSessions(
  env: Env,
  now: string = nowIso(),
  limit = 200
): Promise<{ expired: number; deleted: number }> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM upload_sessions WHERE state = 'open' AND expires_at <= ? ORDER BY expires_at LIMIT ?`
  )
    .bind(now, limit)
    .all<SessionRow>();
  let expired = 0;
  for (const s of results) {
    try {
      await resumeUpload(env, s).abort();
    } catch {
      // an upload R2 has already dropped
    }
    if (await markSession(env.DB, s.id, 'expired')) expired += 1;
  }
  const cutoff = new Date(Date.parse(now) - 7 * 86_400_000).toISOString();
  const deleted = await env.DB.prepare(
    `DELETE FROM upload_sessions WHERE id IN (
       SELECT id FROM upload_sessions WHERE state IN ('completed', 'aborted', 'expired') AND updated_at < ? LIMIT ?)`
  )
    .bind(cutoff, limit)
    .run();
  return { expired, deleted: deleted.meta?.changes ?? 0 };
}
