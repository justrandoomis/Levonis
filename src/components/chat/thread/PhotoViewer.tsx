/**
 * THE CONVERSATION'S PICTURES, WHOLE, IN THE PAGE: swipe between them, pinch
 * or double tap to look closer (a serial number cannot be read off a bubble),
 * pull down to close, and a real download. Arrow keys, Home, End and Escape do
 * the same without a finger. Loaded on the first picture opened.
 *
 * The picture is moved directly, not through React: it follows the fingers
 * every frame, and a picture still gliding back can be caught where it is.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Overlay } from '../../ui/Overlay';
import { clockText, dayText } from '../../../lib/chatThread';
import { CloseIcon, DownloadIcon, NextIcon } from './icons';
import type { ChatWords } from './words';

export interface ViewerPhoto {
  key: string;
  url: string;
  /** The stored file, for the download; a picture still on its way has none. */
  stored: string | null;
  at: string;
  from: string;
  caption: string;
}

const STEP = 50;
const MAX = 4;
const CLOSER = 3;

/** +1 is the newer picture. A finger moving towards the reading start brings it, as a page turns. */
export function viewerStep(dx: number, rtl: boolean): -1 | 0 | 1 {
  if (Math.abs(dx) < STEP) return 0;
  return (rtl ? dx > 0 : dx < 0) ? 1 : -1;
}

/** How far a picture `zoom` times its size may be moved before its edge leaves the screen's. */
export function panLimit(shown: number, box: number, zoom: number): number {
  return Math.max(0, (shown * zoom - box) / 2);
}

export default function PhotoViewer({ photos, start, onClose, lang, w }: { photos: ViewerPhoto[]; start: string; onClose: () => void; lang: string; w: ChatWords }) {
  const rtl = lang !== 'en';
  const [key, setKey] = useState(start);
  const [broken, setBroken] = useState(false);
  const at = Math.max(0, photos.findIndex((p) => p.key === key));
  const photo = photos[at];
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const view = useRef({ x: 0, y: 0, z: 1 });
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const grip = useRef<{ x: number; y: number; z: number; cx: number; cy: number; gap: number; moved: boolean; t: number } | null>(null);
  const tap = useRef({ t: 0, x: 0, y: 0 });

  const paint = (glide: boolean) => {
    const el = img.current;
    if (!el) return;
    const { x, y, z } = view.current;
    el.style.transition = glide && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'transform .26s cubic-bezier(.2,.8,.2,1)' : 'none';
    el.style.transform = `translate3d(${x}px,${y}px,0) scale(${z})`;
    // Pulled down, the picture lets the page behind it through.
    if (stage.current) stage.current.style.opacity = z === 1 && y > 0 ? String(Math.max(0.4, 1 - y / 500)) : '';
  };
  const settle = () => {
    const el = img.current;
    const box = stage.current;
    const v = view.current;
    v.z = Math.min(MAX, Math.max(1, v.z));
    if (el && box) {
      const lx = panLimit(el.offsetWidth, box.clientWidth, v.z);
      const ly = panLimit(el.offsetHeight, box.clientHeight, v.z);
      v.x = v.z === 1 ? 0 : Math.max(-lx, Math.min(lx, v.x));
      v.y = v.z === 1 ? 0 : Math.max(-ly, Math.min(ly, v.y));
    }
    paint(true);
  };
  const go = (step: number) => {
    const next = photos[at + step];
    if (next) setKey(next.key);
    else settle();
  };
  /** Closer to the point under the finger, or back to whole. */
  const toggle = (cx: number, cy: number) => {
    const box = stage.current!.getBoundingClientRect();
    const v = view.current;
    if (v.z > 1) Object.assign(v, { x: 0, y: 0, z: 1 });
    else Object.assign(v, { z: CLOSER, x: (box.left + box.width / 2 - cx) * (CLOSER - 1), y: (box.top + box.height / 2 - cy) * (CLOSER - 1) });
    settle();
  };

  useLayoutEffect(() => {
    view.current = { x: 0, y: 0, z: 1 };
    fingers.current.clear();
    grip.current = null;
    setBroken(false);
    paint(false);
  }, [key]);

  // The pictures beside this one are there before the swipe.
  useEffect(() => {
    for (const p of [photos[at - 1], photos[at + 1]]) if (p) new Image().src = p.url;
  }, [photos, at]);

  // A wheel zooms around the pointer; React listens passively, and the page must not scroll instead.
  useEffect(() => {
    const box = stage.current;
    if (!box) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = box.getBoundingClientRect();
      const v = view.current;
      const z = Math.min(MAX, Math.max(1, v.z * Math.exp(-e.deltaY / 300)));
      const k = z / v.z;
      const px = e.clientX - r.left - r.width / 2;
      const py = e.clientY - r.top - r.height / 2;
      Object.assign(v, { z, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
      settle();
    };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
    // `settle` reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pointer = useRef('');
  const hold = () => {
    const pts = [...fingers.current.values()];
    if (!pts.length) {
      grip.current = null;
      return;
    }
    const [a, b = a] = pts;
    const v = view.current;
    grip.current = { ...v, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, gap: Math.hypot(a.x - b.x, a.y - b.y), moved: grip.current?.moved ?? false, t: performance.now() };
  };
  const down = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest('button, a')) return;
    pointer.current = e.pointerType;
    e.currentTarget.setPointerCapture(e.pointerId);
    // Caught in flight: it goes on from where it is on the screen.
    if (img.current && !fingers.current.size) {
      const m = new DOMMatrixReadOnly(getComputedStyle(img.current).transform);
      Object.assign(view.current, { x: m.m41, y: m.m42, z: m.a || 1 });
    }
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 1) grip.current = null;
    hold();
  };
  const move = (e: ReactPointerEvent) => {
    const g = grip.current;
    if (!g || !fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b = a] = [...fingers.current.values()];
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    if (Math.hypot(cx - g.cx, cy - g.cy) > 8 || fingers.current.size > 1) g.moved = true;
    if (!g.moved) return;
    const v = view.current;
    if (fingers.current.size > 1 && g.gap > 0) {
      const box = stage.current!.getBoundingClientRect();
      const z = Math.min(MAX * 1.2, Math.max(0.8, g.z * (Math.hypot(a.x - b.x, a.y - b.y) / g.gap)));
      const ox = g.cx - box.left - box.width / 2;
      const oy = g.cy - box.top - box.height / 2;
      Object.assign(v, { z, x: ox - (ox - g.x) * (z / g.z) + (cx - g.cx), y: oy - (oy - g.y) * (z / g.z) + (cy - g.cy) });
    } else if (g.z > 1) {
      Object.assign(v, { x: g.x + cx - g.cx, y: g.y + cy - g.cy });
    } else {
      // Whole: one direction at a time, sideways to the next picture or down to close.
      const dx = cx - g.cx;
      const dy = cy - g.cy;
      const side = Math.abs(dx) > Math.abs(dy);
      const alone = side && !photos[at + (viewerStep(Math.sign(dx) * STEP, rtl) || 0)];
      Object.assign(v, side ? { x: alone ? dx / 3 : dx, y: 0 } : { x: 0, y: dy > 0 ? dy : dy / 4 });
    }
    paint(false);
  };
  const up = (e: ReactPointerEvent) => {
    if (!fingers.current.delete(e.pointerId)) return;
    const g = grip.current;
    if (!g) return;
    if (fingers.current.size) {
      hold();
      return;
    }
    grip.current = null;
    const v = view.current;
    if (!g.moved) {
      const now = performance.now();
      if (e.pointerType !== 'mouse' && now - tap.current.t < 300 && Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) < 30) {
        tap.current.t = 0;
        toggle(e.clientX, e.clientY);
      } else tap.current = { t: now, x: e.clientX, y: e.clientY };
      return;
    }
    if (v.z === 1) {
      const step = viewerStep(v.x, rtl);
      if (step) return go(step);
      if (v.y > STEP) return onClose();
    }
    settle();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
    if (step) go(step);
    else if (e.key === 'Home') setKey(photos[0].key);
    else if (e.key === 'End') setKey(photos[photos.length - 1].key);
    else return;
    e.preventDefault();
  };

  if (!photo) return null;
  const round = { width: 44, height: 44, display: 'grid', placeItems: 'center', borderRadius: 99, color: '#fff', background: 'rgb(0 0 0/.45)', flex: 'none' } as const;
  const side = (step: 1 | -1) => {
    const right = (step === 1) !== rtl;
    return photos[at + step] ? (
      <button type="button" aria-label={step === 1 ? w.next : w.previous} onClick={() => go(step)} style={{ ...round, position: 'absolute', top: '50%', marginTop: -22, [right ? 'right' : 'left']: 12, transform: right ? undefined : 'scaleX(-1)' }}>
        <NextIcon />
      </button>
    ) : null;
  };
  return (
    <Overlay open onClose={onClose} label={w.photos} placement="center" solid className="!p-0" panelClassName="flex h-[100dvh] w-full !rounded-none bg-canvas text-text-primary" testId="chat-photo-viewer">
      <div dir={rtl ? 'rtl' : 'ltr'} onKeyDown={onKeyDown} style={{ position: 'relative', width: '100%', height: '100%', background: '#000', color: '#fff', overflow: 'hidden' }}>
        <div
          ref={stage}
          data-viewer-stage
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          // The browser makes a double click of two taps too, and those are counted in `up`.
          onDoubleClick={(e) => pointer.current === 'mouse' && toggle(e.clientX, e.clientY)}
          style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', touchAction: 'none' }}
        >
          {broken ? (
            <p>{w.photoBroken}</p>
          ) : (
            <img
              key={photo.key}
              ref={img}
              src={photo.url}
              alt={photo.caption || `${w.photo} · ${photo.from}`}
              referrerPolicy="no-referrer"
              draggable={false}
              onError={() => setBroken(true)}
              style={{ maxWidth: '100vw', maxHeight: '100dvh', objectFit: 'contain', userSelect: 'none' }}
            />
          )}
        </div>
        <div style={{ position: 'absolute', insetInline: 0, top: 0, display: 'flex', alignItems: 'center', gap: 10, padding: 'max(10px,env(safe-area-inset-top)) 12px 10px', pointerEvents: 'none' }}>
          <button type="button" aria-label={w.close} onClick={onClose} style={{ ...round, pointerEvents: 'auto' }}><CloseIcon size={22} /></button>
          <p aria-live="polite" style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: '18px', textShadow: '0 1px 3px #000' }}>
            <b dir="auto" style={{ display: 'block' }}>{photo.from}</b>
            {dayText(photo.at, lang)} · {clockText(photo.at, lang)}
            {photos.length > 1 && <> · <bdi dir="ltr">{at + 1} / {photos.length}</bdi></>}
          </p>
          {photo.stored && (
            <a href={photo.stored} download aria-label={w.download} style={{ ...round, pointerEvents: 'auto' }}><DownloadIcon size={20} /></a>
          )}
        </div>
        {side(-1)}
        {side(1)}
        {photo.caption && (
          <p dir="auto" style={{ position: 'absolute', insetInline: 0, bottom: 0, maxHeight: '30%', overflow: 'auto', padding: '12px 16px max(14px,env(safe-area-inset-bottom))', background: 'rgb(0 0 0/.55)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 14 }}>
            {photo.caption}
          </p>
        )}
      </div>
    </Overlay>
  );
}
