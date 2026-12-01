/**
 * THE SUPPLIER FEED SYNC — a linked product's price and stock follow the supplier
 * (owner 2026-12-01; DECISIONS row 378; migration 0247; ./feed.ts for the pure rules).
 *
 * Run by the cron '10,40 * * * *' (worker/lib/cronSchedules.ts) and by the owner's «زامن الآن»
 * (POST /api/admin/pricing/supplier-feed/run). One run:
 *
 *   1. the enabled links (none, or no table: nothing is fetched);
 *   2. the supplier's `/products.json` — of the link's collection when it names one (one small page:
 *      the supplier's rate limit refuses several large pages in a row) — page by page, through guardedFetchBytes with
 *      `allowHost` limited to the supplier's one host on every hop. A page that fails ends the
 *      run with NOTHING written — a half-read feed must never mark the unread half sold out;
 *   3. per link, in this order:
 *      PRICE  the supplier's price − the link's discount, as the product's one fixed dollar point
 *             of the price-first method («سعر بالدولار») through the V2 writer every admin save
 *             uses (evaluateDesired → v2WriteStatements: fenced, idempotent, audited as
 *             `supplier_feed`). Only a product already priced by that method is repriced: its
 *             first price is the owner's own publish. THE GUARD (security review follow-up,
 *             2026-12-01; migration 0250): the reference is the link's owner-approved ANCHOR
 *             (`anchor_feed_price_iqd`, a supplier price), never the last price seen. A supplier
 *             price more than pricing_engine_control.max_drop_pct (default 30) below the anchor is
 *             held (`price_held`, the old price stays) until the owner re-links with a new anchor;
 *             rises and smaller drops are followed. A link with no anchor writes no price
 *             (`needs_anchor`, stock only) — except that on its first priced sync a product whose
 *             published price a PERSON set (its fixed dollar point not written by `system:*`)
 *             takes that price + the discount as its anchor (`anchor_source = 'published'`,
 *             audited `supplier_feed.anchor`);
 *      STOCK  `in_stock_units` free units while the supplier says available, else 0 — the
 *             storefront then says «غير متوفر». Moved through the inventory ledger
 *             (adjust_in / adjust_out, reason «alnashir sync»), so the stock history shows every
 *             move and the «خبرني لما يرجع» sweep tells the waiting customers when it is back.
 *             A product the complete feed (or collection) no longer lists is sold out (`missing`);
 *      RECORD what was seen (`last_*`), owner-only;
 *   4. the changed products' cached pages are dropped.
 *
 * Never throws to the cron: every failure is a result on its link or a console line.
 */
import type { Env } from '../types';
import { guardedFetchBytes, GuardedFetchError } from '../fetchGuard';
import { applyInventory } from '../inventory';
import { purgeCatalogueFromJob } from '../edgePolicy';
import { desiredFor, evaluateDesired, loadV2Read, parseV2Wire, storedMethodOf, v2PriceKey } from '../pricingEngine/v2/api';
import { v2WriteStatements } from '../pricingEngine/v2/write';
import { auditStatements } from '../audit';
import {
  FEED_MAX_PAGES,
  FEED_PAGE_LIMIT,
  FEED_SOURCES,
  feedPageUrl,
  findLinked,
  indexFeed,
  isFeedSource,
  anchorDropHeld,
  maxDropPctOf,
  parseFeedPage,
  sellIqdFor,
  usdTextFor,
  type FeedIndex,
  type FeedProduct,
  type FeedSource,
} from './feed';

/** The pricing audit's actor and source for a price this sync writes. */
export const SUPPLIER_FEED_ACTOR = 'system:supplier-feed';
export const SUPPLIER_FEED_SOURCE = 'supplier_feed';

/** One feed page: Shopify's 250 products with their descriptions run to about 1.5 MB. */
const PAGE_BYTE_CAP = 8 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 20_000;
const USER_AGENT = 'Mozilla/5.0 (compatible; LevonisBot/1.0; +https://levonis-iq.com)';

export interface FeedLinkRow {
  product_id: string;
  source: string;
  handle: string;
  collection: string | null;
  feed_product_id: string | null;
  feed_variant_id: string | null;
  discount_iqd: number;
  in_stock_units: number;
  enabled: number;
  last_feed_price_iqd: number | null;
  last_available: number | null;
  /** Migration 0250 (absent on an older database: read as no anchor, so no price is written). */
  anchor_feed_price_iqd?: number | null;
  anchor_source?: string | null;
  anchor_set_by?: string | null;
  anchor_set_at?: string | null;
}

export type LinkResult = 'ok' | 'missing' | 'no_price' | 'price_held' | 'needs_anchor' | 'price_failed' | 'stock_failed' | 'unpriced';

/** The link's anchor as stored, or null (none yet, or a database before 0250). */
export const anchorOf = (link: Pick<FeedLinkRow, 'anchor_feed_price_iqd'>): number | null => {
  const a = link.anchor_feed_price_iqd;
  return typeof a === 'number' && Number.isSafeInteger(a) && a > 0 ? a : null;
};

/** pricing_engine_control.max_drop_pct, else 30 (no row, no table, or a value out of 1..100). */
export async function loadMaxDropPct(db: D1Database): Promise<number> {
  try {
    const r = await db.prepare('SELECT max_drop_pct FROM pricing_engine_control WHERE id = 1').first<{ max_drop_pct: number }>();
    return maxDropPctOf(r?.max_drop_pct);
  } catch {
    return maxDropPctOf(undefined);
  }
}

/**
 * The anchor a link may take from the product's PUBLISHED price (its direct-sale dollar-method
 * price, the base SKU first): that price + the link's discount, the supplier price it corresponds to.
 *   anchor     a person set the price: the product's fixed dollar point was last written by a user
 *              (not by this sync, nor by any other `system:*` writer, nor by an unrecorded writer);
 *   not_human  priced in dollars, but last written by this sync or another system writer: it may be
 *              a followed (possibly tampered) supplier price, so it is never adopted;
 *   unpriced   no published dollar price.
 */
export type PublishedAnchor =
  | { kind: 'anchor'; anchor_iqd: number; price_iqd: number; price_set_by: string }
  | { kind: 'not_human'; price_iqd: number }
  | { kind: 'unpriced' };

export async function publishedAnchor(db: D1Database, productId: string, discountIqd: number): Promise<PublishedAnchor> {
  let row: { price_iqd: number | null; set_by: string | null } | null = null;
  try {
    row = await db
      .prepare(
        `SELECT r.direct_price_iqd AS price_iqd, pt.updated_by AS set_by
           FROM pricing_v2_sku_results r
           LEFT JOIN pricing_price_points pt ON pt.product_id = r.product_id AND pt.scope = 'product' AND pt.scope_id = '' AND pt.kind = 'fixed'
          WHERE r.product_id = ? AND r.channel = 'direct_sale' AND r.method = 'usd'
          ORDER BY (r.combo_key = '') DESC, r.direct_price_iqd ASC
          LIMIT 1`
      )
      .bind(productId)
      .first<{ price_iqd: number | null; set_by: string | null }>();
  } catch {
    return { kind: 'unpriced' };
  }
  const price = Number(row?.price_iqd ?? 0);
  if (!row || !Number.isSafeInteger(price) || price <= 0) return { kind: 'unpriced' };
  const by = typeof row.set_by === 'string' ? row.set_by.trim() : '';
  if (!by || by.startsWith('system:')) return { kind: 'not_human', price_iqd: price };
  const anchor = price + Math.max(0, Math.trunc(discountIqd));
  if (!Number.isSafeInteger(anchor) || anchor > MAX_ANCHOR_IQD) return { kind: 'not_human', price_iqd: price };
  return { kind: 'anchor', anchor_iqd: anchor, price_iqd: price, price_set_by: by };
}

/** The highest anchor a link accepts (migration 0250's CHECK). */
export const MAX_ANCHOR_IQD = 1_000_000_000;

/**
 * The first-sync default for a link with no anchor (one made before 0250, or linked while the
 * product had no price): adopt the person-set published price + the discount, audited, only while
 * the anchor is still empty. The anchor now in force, or why there is none.
 */
export async function adoptPublishedAnchor(db: D1Database, link: FeedLinkRow, now: string): Promise<{ anchor: number } | { result: 'needs_anchor' | 'unpriced' }> {
  const pub = await publishedAnchor(db, link.product_id, link.discount_iqd);
  if (pub.kind === 'unpriced') return { result: 'unpriced' };
  if (pub.kind === 'not_human') return { result: 'needs_anchor' };
  try {
    const audit = await auditStatements(db, null, 'supplier_feed.anchor', link.product_id, {
      anchor_iqd: pub.anchor_iqd,
      source: 'published',
      published_price_iqd: pub.price_iqd,
      discount_iqd: link.discount_iqd,
      price_set_by: pub.price_set_by,
      set_by: SUPPLIER_FEED_ACTOR,
    });
    const res = await db.batch([
      db
        .prepare(
          `UPDATE supplier_feed_links
              SET anchor_feed_price_iqd = ?, anchor_source = 'published', anchor_set_by = ?, anchor_set_at = ?
            WHERE product_id = ? AND anchor_feed_price_iqd IS NULL`
        )
        .bind(pub.anchor_iqd, SUPPLIER_FEED_ACTOR, now, link.product_id),
      ...audit.statements,
    ]);
    if (!res[0]?.meta?.changes) {
      // The owner's re-link set one meanwhile: theirs is in force.
      const [fresh] = (await loadFeedLinks(db, { productId: link.product_id })) ?? [];
      const a = fresh ? anchorOf(fresh) : null;
      return a === null ? { result: 'needs_anchor' } : { anchor: a };
    }
    return { anchor: pub.anchor_iqd };
  } catch (e) {
    // A database before 0250 (no anchor column): no anchor, so no price is written.
    console.error('supplier feed: anchor not set:', link.product_id, e instanceof Error ? e.name : 'unknown');
    return { result: 'needs_anchor' };
  }
}

export interface SyncReport {
  installed: boolean;
  links: number;
  /** Per source (and collection): 'ok' (read to its last page), 'partial' (stopped at the page cap), or 'unreadable'. */
  feeds: Record<string, 'ok' | 'partial' | 'unreadable'>;
  /** Why a feed was unreadable, per key: a fetch-guard code with the HTTP status when there is one (HTTP_ERROR_429, FETCH_TIMEOUT, BAD_REDIRECT, …), or `parse:<content-type>`. Diagnosis only — no body, no URL. */
  feed_errors?: Record<string, string>;
  results: Array<{ product_id: string; result: LinkResult; feed_price_iqd: number | null; available: boolean | null; price_iqd: number | null; price_written: boolean; stock_moved: number }>;
}

const isMissingTable = (e: unknown): boolean => /no such table: supplier_feed_links/i.test(e instanceof Error ? e.message : String(e));

export async function loadFeedLinks(db: D1Database, opts: { enabledOnly?: boolean; productId?: string } = {}): Promise<FeedLinkRow[] | null> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.enabledOnly) where.push('enabled = 1');
  if (opts.productId) {
    where.push('product_id = ?');
    binds.push(opts.productId);
  }
  try {
    const r = await db
      .prepare(`SELECT * FROM supplier_feed_links${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, product_id`)
      .bind(...binds)
      .all<FeedLinkRow>();
    return r.results ?? [];
  } catch (e) {
    if (isMissingTable(e)) return null;
    throw e;
  }
}

/**
 * One supplier's catalogue (or one collection of it), or null when any page could not be read. A page
 * shorter than the page size is the last one, so a small collection costs one request.
 */
/** `why`, when given, receives the reason a page could not be read (see SyncReport.feed_errors). */
export async function readFeed(source: FeedSource, fetcher?: typeof fetch, collection: string | null = null, why?: { reason?: string }): Promise<FeedIndex | null> {
  const host = FEED_SOURCES[source];
  const pages: FeedProduct[][] = [];
  for (let page = 1; page <= FEED_MAX_PAGES; page++) {
    let text: string;
    try {
      const got = await guardedFetchBytes(feedPageUrl(source, page, collection), {
        maxBytes: PAGE_BYTE_CAP,
        maxRedirects: 2,
        timeoutMs: PAGE_TIMEOUT_MS,
        fetcher,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        allowHost: (h) => h.toLowerCase() === host,
        allowUrl: (u) => u.protocol === 'https:' && !u.port,
      });
      if (!got.response.ok) {
        if (why) why.reason = `http_${got.response.status}`;
        return null;
      }
      text = new TextDecoder().decode(got.bytes);
      if (why) why.reason = `parse:${(got.response.headers.get('content-type') ?? 'none').split(';')[0]!.trim().slice(0, 40)}`;
    } catch (e) {
      if (why) why.reason = e instanceof GuardedFetchError ? `${e.code}${e.status ? `_${e.status}` : ''}` : e instanceof Error ? e.name : 'error';
      return null;
    }
    const products = parseFeedPage(text);
    if (!products) return null;
    if (why) why.reason = undefined;
    if (!products.length) return indexFeed(pages, true);
    pages.push(products);
    if (products.length < FEED_PAGE_LIMIT) return indexFeed(pages, true);
  }
  return indexFeed(pages, false);
}

/** PRICE: write `sellIqd` as the product's fixed dollar point. 'written' | 'same' | 'unpriced' | 'failed'. */
export async function followPrice(env: Env, productId: string, sellIqd: number, now: string): Promise<'written' | 'same' | 'unpriced' | 'failed'> {
  const db = env.DB;
  try {
    const read = await loadV2Read(db, productId);
    if (!read) return 'failed';
    // The first price is the owner's publish (with its review); the sync only follows it afterwards.
    if (storedMethodOf(read) !== 'usd') return 'unpriced';
    const u = read.rates?.usd_iqd ?? null;
    const usd = u ? usdTextFor(sellIqd, u) : null;
    if (!usd) return 'failed';
    const wire = parseV2Wire({ points: [{ scope: 'product', kind: 'fixed', usd }] });
    const desired = desiredFor(read, wire, { viewer: 'owner', env, user: null, now });
    const ev = await evaluateDesired(read, desired);
    if (ev.kind !== 'v2_reprice' || !ev.complete || !ev.hash) return 'failed';
    if (!ev.needs_write) return 'same';
    const statements = await v2WriteStatements(db, ev, {
      actor: SUPPLIER_FEED_ACTOR,
      auditActor: null,
      now,
      source: SUPPLIER_FEED_SOURCE,
      idempotencyKey: v2PriceKey(productId, ev.hash),
      auditDetail: { supplier_feed: true, sell_iqd: sellIqd },
    });
    await db.batch(statements);
    return 'written';
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/UNIQUE constraint failed: pricing_audit\.idempotency_key/i.test(msg)) return 'same';
    console.error('supplier feed: price not written:', productId, e instanceof Error ? e.name : 'unknown');
    return 'failed';
  }
}

/** STOCK: make the product's free base units `target`. The units moved (signed), or null when it cannot. */
export async function followStock(db: D1Database, productId: string, target: number, reason: string): Promise<number | null> {
  const row = await db
    .prepare('SELECT stock, stock_reserved, inventory_mode FROM products WHERE id = ?')
    .bind(productId)
    .first<{ stock: number | null; stock_reserved: number | null; inventory_mode: string | null }>();
  if (!row || (row.inventory_mode ?? 'BASE') !== 'BASE' || row.stock === null) return null;
  const free = Math.max(0, Number(row.stock) - Number(row.stock_reserved ?? 0));
  const delta = target - free;
  if (delta === 0) return 0;
  const operationId = `sfeed_${productId}_${Date.now().toString(36)}`;
  const result = await applyInventory(
    db,
    [{ product_id: productId, qty: Math.abs(delta), line_id: operationId, targets: [{ scope: 'base', scope_id: '', stock: 0, reserved: 0, low_stock_threshold: null, label: 'base' }] }],
    { kind: delta > 0 ? 'adjust_in' : 'adjust_out', operationId, actorUserId: null, reason }
  );
  return result.applied > 0 ? delta : null;
}

/** One run over every enabled link (or the one product named). */
export async function runSupplierFeedSync(env: Env, opts: { fetcher?: typeof fetch; productId?: string; now?: Date } = {}): Promise<SyncReport> {
  const db = env.DB;
  const report: SyncReport = { installed: true, links: 0, feeds: {}, results: [] };
  const links = await loadFeedLinks(db, { enabledOnly: true, productId: opts.productId });
  if (links === null) return { ...report, installed: false };
  report.links = links.length;
  if (!links.length) return report;
  const maxDropPct = await loadMaxDropPct(db);

  // One read per supplier and collection («alnashir» or «alnashir/ups_getx»).
  const feedKey = (l: Pick<FeedLinkRow, 'source' | 'collection'>) => (l.collection ? `${l.source}/${l.collection}` : l.source);
  const feeds = new Map<string, FeedIndex | null>();
  for (const link of links) {
    const key = feedKey(link);
    if (feeds.has(key) || !isFeedSource(link.source)) continue;
    const why: { reason?: string } = {};
    const feed = await readFeed(link.source, opts.fetcher, link.collection ?? null, why);
    feeds.set(key, feed);
    report.feeds[key] = feed === null ? 'unreadable' : feed.complete ? 'ok' : 'partial';
    if (feed === null) {
      (report.feed_errors ??= {})[key] = why.reason ?? 'unknown';
      console.error('supplier feed: unreadable:', key, why.reason ?? 'unknown');
    }
  }

  const nowIso = (opts.now ?? new Date()).toISOString();
  const slugsChanged: string[] = [];
  for (const link of links) {
    const feed = feeds.get(feedKey(link)) ?? null;
    if (!feed) continue; // unreadable: nothing about this link changes
    const found = findLinked(feed, link);
    // A product the shop no longer lists: sold out only when the WHOLE feed was read.
    if (!found && !feed.complete) continue;
    const feedIqd = found?.variant.price_iqd ?? null;
    const sellIqd = feedIqd === null ? null : sellIqdFor(feedIqd, link.discount_iqd);
    let result: LinkResult = !found ? 'missing' : sellIqd === null ? 'no_price' : 'ok';
    let priceWritten = false;
    if (found && feedIqd !== null && sellIqd !== null) {
      // The guard's reference is the owner-approved anchor (0250), never the last price seen.
      let anchor = anchorOf(link);
      if (anchor === null) {
        const adopted = await adoptPublishedAnchor(db, link, nowIso);
        if ('anchor' in adopted) anchor = adopted.anchor;
        else result = adopted.result;
      }
      if (anchor !== null) {
        if (anchorDropHeld(feedIqd, anchor, maxDropPct)) result = 'price_held';
        else {
          const p = await followPrice(env, link.product_id, sellIqd, nowIso);
          if (p === 'written') priceWritten = true;
          else if (p === 'failed') result = 'price_failed';
          else if (p === 'unpriced') result = 'unpriced';
        }
      }
    }
    // Sold only while the shop says available AND a price can be followed.
    const available = !!found && found.variant.available && sellIqd !== null && result !== 'price_failed' && result !== 'unpriced';
    let moved: number | null = 0;
    try {
      moved = await followStock(db, link.product_id, available ? link.in_stock_units : 0, `${link.source} sync`);
    } catch (e) {
      console.error('supplier feed: stock not moved:', link.product_id, e instanceof Error ? e.name : 'unknown');
      moved = null;
    }
    if (moved === null) result = 'stock_failed';
    try {
      await db
        .prepare(
          `UPDATE supplier_feed_links
              SET last_feed_price_iqd = COALESCE(?, last_feed_price_iqd), last_available = ?, last_price_iqd = COALESCE(?, last_price_iqd),
                  last_result = ?, last_synced_at = ?,
                  feed_product_id = COALESCE(feed_product_id, ?), feed_variant_id = COALESCE(feed_variant_id, ?)
            WHERE product_id = ?`
        )
        .bind(
          // What the supplier showed, held or not (the owner's screen); the guard reads the anchor.
          feedIqd,
          available ? 1 : 0,
          priceWritten || result === 'ok' ? sellIqd : null,
          result,
          nowIso,
          found?.product.id ?? null,
          found?.variant.id ?? null,
          link.product_id
        )
        .run();
    } catch (e) {
      console.error('supplier feed: link not recorded:', link.product_id, e instanceof Error ? e.name : 'unknown');
    }
    report.results.push({ product_id: link.product_id, result, feed_price_iqd: feedIqd, available, price_iqd: sellIqd, price_written: priceWritten, stock_moved: moved ?? 0 });
    if (priceWritten || (moved !== null && moved !== 0)) slugsChanged.push(link.product_id);
  }

  if (slugsChanged.length) {
    try {
      const marks = slugsChanged.map(() => '?').join(',');
      const rows = await db.prepare(`SELECT slug FROM products WHERE id IN (${marks})`).bind(...slugsChanged).all<{ slug: string | null }>();
      const slugs = (rows.results ?? []).map((r) => r.slug).filter((s): s is string => typeof s === 'string' && s.length > 0);
      if (slugs.length) await purgeCatalogueFromJob(env, slugs);
    } catch (e) {
      console.error('supplier feed: purge failed:', e instanceof Error ? e.name : 'unknown');
    }
  }
  return report;
}
