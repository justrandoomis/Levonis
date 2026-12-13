import React from 'react';
import { useLanguage } from '../../LanguageContext';
import { shownSavingPercent, splitMoney, useMoney } from '../../CurrencyContext';

/**
 * THE ONE SALE / SAVING BADGE (docs/BUNDLES_MYSTERY.md §13.2).
 *
 * It was the SALE pill inside `src/components/home/ProductCard.tsx`, with a
 * second, differently styled copy in `src/pages/Products.tsx`. Promoted here so
 * a product card, a bundle card and a bundle page all wear the same badge —
 * two styles for one meaning is how a storefront starts looking assembled from
 * parts.
 *
 * ONE REAL CHANGE ON THE WAY UP: `tracking-wide` is now CONDITIONAL ON LATIN
 * CONTENT. Letter-spacing is harmless on "SALE" and wrong the moment the same
 * badge reads «وفّر ٢٤٪» — Arabic letters join, and spacing them apart breaks
 * the joins and renders the word as disconnected glyphs. §13.3 states the rule
 * ("no letter-spacing on Arabic text"); this is where the badge obeys it,
 * rather than every call site remembering to.
 *
 * CLAY (docs/DECISIONS.md row 209): information is flat. SALE is one solid
 * fill on the photograph; the inline saving and member pills are the opaque
 * `.lv-chip` tone mix (AA on any ground, both themes) instead of a
 * translucent tint plus a border — one cue, not two, and no glow.
 */

const LATIN_ONLY = /^[\x20-\x7E]*$/;

export default function OfferBadge({
  children,
  tone = 'sale',
  className = '',
}: {
  children: React.ReactNode;
  /** `sale` is the rose pill on a card image; `saving` is the quieter inline
   *  pill that sits beside a struck-through total. */
  tone?: 'sale' | 'saving' | 'member';
  className?: string;
}) {
  const text = typeof children === 'string' ? children : '';
  const latin = LATIN_ONLY.test(text);

  const tones: Record<string, string> = {
    // Pure white, not snow (#f2f3f5): on the dark theme's rose-600 (#ec003f) the 10 px figure read 4.07:1,
    // under the 4.5:1 small text needs (Lighthouse color-contrast); white (`chalk`, src/index.css) reads 4.5:1 — the same look.
    sale: 'bg-rose-600 text-chalk',
    saving: 'lv-chip [--chip:var(--color-success)]',
    member: 'lv-chip [--chip:var(--color-gold)]',
  };

  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10px] font-bold ${
        latin ? 'tracking-wide' : ''
      } ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

/**
 * THE STRUCK PRICE OF A LIVE OFFER AND ITS «−N٪» (docs/ux/PRODUCT-DISCOUNT.md §8.3–§8.6, §8.9).
 *
 * It lives beside the badge it wears, so the two travel as one file (tests/motionLazy.test.ts: a
 * module of its own split the badge into a sub-1 KB chunk). One component for the product page, the cart, the checkout and the order: the price the offer
 * replaced, struck, with the server's percent beside it in the saving pill. Both numbers are the
 * server's (`offer_before_iqd`, `offer_saving_percent`) — the browser computes nothing, so a percent
 * here can never round differently from the one on the card.
 *
 * The FIGURE is an LTR island with tabular digits and the unit follows the sentence (`StruckMoney`); a
 * screen reader hears «بدل 900,000» /
 * "instead of 900,000" / «لە جیاتی 900,000» and «تخفيض 17٪» / "17% off" / «17٪ داشکاندن».
 */
export type OfferLang = 'ar' | 'en' | 'ckb';

/** «−17٪» / "−17%" / «−17٪» — the badge text (D9: a whole percent, ≥ 1). */
export function offerPercentText(n: number, lang: OfferLang): string {
  return lang === 'en' ? `−${n}%` : `−${n}٪`;
}

/** The badge's screen-reader sentence. */
export function offerPercentSr(n: number, lang: OfferLang): string {
  return lang === 'en' ? `${n}% off` : lang === 'ckb' ? `${n}٪ داشکاندن` : `تخفيض ${n}٪`;
}

/** «بدل» before a struck amount (sr-only). */
export const INSTEAD_OF = { ar: 'بدل', en: 'instead of', ckb: 'لە جیاتی' } as const;

/** «سعر العرض» — the label of a price a live offer set (§8.3). */
export const SALE_PRICE = { ar: 'سعر العرض', en: 'Sale price', ckb: 'نرخی ئۆفەر' } as const;

/**
 * WHEN A SALE'S OCCASION IS DRAWN (DECISIONS row 294; docs/ux/PRODUCT-DISCOUNT.md §16.4). The server names
 * the occasion («بلاك فرايدي» …, `offer.badge`) only while this viewer's sale is live and lowers a price;
 * each surface then draws it only where that sale lowers what it shows:
 *   - a CARD, its own «from» (`price_source: 'offer'`, the rule of its strike): a sale on a dearer model
 *     alone names nothing there;
 *   - the PRODUCT PAGE, the selection on screen (`offerBefore`, the struck price beside it).
 * Here, beside the badge both surfaces already wear: the rule costs neither of them a chunk, and the tag
 * itself (src/components/ui/OccasionTag.tsx) is downloaded only when one of these says yes.
 */
interface OccasionOffer {
  badge?: string;
  badge_text?: { ar: string; en?: string; ckb?: string };
}

export function occasionOnCard<T extends OccasionOffer & { price_source?: string }>(offer: T | null | undefined): T | null {
  return offer && offer.price_source === 'offer' && offer.badge ? offer : null;
}

export function occasionOnPage<T extends OccasionOffer>(offer: T | null | undefined, offerBefore: number | null): T | null {
  return offer && offerBefore !== null && offer.badge ? offer : null;
}

/**
 * A STRUCK AMOUNT WHOSE FIGURE ALONE IS AN LTR ISLAND (review, bidi): «900,000» isolated, «د.ع» after it in
 * the sentence's own direction — exactly as the main price beside it is drawn. Isolating the whole money
 * string, unit included, put the unit on the opposite side from the main price's whenever the digits are
 * Latin (an English-locale phone reading the Arabic or Sorani site): «−17٪ 900,000 د.ع | د.ع 750,000».
 * A dollar reading («$1,050.00») has no unit and is isolated whole.
 */
export function StruckMoney({ iqd, usdCents, className = '', ice }: { iqd: number; usdCents?: number | null; className?: string; ice?: boolean }) {
  const { money } = useMoney();
  // The shop's dollar price when the caller has one for this figure (DECISIONS row 248).
  const [amount, unit] = splitMoney(money(iqd, usdCents));
  return (
    // «مهرجان الشتاء» (owner, 2026-12-05): `ice` strikes it in the event's icy blue — inline, no new CSS.
    <span className={[className, 'line-through tabular-nums'].filter(Boolean).join(' ')} style={ice ? { textDecorationColor: '#7dd3fc' } : undefined}>
      <bdi dir="ltr">{amount}</bdi>
      {unit ? ` ${unit}` : null}
    </span>
  );
}

export function OfferSaving({
  beforeIqd,
  percent,
  beforeUsdCents,
  percentUsd,
  className = '',
  ice,
}: {
  /** The struck amount (a unit price, or unit × qty on a line total). */
  beforeIqd: number;
  /** The server's percent; null or < 1 shows the strike alone. */
  percent: number | null | undefined;
  /**
   * The struck amount in the shop's dollars (DECISIONS row 248) — passed only when the price beside it
   * is read in dollars too (`pairedUsd`); then the badge is the server's percent of the dollar pair.
   */
  beforeUsdCents?: number | null;
  percentUsd?: number | null;
  className?: string;
  /** «مهرجان الشتاء» is running: the struck price wears the winter strike. */
  ice?: boolean;
}) {
  const { lang } = useLanguage();
  const { converted } = useMoney();
  const l: OfferLang = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  if (!(beforeIqd > 0)) return null;
  const dollarPair = typeof beforeUsdCents === 'number';
  const shown = dollarPair ? shownSavingPercent(converted, percent, percentUsd) : percent;
  const n = typeof shown === 'number' && shown >= 1 ? Math.round(shown) : null;
  return (
    <span data-offer-saving className={`inline-flex min-w-0 items-center gap-1.5 ${className}`}>
      <span className="sr-only">{INSTEAD_OF[l]} </span>
      <StruckMoney iqd={beforeIqd} usdCents={dollarPair ? beforeUsdCents : null} className="truncate text-[11px] text-text-muted" ice={ice} />
      {n !== null ? (
        <OfferBadge tone="saving">
          <bdi dir="ltr" aria-hidden>
            {offerPercentText(n, l)}
          </bdi>
          <span className="sr-only">{offerPercentSr(n, l)}</span>
        </OfferBadge>
      ) : null}
    </span>
  );
}
