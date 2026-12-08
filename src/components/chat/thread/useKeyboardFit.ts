/**
 * THE CONVERSATION ABOVE THE PHONE'S KEYBOARD. Neither iOS nor Android makes
 * the page shorter when the keyboard opens; they cover its lower half, and iOS
 * also slides the page up. While a field of this screen has the focus and the
 * visible part is clearly shorter than the page, the screen takes exactly the
 * visible part: the header stays at the top and the composer on the keyboard.
 */
import { useEffect, type RefObject } from 'react';

/** The visible height to take, or null when there is no keyboard (or the reader has zoomed in, which looks the same). */
export function keyboardFit(page: number, v: { height: number; offsetTop: number; scale: number }): { height: number; top: number } | null {
  if (v.scale > 1.05 || page - v.height < 120) return null;
  return { height: Math.round(v.height), top: Math.max(0, Math.round(v.offsetTop)) };
}

export function useKeyboardFit(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      const typing = el.contains(document.activeElement) && !!document.activeElement?.matches('textarea, input');
      const to = typing ? keyboardFit(document.documentElement.clientHeight, view) : null;
      el.toggleAttribute('data-keys', !!to);
      el.style.height = to ? `${to.height}px` : '';
      el.style.transform = to?.top ? `translateY(${to.top}px)` : '';
    };
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    view.addEventListener('resize', ask);
    view.addEventListener('scroll', ask);
    document.addEventListener('focusin', ask);
    document.addEventListener('focusout', ask);
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener('resize', ask);
      view.removeEventListener('scroll', ask);
      document.removeEventListener('focusin', ask);
      document.removeEventListener('focusout', ask);
    };
  }, [ref]);
}
