import { useEffect, useState } from 'react';
import type { CouponSelection } from '@levonis/pricing/coupons';
import { Check, Package, Pencil, Plus, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api } from '../../lib/api';
import { toast } from '../../lib/toastStore';
import { FieldGroup, SearchInput, StatusTabs } from '../adminKit';
import { Button, IconButton } from '../ui/Button';
import { ErrorState } from '../ui/AsyncStates';
import { Overlay } from '../ui/Overlay';

type Name = { id: string; name_en: string; name_ar: string; name_ckb: string };
export interface Product extends Name {
  sku: string | null;
  status: string;
  groups: (Name & { values: Name[] })[];
  colors: (Name & { hex: string })[];
  links: { color_id: string; group_id: string; option_value_id: string }[];
}
type Choice = CouponSelection & { product?: Product };
export type Targets = Choice[] | null;

export function targetsForSave(targets: Targets) {
  return targets?.map(({ product_id, option_value_ids, color_id }) => ({ product_id, option_value_ids, color_id })) ?? null;
}

function useProductName() {
  const { lang } = useLanguage();
  return (p: Name) => p[`name_${lang}`] || p.name_en || p.name_ar || p.id;
}

function compatible(p: Product, ids: string[], color: string) {
  return p.groups.every(group => {
    const selected = group.values.find(v => ids.includes(v.id));
    if (!selected) return true;
    const links = p.links.filter(l => l.color_id === color && l.group_id === group.id);
    return !links.length || links.some(l => l.option_value_id === selected.id);
  });
}

function available(t: Choice) {
  const p = t.product;
  return !!p && t.option_value_ids.every(id => p.groups.some(g => g.values.some(v => v.id === id))) &&
    (!t.color_id || (p.colors.some(c => c.id === t.color_id) && compatible(p, t.option_value_ids, t.color_id)));
}

export function canSaveTargets(targets: Targets) {
  return targets === null || (targets.length > 0 && targets.length <= 50 && targets.every(available));
}

function ProductSearch({ chosen, add, close }: { chosen: Choice[]; add: (p: Product) => void; close: () => void }) {
  const { loc } = useLanguage();
  const name = useProductName();
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<unknown>();
  const [page, setPage] = useState<{ products: Product[]; more: boolean }>();
  useEffect(() => {
    let live = true;
    setError(null);
    setPage(undefined);
    const params = new URLSearchParams({ search: query.slice(0, 100), offset: String(offset) });
    api.get<{ products: Product[]; more: boolean }>('/api/admin/coupons/products?' + params)
      .then(data => { if (live) setPage(data); })
      .catch(e => { if (live) setError(e); });
    return () => { live = false; };
  }, [query, offset, retry]);
  return (
    <div className="adm-stack" style={{ gap: 6 }}>
      <div className="adm-row" onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault(); }}>
        <div className="adm-grow">
          <SearchInput autoFocus value={query} onChange={q => { setOffset(0); setQuery(q); }}
            placeholder={loc('ابحث باسم المنتج أو SKU', 'Search by product or SKU', 'بە ناوی بەرهەم یان SKU بگەڕێ')} />
        </div>
        {!!chosen.length && <IconButton variant="ghost" label={loc('إغلاق البحث', 'Close search', 'داخستنی گەڕان')} icon={<X size={18} />} onClick={close} />}
      </div>
      {error ? <ErrorState compact error={error} onRetry={() => setRetry(r => r + 1)} />
        : !page ? <p role="status" className="adm-small">{loc('جارٍ البحث…', 'Searching…', 'دەگەڕێت…')}</p>
        : !page.products.length ? <p role="status" className="adm-small">{loc('لا توجد منتجات مطابقة', 'No matching products', 'هیچ بەرهەمێک نەدۆزرایەوە')}</p>
        : <div className="adm-grid" style={{ gap: 6, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,260px),1fr))' }}>
          {page.products.map(p => {
            const picked = chosen.some(t => t.product_id === p.id);
            return (
              <Button key={p.id} size="sm" disabled={picked} onClick={() => add(p)}
                style={{ justifyContent: 'start', textAlign: 'start', whiteSpace: 'normal', paddingBlock: 6 }}
                icon={picked ? <Check size={16} /> : <Plus size={16} />}>
                <span style={{ overflowWrap: 'anywhere' }}>
                  <bdi>{name(p)}</bdi>
                  {p.status !== 'active' && <span className="adm-muted"> · {p.status === 'draft'
                    ? loc('مسودة', 'Draft', 'ڕەشنووس') : loc('مخفي', 'Hidden', 'شاراوە')}</span>}
                  {p.sku && <small dir="ltr" className="adm-muted" style={{ display: 'block' }}>{p.sku}</small>}
                </span>
              </Button>
            );
          })}
        </div>}
      {page && (offset > 0 || page.more) && <div className="adm-row">
        <Button size="sm" variant="ghost" disabled={!offset} onClick={() => setOffset(offset - 8)}>{loc('السابق', 'Previous', 'پێشوو')}</Button>
        <Button size="sm" variant="ghost" disabled={!page.more} onClick={() => setOffset(offset + 8)}>{loc('التالي', 'Next', 'دواتر')}</Button>
      </div>}
    </div>
  );
}

function ProductFilters({ target, update, remove }: { target: Choice; update: (t: Choice) => void; remove: () => void }) {
  const { loc } = useLanguage();
  const name = useProductName();
  const { product: p, option_value_ids: ids, color_id: color } = target;
  const label = p ? name(p) : target.product_id;
  const swatch = p?.colors.find(c => c.id === color)?.hex;
  return (
    <div className="adm-panel adm-stack" style={{ padding: '4px 12px 12px', gap: 4 }}>
      <div className="adm-row">
        <Package size={17} aria-hidden />
        <strong className="adm-grow" style={{ fontSize: 14, overflowWrap: 'anywhere' }}><bdi>{label}</bdi></strong>
        <IconButton variant="ghost" label={loc('إزالة', 'Remove', 'لابردن') + ' ' + label} icon={<X size={16} />} onClick={remove} />
      </div>
      {!p || !available(target)
        ? <p role="alert" className="adm-small">{loc('الاختيار غير متاح. أزله وأعد اختيار المنتج.', 'Selection unavailable. Remove it and select the product again.', 'هەڵبژاردەکە بەردەست نییە. لایببە و دووبارە بەرهەمەکە هەڵبژێرە.')}</p>
        : <div className="adm-grid">
          {p.groups.map(group => {
            const inGroup = (id: string) => group.values.some(v => v.id === id);
            const other = ids.filter(id => !inGroup(id));
            return <label className="adm-stack adm-small" key={group.id} style={{ gap: 4 }}>
              <bdi>{name(group)}</bdi>
              <select className="lv-input" value={ids.find(inGroup) ?? ''} onChange={e => {
                update({ ...target, option_value_ids: e.target.value ? [...other, e.target.value] : other });
              }}>
                <option value="">{loc('الكل', 'Any', 'هەموو')}</option>
                {group.values.map(v => <option key={v.id} value={v.id}
                  disabled={!!color && !compatible(p, [...other, v.id], color)}>{name(v)}</option>)}
              </select>
            </label>;
          })}
          {!!p.colors.length && <label className="adm-stack adm-small" style={{ gap: 4 }}>
            <span className="adm-row">
              {loc('اللون', 'Color', 'ڕەنگ')}
              {swatch && <span aria-hidden style={{ width: 13, height: 13, borderRadius: 3, backgroundColor: swatch, border: '1px solid var(--adm-line)' }} />}
            </span>
            <select className="lv-input" value={color ?? ''} onChange={e => update({ ...target, color_id: e.target.value || null })}>
              <option value="">{loc('جميع الألوان', 'Any color', 'هەموو ڕەنگەکان')}</option>
              {p.colors.map(c => <option key={c.id} value={c.id} disabled={!compatible(p, ids, c.id)}>{name(c)}</option>)}
            </select>
          </label>}
        </div>}
    </div>
  );
}

export function CouponProducts({ value, onChange }: { value: Targets; onChange: (next: Targets) => void }) {
  const { loc } = useLanguage();
  const [searching, setSearching] = useState(false);
  const [previous, setPrevious] = useState<Choice[]>([]);
  const label = loc('ينطبق على', 'Applies to', 'بۆ');
  return (
    <FieldGroup legend={label}>
      <div className="adm-stack">
        <div className="adm-row">
          <StatusTabs label={label} options={[
            { id: 'all', label: loc('كل المنتجات', 'All products', 'هەموو بەرهەمەکان') },
            { id: 'selected', label: loc('منتجات محددة', 'Selected products', 'بەرهەمە دیاریکراوەکان') },
          ]} value={value === null ? 'all' : 'selected'} onChange={id => {
            if (id === 'all' && value) { setPrevious(value); onChange(null); }
            if (id === 'selected' && !value) onChange(previous);
          }} />
        </div>
        {value && <>
          <p className="adm-small adm-muted">{loc(
            'يُخصم فقط من المنتجات المحددة. يمكنك تخصيص الخيارات واللون لكل منتج.',
            'Only selected items get the discount. You can narrow each product by option and color.',
            'تەنها بەرهەمە دیاریکراوەکان داشکاندنیان بۆ دەکرێت. دەتوانیت هەڵبژاردە و ڕەنگی هەر بەرهەمێک دیاری بکەیت.'
          )}</p>
          {value.map(t => <ProductFilters key={t.product_id} target={t}
            update={next => onChange(value.map(x => x === t ? next : x))}
            remove={() => onChange(value.filter(x => x !== t))} />)}
          {value.length >= 50 ? <p className="adm-small">{loc('الحد 50 منتجاً', 'Limit of 50 products', 'زۆرترین ٥٠ بەرهەم')}</p>
            : !value.length || searching ? <ProductSearch chosen={value} close={() => setSearching(false)} add={product => {
              onChange([...value, { product, product_id: product.id, option_value_ids: [], color_id: null }]);
              setSearching(false);
            }} />
            : <div><Button size="sm" icon={<Plus size={16} />} onClick={() => setSearching(true)}>
              {loc('إضافة منتج آخر', 'Add another product', 'بەرهەمێکی تر زیاد بکە')}
            </Button></div>}
        </>}
      </div>
    </FieldGroup>
  );
}

export function CouponScope({ code, targets, editPath, onSaved }: {
  code: string; targets: Targets | undefined; editPath?: string; onSaved: (next: Targets) => void;
}) {
  const { loc } = useLanguage();
  const name = useProductName();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Targets>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const edit = loc('تعديل المنتجات', 'Edit products', 'دەستکاری بەرهەمەکان');
  const save = async () => {
    if (!editPath || !canSaveTargets(draft)) return;
    setSaving(true);
    setFailed(false);
    try {
      await api.patch(editPath, { targets: targetsForSave(draft) });
      onSaved(draft);
      setEditing(false);
      toast.success(loc('تم تحديث المنتجات', 'Products updated', 'بەرهەمەکان نوێ کرانەوە'), { id: 'admin-coupon', duration: 2500 });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="adm-row adm-small" style={{ marginInline: 16, borderBlock: '1px solid var(--adm-line)', minHeight: 46 }}>
      <Package size={16} aria-hidden />
      <div className="adm-grow" style={{ overflowWrap: 'anywhere' }}>
        {targets === null ? loc('كل المنتجات', 'All products', 'هەموو بەرهەمەکان')
          : !targets ? loc('شروط خاصة', 'Custom rules', 'مەرجی تایبەت')
          : !targets.length ? loc('لا توجد منتجات', 'No products', 'بەرهەم نییە')
          : targets.slice(0, 2).map(t => {
            const p = t.product;
            const labels = p ? [name(p), ...p.groups.flatMap(g => g.values.filter(v => t.option_value_ids.includes(v.id)).map(name)),
              ...p.colors.filter(c => c.id === t.color_id).map(name)] : [t.product_id];
            if (!available(t)) labels.push(loc('غير متاح', 'Unavailable', 'بەردەست نییە'));
            return <div key={t.product_id}><bdi>{labels.join(' · ')}</bdi></div>;
          })}
        {targets && targets.length > 2 && <bdi dir="ltr">+{targets.length - 2}</bdi>}
      </div>
      {editPath && targets !== undefined && <IconButton variant="ghost" label={edit + ' ' + code} title={edit}
        icon={<Pencil size={16} />} onClick={() => { toast.dismiss('admin-coupon'); setDraft(targets); setFailed(false); setEditing(true); }} />}
      <Overlay open={editing} onClose={() => { if (!saving) setEditing(false); }} label={edit} dirty={draft !== targets && !saving}
        panelClassName="max-h-[88dvh] overflow-y-auto"
        panelMotion={{ style: { inlineSize: 'min(580px,100%)', borderRadius: 10 } }}>
        <div className="adm-stack" style={{ padding: 16 }}>
          <h3 style={{ overflowWrap: 'anywhere' }}>{edit} · <bdi dir="ltr">{code}</bdi></h3>
          <fieldset disabled={saving} style={{ minInlineSize: 0 }}>
            <CouponProducts value={draft} onChange={next => { setDraft(next); setFailed(false); }} />
          </fieldset>
          {failed && <p role="alert" className="lv-alert lv-alert-danger">{loc('تعذّر الحفظ. تحقق من المنتجات وحاول مجدداً.', 'Could not save. Check the products and try again.', 'پاشەکەوت نەکرا. بەرهەمەکان بپشکنە و دووبارە هەوڵ بدەرەوە.')}</p>}
          <div className="adm-row" style={{ justifyContent: 'end' }}>
            <Button disabled={saving} onClick={() => setEditing(false)}>{loc('إلغاء', 'Cancel', 'پاشگەزبوونەوە')}</Button>
            <Button variant="primary" className="adm-primary" disabled={!canSaveTargets(draft)} loading={saving} onClick={save}>
              {loc('حفظ', 'Save', 'پاشەکەوتکردن')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
