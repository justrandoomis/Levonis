/**
 * THE DESK'S TWO PANES (DECISIONS row 390).
 *
 * From 1024 px the queue stays beside the open thread, so answering ten people
 * is ten clicks and not ten trips back and forth. Below that there is room for
 * one, and it is one at a time: the list, or the thread with its way back.
 *
 * THE KEYBOARD. The list is one Tab stop. ↑ ↓ (Home, End) move through it and
 * do NOT open anything: opening a thread marks it read for the whole team, so
 * passing over nine customers to reach the tenth must not clear nine badges.
 * Enter opens. Alt+↑ / Alt+↓ go to the previous or next thread from anywhere,
 * the box included. Esc leaves the thread and puts the focus back on its row.
 * A key already used inside the thread (a menu, the quick replies, an edit) or
 * pressed in a dialog above it never reaches this handler.
 */
import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import { edgeIndex } from '../../lib/listNav';
import { useMediaQuery } from '../../lib/useMediaQuery';

export const DESK_WIDE_QUERY = '(min-width: 1024px)';
export const useDeskWide = (): boolean => useMediaQuery(DESK_WIDE_QUERY);

/** A row of the queue: a real button the arrows can find. */
export const deskRowProps = (id: string, current: boolean, tabStop: boolean) => ({
  'data-desk-row': id,
  'aria-current': current ? ('true' as const) : undefined,
  tabIndex: tabStop ? 0 : -1,
});

const rowsOf = (root: HTMLElement | null) => Array.from(root?.querySelectorAll<HTMLElement>('[data-desk-row]') ?? []);

export default function DeskSplit({
  wide,
  openId,
  order,
  onOpen,
  onBack,
  list,
  thread,
  empty,
}: {
  wide: boolean;
  openId: string | null;
  /** The ids as they are on screen: what «next» and «previous» mean. */
  order: readonly string[];
  onOpen: (id: string) => void;
  onBack: () => void;
  list: React.ReactNode;
  thread: React.ReactNode;
  /** What the second pane says before a thread is chosen. */
  empty: string;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const returnTo = useRef<string | null>(null);

  const focusRow = useCallback((id: string | null) => {
    const rows = rowsOf(rootRef.current);
    const row = rows.find((r) => r.dataset.deskRow === id) ?? rows[0];
    row?.focus({ preventScroll: false });
  }, []);

  // After Esc or «رجوع», the focus is on the row the person came from.
  useEffect(() => {
    if (openId || !returnTo.current) return;
    const id = returnTo.current;
    returnTo.current = null;
    focusRow(id);
  }, [openId, focusRow]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // React sends a portal's events here too; a dialog's keys are its own.
    if (e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(target)) return;
    const vertical = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (e.altKey && vertical && order.length) {
      e.preventDefault();
      const at = openId ? order.indexOf(openId) : -1;
      const to = order[at < 0 ? 0 : Math.min(order.length - 1, Math.max(0, at + vertical))];
      if (to && to !== openId) onOpen(to);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape' && openId) {
      e.preventDefault();
      returnTo.current = openId;
      onBack();
      return;
    }
    const row = target.closest<HTMLElement>('[data-desk-row]');
    if (!row) return;
    const rows = rowsOf(rootRef.current);
    const at = rows.indexOf(row);
    const to =
      vertical ? Math.min(rows.length - 1, Math.max(0, at + vertical)) : e.key === 'Home' ? edgeIndex('first', rows.length) : e.key === 'End' ? edgeIndex('last', rows.length) : -1;
    if (to < 0) return;
    e.preventDefault();
    rows[to]?.focus();
  };

  if (!wide) {
    return (
      <div ref={rootRef} onKeyDown={onKeyDown} data-desk-split="one">
        {openId ? <div className="flex h-[calc(100dvh-12.5rem)] min-h-[380px] flex-col gap-2">{thread}</div> : list}
      </div>
    );
  }
  return (
    <div
      ref={rootRef}
      onKeyDown={onKeyDown}
      data-desk-split="two"
      className="grid h-[calc(100dvh-12.5rem)] min-h-[380px] gap-3"
      style={{ gridTemplateColumns: 'minmax(17rem, 22rem) minmax(0, 1fr)' }}
    >
      <div className="flex min-h-0 min-w-0 flex-col">{list}</div>
      <div className="flex min-h-0 min-w-0 flex-col gap-2">
        {openId ? thread : <div className="lv-well grid flex-1 place-items-center rounded-xl p-6 text-center text-sm text-text-muted">{empty}</div>}
      </div>
    </div>
  );
}

/** Which row Tab lands on: the open one, else the first. */
export const tabStopId = (order: readonly string[], openId: string | null): string | null =>
  openId && order.includes(openId) ? openId : (order[0] ?? null);

