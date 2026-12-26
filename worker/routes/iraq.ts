import type { Context } from 'hono';
import type { AppContext } from '../lib/types';
import { POLICY_DOCUMENTS, getPolicyDocument } from '../lib/policies';
import { catalogIndexFor, catalogIdForRetiredSlug } from '../lib/catalogPresentation';
import { catalogSubtreeFilter } from '../lib/catalogMembership';
import { trustedOrigin } from '../lib/appOrigin';
import { homeLangFromCookie } from '../lib/homeOpeningStill';
import { IRAQ_GOVERNORATES } from '../lib/iraqGovernorates';
import { quoteShipping, type ShippingItem } from '../lib/shipping';
import { shippingConfigFrom, shippingFactsFrom } from './orders';
import { deliveryCharge } from '../lib/storeDelivery';
import { activeEvent, eventPerk } from '../lib/winterEvent';
import { getSetting } from '../lib/settings';
import { printerProductIds, productCatalogPlacements } from '../lib/printerIdentity';
import { ancestryFor, catalogAncestry } from '../lib/membershipBenefits';
import { listing } from '../lib/listing';
import { local, publicOffers, type Locale, type PublicProduct, type PublicSelection } from '../lib/publicOffers';
import { crumbs, describe, esc, link, money, nav, render, routes, shipping, words, type Page } from '../lib/discoveryHtml';

type Ctx = Context<AppContext>;
const size = 24;
const pathFor = (path: string, n: number) => (n === 1 ? path : path + '?page=' + n);
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const brandSql = `(SELECT COALESCE(NULLIF(b.name_en,''),b.name_ar) FROM brands b WHERE b.active=1 AND b.id=p.brand_id)`;

type DeliveryEstimate = (product: PublicProduct, selection: PublicSelection) => number | null;

async function shippingEstimate(
  db: D1Database,
  rows: Record<string, unknown>[],
  governorate: string,
  services: Map<string, ShippingItem['printer_service']>
): Promise<DeliveryEstimate> {
  const ids = rows.map((r) => String(r.id));
  const [policy, event, ancestry, placements, printers, shipping, methods] = await Promise.all([
    getSetting(db, 'deliveryPolicy'),
    activeEvent({ DB: db }),
    catalogAncestry(db),
    productCatalogPlacements(db, ids),
    printerProductIds(db, ids),
    getSetting(db, 'shippingPolicy'),
    getSetting(db, 'checkoutDeliveryMethods'),
  ]);
  const config = shippingConfigFrom(shipping);
  const standard = methods.find((m) => m.id === 'standard');
  if (!standard) return () => null;
  if (typeof standard.price_iqd === 'number' && standard.price_iqd >= 0) config.ordinary_iqd = standard.price_iqd;
  const items = new Map(
    rows.map((row) => {
      const id = String(row.id);
      const category_path = [
        ...(ancestryFor(ancestry, String(row.category_id || ''), String(row.sub_category_id || '')) ?? []),
        ...(placements.get(id) ?? []).flatMap((k) => ancestry.get(k) ?? [k]),
      ];
      const item: ShippingItem = {
        product_id: id,
        qty: 1,
        is_printer: printers.has(id),
        ...shippingFactsFrom(row.ops_policy, row),
        category_path,
      };
      const quote = deliveryCharge({ parts: [item], policy, governorate });
      return [id, quote.stopped_product_ids.length || quote.governorate_rule === 'stopped' ? null : item] as const;
    })
  );
  return (p, s) => {
    const item = items.get(p.id);
    if (!item || !s.price) return null;
    const quote = quoteShipping({
      items: [{ ...item, printer_service: services.get(s.url) }],
      deliveryMethod: 'standard',
      deliveryPolicy: policy,
      governorate,
      config,
      merchandiseIqd: s.price,
      tier: 'free',
      tierActive: false,
      atApprovedDefaultAddress: false,
      independentFreeDelivery: eventPerk(event, 'freeHomeDelivery') && s.price >= (event?.freeDeliveryMinIqd ?? 0),
    });
    return quote.needs_config.length ? null : quote.total_iqd;
  };
}

export async function readShelf(
  db: D1Database,
  page: number,
  lang: Locale,
  origin: string,
  section?: string,
  brand?: string,
  destination?: string
) {
  const policy = await listing(db);
  const filter = section ? catalogSubtreeFilter(section, 'p') : { sql: '1', params: [] };
  if (brand) {
    filter.sql += ' AND p.brand_id IN (SELECT id FROM brands WHERE active=1 AND slug=?)';
    filter.params.push(brand);
  }
  // The two QA families open their guides, independent of stock. Never order a page by a stale card price.
  const query = `SELECT p.*, ${policy.sellableFlag('p')} AS sellable_now, ${brandSql} AS public_brand
    FROM products p WHERE ${policy.visible('p')} AND COALESCE(p.composition,'')='' AND TRIM(p.slug)<>''
    AND ${filter.sql} ORDER BY ${section ? "p.slug IN ('snapmaker-u1','bambu-lab-a1','esun-pla-plus','bambu-lab-pla-basic-filament','bambu-lab-petg-basic') DESC," : ''}p.id
    LIMIT ? OFFSET ?`;
  const { results } = await db
    .prepare(query)
    .bind(...filter.params, size + 1, (page - 1) * size)
    .all<Record<string, unknown>>();
  const batch = results.slice(0, size);
  const services = new Map<string, ShippingItem['printer_service']>();
  const [products, delivery] = await Promise.all([
    publicOffers(db, batch, origin, lang, destination ? services : undefined),
    destination ? shippingEstimate(db, batch, destination, services) : undefined,
  ]);
  return { products, delivery, more: results.length > size };
}

function buyingGuide(lang: Locale, printer: boolean) {
  const t = words(lang);
  return printer
    ? `<p>${t(
        'قارن النسخة نفسها. إذا تريد أكثر من لون، تأكد شنو داخل العلبة. نسخة Combo تختلف عن الطابعة وحدها، وMini موديل بحجم مختلف. شوف حجم الطباعة والمواد المدعومة قبل ما تضيف الملحقات.',
        'Compare the exact version. For multicolour printing check the box contents. A Combo differs from a standalone printer, and Mini is a different size. Check build volume and material support before adding accessories.',
        'هەمان وەشان بەراورد بکە. بۆ چاپی فرەڕەنگ ناوەڕۆکی کارتۆن بپشکنە. کۆمبۆ جیاوازە لە چاپکەر بە تەنیا و مینی قەبارەیەکی جیاوازە. قەبارەی چاپ و ماددە گونجاوەکان بپشکنە.'
      )}</p>
    <p>${t(
      'لأول طبعة، احسب سعر الباقة مع عبوة فلمنت متوافقة إذا تحتاجها. الخيار الذكي هو السعر المعروض عند ذكره. راجع الضمان وخيارات الخدمة على صفحة الطابعة.',
      'For your first print, budget for the package and a compatible pack of filament if needed. Smart Choice is included where marked. Check warranty and service choices on the printer page.',
      'بۆ یەکەم چاپ، پاکەت و فیلامێنتی گونجاو ئەگەر پێویستە لە بودجە بژمێرە. هەڵبژاردنی زیرەک لە شوێنی نیشانکراو لە نرخدایە. گەرەنتی و خزمەتگوزاری لە لاپەڕەی چاپکەر بپشکنە.'
    )}</p>
    ${link('https://www.snapmaker.com/snapmaker-u1/specs', t('مواصفات U1 من Snapmaker', 'Snapmaker U1 specifications', 'تایبەتمەندییەکانی U1 لە Snapmaker'))} · ${link('/printer-finder', t('ساعدني أختار طابعة', 'Find a printer', 'چاپکەر هەڵبژێرە'))}`
    : `<p>${t(
        'الريفل يحتاج بكرة متوافقة عندك. إذا أول مرة تشتري، اختَر «مع البكرة». طابق القطر ونوع المادة مع الطابعة وتأكد من قياسات البكرة ونظام التغذية قبل استعمال AMS. سعر الكيلو محسوب من وزن الخيط الصافي، وسعر العبوة هو اللي تدفعه.',
        'A refill requires a compatible reusable spool. For a first purchase choose a spooled pack. Check diameter, material, spool dimensions and feeder support before using AMS. The kilogram rate uses net filament weight. You pay the pack price.',
        'ڕیفیل پێویستی بە قرقرەی گونجاو هەیە. بۆ یەکەم کڕین پاکەتێک لەگەڵ قرقرە هەڵبژێرە. پێش بەکارهێنانی AMS تیرە و جۆری ماددە و قەبارەی قرقرە بپشکنە. نرخی کیلۆ لە کێشی پوختەی فیلامێنتە، نرخی پاکەت دەدەیت.'
      )}</p>
    ${link('/categories/printing-materials/pla', 'PLA')} · ${link('/categories/printing-materials/petg', 'PETG')} · ${link('https://cdn1.bambulab.com/documentation/quick-start-b5f1a684f77/A1%20Combo%20Quick%20Start_V0%28EN%29.pdf', t('دليل A1 وAMS Lite من Bambu Lab', 'Bambu Lab A1 and AMS Lite manual', 'ڕێنمایی A1 و AMS Lite لە Bambu Lab'))}`;
}

function table(products: PublicProduct[], lang: Locale, params: URLSearchParams, printer: boolean, delivery?: DeliveryEstimate) {
  const t = words(lang);
  const clean = (raw: string | null) => (raw || '').replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632));
  const raw = clean(params.get('extra'));
  const extra = /^\d{1,8}$/.test(raw) ? Number(raw) : 0;
  const available = params.get('stock') === '1';
  const material = params.get('material');
  const pack = params.get('pack');
  const grams = numberOfGrams(params.get('grams'));
  function numberOfGrams(s: string | null) {
    const weight = Number(clean(s));
    return Number.isSafeInteger(weight) && weight > 0 ? weight : null;
  }
  const all = products.flatMap((p) =>
    p.selections.length ? p.selections.map((s) => ({ p, s: s as PublicSelection | undefined })) : [{ p, s: undefined }]
  );
  const materials = [...new Set(products.map((p) => p.fields.material_type).filter(Boolean))];
  const weights = [...new Set(all.flatMap(({ s }) => (s?.grams ? [s.grams] : [])))].sort((a, b) => a - b);
  const rows = all
    .filter(
      ({ p, s }) =>
        (!available || s?.buyable) &&
        (!pack || s?.pack === pack) &&
        (!material || p.fields.material_type === material) &&
        (!grams || grams === s?.grams)
    )
    .sort((a, b) => (a.s?.price ?? Infinity) - (b.s?.price ?? Infinity));
  function estimate(p: PublicProduct, s?: PublicSelection) {
    if (!delivery || !s?.price) return '';
    const fee = delivery(p, s);
    if (fee === null)
      return '<br>' + t('تعذر تأكيد أجور التوصيل العادي', 'Standard delivery unconfirmed', 'گەیاندنی ئاسایی بەردەست نییە');
    return (
      '<br>' +
      t('توصيل عادي لقطعة واحدة', 'Standard delivery for one', 'گەیاندنی ئاسایی بۆ یەک دانە') +
      ' ' +
      money(fee) +
      ' · ' +
      t('المجموع التقريبي', 'Estimated total', 'کۆی خەمڵێنراو') +
      ' ' +
      money(s.price + fee)
    );
  }
  const form = `<form method="get"><input type="hidden" name="page" value="${Number(params.get('page')) || 1}">
    <label>${t('المحافظة', 'Governorate', 'پارێزگا')}<select name="to"><option value="">—</option>
    ${IRAQ_GOVERNORATES.map((g) => `<option value="${g.id}" ${params.get('to') === g.id ? 'selected' : ''}>${esc(g[lang])}</option>`).join('')}</select></label>
    <label><span><input type="checkbox" name="stock" value="1" ${available ? 'checked' : ''}> ${t('المتوفر فقط', 'In stock only', 'تەنها بەردەست')}</span></label>
    ${
      printer
        ? `<label>${t('ميزانية الفلمنت والملحقات الاختيارية', 'Optional filament and extras budget', 'بودجەی فیلامێنت و پێداویستیی ئارەزوومەندانە')} (IQD)
      <input name="extra" inputmode="numeric" maxlength="8" value="${extra}"></label>`
        : `<label>${t('المادة', 'Material', 'ماددە')}<select name="material"><option value="">${t('الكل', 'All', 'هەموو')}</option>${materials.map((m) => `<option ${material === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label>`
    }
    ${
      !printer
        ? `<label>${t('العبوة', 'Pack', 'پاکەت')}<select name="pack"><option value="">—</option>
      <option value="spool" ${pack === 'spool' ? 'selected' : ''}>${t('مع البكرة', 'With spool', 'لەگەڵ قرقرە')}</option>
      <option value="refill" ${pack === 'refill' ? 'selected' : ''}>${t('ريفل', 'Refill', 'ڕیفیل')}</option></select></label>`
        : ''
    }
    ${weights.length > 1 ? `<label>${t('الوزن الصافي', 'Net weight', 'کێشی پوخت')}<select name="grams"><option value="">—</option>${weights.map((g) => `<option value="${g}" ${grams === g ? 'selected' : ''}>${g} g</option>`).join('')}</select></label>` : ''}
      <button>${t('قارن بهذه الصفحة', 'Compare on this page', 'لەم لاپەڕەیە بەراورد بکە')}</button></form>`;
  return (
    form +
    `<table><thead><tr><th>${t('الموديل والاختيار', 'Model and selection', 'مۆدێل و هەڵبژاردن')}</th><th>${t('سعر البيع والحالة', 'Price and availability', 'نرخ و بەردەستبوون')}</th></tr></thead>
    <tbody>${rows
      .map(
        ({ p, s }) => `<tr><td>${link(s?.url || p.url, [p.name, s?.label].filter(Boolean).join(' · '))}
    ${s?.hex ? `<span style="color:${s.hex}" aria-hidden="true">●</span>` : ''}</td><td>${s ? describe(s, lang) : t('راجع الخيارات', 'Check options', 'هەڵبژاردەکان ببینە')}
    ${estimate(p, s)}
    ${printer && extra && s?.price ? `<br>${t('ميزانية البداية', 'Starting budget', 'بودجەی دەستپێک')} ≈ ${money(extra + s.price)}` : ''}</td></tr>`
      )
      .join('')}</tbody></table>` +
    (rows.length ? '' : t('ماكو اختيار مطابق بهذه الصفحة', 'No match on this page', 'لەم لاپەڕەیە ئەنجام نییە'))
  );
}

export async function iraqRoute(c: Ctx) {
  if (c.get('host').kind !== 'main') return new Response(null, { status: 404 });
  const url = new URL(c.req.url);
  const path = url.pathname;
  const params = url.searchParams;
  const n = Number(params.get('page') ?? 1);
  const brand = /^\/iraq\/brand\/([a-z0-9_-]{1,100})$/.exec(path)?.[1];
  const printer = path === '/iraq/printers';
  const family = printer || path === '/iraq/filament';
  const feed = path === '/iraq/offers.json';
  if ((!family && !feed && !brand && path !== '/iraq/catalog') || !Number.isInteger(n) || n < 1 || n > 10000)
    return new Response(null, { status: 404 });
  const origin = trustedOrigin(c);
  const lang = homeLangFromCookie(c.req.header('Cookie')) || 'ar';
  const t = words(lang);
  const db = c.env.DB;
  try {
    const idx = family ? await catalogIndexFor(db) : null;
    const section = idx?.bySlug.get(printer ? 'printers' : 'fdm-materials');
    if (family && !section?.active) return new Response(null, { status: 404 });
    const destination = family ? IRAQ_GOVERNORATES.find((g) => g.id === params.get('to'))?.id : undefined;
    const { products, delivery, more } = await readShelf(db, n, lang, origin, section?.id, brand, destination);
    if (!products.length && (n > 1 || brand)) return new Response(null, { status: 404 });
    if (feed)
      return Response.json(
        { products, next: more ? origin + pathFor(path, n + 1) : null },
        { headers: { ...headers, 'X-Robots-Tag': 'noindex' } }
      );
    const title =
      (brand ? products[0].brand + ' · LEVONIS' : routes(lang)[printer ? 1 : family ? 2 : 3][1]) + (n > 1 ? ' · ' + n : '');
    const canonical = origin + pathFor(path, n);
    const paging = `<nav>${n > 1 ? link(pathFor(path, n - 1), t('السابق', 'Previous', 'پێشوو')) : ''} ${more ? link(pathFor(path, n + 1), t('التالي', 'Next', 'دواتر')) : ''}</nav>`;
    const tabs = routes(lang)
      .slice(0, 4)
      .filter(([href]) => href !== path);
    const body = `<nav>${tabs.map(([a, b]) => link(a, b)).join(' ')}</nav><h1>${esc(title)}</h1><p>LEVONIS · ${t('الأسعار وقت فتح الصفحة بتوقيت بغداد', 'Prices checked at page load, Baghdad time', 'نرخ لە کاتی کردنەوە بە کاتی بەغدا')} · <bdi>${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Baghdad' })}</bdi></p>
      <p>${shipping(lang)}</p>
      ${family ? table(products, lang, params, printer, delivery) : `<ul>${products.map((p) => `<li>${link(p.url, p.name)}</li>`).join('')}</ul>`}
      ${paging}${family ? buyingGuide(lang, printer) : ''}${nav(lang)}`;
    const nodes = [
      crumbs(origin, title, canonical),
      {
        '@type': 'ItemList',
        itemListElement: products.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: p.url, name: p.name })),
      },
    ];
    const noindex = [...params.keys()].some((k) => ['stock', 'extra', 'material', 'to', 'grams', 'pack'].includes(k));
    const page = { title, canonical, description: title + ' · ' + shipping(lang), nodes: noindex ? [] : nodes, body, noindex };
    const html = render(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title></title></head><body style="background:#f8faf8;margin:0"><div id="root"></div></body></html>',
      page,
      lang
    );
    return new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
  } catch {
    return new Response(null, { status: 503, headers: { ...headers, 'Retry-After': '60' } });
  }
}

/** Small first-response directory. Prices live on the guides and exact product pages. */
export async function directory(c: Ctx, html: string, home?: unknown): Promise<string | Response> {
  const path = c.req.path.replace(/\/+$/, '') || '/';

  const lang = homeLangFromCookie(c.req.header('Cookie')) || 'ar';
  const t = words(lang),
    origin = trustedOrigin(c);
  const titles: Record<string, string> = {
    '/': t(
      'LEVONIS | طابعات ثلاثية الأبعاد وفلمنت في العراق',
      'LEVONIS | 3D printers and filament in Iraq',
      'LEVONIS | چاپکەری سێ ڕەهەندی و فیلامێنت لە عێراق'
    ),
    '/products': routes(lang)[3][1],
    '/categories': routes(lang)[4][1],
    '/compare': t('مقارنة المنتجات', 'Compare products', 'بەراوردی بەرهەمەکان'),
  };
  const info = path.startsWith('/policies/') ? getPolicyDocument(path.slice('/policies/'.length)) : null;
  const moreTitles: Record<string, string> = {
    '/policies': routes(lang)[5][1],
    '/support': routes(lang)[6][1],
    '/printer-finder': t('اختيار طابعة 3D', 'Choose a 3D printer', 'چاپکەری 3D هەڵبژێرە'),
    '/offers': t('عروض المتجر', 'Store offers', 'ئۆفەرەکان'),
    '/bundles': t('الباقات', 'Bundles', 'پاکەتەکان'),
    '/tools': t('أدوات الطباعة', 'Printing tools', 'ئامرازەکانی چاپ'),
    '/used-printers': t('طابعات مستعملة', 'Used printers', 'چاپکەری بەکارهاتوو'),
    '/community': t('مجتمع الطباعة', 'Maker community', 'کۆمەڵگای چاپ'),
  };
  const query = new URL(c.req.url).searchParams;
  const canonical = origin + path;
  const p: Page = {
    title: titles[path] || routes(lang)[4][1],
    canonical,
    body: '',
    nodes: [],
    description: shipping(lang),
    noindex: [...query.keys()].some((k) => ['sort', 'search', 'ids', 'filter', 'page', 'brand'].includes(k)),
  };
  if (info || moreTitles[path]) {
    p.title = info?.title[lang] || info?.title.en || moreTitles[path];
    const policies = path === '/support' || path.startsWith('/policies');
    const body = info?.body[lang] || info?.body.en || '';
    p.description = p.title + ' · LEVONIS · ' + shipping(lang);
    p.body = `<h1>${esc(p.title)}</h1>${nav(lang)}
      ${body ? `<article dir="auto" style="white-space:pre-line">${esc(body)}</article>` : ''}
      ${policies ? `<ul>${POLICY_DOCUMENTS.map((d) => '<li>' + link('/policies/' + d.key, d.title[lang] || d.title.en) + '</li>').join('')}</ul>` : '<p>' + shipping(lang) + '</p>'}`;
    p.nodes = [crumbs(origin, p.title, canonical)];
    if (path === '/community') p.noindex = true;
    return render(html, p, lang);
  }
  if (path.startsWith('/policies/')) return new Response(null, { status: 404 });
  if (!titles[path] && !path.startsWith('/categories/')) return html;
  const db = c.env.DB;
  let links = '';
  if (path === '/') {
    // No catalogue round trip on the home route. The immutable links work on a cold edge.
    const hubs = [
      ['/categories/printers', t('الطابعات', 'Printers', 'چاپکەرەکان')],
      ['/categories/printing-materials/fdm-materials', t('خيوط الطباعة', 'Filament', 'فیلامێنت')],
      ['/categories/printing-materials/pla', 'PLA'],
      ['/categories/printing-materials/petg', 'PETG'],
      ['/iraq/brand/bambu-lab', 'Bambu Lab'],
      ['/iraq/brand/esun', 'eSUN'],
      ['/iraq/brand/snapmaker', 'Snapmaker'],
    ];
    const products = new Map<string, string>();
    if (home && typeof home === 'object') {
      for (const shelf of ['latest', 'discounted'] as const) {
        const items = (home as Record<string, unknown>)[shelf];
        if (!Array.isArray(items)) continue;
        for (const card of items.slice(0, 6)) {
          if (!card || typeof card.slug !== 'string' || !card.slug || card.composition) continue;
          const title = card['name_' + lang] || card.name_en || card.name_ar || card.name;
          if (typeof title === 'string' && title) products.set('/product/' + encodeURIComponent(card.slug), title);
        }
      }
    }
    links =
      '<nav>' +
      hubs.map(([href, label]) => link(href, label)).join(' ') +
      '</nav><ul>' +
      [...products].map(([href, label]) => '<li>' + link(href, label) + '</li>').join('') +
      '</ul>';
  } else
    try {
      const idx = await catalogIndexFor(db);
      const name = decodeURIComponent(path.split('/').pop() || '');
      const section = path.startsWith('/categories/') ? idx.bySlug.get(name) : null;
      if (path.startsWith('/categories/') && !section && name !== 'all') {
        const retired = await catalogIdForRetiredSlug(db, name);
        if (retired && idx.byId.get(retired)?.active) return c.redirect(idx.path(retired) + new URL(c.req.url).search, 301);
      }
      if (section?.active && idx.path(section.id) !== path)
        return c.redirect(idx.path(section.id) + new URL(c.req.url).search, 301);
      if (section?.active) p.title = local(section, lang);
      else if (path.startsWith('/categories/')) p.noindex = true;
      const children = section?.active ? idx.childrenOf(section.id) : [...idx.byId.values()].filter((a) => !a.parent_id);
      const policy = await listing(db);
      const filter = section?.active ? catalogSubtreeFilter(section.id, 'p') : { sql: '1', params: [] };
      const list = await db
        .prepare(
          `SELECT p.slug,p.name AS name_en,p.name_ar,p.name_ku AS name_ckb,b.slug AS brand,
        b.name_en AS brand_name FROM products p LEFT JOIN brands b ON b.id=p.brand_id AND b.active=1
        WHERE ${policy.visible('p')} AND p.slug<>'' AND COALESCE(p.composition,'')='' AND ${filter.sql}
        ORDER BY p.slug IN ('esun-pla-plus','snapmaker-u1','bambu-lab-a1','bambu-lab-petg-basic') DESC,p.updated_at DESC,p.id LIMIT 12`
        )
        .bind(...filter.params)
        .all<{ slug: string; name_ar: string; name_ckb: string; name_en: string; brand: string; brand_name: string }>();
      const brands = new Map(list.results.filter((a) => a.brand && a.brand_name).map((a) => [a.brand, a.brand_name]));
      links = `<nav>${children
        .filter((a) => a.active)
        .map((a) => link(idx.path(a.id), local(a, lang)))
        .join(' ')}</nav>
      <ul>${list.results.map((a) => `<li>${link('/product/' + encodeURIComponent(a.slug), local(a, lang))}</li>`).join('')}</ul>
      <nav>${[...brands].map(([slug, label]) => link('/iraq/brand/' + encodeURIComponent(slug), label)).join(' ')}</nav>`;
    } catch {
      // Keep the directory reachable on a failed read without inventing products or prices.
      links = '';
    }
  p.description = p.title + ' · ' + p.description;
  p.body = `<h1>${esc(p.title)}</h1>${nav(lang)}<p>${shipping(lang)}</p>${links}`;
  p.nodes =
    path === '/'
      ? [
          { '@type': 'OnlineStore', name: 'LEVONIS', url: origin + '/', areaServed: 'IQ' },
          { '@type': 'WebSite', name: 'LEVONIS', url: origin + '/' },
        ]
      : [crumbs(origin, p.title, canonical)];
  return render(html, p, lang);
}
