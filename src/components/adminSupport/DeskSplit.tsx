/**
 * THE INBOX'S PANES (DECISIONS row 390; admin redesign, 2026-12-14).
 *
 * From 1024 px the queue stays beside the open thread, so answering ten people
 * is ten clicks and not ten trips back and forth; from 1280 px the customer
 * sits in a third column (`]` hides it). Below 1024 there is room for one: the
 * list, then the thread as a full screen of its own (a drawer on a tablet)
 * with its back arrow, and the customer as a sheet above it.
 *
 * THE HEIGHT IS THE SHELL'S, NOT A GUESS. The old desk was
 * `calc(100dvh - 12.5rem)`: right for one header, wrong for the new top and
 * bottom bars. On a wide screen the inbox fills the shell's own scrolling
 * <main> (adminKit/pages/support.css, `.adm-sup[data-fill]`), and on a phone
 * the thread is a fixed full-screen layer that follows the keyboard
 * (`useKeyboardFit`).
 *
 * THE KEYBOARD. The list is one Tab stop. ↑ ↓ (Home, End) move through it and
 * do NOT open anything: opening a thread marks it read for the whole team, so
 * passing over nine customers to reach the tenth must not clear nine badges.
 * Enter opens. Alt+↑ / Alt+↓ (and J / K) go to the previous or next thread,
 * Alt from anywhere, the box included. Esc leaves the thread and puts the
 * focus back on its row. R writes the reply, E resolves, A takes the ticket,
 * «/» searches, «]» shows or hides the customer, «?» lists them all. A key
 * already used inside the thread (a menu, the quick replies, an edit) or
 * pressed in a dialog above it never reaches these handlers.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { PanelRightClose, PanelRightOpen, UserRound } from 'lucide-react';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useLanguage } from '../../LanguageContext';
import { useKeyboardFit } from '../chat/thread/useKeyboardFit';
import { DESK_COMPOSER_CSS } from './deskComposerStyles';
import { openLayerCount } from '../ui/overlayStack';
import { IconButton } from '../ui/Button';
import { DetailPane } from '../adminKit';
import { consoleStrings } from './strings';

export const DESK_WIDE_QUERY = '(min-width: 1024px)';
export const DESK_DOCK_QUERY = '(min-width: 1280px)';
export const useDeskWide = (): boolean => useMediaQuery(DESK_WIDE_QUERY);

/** A row of the queue: a real button the arrows can find. */
export const deskRowProps = (id: string, current: boolean, tabStop: boolean) => ({
  'data-desk-row': id,
  'aria-current': current ? ('true' as const) : undefined,
  tabIndex: tabStop ? 0 : -1,
});

const rowsOf = (root: HTMLElement | null) => Array.from(root?.querySelectorAll<HTMLElement>('[data-desk-row]') ?? []);

/** What the open thread lends the keyboard: E and A. */
export interface ThreadKeys {
  resolve?: () => void;
  assign?: () => void;
}

interface Layout {
  wide: boolean;
  docked: boolean;
  ctxOpen: boolean;
  toggleCtx: () => void;
  ctxSheet: boolean;
  setCtxSheet: (open: boolean) => void;
  onBack: () => void;
  keys: React.MutableRefObject<ThreadKeys>;
}
const LayoutContext = createContext<Layout | null>(null);
const useLayout = () => useContext(LayoutContext);

const CTX_KEY = 'levo_support_ctx';
const readCtx = () => {
  try {
    return localStorage.getItem(CTX_KEY) !== '0';
  } catch {
    return true;
  }
};

const editable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

export default function DeskSplit({
  wide,
  openId,
  order,
  onOpen,
  onBack,
  list,
  thread,
  empty,
  onHelp,
}: {
  wide: boolean;
  openId: string | null;
  /** The ids as they are on screen: what «next» and «previous» mean. */
  order: readonly string[];
  onOpen: (id: string) => void;
  onBack: () => void;
  list: React.ReactNode;
  /** A `ThreadPane` (and its `ContextPane`), or null. */
  thread: React.ReactNode;
  /** What the second pane says before a thread is chosen. */
  empty: string;
  /** «?»: the shortcut sheet. */
  onHelp?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const returnTo = useRef<string | null>(null);
  const docked = useMediaQuery(DESK_DOCK_QUERY);
  const [ctxOpen, setCtxOpen] = useState(readCtx);
  const [ctxSheet, setCtxSheet] = useState(false);
  const keys = useRef<ThreadKeys>({});

  const toggleCtx = useCallback(() => {
    if (!docked) {
      setCtxSheet((v) => !v);
      return;
    }
    setCtxOpen((v) => {
      try {
        localStorage.setItem(CTX_KEY, v ? '0' : '1');
      } catch {
        /* private mode: the choice lasts this visit */
      }
      return !v;
    });
  }, [docked]);
  useEffect(() => setCtxSheet(false), [openId]);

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

  const step = useCallback(
    (by: 1 | -1) => {
      if (!order.length) return;
      const at = openId ? order.indexOf(openId) : -1;
      const to = order[at < 0 ? 0 : Math.min(order.length - 1, Math.max(0, at + by))];
      if (to && to !== openId) onOpen(to);
    },
    [order, openId, onOpen]
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // React sends a portal's events here too; a dialog's keys are its own.
    if (e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(target)) return;
    const vertical = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (e.altKey && vertical && order.length) {
      e.preventDefault();
      step(vertical);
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
      vertical ? Math.min(rows.length - 1, Math.max(0, at + vertical)) : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    rows[to]?.focus();
  };

  /**
   * THE LETTERS (J K R E A / ] ?). On the document, so they work with the
   * focus on the page itself, but never while typing, never with a modifier,
   * never under a dialog or a sheet, and only on a wide desk.
   */
  const latest = useRef({ step, toggleCtx, onHelp, openId });
  latest.current = { step, toggleCtx, onHelp, openId };
  useEffect(() => {
    if (!wide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || editable(e.target) || openLayerCount() > 0) return;
      const root = rootRef.current;
      const t = e.target as Node | null;
      if (t && t !== document.body && root && !root.contains(t) && !(t as HTMLElement).closest?.('.adm-sup')) return;
      const k = e.key.toLowerCase();
      const L = latest.current;
      const act =
        k === 'j' ? () => L.step(1)
        : k === 'k' ? () => L.step(-1)
        : k === 'r' && L.openId ? () => root?.querySelector<HTMLTextAreaElement>('[data-support-thread-input], [data-order-chat-input]')?.focus()
        : k === 'e' && keys.current.resolve ? keys.current.resolve
        : k === 'a' && keys.current.assign ? keys.current.assign
        : k === '/' ? () => root?.querySelector<HTMLInputElement>('[data-desk-search] input')?.focus()
        : k === ']' && L.openId ? L.toggleCtx
        : e.key === '?' && L.onHelp ? L.onHelp
        : null;
      if (!act) return;
      e.preventDefault();
      act();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [wide]);

  const layout = useMemo<Layout>(
    () => ({ wide, docked, ctxOpen, toggleCtx, ctxSheet, setCtxSheet, onBack, keys }),
    [wide, docked, ctxOpen, toggleCtx, ctxSheet, onBack]
  );
  const threeColumns = wide && docked && ctxOpen && !!openId;

  return (
    <LayoutContext.Provider value={layout}>
      {openId && <style>{DESK_COMPOSER_CSS}</style>}
      <div ref={rootRef} onKeyDown={onKeyDown} data-desk-split={wide ? 'two' : 'one'} className="adm-sup-split" data-ctx={threeColumns || undefined}>
        <div className="adm-sup-list">{list}</div>
        {wide && !openId ? (
          <div className="adm-pane adm-pane-empty adm-sup-pane">
            <p className="adm-muted">{empty}</p>
          </div>
        ) : (
          thread
        )}
      </div>
    </LayoutContext.Provider>
  );
}

/** Which row Tab lands on: the open one, else the first. */
export const tabStopId = (order: readonly string[], openId: string | null): string | null =>
  openId && order.includes(openId) ? openId : (order[0] ?? null);

/** The open thread lends E and A to the keyboard while it is open. */
export function useThreadKeys(k: ThreadKeys): void {
  const layout = useLayout();
  const latest = useRef(k);
  latest.current = k;
  const hasResolve = !!k.resolve;
  const hasAssign = !!k.assign;
  useEffect(() => {
    if (!layout) return;
    const ref = layout.keys;
    ref.current = {
      resolve: hasResolve ? () => latest.current.resolve?.() : undefined,
      assign: hasAssign ? () => latest.current.assign?.() : undefined,
    };
    return () => {
      ref.current = {};
    };
  }, [layout, hasResolve, hasAssign]);
}

/** The button that shows the customer (a column, or a sheet on a narrower screen). */
export function ContextToggle() {
  const layout = useLayout();
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  if (!layout) return null;
  const shown = layout.docked && layout.wide ? layout.ctxOpen : layout.ctxSheet;
  const Icon = layout.docked && layout.wide ? (shown ? PanelRightClose : PanelRightOpen) : UserRound;
  return (
    <IconButton
      variant="ghost"
      onClick={layout.toggleCtx}
      aria-pressed={shown}
      label={shown ? cs.contextHide : cs.contextShow}
      title={`${shown ? cs.contextHide : cs.contextShow} ( ] )`}
      data-context-toggle
      icon={<Icon className="h-4 w-4 rtl:-scale-x-100" aria-hidden />}
    />
  );
}

/**
 * THE THREAD'S PANE: beside the list on a wide screen, a full screen (a
 * drawer on a tablet) below it, with the same title and actions.
 */
export function ThreadPane({
  title,
  subtitle,
  actions,
  label,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  /** The pane's accessible name when `title` is not plain text. */
  label?: string;
  children: React.ReactNode;
}) {
  const layout = useLayout();
  const inner = useRef<HTMLDivElement | null>(null);
  // The phone's keyboard: the full-screen pane takes the visible part.
  const pane = useMemo(
    () => ({
      get current() {
        return inner.current?.closest<HTMLElement>('.adm-full > .adm-sup-pane, .adm-drawer > .adm-sup-pane') ?? null;
      },
    }),
    []
  );
  useKeyboardFit(pane as React.RefObject<HTMLElement | null>);
  if (!layout || layout.wide) {
    return (
      <section className="adm-pane adm-sup-pane" aria-label={label} data-support-thread-pane>
        <header className="adm-pane-h adm-sup-pane-h">
          <div className="adm-grow">
            <h2>{title}</h2>
            {subtitle != null && <div className="adm-sup-sub">{subtitle}</div>}
          </div>
          {actions}
        </header>
        <div className="adm-sup-body" ref={inner}>
          {children}
        </div>
      </section>
    );
  }
  return (
    <DetailPane open onClose={layout.onBack} title={title} subtitle={subtitle} actions={actions} label={label} flush fill className="adm-sup-pane">
      <div className="adm-sup-body" ref={inner}>
        {children}
      </div>
    </DetailPane>
  );
}

/** The customer column (≥ 1280 px, while shown), or the sheet the toggle opens. */
export function ContextPane({ title, children }: { title: string; children: React.ReactNode }) {
  const layout = useLayout();
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  if (!layout) return null;
  if (layout.wide && layout.docked) {
    if (!layout.ctxOpen) return null;
    return (
      <aside className="adm-pane adm-sup-side" aria-label={title} data-support-context-pane>
        <header className="adm-pane-h">
          <h2>{title}</h2>
          <IconButton variant="ghost" onClick={layout.toggleCtx} label={cs.contextHide} title={`${cs.contextHide} ( ] )`} icon={<PanelRightClose className="h-4 w-4 rtl:-scale-x-100" aria-hidden />} />
        </header>
        <div className="adm-pane-b">{children}</div>
      </aside>
    );
  }
  return (
    <DetailPane open={layout.ctxSheet} onClose={() => layout.setCtxSheet(false)} title={title} className="adm-sup-sheet">
      {children}
    </DetailPane>
  );
}
