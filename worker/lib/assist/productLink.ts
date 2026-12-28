/**
 * A pasted product page is a catalogue question. The link, its title and the
 * customer's caption are search hints only. Prices, stock, links and pictures
 * come exclusively from our storefront cards for this viewer.
 */
import { extractIdentifiers } from '../search/identifiers';
import { isKitNumber } from '../search/kitNumbers';
import { stripWords } from '../assistantNlu';
import { guardedFetchBytes } from '../fetchGuard';
import { displayHost, LINK_PAGE_MAX_BYTES, LINK_PARSE_BYTES, LINK_URL_MAX, normalizeLinkUrl, parseOpenGraph } from '../linkCards';
import { isVendorHost } from '../pageImages';
import { callTool } from './registry';
import { listedSelection, type CatalogItem } from './tools/catalog';
import type { AssistReply, CardRenderer, Viewer } from './types';
import { FILLERS } from './understand/lexicon';
import { rewriteSpokenModels } from './understand/models';

const words = {
  ar: {
    local: 'هذا المنتج في متجرنا.',
    similar: 'هذه أقرب النتائج في متجرنا. تأكد من الموديل والخيارات في صفحة المنتج.',
    unclear: 'ما قدرت أحدد المنتج من الرابط. أرسل صورة المنتج أو اكتب اسمه أو رقم الموديل حتى أبحث عنه في متجرنا.',
    missing: 'ما لقيت تطابق واضح في متجرنا. أرسل صورة المنتج أو رقم الموديل حتى أبحث بدقة أكبر.',
  },
  en: {
    local: 'Here is the product in our shop.',
    similar: 'These are the closest results in our shop. Check the model and options on the product page.',
    unclear: 'I couldn’t identify the product from this link. Send a photo, product name or model number so I can search our shop.',
    missing: 'I couldn’t find a clear match in our shop. Send a product photo or model number to narrow it down.',
  },
  ckb: {
    local: 'ئەمە بەرهەمەکەیە لە فرۆشگاکەمان.',
    similar: 'ئەمانە نزیکترین ئەنجامەکانن لە فرۆشگاکەمان. مۆدێل و هەڵبژاردەکان لە لاپەڕەی بەرهەمەکە بپشکنە.',
    unclear: 'نەمتوانی لە بەستەرەکەوە بەرهەمەکە بناسمەوە. وێنە، ناو یان ژمارەی مۆدێلەکە بنێرە تا لە فرۆشگاکەمان بگەڕێم.',
    missing: 'لە فرۆشگاکەمان هاوشێوەیەکی ڕوونم نەدۆزییەوە. وێنە یان ژمارەی مۆدێلەکە بنێرە تا وردتر بگەڕێم.',
  },
};

const LINK = /https?:\/\/[^\s<>"«»؟،؛]+|(?<![\w@./-])(?:[a-z\d-]+\.)+[a-z]{2,24}\/[^\s<>"«»؟،؛]+/i;
const GENERIC_PAGE = /^(?:[a-z]|en|us|ar|en-us|store|shop|shopify|dp|gp|detail|items?|products?|products?[-_]detail|listing|index|view|search|share|collections?|category|pages?|order|cart|login|ref=.*|\d+|[a-f\d]{16,}|b0[\da-z]{8})$/i;

function productName(value: string): string {
  // Preserve the option suffix before replacing word separators in a URL.
  const kit = extractIdentifiers(value.slice(0, 256)).codes.find((code) => isKitNumber(code.text));
  if (kit) return kit.text;
  // Discard navigation and advertising words without losing "A1 Mini" or a nozzle size.
  const name = value
    .split(/[|｜]|[,،]\s+|\s[-–—]\s(?:bambu|amazon|creality|snapmaker|official|shop|store)/i)[0]
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    // Marketplace titles put the store or printer features around the actual model.
    .replace(/\b(?:multi[ -]?colo(?:u)?r|high speed|auto(?:matic)? bed level(?:ing|ling)|fully automatic|free shipping|in stock)\b/gi, ' ')
    .replace(/(?:拓竹|多色|高速|3[Dd]打印机|官方旗舰店|天猫|淘宝)/g, ' ')
    .replace(/\b(?:bambu\s*lab|amazon\.?com|3d printers?|official|store|series|shop|with|for|buy|online)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  return name.length >= 2 && /\p{L}/u.test(name) && !GENERIC_PAGE.test(name) ? name.slice(0, 99) : '';
}

function pathName(url: URL): string {
  for (const segment of url.pathname.split('/').reverse().slice(0, 5)) {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { continue; }
    const part = decoded.replace(/\.(?:aspx?|php|html?|jpe?g|png|webp)$/i, '');
    if (!part || GENERIC_PAGE.test(part)) continue;
    // Short link tokens carry no model information.
    if (['e.tb.cn', 's.click.aliexpress.com', 'a.co'].includes(displayHost(url.hostname))) return '';
    // Keep common part-code punctuation for the exact identifier lane.
    if (isKitNumber(part) || /^[a-z]{2,5}-\d{3,6}$/i.test(part)) return part;
    const name = productName(part);
    if (name) return name;
  }
  return '';
}

// Only known product page routes can be read. The same guard applies to each
// redirect, and the original tracking, session and referral fields stay local.
function shopPage(url: URL): boolean {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  const host = displayHost(url.hostname);
  const path = url.pathname;
  if (isVendorHost(host) || host === 'store.snapmaker.com') return /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products?\/[^/]+\/?$/i.test(path);
  if (host === 'item.taobao.com' || host === 'detail.tmall.com') return path === '/item.htm' && /^\d+$/.test(url.searchParams.get('id') ?? '');
  if (host === 'e.tb.cn') return /^\/h\.[\w-]{4,40}\/?$/.test(path);
  if (host === 's.click.aliexpress.com') return /^\/e\/_[\w-]{4,40}\/?$/.test(path);
  if (host === 'aliexpress.com' || host === 'm.aliexpress.com') return /^\/item\/\d+\.html$/.test(path);
  if (host === 'a.co') return /^\/d\/[\w-]+$/.test(path);
  return /^(?:smile\.)?amazon\.(?:com|ae|sa|de|co\.uk)$/.test(host) && /^\/(?:[^/]+\/)?(?:dp|gp\/product)\/[a-z\d]{10}(?:\/|$)/i.test(path);
}

async function pageName(url: URL): Promise<string> {
  if (!shopPage(url)) return '';
  const target = new URL(url.origin + url.pathname);
  const id = url.searchParams.get('id');
  if (id && /^\d{1,32}$/.test(id)) target.searchParams.set('id', id);
  try {
    const page = await guardedFetchBytes(target.href, {
      allowUrl: shopPage, maxBytes: LINK_PAGE_MAX_BYTES, timeoutMs: 2500, maxRedirects: 2,
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
    if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(page.response.headers.get('content-type') ?? '')) return '';
    const { title } = parseOpenGraph(page.bytes.subarray(0, LINK_PARSE_BYTES), page.url);
    return productName(title) || pathName(new URL(page.url));
  } catch {
    return '';
  }
}

export async function searchProductLink(db: D1Database, viewer: Viewer, text: string, renderer: CardRenderer): Promise<AssistReply | null> {
  const match = LINK.exec(text);
  if (!match) return null;
  const t = words[viewer.locale];
  const reply = (message: string, items: CatalogItem[] = []): AssistReply => ({
    intent: 'product_search', text: message,
    ...(items.length ? { cards: items.map((item) => renderer.card(viewer.locale, item.card, item.row, item.matched)) } : {}),
  });
  const raw = match[0].replace(/[.,!;:?)\]}]+$/, '');
  let url: URL;
  try {
    const href = /^https?:/i.test(raw) ? raw : `https://${raw}`;
    // An overlong advertising query should not hide a usable product slug.
    url = normalizeLinkUrl(href.length > LINK_URL_MAX ? href.split(/[?#]/, 1)[0] : href);
  } catch { return reply(t.unclear); }

  const captionText = text.replace(match[0], ' ');
  const code = ['sku', 'mpn', 'ean', 'gtin', 'part_code', 'code']
    .map((k) => url.searchParams.get(k))
    .find((v) => v && (/^[a-z\d٠-٩۰-۹ _-]{3,64}$/i.test(v) || (v.length <= 20 && isKitNumber(v))))
    ?? extractIdentifiers(captionText).codes.find((c) => c.reportable && /^[A-Z]{2,6}\d{3,8}[A-Z]?$/.test(c.key))?.text;
  if (displayHost(url.hostname) === 'levonis-iq.com') {
    const slug = /^\/(?:product|bundles)\/([\w-]+)\/?$/i.exec(url.pathname)?.[1];
    if (slug) {
      // A stale or hidden local listing must not be replaced with a near match.
      const row = await db.prepare('SELECT id FROM products WHERE slug = ? OR (id = ? AND (slug IS NULL OR slug = ?)) LIMIT 1')
        .bind(slug, slug, '').first<{ id: string }>();
      const found = row && await callTool('catalog.byIds', db, viewer, { ids: [row.id] });
      if (!found?.ok || !found.data.length) return reply(t.missing);
      const item = found.data[0];
      let matched = listedSelection(item, url.searchParams.get('v'));
      if (code && !matched) {
        const sku = await callTool('catalog.search', db, viewer, { text: code, limit: 5, strong: true });
        if (sku.ok) matched = sku.data.items.find((product) => product.id === item.id)?.matched;
      }
      return reply(t.local, [{ ...item, matched }]);
    }
    if (!url.searchParams.has('q') && !url.searchParams.has('search')) return null;
  }

  const tried = new Set<string>();
  const search = async (q: string) => {
    if (!q || tried.has(q.toLowerCase())) return null;
    tried.add(q.toLowerCase());
    const found = await callTool('catalog.search', db, viewer, { text: q, limit: 5, strong: true });
    return found.ok && found.data.items.length ? reply(t.similar, found.data.items) : null;
  };
  const title = ['title', 'product_name', 'name', 'model', 'q', 'search', 'keyword'].map((k) => url.searchParams.get(k)).find(Boolean);
  const fromUrl = (await search(code || '')) ?? (await search(productName(title || ''))) ?? (await search(pathName(url)));
  if (fromUrl) return fromUrl;

  // A marketplace ID can be opaque even though the user named the product beside it.
  // Keep the part/material, too. "P1S hotend" must not become a search for a printer.
  const caption = stripWords(rewriteSpokenModels(captionText), [
    ...FILLERS, 'نفس', 'مثل', 'هذاك', 'هذي', 'الرابط', 'المنتج', 'same', 'similar', 'like', 'link', 'وەک', 'هەمان',
  ]);
  const named = await search(productName(caption));
  if (named) return named;
  const fromPage = await search(await pageName(url));
  return fromPage ?? reply(tried.size ? t.missing : t.unclear);
}
