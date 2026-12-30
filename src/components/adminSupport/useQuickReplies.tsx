/**
 * THE QUICK-REPLY PICKER — a button in the staff composer, and «/» in the box.
 *
 * Both open the same list (./quickReplies.ts) above the composer. Typed with
 * «/», the focus stays in the box: the letters after it narrow the list, ↑ ↓
 * choose, Enter or Tab puts the reply in, Esc leaves the text alone. From the
 * button the list has its own search field.
 *
 * NOTHING IS SENT FROM HERE. Choosing a reply puts its text in the box, where
 * a person reads it, fills in the gaps and presses send. The text comes in the
 * language the customer last wrote in (`replyLangOf`), and one tap changes it.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { MessageSquareText, Search, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { Button, IconButton } from '../ui/Button';
import { findReplies, insertReply, localDraft, replyLangOf, slashQuery, suggestedReplies, type QuickReply, type ReplyLang } from './quickReplies';

const LANGS: ReadonlyArray<{ id: ReplyLang; label: string }> = [
  { id: 'ar', label: 'عربي' },
  { id: 'ckb', label: 'کوردی' },
  { id: 'en', label: 'English' },
];

export interface QuickRepliesOptions {
  value: string;
  onChange: (next: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The customer's latest written line: its language is the reply's. */
  customerText?: string | null;
  disabled?: boolean;
  maxLength?: number;
  desk?: boolean;
}

export function useQuickReplies({ value, onChange, inputRef, customerText, disabled = false, maxLength, desk }: QuickRepliesOptions) {
  const { lang, loc } = useLanguage();
  const staffLang: ReplyLang = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  const [byButton, setByButton] = useState(false);
  const [search, setSearch] = useState('');
  const [slash, setSlash] = useState<{ from: number; query: string } | null>(null);
  /** The «/» the person closed with Esc: it stays closed until that token is gone. */
  const dismissed = useRef<number | null>(null);
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<ReplyLang | null>(null);
  const [tooLong, setTooLong] = useState(false);
  const select = useRef<{ start: number; end: number } | null>(null);
  /** Where the caret was when the button took the focus away. */
  const caret = useRef<number | null>(null);
  const listId = useId();
  const searchRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLSpanElement | null>(null);

  const guessed = useMemo(() => replyLangOf(customerText), [customerText]);
  const replyLang = picked ?? guessed ?? 'ar';
  const open = !disabled && (byButton || slash !== null);
  const query = byButton ? search : (slash?.query ?? '');
  const suggestions = useMemo(() => suggestedReplies(customerText), [customerText]);
  const items = useMemo(() => {
    if (!open) return [];
    const found = findReplies(query);
    if (query.trim() || !suggestions.length) return found;
    return [...suggestions, ...found.filter((r) => !suggestions.some((s) => s.id === r.id))];
  }, [open, query, suggestions]);

  useEffect(() => {
    setActive(0);
    setTooLong(false);
  }, [query, open, customerText]);
  useEffect(() => setPicked(null), [customerText]);
  useEffect(() => {
    if (disabled) {
      setByButton(false);
      setSlash(null);
      setSearch('');
    }
  }, [disabled]);
  useLayoutEffect(() => {
    // Browsing the list should not summon the mobile keyboard.
    if (byButton && (document.activeElement === inputRef.current || window.matchMedia('(pointer: fine)').matches)) {
      searchRef.current?.focus({ preventScroll: true });
    }
  }, [byButton, inputRef]);

  /** Read on every edit and caret move: is the caret at the end of a «/word»? */
  const readSlash = (el: HTMLTextAreaElement) => {
    if (disabled || byButton) return;
    const at = el.selectionStart === el.selectionEnd ? slashQuery(el.value, el.selectionStart) : null;
    if (!at) dismissed.current = null;
    const next = at && at.from !== dismissed.current ? at : null;
    setSlash((prev) => (prev?.from === next?.from && prev?.query === next?.query ? prev : next));
  };

  const close = (refocus: boolean) => {
    if (slash) dismissed.current = slash.from;
    setSlash(null);
    setByButton(false);
    setSearch('');
    if (refocus) inputRef.current?.focus({ preventScroll: true });
  };

  const choose = (r: QuickReply) => {
    const at = slash && !byButton ? slash.from + 1 + slash.query.length : (byButton ? caret.current ?? value.length : value.length);
    const next = insertReply(value, Math.min(at, value.length), r.text[replyLang], slash && !byButton ? slash.from : null);
    if (maxLength && next.value.length > maxLength) {
      setTooLong(true);
      return;
    }
    select.current = { start: next.selectionStart, end: next.selectionEnd };
    close(false);
    inputRef.current?.focus({ preventScroll: true });
    onChange(next.value);
  };

  // The caret goes to the first gap once the box holds the text, before paint.
  useLayoutEffect(() => {
    const s = select.current;
    const el = inputRef.current;
    if (!s || !el) return;
    select.current = null;
    el.focus({ preventScroll: true });
    el.setSelectionRange(s.start, s.end);
  }, [value, inputRef]);

  // A press anywhere else closes the list the button opened.
  useEffect(() => {
    if (!byButton) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      setByButton(false);
      setSearch('');
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [byButton]);

  // The lit row stays in view. `scrollTop` on the list: the page never moves.
  useEffect(() => {
    if (!open) return;
    const list = document.getElementById(listId);
    const row = list?.children[active] as HTMLElement | undefined;
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [active, open, listId, query]);

  /** True when the picker took the key: the composer then does nothing with it (Enter does not send). */
  const onKeyDown = (e: React.KeyboardEvent): boolean => {
    if (!open || e.nativeEvent.isComposing) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return true;
    }
    if (!items.length) {
      // Never let an unmatched slash command fall through to Enter-to-send.
      if (e.key !== 'Enter' || e.shiftKey) return false;
      e.preventDefault();
      return true;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (e.key === 'ArrowDown' ? i + 1 : Math.max(i, 0) + items.length - 1) % items.length);
      return true;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey && !byButton)) {
      e.preventDefault();
      choose(items[Math.min(active, items.length - 1)]);
      return true;
    }
    return false;
  };

  const label = loc('الردود الجاهزة', 'Quick replies', 'وەڵامە ئامادەکان');
  const suggested = loc('مقترح', 'Suggested', 'پێشنیار');
  const combo = {
    'aria-autocomplete': 'list' as const,
    'aria-controls': open && items.length ? listId : undefined,
    'aria-activedescendant': open && items.length ? `${listId}-${Math.min(active, items.length - 1)}` : undefined,
  };

  const trigger = {
    disabled,
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onClick: () => {
      if (open) return close(true);
      caret.current = inputRef.current?.selectionStart ?? null;
      setSlash(null);
      setByButton(true);
    },
    'aria-expanded': open,
    'aria-controls': open && items.length ? listId : undefined,
    'aria-label': label,
    title: `${label} ( / )`,
    icon: <MessageSquareText className="h-4 w-4" aria-hidden />,
  };
  const button = (
    <span ref={buttonRef} className="shrink-0">
      {desk ? (
        <Button {...trigger} variant="ghost" size="sm" data-quick-replies-button>
          {loc('ردود جاهزة', 'Replies', 'وەڵامەکان')}
        </Button>
      ) : (
        <IconButton {...trigger} variant="ghost" label={label} data-quick-replies-button />
      )}
    </span>
  );

  const top = suggestions[0];
  const suggestion = desk && top && !open && !value && !disabled ? (
    <button
      type="button"
      className="adm-sup-suggest"
      data-suggested-reply={top.id}
      title={top.text[replyLang]}
      aria-label={`${suggested} · ${top.title[staffLang]} — ${top.text[replyLang]}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => choose(top)}
    >
      <span>{suggested}</span> {top.title[staffLang]}
    </button>
  ) : null;

  const panel = open ? (
    <div
      ref={panelRef}
      data-quick-replies
      className="lv-surface-raised absolute inset-x-0 z-30 mx-2 flex flex-col overflow-hidden"
      style={desk ? undefined : { bottom: 'calc(100% + 6px)', maxHeight: 'min(320px, 46dvh)' }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle p-2">
        {byButton ? (
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">{loc('ابحث في الردود الجاهزة', 'Search quick replies', 'لە وەڵامە ئامادەکاندا بگەڕێ')}</span>
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" aria-hidden />
            <input
              ref={searchRef}
              className="lv-input ps-9 text-sm"
              autoComplete="off"
              dir={search ? 'auto' : undefined}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={loc('ابحث: ضمان، عنوان…', 'Search: warranty, address…', 'بگەڕێ: گەرەنتی، ناونیشان…')}
              {...combo}
            />
          </label>
        ) : (
          <span className="min-w-0 flex-1 truncate px-1 text-xs font-bold text-text-secondary">{label}</span>
        )}
        <div className="flex shrink-0 gap-1" role="group" aria-label={loc('لغة الرد', 'Reply language', 'زمانی وەڵام')}>
          {LANGS.map((l) => (
            <button
              key={l.id}
              type="button"
              // The box keeps the focus (and, on a phone, its keyboard).
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPicked(l.id)}
              aria-pressed={replyLang === l.id}
              data-reply-lang={l.id}
              lang={l.id}
              className={`min-h-9 rounded-full border px-2.5 text-xs font-bold ${
                replyLang === l.id ? 'border-border-subtle bg-surface-selected text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary'
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>
        <IconButton type="button" variant="ghost" onClick={() => close(true)} label={loc('إغلاق الردود', 'Close replies', 'داخستنی وەڵامەکان')} icon={<X className="h-4 w-4" aria-hidden />} />
      </div>
      {tooLong && (
        <p role="alert" className="p-2 text-xs text-danger">
          {loc('الرد أطول من المساحة المتبقية. اختصر النص أولًا.', 'This reply will not fit. Shorten the message first.', 'وەڵامەکە لە بۆشایی ماوە درێژترە. سەرەتا نامەکە کورت بکەوە.')}
        </p>
      )}
      {items.length === 0 ? (
        <p role="status" className="p-4 text-center text-xs text-text-muted">
          {loc('لا رد جاهز بهذه الكلمة. اكتب ردك في المربع.', 'No quick reply for that word. Write your own in the box.', 'هیچ وەڵامێکی ئامادە بەم وشەیە نییە. وەڵامی خۆت لە خانەکەدا بنووسە.')}
        </p>
      ) : (
        <ul id={listId} role="listbox" aria-label={label} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
          {items.map((r, i) => (
            <li
              key={r.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              data-quick-reply={r.id}
              onMouseDown={(e) => e.preventDefault()}
              onPointerMove={(e) => e.pointerType === 'mouse' && i !== active && setActive(i)}
              onClick={() => choose(r)}
              className={`cursor-pointer rounded-lg px-3 py-2 ${i === active ? 'bg-surface-selected' : ''}`}
            >
              <span className="block text-xs font-bold text-text-primary">
                {r.title[staffLang]}
                {!query.trim() && i < suggestions.length && <span className="adm-sup-match"> · {suggested}</span>}
              </span>
              <span dir="auto" lang={replyLang} className="mt-0.5 line-clamp-2 text-xs text-text-secondary">
                {r.text[replyLang].replace(/\s*\n+\s*/g, ' · ')}
              </span>
              {r.note && <span className="mt-0.5 block text-[11px] text-warning">{r.note[staffLang]}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  ) : null;

  return {
    open, button, panel, suggestion, fallback: localDraft(suggestions, replyLang),
    dismiss: () => close(false), onKeyDown, readSlash, inputProps: byButton ? {} : combo,
  };
}
