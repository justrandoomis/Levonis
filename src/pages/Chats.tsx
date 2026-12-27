/**
 * Chats (integrated mandate §8; live since DECISIONS row 390).
 *
 * The seller directory, support team and assistant stay available through
 * loading, empty and error states. Opening a seller only creates or restores
 * a conversation. The customer chooses if and when to send a message.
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
import { useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../LanguageContext';
import { useAuth } from '../AuthContext';
import { api } from '../lib/api';
import { readDrafts, readList, writeList } from '../lib/chatCache';
import { applyListEvent, chatFilters, findChats, type ChatFilter, type ChatListRow } from '../lib/chatList';
import { useLiveEvents, useLiveSync } from '../lib/chatLive';
import { adoptChatUser, outbox, threadOf } from '../lib/chatRuntime';
import ChatRow, { type RowPending } from '../components/chat/list/ChatRow';
import { classifyError, ErrorState, EmptyState, UnauthorizedState } from '../components/ui/AsyncStates';
import { Skeleton, SkeletonGroup } from '../components/ui/Skeleton';
import { IconButton } from '../components/ui/Button';
import { Search, MessageSquare, X, Bot, LifeBuoy, Store, Ticket } from 'lucide-react';

const SellerSheet = React.lazy(() => import('../components/chat/list/SellerSheet'));
const SupportSheet = React.lazy(() => import('../components/chat/list/SupportSheet'));

const STRINGS = {
  ar: {
    stale: 'تعذّر التحديث. هذه آخر نسخة محفوظة.',
    title: 'مركز المحادثات',
    search: 'اسم، رقم طلب أو آخر رسالة',
    searchOpen: 'فتح البحث',
    searchClose: 'إغلاق البحث',
    assistant: 'محادثة مع الروبوت',
    contact: 'تواصل مع الدعم',
    noChats: 'لا توجد محادثات بعد',
    noChatsDesc: 'اختر متجراً لمراسلة البائع، أو افتح محادثة من صفحة المنتج أو الطلب.',
    noResults: 'لا توجد نتائج',
    guestTitle: 'سجّل الدخول لعرض محادثاتك',
    guestDesc: 'يمكنك تصفّح المتاجر وسؤال المساعد الآن. سجّل الدخول لمراسلة البائع أو فريق الدعم.',
    signIn: 'تسجيل الدخول',
    user: 'مستخدم',
    signInFirst: 'سجّل الدخول لمراسلة الدعم.',
  },
  en: {
    stale: 'Could not refresh. This is the last saved copy.',
    title: 'Chats',
    search: 'Name, order ID or latest message',
    searchOpen: 'Open search',
    searchClose: 'Close search',
    assistant: 'Chat with the bot',
    contact: 'Contact support',
    noChats: 'No chats yet',
    noChatsDesc: 'Choose a seller above or start a chat from a product or an order.',
    noResults: 'No results',
    guestTitle: 'Sign in to see your chats',
    guestDesc: 'Browse stores or ask the assistant now. Sign in to message a seller or the team.',
    signIn: 'Sign in',
    user: 'User',
    signInFirst: 'Sign in to message support.',
  },
  ckb: {
    stale: 'نوێ نەکرایەوە. ئەمە دوایین وەشانی پاشەکەوتکراوە.',
    title: 'ناوەندی گفتوگۆ',
    search: 'ناو، ژمارەی داواکاری یان کۆتا نامە',
    searchOpen: 'کردنەوەی گەڕان',
    searchClose: 'داخستنی گەڕان',
    assistant: 'گفتوگۆ لەگەڵ ڕۆبۆت',
    contact: 'پەیوەندی بە پشتگیری',
    noChats: 'هێشتا گفتوگۆ نییە',
    noChatsDesc: 'فرۆشیارێک هەڵبژێرە یان لە پەڕەی بەرهەم یان داواکاری گفتوگۆ دەست پێ بکە.',
    noResults: 'هیچ ئەنجامێک نییە',
    guestTitle: 'بچۆ ژوورەوە بۆ بینینی گفتوگۆکانت',
    guestDesc: 'دەتوانیت فرۆشگاکان ببینیت و لە یاریدەدەر بپرسیت. بۆ نامەناردن بۆ فرۆشیار یان پشتگیری بچۆ ژوورەوە.',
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

  const latestRead = useRef<symbol | null>(null);
  const keep = useCallback((next: ChatListRow[]) => {
    live.current.rows = next;
    setRows(next);
    if (live.current.uid) writeList(live.current.uid, next);
  }, []);

  const load = useCallback(async () => {
    const who = live.current.uid;
    if (!who) return;
    const request = Symbol();
    latestRead.current = request;
    try {
      // An event that arrives while the list is on its way is newer than the list: ask once more.
      for (let i = 0; i < 3; i++) {
        const news = live.current.news;
        const data = await api.get<{ chats: ChatListRow[] }>('/api/chats', { mascot: 'silent' });
        if (live.current.uid !== who || request !== latestRead.current) return;
        if (news !== live.current.news && i < 2) continue;
        keep(data.chats || []);
        break;
      }
      setError(null);
    } catch (e) {
      // An expired session, a dropped connection and a server fault are three
      // different states; none of them is "you have no chats".
      if (live.current.uid === who && request === latestRead.current) setError(e);
    }
  }, [keep]);

  useEffect(() => {
    live.current = { uid, rows: uid ? readList<ChatListRow>(uid) : null, news: 0 };
    setRows(live.current.rows);
    setError(null);
    void load();
    const pending = timers.current;
    return () => {
      latestRead.current = null;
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
  const { user, isAuthenticated, isLoaded } = useAuth();
  const uid = isLoaded && isAuthenticated ? user?.id ?? null : null;
  // Unmount every sheet, draft, typing timer and cached row on an account switch.
  return <ChatCenter key={uid ?? 'guest'} uid={uid} isLoaded={isLoaded} />;
}

function ChatCenter({ uid, isLoaded }: { uid: string | null; isLoaded: boolean }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { dir, lang, loc } = useLanguage();
  const s = STRINGS[lang];
  const isAuthenticated = !!uid;
  const sellers = params.get('start') === 'seller';
  const selected = chatFilters.find(f => f === params.get('view')) ?? 'all';
  const setFilter = (filter: ChatFilter) => {
    const next = new URLSearchParams(params);
    if (filter === 'all') next.delete('view');
    else next.set('view', filter);
    setParams(next, { replace: true });
  };
  const filters = {
    all: loc('الكل', 'All', 'هەموو'),
    unread: loc('غير مقروءة', 'Unread', 'نەخوێندراوە'),
    buying: loc('مشترياتي', 'Buying', 'کڕینەکانم'),
    selling: loc('مبيعاتي', 'Selling', 'فرۆشتنەکانم'),
    orders: loc('الطلبات', 'Orders', 'داواکارییەکان'),
    direct: loc('شخصية', 'Personal', 'کەسی'),
  };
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
    if (!isAuthenticated) return navigate(`/auth?next=${encodeURIComponent('/support?tab=team')}`);
    setSupport('open');
  };

  const q = search.trim();
  const nameOf = (c: ChatListRow) => c.other_name || c.other_username || s.user;
  const expired = !!error && classifyError(error) === 'unauthorized';
  const filtered = findChats(rows ?? [], selected, q);
  const unread = rows?.filter(row => row.unread > 0).length ?? 0;
  const narrowed = !!q || selected !== 'all';

  const shortcut = 'flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl border border-border-subtle bg-surface px-1 py-1.5 text-xs font-bold text-text-primary hover:bg-surface-selected active:bg-surface-selected focus-visible:ring-2 focus-visible:ring-focus sm:text-sm';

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
          title={narrowed ? s.noResults : s.noChats}
          description={narrowed ? undefined : s.noChatsDesc}
          action={narrowed ? (
            <button className="lv-button lv-button-secondary" type="button" onClick={() => { setFilter('all'); setSearch(''); }}>
              {loc('عرض كل المحادثات', 'Show all chats', 'هەموو گفتوگۆکان پیشان بدە')}
            </button>
          ) : undefined}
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
      className="w-full max-w-2xl mx-auto min-h-screen flex flex-col font-sans text-text-secondary"
      dir={dir}
    >
      {/* Header */}
      <div className="sticky top-0 z-40 px-4 py-3 flex items-center justify-between border-b bg-canvas border-border-subtle/60">
        <h1 className="font-bold text-2xl text-text-primary">{s.title}</h1>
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
            type="search"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={s.search}
            aria-label={s.search}
          />
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 px-4 pt-3 pb-1" role="group" data-chat-shortcuts
        aria-label={loc('بدء محادثة', 'Start a chat', 'دەستپێکردنی گفتوگۆ')}>
        <button type="button" data-testid="chats-sellers" className={shortcut}
          aria-label={loc('تواصل مع البائعين', 'Contact sellers', 'پەیوەندی بە فرۆشیاران')}
          onClick={() => setParams(next => { next.set('start', 'seller'); return next; })}>
          <Store className="size-4 shrink-0 text-gold" aria-hidden="true" />
          {loc('البائعين', 'Sellers', 'فرۆشیاران')}
        </button>
        <button type="button" data-testid="chats-contact" className={shortcut} aria-label={s.contact} onClick={openSupportSheet}>
          <LifeBuoy className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
          {loc('الدعم', 'Support', 'پشتگیری')}
        </button>
        <button type="button" data-testid="chats-assistant" className={shortcut} aria-label={s.assistant} onClick={() => navigate('/support')}>
          <Bot className="size-4 shrink-0 text-gold" aria-hidden="true" />
          {loc('الروبوت', 'Bot', 'ڕۆبۆت')}
        </button>
      </div>
      {uid && !expired && <div className="px-4">
        <div className="flex gap-2 items-center justify-between">
          <h2 className="text-text-primary text-sm font-bold">{loc('محادثاتي', 'My chats', 'گفتوگۆکانم')}</h2>
          <Link to="/support?tab=tickets" data-support-history className="flex gap-1.5 items-center min-h-11 text-xs font-bold text-text-secondary">
            <Ticket aria-hidden="true" className="size-4" />
            {loc('متابعة الدعم', 'Support history', 'بەدواداچوونی پشتگیری')}
          </Link>
        </div>
        {(!!rows?.length || narrowed) && (
          <div className="flex flex-wrap gap-1 py-1" role="group" aria-label={loc('تصفية المحادثات', 'Filter chats', 'پاڵاوتنی گفتوگۆکان')}>
            {chatFilters.filter(f => {
              if (selected === f) return true;
              if (f === 'selling') return rows?.some(r => r.store?.mine);
              if (f === 'direct') return rows?.some(r => !r.store && !r.order_id);
              return true;
            }).map(f => (
              <button key={f} type="button" data-chat-filter={f} aria-pressed={selected === f}
                onClick={() => setFilter(f)}
                className={`shrink-0 min-h-11 rounded-full px-2.5 text-xs font-bold focus-visible:ring-2 focus-visible:ring-focus ${selected === f ? 'bg-surface-selected border border-border-subtle text-text-primary' : 'text-text-secondary hover:bg-surface-raised'}`}>
                {filters[f]}{f === 'unread' && unread > 0 ? ' · ' + unread : ''}
              </button>
            ))}
          </div>
        )}
      </div>}
      {sellers && isLoaded && (
        <Suspense fallback={<p role="status" className="text-center">{s.search}</p>}>
          <SellerSheet uid={uid} initial={(params.get('q') ?? '').slice(0, 60)}
            onClose={() => setParams(next => { next.delete('start'); next.delete('q'); return next; }, { replace: true })} />
        </Suspense>
      )}

      <div className="flex-1 pt-2">{listBody}</div>

      {support !== 'never' && (
        <Suspense fallback={null}>
          <SupportSheet open={support === 'open'} onClose={() => setSupport('closed')} />
        </Suspense>
      )}
    </div>
  );
}
