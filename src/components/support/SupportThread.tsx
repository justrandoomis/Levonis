/**
 * A TICKET OR A COMPLAINT AS A CONVERSATION (DECISIONS row 390) — the same
 * thread for the customer's «تذاكري» and for the desk, each from its own side.
 *
 * THE COMPOSER IS A SIBLING OF THE SCROLLER, NOT ITS LAST CHILD. It used to be
 * ordinary flow content inside one scrolling column, so its position was
 * decided by how much had been said: near the top of a short ticket, below the
 * fold of a long one.
 *
 * WHAT A LINE SAYS ABOUT ITSELF. Nothing for its first second, then a clock
 * while it is on its way, a tick once the server has it. «لم تُرسل» stays where
 * it was written, with «إعادة المحاولة» and a way to remove it; the words are
 * never put back in the box, where the next sentence may already be. There is
 * no «شوهدت» here: a ticket has no read state on the server.
 *
 * No stylesheet of its own: the public CSS is at its gate, so every class here
 * is one the site already ships, and the one entrance is a Web Animation.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';
import { ArrowDown, Check, Clock, Paperclip, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { useThreadScroll } from '../../lib/supportThread';
import { useThreadDraft } from '../../lib/threadDraft';
import { clockText, dayText, daysAgo, GROUP_MS } from '../../lib/chatThread';
import type { DrawnLine } from '../../lib/useSupportThread';
import { usePrefersReducedMotion } from '../../lib/motion';
import { POINTER_FINE_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import MessageMedia from '../adminSupport/MessageMedia';
import { IconButton } from '../ui/Button';

/** How long a send may take before anything is said about it. */
const QUIET_MS = 1_000;
/** The box grows to this, then scrolls inside itself. */
const BOX_MAX_PX = 160;
const FILES_MAX = 6;

const sameDay = (a: string, b: string) => daysAgo(a) === daysAgo(b);
/** One writer, close in time: one group, one tail. */
export const groupsWith = (a: DrawnLine | undefined, b: DrawnLine | undefined): boolean =>
  !!a && !!b && a.is_staff === b.is_staff && sameDay(a.created_at, b.created_at) && Math.abs(Date.parse(b.created_at) - Date.parse(a.created_at)) < GROUP_MS;

type Loc = (ar: string, en: string, ckb?: string) => string;

/** Nothing for a second, then the clock. */
function SendingMark({ since, loc }: { since: string; loc: Loc }) {
  const [late, setLate] = useState(() => Date.now() - Date.parse(since) >= QUIET_MS);
  useEffect(() => {
    if (late) return;
    const t = setTimeout(() => setLate(true), QUIET_MS - (Date.now() - Date.parse(since)));
    return () => clearTimeout(t);
  }, [late, since]);
  return late ? <Clock className="h-3 w-3" role="img" aria-label={loc('جارٍ الإرسال', 'Sending', 'دەنێردرێت')} data-line-state="sending" /> : null;
}

const Line = memo(function Line({
  line,
  first,
  last,
  name,
  enter,
  onRetry,
  onDiscard,
}: {
  line: DrawnLine;
  first: boolean;
  last: boolean;
  /** Who wrote it. The side says it to the eye; a screen reader hears it once per group. */
  name: string;
  /** It arrived while the thread was open. */
  enter: boolean;
  onRetry: (key: string) => void;
  onDiscard: (key: string) => void;
}) {
  const { lang, loc } = useLanguage();
  const still = usePrefersReducedMotion();
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!enter) return;
    ref.current?.animate?.([{ opacity: 0, transform: still ? 'none' : 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(0.2, 0, 0.2, 1)' });
    // Only as it appears; a line that is already there never moves again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const failed = line.out?.state === 'failed';
  const why = failed && line.out?.error instanceof Error ? line.out.error.message : '';
  // The group's last bubble has its tail on its writer's side, in both directions.
  const tail = last ? { [line.mine ? 'borderEndEndRadius' : 'borderEndStartRadius']: 4 } : undefined;
  return (
    <div ref={ref} data-line={line.id} className={`flex flex-col ${line.mine ? 'items-end' : 'items-start'} ${first ? 'mt-2.5' : 'mt-1'}`}>
      <div
        className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
          line.mine ? 'border border-border-subtle bg-surface-selected text-text-primary' : 'border border-border-subtle bg-surface-raised text-text-primary'
        } ${failed ? 'border-danger' : ''}`}
        style={tail}
      >
        {first && <span className="sr-only">{name}: </span>}
        {/* THE WHOLE PHOTOGRAPH, AND A WAY TO OPEN IT: a serial number or a cracked corner is never cropped away. */}
        <MessageMedia kind={line.kind} url={line.file_url} openLabel={loc('فتح الصورة بالحجم الكامل', 'Open the full-size image', 'کردنەوەی وێنەکە بە قەبارەی تەواو')} />
        {line.body && (
          <span dir="auto" className="block whitespace-pre-wrap break-words">
            {line.body}
          </span>
        )}
        <span className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-text-muted">
          <time dateTime={line.created_at}>{clockText(line.created_at, lang)}</time>
          {line.mine &&
            (failed ? null : line.out ? (
              <SendingMark since={line.out.createdAt} loc={loc} />
            ) : (
              <Check className="h-3 w-3" role="img" aria-label={loc('أُرسلت', 'Sent', 'نێردرا')} data-line-state="sent" />
            ))}
        </span>
      </div>
      {failed && (
        <div className="flex max-w-[85%] flex-wrap items-center justify-end gap-x-1 text-xs text-danger" data-line-state="failed" role="alert">
          <span className="min-w-0 break-words">
            {loc('لم تُرسل', 'Not sent', 'نەنێردرا')}
            {why ? `: ${why}` : ''}
          </span>
          <button type="button" onClick={() => onRetry(line.key)} data-line-retry className="inline-flex min-h-11 items-center gap-1 px-2 font-bold underline">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            {loc('إعادة المحاولة', 'Try again', 'دووبارە هەوڵ بدەوە')}
          </button>
          <button
            type="button"
            onClick={() => onDiscard(line.key)}
            data-line-discard
            aria-label={loc('حذف الرسالة غير المرسلة', 'Delete the unsent message', 'سڕینەوەی نامەی نەنێردراو')}
            title={loc('حذف الرسالة غير المرسلة', 'Delete the unsent message', 'سڕینەوەی نامەی نەنێردراو')}
            className="inline-flex h-11 w-11 items-center justify-center"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
});

/** What a composer lends the quick-reply picker, which only the desk loads. */
export interface ComposerExtras {
  button: React.ReactNode;
  panel: React.ReactNode;
  onKeyDown: (e: React.KeyboardEvent) => boolean;
  readSlash: (el: HTMLTextAreaElement) => void;
  inputProps: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
}
export type UseExtras = (o: {
  value: string;
  onChange: (next: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  customerText?: string | null;
}) => ComposerExtras;
const noExtras: UseExtras = () => ({ button: null, panel: null, onKeyDown: () => false, readSlash: () => undefined, inputProps: {} });

function Composer({
  userId,
  threadKey,
  placeholder,
  onText,
  onFiles,
  dropped,
  onDropTaken,
  focusOnOpen,
  customerText,
  useExtras,
  className,
}: {
  userId: string;
  threadKey: string;
  placeholder: string;
  onText: (text: string) => void;
  onFiles: (files: File[], caption: string) => void;
  dropped: File[];
  onDropTaken: () => void;
  focusOnOpen: boolean;
  customerText: string | null;
  useExtras: UseExtras;
  className: string;
}) {
  const { loc } = useLanguage();
  const fine = useMediaQuery(POINTER_FINE_QUERY);
  const [text, setText] = useThreadDraft(userId, threadKey);
  const [files, setFiles] = useState<Array<{ file: File; url: string }>>([]);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const extras = useExtras({ value: text, onChange: setText, inputRef, customerText });

  const take = useCallback((list: Iterable<File>) => {
    const picked = [...list].filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/'));
    if (picked.length) setFiles((prev) => [...prev, ...picked.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, FILES_MAX));
    return picked.length > 0;
  }, []);
  useEffect(() => {
    if (!dropped.length) return;
    take(dropped);
    onDropTaken();
    inputRef.current?.focus();
  }, [dropped, take, onDropTaken]);
  const held = useRef(files);
  held.current = files;
  useEffect(() => () => held.current.forEach((f) => URL.revokeObjectURL(f.url)), []);

  // As tall as what is written, to a limit. No animation: it would cost a layout on every frame.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(BOX_MAX_PX, el.scrollHeight + 2)}px`;
    el.style.overflowY = el.scrollHeight > BOX_MAX_PX ? 'auto' : 'hidden';
  }, [text]);
  useEffect(() => {
    // Never under a thumb: opening a thread must not raise the keyboard.
    if (focusOnOpen && fine) inputRef.current?.focus({ preventScroll: true });
  }, [focusOnOpen, fine]);

  const ready = text.trim().length > 0 || files.length > 0;
  const submit = () => {
    if (!ready) return;
    const body = text.trim();
    if (files.length) {
      onFiles(files.map((f) => f.file), body);
      files.forEach((f) => URL.revokeObjectURL(f.url));
      setFiles([]);
    } else onText(body);
    setText('');
    inputRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className={className} data-support-thread-composer>
      <div className="relative mx-auto max-w-3xl">
        {extras.panel}
        {files.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-2" data-composer-tray aria-label={loc('المرفقات', 'Attachments', 'هاوپێچەکان')}>
            {files.map((f) => (
              <li key={f.url} className="relative">
                {f.file.type.startsWith('video/') ? (
                  <video src={f.url} muted playsInline preload="metadata" className="h-16 w-16 rounded-lg bg-black object-cover" />
                ) : (
                  <span className="block h-16 w-16 rounded-lg bg-surface-raised" style={{ backgroundImage: `url("${f.url}")`, backgroundSize: 'cover', backgroundPosition: 'center' }} role="img" aria-label={f.file.name} />
                )}
                <button
                  type="button"
                  onClick={() => {
                    URL.revokeObjectURL(f.url);
                    setFiles((prev) => prev.filter((x) => x !== f));
                  }}
                  aria-label={loc('إزالة المرفق', 'Remove attachment', 'لابردنی هاوپێچ')}
                  className="lv-button lv-button-secondary absolute -top-2 -end-2 min-h-7 w-7 rounded-full px-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*"
            multiple
            className="hidden"
            onChange={(e) => {
              const list = [...(e.target.files ?? [])];
              // Cleared before anything else: the same file picked twice fires no `change`.
              e.target.value = '';
              take(list);
            }}
          />
          <IconButton
            type="button"
            variant="ghost"
            onClick={() => fileRef.current?.click()}
            label={loc('إرفاق صورة أو فيديو', 'Attach a photo or video', 'هاوپێچکردنی وێنە یان ڤیدیۆ')}
            title={loc('إرفاق صورة أو فيديو', 'Attach a photo or video', 'هاوپێچکردنی وێنە یان ڤیدیۆ')}
            icon={<Paperclip className="h-4 w-4" aria-hidden />}
          />
          {extras.button}
          <textarea
            ref={inputRef}
            rows={1}
            // Empty, the placeholder reads in the page's direction; written, the words decide.
            dir={text ? 'auto' : undefined}
            className="lv-input min-h-11 min-w-0 flex-1 resize-none py-2.5 text-base"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              extras.readSlash(e.target);
            }}
            onSelect={(e) => extras.readSlash(e.currentTarget)}
            onKeyDown={(e) => {
              if (extras.onKeyDown(e)) return;
              // An input method is still choosing a word: Enter belongs to it.
              if (e.key !== 'Enter' || e.shiftKey || !fine || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
            onPaste={(e) => {
              // Words pasted beside a picture keep going into the box.
              if (take([...e.clipboardData.files]) && !e.clipboardData.getData('text/plain')) e.preventDefault();
            }}
            maxLength={4000}
            placeholder={files.length ? loc('أضف تعليقًا', 'Add a caption', 'سەردێڕێک زیاد بکە') : placeholder}
            aria-label={placeholder}
            data-support-thread-input
            {...extras.inputProps}
          />
          <button
            type="submit"
            disabled={!ready}
            // The press does not take the focus from the box, so a phone keeps its keyboard.
            onMouseDown={(e) => e.preventDefault()}
            data-support-thread-send
            aria-label={loc('إرسال', 'Send', 'ناردن')}
            className="lv-button lv-button-primary w-11 shrink-0 px-0"
          >
            <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden />
          </button>
        </form>
      </div>
    </div>
  );
}

export interface SupportThreadProps {
  userId: string;
  /** `ticket:<id>` — the draft's name, and what «another thread» means to the scroll. */
  threadKey: string;
  lines: readonly DrawnLine[];
  /** The desk's side. */
  staff: boolean;
  names: { staff: string; customer: string };
  placeholder: string;
  onText: (text: string) => void;
  /** The words belong to the first of them: one message with a caption, not one per file. */
  onFiles: (files: File[], caption: string) => void;
  onRetry: (key: string) => void;
  onDiscard: (key: string) => void;
  /** What the thread is about, at the top of what scrolls. */
  header?: React.ReactNode;
  focusOnOpen?: boolean;
  useExtras?: UseExtras;
  listClassName?: string;
  composerClassName?: string;
}

export default function SupportThread({
  userId,
  threadKey,
  lines,
  staff,
  names,
  placeholder,
  onText,
  onFiles,
  onRetry,
  onDiscard,
  header,
  focusOnOpen = false,
  useExtras = noExtras,
  listClassName = 'p-3',
  composerClassName = 'border-t border-border-subtle p-2',
}: SupportThreadProps) {
  const { lang, loc } = useLanguage();
  const listRef = useRef<HTMLDivElement | null>(null);
  const { away, missed, toEnd } = useThreadScroll(listRef, threadKey, lines.length, false);
  const [over, setOver] = useState(false);
  const [dropped, setDropped] = useState<File[]>([]);
  const dropTaken = useCallback(() => setDropped([]), []);

  /** History never animates: only what was not there when the thread opened. */
  const opened = useRef<Set<string> | null>(null);
  if (!opened.current) opened.current = new Set(lines.map((l) => l.key));

  const theirs = lines.filter((l) => !l.mine);
  const lastTheirs = theirs[theirs.length - 1];
  const customer = staff ? [...theirs].reverse().find((l) => l.body.trim())?.body ?? null : null;
  /** Said aloud when it arrives, once, and never for my own lines. */
  const arrived = lastTheirs && !opened.current.has(lastTheirs.key) ? `${names[staff ? 'customer' : 'staff']}: ${lastTheirs.body || loc('مرفق', 'Attachment', 'هاوپێچ')}` : '';

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        setDropped([...e.dataTransfer.files]);
      }}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={listRef} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${listClassName}`} data-support-thread-messages tabIndex={-1}>
          <div className="mx-auto max-w-3xl">
            {header}
            {lines.map((l, i) => {
              const prev = lines[i - 1];
              const newDay = !prev || !sameDay(prev.created_at, l.created_at);
              return (
                <div key={l.key}>
                  {newDay && (
                    <p className="my-3 text-center text-[11px] font-bold text-text-muted" data-day-header>
                      {dayText(l.created_at, lang)}
                    </p>
                  )}
                  <Line
                    line={l}
                    first={newDay || !groupsWith(prev, l)}
                    last={!groupsWith(l, lines[i + 1])}
                    name={l.is_staff ? names.staff : names.customer}
                    enter={!opened.current!.has(l.key)}
                    onRetry={onRetry}
                    onDiscard={onDiscard}
                  />
                </div>
              );
            })}
          </div>
        </div>
        {away && (
          <button
            type="button"
            onClick={toEnd}
            data-thread-jump
            aria-label={missed ? `${loc('إلى آخر رسالة', 'Go to the latest message', 'بڕۆ بۆ دوایین نامە')} (${missed})` : loc('إلى آخر رسالة', 'Go to the latest message', 'بڕۆ بۆ دوایین نامە')}
            className="lv-button lv-button-secondary absolute bottom-3 end-3 z-10 min-w-11 rounded-full px-3"
          >
            {missed > 0 && <span className="text-xs font-black tabular-nums">{missed}</span>}
            <ArrowDown className="h-4 w-4" aria-hidden />
          </button>
        )}
        {over && (
          <div
            className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-xl border-2 border-dashed border-border-subtle bg-surface text-sm font-bold text-text-primary"
            style={{ opacity: 0.94 }}
          >
            {loc('أفلت الصورة أو الفيديو هنا', 'Drop the photo or video here', 'وێنە یان ڤیدیۆکە لێرە دابنێ')}
          </div>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {arrived}
      </p>
      <Composer
        userId={userId}
        threadKey={threadKey}
        placeholder={placeholder}
        onText={(t) => {
          // My own line is always followed, wherever I had scrolled.
          toEnd();
          onText(t);
        }}
        onFiles={(files, caption) => {
          toEnd();
          onFiles(files, caption);
        }}
        dropped={dropped}
        onDropTaken={dropTaken}
        focusOnOpen={focusOnOpen}
        customerText={customer}
        useExtras={useExtras}
        className={`shrink-0 ${composerClassName}`}
      />
    </div>
  );
}
