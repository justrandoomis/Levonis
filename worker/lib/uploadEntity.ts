/**
 * WHO MAY FILE A UPLOAD UNDER WHICH THING — shared by the whole-body route
 * (`POST /api/uploads`) and the resumable sessions (`/api/uploads/sessions`),
 * so the two doors cannot drift into two answers about the same thread,
 * ticket, request or store (docs/COMMUNITY_ECOSYSTEM.md §9.4).
 *
 * Every check runs BEFORE a byte is stored, so a key can never name an entity
 * the uploader was not entitled to write to. The uploader's claims — the
 * purpose, the entity id, the file name — decide only WHICH check runs; the
 * check itself reads the database.
 */
import { deleteMediaObject, type MediaDomain, type MediaVisibility } from './mediaStorage';
import { HttpError, badRequest, forbidden, notFound, str } from './http';
import { storeForUser } from './merchantAuth';
import { assertMayWriteInThread } from '../routes/chats';
import { getSetting, type UploadLimits, type UploadQuotas } from './settings';
import type { UploadKind } from './attachments';
import type { Env } from './types';
import { onPublicBoard } from './communityRequests';
import { liveVerdictForUser } from './printMatchingStore';
import { assertRequestFilesOpen } from './requestFileRoom';
import { canHandleDisputes } from './staffCapabilities';
import { mp4IndexComesFirst } from './videoSniff';

export const MiB = 1024 * 1024;

/** The assistant chat's attachment ceiling: this many live files per uploader per window (0209). */
export const ASSIST_ATTACH_LIMIT = 30;
export const ASSIST_ATTACH_WINDOW_DAYS = 7;

const assistLimitRefusal = () =>
  // A file sent with a ticket still counts for its seven days: sending the ticket frees nothing, so the refusal says when.
  badRequest('You have attached the most files allowed this week; try again in a few days', 'ASSIST_ATTACH_LIMIT', { limit: ASSIST_ATTACH_LIMIT });

/**
 * THE ASSISTANT CEILING, COUNTED AGAIN ONCE THE FILE IS WRITTEN.
 *
 * `assertUploadEntity` counts before a byte is stored, so uploads sent in
 * parallel all saw the same count and all passed: eight at once over 29 live
 * files left 37. Once this upload's ledger row exists, its PLACE among the
 * uploader's live assistant files of the window is read (in the order the
 * rows were written). Past the ceiling, the object and its ledger row are
 * removed again and the upload is refused by the same name, so exactly
 * `ASSIST_ATTACH_LIMIT` survive however many raced.
 */
export async function assertAssistUploadWithinLimit(
  env: Pick<Env, 'DB' | 'BUCKET' | 'R2_PUBLIC' | 'R2_PRIVATE'>,
  userId: string,
  key: string
): Promise<void> {
  const place = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM file_objects
      WHERE owner_id = ?1 AND domain = 'assist' AND deleted_at IS NULL AND created_at >= datetime('now', ?2)
        AND rowid <= (SELECT rowid FROM file_objects WHERE object_key = ?3)`
  )
    .bind(userId, `-${ASSIST_ATTACH_WINDOW_DAYS} days`, key)
    .first<{ n: number }>();
  if (Number(place?.n ?? 0) <= ASSIST_ATTACH_LIMIT) return;
  await deleteMediaObject(env, 'private', key).catch(() => undefined);
  await env.DB.prepare(`UPDATE file_objects SET deleted_at = datetime('now') WHERE object_key = ? AND deleted_at IS NULL`)
    .bind(key)
    .run()
    .catch(() => undefined);
  throw assistLimitRefusal();
}
export const GiB = 1024 * MiB;

/**
 * Every purpose either door accepts. A purpose is listed here only once a
 * route CONSUMES its keys: `order_update` returned with the order timeline
 * (worker/routes/communityOrderTimeline.ts, §9.5) — a photo of the work in
 * progress, filed under the order and read back by its two parties.
 */
export const UPLOAD_PURPOSES = [
  'receipt', 'avatar', 'chat', 'product', 'community', 'support', 'complaint', 'post',
  'request', 'product_file',
  'order_update',
  'offer',
  // A photo, clip or voice note in the support assistant chat (0209): filed
  // under the uploader, handed to a ticket by the ticket door.
  'assist',
  // A video ad of the points mission and its poster (0227): an admin's, public.
  'reward_ad',
] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

/** What the whole-body route takes: small pictures, clips, voice notes and PDFs. */
export const SIMPLE_UPLOAD_PURPOSES = ['receipt', 'avatar', 'chat', 'product', 'community', 'support', 'complaint', 'post', 'assist', 'reward_ad'] as const;
export type SimpleUploadPurpose = (typeof SIMPLE_UPLOAD_PURPOSES)[number];

/** What a resumable session may be opened for. */
export const SESSION_PURPOSES = [
  'post', 'community', 'chat', 'request', 'product_file',
  'order_update',
  'offer',
  'reward_ad',
] as const;
export type SessionPurpose = (typeof SESSION_PURPOSES)[number];

/**
 * The purposes whose consumers send the KEY back (a post's media list, a
 * store's product media, a product file row). A chat or a request answers
 * with its own row instead, so the completed session hands those no key.
 */
export const KEY_PURPOSES: ReadonlySet<string> = new Set([
  'post', 'community', 'product_file',
  // An order update's photo: the merchant posts the key back to the timeline.
  'order_update',
  // An offer's files (0159, §9.5): the composer sends the keys back as `files: [{key}]`.
  'offer',
  // An ad's video and poster (0227): the admin's form sends the `/files/<key>` back.
  'reward_ad',
]);

const SESSION_KINDS: Record<SessionPurpose, readonly UploadKind[]> = {
  post: ['image', 'video', 'model', 'document'],
  community: ['image', 'video'],
  chat: ['image', 'video', 'document', 'model'],
  request: ['image', 'model', 'document'],
  product_file: ['image', 'model', 'document'],
  // A picture of the work in progress — what «photo» on the timeline means.
  order_update: ['image'],
  // What an offer may show the customer: a photo of a sample, a PDF quote, a model.
  offer: ['image', 'model', 'document'],
  // An ad is a video; a poster is its picture.
  reward_ad: ['image', 'video'],
};

/** May a session for this purpose carry this kind of file? */
export function purposeAdmits(purpose: SessionPurpose, kind: UploadKind): boolean {
  return SESSION_KINDS[purpose].includes(kind);
}

/**
 * THE ACTOR AN UPLOAD IS JUDGED AS (security round 2026-12-02): an admin's staff powers here (product
 * media, ads, any ticket's folder, the disputes desk) apply only where platform administration is
 * served — `isPlatformAdmin`, the apex rule `requireAdmin` carries. On a merchant storefront the session
 * cookie is the visitor's too, so there an admin uploads as the customer they also are.
 */
export function uploadActorFor<T extends UploadActor>(user: T, platformAdmin: boolean): T {
  return user.role === 'admin' && !platformAdmin ? { ...user, role: 'customer' } : user;
}

export interface UploadActor {
  id: string;
  role: string;
  /** Read only by the complaint door's disputes-desk check (the owner is known by email). */
  email?: string;
  admin_scope?: string | null;
}

/**
 * The order states in which the workshop still writes on the order's
 * timeline (worker/routes/communityOrderTimeline.ts) — and so the states in
 * which the `order_update` upload door opens.
 */
export const ORDER_UPDATE_LIVE_STATES: ReadonlySet<string> = new Set(['funded', 'in_progress', 'merchant_marked_delivered']);

// A request's attachment checks live in a leaf module both doors share
// (worker/lib/requestFileRoom.ts, DECISIONS row 258); re-exported here for
// the callers that always read them from this file.
export { MAX_FILES_PER_REQUEST, assertRequestFileRoom } from './requestFileRoom';

/**
 * Verify the entity a purpose files under, and return its id ('' for the
 * purposes that file under the uploader). Throws the same refusals the
 * whole-body route always threw: 403 for a thread, ticket, complaint or store
 * that is not the uploader's; 404 for a request, product, offer or order that
 * is not theirs (so a stranger cannot tell it exists).
 */
export async function assertUploadEntity(
  db: D1Database,
  user: UploadActor,
  purpose: UploadPurpose,
  entityRaw: unknown,
  /** The scope env for the complaint door's disputes-desk check; without it an admin is asked the reporter's question. */
  scopeEnv?: Pick<Env, 'DB' | 'INITIAL_ADMIN_EMAIL'>
): Promise<string> {
  const entity = (required: boolean) => str(entityRaw, 'entity_id', { max: 64, min: required ? 1 : 0, required });

  switch (purpose) {
    case 'receipt':
    case 'avatar':
    case 'post':
      return '';

    case 'product':
      if (user.role !== 'admin') throw forbidden('Only administrators can upload product media');
      return '';

    /**
     * AN AD IS THE SHOP'S OWN VOICE TO EVERY CUSTOMER (0227): public and shown
     * to all, so only an admin stores one. Publishing it is the owner's
     * (`coupon_issue`, worker/routes/adminRewards.ts): a file here names no ad
     * until that door takes it.
     */
    case 'reward_ad':
      if (user.role !== 'admin') throw forbidden('Only administrators can upload an ad');
      return '';

    /**
     * PUBLIC MERCHANT MEDIA NEEDS A STORE (review W2-5 p3): purpose=community
     * files are public and served from the merchant prefix, and any signed-in
     * account could otherwise store 40 MB videos there.
     */
    case 'community':
      if (!(await storeForUser(db, user.id))) {
        throw new HttpError(403, 'Open your store first — store pictures and videos belong to a store', 'STORE_REQUIRED');
      }
      return '';

    /**
     * A CHAT FILE BELONGS TO THE CONVERSATION, NOT TO WHOEVER SENT IT — and
     * storing a file under a thread is writing in it: the same rule as the
     * message door (a participant; on a store thread only its customer or its
     * seller; 403 CHAT_READ_ONLY for read-only staff).
     */
    case 'chat': {
      const chatId = entity(true);
      await assertMayWriteInThread(db, chatId, user.id);
      return chatId;
    }

    /** A support attachment belongs to the ticket: its owner, or any admin. */
    case 'support': {
      const ticket = entity(true);
      const own = await db
        .prepare(
          user.role === 'admin'
            ? 'SELECT 1 AS x FROM support_tickets WHERE id = ? LIMIT 1'
            : 'SELECT 1 AS x FROM support_tickets WHERE id = ? AND user_id = ? LIMIT 1'
        )
        .bind(...(user.role === 'admin' ? [ticket] : [ticket, user.id]))
        .first();
      if (!own) throw forbidden('Not your ticket');
      return ticket;
    }

    /**
     * AN ASSISTANT ATTACHMENT BELONGS TO THE UPLOADER until a ticket takes it
     * (support assistant v2, 0209). There is no ticket yet when the customer
     * photographs the clogged nozzle, so the file is filed under them —
     * `assist/<uid>/…` — and `entity_id` is ignored. The ticket door checks
     * the prefix again before it links a key, so a key cannot be handed to a
     * ticket by anyone but its uploader.
     *
     * A ceiling on COUNT, not only bytes: one account may hold 30 live
     * assistant attachments from the last seven days (ASSIST_ATTACH_LIMIT).
     * The retention sweep removes the ones no ticket took after seven days,
     * so the ceiling frees itself.
     */
    case 'assist': {
      const recent = await db
        .prepare(
          `SELECT COUNT(*) AS n FROM file_objects
            WHERE owner_id = ? AND domain = 'assist' AND deleted_at IS NULL AND created_at >= datetime('now', ?)`
        )
        .bind(user.id, `-${ASSIST_ATTACH_WINDOW_DAYS} days`)
        .first<{ n: number }>();
      if (Number(recent?.n ?? 0) >= ASSIST_ATTACH_LIMIT) throw assistLimitRefusal();
      // Counted again after the write (`assertAssistUploadWithinLimit`): parallel uploads all see this count.
      return user.id;
    }

    /**
     * A complaint's evidence belongs to the complaint: its reporter, or the
     * disputes desk (P1-02, DECISIONS row 261) — the owner, a full admin, or
     * an assistant holding DISPUTES, the same rule as the /files read branch.
     * Any other admin is asked the reporter's question, so a real complaint id
     * and an invented one answer alike and nothing lands in its folder.
     */
    case 'complaint': {
      const complaint = entity(true);
      const desk =
        user.role === 'admin' &&
        !!scopeEnv &&
        (await canHandleDisputes(scopeEnv, { id: user.id, role: 'admin', email: user.email ?? '', admin_scope: user.admin_scope }));
      const allowed = await db
        .prepare(
          desk
            ? 'SELECT 1 AS x FROM community_complaints WHERE id = ? LIMIT 1'
            : 'SELECT 1 AS x FROM community_complaints WHERE id = ? AND reporter_id = ? LIMIT 1'
        )
        .bind(...(desk ? [complaint] : [complaint, user.id]))
        .first();
      if (!allowed) throw forbidden('Not your complaint');
      return complaint;
    }

    /**
     * A request's files are its owner's, and only while the request is still
     * taking offers: attachments are what merchants priced against, so the
     * window closes with the request (worker/routes/marketplace.ts).
     */
    case 'request': {
      const requestId = entity(true);
      await assertRequestFilesOpen(db, requestId, user.id);
      return requestId;
    }

    /**
     * AN ORDER UPDATE'S PHOTO BELONGS TO THE ORDER (0160, §9.5): the entity is
     * a community order id, and the door opens exactly where its only
     * consumer does (review 2026-09-30): POST /orders/:id/updates kind
     * `photo` is written by the WORKSHOP'S OWNER while the order is live
     * (`ORDER_UPDATE_LIVE_STATES`). The customer's `modification_request`
     * takes no file, and a closed order takes no update, so an upload there
     * could only ever be an orphan nothing references. A stranger, and the
     * customer, get the 404 every order door gives; a closed order is
     * ORDER_UPDATE_TOO_LATE, the POST's own answer.
     */
    case 'order_update': {
      const orderId = entity(true);
      const order = await db
        .prepare(
          `SELECT o.state FROM community_orders o JOIN community_merchants m ON m.id = o.merchant_id
            WHERE o.id = ?1 AND m.user_id = ?2 LIMIT 1`
        )
        .bind(orderId, user.id)
        .first<{ state: string }>();
      if (!order) throw notFound('Order not found');
      if (!ORDER_UPDATE_LIVE_STATES.has(order.state)) {
        throw new HttpError(409, `An order that is ${order.state} takes no more updates`, 'ORDER_UPDATE_TOO_LATE', { state: order.state });
      }
      return orderId;
    }

    /**
     * AN OFFER'S FILE IS FILED UNDER THE REQUEST IT QUOTES (0159, §9.5): the
     * entity is a request id, and the uploader must be a workshop that may
     * quote it — the author of an offer or a saved draft on it, or a merchant
     * whose LIVE verdict for the job is eligible (the same authority the offer
     * route asks, `liveVerdictForUser`). Anyone else — no store, the request's
     * own customer, a workshop the job does not fit — is answered 404, so the
     * door confirms nothing about the request.
     */
    case 'offer': {
      const requestId = entity(true);
      const store = await storeForUser(db, user.id);
      if (!store) throw notFound('Request not found');
      const r = await db
        .prepare('SELECT id, customer_id, state, visibility, expires_at FROM community_requests WHERE id = ?')
        .bind(requestId)
        .first<{ id: string; customer_id: string; state: string; visibility: string; expires_at: string | null }>();
      if (!r || r.state === 'draft' || r.customer_id === user.id) throw notFound('Request not found');
      if (await offerAuthorOnRequest(db, requestId, store.merchant.id)) return requestId;
      if (!onPublicBoard(r)) throw notFound('Request not found');
      // The matcher reads only the database, so the binding alone is its Env.
      const live = await liveVerdictForUser({ DB: db } as unknown as Env, requestId, user.id);
      if (!live?.verdict.eligible) throw notFound('Request not found');
      return requestId;
    }

    /** A product file sits under the store owner's prefix; a named product must be the store's own. */
    case 'product_file': {
      const store = await storeForUser(db, user.id);
      if (!store) throw new HttpError(403, 'Open your store first — product files belong to a store', 'STORE_REQUIRED');
      const productId = entity(false);
      if (productId) {
        const own = await db
          .prepare('SELECT 1 AS x FROM community_products WHERE id = ? AND merchant_id = ? LIMIT 1')
          .bind(productId, store.merchant.id)
          .first();
        if (!own) throw notFound('Product not found');
      }
      return productId;
    }
  }
}

/**
 * Has this workshop an offer (live or superseded) or a saved draft on this
 * request? The author of either may keep adding files to it whatever the
 * verdict says today. The drafts table arrives with 0159; behind it there are
 * no drafts.
 */
async function offerAuthorOnRequest(db: D1Database, requestId: string, merchantId: string): Promise<boolean> {
  const offer = await db
    .prepare(
      `SELECT 1 AS x FROM community_offers
        WHERE request_id = ?1 AND merchant_id = ?2 AND state IN ('pending','superseded','accepted') LIMIT 1`
    )
    .bind(requestId, merchantId)
    .first();
  if (offer) return true;
  const draft = await db
    .prepare('SELECT 1 AS x FROM community_offer_drafts WHERE request_id = ?1 AND merchant_id = ?2 LIMIT 1')
    .bind(requestId, merchantId)
    .first()
    .catch(() => null);
  return !!draft;
}

/**
 * The folder a chat attachment is filed in — `chat/<chatId>/<folder>/…` — and
 * therefore what the message route (worker/routes/chats.ts
 * `chatAttachmentKind`) reads it back as. The folder, not a client claim, is
 * the record of what the bytes were sniffed as.
 */
export function chatKeyKind(mime: string): string {
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf') return 'files';
  return 'attachments';
}

export interface UploadPlacement {
  visibility: MediaVisibility;
  domain: MediaDomain;
  entityId: string;
  kind: string;
}

/**
 * WHERE A SESSION'S OBJECT LIVES. Public only where the whole-body route is
 * already public (a post's pictures and clips, a store's media); everything a
 * consumer serves through its own gated route — a model on a post, a request
 * file, a product file — is private and
 * `/files/<key>` answers 404 for it, exactly as for every other private prefix
 * the file gate does not know.
 */
export function placementFor(
  purpose: SessionPurpose,
  kind: UploadKind,
  ctx: { userId: string; entityId: string; mime: string }
): UploadPlacement {
  switch (purpose) {
    case 'post':
      return kind === 'image' || kind === 'video'
        ? { visibility: 'public', domain: 'users', entityId: ctx.userId, kind: 'posts' }
        : { visibility: 'private', domain: 'users', entityId: ctx.userId, kind: 'post-files' };
    case 'community':
      return { visibility: 'public', domain: 'merchants', entityId: ctx.userId, kind: 'public' };
    case 'chat':
      return { visibility: 'private', domain: 'chat', entityId: ctx.entityId, kind: kind === 'model' ? 'files' : chatKeyKind(ctx.mime) };
    case 'request':
      return { visibility: 'private', domain: 'requests', entityId: ctx.userId, kind: 'files' };
    case 'product_file':
      return { visibility: 'private', domain: 'merchants', entityId: ctx.userId, kind: 'product-files' };
    case 'order_update':
      return { visibility: 'private', domain: ORDER_UPDATE_DOMAIN, entityId: ctx.entityId, kind: 'updates' };
    // `merchants/<uid>/offers/<id>.<ext>`, private: the request the file quotes
    // is recorded on the ledger row (`file_objects.entity_id`) rather than in
    // the key — `buildMediaKey` admits one segment per part, and the prefix is
    // the merchant's own, which is what `ownedFileObject` checks.
    case 'offer':
      return { visibility: 'private', domain: 'merchants', entityId: ctx.userId, kind: 'offers' };
    // `rewards/ads/video/<id>.mp4` and `rewards/ads/poster/<id>.<ext>`, public: a phone plays it from /files.
    case 'reward_ad':
      return { visibility: 'public', domain: 'rewards', entityId: 'ads', kind: kind === 'video' ? 'video' : 'poster' };
  }
}

/**
 * The prefix an order update's photo lives under: `community-orders/<orderId>/
 * updates/<id>.<ext>` (§9.5). PRIVATE — `/files/*` knows no such prefix and
 * answers 404; the order's own file route serves it to its two parties.
 */
export const ORDER_UPDATE_DOMAIN: MediaDomain = 'community-orders';
export const orderUpdateKeyPrefix = (orderId: string) => `community-orders/${orderId}/updates/`;

/** The visibility a session key was opened under, read back from its shape (the sweep has only the key). */
export function visibilityForKey(key: string): MediaVisibility {
  return /^users\/[^/]+\/posts\//.test(key) || /^merchants\/[^/]+\/public\//.test(key) || key.startsWith('rewards/ads/') ? 'public' : 'private';
}

/**
 * WHAT AN AD MUST BE BEFORE IT IS STORED (owner's ad, DECISIONS row 300): an MP4
 * whose index comes before its frames. A customer watches this on Iraqi mobile
 * data, with a countdown running; an index at the end means a spinner until the
 * whole file has arrived, so what is only a hint for a merchant's clip
 * (`VIDEO_NOT_FASTSTART`) is a refusal here. Both upload doors ask this, on the
 * first bytes, so the session door need not read the whole object.
 */
export function assertRewardAdVideo(mime: string, head: Uint8Array): void {
  if (mime !== 'video/mp4') throw badRequest('An ad must be an MP4 video', 'REWARD_AD_MP4_REQUIRED');
  if (!mp4IndexComesFirst(head)) {
    throw badRequest('This MP4 starts playing only after it has fully downloaded — export it with «Fast start» (web optimized)', 'REWARD_AD_NOT_FASTSTART');
  }
}

/** The ceiling, in bytes, for a kind of file under the current limits. */
export function kindLimitBytes(limits: UploadLimits, kind: UploadKind): number {
  const mb =
    kind === 'image' ? limits.image_mb :
    kind === 'video' ? limits.video_mb :
    kind === 'model' ? limits.model_mb :
    kind === 'archive' ? limits.archive_mb :
    limits.document_mb;
  return Math.max(1, Math.floor(mb)) * MiB;
}

/** The multipart part size in bytes — never under R2's 5 MiB minimum for a non-final part. */
/**
 * The largest part a session will ever accept: the admin ceiling of `chunk_mb`
 * (worker/routes/adminCommunity.ts bounds it to 5..40) in bytes — 40 MiB because
 * that is the largest body the platform accepts anywhere (the gateway's
 * `no class is wider` rule, services/gateway/test/uploadClasses.test.ts). The
 * gateway's body class for `PUT /api/uploads/sessions/:id/parts/:n` is read
 * from this constant (services/gateway/src/uploadClasses.ts), so the two
 * cannot drift.
 */
export const SESSION_PART_MAX_BYTES = 40 * 1024 * 1024;

export function chunkBytesFor(limits: UploadLimits): number {
  return Math.min(SESSION_PART_MAX_BYTES, Math.max(5, Math.floor(limits.chunk_mb)) * MiB);
}

/** The quota for a purpose in bytes, or null when the purpose has none. */
export function quotaBytesFor(quotas: UploadQuotas, purpose: string): number | null {
  const gb =
    purpose === 'post' ? quotas.post_gb :
    purpose === 'product_file' ? quotas.product_file_gb :
    purpose === 'request' || purpose === 'chat' ? quotas.request_gb :
    // An offer's files share the request files' ceiling: both are job attachments, bounded per owner.
    purpose === 'offer' ? quotas.request_gb :
    // An order update's photos too (review 2026-09-30): a job's pictures, bounded per owner like the rest.
    purpose === 'order_update' ? quotas.request_gb :
    null;
  return gb === null ? null : Math.max(0, gb) * GiB;
}

export interface QuotaCountOptions {
  /** A session re-asserting its own quota on complete: its declared bytes are the `bytes` argument, not a second count. */
  excludeSessionId?: string;
  now?: string;
}

/**
 * The owner's bytes under a purpose: the LIVE objects (deleted ones free
 * their share) PLUS the open, unexpired sessions' declared sizes. A session
 * is a promise of bytes the bucket will hold: counting completed objects only
 * let N sessions opened one after another all pass the same cap and all land
 * (files-security review, 2026-09-30). Two SELECTs in one D1 batch — one
 * round trip.
 */
export async function usedQuotaBytes(db: D1Database, ownerId: string, purpose: string, opts: QuotaCountOptions = {}): Promise<number> {
  try {
    const [objects, sessions] = await db.batch<{ bytes: number }>([
      db
        .prepare(
          `SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM file_objects
            WHERE owner_id = ? AND purpose = ? AND deleted_at IS NULL`
        )
        .bind(ownerId, purpose),
      db
        .prepare(
          `SELECT COALESCE(SUM(declared_bytes), 0) AS bytes FROM upload_sessions
            WHERE owner_id = ?1 AND purpose = ?2 AND state = 'open' AND expires_at > ?3 AND id <> ?4`
        )
        .bind(ownerId, purpose, opts.now ?? new Date().toISOString(), opts.excludeSessionId ?? ''),
    ]);
    return (Number(objects.results?.[0]?.bytes) || 0) + (Number(sessions.results?.[0]?.bytes) || 0);
  } catch {
    // A Worker ahead of migration 0156 has no `purpose` column or session
    // table yet; an upload is not refused because the quota cannot be counted.
    return 0;
  }
}

/**
 * Refuse a file that would take the owner past their quota for this purpose
 * (UPLOAD_QUOTA_EXCEEDED, with the figures the client can show). Open
 * sessions count, so sessions opened in turn cannot each pass the same cap;
 * the session's `complete` asks again (excluding itself) before it writes the
 * ledger row, so two sessions opened in the same instant cannot both land.
 */
export async function assertQuota(db: D1Database, ownerId: string, purpose: string, bytes: number, opts: QuotaCountOptions = {}): Promise<void> {
  const quotas = await getSetting(db, 'uploadQuotas');
  const limit = quotaBytesFor(quotas, purpose);
  if (limit === null) return;
  const used = await usedQuotaBytes(db, ownerId, purpose, opts);
  if (used + bytes > limit) {
    throw badRequest('You have reached the storage limit for this kind of file — remove a file you no longer need', 'UPLOAD_QUOTA_EXCEEDED', {
      limit_bytes: limit,
      used_bytes: used,
      purpose,
    });
  }
}
