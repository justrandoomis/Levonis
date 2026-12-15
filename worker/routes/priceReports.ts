/**
 * «لكيتها بمكان أرخص» — I FOUND IT CHEAPER SOMEWHERE ELSE.
 *
 * POST   /api/price-reports          the customer's report
 * GET    /api/admin/price-reports    the owner's list
 * PATCH  /api/admin/price-reports/:id
 * POST   /api/admin/price-reports/bulk   one decision over several reports (admin redesign round 2)
 *
 * ---------------------------------------------------------------------------
 * A REPORT IS A RECORD, NOT A CONVERSATION.
 *
 * The obvious place for this was a support ticket, and it is the wrong place.
 * A ticket's whole shape is "somebody is waiting for an answer" — it has a
 * thread, it ages, and it sits in the same inbox as «وين طلبيتي». What the
 * owner asked for is the opposite: a LIST they can sort by how big the gap is
 * and filter by product, so the question "where are we being beaten, and by
 * how much" has an answer on one screen. That is a table with columns, so
 * `price_reports` (migration 0093) is its own table with its own four states.
 *
 * ---------------------------------------------------------------------------
 * THE SERVER FREEZES ITS OWN PRICE, AND NEVER TAKES IT FROM THE CLIENT.
 *
 * `our_price_iqd` is read here, server-side, from `products.price_iqd` at the
 * instant the report is filed. Two separate reasons, and either alone is
 * enough:
 *
 *   - WITHOUT IT THE ROW MEANS NOTHING LATER. «وجدتها بـ٥٠٠ ألف» is a complete
 *     sentence today and unreadable in six months. Recomputing the gap against
 *     today's price answers a different question than the one that was asked —
 *     and if the product was repriced BECAUSE of this report, the table erases
 *     its own effect.
 *   - A CLIENT-SUPPLIED "our price" IS A CLIENT-SUPPLIED GAP. The first person
 *     to open dev tools would file a report claiming we charge ten times what
 *     we do, and the owner's sorted-by-gap list would put it at the top.
 *
 * ---------------------------------------------------------------------------
 * WHAT THE CUSTOMER IS TOLD, AND WHAT THEY ARE NOT.
 *
 * The reply says the shop will LOOK at it. It does not say the price will be
 * matched, because nobody agreed to match anything: this shop imports its
 * stock, carries its own warranty, and a cheaper figure on Instagram is very
 * often a different unit or no warranty at all. A confirmation that promises a
 * match creates an obligation the owner never made, on a screen the owner
 * never sees — and the customer discovers it is untrue at the till.
 *
 * ---------------------------------------------------------------------------
 * THE LINK IS STORED, NOT FOLLOWED.
 *
 * `url` is validated to be http(s) and bounded, then stored as text. Nothing
 * on the server fetches it, and the admin list hands it back as a string. An
 * admin panel that resolves a customer-supplied URL on render — for a preview,
 * a favicon, a title — is an SSRF surface pointed at everything the Worker can
 * reach, and makes every admin page view a request to a stranger's server from
 * the shop's IP.
 */

import { pricingV2Installed } from '../lib/engineInstalled';
import { listing, refuseIfOnlyCatalog } from '../lib/listing';
import { Hono } from 'hono';
import type { AppContext, Env } from '../lib/types';
import { badRequest, conflict, int, notFound, oneOf, pickFrom, requireAdmin, requireAuth, str } from '../lib/http';
import { likePattern } from '../lib/sqlLike';
import { rateLimit } from '../lib/ratelimit';
import { newId } from '../lib/crypto';
import { audit } from '../lib/audit';
import { announceAfterResponse } from '../lib/adminTopicRouting';
import { isDecidedState, notifyPriceReportDecisions, type DecidedReport } from '../lib/priceReportNotify';

export const priceReportRoutes = new Hono<AppContext>();
/**
 * SIGNED IN, AND NOT NEGOTIABLE. An anonymous form that writes a row the owner
 * reads is a spam endpoint with a rate limit in front of it: the limit buckets
 * by IP for anonymous callers, and Iraqi carriers NAT thousands of customers
 * behind one address — so the limit that stops the flood also stops the
 * neighbours. An account is what makes a report attributable, dedupable, and
 * worth reading.
 */
priceReportRoutes.use('*', requireAuth);

export const adminPriceReportRoutes = new Hono<AppContext>();
/** Platform administration, and `requireAdmin` carries the apex-only host rule
 *  with it (worker/lib/http.ts) — so the guard cannot be lost by a mount. */
adminPriceReportRoutes.use('*', requireAdmin);

const REPORT_STATES = ['new', 'reviewed', 'actioned', 'rejected'] as const;
type ReportState = (typeof REPORT_STATES)[number];

/** A price a human could plausibly have seen. Above zero because «لكيتها ببلاش»
 *  is not a price report, and bounded far above the most expensive machine
 *  this shop sells so a typo is refused rather than sorted to the top of the
 *  owner's list. */
const MIN_PRICE_IQD = 1;
const MAX_PRICE_IQD = 1_000_000_000;

/** Every free-text field is bounded. `seller_name` is a shop name, `note` is a
 *  sentence, `url` is a link — none of them is an essay, and an unbounded
 *  string is a row nobody can render in a list. */
const MAX_SELLER = 120;
const MAX_URL = 500;
const MAX_NOTE = 500;

const nowIso = () => new Date().toISOString();

/**
 * An http(s) address, or a refusal that says which part was wrong.
 *
 * Parsed with `URL` rather than matched with a regular expression: the thing
 * being decided is "would a browser open this", and the parser is the only
 * honest answer to that. `javascript:` and `data:` are the reason the protocol
 * is checked at all — both parse cleanly, and both become a live link the
 * moment somebody renders this field as an anchor.
 *
 * The parsed form is NOT what is stored. `new URL()` normalises — it lowercases
 * the host, adds a trailing slash, re-encodes the path — and the owner is going
 * to compare this string against what the customer says they saw. What they
 * typed is what is kept.
 */
function externalUrl(raw: unknown): string {
  const value = str(raw, 'url', { max: MAX_URL, required: false });
  if (!value) return '';
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw badRequest(
      'الرابط مو صحيح. الصقه كامل مع https:// أو اتركه فارغ. / That link is not a valid address. Paste the whole link including https://, or leave it empty.',
      'REPORT_BAD_URL'
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest(
      'نقبل روابط http أو https فقط. / Only http and https links are accepted.',
      'REPORT_BAD_URL_SCHEME'
    );
  }
  return value;
}

/**
 * «السعر الآن» — the lowest price the product's V2 results sell at; NULL while it needs pricing (the clean
 * start: its stored ladder is an archive, never shown). `product` is the SQL naming the product id (a column
 * or `?`). ONE expression for the list's «now» and the report's frozen «then», so the two can only differ
 * when the price really moved.
 */
function priceNowSql(product: string): string {
  return `(SELECT MIN(fr.final_price_iqd) FROM pricing_v2_sku_results fr
          JOIN product_pricing_state fs ON fs.product_id = fr.product_id AND fs.mode = 'engine' AND fs.pricing_method IS NOT NULL
         WHERE fr.product_id = ${product})`;
}

/**
 * «فتح في لوحة الإدارة» — the report itself (src/components/adminPriceReports reads `report`). From
 * `env.APP_ORIGIN` only and only over https (orderTelegramConfirm.ts's rule): a link built from a request's
 * Host header is not one to paste into a staff group.
 */
export function reportAdminLink(env: { APP_ORIGIN?: string }, id: string): string {
  const origin = String(env.APP_ORIGIN ?? '').trim().replace(/\/+$/, '');
  if (!origin.startsWith('https://') || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return '';
  return `\n${origin}/admin?tab=price_reports&report=${encodeURIComponent(id)}`;
}

// ------------------------------------------------------------- the report

/**
 * POST /api/price-reports
 *
 * FIVE AN HOUR. High enough that a customer comparing a basket of filament
 * across three shops is never stopped, low enough that the owner's queue
 * cannot be filled faster than they can read it. Keyed by user id (the limiter
 * prefers it over the IP whenever there is a session), so one account's
 * enthusiasm never throttles a whole carrier's customers.
 */
priceReportRoutes.post('/', async (c) => {
  await rateLimit(c, 'price-report', 5, 3600);
  const user = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

  const productId = str(body.productId, 'productId', { min: 1, max: 60 });
  const priceIqd = int(body.priceIqd, 'priceIqd', { min: MIN_PRICE_IQD, max: MAX_PRICE_IQD });
  // Both optional: the owner asked for the place and the link «إن أمكن». A
  // report that carries only a number is still the signal — it says somebody
  // found this machine cheaper — and a form that refuses to submit without a
  // link is a form most people abandon.
  const sellerName = str(body.sellerName, 'sellerName', { max: MAX_SELLER, required: false });
  const url = externalUrl(body.url);
  const note = str(body.note, 'note', { max: MAX_NOTE, required: false });

  /**
   * The product must exist AND be on display. A report against a draft or a
   * hidden row is a report about something no customer can see, which means
   * either the id was guessed or the page is stale — and answering it would
   * confirm to a stranger that an unpublished product id is real.
   */
  // SELLABLE (DECISIONS row 240): «لكيتها بمكان أرخص» compares against a real price. A product a customer can
  // see but not buy yet answers 409 PRICE_NOT_AVAILABLE; any other 404 as before.
  const product = await c.env.DB.prepare(
    `SELECT id, name, name_ar, price_iqd FROM products WHERE id = ? AND ${(await listing(c.env.DB)).sellable('products')}`
  )
    .bind(productId)
    .first<{ id: string; name: string; name_ar: string; price_iqd: number }>();
  if (!product) {
    await refuseIfOnlyCatalog(c.env.DB, productId);
    throw notFound('Product not found');
  }

  /**
   * «سعرنا وقت البلاغ» IS THE SAME FIGURE AS «سعرنا الآن» (admin redesign 2026-12-14).
   *
   * The list compares this frozen price with `priceNowSql` below. V2 publishing never writes
   * `products.price_iqd` (worker/lib/pricingEngine/v2/write.ts), so for an engine-priced product that
   * column is an archived ladder: freezing it made the gap wrong and printed «تغيّر سعرنا» on a report
   * whose price never moved. The snapshot is therefore read from the very same expression; only a
   * product the engine does not price (or a database before 0189) falls back to the row's own price.
   */
  const v2Now = (await pricingV2Installed(c.env.DB))
    ? await c.env.DB.prepare(`SELECT ${priceNowSql('?')} AS now`).bind(productId).first<{ now: number | null }>()
    : null;
  const ourPrice = v2Now?.now != null ? Number(v2Now.now) : Number(product.price_iqd) || 0;

  /**
   * ONE OPEN REPORT PER PERSON PER PRODUCT.
   *
   * Without this, the tap that says «ارسل» is a tap that appends a row, and a
   * customer who is not sure it went through sends it three times. The owner's
   * list is then three identical lines about one printer and the count per
   * product — the number that says how strong the signal is — is wrong.
   *
   * Only an UNREVIEWED report blocks. Once the owner has looked, the same
   * customer finding a new price weeks later is new information, not a
   * duplicate.
   */
  const open = await c.env.DB.prepare(
    "SELECT id FROM price_reports WHERE user_id = ? AND product_id = ? AND state = 'new'"
  )
    .bind(user.id, productId)
    .first<{ id: string }>();
  if (open) {
    throw conflict(
      'بلاغك عن سعر هذا المنتج وصلنا وقيد المراجعة. / We already have your price report for this product and it is being reviewed.',
      'REPORT_ALREADY_OPEN'
    );
  }

  const id = newId('prep');
  await c.env.DB.prepare(
    `INSERT INTO price_reports
       (id, user_id, product_id, price_iqd, our_price_iqd, seller_name, url, note, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)`
  )
    .bind(id, user.id, productId, priceIqd, ourPrice, sellerName, url, note, nowIso())
    .run();

  /**
   * «❗ Report» GETS ITS TRAFFIC — without it that topic is decorative.
   *
   * A price report is a customer saying "you are more expensive than this shop
   * down the road", and it is perishable: the competitor's price is true this
   * week. Nothing told anyone it had arrived, so a report's whole value
   * depended on somebody opening the reports queue while it was still current.
   *
   * The numbers ARE the message here — the two prices and the gap between them
   * are what decides whether this is worth acting on, and none of them is
   * personal data. `seller_name` and the free-text note are NOT included: the
   * note is customer prose and the seller name is unvalidated text that would
   * be pasted straight into a group. The report id opens all of it.
   */
  announceAfterResponse(
    c,
    'report',
    `❗ Price report ${id}` +
      `\nProduct: ${productId}` +
      `\nSeen at: ${priceIqd.toLocaleString()} IQD` +
      `\nOurs: ${ourPrice.toLocaleString()} IQD` +
      (url ? '\nA link was provided' : '') +
      reportAdminLink(c.env, id)
  );

  return c.json({
    success: true,
    report: {
      id,
      product_id: productId,
      price_iqd: priceIqd,
      our_price_iqd: ourPrice,
      state: 'new' as ReportState,
    },
    /**
     * WHAT WE ACTUALLY PROMISE. The shop will look. Nothing here says the
     * price will be matched — see the module note — and the second sentence
     * is the honest reason the two figures can differ, so the customer is not
     * left to assume we are simply more expensive.
     */
    message:
      'وصلنا بلاغك، شكراً. راح نطّلع على السعر ونقارنه — وانتبه أن أسعارنا تشمل الضمان والدعم المحلي. / ' +
      'Thank you — we have your report and the shop will look at this price. Note that our prices include our own warranty and local support.',
  });
});

// -------------------------------------------------------------- the owner

interface AdminReportRow {
  id: string;
  product_id: string;
  price_iqd: number;
  our_price_iqd: number;
  seller_name: string;
  url: string;
  note: string;
  state: string;
  admin_note: string;
  reviewed_by: string;
  reviewed_at: string;
  created_at: string;
  product_name: string | null;
  product_name_ar: string | null;
  product_slug: string | null;
  product_status: string | null;
  product_image: string | null;
  product_stock: number | null;
  product_price_now: number | null;
  reporter_id: string;
  reporter_name: string | null;
  reporter_username: string | null;
  reporter_reports: number | null;
  reviewer_name: string | null;
  reviewer_username: string | null;
}

/**
 * The gap, in dinars and per cent, computed HERE rather than in the browser.
 *
 * It is the column the list is read by, so it has to mean the same thing on
 * the screen, in an export and in anything that later counts it. Positive
 * means we are more expensive — the only direction that is worth acting on.
 *
 * The per cent is null, never 0, when our frozen price was zero: a product
 * priced at 0 is «السعر عند الطلب», and dividing by it would print `Infinity`
 * or a confident-looking 100% at the top of the owner's sorted list.
 */
function gapOf(ourPrice: number, theirPrice: number): { iqd: number; percent: number | null } {
  const iqd = ourPrice - theirPrice;
  return { iqd, percent: ourPrice > 0 ? Math.round((iqd / ourPrice) * 1000) / 10 : null };
}

/** The list's orders (admin redesign 2026-12-14): newest, oldest, widest gap in per cent, in dinars. */
const REPORT_SORTS = ['new', 'old', 'gap_pct', 'gap_iqd'] as const;
const ORDER_BY: Record<(typeof REPORT_SORTS)[number], string> = {
  new: 'r.created_at DESC, r.id DESC',
  old: 'r.created_at ASC, r.id ASC',
  // A zero frozen price has no per cent (gapOf): it sorts last, never first.
  gap_pct: 'CASE WHEN r.our_price_iqd > 0 THEN (r.our_price_iqd - r.price_iqd) * 1.0 / r.our_price_iqd END DESC, r.created_at DESC',
  gap_iqd: '(r.our_price_iqd - r.price_iqd) DESC, r.created_at DESC',
};

/** `LIKE` text with its own wildcards taken literally (ESCAPE '\'), capped to D1's 50-byte pattern limit. */
const likeText = (q: string) => likePattern(q);

/**
 * The product's units on hand, at the level its `inventory_mode` makes authoritative
 * (worker/lib/importStock.ts TRACKED_STOCK_SQL's levels): NULL when any row a sale can reach is
 * untracked — «غير متتبَّع», never a number that is only part of the truth. A count only, never a cost.
 */
const STOCK_SQL = `CASE p.inventory_mode
  WHEN 'BASE' THEN p.stock
  WHEN 'VARIANT_COMBINATION' THEN (SELECT CASE WHEN COUNT(*) = 0 OR SUM(stock IS NULL) > 0 THEN NULL ELSE SUM(stock) END
      FROM product_variants WHERE product_id = p.id AND active = 1)
  WHEN 'COLOR' THEN (SELECT CASE WHEN COUNT(*) = 0 OR SUM(stock IS NULL) > 0 THEN NULL ELSE SUM(stock) END
      FROM product_colors WHERE product_id = p.id AND active = 1)
  WHEN 'OPTION' THEN (SELECT MAX(t) FROM (SELECT CASE WHEN SUM(v.stock IS NULL) > 0 THEN NULL ELSE SUM(v.stock) END AS t
      FROM product_option_groups g JOIN product_option_values v ON v.group_id = g.id AND v.active = 1
      WHERE g.product_id = p.id AND g.active = 1 GROUP BY g.id))
  ELSE p.stock END`;

/**
 * GET /api/admin/price-reports?state=&product=&limit=&q=&sort=&min_gap=&since=&id=
 *
 * The row carries everything the decision needs, so the owner never has to
 * open a product to act on a line: what it is, what WE charged when the report
 * was filed, what we charge now, what they charge, the gap both ways, who sold
 * it, the link, who said so and when — and who decided, by name.
 *
 * `product_price_now` sits beside the frozen `our_price_iqd` deliberately. The
 * two being different is the most useful thing on the screen — it means the
 * price already moved since the report, and the gap on the row is history.
 *
 * The admin redesign (2026-12-14) adds, all optional and backward compatible:
 *   `q`        the report id (the Telegram message carries it), product, seller or reporter;
 *   `sort`     new · old · gap_pct · gap_iqd (on the server, so it holds past 200 rows);
 *   `min_gap`  our price above theirs by at least this many per cent;
 *   `since`    filed in the last N days;
 *   `id`       one report (the deep link `?tab=price_reports&report=<id>`);
 *   `counts`   per state under the same filters (the status tabs), and per row the product's
 *              picture, status and units on hand, the reporter's report count and the reviewer's name.
 * No cost and no margin, ever: every admin — assistants too — reaches this route
 * (tests/routeClass/catalogue.ts 'op').
 */
adminPriceReportRoutes.get('/', async (c) => {
  const state = c.req.query('state');
  const productId = str(c.req.query('product'), 'product', { max: 60, required: false });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 200, def: 100 });
  const q = str(c.req.query('q'), 'q', { max: 80, required: false }).trim();
  const sortKey = c.req.query('sort') ? oneOf(c.req.query('sort'), 'sort', REPORT_SORTS) : 'new';
  const orderBy = pickFrom(ORDER_BY, sortKey, ORDER_BY.new);
  const minGap = int(c.req.query('min_gap'), 'min_gap', { min: 0, max: 100, def: 0 });
  const sinceDays = int(c.req.query('since'), 'since', { min: 0, max: 3650, def: 0 });
  const reportId = str(c.req.query('id'), 'id', { max: 60, required: false });

  // Everything but the state: the status tabs count under the same search and filters.
  const where: string[] = [];
  const binds: unknown[] = [];
  if (reportId) {
    where.push('r.id = ?');
    binds.push(reportId);
  }
  if (productId) {
    where.push('r.product_id = ?');
    binds.push(productId);
  }
  if (q) {
    where.push(
      `(r.id LIKE ? ESCAPE '\\' OR r.product_id LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\' OR p.name_ar LIKE ? ESCAPE '\\'
        OR r.seller_name LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')`
    );
    binds.push(...Array.from({ length: 7 }, () => likeText(q)));
  }
  if (minGap > 0) {
    where.push('r.our_price_iqd > 0 AND (r.our_price_iqd - r.price_iqd) * 100.0 / r.our_price_iqd >= ?');
    binds.push(minGap);
  }
  if (sinceDays > 0) {
    where.push('r.created_at >= ?');
    binds.push(new Date(Date.now() - sinceDays * 86_400_000).toISOString());
  }
  const rest = [...where];
  const restBinds = [...binds];
  if (state && state !== 'all') {
    where.push('r.state = ?');
    binds.push(oneOf(state, 'state', REPORT_STATES));
  }
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const restFilter = rest.length ? `WHERE ${rest.join(' AND ')}` : '';
  // «السعر الآن»: NULL on a database before 0189.
  const nowSql = (await pricingV2Installed(c.env.DB)) ? priceNowSql('r.product_id') : 'NULL';
  const joins = `FROM price_reports r
       LEFT JOIN products p ON p.id = r.product_id
       LEFT JOIN users u ON u.id = r.user_id`;

  /**
   * LEFT JOINs, not JOINs. Both foreign keys cascade, so a missing product or
   * a missing user should be impossible — and a list that silently drops rows
   * when the impossible happens is a list that under-reports without saying so.
   * The row still carries its own frozen figures, which is the whole point of
   * freezing them.
   */
  const [{ results }, counted] = await Promise.all([
    c.env.DB.prepare(
      `SELECT r.id, r.product_id, r.price_iqd, r.our_price_iqd, r.seller_name, r.url, r.note,
              r.state, r.admin_note, r.reviewed_by, r.reviewed_at, r.created_at,
              p.name AS product_name, p.name_ar AS product_name_ar, p.slug AS product_slug, p.status AS product_status,
              (SELECT i.url FROM product_images i WHERE i.product_id = r.product_id AND i.quarantined = 0
                ORDER BY i.is_primary DESC, i.sort_order, i.id LIMIT 1) AS product_image,
              ${STOCK_SQL} AS product_stock,
              ${nowSql} AS product_price_now,
              r.user_id AS reporter_id, u.name AS reporter_name, u.username AS reporter_username,
              (SELECT COUNT(*) FROM price_reports o WHERE o.user_id = r.user_id) AS reporter_reports,
              rv.name AS reviewer_name, rv.username AS reviewer_username
         ${joins}
         LEFT JOIN users rv ON rv.id = NULLIF(r.reviewed_by, '')
         ${filter}
        ORDER BY ${orderBy}
        LIMIT ?`
    )
      .bind(...binds, limit)
      .all<AdminReportRow>(),
    c.env.DB.prepare(`SELECT r.state AS state, COUNT(*) AS n ${joins} ${restFilter} GROUP BY r.state`)
      .bind(...restBinds)
      .all<{ state: string; n: number }>(),
  ]);

  const counts: Record<ReportState | 'all', number> = { new: 0, reviewed: 0, actioned: 0, rejected: 0, all: 0 };
  for (const r of counted.results ?? []) {
    const n = Number(r.n) || 0;
    if ((REPORT_STATES as readonly string[]).includes(r.state)) counts[r.state as ReportState] += n;
    counts.all += n;
  }

  return c.json({
    success: true,
    states: REPORT_STATES,
    counts,
    reports: (results ?? []).map((r) => {
      const gap = gapOf(Number(r.our_price_iqd) || 0, Number(r.price_iqd) || 0);
      return {
        id: r.id,
        product: {
          id: r.product_id,
          slug: r.product_slug,
          name_ar: r.product_name_ar || r.product_name || '',
          name_en: r.product_name || r.product_name_ar || '',
          price_now_iqd: r.product_price_now === null ? null : Number(r.product_price_now),
          status: r.product_status,
          image: r.product_image || null,
          stock: r.product_stock === null || r.product_stock === undefined ? null : Number(r.product_stock),
        },
        our_price_iqd: Number(r.our_price_iqd) || 0,
        their_price_iqd: Number(r.price_iqd) || 0,
        gap_iqd: gap.iqd,
        gap_percent: gap.percent,
        seller_name: r.seller_name,
        // A string, on purpose. See the module note: nothing follows it.
        url: r.url,
        note: r.note,
        state: r.state,
        admin_note: r.admin_note,
        reviewed_by: r.reviewed_by || null,
        reviewed_by_name: r.reviewed_by ? r.reviewer_name || r.reviewer_username || null : null,
        reviewed_at: r.reviewed_at || null,
        reported_by: {
          id: r.reporter_id,
          name: r.reporter_name || '',
          username: r.reporter_username || '',
          reports: Number(r.reporter_reports) || 0,
        },
        created_at: r.created_at,
      };
    }),
  });
});

/**
 * GET /api/admin/price-reports/badge — the sidebar's count of reports nobody has looked at yet
 * (any admin; the services badge's shape, worker/routes/myServices.ts). A count only.
 */
adminPriceReportRoutes.get('/badge', async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM price_reports WHERE state = 'new'").first<{ n: number }>();
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, new: Number(row?.n) || 0 });
});

/**
 * «نتيجة بلاغك عن السعر» — tell the customer, AFTER the response (owner decision 2026-12-15). The staff action
 * has committed; `notifyPriceReportDecisions` cannot throw, and with no ExecutionContext (a test harness) the
 * promise still runs — it is simply not kept alive by anything.
 */
function tellCustomersAfterResponse(c: { env: Env }, decided: DecidedReport[]): void {
  if (!decided.length) return;
  const work = notifyPriceReportDecisions(c.env, decided);
  try {
    const ctx = (c as { executionCtx?: ExecutionContext }).executionCtx;
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
  } catch {
    // No ExecutionContext on this path: the notice is already in flight and cannot reject.
  }
}

interface ReportStamp {
  id: string;
  state: string;
  admin_note: string;
  reviewed_by: string;
  reviewed_at: string;
}

const refusedChanged = () =>
  conflict(
    'هذا البلاغ تغيّر للتو من شخص آخر. حدّث الصفحة. / Someone else just changed this report. Refresh and look again.',
    'REPORT_CHANGED'
  );

/**
 * ONE DECISION, WON ONCE. The UPDATE is conditional on the state this request read, so of two taps (or two
 * staff) racing the same report exactly one moves it; the other finds the state already moved. That winner —
 * and only a winner that really CHANGED the state to a decision — is what the customer hears about
 * (`decided`). A same-state save (re-wording a reject) re-signs the decision as before but is not news.
 */
async function decideOne(
  db: D1Database,
  adminId: string,
  existing: ReportStamp,
  state: ReportState,
  adminNote: string,
  at: string
): Promise<{ report: { id: string; state: string; admin_note: string; reviewed_by: string | null; reviewed_at: string | null }; decided: DecidedReport | null }> {
  /**
   * Moving BACK to 'new' clears the review stamp rather than leaving a name
   * and a date on a report nobody has looked at. The alternative is a queue
   * whose «الجديدة» filter shows rows that claim to have been reviewed.
   */
  const reviewed = state === 'new' ? { by: '', at: '' } : { by: adminId, at };
  const res = await db
    .prepare('UPDATE price_reports SET state = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND state = ?')
    .bind(state, adminNote, reviewed.by, reviewed.at, existing.id, existing.state)
    .run();
  if (!res.meta.changes) {
    // Lost the race. When the winner made the very same decision this is a double tap: answer with the row as
    // it stands, and tell nobody again. A different decision is refused — never silently overwritten.
    const now = await db
      .prepare('SELECT id, state, admin_note, reviewed_by, reviewed_at FROM price_reports WHERE id = ?')
      .bind(existing.id)
      .first<ReportStamp>();
    if (!now) throw notFound('Price report not found');
    if (now.state !== state) throw refusedChanged();
    return {
      report: { id: now.id, state: now.state, admin_note: now.admin_note, reviewed_by: now.reviewed_by || null, reviewed_at: now.reviewed_at || null },
      decided: null,
    };
  }
  await audit(db, adminId, 'price_report.update', existing.id, { from: existing.state, to: state });
  const changed = existing.state !== state && isDecidedState(state);
  return {
    report: { id: existing.id, state, admin_note: adminNote, reviewed_by: reviewed.by || null, reviewed_at: reviewed.at || null },
    decided: changed ? { id: existing.id, state: state as DecidedReport['state'], at } : null,
  };
}

/**
 * PATCH /api/admin/price-reports/:id — the owner's decision.
 *
 * `reviewed_by` and `reviewed_at` come from the SESSION and the clock, never
 * from the body: they are the record of who decided, and a field a caller can
 * set is not a record of anything. Audited for the same reason — «rejected» on
 * a report claiming we are 40% over is a judgement somebody should be able to
 * ask about later.
 *
 * A decision (reviewed / actioned / rejected) that changed the state tells the customer, once, after the
 * response (worker/lib/priceReportNotify.ts). Reopening («new») and saving a note tell nobody.
 */
adminPriceReportRoutes.patch('/:id', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  // No `state` = «حفظ الملاحظة» (admin redesign 2026-12-14): the note alone, the state and the
  // review stamp untouched — saving a note is not a decision and must not re-sign one.
  const noteOnly = body.state === undefined;
  const state = noteOnly ? null : oneOf(body.state, 'state', REPORT_STATES);
  const adminNote = str(body.adminNote, 'adminNote', { max: MAX_NOTE, required: false });

  const existing = await c.env.DB.prepare('SELECT id, state, admin_note, reviewed_by, reviewed_at FROM price_reports WHERE id = ?')
    .bind(id)
    .first<ReportStamp>();
  if (!existing) throw notFound('Price report not found');

  if (state === null) {
    await c.env.DB.prepare('UPDATE price_reports SET admin_note = ? WHERE id = ?').bind(adminNote, id).run();
    await audit(c.env.DB, admin.id, 'price_report.update', id, { from: existing.state, to: existing.state, note_only: true });
    return c.json({
      success: true,
      report: {
        id,
        state: existing.state,
        admin_note: adminNote,
        reviewed_by: existing.reviewed_by || null,
        reviewed_at: existing.reviewed_at || null,
      },
    });
  }

  const { report, decided } = await decideOne(c.env.DB, admin.id, existing, state, adminNote, nowIso());
  if (decided) tellCustomersAfterResponse(c, [decided]);
  return c.json({ success: true, report });
});

/** The most reports one bulk decision may carry (the screen selects from a list of at most 200). */
const MAX_BULK = 100;

/**
 * POST /api/admin/price-reports/bulk — `{ ids, state, adminNote }`: one decision over several reports
 * (admin redesign round 2). Each report is decided exactly as PATCH decides it (the same conditional
 * write, audited one by one); the answer says, per report, whether it was saved. The customers are told
 * once each: several reports of one customer in one bulk decision are ONE notice.
 */
adminPriceReportRoutes.post('/bulk', async (c) => {
  const admin = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > MAX_BULK) {
    throw badRequest(`ids must list 1 to ${MAX_BULK} reports`, 'REPORT_BULK_IDS');
  }
  const ids = [...new Set(body.ids.map((v) => str(v, 'id', { min: 1, max: 60 })))];
  const state = oneOf(body.state, 'state', REPORT_STATES);
  const adminNote = str(body.adminNote, 'adminNote', { max: MAX_NOTE, required: false });

  const { results } = await c.env.DB.prepare(
    'SELECT id, state, admin_note, reviewed_by, reviewed_at FROM price_reports WHERE id IN (SELECT value FROM json_each(?))'
  )
    .bind(JSON.stringify(ids))
    .all<ReportStamp>();
  const found = new Map((results ?? []).map((r) => [r.id, r]));

  const at = nowIso();
  const decided: DecidedReport[] = [];
  const out: Array<
    | { id: string; ok: true; report: Awaited<ReturnType<typeof decideOne>>['report'] }
    | { id: string; ok: false; code: string }
  > = [];
  for (const id of ids) {
    const existing = found.get(id);
    if (!existing) {
      out.push({ id, ok: false, code: 'NOT_FOUND' });
      continue;
    }
    try {
      const r = await decideOne(c.env.DB, admin.id, existing, state, adminNote, at);
      if (r.decided) decided.push(r.decided);
      out.push({ id, ok: true, report: r.report });
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : 'FAILED';
      out.push({ id, ok: false, code });
    }
  }
  tellCustomersAfterResponse(c, decided);
  return c.json({ success: true, results: out, saved: out.filter((r) => r.ok).length });
});
