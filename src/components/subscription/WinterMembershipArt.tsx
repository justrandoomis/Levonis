import React, { useEffect, useRef } from 'react';
import {
  BERRY, BERRY_DK, BERRY_LT, CREAM, GREEN, GREEN_DK, MUSTARD, SKY_DK, INK, NAVY_TXT, FELT_BG, FONT, KIT_CSS, SPECK_URI,
  type Lang, type Theme, Stitches, CrossStitches, SnowCap, Snowflake, Snowball, FlakeField, PerkIcon, feltShadow,
} from '../home/winterKnit';
import { WINTER_EVENT_TEXT, withFreeDeliveryMin } from '../../../packages/pricing/src/winterEventText';

/**
 * WINTER MEMBERSHIP OVERLAY — shown over /subscription during the Winter Event.
 * The page stays visible, dimmed, behind; a knitted snowball rolls in and
 * unrolls (like a rug) into a felt banner: during the event delivery is free
 * and filament unlimited for everyone, so no subscription is needed.
 *
 * Pure CSS keyframes, one run on mount (~2.4 s). Reduced motion: the banner is
 * simply there, the ball resting at its end. `onClose` adds the «حسنًا» button
 * (and Escape); without it the art is decoration only and the host decides when
 * to remove it. `position="absolute"` keeps it inside a positioned parent
 * (previews); the default covers the screen.
 */

/* ===================================================================== copy
 * The event's name and its message are the ONE source every surface shares (WINTER_EVENT_TEXT in
 * packages/pricing/src/winterEventText.ts, `overlayMessage` — free delivery from the served minimum and
 * unlimited filament, no subscription needed); only the button's word is the art's own. */
const OK_TEXT = { ar: 'حسنًا', en: 'Got it', ckb: 'باشە' } as const;

export type WinterMembershipArtProps = {
  lang: Lang;
  theme: Theme;
  onClose?: () => void;
  position?: 'fixed' | 'absolute';
  /** The served free-delivery minimum; the message says 100,000 without it. */
  freeDeliveryMinIqd?: number;
};

const CSS =
  KIT_CSS +
  `
.wm-root{animation:wm-fade .35s ease-out both}
.wm-stage{container-type:inline-size}
.wm-ball{position:absolute;left:0;top:50%;z-index:3;transform:translateX(calc(var(--o) + var(--d) * 100cqi)) translate(-50%,-50%) rotate(calc(var(--d) * 540deg)) scale(.4);
 animation:wm-in 1s cubic-bezier(.2,.7,.3,1) .25s both,wm-unroll 1.1s cubic-bezier(.55,0,.35,1) 1.3s forwards}
.wm-ban{animation:wm-rev-l 1.1s cubic-bezier(.55,0,.35,1) 1.3s both}
.wm-rtl .wm-ban{animation-name:wm-rev-r}
.wm-settle{animation:wm-settle .7s cubic-bezier(.3,1.6,.5,1) 2.35s both}
.wm-ok{animation:wm-fade .4s ease-out 2.5s both}
@keyframes wm-fade{from{opacity:0}to{opacity:1}}
@keyframes wm-in{from{transform:translateX(calc(var(--o) - var(--d) * 75cqi)) translate(-50%,-50%) rotate(calc(var(--d) * -720deg)) scale(1)}to{transform:translateX(var(--o)) translate(-50%,-50%) rotate(0deg) scale(1)}}
@keyframes wm-unroll{from{transform:translateX(var(--o)) translate(-50%,-50%) rotate(0deg) scale(1)}to{transform:translateX(calc(var(--o) + var(--d) * 100cqi)) translate(-50%,-50%) rotate(calc(var(--d) * 540deg)) scale(.4)}}
@keyframes wm-rev-l{from{clip-path:inset(-40px 100% -40px -40px)}to{clip-path:inset(-40px -40px -40px -40px)}}
@keyframes wm-rev-r{from{clip-path:inset(-40px -40px -40px 100%)}to{clip-path:inset(-40px -40px -40px -40px)}}
@keyframes wm-settle{0%{transform:scale(1)}40%{transform:scale(1.035) rotate(-.8deg)}100%{transform:scale(1) rotate(-.6deg)}}
.wm-btn{transition:transform .2s}.wm-btn:hover{transform:translateY(-2px)}.wm-btn:focus-visible{outline:3px solid ${MUSTARD};outline-offset:4px}
@media (prefers-reduced-motion:reduce){.wm-root,.wm-ball,.wm-ban,.wm-settle,.wm-ok{animation:none!important}.wm-settle{transform:rotate(-.6deg)}}
`;

export default function WinterMembershipArt({ lang, theme, onClose, position = 'fixed', freeDeliveryMinIqd }: WinterMembershipArtProps) {
  const l = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  const tx = {
    event: WINTER_EVENT_TEXT.name[l],
    message: withFreeDeliveryMin(WINTER_EVENT_TEXT.overlayMessage[l], freeDeliveryMinIqd),
    ok: OK_TEXT[l],
  };
  const rtl = lang !== 'en';
  const dark = theme === 'dark';
  const okRef = useRef<HTMLButtonElement>(null);
  // the message in three lines: lead-in, the gift, the note
  const [lead, rest] = tx.message.split(/:\s*/);
  const [gift, note] = (rest ?? '').split(/\s*—\s*/);

  useEffect(() => {
    if (!onClose) return;
    const t = window.setTimeout(() => okRef.current?.focus({ preventScroll: true }), 2600);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div
      className={`wm-root${rtl ? ' wm-rtl' : ''}`}
      dir={rtl ? 'rtl' : 'ltr'}
      lang={lang}
      role={onClose ? 'dialog' : 'note'}
      aria-modal={onClose ? true : undefined}
      aria-labelledby="wm-title"
      style={{
        position,
        inset: 0,
        zIndex: 70,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 18px',
        // A solid scrim, no backdrop blur (the house rule: clay, not glass — tests/claySystem.test.ts).
        background: dark ? 'rgba(6,4,14,.7)' : 'rgba(40,18,30,.56)',
        fontFamily: FONT,
        overflow: 'hidden',
      }}
    >
      <style>{CSS}</style>
      <div aria-hidden="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', ['--ws-fall' as string]: '105vh' }}>
        <FlakeField n={26} seed={41} />
      </div>
      <div
        className="wm-stage"
        style={{ position: 'relative', width: 'min(100%, 640px)', ['--o' as string]: rtl ? '100cqi' : '0px', ['--d' as string]: rtl ? -1 : 1 } as React.CSSProperties}
      >
        <div className="wm-ban">
          <div
            className="wm-settle"
            style={{
              position: 'relative',
              borderRadius: 28,
              background: FELT_BG,
              boxShadow: feltShadow(dark, 8) + `, 0 0 44px ${dark ? 'rgba(255,214,138,.28)' : 'rgba(247,207,106,.5)'}`,
              padding: 'clamp(30px, 7cqi, 46px) clamp(22px, 6cqi, 48px) clamp(26px, 6cqi, 40px)',
              textAlign: 'center',
            }}
          >
            <Stitches inset={10} sw={4.5} dash="11 8" color={BERRY} rx={28} />
            <Stitches inset={20} sw={2.2} dash="6 6" color={GREEN} rx={28} op={0.85} />
            <CrossStitches color={GREEN_DK} s={7} top={16} side={32} />
            <SnowCap dark={dark} h={15} seed={23} inset={20} />
            {/* the event, embroidered */}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <svg aria-hidden="true" viewBox="-30 -30 60 60" style={{ width: 'clamp(20px, 5cqi, 30px)' }}>
                <Snowflake r={24} col={SKY_DK} w={5} />
              </svg>
              <span
                id="wm-title"
                style={{
                  fontWeight: 900,
                  fontSize: 'clamp(24px, 7cqi, 40px)',
                  lineHeight: 1.3,
                  color: BERRY,
                  background: `repeating-linear-gradient(128deg, ${BERRY} 0 3px, ${BERRY_LT} 3px 5px, ${BERRY} 5px 7px, #A01F36 7px 8px)`,
                  WebkitBackgroundClip: 'text',
                  backgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                  WebkitTextStroke: `.8px ${BERRY_DK}`,
                  filter: `drop-shadow(0 2px 0 ${BERRY_DK})`,
                }}
              >
                {tx.event}
              </span>
              <svg aria-hidden="true" viewBox="-30 -30 60 60" style={{ width: 'clamp(20px, 5cqi, 30px)' }}>
                <Snowflake r={24} col={GREEN} w={5} />
              </svg>
            </div>
            <div aria-hidden="true" style={{ display: 'flex', justifyContent: 'center', gap: 14, margin: '14px 0 10px' }}>
              <PerkIcon kind="home" size="clamp(58px, 14cqi, 84px)" />
              <PerkIcon kind="filament" size="clamp(58px, 14cqi, 84px)" />
            </div>
            <p style={{ margin: 0, color: NAVY_TXT, fontWeight: 800, fontSize: 'clamp(16px, 4.2cqi, 22px)', lineHeight: 1.4 }}>
              {lead}:
            </p>
            <p style={{ margin: '2px 0 0', color: GREEN_DK, fontWeight: 900, fontSize: 'clamp(23px, 6.6cqi, 38px)', lineHeight: 1.2, textShadow: '0 2px 0 rgba(255,255,255,.8)', textWrap: 'balance' } as React.CSSProperties}>
              {gift}
            </p>
            {note && (
              <p style={{ margin: '10px auto 0', display: 'inline-block', padding: '4px 16px', borderRadius: 12, background: `${SPECK_URI}, ${MUSTARD}`, color: INK, fontWeight: 900, fontSize: 'clamp(16px, 4.4cqi, 24px)', boxShadow: '0 3px 0 rgba(0,0,0,.18)' }}>
                {note}
              </p>
            )}
            {onClose && (
              <div className="wm-ok" style={{ marginTop: 18 }}>
                <button
                  ref={okRef}
                  type="button"
                  onClick={onClose}
                  className="wm-btn"
                  style={{
                    cursor: 'pointer',
                    border: 0,
                    borderRadius: 999,
                    padding: '10px 34px',
                    background: `${SPECK_URI}, ${BERRY}`,
                    color: CREAM,
                    fontFamily: FONT,
                    fontWeight: 900,
                    fontSize: 18,
                    boxShadow: `0 4px 0 ${BERRY_DK}, 0 8px 16px rgba(0,0,0,.25)`,
                    position: 'relative',
                  }}
                >
                  <span aria-hidden="true" style={{ position: 'absolute', inset: 5, borderRadius: 999, border: `2px dashed ${CREAM}`, opacity: 0.85 }} />
                  {tx.ok}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="wm-ball" style={{ width: 'clamp(92px, 26cqi, 150px)', height: 'clamp(92px, 26cqi, 150px)' }}>
          <Snowball size="100%" id="wm-ball" dark={dark} />
        </div>
      </div>
    </div>
  );
}
