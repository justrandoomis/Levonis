import React from 'react';

/**
 * WINTER "COZY KNIT" KIT — the drawing pieces shared by WinterStory (home page)
 * and WinterMembershipArt (/subscription overlay). Same palette and look as the
 * approved event banner (hero-motion src/styles/WinterKnitH.tsx): knitted V
 * stitches, cream felt patches with stitched borders, snow caps, a knitted
 * snowball. Plain React + SVG; nothing here ships pictures — every knit and
 * felt texture is an SVG string built at runtime and used as a data: URI, so
 * the bundle carries only the code that draws them.
 */

export type Lang = 'ar' | 'en' | 'ckb';
export type Theme = 'light' | 'dark';

/* ------------------------------------------------------------- palette */
export const BERRY = '#B8263F';
export const BERRY_DK = '#7A1329';
export const BERRY_LT = '#D8506A';
export const CREAM = '#FCF1D8';
export const CREAM_DK = '#DCC59C';
export const GREEN = '#2F6E4E';
export const GREEN_DK = '#1D4634';
export const GREEN_LT = '#4F9271';
export const MUSTARD = '#E6AA2C';
export const MUSTARD_DK = '#A9771A';
export const MUSTARD_LT = '#F7CF6A';
export const SKY = '#86BFE6';
export const SKY_DK = '#4F8FC4';
export const SKY_LT = '#C4E3F7';
export const INK = '#3A1C18';
export const WHITE = '#FFFFFF';
export const COCOA = '#6B3B26';
export const NAVY_TXT = '#1E4A78';

export type Tri = { b: string; d: string; l: string };
const T3 = (b: string, d: string, l: string): Tri => ({ b, d, l });
export const K = {
  berry: T3(BERRY, BERRY_DK, BERRY_LT),
  green: T3(GREEN, GREEN_DK, GREEN_LT),
  mustard: T3(MUSTARD, MUSTARD_DK, MUSTARD_LT),
  cream: T3(CREAM, CREAM_DK, WHITE),
  sky: T3(SKY, '#6AA6D2', SKY_LT),
  hem: T3('#A41F37', '#6E1024', '#C23D55'),
  plum: T3('#4B2D63', '#2C1840', '#6E4C8C'),
  navy: T3('#1C2752', '#111836', '#2F3D74'),
  plumHem: T3('#3A2250', '#22123A', '#563670'),
  ivory: T3('#F2E6CC', '#BFAE8E', '#FFFFFF'),
  ice: T3('#9CC8F0', '#6A97C4', '#D4ECFF'),
  lilac: T3('#8A64B2', '#5A3E7E', '#B092D4'),
  road: T3('#5B5560', '#3B3640', '#7A7480'),
  roadDk: T3('#2E2A3A', '#1C1926', '#454056'),
  snow: T3('#F4F8FC', '#C9DFF1', WHITE),
};

/** Theme-dependent knit colours: the sweater body, the sky band, the hem. */
export function knitTheme(theme: Theme) {
  const dk = theme === 'dark';
  return {
    dark: dk,
    body: dk ? K.plum : K.berry,
    sky: dk ? K.navy : K.sky,
    hem: dk ? K.plumHem : K.hem,
    shade: dk ? '#12081F' : BERRY_DK,
    // colour-work band keys (the banner's Nordic band, recoloured at night)
    band: dk
      ? { n: K.navy, S: K.ivory, D: K.mustard, o: K.ice, L: K.lilac, z: K.navy, Z: K.ivory }
      : { n: K.cream, S: K.berry, D: K.mustard, o: K.sky, L: K.green, z: K.cream, Z: K.green },
    snowShade: dk ? '#AFC3E6' : '#C9DFF1',
    road: dk ? K.roadDk : K.road,
  };
}

/* -------------------------------------------------------------- helpers */
export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
export const f1 = (n: number) => (Math.round(n * 10) / 10).toString();
export function rnd(seed: number) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
const svgURI = (s: string) => `url("data:image/svg+xml,${encodeURIComponent(s)}")`;
const XMLNS = "xmlns='http://www.w3.org/2000/svg'";

/* ------------------------------------------------------- knit textures */
/** One knit V (two lit legs) as SVG markup; `g` is the gradient id for its colour. */
function stitch(x: number, y: number, w: number, h: number, c: Tri, g: string): string {
  const cy = y + h * 0.42;
  const leg = (cx: number, rot: number) =>
    `<g transform='rotate(${rot} ${f1(cx)} ${f1(cy)})'>` +
    `<ellipse cx='${f1(cx + w * 0.03)}' cy='${f1(cy + h * 0.06)}' rx='${f1(w * 0.26)}' ry='${f1(h * 0.6)}' fill='#000' opacity='.18'/>` +
    `<ellipse cx='${f1(cx)}' cy='${f1(cy)}' rx='${f1(w * 0.26)}' ry='${f1(h * 0.6)}' fill='url(#${g})' stroke='${c.d}' stroke-width='.6'/>` +
    `<ellipse cx='${f1(cx - w * 0.05)}' cy='${f1(cy - h * 0.2)}' rx='${f1(w * 0.08)}' ry='${f1(h * 0.25)}' fill='${c.l}' opacity='.65'/></g>`;
  return leg(x + w * 0.29, -30) + leg(x + w * 0.71, 30);
}
const grad = (id: string, c: Tri) =>
  `<linearGradient id='${id}' x1='.15' y1='0' x2='.85' y2='1'><stop offset='0' stop-color='${c.l}'/><stop offset='.42' stop-color='${c.b}'/><stop offset='1' stop-color='${c.d}'/></linearGradient>`;

const KCACHE = new Map<string, string>();
/** A one-colour knit tile as a CSS background image (use background-size w h). */
export function knitURI(c: Tri, w = 12, h = 9): string {
  const key = `${c.b}${w}${h}`;
  let v = KCACHE.get(key);
  if (!v) {
    const body = [-1, 0, 1].map((r) => stitch(0, r * h, w, h, c, 'g')).join('');
    v = svgURI(`<svg ${XMLNS} width='${w}' height='${h}'><defs>${grad('g', c)}</defs><rect width='${w}' height='${h}' fill='${c.d}'/><rect width='${w}' height='${h}' opacity='.22'/>${body}</svg>`);
    KCACHE.set(key, v);
  }
  return v;
}
/** A colour-work band tile: one stitch per character of `rows`. */
export function colorworkURI(rows: string[], keys: Record<string, Tri>, ground: Tri, w: number, h: number): string {
  const key = rows.join('') + ground.b + w + h + Object.values(keys).map((k) => k.b).join('');
  let v = KCACHE.get(key);
  if (!v) {
    const P = rows[0].length;
    const ids = Object.keys(keys);
    const defs = ids.map((k, i) => grad('g' + i, keys[k])).join('');
    let body = '';
    rows.forEach((row, r) =>
      row.split('').forEach((ch, c) => {
        const i = Math.max(0, ids.indexOf(ch));
        body += stitch(c * w, r * h, w, h, keys[ids[i]], 'g' + i);
      }),
    );
    v = svgURI(`<svg ${XMLNS} width='${P * w}' height='${rows.length * h}'><defs>${defs}</defs><rect width='100%' height='100%' fill='${ground.d}'/><rect width='100%' height='100%' opacity='.2'/>${body}</svg>`);
    KCACHE.set(key, v);
  }
  return v;
}
export const NORDIC = ['LLLLLLLLLLLL', 'nLnLnLnLnLnL', 'nSnSnSnnnnnn', 'nnSSSnnnnDnn', 'nSSnSSnnDoDn', 'nnSSSnnnnDnn', 'nSnSnSnnnnnn', 'LnLnLnLnLnLn', 'LLLLLLLLLLLL'];
export const ZIG = ['ZzzzZzzzZzzz', 'zZzZzZzZzZzZ', 'zzZzzzZzzzZz'];

/** Felt speck (fine fibres) — a turbulence tile. */
export const SPECK_URI = svgURI(
  `<svg ${XMLNS} width='220' height='220'><filter id='f' x='0' y='0' width='100%' height='100%'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' seed='9' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 .35 0 0 0 0 .22 0 0 0 0 .16 0 0 0 .6 -.22'/></filter><rect width='220' height='220' filter='url(#f)'/></svg>`,
);
/** Background for a cream felt patch (speck + top-left gloss + cream). */
export const FELT_BG = `${SPECK_URI}, linear-gradient(160deg, rgba(255,255,255,.42), rgba(255,255,255,.08) 38%, rgba(255,255,255,0) 100%), ${CREAM}`;
/** The felt's thickness and drop shadow, as one box-shadow. */
export const feltShadow = (dark: boolean, t = 6) => `0 ${t}px 0 ${CREAM_DK}, 0 ${t + 6}px 18px rgba(0,0,0,${dark ? 0.5 : 0.32})`;

/* ------------------------------------------------------------- felt bits */
/** A stitched (dashed) border inset into a felt patch. Absolutely placed. */
export function Stitches({ inset, sw, dash, color, rx, op = 1 }: { inset: number; sw: number; dash: string; color: string; rx: number; op?: number }) {
  const r = Math.max(2, rx - inset * 0.6);
  return (
    <svg
      aria-hidden="true"
      style={{ position: 'absolute', top: inset, left: inset, width: `calc(100% - ${inset * 2}px)`, height: `calc(100% - ${inset * 2}px)`, overflow: 'visible', pointerEvents: 'none' }}
    >
      <g fill="none" strokeLinecap="round" strokeDasharray={dash}>
        <rect y={0.8} width="100%" height="100%" rx={r} stroke="#000" strokeWidth={sw} opacity={0.15 * op} />
        <rect width="100%" height="100%" rx={r} stroke={color} strokeWidth={sw} opacity={op} />
        <rect x={-0.5} y={-0.7} width="100%" height="100%" rx={r} stroke={WHITE} strokeWidth={Math.max(0.9, sw * 0.3)} opacity={0.6 * op} />
      </g>
    </svg>
  );
}
/** The two little cross-stitches that "sew" a patch on, at its top corners. */
export function CrossStitches({ color, s = 6, top = 12, side = 22 }: { color: string; s?: number; top?: number; side?: number }) {
  const one = (pos: React.CSSProperties) => (
    <svg aria-hidden="true" width={s * 2 + 4} height={s * 2 + 4} viewBox={`${-s - 2} ${-s - 2} ${s * 2 + 4} ${s * 2 + 4}`} style={{ position: 'absolute', top: top - s - 2, ...pos, pointerEvents: 'none' }}>
      <g stroke={color} strokeWidth={s * 0.55} strokeLinecap="round">
        <line x1={-s} y1={-s} x2={s} y2={s} />
        <line x1={s} y1={-s} x2={-s} y2={s} />
      </g>
    </svg>
  );
  return (
    <>
      {one({ left: side - s - 2 })}
      {one({ right: side - s - 2 })}
    </>
  );
}

/** Bumpy snow pile path along a top edge (tapered ends). */
export function capPath(x0: number, x1: number, y: number, d: number, seed: number, step = 22): string {
  const n = Math.max(3, Math.round((x1 - x0) / step));
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const env = Math.pow(Math.sin(Math.PI * u), 0.45);
    pts.push([x0 + (x1 - x0) * u, y - d * env * (0.62 + 0.48 * rnd(seed + i * 1.7))]);
  }
  let p = `M${f1(x0)} ${f1(y + 3)} L${f1(pts[0][0])} ${f1(pts[0][1])}`;
  for (let i = 1; i <= n; i++) {
    const [xa, ya] = pts[i - 1];
    const [xb, yb] = pts[i];
    p += ` Q${f1((xa + xb) / 2)} ${f1(Math.min(ya, yb) - d * 0.45)} ${f1(xb)} ${f1(yb)}`;
  }
  return p + ` L${f1(x1)} ${f1(y + 3)} Z`;
}
/** Snow resting on the top edge of a box; stretches with the box. */
export function SnowCap({ dark, h = 14, seed = 7, inset = 14, top }: { dark: boolean; h?: number; seed?: number; inset?: number; top?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 400 ${h + 4}`}
      preserveAspectRatio="none"
      style={{ position: 'absolute', left: inset, right: inset, top: top ?? -h + 2, width: `calc(100% - ${inset * 2}px)`, height: h + 4, pointerEvents: 'none', overflow: 'visible' }}
    >
      <path d={capPath(0, 400, h + 1.5, h * 0.95, seed, 26)} fill={dark ? '#AFC3E6' : '#C9DFF1'} />
      <path d={capPath(0, 400, h, h * 0.95, seed, 26)} fill={WHITE} />
    </svg>
  );
}

/* ----------------------------------------------------------- snowflake */
export function Snowflake({ r, col, w }: { r: number; col: string; w: number }) {
  return (
    <g stroke={col} strokeWidth={w} strokeLinecap="round" fill="none">
      {[0, 60, 120, 180, 240, 300].map((a) => (
        <g key={a} transform={`rotate(${a})`}>
          <line x1={0} y1={0} x2={0} y2={-r} />
          <path d={`M${f1(-r * 0.28)} ${f1(-r * 0.78)} L0 ${f1(-r * 0.55)} L${f1(r * 0.28)} ${f1(-r * 0.78)}`} />
        </g>
      ))}
      <circle r={r * 0.16} fill={col} stroke="none" />
    </g>
  );
}

/* ----------------------------------------------------------- snowman */
/** x = centre, y = base; unit height ~82. */
export function Snowman({ x = 0, y = 0, s = 1, dark, wave }: { x?: number; y?: number; s?: number; dark?: boolean; wave?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <ellipse cx={0} cy={0} rx={30} ry={6} fill={dark ? '#C9D6EE' : WHITE} />
      <path d="M-11 -42 L-30 -54 M-26 -51 L-32 -47" stroke={COCOA} strokeWidth={2.6} strokeLinecap="round" fill="none" />
      <g className={wave ? 'ws-wave' : undefined} style={wave ? { transformOrigin: '11px -42px' } : undefined}>
        <path d="M11 -42 L29 -56 M25 -53 L28 -61" stroke={COCOA} strokeWidth={2.6} strokeLinecap="round" fill="none" />
      </g>
      <circle cx={0} cy={-17} r={18} fill={WHITE} />
      <circle cx={0} cy={-43} r={13} fill={WHITE} />
      <circle cx={0} cy={-63} r={10} fill={WHITE} />
      <path d="M-18 -13 A18 18 0 0 0 16 -10" stroke={SKY_LT} strokeWidth={4} fill="none" opacity={0.8} />
      <path d="M-13 -40 A13 13 0 0 0 11 -36" stroke={SKY_LT} strokeWidth={3} fill="none" opacity={0.8} />
      <path d="M-11 -54 Q0 -50 11 -54 L11 -50 Q0 -45 -11 -50 Z" fill={BERRY} />
      <path d="M5 -50 L9 -38 L4 -37 L2 -50 Z" fill={BERRY} />
      <path d="M-10 -67 Q0 -83 10 -67 Z" fill={GREEN} />
      <rect x={-11} y={-69} width={22} height={4} rx={2} fill={MUSTARD} />
      <circle cx={0} cy={-80} r={3.4} fill={CREAM} />
      <circle cx={-3.5} cy={-63} r={1.4} fill={INK} />
      <circle cx={3.5} cy={-63} r={1.4} fill={INK} />
      <path d="M0 -60 L9 -58.5 L0 -57.5 Z" fill="#F08A3C" />
      <circle cx={0} cy={-34} r={1.6} fill={INK} />
      <circle cx={0} cy={-27} r={1.6} fill={INK} />
    </g>
  );
}

/* ----------------------------------------------------------- snowball */
/**
 * The knitted snowball: a ball of cream yarn with wound strands, snow clumps
 * and a soft light. Drawn in a -50..50 box; `spin` is the class that rotates
 * the inner yarn (the caller rotates the whole element instead when the
 * rotation is scroll-driven).
 */
export function Snowball({ size, id, dark, style, innerRef }: { size: number | string; id: string; dark: boolean; style?: React.CSSProperties; innerRef?: React.Ref<SVGGElement> }) {
  const knit = knitURI(K.cream, 9, 7);
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="-52 -52 104 104" style={{ display: 'block', overflow: 'visible', ...style }}>
      <defs>
        <pattern id={`${id}-k`} width="9" height="7" patternUnits="userSpaceOnUse">
          <image href={knit.slice(5, -2)} width="9" height="7" />
        </pattern>
        <radialGradient id={`${id}-sh`} cx="0.36" cy="0.3" r="0.75">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.55" />
          <stop offset="0.45" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.8" stopColor={dark ? '#1C2752' : '#6A97C4'} stopOpacity="0.28" />
          <stop offset="1" stopColor={dark ? '#111836' : '#4F8FC4'} stopOpacity="0.5" />
        </radialGradient>
      </defs>
      <ellipse cx={4} cy={50} rx={40} ry={6} fill="#000" opacity={0.18} />
      <g ref={innerRef}>
        <circle r={50} fill={CREAM} />
        <circle r={50} fill={`url(#${id}-k)`} />
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <path
            key={i}
            d={`M-49 0 A50 ${f1(12 + i * 6)} 0 0 1 49 0`}
            transform={`rotate(${i * 27 - 20})`}
            fill="none"
            stroke={i % 2 ? CREAM_DK : WHITE}
            strokeWidth={i % 2 ? 2.6 : 3.4}
            strokeLinecap="round"
            opacity={0.9}
          />
        ))}
        <path d="M-18 -44 Q-30 -20 -22 8" fill="none" stroke={BERRY} strokeWidth={3} strokeLinecap="round" opacity={0.85} />
        {[
          [-22, -30, 9],
          [18, -36, 7],
          [30, 6, 8],
          [-8, 30, 7],
          [-34, 14, 6],
        ].map(([x, y, r], i) => (
          <g key={i}>
            <circle cx={x + 1} cy={y + 1.5} r={r} fill="#C9DFF1" />
            <circle cx={x} cy={y} r={r} fill={WHITE} />
          </g>
        ))}
      </g>
      <circle r={50} fill={`url(#${id}-sh)`} />
      <circle r={49} fill="none" stroke={CREAM_DK} strokeWidth={1.4} opacity={0.6} />
    </svg>
  );
}

/* ------------------------------------------------------------- spool */
export function Spool({ r = 20, col = GREEN, dk = GREEN_DK, lt = GREEN_LT }: { r?: number; col?: string; dk?: string; lt?: string }) {
  return (
    <g>
      <circle r={r} fill={CREAM} stroke={CREAM_DK} strokeWidth={r * 0.08} />
      <circle r={r * 0.74} fill={col} />
      {[0, 1, 2].map((i) => (
        <path key={i} d={`M${f1(-r * 0.72)} 0 A${f1(r * 0.72)} ${f1(r * (0.25 + i * 0.2))} 0 0 1 ${f1(r * 0.72)} 0`} transform={`rotate(${i * 50})`} fill="none" stroke={lt} strokeWidth={r * 0.08} />
      ))}
      <circle r={r * 0.74} fill="none" stroke={dk} strokeWidth={r * 0.06} />
      <circle r={r * 0.28} fill={CREAM} />
      <circle r={r * 0.1} fill={dk} />
      <circle r={r * 0.88} fill="none" stroke={WHITE} strokeWidth={Math.max(1, r * 0.05)} strokeDasharray={`${f1(r * 0.14)} ${f1(r * 0.1)}`} opacity={0.7} />
    </g>
  );
}

/* ------------------------------------------------------------ small art */
export function PrinterArt({ x = 0, y = 0, s = 1, old }: { x?: number; y?: number; s?: number; old?: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <rect x={-22} y={-24} width={38} height={44} rx={4} fill={old ? '#D8D0C2' : CREAM} stroke={CREAM_DK} strokeWidth={1.5} />
      <rect x={-22} y={-24} width={38} height={8} rx={3} fill={old ? '#8F8A84' : GREEN} />
      <rect x={-17} y={-12} width={28} height={22} rx={2} fill="#4A3A36" />
      <rect x={-8} y={-10} width={10} height={5} fill={MUSTARD} />
      <path d="M-3 -5 V1" stroke={MUSTARD} strokeWidth={2} />
      <rect x={-13} y={3} width={20} height={4} rx={1.5} fill={old ? '#9C8F86' : BERRY} />
    </g>
  );
}
export function VanArt() {
  return (
    <g>
      <rect x={-12} y={-20} width={41} height={30} rx={3} fill={CREAM} stroke={CREAM_DK} strokeWidth={1.5} />
      <rect x={-12} y={-3} width={41} height={5} fill={BERRY} />
      <path d="M-11 -12 L-24 -12 L-32 -1 L-32 10 L-11 10 Z" fill={BERRY} stroke={BERRY_DK} strokeWidth={1.5} strokeLinejoin="round" />
      <path d="M-14 -9 L-23 -9 L-28 -2 L-14 -2 Z" fill={SKY_LT} />
      <path d="M-12 -24 Q8 -30 28 -24 L28 -20 L-12 -20Z" fill={WHITE} />
      {[-21, 18].map((wx) => (
        <g key={wx} transform={`translate(${wx} 11)`}>
          <circle r={7.5} fill={INK} />
          <circle r={3.2} fill={CREAM} />
        </g>
      ))}
    </g>
  );
}
export function HouseArt({ glow = 0.45 }: { glow?: number | string }) {
  return (
    <g>
      <rect x={6} y={-40} width={6} height={12} fill={BERRY_DK} />
      <rect x={-13} y={-24} width={26} height={24} rx={2} fill={CREAM} stroke={CREAM_DK} strokeWidth={1.5} />
      <path d="M-18 -22 L0 -39 L18 -22 Z" fill={BERRY} stroke={BERRY_DK} strokeWidth={1.5} strokeLinejoin="round" />
      <path d="M-19 -21 L0 -40 L19 -21 L15 -20 Q10 -25 5 -21 Q0 -26 -5 -21 Q-10 -26 -15 -20 Z" fill={WHITE} />
      <rect x={-4} y={-12} width={8} height={12} rx={1.5} fill={GREEN} />
      <circle cx={8} cy={-16} r={9} fill={MUSTARD_LT} style={{ opacity: glow }} />
      <rect x={5} y={-19} width={6} height={6} rx={1} fill={MUSTARD_LT} />
    </g>
  );
}
export type PerkKind = 'home' | 'noPay' | 'filament';
const ICON_BG: Record<PerkKind, [string, string]> = { home: [GREEN, GREEN_DK], noPay: [SKY_DK, '#33689A'], filament: [MUSTARD, MUSTARD_DK] };
/** The felt icon disc of a perk patch (the banner's icons, with idle loops). */
export function PerkIcon({ kind, size }: { kind: PerkKind; size: number | string }) {
  const [bg, dk] = ICON_BG[kind];
  let art: React.ReactNode;
  if (kind === 'home') {
    art = (
      <g>
        <g transform="translate(-22 21) scale(.95)">
          <HouseArt />
        </g>
        <g transform="translate(16 5) scale(.66)">
          <g className="ws-bob">
            <VanArt />
          </g>
        </g>
      </g>
    );
  } else if (kind === 'noPay') {
    art = (
      <g>
        <PrinterArt x={-10} y={-2} />
        <g transform="translate(18 16)">
          <g className="ws-flip">
            <circle r={15} fill={MUSTARD} stroke={MUSTARD_DK} strokeWidth={2} />
            <circle r={10.5} fill="none" stroke={MUSTARD_DK} strokeWidth={1.2} />
            <circle r={4.5} fill={MUSTARD_LT} stroke={MUSTARD_DK} strokeWidth={1} />
          </g>
          <circle r={17.5} fill="none" stroke={BERRY} strokeWidth={4.6} />
          <line x1={-12.4} y1={-12.4} x2={12.4} y2={12.4} stroke={BERRY} strokeWidth={4.6} strokeLinecap="round" />
        </g>
      </g>
    );
  } else {
    const inf = 'M0 0 C7 -11 20 -11 20 0 C20 11 7 11 0 0 C-7 -11 -20 -11 -20 0 C-20 11 -7 11 0 0';
    art = (
      <g>
        <g transform="translate(0 -12)">
          <g className="ws-spin">
            <Spool r={20} />
          </g>
        </g>
        <path d="M14 -6 Q30 4 10 22" fill="none" stroke={GREEN} strokeWidth={2.5} strokeLinecap="round" />
        <g transform="translate(0 24) scale(1.25 1.05)">
          <path d={inf} fill="none" stroke={BERRY} strokeWidth={4.6} strokeLinecap="round" />
          <path d={inf} fill="none" stroke={WHITE} strokeWidth={2} strokeLinecap="round" strokeDasharray="5 9" opacity={0.85} />
        </g>
      </g>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="-54 -54 108 108" style={{ width: size, height: size, flex: 'none', overflow: 'visible' }}>
      <circle cy={3.5} r={50} fill={dk} />
      <circle r={50} fill={bg} />
      <ellipse cx={-14} cy={-22} rx={26} ry={14} fill={WHITE} opacity={0.14} />
      <circle r={44} fill="none" stroke={CREAM} strokeWidth={2.4} strokeDasharray="5.5 4.5" strokeLinecap="round" opacity={0.9} />
      <g transform="scale(1.16)">{art}</g>
    </svg>
  );
}


/* ------------------------------------------------------- falling snow */
/** Falling flakes as CSS-animated spans (compositor only). Pauses with `.ws-off`. */
export function FlakeField({ n, seed, big = 0.25 }: { n: number; seed: number; big?: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const s = seed + i * 7.3;
        const size = 3 + rnd(s + 5) * 5 + (rnd(s + 9) < big ? 4 : 0);
        const dur = 7 + rnd(s + 2) * 8;
        return (
          <span
            key={i}
            className="ws-fall"
            style={{
              left: `${f1(rnd(s) * 100)}%`,
              width: size,
              height: size,
              animationDuration: `${f1(dur)}s`,
              animationDelay: `${f1(-rnd(s + 1) * dur)}s`,
              opacity: f1(0.55 + rnd(s + 3) * 0.45),
            }}
          >
            <span className="ws-sway" style={{ animationDuration: `${f1(2.5 + rnd(s + 4) * 3)}s`, animationDelay: `${f1(-rnd(s + 6) * 3)}s` }} />
          </span>
        );
      })}
    </>
  );
}
/** CSS shared by both components (falling snow, small idle loops). */
export const KIT_CSS = `
.ws-fall{position:absolute;top:0;display:block;will-change:transform;animation:ws-fall linear infinite}
.ws-sway{display:block;width:100%;height:100%;border-radius:50%;background:#fff;box-shadow:0 0 3px rgba(255,255,255,.7);animation:ws-sway ease-in-out infinite alternate}
@keyframes ws-fall{from{transform:translate3d(0,-12px,0)}to{transform:translate3d(0,var(--ws-fall,110vh),0)}}
@keyframes ws-sway{from{transform:translateX(-9px)}to{transform:translateX(9px)}}
.ws-wave{animation:ws-wave 1.6s ease-in-out infinite alternate}
@keyframes ws-wave{from{transform:rotate(-8deg)}to{transform:rotate(14deg)}}
.ws-bob{animation:ws-bob 2.4s ease-in-out infinite alternate}
@keyframes ws-bob{from{transform:translateY(0)}to{transform:translateY(-3px)}}
.ws-off .ws-fall,.ws-off .ws-sway,.ws-off .ws-wave,.ws-off .ws-bob,.ws-off .ws-anim{animation-play-state:paused}
@media (prefers-reduced-motion:reduce){.ws-fall,.ws-sway,.ws-wave,.ws-bob,.ws-anim{animation:none!important}.ws-fall{display:none}}
`;

/* ------------------------------------------------------------- fonts */
/** Cairo is the site's own font (index.html declares it); the art uses it as-is. */
export const FONT = "Cairo, ui-sans-serif, system-ui, sans-serif";
