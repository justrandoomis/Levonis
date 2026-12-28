import type { LinkRoute } from '../../../packages/storeLayout/src/refs';
import type { TabKind } from './runtime';

const tabs: readonly TabKind[] = ['products', 'collections', 'deals', 'services', 'showcase', 'about'];

/** Only these two storefront selections travel from the directory to the shop. */
export function storeView(search: string) {
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  const section = params.get('section') ?? '';
  return {
    initialTab: tabs.find((name) => name === (tab === 'reviews' ? 'about' : tab)) ?? null,
    section: /^[A-Za-z0-9_-]{1,64}$/.test(section) ? section : '',
  };
}

/** An empty base means the shop owns the host. Community profiles, even
 * without a shop slug, must keep their merchant address across tabs. */
export function storeRoute(base: string, route: LinkRoute): string {
  if (route === 'home') return base || '/';
  if (route === 'cart') return '/cart';
  if (!base && (route === 'products' || route === 'reviews' || route === 'about')) return '/' + route;
  return (base || '/') + '?tab=' + (route === 'reviews' ? 'about' : route);
}

/** Share the shop's public address, never a visitor's search terms or fragment.
 * The server returns an absolute subdomain or an in-site path. Community-only
 * profiles have neither, so their current profile path is the public link. */
export function storeLink(url: string | null | undefined, here: Pick<Location, 'origin' | 'pathname'>): string {
  if (url && /^https?:\/\//.test(url)) return url;
  return here.origin + (url?.startsWith('/community/store/') ? url : here.pathname);
}

/** A visitor who signs in should land back on the same tab and collection. */
export function storeLogin(here: Pick<Location, 'pathname' | 'search'>): string {
  return '/auth?next=' + encodeURIComponent(here.pathname + here.search);
}

/** A dismissed system share sheet never writes to the clipboard. If the
 * browser forbids either action, return the address for manual copy. The empty
 * string dismisses the menu when the system sheet is finished or cancelled. */
export async function shareStore(
  url: string,
  title: string,
  copy: boolean,
  browser: { share?: Navigator['share']; clipboard?: Pick<Clipboard, 'writeText'> } = navigator,
) {
  try {
    if (!copy && browser.share) {
      await browser.share({ title, url });
      return '';
    }
    if (!browser.clipboard) return url;
    await browser.clipboard.writeText(url);
    return 'copied';
  } catch (e) {
    return !copy && browser.share && (e as Error)?.name === 'AbortError' ? '' : url;
  }
}
