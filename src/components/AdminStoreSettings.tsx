import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useWallet, CheckoutDeliveryMethod, CheckoutPaymentMethod, CartShippingMethod } from '../WalletContext';
import { api, ApiError } from '../lib/api';
import { useLanguage } from '../LanguageContext';
import { Plus, Trash2, Check, AlertTriangle, Lock } from 'lucide-react';
import WalletFreeDeliveryPanel from './adminStoreSettings/WalletFreeDeliveryPanel';
/** The shop's one Anthropic key, its model and photo search (owner, 2026-11-18). */
const AnthropicKeyPanel = React.lazy(() => import('./adminStoreSettings/AnthropicKeyPanel'));

/**
 * THE GLOBAL SHIPPING RULES — one place, for the whole store.
 *
 * These used to exist only as a stored setting with no screen: the engine
 * read `shippingPolicy`, the checkout charged from it, and the only way to
 * change a number was to write the row by hand. That is the same setting,
 * given the editor the owner asked for, so nothing moves and no second
 * shipping system appears beside it.
 *
 * A null fee means NOT CONFIGURED and the quote says so out loud rather than
 * charging an invented number — which is why every money field here can be
 * left empty on purpose.
 */
/**
 * «PRO + طلب مسبق مدفوع مقدمًا = فلمنت هدية» — the one membership rule that is
 * a fulfilment fact rather than a price. It ships disabled with no product
 * chosen, and the server refuses to enable it until one is named: a switch
 * that promises a gift and grants nothing is worse than a switch that is off.
 */
interface PreorderGift {
  enabled: boolean;
  product_id: string;
  label_ar: string;
  qty: number;
}

const GIFT_DEFAULTS: PreorderGift = { enabled: false, product_id: '', label_ar: '', qty: 1 };

interface ShippingPolicy {
  ordinary_iqd: number;
  protected_iqd: number | null;
  printer_small_iqd: number | null;
  printer_large_iqd: number | null;
  pro_threshold_iqd: number;
  threshold_basis: 'merchandise_after_coupon' | 'merchandise_before_coupon';
  pro_waiver_covers: 'all' | 'ordinary_only';
  prime_threshold_iqd: number;
  prime_waiver_covers: 'all' | 'ordinary_only';
  carton_threshold_spools: number | null;
  carton_fee_iqd: number | null;
  printer_advance_required: boolean;
}

const SHIPPING_DEFAULTS: ShippingPolicy = {
  ordinary_iqd: 5000,
  protected_iqd: null,
  printer_small_iqd: null,
  printer_large_iqd: null,
  pro_threshold_iqd: 75000,
  threshold_basis: 'merchandise_after_coupon',
  pro_waiver_covers: 'all',
  prime_threshold_iqd: 150000,
  prime_waiver_covers: 'ordinary_only',
  carton_threshold_spools: null,
  carton_fee_iqd: null,
  printer_advance_required: true,
};

/**
 * «خدمه اقساطي على تطبيق جني ( مصرف الرافدين )» — THE BANK'S OWN RULE, GIVEN
 * THE FORM ITS DOC COMMENT ALREADY PROMISED.
 *
 * worker/lib/settings.ts states why this text is a stored setting rather than
 * a string in the bundle: «the day Rafidain widens it past its own staff, the
 * owner edits a form instead of waiting for a deploy». The setting existed and
 * the generic PUT accepted it, but no screen ever wrote it, so in practice the
 * kill switch, the hold and the condition text were all still a deploy. This
 * is that form.
 *
 * THE THREE LANGUAGES ARE HAND-WRITTEN AND NONE OF THEM IS REQUIRED. The popup
 * falls through to the next language the owner DID write (`pickText`), never
 * to a placeholder, so clearing one box is a legitimate thing to do. The
 * values below are the same defaults the server ships, restated here because
 * an admin bundle must not import the Worker's settings module; they are what
 * an unconfigured shop shows and what a missing language falls back to.
 *
 * CHANGING THE HOLD DOES NOT REACH BACKWARDS. `gini_hold_until` is frozen onto
 * the order at checkout from the hold in force then, and the sweep cancels on
 * that stored instant — a shop that moves 24 hours to 48 lengthens the wait for
 * orders placed afterwards and touches nothing already waiting.
 */
interface GiniPolicy {
  enabled: boolean;
  conditions: { ar: string; en: string; ckb: string };
  hold_hours: number;
  app_url: string;
}

const GINI_DEFAULTS: GiniPolicy = {
  enabled: true,
  conditions: {
    ar: 'خدمة التقسيط عبر تطبيق جني متاحة لموظفي مصرف الرافدين. يتم شراء المنتج وتقسيطه داخل تطبيق جني، ويُدفع سعر التوصيل فقط عند الاستلام.',
    en: 'Gini instalments are available to Rafidain Bank employees. The product is bought and financed inside the Gini app; only the delivery fee is paid on receipt.',
    ckb: 'خزمەتگوزاری قیستی ئەپی جینی بۆ فەرمانبەرانی بانکی ڕافیدەین بەردەستە. بەرهەمەکە لە ناو ئەپی جینی دەکڕدرێت و قیست دەکرێت، تەنها کرێی گەیاندن لە کاتی وەرگرتن دەدرێت.',
  },
  hold_hours: 24,
  app_url: '',
};

/** The sweep's floor and a week's ceiling — a hold outside these is unusable. */
const GINI_HOLD_MIN_HOURS = 1;
const GINI_HOLD_MAX_HOURS = 168;

const DELIVERY_ICONS = ['Truck', 'Sparkles', 'User', 'Store', 'CreditCard', 'Banknote'];

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Local rows wrap each method with a stable render key (the id it was
 * hydrated with, or a generated draft key for new rows) and an `existing`
 * flag: ids of already-saved entries are immutable because products and
 * orders reference them.
 */
interface Row<T> {
  key: string;
  existing: boolean;
  value: T;
}

function toRows<T extends { id: string }>(items: T[]): Row<T>[] {
  return items.map(item => ({ key: item.id, existing: true, value: item }));
}

function SaveButton({ state, onClick, error }: { state: SaveState; onClick: () => void; error: string | null }) {
  return (
    <div>
      <button
        onClick={onClick}
        disabled={state === 'saving'}
        className="lv-button lv-button-primary w-full"
      >
        {state === 'saving' ? 'جارٍ الحفظ...' : state === 'saved' ? (<><Check className="w-4 h-4" /> تم الحفظ</>) : 'حفظ التغييرات'}
      </button>
      {state === 'error' && (
        <div className="mt-2 text-sm text-danger flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error || 'Save failed'}
        </div>
      )}
    </div>
  );
}

export default function AdminStoreSettings() {
  const { loc } = useLanguage();
  const {
    checkoutDeliveryMethods, updateCheckoutDeliveryMethods,
    checkoutPaymentMethods, updateCheckoutPaymentMethods,
    cartShippingMethods, updateCartShippingMethods,
    isLoaded,
  } = useWallet();

  const [deliveryRows, setDeliveryRows] = useState<Row<CheckoutDeliveryMethod>[]>([]);
  const [paymentRows, setPaymentRows] = useState<Row<CheckoutPaymentMethod>[]>([]);
  const [shippingRows, setShippingRows] = useState<Row<CartShippingMethod>[]>([]);

  const [deliveryState, setDeliveryState] = useState<SaveState>('idle');
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const [paymentState, setPaymentState] = useState<SaveState>('idle');
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [shippingState, setShippingState] = useState<SaveState>('idle');
  const [shippingError, setShippingError] = useState<string | null>(null);

  const [policy, setPolicy] = useState<ShippingPolicy | null>(null);
  const [policyState, setPolicyState] = useState<SaveState>('idle');
  const [policyError, setPolicyError] = useState<string | null>(null);

  const [gini, setGini] = useState<GiniPolicy | null>(null);
  const [giniState, setGiniState] = useState<SaveState>('idle');
  const [giniError, setGiniError] = useState<string | null>(null);

  const [gift, setGift] = useState<PreorderGift | null>(null);
  const [giftState, setGiftState] = useState<SaveState>('idle');
  const [giftError, setGiftError] = useState<string | null>(null);
  // The printer home-delivery NOTE (customer-facing copy, never a charge):
  // the amount the customer is told to have ready when asking for home
  // delivery of a printer. Read here so the owner can change it without a
  // deploy; the product page, cart, checkout and order detail render it.
  const [printerNote, setPrinterNote] = useState<number | null>(null);
  // «توصيل عادي مجاني — للدفع الكامل من محفظة Levo»: the stored rule, handed to
  // its own panel once the settings have loaded (undefined = not yet).
  const [walletFree, setWalletFree] = useState<{ raw: unknown } | undefined>(undefined);
  const [printerNoteState, setPrinterNoteState] = useState<SaveState>('idle');
  const [printerNoteError, setPrinterNoteError] = useState<string | null>(null);

  // The policy is admin-only, so it is not in the wallet context with the
  // public checkout methods — it is read straight from the admin settings.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await api.get<{ settings: Record<string, unknown> }>('/api/admin/settings');
        if (!alive) return;
        const raw = (res.settings?.shippingPolicy ?? {}) as Partial<ShippingPolicy>;
        setPolicy({ ...SHIPPING_DEFAULTS, ...raw });
        const rawGift = (res.settings?.preorderGiftConfig ?? {}) as Partial<PreorderGift>;
        setGift({ ...GIFT_DEFAULTS, ...rawGift });
        const rawGini = (res.settings?.giniPolicy ?? {}) as Partial<GiniPolicy>;
        // The languages are merged one by one, not as a whole object: a stored
        // empty string is the owner deliberately clearing that language and
        // must survive, while a language the row simply does not carry falls
        // back to the shipped default.
        setGini({
          ...GINI_DEFAULTS,
          ...rawGini,
          conditions: { ...GINI_DEFAULTS.conditions, ...(rawGini.conditions ?? {}) },
        });
        setWalletFree({ raw: res.settings?.walletFreeDelivery });
        const rawNote = Number(res.settings?.printerHomeDeliveryNoteIqd);
        setPrinterNote(Number.isFinite(rawNote) && rawNote >= 0 ? Math.round(rawNote) : 50000);
      } catch {
        if (alive) {
          setPolicy({ ...SHIPPING_DEFAULTS });
          setGift({ ...GIFT_DEFAULTS });
          setGini({ ...GINI_DEFAULTS, conditions: { ...GINI_DEFAULTS.conditions } });
          setWalletFree({ raw: undefined });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const savePolicy = useCallback(async () => {
    if (!policy) return;
    setPolicyState('saving');
    setPolicyError(null);
    try {
      await api.put('/api/admin/settings/shippingPolicy', { value: policy });
      setPolicyState('saved');
    } catch (e) {
      setPolicyState('error');
      setPolicyError(e instanceof ApiError ? e.message : 'Save failed');
    }
  }, [policy]);

  const savePrinterNote = useCallback(async () => {
    if (printerNote === null) return;
    setPrinterNoteState('saving');
    setPrinterNoteError(null);
    try {
      await api.put('/api/admin/settings/printerHomeDeliveryNoteIqd', { value: printerNote });
      setPrinterNoteState('saved');
    } catch (e) {
      setPrinterNoteState('error');
      setPrinterNoteError(e instanceof ApiError ? e.message : 'Save failed');
    }
  }, [printerNote]);

  /**
   * The hold is clamped HERE because the generic PUT /settings/:key stores the
   * object verbatim — a 0 typed by accident would freeze an already-expired
   * `gini_hold_until` onto every new order and the sweep would cancel it on
   * its first pass.
   */
  const saveGini = useCallback(async () => {
    if (!gini) return;
    setGiniState('saving');
    setGiniError(null);
    const hours = Math.round(Number(gini.hold_hours));
    const value: GiniPolicy = {
      ...gini,
      hold_hours: Number.isFinite(hours)
        ? Math.min(GINI_HOLD_MAX_HOURS, Math.max(GINI_HOLD_MIN_HOURS, hours))
        : GINI_DEFAULTS.hold_hours,
      app_url: (gini.app_url || '').trim(),
    };
    try {
      await api.put('/api/admin/settings/giniPolicy', { value });
      setGini(value);
      setGiniState('saved');
    } catch (e) {
      setGiniState('error');
      setGiniError(e instanceof ApiError ? e.message : 'Save failed');
    }
  }, [gini]);

  const saveGift = useCallback(async () => {
    if (!gift) return;
    setGiftState('saving');
    setGiftError(null);
    try {
      await api.put('/api/admin/settings/preorderGiftConfig', { value: gift });
      setGiftState('saved');
    } catch (e) {
      setGiftState('error');
      setGiftError(e instanceof ApiError ? e.message : 'Save failed');
    }
  }, [gift]);

  // Seed local state from the context only after settings have loaded — the
  // context starts empty, so a plain useState initializer would race it.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (!isLoaded || hydratedRef.current) return;
    hydratedRef.current = true;
    setDeliveryRows(toRows(checkoutDeliveryMethods));
    setPaymentRows(toRows(checkoutPaymentMethods));
    setShippingRows(toRows(cartShippingMethods));
  }, [isLoaded, checkoutDeliveryMethods, checkoutPaymentMethods, cartShippingMethods]);

  const saveDeliveryMethods = async () => {
    setDeliveryState('saving');
    setDeliveryError(null);
    try {
      const value = deliveryRows.map(r => ({
        ...r.value,
        price_iqd: Math.round(Number(r.value.price_iqd)) || 0,
        // Trimmed, so whitespace is not stored as a "configured" map link and
        // drawn as an empty one at checkout.
        map_url: (r.value.map_url || '').trim(),
      }));
      await updateCheckoutDeliveryMethods(value);
      // Once saved, every id becomes referenced data → lock it.
      setDeliveryRows(rows => rows.map(r => ({ ...r, key: r.value.id, existing: true })));
      setDeliveryState('saved');
    } catch (e) {
      setDeliveryState('error');
      setDeliveryError(e instanceof ApiError ? e.message : 'Save failed');
    }
  };

  const savePaymentMethods = async () => {
    setPaymentState('saving');
    setPaymentError(null);
    try {
      await updateCheckoutPaymentMethods(paymentRows.map(r => r.value));
      setPaymentRows(rows => rows.map(r => ({ ...r, key: r.value.id, existing: true })));
      setPaymentState('saved');
    } catch (e) {
      setPaymentState('error');
      setPaymentError(e instanceof ApiError ? e.message : 'Save failed');
    }
  };

  const saveShippingMethods = async () => {
    setShippingState('saving');
    setShippingError(null);
    try {
      await updateCartShippingMethods(shippingRows.map(r => r.value));
      setShippingRows(rows => rows.map(r => ({ ...r, key: r.value.id, existing: true })));
      setShippingState('saved');
    } catch (e) {
      setShippingState('error');
      setShippingError(e instanceof ApiError ? e.message : 'Save failed');
    }
  };

  const idInput = <T extends { id: string }>(
    row: Row<T>,
    setRows: React.Dispatch<React.SetStateAction<Row<T>[]>>,
    onDirty: () => void
  ) => (
    row.existing ? (
      <div className="flex items-center gap-2 min-h-[46px] rounded-md border border-border-subtle px-3.5 text-text-muted cursor-not-allowed" title="Existing IDs are locked — products reference them">
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate font-mono text-sm">{row.value.id}</span>
      </div>
    ) : (
      <input
        className="lv-input"
        type="text"
        value={row.value.id}
        onChange={e => {
          const id = e.target.value;
          setRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, id } } : r));
          onDirty();
        }}
        placeholder="ID (e.g. standard)"
      />
    )
  );

  if (!isLoaded) {
    return (
      <div className="text-center text-text-muted py-16">Loading settings...</div>
    );
  }

  return (
    <div className="space-y-8">
      <React.Suspense fallback={null}>
        <AnthropicKeyPanel />
      </React.Suspense>
      {/* Checkout Delivery Methods */}
      <div className="lv-surface p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-bold">طرق التوصيل (Checkout Delivery Methods)</h2>
          <button
            onClick={() => {
              const key = 'new_' + Date.now();
              setDeliveryRows(rows => [...rows, { key, existing: false, value: { id: '', titleAr: 'جديد', titleEn: 'New', descAr: '', descEn: '', price_iqd: 0, icon: 'Truck' } }]);
              setDeliveryState('idle');
            }}
            className="lv-button lv-button-secondary lv-button-sm"
          >
            <Plus className="w-4 h-4" /> إضافة
          </button>
        </div>
        <div className="space-y-4">
          {deliveryRows.map((row) => (
            <div key={row.key} className="grid grid-cols-1 md:grid-cols-3 gap-4 rounded-lg bg-surface-raised p-4">
              {idInput(row, setDeliveryRows, () => setDeliveryState('idle'))}
              <input
                className="lv-input"
                type="text"
                value={row.value.titleAr}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleAr: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Title (Ar)"
              />
              <input
                className="lv-input"
                type="text"
                value={row.value.titleEn}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleEn: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Title (En)"
              />
              <input
                className="lv-input"
                type="text"
                dir="rtl"
                lang="ckb"
                value={row.value.titleCkb || ''}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleCkb: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Title (Ckb)"
              />
              <input
                className="lv-input"
                type="text"
                value={row.value.descAr}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, descAr: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Desc (Ar)"
              />
              <input
                className="lv-input"
                type="text"
                value={row.value.descEn}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, descEn: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Desc (En)"
              />
              <input
                className="lv-input"
                type="text"
                dir="rtl"
                lang="ckb"
                value={row.value.descCkb || ''}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, descCkb: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Desc (Ckb)"
              />
              <select
                className="lv-input"
                value={row.value.icon || 'Truck'}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, icon: e.target.value } } : r)); setDeliveryState('idle'); }}
                title="Icon"
              >
                {DELIVERY_ICONS.map(icon => (
                  <option key={icon} value={icon}>{icon}</option>
                ))}
              </select>
              {/* WHERE THE CUSTOMER IS BEING ASKED TO COME. A pickup method
                  sends somebody to an address, and nothing in this repository
                  knows the shop's — guessing a pin would point customers at a
                  place that does not exist. Paste the map link you already
                  use; the checkout draws it only on methods that have one, so
                  leaving it empty changes nothing. */}
              <input
                className="lv-input md:col-span-2"
                type="url"
                inputMode="url"
                value={row.value.map_url || ''}
                onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, map_url: e.target.value } } : r)); setDeliveryState('idle'); }}
                placeholder="Map link (pickup only, optional)"
              />
              <div className="flex gap-2">
                <input
                  className="lv-input flex-1"
                  type="number"
                  value={row.value.price_iqd}
                  onChange={e => { setDeliveryRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, price_iqd: Number(e.target.value) } } : r)); setDeliveryState('idle'); }}
                  placeholder="Price (IQD)"
                />
                <button
                  onClick={() => {
                    if (!window.confirm(`Delete delivery method "${row.value.titleEn || row.value.id}"?`)) return;
                    setDeliveryRows(rows => rows.filter(r => r.key !== row.key));
                    setDeliveryState('idle');
                  }}
                  className="lv-button lv-button-danger shrink-0 px-3"
                >
                  <Trash2 className="w-5 h-5" />
                </button>
              </div>
              {/* «توصيل VIP» (owner, 2026-12-05): this price is the EXTRA added on top of the normal delivery fee. */}
              {row.value.id === 'vip' && (
                <p className="text-xs text-text-muted md:col-span-2" data-admin-vip-extra-help>
                  {loc(
                    'توصيل VIP: هذا المبلغ إضافة فوق سعر التوصيل العادي (حسب المحافظة والطابعة). لا يُخصم منه شيء — لا عرض ولا عضوية ولا محفظة ولا كود.',
                    'VIP delivery: this amount is an extra added on top of the normal delivery fee (by governorate and printer). Nothing takes anything off it — no offer, membership, wallet or code.',
                    'گەیاندنی VIP: ئەم بڕە زیادەیە لەسەر نرخی گەیاندنی ئاسایی (بەپێی پارێزگا و پرینتەر). هیچ شتێک لێی کەم ناکاتەوە — نە ئۆفەر، نە ئەندامێتی، نە جزدان، نە کۆد.'
                  )}
                </p>
              )}
            </div>
          ))}
          <SaveButton state={deliveryState} onClick={saveDeliveryMethods} error={deliveryError} />
        </div>
      </div>

      {/* Checkout Payment Methods */}
      <div className="lv-surface p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-bold">طرق الدفع (Checkout Payment Methods)</h2>
          <button
            onClick={() => {
              const key = 'new_' + Date.now();
              setPaymentRows(rows => [...rows, { key, existing: false, value: { id: '', titleAr: 'جديد', titleEn: 'New', icon: 'CreditCard' } }]);
              setPaymentState('idle');
            }}
            className="lv-button lv-button-secondary lv-button-sm"
          >
            <Plus className="w-4 h-4" /> إضافة
          </button>
        </div>
        <div className="space-y-4">
          {paymentRows.map((row) => (
            <div key={row.key} className="grid grid-cols-1 md:grid-cols-4 gap-4 rounded-lg bg-surface-raised p-4">
              {idInput(row, setPaymentRows, () => setPaymentState('idle'))}
              <input
                className="lv-input"
                type="text"
                value={row.value.titleAr}
                onChange={e => { setPaymentRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleAr: e.target.value } } : r)); setPaymentState('idle'); }}
                placeholder="Title (Ar)"
              />
              <input
                className="lv-input"
                type="text"
                value={row.value.titleEn}
                onChange={e => { setPaymentRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleEn: e.target.value } } : r)); setPaymentState('idle'); }}
                placeholder="Title (En)"
              />
              <input
                className="lv-input"
                type="text"
                dir="rtl"
                lang="ckb"
                value={row.value.titleCkb || ''}
                onChange={e => { setPaymentRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleCkb: e.target.value } } : r)); setPaymentState('idle'); }}
                placeholder="Title (Ckb)"
              />
              <div className="flex gap-2">
                <input
                  className="lv-input flex-1"
                  type="text"
                  value={row.value.icon}
                  onChange={e => { setPaymentRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, icon: e.target.value } } : r)); setPaymentState('idle'); }}
                  placeholder="Icon Name"
                />
                <button
                  onClick={() => {
                    if (!window.confirm(`Delete payment method "${row.value.titleEn || row.value.id}"?`)) return;
                    setPaymentRows(rows => rows.filter(r => r.key !== row.key));
                    setPaymentState('idle');
                  }}
                  className="lv-button lv-button-danger shrink-0 px-3"
                >
                  <Trash2 className="w-5 h-5" />
                </button>
              </div>
            </div>
          ))}
          <SaveButton state={paymentState} onClick={savePaymentMethods} error={paymentError} />
        </div>
      </div>

      {/* Cart Shipping Methods */}
      <div className="lv-surface p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-bold">شحن المنتجات (Cart Shipping Methods)</h2>
          <button
            onClick={() => {
              const key = 'new_' + Date.now();
              setShippingRows(rows => [...rows, { key, existing: false, value: { id: '', titleAr: 'جديد', titleEn: 'New', descAr: '', descEn: '' } }]);
              setShippingState('idle');
            }}
            className="lv-button lv-button-secondary lv-button-sm"
          >
            <Plus className="w-4 h-4" /> إضافة
          </button>
        </div>
        <div className="space-y-4">
          {shippingRows.map((row) => (
            <div key={row.key} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 rounded-lg bg-surface-raised p-4">
              {idInput(row, setShippingRows, () => setShippingState('idle'))}
              <input
                className="lv-input"
                type="text"
                value={row.value.titleAr}
                onChange={e => { setShippingRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleAr: e.target.value } } : r)); setShippingState('idle'); }}
                placeholder="Title (Ar)"
              />
              <input
                className="lv-input"
                type="text"
                value={row.value.titleEn}
                onChange={e => { setShippingRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleEn: e.target.value } } : r)); setShippingState('idle'); }}
                placeholder="Title (En)"
              />
              <input
                className="lv-input"
                type="text"
                dir="rtl"
                lang="ckb"
                value={row.value.titleCkb || ''}
                onChange={e => { setShippingRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, titleCkb: e.target.value } } : r)); setShippingState('idle'); }}
                placeholder="Title (Ckb)"
              />
              <input
                className="lv-input"
                type="text"
                value={row.value.descAr}
                onChange={e => { setShippingRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, descAr: e.target.value } } : r)); setShippingState('idle'); }}
                placeholder="Desc (Ar)"
              />
              <input
                className="lv-input"
                type="text"
                dir="rtl"
                lang="ckb"
                value={row.value.descCkb || ''}
                onChange={e => { setShippingRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, descCkb: e.target.value } } : r)); setShippingState('idle'); }}
                placeholder="Desc (Ckb)"
              />
              <div className="flex gap-2">
                <input
                  className="lv-input flex-1"
                  type="text"
                  value={row.value.descEn}
                  onChange={e => { setShippingRows(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, descEn: e.target.value } } : r)); setShippingState('idle'); }}
                  placeholder="Desc (En)"
                />
                <button
                  onClick={() => {
                    if (!window.confirm(`Delete shipping method "${row.value.titleEn || row.value.id}"?`)) return;
                    setShippingRows(rows => rows.filter(r => r.key !== row.key));
                    setShippingState('idle');
                  }}
                  className="lv-button lv-button-danger shrink-0 px-3"
                >
                  <Trash2 className="w-5 h-5" />
                </button>
              </div>
            </div>
          ))}
          <SaveButton state={shippingState} onClick={saveShippingMethods} error={shippingError} />
        </div>
      </div>

      {/* Global shipping rules — the engine's own configuration. */}
      {policy && (
        <div className="lv-surface p-6" data-admin="shipping-policy">
          <h2 className="text-xl font-bold mb-1">قواعد الشحن العامة (Global shipping rules)</h2>
          <p className="text-sm text-text-secondary mb-4">
            تُطبَّق على كل المنتجات. الحقول الفارغة تعني «غير مُفعَّلة» — لا يُحتسب أي مبلغ لم تحدّده.
          </p>
          <p className="text-sm mb-4" data-delivery-management-link>
            {loc('أسعار التوصيل (الافتراضي، المحافظات، قواعد الأقسام والمنتجات) تُدار من ', 'Delivery prices (default, governorates, section and product rules) are managed in ', 'نرخەکانی گەیاندن (بنەڕەت، پارێزگاکان، یاساکانی بەش و بەرهەم) لە ')}
            <a className="font-semibold underline" href="/admin?tab=delivery_pricing">{loc('إدارة التوصيل', 'Delivery management', 'بەڕێوەبردنی گەیاندن')}</a>
            {loc('.', '.', ' بەڕێوە دەبرێن.')}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <MoneyField
              label="التوصيل المحمي (Protected)"
              hint="إضافة اختيارية فوق التعرفة الأساسية — مجانية لمشترك PRO المؤهّل"
              value={policy.protected_iqd}
              nullable
              onChange={(v) => { setPolicy((p) => (p ? { ...p, protected_iqd: v } : p)); setPolicyState('idle'); }}
            />
            <MoneyField
              label="حد التوصيل المجاني لـ PRO"
              hint="أكبر تمامًا من هذا المبلغ — المبلغ نفسه لا يؤهّل"
              value={policy.pro_threshold_iqd}
              onChange={(v) => { setPolicy((p) => (p ? { ...p, pro_threshold_iqd: v ?? 0 } : p)); setPolicyState('idle'); }}
            />
            <MoneyField
              label="حد التوصيل المجاني لـ PRIME"
              hint="أكبر تمامًا من هذا المبلغ"
              value={policy.prime_threshold_iqd}
              onChange={(v) => { setPolicy((p) => (p ? { ...p, prime_threshold_iqd: v ?? 0 } : p)); setPolicyState('idle'); }}
            />
            <label className="block">
              <span className="block text-sm text-text-secondary mb-1">إعفاء PRO يغطي</span>
              <select
                className="lv-input"
                value={policy.pro_waiver_covers}
                onChange={(e) => { setPolicy((p) => (p ? { ...p, pro_waiver_covers: e.target.value as ShippingPolicy['pro_waiver_covers'] } : p)); setPolicyState('idle'); }}
              >
                <option value="all">كل الرسوم (شامل الطابعة والكرتون)</option>
                <option value="ordinary_only">التوصيل العادي فقط</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-sm text-text-secondary mb-1">إعفاء PRIME يغطي</span>
              <select
                className="lv-input"
                value={policy.prime_waiver_covers}
                onChange={(e) => { setPolicy((p) => (p ? { ...p, prime_waiver_covers: e.target.value as ShippingPolicy['prime_waiver_covers'] } : p)); setPolicyState('idle'); }}
              >
                <option value="ordinary_only">التوصيل العادي فقط</option>
                <option value="all">كل الرسوم</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-sm text-text-secondary mb-1">أساس احتساب الحد</span>
              <select
                className="lv-input"
                value={policy.threshold_basis}
                onChange={(e) => { setPolicy((p) => (p ? { ...p, threshold_basis: e.target.value as ShippingPolicy['threshold_basis'] } : p)); setPolicyState('idle'); }}
              >
                <option value="merchandise_after_coupon">قيمة البضاعة بعد الكوبون</option>
                <option value="merchandise_before_coupon">قيمة البضاعة قبل الكوبون</option>
              </select>
            </label>
            <label className="flex items-center gap-2 self-end py-2">
              <input
                type="checkbox"
                checked={policy.printer_advance_required}
                onChange={(e) => { setPolicy((p) => (p ? { ...p, printer_advance_required: e.target.checked } : p)); setPolicyState('idle'); }}
              />
              <span className="text-sm">أجور توصيل الطابعة تُدفع مقدمًا</span>
            </label>
          </div>
          <div className="mt-5">
            <SaveButton state={policyState} onClick={() => void savePolicy()} error={policyError} />
          </div>
        </div>
      )}

      {walletFree && <WalletFreeDeliveryPanel initial={walletFree.raw} />}

      {/* Global membership rules that are not prices. */}
      {gift && (
        <div className="lv-surface p-6" data-admin="preorder-gift">
          <h2 className="text-xl font-bold mb-1">هدية الطلب المسبق لمشتركي PRO</h2>
          <p className="text-sm text-text-secondary mb-4">
            عندما يدفع مشترك PRO طلبًا مسبقًا بالكامل عند الشراء، تُسجَّل بكرة فلمنت هدية على الطلب.
            لا يتغيّر أي مبلغ — الهدية تُرفَق بالشحنة. لا تُمنح أي هدية قبل اختيار المنتج.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="block text-sm text-text-secondary mb-1">معرّف منتج الفلمنت</span>
              <input
                className="lv-input font-mono text-sm"
                type="text"
                value={gift.product_id}
                placeholder="prd_..."
                onChange={(e) => { setGift((g) => (g ? { ...g, product_id: e.target.value.trim() } : g)); setGiftState('idle'); }}
              />
              <span className="block text-xs text-text-muted mt-1">يُتحقَّق من وجوده عند الحفظ</span>
            </label>
            <label className="block">
              <span className="block text-sm text-text-secondary mb-1">وصف الهدية للزبون (اختياري)</span>
              <input
                className="lv-input"
                type="text"
                value={gift.label_ar}
                placeholder="بكرة PLA بلون من اختيارك"
                onChange={(e) => { setGift((g) => (g ? { ...g, label_ar: e.target.value } : g)); setGiftState('idle'); }}
              />
            </label>
            <MoneyField
              label="عدد البكرات"
              value={gift.qty}
              onChange={(v) => { setGift((g) => (g ? { ...g, qty: v && v > 0 ? v : 1 } : g)); setGiftState('idle'); }}
            />
            <label className="flex items-center gap-2 self-end py-2">
              <input
                type="checkbox"
                checked={gift.enabled}
                onChange={(e) => { setGift((g) => (g ? { ...g, enabled: e.target.checked } : g)); setGiftState('idle'); }}
              />
              <span className="text-sm">تفعيل الهدية</span>
            </label>
          </div>
          <div className="mt-5">
            <SaveButton state={giftState} onClick={() => void saveGift()} error={giftError} />
          </div>
        </div>
      )}

      {printerNote !== null && (
        <div className="lv-surface p-6" data-admin="printer-home-delivery-note">
          <h2 className="text-xl font-bold mb-1">ملاحظة توصيل الطابعات إلى المنزل</h2>
          <p className="text-sm text-text-secondary mb-4">
            ملاحظة فقط، لا تُضاف إلى أي مبلغ: تظهر للزبون على صفحة الطابعة وفي السلة وعند الدفع وفي تفاصيل الطلب،
            وتخبره بالمبلغ الذي يُدفع عند طلب التوصيل إلى المنزل (البيع المباشر، والطلب المسبق عند الدفع عند الاستلام).
            الصفر يُخفي الملاحظة.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <MoneyField
              label="المبلغ المذكور في الملاحظة (د.ع)"
              hint="الافتراضي 50,000 د.ع"
              value={printerNote}
              onChange={(v) => { setPrinterNote(v ?? 0); setPrinterNoteState('idle'); }}
            />
          </div>
          <div className="mt-5">
            <SaveButton state={printerNoteState} onClick={() => void savePrinterNote()} error={printerNoteError} />
          </div>
        </div>
      )}

      {/* The Gini partnership — the switch, the wait, and the bank's wording. */}
      {gini && (
        <div className="lv-surface p-6" data-admin="gini-policy">
          <h2 className="text-xl font-bold mb-1">أقساط جني (مصرف الرافدين)</h2>
          <p className="text-sm text-text-secondary mb-4">
            التقسيط يتم بالكامل داخل تطبيق جني ولا يمر أي مبلغ منه عبر الموقع. إطفاء المفتاح يخفي
            الخيار من الدفع ومن صفحة المنتج فورًا، ولا يمس أي طلب سبق تقديمه.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="flex items-center gap-2 self-end py-2">
              <input
                type="checkbox"
                checked={gini.enabled}
                onChange={(e) => { setGini((g) => (g ? { ...g, enabled: e.target.checked } : g)); setGiniState('idle'); }}
              />
              <span className="text-sm">تفعيل الدفع بالأقساط عبر جني</span>
            </label>
            <label className="block">
              <span className="block text-sm text-text-secondary mb-1">مدة تعليق الطلب (ساعات)</span>
              <input
                className="lv-input"
                type="number"
                min={GINI_HOLD_MIN_HOURS}
                max={GINI_HOLD_MAX_HOURS}
                step={1}
                value={gini.hold_hours}
                onChange={(e) => {
                  const n = Math.round(Number(e.target.value));
                  setGini((g) => (g ? { ...g, hold_hours: Number.isFinite(n) ? n : g.hold_hours } : g));
                  setGiniState('idle');
                }}
              />
              <span className="block text-xs text-text-muted mt-1">
                من {GINI_HOLD_MIN_HOURS} إلى {GINI_HOLD_MAX_HOURS} ساعة، والافتراضي 24. ينتظر الطلب وصل جني
                هذه المدة ثم يُلغى وتُحرَّر بضاعته. الرقم يُجمَّد على الطلب عند تقديمه، فتغييره هنا لا يمس طلبًا قائمًا.
              </span>
            </label>
            <label className="block md:col-span-2">
              <span className="block text-sm text-text-secondary mb-1">رابط تطبيق جني (اختياري)</span>
              <input
                className="lv-input font-mono text-sm"
                type="text"
                value={gini.app_url}
                placeholder="https://..."
                onChange={(e) => { setGini((g) => (g ? { ...g, app_url: e.target.value } : g)); setGiniState('idle'); }}
                dir="ltr"
              />
              <span className="block text-xs text-text-muted mt-1">
                يُستخدم للمنتجات التي لا رابط جني خاصًا لها. اتركه فارغًا لعرض الملاحظة بلا رابط
                بدل الإشارة إلى صفحة لا تعرض المنتج.
              </span>
            </label>
          </div>
          <div className="mt-5">
            <span className="block text-sm text-text-secondary mb-1">شروط المصرف كما يعلنها — تظهر للزبون</span>
            <p className="text-xs text-text-muted mb-3">
              ثلاث لغات مكتوبة بخط اليد، لا ترجمة آلية. إفراغ لغة ليس خطأ: يُعرض للزبون أول لغة كتبتها.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {([
                ['ar', 'العربية', 'rtl'],
                ['en', 'English', 'ltr'],
                ['ckb', 'کوردی', 'rtl'],
              ] as const).map(([lang, label, dir]) => (
                <label key={lang} className="block">
                  <span className="block text-sm text-text-secondary mb-1">{label}</span>
                  <textarea
                    className="lv-input py-2 text-sm"
                    rows={4}
                    value={gini.conditions[lang]}
                    dir={dir}
                    onChange={(e) => {
                      const text = e.target.value;
                      setGini((g) => (g ? { ...g, conditions: { ...g.conditions, [lang]: text } } : g));
                      setGiniState('idle');
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
          <div className="mt-5">
            <SaveButton state={giniState} onClick={() => void saveGini()} error={giniError} />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A money/count field where EMPTY IS A REAL ANSWER when `nullable`: it stores
 * null, which the engine reads as "not configured" and reports in the quote's
 * `needs_config` instead of charging a number the owner never chose.
 */
function MoneyField({
  label,
  hint,
  value,
  nullable,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number | null;
  nullable?: boolean;
  onChange: (value: number | null) => void;
}) {
  return (
    <label className="block">
      <span className="block text-sm text-text-secondary mb-1">{label}</span>
      <input
        className="lv-input"
        type="number"
        min={0}
        step={1}
        value={value === null ? '' : value}
        placeholder={nullable ? 'غير مُفعَّل' : '0'}
        onChange={(e) => {
          const raw = e.target.value.trim();
          if (raw === '') return onChange(nullable ? null : 0);
          const n = Math.round(Number(raw));
          onChange(Number.isFinite(n) && n >= 0 ? n : null);
        }}
      />
      {hint && <span className="block text-xs text-text-muted mt-1">{hint}</span>}
    </label>
  );
}
