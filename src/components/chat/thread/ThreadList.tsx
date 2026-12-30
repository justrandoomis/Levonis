/**
 * THE LINES AND WHERE THE READER STANDS AMONG THEM (DECISIONS row 390).
 *
 * ONE RULE FOR EVERY CHANGE OF HEIGHT (a new line, an older page, a picture, a
 * growing composer, the keyboard): a reader at the bottom stays at the bottom;
 * anyone else keeps the line they were looking at exactly where it was. The
 * rule runs before the browser paints, so nothing is seen to jump.
 *
 * The thread opens on the «new messages» divider when there is one, else at
 * the bottom, once, and not at all if the reader has already scrolled.
 *
 * A line counts as read when its bottom edge has been in view while the tab is
 * visible and has the focus (src/lib/chatThread.ts `newestSeen`).
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { buildRows, dayText, markBlocks, newestEvents, newestSeen, unseenCount, type ChatLine, type Row } from '../../../lib/chatThread';
import type { OutEntry } from '../../../lib/chatOutbox';
import type { ThreadState, ThreadStore } from '../../../lib/chatThreadStore';
import { createPortal } from 'react-dom';
import { DownIcon } from './icons';
import MessageMenu, { hasMenu, type MenuActions } from './MessageMenu';
import MessageRow, { type RowActions } from './MessageRow';
import { useBubbleGestures } from './useBubbleGestures';
import type { ChatWords } from './words';

/** At the bottom, for following new lines. */
const NEAR = 50;
/** Far enough from the bottom for the way back to be offered. */
const AWAY = 300;
/** The next older page is asked for this long before its place is reached. */
const AHEAD = 750;
const FLASH_MS = 1500;

type LineRow = Extract<Row, { type: 'line' }>;
type InBlock = LineRow | Extract<Row, { type: 'new' }>;
interface Day { key: string; at: string; blocks: Array<{ key: string; rows: InBlock[] }> }

const blockOf = (el: HTMLElement): HTMLElement => el.parentElement!;
/** Where a line is in the list. Its block is what it is measured from. */
const topOf = (el: HTMLElement): number => blockOf(el).offsetTop + el.offsetTop;
/** A line's bottom edge, for a comparison with `y`: the block answers for all its lines unless `y` is inside it, so a skipped block is never laid out to be measured. */
function bottomOf(el: HTMLElement, y: number): number {
  const block = blockOf(el);
  const top = block.offsetTop;
  if (top > y) return Infinity;
  const end = top + block.offsetHeight;
  return end <= y ? end : top + el.offsetTop + el.offsetHeight;
}

/** An unconfirmed line as a line of the thread. Never before the last stored one, whatever the phone's clock says. */
const asLines = new WeakMap<OutEntry, ChatLine>();
function asLine(e: OutEntry, uid: string, floor: string): ChatLine {
  const had = asLines.get(e);
  if (had && had.created_at >= floor) return had;
  const line: ChatLine = {
    id: e.clientId, client_id: e.clientId, sender_id: uid, mine: true, kind: e.kind, body: e.body || null,
    fileUrl: e.localUrl ?? e.fileUrl ?? null, created_at: e.createdAt > floor ? e.createdAt : floor, reply_to: e.replyTo, media: e.media ?? null,
  };
  asLines.set(e, line);
  return line;
}

export interface ThreadListProps {
  store: ThreadStore;
  state: ThreadState;
  out: OutEntry[];
  uid: string;
  /** Counts my sends: each one takes the list to the bottom. */
  sends: number;
  name: string;
  /** The name of one writer, where a side has several people; it names the quoted line too. */
  nameOf?: (senderId: string) => string | null | undefined;
  avatar: string | null;
  /** Staff reading two people: the name and picture of each writer, so the customer is never drawn as the store. */
  whoOf?: (senderId: string) => { name: string; avatar: string | null } | null;
  lang: string;
  w: ChatWords;
  /** Large uploads, drawn where their lines will be. */
  tail: ReactNode;
  tailCount: number;
  empty: ReactNode;
  actions: MenuActions & Pick<RowActions, 'retry' | 'remove' | 'photo' | 'orderHref'>;
  onMissing: () => void;
  onEscape: () => void;
  jumpSlot?: HTMLDivElement | null;
}

function ThreadList(p: ThreadListProps) {
  const { store, state, out, uid, lang, w, name, avatar } = p;
  const rtl = lang !== 'en';
  const list = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const pos = useRef({ stick: true, down: false, landed: false, touched: false, sends: p.sends, anchor: null as { key: string; y: number } | null });
  const els = useRef<HTMLElement[]>([]);
  const sections = useRef<HTMLElement[]>([]);
  const [away, setAway] = useState(false);
  const [near, setNear] = useState(true);
  const [menu, setMenu] = useState<{ key: string; touch: boolean } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const jumping = useRef<string | null>(null);
  const anchorEl = useRef<HTMLElement | null>(null);

  const all = useMemo(() => {
    if (!out.length) return state.lines;
    const floor = state.lines[state.lines.length - 1]?.created_at ?? '';
    return [...state.lines, ...out.map((e) => asLine(e, uid, floor))];
  }, [state.lines, out, uid]);
  const outOf = useMemo(() => new Map(out.map((e) => [e.clientId, e])), [out]);
  const rows = useMemo(() => buildRows(all, state.divider), [all, state.divider]);
  const starts = useRef(new Set<string>());
  const days = useMemo(() => {
    markBlocks(rows.flatMap((r) => (r.type === 'line' ? [r.key] : [])), starts.current);
    const found: Day[] = [];
    let held: InBlock[] | null = [];
    for (const r of rows) {
      if (r.type === 'day') {
        found.push({ key: r.key, at: r.at, blocks: [] });
        held = [];
        continue;
      }
      const blocks = found[found.length - 1].blocks;
      // The divider joins the lines before it, or those after it at the top of a day: its coming and going moves no line.
      if (r.type === 'new') (held ?? blocks[blocks.length - 1].rows).push(r);
      else if (held || starts.current.has(r.key)) {
        blocks.push({ key: r.key, rows: [...(held ?? []), r] });
        held = null;
      } else blocks[blocks.length - 1].rows.push(r);
    }
    return found;
  }, [rows]);
  const byKey = useMemo(() => new Map(rows.flatMap((r) => (r.type === 'line' ? [[r.key, r.line] as const] : []))), [rows]);
  const events = useMemo(() => newestEvents(state.lines), [state.lines]);
  const unseen = useMemo(() => (state.fresh && !state.readOnly ? unseenCount(state.lines, state.readUpTo) : 0), [state.lines, state.readUpTo, state.fresh, state.readOnly]);
  const lastKey = (rows[rows.length - 1] as LineRow | undefined)?.key ?? '';
  const tabKey = active && byKey.has(active) ? active : lastKey;

  /** Lines that came in while the reader was here rise into place; history never does. */
  const born = useRef({ known: new Set<string>(), fresh: new Set<string>() });
  useMemo(() => {
    const b = born.current;
    if (pos.current.landed) for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      if (r.type !== 'line') continue;
      if (b.known.has(r.key)) break;
      b.fresh.add(r.key);
    }
    for (const r of rows) b.known.add(r.key);
  }, [rows]);

  // ---------------------------------------------------------------- where the reader stands

  const read = useCallback(() => {
    const el = list.current;
    const s = store.get();
    if (!el || !s.fresh || !pos.current.landed || document.hidden || !document.hasFocus()) return;
    const at = newestSeen(s.lines, (i) => (els.current[i] ? bottomOf(els.current[i], el.scrollTop + el.clientHeight + 1) : Infinity), el.scrollTop + el.clientHeight);
    if (at) store.seen(at);
  }, [store]);

  const look = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAway(left > AWAY);
    setNear(left <= NEAR);
    const top = el.scrollTop;
    // Everything is measured before anything is changed: a change in between would cost a layout for each day.
    const stuck = sections.current.map((s) => s.offsetTop < top - 1);
    // The line at the top of the view, and how far from the top it is.
    let lo = 0;
    let hi = els.current.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bottomOf(els.current[mid], top) > top) hi = mid;
      else lo = mid + 1;
    }
    const a = els.current[lo];
    pos.current.anchor = a ? { key: a.dataset.line!, y: topOf(a) - top } : null;
    const s = store.get();
    if (top < AHEAD && pos.current.landed && s.hasOlder && !s.loadingOlder && !s.olderFailed) void store.loadOlder();
    read();
    sections.current.forEach((d, i) => {
      const head = d.firstElementChild as HTMLElement;
      if (head.hasAttribute('data-stuck') !== stuck[i]) head.toggleAttribute('data-stuck', stuck[i]);
    });
  }, [read, store]);

  const settle = useCallback(() => {
    const el = list.current;
    const v = pos.current;
    if (!el) return;
    if (!v.landed && store.get().fresh) {
      v.landed = true;
      if (!v.touched) {
        const mark = inner.current?.querySelector<HTMLElement>('[data-new]');
        v.stick = !mark;
        v.anchor = null;
        if (mark) {
          // Under the day's label, which is pinned inside the list's padding.
          el.scrollTop = topOf(mark) - (sections.current[0].firstElementChild as HTMLElement).offsetHeight - parseFloat(getComputedStyle(el).paddingTop);
          v.stick = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
          look();
          return;
        }
      }
    }
    const want = jumping.current && els.current.find((x) => x.dataset.line === jumping.current);
    if (want) {
      jumping.current = null;
      v.stick = false;
      el.scrollTop = topOf(want) - Math.max(40, (el.clientHeight - want.offsetHeight) / 2);
    } else if (v.stick) {
      el.scrollTop = el.scrollHeight;
    } else if (v.anchor) {
      const a = els.current.find((x) => x.dataset.line === v.anchor!.key);
      if (a) {
        const by = topOf(a) - el.scrollTop - v.anchor.y;
        if (Math.abs(by) >= 1) el.scrollTop += by;
      }
    }
    look();
  }, [look, store]);

  useLayoutEffect(() => {
    els.current = Array.from(inner.current?.querySelectorAll<HTMLElement>('[data-line]') ?? []);
    sections.current = Array.from(inner.current?.querySelectorAll<HTMLElement>('[data-day]') ?? []);
    if (p.sends !== pos.current.sends) {
      pos.current.sends = p.sends;
      pos.current.stick = true;
    }
    settle();
  }, [rows, state.fresh, state.hasOlder, state.loadingOlder, flash, p.sends, p.tailCount, settle]);

  useEffect(() => {
    const watch = new ResizeObserver(() => settle());
    if (list.current) watch.observe(list.current);
    if (inner.current) watch.observe(inner.current);
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      watch.disconnect();
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [settle, read]);

  // Lines far from the reader cost nothing to keep: once its real height is known to the browser, a block out
  // of view is skipped whole. Before that its height would be a guess, and the list would move under the reader.
  useEffect(() => {
    const t = setTimeout(() => {
      for (const el of new Set(els.current.slice(0, -40).map(blockOf))) if (!el.hasAttribute('data-skip')) el.setAttribute('data-skip', '');
    }, 400);
    return () => clearTimeout(t);
  }, [rows]);

  const still = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frame = useRef(0);
  useEffect(() => () => {
    clearTimeout(still.current);
    cancelAnimationFrame(frame.current);
  }, []);
  const onScroll = () => {
    const el = list.current!;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    const v = pos.current;
    if (v.down && left > 1) v.stick = true;
    else {
      v.down = false;
      v.stick = left <= NEAR;
    }
    if (!el.hasAttribute('data-scrolling')) el.setAttribute('data-scrolling', '');
    clearTimeout(still.current);
    still.current = setTimeout(() => {
      el.removeAttribute('data-scrolling');
      v.down = false;
    }, 1000);
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(look);
  };
  const onTouched = () => {
    pos.current.touched = true;
    pos.current.down = false;
  };

  const toBottom = () => {
    const el = list.current!;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    const glide = left < el.clientHeight * 3 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    pos.current.stick = true;
    pos.current.down = glide;
    el.scrollTo({ top: el.scrollHeight, behavior: glide ? 'smooth' : 'auto' });
  };

  // ---------------------------------------------------------------- what is done with a line

  const open = useCallback((key: string, touch: boolean) => {
    const row = els.current.find((x) => x.dataset.line === key);
    const line = row && lineOf.current(key);
    if (!row || !line || !hasMenu(line)) return;
    anchorEl.current = row.querySelector<HTMLElement>('.lvc-bub');
    setMenu({ key, touch });
  }, []);
  const lineOf = useRef<(key: string) => ChatLine | undefined>(() => undefined);
  // An unconfirmed line can only be sent again or deleted, and has its own buttons for that.
  lineOf.current = (key) => (outOf.has(key) ? undefined : byKey.get(key));

  const jump = useCallback(async (id: string) => {
    const find = () => store.get().lines.find((m) => m.id === id);
    for (let page = 0; !find() && store.get().hasOlder && page < 50; page++) {
      await store.loadOlder();
      if (store.get().olderFailed) break;
    }
    const line = find();
    if (!line) {
      latest.current.onMissing();
      return;
    }
    const key = line.client_id || line.id;
    jumping.current = key;
    setFlash(null);
    requestAnimationFrame(() => setFlash(key));
  }, [store]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);

  const latest = useRef(p);
  latest.current = p;
  const rowActions = useMemo<RowActions>(() => ({
    menu: (key) => open(key, false),
    jump: (id) => void jump(id),
    react: (line, emoji) => latest.current.actions.onReact(line, emoji),
    retry: (id) => latest.current.actions.retry(id),
    remove: (id) => latest.current.actions.remove(id),
    photo: (key) => latest.current.actions.photo(key),
    orderHref: (id) => latest.current.actions.orderHref(id),
  }), [open, jump]);

  useBubbleGestures(list, rtl, {
    canReply: (key) => !!lineOf.current(key)?.can?.reply,
    onReply: (key) => {
      const line = lineOf.current(key);
      if (line) p.actions.onReply(line);
    },
    onMenu: open,
    onDoubleTap: (key) => {
      const line = lineOf.current(key);
      if (line?.can?.react) p.actions.onReact(line, line.reactions?.find((r) => r.mine)?.emoji === '❤️' ? null : '❤️');
    },
  });

  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (!t.classList.contains('lvc-bub')) {
      onTouched();
      return;
    }
    const key = t.closest<HTMLElement>('[data-line]')!.dataset.line!;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      open(key, false);
      return;
    }
    if (e.key === 'Escape') {
      p.onEscape();
      return;
    }
    const bubs = els.current.flatMap((x) => x.querySelector<HTMLElement>('.lvc-bub') ?? []);
    const i = bubs.indexOf(t);
    const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? bubs.length - 1 : -1;
    if (!bubs[to]) return;
    e.preventDefault();
    onTouched();
    bubs[to].focus({ preventScroll: true });
    bubs[to].scrollIntoView({ block: 'nearest' });
  };

  const seenAt = state.othersReadAt ?? '';
  const menuLine = menu ? lineOf.current(menu.key) ?? null : null;
  const quoteName = (q: ChatLine['reply_to']): string | undefined => {
    if (!q?.sender_id) return undefined;
    return q.sender_id === uid ? w.you : p.nameOf?.(q.sender_id) || p.whoOf?.(q.sender_id)?.name || undefined;
  };
  const draw = (r: LineRow) => {
    const who = r.line.sender_id ? p.whoOf?.(r.line.sender_id) : null;
    return (
    <MessageRow
      key={r.key}
      rowKey={r.key}
      line={r.line}
      out={outOf.get(r.key) ?? null}
      first={r.first}
      last={r.last}
      seen={r.line.mine && !outOf.has(r.key) && r.line.created_at <= seenAt}
      withCard={events.has(r.line.id)}
      enter={born.current.fresh.has(r.key)}
      flash={flash === r.key}
      open={menu?.key === r.key}
      tab={tabKey === r.key}
      name={who?.name ?? name}
      named={!!p.whoOf}
      evidence={state.readOnly}
      quoteName={quoteName(r.line.reply_to)}
      avatar={who ? who.avatar : avatar}
      lang={lang}
      w={w}
      actions={rowActions}
    />
    );
  };

  const jumpOn = away || (unseen > 0 && !near);
  const jumpButton = (
    <button type="button" className="lvc-jump" data-on={jumpOn || undefined} data-chat-jump tabIndex={jumpOn ? 0 : -1} aria-hidden={!jumpOn} aria-label={unseen ? `${w.toBottom}. ${w.newMessages}: ${unseen}` : w.toBottom} onClick={toBottom}>
      <DownIcon size={22} />
      {unseen > 0 && <b>{unseen > 99 ? '99+' : unseen}</b>}
    </button>
  );
  return (
    <>
      <div
        ref={list}
        data-chat-messages
        role="log"
        aria-live="off"
        aria-label={w.messages}
        aria-describedby="lvc-hint"
        className="lvc-list min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={onScroll}
        onWheel={onTouched}
        onPointerDown={onTouched}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          if (e.target.classList.contains('lvc-bub')) setActive(e.target.closest<HTMLElement>('[data-line]')!.dataset.line!);
        }}
      >
        <span id="lvc-hint" className="sr-only">{w.lineHint}</span>
        <div ref={inner} className="lvc-in">
          {/* The way up. Scrolling asks for it on its own; the button is the same for a keyboard, a screen reader
              or a page that failed. */}
          {state.hasOlder && (
            <div className="lvc-top" data-chat-older>
              <button type="button" className="lv-button lv-button-ghost lv-button-sm" disabled={state.loadingOlder} aria-busy={state.loadingOlder} onClick={() => void store.loadOlder()}>
                {state.loadingOlder ? w.olderLoading : state.olderFailed ? w.olderFailed : w.older}
              </button>
            </div>
          )}
          {!rows.length && !p.tailCount && p.empty}
          {days.map((d) => (
            <section key={d.key} data-day>
              <div className="lvc-day"><span>{dayText(d.at, lang)}</span></div>
              {d.blocks.map((b) => <div key={b.key} className="lvc-block">{b.rows.map((r) => (r.type === 'new' ? <div key="new" className="lvc-new" data-new role="separator" aria-label={w.newMessages}><span>{w.newMessages}</span></div> : draw(r)))}</div>)}
            </section>
          ))}
          {p.tail}
        </div>
      </div>
      {p.jumpSlot ? createPortal(jumpButton, p.jumpSlot) : jumpButton}
      <MessageMenu line={menuLine} anchor={anchorEl} focus={!menu?.touch} onClose={() => setMenu(null)} w={w} actions={p.actions} />
    </>
  );
}

export default memo(ThreadList);
