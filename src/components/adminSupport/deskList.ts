/**
 * THE QUEUE'S ORDER, AND WHEN IT MAY CHANGE (DECISIONS row 390).
 *
 * The desk is live: five customers can write while a person is moving the
 * mouse to a row. A list that re-sorts at that moment puts another customer
 * under the pointer, and the wrong thread is opened (and marked read). So the
 * order is HELD while somebody is about to choose, and only the order: counts,
 * previews and names inside the rows keep updating.
 *
 *   • a mouse over the list holds it for as long as it is there;
 *   • a finger holds it while it touches and for a moment after a scroll;
 *   • a key pressed in the list holds it for a few seconds.
 *
 * What arrived meanwhile is said above the list («رسائل جديدة»), and one press
 * — or leaving the list — puts the waiting people back on top.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';

export interface DeskRow {
  id: string;
}

/**
 * The rows to draw. Held: the ids already shown, where they are, each with its
 * newest data — including a row the answer no longer holds, because removing
 * it would move every row under it. `news` counts the rows that are waiting
 * and not yet where they belong: new ones, and ones that would rise.
 */
export function heldRows<T extends DeskRow>(
  shown: readonly T[],
  next: readonly T[],
  held: boolean,
  waits: (row: T) => boolean
): { rows: readonly T[]; news: number } {
  if (!held || !shown.length) return { rows: next, news: 0 };
  const fresh = new Map(next.map((r) => [r.id, r]));
  const at = new Map(shown.map((r, i) => [r.id, i]));
  const rows = shown.map((r) => fresh.get(r.id) ?? r);
  let news = 0;
  next.forEach((r, i) => {
    if (!waits(r)) return;
    const was = at.get(r.id);
    if (was === undefined || (i < was && !waits(shown[was]))) news += 1;
  });
  return { rows, news };
}

/** Waiting first, and otherwise the order the server gave: its priority and age rules stand. */
export function waitingFirst<T>(rows: readonly T[], waits: (row: T) => boolean): T[] {
  return [...rows.filter(waits), ...rows.filter((r) => !waits(r))];
}

const KEY_HOLD_MS = 4_000;
const TOUCH_HOLD_MS = 1_200;

export function useDeskOrder<T extends DeskRow>(next: readonly T[], waits: (row: T) => boolean) {
  const [held, setHeld] = useState(false);
  const inside = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shown = useRef<readonly T[]>(next);
  const waitsRef = useRef(waits);
  waitsRef.current = waits;

  const release = useCallback(() => {
    clearTimeout(timer.current);
    setHeld(false);
  }, []);
  const holdFor = useCallback((ms: number) => {
    setHeld(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!inside.current) setHeld(false);
    }, ms);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const view = useMemo(() => heldRows(shown.current, next, held, waitsRef.current), [next, held]);
  useEffect(() => {
    // While held, what was FIRST shown stays the reference: «would rise» is
    // measured against the order on screen, with the data it had then.
    if (!held) shown.current = view.rows;
  }, [view, held]);

  const handlers = {
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      inside.current = true;
      setHeld(true);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      inside.current = false;
      release();
    },
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') holdFor(TOUCH_HOLD_MS);
    },
    onScroll: () => holdFor(TOUCH_HOLD_MS),
    onKeyDownCapture: () => holdFor(KEY_HOLD_MS),
  };
  return { ...view, release, handlers };
}
