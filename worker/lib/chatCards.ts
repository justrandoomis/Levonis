/**
 * CARDS IN THE STORE'S CONVERSATION (docs/COMMUNITY_COMMERCE_CHAT.md §2 D2, D7, D8).
 *
 * A card is a message (migration 0150): `card_type` + `card_ref` name an entity
 * of THIS thread — a product of its store, the store itself, a print request or
 * a quote between its customer and its store, a private product made for its
 * customer, an order between the two. Three rules hold for every type:
 *
 *   1. THE CLIENT SENDS AN ID AND NOTHING ELSE. No price, name, picture, total
 *      or fee is ever read from a request body. The resolver below reads the
 *      entity from the database and refuses one that is not this thread's
 *      (`CARD_NOT_IN_THREAD`) — a forged or foreign id is a refusal, never a
 *      card.
 *
 *   2. THE AGREEMENT IS NEVER REWRITTEN. `card_snapshot` is built by the server
 *      at send time and written once: what the card showed when it was sent.
 *
 *   3. THE CURRENT STATE IS READ, NOT STORED. Every read of a thread computes,
 *      for the reader, what each card is NOW — the price now, whether it can be
 *      bought, the quote's state, the order's stage — and the actions this
 *      reader may take on it. A price that moved is shown as moved; checkout
 *      and acceptance re-price on the server as they always did.
 *
 * System cards (D8) are the same rows with `is_system = 1`, written by the
 * server after a money move has committed, with an event key that makes a
 * second post of the same event a no-op. Posting one never fails the money.
 */
import type { CommunityPaymentOptions } from '../../packages/contracts/src/communityPayment';
import type { Env } from './types';
import { safeParse } from './types';
import { HttpError, badRequest } from './http';
import { newId } from './crypto';
import { isSchemaMissing } from './membershipBenefits';
import { fileSourceRoles } from './requestModel';
import { budgetSwitchOf } from './requestBudget';
import { threadRole, type StoreThread } from './chatThread';
import { publishLineQuietly } from './chatPublish';
import { approvedAtSql, merchantIsPublic, storeIsPublic, withApprovalSchema } from './merchantApproval';

export const CARD_TYPES = ['product', 'custom_product', 'print_request', 'quote', 'order', 'custom_order', 'store'] as const;
export type CardType = (typeof CARD_TYPES)[number];

/** The message kind each card is answered as (`order` and `custom_order` are both order cards). */
export const CARD_KINDS: Record<CardType, string> = {
  product: 'product_card',
  custom_product: 'custom_product_card',
  print_request: 'print_request_card',
  quote: 'quote_card',
  order: 'order_card',
  custom_order: 'order_card',
  store: 'store_card',
};

/**
 * Cards a participant sends BY ID through `POST /api/chats/:id/messages`.
 * The rest are born with their entity — a quote with its offer, a print request
 * with its request, a private product with its product — in their own routes.
 */
export const SENDABLE_CARDS: readonly CardType[] = ['product', 'store'];

export function isCardType(v: unknown): v is CardType {
  return typeof v === 'string' && (CARD_TYPES as readonly string[]).includes(v);
}

/** What a card IS, as the server resolved it: ready to be written. */
export interface ResolvedCard {
  type: CardType;
  ref: string;
  snapshot: Record<string, unknown>;
  /** The plain fallback every older reader shows: the entity's own name. */
  body: string;
}

/** The one refusal for an id that is not this thread's — never says whose it is. */
export function notInThread(what = 'This item'): HttpError {
  return new HttpError(404, `${what} is not part of this conversation`, 'CARD_NOT_IN_THREAD');
}

/** A `/files/…` path from a stored picture reference, or null. */
function picture(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('/files/')) return value;
  if (/^[a-z]+\//.test(value)) return `/files/${value}`;
  return null;
}

function firstPicture(images: unknown): string | null {
  const list = safeParse<unknown[]>(images, []);
  for (const item of Array.isArray(list) ? list : []) {
    const p = picture(item);
    if (p) return p;
  }
  return null;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));

// ===========================================================================
//  PRODUCT
// ===========================================================================

/** Everything a product card shows, and what decides whether it can be bought. */
const PRODUCT_CARD_COLUMNS = `p.id, p.slug, p.name, p.name_ar, p.images, p.price_iqd, p.original_price_iqd,
       p.track_stock, p.stock, p.lifecycle, p.status, p.variant_mode, p.store_id, p.prep_days,
       (SELECT MIN(COALESCE(v.price_iqd, p.price_iqd)) FROM community_product_variants v
         WHERE v.product_id = p.id AND v.active = 1) AS v_min,
       (SELECT MAX(COALESCE(v.price_iqd, p.price_iqd)) FROM community_product_variants v
         WHERE v.product_id = p.id AND v.active = 1) AS v_max,
       s.slug AS s_slug, s.name AS s_name`;

interface PriceRange {
  price_iqd: number;
  /** The top of the range when the product's options are priced differently, else null. */
  price_max_iqd: number | null;
}

function productPrice(p: Record<string, unknown>): PriceRange {
  if (p.variant_mode === 'variants' && p.v_min !== null && p.v_min !== undefined) {
    const lo = Number(p.v_min);
    const hi = Number(p.v_max ?? lo);
    return { price_iqd: lo, price_max_iqd: hi > lo ? hi : null };
  }
  return { price_iqd: Number(p.price_iqd ?? 0), price_max_iqd: null };
}

function productSnapshotOf(p: Record<string, unknown>): Record<string, unknown> {
  const price = productPrice(p);
  const storeSlug = String(p.s_slug ?? '');
  return {
    v: 1,
    product_id: String(p.id),
    name: String(p.name ?? ''),
    name_ar: String(p.name_ar ?? ''),
    image: firstPicture(p.images),
    price_iqd: price.price_iqd,
    price_max_iqd: price.price_max_iqd,
    original_price_iqd: num(p.original_price_iqd),
    variants: p.variant_mode === 'variants',
    prep_days: Math.max(0, Math.trunc(Number(p.prep_days) || 0)),
    url: `/community/store/${encodeURIComponent(storeSlug)}/p/${encodeURIComponent(String(p.slug ?? ''))}`,
    store: { id: String(p.store_id ?? ''), slug: storeSlug, name: String(p.s_name ?? '') },
  };
}

async function resolveProduct(env: Env, thread: StoreThread, ref: string): Promise<ResolvedCard> {
  const p = await env.DB.prepare(
    `SELECT ${PRODUCT_CARD_COLUMNS} FROM community_products p JOIN merchant_stores s ON s.id = p.store_id WHERE p.id = ?`
  )
    .bind(ref)
    .first<Record<string, unknown>>();
  // Another store's product, a private product and a missing one are the same
  // answer: not part of this conversation.
  if (!p || p.store_id !== thread.store_id) throw notInThread('This product');
  if (p.lifecycle !== 'active' || p.status !== 'active') {
    throw new HttpError(409, 'Only a published product can be sent', 'PRODUCT_NOT_PUBLISHED');
  }
  const snapshot = productSnapshotOf(p);
  return { type: 'product', ref: String(p.id), snapshot, body: `🛍️ ${String(p.name ?? '').slice(0, 200)}` };
}

// ===========================================================================
//  STORE
// ===========================================================================

async function resolveStore(env: Env, thread: StoreThread, ref: string): Promise<ResolvedCard> {
  // The thread's own store and no other: a card is never a way to advertise a
  // competitor inside someone else's conversation.
  if (ref !== thread.store_id) throw notInThread('This store');
  const s = await env.DB.prepare('SELECT id, slug, name, logo_key, tagline FROM merchant_stores WHERE id = ?')
    .bind(ref)
    .first<Record<string, unknown>>();
  if (!s) throw notInThread('This store');
  const slug = String(s.slug ?? '');
  const snapshot = {
    v: 1,
    store_id: String(s.id),
    slug,
    name: String(s.name ?? ''),
    tagline: typeof s.tagline === 'string' ? s.tagline.slice(0, 160) : '',
    logo: picture(s.logo_key),
    url: `/community/store/${encodeURIComponent(slug)}`,
  };
  return { type: 'store', ref: String(s.id), snapshot, body: `🏪 ${String(s.name ?? '').slice(0, 200)}` };
}

// ===========================================================================
//  PRINT REQUEST, QUOTE, CUSTOM ORDER — born with their entity
// ===========================================================================
//
// These three are never sent by id: a print request's card is written with
// the request (the customer's «طلب طباعة»), a quote's with its offer revision
// (the store's «عرض سعر»), a custom order's by the server when an acceptance
// funds it. Each snapshot is built HERE from the database row — or from the
// server-validated values the same batch writes — never from a client.

const clip = (v: unknown, n: number) => String(v ?? '').slice(0, n);

/** A direct request's card, from its row and its attachments (names only — the bytes stay behind the file route). */
export async function printRequestCard(db: D1Database, requestId: string): Promise<ResolvedCard> {
  const r = await db
    .prepare(
      `SELECT r.id, r.title, r.description, r.category, r.quantity, r.material, r.color, r.dimensions,
              r.budget_iqd, r.deadline, r.customer_notes, r.governorate, r.delivery_pref, r.created_by
         FROM community_requests r WHERE r.id = ?`
    )
    .bind(requestId)
    .first<Record<string, unknown>>();
  if (!r) throw notInThread('This request');
  const [{ results: files }, roles] = await Promise.all([
    db.prepare('SELECT id, file_name, kind, content_type, preview_key IS NOT NULL AS preview FROM community_request_files WHERE request_id = ? ORDER BY rowid')
      .bind(requestId)
      .all<{ id: string; file_name: string; kind: string; content_type: string; preview: number }>(),
    fileSourceRoles(db, requestId),
  ]);
  const snapshot = {
    v: 1,
    request_id: String(r.id),
    title: clip(r.title, 140),
    description: clip(r.description, 800),
    category: clip(r.category, 60),
    quantity: Math.max(1, Math.trunc(Number(r.quantity) || 1)),
    material: clip(r.material, 60),
    color: clip(r.color, 60),
    dimensions: clip(r.dimensions, 120),
    budget_iqd: num(r.budget_iqd),
    deadline: r.deadline ? clip(r.deadline, 40) : null,
    notes: clip(r.customer_notes, 1000),
    governorate: clip(r.governorate, 60),
    delivery_pref: clip(r.delivery_pref, 40),
    created_by: r.created_by === 'merchant' ? 'merchant' : 'customer',
    files: (files ?? []).map((f) => ({
      id: f.id, name: clip(f.file_name, 120), kind: clip(f.kind, 20), inline: String(f.content_type ?? '').startsWith('image/'),
      ...(f.kind === 'model' ? { preview: !!f.preview, source: roles.get(f.id) === 'source' } : {}),
    })),
  };
  return { type: 'print_request', ref: String(r.id), snapshot, body: `🖨️ ${clip(r.title, 200)}` };
}

/** What a quote card freezes: one revision of one offer, with the job it priced. */
/** Snapshot the exact version inserted by the board in the same transaction.
 * Only the terms visible to the customer belong here. A nonstandard scope
 * must be acknowledged on the request, including any file-specific terms.
 */
export const boardQuoteSnapshotSql = `json_object(
  'v',1, 'board',1, 'offer_id',o.id, 'request_id',r.id,
  'revision',o.revision, 'request_revision',o.request_revision,
  'title',r.title, 'quantity',COALESCE(o.quantity,r.quantity,1),
  'material',r.material, 'color',COALESCE(NULLIF(o.color,''),r.color),
  'price_iqd',o.price_iqd, 'delivery_fee_iqd',o.delivery_fee_iqd, 'payment_plan',o.payment_plan,
  'payment_options',json(o.payment_options),
  'completion_days',o.completion_days, 'delivery_method',o.delivery_method,
  'message',o.message, 'included',o.included, 'materials',o.materials,
  'warranty_terms',o.warranty_terms, 'expires_at',o.expires_at, 'terms',o.terms,
  'review_on_request',CASE WHEN o.covers_all = 0 OR COALESCE(o.substitutions_json, '[]') NOT IN ('[]','')
    OR EXISTS (SELECT 1 FROM community_offer_files WHERE offer_id = o.id)
    THEN 1 ELSE 0 END
)`;

export interface QuoteTerms {
  delivery_fee_iqd?: number;
  payment_plan?: string;
  payment_options?: CommunityPaymentOptions;
  offer_id: string;
  request_id: string;
  revision: number;
  request_revision: number;
  title: string;
  quantity: number;
  material: string;
  color: string;
  price_iqd: number;
  completion_days: number;
  delivery_method: string;
  message: string;
  materials: string;
  included: string;
  warranty_terms: string;
  expires_at: string | null;
}

/** A quote card from terms the server has validated (the same values its batch writes). */
export function quoteCardFrom(t: QuoteTerms): ResolvedCard {
  const snapshot = {
    v: 1,
    offer_id: t.offer_id,
    request_id: t.request_id,
    revision: t.revision,
    request_revision: t.request_revision,
    title: clip(t.title, 140),
    quantity: t.quantity,
    material: clip(t.material, 60),
    color: clip(t.color, 60),
    price_iqd: t.price_iqd,
    payment_plan: t.payment_plan ?? 'full',
    payment_options: t.payment_options,
    delivery_fee_iqd: t.delivery_fee_iqd ?? 0,
    completion_days: t.completion_days,
    delivery_method: clip(t.delivery_method, 40),
    message: clip(t.message, 2000),
    materials: clip(t.materials, 500),
    included: clip(t.included, 500),
    warranty_terms: clip(t.warranty_terms, 500),
    expires_at: t.expires_at,
  };
  return { type: 'quote', ref: t.offer_id, snapshot, body: `🧮 ${clip(t.title, 180)}` };
}

/**
 * WHAT THE ORDER MAKES, ON ITS CARD (P1-05 review 5): an order accepted from
 * a partial offer says so, with the number of parts left out, and one with
 * substitutes says that too — read from the order's own snapshots (the
 * agreement in `request_snapshot`, the coverage and substitutions in
 * `offer_snapshot`). A whole order with nothing substituted adds nothing, so
 * its card is the card every order had before.
 */
export function orderCoverageFacts(order: Record<string, unknown>): { covers_all?: false; uncovered_count?: number; substitutes?: true } {
  const obj = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' ? (v as Record<string, unknown>) : typeof v === 'string' ? safeParse<Record<string, unknown>>(v, {}) ?? {} : {};
  const offer = obj(order.offer_snapshot);
  const agreement = obj(obj(order.request_snapshot).agreement);
  const coverage = obj(offer.coverage);
  const partial = agreement.covers_all === false || coverage.covers_all === false;
  const uncovered = Array.isArray(agreement.uncovered) ? agreement.uncovered.length : 0;
  const substitutes = (Array.isArray(offer.substitutions) && offer.substitutions.length > 0) || (Array.isArray(agreement.substitutions) && agreement.substitutions.length > 0);
  return { ...(partial ? { covers_all: false as const, uncovered_count: uncovered } : {}), ...(substitutes ? { substitutes: true as const } : {}) };
}

/** A funded (or moved) custom order's card — the event it records is part of the snapshot. */
export function customOrderCard(order: Record<string, unknown>, title: string, event: string): ResolvedCard {
  const offer = typeof order.offer_snapshot === 'string'
    ? safeParse<Record<string, unknown>>(order.offer_snapshot, {}) ?? {}
    : (order.offer_snapshot ?? {}) as Record<string, unknown>;
  const snapshot = {
    v: 1,
    ...(offer.payment_plan ? {
      payment_plan: offer.payment_plan,
      paid_iqd: Number(offer.paid_iqd ?? 0), remaining_iqd: Number(offer.remaining_iqd ?? 0),
    } : {}),
    order_id: String(order.id),
    request_id: String(order.request_id ?? ''),
    title: clip(title, 140),
    price_iqd: Number(order.price_iqd ?? 0),
    completion_days: Math.max(0, Math.trunc(Number(order.completion_days) || 0)),
    delivery_method: clip(order.delivery_method, 40),
    event,
    ...orderCoverageFacts(order),
  };
  return { type: 'custom_order', ref: String(order.id), snapshot, body: `🧾 ${clip(title, 180)}` };
}

/** What a private product's card freezes (0152) — the values its creating batch writes. */
export interface CustomProductTerms {
  payment_plan?: string;
  payment_options?: CommunityPaymentOptions;
  product_id: string;
  name: string;
  name_ar: string;
  description: string;
  image: string | null;
  price_iqd: number;
  prep_days: number;
  expires_at: string | null;
  quote_id: string | null;
  store: { id: string; slug: string; name: string };
}

export function customProductCardFrom(t: CustomProductTerms): ResolvedCard {
  const snapshot = {
    v: 1,
    product_id: t.product_id,
    name: clip(t.name, 140),
    name_ar: clip(t.name_ar, 140),
    description: clip(t.description, 2000),
    image: picture(t.image),
    price_iqd: t.price_iqd,
    payment_plan: t.payment_plan ?? 'full',
    payment_options: t.payment_options,
    prep_days: t.prep_days,
    expires_at: t.expires_at,
    quote_id: t.quote_id,
    store: t.store,
  };
  return { type: 'custom_product', ref: t.product_id, snapshot, body: `✨ ${clip(t.name, 180)}` };
}

/** A store order's card, from the order the checkout just placed and the lines it priced. */
export function storeOrderCard(
  order: Record<string, unknown>,
  lines: Array<{ name: string; qty: number; image?: string | null }>,
  event: string
): ResolvedCard {
  const items = lines.reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const snapshot = {
    v: 1,
    order_id: String(order.id),
    total_iqd: Number(order.total_iqd ?? 0),
    ...(Number(order.due_on_delivery_iqd) > 0 ? {
      paid_iqd: Number(order.wallet_applied_iqd ?? 0), remaining_iqd: Number(order.due_on_delivery_iqd),
    } : {}),
    items,
    lines: lines.slice(0, 3).map((l) => ({ name: clip(l.name, 120), qty: Number(l.qty) || 1 })),
    image: picture(lines[0]?.image ?? null),
    event,
  };
  return { type: 'order', ref: String(order.id), snapshot, body: `🧾 ${String(order.id)}` };
}

// ===========================================================================
//  RESOLVING A SEND
// ===========================================================================

/**
 * The card a participant asked to send, resolved and authorised — or a refusal.
 * Only the SENDABLE types come through here; `type` has already been checked
 * against that list by the route.
 */
export async function resolveSendableCard(
  env: Env,
  thread: StoreThread,
  senderId: string,
  type: CardType,
  ref: string
): Promise<ResolvedCard> {
  if (!threadRole(thread, senderId)) throw new HttpError(403, 'Only the customer and the store send cards here', 'CARD_NOT_ALLOWED');
  switch (type) {
    case 'product':
      return resolveProduct(env, thread, ref);
    case 'store':
      return resolveStore(env, thread, ref);
    default:
      throw badRequest('That card cannot be sent this way', 'CARD_TYPE_UNSUPPORTED');
  }
}

// ===========================================================================
//  WRITING
// ===========================================================================

export interface CardMessage {
  id: string;
  chatId: string;
  senderId: string;
  card: ResolvedCard;
  createdAt: string;
  clientId?: string | null;
  /** A server-written event card: drawn centred, idempotent on `eventKey`. */
  system?: boolean;
  eventKey?: string | null;
}

/**
 * One card message as a statement, for a caller that writes it in its own
 * batch (a quote with its offer, a private product with its product). A system
 * card is `INSERT OR IGNORE`: its event key is unique per thread, so a second
 * post of the same event writes nothing.
 */
export function cardInsertStatement(
  db: D1Database,
  m: CardMessage,
  /**
   * Written only if this holds, inside the same batch — «the card lands only if
   * the offer (or the request) it shows did». SQL over `?` placeholders.
   */
  onlyIf?: { sql: string; binds: unknown[] }
): D1PreparedStatement {
  const values = [
    m.id,
    m.chatId,
    m.senderId,
    m.card.body,
    m.card.type,
    m.card.ref,
    JSON.stringify(m.card.snapshot),
    m.eventKey ?? null,
    m.system ? 1 : 0,
    m.clientId ?? null,
    m.createdAt,
  ];
  const head = `INSERT ${m.system ? 'OR IGNORE ' : ''}INTO chat_messages
         (id, chat_id, sender_id, kind, body, card_type, card_ref, card_snapshot, card_event_key, is_system, client_id, created_at)`;
  if (!onlyIf) {
    return db.prepare(`${head} VALUES (?, ?, ?, 'text', ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...values);
  }
  return db
    .prepare(`${head} SELECT ?, ?, ?, 'text', ?, ?, ?, ?, ?, ?, ?, ? WHERE ${onlyIf.sql}`)
    .bind(...values, ...onlyIf.binds);
}

export const stampActivityStatement = (db: D1Database, chatId: string, at: string): D1PreparedStatement =>
  db
    .prepare('UPDATE chats SET last_message_at = ? WHERE id = ? AND (last_message_at IS NULL OR last_message_at < ?)')
    .bind(at, chatId, at);

/** The thread's last activity, which the store's inbox pages by (0124). Best effort. */
export async function stampThreadActivity(db: D1Database, chatId: string, at: string): Promise<void> {
  await stampActivityStatement(db, chatId, at)
    .run()
    .catch((e) => {
      if (!isSchemaMissing(e)) console.error('chat activity not stamped', chatId, e instanceof Error ? e.message : String(e));
    });
}

/**
 * A SYSTEM CARD, POSTED AFTER THE FACT (D8) — «تم إنشاء الطلب», «بدأ التنفيذ»…
 *
 * The caller has committed the money move and names the thread the deal came
 * from; this re-checks that the thread really is between the entity's store and
 * customer before writing (`expect`), writes the card once per event key, and
 * never throws: a conversation that could not be told must not undo a payment.
 * Returns whether a card was written.
 */
export async function postSystemCard(
  env: Env,
  p: {
    chatId: string | null | undefined;
    actorId: string;
    card: ResolvedCard;
    eventKey: string;
    expect: { storeId: string; customerId: string };
  }
): Promise<boolean> {
  if (!p.chatId) return false;
  try {
    const thread = await env.DB.prepare(
      `SELECT ch.store_id,
              CASE ch.context_type
                WHEN 'store' THEN ch.context_id
                WHEN 'store_order' THEN (SELECT o.user_id FROM orders o WHERE o.id = ch.context_id)
                WHEN 'request' THEN (SELECT r.customer_id FROM community_requests r WHERE r.id = ch.context_id)
              END AS customer_id
         FROM chats ch WHERE ch.id = ? AND ch.context_type IN ('store','store_order','request')`
    )
      .bind(p.chatId)
      .first<{ store_id: string; customer_id: string | null }>();
    if (!thread || thread.store_id !== p.expect.storeId || thread.customer_id !== p.expect.customerId) return false;
    const at = new Date().toISOString();
    const id = newId('msg');
    const res = await cardInsertStatement(env.DB, {
      id,
      chatId: p.chatId,
      senderId: p.actorId,
      card: p.card,
      createdAt: at,
      system: true,
      eventKey: p.eventKey,
    }).run();
    if (!Number(res.meta.changes ?? 0)) return false;
    await stampThreadActivity(env.DB, p.chatId, at);
    // Both sides' open screens hear it and read the card with its state now.
    await publishLineQuietly(env, p.chatId, id);
    return true;
  } catch (e) {
    console.error('system card not posted', p.chatId, p.eventKey, e instanceof Error ? e.message : String(e));
    return false;
  }
}

/**
 * A CUSTOM ORDER MOVED — its conversation hears it (D8): «بدأ التنفيذ»,
 * «تم التسليم», «اكتمل», «نزاع مفتوح», «أُلغي»… One card per order per event,
 * only into the thread the order came from (0151 `community_orders.chat_id`),
 * posted after the move committed and never able to undo it.
 */
export async function announceCustomOrder(env: Env, orderId: string, event: string, actorId: string): Promise<void> {
  try {
    const o = await env.DB.prepare(
      `SELECT o.*, r.title AS request_title FROM community_orders o JOIN community_requests r ON r.id = o.request_id WHERE o.id = ?`
    )
      .bind(orderId)
      .first<Record<string, unknown>>();
    if (!o?.chat_id) return;
    await postSystemCard(env, {
      chatId: String(o.chat_id),
      actorId,
      card: customOrderCard(o, String(o.request_title ?? ''), event),
      eventKey: `custom_order:${orderId}:${event}`,
      expect: { storeId: String(o.store_id ?? ''), customerId: String(o.customer_id ?? '') },
    });
  } catch (e) {
    console.error('custom order not announced', orderId, event, e instanceof Error ? e.message : String(e));
  }
}

/**
 * A STORE ORDER MOVED — the conversation the purchase came from hears it
 * (0152 `orders.origin_chat_id`): confirmed, being prepared, shipped,
 * delivered, received, cancelled. Same rules as above; an order bought outside
 * a conversation has no thread and nothing is posted.
 */
export async function announceStoreOrder(env: Env, orderId: string, event: string, actorId: string): Promise<void> {
  try {
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<Record<string, unknown>>();
    if (!o?.origin_chat_id) return;
    const { results: lines } = await env.DB.prepare(
      'SELECT name_snapshot AS name, qty, image_snapshot AS image FROM order_items WHERE order_id = ? ORDER BY rowid'
    )
      .bind(orderId)
      .all<{ name: string; qty: number; image: string | null }>();
    await postSystemCard(env, {
      chatId: String(o.origin_chat_id),
      actorId,
      card: storeOrderCard(o, lines ?? [], event),
      eventKey: `order:${orderId}:${event}`,
      expect: { storeId: String(o.store_id ?? ''), customerId: String(o.user_id ?? '') },
    });
  } catch (e) {
    console.error('store order not announced', orderId, event, e instanceof Error ? e.message : String(e));
  }
}

// ===========================================================================
//  READING — THE CURRENT STATE, FOR THIS READER
// ===========================================================================

export type CardViewer = 'customer' | 'merchant' | 'staff';

export interface CardCurrent {
  /** What the entity is now — per type (see each loader). */
  status: string;
  /** What THIS reader may do from the card. */
  actions: string[];
  [k: string]: unknown;
}

interface CardRow {
  id: string;
  card_type: CardType;
  card_ref: string;
  snapshot: Record<string, unknown>;
}

/**
 * Whether a store may take an order right now — the caller's answer
 * (worker/routes/chats.ts memoises `storeTakesOrders` per read). Passed in, so
 * this module imports no order machinery and every order door may import it.
 */
export type StoreOpen = (storeId: string) => Promise<boolean>;

async function productCurrents(
  env: Env,
  rows: CardRow[],
  thread: StoreThread | null,
  viewer: CardViewer,
  storeOpen: (id: string) => Promise<boolean>
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  const { results } = await env.DB.prepare(
    `SELECT ${PRODUCT_CARD_COLUMNS} FROM community_products p JOIN merchant_stores s ON s.id = p.store_id
      WHERE p.id IN (SELECT value FROM json_each(?))`
  )
    .bind(JSON.stringify(ids))
    .all<Record<string, unknown>>();
  const byId = new Map((results ?? []).map((p) => [String(p.id), p]));
  for (const r of rows) {
    const p = byId.get(r.card_ref);
    const sameStore = !!p && (!thread || p.store_id === thread.store_id);
    if (!p || !sameStore || p.lifecycle !== 'active' || p.status !== 'active') {
      out.set(r.id, { status: 'unavailable', actions: [] });
      continue;
    }
    const price = productPrice(p);
    const inStock = !Number(p.track_stock) || Number(p.stock) > 0;
    const open = await storeOpen(String(p.store_id));
    const status = !open ? 'store_closed' : !inStock ? 'out_of_stock' : 'available';
    const actions: string[] = ['view'];
    // Only the customer buys, and only what can be bought now. A product with
    // options is chosen on its own page; a simple one goes straight to the cart.
    if (viewer === 'customer' && status === 'available') actions.unshift(p.variant_mode === 'variants' ? 'choose_options' : 'add_to_cart');
    out.set(r.id, {
      status,
      actions,
      price_iqd: price.price_iqd,
      price_max_iqd: price.price_max_iqd,
      original_price_iqd: num(p.original_price_iqd),
      price_changed:
        price.price_iqd !== Number(r.snapshot.price_iqd ?? price.price_iqd) ||
        (price.price_max_iqd ?? null) !== (num(r.snapshot.price_max_iqd) ?? null),
    });
  }
  return out;
}

async function storeCurrents(
  env: Env,
  rows: CardRow[],
  storeOpen: (id: string) => Promise<boolean>
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  // The merchant's status and approval ride along (push 1.4): a store card
  // offers «عرض» only to a store the public may see; NULL stamp on a database
  // without 0204 — no link, closed.
  const { results } = await withApprovalSchema((schema) =>
    env.DB.prepare(
      `SELECT s.id, s.name, s.status, m.status AS merchant_status, ${approvedAtSql('m', schema)} AS approved_at
         FROM merchant_stores s JOIN community_merchants m ON m.id = s.merchant_id
        WHERE s.id IN (SELECT value FROM json_each(?))`
    )
      .bind(JSON.stringify(ids))
      .all<{ id: string; name: string; status: string; merchant_status: string; approved_at: string | null }>()
  );
  const byId = new Map((results ?? []).map((s) => [s.id, s]));
  for (const r of rows) {
    const s = byId.get(r.card_ref);
    if (!s) {
      out.set(r.id, { status: 'unavailable', actions: [] });
      continue;
    }
    // A store the public may not see is «غير متاح» to the customer — never why.
    const open = s.status === 'active' && (await storeOpen(s.id));
    const visible = storeIsPublic(s) && merchantIsPublic({ status: s.merchant_status, approved_at: s.approved_at });
    out.set(r.id, { status: open ? 'open' : 'closed', actions: visible ? ['view'] : [], name: s.name });
  }
  return out;
}

const OPEN_REQUEST = new Set(['open', 'receiving_offers']);

/**
 * WHO READS A PRINT REQUEST CARD BUDGET ON THIS PAGE (Q2, docs/DECISIONS.md
 * row 268), decided once per read and FAILING CLOSED:
 *
 *   always  an explicit staff read, and the customer of a resolved thread
 *   switch  the store of a resolved thread, while the request shows it
 *           (`budgetSwitchOf`)
 *   never   everyone else: a thread that could not be resolved (no store row,
 *           a lookup that failed), or a reader who is neither of its sides
 *
 * The role a reader falls back to for the card ACTIONS (`staff`: none) is
 * not a reason to show a budget.
 */
export type CardBudgetReader = 'always' | 'switch' | 'never';

export function cardBudgetReader(thread: StoreThread | null, viewerId: string, staff: boolean): CardBudgetReader {
  if (staff) return 'always';
  if (!thread) return 'never';
  const role = threadRole(thread, viewerId);
  return role === 'customer' ? 'always' : role === 'merchant' ? 'switch' : 'never';
}

async function printRequestCurrents(
  env: Env,
  rows: CardRow[],
  thread: StoreThread | null,
  viewer: CardViewer,
  budgetReader: CardBudgetReader
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  const now = new Date().toISOString();
  // `budget_visible` (0208, Q2) where the database has it; without it the budget reads hidden.
  const read = (withSwitch: boolean) =>
    env.DB.prepare(
      `SELECT r.id, r.state, r.expires_at, r.customer_id, r.target_merchant_id, r.community_order_id,
              r.visibility, r.created_by, r.origin_chat_id, r.notes,
              ${withSwitch ? 'r.budget_visible' : '0'} AS budget_visible,
              (SELECT o.id FROM community_offers o WHERE o.request_id = r.id AND o.state IN ('pending','superseded')
                ORDER BY o.created_at DESC LIMIT 1) AS live_offer_id
         FROM community_requests r WHERE r.id IN (SELECT value FROM json_each(?))`
    )
      .bind(JSON.stringify(ids))
      .all<Record<string, unknown>>();
  const { results } = await read(true).catch((e) => {
    if (isSchemaMissing(e)) return read(false);
    throw e;
  });
  const byId = new Map((results ?? []).map((r) => [String(r.id), r]));
  for (const row of rows) {
    const r = byId.get(row.card_ref);
    // A request that is not between THIS store and THIS customer is not shown here.
    if (!r || (thread && (r.target_merchant_id !== thread.merchant_id || r.customer_id !== thread.customer_id))) {
      out.set(row.id, { status: 'unavailable', actions: [] });
      continue;
    }
    const state = String(r.state);
    const expired = OPEN_REQUEST.has(state) && typeof r.expires_at === 'string' && r.expires_at !== '' && r.expires_at <= now;
    const status = expired ? 'expired' : state;
    const actions: string[] = [];
    if (viewer === 'merchant' && OPEN_REQUEST.has(status)) actions.push(r.live_offer_id ? 'edit_quote' : 'quote');
    if (viewer === 'customer' && OPEN_REQUEST.has(status)) actions.push('cancel');
    out.set(row.id, {
      status,
      actions,
      offer_id: (r.live_offer_id as string | null) ?? null,
      order_id: (r.community_order_id as string | null) ?? null,
      // Q2 (row 268, critique 6): the customer and staff read the budget the
      // card was sent with; the store only while the request shows it NOW —
      // the switch, or a request the chat sheet made for this store
      // (critique 3, `budgetSwitchOf`, including rows written before the
      // sheet stored the switch); anyone else, or any reader of a thread
      // that could not be resolved, never (`cardBudgetReader`). Decided
      // here, at the reader, and read by `cardPublic`.
      [SHOW_BUDGET]: budgetReader === 'always' || (budgetReader === 'switch' && budgetSwitchOf(r) === 1),
    });
  }
  return out;
}

/** The private flag `printRequestCurrents` hands `cardPublic`; never sent to a client. */
const SHOW_BUDGET = '__show_budget';

async function quoteCurrents(
  env: Env,
  rows: CardRow[],
  thread: StoreThread | null,
  viewer: CardViewer
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  const now = new Date().toISOString();
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.state, o.price_iqd, o.revision, o.request_revision, o.expires_at, o.merchant_id, o.store_id,
            r.customer_id, r.state AS r_state, r.revision AS r_revision, r.expires_at AS r_expires_at,
            r.accepted_offer_id, r.community_order_id
       FROM community_offers o JOIN community_requests r ON r.id = o.request_id
      WHERE o.id IN (SELECT value FROM json_each(?))`
  )
    .bind(JSON.stringify(ids))
    .all<Record<string, unknown>>();
  const byId = new Map((results ?? []).map((o) => [String(o.id), o]));
  const past = (at: unknown) => typeof at === 'string' && at !== '' && at <= now;
  for (const row of rows) {
    const o = byId.get(row.card_ref);
    if (!o || (thread && (o.merchant_id !== thread.merchant_id || o.customer_id !== thread.customer_id))) {
      out.set(row.id, { status: 'unavailable', actions: [] });
      continue;
    }
    const revision = Number(o.revision ?? 1);
    const latest = Number(row.snapshot.revision ?? 0) === revision;
    const state = String(o.state);
    let status: string;
    if (state === 'accepted') status = 'accepted';
    else if (state === 'rejected') status = 'declined';
    else if (state === 'withdrawn') status = 'withdrawn';
    else if (state === 'expired') status = 'expired';
    else if (state === 'superseded' || Number(o.request_revision ?? 1) < Number(o.r_revision ?? 1)) status = 'superseded';
    else if (past(o.expires_at)) status = 'expired';
    else if (!OPEN_REQUEST.has(String(o.r_state)) || past(o.r_expires_at)) status = 'closed';
    else status = 'pending';
    // An older card of a quote that was edited since: it says so, and only the
    // newest card carries the buttons — acceptance names the revision it saw.
    if (!latest && (status === 'pending' || status === 'superseded')) status = 'changed';
    const actions: string[] = [];
    if (viewer === 'customer' && status === 'pending') actions.push('accept', 'decline');
    if (viewer === 'merchant' && latest && status === 'pending') {
      if (thread?.context_type !== 'request') actions.push('edit');
      actions.push('withdraw');
    }
    if (viewer === 'merchant' && latest && status === 'superseded') {
      if (thread?.context_type !== 'request') actions.push('reconfirm', 'edit');
      actions.push('withdraw');
    }
    out.set(row.id, {
      status,
      actions,
      latest,
      price_iqd: Number(o.price_iqd ?? 0),
      revision,
      order_id: state === 'accepted' && o.accepted_offer_id === o.id ? ((o.community_order_id as string | null) ?? null) : null,
    });
  }
  return out;
}

async function customOrderCurrents(
  env: Env,
  rows: CardRow[],
  thread: StoreThread | null,
  viewer: CardViewer
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  const { results } = await env.DB.prepare(
    `SELECT id, state, request_id, customer_id, store_id, merchant_id FROM community_orders
      WHERE id IN (SELECT value FROM json_each(?))`
  )
    .bind(JSON.stringify(ids))
    .all<Record<string, unknown>>();
  const byId = new Map((results ?? []).map((o) => [String(o.id), o]));
  for (const row of rows) {
    const o = byId.get(row.card_ref);
    if (!o || (thread && (o.store_id !== thread.store_id || o.customer_id !== thread.customer_id))) {
      out.set(row.id, { status: 'unavailable', actions: [] });
      continue;
    }
    const state = String(o.state);
    const actions: string[] = ['view'];
    // The next step each side takes, from the conversation — the order's own
    // routes decide (worker/routes/marketplace.ts); a dispute needs the order
    // page, where its reason is written.
    if (viewer === 'merchant' && (state === 'funded' || state === 'accepted')) actions.unshift('start');
    if (viewer === 'merchant' && state === 'in_progress') actions.unshift('deliver');
    if (viewer === 'customer' && state === 'merchant_marked_delivered') actions.unshift('confirm');
    if (viewer === 'staff') actions.length = 0;
    out.set(row.id, { status: state, actions, request_id: String(o.request_id ?? '') });
  }
  return out;
}

async function customProductCurrents(
  env: Env,
  rows: CardRow[],
  thread: StoreThread | null,
  viewer: CardViewer
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  const now = new Date().toISOString();
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.publish_state, p.admin_hidden_at, p.stock, p.track_stock, p.price_iqd, p.custom_expires_at,
            p.audience_user_id, p.store_id,
            (SELECT o.id FROM order_items i JOIN orders o ON o.id = i.order_id
              WHERE i.community_product_id = p.id AND o.status <> 'cancelled'
              ORDER BY o.created_at DESC LIMIT 1) AS order_id
       FROM community_products p WHERE p.id IN (SELECT value FROM json_each(?))`
  )
    .bind(JSON.stringify(ids))
    .all<Record<string, unknown>>();
  const byId = new Map((results ?? []).map((p) => [String(p.id), p]));
  for (const row of rows) {
    const p = byId.get(row.card_ref);
    if (!p || !p.audience_user_id || (thread && (p.store_id !== thread.store_id || p.audience_user_id !== thread.customer_id))) {
      out.set(row.id, { status: 'unavailable', actions: [] });
      continue;
    }
    const orderId = (p.order_id as string | null) ?? null;
    const expired = typeof p.custom_expires_at === 'string' && p.custom_expires_at !== '' && p.custom_expires_at <= now;
    const status = orderId
      ? 'purchased'
      : p.publish_state === 'archived'
        ? 'cancelled'
        : p.publish_state !== 'published' || p.admin_hidden_at
          ? 'unavailable'
          : expired
            ? 'expired'
            : Number(p.track_stock) && Number(p.stock) <= 0
              ? 'purchased'
              : 'available';
    const actions: string[] = [];
    if (viewer === 'customer' && status === 'available') actions.push('add_to_cart');
    if (viewer === 'merchant' && status === 'available') actions.push('cancel');
    if ((viewer === 'customer' || viewer === 'merchant') && orderId) actions.push('view_order');
    out.set(row.id, { status, actions, order_id: orderId, price_iqd: Number(p.price_iqd ?? 0), expires_at: p.custom_expires_at ?? null });
  }
  return out;
}

async function storeOrderCurrents(
  env: Env,
  rows: CardRow[],
  thread: StoreThread | null,
  viewer: CardViewer
): Promise<Map<string, CardCurrent>> {
  const out = new Map<string, CardCurrent>();
  const ids = [...new Set(rows.map((r) => r.card_ref))];
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.status, o.stage, o.store_id, o.user_id, o.receipt_confirmed_at
       FROM orders o WHERE o.id IN (SELECT value FROM json_each(?))`
  )
    .bind(JSON.stringify(ids))
    .all<Record<string, unknown>>();
  const byId = new Map((results ?? []).map((o) => [String(o.id), o]));
  for (const row of rows) {
    const o = byId.get(row.card_ref);
    if (!o || (thread && (o.store_id !== thread.store_id || o.user_id !== thread.customer_id))) {
      out.set(row.id, { status: 'unavailable', actions: [] });
      continue;
    }
    const status = String(o.status);
    const actions: string[] = viewer === 'staff' ? [] : ['view'];
    // «استلمت طلبي» — the receipt that releases the store's share (the existing door).
    if (viewer === 'customer' && status === 'delivered' && !o.receipt_confirmed_at) actions.unshift('confirm_receipt');
    out.set(row.id, { status, actions, stage: o.stage ?? null, received: !!o.receipt_confirmed_at });
  }
  return out;
}

/**
 * The current state of every card on a page, for this reader. One statement
 * per card type present, never one per card. A type whose loader fails (a
 * database a migration behind) answers `unknown` for its cards rather than
 * failing the thread: the conversation is still readable.
 */
export async function currentCardStates(
  env: Env,
  messages: Array<Record<string, unknown>>,
  thread: StoreThread | null,
  viewerId: string,
  staff: boolean,
  storeOpen: StoreOpen
): Promise<Map<string, CardCurrent>> {
  const byType = new Map<CardType, CardRow[]>();
  for (const m of messages) {
    if (!isCardType(m.card_type) || typeof m.card_ref !== 'string') continue;
    const list = byType.get(m.card_type) ?? [];
    list.push({
      id: String(m.id),
      card_type: m.card_type,
      card_ref: m.card_ref,
      snapshot: safeParse<Record<string, unknown>>(m.card_snapshot, {}) ?? {},
    });
    byType.set(m.card_type, list);
  }
  const out = new Map<string, CardCurrent>();
  if (!byType.size) return out;
  const viewer: CardViewer = staff ? 'staff' : thread ? (threadRole(thread, viewerId) ?? 'staff') : 'staff';
  // Not `viewer`: its `staff` is also the fallback of a reader no thread names,
  // and that reader must never get a budget (fail closed, Q2 row 268).
  const budgetReader = cardBudgetReader(thread, viewerId, staff);
  const loaders: Array<Promise<void>> = [];
  for (const [type, rows] of byType) {
    const load = async (): Promise<Map<string, CardCurrent>> => {
      switch (type) {
        case 'product':
          return productCurrents(env, rows, thread, viewer, storeOpen);
        case 'store':
          return storeCurrents(env, rows, storeOpen);
        case 'print_request':
          return printRequestCurrents(env, rows, thread, viewer, budgetReader);
        case 'quote':
          return quoteCurrents(env, rows, thread, viewer);
        case 'custom_order':
          return customOrderCurrents(env, rows, thread, viewer);
        case 'custom_product':
          return customProductCurrents(env, rows, thread, viewer);
        case 'order':
          return storeOrderCurrents(env, rows, thread, viewer);
        default:
          return new Map(rows.map((r) => [r.id, { status: 'unknown', actions: [] }]));
      }
    };
    loaders.push(
      load()
        .then((m) => {
          for (const [k, v] of m) out.set(k, v);
        })
        .catch((e) => {
          console.error('card state not read', type, e instanceof Error ? e.message : String(e));
          for (const r of rows) out.set(r.id, { status: 'unknown', actions: [] });
        })
    );
  }
  await Promise.all(loaders);
  return out;
}

/** A card as a thread screen reads it: what it was sent as, and what it is now. */
export function cardPublic(m: Record<string, unknown>, current: CardCurrent | undefined) {
  if (!isCardType(m.card_type)) return null;
  const original = safeParse<Record<string, unknown>>(m.card_snapshot, {}) ?? {};
  const { [SHOW_BUDGET]: showBudget, ...now } = current ?? { status: 'unknown', actions: [] };
  return {
    type: m.card_type,
    kind: CARD_KINDS[m.card_type],
    ref: m.card_ref,
    // A print request's card keeps the budget it was sent with (stored bytes
    // are never rewritten, Q2 critique 6); a reader the request does not show
    // it to — or one whose state could not be read — gets the card without it.
    original: m.card_type === 'print_request' && showBudget !== true && original.budget_iqd != null ? { ...original, budget_iqd: null } : original,
    current: now as CardCurrent,
  };
}

// ===========================================================================
//  PREVIEWS
// ===========================================================================

/** `client_id`: the sender's own id for one send — letters, digits, `-` and `_`. */
export function clientIdFrom(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(raw)) {
    throw badRequest('client_id must be 8–64 letters, digits, - or _', 'CLIENT_ID_INVALID');
  }
  return raw;
}
