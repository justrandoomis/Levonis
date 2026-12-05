/**
 * «مهرجان الشتاء» — THE WINTER STRIKE (owner, 2026-12-05; DECISIONS row 386).
 *
 * Wherever the event waives a fee (home delivery, the courier tax, the 50,000 printer deposit) the NORMAL
 * amount is shown struck with an icy-blue line carrying a little snow, then «مجاني» / "Free" / «بێبەرامبەر».
 * While the event runs, the sale old price wears the same strike.
 *
 * Inline SVG and inline style ONLY: the site CSS is measured to the byte (tests/claySystem.test.ts), so no
 * new class is introduced here — every className below already exists in the built CSS.
 */
import type { CSSProperties, ReactNode } from 'react';

/** The icy blue of the strike and of the free label. */
export const WINTER_ICE = '#7dd3fc';

const WRAP: CSSProperties = { position: 'relative', display: 'inline-block', whiteSpace: 'nowrap' };
const LINE: CSSProperties = {
  position: 'absolute',
  insetInline: '-2px',
  top: '50%',
  width: 'calc(100% + 4px)',
  height: '10px',
  transform: 'translateY(-50%)',
  overflow: 'visible',
  pointerEvents: 'none',
};

/** The struck amount on its own (the sale old price, or the first half of a waived fee). */
export function WinterStrike({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <span style={{ ...WRAP, ...style }} data-winter-strike>
      <span style={{ opacity: 0.75 }}>{children}</span>
      <svg aria-hidden="true" viewBox="0 0 100 10" preserveAspectRatio="none" style={LINE}>
        <path d="M1 6.2 L99 3.8" stroke={WINTER_ICE} strokeWidth="1.8" strokeLinecap="round" vectorEffect="non-scaling-stroke" fill="none" />
        <circle cx="22" cy="3.6" r="1.1" fill="#fff" />
        <circle cx="47" cy="3" r="0.9" fill="#e0f2fe" />
        <circle cx="71" cy="2.4" r="1.2" fill="#fff" />
        <circle cx="88" cy="1.9" r="0.8" fill="#e0f2fe" />
      </svg>
    </span>
  );
}

/** A waived fee: the normal amount struck, then the free word in the icy blue. */
export function WinterWaived({ amount, free }: { amount: ReactNode; free: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: '6px' }} data-winter-waived>
      <WinterStrike>{amount}</WinterStrike>
      <span style={{ color: WINTER_ICE, fontWeight: 600 }}>{free}</span>
    </span>
  );
}

/** A small snowflake drawn in SVG (no emoji in the text). */
export function Snowflake({ size = 14, color = WINTER_ICE }: { size?: number; color?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" style={{ flexShrink: 0 }}>
      <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5M4 10.3l3.4.9-.9 3.4M20 13.7l-3.4-.9.9-3.4M4 13.7l3.4-.9-.9-3.4M20 10.3l-3.4.9.9 3.4" />
    </svg>
  );
}

/** The three words for «free» the strike is followed by. */
export const WINTER_FREE = { ar: 'مجاني', en: 'Free', ckb: 'بێبەرامبەر' } as const;

/**
 * THE CART'S PROGRESS BAR toward the event's free-delivery minimum (cart and checkout), hidden once reached. `basis` is the items subtotal the server
 * judges (after sale prices and discounts, before delivery, VIP and courier tax); `min` is the served minimum.
 */
export function WinterFreeDeliveryBar({
  basis,
  min,
  lang,
  money,
}: {
  basis: number;
  min: number;
  lang: 'ar' | 'en' | 'ckb';
  money: (iqd: number) => string;
}) {
  // Hidden once the minimum is reached (owner, 2026-12-05): the delivery row then reads «مجاني» itself.
  if (basis >= min) return null;
  const pct = min <= 0 ? 100 : Math.max(4, Math.min(100, Math.round((basis / min) * 100)));
  const short = money(Math.max(0, min - basis));
  const text = { ar: `أضف ${short} لتحصل على توصيل مجاني`, en: `Add ${short} to get free delivery`, ckb: `${short} زیاد بکە بۆ ئەوەی گەیاندنی بێبەرامبەر وەربگریت` }[lang];
  return (
    <div
      data-cart-winter-bar="short"
      style={{
        borderRadius: '12px',
        padding: '10px 12px',
        background: 'linear-gradient(135deg, rgba(125,211,252,0.14), rgba(224,242,254,0.06))',
        border: '1px solid rgba(125,211,252,0.35)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', lineHeight: 1.5, color: 'inherit' }}>
        <Snowflake />
        <span>{text}</span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={min}
        aria-valuenow={Math.min(basis, min)}
        aria-label={text}
        style={{ marginTop: '8px', height: '6px', borderRadius: '999px', background: 'rgba(125,211,252,0.18)', overflow: 'hidden' }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            borderRadius: '999px',
            background: `linear-gradient(90deg, #bae6fd, ${WINTER_ICE})`,
            transition: 'width 300ms ease',
          }}
        />
      </div>
    </div>
  );
}
