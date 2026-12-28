import React, { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, LoaderCircle } from 'lucide-react';
import { useMotion } from '../../lib/motion';
import { useLanguage } from '../../LanguageContext';
import { cardHref } from '../../lib/productCard';
import ProductCard from '../home/ProductCard';
import type { CameraMode } from './searchPhoto';
import type { ColourFilters, VisualAnswer, VisualItem } from './visualClient';
import { linkWithSelection } from './resultLink';

export function itemHref({ product, selection }: VisualItem) {
  return linkWithSelection(cardHref(product), selection);
}

function ColourOptions({ facets, filters, change }: {
  facets: NonNullable<VisualAnswer['facets']>;
  filters: ColourFilters;
  change: (filters: ColourFilters) => void;
}) {
  const { loc } = useLanguage();
  const names = {
    brand: loc('الشركة', 'Brand', 'براند'),
    material: loc('الخامة', 'Material', 'ماددە'),
    finish: loc('التشطيب', 'Finish', 'ڕووکار'),
  };
  return (
    <div className="flex flex-wrap items-end gap-x-2 text-[12px] font-semibold text-text-secondary" data-testid="visual-search-filters">
      {(Object.keys(names) as (keyof typeof names)[]).map(key => (
        <label key={key} className="min-w-0 flex-1">
          {names[key]}
          <select className="mt-1 min-h-11 w-full min-w-0 truncate rounded-xl border border-border-subtle bg-surface px-1 text-sm text-text-primary" value={filters[key] ?? ''}
            onChange={e => change({ ...filters, [key]: e.target.value || undefined })}>
            <option value="">{loc('الكل', 'All', 'هەموو')}</option>
            {facets[key].map(value => <option key={value} value={value} dir="auto">{value}</option>)}
          </select>
        </label>
      ))}
      <label className="flex min-h-11 items-center gap-2 w-full text-sm text-text-primary">
        <input type="checkbox" className="size-5 text-accent" style={{ accentColor: 'currentColor' }} checked={!!filters.available}
          onChange={event => change({ ...filters, available: event.target.checked })} />
        {loc('المتوفر فقط', 'In stock only', 'تەنها بەردەست')}
      </label>
    </div>
  );
}

function ColourMatch({ item, sample }: { item: VisualItem; sample: string }) {
  const { loc } = useLanguage();
  const source = item.estimated ? loc('تقدير من صورة', 'Photo estimate', 'خەمڵێنراو لە وێنە')
    : item.source === 'official' ? loc('عيّنة منشورة', 'Published swatch', 'نموونەی بڵاوکراوە')
    : item.source === 'label' ? loc('من اسم الخيار', 'Option label', 'لە ناوی هەڵبژاردە')
    : loc('لون الكتالوج', 'Catalogue swatch', 'ڕەنگی کاتەلۆگ');
  const name = item.colour_name || item.label;
  const code = item.code && !name?.includes(item.code) && !item.pack?.includes(item.code) ? item.code : null;
  return (
    <div className="space-y-1 p-2 text-xs leading-snug [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between gap-1">
        <div className="flex shrink-0 items-center">
          <span className="size-6 rounded-s-lg border border-border-subtle" style={{ backgroundColor: sample }}
            role="img" aria-label={loc('عينتك', 'Your sample', 'نموونەکەت') + ' ' + sample} />
          <span className="size-6 rounded-e-lg border border-border-subtle" style={{ backgroundColor: item.hex }}
            role="img" aria-label={loc('لون الفلمنت', 'Filament colour', 'ڕەنگی فیلامێنت') + ' ' + item.hex} />
        </div>
        <bdi dir="ltr" className="font-mono text-sm font-bold">{item.hex}</bdi>
      </div>
      <p className="font-bold text-accent">
        {item.exact ? loc('كود مطابق', 'Exact HEX', 'کۆدی یەکسان')
          : item.delta != null && <bdi dir="ltr">ΔE₀₀ {item.delta.toFixed(2)}</bdi>}
      </p>
      <p className="text-[13px] font-bold"><bdi>{name}</bdi> <bdi>{code}</bdi></p>
      <p className="text-text-secondary"><bdi>{[item.brand, item.material, item.finish].filter(Boolean).join(' · ')}</bdi></p>
      {item.pack && <p><bdi>{item.pack}</bdi></p>}
      <p className="text-text-muted">{source}
        {item.multicolour && ' · ' + loc('متعدد الألوان أو متدرّج', 'Multicolour or gradient', 'فرەڕەنگ یان پلەیی')}
      </p>
    </div>
  );
}

interface Props {
  mode: CameraMode;
  answer: VisualAnswer;
  sample?: string;
  filters: ColourFilters;
  change: (value: ColourFilters) => void;
  close: () => void;
  refreshing?: boolean;
  more?: () => void;
  loadingMore?: boolean;
}

export default function VisualResults({ mode, answer, filters, sample, change, close, refreshing, more, loadingMore }: Props) {
  const { loc } = useLanguage();
  const { reduced } = useMotion();
  const headline = answer.status === 'none' && answer.next_cursor
    ? loc('ماكو خيار بهالدفعة. اعرض ألواناً أكثر أو غيّر الفلاتر.', 'No match on this page. Show more colours or change filters.', 'ئەم لاپەڕەیە هاوتای نییە. ڕەنگی زیاتر پیشان بدە یان پاڵێوەرەکان بگۆڕە.')
    : answer.status === 'none'
    ? mode === 'scan' ? loc('ما لكينا هذا الباركود. تحقّق من الرقم أو ابحث بصورة المنتج.', 'Unknown barcode. Check the digits or use a product photo.', 'ئەم بارکۆدە نەدۆزرایەوە. ژمارەکە بپشکنە یان بە وێنەی بەرهەمەکە بگەڕێ.')
      : mode === 'colour' ? loc('ماكو ألوان بهذه الخيارات. غيّر الفلاتر أو العيّنة.', 'No colours with these options. Change the filters or sample.', 'بەم هەڵبژاردنانە ڕەنگ نییە. پاڵێوەر یان نموونە بگۆڕە.')
      : loc('ما لكينا تطابق واضح', 'No clear match', 'هاوتایەکی ڕوون نەدۆزرایەوە')
    : mode === 'colour' ? loc('أقرب ألوان الفلمنت', 'Closest filament colours', 'نزیکترین ڕەنگەکانی فیلامێنت')
    : answer.status === 'choose' ? loc('اختر الخيار المطابق للعلبة', 'Choose the option on the box', 'هەڵبژاردەی سەر قوتووەکە دیاری بکە')
    : answer.status === 'similar' ? loc('منتجات مشابهة', 'Similar products', 'بەرهەمی هاوشێوە')
    : loc('نتائج البحث', 'Search results', 'ئەنجامەکانی گەڕان');
  const [order, setOrder] = useState<'match' | 'up' | 'down'>('match');
  const [available, setAvailable] = useState(false);
  const colour = mode === 'colour';
  const items = available ? answer.items.filter(item => item.available ?? item.product.direct_stock_available) : [...answer.items];
  if (order !== 'match') {
    const amount = ({ product }: VisualItem) => Number(product.display_price_iqd ?? product.price_iqd);
    items.sort((a, b) => {
      const left = amount(a), right = amount(b);
      if (!(left > 0) || !(right > 0)) return Number(right > 0) - Number(left > 0);
      return order === 'up' ? left - right : right - left;
    });
  }
  const Sort = order === 'up' ? ArrowUp : order === 'down' ? ArrowDown : ArrowUpDown;
  const pill = (active: boolean) => 'inline-flex min-h-11 items-center justify-center gap-1 rounded-xl px-2 text-[13px] font-bold focus-visible:ring-2 focus-visible:ring-focus ' + (active ? 'bg-surface-selected text-accent' : 'text-text-secondary');
  return (
    <div className="space-y-2" aria-busy={refreshing}>
      {colour && sample && <>
        <span className="sr-only">{loc('عيّنتك', 'Your sample', 'نموونەکەت')} <bdi>{sample}</bdi></span>
        {answer.facets && <ColourOptions facets={answer.facets} filters={filters} change={change} />}
      </>}
      {!colour && answer.items.length > 1 && <div className="flex flex-wrap gap-1">
        <button type="button" className={pill(order === 'match')} aria-pressed={order === 'match'} onClick={() => setOrder('match')}>
          {loc('الأقرب', 'Best match', 'نزیکترین')}
        </button>
        <button type="button" className={pill(order !== 'match')} aria-pressed={order !== 'match'} data-testid="visual-search-price"
          onClick={() => setOrder(order === 'up' ? 'down' : 'up')}>
          {loc('السعر', 'Price', 'نرخ')} <Sort size={15} aria-hidden="true" />
          {order !== 'match' && <span className="sr-only">{order === 'up' ? loc('تصاعدي', 'Ascending', 'بەرەو سەر') : loc('تنازلي', 'Descending', 'بەرەو خوار')}</span>}
        </button>
        <button type="button" className={pill(available)} aria-pressed={available} onClick={() => setAvailable(!available)}>
          {loc('المتوفر فقط', 'In stock only', 'تەنها بەردەست')}
        </button>
      </div>}
      {!refreshing && <h3 role="status" data-visual-verdict={answer.status} className="text-sm font-bold">
        {!items.length && available ? loc('لا يوجد خيار متوفر حالياً', 'No in-stock matches', 'هیچ هەڵبژاردەیەک بەردەست نییە') : headline}
      </h3>}
      {refreshing && <div role="status" className="flex items-center justify-center gap-2 p-2 text-sm">
        <LoaderCircle size={16} className={reduced ? undefined : 'animate-spin'} />{loc('تحديث النتائج…', 'Updating results…', 'نوێکردنەوەی ئەنجامەکان…')}
      </div>}
      {(!refreshing || loadingMore) && items.length > 0 && (
        <ul data-testid="visual-search-results" className="grid grid-cols-2 items-start gap-2 sm:gap-3"
          onClick={event => {
            if ((event.target as Element).closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) close();
          }}>
          {items.map((item, index) => (
            <li key={itemHref(item) + '-' + (item.hex || '') + '-' + index} className="min-w-0 rounded-2xl bg-surface-raised">
              {sample && item.hex ? <ColourMatch item={item} sample={sample} />
                : item.label && <p className="p-2 text-sm font-bold [overflow-wrap:anywhere]"><bdi>{item.label}</bdi></p>}
              <ProductCard p={item.product} href={itemHref(item)} density="compact" layout="grid"
                imageSizes="(max-width: 640px) 46vw, 290px" eager={index < 2} deferImage={index >= 4} />
            </li>
          ))}
        </ul>
      )}
      {more && <button type="button" data-testid="visual-search-more" className="lv-button lv-button-secondary w-full" disabled={refreshing} onClick={more}>
        {loc('اعرض ألواناً أكثر', 'Show more colours', 'ڕەنگی زیاتر پیشان بدە')}
      </button>}
      {colour && items.length > 0 && <p className="text-xs text-text-secondary">
        {loc('كلما صغر فرق اللون ΔE₀₀ اقترب من عيّنتك. الإضاءة والشاشة واللمعان والشفافية تغيّر مظهر اللون.', 'A smaller ΔE₀₀ means a closer colour. Light, screens, gloss and transparency affect appearance.', 'ΔE₀₀ی بچووکتر ڕەنگی نزیکترە. ڕووناکی، شاشە، بریقە و شەفافی کاریگەرییان هەیە.')}
      </p>}
    </div>
  );
}
