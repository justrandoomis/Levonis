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
 * THE BUBBLES ARE THE CHAT'S: its stylesheet (chat/thread/styles.ts), its
 * markup and its icons, so a ticket and a conversation cannot drift apart. Not
 * its row component, which brings the reply menu, the cards and a cropped
 * picture: a ticket line has none of the first two and must never have the
 * third.
 */
import { memo, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useLanguage } from '../../LanguageContext';
import { useThreadScroll } from '../../lib/supportThread';
import { clockText, dayText, daysAgo, GROUP_MS } from '../../lib/chatThread';
import type { DrawnLine } from '../../lib/useSupportThread';
import { emojiOnly } from '../../lib/chatText';
import MessageMedia from '../adminSupport/MessageMedia';
import { AlertIcon, ClockIcon, DownIcon, TickIcon } from '../chat/thread/icons';
import { CHAT_CSS } from '../chat/thread/styles';
import { THEIRS_ON_SURFACE } from './threadLook';
import ThreadComposer, { type ComposerHandle, type UseExtras } from './ThreadComposer';

/** How long a send may take before anything is said about it. */
const QUIET_MS = 1_000;
const HOOKS = { root: { 'data-support-thread-composer': '' }, input: { 'data-support-thread-input': '' }, send: { 'data-support-thread-send': '' } };

/** The chat offers «copy» in its menu and turns selection off on a phone; here selecting is how a serial number is copied. */
const SELECTABLE: React.CSSProperties = { userSelect: 'text', WebkitUserSelect: 'text', WebkitTouchCallout: 'default' };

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
  return late ? (
    <span data-line-state="sending">
      <ClockIcon />
      <span className="sr-only">{loc('جارٍ الإرسال', 'Sending', 'دەنێردرێت')}</span>
    </span>
  ) : null;
}

const Line = memo(function Line({
  line,
  first,
  last,
  name,
  initial,
  enter,
  onRetry,
  onDiscard,
}: {
  line: DrawnLine;
  first: boolean;
  last: boolean;
  /** Who wrote it. The side says it to the eye; a screen reader hears it once per group. */
  name: string;
  initial: string;
  /** It arrived while the thread was open. */
  enter: boolean;
  onRetry: (key: string) => void;
  onDiscard: (key: string) => void;
}) {
  const { lang, loc } = useLanguage();
  const failed = line.out?.state === 'failed';
  const why = failed && line.out?.error instanceof Error ? line.out.error.message : '';
  const media = !!line.file_url && (line.kind === 'image' || line.kind === 'video' || line.kind === 'audio');
  const big = media ? 0 : emojiOnly(line.body);
  const meta = (className = '') => (
    <span className={`lvc-meta ${className}`} dir={lang === 'en' ? 'ltr' : 'rtl'}>
      <time dateTime={line.created_at}>{clockText(line.created_at, lang)}</time>
      {line.mine && (
        // The width is there from the start, so the tick never pushes the last word to a new line.
        <span style={{ display: 'inline-grid', placeItems: 'center', width: 15, height: 12 }}>
          {failed ? null : line.out ? (
            <SendingMark since={line.out.createdAt} loc={loc} />
          ) : (
            <span data-line-state="sent" style={{ display: 'grid' }}>
              <TickIcon />
              <span className="sr-only">{loc('أُرسلت', 'Sent', 'نێردرا')}</span>
            </span>
          )}
        </span>
      )}
    </span>
  );
  return (
    <div className="lvc-row" data-line={line.id} data-mine={line.mine || undefined} data-first={first || undefined} data-last={last || undefined} data-enter={enter || undefined}>
      {!line.mine && (
        <span className="lvc-av" data-on={last || undefined} aria-hidden="true">
          {last && initial}
        </span>
      )}
      <div className="lvc-col">
        <div className="lvc-bub" data-fill={!big || undefined} style={SELECTABLE}>
          {first && <span className="sr-only">{name}: </span>}
          {/* THE WHOLE PHOTOGRAPH, AND A WAY TO OPEN IT: a serial number or a cracked corner is never cropped away. */}
          {media && (
            <div style={{ padding: '4px 4px 0' }}>
              <MessageMedia inChat kind={line.kind} url={line.file_url} openLabel={loc('فتح الصورة بالحجم الكامل', 'Open the full-size image', 'کردنەوەی وێنەکە بە قەبارەی تەواو')} />
            </div>
          )}
          {big ? (
            <>
              <div className="lvc-big" style={big > 1 ? { fontSize: 36 } : undefined}>
                {line.body}
              </div>
              {meta('lvc-under')}
            </>
          ) : line.body || !media ? (
            <div className="lvc-t" data-cap={media || undefined} dir="auto">
              {line.body}
              {meta()}
            </div>
          ) : (
            <div className="lvc-foot" style={{ paddingTop: 3 }}>
              <span />
              {meta()}
            </div>
          )}
        </div>
        {failed && (
          <div className="lvc-fail" data-line-state="failed" role="alert">
            <span>
              <AlertIcon size={14} />
              {loc('لم تُرسل', 'Not sent', 'نەنێردرا')}
            </span>
            <button type="button" onClick={() => onRetry(line.key)} data-line-retry>
              {loc('إعادة المحاولة', 'Try again', 'دووبارە هەوڵ بدەوە')}
            </button>
            <button type="button" onClick={() => onDiscard(line.key)} data-line-discard aria-label={loc('حذف الرسالة غير المرسلة', 'Delete the unsent message', 'سڕینەوەی نامەی نەنێردراو')}>
              {loc('حذف', 'Delete', 'سڕینەوە')}
            </button>
            {why && <small>{why}</small>}
          </div>
        )}
      </div>
    </div>
  );
});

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
  useExtras,
  composerClassName = 'border-t border-border-subtle p-2',
}: SupportThreadProps) {
  const { lang, loc } = useLanguage();
  const listRef = useRef<HTMLDivElement | null>(null);
  const { away, missed, toEnd } = useThreadScroll(listRef, threadKey, lines.length, false);
  const [over, setOver] = useState(false);
  const composer = useRef<ComposerHandle | null>(null);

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
      className="lvc flex min-h-0 flex-1 flex-col"
      style={staff ? THEIRS_ON_SURFACE : undefined}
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
        composer.current?.add([...e.dataTransfer.files]);
      }}
    >
      <style>{CHAT_CSS}</style>
      <div className="lvc-stage min-h-0 flex-1">
        <div ref={listRef} className="lvc-list min-h-0 flex-1 overflow-y-auto overscroll-contain" data-support-thread-messages tabIndex={-1}>
          <div className="lvc-in" style={{ maxWidth: '48rem' }}>
            {header}
            {/* What the thread is about stays at the top; a short conversation rests on the composer. */}
            <div style={{ marginTop: 'auto' }}>
              {lines.map((l, i) => {
                const prev = lines[i - 1];
                const newDay = !prev || !sameDay(prev.created_at, l.created_at);
                return (
                  <div key={l.key}>
                    {newDay && (
                      <div className="lvc-day" style={{ position: 'static' }} data-day-header>
                        <span>{dayText(l.created_at, lang)}</span>
                      </div>
                    )}
                    <Line
                      line={l}
                      first={newDay || !groupsWith(prev, l)}
                      last={!groupsWith(l, lines[i + 1])}
                      name={l.is_staff ? names.staff : names.customer}
                      initial={l.is_staff ? 'L' : (names.customer || '?').charAt(0).toUpperCase()}
                      enter={!opened.current!.has(l.key)}
                      onRetry={onRetry}
                      onDiscard={onDiscard}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="lvc-jump"
          data-on={away || undefined}
          data-thread-jump
          tabIndex={away ? 0 : -1}
          aria-hidden={!away}
          onClick={toEnd}
          aria-label={missed ? `${loc('إلى آخر رسالة', 'Go to the latest message', 'بڕۆ بۆ دوایین نامە')} (${missed})` : loc('إلى آخر رسالة', 'Go to the latest message', 'بڕۆ بۆ دوایین نامە')}
        >
          {missed > 0 && <b>{missed > 99 ? '99+' : missed}</b>}
          <DownIcon />
        </button>
        {over && <div className="lvc-drop">{loc('أفلت الصورة أو الفيديو هنا', 'Drop the photo or video here', 'وێنە یان ڤیدیۆکە لێرە دابنێ')}</div>}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {arrived}
      </p>
      <ThreadComposer
        ref={composer}
        userId={userId}
        threadKey={threadKey}
        placeholder={placeholder}
        attachLabel={loc('إرفاق صورة أو فيديو', 'Attach a photo or video', 'هاوپێچکردنی وێنە یان ڤیدیۆ')}
        onSend={(text, files) => {
          // My own line is always followed, wherever I had scrolled.
          toEnd();
          if (files.length) onFiles(files.map((f) => f.file), text);
          else onText(text);
        }}
        focusOnOpen={focusOnOpen}
        customerText={customer}
        useExtras={useExtras}
        className={`shrink-0 ${composerClassName}`}
        hooks={HOOKS}
      />
    </div>
  );
}
