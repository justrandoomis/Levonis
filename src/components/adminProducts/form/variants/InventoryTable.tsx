import React, { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { RelationsState } from '../model';
import { Select } from '../formUi';
import { matches, SearchBox, Swatch, useText } from './Controls';
import { statusOf, type InventoryRow, type ProductStock } from './variantState';

export type Filters = { model: string; color: string; query: string; status: 'all' | 'in' | 'low' | 'out' };
export const allRows: Filters = { model: '', color: '', query: '', status: 'all' };

export function InventoryTable({ rel, product, rows, filters, setFilters, edit, quantity, threshold, errors }: {
  rel: RelationsState; product: ProductStock; rows: InventoryRow[];
  filters: Filters; setFilters: (next: Filters) => void;
  edit: (row: InventoryRow) => void;
  quantity: (row: InventoryRow) => React.ReactNode;
  threshold: (row: InventoryRow) => React.ReactNode;
  errors: Record<string, string>;
}) {
  const t = useText();
  const [editing, setEditing] = useState('');
  const values = rel.groups.flatMap(g => g.values);
  const byId = new Map(values.map(v => [v.id, v]));
  const byColor = new Map(rel.colors.map(c => [c.id, c]));
  const models = new Set(rows.flatMap(row => row.combo.option_value_ids));
  const colors = new Set(rows.map(row => row.combo.color_id));
  const { model, color, query, status } = filters;
  const shown = rows.filter(({ key, combo, source, level, variant }) =>
    (!model || combo.option_value_ids.includes(model)) &&
    (!color || combo.color_id === color) &&
    (status === 'all' || key === editing || statusOf(source).key === status) &&
    (!query || (combo.color_id && byColor.has(combo.color_id) && matches(byColor.get(combo.color_id)!, query)) ||
      combo.option_value_ids.some(id => byId.has(id) && matches(byId.get(id)!, query)) ||
      (level === 'base' && product.name.toLowerCase().includes(query.toLowerCase())) ||
      variant?.sku.toLowerCase().includes(query.toLowerCase()))
  );
  const labels = {
    all: t('الكل','All','هەموو'), in: t('متوفر','In stock','بەردەستە'),
    low: t('منخفض المخزون','Low stock','کۆگای کەم'), out: t('نفد المخزون','Sold out','تەواو بووە'),
  };
  const modelLabel = t('الموديل','Model','مۆدێل');
  const colorLabel = t('اللون','Colour','ڕەنگ');
  const qty = t('الكمية المتاحة','Available quantity','بڕی بەردەست');
  const low = t('حد التنبيه','Low-stock threshold','سنووری ئاگاداری');
  const hasExact = rows.some(r => r.level === 'variant');
  const legacy = rel.colors.filter(c => c.stock !== null);
  const otherOptions = hasExact ? values.filter(v => v.stock !== null && !rows.some(r => r.level === 'option' && r.source === v)) : [];
  const live = new Set(rows.map(row => row.variant?.id));
  const unused = rel.variants.filter(v => !live.has(v.id) && v.stock !== null);
  const modelName = (ids: string[]) => ids.map(id => byId.get(id)?.name_en || id).join(' / ');
  const hidden = (row: InventoryRow) => row.variant?.active === false ||
    (row.combo.color_id && !byColor.get(row.combo.color_id)?.active) ||
    row.combo.option_value_ids.some(id => !byId.get(id)?.active);
  const total = rows.filter(row => !hidden(row)).reduce((sum, row) => sum + Math.max(0, statusOf(row.source).available ?? 0), 0);
  // A single product total is meaningful for independent shelves only.
  const independent = rows.length > 0 && rows.every(row => row.level === rows[0].level) &&
    (rows[0].level !== 'option' || rel.groups.length === 1);
  return <div className="vm-stock grid">
    <div className="vm-bar">
      <strong>{hasExact ? t('مخزون التركيبات','Combination stock','کۆگای پێکهاتەکان')
        : rel.inventory_mode === 'COLOR' ? t('مخزون الألوان القديم','Legacy colour stock','کۆگای کۆنی ڕەنگەکان')
        : models.size ? t('مخزون الخيارات','Option stock','کۆگای هەڵبژاردەکان')
        : t('مخزون المنتج','Product stock','کۆگای بەرهەم')}</strong>
      {independent && <output>{t('المتاح إجمالًا','Total available','کۆی بەردەست')} <b>{total.toLocaleString('en-US')}</b></output>}
    </div>
    <small>{t('الكميات للبيع المباشر فقط. الطلب المسبق لا يستهلك المخزون.',
      'Only direct sales use inventory. Pre-orders have no quantity.',
      'تەنها فرۆشتنی ڕاستەوخۆ لە کۆگا کەم دەکاتەوە. پێش‌داواکاری بڕی نییە.')}</small>
    {hasExact && <small>{t('تُحفظ خانات الكمية الفارغة للتركيبات بصفر. لا يُنسخ مخزون الخيار أو اللون إليها.',
      'Blank combinations save as zero. Option and colour quantities are kept separately.',
      'پێکهاتە بەتاڵەکان بە سفر پاشەکەوت دەکرێن. بڕی هەڵبژاردە و ڕەنگ جیا دەمێنێتەوە.')}</small>}
    {rows.some(r => r.source.reserved > 0) && <small>{t('أدخل الكمية الكلية بما فيها المحجوز. يظهر المتاح تحتها بعد خصم الحجوزات.',
      'Enter on-hand quantities including holds. Available units appear below after reservations.',
      'کۆی بڕ بنووسە لەگەڵ گیراوەکان. بڕی بەردەست لە خوارەوە دەردەکەوێت.')}</small>}
    {((hasExact && legacy.length > 0) || unused.length > 0 || otherOptions.length > 0) && <details className="vm-notice">
      <summary>{t('كميات محفوظة خارج المجموع','Saved quantities excluded from totals','بڕە پاشەکەوتکراوەکانی دەرەوەی کۆ')}</summary>
      {otherOptions.map(v => <p key={v.id}><bdi>{v.name_en}</bdi> · {v.stock}</p>)}
      {hasExact && legacy.map(c => <p key={c.id}><bdi>{c.name_en}</bdi> · {c.stock}</p>)}
      {unused.map(v => <p key={v.id}><bdi>{modelName(v.option_value_ids)} {byColor.get(v.color_id ?? '')?.name_en}</bdi> · {v.stock}</p>)}
    </details>}
    {Object.entries(errors).filter(([k]) => /^(inventory_mode|stock|low_stock_threshold|variant:|color_stock:|option_stock:)/.test(k))
      .map(([key, message]) => <p className="vm-error" key={key}>{message}</p>)}
    {rows.length ? <>
      <div className="vm-filters grid">
        <SearchBox value={query} label={t('بحث في المخزون','Search inventory','گەڕان لە کۆگا')} set={query => setFilters({ ...filters, query })} />
        {!!models.size && <Select aria-label={modelLabel} value={model} onChange={e => setFilters({ ...filters, model: e.target.value })}>
          <option value="">{t('كل الموديلات','All models','هەموو مۆدێلەکان')}</option>
          {rel.groups.map(g => <optgroup key={g.id} label={g.name_en}>
            {g.values.filter(v => models.has(v.id)).map(v => <option value={v.id} key={v.id}>{v.name_en || v.id}</option>)}
          </optgroup>)}
        </Select>}
        {rows.some(r => r.combo.color_id) && <Select aria-label={colorLabel} value={color} onChange={e => setFilters({ ...filters, color: e.target.value })}>
          <option value="">{t('كل الألوان','All colours','هەموو ڕەنگەکان')}</option>
          {rel.colors.filter(c => colors.has(c.id)).map(c => <option key={c.id} value={c.id}>{c.name_en || c.id}</option>)}
        </Select>}
      </div>
      <div className="vm-quick flex flex-wrap">
        {(['all','in','low','out'] as const).map(key => <button type="button" key={key} aria-pressed={status === key}
          onClick={() => setFilters({ ...filters, status: key })}>{labels[key]}</button>)}
      </div>
      {!shown.length ? <div className="vm-empty">{t('لا توجد نتائج','No matches','هیچ ئەنجامێک نییە')}
        <button type="button" className="vm-text" onClick={() => setFilters(allRows)}>{t('مسح الفلاتر','Clear filters','پاککردنەوەی پاڵاوتن')}</button></div> :
        <table className="w-full table-fixed border-collapse" aria-label={t('المخزون','Inventory','کۆگا')}>
          <thead><tr><th>{modelLabel}</th><th>{colorLabel}</th><th>{rows.some(r => r.source.reserved) ? t('الكمية الكلية','On hand','کۆی گشتی') : qty}</th><th>{low}</th><th colSpan={2}>{t('الحالة','Status','دۆخ')}</th></tr></thead>
          <tbody>{shown.map(row => {
            const { key, combo, source, level, variant } = row;
            const c = byColor.get(combo.color_id ?? '');
            const label = modelName(combo.option_value_ids) || (level === 'base' ? product.name : '') || '—';
            const title = `${label} ${c?.name_en ?? ''}`;
            const state = statusOf(source);
            const invalid = (level === 'base' && (errors.stock || errors.low_stock_threshold)) || errors[`variant:${variant?.id}`] || errors[`color_stock:${c?.id}`] ||
              combo.option_value_ids.some(id => errors[`option_stock:${id}`]);
            return <tr key={key} data-shelf={key} data-invalid={invalid || undefined}
              onFocus={() => setEditing(key)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setEditing(''); }}>
              <td><bdi>{label}</bdi>{hidden(row) && <small>{t('مخفي','Hidden','شاراوە')}</small>}{level === 'color' && <small>{t('قديم','Legacy','کۆن')}</small>}</td>
              <td>{c ? <span className="vm-line"><Swatch hex={c.hex} /><bdi>{c.name_en}</bdi></span> : '—'}</td>
              <td><label><span>{source.reserved ? t('الكمية الكلية','On hand','کۆی گشتی') : qty}<span className="sr-only"> {title}</span></span>{quantity(row)}</label>
                {source.reserved > 0 && <small>{t('محجوز','Held','گیراو')} {source.reserved} · {t('متاح','Available','بەردەست')} {Math.max(0, state.available ?? 0)}</small>}</td>
              <td><label><span>{low}<span className="sr-only"> {title}</span></span>{threshold(row)}</label></td>
              <td><span className="vm-status" data-state={state.key}>{state.key === 'preorder' ? '—' : labels[state.key]}</span></td>
              <td>{level === 'variant' && <button type="button" className="vm-icon" aria-label={`${t('تفاصيل التركيبة','Combination details','وردەکاری پێکهاتە')} · ${title}`}
                onClick={() => edit(row)}><SlidersHorizontal size={16} /></button>}</td>
            </tr>;
          })}</tbody>
        </table>}
    </> : <div className="vm-empty">{t('لا توجد خيارات للبيع المباشر','No direct-sale options','هەڵبژاردەی فرۆشتنی ڕاستەوخۆ نییە')}</div>}
  </div>;
}
