import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Eye, EyeOff, Image as ImageIcon, Search, X } from 'lucide-react';
import SafeImage from '../../../ui/SafeImage';
import { useV2Lang } from '../v2/v2Ui';
import { btnGhost, TextInput } from '../formUi';
import type { FormColor, FormGroup, FormValue } from '../model';

export function useText() {
  const lang = useV2Lang();
  return (ar: string, en: string, ckb: string) => lang === 'en' ? en : lang === 'ckb' ? ckb : ar;
}

export function matches(item: FormColor | FormValue, query: string) {
  if (!query.trim()) return true;
  return [item.name_en, item.name_ar, item.name_ckb, item.sku_part, 'hex' in item ? item.hex : item.variant_label]
    .some(text => text?.toLowerCase().includes(query.trim().toLowerCase()));
}

export function Thumbnail({ url }: { url?: string }) {
  return url ? <SafeImage src={url} sizes="38px" alt="" aspect="auto" fit="cover" className="vm-thumb" bgClassName="bg-surface" />
    : <span className="vm-thumb"><ImageIcon size={16} aria-hidden /></span>;
}

export function Swatch({ hex }: { hex: string }) {
  return <span className="vm-swatch flex-none rounded-full" style={{ backgroundColor: hex }} aria-hidden />;
}

export function SearchBox({ value, set, label }: { value: string; set: (value: string) => void; label: string }) {
  return <div className="vm-search relative">
    <Search size={16} aria-hidden />
    <TextInput dir="auto" type="search" aria-label={label} placeholder={label} value={value} onChange={e => set(e.target.value)} />
  </div>;
}

export function Visibility({ item, set }: { item: FormValue | FormColor; set: (active: boolean) => void }) {
  const t = useText();
  const label = item.active ? t('معروض', 'Visible', 'دیار') : t('مخفي', 'Hidden', 'شاراوە');
  const Icon = item.active ? Eye : EyeOff;
  return <button type="button" className="vm-icon" role="switch" aria-checked={item.active}
    title={label} aria-label={`${t('الظهور','Visibility','دەرکەوتن')} · ${item.name_en}`}
    onClick={() => set(!item.active)}><Icon size={17} /></button>;
}

export function Drawer({ title, name, children, onClose, onDone, action }: {
  title: string; name?: string; children: React.ReactNode; onClose: () => void; onDone?: () => void; action?: string;
}) {
  const t = useText();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    const field = dialog.querySelector<HTMLElement>('[aria-invalid=true], [data-vm-focus]');
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
    return () => {
      dialog.close();
      document.body.style.overflow = previous;
    };
  }, []);
  return <dialog className="vm-drawer fixed inset-0 m-0 ms-auto h-dvh max-w-none border-0 bg-surface p-0" ref={ref} aria-labelledby={heading}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="vm-sheet grid h-full">
      <header className="flex items-center justify-between">
        <h3 id={heading}>{title}{name && <bdi className="block overflow-auto">{name}</bdi>}</h3>
        <button type="button" className="vm-icon" aria-label={t('إغلاق','Close','داخستن')} onClick={onClose}><X size={20} /></button>
      </header>
      <div className="vm-body overflow-y-auto overscroll-contain">{children}</div>
      <footer className="flex items-center justify-between">
        {onDone ? <button type="button" onClick={onClose} className={btnGhost}>{t('إلغاء','Cancel','هەڵوەشاندنەوە')}</button>
          : <small>{t('تُحفظ التغييرات عند حفظ المنتج','Changes are saved with the product','گۆڕانکارییەکان لەگەڵ بەرهەمەکە پاشەکەوت دەکرێن')}</small>}
        <button type="button" className="vm-primary" onClick={onDone ?? onClose}>
          <Check size={16} />{action ?? t('تم','Done','تەواو')}
        </button>
      </footer>
    </div>
  </dialog>;
}

export function LinkPicker({ groups, selected, set }: {
  groups: FormGroup[]; selected: string[]; set: (ids: string[]) => void;
}) {
  const t = useText();
  const [specific, setSpecific] = useState(!!selected.length);
  const [query, setQuery] = useState('');
  const name = useId();
  const results = groups.map(g => ({ ...g, values: g.values.filter(v => matches(v, query)) })).filter(g => g.values.length);
  const shown = results.flatMap(g => g.values.map(v => v.id));
  const selectedSet = new Set(selected);
  return <fieldset className="vm-links">
    <legend>{t('ربط الخيارات','Option compatibility','بەستنی هەڵبژاردەکان')}</legend>
    <label><input type="radio" name={name} checked={!specific} onChange={() => { setSpecific(false); set([]); }} />
      {t('متاح لجميع الخيارات','Available for all options','بۆ هەموو هەڵبژاردەکان بەردەستە')}</label>
    <label><input type="radio" name={name} checked={specific} onChange={() => setSpecific(true)} />
      {t('متاح لخيارات محددة','Available for specific options','بۆ هەڵبژاردەی دیاریکراو بەردەستە')}</label>
    <small>{t('عند الربط يبقى المخزون السابق محفوظًا. حدّد الكمية لكل تركيبة جديدة في المخزون قبل الحفظ.',
      'Existing quantities stay on their original rows. Enter stock for new combinations before saving.',
      'بڕەکان لە ڕیزی سەرەکی دەمێننەوە. پێش پاشەکەوتکردن بڕی پێکهاتە نوێیەکان بنووسە.')}</small>
    {specific && <>
      <small>{t('يكفي اختيار واحد داخل كل مجموعة. يجب أن تتطابق جميع المجموعات المحددة. من دون تحديد يتاح اللون للجميع.',
        'Match any selected value within a group and every selected group. An empty selection allows all options.',
        'لە هەر گرووپێک یەک هەڵبژاردە بەسە، هەموو گرووپە دیاریکراوەکان دەبێت بگونجێن. بەبێ دیاریکردن بۆ هەمووان بەردەستە.')}</small>
      <SearchBox label={t('بحث في الخيارات','Find options','گەڕان لە هەڵبژاردەکان')} value={query} set={setQuery} />
      <div className="vm-bar">
        <strong>{selected.length} {t('محدد','selected','دیاریکراو')}</strong>
        <button type="button" className="vm-text" onClick={() => set([...new Set([...selected, ...shown])])}>
          {query ? t('تحديد النتائج','Select results','دیاریکردنی ئەنجامەکان') : t('تحديد الكل','Select all','دیاریکردنی هەموو')}</button>
        <button type="button" className="vm-text" onClick={() => set([])}>{t('مسح التحديد','Clear selection','سڕینەوەی دیاریکراوەکان')}</button>
      </div>
      {!shown.length && <p>{t('لا توجد نتائج','No results','هیچ ئەنجامێک نییە')}</p>}
      <div className="vm-picks overflow-auto">
        {results.map(g => <div key={g.id}>
          <strong dir="auto">{g.name_en}</strong>
          {g.values.map(v => <label key={v.id}>
            <input type="checkbox" checked={selectedSet.has(v.id)}
              onChange={e => set(e.target.checked ? [...selected, v.id] : selected.filter(id => id !== v.id))} />
            <bdi>{v.name_en || v.id}</bdi>
            {!v.active && <EyeOff size={14} />}
          </label>)}
        </div>)}
      </div>
    </>}
  </fieldset>;
}
