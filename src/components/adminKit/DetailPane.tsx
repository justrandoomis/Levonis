/**
 * DETAILPANE + SPLITVIEW — master / detail, one component for three screens.
 *
 *   ≥ 1280 px (≥ 1024 in an inbox): the pane sits BESIDE the list, docked
 *     in the SplitView's second column and sticky while the list scrolls.
 *   768 – 1279 px: an overlay drawer from the inline end, over a scrim.
 *   < 768 px: a full-screen page with a back arrow in its header.
 *
 * It closes on Escape, on its X / back arrow, on the scrim, and — as a
 * drawer or a full page — on the phone's back button or swipe
 * (useBackClose): the history entry it pushed is the step back.
 *
 *   <SplitView open={!!openId} list={<DataView … onRowClick={(r) => setOpenId(r.id)} activeKey={openId} />}
 *     detail={<DetailPane open={!!openId} onClose={() => setOpenId(null)} title={row?.name}>…</DetailPane>} />
 *
 * An inbox (support chat) passes `inbox`: list and conversation side by side
 * from 1024 px, and `placeholder` fills the second column while nothing is
 * open.
 */
import React, { createContext, useContext, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { acquireModalLock } from '../ui/Overlay';
import { UI_LAYERS } from '../ui/overlayLayers';
import { layerAbove, openLayerCount, pushLayer } from '../ui/overlayStack';
import { IconButton } from '../ui/Button';
import { useBackClose } from './useBackClose';
import { K, say } from './strings';

const SplitContext = createContext<{ dockAt: number } | null>(null);

export interface SplitViewProps {
  list: React.ReactNode;
  detail: React.ReactNode;
  /** A detail is open (the second column exists on a wide screen). */
  open: boolean;
  /** Inbox layout: two columns from 1024 px whether or not a detail is open. */
  inbox?: boolean;
  /** Shown in an inbox's second column while nothing is open. */
  placeholder?: React.ReactNode;
  /** Docked pane width (px), default 440. */
  paneWidth?: number;
  /** Inbox list width (px), default 360 (320 under 1280). */
  listWidth?: number;
  /**
   * What sits above a `fill` pane on the page (px, default 120: the main
   * padding and one PageHeader), so a full-height conversation ends at the
   * bottom of the screen.
   */
  fillOffset?: number;
  className?: string;
}

export function SplitView({ list, detail, open, inbox = false, placeholder, paneWidth, listWidth, fillOffset, className = '' }: SplitViewProps) {
  const dockAt = inbox ? 1024 : 1280;
  const docked = useMediaQuery(`(min-width: ${dockAt}px)`);
  const style = {
    ...(paneWidth ? { '--adm-pane': `${paneWidth}px` } : {}),
    ...(listWidth ? { '--adm-list': `${listWidth}px` } : {}),
    ...(fillOffset != null ? { '--adm-fill-offset': `${fillOffset}px` } : {}),
  } as React.CSSProperties;
  return (
    <SplitContext.Provider value={{ dockAt }}>
      <div className={`adm-split ${className}`} data-open={open || undefined} data-inbox={inbox || undefined} style={style}>
        <div className="adm-split-list" style={{ minInlineSize: 0 }}>
          {list}
        </div>
        {detail}
        {inbox && docked && !open && placeholder != null && <div className="adm-pane adm-pane-empty">{placeholder}</div>}
      </div>
    </SplitContext.Provider>
  );
}

export interface DetailPaneProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Header buttons (IconButtons), before the close button. */
  actions?: React.ReactNode;
  /** A footer bar: the pane's own actions (approve / reject). */
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** No body padding (a chat thread, a DataView). */
  flush?: boolean;
  /** Docked: take the full height of the screen (an inbox conversation). */
  fill?: boolean;
  /** The window's accessible name when `title` is not plain text. */
  label?: string;
  className?: string;
}

export function DetailPane({ open, onClose, title, subtitle, actions, footer, children, flush = false, fill = false, label, className = '' }: DetailPaneProps) {
  const { loc, dir } = useLanguage();
  const split = useContext(SplitContext);
  const dockable = useMediaQuery(`(min-width: ${split?.dockAt ?? 1280}px)`);
  const wide = useMediaQuery('(min-width: 768px)');
  const docked = !!split && dockable;
  const mode: 'docked' | 'drawer' | 'full' = docked ? 'docked' : wide ? 'drawer' : 'full';
  const floating = open && mode !== 'docked';
  const panelRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const latestClose = useRef(onClose);
  useEffect(() => {
    latestClose.current = onClose;
  });

  useBackClose(floating, onClose);

  // A drawer or a full page is a layer: Escape and Tab belong to it, the page
  // behind does not scroll, and focus goes in and comes back.
  useEffect(() => {
    if (!floating) return;
    const before = document.activeElement as HTMLElement | null;
    const release = acquireModalLock();
    const pop = pushLayer({ z: layerAbove(UI_LAYERS.overlay), trap: () => panelRef.current, onEscape: () => latestClose.current() });
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      pop();
      release();
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [floating]);

  // Docked: Escape closes it when no window is open over the page.
  useEffect(() => {
    if (!open || mode !== 'docked') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || openLayerCount() > 0) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) && !panelRef.current?.contains(t)) return;
      latestClose.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, mode]);

  if (!open) return null;

  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const pane = (
    <section
      ref={panelRef}
      className={`adm-pane ${className}`}
      role={mode === 'docked' ? 'region' : 'dialog'}
      aria-modal={mode === 'docked' ? undefined : true}
      aria-labelledby={label ? undefined : headingId}
      aria-label={label}
      tabIndex={-1}
      style={{ outline: 'none' }}
      data-docked={mode === 'docked' || undefined}
      data-fill={fill || undefined}
      data-detail-pane={mode}
    >
      <header className="adm-pane-h">
        {mode === 'full' && <IconButton label={say(loc, K.back)} icon={<Back aria-hidden="true" />} onClick={onClose} />}
        <div className="adm-grow">
          <h2 id={headingId}>{title}</h2>
          {subtitle != null && <p>{subtitle}</p>}
        </div>
        {actions}
        {mode !== 'full' && <IconButton label={say(loc, K.close)} icon={<X aria-hidden="true" />} onClick={onClose} />}
      </header>
      <div className="adm-pane-b" data-flush={flush || undefined}>
        {children}
      </div>
      {footer != null && <footer className="adm-pane-f">{footer}</footer>}
    </section>
  );

  if (mode === 'docked') return pane;
  const z = layerAbove(UI_LAYERS.overlay);
  return createPortal(
    mode === 'drawer' ? (
      <div className="adm-drawer" dir={dir} style={{ zIndex: z }}>
        <div className="adm-drawer-scrim lv-scrim" aria-hidden="true" onClick={onClose} />
        {pane}
      </div>
    ) : (
      <div className="adm-full" dir={dir} style={{ zIndex: z }}>
        {pane}
      </div>
    ),
    document.body
  );
}
