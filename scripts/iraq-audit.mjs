/** Read-only audit. Run once against an authorized origin. At most two product reads in flight. */
import { pathToFileURL } from 'node:url';
import { parse } from './iraq-report.mjs';
const checks = [
  '/',
  '/products',
  '/categories',
  '/categories/printers',
  '/categories/printing-materials/fdm-materials',
  '/compare',
  '/iraq/catalog?page=2',
  '/iraq/brand/bambu-lab',
  '/iraq/printers',
  '/iraq/filament',
  '/product/refurbished-a1',
  '/product/levonis-invalid-check-63416',
];
const references = [
  '/product/snapmaker-u1?v=o%3Au1',
  '/product/esun-pla-plus?v=o%3A05b08a71-c3a4-4234-8fb3-76554d1767a6%7Cc%3A47e60fe2-3239-4f3f-846b-bcd0377a5070',
];
export function inspect(text) {
  const graph = [...text.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].flatMap((m) => {
    const d = JSON.parse(m[1]);
    return d['@graph'] || [d];
  });
  return {
    h1: (text.match(/<h1\b/gi) || []).length,
    title: (text.match(/<title>/gi) || []).length,
    canon: [...text.matchAll(/<link[^>]*rel="canonical"[^>]*href="([^"]+)"/gi)].map((m) => m[1].replaceAll('&amp;', '&')),
    links: [...text.matchAll(/<a\b[^>]*href="([^"]+)"/gi)].map((m) => m[1].replaceAll('&amp;', '&')),
    selection: /data-selection="([^"]*)"/.exec(text)?.[1],
    amount: Number(/data-amount="(\d+)"/.exec(text)?.[1]) || null,
    offers: graph.flatMap((g) => g.hasVariant || [g]).flatMap((g) => g.offers || []),
    excluded: /<meta[^>]*name="robots"[^>]*(?:noindex|nosnippet)/i.test(text),
  };
}

export async function audit(origin, full = false) {
  const blockers = [],
    responses = [],
    ids = new Map(),
    urls = new Set(),
    maps = new Set(),
    links = new Set(),
    exports = new Map();
  const note = (url, reason, id) => blockers.push({ url, id, reason });
  let checked = 0,
    directProducts = 0,
    selections = 0,
    buyable = 0;
  const uncertain = [];
  async function get(path, lang = 'ar') {
    const u = new URL(path, origin);
    if (u.origin !== origin) throw Error('Refused cross-origin crawl');
    const start = performance.now();
    const res = await fetch(u, {
      redirect: 'manual',
      headers: { 'Accept-Language': lang, ...(lang !== 'ar' ? { Cookie: 'lv_lang=' + lang } : {}) },
      signal: AbortSignal.timeout(30000),
    });
    responses.push({
      url: u.href,
      lang,
      status: res.status,
      redirect: res.headers.get('location'),
      robots: res.headers.get('x-robots-tag'),
      ttfb: Math.round(performance.now() - start),
      cache: res.headers.get('cf-cache-status'),
      age: res.headers.get('age'),
    });
    if (res.status === 429 || res.status === 403) throw Error('Access restricted at ' + u.pathname);
    if (path.endsWith('invalid-check-63416')) {
      if (![404, 410].includes(res.status)) note(u.href, 'soft 404');
    } else if (!res.ok || (/noindex|nosnippet/i.test(res.headers.get('x-robots-tag') || '') && !path.includes('offers.json')))
      note(u.href, 'HTTP or robots');
    return res.text();
  }
  function document(path, html, id) {
    const url = new URL(path, origin),
      p = inspect(html);
    if (p.h1 !== 1 || p.title !== 1 || p.excluded || !p.links.length) note(path, 'initial body, title or directives', id);
    if (p.canon.length !== 1 || p.canon[0] !== origin + url.pathname + (url.pathname.startsWith('/iraq/') ? url.search : ''))
      note(path, 'canonical', id);
    if (/"(?:cost_iqd|supplier_cost_amount|stock_reserved|commission_iqd|pro_price_iqd|membership_prices)"\s*:/.test(html))
      note(path, 'private projection', id);
    return p;
  }
  try {
    const robots = await get('/robots.txt');
    if (!robots.includes(origin + '/sitemap.xml')) note('/robots.txt', 'missing sitemap');
    await get('/llms.txt');
    const locations = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replaceAll('&amp;', '&'));
    const root = await get('/sitemap.xml');
    const docs = [];
    if (root.includes('<sitemapindex')) for (const path of locations(root)) docs.push(await get(path));
    else docs.push(root);
    for (const xml of docs)
      for (const u of locations(xml)) {
        if (maps.has(u) || !u.startsWith(origin + '/')) note(u, 'duplicate or foreign sitemap entry');
        maps.add(u);
      }
    for (let n = 0; n < 500; n++) {
      const page = JSON.parse(await get('/api/products?limit=50&offset=' + n * 50)).products;
      for (const p of page) {
        if (p.composition) continue;
        const url = origin + '/product/' + encodeURIComponent(p.slug);
        if (ids.has(p.id) || urls.has(url)) note(url, 'duplicate public identity', p.id);
        ids.set(p.id, url);
        urls.add(url);
        if (!maps.has(url)) note(url, 'missing sitemap', p.id);
      }
      if (page.length < 50) break;
      if (n === 499) note('/api/products', 'paging guard');
    }
    const csv = parse(await get('/api/products/price-feed.csv'));
    const feed = new Set(csv.map((r) => r['الرابط']));
    for (const [id, u] of ids) if (!feed.has(u)) note(u, 'missing price feed', id);
    for (const u of maps) if (u.includes('/product/') && !urls.has(u)) note(u, 'catalog mismatch');
    for (const path of checks) {
      const html = await get(path);
      if (!path.endsWith('63416')) document(path, html);
    }
    for (const path of references) for (const lang of ['ar', 'ar', 'en', 'ckb']) document(path, await get(path, lang), null);
    if (full) {
      for (let n = 1; n <= Math.ceil(ids.size / 24); n++) {
        const suffix = n === 1 ? '' : '?page=' + n;
        const listing = inspect(await get('/iraq/catalog' + suffix));
        if (n < Math.ceil(ids.size / 24) && !listing.links.includes('/iraq/catalog?page=' + (n + 1)))
          note(suffix, 'broken pagination');
        for (const u of listing.links) links.add(new URL(u, origin).href);
        const data = JSON.parse(await get('/iraq/offers.json' + suffix));
        for (const p of data.products) {
          if (exports.has(p.id) || p.url !== ids.get(p.id)) note(p.url, 'duplicate or unmatched export', p.id);
          exports.set(p.id, p);
        }
      }
      const entries = [...ids];
      async function verify([id, u]) {
        if (!links.has(u)) note(u, 'orphan', id);
        if (!exports.has(id)) note(u, 'missing export', id);
        const html = await get(u);
        const page = document(u, html, id);
        checked++;
        const product = exports.get(id);
        for (const offer of page.offers) {
          const row = product?.selections.find((s) => s.url === offer.url);
          if (!row?.buyable || row.price !== offer.price || offer.priceCurrency !== 'IQD' || !(offer.price > 0))
            note(u, 'offer mismatch', id);
        }
        if (!product) return;
        if (product.overflow || !product.selections.length)
          uncertain.push({ id, url: u, reason: product.overflow ? 'variant limit' : 'manual configuration or no choices' });
        const available = product.selections.filter((s) => s.buyable);
        if (available.length) directProducts++;
        if (new Set(product.selections.map((s) => s.id)).size !== product.selections.length) note(u, 'duplicate variant ID', id);
        for (const choice of product.selections) {
          if (!page.links.includes(choice.url)) note(u, 'missing selection link ' + choice.id, id);
          if (
            choice.buyable !== Boolean(choice.price > 0) ||
            choice.buyable !== (choice.mode === 'direct_sale') ||
            product.currency !== 'IQD' ||
            product.seller !== 'LEVONIS'
          )
            note(u, 'invalid public choice ' + choice.id, id);
        }
        const selected = product.selections.find((s) => s.key === page.selection);
        if (selected?.buyable && !page.offers.some((o) => o.url === selected.url && o.price === page.amount))
          note(u, 'missing selected offer', id);
        if (page.amount !== (selected?.price ?? null)) note(u, 'guest amount mismatch', id);
        selections += product.selections.length;
        buyable += available.length;
      }
      for (let i = 0; i < entries.length; i += 2) {
        await Promise.all(
          entries.slice(i, i + 2).map(async (entry) => {
            try {
              await verify(entry);
            } catch (e) {
              note(entry[1], e.message, entry[0]);
              if (e.message.startsWith('Access restricted')) throw e;
            }
          })
        );
        if (process.stderr.isTTY && i % 100 === 0)
          console.error('Checked ' + checked + ' product pages, ' + blockers.length + ' findings');
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    for (const path of references) {
      const p = document(path, await get(path));
      if (!p.offers.some((x) => x.url === origin + path && x.price > 0 && x.priceCurrency === 'IQD'))
        note(path, 'no matching positive reference Offer in initial structured data');
    }
  } catch (e) {
    note(origin, e.message);
  }
  return {
    at: new Date().toLocaleString('en-GB', { timeZone: 'Asia/Baghdad' }),
    origin,
    full,
    publicIds: ids.size,
    sitemapProducts: [...maps].filter((s) => s.includes('/product/')).length,
    offersChecked: exports.size,
    reconciled: full ? { checked, directProducts, selections, buyable, uncertain } : null,
    blockers,
    responses,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = new URL(process.argv[2] || 'https://levonis-iq.com').origin;
  const report = await audit(origin, process.argv.includes('--full'));
  console.log(JSON.stringify(report, null, 2));
  if (report.blockers.length) process.exitCode = 1;
}
