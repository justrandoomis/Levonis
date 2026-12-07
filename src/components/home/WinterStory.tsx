import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BERRY, BERRY_DK, BERRY_LT, CREAM, CREAM_DK, GREEN, GREEN_DK, GREEN_LT, MUSTARD, MUSTARD_DK, MUSTARD_LT,
  SKY, SKY_DK, SKY_LT, INK, WHITE, COCOA, NAVY_TXT, K, FELT_BG, FONT, KIT_CSS, ZIG, SPECK_URI,
  type Lang, type Theme, Stitches, CrossStitches, SnowCap, Snowflake, Snowman, Spool, FlakeField,
  PrinterArt, VanArt, HouseArt, PerkIcon,
  knitURI, colorworkURI, knitTheme, feltShadow, capPath, clamp01, lerp, rnd, f1,
} from './winterKnit';

/**
 * «مهرجان الشتاء» (DECISIONS row 386) — the owner-approved scroll story (prototype D:/lv-tmp/winter/story,
 * 2026-12-05), mounted by ./WinterStorySlot.tsx: its own lazy chunk (this file + ./winterKnit.tsx, its CSS
 * a <style> inside it — nothing in the site stylesheet), fetched only while the event is in force and only
 * once its slot nears the viewport.
 *
 * WINTER STORY — the scroll-driven winter tale at the very end of the home page
 * (under the services grid), in the approved "Cozy Knit" style.
 *
 * The story, top to bottom (owner: «continuous scrolling animation of winter …
 * a snowball that moves on scroll and becomes bigger or hits, a machine that
 * removes snow, snow rain, snowman, snow house … show what we added to this
 * event and below what services we provide, continuing until a button»):
 *   1. snow starts falling; a small ball of real packed snow (owner, 2026-12-07: snow, not
 *      wool) rolls down its own lane beside the cards, always in view, growing all the way;
 *   2. «ما أضفناه في مهرجان الشتاء» — the perks and the Winter Sale are felt
 *      patches buried under snow; the ball rolls into each one and the snow
 *      bursts off in a puff;
 *   3. a knitted snow plough drives across and clears the road;
 *   4. the services, each a small winter scene;
 *   5. the ball comes to rest on a hill above «تسوّق الطابعات».
 *
 * NO SCROLL-JACKING. The page scrolls normally. The ball's height on screen is
 * CSS `position: sticky` (smooth, compositor-driven); one passive scroll
 * listener (attached only while the section is near the screen, by an
 * IntersectionObserver) runs one requestAnimationFrame that writes a few
 * transforms and CSS variables: --i (intro), --b (each patch's burst), --p (the
 * plough), --s (each service scene). Nothing re-renders while scrolling.
 *
 * REDUCED MOTION: every part is drawn in its final state (patches open, road
 * clear, ball at rest by the button), no falling snow, no listeners.
 *
 * DROP-IN: `src/components/home/WinterStory.tsx` + `winterKnit.tsx` beside it.
 * Mount lazily after ServicesGrid:
 *   <WinterStory lang={lang} theme={theme} LinkComponent={RouterLink} />
 * (`LinkComponent` gets `to`; without it plain <a href> is used). Photos are
 * loaded lazily from `photos` (defaults /winter/u1.webp, a1.webp and a1combo.webp).
 * Cairo is the site's font; the section only names it.
 */

/* ===================================================================== copy
 * All text of the section. ar is the source; en is LTR (the layout mirrors);
 * ckb lines marked REVIEW are new Sorani and need a native speaker's check.
 * Service titles are the ServicesGrid / translations.ts wording. */
export const WINTER_STORY_TEXT = {
  ar: {
    event: 'مهرجان الشتاء',
    added: 'ما أضفناه في مهرجان الشتاء',
    delivery: 'توصيل مجاني للبيت',
    deliveryNote: 'للطلبات من 100,000 د.ع فأكثر',
    deposit: 'بدون عربون للطابعة',
    depositWas: '50,000',
    free: 'مجاني',
    filament: 'اطلب فلامنت بلا حدود',
    sale: 'تخفيضات الشتاء',
    cur: 'د.ع',
    filPre: 'فلامنت',
    filPost: 'للبكرة',
    filSub: '1 أو 4 بكرات — اختر لون كل بكرة',
    // The EXTRA on top of the normal delivery fee, never the whole price (owner, 2026-12-07).
    vip: 'توصيل VIP بإضافة 8,000',
    vipSub: 'فوق سعر التوصيل العادي، مع حماية كاملة للطرد',
    services: 'خدماتنا',
    servicesSub: 'معك في الشتاء وفي كل موسم',
    svc: ['الضمان والصيانة', 'Trade-in', 'المقارنة', 'أدوات الطباعة', 'الباقات', 'مستعمل ومجدّد و Open Box', 'النقاط والمكافآت', 'الدعم'],
    ready: 'جاهز للشتاء؟',
    cta: 'تسوّق الطابعات',
  },
  en: {
    event: 'Winter Event',
    added: 'What we added for the Winter Event',
    delivery: 'Free home delivery',
    deliveryNote: 'on orders of 100,000 IQD or more',
    deposit: 'No deposit on printers',
    depositWas: '50,000',
    free: 'Free',
    filament: 'Order unlimited filament',
    sale: 'Winter Sale',
    cur: 'IQD',
    filPre: 'Filament',
    filPost: 'per spool',
    filSub: '1 or 4 spools — pick a colour for each',
    vip: 'VIP delivery: 8,000 extra',
    vipSub: 'On top of normal delivery, with full parcel protection',
    services: 'Our services',
    servicesSub: 'With you this winter and every season',
    svc: ['Warranty & repairs', 'Trade-in', 'Comparison', 'Print tools', 'Bundles', 'Used, refurbished & Open Box', 'Points & rewards', 'Support'],
    ready: 'Ready for winter?',
    cta: 'Shop printers',
  },
  ckb: {
    event: 'فێستیڤاڵی زستان',
    added: 'ئەوەی بۆ فێستیڤاڵی زستان زیادمان کرد', // REVIEW(ckb)
    delivery: 'گەیاندنی بێبەرامبەر بۆ ماڵەوە', // REVIEW(ckb)
    deliveryNote: 'بۆ داواکاریی 100,000 د.ع و زیاتر',
    deposit: 'بێ پێشەکی بۆ پرینتەر', // REVIEW(ckb)
    depositWas: '50,000',
    free: 'بێبەرامبەر', // REVIEW(ckb)
    filament: 'فیلامێنتی بێسنوور داوا بکە', // REVIEW(ckb)
    sale: 'داشکاندنەکانی زستان', // REVIEW(ckb)
    cur: 'د.ع',
    filPre: 'فیلامێنت',
    filPost: 'بۆ هەر ڕۆڵێک', // REVIEW(ckb)
    filSub: '1 یان 4 ڕۆڵ — ڕەنگی هەر ڕۆڵێک هەڵبژێرە', // REVIEW(ckb)
    vip: 'گەیاندنی VIP بە 8,000 زیادە', // REVIEW(ckb)
    vipSub: 'لەسەر نرخی گەیاندنی ئاسایی، لەگەڵ پاراستنی تەواوی پاکێتەکەت', // REVIEW(ckb)
    services: 'خزمەتگوزارییەکانمان', // REVIEW(ckb)
    servicesSub: 'لە زستان و هەموو وەرزێکدا لەگەڵتین', // REVIEW(ckb)
    svc: ['گەرەنتی و چاککردنەوە', 'Trade-in', 'بەراورد', 'ئامرازەکانی چاپ', 'پاکێجەکان', 'بەکارهاتوو، نۆژەنکراوە و Open Box', 'خاڵ و خەڵات', 'پشتگیری'],
    ready: 'ئامادەی زستانیت؟', // REVIEW(ckb)
    cta: 'پرینتەرەکان بکڕە', // REVIEW(ckb)
  },
} as const;

const SVC_ROUTES = ['/warranty', '/trade-in', '/compare', '/tools', '/bundles', '/used-printers', '/rewards', '/support'];
const SHOP_ROUTE = '/categories/printers';

type LinkLike = React.ComponentType<{ to: string; className?: string; style?: React.CSSProperties; children?: React.ReactNode }>;
export type WinterStoryProps = {
  lang: Lang;
  theme: Theme;
  /** react-router's Link (gets `to`); plain <a href> when absent. */
  LinkComponent?: LinkLike;
  photos?: { u1: string; a1: string; combo: string };
  /** product pages of the sale printers (the site's route is /product/:slug; A1 Combo is a model of the A1 page) */
  productLinks?: { u1: string; a1: string; combo: string };
  /** The served free-delivery minimum (the owner edits it on the event card); the copy says 100,000 without it. */
  freeDeliveryMinIqd?: number;
  className?: string;
};

/* ===================================================================== css
 * The only stylesheet: container queries, the falling snow and a few idle
 * loops. Everything else is inline. `ws` is the container name. */
const GROUND_LIGHT = WHITE;
const GROUND_DARK = '#E3EBF7';
const CSS =
  KIT_CSS +
  `
.ws-root{overflow:hidden;overflow:clip;container:ws/inline-size}
.ws-root *{box-sizing:border-box}
/* the snow runs on to the very end of the page: over the sheet's own bottom padding (2rem) and the bar's clearance */
.ws-root{margin-bottom:-2rem}
#main-scroll-container:has(.ws-root)>[data-nav-clearance]{background:${GROUND_LIGHT}}
[data-theme=dark] #main-scroll-container:has(.ws-root)>[data-nav-clearance]{background:${GROUND_DARK}}
[data-nav-scrim]{transition:opacity .25s}
:root:has(.ws-end) [data-nav-scrim]{opacity:0}
.ws-col{position:relative;z-index:2;margin-inline:auto;padding-inline:16px}
.ws-grid{display:grid;grid-template-columns:1fr;gap:76px}
.ws-sgrid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.ws-grid,.ws-sgrid{margin-inline-end:26px}
.ws-wide{grid-column:1/-1}
.ws-snow{position:absolute;inset:0;z-index:5;pointer-events:none}
.ws-snow>div{position:sticky;top:0;height:100vh;overflow:hidden;opacity:var(--i,1)}
.ws-lane{position:absolute;left:0;width:100%;z-index:4;pointer-events:none}
.ws-tile{text-decoration:none;color:inherit;outline:none;display:block;transition:transform .2s}
.ws-tile:hover{transform:translateY(-3px)}
.ws-tile:focus-visible,.ws-cta:focus-visible{outline:3px solid ${MUSTARD};outline-offset:4px}
.ws-cta{transition:transform .2s}
.ws-cta:hover{transform:translateY(-2px) scale(1.02)}
.ws-spin{transform-box:fill-box;transform-origin:center;animation:ws-spin 5s linear infinite}
.ws-flip{transform-box:fill-box;transform-origin:center;animation:ws-flip 2.6s ease-in-out infinite}
.ws-blink{animation:ws-blink .9s steps(2,end) infinite}
.ws-spray{transform-box:fill-box;animation:ws-spray 1.1s ease-out infinite}
@keyframes ws-spin{to{transform:rotate(360deg)}}
@keyframes ws-flip{0%,55%{transform:scaleX(1)}70%{transform:scaleX(.12)}85%,100%{transform:scaleX(1)}}
@keyframes ws-blink{50%{opacity:.25}}
@keyframes ws-spray{from{transform:translate(0,0) scale(1);opacity:1}to{transform:translate(26px,-34px) scale(.4);opacity:0}}
.ws-off .ws-spin,.ws-off .ws-flip,.ws-off .ws-blink,.ws-off .ws-spray{animation-play-state:paused}
@container ws (min-width:768px){
 .ws-col{width:min(1040px,calc(100% - 230px));padding-inline:0}
 .ws-grid,.ws-sgrid{margin-inline-end:0}
 .ws-grid{gap:60px 44px}
 .ws-sgrid{grid-template-columns:repeat(4,1fr);gap:20px}
 .ws-narrow{width:74%;justify-self:center}
}
/* two cards a row only where a price still fits inside its card */
@container ws (min-width:1000px){.ws-grid{grid-template-columns:1fr 1fr}}
@media (prefers-reduced-motion:reduce){.ws-spin,.ws-flip,.ws-blink,.ws-spray{animation:none}.ws-tile,.ws-cta{transition:none}}
`;

/* ================================================================= pieces */
const DASH = { big: '11 8', small: '9 7' };
const MID = { display: 'flex', alignItems: 'center', justifyContent: 'center' } as const;

/** A cream felt patch; `hit` = buried in snow until the ball bursts it. */
function Patch({ accent, big, hit, dark, seed, tilt = 0, className = '', style, children }: { accent: string; big?: boolean; hit?: boolean; dark: boolean; seed: number; tilt?: number; className?: string; style?: React.CSSProperties; children: React.ReactNode }) {
  const rx = big ? 26 : 20;
  const T = big ? 8 : 6;
  const glow = big ? `, 0 0 34px ${dark ? 'rgba(255,214,138,.35)' : 'rgba(247,207,106,.55)'}` : '';
  return (
    <div
      data-ws-hit={hit ? '' : undefined}
      className={className}
      style={{
        position: 'relative',
        borderRadius: rx,
        background: FELT_BG,
        boxShadow: feltShadow(dark, T) + glow,
        transform: hit ? `rotate(calc(${tilt}deg + (var(--b,1) - var(--b,1) * var(--b,1)) * 9deg)) scale(calc(.95 + var(--b,1) * .05))` : `rotate(${tilt}deg)`,
        ...style,
      }}
    >
      <Stitches inset={9} sw={big ? 4.5 : 3} dash={big ? DASH.big : DASH.small} color={accent} rx={rx} />
      {big && <Stitches inset={18} sw={2.2} dash="6 6" color={accent} rx={rx} op={0.85} />}
      <CrossStitches color={GREEN_DK} s={big ? 7 : 5.5} top={big ? 15 : 13} side={big ? 30 : 24} />
      <SnowCap dark={dark} h={big ? 13 : 10} seed={seed} />
      {children}
      {hit && <Cover seed={seed} dark={dark} />}
    </div>
  );
}

/** A lump shape for snow chunks (0..100 box). */
function lump(seed: number): string {
  const n = 8;
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const r = 40 + rnd(seed + i) * 10;
    return [50 + Math.cos(a) * r, 50 + Math.sin(a) * r * 0.8];
  });
  const mid = (i: number) => {
    const p = pts[i % n];
    const q = pts[(i + 1) % n];
    return `${f1((p[0] + q[0]) / 2)} ${f1((p[1] + q[1]) / 2)}`;
  };
  return `M${mid(n - 1)}` + pts.map((p, i) => `Q${f1(p[0])} ${f1(p[1])} ${mid(i)}`).join('') + 'Z';
}
/** The snow drift that buries a patch, and the puff it bursts into (driven by --b). */
function Cover({ seed, dark }: { seed: number; dark: boolean }) {
  const shade = dark ? '#AFC3E6' : '#C9DFF1';
  const gid = `ws-cv${seed}`;
  // lumps: a bumpy ridge along the top, a few rolling down the face
  const spots: [number, number, number][] = [
    [6, -4, 30], [26, -8, 32], [48, -6, 30], [70, -9, 32], [88, -4, 28],
    [16, 34, 26], [58, 30, 28], [36, 62, 24], [80, 58, 24],
  ];
  const chunks = spots.map(([x, y, w], i) => {
    const dx = (x - 50) * (2.2 + rnd(seed + i) * 1.6);
    const dy = -60 - rnd(seed + i * 2) * 90 + y;
    const rot = (rnd(seed + i * 3) - 0.5) * 200;
    return (
      <svg
        key={i}
        viewBox="0 0 100 100"
        style={{
          position: 'absolute',
          left: `${x - w / 2 + 2}%`,
          top: `${y}%`,
          width: `${w}%`,
          aspectRatio: '1.3',
          overflow: 'visible',
          transform: `translate(calc(var(--b,1) * ${f1(dx)}px), calc(var(--b,1) * ${f1(dy)}px + var(--b,1) * var(--b,1) * 170px)) rotate(calc(var(--b,1) * ${f1(rot)}deg)) scale(calc(1 - var(--b,1) * .6))`,
          opacity: 'calc(1.3 - var(--b,1) * 1.5)',
        }}
      >
        <path d={lump(seed + i * 11)} fill={shade} transform="translate(1 6)" />
        <path d={lump(seed + i * 11)} fill={`url(#${gid})`} />
        <ellipse cx={38} cy={34} rx={16} ry={8} fill={WHITE} opacity={0.9} />
      </svg>
    );
  });
  const puffs = Array.from({ length: 9 }, (_, i) => {
    const a = (i / 9) * Math.PI * 2 + rnd(seed + i) * 0.6;
    const d = 60 + rnd(seed + i * 5) * 80;
    const sz = 50 + rnd(seed + i * 7) * 50;
    return (
      <span
        key={i}
        style={{
          position: 'absolute',
          left: '50%',
          top: '40%',
          width: sz,
          height: sz,
          marginLeft: -sz / 2,
          marginTop: -sz / 2,
          borderRadius: '50%',
          background: 'radial-gradient(circle at 40% 35%, #fff 0 42%, rgba(255,255,255,.65) 58%, rgba(255,255,255,0) 71%)',
          transform: `translate(calc(var(--b,1) * ${f1(Math.cos(a) * d)}px), calc(var(--b,1) * ${f1(Math.sin(a) * d * 0.7 - 20)}px)) scale(calc(.3 + var(--b,1) * 1.8))`,
          opacity: 'calc(min(var(--b,1) * 5, 1) * (1 - var(--b,1)) * 1.1)',
        }}
      />
    );
  });
  // the drift: bumpy top, soft blue shadow low down
  const top = capPath(0, 100, 14, 10, seed, 10);
  return (
    <div aria-hidden="true" style={{ position: 'absolute', inset: '-16px 4px 6px', pointerEvents: 'none', zIndex: 3 }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', opacity: 'calc(1 - var(--b,1) * 3)' }}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#FFFFFF" />
            <stop offset=".6" stopColor="#F3F8FD" />
            <stop offset="1" stopColor={dark ? '#C3D3EC' : '#DCEBF7'} />
          </linearGradient>
        </defs>
        <path d={'M0 102 V14 ' + top.slice(top.indexOf('L')) .replace(/ L100 17 Z$/, '') + ' V102Z'} fill={shade} transform="translate(0 3)" />
        <path d={'M0 100 V14 ' + top.slice(top.indexOf('L')).replace(/ L100 17 Z$/, '') + ' V100Z'} fill={`url(#${gid})`} />
        <path d="M8 70 Q30 64 52 70 T94 68" fill="none" stroke={shade} strokeWidth={0.8} vectorEffect="non-scaling-stroke" opacity={0.8} />
      </svg>
      {chunks}
      <svg viewBox="-30 -30 60 60" style={{ position: 'absolute', left: '50%', top: '48%', width: 54, height: 54, margin: '-27px 0 0 -27px', opacity: 'calc(.85 - var(--b,1) * 5)' }}>
        <Snowflake r={24} col={SKY} w={3.4} />
      </svg>
      {puffs}
    </div>
  );
}

/** Text with the banner's white under-shadow (felt embroidery feel). */
const patchText = (color: string, size: string, weight = 900): React.CSSProperties => ({
  color,
  fontSize: size,
  fontWeight: weight,
  lineHeight: 1.15,
  textShadow: '0 2px 0 rgba(255,255,255,.75)',
  margin: 0,
  textWrap: 'balance' as React.CSSProperties['textWrap'],
});

/** Old price, crossed out by a berry thread. */
function OldPrice({ v, size }: { v: string; size: string }) {
  return (
    <del style={{ position: 'relative', display: 'inline-block', textDecoration: 'none', color: '#9A8A7C', fontWeight: 800, fontSize: size, lineHeight: 1.1 }}>
      <bdi dir="ltr">{v}</bdi>
      <svg aria-hidden="true" viewBox="0 0 100 20" preserveAspectRatio="none" style={{ position: 'absolute', left: -4, right: -4, top: '28%', width: 'calc(100% + 8px)', height: '44%', overflow: 'visible' }}>
        <path d="M0 15 Q50 3 100 6" fill="none" stroke={BERRY} strokeWidth={3.2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </del>
  );
}
function OffBadge({ text, col }: { text: string; col: string }) {
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        top: -18,
        insetInlineStart: -12,
        width: 64,
        height: 64,
        borderRadius: '50%',
        background: `${SPECK_URI}, ${col}`,
        boxShadow: '0 4px 0 rgba(0,0,0,.25), 0 8px 14px rgba(0,0,0,.25)',
        transform: 'rotate(-10deg)',
        zIndex: 2,
        ...MID,
      }}
    >
      <span style={{ position: 'absolute', inset: 5, borderRadius: '50%', border: `2px dashed ${CREAM}`, opacity: 0.85 }} />
      <bdi dir="ltr" style={{ color: CREAM, fontWeight: 900, fontSize: 17 }}>
        {text}
      </bdi>
    </div>
  );
}

/** A waived amount: struck through by a bar of ice with icicles and frost. */
function FrostStrike({ children }: { children: React.ReactNode }) {
  return (
    <del style={{ position: 'relative', display: 'inline-block', textDecoration: 'none', color: '#4F7398', fontWeight: 900, fontSize: 'clamp(22px, 5.4cqi, 36px)', lineHeight: 1.15, padding: '0 6px', whiteSpace: 'nowrap' }}>
      {children}
      <svg aria-hidden="true" viewBox="0 0 120 30" preserveAspectRatio="none" style={{ position: 'absolute', left: -6, top: '44%', width: 'calc(100% + 12px)', height: '34%', overflow: 'visible', opacity: 0.92 }}>
        <defs>
          <linearGradient id="ws-ice" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#FFFFFF" />
            <stop offset=".55" stopColor="#D4ECFF" />
            <stop offset="1" stopColor="#86BFE6" />
          </linearGradient>
        </defs>
        <path d="M0 9 Q30 4 60 8 T120 6 L120 15 L112 15 L109 24 L105 15 L86 16 L83 28 L79 16 L58 17 L55 23 L52 17 L30 17 L27 27 L23 17 L8 17 L5 22 L2 16 L0 16Z" fill="url(#ws-ice)" stroke="#6A97C4" strokeWidth={1} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        <path d="M6 9 Q30 6 58 9 T114 8" fill="none" stroke="#FFFFFF" strokeWidth={1.6} strokeLinecap="round" vectorEffect="non-scaling-stroke" opacity={0.9} />
      </svg>
      <svg aria-hidden="true" viewBox="-30 -30 60 60" style={{ position: 'absolute', insetInlineEnd: -12, top: -10, width: 18, height: 18 }}>
        <Snowflake r={24} col="#6A97C4" w={5} />
      </svg>
    </del>
  );
}
/** «مجاني» on a frosty felt tag. */
function FreeTag({ text }: { text: string }) {
  return (
    <span style={{ position: 'relative', display: 'inline-block', padding: '3px 16px 5px', borderRadius: 12, background: `${SPECK_URI}, linear-gradient(180deg, ${GREEN_LT}, ${GREEN})`, color: CREAM, fontWeight: 900, fontSize: 'clamp(20px, 4.8cqi, 32px)', lineHeight: 1.2, boxShadow: `0 4px 0 ${GREEN_DK}, 0 6px 12px rgba(0,0,0,.22)`, transform: 'rotate(-3deg)', textShadow: `0 2px 0 ${GREEN_DK}` }}>
      <span aria-hidden="true" style={{ position: 'absolute', inset: 4, borderRadius: 9, border: `1.8px dashed ${CREAM}`, opacity: 0.8 }} />
      {text}
    </span>
  );
}

/* ---------------------------------------------------------- intro scene */
function IntroScene({ dark, wide }: { dark: boolean; wide: boolean }) {
  const mtn = dark ? '#2B3A6E' : '#B3D6EF';
  const cap = dark ? '#D9E4F5' : '#F7FBFE';
  // phone: the middle 640 units (3.2:1); wide: all 1000 (5:1)
  const vb = wide ? '0 20 1000 200' : '180 20 640 200';
  const peaks: [number, number, number][] = [
    [230, 300, 120],
    [470, 340, 150],
    [760, 320, 128],
  ];
  return (
    <svg aria-hidden="true" viewBox={vb} preserveAspectRatio="xMidYMax meet" style={{ position: 'absolute', left: 0, bottom: 0, width: '100%', height: 'auto' }}>
      {dark && <circle cx={720} cy={70} r={20} fill="#FFF3CF" opacity={0.95} />}
      {dark && <circle cx={729} cy={64} r={18} fill={K.navy.b} />}
      {peaks.map(([cx, w, h], i) => {
        const base = 200;
        const pk = base - h;
        const d = `M${cx - w / 2} ${base} C${f1(cx - w * 0.3)} ${f1(base - h * 0.35)} ${f1(cx - w * 0.12)} ${pk} ${cx} ${pk} C${f1(cx + w * 0.12)} ${pk} ${f1(cx + w * 0.3)} ${f1(base - h * 0.35)} ${cx + w / 2} ${base} Z`;
        const cy = pk + h * 0.3;
        const capD = `M${f1(cx - w * 0.17)} ${f1(cy)} C${f1(cx - w * 0.1)} ${f1(pk + h * 0.04)} ${f1(cx + w * 0.1)} ${f1(pk + h * 0.04)} ${f1(cx + w * 0.17)} ${f1(cy)} Q${f1(cx + w * 0.05)} ${f1(cy - h * 0.08)} ${cx} ${f1(cy + h * 0.02)} Q${f1(cx - w * 0.05)} ${f1(cy - h * 0.08)} ${f1(cx - w * 0.17)} ${f1(cy)} Z`;
        return (
          <g key={i} opacity={0.9}>
            <path d={d} fill={mtn} />
            <path d={capD} fill={cap} />
          </g>
        );
      })}
      {[
        [80, 198, 74],
        [122, 200, 52],
        [610, 198, 70],
        [652, 200, 48],
        [900, 198, 66],
        [940, 200, 46],
      ].map(([x, y, h], i) => (
        <Pine key={i} x={x} y={y} h={h} />
      ))}
      <path d="M0 220 V196 Q120 184 260 194 T560 192 T840 190 T1000 194 V220Z" fill={dark ? '#C9D6EE' : WHITE} />
      <Snowman x={290} y={204} s={0.95} dark={dark} wave />
      <Snowman x={348} y={206} s={0.6} dark={dark} />
    </svg>
  );
}
function Pine({ x, y, h }: { x: number; y: number; h: number }) {
  const w = h * 0.62;
  return (
    <g>
      <rect x={x - h * 0.05} y={y - h * 0.12} width={h * 0.1} height={h * 0.14} fill={COCOA} />
      {[0, 1, 2].map((i) => {
        const top = y - h + i * h * 0.24;
        const bot = top + h * 0.42;
        const hw = w * (0.32 + i * 0.13);
        const m = top + (bot - top) * 0.42;
        return (
          <g key={i}>
            <path d={`M${f1(x)} ${f1(top)} L${f1(x + hw)} ${f1(bot)} L${f1(x - hw)} ${f1(bot)} Z`} fill={i === 1 ? GREEN_LT : GREEN} />
            <path d={`M${f1(x)} ${f1(top)} L${f1(x + hw * 0.42)} ${f1(m)} Q${f1(x)} ${f1(m + 3)} ${f1(x - hw * 0.42)} ${f1(m)} Z`} fill={WHITE} />
          </g>
        );
      })}
    </g>
  );
}

/* --------------------------------------------------------- snow village */
function Village({ dark, wide }: { dark: boolean; wide: boolean }) {
  return (
    <svg aria-hidden="true" viewBox={wide ? '0 0 1000 180' : '250 0 500 180'} preserveAspectRatio="xMidYMax meet" style={{ position: 'absolute', left: 0, bottom: 0, width: '100%', height: '100%' }}>
      {[
        [90, 170, 90],
        [140, 172, 62],
        [330, 168, 70],
        [700, 170, 82],
        [742, 172, 56],
        [880, 170, 92],
        [930, 172, 60],
      ].map(([x, y, h], i) => (
        <Pine key={i} x={x} y={y} h={h} />
      ))}
      <g transform="translate(445 170) scale(2.6)">
        <HouseArt glow={0.6} />
      </g>
      <path d="M380 172 Q500 160 640 172" fill="none" stroke={dark ? '#AFC3E6' : '#C9DFF1'} strokeWidth={4} strokeLinecap="round" />
      <Snowman x={560} y={172} s={1.05} dark={dark} wave />
      <Snowman x={612} y={174} s={0.7} dark={dark} />
      <g transform="translate(655 160)">
        <path d="M-26 12 H22 Q30 12 30 4" fill="none" stroke={MUSTARD_DK} strokeWidth={3} strokeLinecap="round" />
        <rect x={-24} y={2} width={46} height={6} rx={3} fill={BERRY} />
        <g transform="translate(-10 -8)"><Spool r={10} /></g>
        <g transform="translate(10 -8)"><Spool r={10} col={BERRY} dk={BERRY_DK} lt={BERRY_LT} /></g>
      </g>
    </svg>
  );
}

/* --------------------------------------------------------- snow plough */
/** Knitted snow plough, facing +x. Wheels turn with --p. */
function Plough() {
  const pb = knitURI(K.berry, 9, 7).slice(5, -2);
  const pg = knitURI(K.green, 9, 7).slice(5, -2);
  const wheel = (cx: number) => (
    <g transform={`translate(${cx} 96)`}>
      <circle r={19} fill={INK} />
      <g style={{ transform: 'rotate(calc(var(--p,1) * 2200deg))' }}>
        <circle r={8} fill={CREAM} />
        {[0, 60, 120].map((a) => (
          <rect key={a} x={-1.6} y={-12} width={3.2} height={24} rx={1.6} fill={CREAM_DK} transform={`rotate(${a})`} />
        ))}
        <circle r={3} fill={INK} />
      </g>
      <circle r={15.5} fill="none" stroke={CREAM} strokeWidth={1.6} strokeDasharray="4 3" opacity={0.6} />
    </g>
  );
  return (
    <svg aria-hidden="true" viewBox="0 -14 250 140" style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}>
      <defs>
        <pattern id="ws-pk-b" width="9" height="7" patternUnits="userSpaceOnUse">
          <image href={pb} width="9" height="7" />
        </pattern>
        <pattern id="ws-pk-g" width="9" height="7" patternUnits="userSpaceOnUse">
          <image href={pg} width="9" height="7" />
        </pattern>
      </defs>
      <ellipse cx={128} cy={116} rx={118} ry={7} fill="#000" opacity={0.2} />
      {/* the bed, full of snow */}
      <path d="M14 50 Q40 26 66 40 Q90 22 116 46 L116 52 L14 52Z" fill={WHITE} />
      <rect x={12} y={48} width={106} height={46} rx={7} fill="url(#ws-pk-b)" stroke={BERRY_DK} strokeWidth={2} />
      <rect x={12} y={48} width={106} height={8} rx={4} fill={MUSTARD} />
      <rect x={19} y={61} width={92} height={27} rx={5} fill="none" stroke={CREAM} strokeWidth={1.8} strokeDasharray="5 4" opacity={0.8} />
      {/* cab */}
      <path d="M118 94 V30 Q118 20 128 20 H160 Q170 20 172 30 L176 56 H200 Q206 56 206 62 V94Z" fill="url(#ws-pk-g)" stroke={GREEN_DK} strokeWidth={2} />
      <path d="M118 30 Q118 20 128 20 H160 Q170 20 172 30 L173 34 H118Z" fill={WHITE} opacity={0.9} />
      <rect x={127} y={34} width={38} height={26} rx={5} fill={SKY_LT} stroke={GREEN_DK} strokeWidth={1.5} />
      {/* a snowman drives */}
      <circle cx={146} cy={53} r={9} fill={WHITE} />
      <path d="M137 47 Q146 33 155 47Z" fill={BERRY} />
      <circle cx={146} cy={34.5} r={2.6} fill={CREAM} />
      <circle cx={149} cy={51} r={1.2} fill={INK} />
      <path d="M152 53 L158 54 L152 55Z" fill="#F08A3C" />
      <rect x={124} y={70} width={44} height={4} rx={2} fill={CREAM} opacity={0.75} />
      {/* beacon */}
      <rect x={138} y={11} width={16} height={10} rx={5} fill={MUSTARD} stroke={MUSTARD_DK} strokeWidth={1.2} />
      <circle className="ws-blink" cx={146} cy={13} r={11} fill={MUSTARD_LT} opacity={0.6} />
      {/* blade arm + blade with hazard stripes */}
      <rect x={204} y={74} width={16} height={9} rx={2} fill="#7C8B99" />
      <path d="M216 44 Q248 70 230 114 L214 114 Q230 72 204 50Z" fill={MUSTARD} stroke={MUSTARD_DK} strokeWidth={2} strokeLinejoin="round" />
      <path d="M212 56 L224 50 M218 72 L232 64 M220 88 L234 82 M218 104 L232 98" stroke={BERRY} strokeWidth={5} strokeLinecap="round" />
      {/* snow pushed by the blade + spray */}
      <path d="M232 114 Q238 84 250 92 Q262 96 258 114Z" fill={WHITE} />
      {[0, 1, 2, 3, 4].map((i) => (
        <circle key={i} className="ws-spray" cx={236 + (i % 3) * 5} cy={84 - (i % 2) * 8} r={3 + (i % 3)} fill={WHITE} style={{ animationDelay: `${-i * 0.22}s` }} />
      ))}
      {wheel(48)}
      {wheel(170)}
    </svg>
  );
}

/* --------------------------------------------------------- service scenes
 * Each scene is 160×104 with snowy ground; --s (0..1) is how far the tile has
 * come into view. */
function sceneMotion(t: string): React.CSSProperties {
  return { transform: t, transformBox: 'fill-box', transformOrigin: 'center' } as React.CSSProperties;
}
function Scene({ i, dark }: { i: number; dark: boolean }) {
  const gid = `ws-sc${i}`;
  let art: React.ReactNode = null;
  if (i === 0) {
    // warranty: a snow house keeps the printer safe, a shield settles on it
    art = (
      <g>
        <g transform="translate(78 92) scale(1.55)">
          <HouseArt glow="calc(var(--s,1) * .6)" />
        </g>
        <g transform="translate(70 70) scale(.36)">
          <PrinterArt />
        </g>
        <g style={sceneMotion('translateY(calc((1 - var(--s,1)) * -40px))')}>
          <g transform="translate(124 34)">
            <path d="M0 -16 L14 -11 V0 Q14 12 0 18 Q-14 12 -14 0 V-11Z" fill={SKY_DK} stroke={NAVY_TXT} strokeWidth={1.5} />
            <path d="M-6 0 L-1 5 L7 -5" fill="none" stroke={WHITE} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </g>
      </g>
    );
  } else if (i === 1) {
    // trade-in: old printer out, new printer in, arrows turning
    art = (
      <g>
        <g transform="translate(44 72) scale(.82)">
          <PrinterArt old />
        </g>
        <g transform="translate(120 72) scale(.82)">
          <PrinterArt />
        </g>
        <g transform="translate(80 44)">
          <g style={sceneMotion('rotate(calc(var(--s,1) * 360deg))')}>
            <path d="M-16 -4 A16 16 0 0 1 14 -8" fill="none" stroke={BERRY} strokeWidth={4} strokeLinecap="round" />
            <path d="M14 -8 L16 -17 M14 -8 L5 -9" stroke={BERRY} strokeWidth={4} strokeLinecap="round" />
            <path d="M16 4 A16 16 0 0 1 -14 8" fill="none" stroke={GREEN} strokeWidth={4} strokeLinecap="round" />
            <path d="M-14 8 L-16 17 M-14 8 L-5 9" stroke={GREEN} strokeWidth={4} strokeLinecap="round" />
          </g>
        </g>
      </g>
    );
  } else if (i === 2) {
    // comparison: a snowman inspects two printers with a magnifier
    art = (
      <g>
        <g transform="translate(86 74) scale(.78)">
          <PrinterArt old />
        </g>
        <g transform="translate(130 74) scale(.78)">
          <PrinterArt />
        </g>
        <Snowman x={34} y={92} s={0.78} dark={dark} />
        <g style={sceneMotion('translateX(calc(var(--s,1) * 50px - 6px))')}>
          <g transform="translate(70 50)">
            <line x1={8} y1={8} x2={18} y2={18} stroke={COCOA} strokeWidth={5} strokeLinecap="round" />
            <circle r={11} fill={SKY_LT} fillOpacity={0.45} stroke={MUSTARD_DK} strokeWidth={3.5} />
            <path d="M-6 -4 A7 7 0 0 1 0 -8" stroke={WHITE} strokeWidth={2} fill="none" strokeLinecap="round" />
          </g>
        </g>
      </g>
    );
  } else if (i === 3) {
    // print tools: a snowman teaching at a little board
    art = (
      <g>
        <path d="M66 94 L74 74 M122 94 L114 74" stroke={COCOA} strokeWidth={3} />
        <rect x={60} y={22} width={68} height={52} rx={4} fill={COCOA} />
        <rect x={65} y={27} width={58} height={42} rx={2} fill={GREEN_DK} />
        <g fill="none" stroke={CREAM} strokeWidth={2} strokeLinecap="round" pathLength={100} strokeDasharray="100" style={{ strokeDashoffset: 'calc((1 - var(--s,1)) * 100)' } as React.CSSProperties}>
          <circle cx={82} cy={44} r={9} pathLength={100} />
          <path d="M82 35 V53 M73 44 H91" pathLength={100} />
          <path d="M97 38 H116 M97 46 H112 M97 54 H116" pathLength={100} />
          <path d="M72 62 H116" pathLength={100} />
        </g>
        <Snowman x={34} y={94} s={0.8} dark={dark} wave />
      </g>
    );
  } else if (i === 4) {
    // bundles: a printer box and spools ride in on a sled
    art = (
      <g style={sceneMotion('translateX(calc((1 - var(--s,1)) * -60px))')}>
        <path d="M30 92 H120 Q134 92 134 80" fill="none" stroke={MUSTARD_DK} strokeWidth={4} strokeLinecap="round" />
        <path d="M44 86 V92 M110 86 V92" stroke={MUSTARD_DK} strokeWidth={3} />
        <rect x={36} y={80} width={86} height={7} rx={3} fill={BERRY} />
        <rect x={42} y={44} width={40} height={36} rx={3} fill={CREAM} stroke={CREAM_DK} strokeWidth={1.5} />
        <rect x={59} y={44} width={6} height={36} fill={BERRY} />
        <path d="M62 44 Q52 34 56 30 Q62 30 62 44 Q62 30 68 30 Q72 34 62 44Z" fill={BERRY} stroke={BERRY_DK} strokeWidth={1} />
        <g transform="translate(98 66)">
          <Spool r={13} />
        </g>
        <g transform="translate(110 54) scale(.95)">
          <Spool r={12} col={BERRY} dk={BERRY_DK} lt={BERRY_LT} />
        </g>
        <g transform="translate(96 42) scale(.9)">
          <Spool r={12} col={SKY_DK} dk={NAVY_TXT} lt={SKY_LT} />
        </g>
      </g>
    );
  } else if (i === 5) {
    // used & Open Box: a printer climbs out of its open box
    art = (
      <g>
        <g style={sceneMotion('translateY(calc((1 - var(--s,1)) * 30px))')}>
          <g transform="translate(83 52) scale(.9)">
            <PrinterArt />
          </g>
        </g>
        <path d="M48 62 L40 48 L76 54 Z" fill="#C79A5B" stroke="#8E6A38" strokeWidth={1.5} />
        <path d="M118 62 L128 48 L92 54 Z" fill="#C79A5B" stroke="#8E6A38" strokeWidth={1.5} />
        <rect x={48} y={60} width={70} height={34} rx={3} fill="#D7AE6E" stroke="#8E6A38" strokeWidth={1.5} />
        <path d="M48 62 Q83 56 118 62" fill="none" stroke={WHITE} strokeWidth={4} strokeLinecap="round" />
        <rect x={74} y={70} width={18} height={9} rx={2} fill={CREAM} />
        {[
          [36, 34],
          [130, 30],
          [118, 18],
        ].map(([x, y], k) => (
          <path key={k} d={`M${x} ${y - 6} L${x + 1.5} ${y} L${x} ${y + 6} L${x - 1.5} ${y}Z M${x - 6} ${y} L${x} ${y + 1.5} L${x + 6} ${y} L${x} ${y - 1.5}Z`} fill={MUSTARD_LT} style={{ opacity: 'var(--s,1)' } as React.CSSProperties} />
        ))}
      </g>
    );
  } else if (i === 6) {
    // points & rewards: the gift's lid pops and coins fly out
    art = (
      <g>
        {[
          [64, 30, -30],
          [96, 24, 30],
          [80, 16, 0],
        ].map(([x, y, dx], k) => (
          <g key={k} style={sceneMotion(`translate(calc((1 - var(--s,1)) * ${-dx * 0.4}px), calc((1 - var(--s,1)) * 40px)) scale(var(--s,1))`)}>
            <circle cx={x} cy={y} r={7.5} fill={MUSTARD} stroke={MUSTARD_DK} strokeWidth={1.5} />
            <circle cx={x} cy={y} r={3} fill={MUSTARD_LT} />
          </g>
        ))}
        <rect x={56} y={58} width={48} height={36} rx={3} fill={BERRY} stroke={BERRY_DK} strokeWidth={1.5} />
        <rect x={76} y={58} width={8} height={36} fill={GREEN} />
        <g style={sceneMotion('translateY(calc(var(--s,1) * -12px)) rotate(calc(var(--s,1) * -14deg))')}>
          <rect x={52} y={48} width={56} height={12} rx={3} fill={BERRY_LT} stroke={BERRY_DK} strokeWidth={1.5} />
          <rect x={76} y={48} width={8} height={12} fill={GREEN_LT} />
          <path d="M52 50 Q80 42 108 50" fill="none" stroke={WHITE} strokeWidth={4} strokeLinecap="round" />
        </g>
      </g>
    );
  } else {
    // support: a snowman with a headset answers, a mug steams
    art = (
      <g>
        <Snowman x={62} y={92} s={0.86} dark={dark} />
        <path d="M51 38 A11 11 0 0 1 73 38" fill="none" stroke={INK} strokeWidth={3} />
        <rect x={48} y={36} width={6} height={9} rx={2} fill={BERRY} />
        <path d="M54 44 Q58 52 64 50" fill="none" stroke={INK} strokeWidth={2} />
        <g style={sceneMotion('scale(var(--s,1))')}>
          <path d="M84 18 H132 Q138 18 138 24 V44 Q138 50 132 50 H100 L90 58 L92 50 H84 Q78 50 78 44 V24 Q78 18 84 18Z" fill={CREAM} stroke={CREAM_DK} strokeWidth={1.5} />
          <path d="M108 42 C96 33 99 26 104 26 C107 26 108 29 108 30 C108 29 109 26 112 26 C117 26 120 33 108 42Z" fill={BERRY} />
        </g>
        <g transform="translate(128 90)">
          <rect x={-9} y={-18} width={18} height={18} rx={3} fill={CREAM} stroke={CREAM_DK} strokeWidth={1.2} />
          <rect x={-9} y={-13} width={18} height={6} fill={GREEN} />
          <path d="M9 -14 Q16 -10 9 -5" fill="none" stroke={CREAM_DK} strokeWidth={2.5} />
          <path className="ws-bob" d="M-3 -22 Q-6 -27 -2 -31 M3 -22 Q0 -27 4 -31" fill="none" stroke={WHITE} strokeWidth={2} strokeLinecap="round" />
        </g>
      </g>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 160 104" style={{ display: 'block', width: '100%', height: 'auto', borderRadius: 12 }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={dark ? '#1C2752' : SKY_LT} />
          <stop offset="1" stopColor={dark ? '#2F3D74' : '#EEF7FD'} />
        </linearGradient>
      </defs>
      <rect width={160} height={104} fill={`url(#${gid})`} />
      {[12, 40, 70, 104, 140].map((x, k) => (
        <circle key={k} cx={x} cy={10 + (k % 3) * 9} r={1.6} fill={WHITE} opacity={0.9} />
      ))}
      <path d="M0 86 Q40 78 80 84 T160 82 V104 H0Z" fill={dark ? '#C9D6EE' : WHITE} />
      <path d="M0 88 Q40 80 80 86 T160 84" fill="none" stroke={dark ? '#AFC3E6' : '#C9DFF1'} strokeWidth={2} />
      {art}
    </svg>
  );
}

/** A route link: the host's router Link when given, else a plain anchor. */
function Lk({ L, to, children, ...rest }: { L?: LinkLike; to: string; className?: string; style?: React.CSSProperties; children?: React.ReactNode }) {
  return L ? (
    <L to={to} {...rest}>
      {children}
    </L>
  ) : (
    <a href={to} {...rest}>
      {children}
    </a>
  );
}

/* ========================================================== the component */
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

type Hit = { el: HTMLElement; top: number; delay: number; b: number };
type Tile = { el: HTMLElement; top: number; s: number };

/** The lumpy outline of packed snow, drawn once: a closed curve whose radius wanders between 46 and 51. */
const SNOW_EDGE = (() => {
  const n = 22;
  const pt = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const r = 48.5 + 1.5 * Math.sin(i * 2.4) + Math.sin(i * 5.1 + 1);
    return [Math.cos(a) * r, Math.sin(a) * r] as const;
  });
  const mid = (i: number) => `${f1((pt[i % n][0] + pt[(i + 1) % n][0]) / 2)} ${f1((pt[i % n][1] + pt[(i + 1) % n][1]) / 2)}`;
  return `M${mid(n - 1)}` + pt.map((p, i) => `Q${f1(p[0])} ${f1(p[1])} ${mid(i)}`).join('') + 'Z';
})();
/** Dents and stuck-on clumps: x, y, width, height, turn. */
const DENTS = [[-20, -24, 11, 6, -35], [16, -31, 8, 4, 20], [29, -4, 8, 5, 70], [4, 2, 12, 6, 12], [-31, 8, 8, 5, -70], [-11, 28, 11, 5, 18], [21, 25, 9, 5, -38], [-2, -13, 5, 3, 0], [-16, 9, 5, 3, 30], [37, 14, 4, 3, 60]];

/** Packed snow, not wool. Only the lumps and dents turn; the light stays where the light is. No filters (phones). */
function SnowBall({ size, dark, innerRef }: { size: number; dark: boolean; innerRef: React.Ref<SVGGElement> }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="-52 -52 104 104" style={{ display: 'block', overflow: 'visible' }}>
      <defs>
        <radialGradient id="ws-sb-drop">
          <stop offset="0.72" stopColor="#0B1B38" stopOpacity="0.34" />
          <stop offset="1" stopColor="#0B1B38" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="ws-sb-light" cx="0.36" cy="0.28" r="0.78">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.75" />
          <stop offset="0.4" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.72" stopColor={dark ? '#5A78B4' : '#7FB0DC'} stopOpacity="0.34" />
          <stop offset="1" stopColor={dark ? '#2F4A86' : '#4A86BD'} stopOpacity="0.72" />
        </radialGradient>
      </defs>
      <circle cx={3} cy={6} r={58} fill="url(#ws-sb-drop)" />
      <g ref={innerRef}>
        <path d={SNOW_EDGE} fill="#F6FAFE" />
        {DENTS.map(([x, y, w, h, a], i) => (
          <g key={i} transform={`translate(${x} ${y}) rotate(${a})`}>
            <ellipse rx={w} ry={h} fill="#C3DAEF" />
            <ellipse cx={0.8} cy={h * 0.38} rx={w * 0.94} ry={h * 0.86} fill="#FFFFFF" />
          </g>
        ))}
        {DENTS.map(([x, y], i) => (
          <circle key={i} cx={f1(y * 1.05 + 4)} cy={f1(-x * 1.05 + 5)} r={i % 3 ? 1 : 1.6} fill={i % 2 ? '#A9CBE8' : '#FFFFFF'} />
        ))}
      </g>
      <circle r={50.5} fill="url(#ws-sb-light)" />
    </svg>
  );
}

export default function WinterStory({ lang, theme, LinkComponent, photos, productLinks, freeDeliveryMinIqd, className = '' }: WinterStoryProps) {
  const tx = WINTER_STORY_TEXT[lang] ?? WINTER_STORY_TEXT.ar;
  const deliveryNote =
    typeof freeDeliveryMinIqd === 'number' && Number.isInteger(freeDeliveryMinIqd) && freeDeliveryMinIqd >= 0
      ? tx.deliveryNote.replace('100,000', freeDeliveryMinIqd.toLocaleString('en-US'))
      : tx.deliveryNote;
  const rtl = lang !== 'en';
  const th = knitTheme(theme);
  const dark = th.dark;
  const ph = photos ?? { u1: '/winter/u1.webp', a1: '/winter/a1.webp', combo: '/winter/a1combo.webp' };
  const pl = productLinks ?? { u1: '/product/snapmaker-u1', a1: '/product/bambu-lab-a1', combo: '/product/bambu-lab-a1?v=o%3Aa1-combo' };
  // the page's own ground (src/index.css --color-canvas), so both edges melt into it
  const canvas = `var(--color-canvas, ${dark ? '#0b0c0f' : '#e3dacb'})`;
  const [wide, setWide] = useState(false);
  const R = wide ? 92 : 70; // the ball's largest radius (at rest)

  const rootRef = useRef<HTMLElement>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const ballRef = useRef<HTMLDivElement>(null);
  const spinRef = useRef<SVGGElement>(null);
  const roadRef = useRef<HTMLDivElement>(null);
  const ploughRef = useRef<HTMLDivElement>(null);
  const driftRef = useRef<HTMLDivElement>(null);

  /* ---------------------------------------------------------- the driver */
  useIsoLayoutEffect(() => {
    const root = rootRef.current;
    const lane = laneRef.current;
    const wrap = wrapRef.current;
    const ball = ballRef.current;
    const road = roadRef.current;
    const plough = ploughRef.current;
    const drift = driftRef.current;
    if (!root || !lane || !wrap || !ball || !road || !plough || !drift) return;
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let listening = false;
    let W = 0;
    let y0 = 0;
    let restY = 0;
    let restX = 0;
    let edge = 0; // from the lane's side of the screen to the cards
    let finalTop = 0;
    let r0 = 14;
    let rLane = 40;
    let roadTop = 0;
    let PW = 150;
    let hits: Hit[] = [];
    let tiles: Tile[] = [];
    let leans: { a: number; m: number; b: number; d: number }[] = [];
    let lastP = -1;
    let lastI = -1;

    const ease = (t: number) => t * t * (3 - 2 * t);
    const rAt = (y: number) =>
      y < finalTop ? lerp(r0, rLane, clamp01((y - y0) / Math.max(1, finalTop - y0))) : lerp(rLane, R, clamp01((y - finalTop) / Math.max(1, restY - finalTop)));
    // down the lane, touching the cards' edge; it leans in to a narrower card and, at the end, rolls to its rest
    const xAt = (y: number) => {
      const r = Math.min(rAt(y), rLane);
      let d = Math.max(edge - r * 0.75, r * 0.62);
      for (const l of leans) if (y > l.a && y < l.b) d += l.d * ease(y < l.m ? (y - l.a) / (l.m - l.a) : (l.b - y) / (l.b - l.m));
      return lerp(rtl ? d : W - d, restX, ease(clamp01((y - finalTop) / Math.max(1, restY - finalTop))));
    };
    // how far it has turned: the way rolled over a radius that keeps growing, slowed so fast scrolling never flickers
    const turnAt = (y: number) => {
      const k = (rLane - r0) / Math.max(1, finalTop - y0);
      const lane = (Math.log(rAt(Math.min(y, finalTop)) / r0) / k) * (rtl ? -1 : 1);
      const across = y > finalTop ? (xAt(y) - xAt(finalTop)) / ((rLane + R) / 2) : 0;
      return (lane * 0.6 + across) * 57.3;
    };

    const measure = () => {
      const rr = root.getBoundingClientRect();
      const top0 = rr.top;
      W = rr.width;
      const isWide = W >= 768;
      if (isWide !== wide) setWide(isWide);
      r0 = isWide ? 18 : 14;
      rLane = isWide ? 64 : 40;
      const side = (r: DOMRect) => (rtl ? r.left - rr.left : rr.right - r.right);
      edge = side(root.querySelector<HTMLElement>('.ws-grid')!.getBoundingClientRect());
      const start = root.querySelector<HTMLElement>('[data-ws-start]')!.getBoundingClientRect();
      y0 = start.top - top0 + r0;
      const rest = root.querySelector<HTMLElement>('[data-ws-rest]')!.getBoundingClientRect();
      restY = rest.top - top0 - R;
      restX = rest.left - rr.left;
      finalTop = root.querySelector<HTMLElement>('[data-ws-final]')!.getBoundingClientRect().top - top0;
      const rd = road.getBoundingClientRect();
      roadTop = rd.top - top0;
      PW = plough.getBoundingClientRect().width;
      // patches: a patch level with the one before it (same row) is nearer the ball: it bursts first, the other a beat later
      hits = [];
      const rows: { top: number; bottom: number; in: number }[] = [];
      let prev = -1e9;
      root.querySelectorAll<HTMLElement>('[data-ws-hit]').forEach((el) => {
        const r = el.getBoundingClientRect();
        const top = r.top - top0;
        const echo = Math.abs(top - prev) < 40;
        if (echo) hits[hits.length - 1].delay = 70;
        hits.push({ el, top, delay: 0, b: -1 });
        const row = { top, bottom: r.bottom - top0, in: side(r) - edge };
        if (echo) row.in = Math.min(row.in, rows.pop()!.in);
        rows.push(row);
        prev = top;
      });
      leans = rows.flatMap((w, k) => {
        if (w.in < 24) return [];
        const a = Math.max(y0, (rows[k - 1]?.bottom ?? w.top - 160) + 10);
        const m = w.top + (w.bottom - w.top) * 0.35;
        const next = rows[k + 1];
        return [{ a, m, b: Math.max(m + 60, next ? Math.min(next.top - 20, w.bottom + 160) : w.bottom + 160), d: Math.min(w.in, 140) }];
      });
      tiles = [];
      root.querySelectorAll<HTMLElement>('[data-ws-tile]').forEach((el) => tiles.push({ el, top: el.getBoundingClientRect().top - top0, s: -1 }));
      // the lane holds the sticky ball from its start to its rest
      lane.style.top = `${y0 - R}px`;
      lane.style.height = `${Math.max(2 * R, restY - y0 + 2 * R)}px`;
      if (reduce) {
        wrap.style.position = 'absolute';
        wrap.style.top = `${restY - y0}px`;
      }
    };

    const setVar = (el: HTMLElement, k: string, v: number) => el.style.setProperty(k, v.toFixed(3));

    const frame = () => {
      raf = 0;
      const rr = root.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      if (reduce) {
        root.classList.add('ws-end');
        setVar(root, '--i', 1);
        setVar(root, '--p', 1);
        hits.forEach((h) => setVar(h.el, '--b', 1));
        tiles.forEach((t) => setVar(t.el, '--s', 1));
        ball.style.transform = `translate3d(${f1(restX - R)}px,0,0)`;
        placePlough(1);
        return;
      }
      // only snow is left behind the bottom bar: its scrim (the page's black in the dark theme) steps aside
      root.classList.toggle('ws-end', rr.bottom < vh + 60);
      const iv = clamp01((vh - rr.top) / (vh * 0.75));
      if (Math.abs(iv - lastI) > 0.002) {
        setVar(root, '--i', iv);
        lastI = iv;
      }
      // the ball: height from sticky, the rest from where it is on its way down
      const wr = wrap.getBoundingClientRect();
      const y = wr.top + R - rr.top;
      const x = xAt(y);
      const r = rAt(y);
      ball.style.transform = `translate3d(${f1(x - R)}px,0,0) scale(${(r / R).toFixed(3)})`;
      spinRef.current?.setAttribute('transform', `rotate(${f1(turnAt(y) % 360)})`);
      for (const h of hits) {
        const b = clamp01((y + r - h.top - h.delay + 8) / 160);
        if (Math.abs(b - h.b) > 0.001) {
          setVar(h.el, '--b', b);
          h.b = b;
        }
      }
      // the plough crosses while its road goes from 85% to 30% of the screen
      const p = clamp01((vh * 0.85 - (roadTop + rr.top)) / (vh * 0.55));
      if (Math.abs(p - lastP) > 0.0005) {
        placePlough(p);
        setVar(root, '--p', p);
        lastP = p;
      }
      for (const t of tiles) {
        const s = clamp01((vh * 0.98 - (t.top + rr.top)) / (vh * 0.4));
        if (Math.abs(s - t.s) > 0.002) {
          setVar(t.el, '--s', s);
          t.s = s;
        }
      }
    };
    const placePlough = (p: number) => {
      const xl = lerp(-PW * 1.05, W - PW - 6, p);
      const left = rtl ? W - PW - xl : xl;
      plough.style.transform = `translate3d(${f1(left)}px,0,0)`;
      const front = Math.max(0, xl + PW * 0.93);
      drift.style.clipPath = rtl ? `inset(-40px ${f1(front)}px 0 0)` : `inset(-40px 0 0 ${f1(front)}px)`;
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const refresh = () => {
      measure();
      frame();
    };
    refresh();
    if (reduce) {
      const ro = new ResizeObserver(refresh);
      ro.observe(root);
      return () => ro.disconnect();
    }
    const io = new IntersectionObserver(
      ([e]) => {
        const on = e.isIntersecting;
        root.classList.toggle('ws-off', !on);
        if (on && !listening) {
          // CAPTURE: the store scrolls inside <main id="main-scroll-container">, and an element's scroll
          // event does not bubble — a plain window listener never heard it and the story stood still.
          window.addEventListener('scroll', onScroll, { passive: true, capture: true });
          window.addEventListener('resize', onScroll, { passive: true });
          listening = true;
          onScroll();
        } else if (!on && listening) {
          window.removeEventListener('scroll', onScroll, true);
          window.removeEventListener('resize', onScroll);
          root.classList.remove('ws-end');
          listening = false;
        }
      },
      { rootMargin: '60% 0px 60% 0px' },
    );
    io.observe(root);
    const ro = new ResizeObserver(() => refresh());
    ro.observe(root);
    const onLoad = () => refresh();
    root.addEventListener('load', onLoad, true);
    document.fonts?.ready.then(() => rootRef.current && refresh());
    return () => {
      io.disconnect();
      ro.disconnect();
      root.removeEventListener('load', onLoad, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [lang, theme, wide, R, rtl]);

  /* ------------------------------------------------------------- render */
  const bodyBg = `${knitURI(th.body)} 0 0/12px 9px`;
  const skyBg = `${knitURI(th.sky)} 0 0/12px 9px`;
  const zigBg = `${colorworkURI(ZIG, th.band, th.band.z, 12, 8)} 0 0/144px 24px`;
  const subCol = CREAM;
  const subShadow = `0 3px 0 ${th.shade}, 0 6px 14px rgba(0,0,0,.35)`;
  const h3: React.CSSProperties = { margin: 0, textAlign: 'center', color: subCol, fontWeight: 900, fontSize: 'clamp(24px, 6.4cqi, 46px)', lineHeight: 1.2, textShadow: subShadow, textWrap: 'balance' as React.CSSProperties['textWrap'] };
  const cur = tx.cur;
  // the drift's lower edge, right to left, bumps hanging down
  const topDrift = capPath(1010, -10, 40, -14, 3, wide ? 70 : 120);
  const dTop = capPath(-10, 1010, 40, 22, 7, wide ? 60 : 110);
  const driftPath = 'M-10 102 V40 ' + dTop.slice(dTop.indexOf('L')).replace(/ L1010 43 Z$/, '') + ' V102Z';
  const price = (v: string, size: string, col: string) => (
    <span style={{ color: col, fontWeight: 900, fontSize: size, lineHeight: 1.05, textShadow: '0 2px 0 rgba(255,255,255,.75)', whiteSpace: 'nowrap' }}>
      <bdi dir="ltr">{v}</bdi> <span style={{ fontSize: '0.5em', fontWeight: 800 }}>{cur}</span>
    </span>
  );
  const product = (name: string, src: string, was: string, now: string, off: string, accent: string, seed: number, tilt: number, to: string, span = '') => (
    <Lk L={LinkComponent} to={to} className={`ws-tile${span}`}>
    <Patch big hit dark={dark} accent={accent} seed={seed} tilt={tilt}>
      <OffBadge text={off} col={accent} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 'clamp(26px, 4cqi, 30px) clamp(18px, 3.4cqi, 34px)' }}>
        <img
          src={src}
          alt={name}
          loading="lazy"
          decoding="async"
          width={300}
          height={330}
          style={{ width: '44%', height: 'auto', maxHeight: 220, objectFit: 'contain', filter: 'drop-shadow(0 8px 10px rgba(60,30,20,.28))' }}
        />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
          <bdi dir="ltr" style={{ ...patchText(INK, wide ? 'clamp(20px, 2.1cqi, 30px)' : 'clamp(14px, 3.9cqi, 24px)', 800) }}>
            {name}
          </bdi>
          <OldPrice v={was} size="clamp(15px, 3.6cqi, 24px)" />
          {price(now, wide ? 'clamp(30px, calc(4.6cqi - 15px), 46px)' : 'clamp(25px, 6.6cqi, 46px)', BERRY_DK)}
        </div>
      </div>
    </Patch>
    </Lk>
  );

  return (
    <section
      ref={rootRef}
      dir={rtl ? 'rtl' : 'ltr'}
      lang={lang}
      aria-label={`${tx.event} — ${tx.added}`}
      data-home-section="winter-story"
      className={`ws-root ${className}`}
      style={{ position: 'relative', width: '100vw', marginInline: 'calc(50% - 50vw)', background: bodyBg, fontFamily: FONT, color: INK, isolation: 'isolate' }}
    >
      <style>{CSS}</style>

      {/* falling snow: one screen tall, sticky, in front of everything */}
      <div className="ws-snow" aria-hidden="true">
        <div>
          <FlakeField n={wide ? 44 : 28} seed={11} />
        </div>
      </div>

      {/* the ball's lane: its height on screen is sticky, the rest is the driver's */}
      <div ref={laneRef} className="ws-lane" dir="ltr" aria-hidden="true">
        <div ref={wrapRef} style={{ position: 'sticky', top: `calc(42vh - ${R}px)`, width: 2 * R, height: 2 * R }}>
          <div ref={ballRef} style={{ width: 2 * R, height: 2 * R, willChange: 'transform', transformOrigin: '50% 50%' }}>
            <SnowBall size={2 * R} dark={dark} innerRef={spinRef} />
          </div>
        </div>
      </div>

      {/* 1 ------------------------------------------------------- intro */}
      <div style={{ position: 'relative', background: skyBg, padding: 'clamp(64px, 9cqi, 110px) 14px 0', minHeight: wide ? 'clamp(370px, 31cqi, 500px)' : 'clamp(270px, 76cqi, 320px)', ...MID, flexDirection: 'column', justifyContent: 'flex-start' }}>
        <div style={{ position: 'absolute', inset: 0, background: dark ? 'transparent' : 'rgba(255,255,255,.1)' }} />
        <IntroScene dark={dark} wide={wide} />
        <div aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 'clamp(70px, 12cqi, 120px)', background: `linear-gradient(${canvas} 0%, ${canvas} 18%, transparent 100%)` }} />
        <svg aria-hidden="true" viewBox="0 0 1000 60" preserveAspectRatio="none" style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: 'clamp(34px, 6cqi, 60px)' }}>
          <defs>
            <linearGradient id="ws-topdrift" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={WHITE} stopOpacity="0" />
              <stop offset=".45" stopColor={dark ? '#DCE6F5' : WHITE} stopOpacity=".55" />
              <stop offset=".8" stopColor={dark ? '#DCE6F5' : WHITE} stopOpacity=".95" />
              <stop offset="1" stopColor={th.snowShade} stopOpacity=".9" />
            </linearGradient>
          </defs>
          <path d={'M0 0 H1000 V40 ' + topDrift.slice(topDrift.indexOf('Q')).replace(/ L-10 43 Z$/, '') + ' Z'} fill="url(#ws-topdrift)" />
        </svg>
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            borderRadius: 30,
            background: FELT_BG,
            boxShadow: feltShadow(dark, 8),
            padding: 'clamp(22px, 4cqi, 34px) clamp(26px, 6cqi, 70px)',
            transform: 'translateY(calc((1 - var(--i,1)) * -26px)) rotate(-1.2deg)',
            ...MID,
            gap: 'clamp(8px, 2cqi, 18px)',
            maxWidth: '94%',
          }}
        >
          <Stitches inset={11} sw={3.6} dash="13 9" color={BERRY} rx={30} />
          <Stitches inset={20} sw={2.2} dash="6 7" color={GREEN} rx={24} op={0.85} />
          <SnowCap dark={dark} h={14} seed={51} inset={22} />
          <svg aria-hidden="true" viewBox="-30 -30 60 60" style={{ width: 'clamp(26px, 6cqi, 52px)', flex: 'none' }}>
            <Snowflake r={24} col={SKY_DK} w={4.6} />
          </svg>
          <h2
            style={{
              margin: 0,
              fontWeight: 900,
              fontSize: lang === 'ckb' ? 'clamp(28px, 7.6cqi, 84px)' : 'clamp(36px, 10cqi, 96px)',
              lineHeight: 1.4,
              whiteSpace: 'nowrap',
              color: BERRY,
              background: `repeating-linear-gradient(128deg, ${BERRY} 0 3px, ${BERRY_LT} 3px 5px, ${BERRY} 5px 7px, #A01F36 7px 8px)`,
              WebkitBackgroundClip: 'text',
              backgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              WebkitTextStroke: `1px ${BERRY_DK}`,
              filter: `drop-shadow(0 3px 0 ${BERRY_DK}) drop-shadow(0 5px 6px rgba(0,0,0,.22))`,
            }}
          >
            {tx.event}
          </h2>
          <svg aria-hidden="true" viewBox="-30 -30 60 60" style={{ width: 'clamp(26px, 6cqi, 52px)', flex: 'none' }}>
            <Snowflake r={24} col={GREEN} w={4.6} />
          </svg>
        </div>
      </div>
      <div aria-hidden="true" style={{ height: 24, background: zigBg, boxShadow: '0 3px 0 rgba(0,0,0,.12)' }} />

      {/* 2 ------------------------------------------------ what we added */}
      <div className="ws-col" data-ws-col style={{ paddingTop: 'clamp(26px, 5cqi, 44px)' }}>
        <h3 style={h3}>{tx.added}</h3>
        <svg aria-hidden="true" viewBox="0 0 200 16" style={{ display: 'block', width: 'min(60%, 320px)', margin: '8px auto 0' }}>
          <path d="M4 8 Q19 0 34 8 T64 8 T94 8 T124 8 T154 8 T184 8 T196 8" fill="none" stroke={MUSTARD} strokeWidth={4} strokeLinecap="round" />
        </svg>
        <div data-ws-start style={{ height: 'clamp(70px, 12cqi, 120px)' }} />
        <div className="ws-grid">
          {(
            [
              ['home', tx.delivery, GREEN, GREEN_DK, -1],
              ['noPay', tx.deposit, SKY_DK, NAVY_TXT, 1],
            ] as const
          ).map(([kind, text, accent, col, tilt], k) => (
            <Patch key={kind} big hit dark={dark} accent={accent} seed={k * 13 + 5} tilt={tilt * 0.8}>
              <div style={{ ...MID, flexDirection: 'column', gap: 'clamp(10px, 2cqi, 16px)', padding: 'clamp(30px, 5cqi, 44px) 26px clamp(28px, 4.4cqi, 40px)', textAlign: 'center', minHeight: 'clamp(240px, 32cqi, 350px)' }}>
                <PerkIcon kind={kind} size="clamp(78px, 13cqi, 124px)" />
                <p style={patchText(col, 'clamp(26px, 6.4cqi, 46px)')}>{text}</p>
                {kind === 'home' ? (
                  <p style={{ ...patchText(COCOA, 'clamp(16px, 3.8cqi, 24px)', 800), padding: '2px 14px', borderRadius: 10, background: 'rgba(47,110,78,.1)' }}>{deliveryNote}</p>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: '6px 14px' }}>
                    <FrostStrike>
                      <bdi dir="ltr">{tx.depositWas}</bdi> <span style={{ fontSize: '0.62em' }}>{tx.cur}</span>
                    </FrostStrike>
                    <FreeTag text={tx.free} />
                  </div>
                )}
              </div>
            </Patch>
          ))}
          <Patch hit dark={dark} accent={MUSTARD} seed={31} tilt={0.6} className="ws-wide ws-narrow">
            <div style={{ ...MID, gap: 14, padding: '22px 24px', textAlign: 'start' }}>
              <PerkIcon kind="filament" size="clamp(62px, 9cqi, 88px)" />
              <p style={patchText(COCOA, 'clamp(21px, 5cqi, 36px)')}>{tx.filament}</p>
            </div>
          </Patch>
        </div>

        {/* the Winter Sale */}
        <div style={{ height: 'clamp(70px, 11cqi, 110px)' }} />
        <h3 style={h3}>
          <span style={{ display: 'inline-block', padding: '4px 22px', borderRadius: 16, background: 'rgba(0,0,0,.14)' }}>{tx.sale}</span>
        </h3>
        <div style={{ height: 'clamp(56px, 9cqi, 90px)' }} />
        <div className="ws-grid">
          {product('Snapmaker U1', ph.u1, '2,000,000', '1,699,000', '-15%', BERRY, 61, 0.7, pl.u1)}
          {product('Bambu Lab A1', ph.a1, '840,000', '649,000', '-23%', GREEN, 73, -0.7, pl.a1)}
          {product('Bambu Lab A1 Combo', ph.combo, '1,088,000', '888,000', '-18%', SKY_DK, 79, 0.5, pl.combo, ' ws-wide ws-narrow')}
          <Patch hit dark={dark} accent={MUSTARD} seed={83} tilt={-0.4} className="ws-wide">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '12px 22px', padding: '26px 22px 24px' }}>
              <svg aria-hidden="true" viewBox="-14 -26 192 52" style={{ width: 'clamp(150px, 30cqi, 250px)', flex: 'none' }}>
                {(
                  [
                    [GREEN, GREEN_DK, GREEN_LT],
                    [MUSTARD, MUSTARD_DK, MUSTARD_LT],
                    [BERRY, BERRY_DK, BERRY_LT],
                    [SKY_DK, NAVY_TXT, SKY_LT],
                  ] as const
                ).map(([c, d, l], k) => (
                  <g key={k} transform={`translate(${12 + k * 44} 0)`}>
                    <g className="ws-spin" style={{ animationDuration: `${6 + k}s` }}>
                      <Spool r={22} col={c} dk={d} lt={l} />
                    </g>
                  </g>
                ))}
              </svg>
              <div style={{ textAlign: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'center', flexWrap: 'wrap', gap: '4px 12px' }}>
                  <OldPrice v="24,000" size="clamp(16px, 3.6cqi, 24px)" />
                  <p style={patchText(BERRY_DK, 'clamp(24px, 6cqi, 42px)')}>
                    {tx.filPre} <bdi dir="ltr">21,000</bdi> {tx.filPost}
                  </p>
                </div>
                <p style={{ ...patchText(COCOA, 'clamp(15px, 3.4cqi, 22px)', 800), marginTop: 6 }}>{tx.filSub}</p>
              </div>
            </div>
          </Patch>
          <Patch hit dark={dark} accent={SKY_DK} seed={97} tilt={0.5} className="ws-wide ws-narrow">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14, padding: '22px 20px' }}>
              <svg aria-hidden="true" viewBox="0 0 120 70" style={{ width: 'clamp(92px, 17cqi, 150px)', flex: 'none', borderRadius: 12, overflow: 'hidden' }}>
                <rect width={120} height={70} fill={dark ? '#1C2752' : SKY_LT} />
                <path d="M0 50 Q30 44 60 48 T120 46 V70 H0Z" fill={WHITE} />
                <rect y={54} width={120} height={10} fill="#5B5560" />
                <path d="M6 59 H18 M30 59 H42 M54 59 H66 M78 59 H90 M102 59 H114" stroke={CREAM} strokeWidth={2} />
                <g transform="translate(62 44) scale(.95)">
                  <g className="ws-bob">
                    <VanArt />
                  </g>
                </g>
                <g transform="translate(96 22)">
                  <path d="M0 -14 L12 -10 V0 Q12 10 0 15 Q-12 10 -12 0 V-10Z" fill={GREEN} stroke={GREEN_DK} strokeWidth={1.5} />
                  <path d="M-5 0 L-1 4 L6 -4" fill="none" stroke={WHITE} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
                </g>
              </svg>
              <div style={{ textAlign: 'start', minWidth: 0 }}>
                <p style={patchText(NAVY_TXT, 'clamp(21px, 5cqi, 34px)')}>{tx.vip}</p>
                <p style={{ ...patchText(GREEN_DK, 'clamp(15px, 3.4cqi, 22px)', 800), marginTop: 4 }}>{tx.vipSub}</p>
              </div>
            </div>
          </Patch>
        </div>
        <div style={{ height: 'clamp(70px, 11cqi, 110px)' }} />
      </div>

      {/* 3 + 4 ------------------------------- the plough, then the services */}
      <div style={{ position: 'relative', background: skyBg }}>
        <div aria-hidden="true" style={{ height: 24, background: zigBg, boxShadow: '0 3px 0 rgba(0,0,0,.12)' }} />
        <div ref={roadRef} aria-hidden="true" style={{ position: 'relative', height: wide ? 210 : 160, zIndex: 3 }}>
          <svg viewBox="0 0 1000 100" preserveAspectRatio="none" style={{ position: 'absolute', left: 0, bottom: 52, width: '100%', height: 60 }}>
            <path d="M0 100 V60 Q120 20 260 50 Q400 10 560 48 Q720 18 860 44 Q940 30 1000 50 V100Z" fill={dark ? '#2B3A6E' : '#B3D6EF'} opacity={0.85} />
          </svg>
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 56, background: `${knitURI(th.road, 10, 8)} 0 0/10px 8px`, boxShadow: 'inset 0 4px 0 rgba(255,255,255,.85)' }}>
            <div style={{ position: 'absolute', left: 0, right: 0, top: 25, height: 5, background: `repeating-linear-gradient(90deg, ${MUSTARD_LT} 0 26px, transparent 26px 48px)`, opacity: 0.85 }} />
          </div>
          <div ref={driftRef} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: wide ? 96 : 84 }}>
            <svg viewBox="0 0 1000 100" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
              <path d={driftPath} fill={th.snowShade} transform="translate(0 -4)" />
              <path d={driftPath} fill={WHITE} />
              <path d="M0 78 Q120 70 260 78 T560 76 T860 79 T1000 76" fill="none" stroke={th.snowShade} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
          <div ref={ploughRef} style={{ position: 'absolute', left: 0, bottom: 4, width: wide ? 230 : 160, willChange: 'transform' }}>
            <div style={{ transform: rtl ? 'scaleX(-1)' : undefined }}>
              <Plough />
            </div>
          </div>
        </div>

        <div className="ws-col" style={{ paddingTop: 'clamp(40px, 7cqi, 70px)' }}>
          <div style={{ opacity: 'var(--p,1)', transform: 'translateY(calc((1 - var(--p,1)) * 26px))', textAlign: 'center' }}>
            <h3 style={{ ...h3, color: dark ? CREAM : NAVY_TXT, textShadow: dark ? subShadow : '0 2px 0 rgba(255,255,255,.8)' }}>{tx.services}</h3>
            <p style={{ margin: '6px 0 0', fontWeight: 800, fontSize: 'clamp(15px, 3.6cqi, 22px)', color: dark ? SKY_LT : NAVY_TXT, opacity: 0.9 }}>{tx.servicesSub}</p>
          </div>
          <div style={{ height: 'clamp(26px, 5cqi, 44px)' }} />
          <div className="ws-sgrid">
            {tx.svc.map((title, i) => (
              <Lk L={LinkComponent} key={i} to={SVC_ROUTES[i]} className="ws-tile">
                <div
                  data-ws-tile=""
                  style={{
                    position: 'relative',
                    height: '100%',
                    borderRadius: 18,
                    background: FELT_BG,
                    boxShadow: feltShadow(dark, 5),
                    padding: 9,
                    transform: `rotate(${((i % 3) - 1) * 0.6}deg)`,
                  }}
                >
                  <Stitches inset={5} sw={2.4} dash="7 6" color={[GREEN, BERRY, SKY_DK, MUSTARD][i % 4]} rx={18} />
                  <SnowCap dark={dark} h={9} seed={i * 7 + 3} inset={16} />
                  <Scene i={i} dark={dark} />
                  <div style={{ ...MID, minHeight: 44, padding: '8px 4px 4px', textAlign: 'center', fontWeight: 800, fontSize: 'clamp(13px, 3.4cqi, 18px)', lineHeight: 1.25, color: INK }}>{title}</div>
                </div>
              </Lk>
            ))}
          </div>
        </div>

        {/* 5 ------------------------------------------- rest at the button */}
        <div data-ws-final style={{ position: 'relative', paddingTop: 'clamp(120px, 14cqi, 180px)' }}>
          <div style={{ position: 'relative', height: 2 * R + 20 }}>
            <div data-ws-rest style={{ position: 'absolute', left: '50%', bottom: -14, width: 0, height: 0 }} />
          </div>
          <div style={{ position: 'relative', paddingTop: 34, textAlign: 'center' }}>
            <div aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: 140, bottom: 0, background: dark ? '#E3EBF7' : WHITE }} />
            <svg aria-hidden="true" viewBox="0 0 1000 150" preserveAspectRatio="none" style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: 150 }}>
              <path d="M0 150 V70 C300 -6 700 -6 1000 70 V150Z" fill={th.snowShade} transform="translate(0 4)" />
              <path d="M0 150 V70 C300 -6 700 -6 1000 70 V150Z" fill={dark ? '#E3EBF7' : WHITE} />
            </svg>
            <div style={{ position: 'relative' }}>
              <p style={{ margin: '0 0 14px', fontWeight: 900, fontSize: 'clamp(20px, 5cqi, 34px)', color: NAVY_TXT }}>{tx.ready}</p>
              <Lk
                L={LinkComponent}
                to={SHOP_ROUTE}
                className="ws-cta"
                style={{
                  position: 'relative',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: 'clamp(14px, 2.6cqi, 20px) clamp(30px, 6cqi, 52px)',
                  borderRadius: 999,
                  background: `${SPECK_URI}, linear-gradient(180deg, ${BERRY_LT}, ${BERRY} 45%, ${BERRY_DK})`,
                  boxShadow: `0 6px 0 ${BERRY_DK}, 0 12px 22px rgba(0,0,0,.3)`,
                  color: CREAM,
                  fontWeight: 900,
                  fontSize: 'clamp(19px, 4.6cqi, 28px)',
                  textDecoration: 'none',
                  textShadow: `0 2px 0 ${BERRY_DK}`,
                }}
              >
                <span aria-hidden="true" style={{ position: 'absolute', inset: 6, borderRadius: 999, border: `2.5px dashed ${CREAM}`, opacity: 0.85 }} />
                <SnowCap dark={dark} h={11} seed={9} inset={22} />
                {tx.cta}
                <svg aria-hidden="true" viewBox="0 0 24 24" style={{ width: '1em', height: '1em', transform: rtl ? 'scaleX(-1)' : undefined }}>
                  <path d="M5 12 H18 M12 6 L18 12 L12 18" fill="none" stroke={CREAM} strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </Lk>
            </div>
            {/* the snow village under the button; tall enough that the ball can always reach its rest */}
            <div style={{ position: 'relative', height: 'max(180px, calc(60vh - 300px))', marginTop: 18 }}>
              <Village dark={dark} wide={wide} />
            </div>
          </div>
          {/* no fade back to the page: the snow is the end of the page (see the clearance rule in CSS) */}
          <div aria-hidden="true" style={{ height: '2rem', background: dark ? GROUND_DARK : GROUND_LIGHT }} />
        </div>
      </div>
    </section>
  );
}
