/**
 * THE SUPPLIER FEED, READ (owner 2026-12-01; DECISIONS row 378; migration 0247).
 *
 * A supplier that runs a Shopify shop publishes its whole catalogue at
 * `/products.json?limit=250&page=N`: per product its numeric id, its handle and
 * its variants, each with a dinar `price` ("439000.000") and `available`
 * (true / false — the shop states in or out of stock, never a count).
 *
 * Everything here is pure: the page parser, the index, the variant a link
 * follows, the price Levonis sells it at, and the dollar text that gives
 * exactly that dinar price. The network and the writes are ./sync.ts.
 */

/** The suppliers a link may follow, with the one host each is read from. */
export const FEED_SOURCES = { alnashir: 'alnashir.net' } as const;
export type FeedSource = keyof typeof FEED_SOURCES;
export const isFeedSource = (v: unknown): v is FeedSource => typeof v === 'string' && Object.prototype.hasOwnProperty.call(FEED_SOURCES, v);

/** Products per page (Shopify's maximum) and the most pages one read asks for. */
export const FEED_PAGE_LIMIT = 250;
export const FEED_MAX_PAGES = 12;

/** A collection handle as the shop writes it (`ups_getx`). */
export const isCollectionHandle = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_-]{1,255}$/.test(v);

/**
 * One page of the supplier's catalogue — of one collection when the link names one (a supplier's
 * rate limit refuses several large pages in a row; one collection is usually one small page).
 */
export const feedPageUrl = (source: FeedSource, page: number, collection: string | null = null): string =>
  `https://${FEED_SOURCES[source]}${collection && isCollectionHandle(collection) ? `/collections/${collection}` : ''}/products.json?limit=${FEED_PAGE_LIMIT}&page=${page}`;

export interface FeedVariant {
  id: string;
  /** Whole dinars, or null when the shop shows no usable price (0, empty, not a number). */
  price_iqd: number | null;
  available: boolean;
}

export interface FeedProduct {
  id: string;
  handle: string;
  variants: FeedVariant[];
}

const digits = (v: unknown): string | null => {
  const s = typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : typeof v === 'string' ? v : '';
  return /^[0-9]{1,20}$/.test(s) ? s : null;
};

/** A Shopify price text ("439000.000", "439000", 439000) → whole dinars; null for 0 or anything else. */
export function feedPriceIqd(v: unknown): number | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!/^[0-9]{1,12}(\.[0-9]{1,6})?$/.test(s)) return null;
  const n = Math.round(Number(s));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** One `/products.json` page → its products (malformed entries dropped), or null when the page is not that shape. */
export function parseFeedPage(text: string): FeedProduct[] | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || !Array.isArray((body as { products?: unknown }).products)) return null;
  const out: FeedProduct[] = [];
  for (const raw of (body as { products: unknown[] }).products) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    const id = digits(p.id);
    const handle = typeof p.handle === 'string' ? p.handle.toLowerCase() : '';
    if (!id || !/^[a-z0-9-]{1,255}$/.test(handle)) continue;
    const variants: FeedVariant[] = [];
    for (const rv of Array.isArray(p.variants) ? p.variants : []) {
      if (!rv || typeof rv !== 'object') continue;
      const v = rv as Record<string, unknown>;
      const vid = digits(v.id);
      if (!vid) continue;
      variants.push({ id: vid, price_iqd: feedPriceIqd(v.price), available: v.available === true });
    }
    out.push({ id, handle, variants });
  }
  return out;
}

/** The catalogue (or collection) as read: by handle and by product id. `complete` = its last page was read. */
export interface FeedIndex {
  byHandle: Map<string, FeedProduct>;
  byId: Map<string, FeedProduct>;
  complete: boolean;
  count: number;
}

export function indexFeed(pages: readonly FeedProduct[][], complete: boolean): FeedIndex {
  const byHandle = new Map<string, FeedProduct>();
  const byId = new Map<string, FeedProduct>();
  for (const page of pages) {
    for (const p of page) {
      byHandle.set(p.handle, p);
      byId.set(p.id, p);
    }
  }
  return { byHandle, byId, complete, count: byId.size };
}

export interface LinkKey {
  handle: string;
  feed_product_id: string | null;
  feed_variant_id: string | null;
}

/** The supplier's product a link follows (its id first: a handle can be renamed) and the variant (its id, else the first). */
export function findLinked(feed: FeedIndex, link: LinkKey): { product: FeedProduct; variant: FeedVariant } | null {
  const product = (link.feed_product_id ? feed.byId.get(link.feed_product_id) : undefined) ?? feed.byHandle.get(link.handle);
  if (!product || !product.variants.length) return null;
  const variant = (link.feed_variant_id ? product.variants.find((v) => v.id === link.feed_variant_id) : undefined) ?? product.variants[0]!;
  return { product, variant };
}

/** The lowest selling price the sync will write; below it the product is held as sold out instead. */
export const MIN_SELL_IQD = 1000;

/**
 * What Levonis sells a supplier price at: the supplier's dinars less the link's discount
 * (439,000 − 5,000 = 434,000). Null when that leaves less than MIN_SELL_IQD.
 */
export function sellIqdFor(feedIqd: number, discountIqd: number): number | null {
  const t = feedIqd - discountIqd;
  return Number.isSafeInteger(t) && t >= MIN_SELL_IQD ? t : null;
}

/** The engine's default largest automatic drop (pricing_engine_control.max_drop_pct, 0181). */
export const DEFAULT_MAX_DROP_PCT = 30;

/** The engine's max_drop_pct as read (a whole 1..100), else the default. */
export const maxDropPctOf = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^[0-9]{1,3}$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= 1 && n <= 100 ? n : DEFAULT_MAX_DROP_PCT;
};

/**
 * The lowest supplier price followed automatically: the owner-approved ANCHOR less `maxDropPct`
 * percent of it (anchor 439,000 at 30% → 307,300). Measured against the anchor, never against the
 * last price seen, so a walk down in small steps (100 → 80 → 64 → …) stops at the same floor
 * (security review follow-up, 2026-12-01; DECISIONS row 378; migration 0250).
 */
export function followFloorIqd(anchorIqd: number, maxDropPct: number): number {
  return anchorIqd - Math.floor((anchorIqd * maxDropPct) / 100);
}

/**
 * A supplier price more than `maxDropPct` percent below the owner-approved anchor is not followed (a
 * typo or a tampered page on the supplier's side would otherwise sell at a loss): the old price stays
 * until the owner approves the new level by re-linking with it. Rises and smaller drops are followed.
 * Exactly: held ⇔ feed < followFloorIqd(anchor, maxDropPct).
 */
export function anchorDropHeld(feedIqd: number, anchorIqd: number, maxDropPct: number): boolean {
  return (anchorIqd - feedIqd) * 100 > anchorIqd * maxDropPct;
}

/**
 * The dollar text (≤ 6 decimals, rounded DOWN) whose V2 price at rate `u` (dinars per dollar, exact
 * decimal text) is `iqd`: the V2 dinar price is usd × u rounded UP to the next 250 above 1,000
 * (packages/pricing/src/priceRounding.ts), so a multiple of 250 comes back exactly. Null for a
 * rate that is not a positive decimal.
 */
export function usdTextFor(iqd: number, u: string): string | null {
  const m = /^([0-9]{1,9})(?:\.([0-9]{1,12}))?$/.exec(u.trim());
  if (!m || !Number.isSafeInteger(iqd) || iqd <= 0) return null;
  const frac = m[2] ?? '';
  const rateScaled = BigInt(m[1]! + frac);
  if (rateScaled <= 0n) return null;
  const micros = (BigInt(iqd) * 1_000_000n * 10n ** BigInt(frac.length)) / rateScaled;
  if (micros <= 0n) return null;
  const whole = micros / 1_000_000n;
  const rest = (micros % 1_000_000n).toString().padStart(6, '0');
  return `${whole}.${rest}`;
}
