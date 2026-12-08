/**
 * THE STORE'S INBOX — the conversations the store owns, newest activity first.
 *
 * Self-contained (reads /api/merchant/inbox only), so the wave-3 workspace can
 * mount it at `/merchant/inbox` unchanged; today it is the dashboard's
 * «الرسائل» tab. What it lists is decided by the server: the store's threads
 * the owner is a member of — a customer's message to the store, a store
 * order's thread, a custom request's thread. Search runs on the server (the
 * customer's name, the order or request number, and the words of the
 * messages), so a thread from last year is as findable as today's.
 *
 * A thread opens in the Chat page (attachments, voice notes, files as today).
 * On a store's own subdomain that page lives on the main site, which shares
 * the session.
 *
 * LIVE (DECISIONS row 390): an event in any of the account's conversations
 * reads the first page again, with the search and the filters as they are,
 * because only the server knows whether the thread belongs under them. Pages
 * already loaded below stay. A store's subdomain has no live address, so there
 * the same quiet read runs on a timer.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle, Search } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import { useStore } from '../../../StoreContext';
import { useLiveEvents, useLiveSync } from '../../../lib/chatLive';
import { listView } from '../../../lib/listView';
import { listPreview } from '../../../lib/chatList';
import { kindWord, useChatWords, type ChatWords } from '../../chat/thread/words';
import { Segmented } from '../../ui/Segmented';
import { Badge, StatusChip } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Switch } from '../../ui/Switch';
import { Input } from '../../ui/Field';
import { EmptyState, ErrorState } from '../../ui/AsyncStates';
import { ListRowsSkeleton } from '../../ui/DashboardSkeletons';
import { useMainSiteHref } from '../dashboard/ui';
import { relTime } from '../notifications/notificationKinds';
import { merchantInboxApi, type InboxKind, type InboxThread } from './merchantInboxApi';

/** A voice note or a file without words comes as a bare sign (🎤) for the clients of before: here it has its name. */
function previewOf(t: InboxThread, w: ChatWords): string {
  const { what, text } = listPreview({ last_message: t.last_message ?? '', last_at: t.last_message_at, last_kind: t.last_kind });
  return text || (what && what !== 'empty' ? kindWord(what, w) : '') || w.noMessages;
}

type KindFilter = 'all' | InboxKind;

/** The first page read again, with what was loaded below it: nothing twice, and nothing from above its last line. */
export function withFreshPage(prev: InboxThread[] | null, page: InboxThread[], more: boolean): InboxThread[] {
  if (!prev || !more || !page.length) return page;
  const fresh = new Set(page.map((t) => t.id));
  const end = page[page.length - 1].last_message_at ?? '';
  return [...page, ...prev.filter((t) => !fresh.has(t.id) && (t.last_message_at ?? '') <= end)];
}

export default function MerchantInbox({ focusThreadId }: { focusThreadId?: string | null }) {
  const { loc } = useLanguage();
  const { store: hostStore } = useStore();
  const mainHref = useMainSiteHref();
  const [kind, setKind] = useState<KindFilter>('all');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [rows, setRows] = useState<InboxThread[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);
  const w = useChatWords();
  const [typing, setTyping] = useState<Record<string, number>>({});
  const shown = useRef<InboxThread[] | null>(null);
  shown.current = rows;

  // Server search, debounced: one request per pause, not per keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setTerm(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  const params = useCallback(
    (c?: string | null) => ({ q: term, kind: kind === 'all' ? '' : kind, unread: unreadOnly, cursor: c, limit: 30 }) as const,
    [term, kind, unreadOnly]
  );

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const page = await merchantInboxApi.list(params());
      if (mine !== seq.current) return;
      setRows(page.threads);
      setCursor(page.next_cursor);
    } catch (e) {
      if (mine === seq.current) setError(e);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    void load();
  }, [load]);

  // The same question again, quietly: no skeleton, no error over rows that are fine.
  const quiet = useRef(0);
  const refresh = useCallback(async () => {
    const mine = seq.current;
    const turn = ++quiet.current;
    try {
      const page = await merchantInboxApi.list({ ...params(), quiet: true });
      // A filter changed, or more news came: that read is the newer one.
      if (mine !== seq.current || turn !== quiet.current) return;
      const next = withFreshPage(shown.current, page.threads, !!page.next_cursor);
      if (next.length === page.threads.length) setCursor(page.next_cursor);
      setRows(next);
      setError(null);
    } catch {
      /* the next event or tick asks again */
    }
  }, [params]);
  const soon = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(soon.current), []);
  useLiveEvents((e) => {
    if (e.type === 'typing') return setTyping((t) => ({ ...t, [e.chat_id]: e.typing ? Date.now() + Math.min(6_000, e.ttl_ms) : 0 }));
    if (e.type !== 'message' && e.type !== 'change') return;
    if (e.type === 'message') setTyping((t) => (t[e.chat_id] ? { ...t, [e.chat_id]: 0 } : t));
    // Ten photos are ten events and one question.
    window.clearTimeout(soon.current);
    soon.current = window.setTimeout(() => void refresh(), 250);
  }, !hostStore);
  useLiveSync(refresh, { enabled: !hostStore, pollMs: 10_000 });
  useEffect(() => {
    if (!hostStore) return;
    const ask = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(ask, 15_000);
    document.addEventListener('visibilitychange', ask);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [hostStore, refresh]);
  // The last «typing» ends by itself.
  useEffect(() => {
    const ends = Object.values(typing).filter((at) => at > Date.now());
    if (!ends.length) return;
    const timer = window.setTimeout(() => setTyping((t) => Object.fromEntries(Object.entries(t).filter(([, at]) => at > Date.now()))), Math.min(...ends) - Date.now() + 20);
    return () => window.clearTimeout(timer);
  }, [typing]);

  const more = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await merchantInboxApi.list(params(cursor));
      setRows((prev) => [...(prev ?? []), ...page.threads.filter((t) => !(prev ?? []).some((p) => p.id === t.id))]);
      setCursor(page.next_cursor);
    } catch (e) {
      setError(e);
    } finally {
      setLoadingMore(false);
    }
  };

  const view = listView(rows, loading, error);
  const contextLabel = (t: InboxThread) =>
    t.kind === 'order'
      ? loc(`طلب ${t.context_id}`, `Order ${t.context_id}`, `داواکاری ${t.context_id}`)
      : t.kind === 'request'
        ? loc('طلب مخصص', 'Custom request', 'داواکاریی تایبەت')
        : loc('رسالة مباشرة', 'Direct message', 'نامەی ڕاستەوخۆ');

  return (
    <section className="min-w-0" aria-labelledby="merchant-inbox-title" data-merchant-inbox>
      <h2 id="merchant-inbox-title" className="mb-3 text-[15px] font-bold text-text-primary">
        {loc('رسائل المتجر', 'Store messages', 'نامەکانی فرۆشگا')}
      </h2>

      <div className="mb-3 space-y-2">
        <label className="relative block">
          <span className="sr-only">{loc('ابحث في الرسائل', 'Search messages', 'گەڕان لە نامەکان')}</span>
          <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={loc('الاسم أو رقم الطلب أو كلمة', 'Customer name, order number, or a word from the chat', 'ناو، ژمارەی داواکاری یان وشەیەک')}
            className="ps-9"
            data-merchant-inbox-search
          />
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Segmented
            size="sm"
            group="merchant-inbox-kind"
            label={loc('نوع المحادثة', 'Conversation type', 'جۆری گفتوگۆ')}
            value={kind}
            onChange={(id) => setKind(id as KindFilter)}
            className="w-full min-w-0 sm:max-w-md"
            items={[
              { id: 'all', label: loc('الكل', 'All', 'هەموو') },
              { id: 'direct', label: loc('مباشرة', 'Direct', 'ڕاستەوخۆ') },
              { id: 'order', label: loc('طلبات', 'Orders', 'داواکاری') },
              { id: 'request', label: loc('مخصصة', 'Custom', 'تایبەت') },
            ]}
          />
          <Switch
            label={loc('غير المقروءة فقط', 'Unread only', 'تەنها نەخوێندراوەکان')}
            checked={unreadOnly}
            onChange={setUnreadOnly}
            className="shrink-0 self-end sm:self-auto"
          />
        </div>
      </div>

      {view === 'skeleton' && <ListRowsSkeleton rows={5} />}
      {view === 'error' && <ErrorState error={error} onRetry={() => void load()} compact />}
      {view === 'empty' && (
        <EmptyState
          compact
          icon={<MessageCircle aria-hidden="true" className="h-6 w-6" />}
          title={
            term || unreadOnly || kind !== 'all'
              ? loc('لا محادثات تطابق هذا', 'No conversations match this', 'هیچ گفتوگۆیەک لەگەڵ ئەمە ناگونجێت')
              : loc('لا رسائل بعد', 'No messages yet', 'هێشتا نامە نییە')
          }
          description={
            term || unreadOnly || kind !== 'all'
              ? undefined
              : loc(
                  'حين يراسل زبون متجرك، أو يسأل عن طلب، تظهر المحادثة هنا.',
                  'When a customer messages your store or asks about an order, the conversation appears here.',
                  'کاتێک کڕیارێک نامە بۆ فرۆشگاکەت دەنێرێت یان دەربارەی داواکارییەک دەپرسێت، گفتوگۆکە لێرە دەردەکەوێت.'
                )
          }
        />
      )}
      {view === 'stale' && (
        <p role="status" className="mb-2 text-[12px] text-warning">
          {loc('تعذّر التحديث. هذه آخر نسخة محمّلة.', 'Could not refresh. This is the last loaded copy.', 'نوێ نەکرایەوە. ئەمە دوایین وەشانی بارکراوە.')}
        </p>
      )}

      {(view === 'rows' || view === 'refreshing' || view === 'stale') && (
        <>
          <ul className="lv-surface divide-y divide-border-subtle overflow-hidden" aria-busy={view === 'refreshing' || undefined}>
            {(rows ?? []).map((t) => {
              const name = t.customer?.name || t.customer?.username || loc('زبون', 'Customer', 'کڕیار');
              const path = `/chat/${encodeURIComponent(t.id)}`;
              const inner = (
                <>
                  <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-full lv-well text-[14px] font-bold text-text-secondary">
                    {name.trim().slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={`min-w-0 truncate text-[13.5px] ${t.unread ? 'font-bold text-text-primary' : 'text-text-secondary'}`}>
                        <bdi>{name}</bdi>
                      </span>
                      {t.last_message_at && (
                        <time dateTime={t.last_message_at} className="ms-auto shrink-0 text-[11.5px] text-text-muted">
                          {relTime(t.last_message_at, loc)}
                        </time>
                      )}
                    </span>
                    <span className="mt-1 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-text-muted">
                        {(typing[t.id] ?? 0) > Date.now() ? (
                          <span className="text-gold">{w.typing}</span>
                        ) : t.last_kind === 'deleted' ? (
                          <i>{t.last_from === 'store' ? w.deletedMine : w.deletedTheirs}</i>
                        ) : (
                          <>
                            {t.last_from === 'store' && <span>{w.you}: </span>}
                            <bdi>{previewOf(t, w)}</bdi>
                          </>
                        )}
                      </span>
                      {t.unread > 0 && (
                        <>
                          <Badge tone="accent">{t.unread}</Badge>
                          <span className="sr-only">{loc('رسائل غير مقروءة', 'unread messages', 'نامەی نەخوێندراوە')}</span>
                        </>
                      )}
                    </span>
                    <StatusChip tone={t.kind === 'order' ? 'info' : 'neutral'} className="mt-1.5">
                      <bdi>{contextLabel(t)}</bdi>
                    </StatusChip>
                  </span>
                </>
              );
              const cls = `flex min-h-16 items-start gap-3 px-3 py-3 transition-colors hover:bg-surface-raised focus-visible:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
                focusThreadId === t.id ? 'bg-surface-selected' : ''
              }`;
              return (
                <li key={t.id} data-merchant-thread={t.kind}>
                  {hostStore ? (
                    <a href={mainHref(path)} className={cls}>
                      {inner}
                    </a>
                  ) : (
                    <Link to={path} className={cls}>
                      {inner}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
          {cursor && (
            <Button variant="secondary" block onClick={more} loading={loadingMore} className="mt-3">
              {loc('عرض المزيد', 'Show more', 'زیاتر')}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
