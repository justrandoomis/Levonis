import React from 'react';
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
    <div className="grid grid-cols-2 gap-2 text-[13px] text-text-secondary sm:grid-cols-3" data-testid="visual-search-filters">
      {(Object.keys(names) as (keyof typeof names)[]).map(key => (
        <label key={key} className="min-w-0">
          {names[key]}
          <select className="lv-input mt-1 w-full min-w-0 text-base" value={filters[key] ?? ''}
            onChange={e => change({ ...filters, [key]: e.target.value || undefined })}>
            <option value="">{loc('الكل', 'All', 'هەموو')}</option>
            {facets[key].map(value => <option key={value} value={value} dir="auto">{value}</option>)}
          </select>
        </label>
      ))}
      <label className="flex min-h-11 items-center gap-2 self-end text-text-primary sm:col-span-3">
        <input type="checkbox" className="size-5 accent-accent" checked={!!filters.available}
          onChange={event => change({ ...filters, available: event.target.checked })} />
        {loc('المتوفر فقط', 'In stock only', 'تەنها بەردەست')}
      </label>
    </div>
  );
}

function ColourMatch({ item, sample }: { item: VisualItem; sample: string }) {
  const { loc } = useLanguage();
  return (
    <div className="mb-2 flex items-center gap-3 px-1 text-sm">
      <div className="flex shrink-0 items-center gap-0.5">
        <span className="size-8 rounded-s-lg border border-border-subtle" style={{ backgroundColor: sample }}
          role="img" aria-label={loc('عينتك', 'Your sample', 'نموونەکەت') + ' ' + sample} />
        <span className="size-8 rounded-e-lg border border-border-subtle" style={{ backgroundColor: item.hex }}
          role="img" aria-label={loc('لون الفلمنت', 'Filament colour', 'ڕەنگی فیلامێنت') + ' ' + item.hex} />
      </div>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-baseline gap-x-2 font-bold">
          <bdi>{item.label}</bdi><bdi>{item.code}</bdi><bdi dir="ltr" className="text-xs text-text-muted">{item.hex}</bdi>
        </div>
        <p className="text-[13px] text-text-secondary"><bdi>{[item.brand, item.material, item.finish, item.pack].filter(Boolean).join(' · ')}</bdi></p>
        <p className="text-xs text-text-muted">
          {item.estimated
            ? loc('تقدير من صورة', 'Estimated from a photo', 'خەمڵێنراو لە وێنە')
            : loc('عيّنة موثّقة', 'Documented swatch', 'نموونەی پشتڕاستکراو')}
          {item.multicolour && ' · ' + loc('متعدد الألوان أو متدرّج', 'Multicolour or gradient', 'فرەڕەنگ یان پلەیی')}
        </p>
      </div>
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
}

export default function VisualResults({ mode, answer, filters, sample, change, close, refreshing }: Props) {
  const { loc } = useLanguage();
  const headline = answer.status === 'none'
    ? mode === 'scan' ? loc('ما لكينا هذا الباركود. تحقّق من الرقم أو ابحث بصورة المنتج.', 'Unknown barcode. Check the digits or use a product photo.', 'ئەم بارکۆدە نەدۆزرایەوە. ژمارەکە بپشکنە یان بە وێنەی بەرهەمەکە بگەڕێ.')
      : mode === 'colour' ? loc('ماكو ألوان بهذه الخيارات. غيّر الفلاتر أو العيّنة.', 'No colours with these options. Change the filters or sample.', 'بەم هەڵبژاردنانە ڕەنگ نییە. پاڵێوەر یان نموونە بگۆڕە.')
      : loc('ما لكينا تطابق واضح', 'No clear match', 'هاوتایەکی ڕوون نەدۆزرایەوە')
    : mode === 'colour' ? loc('أقرب ألوان الفلمنت', 'Closest filament colours', 'نزیکترین ڕەنگەکانی فیلامێنت')
    : answer.status === 'choose' ? loc('اختر الخيار المطابق للعلبة', 'Choose the option on the box', 'هەڵبژاردەی سەر قوتووەکە دیاری بکە')
    : answer.status === 'similar' ? loc('منتجات مشابهة', 'Similar products', 'بەرهەمی هاوشێوە')
    : loc('نتائج البحث', 'Search results', 'ئەنجامەکانی گەڕان');
  return (
    <div className="space-y-3">
      {mode === 'colour' && sample && <>
        <div className="flex items-center gap-2 text-sm font-bold">
          <span className="size-8 rounded-full border border-border-subtle" style={{ backgroundColor: sample }} />
          {loc('عينتك', 'Your sample', 'نموونەکەت')} <bdi dir="ltr">{sample}</bdi>
        </div>
        {answer.facets && <ColourOptions facets={answer.facets} filters={filters} change={change} />}
      </>}
      {!refreshing && <h3 role="status" data-visual-verdict={answer.status} className="text-base font-bold">{headline}</h3>}
      {!refreshing && answer.items.length > 0 && (
        <ul data-testid="visual-search-results" className="space-y-4"
          onClick={event => {
            if ((event.target as Element).closest('a') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) close();
          }}>
          {answer.items.map((item, index) => (
            <li key={itemHref(item) + '-' + index}>
              {sample && item.hex ? <ColourMatch item={item} sample={sample} />
                : item.label && <p className="mb-1 text-sm font-bold"><bdi>{item.label}</bdi></p>}
              <ProductCard p={item.product} href={itemHref(item)} density="compact" layout="list" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
