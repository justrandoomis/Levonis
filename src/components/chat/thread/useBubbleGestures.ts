/**
 * THE BUBBLES UNDER A FINGER (DECISIONS row 390), listened to once for the
 * whole list:
 *
 *   swipe       one direction for every bubble, against the reading direction
 *               (right in Arabic and Sorani, left in English). It commits at
 *               48 px and stops at 64. The screen's own edges belong to the
 *               phone's «back».
 *   long press  350 ms, given up after 10 px of movement.
 *   double tap  200 ms. Nothing waits for it: a bubble has no single tap, and
 *               a link, a picture or a button answers at once.
 *
 * A vertical movement is always the scroller's (`touch-action: pan-y`).
 */
import { useEffect, useRef, type RefObject } from 'react';

export const SWIPE_COMMIT = 48;
export const SWIPE_MAX = 64;
const EDGE = 24;
const HOLD_MS = 350;
const DOUBLE_MS = 200;

/** 1:1 to the commit point, then slower to the stop. `d` is the distance in the right direction. */
export function swipeOffset(d: number): number {
  if (d <= 0) return 0;
  if (d <= SWIPE_COMMIT) return d;
  return Math.min(SWIPE_MAX, SWIPE_COMMIT + (d - SWIPE_COMMIT) * 0.35);
}

export interface BubbleGestures {
  canReply: (key: string) => boolean;
  onReply: (key: string) => void;
  onMenu: (key: string, touch: boolean) => void;
  onDoubleTap: (key: string) => void;
}

const buzz = () => {
  try {
    navigator.vibrate?.(8);
  } catch {
    /* no vibration here */
  }
};

export function useBubbleGestures(list: RefObject<HTMLElement | null>, rtl: boolean, handlers: BubbleGestures): void {
  const h = useRef(handlers);
  h.current = handlers;
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const sign = rtl ? 1 : -1;
    let hold: ReturnType<typeof setTimeout> | undefined;
    let press: { id: number; x: number; y: number; key: string; bub: HTMLElement; icon: HTMLElement | null; mode: 'press' | 'swipe' | 'none'; mayswipe: boolean; past: boolean } | null = null;
    let swallow = 0;
    let tap = { key: '', at: 0 };

    const end = () => {
      clearTimeout(hold);
      if (press?.mode === 'swipe') {
        press.bub.removeAttribute('data-drag');
        press.bub.style.transform = '';
        if (press.icon) press.icon.style.cssText = '';
      }
      press = null;
    };

    const down = (e: PointerEvent) => {
      end();
      const t = e.target as Element;
      const bub = t.closest<HTMLElement>('.lvc-bub');
      const row = t.closest<HTMLElement>('[data-line]');
      if (!bub || !row || e.pointerType === 'mouse' || !e.isPrimary) return;
      const key = row.dataset.line!;
      const own = !!t.closest('input, video, [data-no-swipe]');
      const atEdge = e.clientX < EDGE || e.clientX > window.innerWidth - EDGE;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, key, bub, icon: row.querySelector('.lvc-swipe'), mode: 'press', mayswipe: !own && !atEdge && h.current.canReply(key), past: false };
      if (own) return;
      hold = setTimeout(() => {
        if (press?.mode !== 'press') return;
        press.mode = 'none';
        swallow = performance.now();
        buzz();
        h.current.onMenu(key, true);
      }, HOLD_MS);
    };

    const move = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id || press.mode === 'none') return;
      const dx = (e.clientX - press.x) * sign;
      const dy = Math.abs(e.clientY - press.y);
      if (press.mode === 'press') {
        if (Math.abs(dx) > 10 || dy > 10) clearTimeout(hold);
        if (dy > 20 || dx < -10) {
          press.mode = 'none';
          return;
        }
        if (dx <= 10 || dx < dy * 1.5) return;
        if (!press.mayswipe) {
          press.mode = 'none';
          return;
        }
        press.mode = 'swipe';
        press.x = e.clientX; // from here it is glued to the finger, with no jump of the first 10 px
        press.bub.setAttribute('data-drag', '');
        press.bub.setPointerCapture(e.pointerId);
        return;
      }
      const off = swipeOffset(dx);
      press.bub.style.transform = off ? `translateX(${off * sign}px)` : '';
      const past = off >= SWIPE_COMMIT;
      if (past && !press.past) buzz();
      press.past = past;
      if (press.icon) press.icon.style.cssText = `opacity:${Math.min(1, off / SWIPE_COMMIT)};transform:scale(${past ? 1 : 0.7 + 0.2 * (off / SWIPE_COMMIT)})`;
    };

    const up = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      const { mode, past, key } = press;
      const still = mode === 'press' && Math.abs(e.clientX - press.x) <= 10 && Math.abs(e.clientY - press.y) <= 10;
      end();
      if (mode === 'swipe') {
        swallow = performance.now();
        if (past) h.current.onReply(key);
        return;
      }
      if (!still || (e.target as Element).closest('a, button, input, video')) {
        tap = { key: '', at: 0 };
        return;
      }
      const now = performance.now();
      if (tap.key === key && now - tap.at <= DOUBLE_MS) {
        tap = { key: '', at: 0 };
        buzz();
        h.current.onDoubleTap(key);
      } else tap = { key, at: now };
    };

    /** The tap that ends a hold or a swipe must not also open the link it ended on. */
    const click = (e: MouseEvent) => {
      if (swallow && performance.now() - swallow < 700) {
        e.preventDefault();
        e.stopPropagation();
      }
      swallow = 0;
    };

    const context = (e: MouseEvent) => {
      const t = e.target as Element;
      const row = t.closest<HTMLElement>('[data-line]');
      if (!t.closest('.lvc-bub') || !row) return;
      const touch = (e as PointerEvent).pointerType === 'touch';
      // A mouse keeps the browser's own menu on a link, on selected text, and with Shift.
      if (!touch && (e.shiftKey || t.closest('a, input, video') || !window.getSelection()?.isCollapsed)) return;
      e.preventDefault();
      if (touch) return; // the hold above has opened it
      h.current.onMenu(row.dataset.line!, false);
    };

    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', end);
    root.addEventListener('click', click, true);
    root.addEventListener('contextmenu', context);
    return () => {
      end();
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', end);
      root.removeEventListener('click', click, true);
      root.removeEventListener('contextmenu', context);
    };
  }, [list, rtl]);
}
