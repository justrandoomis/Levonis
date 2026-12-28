import { storeReturnUrl } from '../../components/auth/storeReturn';
import { storeView } from '../../components/storefront/visitor';

/** A community link may resolve by ID or slug. Only the server-resolved
 * shop can receive the selection. Keep in-site URLs and local previews here. */
export function storeTransfer(
  store: { slug: string; url: string } | null | undefined,
  mainSite: string,
  here: Pick<Location, 'origin' | 'search'>,
): string | null {
  if (!store?.url) return null;
  const home = storeReturnUrl(store.slug, mainSite, '/');
  if (!home || home === here.origin + '/' || (store.url !== home && store.url + '/' !== home)) return null;
  const target = new URL(home);
  const { initialTab, section } = storeView(here.search);
  if (initialTab) target.searchParams.set('tab', initialTab);
  if (section) target.searchParams.set('section', section);
  return target.href;
}
