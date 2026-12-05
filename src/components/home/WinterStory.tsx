/**
 * «مهرجان الشتاء» — THE HOME PAGE'S WINTER STORY (DECISIONS row 386).
 *
 * A PLACEHOLDER FOR THE ART. The scroll animation is being drawn by another
 * agent (the owner's rule: site art is built in code, never generated); it
 * replaces the body of this component and nothing around it. What is fixed
 * here is the contract the art plugs into:
 *
 *   - it is its own lazy chunk, imported by src/pages/Home.tsx ONLY while the
 *     event is in force (`useWinterEvent`) and only once its slot comes near
 *     the viewport — so it adds nothing to the storefront's first load
 *     (tests/bundleBudget.test.ts) and nothing at all outside the event;
 *   - it sits right after the services section, the last section of the page;
 *   - it says what the event gives in the three languages, so the slot is
 *     useful before the art exists and readable without it (reduced motion,
 *     screen readers).
 */
import { WINTER_EVENT_TEXT } from '../../../packages/pricing/src/winterEventText';
import { useLanguage } from '../../LanguageContext';

export default function WinterStory() {
  const { loc } = useLanguage();
  const t = (x: { ar: string; en: string; ckb: string }) => loc(x.ar, x.en, x.ckb);
  return (
    <section data-winter-story aria-labelledby="winter-story-title" className="lv-surface rounded-2xl p-5 sm:p-8">
      <h2 id="winter-story-title" className="text-text-primary text-xl font-bold sm:text-2xl">
        {t(WINTER_EVENT_TEXT.name)}
      </h2>
      <ul className="mt-3 space-y-1.5 text-sm text-text-secondary sm:text-base">
        <li>{t(WINTER_EVENT_TEXT.freeDelivery)}</li>
        <li>{t(WINTER_EVENT_TEXT.noCourierTax)}</li>
        <li>{t(WINTER_EVENT_TEXT.membershipFree)}</li>
      </ul>
      {/* THE ART SLOT: the scroll animation mounts here (a later change). */}
      <div data-winter-art-slot aria-hidden="true" />
    </section>
  );
}
