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
  if (v.scale > 1.05 || v.height <= 0 || page - v.height < 120) return null;
  return { height: Math.round(v.height), top: Math.max(0, Math.round(v.offsetTop)) };
}

export function useKeyboardFit(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    let frame = 0;
    let settle = 0;
    let fitted: HTMLElement | null = null;
    const reset = () => {
      if (!fitted) return;
      fitted.removeAttribute('data-keys');
      fitted.style.height = '';
      fitted.style.transform = '';
      fitted = null;
    };
    const fit = () => {
      frame = 0;
      const el = ref.current;
      if (el !== fitted) reset();
      if (!el) return;
      // Safari can blur a field before the keyboard slides away. Keep the
      // current fit while moving between search, actions and the reply.
      const typing = el.contains(document.activeElement) && !!document.activeElement?.matches('textarea, input');
      const page = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const to = typing || fitted ? keyboardFit(page, view) : null;
      if (!to) return reset();
      fitted = el;
      el.toggleAttribute('data-keys', true);
      el.style.height = `${to.height}px`;
      el.style.transform = to?.top ? `translateY(${to.top}px)` : '';
    };
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    // iOS sometimes reports the final offset only after the focus animation.
    const onFocus = () => {
      ask();
      window.clearTimeout(settle);
      settle = window.setTimeout(ask, 400);
    };
    fit();
    window.addEventListener('resize', ask);
    view.addEventListener('resize', ask);
    view.addEventListener('scroll', ask);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onFocus);
    return () => {
      window.clearTimeout(settle);
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', ask);
      reset();
      view.removeEventListener('resize', ask);
      view.removeEventListener('scroll', ask);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onFocus);
    };
  }, [ref]);
}
