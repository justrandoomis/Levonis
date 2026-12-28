import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../../LanguageContext';
import { api } from '../../lib/api';
import { hostPath, merchantHref } from '../../lib/merchantRoutes';
import type { Attention } from './shell/attention';

/** Loaded for authenticated visitors only. Never put the owner's links or
 * operational counts in the publicly cached store document. */
export default function StoreOwnerActions({
  id, host, children, share, copied, fallback,
}: {
  id: string;
  host: boolean;
  children: ReactNode;
  share: () => void;
  copied: boolean;
  fallback: ReactNode;
}) {
  const { loc } = useLanguage();
  const [owner, setOwner] = useState<boolean | null>(null);
  const [orders, setOrders] = useState<number | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const opts = { signal: abort.signal, mascot: 'silent' as const };
    async function check() {
      const { owns_store } = await api.get<{ owns_store?: boolean }>(
        '/api/merchant/workspace-status?store_id=' + encodeURIComponent(id), opts,
      );
      if (abort.signal.aborted) return;
      setOwner(owns_store === true);
      if (!owns_store) return;
      const { attention } = await api.get<{ attention: Attention }>('/api/merchant/attention', opts);
      const total = attention.orders?.total;
      if (!abort.signal.aborted && typeof total === 'number') setOrders(total);
    }
    void check().catch(() => {
      if (!abort.signal.aborted) setOwner(known => known ?? false);
    });
    return () => abort.abort();
  }, [id]);
  if (owner === null) return <div aria-busy="true" className="min-h-11" />;
  if (!owner) return children;

  const to = (path: string) => hostPath(path, host);
  const button = 'lv-button gap-1 min-w-0 px-2 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[13px] font-semibold text-center';
  return (
    <div className="grid grid-cols-2 gap-1.5" data-store-owner dir="rtl">
      <Link className="col-span-2 lv-button justify-between py-2.5 px-3.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-sm" to={to(merchantHref.orders())} data-owner-orders>
        <span className="min-w-0">
          <strong className="block">{loc('إدارة الطلبات', 'Manage orders', 'بەڕێوەبردنی داواکارییەکان')}</strong>
          {orders !== null && (
            <span className="block text-xs text-zinc-300">
              {orders === 0 ? loc('لا توجد طلبات بانتظارك', 'All caught up', 'هیچ داواکارییەک چاوەڕێت ناکات')
                : loc(`طلبات تحتاج متابعتك · ${orders.toLocaleString('ar')}`, `Orders needing attention · ${orders}`, `داواکارییەکان بۆ بەدواداچوون · ${orders}`)}
            </span>
          )}
        </span>
        <span aria-hidden="true" className="text-2xl" dir="ltr">‹</span>
      </Link>
      <button type="button" className={button} onClick={share} aria-live="polite">
        {copied ? loc('تم نسخ الرابط', 'Link copied', 'بەستەر کۆپی کرا') : loc('مشاركة المتجر', 'Share profile', 'هاوبەشکردن')}
      </button>
      <Link className={button} to={to(merchantHref.storeSettings())}>{loc('تعديل المتجر', 'Edit store', 'دەستکاری فرۆشگا')}</Link>
      <Link className={button} to={to(merchantHref.newProduct())} data-owner-add>
        <span aria-hidden="true" dir="ltr">＋</span>
        {loc('إضافة منتج', 'Add product', 'زیادکردنی بەرهەم')}
      </Link>
      <Link className={button} to={to(merchantHref.home())}>{loc('لوحة الإدارة', 'Dashboard', 'پانێڵی بەڕێوەبردن')}</Link>
      {fallback && <div className="col-span-2">{fallback}</div>}
    </div>
  );
}
