/**
 * Chats (integrated mandate §8; live since DECISIONS row 390).
 *
 * The two support entries at the top are PERMANENT: they render before the
 * list loads, when the list is empty, when it fails, and for a signed-out
 * visitor. They are the only guaranteed way into support from this screen.
 *
 *  1. «المساعد الآلي» → /support — the existing deterministic assistant
 *     (rules + the viewer's own data).
 *  2. «تواصل مع الدعم» → a message to the team on /api/support/tickets
 *     (src/components/chat/list/SupportSheet.tsx), which reuses the open
 *     ticket instead of filing a second one.
 *
 * THE LIST opens with what this tab last saw, then asks the server. After that
 * the live events move its rows (src/lib/chatList.ts); without a socket it is
 * read again every 10 s. Its states are DISTINCT and never conflated: loading,
 * empty, network failure, expired session (401) and other errors each say what
 * happened, and a failed refresh never hides the rows already shown.
 * Staff availability is never faked: no invented "online" agent and no
 * invented working hours.
 */

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useLanguage } from '../LanguageContext';
import { useAuth } from '../AuthContext';
import { api } from '../lib/api';
import { readDrafts, readList, writeList } from '../lib/chatCache';
import { applyListEvent, type ChatListRow } from '../lib/chatList';
import { useLiveEvents, useLiveSync } from '../lib/chatLive';
import { adoptChatUser, outbox, threadOf } from '../lib/chatRuntime';
import ChatRow, { type RowPending } from '../components/chat/list/ChatRow';
import { classifyError, ErrorState, EmptyState, UnauthorizedState } from '../components/ui/AsyncStates';
import { Skeleton, SkeletonGroup } from '../components/ui/Skeleton';
import { IconButton } from '../components/ui/Button';
import { Search, MessageSquare, X, Bot, LifeBuoy, ChevronLeft, ChevronRight } from 'lucide-react';

const SupportSheet = React.lazy(() => import('../components/chat/list/SupportSheet'));

const STRINGS = {
  ar: {
    stale: 'تعذّر التحديث. هذه آخر نسخة محفوظة.',
    title: 'مركز المحادثات',
    search: 'بحث في المحادثات...',
    searchOpen: 'فتح البحث',
    searchClose: 'إغلاق البحث',
    assistant: 'المساعد الآلي',
    assistantDesc: 'إجابات فورية من بيانات حسابك وسياسات المتجر',
    contact: 'تواصل مع الدعم',
    contactDesc: 'محادثة مع فريق الدعم، وردّهم يصلك فيها',
    noChats: 'لا توجد محادثات بعد',
    noChatsDesc: 'ابدأ من مدخلي الدعم أعلاه، أو راسل تاجرًا من صفحة متجره.',
    noResults: 'لا توجد نتائج',
    guestTitle: 'سجّل الدخول لعرض محادثاتك',
    guestDesc: 'مدخلا الدعم أعلاه يعملان قبل الدخول؛ قائمة المحادثات الخاصة بك تحتاج جلسة.',
    signIn: 'تسجيل الدخول',
    user: 'مستخدم',
    signInFirst: 'سجّل الدخول لمراسلة الدعم.',
  },
  en: {
    stale: 'Could not refresh. This is the last saved copy.',
    title: 'Chats',
    search: 'Search chats...',
    searchOpen: 'Open search',
    searchClose: 'Close search',
    assistant: 'Automated assistant',
    assistantDesc: 'Instant answers from your own data and store policies',
    contact: 'Contact support',
    contactDesc: 'A conversation with the support team; their reply arrives in it',
    noChats: 'No chats yet',
    noChatsDesc: 'Start from the two support entries above, or message a merchant from their store page.',
    noResults: 'No results',
    guestTitle: 'Sign in to see your chats',
    guestDesc: 'Both support entries above work before signing in; your own chat list needs a session.',
    signIn: 'Sign in',
    user: 'User',
    signInFirst: 'Sign in to message support.',
  },
  ckb: {
    stale: 'نوێ نەکرایەوە. ئەمە دوایین وەشانی پاشەکەوتکراوە.',
    title: 'ناوەندی گفتوگۆ',
    search: 'گەڕان لە گفتوگۆکان...',
    searchOpen: 'کردنەوەی گەڕان',
    searchClose: 'داخستنی گەڕان',
    assistant: 'یاریدەدەری خۆکار',
    assistantDesc: 'وەڵامی خێرا لە داتای هەژمارەکەت و سیاسەتەکانی فرۆشگا',
    contact: 'پەیوەندی بە پشتگیری',
    contactDesc: 'گفتوگۆ لەگەڵ تیمی پشتگیری، وەڵامەکەیان هەر لەوێ دەگات',
    noChats: 'هێشتا گفتوگۆ نییە',
    noChatsDesc: 'لە دوو دەروازەی پشتگیری سەرەوە دەست پێبکە، یان لە پەڕەی فرۆشگا نامە بۆ فرۆشیار بنێرە.',
    noResults: 'هیچ ئەنجامێک نییە',
    guestTitle: 'بچۆ ژوورەوە بۆ بینینی گفتوگۆکانت',
    guestDesc: 'هەردوو دەروازەی پشتگیری پێش چوونەژوورەوە کار دەکەن؛ لیستی گفتوگۆکانت پێویستی بە دانیشتن هەیە.',
    signIn: 'چوونەژوورەوە',
    user: 'بەکارهێنەر',
    signInFirst: 'بچۆ ژوورەوە بۆ نامەناردن بۆ پشتگیری.',
  },
} as const;

const NO_DRAFTS: Record<string, string> = {};
/** How many of the newest conversations are read before anyone taps one. */
const AHEAD = 5;

/** The rows of one account: cached first, then read, then kept true by the events. */
function useChatRows(uid: string | null) {
  const [rows, setRows] = useState<ChatListRow[] | null>(() => (uid ? readList<ChatListRow>(uid) : null));
  const [error, setError] = useState<unknown>(null);
  const [typing, setTyping] = useState<Record<string, true>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const live = useRef({ uid, rows, news: 0 });

  const keep = useCallback((next: ChatListRow[]) => {
    live.current.rows = next;
    setRows(next);
    if (live.current.uid) writeList(live.current.uid, next);
  }, []);

  const load = useCallback(async () => {
    const who = live.current.uid;
    if (!who) return;
    try {
      // An event that arrives while the list is on its way is newer than the list: ask once more.
      for (let i = 0; i < 3; i++) {
        const news = live.current.news;
        const data = await api.get<{ chats: ChatListRow[] }>('/api/chats', { mascot: 'silent' });
        if (live.current.uid !== who) return;
        if (news !== live.current.news && i < 2) continue;
        keep(data.chats || []);
        break;
      }
      setError(null);
    } catch (e) {
      // An expired session, a dropped connection and a server fault are three
      // different states; none of them is "you have no chats".
      if (live.current.uid === who) setError(e);
    }
  }, [keep]);

  useEffect(() => {
    live.current = { uid, rows: uid ? readList<ChatListRow>(uid) : null, news: 0 };
    setRows(live.current.rows);
    setError(null);
    void load();
    const pending = timers.current;
    return () => {
      for (const t of pending.values()) clearTimeout(t);
      pending.clear();
    };
  }, [uid, load]);

  const setTypingOf = useCallback((id: string, ms: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    if (ms > 0) timers.current.set(id, setTimeout(() => setTypingOf(id, 0), ms));
    setTyping((t) => {
      if (!!t[id] === ms > 0) return t;
      const { [id]: _gone, ...rest } = t;
      return ms > 0 ? { ...rest, [id]: true } : rest;
    });
  }, []);

  useLiveEvents((e) => {
    if (e.type === 'typing') return setTypingOf(e.chat_id, e.typing ? Math.min(6_000, e.ttl_ms) : 0);
    if (e.type !== 'message' && e.type !== 'change' && e.type !== 'read') return;
    if (e.type === 'message' && (e.message as { mine?: boolean } | null)?.mine !== true) setTypingOf(e.chat_id, 0);
    live.current.news++;
    if (!live.current.rows) return;
    const next = applyListEvent(live.current.rows, e);
    if (next.rows !== live.current.rows) keep(next.rows);
    if (next.ask) void load();
  }, !!uid);
  useLiveSync(load, { enabled: !!uid, pollMs: 10_000 });

  return { rows, error, typing, load };
}

export default function Chats() {
  const navigate = useNavigate();
  const { t, dir, lang } = useLanguage();
  const { user, isAuthenticated, isLoaded } = useAuth();
  const s = STRINGS[lang];
  const uid = isLoaded && isAuthenticated ? user?.id ?? null : null;
  const { rows, error, typing, load } = useChatRows(uid);
  const [showSearch, setShowSearch] = useState(false);
  const [search, setSearch] = useState('');
  const [support, setSupport] = useState<'never' | 'open' | 'closed'>('never');

  // What I wrote and have not sent, and what is on its way: both from this device.
  if (uid) adoptChatUser(uid);
  const drafts = useMemo(() => (uid ? readDrafts(uid) : NO_DRAFTS), [uid]);
  const version = useRef(0);
  useSyncExternalStore(
    useCallback((fn: () => void) => outbox.subscribe(() => { version.current++; fn(); }), []),
    () => version.current,
    () => 0
  );
  const pendingOf = (id: string): RowPending | null => {
    const e = outbox.of(id).at(-1);
    return e ? { body: e.body, kind: e.kind, at: e.createdAt, state: e.state } : null;
  };

  // The conversation is already here when the finger lifts.
  const warm = useCallback((id: string) => {
    void import('./Chat').catch(() => {});
    if (uid) threadOf(uid, id).prefetch();
  }, [uid]);
  // A server from before row 390 would mark a thread read for being asked ahead; its rows have no `last_kind`.
  const top = rows?.filter((r) => r.last_kind !== undefined).slice(0, AHEAD).map((r) => r.id).join(' ') ?? '';
  const warmed = useRef(false);
  useEffect(() => {
    if (!top || warmed.current || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const run = () => { warmed.current = true; top.split(' ').forEach(warm); };
    if (typeof window.requestIdleCallback === 'function') {
      const idle = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(idle);
    }
    const timer = setTimeout(run, 1200);
    return () => clearTimeout(timer);
  }, [top, warm]);

  const openSupportSheet = () => {
    if (!isAuthenticated) return navigate(`/auth?next=${encodeURIComponent('/chats')}`);
    setSupport('open');
  };

  const q = search.trim().toLowerCase();
  const nameOf = (c: ChatListRow) => c.other_name || c.other_username || s.user;
  const filtered = !rows || !q ? rows ?? [] : rows.filter((c) => nameOf(c).toLowerCase().includes(q) || (c.last_message || '').toLowerCase().includes(q));

  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;

  // ------------------------------------------------------------- list body
  let listBody: React.ReactNode;
  if (!isLoaded) {
    // Nothing under the support entries until the session is known: the guest
    // note lands between them and the list, so a skeleton drawn first would
    // be pushed down when it does (PageSpeed: CLS 0.059 once the page started
    // painting before the session answer). What arrives then only appears.
    listBody = null;
  } else if (!isAuthenticated) {
    listBody = (
      <div className="px-4">
        <EmptyState
          icon={<MessageSquare aria-hidden="true" className="w-6 h-6" />}
          title={s.guestTitle}
          description={s.guestDesc}
          action={
            <Link
              to={`/auth?next=${encodeURIComponent('/chats')}`}
              className="lv-button lv-button-primary mt-1"
            >
              {s.signIn}
            </Link>
          }
        />
      </div>
    );
  } else if (error && (!rows || classifyError(error) === 'unauthorized')) {
    listBody = (
      <div className="px-4">
        {classifyError(error) === 'unauthorized' ? (
          <UnauthorizedState next="/chats" />
        ) : (
          <ErrorState error={error} onRetry={() => void load()} next="/chats" />
        )}
      </div>
    );
  } else if (!rows) {
    listBody = (
      <SkeletonGroup>
        {[40, 55, 35, 50, 45, 60].map((width, i) => (
          <div key={i} aria-hidden="true" className="flex items-center gap-3 px-4 py-3 min-h-[64px] border-b border-border-subtle">
            <Skeleton className="h-12 w-12 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-1/3" />
              <div style={{ width: `${width}%` }}><Skeleton className="h-3" /></div>
            </div>
          </div>
        ))}
      </SkeletonGroup>
    );
  } else if (filtered.length === 0) {
    listBody = (
      <div className="px-4">
        <EmptyState
          icon={<MessageSquare aria-hidden="true" className="w-6 h-6" />}
          title={q ? s.noResults : s.noChats}
          description={q ? undefined : s.noChatsDesc}
        />
      </div>
    );
  } else {
    listBody = (
      <>
        {error ? <p role="status" className="px-4 pb-2 text-[12px] text-warning">{s.stale}</p> : null}
        <ul data-chat-list>
          {filtered.map((row) => {
            const p = pendingOf(row.id);
            return (
              <ChatRow
                key={row.id}
                row={row}
                name={nameOf(row)}
                typing={!!typing[row.id]}
                draft={drafts[row.id] ?? ''}
                pending={p}
                onWarm={warm}
              />
            );
          })}
        </ul>
      </>
    );
  }

  /*
    THIS PAGE FOLLOWS THE APP'S THEME, NOT THE PHONE'S — «صفحة المحادثات +
    صفحة الحساب بال light mode حل المشكلة».

    History, kept because it is why the rule exists: when the app had one
    dark theme, this page and /profile were written
    as a hand-rolled light/dark PAIR — #f2f2f2 under a `dark:` variant to #000000 —
    and Tailwind v4 with no config compiles `dark:` to
    `@media (prefers-color-scheme: dark)`. On a phone set to LIGHT the dark
    half simply evaporated: these two pages repainted themselves cream
    inside a permanently black app, with every shared component still
    painting dark on top. That is the grey-on-grey the owner photographed.

    The light half was deleted, and these pages use the shell's own tokens.
    The app now HAS a light theme (Settings → «المظهر», src/index.css THE
    TWO THEMES), and because it is chosen in the app and switched by
    `data-theme` — never by `dark:` — this page follows it with every other
    page, whatever the OS is set to (tests/themeSystem.test.ts).
  */
  return (
    <div
      className="w-full min-h-screen flex flex-col font-sans text-text-secondary"
      dir={dir}
    >
      {/* Header */}
      <div className="sticky top-0 z-40 px-4 py-3 flex items-center justify-between border-b bg-canvas border-border-subtle/60">
        <h1 className="font-bold text-2xl text-text-primary">{t('webCenter') || s.title}</h1>
        <IconButton
          onClick={() => {
            setShowSearch((v) => !v);
            setSearch('');
          }}
          label={showSearch ? s.searchClose : s.searchOpen}
          aria-expanded={showSearch}
          className="-me-2"
          icon={showSearch ? <X aria-hidden="true" className="w-6 h-6" /> : <Search aria-hidden="true" className="w-6 h-6" />}
        />
      </div>

      {showSearch && (
        <div className="px-4 py-2 border-b bg-canvas border-border-subtle">
          <input
            className="lv-input min-h-11 rounded-full px-4 text-sm"
            type="text"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={s.search}
            aria-label={s.search}
          />
        </div>
      )}

      {/* PERMANENT support entries — rendered before, during and after every
          list state, and for signed-out visitors too. */}
      <div className="px-4 pt-3 pb-1">
        <div className="lv-surface overflow-hidden divide-y divide-border-subtle">
        <button
          type="button"
          data-testid="chats-assistant"
          onClick={() => navigate('/support')}
          className="w-full min-h-[64px] flex items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-white/5 active:bg-[var(--clay-well-bg)]"
        >
          <span className="size-11 rounded-md bg-gold/15 border border-gold/30 flex items-center justify-center shrink-0">
            <Bot aria-hidden="true" className="w-5 h-5 text-gold" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-bold text-[15px] text-text-primary">{s.assistant}</span>
            <span className="block text-[12px] truncate text-text-secondary">{s.assistantDesc}</span>
          </span>
          <Chevron aria-hidden="true" className="w-5 h-5 text-text-muted shrink-0" />
        </button>

        <button
          type="button"
          data-testid="chats-contact"
          onClick={openSupportSheet}
          className="w-full min-h-[64px] flex items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-white/5 active:bg-[var(--clay-well-bg)]"
        >
          <span className="size-11 rounded-md bg-olive/20 border border-olive/40 flex items-center justify-center shrink-0">
            <LifeBuoy aria-hidden="true" className="w-5 h-5 text-text-primary" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-bold text-[15px] text-text-primary">{s.contact}</span>
            <span className="block text-[12px] truncate text-text-secondary">{s.contactDesc}</span>
          </span>
          <Chevron aria-hidden="true" className="w-5 h-5 text-text-muted shrink-0" />
        </button>
        </div>
        {!isAuthenticated && isLoaded ? (
          <p className="mt-2 text-[12px] text-text-muted px-1">{s.signInFirst}</p>
        ) : null}
      </div>

      <div className="flex-1 pt-2">{listBody}</div>

      {support !== 'never' && (
        <Suspense fallback={null}>
          <SupportSheet open={support === 'open'} onClose={() => setSupport('closed')} />
        </Suspense>
      )}
    </div>
  );
}
