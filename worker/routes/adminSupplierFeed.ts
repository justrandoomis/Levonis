/**
 * «متابعة المورّد» — THE OWNER'S SUPPLIER FEED LINKS (owner 2026-12-01; DECISIONS row 378;
 * migration 0247; worker/lib/supplierFeed/).
 *
 *   GET    /                         every link with what the last sync saw, the product's free units and its
 *                                    price guard (`guard`: the anchor, the lowest price followed, held or not and why)
 *   PUT    /links/:product_id        link (or re-link) a product: {source, handle, collection?, feed_product_id?,
 *                                    feed_variant_id?, discount_iqd?, in_stock_units?, enabled?, anchor_iqd?}
 *
 * THE ANCHOR (security review follow-up, 2026-12-01; migration 0250): `anchor_iqd` is the supplier price
 * (whole IQD, before the discount) the owner approves; the sync follows the supplier down to
 * max_drop_pct (default 30) below it and holds anything deeper. Sending it is how the owner approves a
 * new level after a hold. Absent: an existing anchor stays; a link without one takes the product's
 * published price + the discount when a person set that price, else none (no price written until
 * the owner gives one, or until a person prices the product — the first sync then adopts it).
 *   DELETE /links/:product_id        the product stops following; its price and stock stay as they are
 *   POST   /run                      sync now: {product_id?} (all enabled links when absent)
 *
 * Mounted inside adminPricingRoutes (requireAdmin → the pricing limit → requireCostRead); every
 * write also asks assertCostWrite. A supplier's price is the owner's cost (invariant I6), so nothing
 * here reaches a non-owner. DEPLOY-AHEAD: on a database without 0247 the read answers
 * `installed: false` and a write 503 SUPPLIER_FEED_NOT_INSTALLED.
 */
import { Hono, type Context } from 'hono';
import type { AppContext } from '../lib/types';
import { HttpError, jsonObject, notFound } from '../lib/http';
import { assertCostWrite, requireCostRead } from '../lib/costAccess';
import { SESSION_CACHE_CONTROL } from '../lib/edgePolicy';
import { auditStatements } from '../lib/audit';
import { inputInvalid } from '../lib/pricingEngine/whatIf';
import { isProductId, strictBody } from '../lib/supplierPrices/store';
import { isCollectionHandle, isFeedSource } from '../lib/supplierFeed/feed';
import { followFloorIqd } from '../lib/supplierFeed/feed';
import { MAX_ANCHOR_IQD, anchorOf, loadFeedLinks, loadMaxDropPct, publishedAnchor, runSupplierFeedSync, type FeedLinkRow } from '../lib/supplierFeed/sync';

export const adminSupplierFeedRoutes = new Hono<AppContext>();

/** Whether a stored link and a new PUT name the same supplier item (its anchor only holds for that item): same source, handle and collection, and no conflicting id. */
export function sameFeedItem(
  a: Pick<FeedLinkRow, 'source' | 'handle' | 'collection' | 'feed_product_id' | 'feed_variant_id'>,
  b: { source: unknown; handle: string; collection: string | null; feed_product_id: string | null; feed_variant_id: string | null },
): boolean {
  return (
    a.source === b.source &&
    a.handle === b.handle &&
    (a.collection ?? null) === (b.collection ?? null) &&
    // The sync fills the ids in on its first match, so an id the PUT leaves out is no change; a named
    // one must be the stored one (or fill an empty slot).
    (b.feed_product_id === null || a.feed_product_id === null || a.feed_product_id === b.feed_product_id) &&
    (b.feed_variant_id === null || a.feed_variant_id === null || a.feed_variant_id === b.feed_variant_id)
  );
}

adminSupplierFeedRoutes.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', SESSION_CACHE_CONTROL);
});
adminSupplierFeedRoutes.use('*', requireCostRead);

const notInstalled = () => new HttpError(503, 'Supplier feed links are not installed yet.', 'SUPPLIER_FEED_NOT_INSTALLED');
const isMissingTable = (e: unknown) => /no such table: supplier_feed_links/i.test(e instanceof Error ? e.message : String(e));

const wholeIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const digitsId = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{1,20}$/.test(v);

/**
 * The price guard as the owner reads it. `state`:
 *   following      the supplier's last price is at or above the lowest price followed;
 *   held           it fell more than max_drop_pct below the anchor: the old price stays; approve the new
 *                  level by re-linking with `anchor_iqd` = `feed_price_iqd` (`approve_anchor_iqd`);
 *   needs_anchor   no approved level yet: no price is written (stock only) until the owner re-links with
 *                  `anchor_iqd`, or a person prices the product (the next sync adopts that price);
 *   not_seen       no supplier price read yet.
 */
function guardOf(l: FeedLinkRow, maxDropPct: number) {
  const anchor = anchorOf(l);
  const feed = typeof l.last_feed_price_iqd === 'number' && l.last_feed_price_iqd > 0 ? l.last_feed_price_iqd : null;
  const floor = anchor === null ? null : followFloorIqd(anchor, maxDropPct);
  const state: 'following' | 'held' | 'needs_anchor' | 'not_seen' =
    anchor === null ? 'needs_anchor' : feed === null ? 'not_seen' : floor !== null && feed < floor ? 'held' : 'following';
  const reason =
    state === 'held'
      ? `supplier price ${feed} IQD is more than ${maxDropPct}% below the approved ${anchor} IQD (lowest followed ${floor} IQD): the old price stays until the owner re-links with anchor_iqd`
      : state === 'needs_anchor'
        ? 'no approved supplier price (anchor): no price is written until the owner re-links with anchor_iqd'
        : null;
  return {
    state,
    reason,
    anchor_iqd: anchor,
    anchor_source: l.anchor_source ?? null,
    anchor_set_by: l.anchor_set_by ?? null,
    anchor_set_at: l.anchor_set_at ?? null,
    max_drop_pct: maxDropPct,
    lowest_followed_iqd: floor,
    feed_price_iqd: feed,
    drop_pct: anchor !== null && feed !== null ? Math.round(((anchor - feed) * 1000) / anchor) / 10 : null,
    approve_anchor_iqd: state === 'held' || state === 'needs_anchor' ? feed : null,
  };
}

adminSupplierFeedRoutes.get('/', async (c) => {
  const links = await loadFeedLinks(c.env.DB);
  if (links === null) return c.json({ success: true, installed: false, links: [] });
  const maxDropPct = await loadMaxDropPct(c.env.DB);
  const ids = links.map((l) => l.product_id);
  const products = new Map<string, Record<string, unknown>>();
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    const rows = await c.env.DB
      .prepare(`SELECT id, slug, name, name_ar, status, stock, stock_reserved FROM products WHERE id IN (${marks})`)
      .bind(...ids)
      .all<Record<string, unknown>>();
    for (const r of rows.results ?? []) products.set(String(r.id), r);
  }
  return c.json({
    success: true,
    installed: true,
    links: links.map((l) => {
      const p = products.get(l.product_id);
      const free = p && p.stock !== null && p.stock !== undefined ? Math.max(0, Number(p.stock) - Number(p.stock_reserved ?? 0)) : null;
      return {
        ...l,
        guard: guardOf(l, maxDropPct),
        product: p ? { slug: p.slug ?? null, name: p.name ?? null, name_ar: p.name_ar ?? null, status: p.status ?? null, free_units: free } : null,
      };
    }),
  });
});

adminSupplierFeedRoutes.put('/links/:product_id', async (c) => {
  assertCostWrite(c);
  const productId = c.req.param('product_id');
  if (!isProductId(productId)) throw inputInvalid('product_id');
  const body = await jsonObject(c);
  strictBody(body, ['source', 'handle', 'collection', 'feed_product_id', 'feed_variant_id', 'discount_iqd', 'in_stock_units', 'enabled', 'anchor_iqd']);
  if (!isFeedSource(body.source)) throw inputInvalid('source');
  const handle = typeof body.handle === 'string' ? body.handle.trim().toLowerCase() : '';
  if (!/^[a-z0-9-]{1,255}$/.test(handle)) throw inputInvalid('handle');
  const collection = body.collection === undefined || body.collection === null || body.collection === '' ? null : typeof body.collection === 'string' ? body.collection.trim().toLowerCase() : body.collection;
  if (collection !== null && !isCollectionHandle(collection)) throw inputInvalid('collection');
  if (body.feed_product_id !== undefined && body.feed_product_id !== null && !digitsId(body.feed_product_id)) throw inputInvalid('feed_product_id');
  if (body.feed_variant_id !== undefined && body.feed_variant_id !== null && !digitsId(body.feed_variant_id)) throw inputInvalid('feed_variant_id');
  if (body.discount_iqd !== undefined && !wholeIn(body.discount_iqd, 0, 10_000_000)) throw inputInvalid('discount_iqd');
  if (body.in_stock_units !== undefined && !wholeIn(body.in_stock_units, 1, 1000)) throw inputInvalid('in_stock_units');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw inputInvalid('enabled');
  if (body.anchor_iqd !== undefined && !wholeIn(body.anchor_iqd, 1000, MAX_ANCHOR_IQD)) throw inputInvalid('anchor_iqd');
  const db = c.env.DB;
  const product = await db.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first<{ id: string }>();
  if (!product) throw notFound('Product not found');
  const actor = c.get('user')!.id;
  const now = new Date().toISOString();
  const fields = {
    source: body.source,
    handle,
    collection: collection as string | null,
    feed_product_id: (body.feed_product_id as string | null | undefined) ?? null,
    feed_variant_id: (body.feed_variant_id as string | null | undefined) ?? null,
    discount_iqd: (body.discount_iqd as number | undefined) ?? 5000,
    in_stock_units: (body.in_stock_units as number | undefined) ?? 20,
    enabled: body.enabled === false ? 0 : 1,
  };
  // The anchor: the owner's own figure; else the one in force; else the person-set published price + the discount.
  let existing: FeedLinkRow | undefined;
  try {
    [existing] = (await loadFeedLinks(db, { productId })) ?? [];
  } catch {
    existing = undefined;
  }
  type AnchorFields = { anchor_feed_price_iqd: number | null; anchor_source: string | null; anchor_set_by: string | null; anchor_set_at: string | null };
  let anchor: AnchorFields;
  if (body.anchor_iqd !== undefined) anchor = { anchor_feed_price_iqd: body.anchor_iqd as number, anchor_source: 'owner', anchor_set_by: actor, anchor_set_at: now };
  // An anchor belongs to the supplier item it was approved for: a link moved to another item (source,
  // handle, collection or ids) without a new anchor_iqd does not carry it — it is derived again from the
  // person-set published price, or the link waits for the owner (security review, 2026-12-02).
  else if (existing && anchorOf(existing) !== null && sameFeedItem(existing, fields))
    anchor = {
      anchor_feed_price_iqd: anchorOf(existing),
      anchor_source: existing.anchor_source ?? null,
      anchor_set_by: existing.anchor_set_by ?? null,
      anchor_set_at: existing.anchor_set_at ?? null,
    };
  else {
    const pub = await publishedAnchor(db, productId, fields.discount_iqd);
    anchor =
      pub.kind === 'anchor'
        ? { anchor_feed_price_iqd: pub.anchor_iqd, anchor_source: 'published', anchor_set_by: actor, anchor_set_at: now }
        : { anchor_feed_price_iqd: null, anchor_source: null, anchor_set_by: null, anchor_set_at: null };
  }
  const anchorChanged = anchor.anchor_feed_price_iqd !== (existing ? anchorOf(existing) : null);
  const audit = await auditStatements(db, actor, 'supplier_feed.link', productId, {
    ...fields,
    anchor_iqd: anchor.anchor_feed_price_iqd,
    anchor_source: anchor.anchor_source,
    anchor_changed: anchorChanged,
    previous_anchor_iqd: existing ? anchorOf(existing) : null,
  });
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO supplier_feed_links (product_id, source, handle, collection, feed_product_id, feed_variant_id, discount_iqd, in_stock_units, enabled,
                                            anchor_feed_price_iqd, anchor_source, anchor_set_by, anchor_set_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(product_id) DO UPDATE SET source = excluded.source, handle = excluded.handle, collection = excluded.collection,
             feed_product_id = excluded.feed_product_id, feed_variant_id = excluded.feed_variant_id,
             discount_iqd = excluded.discount_iqd, in_stock_units = excluded.in_stock_units, enabled = excluded.enabled,
             anchor_feed_price_iqd = excluded.anchor_feed_price_iqd, anchor_source = excluded.anchor_source,
             anchor_set_by = excluded.anchor_set_by, anchor_set_at = excluded.anchor_set_at,
             updated_at = excluded.updated_at`
        )
        .bind(
          productId,
          fields.source,
          handle,
          fields.collection,
          fields.feed_product_id,
          fields.feed_variant_id,
          fields.discount_iqd,
          fields.in_stock_units,
          fields.enabled,
          anchor.anchor_feed_price_iqd,
          anchor.anchor_source,
          anchor.anchor_set_by,
          anchor.anchor_set_at,
          actor,
          now,
          now
        ),
      // The supplier states in / out only: the card says «متوفر الآن» without a count.
      db.prepare('UPDATE products SET stock_count_hidden = 1 WHERE id = ?').bind(productId),
      ...audit.statements,
    ]);
  } catch (e) {
    if (isMissingTable(e) || /no such column: (stock_count_hidden|anchor_)/i.test(e instanceof Error ? e.message : String(e))) throw notInstalled();
    throw e;
  }
  const [link] = (await loadFeedLinks(db, { productId })) ?? [];
  return c.json({ success: true, link: link ? { ...link, guard: guardOf(link, await loadMaxDropPct(db)) } : null });
});

adminSupplierFeedRoutes.delete('/links/:product_id', async (c) => {
  assertCostWrite(c);
  const productId = c.req.param('product_id');
  if (!isProductId(productId)) throw inputInvalid('product_id');
  const db = c.env.DB;
  const audit = await auditStatements(db, c.get('user')!.id, 'supplier_feed.unlink', productId, {});
  try {
    const existing = await loadFeedLinks(db, { productId });
    if (existing === null) throw notInstalled();
    if (!existing.length) throw notFound('Link not found');
    await db.batch([
      db.prepare('DELETE FROM supplier_feed_links WHERE product_id = ?').bind(productId),
      db.prepare('UPDATE products SET stock_count_hidden = 0 WHERE id = ?').bind(productId),
      ...audit.statements,
    ]);
  } catch (e) {
    if (isMissingTable(e)) throw notInstalled();
    throw e;
  }
  return c.json({ success: true });
});

adminSupplierFeedRoutes.post('/run', async (c: Context<AppContext>) => {
  assertCostWrite(c);
  const body = await jsonObject(c);
  strictBody(body, ['product_id']);
  if (body.product_id !== undefined && !isProductId(body.product_id)) throw inputInvalid('product_id');
  const report = await runSupplierFeedSync(c.env, { productId: body.product_id as string | undefined });
  return c.json({ success: true, ...report });
});
