import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Camera, Check, ChevronLeft, ChevronRight, Package, Receipt, Search, Trash2, User } from 'lucide-react';
import type { PosProduct, PosVariant } from '@levonis/contracts/pos';
import { useLanguage } from '../../LanguageContext';
import VariantImg from '../ui/VariantImg';
import { useOptionalAuth } from '../../AuthContext';
import { api, ApiError } from '../../lib/api';
import { newOpId } from './serials/serialsApi';
import { checkCart, cleanBuyerName, description, lineAmount, newSelection, parseQuantity, pieces, quantity, remaining, salePayload, sameModel, total, type PosSelection } from './posCart';
import WarehousePrinterOptions from './WarehousePrinterOptions';
import WarehouseReceipt, { Brand, Money, type SaleReview } from './WarehouseReceipt';
import './warehouseSale.css';

const BarcodeScanner = lazy(() => import('../scanner/BarcodeScanner'));
const optionKey = (v: PosVariant) => v.option_key;
const modelLabel = (v: PosVariant) => v.services_offer ? v.model_label : v.option_label;
const PAGE = 3;

function CameraRead({ product, onClose, onCode }: {
  product: boolean;
  onClose: () => void;
  onCode: (value: string) => void;
}) {
  const { loc } = useLanguage();
  const ref = useRef<HTMLDialogElement>(null);
  const [invalid, setInvalid] = useState(false);
  const title = product ? loc('مسح رمز المنتج', 'Scan product', 'سکانکردنی بەرهەم') : loc('مسح السيريال', 'Scan serial', 'سکانکردنی ژمارەی زنجیرەیی');
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(
    <dialog ref={ref} aria-label={title} className="wp-camera-view" onCancel={e => { e.preventDefault(); onClose(); }}>
      <Suspense fallback={<p>{loc('جارٍ تشغيل الكاميرا…', 'Starting camera…', 'کامێرا دەکرێتەوە…')}</p>}>
        <BarcodeScanner key={String(invalid)} mode="single" frame={product ? 'strip' : 'label'} title={title} qr waitForCompanions={!product}
          deferFeedback onClose={onClose} onManual={onCode} onRead={r => {
            const code = product ? (r.ean || r.raw[0]?.text) : (r.productSn || r.boxSn || r.receipt);
            if (code) onCode(code);
            else setInvalid(v => !v);
          }} />
      </Suspense>
    </dialog>, document.body,
  );
}

function InlineName({ initial, onChange }: { initial: string; onChange: (name: string) => void }) {
  const { loc } = useLanguage();
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current && ref.current !== document.activeElement) ref.current.textContent = initial;
  }, [initial]);
  return (
    <span id="wp-buyer" ref={ref} className="wp-tag" role="textbox" contentEditable="plaintext-only"
      dir="auto" spellCheck={false} tabIndex={0} aria-label={loc('اسم الزبون اختياري', 'Customer name (optional)', 'ناوی کڕیار (ئارەزوومەندانە)')}
      data-empty={loc('زبون حضوري', 'Walk-in', 'کڕیاری ئامادە')}
      onInput={e => {
        const node = e.currentTarget;
        if (!node.textContent) node.replaceChildren();
        else if (node.textContent.length > 70) {
          node.textContent = node.textContent.slice(0, 70);
          const selection = window.getSelection();
          selection?.selectAllChildren(node);
          selection?.collapseToEnd();
        }
      }}
      onBeforeInput={e => {
        if (['insertLineBreak', 'insertParagraph'].includes((e.nativeEvent as InputEvent).inputType)) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={e => {
        const value = cleanBuyerName(e.currentTarget.textContent || '');
        e.currentTarget.textContent = value;
        onChange(value);
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || !['Escape', 'Enter'].includes(e.key)) return;
        e.preventDefault();
        if (e.key === 'Escape') e.currentTarget.textContent = initial;
        e.currentTarget.blur();
      }} />
  );
}

type Props = {
  onClose: () => void;
  onSaved: (id: string) => void;
  onOpenOrder: (id: string) => void;
};

export default function WarehouseSale({ onClose, onSaved, onOpenOrder }: Props) {
  const { loc, lang, dir } = useLanguage();
  const auth = useOptionalAuth();
  const shell = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<PosProduct[]>([]);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<PosSelection[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [pick, setPick] = useState<PosSelection | null>(null);
  const [buyer, setBuyer] = useState('');
  const [added, setAdded] = useState<PosSelection | null>(null);
  const [review, setReview] = useState<SaleReview | null>(null);
  const [scan, setScan] = useState<'product' | number | null>(null);
  const autoSelect = useRef(true);
  const enterQuery = useRef<string | null>(null);
  const product = pick?.product;
  const variant = pick?.variant;
  const group = variant && product ? product.variants.filter(v => optionKey(v) === optionKey(variant)) : [];
  const options = Array.from(new Map(product?.variants.map(v => [optionKey(v), v])).keys());
  const trial = pick ? [...rows.filter((_, i) => i !== editing), pick] : rows;
  const left = variant ? remaining(variant, trial) : 0;
  const problem = pick ? checkCart(trial, loc) : '';
  const cartError = checkCart(rows, loc);
  const serialCount = pick && pieces(pick) <= 50 && left >= 0 ? pieces(pick) : 0;
  const shown = products.slice(page * PAGE, page * PAGE + PAGE);

  useLayoutEffect(() => {
    const node = shell.current!;
    node.showModal();
    search.current?.focus();
    return () => node.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    setPage(0);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query.trim(), lang });
        const data = await api.get<{ products: PosProduct[] }>('/api/admin/pos/products?' + params, { signal: controller.signal, mascot: 'silent' });
        if (controller.signal.aborted) return;
        const found = data.products.filter(item => item.variants.length);
        setProducts(found);
        if ((autoSelect.current || (enterQuery.current === query && found.length === 1)) && found.length) {
          setPick(newSelection(found[0]));
          setAdded(null);
        }
        enterQuery.current = null;
        autoSelect.current = false;
      } catch (error) {
        if (controller.signal.aborted) return;
        setProducts([]);
        setLoadError(error instanceof ApiError ? error.message : '—');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, query.trim() ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [lang, query, refresh]);

  const changeQuery = (value: string, submit = false) => {
    autoSelect.current = false;
    enterQuery.current = submit ? value : null;
    setQuery(value);
    if (submit && value === query && !loading && products.length === 1) choose(products[0]);
  };
  const choose = (item: PosProduct) => {
    autoSelect.current = false;
    enterQuery.current = null;
    setAdded(null);
    if (product?.id !== item.id || product !== item) setPick(newSelection(item));
  };
  const chooseVariant = (v: PosVariant) => {
    if (!pick || sameModel(v, pick.variant)) return;
    setPick({ ...pick, variant: v, serials: [] });
  };
  const changeQty = (n: number) => {
    if (!pick) return;
    setPick({ ...pick, qty: n, serials: pick.serials.slice(0, n * pick.variant.serial_labels.length) });
  };
  const changeSerial = (index: number, value: string) => {
    if (!pick) return;
    const serials = [...pick.serials];
    serials[index] = value;
    setPick({ ...pick, serials });
  };
  const add = () => {
    if (!pick || problem) return;
    const row = { ...pick, serials: pick.serials.map(s => s.trim()) };
    setRows(editing === null ? [...rows, row] : rows.map((r, i) => editing === i ? row : r));
    setAdded(row);
    setPick(null);
    setEditing(null);
    changeQuery('');
    if (window.matchMedia('(min-width:781px) and (pointer:fine)').matches) search.current?.focus({ preventScroll: true });
  };
  const edit = (i: number) => {
    setAdded(null);
    setEditing(i);
    const row = rows[i];
    setPick(row);
    changeQuery(row.product.name);
    picker.current?.scrollIntoView({ block: 'nearest' });
  };
  const remove = (index: number) => {
    setRows(rows.filter((_, i) => i !== index));
    setAdded(null);
    if (editing === index) { setPick(null); setEditing(null); }
    else if (editing !== null && editing > index) setEditing(editing - 1);
  };
  const preview = () => {
    if (editing !== null || cartError || review) return;
    const name = cleanBuyerName(shell.current?.querySelector('#wp-buyer')?.textContent ?? buyer);
    setBuyer(name);
    setReview({ at: new Date().toISOString(), lines: rows, body: salePayload(newOpId(), name, rows) });
  };
  const closeReview = (sold: boolean) => {
    setReview(null);
    if (!sold) return;
    setBuyer('');
    setRows([]);
    setAdded(null);
    setPick(null);
    changeQuery('');
    setRefresh(n => n + 1);
    search.current?.focus();
  };
  const lookup = loc('ابحث باسم المنتج أو الرمز', 'Search by product or code', 'بە ناو یان کۆد بگەڕێ');
  const openScanner = loc('مسح بالكاميرا', 'Scan with camera', 'سکان بە کامێرا');
  const toggle = (direction: number) => setPage(page + direction);
  const pages = Math.ceil(products.length / PAGE);

  return createPortal(
    <dialog className="wp-shell" ref={shell} dir={dir} lang={lang} aria-labelledby="wp-title"
      onCancel={e => { e.preventDefault(); if (!review && scan === null) onClose(); }}>
      <header><div className="wp-max wp-between">
        <div className="wp-row"><Brand /><span className="wp-crumb wp-muted">
          {loc('لوحة الإدارة / بيع من المخزن', 'Admin / Warehouse sale', 'بەڕێوەبردن / فرۆشتن لە کۆگا')}
        </span></div>
        <button onClick={onClose}><Receipt />{loc('الطلبات', 'Orders', 'داواکارییەکان')}</button>
      </div></header>
      <main className="wp-max">
        <div className="wp-title wp-between wp-wrap">
          <h1 id="wp-title">{loc('بيع من المخزن', 'Warehouse sale', 'فرۆشتن لە کۆگا')}</h1>
          {auth?.user?.name && <span className="wp-muted wp-small wp-desk">
            <User />{loc('موظف المبيعات', 'Salesperson', 'فرۆشیار')} <b dir="auto">{auth.user.name}</b>
          </span>}
        </div>
        <div className="wp-layout">
          <section className="wp-panel" ref={picker}>
            <div className="wp-between wp-wrap" id="wp-picker">
              <h2>{editing === null ? loc('اختر المنتج', 'Choose product', 'بەرهەم هەڵبژێرە') : loc('تعديل المنتج', 'Edit product', 'دەستکاری بەرهەم')}</h2>
              {editing !== null && <button className="wp-zero wp-muted wp-small" onClick={() => { setPick(null); setEditing(null); changeQuery(''); }}>
                {loc('إلغاء التعديل', 'Cancel edit', 'هەڵوەشاندنەوە')}
              </button>}
            </div>
            <div className="wp-search">
              <Search aria-hidden />
              <input className="lv-input" type="search" ref={search} value={query} aria-label={lookup} placeholder={lookup} autoComplete="off"
                onChange={e => { if (editing === null) setPick(null); changeQuery(e.target.value); }}
                onKeyDown={e => { if (e.key === 'Enter') changeQuery(e.currentTarget.value, true); }} />
              <button className="wp-camera wp-zero wp-ico" aria-label={openScanner} onClick={() => setScan('product')}><Camera /></button>
            </div>
            {loading ? <p className="wp-loading wp-small" role="status">{loc('جارٍ تحميل المنتجات…', 'Loading products…', 'بەرهەمەکان باردەکرێن…')}</p>
              : loadError ? <div role="alert" className="wp-between wp-wrap"><span className="wp-danger">{loc('تعذّر تحميل المنتجات', 'Products could not load', 'بەرهەمەکان بار نەبوون')} {loadError}</span>
                <button onClick={() => setRefresh(n => n + 1)}>{loc('إعادة المحاولة', 'Retry', 'هەوڵدانەوە')}</button></div>
              : !shown.length ? <p className="wp-muted">{loc('لا يوجد منتج مطابق.', 'No matching product.', 'هیچ بەرهەمێک نەدۆزرایەوە.')}</p>
              : <div className="wp-cards">
                {shown.map(item => {
                  const image = (item === product && variant?.image) || item.image || item.variants[0]?.image;
                  return <button key={item.id} className="wp-product" aria-pressed={item.id === product?.id} onClick={() => choose(item)}>
                    {image ? <VariantImg src={image} sizes="(max-width: 780px) 30vw, 200px" alt="" /> : <span className="wp-noImage"><Package /></span>}
                    <b dir="auto">{item.name}</b>
                    {item.sku && <small dir="ltr">{item.sku}</small>}
                  </button>;
                })}
              </div>}
            {pages > 1 && !loading && <div className="wp-pager wp-center">
              <button className="wp-ico wp-zero" onClick={() => toggle(-1)} disabled={!page} aria-label={loc('السابق', 'Previous', 'پێشوو')}>
                {dir === 'rtl' ? <ChevronRight /> : <ChevronLeft />}
              </button>
              <small dir="ltr">{page + 1} / {pages}</small>
              <button className="wp-ico wp-zero" onClick={() => toggle(1)} disabled={page >= pages - 1} aria-label={loc('التالي', 'Next', 'دواتر')}>
                {dir === 'rtl' ? <ChevronLeft /> : <ChevronRight />}
              </button>
            </div>}
            {pick && product && variant && <>
              <div className="wp-divider" />
              <div className="wp-variantHeading wp-between wp-wrap">
                <span className="wp-cap">{options.length > 1 && shown.includes(product) ? loc('الخيار', 'Option', 'هەڵبژاردە') : product.name}</span>
                <small>{loc('سعر القطعة', 'Unit price', 'نرخی دانە')} <b><Money amount={variant.unit_price_iqd} /></b></small>
              </div>
              {(options.length > 1 || modelLabel(variant)) && <div className="wp-opt">
                {options.map(key => {
                  const list = product.variants.filter(v => optionKey(v) === key);
                  const selected = optionKey(variant) === key;
                  const current = selected ? variant : list.find(v => v.color_label === variant.color_label) ?? list.find(v => v.available > 0) ?? list[0];
                  return <button key={key} aria-pressed={selected} onClick={() => chooseVariant(current)}>
                    <bdi>{modelLabel(current) || product.name}</bdi> <small dir="ltr">{current.unit_price_iqd.toLocaleString('en-US')}</small>
                  </button>;
                })}
              </div>}
              {group.some(v => v.color_label || v.color_id) && <>
                <span className="wp-cap wp-block">{loc('اللون', 'Colour', 'ڕەنگ')}</span>
                <div className="wp-opt">{group.map((v, i) => (
                  <button key={i} onClick={() => chooseVariant(v)} aria-pressed={sameModel(v, variant)}>
                    {v.color_hex && <i className="wp-dot" style={{ backgroundColor: v.color_hex }} />}
                    <bdi>{v.color_label ?? v.color_id}</bdi> <small>{v.available}</small>
                  </button>
                ))}</div>
              </>}
              {variant.services_offer && variant.services && <WarehousePrinterOptions
                name={product.name} variant={variant} offer={variant.services_offer} choice={variant.services}
                onChange={next => setPick({ ...pick, variant: next })} />}
              <div className="wp-between wp-block wp-wrap">
                <div className="wp-row"><label htmlFor="wp-qty" className="wp-cap" style={{ margin: 0 }}>{loc('الكمية', 'Quantity', 'بڕ')}</label>
                  <div className="wp-qty">
                    <button onClick={() => changeQty(pick.qty - 1)} disabled={pick.qty <= 1} aria-label={loc('إنقاص الكمية', 'Decrease quantity', 'کەمکردنەوەی بڕ')}>−</button>
                    <input className="lv-input" type="text" inputMode="numeric" maxLength={4} value={pick.qty || ''} id="wp-qty"
                      onFocus={e => e.target.select()} onChange={e => changeQty(parseQuantity(e.target.value))} />
                    <button onClick={() => changeQty(pick.qty + 1)} disabled={left <= 0 || pick.qty >= 1000}
                      aria-label={loc('زيادة الكمية', 'Increase quantity', 'زیادکردنی بڕ')}>+</button>
                  </div>
                </div>
                <div className="wp-stock wp-flex wp-center">
                  <span>{loc('المتاح', 'Available', 'بەردەست')}</span><b>{variant.available}</b>
                  <ArrowLeft style={{ transform: dir === 'ltr' ? 'rotate(180deg)' : undefined }} aria-hidden />
                  {left >= 0 ? <><span>{loc('بعد البيع', 'Left', 'دوای فرۆشتن')}</span><b className="wp-after">{left}</b></>
                    : <b className="wp-danger">{loc('ينقص', 'Short by', 'کەمە')} {Math.abs(left)}</b>}
                </div>
              </div>
              {serialCount > 0 && <div className="wp-serials">
                {Array.from({ length: serialCount }, (_, i) => {
                  const id = 'wp-serial-' + i;
                  const unit = 1 + Math.floor(i / variant.serial_labels.length);
                  return <div key={id}>
                    <label htmlFor={id}>{loc('السيريال', 'Serial', 'ژمارەی زنجیرەیی')} · {variant.serial_labels[i % variant.serial_labels.length]} {unit}</label>
                    <div className="wp-row">
                      <input className="lv-input wp-serial" id={id} dir="ltr" autoComplete="off" spellCheck={false} maxLength={160}
                        value={pick.serials[i] ?? ''} onChange={e => changeSerial(i, e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            document.getElementById('wp-serial-' + (i + 1))?.focus();
                          }
                        }} />
                      <button className="wp-ico" aria-label={openScanner + ' ' + (i + 1)} onClick={() => setScan(i)}><Camera /></button>
                    </div>
                  </div>;
                })}
              </div>}
              <div id="wp-pickError" role="status" className="wp-small wp-danger">{problem}</div>
              <button id="wp-add" disabled={!!problem} className="wp-add wp-wide wp-between" onClick={add}>
                <span>{editing === null ? loc('＋ إضافة المنتج', '＋ Add product', '＋ زیادکردنی بەرهەم') : loc('حفظ التعديل', 'Save changes', 'پاشەکەوتکردن')}</span>
                <span id="wp-addPrice"><Money amount={lineAmount(pick)} /></span>
              </button>
            </>}
            {added && <div id="wp-added" className="wp-notice wp-block" role="status">
              <Check />{loc('أُضيف إلى الوصل', 'On receipt', 'لە پسوولەدا')} <bdi>{added.product.name}</bdi> {description(added.variant)} × {added.qty}
              <br /><small>{loc('المتبقي بعد البيع', 'Remaining after sale', 'ماوە دوای فرۆشتن')} <b>{remaining(added.variant, rows)}</b></small>
            </div>}
          </section>
          <aside className="wp-ticket">
            <div className="wp-between wp-wrap">
              <h2 id="wp-receiptTitle"><Receipt />{loc('وصل البيع', 'Receipt', 'پسوولەی فرۆشتن')}</h2>
              <InlineName initial={buyer} onChange={setBuyer} />
            </div>
            <div className="wp-hint">{loc('استلام فوري من المخزن • بدون حساب', 'Immediate pickup • No account', 'وەرگرتنی دەستبەجێ لە کۆگا • بێ هەژمار')}</div>
            <div id="wp-items">
              {rows.map((row, i) => (
                <div className="wp-cartline wp-row" key={i}>
                  <button className={'wp-zero' + (i === editing ? ' wp-activeLine' : '')} onClick={() => edit(i)}
                    aria-label={loc('تعديل', 'Edit', 'دەستکاری') + ' ' + row.product.name + ' ' + (i + 1)}>
                    <div className="wp-between wp-wrap">
                      <strong dir="auto">{row.product.name}</strong><span className="wp-money"><Money amount={lineAmount(row)} /></span>
                    </div>
                    <small>{description(row.variant) && <><bdi>{description(row.variant)}</bdi> · </>}
                      <bdi dir="ltr">{row.qty} × {row.variant.unit_price_iqd.toLocaleString('en-US')}</bdi>
                    </small>
                    {!!row.serials.length && <small>{loc('السيريالات المسجّلة', 'Serials entered', 'زنجیرەی تۆمارکراو')} {row.serials.length}</small>}
                  </button>
                  <button className="wp-zero wp-ico wp-muted" onClick={() => remove(i)} aria-label={loc('حذف', 'Remove', 'سڕینەوە') + ' ' + row.product.name + ' ' + (i + 1)}><Trash2 /></button>
                </div>
              ))}
              {!rows.length && <div className="wp-result wp-small wp-block">{loc('اضغط «إضافة المنتج» ليظهر هنا.', 'Press “Add product” to list it here.', '«زیادکردنی بەرهەم» دابگرە بۆ ئەوەی لێرە دیار بێت.')}</div>}
            </div>
            <div className="wp-dashed" />
            <div className="wp-between">
              <span>{loc('طريقة القبض', 'Payment', 'شێوازی پارەدان')}</span>
              <span className="wp-cash">{loc('نقدًا', 'Cash', 'نەقد')}</span>
            </div>
            <div className="wp-block wp-between wp-wrap">
              <span><strong>{loc('الإجمالي', 'Total', 'کۆی گشتی')}</strong><br /><small>{loc('عدد القطع', 'Items', 'ژمارەی دانە')} {quantity(rows)}</small></span>
              <strong className="wp-total" aria-live="polite"><Money amount={total(rows)} /></strong>
            </div>
            <div role="alert" className="wp-danger" id="wp-err">
              {rows.length ? (cartError || (editing !== null ? loc('احفظ التعديل أو ألغِه أولًا.', 'Save or cancel the edit first.', 'سەرەتا دەستکارییەکە پاشەکەوت یان هەڵبوەشێنەوە.') : '')) : ''}
            </div>
            <div className="wp-checkout">
              <div id="wp-mobileTotal"><small>{loc('الإجمالي • نقدًا', 'Total • Cash', 'کۆی گشتی • نەقد')}</small><br /><Money amount={total(rows)} /></div>
              <button className="wp-primary wp-wide wp-block" id="wp-sell" disabled={editing !== null || !!cartError} onClick={preview}>
                <Check />{loc('تسجيل البيع', 'Record sale', 'تۆمارکردنی فرۆشتن')}
              </button>
              <div className="wp-payNote">{loc('ستراجع الوصل قبل تأكيد البيع', 'Review the receipt before confirming', 'پێش پشتڕاستکردنەوە پسوولەکە ببینە')}</div>
            </div>
          </aside>
        </div>
      </main>
      {scan !== null && <CameraRead product={scan === 'product'} onClose={() => setScan(null)} onCode={value => {
        if (scan === 'product') changeQuery(value, true);
        else changeSerial(scan, value);
        setScan(null);
      }} />}
      {review && <WarehouseReceipt sale={review} onSaved={onSaved} onOpenOrder={onOpenOrder} onClose={closeReview} />}
    </dialog>, document.body,
  );
}
