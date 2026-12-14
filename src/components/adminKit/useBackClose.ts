/**
 * THE PHONE'S BACK BUTTON CLOSES WHAT IS OPEN FIRST.
 *
 * `useBackClose(open, onClose)`: while `open`, one history entry (same URL)
 * stands for the open sheet, drawer or full-screen detail. The back button or
 * the back swipe pops it and calls `onClose` — the topmost open thing first —
 * instead of leaving the admin. Closed any other way (its X, Escape, a choice
 * inside it), the entry it pushed is taken back off, so the history is what it
 * was before it opened.
 *
 * The URL never changes here: the admin keeps its tab in `?tab=` with
 * replaceState, and src/pages/Admin.tsx writes it again after any pop.
 * React's StrictMode runs an effect twice in development; the second run
 * keeps the first entry instead of pushing a second one.
 */
import { useEffect, useRef } from 'react';

interface Entry {
  id: number;
  close: () => void;
  leaving: boolean;
}

const stack: Entry[] = [];
let seq = 0;
let ignorePops = 0;
let listening = false;

function onPop() {
  if (ignorePops > 0) {
    ignorePops -= 1;
    return;
  }
  const top = stack.pop();
  top?.close();
}

function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('popstate', onPop);
}

function markOf(state: unknown): number | undefined {
  const v = (state as { admBack?: unknown } | null)?.admBack;
  return typeof v === 'number' ? v : undefined;
}

export function useBackClose(open: boolean, onClose: () => void): void {
  const latest = useRef(onClose);
  const entryRef = useRef<Entry | null>(null);
  useEffect(() => {
    latest.current = onClose;
  });
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    let entry = entryRef.current;
    if (entry && entry.leaving) {
      entry.leaving = false;
    } else {
      seq += 1;
      entry = { id: seq, close: () => latest.current(), leaving: false };
      entryRef.current = entry;
      const base = (window.history.state ?? {}) as Record<string, unknown>;
      window.history.pushState({ ...base, admBack: entry.id }, '');
      stack.push(entry);
      listen();
    }
    const mine = entry;
    return () => {
      mine.leaving = true;
      queueMicrotask(() => {
        if (!mine.leaving) return;
        if (entryRef.current === mine) entryRef.current = null;
        const at = stack.indexOf(mine);
        if (at < 0) return; // closed by the back button: its entry is already gone
        stack.splice(at, 1);
        if (markOf(window.history.state) === mine.id) {
          ignorePops += 1;
          window.history.back();
        }
      });
    };
  }, [open]);
}
