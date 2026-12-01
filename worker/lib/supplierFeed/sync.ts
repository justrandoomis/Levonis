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
 *             first price is the owner's own publish. A price that fell below half of the last
 *             one seen is held (`price_held`), the old price stays;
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
import { guardedFetchBytes } from '../fetchGuard';
import { applyInventory } from '../inventory';
import { purgeCatalogueFromJob } from '../edgePolicy';
import { desiredFor, evaluateDesired, loadV2Read, parseV2Wire, storedMethodOf, v2PriceKey } from '../pricingEngine/v2/api';
import { v2WriteStatements } from '../pricingEngine/v2/write';
import {
  FEED_MAX_PAGES,
  FEED_PAGE_LIMIT,
  FEED_SOURCES,
  feedPageUrl,
  findLinked,
  indexFeed,
  isFeedSource,
  parseFeedPage,
  priceDropHeld,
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
}

export type LinkResult = 'ok' | 'missing' | 'no_price' | 'price_held' | 'price_failed' | 'stock_failed' | 'unpriced';

export interface SyncReport {
  installed: boolean;
  links: number;
  /** Per source (and collection): 'ok' (read to its last page), 'partial' (stopped at the page cap), or 'unreadable'. */
  feeds: Record<string, 'ok' | 'partial' | 'unreadable'>;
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
export async function readFeed(source: FeedSource, fetcher?: typeof fetch, collection: string | null = null): Promise<FeedIndex | null> {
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
      if (!got.response.ok) return null;
      text = new TextDecoder().decode(got.bytes);
    } catch {
      return null;
    }
    const products = parseFeedPage(text);
    if (!products) return null;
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

  // One read per supplier and collection («alnashir» or «alnashir/ups_getx»).
  const feedKey = (l: Pick<FeedLinkRow, 'source' | 'collection'>) => (l.collection ? `${l.source}/${l.collection}` : l.source);
  const feeds = new Map<string, FeedIndex | null>();
  for (const link of links) {
    const key = feedKey(link);
    if (feeds.has(key) || !isFeedSource(link.source)) continue;
    const feed = await readFeed(link.source, opts.fetcher, link.collection ?? null);
    feeds.set(key, feed);
    report.feeds[key] = feed === null ? 'unreadable' : feed.complete ? 'ok' : 'partial';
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
      if (priceDropHeld(feedIqd, link.last_feed_price_iqd)) result = 'price_held';
      else {
        const p = await followPrice(env, link.product_id, sellIqd, nowIso);
        if (p === 'written') priceWritten = true;
        else if (p === 'failed') result = 'price_failed';
        else if (p === 'unpriced') result = 'unpriced';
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
          result === 'price_held' ? null : feedIqd,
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
