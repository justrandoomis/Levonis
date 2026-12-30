/**
 * DELIVERY BY GOVERNORATE, MOUNTED AS SHIPPED (merchant platform W2-A) — the
 * store checkout and the merchant's delivery editor over a scripted API, for
 * scripts/e2e-delivery.mjs to screenshot in Arabic and English at 360px and
 * 1280px. A browser fixture beside ui-kit.html, served only by a local `vite`
 * dev server, never reachable from production.
 *
 *   /tests/browser/delivery.html?lang=ar|en&view=checkout&state=fee|free_over|pickup|unavailable|governorate|no_address
 *   /tests/browser/delivery.html?lang=ar|en&view=editor
 *   /tests/browser/delivery.html?lang=ar|en&view=cart&state=shared
 *
 * `window.fetch` answers the few endpoints these screens call with the shapes
 * the Worker returns (tests/storeDeliveryCheckout.test.ts pins those shapes).
 */
import { createRoot } from 'react-dom/client';
import MerchantCartView from '../../src/components/merchant/MerchantCartView';
import { communityPayment, type CommunityPaymentPlan, type CommunityPaymentOptions } from '@levonis/contracts/communityPayment';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LanguageProvider } from '../../src/LanguageContext';
import StoreCheckout from '../../src/pages/StoreCheckout';
import DeliverySettingsEditor from '../../src/components/merchant/delivery/DeliverySettingsEditor';
import { Toaster } from '../../src/components/ui/Toast';
import '../../src/index.css';

const params = new URLSearchParams(location.search);
const lang = params.get('lang') === 'en' ? 'en' : params.get('lang') === 'ckb' ? 'ckb' : 'ar';
try {
  localStorage.setItem('levo_lang', lang);
} catch {
  /* Arabic, the default */
}
const view = params.get('view') ?? 'checkout';
const state = params.get('state') ?? 'fee';

const ADDRESSES = [
  { id: 'a_bag', label: 'البيت', name: 'سارة', phone: '+9647701234567', address: 'الكرادة، شارع 62', landmark: '', governorate: 'baghdad', area: '', notes: '', is_default: 1, created_at: '' },
  { id: 'a_bas', label: 'العمل', name: 'سارة', phone: '+9647701234567', address: 'العشار، قرب الكورنيش', landmark: '', governorate: 'basra', area: '', notes: '', is_default: 0, created_at: '' },
  { id: 'a_old', label: 'عنوان قديم', name: 'سارة', phone: '+9647701234567', address: 'قرب السوق', landmark: '', governorate: '', area: '', notes: '', is_default: 0, created_at: '' },
];
const SERVED = ['baghdad', 'nineveh', 'erbil', 'sulaymaniyah', 'duhok', 'kirkuk', 'diyala', 'anbar', 'babil', 'karbala', 'najaf', 'wasit'];
const PICKUP = { governorate: 'baghdad', note: 'الكرادة داخل، اتصل قبل المجيء' };
const LINES = [
  { cart_item_id: 'ci1', product_id: 'p1', name: 'بكرة PLA حرير — 1 كغ', image: '', qty: 2, unit_price_iqd: 14000, line_total_iqd: 28000, variant: 'ذهبي' },
  { cart_item_id: 'ci2', product_id: 'p2', name: 'حامل هاتف مطبوع', image: '', qty: 1, unit_price_iqd: 9000, line_total_iqd: 9000, variant: '' },
];
const PREVIEW = { store_id: 's1', store_name: 'علي للطباعة', store_slug: 'ali3d', lines: LINES, subtotal_iqd: 37000, coupon_code: '', discount_iqd: 0 };

function quote(fulfilment: string, addressId: string) {
  const pickup = fulfilment === 'pickup';
  const freeOver = state === 'free_over';
  const fee = pickup || freeOver ? 0 : 3000;
  const total = 37000 + fee;
  return {
    ...PREVIEW,
    delivery_iqd: fee,
    delivery: {
      fulfilment, address_id: addressId, governorate: pickup ? 'baghdad' : 'baghdad',
      rule: pickup ? 'pickup' : freeOver ? 'free_over' : 'override', fee_iqd: fee, base_fee_iqd: pickup ? 0 : 3000,
      free_over_iqd: pickup ? null : freeOver ? 30000 : 50000, prep_days: 2, eta_note: pickup ? '' : 'نفس اليوم داخل بغداد',
      note: pickup ? PICKUP.note : 'نوصل عبر مندوبنا', served: SERVED, pickup: PICKUP,
    },
    total_iqd: total, expected_total_iqd: total, quote_fingerprint: `fp-${fulfilment}-${addressId}`,
    payment_method: 'wallet', wallet_available_iqd: 150000, wallet_covers: true, wallet_shortfall_iqd: 0, wallet_topup_url: '/wallet',
  };
}

const SHOPS = [
  { id: 's1', slug: 'ali3d', name: 'علي للطباعة', merchant_id: 'm1' },
  { id: 's2', slug: 'zain', name: 'متجر زين للنماذج والطباعة ثلاثية الأبعاد', merchant_id: 'm2' },
];
const TERMS: CommunityPaymentOptions[] = [
  { plans: ['full','quarter','delivery'] },
  { plans: ['full','half','fixed','direct'], fixed_iqd: 2250 },
];
const SHARED_CART = {
  scope: { seller_type: 'merchant' }, store: SHOPS[0], stores: SHOPS, subtotal_iqd: 37000,
  items: LINES.map((l, i) => ({
    ...l, name_ar: l.name, store_id: SHOPS[i].id, store_name: SHOPS[i].name,
    payment_plan: 'full' as const, payment_options: TERMS[i], available: true,
    images: [], stock: null, original_price_iqd: null, prep_days: 2, option_id: '', color_id: '',
  })),
};

function sharedQuote(body: Record<string, unknown>, addressId: string, fulfilment: string) {
  const result = quote(fulfilment, addressId);
  const selected = body.storeIds;
  const stores = SHOPS.flatMap((s, i) => {
    if (Array.isArray(selected) && !selected.includes(s.id)) return [];
    const line = SHARED_CART.items[i];
    const total = line.line_total_iqd + result.delivery_iqd;
    const key = i === 0 ? 'store:s1' : 'product:p2';
    const plan = (body.paymentSelections as Record<string, CommunityPaymentPlan> | undefined)?.[key] ?? 'full';
    const options = TERMS[i];
    const { paidIqd: paid } = communityPayment(total, plan, undefined, {
      fixedIqd: options.fixed_iqd, deliveryIqd: result.delivery_iqd,
    });
    return [{
      ...result, store_id: s.id, store_name: s.name, store_slug: s.slug, lines: [{ ...line, payment_plan: plan }],
      payment_groups: [{ key, product_id: i ? 'p2' : null, options, plan, paid_iqd: paid, total_iqd: total, delivery_iqd: result.delivery_iqd }],
      refund_fee_iqd: Math.floor(paid * 170 / 10000), refundable_iqd: paid - Math.floor(paid * 170 / 10000),
      subtotal_iqd: line.line_total_iqd, total_iqd: total, paid_iqd: paid, due_on_delivery_iqd: total - paid,
    }];
  });
  const total = stores.reduce((n, s) => n + s.total_iqd, 0);
  const paid = stores.reduce((n, s) => n + s.paid_iqd, 0);
  return {
    ...result, stores, lines: stores.flatMap((s) => s.lines),
    payment_groups: stores.flatMap((s) => s.payment_groups),
    quote_fingerprint: result.quote_fingerprint + JSON.stringify(stores.map((s) => s.payment_groups[0].plan)),
    refund_fee_iqd: stores.reduce((n, s) => n + s.refund_fee_iqd, 0),
    refundable_iqd: stores.reduce((n, s) => n + s.refundable_iqd, 0),
    subtotal_iqd: stores.reduce((n, s) => n + s.subtotal_iqd, 0),
    delivery_iqd: result.delivery_iqd * stores.length,
    total_iqd: total, paid_iqd: paid, due_on_delivery_iqd: total - paid, expected_total_iqd: total,
  };
}

function refuse(code: string, extra: Record<string, unknown>) {
  return { status: 409, body: { success: false, error: code, code, details: { served: SERVED, pickup: PICKUP, fulfilment: 'delivery', preview: PREVIEW, ...extra } } };
}

const CONFIG = {
  profile: { default_mode: 'fee', default_fee_iqd: 5000, free_over_iqd: 50000, free_over_basis: 'after_discount', pickup_enabled: true, pickup_governorate: 'baghdad', pickup_note: 'الكرادة داخل، اتصل قبل المجيء', prep_days: 1, note: 'نوصل عبر مندوبنا', version: 3 },
  rules: [
    { governorate_id: 'baghdad', mode: 'fee', fee_iqd: 3000, free_over_iqd: null, prep_days: null, eta_note: 'نفس اليوم', note: '' },
    { governorate_id: 'erbil', mode: 'free', fee_iqd: null, free_over_iqd: null, prep_days: 3, eta_note: '', note: '' },
    { governorate_id: 'basra', mode: 'disabled', fee_iqd: null, free_over_iqd: null, prep_days: null, eta_note: '', note: '' },
  ],
  configured: true,
  store_open: true,
  coverage: { served: SERVED, pickup: true, serviceable: true },
};

function answer(path: string, method: string, body: Record<string, unknown>): { status: number; body: unknown } {
  if (path.startsWith('/api/addresses')) {
    return { status: 200, body: { success: true, addresses: state === 'no_address' ? [] : ADDRESSES, approved_snapshot: null } };
  }
  if (path === '/api/store-orders/quote') {
    if (state === 'no_address') return refuse('ADDRESS_REQUIRED', {});
    const fulfilment = String(body.fulfilment ?? 'delivery');
    const addressId = String(body.addressId ?? (state === 'unavailable' ? 'a_bas' : state === 'governorate' ? 'a_old' : 'a_bag'));
    if (state === 'shared') return { status: 200, body: { success: true, quote: sharedQuote(body, addressId, fulfilment) } };
    if (fulfilment === 'pickup') return { status: 200, body: { success: true, quote: quote('pickup', addressId) } };
    if (addressId === 'a_bas') return refuse('DELIVERY_UNAVAILABLE', { address_id: 'a_bas', governorate: 'basra', reason: 'governorate_disabled' });
    if (addressId === 'a_old') return refuse('ADDRESS_GOVERNORATE_REQUIRED', { address_id: 'a_old', governorate: '', reason: 'governorate_required' });
    return { status: 200, body: { success: true, quote: quote(state === 'pickup' ? 'pickup' : 'delivery', addressId) } };
  }
  if (state === 'shared' && path === '/api/store-orders') {
    const finalQuote = sharedQuote(body, 'a_bag', String(body.fulfilment));
    if (finalQuote.quote_fingerprint !== body.quoteFingerprint) return refuse('QUOTE_CHANGED', { quote: finalQuote });
    Object.assign(window, { finalStorePayment: body.paymentSelections, finalStoreDebit: finalQuote.paid_iqd });
    const orders = finalQuote.stores.map((s) => ({ id: 'ORD-' + s.store_id, store_name: s.store_name }));
    return { status: 201, body: { success: true, order: orders[0], orders } };
  }
  if (path === '/api/merchant/delivery') {
    if (method === 'PUT') return { status: 200, body: { success: true, ...CONFIG, profile: { ...CONFIG.profile, version: 4 } } };
    return { status: 200, body: { success: true, ...CONFIG } };
  }
  return { status: 200, body: { success: true } };
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(url, location.origin);
  if (!u.pathname.startsWith('/api/')) return realFetch(input, init);
  let body: Record<string, unknown> = {};
  try {
    body = init?.body ? JSON.parse(String(init.body)) : {};
  } catch {
    /* not JSON */
  }
  const r = answer(u.pathname, (init?.method ?? 'GET').toUpperCase(), body);
  await new Promise((res) => setTimeout(res, 60));
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
};

function App() {
  if (view === 'editor') {
    return (
      <div className="min-h-[100dvh] bg-canvas text-text-secondary">
        <div className="max-w-2xl mx-auto px-3 sm:px-6 py-4">
          <DeliverySettingsEditor storeGovernorate="baghdad" />
        </div>
        <Toaster />
      </div>
    );
  }
  if (view === 'cart') {
    return (
      <Routes>
        <Route path="/cart" element={<MerchantCartView initialCart={SHARED_CART} />} />
        <Route path="/store-checkout" element={<StoreCheckout />} />
      </Routes>
    );
  }
  return <StoreCheckout />;
}

createRoot(document.getElementById('root')!).render(
  <LanguageProvider>
    <MemoryRouter initialEntries={[view === 'cart' ? '/cart' : '/store-checkout']}>
      <App />
    </MemoryRouter>
  </LanguageProvider>
);
