/**
 * The dashboard, settings and share kit in the storefront's «…» menu are
 * available to the store's owner alone.
 *
 * OWNERSHIP IS THE SERVER'S ANSWER. The row asks `GET /api/merchant/store/share`
 * — which resolves the store from the SESSION (`requireStoreOwner`) — and
 * shows itself only when the store that answers is the store on screen. A
 * signed-out visitor never asks; a signed-in customer, or a merchant looking
 * at someone else's shop, gets a 404 or another store's id and sees nothing.
 * It asks when the menu opens, never on page load: a customer's first view of
 * a storefront pays nothing for it.
 *
 * THE WINDOW OUTLIVES THE ROW. The menu unmounts its rows when it closes, so
 * the row keeps the menu open while the window is up and lets it close (via
 * `onDone`) only after the window's own exit has played. The heavy half —
 * the panel and the QR encoder — is a lazy chunk.
 */
import { Suspense, lazy, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../../AuthContext';
import { useLanguage } from '../../../LanguageContext';
import { useStore } from '../../../StoreContext';
import { hostPath, merchantHref } from '../../../lib/merchantRoutes';
import { useMotion } from '../../../lib/motion';
import { shareStoreApi, type StoreShareKit } from './shareStoreApi';
import { shareStrings } from './strings';

const ShareStoreSheet = lazy(() => import('./ShareStoreSheet'));

/** A response belongs to the account that opened the menu and to the
 * displayed shop. Check synchronously before exposing any owner controls. */
export function ownerDestinations(
  userId: string | undefined,
  storeId: string,
  hostId: string | undefined,
  ownership: { userId: string; kit: Pick<StoreShareKit, 'store_id'> } | null,
) {
  if (!userId || !storeId || ownership?.userId !== userId || ownership.kit.store_id !== storeId) return null;
  if (hostId !== undefined && hostId !== storeId) return null;
  return {
    dashboard: hostPath(merchantHref.home(), !!hostId),
    settings: hostPath(merchantHref.storeSettings(), !!hostId),
  };
}

export default function OwnerShareMenuItem({
  storeId,
  onDone,
  className = '',
}: {
  /** The store on screen. */
  storeId: string;
  /** Close the menu — called once the window has finished leaving. */
  onDone: () => void;
  className?: string;
}) {
  const { user } = useAuth();
  const { loc } = useLanguage();
  const { store: host } = useStore();
  const m = useMotion();
  const [ownership, setOwnership] = useState<{ userId: string; kit: StoreShareKit } | null>(null);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (!user || !storeId) return;
    let alive = true;
    shareStoreApi
      .kit()
      .then((k) => {
        if (alive && k.store_id === storeId) setOwnership({ userId: user.id, kit: k });
      })
      .catch(() => {
        // Not a merchant, not this store's owner, or offline: no row.
      });
    return () => {
      alive = false;
    };
  }, [user, storeId]);

  useEffect(() => {
    if (open || !mounted) return;
    const timer = window.setTimeout(onDone, m.reduced ? 180 : 380);
    return () => window.clearTimeout(timer);
  }, [open, mounted, onDone, m.reduced]);

  const destinations = ownerDestinations(user?.id, storeId, host?.id, ownership);
  if (!destinations || !ownership) return null;
  const { kit } = ownership;
  const linkClass = `flex items-center ${className}`;
  return (
    <>
      <Link data-store-owner="dashboard" to={destinations.dashboard} onClick={onDone} className={linkClass}>
        {loc('لوحة المتجر', 'Store dashboard', 'داشبۆردی فرۆشگا')}
      </Link>
      <Link data-store-owner="settings" to={destinations.settings} onClick={onDone} className={linkClass}>
        {loc('إعدادات المتجر', 'Store settings', 'ڕێکخستنی فرۆشگا')}
      </Link>
      <button
        type="button"
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        className={className}
      >
        {shareStrings(loc).menuItem}
      </button>
      {mounted && (
        <Suspense fallback={null}>
          <ShareStoreSheet open={open} onClose={() => setOpen(false)} kit={kit} />
        </Suspense>
      )}
    </>
  );
}
