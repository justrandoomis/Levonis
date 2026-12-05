/**
 * «مهرجان الشتاء» ON THE STOREFRONT (DECISIONS row 386).
 *
 * The event in force right now, judged from the public settings by the SAME
 * rule the server uses (`activeEventFrom`, packages/pricing/src/winterEvent.ts):
 * the switch is on, the start has come, the end (if any) has not. It is written
 * out here in a few lines instead of importing that module because this hook
 * rides on the product page's opening, whose budget is measured to the hundred
 * bytes (tests/bundleBudget.test.ts); tests/winterEventClientHook.test.ts holds
 * the two to the same answers on every value the Worker can serve. Null with no event, before the settings arrive, or outside a
 * WalletProvider.
 *
 * WHAT IT IS NOT: proof of anything. Every perk is applied by the server; this
 * only decides which notes to show and which to hide.
 */
import { useContext } from 'react';
import type { ActiveWinterEvent, WinterEventConfig, WinterEventPerk } from '../../packages/pricing/src/winterEvent';
import { WalletContext } from '../WalletContext';

/**
 * The client's reading of the stored value. The Worker serves it ALREADY
 * NORMALISED (`getSettings` → `normalizeWinterEvent`: `starts_at` an ISO
 * string, `ends_at` an ISO string or null, every perk a boolean), so this
 * applies only the window; the server's whole rule is `activeEventFrom`.
 */
export function judgeWinterEvent(raw: unknown, now: number): ActiveWinterEvent | null {
  const c = raw as WinterEventConfig | null | undefined;
  if (c?.enabled !== true) return null;
  const end = c.ends_at ? Date.parse(c.ends_at) : null;
  if (!(now >= Date.parse(c.starts_at)) || (end !== null && now >= end)) return null;
  // The free-delivery minimum is the served one (already normalised by the Worker): the hook judges the window only.
  return { id: 'winter', starts_at: c.starts_at, ends_at: c.ends_at, perks: { ...c.perks }, freeDeliveryMinIqd: c.freeDeliveryMinIqd };
}

export function useWinterEvent(): ActiveWinterEvent | null {
  // Judged afresh on every render (a comparison of two dates, no timer): any
  // re-render after 00:00 Baghdad shows the event, and the server applies it
  // from that instant whatever a page that never re-renders still shows.
  return judgeWinterEvent(useContext(WalletContext)?.settings?.winterEvent, Date.now());
}

/** One perk of the event in force (false with no event). */
export function useWinterPerk(perk: WinterEventPerk): boolean {
  return useWinterEvent()?.perks[perk] === true;
}
