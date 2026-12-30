import {
  IMAGES_MAX_INPUT_BYTES,
  IMAGE_VARIANT_WIDTHS,
  convertToWebp,
  extensionFor,
  isAnimatedWebp,
  isConvertibleToWebp,
  negotiateVariantFormat,
  parseVariantWidth,
  variantSourceMime,
  webpConversionAvailable,
  type ImageVariantFormat,
  type ImageVariantWidth,
} from '../lib/imageConvert';
import { bareEtag, clampRung, cutVariant, readStoredVariant, scheduleVariantWarm, storeVariant, storedVariantFormat, variantEtag } from '../lib/imageVariants';
import { isVariantStoreKey, variantEdgeUrl } from '../lib/variantKeys';
import { Hono, type Context } from 'hono';
import { sameAccount } from '../lib/chatAccount';
import type { AppContext } from '../lib/types';
import { requireAuth, badRequest, forbidden, notFound, oneOf, unavailable, isPlatformAdmin } from '../lib/http';
import { newId } from '../lib/crypto';
import { rateLimit } from '../lib/ratelimit';
import { canHandleDisputes } from '../lib/staffCapabilities';
import { recordStaffChatFileRead } from './chats';
import { chatFileUnsent, isOrderThread } from '../lib/chatMessages';
import { attachmentDisposition, uploadKindForName } from '../lib/attachments';
import { chatPreviewKey } from '../lib/printPreview';
import { inThreadSql } from '../lib/chatThread';
import { avifDimensions, rasterDimensions, stripCustomerMediaMetadata, validRasterDimensions } from '../lib/imageMetadata';
import { mp4IsFastStart, sniffVideo } from '../lib/videoSniff';
import { getSetting, type UploadLimits } from '../lib/settings';
import {
  SIMPLE_UPLOAD_PURPOSES,
  assertAssistUploadWithinLimit,
  assertQuota,
  assertRewardAdVideo,
  assertUploadEntity,
  uploadActorFor,
  chatKeyKind,
  kindLimitBytes,
} from '../lib/uploadEntity';
import {
  buildMediaKey,
  getMediaObject,
  headMediaObject,
  isAnonymousPublicMediaKey,
  isRewritableMediaKey,
  isSafeMediaKey,
  publicMediaCacheControl,
  putMediaObject,
  REWRITABLE_EDGE_GENERATION,
  type MediaDomain,
  type MediaVisibility,
} from '../lib/mediaStorage';
import {
  ingestProductMediaBytes,
  PRODUCT_MEDIA_FORM_STAGING_GRACE_MINUTES,
  ProductMediaIngestError,
} from '../lib/productMediaIngest';

/**
 * Uploads go to R2 under purpose-scoped, owner-scoped keys. Content type is
 * sniffed from magic bytes — the client-declared MIME type is never trusted.
 *
 * New writes use the central taxonomy and logical public/private bindings.
 * Legacy keys remain readable while the migration inventory is verified.
 */

/**
 * THE CEILINGS ARE SETTINGS NOW (§9.4 `uploadLimits`: image 25 MB, video
 * 100 MB, document 25 MB by default; worker/lib/settings.ts) — but this route
 * reads the WHOLE body into memory before it sniffs a byte, so whatever the
 * admin sets, one request here never carries more than this. Anything larger
 * takes the resumable session path (worker/routes/uploadSessions.ts), which
 * the client picks above 8 MiB and for every model or archive.
 */
export const SIMPLE_UPLOAD_HARD_CAP = 40 * 1024 * 1024;

/**
 * The purpose a stored file was uploaded for, beside its ledger row (0156),
 * so a per-owner quota can be counted per purpose. Total by design, like the
 * ledger write itself (worker/lib/mediaStorage.ts `recordMediaObject`): a
 * Worker ahead of the migration must not fail an upload it has already stored.
 */
async function recordPurpose(db: D1Database, key: unknown, purpose: string): Promise<void> {
  if (typeof key !== 'string' || !key) return;
  try {
    await db.prepare('UPDATE file_objects SET purpose = ? WHERE object_key = ?').bind(purpose, key).run();
  } catch {
    // pre-0156 schema: no purpose column yet
  }
}
/**
 * THE PUBLIC-VIDEO QUOTA OF ONE STORE OWNER (review W2-5 p3): the live
 * (`deleted_at IS NULL`) videos they stored under purpose=community may total
 * at most 1 GiB — about 25 videos at the 40 MB ceiling. Unreferenced uploads
 * are dated deleted by the media sweep and free the quota again. It is a soft
 * cap (two uploads racing may both pass once), which is enough to stop one
 * account filling the public bucket.
 */
export const MERCHANT_PUBLIC_VIDEO_QUOTA_BYTES = 1024 * 1024 * 1024;

/**
 * THE MAJOR BRAND OF AN ISO-BMFF FILE, OR NULL IF IT IS NOT ONE.
 *
 * Layout: 4 bytes of box size, then `ftyp` at 4..7, then the four-character
 * major brand at 8..11. Everything below reads the brand instead of guessing
 * from the container, because the container is the thing HEIC and MP4 share.
 */
function isoBrand(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (!(b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70)) return null;
  return String.fromCharCode(b[8], b[9], b[10], b[11]);
}

/**
 * The HEIF/HEIC brands. `heic`/`heix` are a single still, `hevc`/`hevm`/`hevs`
 * an image sequence, `heim`/`heis` the multi-view variants, and `mif1`/`msf1`
 * the generic HEIF image and sequence brands an iPhone also writes.
 *
 * AVIF IS NOT HERE, AND THE GENERIC BRANDS ARE WHY `declaresAvif` EXISTS.
 * AVIF shares this container, and a real AVIF may declare `mif1` as its MAJOR
 * brand with `avif` only in the compatible-brands list — several encoders do,
 * and so do AVIF image sequences. Reading the major brand alone, such a file
 * fell past the AVIF entry, was caught here, and the uploader told the owner
 * their AVIF was an iPhone photograph and to export it as JPEG. So the
 * compatible-brands list is read before the HEIF verdict is given.
 */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/**
 * THE `ftyp` BOX'S COMPATIBLE-BRANDS LIST, AFTER THE MAJOR BRAND.
 *
 * Layout: a big-endian u32 box size at 0..3, `ftyp` at 4..7, the major brand
 * at 8..11, a minor VERSION (not a brand) at 12..15, then four-byte brands to
 * the end of the box. Bounded by the declared box size AND by the buffer, so a
 * truncated or lying header walks a few entries and stops rather than reading
 * a megabyte of pixels as brand names.
 */
function isoCompatibleBrands(b: Uint8Array): string[] {
  if (b.length < 16) return [];
  const declared = (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
  const end = Math.min(b.length, declared > 16 ? declared : b.length, 16 + 64);
  const out: string[] = [];
  for (let i = 16; i + 4 <= end; i += 4) out.push(String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]));
  return out;
}

/** True when the file says it is AVIF, as a major brand or a compatible one. */
export function declaresAvif(b: Uint8Array): boolean {
  const brand = isoBrand(b);
  if (brand === null) return false;
  if (brand === 'avif' || brand === 'avis') return true;
  return isoCompatibleBrands(b).some((x) => x === 'avif' || x === 'avis');
}

/**
 * TRUE FOR THE PHOTO AN iPHONE TAKES OUT OF THE BOX.
 *
 * `sniff` returns NULL for these bytes rather than a MIME, and that is the
 * whole point of this predicate existing beside it. Every caller of `sniff` in
 * this Worker either refuses what it cannot name or hands the bytes to
 * `storeMedia`, which stores an unconvertible image under its true extension —
 * and `env.IMAGES` cannot decode HEIF, so "accept it" would mean a product
 * photo, a KYC document or a warranty-claim picture sitting in R2 that no
 * browser on the site can render. A refusal that names the format and the fix
 * is the honest answer; returning a MIME would have made every one of those
 * call sites accept it silently, and none of them are in a position to know.
 *
 * The owner's remedy is one setting away: iPhone → Settings → Camera →
 * Formats → Most Compatible, or Share → export as JPEG.
 */
export function isHeifBytes(buf: Uint8Array): boolean {
  const brand = isoBrand(buf);
  if (brand === null || !HEIF_BRANDS.has(brand)) return false;
  // A generic HEIF brand that also declares `avif` is an AVIF file. Refusing
  // it would be a lie in the owner's own language: it is a format this shop
  // stores happily, and the message would tell them to re-export a photograph
  // they never took with a phone.
  return !declaresAvif(buf);
}

/**
 * The refusal an iPhone photograph gets, in the three languages this shop
 * speaks. It lives here, beside the detection, so the import and the upload
 * form cannot drift into telling the owner two different things about the same
 * file.
 */
export const HEIF_REFUSAL =
  'هذه الصورة بصيغة HEIC (صيغة كاميرا الآيفون) ولا يمكن تحويلها — صدّرها بصيغة JPEG ثم أعد رفعها / ' +
  'This is a HEIC photo (the iPhone camera format) and cannot be converted — export it as JPEG and upload again / ' +
  'ئەم وێنەیە بە شێوازی HEIC ـە (شێوازی کامێرای ئایفۆن) و ناتوانرێت بگۆڕدرێت — بە JPEG دەریبکە و دووبارە بارکە';

const MAGIC: Array<{ ext: string; mime: string; match: (b: Uint8Array) => boolean }> = [
  { ext: 'jpg', mime: 'image/jpeg', match: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', mime: 'image/png', match: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'gif', mime: 'image/gif', match: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  {
    ext: 'webp', mime: 'image/webp',
    match: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
  /**
   * AVIF, before mp4 — both are ISO-BMFF and both carry `ftyp` at offset 4, so
   * the BRAND at 8..11 is what separates them. Modern vendor CDNs (Shopify and
   * Cloudflare Images among them) serve AVIF by default, so leaving it out
   * meant a perfectly good direct image URL from bambulab or creality was
   * refused as "not an image file".
   */
  {
    ext: 'avif', mime: 'image/avif',
    // The MAJOR brand is the common case; `declaresAvif` also reads the
    // compatible-brands list, because an encoder may write `mif1` as the major
    // brand and put `avif` there instead. Without that, such a file reached the
    // mp4 entry, was caught by the HEIF check, and was refused as an iPhone photo.
    match: (b) => declaresAvif(b),
  },
  {
    /**
     * MP4, LAST, AND ONLY AFTER THE BRAND HAS BEEN READ.
     *
     * This used to be `ftyp at offset 4` and nothing else, which made it the
     * catch-all for EVERY ISO-BMFF file — and a HEIC photograph is an ISO-BMFF
     * file. So every picture taken by an iPhone with the default camera setting
     * was sniffed as `video/mp4`, stored under a `.mp4` key with
     * `Content-Type: video/mp4`, and served to the shop as a video that no
     * player can play and no browser can show. The customer had done nothing
     * wrong and the file was never named as the problem.
     *
     * The brand at 8..11 is what separates the two, so the brand is what is
     * read. `isHeifBytes` is checked here rather than a list of MP4 brands
     * being demanded, and that direction is deliberate: the real world writes
     * far more MP4 brands than the five in the specification everyone quotes
     * (`isom`, `iso2`, `mp41`, `mp42`, `avc1`) — `iso4`/`iso5`/`iso6` for
     * fragmented files, `M4V `, `mp4v`, `qt  ` from an iPhone shooting video,
     * `dash`. An allowlist would have started refusing warranty-claim clips and
     * chat videos that work today, which is the opposite of a fix.
     */
    ext: 'mp4', mime: 'video/mp4',
    match: (b) => { const brand = isoBrand(b); return brand !== null && !HEIF_BRANDS.has(brand); },
  },
];

export function sniff(buf: Uint8Array): { ext: string; mime: string } | null {
  for (const m of MAGIC) {
    if (buf.length >= 12 && m.match(buf)) return { ext: m.ext, mime: m.mime };
  }
  return null;
}

/**
 * «كاميرا/ملف/بصمة صوتية» — WHAT A CONVERSATION CARRIES BEYOND A PICTURE OR A
 * CLIP: a voice note, and a document.
 *
 * Magic bytes again, never the declared type, and only formats a browser can
 * play or show without a plug-in:
 *
 *   %PDF-        application/pdf   a document (an invoice, a spec sheet)
 *   OggS         audio/ogg         Firefox's MediaRecorder (Opus)
 *   1A 45 DF A3  audio/webm        Chrome and Android's MediaRecorder (Opus)
 *   ID3 / sync   audio/mpeg        an MP3 picked from the phone
 *   ftyp (MP4)   audio/mp4         Safari's MediaRecorder, or an .m4a
 *
 * THE DECLARED TYPE CHOOSES ONLY A LABEL, never admission. WebM and MP4 are
 * containers that hold sound or picture, and telling a voice note from a clip
 * would mean parsing their track tables. The bytes have already been proven to
 * be one of those two containers, both labels are equally inert when served
 * (`nosniff`, a sandboxing CSP), and the label only decides whether the chat
 * draws an <audio> or a <video>. An M4A brand is audio whatever it declares.
 */
export function sniffChat(buf: Uint8Array, declared: string): { ext: string; mime: string } | null {
  const saysAudio = /^audio\//i.test(declared);
  const base = sniff(buf);
  if (base) {
    if (base.mime === 'video/mp4') {
      const brand = isoBrand(buf);
      if (saysAudio || brand === 'M4A ' || brand === 'M4B ') return { ext: 'mp4', mime: 'audio/mp4' };
    }
    return base;
  }
  if (buf.length < 5) return null;
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d) {
    return { ext: 'pdf', mime: 'application/pdf' };
  }
  if (buf[0] === 0x4f && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return { ext: 'ogg', mime: 'audio/ogg' };
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return /^video\//i.test(declared) ? { ext: 'webm', mime: 'video/webm' } : { ext: 'webm', mime: 'audio/webm' };
  }
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return { ext: 'mp3', mime: 'audio/mpeg' };
  // An MPEG audio frame: eleven set sync bits, and a layer that is not the
  // reserved 00 (which is also what keeps AAC's ADTS header out).
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0) return { ext: 'mp3', mime: 'audio/mpeg' };
  return null;
}

/** A voice note or a document in a conversation: `uploadLimits.document_mb`
 *  (25 MB by default — ten minutes of speech is two or three megabytes in any
 *  of the containers above; the headroom is for a scanned PDF), never above
 *  the whole-body cap. */
const documentMaxFor = (limits: UploadLimits) => Math.min(kindLimitBytes(limits, 'document'), SIMPLE_UPLOAD_HARD_CAP);

// `chatKeyKind` — the folder a chat attachment is filed in, and therefore what
// the message route reads it back as — lives in worker/lib/uploadEntity.ts,
// shared with the resumable sessions so both doors file a clip the same way.

export const uploadRoutes = new Hono<AppContext>();
uploadRoutes.use('*', sameAccount, requireAuth);

uploadRoutes.post('/', async (c) => {
  await rateLimit(c, 'upload', 60, 3600);
  const user = c.get('user')!;

  const form = await c.req.formData().catch(() => null);
  if (!form) throw badRequest('Expected multipart form data');
  const purpose = oneOf(form.get('purpose'), 'purpose', SIMPLE_UPLOAD_PURPOSES);
  const file = form.get('file');
  if (!(file instanceof File)) throw badRequest('No file uploaded');

  /**
   * WHO MAY FILE UNDER WHAT — one answer for both upload doors
   * (worker/lib/uploadEntity.ts, shared with /api/uploads/sessions): product
   * media is staff-only; public store media needs a store (STORE_REQUIRED,
   * review W2-5 p3); a chat file needs a thread the uploader may write in; a
   * support attachment needs the uploader's own ticket or staff; a complaint
   * attachment needs the uploader's own complaint or the disputes desk
   * (DECISIONS row 261). Verified BEFORE a byte is read, so a key can never
   * name an entity the uploader was not entitled to write to.
   */
  const entityId = await assertUploadEntity(c.env.DB, uploadActorFor(user, isPlatformAdmin(c)), purpose, form.get('entity_id'), c.env);
  const limits = await getSetting(c.env.DB, 'uploadLimits');
  const imageMax = Math.min(kindLimitBytes(limits, 'image'), SIMPLE_UPLOAD_HARD_CAP);
  const videoMax = Math.min(kindLimitBytes(limits, 'video'), SIMPLE_UPLOAD_HARD_CAP);
  const documentMax = documentMaxFor(limits);

  /**
   * A CONVERSATION CARRIES VIDEO TOO.
   *
   * `purpose === 'product'` was the whole rule, so a customer trying to send a
   * short clip of a failed print — the single most useful thing they can send
   * a support agent — got «Videos are not allowed here». The owner named both
   * when they asked for the per-conversation layout: «الصور أو الفيديوهات التي
   * يرسلها داخل المحادثة».
   *
   * The 40 MB ceiling is the same one a product video has, and the image
   * ceiling below still applies to images regardless — a video allowance must
   * not become an 8 MB photo allowance of 40.
   */
  /**
   * A SUPPORT TICKET IS A CONVERSATION TOO.
   *
   * The clip of a print peeling off the bed, ten seconds of a printer making
   * the wrong noise — that is the single most useful thing a customer can hand
   * a support agent, and it is the same forty-megabyte ceiling a chat clip
   * already has. The image ceiling below still applies to images.
   */
  /**
   * A MERCHANT'S VIDEO (merchant platform W2-F): a product's video and the
   * store page's video block. Stored exactly like a merchant picture —
   * `merchants/<uploader>/public/<id>.<ext>`, the uploader's own prefix, in the
   * ledger under their id — and only when the bytes ARE an MP4 or WebM video
   * in a codec browsers play (`sniffVideo`, worker/lib/videoSniff.ts): the
   * container is walked end to end and a real video track is found, so a page,
   * a picture or an audio file wearing a video header is refused. The ceiling
   * is the one every other video here has.
   */
  /**
   * A MAKER'S PROJECT PICTURE OR CLIP (0153, docs/COMMUNITY_ECOSYSTEM.md Phase 1):
   * `purpose=post` is the merchant rule opened to every signed-in account —
   * public, under the uploader's own `users/<uid>/posts/` prefix, the same
   * end-to-end video sniff, and the same 1 GiB of live video per account.
   */
  const merchantVideo = purpose === 'community' || purpose === 'post';
  /**
   * THE ASSISTANT CHAT (0209) carries what a support ticket carries — the clip
   * of the printer failing — and a voice note, which it reads like a
   * conversation does (`sniffChat`, below). Never a PDF: it is not a document
   * drop, and a ticket's attachment row has no `file` kind.
   */
  const allowVideo =
    purpose === 'product' || purpose === 'chat' || purpose === 'support' || purpose === 'complaint' || purpose === 'assist' || merchantVideo || purpose === 'reward_ad';
  const maxSize = allowVideo ? videoMax : imageMax;
  if (file.size > maxSize) {
    throw badRequest(`File is too large (max ${Math.round(maxSize / 1024 / 1024)} MB)`, 'UPLOAD_TOO_LARGE', { limit_bytes: maxSize });
  }

  let buf = new Uint8Array(await file.arrayBuffer());
  /** Codes the upload succeeded WITH — the file is stored; the client may show a hint. */
  const warnings: string[] = [];
  // A conversation may also carry a voice note or a PDF (`sniffChat`); every
  // other purpose keeps the picture-and-clip sniff it always had.
  let kind = purpose === 'chat' || purpose === 'assist' ? sniffChat(buf, file.type || '') : sniff(buf);
  if (purpose === 'assist' && kind?.mime === 'application/pdf') {
    throw badRequest('Attach a photo, a video or a voice note here', 'ASSIST_ATTACH_KIND');
  }
  if (merchantVideo && (kind?.mime.startsWith('video/') || (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3))) {
    const video = sniffVideo(buf);
    if (!video.ok) {
      throw badRequest(
        'This video cannot be played in a browser — upload an MP4 (H.264, HEVC or AV1) or a WebM (VP8, VP9 or AV1) video.',
        'VIDEO_UNSUPPORTED',
        { reason: video.reason }
      );
    }
    kind = { ext: video.ext, mime: video.mime };
    /**
     * PLAYABLE, BUT SLOW TO START — a warning, not a refusal. An MP4 whose
     * index (`moov`) sits after its frames (`mdat`) cannot begin playing until
     * the browser has fetched to the end of the file; the merchant's own
     * encoder has a one-click fix («fast start» / «web optimized»), so the
     * answer carries `warnings: ['VIDEO_NOT_FASTSTART']` and the pickers show
     * the hint (src/lib/refusalStrings.ts). The file is stored either way:
     * refusing it would turn every phone-camera clip into an error.
     */
    if (video.mime === 'video/mp4' && !mp4IsFastStart(buf)) warnings.push('VIDEO_NOT_FASTSTART');
    const used = await c.env.DB
      .prepare(
        `SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM file_objects
          WHERE owner_id = ? AND domain = ? AND visibility = 'public' AND mime_type LIKE 'video/%' AND deleted_at IS NULL`
      )
      .bind(user.id, purpose === 'post' ? 'users' : 'merchants')
      .first<{ bytes: number }>();
    const usedBytes = Number(used?.bytes) || 0;
    if (usedBytes + buf.byteLength > MERCHANT_PUBLIC_VIDEO_QUOTA_BYTES) {
      throw badRequest('Your store has reached its video storage limit — remove a video you no longer use', 'VIDEO_QUOTA_EXCEEDED', {
        limit_bytes: MERCHANT_PUBLIC_VIDEO_QUOTA_BYTES,
        used_bytes: usedBytes,
      });
    }
  }
  /**
   * A VIDEO AD (0227) is proven end to end like a merchant's clip, and must also
   * be an MP4 that can start before it has fully arrived (`assertRewardAdVideo`).
   * It has no quota of its own: only an admin stores one.
   */
  if (purpose === 'reward_ad' && (kind?.mime.startsWith('video/') || (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3))) {
    const video = sniffVideo(buf);
    if (!video.ok) {
      throw badRequest('This video cannot be played in a browser — upload an MP4 (H.264) video.', 'VIDEO_UNSUPPORTED', { reason: video.reason });
    }
    assertRewardAdVideo(video.mime, buf);
    kind = { ext: video.ext, mime: video.mime };
  }
  /**
   * NAME THE FORMAT BEFORE SAYING "UNSUPPORTED".
   *
   * A HEIC photograph used to reach here as `video/mp4` and be STORED — and on
   * the purposes that forbid video it was refused with «Videos are not allowed
   * here», which is a sentence that tells someone holding a photograph nothing
   * they can act on. It is the single most common file a customer on an iPhone
   * will pick, so it gets the one message that ends the problem: the format,
   * and the export that fixes it.
   */
  if (!kind && isHeifBytes(buf)) throw badRequest(HEIF_REFUSAL, 'IMAGE_HEIC_UNSUPPORTED');
  if (!kind) {
    throw badRequest(
      'Unsupported file type — please upload a JPEG, PNG, WebP or GIF image' +
        (purpose === 'chat'
          ? ', an MP4 video, a voice note or a PDF'
          : purpose === 'assist'
            ? ', an MP4 or WebM video, or a voice note'
            : allowVideo
              ? ' or MP4 video'
              : ''),
      // The + sheet names the kinds it takes for this code (src/components/support/AssistAttach.tsx).
      purpose === 'assist' ? 'ASSIST_ATTACH_KIND' : undefined
    );
  }
  if ((kind.mime.startsWith('audio/') || kind.mime === 'application/pdf') && file.size > documentMax) {
    throw badRequest(`File is too large (max ${Math.round(documentMax / 1024 / 1024)} MB)`, 'UPLOAD_TOO_LARGE', { limit_bytes: documentMax });
  }
  if (kind.mime.startsWith('video/') && !allowVideo) {
    throw badRequest('Videos are not allowed here');
  }
  if (kind.mime.startsWith('image/') && file.size > imageMax) {
    throw badRequest(`Image is too large (max ${Math.round(imageMax / 1024 / 1024)} MB)`, 'UPLOAD_TOO_LARGE', { limit_bytes: imageMax });
  }

  /**
   * Product stills use the strict shared pipeline. Unlike general attachments,
   * their invariant is absolute: actual WebP bytes, verified dimensions and a
   * SHA-256 key derived from the final WebP. Animated GIF is refused rather
   * than flattened to a misleading single frame.
   */
  if (purpose === 'product' && kind.mime.startsWith('image/')) {
    try {
      const stored = await ingestProductMediaBytes(c.env, {
        bytes: buf,
        original_name: String(form.get('originalName') || file.name),
        owner_id: user.id,
        entity_id: 'catalog',
        cleanup_grace_minutes: PRODUCT_MEDIA_FORM_STAGING_GRACE_MINUTES,
      });
      await recordPurpose(c.env.DB, stored.key, purpose);
      // Its small copies, cut after the answer has left (worker/lib/imageVariants.ts):
      // the first visitor reads them from R2. A picture this shop already held has them.
      if (stored.created_new) scheduleVariantWarm(() => c.executionCtx, c.env, { key: stored.key, width: stored.width });
      return c.json({
        success: true,
        ...stored,
        visibility: 'public' as const,
        // Compatibility for the existing upload consumer; content_type is the
        // canonical field used by product_images and TXT apply.
        mime: stored.content_type,
      });
    } catch (error) {
      if (!(error instanceof ProductMediaIngestError)) throw error;
      if (error.code === 'IMAGE_CONVERT_UNAVAILABLE') {
        console.error('uploads: the Images binding is absent — server-side WebP conversion cannot run');
        throw unavailable(
          'تحويل الصور غير مفعّل على الخادم حالياً. راجع إعداد Cloudflare Images. / ' + error.message,
          error.code
        );
      }
      if (error.code === 'IMAGE_SOURCE_TOO_LARGE') {
        throw badRequest(error.message, 'IMAGE_TOO_LARGE_TO_CONVERT');
      }
      if (error.code === 'IMAGE_ANIMATED_GIF') {
        throw badRequest(
          'صور GIF المتحركة غير مدعومة للمنتجات لأن التحويل سيفقد الحركة. / ' + error.message,
          'IMAGE_ANIMATED_GIF_UNSUPPORTED'
        );
      }
      console.error(`uploads: WebP conversion failed: ${error.message}`);
      throw badRequest(
        'تعذّر تحويل هذه الصورة. جرّب صورة أخرى. / This image could not be converted. Try another one.',
        'IMAGE_CONVERT_FAILED'
      );
    }
  }

  /**
   * THE SERVER CONVERTS IT. IT DOES NOT ASK THE BROWSER TO.
   *
   * The previous version of this route REFUSED a PNG or a JPEG and told the
   * uploader to convert it first. That was the right rule in the wrong place:
   * the conversion ran on a canvas in the visitor's browser, and
   * `canvas.toBlob(cb, 'image/webp')` is specified to fall back to PNG on a
   * runtime with no WebP encoder — silently, with a valid Blob. So the format
   * depended on which phone was in the owner's hand, and on the wrong phone the
   * answer was either a refusal they could do nothing about or, before that, a
   * PNG stored under a claim that it had been converted.
   *
   * `env.IMAGES` takes the bytes this Worker is already holding and returns
   * WebP the same way for every device and every browser, including the ones
   * that do not exist yet. Nothing about the visitor decides the format any
   * more.
   *
   * GIF AND AVIF PASS THROUGH, and that is a decision rather than an oversight:
   * a transform keeps ONE frame, so re-encoding an animated GIF throws the
   * animation away — the same quiet damage as the fake conversion, pointing the
   * other way — and AVIF is already compressed, usually smaller than the WebP
   * it would become. Both are stored honestly under their own type.
   */
  let storedMime = kind.mime;
  let storedExt = kind.ext;
  if (isConvertibleToWebp(kind.mime)) {
    const converted = await convertToWebp(c.env, buf, kind.mime);
    if (converted.ok) {
      buf = converted.bytes;
      storedMime = converted.mime;
      storedExt = extensionFor(converted.mime);
    } else if (converted.reason === 'unavailable') {
      /**
       * NO BINDING ON THIS DEPLOYMENT. Storing the original would recreate the
       * exact defect this route was changed to remove — a JPEG in the
       * catalogue that something, somewhere, calls a WebP. Refusing says the
       * true thing, names the operator's fix, and is visible immediately
       * instead of in a database column nobody reads.
       */
      console.error('uploads: the Images binding is absent — server-side WebP conversion cannot run');
      throw unavailable(
        'تحويل الصور غير مفعّل على الخادم حالياً. راجع إعداد Cloudflare Images. / ' +
          'Server-side image conversion is not enabled on this deployment (Cloudflare Images binding missing).',
        'IMAGE_CONVERT_UNAVAILABLE'
      );
    } else if (converted.reason === 'too_large') {
      throw badRequest(
        `الصورة أكبر من أن تُحوَّل (الحد ${Math.round(IMAGES_MAX_INPUT_BYTES / 1024 / 1024)} ميغابايت). / ` +
          `Image is too large to convert (max ${Math.round(IMAGES_MAX_INPUT_BYTES / 1024 / 1024)} MB).`,
        'IMAGE_TOO_LARGE_TO_CONVERT'
      );
    } else if (converted.reason === 'failed') {
      console.error(`uploads: WebP conversion failed: ${converted.detail}`);
      throw badRequest(
        'تعذّر تحويل هذه الصورة. جرّب صورة أخرى. / This image could not be converted. Try another one.',
        'IMAGE_CONVERT_FAILED'
      );
    }
  }

  // Measured on the bytes that will actually be STORED, which after a
  // conversion are a fraction of what arrived.
  const dimensions = storedMime.startsWith('image/') ? rasterDimensions(buf, storedMime) : null;
  if (
    purpose === 'product' &&
    (kind.mime === 'image/webp' || kind.mime === 'image/png' || kind.mime === 'image/jpeg') &&
    !validRasterDimensions(dimensions)
  ) {
    throw badRequest('The image has invalid or unsupported dimensions', 'BAD_IMAGE_DIMENSIONS');
  }

  /**
   * A CHAT FILE BELONGS TO THE CONVERSATION, NOT TO WHOEVER SENT IT — the owner
   * chose that ordering («الثاني الاسهل في فتح المحادثه») so one thread's
   * pictures sit in one folder and access is ONE question: are you in this
   * conversation. A support attachment belongs to the ticket and a complaint's
   * evidence to the complaint, for the same reason. `entityId` above is that
   * thread, ticket or complaint, already verified as the uploader's to write
   * to (worker/lib/uploadEntity.ts) before a byte was read.
   */

  const target: { visibility: MediaVisibility; domain: MediaDomain; entityId: string; keyKind: string } =
    purpose === 'receipt' ? { visibility: 'private', domain: 'receipts', entityId: user.id, keyKind: 'evidence' } :
    purpose === 'support' ? { visibility: 'private', domain: 'support', entityId, keyKind: storedMime.startsWith('video/') ? 'video' : 'attachments' } :
    purpose === 'complaint' ? { visibility: 'private', domain: 'complaints', entityId, keyKind: storedMime.startsWith('video/') ? 'video' : 'attachments' } :
    purpose === 'avatar' ? { visibility: 'public', domain: 'users', entityId: user.id, keyKind: 'avatar' } :
    purpose === 'chat' ? { visibility: 'private', domain: 'chat', entityId, keyKind: chatKeyKind(storedMime) } :
    // `assist/<uid>/attachments|video|audio/<id>.<ext>`: the uploader's own
    // folder until a ticket takes the key (0209). `entityId` IS the uploader.
    purpose === 'assist' ? { visibility: 'private', domain: 'assist', entityId: user.id, keyKind: chatKeyKind(storedMime) } :
    purpose === 'community' ? { visibility: 'public', domain: 'merchants', entityId: user.id, keyKind: 'public' } :
    purpose === 'post' ? { visibility: 'public', domain: 'users', entityId: user.id, keyKind: 'posts' } :
    // The same place the session door files it (worker/lib/uploadEntity.ts `placementFor`).
    purpose === 'reward_ad' ? { visibility: 'public', domain: 'rewards', entityId: 'ads', keyKind: storedMime.startsWith('video/') ? 'video' : 'poster' } :
    { visibility: 'public', domain: 'products', entityId: 'catalog', keyKind: storedMime.startsWith('video/') ? 'video' : 'gallery' };
  // `storedMime` / `storedExt`, never the sniffed pair: after a conversion they
  // differ, and a key that says .jpg over WebP bytes is the same class of lie
  // this route was changed to stop telling.
  const key = buildMediaKey({ ...target, kind: target.keyKind, extension: storedExt, objectId: newId() });
  const cacheControl = target.visibility === 'public' ? 'public, max-age=31536000, immutable' : 'private, max-age=300';
  // Whatever is stored is stored without where and when it was taken: a
  // phone's GPS position on a public post is the customer's address, and on a
  // chat picture it is handed to the other party. Every format the converter
  // did not re-encode (WebP, a JPEG when the Images binding is away, a phone
  // video's location boxes), every visibility (worker/lib/imageMetadata.ts
  // `stripCustomerMediaMetadata`; security round, DECISIONS row 384).
  buf = stripCustomerMediaMetadata(buf, storedMime);

  // The per-purpose quota (§9.4 `uploadQuotas`: a maker's posts may hold 2 GiB
  // of live files), counted on the bytes that will actually be stored.
  await assertQuota(c.env.DB, user.id, purpose, buf.byteLength);

  await putMediaObject(
    c.env,
    {
      key,
      visibility: target.visibility,
      domain: target.domain,
      mime: storedMime,
      bytes: buf.byteLength,
      ownerId: user.id,
      entityId: target.entityId,
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
      originalName: String(form.get('originalName') || file.name),
    },
    buf,
    { httpMetadata: { contentType: storedMime, cacheControl } }
  );
  await recordPurpose(c.env.DB, key, purpose);
  // The assistant's weekly ceiling, counted again now that this file is in the ledger.
  if (purpose === 'assist') await assertAssistUploadWithinLimit(c.env, user.id, key);
  // A public picture's small copies, after the answer (worker/lib/imageVariants.ts).
  if (target.visibility === 'public' && storedMime.startsWith('image/')) {
    scheduleVariantWarm(() => c.executionCtx, c.env, { key, bytes: buf, width: dimensions?.width ?? null });
  }

  return c.json({
    success: true,
    key,
    url: `/files/${key}`,
    visibility: target.visibility,
    mime: storedMime,
    bytes: buf.byteLength,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    ...(warnings.length ? { warnings } : {}),
  });
});

/**
 * `Range: bytes=…` → the one byte span to serve, `'unsatisfiable'` for a 416,
 * or null to IGNORE the header and serve the whole file (RFC 9110 §14.2: a
 * range a server does not understand — another unit, several spans, a
 * backwards pair — is ignored, not refused).
 *
 * The three forms a player actually sends: `a-b` (clamped to the last byte),
 * `a-` (to the end) and `-n` (the last n bytes, the whole file when n exceeds
 * it). A start at or past the end, or any range of an empty file, cannot be
 * satisfied.
 */
export function parseByteRange(header: string, size: number): { offset: number; length: number } | 'unsatisfiable' | null {
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m) return null;
  const [, a, b] = m;
  if (a === '' && b === '') return null;
  if (a === '') {
    const suffix = Number(b);
    if (!Number.isSafeInteger(suffix)) return null;
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    const offset = Math.max(0, size - suffix);
    return { offset, length: size - offset };
  }
  const start = Number(a);
  const end = b === '' ? size - 1 : Number(b);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (b !== '' && end < start) return null;
  if (start >= size) return 'unsatisfiable';
  const last = Math.min(end, size - 1);
  return { offset: start, length: last - start + 1 };
}

/**
 * THE EDGE-CACHE ENTRY A PUBLIC FILE IS STORED AND LOOKED UP UNDER.
 *
 * «الشعار الجديد في R2 لكن الموقع يظهر القديم». Measured on the live site
 * after the Cache-Control fix below had shipped: from the IAD colo,
 * `/files/UiUx/Logo/Logo.webp` still answered `cf-cache-status: HIT`,
 * `age: 391111`, `cache-control: public, max-age=31536000, immutable`, etag
 * `4112c29c…` and 70,084 bytes — the OLD mark — while R2 holds 51,518 bytes
 * under etag `6b711a1e…`. The entry was written into `caches.default` before
 * rewritable keys stopped being `immutable`, with a one-year TTL, and the
 * Cache API keeps honouring that TTL: correcting the header only governs
 * entries written from now on. `caches.default.delete` reaches one colo.
 *
 * So a rewritable key (`isRewritableMediaKey`: the brand folder, brands,
 * services, link cards) is cached under a key carrying `REWRITABLE_EDGE_GENERATION`
 * (worker/lib/mediaStorage.ts).
 * Every entry written under the plain URL — at every colo, by any past
 * deploy — is simply never asked for again and ages out. Bump the
 * generation if a rewritable policy ever has to be abandoned the same way.
 * Minted keys keep the request itself as the key: their bytes never change,
 * and moving them would only throw away a year of warm cache.
 *
 * The request's headers are carried over, so conditional requests behave as
 * before; only the URL the cache files it under changes.
 */
export { REWRITABLE_EDGE_GENERATION };
export function edgeCacheKey(request: Request, key: string): Request {
  if (!isRewritableMediaKey(key)) return request;
  const url = new URL(request.url);
  url.searchParams.set('__edge', REWRITABLE_EDGE_GENERATION);
  return new Request(url.toString(), request);
}

/**
 * THE SAME CACHE ENTRY WITHOUT THE PLAYER'S RANGE.
 *
 * A Range request is looked up WITH its header — Cloudflare's cache slices a
 * stored whole file into the 206 itself — but the entry is always WRITTEN
 * under the plain request, because what is stored is the whole file and the
 * key must be the same one every later request, ranged or not, looks up.
 */
export function edgeCachePutKey(request: Request, key: string): Request {
  const headers = new Headers(request.headers);
  headers.delete('Range');
  headers.delete('If-Range');
  return edgeCacheKey(new Request(request.url, { method: 'GET', headers }), key);
}

/**
 * `offset` bytes skipped, then exactly `length` bytes, then the source is
 * released. A player's opening probe is two bytes of a forty-megabyte clip:
 * the stored whole file is streamed only as far as those two bytes, and the
 * cache or the bucket is told to stop.
 */
export function sliceStream(source: ReadableStream<Uint8Array>, offset: number, length: number): ReadableStream<Uint8Array> {
  let skip = offset;
  let remaining = length;
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (remaining <= 0) return;
        let c = chunk;
        if (skip > 0) {
          if (c.byteLength <= skip) {
            skip -= c.byteLength;
            return;
          }
          c = c.subarray(skip);
          skip = 0;
        }
        if (c.byteLength > remaining) c = c.subarray(0, remaining);
        remaining -= c.byteLength;
        controller.enqueue(c);
        if (remaining <= 0) controller.terminate();
      },
    })
  );
}

/**
 * A WHOLE-FILE 200 TURNED INTO THE ANSWER A RANGE REQUEST WANTED.
 *
 * Given the complete object — from the edge cache or fresh from R2 — and the
 * player's `Range`, this is the 206 with exactly those bytes, the 416 for a
 * range past the end, or the 200 itself when the range is one this server
 * ignores (RFC 9110 §14.2) or `If-Range` names a different version of the
 * file. It reads the size from `Content-Length`, so a stored answer without
 * one is served whole rather than guessed at.
 */
export function answerRangeFromFull(full: Response, rangeHeader: string, ifRange: string | undefined): Response {
  const declared = full.headers.get('Content-Length');
  const total = declared === null ? NaN : Number(declared);
  if (!rangeHeader || !Number.isSafeInteger(total) || total < 0 || !full.body) return full;
  const etag = full.headers.get('etag') ?? '';
  if (ifRange && ifRange !== etag) return full;
  const parsed = parseByteRange(rangeHeader, total);
  if (parsed === null) return full;
  if (parsed === 'unsatisfiable') {
    void full.body.cancel().catch(() => undefined);
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' },
    });
  }
  const headers = new Headers(full.headers);
  headers.set('Content-Range', `bytes ${parsed.offset}-${parsed.offset + parsed.length - 1}/${total}`);
  headers.set('Content-Length', String(parsed.length));
  return new Response(sliceStream(full.body, parsed.offset, parsed.length), { status: 206, headers });
}

/**
 * THE CACHE ENTRY OF ONE SIZED VARIANT: the plain URL plus the canonical
 * `w`, the NEGOTIATED format and the copy store's version, so the AVIF a
 * Chrome asked for is never handed to a browser that sent `Accept:
 * image/webp`. Any other query the caller carried (`q=`, `x=`) is dropped
 * from the key — the answer does not depend on it, and a visitor cannot
 * mint cache entries with it. Rewritable keys carry the generation as the
 * original does.
 */
export function imageVariantCacheKey(request: Request, key: string, width: ImageVariantWidth, format: ImageVariantFormat, legacy = false): Request {
  const url = variantEdgeUrl(new URL(request.url).origin, key, width, format.slice('image/'.length), {
    legacy,
    generation: isRewritableMediaKey(key) ? REWRITABLE_EDGE_GENERATION : null,
  });
  return new Request(url, { method: 'GET' });
}

/**
 * THE WHOLE PUBLIC OBJECT, from the edge cache when this colo has it and
 * from R2 once when it does not — in which case the answer is also written
 * to the cache, so the variant below and the next visitor both find it. The
 * response is the exact 200 `/files/<key>` would send.
 */
async function loadPublicOriginal(
  c: Context<AppContext>,
  key: string,
  cache: Cache | null
): Promise<Response | null> {
  // Re-asked here, not trusted from the caller: this helper WRITES to the
  // shared cache, and the whole safety argument of that cache is that only a
  // public key is ever stored in it.
  const publicPrefix = isAnonymousPublicMediaKey(key);
  if (!publicPrefix) return null;
  const plain = new Request(new URL(c.req.url).origin + `/files/${key}`, { method: 'GET' });
  if (publicPrefix && cache) {
    const hit = await cache.match(edgeCacheKey(plain, key));
    if (hit && hit.status === 200 && hit.body) return hit;
  }
  const obj = await getMediaObject(c.env, 'public', key);
  if (!obj) return null;
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('Content-Length', String(obj.size));
  headers.set('Cache-Control', publicMediaCacheControl(key, obj.httpMetadata?.cacheControl));
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  headers.set('Accept-Ranges', 'bytes');
  const res = new Response(obj.body, { headers });
  if (publicPrefix && cache) {
    try {
      c.executionCtx.waitUntil(cache.put(edgeCacheKey(plain, key), res.clone()));
    } catch {
      // No execution context (the Node test harness): skip the cache write.
    }
  }
  return res;
}

/** The headers every copy carries, whichever of the three places it came from. */
function variantHeaders(format: ImageVariantFormat, etag: string, cacheControl: string): Headers {
  const headers = new Headers();
  headers.set('Content-Type', format);
  headers.set('etag', etag);
  headers.set('Cache-Control', cacheControl);
  headers.set('Vary', 'Accept');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return headers;
}

/** The same response, saying where the copy came from (`edge`, `r2` or `render`) — a harmless diagnostic the post-deploy check reads. */
function fromSource(res: Response, source: 'edge' | 'r2' | 'render'): Response {
  const out = new Response(res.body, res);
  out.headers.set('X-Variant-Source', source);
  return out;
}

/**
 * The first bytes of a stream without losing them: `head` holds at least `n`
 * bytes (or the whole stream when shorter), and `stream` replays everything.
 */
async function peekStream(stream: ReadableStream<Uint8Array>, n: number): Promise<{ head: Uint8Array; stream: ReadableStream<Uint8Array> }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let ended = false;
  while (total < n) {
    const next = await reader.read();
    if (next.done) {
      ended = true;
      break;
    }
    if (next.value?.byteLength) {
      chunks.push(next.value);
      total += next.value.byteLength;
    }
  }
  const head = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    head.set(chunk, at);
    at += chunk.byteLength;
  }
  const replay = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.byteLength) controller.enqueue(head);
      if (ended) controller.close();
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { head, stream: replay };
}

/** How long a browser keeps a copy answered from the edge entry of before copies were kept. */
const LEGACY_COPY_CACHE = 'public, max-age=3600';

/** Enough of an original's first bytes for its size (a JPEG's frame follows up to 64 KB of EXIF). */
const ORIGINAL_HEAD_BYTES = 64 * 1024;

/**
 * AFTER THE RESPONSE: cut one copy from the stored original and keep it — in
 * R2 (put-if-absent) and in this data centre's edge under the current key.
 * Nothing is kept when the picture is animated, too large for the binding or
 * defeats it; the next request simply tries again.
 */
async function cutAndKeepCopy(
  c: Context<AppContext>,
  key: string,
  cache: Cache,
  cacheKey: Request,
  width: ImageVariantWidth,
  format: ImageVariantFormat
): Promise<void> {
  const obj = await getMediaObject(c.env, 'public', key);
  if (!obj) return;
  if (obj.size > IMAGES_MAX_INPUT_BYTES) {
    await obj.body.cancel().catch(() => undefined);
    return;
  }
  // One copy of the original in memory, as the Blob the binding reads.
  const blob = typeof (obj as Partial<R2ObjectBody>).blob === 'function' ? await obj.blob() : new Blob([await obj.arrayBuffer()]);
  if (isAnimatedWebp(new Uint8Array(await blob.slice(0, 32).arrayBuffer()))) return;
  const sourceEtag = bareEtag(obj.httpEtag);
  if (!sourceEtag) return;
  const policy = publicMediaCacheControl(key, obj.httpMetadata?.cacheControl);
  const { outcome: out } = await cutVariant(c.env, async () => blob, { width, format });
  if (!out.ok) {
    console.warn('image_variant_failed', JSON.stringify({ reason: out.reason, w: width, fmt: format.slice('image/'.length) }));
    return;
  }
  await storeVariant(c.env, { key, width, format, out, sourceEtag, cacheControl: policy });
  const headers = variantHeaders(out.mime, variantEtag(sourceEtag, width, out.mime), policy);
  headers.set('Content-Length', String(out.bytes.byteLength));
  await cache.put(cacheKey, new Response(out.bytes, { headers }));
}

/**
 * `GET /files/<key>?w=<width>` — ONE SIZED COPY OF A PUBLIC PICTURE
 * (the widths: packages/contracts/src/imageSizing.ts; the copies:
 * worker/lib/imageVariants.ts).
 *
 * The caller has already established that the key is a public still image
 * and the width is on the list. Three places, cheapest first:
 *
 *   1. this data centre's edge cache;                     X-Variant-Source: edge
 *   2. the copy stored in R2 — made once, by an earlier request, the upload's
 *      warm-up or the quarter-hour sweep — one R2 GET, then the edge;
 *      a key rewritten in place (the brand folder, a link card) is HEADed
 *      first, and a copy of a picture since replaced is never served;
 *                                                         X-Variant-Source: r2
 *   3. while the store fills after the release that started it, the copy
 *      this data centre cut before (edge key without `v`), answered at once
 *      and replaced by a kept copy cut after the response;  X-Variant-Source: legacy
 *   4. cut now from the original by the `IMAGES` binding, answered, and
 *      stored in R2 and the edge after the response.     X-Variant-Source: render
 *
 * A 304 is decided from the ETag before any pixel is touched. A width past the
 * picture's own is the picture at its own size (`clampRung`: `?w=1600` of a
 * 1254 px photo is its `?w=1280`, kept once). A rung the binding cannot encode
 * in AVIF is cut in WebP at the same size and kept in the AVIF place
 * (`cutVariant`), so it is asked once, not by every request. NOTHING HERE CAN
 * FAIL FOR THE VISITOR: without the binding, for an animated WebP, an original
 * too large for the binding, or when the binding refuses or answers with
 * anything but a verified copy no wider than asked, the original is served
 * exactly as `/files/<key>` would have — nothing is stored in R2, and this data
 * centre keeps that answer under the copy's address for an hour
 * (X-Variant-Source: original), instead of asking the binding again; a key
 * rewritten in place keeps its own short policy and nothing at that address.
 *
 * WHAT IS KEPT NEVER DEPENDS ON ONE ASKER'S `Accept`: the edge entry is shared
 * by everyone the format was negotiated to, so a WebP kept in the AVIF place is
 * every AVIF asker's copy (every browser that decodes AVIF decodes WebP), and
 * any AVIF cut falls back to WebP — an odd header (curl, a bot) can neither be
 * refused the kept copy nor leave the original in a data centre for an hour.
 */
async function serveImageVariant(
  c: Context<AppContext>,
  key: string,
  cache: Cache | null,
  width: ImageVariantWidth,
  sourceMime: ImageVariantFormat
): Promise<Response> {
  const format = negotiateVariantFormat(c.req.header('Accept'), sourceMime);
  const cacheKey = imageVariantCacheKey(c.req.raw, key, width, format);
  const ifNoneMatch = c.req.header('If-None-Match');
  const cachePut = (res: Response) => {
    if (!cache) return;
    try {
      c.executionCtx.waitUntil(cache.put(cacheKey, res.clone()));
    } catch {
      // No execution context: serve the copy, skip the cache write.
    }
  };
  /**
   * NO COPY COULD BE HAD: the original, exactly as `/files/<key>` sends it —
   * and kept in this data centre under this copy's address for an hour, so
   * the next request is an edge hit instead of another failed cut (it used to
   * ask the binding again, and fetch the original twice, on every request).
   * NOT a key rewritten in place (the owner's fixed names, a link card): it
   * leaves with its own short policy and is kept nowhere, as before — nothing
   * purges a copy's address on a rewrite, so an hour there would show the old
   * picture for an hour.
   */
  const keepOriginalAsCopy = (whole: Response): Response => {
    const kept = new Response(whole.body, whole);
    kept.headers.set('X-Variant-Source', 'original');
    if (isRewritableMediaKey(key)) return kept;
    kept.headers.set('Cache-Control', LEGACY_COPY_CACHE);
    cachePut(kept);
    return kept;
  };

  // 1. The edge.
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      if (hit.status !== 200) return hit;
      if (ifNoneMatch && ifNoneMatch === hit.headers.get('etag')) {
        void hit.body?.cancel().catch(() => undefined);
        return new Response(null, { status: 304, headers: hit.headers });
      }
      return fromSource(hit, 'edge');
    }
  }

  // 2. The copy kept in R2.
  let stale = false;
  const stored = await readStoredVariant(c.env, key, width, format);
  if (stored) {
    const sourceEtag = stored.customMetadata?.src_etag ?? '';
    // A rung the binding could not cut in AVIF is kept in WebP in the AVIF place (`cutVariant`): served as what it is.
    const storedFormat = storedVariantFormat(stored, format);
    let usable = sourceEtag !== '';
    let policy = publicMediaCacheControl(key);
    if (isRewritableMediaKey(key)) {
      // A key rewritten in place (the owner's fixed names, a refreshed link card): the copy must be of the bytes there NOW.
      const head = await headMediaObject(c.env, 'public', key);
      if (!head) {
        void stored.body.cancel().catch(() => undefined);
        throw notFound();
      }
      usable &&= bareEtag(head.httpEtag) === sourceEtag;
      policy = publicMediaCacheControl(key, head.httpMetadata?.cacheControl);
    }
    if (usable) {
      const headers = variantHeaders(storedFormat, variantEtag(sourceEtag, width, storedFormat), policy);
      headers.set('Content-Length', String(stored.size));
      if (ifNoneMatch && ifNoneMatch === headers.get('etag')) {
        void stored.body.cancel().catch(() => undefined);
        return new Response(null, { status: 304, headers });
      }
      headers.set('X-Variant-Source', 'r2');
      const res = new Response(stored.body, { headers });
      cachePut(res);
      return res;
    }
    stale = true;
    void stored.body.cancel().catch(() => undefined);
  }

  // 3. Not in the store yet. Right after the release that started keeping
  //    copies, the store is empty while this data centre may still hold the
  //    copy the route cut BEFORE (its edge entry has no `v`): that answers
  //    now, at edge speed, and the copy is cut and kept after the response —
  //    instead of every first visitor waiting 1–2 s for a resize. Short-lived
  //    in the browser, so the kept copy replaces it within the hour. Never for
  //    a key rewritten in place, whose old entry may be of an old picture.
  if (cache && !stale && !isRewritableMediaKey(key)) {
    const legacy = await cache.match(imageVariantCacheKey(c.req.raw, key, width, format, true));
    if (legacy && legacy.status === 200 && legacy.body) {
      let later = false;
      try {
        c.executionCtx.waitUntil(
          cutAndKeepCopy(c, key, cache, cacheKey, width, format).catch((error) => {
            console.warn('image_variant_store_failed', error instanceof Error ? error.name : 'unknown');
          })
        );
        later = true;
      } catch {
        // No execution context: cut it now, below.
      }
      if (later) {
        const headers = new Headers(legacy.headers);
        headers.set('Cache-Control', LEGACY_COPY_CACHE);
        if (ifNoneMatch && ifNoneMatch === headers.get('etag')) {
          void legacy.body.cancel().catch(() => undefined);
          return new Response(null, { status: 304, headers });
        }
        headers.set('X-Variant-Source', 'legacy');
        return new Response(legacy.body, { status: 200, headers });
      }
      void legacy.body.cancel().catch(() => undefined);
    }
  }

  // 4. Cut it now.
  const original = await loadPublicOriginal(c, key, cache);
  if (!original) throw notFound();
  // Without the binding there is no variant to cut: the original IS the answer.
  if (!webpConversionAvailable(c.env)) return original;

  const sourceEtag = bareEtag(original.headers.get('etag'));
  const policy = original.headers.get('Cache-Control') ?? publicMediaCacheControl(key);
  const headers = variantHeaders(format, variantEtag(sourceEtag, width, format), policy);
  if (ifNoneMatch && ifNoneMatch === headers.get('etag')) {
    void original.body?.cancel().catch(() => undefined);
    return new Response(null, { status: 304, headers });
  }
  // More than the binding takes in one call: the original, untouched — kept under this copy's address a while.
  if (Number(original.headers.get('Content-Length')) > IMAGES_MAX_INPUT_BYTES || !original.body) return keepOriginalAsCopy(original);
  // The original's first bytes: whether it is animated, and how wide it is.
  const peeked = await peekStream(original.body as ReadableStream<Uint8Array>, ORIGINAL_HEAD_BYTES);
  // An animated WebP keeps its frames: a resize would keep one.
  if (sourceMime === 'image/webp' && isAnimatedWebp(peeked.head)) {
    const whole = new Response(peeked.stream, { headers: original.headers });
    cachePut(whole);
    return whole;
  }
  const dims = sourceMime === 'image/avif' ? avifDimensions(peeked.head) : rasterDimensions(peeked.head, sourceMime);
  const sourceWidth = validRasterDimensions(dims) ? dims.width : null;
  // PAST THE PICTURE'S OWN SIZE the copy is the picture at its own size (`clampRung`): `?w=1600` of a
  // 1254 px photo is its `?w=1280`, read from R2 when it is kept, cut and kept once when it is not.
  const rung = clampRung(width, sourceWidth);
  if (rung !== width) {
    const kept = await readStoredVariant(c.env, key, rung, format);
    const keptFormat = kept ? storedVariantFormat(kept, format) : format;
    if (kept && kept.customMetadata?.src_etag === sourceEtag && !isRewritableMediaKey(key)) {
      void peeked.stream.cancel().catch(() => undefined);
      const keptHeaders = variantHeaders(keptFormat, variantEtag(sourceEtag, rung, keptFormat), policy);
      keptHeaders.set('Content-Length', String(kept.size));
      if (ifNoneMatch && ifNoneMatch === keptHeaders.get('etag')) {
        void kept.body.cancel().catch(() => undefined);
        return new Response(null, { status: 304, headers: keptHeaders });
      }
      keptHeaders.set('X-Variant-Source', 'r2');
      const res = new Response(kept.body, { headers: keptHeaders });
      cachePut(res);
      return res;
    }
    if (kept) void kept.body.cancel().catch(() => undefined);
  }

  // The first attempt reads the stream already open; a WebP retry reads the original again (its edge copy).
  let reads = 0;
  const { outcome: rendered } = await cutVariant(
    c.env,
    async () => (reads++ === 0 ? peeked.stream : ((await loadPublicOriginal(c, key, cache))?.body as ReadableStream<Uint8Array> | null) ?? null),
    { width: rung, format, sourceWidth }
  );
  if (!rendered.ok) {
    // The picture defeated the converter (or the binding is gone mid-flight):
    // serve the stored file. The first read was consumed by the attempt. No
    // key and no metadata in the log line — a reason, a width and a format.
    console.warn('image_variant_failed', JSON.stringify({ reason: rendered.reason, w: rung, fmt: format.slice('image/'.length) }));
    const again = await loadPublicOriginal(c, key, cache);
    if (!again) throw notFound();
    return keepOriginalAsCopy(again);
  }
  const out = variantHeaders(rendered.mime, variantEtag(sourceEtag, rung, rendered.mime), policy);
  out.set('Content-Length', String(rendered.bytes.byteLength));
  out.set('X-Variant-Source', 'render');
  const res = new Response(rendered.bytes, { headers: out });
  if (sourceEtag) {
    try {
      c.executionCtx.waitUntil(
        storeVariant(c.env, { key, width: rung, format, out: rendered, sourceEtag, cacheControl: policy, replace: stale && rung === width }).catch((error) => {
          console.warn('image_variant_store_failed', error instanceof Error ? error.name : 'unknown');
        })
      );
    } catch {
      // No execution context: the copy is cut again next time.
    }
  }
  cachePut(res);
  return res;

}

/**
 * File delivery with the access policy above. Mounted at /files/* (outside
 * /api) so URLs can be used directly in <img src>.
 */
export const fileRoutes = new Hono<AppContext>();

fileRoutes.get('/*', async (c) => {
  const key = c.req.path.replace(/^\/files\//, '');
  if (!isSafeMediaKey(key)) throw notFound();
  // The small copies (`variants/…`, worker/lib/variantKeys.ts) have no address
  // of their own: a copy is only ever answered as `/files/<original>?w=`, after
  // the ORIGINAL passed the public check below. Nobody may list or name them.
  if (isVariantStoreKey(key)) throw notFound();
  const user = c.get('user');

  const publicPrefix = isAnonymousPublicMediaKey(key);
  let chatModelName: string | null = null;
  if (!publicPrefix) {
    if (!user) throw forbidden('Sign in to access this file');
    if (key.startsWith('receipts/')) {
      const isOwner = key.startsWith(`receipts/${user.id}/`);
      if (!isOwner && !isPlatformAdmin(c)) throw forbidden('Not your file');
    } else if (key.startsWith('chat/')) {
      /**
       * ONE QUESTION: ARE YOU IN THIS CONVERSATION.
       *
       * The key now names the chat, so the answer is a single membership
       * lookup. It replaces two branches that could disagree — the uploader
       * was granted access by key prefix, and everyone else by searching for a
       * MESSAGE carrying the key, which meant a file that had been uploaded
       * but not yet sent belonged to nobody else, and a file whose message was
       * deleted belonged to nobody at all while still being served to the one
       * who sent it.
       */
      const chatId = key.split('/')[1] ?? '';
      const [row, unsent] = await Promise.all([
        c.env.DB.prepare(`SELECT 1 AS x FROM chat_participants WHERE chat_id = ?1 AND user_id = ?2 AND ${inThreadSql('?1', '?2')} LIMIT 1`)
          .bind(chatId, user.id)
          .first(),
        chatFileUnsent(c.env.DB, chatId, key),
      ]);
      if (!row && (!isPlatformAdmin(c) || (uploadKindForName(key)?.kind === 'model' && !(await isOrderThread(c.env.DB, chatId))))) {
        throw forbidden('Not your file');
      }
      // A FILE ITS SENDER TOOK BACK (0260) is gone for everyone in the
      // conversation, the sender included: an old link, or a copy of the page
      // somebody kept open, opens nothing. The bytes stay for a dispute, and
      // only staff who may read that thread — an order's — still open them.
      if (unsent && !(isPlatformAdmin(c) && (await isOrderThread(c.env.DB, chatId)))) throw notFound();
      // Staff reading a merchant↔customer thread they are not part of is
      // recorded, file by file as message by message (audit 04 #11).
      if (!row) await recordStaffChatFileRead(c, chatId);
      if (uploadKindForName(key)?.kind === 'model') {
        // Even a participant cannot read an unfinished or unsent draft by key.
        const attached = await c.env.DB.prepare(
          `SELECT f.original_name, f.byte_size FROM file_objects f
            WHERE f.object_key = ?1 AND f.entity_id = ?2 AND f.purpose = 'chat'
              AND f.domain = 'chat' AND f.visibility = 'private' AND f.deleted_at IS NULL
              AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = ?2
                AND m.file_key = ?1 AND m.sender_id = f.owner_id)`
        ).bind(key, chatId).first<{ original_name: string; byte_size: number }>();
        if (!attached) throw notFound();
        chatModelName = attached.original_name || key.split('/').pop()!;
        if (c.req.query('preview') === 'mesh') {
          const mesh = await getMediaObject(c.env, 'private', chatPreviewKey(key));
          if (!mesh) throw notFound();
          return new Response(mesh.body, { headers: {
            'Content-Type': 'application/octet-stream', 'Content-Length': String(mesh.size),
            'X-Model-Bytes': String(attached.byte_size),
            'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
          } });
        }
      }
    } else if (key.startsWith('support/')) {
      /**
       * ONE QUESTION: IS THIS YOUR TICKET.
       *
       * The same single-lookup shape as the chat branch above, and for the
       * same reason: the key names the ticket — `support/<ticket id>/…` — so
       * ownership is one row, not a search for a MESSAGE carrying the key. A
       * file that has been uploaded but not yet sent still belongs to the
       * person whose ticket it is, and a file whose message was deleted
       * belongs to nobody else.
       *
       * STAFF READ EVERY TICKET, which is not a widening: the admin console
       * renders exactly these threads, and an agent who cannot open the
       * photograph the customer attached is being shown an empty box in the
       * middle of the conversation they are supposed to answer.
       *
       * The `else` below is the whole safety argument for every OTHER private
       * prefix and it is untouched: an unrecognised private key is still a
       * 404, so adding this branch opens `support/` and nothing else.
       */
      const ticketId = key.split('/')[1] ?? '';
      if (!isPlatformAdmin(c)) {
        const own = await c.env.DB.prepare('SELECT 1 AS x FROM support_tickets WHERE id = ? AND user_id = ? LIMIT 1')
          .bind(ticketId, user.id)
          .first();
        if (!own) throw forbidden('Not your file');
      }
    } else if (key.startsWith('assist/')) {
      /**
       * YOURS — OR HANDED TO THE TEAM (support assistant v2, 0209).
       *
       * The key names the UPLOADER (`assist/<uid>/…`): a photo of a clogged
       * nozzle attached in the assistant chat belongs to the customer who
       * took it, before any ticket exists. Staff do NOT read every one: an
       * attachment reaches the desk only when the customer sent a ticket
       * with it, so an admin may read a key only once a
       * `support_ticket_attachments` row names it. A database before 0209
       * has no such rows and answers 403, like anyone else's file.
       */
      const owner = key.split('/')[1] ?? '';
      if (owner !== user.id) {
        let handed = false;
        if (isPlatformAdmin(c)) {
          try {
            handed = !!(await c.env.DB.prepare('SELECT 1 AS x FROM support_ticket_attachments WHERE file_key = ? LIMIT 1').bind(key).first());
          } catch {
            handed = false;
          }
        }
        if (!handed) throw forbidden('Not your file');
      }
    } else if (key.startsWith('complaints/')) {
      /**
       * IS THIS YOUR COMPLAINT — AND IS THIS FILE PART OF WHAT YOU WERE SENT.
       *
       * The ticket question, plus one clause the ticket does not need: a
       * complaint thread carries INTERNAL notes the reporter never sees
       * (migration 0031, `internal`), and staff can attach a file to one. The
       * key never reaches the reporter's screen for such a row, but "they
       * would have to guess it" is not a rule, so a file an internal note
       * names is refused to everyone but staff.
       *
       * "Staff" is the disputes desk (P1-02, DECISIONS row 261): the owner,
       * a full admin, or an assistant holding the owner's DISPUTES grant. Any
       * other admin is asked the reporter's question like anyone else.
       */
      const complaintId = key.split('/')[1] ?? '';
      if (!(isPlatformAdmin(c) && (await canHandleDisputes(c.env, user)))) {
        const own = await c.env.DB.prepare(
          `SELECT 1 AS x FROM community_complaints ct
            WHERE ct.id = ? AND ct.reporter_id = ?
              AND NOT EXISTS (SELECT 1 FROM community_complaint_messages cm
                               WHERE cm.complaint_id = ct.id AND cm.file_key = ? AND cm.internal = 1)
            LIMIT 1`
        )
          .bind(complaintId, user.id, key)
          .first();
        if (!own) throw forbidden('Not your file');
      }
    } else if (key.startsWith('trade-in/')) {
      /**
       * IS THIS YOUR TRADE-IN — the ticket question, one table over.
       *
       * The key names the request (`trade-in/<request id>/photos/…`), the
       * photographs are written only by worker/routes/tradeIn.ts after the
       * same ownership check, and the admin who inspects the device reads
       * every one of them. Nobody else can name a request they do not own.
       */
      const requestId = key.split('/')[1] ?? '';
      if (!isPlatformAdmin(c)) {
        // S-P2: the desk's intake photographs (`trade-in/<id>/intake/…`) are the staff's record, not the customer's.
        if (key.split('/')[2] === 'intake') throw forbidden('Not your file');
        const own = await c.env.DB.prepare('SELECT 1 AS x FROM trade_in_requests WHERE id = ? AND user_id = ? LIMIT 1')
          .bind(requestId, user.id)
          .first();
        if (!own) throw forbidden('Not your file');
      }
    } else {
      throw notFound();
    }
  }

  /**
   * THE EDGE ANSWERS FOR A PUBLIC FILE BEFORE THE ORIGIN IS ASKED.
   *
   * Every cold hit on a storefront image was a Worker invocation plus an R2
   * GET — a twenty-tile home rail is twenty origin reads for every new visitor,
   * every new device, every cleared cache. `wrangler.jsonc` pins
   * `run_worker_first: ["/api/*", "/files/*"]`, so the Worker is guaranteed to
   * execute; the only thing that can make that cheap is participating in the
   * edge cache ourselves.
   *
   * PUBLIC KEYS ONLY, and that restriction is the whole safety argument.
   * `caches.default` is shared across every visitor to the colo, so anything
   * stored in it is readable by anyone who can guess the URL. An anonymous
   * public key is already served to anyone who asks — caching it changes
   * nothing about who can read it. A private key is authorised per request
   * above (receipt ownership, chat participation) and is never written here.
   */
  // `caches.default` is a Workers extension, and it is genuinely ABSENT in
  // some runtimes this handler is exercised in — the route tests run it under
  // Node, where `caches` is not defined at all. Referencing it unguarded threw
  // a ReferenceError before R2 was ever reached, so the cache is treated as an
  // optional capability: when it is missing the handler behaves exactly as it
  // did before, just without the edge hit.
  //
  // (The type assertion is separate: the worker tsconfig knows `default`, the
  // test tsconfig compiles these files against the DOM's `CacheStorage`, which
  // does not.)
  const cache =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default ?? null : null;

  /**
   * `?w=<one of IMAGE_VARIANT_WIDTHS>` — A SIZED COPY, for public still images
   * only (`serveImageVariant` above). A width off the list, a private key or
   * anything that is not a still picture is refused outright rather than
   * quietly answered with the original: the pages (`variantSrcSet`) only ever
   * ask for what this list allows, so a stray value is a mistake to surface,
   * and an open parameter would let one visitor mint a thousand cache entries,
   * stored copies and transformations per picture. There is no quality
   * parameter; any other query is ignored.
   */
  const variantWidth = parseVariantWidth(c.req.query('w'));
  if (variantWidth === 'invalid') throw badRequest(`Unknown image width — use ${IMAGE_VARIANT_WIDTHS.map((width) => `w=${width}`).join(', ')}`, 'IMAGE_VARIANT_WIDTH');
  if (variantWidth !== null) {
    if (!publicPrefix) throw badRequest('Sized variants exist for public pictures only', 'IMAGE_VARIANT_PRIVATE');
    const sourceMime = variantSourceMime(key);
    if (!sourceMime) throw badRequest('Sized variants exist for still images only', 'IMAGE_VARIANT_NOT_IMAGE');
    return serveImageVariant(c, key, cache, variantWidth, sourceMime);
  }

  /**
   * A RANGE REQUEST IS ANSWERED FROM THE CACHED WHOLE FILE (plan §B.1 #9).
   *
   * Ranges are what `<video>` sends — Safari opens with `bytes=0-1`, every
   * seek is another — and until this change each one bypassed the edge cache
   * in both directions and cost a Worker invocation, an R2 HEAD and an R2 GET
   * from R2's own region. A merchant's product video was therefore NEVER
   * served from the Iraqi colo, however many visitors played it.
   *
   * Now the whole object is what the cache holds, and a range is cut from
   * it: Cloudflare's cache answers a ranged `match` with a 206 itself; a
   * runtime that hands back the whole 200 gets it sliced here
   * (`answerRangeFromFull`). Only a whole 200 is ever WRITTEN — under the
   * plain key, without the player's Range — so a partial body can never be
   * stored as if it were the file.
   */
  const rangeHeader = c.req.header('Range') ?? '';
  const ifRange = c.req.header('If-Range');
  if (publicPrefix && cache) {
    const hit = await cache.match(edgeCacheKey(c.req.raw, key));
    if (hit) return rangeHeader && hit.status === 200 ? answerRangeFromFull(hit, rangeHeader, ifRange) : hit;
  }

  const visibility = publicPrefix ? 'public' : 'private';
  /**
   * «لا يمكن إرسال وسائط مثل صور أو فيديو» — AND A VIDEO THAT WAS SENT HAS TO
   * PLAY.
   *
   * This route answered every request with the whole object and a 200, and
   * said nothing about ranges. Safari on an iPhone or an iPad — the owner's
   * own device — does not play a `<video>` from such a server: it opens with
   * `Range: bytes=0-1`, and a 200 carrying the full clip is its signal that the
   * server cannot stream. A support clip of a print failing arrived, was
   * stored, and showed as a dead player on exactly the screens it was sent to.
   *
   * THE ANSWER IS 206 WITH THE BYTES ASKED FOR, 416 FOR A RANGE PAST THE END,
   * and every response now says `Accept-Ranges: bytes`. For a PRIVATE clip the
   * size comes from a HEAD first so an unsatisfiable range is refused without
   * reading a byte, and all of it runs AFTER the authorisation above — a range
   * is a way of reading a file, not a way around the question of whether you
   * may. A PUBLIC object is read whole, once (no HEAD: the GET carries the
   * size), sliced for this player and stored for the next one.
   *
   * `If-Range` is honoured: a player resuming against a file that has since
   * changed gets the whole new file, not a splice of two.
   */
  let range: { offset: number; length: number } | null = null;
  let totalSize = 0;
  if (rangeHeader && !publicPrefix) {
    const head = await headMediaObject(c.env, visibility, key);
    if (!head) throw notFound();
    if (!ifRange || ifRange === head.httpEtag) {
      const parsed = parseByteRange(rangeHeader, head.size);
      if (parsed === 'unsatisfiable') {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${head.size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' },
        });
      }
      if (parsed) {
        range = parsed;
        totalSize = head.size;
      }
    }
  }

  const obj = await getMediaObject(c.env, visibility, key, range ? { range } : undefined);
  if (!obj) throw notFound();
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  if (publicPrefix) {
    /**
     * `immutable` IS A PROMISE, AND IT WAS BEING MADE FOR KEYS THAT BREAK IT.
     *
     * Media keys outside the brand folder are content-addressed or carry a
     * per-upload token, so a URL's bytes never change. The brand folder is
     * different: its purpose is fixed names (`UiUx/Logo/Logo.webp`) the owner
     * replaces in place so every existing reference keeps working — and so is
     * a link card's picture, which its daily refresh writes over the same key.
     *
     * `immutable` does not merely cache: it tells the browser and the edge not
     * to ASK again. So a replaced logo stayed replaced-in-R2 and old-on-screen.
     * Measured on the live site before that was fixed: `cf-cache-status: HIT`,
     * `age: 45821`, a cached body of 70,084 bytes against the 51,518 actually
     * stored. For a year, with nothing wrong but a promise.
     *
     * So a fixed name revalidates — five minutes of edge cache, then one
     * conditional request, which the 304 below makes cost a header. But the
     * folder ALSO holds names this application mints (home photos, brand
     * marks, section pictures: `<slot>-<token>.webp`), whose bytes never
     * change and whose R2 objects say `immutable`; those are `immutable`
     * again (`publicMediaCacheControl`, worker/lib/mediaStorage.ts — both the
     * minted shape and the stored metadata, not either).
     */
    headers.set('Cache-Control', publicMediaCacheControl(key, obj.httpMetadata?.cacheControl));
    // The size travels with the whole file, so a ranged read of the cached
    // entry — here or at the edge — knows where the end is.
    headers.set('Content-Length', String(obj.size));
  } else if (chatModelName) {
    headers.set('Cache-Control', 'private, no-store');
    headers.set('Content-Length', String(obj.size));
    headers.set('Content-Disposition', attachmentDisposition(chatModelName));
  } else {
    headers.set('Cache-Control', 'private, max-age=300');
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");

  headers.set('Accept-Ranges', 'bytes');

  // A revalidation should cost a header, not a body — and the body is not
  // read: the GET's stream is released before a byte of it moves. The etag
  // is R2's own.
  if (c.req.header('If-None-Match') === obj.httpEtag) {
    void obj.body.cancel().catch(() => undefined);
    return new Response(null, { status: 304, headers });
  }

  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${totalSize}`);
    headers.set('Content-Length', String(range.length));
    return new Response(obj.body, { status: 206, headers });
  }

  const res = new Response(obj.body, { headers });
  if (publicPrefix && cache) {
    // `clone()` before the body is streamed to the client, and `waitUntil` so
    // the write never delays the response. `executionCtx` throws when there is
    // none (again, the Node test harness), and a cache write is never worth
    // failing a response that is otherwise complete. The key carries no
    // Range: what is stored is the whole file.
    try {
      c.executionCtx.waitUntil(cache.put(edgeCachePutKey(c.req.raw, key), res.clone()));
    } catch {
      // No execution context: serve the response, skip the cache write.
    }
  }
  return publicPrefix && rangeHeader ? answerRangeFromFull(res, rangeHeader, ifRange) : res;
});
