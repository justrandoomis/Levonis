/**
 * Community cart grouped by store. A shopper can leave a shop in the
 * cart while paying for the others, or confirm the whole basket at once.
 *
 * A LINE THAT CANNOT BE BOUGHT SAYS WHY (audit 02 B25). The server answers
 * each line with the checkout's own verdict — hidden, sold out, the option
 * gone, the store closed, your own store, another store — and the line shows
 * it with the one thing to do about it, instead of a checkout button that
 * works until the last tap.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Box, Loader2, RotateCw, ShoppingCart, Store, Trash2 } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { storeCheckoutApi, iqd, type MerchantCartData, type MerchantCartLine } from '../../lib/merchant';
import { apiRefusal } from '../../lib/refusalStrings';
import { ApiError } from '../../lib/api';
import { QuantityInput } from '../ui/QuantityInput';
import { IconButton } from '../ui/Button';
import { LINE_QTY_MAX } from '../../../packages/pricing/src/quantity';
import { useFreshOnReturn } from '../../lib/useFreshOnReturn';
import VariantImg from '../ui/VariantImg';

/** Full cart and store sheet share the same prices, stock limits and removal controls. */
export function MerchantCartItem({ line: l, productUnits, busy, setQty, remove }: {
  line: MerchantCartLine;
  productUnits: number;
  busy: string;
  setQty: (id: string, qty: number) => void;
  remove: (id: string) => void;
}) {
  const { loc, lang } = useLanguage();
  const name = lang === 'ar' ? l.name_ar || l.name : l.name || l.name_ar;
  const max = l.stock === null ? LINE_QTY_MAX
    : Math.min(LINE_QTY_MAX, Math.max(1, l.stock - (l.variant_id ? 0 : productUnits - l.qty)));

  /** The line's own reason, and what to do about it. */
  function blockedText(l: MerchantCartLine): string {
    switch (l.unavailable_reason) {
      case 'out_of_stock':
        // OWNER: Sorani to be written by hand.
        return l.stock && l.stock > 0
          ? loc(`المتوفر ${l.stock} فقط — قلّل الكمية أو احذفه`, `Only ${l.stock} in stock — lower the quantity or remove it`)
          : loc('نفد من المخزون — احذفه لإتمام الطلب', 'Sold out — remove it to check out');
      case 'option_gone':
        // OWNER: Sorani to be written by hand.
        return loc('الخيار الذي اخترته لم يعد متاحًا — احذفه ثم أضفه من جديد', 'The option you chose is no longer offered — remove it, then add it again');
      case 'store_closed':
        // OWNER: Sorani to be written by hand.
        return loc('المتجر لا يستقبل طلبات حاليًا', 'The store is not taking orders right now');
      case 'own_store':
        // OWNER: Sorani to be written by hand.
        return loc('هذا من متجرك — لا يمكنك شراؤه', 'This is from your own store — you cannot buy it');
      case 'other_store':
        // OWNER: Sorani to be written by hand.
        return loc('تعذّر التحقق من المتجر. حدّث السلة.', 'Could not verify the store. Refresh your cart.');
      default:
        return loc('غير متوفر حاليًا — احذفه لإتمام الطلب', 'Unavailable — remove it to check out', 'بەردەست نییە');
    }
  }

  return (
    <div className="flex gap-3 py-3" data-store-cart-line aria-busy={busy === l.cart_item_id}>
      <div className="size-16 sm:size-20 rounded-xl bg-surface-raised overflow-hidden shrink-0 grid place-items-center">
        {l.images[0] ? <VariantImg sizes="80px" src={l.images[0]} alt="" className="w-full h-full object-cover" />
          : <Box className="size-6 text-text-muted" aria-hidden />}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-text-primary text-sm font-semibold line-clamp-2 break-words"><bdi>{name}</bdi></p>
        {l.variant && <p className="text-text-secondary text-xs truncate">{l.variant}</p>}
        <div className="flex flex-wrap items-baseline gap-x-2 mt-1 text-xs tabular-nums">
          <strong className="text-text-primary text-sm" dir="ltr">{iqd(l.line_total_iqd)}</strong>
          {l.qty > 1 && <span dir="ltr">{l.qty} × {iqd(l.unit_price_iqd)}</span>}
          {l.original_price_iqd && l.original_price_iqd > l.unit_price_iqd && (
            <s className="text-text-muted" dir="ltr">{iqd(l.original_price_iqd)}</s>
          )}
        </div>
        {!l.available && <p className="text-warning text-xs font-semibold mt-1">{blockedText(l)}</p>}
        <div className="flex flex-wrap items-center justify-between gap-1 mt-2">
          <QuantityInput
            size="sm"
            hintPlacement="above"
            value={l.qty}
            max={max}
            limitKind={l.stock === null ? 'per_order' : 'stock'}
            disabled={!!busy}
            onChange={(next) => setQty(l.cart_item_id, next)}
          />
          <button
            type="button"
            onClick={() => remove(l.cart_item_id)}
            disabled={!!busy}
            aria-label={loc('حذف', 'Remove', 'سڕینەوە') + ' ' + name}
            className="size-11 grid place-items-center rounded-full text-text-muted hover:bg-surface-raised hover:text-text-primary disabled:opacity-50"
          >
            {busy === l.cart_item_id ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function MerchantCartView({ initialCart = null }: { initialCart?: MerchantCartData | null }) {
  const { loc, dir, lang } = useLanguage();
  const navigate = useNavigate();
  const [cart, setCart] = useState<MerchantCartData | null>(initialCart);
  /** The first read failed: say so and offer a retry — never «your cart is empty». */
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const sequence = useRef(0);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    const request = ++sequence.current;
    storeCheckoutApi
      .cart()
      .then((d) => {
        if (request !== sequence.current) return;
        setCart(d);
        setLoadFailed(false);
      })
      // A background refresh that fails keeps the cart on screen; only a
      // cart that never loaded shows the failure.
      .catch(() => { if (request === sequence.current) setLoadFailed(true); });
  }, []);
  useEffect(() => {
    if (initialCart) {
      sequence.current += 1;
      setCart(initialCart);
    } else load();
  }, [initialCart, load]);
  // Same rule as the platform cart: the merchant's prices are re-read when the
  // customer comes back to this screen, so a shop that changed a price is not
  // held to the old one by a tab that was never closed.
  useFreshOnReturn(load, { enabled: !initialCart && !busy, minIntervalMs: 8_000, pollWhileVisibleMs: 60_000 });

  async function setQty(id: string, qty: number) {
    sequence.current += 1;
    setBusy(id);
    setError('');
    try {
      const d = await storeCheckoutApi.setQty(id, qty);
      setCart(d);
    } catch (e) {
      // Fewer left than asked for: the line takes what there is, on its own
      // (the owner's rule — set the most, never just say no).
      const left =
        e instanceof ApiError && (e.code === 'OUT_OF_STOCK' || e.code === 'QTY_UNAVAILABLE')
          ? Number(e.details?.available ?? e.details?.max_qty)
          : NaN;
      if (Number.isInteger(left) && left >= 1 && left < qty) {
        try {
          setCart(await storeCheckoutApi.setQty(id, left));
          setError(apiRefusal(e, lang, ''));
          return;
        } catch {
          /* fall through to the ordinary refusal */
        }
      }
      // The refusal's code in the customer's language — «only 2 left» with the
      // number — never the server's English sentence.
      setError(apiRefusal(e, lang, loc('تعذّر التحديث', 'Could not update', 'نەتوانرا')));
      load();
    } finally {
      setBusy('');
    }
  }

  async function remove(id: string) {
    sequence.current += 1;
    setBusy(id);
    setError('');
    try {
      const d = await storeCheckoutApi.removeLine(id);
      setCart(d);
    } catch (e) {
      setError(apiRefusal(e, lang, loc('تعذّر التحديث', 'Could not update', 'نەتوانرا')));
      load();
    } finally {
      setBusy('');
    }
  }

  if (!cart) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6">
        {loadFailed ? (
          <div role="alert" className="text-center">
            <p className="text-text-secondary text-[13px] mb-3">
              {loc('تعذّر تحميل السلة', 'Could not load the cart', 'نەتوانرا')}
            </p>
            <button
              type="button"
              onClick={() => {
                setLoadFailed(false);
                load();
              }}
              className="lv-button lv-button-secondary min-h-11 text-[12.5px]"
            >
              <RotateCw className="w-4 h-4" aria-hidden="true" />
              {/* OWNER: Sorani to be written by hand. */}
              {loc('إعادة المحاولة', 'Try again')}
            </button>
          </div>
        ) : (
          <div role="status" aria-label={loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}>
            <Loader2 className="w-6 h-6 text-gold animate-spin" aria-hidden="true" />
          </div>
        )}
      </div>
    );
  }

  const groups = new Map<string, { name: string; items: MerchantCartLine[]; subtotal: number }>();
  const units = new Map<string, number>();
  for (const line of cart.items) {
    const id = line.store_id ?? cart.store?.id ?? '';
    const group = groups.get(id) ?? { name: line.store_name ?? cart.store?.name ?? '', items: [], subtotal: 0 };
    group.items.push(line);
    group.subtotal += line.line_total_iqd;
    groups.set(id, group);
    units.set(line.product_id, (units.get(line.product_id) ?? 0) + line.qty);
  }
  const selected = [...groups].filter(([id]) => !excluded.has(id));
  const allAvailable = selected.length > 0 && selected.every(([, group]) => group.items.every((i) => i.available));
  const subtotal = selected.reduce((sum, [, group]) => sum + group.subtotal, 0);

  return (
    <div dir={dir} className="min-h-screen text-text-secondary pb-36 lg:pb-8">
      <div className="sticky top-0 z-30 bg-canvas border-b border-border-subtle">
        <div className="max-w-2xl lg:max-w-6xl mx-auto px-4 sm:px-6 py-2 flex items-center gap-3">
          <IconButton
            variant="secondary"
            onClick={() => navigate(-1)}
            label={loc('رجوع', 'Back', 'گەڕانەوە')}
            icon={<ArrowLeft className={`w-4 h-4 ${dir === 'rtl' ? 'rotate-180' : ''}`} aria-hidden="true" />}
          />
          <h1 className="text-text-primary font-bold text-[18px]">{loc('السلة', 'Cart', 'سەبەتە')}</h1>
        </div>
      </div>
      <div style={{ gridTemplateColumns: 'minmax(0, 1fr) 22rem' }} className="max-w-2xl lg:max-w-6xl mx-auto px-4 sm:px-6 pt-4 lg:pt-6 lg:grid lg:gap-6 lg:items-start">
        <div className="min-w-0">
          {error && (
            <div role="alert" className="lv-alert lv-alert-danger mb-3">
              <p className="text-red-300 text-[12px]">{error}</p>
            </div>
          )}

          {!cart.items.length ? (
            <div className="py-20 text-center">
              <ShoppingCart className="w-10 h-10 text-text-muted mx-auto mb-4" />
              <p className="text-text-muted text-[13px]">{loc('سلتك فارغة', 'Your cart is empty', 'سەبەتەکەت بەتاڵە')}</p>
            </div>
          ) : (
            <>
              {groups.size > 1 && (
                <p className="text-sm mb-4">
                  {loc('اختر المتاجر للدفع معًا. لكل متجر طلبه وأجرة توصيله.',
                    'Choose stores to pay together. Each has its own order and delivery fee.',
                    'فرۆشگاکان بۆ پارەدانی پێکەوە هەڵبژێرە. هەر فرۆشگایەک داواکاری و کرێی گەیاندنی خۆی هەیە.')}
                </p>
              )}
              {[...groups].map(([id, group]) => (
                <section key={id} className="lv-surface px-3 sm:px-5 mb-4" data-cart-store={id}>
                  <label className={`flex items-center gap-2.5 min-h-14 py-2 border-b border-border-subtle ${groups.size > 1 || excluded.has(id) ? 'cursor-pointer' : ''}`}>
                    {(groups.size > 1 || excluded.has(id)) && (
                      <input type="checkbox" checked={!excluded.has(id)} className="size-5 shrink-0 accent-gold"
                        onChange={() => setExcluded((current) => {
                          const next = new Set(current);
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                          return next;
                        })}
                      />
                    )}
                    {groups.size === 1 && <Store className="size-5 text-gold shrink-0" aria-hidden />}
                    <span className="text-text-primary text-base font-bold truncate"><bdi>{group.name}</bdi></span>
                    <span className="ms-auto text-sm text-text-primary font-bold shrink-0 tabular-nums" dir="ltr">{iqd(group.subtotal)}</span>
                  </label>
                  <div className="divide-y divide-border-subtle">
                    {group.items.map((l) => (
                      <MerchantCartItem key={l.cart_item_id} line={l} productUnits={units.get(l.product_id) ?? l.qty}
                        busy={busy} setQty={setQty} remove={remove} />
                    ))}
                  </div>
                </section>
              ))}
            </>
          )}
        </div>

        {cart.items.length > 0 && (
          <div className="fixed bottom-0 inset-x-0 z-40 border-t border-border-subtle bg-surface-raised shadow-dock px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:sticky lg:top-20 lg:bottom-auto lg:z-auto lg:border lg:shadow-none lg:rounded-2xl lg:p-5">
            <div className="max-w-2xl mx-auto flex flex-wrap items-center gap-3 lg:flex-col lg:items-stretch">
              <div className="lg:flex lg:items-center lg:justify-between" aria-live="polite">
                <p className="text-text-secondary text-xs lg:text-sm">{loc('مجموع المنتجات', 'Items subtotal', 'کۆی بەرهەمەکان')}</p>
                <p className="text-text-primary font-bold text-xl tabular-nums" dir="ltr">{iqd(subtotal)}</p>
              </div>
              <p className="hidden lg:block text-xs leading-relaxed">
                {loc('اختر طريقة الدفع وطبّق الكوبون وراجع أجرة التوصيل في الخطوة التالية.',
                  'Choose payment, apply a coupon and review delivery at checkout.',
                  'شێوازی پارەدان، کۆبۆن و گەیاندن لە هەنگاوی داهاتوودا دیاری بکە.')}
              </p>
              <button
                type="button"
                onClick={() => {
                  const query = new URLSearchParams();
                  for (const [id] of selected) if (id) query.append('store', id);
                  navigate(`/store-checkout?${query}`);
                }}
                disabled={!allAvailable || !!busy}
                aria-describedby={allAvailable ? undefined : 'merchant-cart-blocked'}
                // The one sticky purchase CTA: the only pill-shaped button (build plan §5).
                className="lv-button lv-button-primary flex-1 lg:flex-none min-h-12 rounded-full text-[14px]"
              >
                {loc('إتمام الطلب', 'Checkout', 'تەواوکردن')}
              </button>
            </div>
            {!allAvailable && (
              <p id="merchant-cart-blocked" className="max-w-2xl mx-auto text-warning text-xs text-center mt-1.5">
                {/* OWNER: Sorani to be written by hand. */}
                {selected.length === 0 ? loc('حدّد متجرًا لإتمام الطلب', 'Choose a store to continue') : loc('عالج المنتجات المعلَّمة أعلاه لإتمام الطلب', 'Sort out the flagged items above to check out')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
