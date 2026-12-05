/**
 * «مهرجان الشتاء» OVER THE MEMBERSHIP PAGE (owner 2026-12-05; DECISIONS row 386).
 *
 * While the event runs no card is sold — the event's own perks (free delivery,
 * unlimited filament) need none — and every running card is frozen (the server refuses every sale: MEMBERSHIPS_PAUSED_WINTER_EVENT).
 * The page underneath stays as it is — the cards, the comparison — but dimmed
 * and inert (`aria-hidden` + `inert` on its wrapper, in Subscription.tsx), and
 * this panel says why, in the reader's language. Its message is the owner's
 * own words, kept in ONE place to tune: `WINTER_EVENT_TEXT.overlayMessage`
 * (packages/pricing/src/winterEventText.ts).
 *
 * THE ANIMATION IS NOT HERE YET. The art comes later from another piece of
 * work; it goes into the element marked `data-winter-art-slot` below, and
 * nothing else on the page needs to change for it. Until then the slot is an
 * empty, decorative box that takes no space on a phone's first screen.
 */
import { Sparkles } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { WINTER_EVENT_TEXT, withFreeDeliveryMin } from '../../../packages/pricing/src/winterEventText';
import { useWinterEvent } from '../../hooks/useWinterEvent';
import { daysKeptLabel } from './tierMeta';
import type { PausedMembership } from './types';

export interface WinterMembershipOverlayProps {
  /** The member's frozen card, when the event froze one — its days are named. */
  paused?: PausedMembership | null;
}

export function WinterMembershipOverlay({ paused = null }: WinterMembershipOverlayProps) {
  const { loc, lang } = useLanguage();
  const say = (t: { ar: string; en: string; ckb: string }) => loc(t.ar, t.en, t.ckb);
  const frozenDays = paused?.reason === 'winter_event' ? paused.remaining_days : null;
  // The free-delivery minimum the message names is the served one (DECISIONS row 386, round 2).
  const minIqd = useWinterEvent()?.freeDeliveryMinIqd;
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-start justify-center px-4 pt-16 sm:pt-32">
      <section
        role="region"
        aria-labelledby="winter-membership-title"
        data-winter-membership-overlay
        className="pointer-events-auto sticky top-20 w-full max-w-lg rounded-3xl border border-border-subtle bg-surface-raised/95 p-6 sm:p-8 text-center shadow-lg"
      >
        {/* The animation's place (art comes later): keep the attribute, replace the contents. */}
        <div data-winter-art-slot aria-hidden="true" className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[var(--clay-well-bg)]">
          <Sparkles className="h-8 w-8 text-text-secondary" aria-hidden />
        </div>
        <p className="text-[12px] font-bold uppercase tracking-wide text-text-muted">{say(WINTER_EVENT_TEXT.name)}</p>
        <h2 id="winter-membership-title" className="mt-2 text-[1.2rem] sm:text-[1.45rem] font-extrabold leading-snug text-text-primary">
          {withFreeDeliveryMin(say(WINTER_EVENT_TEXT.overlayMessage), minIqd)}
        </h2>
        <p className="mt-3 text-[13.5px] leading-relaxed text-text-secondary">{say(WINTER_EVENT_TEXT.membershipsPaused)}</p>
        {frozenDays !== null && (
          <p data-winter-frozen-days className="mt-3 text-[13px] font-semibold tabular-nums text-text-primary">
            {daysKeptLabel(frozenDays, lang)}
          </p>
        )}
      </section>
    </div>
  );
}

export default WinterMembershipOverlay;
