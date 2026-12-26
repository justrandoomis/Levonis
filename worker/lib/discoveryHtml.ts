import { injectSocialPreview, shortDescription } from './socialPreview';
import type { Fact, Locale, PublicProduct, PublicSelection } from './publicOffers';

export const esc = (value: unknown) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const link = (href: string, text: string) => `<a href="${esc(href)}"><bdi>${esc(text)}</bdi></a>`;
export const words = (lang: Locale) => (ar: string, en: string, ckb: string) => (lang === 'en' ? en : lang === 'ckb' ? ckb : ar);
export const money = (n: number) => `<bdi>${n.toLocaleString('en-US')} IQD</bdi>`;
export const routes = (lang: Locale) => {
  const t = words(lang);
  return [
    ['/', 'LEVONIS'],
    ['/iraq/printers', t('أسعار طابعات 3D في العراق', '3D printer prices in Iraq', 'نرخی چاپکەری 3D لە عێراق')],
    ['/iraq/filament', t('أسعار الفلمنت في العراق', 'Filament prices in Iraq', 'نرخی فیلامێنت لە عێراق')],
    ['/iraq/catalog', t('كل المنتجات', 'All products', 'هەموو بەرهەمەکان')],
    ['/categories', t('الأقسام', 'Categories', 'بەشەکان')],
    ['/policies', t('التوصيل والضمان والإرجاع', 'Delivery, warranty and returns', 'گەیاندن و گەرەنتی و گەڕاندنەوە')],
    ['/support', t('تواصل ويانا', 'Contact us', 'پەیوەندیمان پێوە بکە')],
  ];
};
export const nav = (lang: Locale) =>
  `<nav>${routes(lang)
    .map(([a, b]) => link(a, b))
    .join(' ')}</nav>`;
export const shipping = (lang: Locale) =>
  words(lang)(
    'السعر للقطعة أو العبوة المختارة. اختَر محافظتك عند إتمام الطلب حتى تعرف أجور التوصيل قبل التأكيد. الإضافات الاختيارية تنحسب وحدها.',
    'Price per selected item or pack. Choose your governorate at checkout for the delivery charge before confirming. Optional extras are separate.',
    'نرخ بۆ یەک دانە یان پاکەتی هەڵبژێردراوە. لە کاتی داواکردن پارێزگاکەت هەڵبژێرە بۆ کرێی گەیاندن پێش پشتڕاستکردنەوە. زیادەکان جیاوازن.'
  );
export function describe(s: PublicSelection, lang: Locale) {
  const t = words(lang);
  const state = {
    direct_sale: t('متوفر الآن', 'In stock', 'بەردەستە'),
    unavailable: t('غير متوفر بهذا الاختيار', 'Selection unavailable', 'ئەم هەڵبژاردنە بەردەست نییە'),
    unpriced: t('لا يوجد سعر عام مؤكد', 'Public price unconfirmed', 'نرخی گشتی پشتڕاست نەکراوەتەوە'),
    configure: t('اختَر باقة الخدمات لمعرفة السعر', 'Choose a service package for a quote', 'پاکەتی خزمەتگوزاری هەڵبژێرە بۆ نرخ'),
    estimate: t('السعر تقديري، راجع الدعم', 'Estimate only, contact support', 'نرخ خەمڵێنراوە، لە پشتگیری بپرسە'),
    preorder: t(
      'طلب مسبق فقط. راجع النقل والتسبيق وموعد التجهيز قبل الطلب',
      'Preorder only. Check freight, prepayment and lead time before ordering',
      'تەنها پێش‌داواکاری. کرێی گواستنەوە و پێشەکی و ماوەکە بپشکنە'
    ),
  }[s.mode];
  return [
    s.price && money(s.price),
    s.promotion && `<strong>${t('بعد تطبيق الكوبون تلقائياً', 'After automatic coupon', 'دوای کۆپۆنی خۆکار')} <bdi>${esc(s.promotion.code)}</bdi></strong> · ${t('قبل الكوبون', 'Before coupon', 'پێش کۆپۆن')} <s>${money(s.promotion.before_iqd)}</s> · ${t('وفّر', 'Save', 'پاشەکەوت')} ${money(s.promotion.discount_iqd)} · ${t('للمؤهلين عند عدم اختيار كود آخر', 'For eligible buyers with no other code', 'بۆ کڕیاری شایستە بەبێ کۆدێکی تر')}`,
    state,
    s.smart && t('مع باقة الخيار الذكي', 'Smart Choice included', 'لەگەڵ پاکەتی هەڵبژاردنی زیرەک'),
    s.includedFee && t('منها', 'including', 'لەوانە') + ' ' + money(s.includedFee),
    s.warrantyMonths && t('الضمان بالأشهر', 'Warranty in months', 'گەرەنتی بە مانگ') + ' ' + s.warrantyMonths,
    s.care && 'Levo Care',
    s.extraPackaging && t('تغليف إضافي', 'Extra packaging', 'پێچانی زیادە'),
    s.fullInspection && t('فحص كامل', 'Full inspection', 'پشکنینی تەواو'),
    esc(s.lead),
    s.grams && `<bdi>${s.grams} g</bdi>`,
    s.perKg && `<bdi dir="ltr">${money(s.perKg)}/kg</bdi>`,
    s.per100g && `<bdi dir="ltr">${money(s.per100g)}/100 g</bdi>`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export type Page = {
  title: string;
  description: string;
  canonical: string;
  body: string;
  nodes: unknown[];
  noindex?: boolean;
  selected?: PublicSelection;
};
export function crumbs(origin: string, title: string, canonical: string) {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'LEVONIS', item: origin + '/' },
      { '@type': 'ListItem', position: 2, name: title, item: canonical },
    ],
  };
}
export function productPage(p: PublicProduct, key: string | null, origin: string): Page {
  const t = words(p.lang);
  const current =
    key === null ? (p.selections.find((s) => s.key === p.initial) ?? p.selections[0]) : p.selections.find((s) => s.key === key);
  const sizes = new Set(p.selections.map((s) => s.grams));
  const colors = new Set(p.selections.map((s) => s.color));
  const group = colors.size > 1 && p.selections.every((s) => s.color) && colors.size === p.selections.length;
  const condition = { new: 'NewCondition', used: 'UsedCondition', refurbished: 'RefurbishedCondition', open_box: null }[
    p.condition
  ];
  const displayCondition = {
    new: t('جديد', 'New', 'نوێ'),
    used: t('مستعمل', 'Used', 'بەکارهاتوو'),
    refurbished: t('مجدّد', 'Refurbished', 'نوێکراوەتەوە'),
    open_box: t('مفتوح العلبة', 'Open box', 'کارتۆن کراوەتەوە'),
  }[p.condition];
  const item = (s?: PublicSelection) => ({
    '@type': 'Product',
    '@id': p.url + '#sku-' + encodeURIComponent(s?.id || p.id),
    url: s?.url || p.url,
    name: [p.name, s?.label].filter(Boolean).join(' · '),
    description: p.description || undefined,
    image: s?.image || p.image || undefined,
    sku: s?.sku || undefined,
    productID: s?.id ?? p.id,
    brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
    color: s?.color || undefined,
    material: p.fields.material_type,
    weight: s?.grams ? { '@type': 'QuantitativeValue', value: s.grams, unitCode: 'GRM' } : undefined,
    offers:
      s?.price && s.buyable
        ? {
            '@type': 'Offer',
            url: s.url,
            price: s.price,
            ...(s.promotion ? {
              description: `Automatic coupon ${s.promotion.code} saves ${s.promotion.discount_iqd} IQD off ${s.promotion.before_iqd} IQD for eligible buyers using no other code.`,
              priceSpecification: {
                '@type': 'UnitPriceSpecification',
                priceType: 'https://schema.org/StrikethroughPrice',
                price: s.promotion.before_iqd,
                priceCurrency: p.currency,
              },
            } : {}),
            priceCurrency: p.currency,
            itemCondition: condition ? 'https://schema.org/' + condition : undefined,
            availability: 'https://schema.org/InStock',
            seller: { '@type': 'OnlineStore', name: p.seller, url: origin + '/' },
          }
        : undefined,
  });
  const schema = group
    ? {
        '@type': 'ProductGroup',
        '@id': p.url + '#group',
        name: p.name,
        url: p.url,
        productGroupID: p.id,
        variesBy: ['https://schema.org/color', ...(sizes.size > 1 ? ['https://schema.org/weight'] : [])],
        hasVariant: p.selections.map(item),
      }
    : item(current);
  const labels: Record<Fact, string> = {
    model: t('الموديل', 'Model', 'مۆدێل'),
    technology: t('التقنية', 'Technology', 'تەکنەلۆژیا'),
    build_volume: t('حجم الطباعة', 'Build volume', 'قەبارەی چاپ'),
    enclosure: t('الهيكل', 'Enclosure', 'چوارچێوە'),
    supported_materials: t('المواد المدعومة', 'Supported materials', 'ماددە گونجاوەکان'),
    material_type: t('المادة', 'Material', 'ماددە'),
    diameter: t('القطر', 'Diameter', 'تیرە'),
    finish: t('السطح', 'Finish', 'ڕووکار'),
    quantity_per_pack: t('العدد في العبوة', 'Pack count', 'ژمارەی ناو پاکەت'),
    compatibility: t('التوافق', 'Compatibility', 'گونجان'),
    in_the_box: t('داخل العلبة', 'In the box', 'ناو کارتۆن'),
  };
  const image = current?.image || p.image;
  const row = (s: PublicSelection) => `<li>${link(s.url, s.label || p.name)} · ${describe(s, p.lang)}</li>`;
  const title = [p.name, key ? current?.label : ''].filter(Boolean).join(' · ');
  return {
    title,
    description: p.description || title,
    canonical: p.url,
    selected: current,
    nodes: [crumbs(origin, p.name, p.url), schema],
    body: `<nav>${link('/', 'LEVONIS')} / <bdi>${esc(p.name)}</bdi></nav>
    <h1 dir="auto">${esc(p.name)}</h1><p>${p.brand ? esc(p.brand) + ' · ' : ''}${displayCondition} · LEVONIS</p>
    ${image ? `<img width="240" height="240" style="object-fit:contain" src="${esc(image)}" alt="${esc(title)}">` : ''}
    <p><strong>${current ? `${link(current.url, current.label || p.name)} ${describe(current, p.lang)}` : t('لا يوجد عرض مؤكد لهذا الاختيار', 'No confirmed offer for this selection', 'پێشکەشی پشتڕاستکراو نییە')}</strong></p>
    <p>${shipping(p.lang)}</p><p dir="auto">${esc(p.description)}</p>
    <dl>${Object.entries(p.fields)
      .map(([k, v]) => `<dt>${labels[k as Fact]}</dt><dd dir="auto">${esc(v)}</dd>`)
      .join('')}</dl>
    <ul>${p.selections
      .filter((s) => s !== current)
      .map(row)
      .join('')}</ul>${nav(p.lang)}`,
  };
}

export const styles = `.lv-guide *{box-sizing:border-box}.lv-guide{max-width:65rem;margin:auto;padding:clamp(16px,4vw,44px);font:1rem/1.8 system-ui,sans-serif;overflow-wrap:anywhere;color:#143734;background:#f8faf8;border-top:5px solid #15665f}
.lv-guide h1{font-size:clamp(1.55rem,4vw,2.5rem);line-height:1.35;margin:1em 0 .4em}.lv-guide h2{font-size:1.25rem;margin:1em 0 .3em}
.lv-guide a{color:#00665d;text-decoration:underline;text-underline-offset:4px}.lv-guide nav{display:flex;gap:6px 16px;flex-wrap:wrap;font-size:.9rem;align-items:center}.lv-guide nav a:first-child{font-weight:700}.lv-guide nav a{padding-block:4px}.lv-guide bdi{unicode-bidi:isolate}.lv-guide bdi[dir=ltr]{white-space:nowrap;display:inline-block}.lv-guide img{height:auto;max-width:100%;display:block}.lv-guide h1{letter-spacing:normal}
.lv-guide thead{background:#e6f0ee}.lv-guide table{margin:1em 0;width:100%;text-align:start;border-collapse:collapse}.lv-guide :is(td,th){padding:12px 6px;border-bottom:1px solid #c9dbd9;text-align:start;vertical-align:top}
.lv-guide :is(select,input,button){font:inherit;max-width:100%;padding:6px 10px;border:1px solid #577c75;border-radius:6px}.lv-guide button{background:#105c53;color:white;cursor:pointer}
.lv-guide form{display:flex;gap:10px;padding-block:12px;flex-wrap:wrap;align-items:end}.lv-guide label{display:grid}.lv-guide dt{font-weight:700}.lv-guide dd{margin:0}.lv-guide p{margin-block:.8em}`;
export function render(html: string, p: Page, lang: Locale) {
  const data = JSON.stringify({ '@context': 'https://schema.org', '@graph': p.nodes }).replace(
    /[<>&\u2028\u2029]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  );
  const meta = `<link data-discovery rel="canonical" href="${esc(p.canonical)}">
    ${p.noindex ? '<meta data-discovery name="robots" content="noindex,follow">' : ''}
    <script data-discovery data-selection="${esc(p.selected?.key)}" data-amount="${esc(p.selected?.price)}" type="application/ld+json">${data}</script><style>${styles}</style>`;
  const out = injectSocialPreview(html, { title: p.title, description: shortDescription(p.description), image: '', url: '' });
  return out
    .replace(/<html\b[^>]*>/i, `<html lang="${lang}" dir="${lang === 'en' ? 'ltr' : 'rtl'}">`)
    .replace('</head>', () => meta + '</head>')
    .replace('<div id="root"></div>', () => `<div id="root"><main class="lv-guide">${p.body}</main></div>`);
}
