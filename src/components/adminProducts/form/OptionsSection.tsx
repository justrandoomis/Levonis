/** Section 5 edits the product's live relation and Pricing V2 drafts.
 * Only navigation, filters and the pending bulk-link choice live here. */
import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Copy, Ellipsis, GripVertical, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { Field, ImgSlot, Grid, Qty, TextInput, Toggle } from './formUi';
import { useV2 } from './v2/useV2Pricing';
import { signedUsd, usdText, iqdText, lowestPrice, optionDimsHeading } from './v2/v2Model';
import { useV2Lang, useV2Strings } from './v2/v2Ui';
import { ModelDiscount } from './v2/ModelPriceSelector';
import { Drawer, LinkPicker, matches, SearchBox, Swatch, Thumbnail, useText, Visibility } from './variants/Controls';
import { InventoryTable, allRows } from './variants/InventoryTable';
import {
  copyOption, directEnabled, inventoryRows, linkColors, newVariant, statusOf, tabFor,
  type InventoryRow, type Jump, type ProductStock, type Tab,
} from './variants/variantState';
import './variants/variants.css';
import {
  deriveInventoryMode,
  cleanDanglingImageBindings,
  combinationKey,
  emptyFulfillment,
  emptyPrices,
  localId,
  inheritedDimensionsForSelection,
  type FormColor,
  type FormGroup,
  type FormFulfillment,
  type FormTransport,
  type FormVariant,
  type FormValue,
  type RelationsState,
} from './model';
import { emptyDimensions, type ProductDimensionsV2 } from '../../../lib/productTypes';
import { DimensionsSection } from './DimensionsSection';

/**
 * The dollar price selectors the form mounts in section ٥ (Pricing V2, spec
 * §5.4): one per model card, one per colour card, the SKU result line in each
 * exact-stock row, and the colours' bulk bar.
 */
export interface OptionsPricingV2 {
  /**
   * `isModel`: the value belongs to the model group (the first group) — a fixed price and a discount name a model only.
   * `onDims`: the «أبعاد الخيار» patcher of the value — «تكلفة مختلفة» edits the same weight and box (row 247).
   */
  model: (value: FormValue, isModel: boolean, onDims: (dimensions: ProductDimensionsV2) => void) => React.ReactNode;
  colour: (color: FormColor) => React.ReactNode;
  combo?: (combo: { option_value_ids: string[]; color_id: string | null }) => React.ReactNode;
  colourBar?: React.ReactNode;
}

type Editor = { kind: 'option' | 'color' | 'variant'; id: string } | { kind: 'bulk'; ids: string[] };

export function OptionsSection({
  rel,
  setRel,
  baseDimensions,
  errors,
  pricingV2, product, jump, onJumpHandled,
}: {
  rel: RelationsState;
  setRel: (fn: (r: RelationsState) => RelationsState) => void;
  /** Product measurements inherited by every selection rung. */
  baseDimensions: ProductDimensionsV2;
  errors: Record<string, string>;
  /** The dollar price selectors (Pricing V2); absent, the section edits structure only. */
  pricingV2?: OptionsPricingV2;
  product: ProductStock;
  jump?: Jump | null;
  onJumpHandled?: () => void;
}) {
  // Every mutation re-derives the inventory source, so the explainer strip,
  // the section summary and the saved wire all tell the same story.
  const setRelAuto = (fn: (r: RelationsState) => RelationsState) =>
    setRel((r) => {
      const next = cleanDanglingImageBindings(fn(r));
      return { ...next, inventory_mode: deriveInventoryMode(next) };
    });

  const t = useText();
  const lang = useV2Lang();
  const v2 = useV2();
  const s = useV2Strings();
  const prefix = useId();
  const container = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>('options');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [menu, setMenu] = useState('');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(allRows);
  const [bulkLinks, setBulkLinks] = useState<string[]>([]);
  const [fallbackSelection, setFallbackSelection] = useState<string[]>([]);
  const [serverError, setServerError] = useState<Jump | null>(null);
  const selected = rel.colors.filter(c => v2 ? v2.selectedColours.has(c.id) : fallbackSelection.includes(c.id)).map(c => c.id);
  const toggle = (id: string) => v2 ? v2.toggleColour(id) : setFallbackSelection(ids =>
    ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  const clear = () => v2 ? v2.clearColours() : setFallbackSelection([]);
  const visible = rel.colors.filter(c => matches(c, query));
  const all = visible.length > 0 && visible.every(c => selected.includes(c.id));
  const rows = React.useMemo(() => inventoryRows(rel, product), [rel, product]);
  const values = rel.groups.flatMap(g => g.values);
  const optionById = new Map(values.map(v => [v.id, v]));
  const colorById = new Map(rel.colors.map(c => [c.id, c]));
  const name = (v: FormValue | FormColor) => v.name_en || v.name_ar || v.name_ckb || t('بدون اسم','Unnamed','بێ ناو');
  const inventory = t('المخزون','Inventory','کۆگا');
  const edit = t('تعديل','Edit','دەستکاری');
  const addGroupLabel = t('إضافة مجموعة','Add group','زیادکردنی گرووپ');
  const addColorLabel = t('إضافة لون','Add colour','زیادکردنی ڕەنگ');
  const addValueLabel = t('إضافة خيار','Add option','زیادکردنی هەڵبژاردە');
  const directText = t('مباشر','Direct','ڕاستەوخۆ');
  const preText = t('طلب مسبق','Pre-order','پێش‌داواکاری');
  const tabs = [
    ['options', t('الخيارات والموديلات','Options & models','هەڵبژاردە و مۆدێلەکان'), values.length],
    ['colors', t('الألوان','Colours','ڕەنگەکان'), rel.colors.length],
    ['inventory', inventory, rows.length],
  ] as const;
  const switchTab = (next: Tab) => { setTab(next); setMenu(''); };
  const openStock = (model = '', color = '') => {
    setFilters({ ...allRows, model, color });
    switchTab('inventory');
    requestAnimationFrame(() => container.current?.scrollIntoView({ block: 'start' }));
  };
  const focusGroup = React.useCallback((id: string) => {
    setCollapsed(prev => prev.filter(x => x !== id));
    requestAnimationFrame(() => document.getElementById(`${prefix}-group-${id}`)?.focus());
  }, [prefix]);

  // A fresh jump is issued on each save attempt, even for the same field.
  // Do not keep changing tabs as validateForm runs on each keystroke.
  useEffect(() => {
    if (!jump) return;
    const next = tabFor(jump.key);
    if (!next) return;
    setServerError(jump.message ? jump : null);
    setQuery('');
    setFilters(allRows);
    switchTab(next);
    const id = jump.key.slice(jump.key.indexOf(':') + 1);
    if (jump.key.startsWith('group:')) focusGroup(id);
    else if (next === 'colors') setEditor({ kind: 'color', id });
    else if (jump.key.startsWith('value')) setEditor({ kind: 'option', id });
    else if (next === 'inventory') {
      const invalidVariant = jump.key.startsWith('variant:') && rows.find(row => row.variant?.id === id);
      if (invalidVariant && !/stock|reserved/.test(jump.message ?? '')) {
        setEditor({ kind: 'variant', id: invalidVariant.key });
      }
      requestAnimationFrame(() => {
        const first = container.current?.querySelector<HTMLTableRowElement>('tr[data-invalid]');
        const input = first?.querySelectorAll<HTMLInputElement>('input')[jump.key === 'low_stock_threshold' ? 1 : 0];
        input?.focus();
        input?.scrollIntoView({ block: 'center' });
      });
    }
    onJumpHandled?.();
  }, [jump, onJumpHandled, focusGroup, rows]);

  const fieldErrors = serverError?.message ? { ...errors, [serverError.key]: serverError.message } : errors;
  const tabError = (next: Tab) => Object.keys(fieldErrors).some(key => tabFor(key) === next);
  const close = () => { setEditor(null); setMenu(''); };
  const confirmRemoval = (label: string, count: number) => window.confirm(t(
    `حذف «${label}»؟ ستُزال الروابط و${count} من صفوف المخزون المرتبطة وكمياتها. تبقى الصور في المعرض. قد تصبح الألوان بلا روابط متاحة للجميع.`,
    `Delete “${label}”? Links and ${count} related inventory rows including their quantities will be removed. Images stay in the gallery. Colours without links become global.`,
    `«${label}» بسڕدرێتەوە؟ بەستەرەکان و ${count} ڕیزی کۆگا لەگەڵ بڕەکانیان دەسڕدرێنەوە. وێنەکان دەمێننەوە. ڕەنگی بێ بەستەر بۆ هەمووان بەردەست دەبێت.`));
  const addGroup = () => {
    const id = localId('og');
    setRelAuto(r => ({ ...r, groups: [...r.groups, { id, name_en: '', sort: r.groups.length, active: true, values: [] }] }));
    focusGroup(id);
  };

  const patchGroup = (id: string, patch: Partial<FormGroup>) =>
    setRelAuto((r) => ({ ...r, groups: r.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)) }));

  const removeGroup = (id: string) =>
    setRelAuto((r) => {
      const gone = new Set((r.groups.find((g) => g.id === id)?.values ?? []).map((v) => v.id));
      return {
        ...r,
        groups: r.groups.filter((g) => g.id !== id),
        // A link or a variant pointing at a removed value would be a dangling
        // reference the server would reject, so they are cleaned here too.
        colors: r.colors.map((c) => ({
          ...c,
          option_value_ids: c.option_value_ids.filter((v) => !gone.has(v)),
        })),
        variants: r.variants.filter((v) => !v.option_value_ids.some((x) => gone.has(x))),
      };
    });

  const addValue = (groupId: string) => {
    const id = localId('ov');
    setRelAuto((r) => {
      const current = r.groups.flatMap((g) => g.values).flatMap((v) => v.fulfillments).filter((f) => f.enabled);
      const direct = current.length === 0 || current.some((f) => f.fulfillment_type === 'direct_sale');
      const preorder = current.some((f) => f.fulfillment_type === 'pre_order');
      return {
        ...r,
        groups: r.groups.map((g) =>
          g.id === groupId
            ? {
                ...g,
                values: [
                  ...g.values,
                  {
                    id,
                    name_en: '',
                    sku_part: '',
                    image: '',
                    sort: g.values.length,
                    active: true,
                    stock: null,
                    reserved: 0,
                    low_stock_threshold: null,
                    ...emptyPrices(),
                    availability_type: '',
                    lead_time_text: '',
                    lead_time_min_days: null,
                    lead_time_max_days: null,
                    variant_key: '',
                    variant_label: '',
                    fulfillments: [
                      emptyFulfillment('direct_sale', direct),
                      emptyFulfillment('pre_order', preorder),
                    ],
                    dimensions: emptyDimensions(),
                  },
                ],
              }
            : g
        ),
      };
    });

    setEditor({ kind: 'option', id });
    setCollapsed(prev => prev.filter(x => x !== groupId));
  };
  const patchValue = (groupId: string, id: string, patch: Partial<FormValue>) =>
    setRelAuto((r) => ({
      ...r,
      groups: r.groups.map((g) =>
        g.id === groupId ? { ...g, values: g.values.map((v) => (v.id === id ? { ...v, ...patch } : v)) } : g
      ),
      // Once another model uses colour stock the product switches to exact
      // combination inventory. Keep this option's colour-less shelf in sync
      // with the option input so a mixed product never saves a stale number.
      variants: 'stock' in patch || 'low_stock_threshold' in patch
        ? r.variants.map((variant) =>
            variant.color_id === null && variant.option_value_ids.length === 1 && variant.option_value_ids[0] === id
              ? {
                  ...variant,
                  ...('stock' in patch ? { stock: patch.stock ?? null } : {}),
                  ...('low_stock_threshold' in patch
                    ? { low_stock_threshold: patch.low_stock_threshold ?? null }
                    : {}),
                }
              : variant
          )
        : r.variants,
    }));

  const removeValue = (groupId: string, id: string) =>
    setRelAuto((r) => ({
      ...r,
      groups: r.groups.map((g) => (g.id === groupId ? { ...g, values: g.values.filter((v) => v.id !== id) } : g)),
      colors: r.colors.map((c) => ({ ...c, option_value_ids: c.option_value_ids.filter((x) => x !== id) })),
      variants: r.variants.filter((v) => !v.option_value_ids.includes(id)),
    }));

  const addColor = () => {
    const id = localId('pc');
    setRelAuto((r) => ({
      ...r,
      colors: [
        ...r.colors,
        {
          id,
          name_en: '',
          hex: '#000000',
          image: '',
          sku_part: '',
          sort: r.colors.length,
          active: true,
          stock: null,
          reserved: 0,
          low_stock_threshold: null,
          option_value_ids: [],
          dimensions: emptyDimensions(),
          ...emptyPrices(),
        },
      ],
    }));

    setQuery('');
    setEditor({ kind: 'color', id });
  };

  const patchColor = (id: string, patch: Partial<FormColor>) =>
    setRelAuto((r) => ({ ...r, colors: r.colors.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const hiddenColors = rel.colors.filter((c) => !c.active).length;
  const showAllColors = () =>
    setRelAuto((r) => ({ ...r, colors: r.colors.map((c) => ({ ...c, active: true })) }));

  /**
   * The compact option/colour slots are views onto product_images. They do
   * not own a second URL field: upload replaces/adds the bound media row and
   * clearing the slot merely returns that row to the general gallery.
   */
  const boundImage = (kind: 'option' | 'color', id: string) =>
    rel.images.find((image) =>
      kind === 'option' ? image.option_value_id === id : image.color_id === id
    );
  const setBoundImage = (
    kind: 'option' | 'color',
    id: string,
    asset: {
      url: string;
      key: string;
      width: number | null;
      height: number | null;
      bytes: number | null;
      content_type: string;
    } | null
  ) =>
    setRelAuto((r) => {
      const found = r.images.find((image) =>
        kind === 'option' ? image.option_value_id === id : image.color_id === id
      );
      if (asset === null) {
        if (!found) return r;
        return {
          ...r,
          images: r.images.map((image) =>
            image.id === found.id
              ? {
                  ...image,
                  option_value_id: kind === 'option' ? null : image.option_value_id,
                  color_id: kind === 'color' ? null : image.color_id,
                }
              : image
          ),
        };
      }
      const patch = {
        url: asset.url,
        r2_key: asset.key,
        width: asset.width,
        height: asset.height,
        bytes: asset.bytes,
        content_type: asset.content_type,
        source_url: '',
        option_value_id: kind === 'option' ? id : null,
        color_id: kind === 'color' ? id : null,
        variant_id: null,
      };
      if (found) {
        return {
          ...r,
          images: r.images.map((image) => (image.id === found.id ? { ...image, ...patch } : image)),
        };
      }
      return {
        ...r,
        images: [
          ...r.images,
          {
            id: localId('pi'),
            alt_en: '',
            sort_order: r.images.length,
            is_primary: r.images.length === 0,
            alt_ar: '',
            alt_ckb: '',
            ...patch,
          },
        ],
      };
    });

  const removeColor = (id: string) =>
    setRelAuto((r) => ({
      ...r,
      colors: r.colors.filter((c) => c.id !== id),
      variants: r.variants.filter((v) => v.color_id !== id),
      images: r.images.map((i) => (i.color_id === id ? { ...i, color_id: null } : i)),
    }));


  const duplicate = (g: FormGroup, source: FormValue) => {
    const id = localId('ov');
    const copy = copyOption(source, id);
    const next = [...g.values];
    next.splice(g.values.indexOf(source) + 1, 0, copy);
    patchGroup(g.id, { values: next });
    if (v2?.money && v2.draft?.models[source.id]) {
      v2.setDraft(d => ({ ...d, models: { ...d.models, [id]: { ...d.models[source.id] } } }));
    }
    setMenu('');
    setEditor({ kind: 'option', id });
  };
  const move = (g: FormGroup, index: number, step: number) => {
    const next = [...g.values];
    next.splice(index + step, 0, ...next.splice(index, 1));
    patchGroup(g.id, { values: next });
    setMenu('');
  };

  const patchCombination = (
    combo: { option_value_ids: string[]; color_id: string | null },
    patch: Partial<FormVariant>
  ) =>
    setRelAuto((r) => {
      const key = combinationKey(combo);
      const found = r.variants.find((v) => combinationKey(v) === key);
      if (found) {
        return { ...r, variants: r.variants.map((v) => (v.id === found.id ? { ...v, ...patch } : v)) };
      }
      const made = { ...newVariant(combo), ...patch };
      return { ...r, variants: [...r.variants, made] };
    });

  const setCombinationStock = (
    combo: { option_value_ids: string[]; color_id: string | null },
    stock: number | null,
    low_stock_threshold?: number | null
  ) =>
    patchCombination(
      combo,
      low_stock_threshold === undefined ? { stock } : { stock, low_stock_threshold }
    );


  const setStock = (row: InventoryRow, patch: Partial<Pick<FormVariant, 'stock' | 'low_stock_threshold'>>) => {
    const { combo, level } = row;
    if (level === 'base') product.update(patch);
    if (level === 'color') patchColor(combo.color_id!, patch);
    if (level === 'option') {
      const id = combo.option_value_ids[0];
      const group = rel.groups.find(g => g.values.some(v => v.id === id))!;
      patchValue(group.id, id, patch);
    }
    if (level === 'variant') patchCombination(combo, patch);
  };
  const quantity = (row: InventoryRow) => {
    const { level, combo, source } = row;
    if (level === 'option') {
      const v = optionById.get(combo.option_value_ids[0])!;
      return <Qty value={v.stock} onChange={stock => setStock(row, { stock })} placeholder="—" />;
    }
    return <Qty value={source.stock} placeholder={level === 'variant' ? '0' : '—'}
      onChange={stock => level === 'variant' ? setCombinationStock(combo, stock) : setStock(row, { stock })} />;
  };
  const stockSummary = (id: string, color: boolean) => {
    const owned = rows.filter(r => color ? r.combo.color_id === id : r.combo.option_value_ids.includes(id));
    if (!owned.length) return <span className="vm-muted">—</span>;
    const total = owned.reduce((n, row) => row.variant?.active === false ? n : n + Math.max(0, statusOf(row.source).available ?? 0), 0);
    const label = owned.length > 1 && !color && owned.every(r => !!r.combo.color_id) ? t('مجموع الألوان','Colour total','کۆی ڕەنگەکان') : inventory;
    return <button type="button" className="vm-stock-link" onClick={() => openStock(color ? '' : id, color ? id : '')}>
      <small>{label}</small> <b>{owned.every(r => r.level === 'option' && r.source.stock === null) ? '—' : total.toLocaleString('en-US')}</b>
    </button>;
  };
  const price = (id: string, color: boolean) => {
    if (!v2?.draft || !v2.money) {
      const low = lowestPrice((v2?.answer?.table ?? []).filter(row => color ? row.color_id === id : row.option_value_ids.includes(id)));
      return low === null ? <span>—</span> : <small>{t('من','From','لە')} <bdi>{iqdText(low)}</bdi></small>;
    }
    const draft = color ? v2.draft.colours[id] : v2.draft.models[id];
    const inherited = !draft || draft.price === 'follow';
    return inherited ? <small>{v2.owner && draft?.cost === 'own' && v2.draft.method === 'cost'
      ? s.ownCost : color ? s.followsModel : s.followsProduct}</small>
      : <strong dir="ltr">{!draft.usd ? '—' : draft.price === 'delta' ? signedUsd(draft.usd) : usdText(draft.usd)}</strong>;
  };
  const alert = (message?: string) => message ? <p role="alert" className="vm-error">{message}</p> : null;
  const editButton = (item: FormColor | FormValue, kind: 'color' | 'option') =>
    <button type="button" className="vm-edit" aria-label={`${edit} ${name(item)}`} onClick={() => setEditor({ kind, id: item.id })}>
      <Pencil size={15} /><span>{edit}</span>
    </button>;
  const optionRow = (g: FormGroup, v: FormValue, i: number) => {
    const direct = directEnabled(v);
    const preorder = v.fulfillments.some(f => f.fulfillment_type === 'pre_order' && f.enabled);
    const error = fieldErrors[`value:${v.id}`] ?? fieldErrors[`value_availability:${v.id}`];
    return <div key={v.id} className="vm-item" data-hidden={!v.active || undefined}>
      <div className="vm-row">
        <div className="vm-line">
          <Thumbnail url={boundImage('option', v.id)?.url} />
          <button type="button" className="vm-name" onClick={() => setEditor({ kind: 'option', id: v.id })}>
            <bdi>{name(v)}</bdi>{v.sku_part && <small dir="auto">{v.sku_part}</small>}
          </button>
        </div>
        <div className="vm-meta">
          <span>{price(v.id, false)}</span>
          <small>{[direct && directText, preorder && preText].filter(Boolean).join(' + ') || '—'}</small>
          <div data-option-stock-total={v.id}>{direct ? stockSummary(v.id, false) : '—'}</div>
        </div>
        <div className="vm-actions">
          <Visibility item={v} set={active => patchValue(g.id, v.id, { active })} />
          {editButton(v, 'option')}
          <button type="button" className="vm-icon" aria-expanded={menu === v.id}
            aria-label={`${t('إجراءات','Actions','کردارەکان')} ${name(v)}`} onClick={() => setMenu(menu === v.id ? '' : v.id)}><Ellipsis size={18} /></button>
        </div>
      </div>
      {alert(error)}
      {menu === v.id && <div className="vm-actions vm-more flex-wrap justify-end">
        <button type="button" onClick={() => duplicate(g, v)}><Copy size={15} />{t('تكرار','Duplicate','دووبارەکردنەوە')}</button>
        <button type="button" disabled={!i} onClick={() => move(g, i, -1)}><ArrowUp size={15} />{t('لأعلى','Move up','بۆ سەرەوە')}</button>
        <button type="button" disabled={i === g.values.length - 1} onClick={() => move(g, i, 1)}><ArrowDown size={15} />{t('لأسفل','Move down','بۆ خوارەوە')}</button>
        <button type="button" className="vm-danger" onClick={() => {
          if (confirmRemoval(name(v), rel.variants.filter(r => r.option_value_ids.includes(v.id)).length)) removeValue(g.id, v.id);
        }}><Trash2 size={15} />{t('حذف الخيار','Delete option','سڕینەوەی هەڵبژاردە')}</button>
      </div>}
    </div>;
  };

  const options = () => <>
    <div className="vm-bar">
      <strong>{t('مجموعات الخيارات','Option groups','گرووپەکانی هەڵبژاردە')}</strong>
      <button type="button" className="vm-primary" onClick={addGroup}><Plus size={16} />{addGroupLabel}</button>
    </div>
    {alert(fieldErrors.sale_types)}
    {!rel.groups.length && <div className="vm-empty">{t('منتج بلا خيارات. أضف مجموعة مثل الموديل أو المقاس.',
      'No options yet. Add a group such as Model or Size.','هێشتا هەڵبژاردە نییە. گرووپێک وەک مۆدێل یان قەبارە زیاد بکە.')}</div>}
    {rel.groups.map(g => {
      const open = !collapsed.includes(g.id);
      return <div key={g.id} className="vm-group">
        <div className="vm-group-head">
          <button type="button" className="vm-icon" aria-expanded={open} aria-label={g.name_en || addGroupLabel}
            onClick={() => setCollapsed(open ? [...collapsed, g.id] : collapsed.filter(x => x !== g.id))}><ChevronDown size={16} /></button>
          {open ? <TextInput id={`${prefix}-group-${g.id}`} value={g.name_en} dir="auto"
            aria-invalid={!!fieldErrors[`group:${g.id}`]} placeholder={t('اسم المجموعة بالإنجليزية','Group name in English','ناوی گرووپ بە ئینگلیزی')}
            aria-label={t('اسم المجموعة','Group name','ناوی گرووپ')} onChange={e => patchGroup(g.id, { name_en: e.target.value })} />
            : <button type="button" className="vm-name" onClick={() => setCollapsed(collapsed.filter(x => x !== g.id))}>{g.name_en || '—'}</button>}
          <span className="vm-count">{g.values.length}</span>
          <button type="button" className="vm-text" onClick={() => addValue(g.id)}><Plus size={15} />{addValueLabel}</button>
          <button type="button" className="vm-icon vm-danger" aria-label={t('حذف المجموعة','Delete group','سڕینەوەی گرووپ')} onClick={() => {
            const ids = new Set(g.values.map(v => v.id));
            if (confirmRemoval(`${g.name_en} (${ids.size})`, rel.variants.filter(r => r.option_value_ids.some(id => ids.has(id))).length)) removeGroup(g.id);
          }}><Trash2 size={15} /></button>
        </div>
        {alert(fieldErrors[`group:${g.id}`])}
        {open && (g.values.length ? g.values.map((v, i) => optionRow(g, v, i))
          : <div className="vm-empty">{t('أضف أول خيار لهذه المجموعة','Add the first option to this group','یەکەم هەڵبژاردەی گرووپ زیاد بکە')}</div>)}
      </div>;
    })}
  </>;

  const bulkVisibility = (active: boolean) => {
    setRelAuto(r => ({ ...r, colors: r.colors.map(c => selected.includes(c.id) ? { ...c, active } : c) }));
    clear();
  };
  const colors = () => <>
    <div className="vm-bar">
      <SearchBox value={query} set={setQuery} label={t('اسم أو رمز اللون','Name or HEX','ناو یان کۆدی ڕەنگ')} />
      <button type="button" className="vm-primary" onClick={addColor}><Plus size={16} />{addColorLabel}</button>
    </div>
    {hiddenColors > 0 ? (
      <div className="vm-bar vm-notice" data-colors-hidden-notice>
        <span>{hiddenColors === rel.colors.length
          ? t(`كل الألوان (${hiddenColors}) مخفية — لا يظهر أي لون في صفحة المنتج.`, 'All colours are hidden on the product page.', 'هەموو ڕەنگەکان لە پەڕەی بەرهەم شاراونەتەوە.')
          : t(`${hiddenColors} من ${rel.colors.length} ألوان مخفية عن الزبائن`, `${hiddenColors} of ${rel.colors.length} hidden from customers`, `${hiddenColors} لە ${rel.colors.length} ڕەنگ شاراوەن`)}</span>
        <button type="button" className="vm-text" onClick={showAllColors}> {t('إظهار الكل','Show all','پیشاندانی هەموو')}</button>
      </div>
    ) : null}
    {!!rel.colors.length && <div className="vm-selection" data-selected={!!selected.length}>
      <div className="vm-bar">
        <label><input type="checkbox" checked={all} disabled={!visible.length} onChange={() => visible.forEach(c => {
          if (selected.includes(c.id) === all) toggle(c.id);
        })} />{query ? t('تحديد النتائج','Select results','دیاریکردنی ئەنجامەکان') : t('تحديد الكل','Select all','دیاریکردنی هەموو')} ({visible.length})</label>
        {!!selected.length && <>
          <strong>{selected.length} {t('محدد','selected','دیاریکراو')}</strong>
          <button type="button" className="vm-text" onClick={() => bulkVisibility(true)}>{t('إظهار','Show','پیشاندان')}</button>
          <button type="button" className="vm-text" onClick={() => bulkVisibility(false)}>{t('إخفاء','Hide','شاردنەوە')}</button>
          {!!values.length && <button type="button" className="vm-text" onClick={() => {
            setBulkLinks([]); setEditor({ kind: 'bulk', ids: selected });
          }}>{t('ربط بالخيارات','Link options','بەستنی هەڵبژاردەکان')}</button>}
          <button type="button" className="vm-text" onClick={clear}>{t('مسح التحديد','Clear selection','پاککردنەوە')}</button>
        </>}
      </div>
      {!!selected.length && pricingV2?.colourBar}
    </div>}
    {!visible.length && <div className="vm-empty">{query ? t('لا توجد ألوان مطابقة','No matching colours','ڕەنگی گونجاو نییە')
      : t('لا توجد ألوان بعد. أضف لونًا لربطه بالخيارات.','Add a colour to link it to options.','ڕەنگێک زیاد بکە بۆ بەستنی بە هەڵبژاردەکان.')}</div>}
    {visible.map(c => {
      const links = c.option_value_ids.map(id => optionById.get(id)?.name_en || id);
      return <div key={c.id} className="vm-item" data-color-direct-stock={c.id} data-hidden={!c.active || undefined}>
        <div className="vm-row">
          <div className="vm-line">
            <input type="checkbox" checked={selected.includes(c.id)} aria-label={name(c)} onChange={() => toggle(c.id)} data-v2-select-colour={c.id} />
            <span className="vm-sample relative flex-none"><Thumbnail url={boundImage('color', c.id)?.url} /><Swatch hex={c.hex} /></span>
            <button type="button" className="vm-name" onClick={() => setEditor({ kind: 'color', id: c.id })}><bdi>{name(c)}</bdi></button>
          </div>
          <div className="vm-meta">
            <span>{price(c.id, true)}</span>
            <small className="vm-linked" title={links.join(' · ')}>{!links.length ? t('كل الخيارات','All options','هەموو هەڵبژاردەکان')
              : <><bdi>{links[0]}</bdi>{links.length > 1 && <bdi> +{links.length - 1}</bdi>}</>}</small>
            {stockSummary(c.id, true)}
          </div>
          <div className="vm-actions">
            <Visibility item={c} set={active => patchColor(c.id, { active })} />
            {editButton(c, 'color')}
          </div>
        </div>
        {alert(fieldErrors[`color:${c.id}`] ?? fieldErrors[`color_hex:${c.id}`])}
      </div>;
    })}
  </>;

  const basic = (item: FormValue | FormColor, kind: 'option' | 'color', patch: (p: Partial<Pick<FormValue, 'name_en' | 'sku_part'>>) => void) => {
    const error = fieldErrors[`${kind === 'option' ? 'value' : 'color'}:${item.id}`];
    const label = t('الاسم بالإنجليزية','Name in English','ناو بە ئینگلیزی');
    return <>
      <h4>{t('المعلومات الأساسية','Basic information','زانیارییە سەرەکییەکان')}</h4>
      <div className="vm-basic grid items-end">
        <ImgSlot url={boundImage(kind, item.id)?.url ?? ''} label={`${t('صورة','Image','وێنە')} ${name(item)}`}
          onChange={url => { if (!url && window.confirm(t('فصل الصورة؟ ستبقى في المعرض.','Unlink image? It will stay in the gallery.','وێنە جیا بکرێتەوە؟ لە گەلەریدا دەمێنێت.'))) setBoundImage(kind, item.id, null); }}
          onUploaded={asset => setBoundImage(kind, item.id, asset)} />
        <Field ar={label} en={label} required error={error}>
          <TextInput value={item.name_en} aria-invalid={!!error} onChange={e => patch({ name_en: e.target.value })} />
        </Field>
        <Field ar="SKU" en="SKU"><TextInput value={item.sku_part} onChange={e => patch({ sku_part: e.target.value })} /></Field>
      </div>
      {(item.name_ar || item.name_ckb) && <small dir="auto" data-form={kind === 'option' ? 'value-imported-name' : 'color-imported-name'}>
        {[item.name_ar, item.name_ckb].filter(Boolean).join(' · ')}
      </small>}
    </>;
  };
  const drawer = () => {
    if (!editor) return null;
    if (editor.kind === 'bulk') return <Drawer title={`${t('ربط الألوان','Link colours','بەستنی ڕەنگەکان')} (${editor.ids.length})`}
      onClose={close} action={t('تطبيق','Apply','جێبەجێکردن')} onDone={() => {
        if (!window.confirm(t('استبدال روابط الألوان المحددة؟ تبقى الكميات السابقة محفوظة ولا تُنسخ إلى الروابط الجديدة.',
          'Replace links for the selected colours? Existing quantities stay on their original combinations.',
          'بەستەرەکانی ڕەنگە دیاریکراوەکان بگۆڕدرێن؟ بڕەکان لە پێکهاتە سەرەتاییەکان دەمێننەوە.'))) return;
        setRelAuto(r => linkColors(r, new Set(editor.ids), bulkLinks));
        clear(); close();
      }}>
      <LinkPicker groups={rel.groups} selected={bulkLinks} set={setBulkLinks} />
    </Drawer>;
    if (editor.kind === 'variant') {
      const row = rows.find(r => r.key === editor.id);
      if (!row) return null;
      const combo = row.combo;
      const label = [...combo.option_value_ids.map(id => optionById.get(id)?.name_en), colorById.get(combo.color_id ?? '')?.name_en].filter(Boolean).join(' / ');
      return <Drawer title={t('تفاصيل التركيبة','Combination details','وردەکاری پێکهاتە')} name={label} onClose={close}>
        {alert(fieldErrors[`variant:${row.variant?.id}`])}
        <Field ar="رمز التركيبة أو الباركود" en="Variant SKU or barcode" ckb="کۆدی پێکهاتە یان بارکۆد">
          <TextInput dir="ltr" autoComplete="off" maxLength={64} value={row.variant?.sku ?? ''}
            onChange={e => patchCombination(combo, { sku: e.target.value })} />
        </Field>
        {pricingV2?.combo?.(combo)}
        <DimensionsSection dimensions={row.variant?.dimensions ?? emptyDimensions()} inherited={inheritedDimensionsForSelection(rel, baseDimensions, combo)}
          collapsible label={t('أبعاد التركيبة','Combination dimensions','ڕەهەندەکانی پێکهاتە')} onChange={dimensions => patchCombination(combo, { dimensions })} />
      </Drawer>;
    }
    if (editor.kind === 'color') {
      const c = colorById.get(editor.id);
      if (!c) return null;
      const hexError = fieldErrors[`color_hex:${c.id}`];
      return <Drawer title={t('تعديل اللون','Edit colour','دەستکاری ڕەنگ')} name={name(c)} onClose={close}>
        {basic(c, 'color', p => patchColor(c.id, p))}
        <div className="vm-line">
          <input type="color" value={/^#[\da-f]{6}$/i.test(c.hex) ? c.hex : '#000000'} aria-label={t('اختيار اللون','Pick colour','ڕەنگ هەڵبژێرە')}
            onChange={e => patchColor(c.id, { hex: e.target.value })} />
          <TextInput aria-label="HEX" aria-invalid={!!hexError} value={c.hex} placeholder="#000000" onChange={e => patchColor(c.id, { hex: e.target.value })} />
        </div>
        {alert(hexError)}
        <h4>{s.price}</h4>
        {pricingV2?.colour(c)}
        {!!values.length && <LinkPicker groups={rel.groups} selected={c.option_value_ids} set={ids => setRelAuto(r => linkColors(r, new Set([c.id]), ids))} />}
        <DimensionsSection dimensions={c.dimensions ?? emptyDimensions()}
          inherited={inheritedDimensionsForSelection(rel, baseDimensions, { option_value_ids: c.option_value_ids })}
          collapsible label={t('أبعاد اللون','Colour dimensions','ڕەهەندەکانی ڕەنگ')} onChange={dimensions => patchColor(c.id, { dimensions })} />
        <button type="button" className="vm-danger vm-text" onClick={() => {
          if (confirmRemoval(name(c), rel.variants.filter(r => r.color_id === c.id).length)) {
            if (selected.includes(c.id)) toggle(c.id);
            removeColor(c.id); close();
          }
        }}><Trash2 size={15} />{t('حذف اللون','Delete colour','سڕینەوەی ڕەنگ')}</button>
      </Drawer>;
    }
    const v = optionById.get(editor.id);
    if (!v) return null;
    const groupIndex = rel.groups.findIndex(g => g.values.includes(v));
    const g = rel.groups[groupIndex];
    return <Drawer title={t('تعديل الخيار','Edit option','دەستکاری هەڵبژاردە')} name={name(v)} onClose={close}>
      {basic(v, 'option', p => patchValue(g.id, v.id, p))}
      <h4>{s.price}</h4>
      {pricingV2?.model(v, groupIndex === 0, (dimensions) => patchValue(g.id, v.id, { dimensions }))}
      <h4>{t('طرق البيع','Sales methods','شێوازەکانی فرۆشتن')}</h4>
      <FulfillmentEditor value={v} onChange={fulfillments => patchValue(g.id, v.id, { fulfillments })}
        error={fieldErrors[`value_availability:${v.id}`]} />
      <details className="vm-advanced">
        <summary>{t('إعدادات متقدمة','Advanced settings','ڕێکخستنە پێشکەوتووەکان')}</summary>
        <Grid cols={2}>
          <Field ar="اسم النسخة" en="Model label" ckb="ناوی مۆدێل">
            <TextInput value={v.variant_label} onChange={e => patchValue(g.id, v.id, { variant_label: e.target.value })} />
          </Field>
          <Field ar="مفتاح النسخة" en="Model key" ckb="کلیلی مۆدێل">
            <TextInput value={v.variant_key} onChange={e => patchValue(g.id, v.id, { variant_key: e.target.value })} />
          </Field>
        </Grid>
        {groupIndex === 0 && <ModelDiscount id={v.id} />}
        <DimensionsSection dimensions={v.dimensions ?? emptyDimensions()} inherited={baseDimensions}
          collapsible label={optionDimsHeading(v.name_en, lang)} onChange={dimensions => patchValue(g.id, v.id, { dimensions })} />
      </details>
    </Drawer>;
  };

  return <div ref={container} className="vm" onChange={() => { if (serverError) setServerError(null); }}>
    <div className="vm-tabs" role="tablist" aria-label={t('الخيارات والألوان','Options and colours','هەڵبژاردە و ڕەنگەکان')}>
      {tabs.map(([key, label, count], index) => <button type="button" role="tab" key={key} aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
        id={`${prefix}-${key}`} aria-controls={`${prefix}-panel`} onClick={() => switchTab(key)}
        onKeyDown={e => {
          const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
          const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
          const next = e.key === 'Home' ? 0 : e.key === 'End' ? 2 : step ? (index + step + 3) % 3 : -1;
          if (next < 0) return;
          e.preventDefault();
          switchTab(tabs[next][0]);
          document.getElementById(`${prefix}-${tabs[next][0]}`)?.focus();
        }}>
        {label}<span className="vm-count">{count}</span>
        {tabError(key) && <TriangleAlert size={15} className="vm-error" aria-label={t('خطأ','Error','هەڵە')} />}
      </button>)}
    </div>
    <div role="tabpanel" id={`${prefix}-panel`} aria-labelledby={`${prefix}-${tab}`}>
      {tab === 'options' ? options() : tab === 'colors' ? colors() :
        <InventoryTable rel={rel} product={product} rows={rows} filters={filters} setFilters={setFilters} errors={fieldErrors}
          quantity={quantity} threshold={row => <Qty value={row.source.low_stock_threshold} placeholder="—"
            onChange={low_stock_threshold => setStock(row, { low_stock_threshold })} />}
          edit={row => setEditor({ kind: 'variant', id: row.key })} />}
    </div>
    {drawer()}
  </div>;
}

/** Independent order-type switches for one real model. */
function FulfillmentEditor({
  value,
  onChange,
  error,
}: {
  value: FormValue;
  onChange: (next: FormFulfillment[]) => void;
  error?: string;
}) {
  const cell = (type: 'direct_sale' | 'pre_order') =>
    value.fulfillments.find((f) => f.fulfillment_type === type) ?? emptyFulfillment(type);
  const direct = cell('direct_sale');
  const preorder = cell('pre_order');

  const replaceCell = (next: FormFulfillment) => {
    const rest = value.fulfillments.filter((f) => f.fulfillment_type !== next.fulfillment_type);
    onChange([...rest, next].sort((a, b) => a.sort - b.sort));
  };
  const route = (method: 'air' | 'sea' | 'land') =>
    preorder.transports.find((t) => t.method === method) ?? {
      ...emptyFulfillment('pre_order').transports.find((t) => t.method === method)!,
    };
  const replaceRoute = (next: FormTransport) =>
    replaceCell({
      ...preorder,
      transports: [
        ...preorder.transports.filter((t) => t.method !== next.method),
        next,
      ].sort((a, b) => a.sort - b.sort),
    });


  const t = useText();
  const routes = [
    { method: 'land' as const, label: t('بري','Land','وشکانی') },
    { method: 'sea' as const, label: t('بحري','Sea','دەریایی') },
    { method: 'air' as const, label: t('جوي','Air','ئاسمانی') },
  ];
  return <div className="vm-sale grid" data-option-availability={value.id} data-vm-focus={error ? '' : undefined} tabIndex={-1}>
    <div className="vm-pair grid grid-cols-2 items-center">
      <Toggle checked={direct.enabled} onChange={(enabled) => replaceCell({ ...direct, enabled })} label={t('بيع مباشر','Direct sale','فرۆشتنی ڕاستەوخۆ')} />
      <Toggle checked={preorder.enabled} onChange={(enabled) => replaceCell({ ...preorder, enabled })} label={t('طلب مسبق','Pre-order','پێش‌داواکاری')} />
    </div>
    {preorder.enabled && <>
      <small>{t('الطلب المسبق بلا مخزون. اختر طرق الشحن.','Pre-orders have no stock. Select shipping methods.','پێش‌داواکاری کۆگای نییە. شێوازی گواستنەوە هەڵبژێرە.')}</small>
      <div className="vm-routes flex-wrap">
        {routes.map(({ method, label }) => {
          const current = route(method);
          return <label key={method} data-preorder-route={method}>
            <input type="checkbox" checked={current.enabled} onChange={e => replaceRoute({ ...current, enabled: e.target.checked })} />{label}
          </label>;
        })}
      </div>
      <Field ar="مدة التجهيز" en="Lead time" ckb="ماوەی ئامادەکردن">
        <TextInput dir="auto" value={preorder.lead_time_text} onChange={e => replaceCell({ ...preorder, lead_time_text: e.target.value })} />
      </Field>
      <div className="vm-pair grid grid-cols-2 items-center">
        <Field ar="أقل عدد أيام" en="Min days" ckb="کەمترین ڕۆژ">
          <Qty value={preorder.lead_time_min_days} onChange={lead_time_min_days => replaceCell({ ...preorder, lead_time_min_days })} placeholder="21" />
        </Field>
        <Field ar="أكثر عدد أيام" en="Max days" ckb="زۆرترین ڕۆژ">
          <Qty value={preorder.lead_time_max_days} onChange={lead_time_max_days => replaceCell({ ...preorder, lead_time_max_days })} placeholder="28" />
        </Field>
      </div>
    </>}
    {error && <p className="vm-error" role="alert">{error}</p>}
  </div>;
}

export { GripVertical };
