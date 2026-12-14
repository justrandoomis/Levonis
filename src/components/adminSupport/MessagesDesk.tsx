import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, ImageIcon, Mic, Video } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api } from '../../lib/api';
import { toast } from '../../lib/toastStore';
import { statusLabel } from '../orders/format';
import { STRINGS } from '../adminMemberships/strings';
import OrderChatPanel from '../adminOrders/OrderChatPanel';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { Avatar, KeyValueList, SearchInput, StaffNotes, StatusPill, StatusTabs } from '../adminKit';
import { consoleStrings, previewLabel } from './strings';
import { refreshSupportCounts } from './supportCounts';
import { useDeskOrder } from './deskList';
import { useDeskNews } from './useDeskNews';
import DeskListHead from './DeskListHead';
import DeskSplit, { ContextPane, ContextToggle, ThreadPane, deskRowProps, tabStopId, useDeskWide } from './DeskSplit';
import { useDeskExtrasFor } from './useDeskExtras';
import CustomerContext from './CustomerContext';
import { useSupportNav } from './supportNav';
import { waitTone, waitWords } from './waitTime';

/**
 * «الرسائل» — every customer who wrote in «محادثة حول هذا الطلب», in one list.
 *
 * Until this screen the only door into an order's thread was that order's own
 * modal, so a customer's message was seen when somebody happened to open the
 * right order, and not otherwise. The list comes from /api/admin/chats
 * (worker/routes/adminChats.ts): the shop's own order threads, the ones waiting
 * on staff first, each with how many customer lines nobody on the team has
 * read, and — since the admin redesign (2026-12-14) — when the customer last
 * wrote (the waiting timer), a search across names, phones, order ids and
 * the lines themselves, and pages instead of a cap.
 *
 * THE THREAD IS THE ORDER MODAL'S OWN PANEL, not a copy of it. `OrderChatPanel`
 * opens the thread through `/api/chats/open`, which joins this admin as a
 * participant, and reading it stamps `last_read_at` — which is what clears the
 * unread count here. One panel means the camera, the file picker and whatever
 * the order chat learns next arrive in both places at once. The desk lends it
 * the quick replies and «مسودة Claude» (`useExtras`).
 *
 * LIVE, AND STILL UNDER THE POINTER (row 390). The list follows the `desk`
 * channel (./useDeskNews.ts), sits beside the thread on a wide screen
 * (./DeskSplit.tsx), and holds its order while somebody is choosing
 * (./deskList.ts).
 */
interface ChatRow {
  id: string;
  order_id: string;
  order_status: string;
  customer: { id: string; name: string | null; username: string | null; email: string | null };
  last_message: { body: string; kind: string; at: string; from_customer: boolean };
  message_count: number;
  unread: number;
  last_customer_at?: string | null;
}

const LIST_POLL_MS = 8_000;
const PAGE = 50;
const waits = (r: ChatRow) => r.unread > 0;
const nameOf = (r: ChatRow) => r.customer.name || r.customer.username || r.customer.email || r.customer.id;
const NONE: ChatRow[] = [];
const orderTone = (status: string) => (status === 'cancelled' ? ('neutral' as const) : status === 'delivered' ? ('success' as const) : ('info' as const));

/** The open thread: the panel, and the customer beside it. */
function ChatThread({ open, wide, onRead }: { open: ChatRow; wide: boolean; onRead: () => void }) {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const nav = useSupportNav();
  const useExtras = useDeskExtrasFor('chat', open.id);
  const orderLink = (
    <a href={nav.orderHref(open.order_id)} onClick={(e) => nav.openOrder(e, open.order_id)} className="adm-sup-link adm-num" dir="ltr">
      {open.order_id}
    </a>
  );
  return (
    <>
      <ThreadPane
        title={<span dir="auto">{nameOf(open)}</span>}
        label={nameOf(open)}
        subtitle={
          <span className="adm-row adm-sup-subrow">
            <span className="adm-muted">{cs.order}</span>
            {orderLink}
            <StatusPill tone={orderTone(open.order_status)}>{statusLabel(lang, open.order_status)}</StatusPill>
          </span>
        }
        actions={
          <div className="adm-row adm-sup-actions">
            <ContextToggle />
          </div>
        }
      >
        {/* The panel is `h-full` inside its parent; this box is the parent,
            and it is what bounds the list so the composer stays on screen. */}
        <div className="adm-sup-thread" data-support-chat-thread>
          <OrderChatPanel key={open.order_id} orderId={open.order_id} active customerId={open.customer.id} customerName={nameOf(open)} focusOnOpen={wide} onRead={onRead} useExtras={useExtras} />
        </div>
      </ThreadPane>
      <ContextPane title={cs.customer}>
        <CustomerContext userId={open.customer.id} name={nameOf(open)}>
          <KeyValueList
            items={[
              { label: cs.ctxChat, value: orderLink },
              { label: cs.ctxOrderStatus, value: statusLabel(lang, open.order_status) },
            ]}
          />
          <StaffNotes subjectType="chat" subjectId={open.id} compact />
        </CustomerContext>
      </ContextPane>
    </>
  );
}

export default function MessagesDesk() {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const loadError = (STRINGS[lang] ?? STRINGS.ar).loadError;
  const retry = (STRINGS[lang] ?? STRINGS.ar).retry;
  const wide = useDeskWide();
  const nav = useSupportNav();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ChatRow[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  /** The row as it was opened: under «غير المقروءة» it leaves the list by being read. */
  const [open, setOpen] = useState<ChatRow | null>(null);
  /** A thread the address asked for, opened once its row is on screen. */
  const wanted = useRef<string | null>(nav.target?.desk === 'messages' ? nav.target.id : null);
  const asked = useRef(0);
  const shownCount = useRef(0);
  shownCount.current = rows?.length ?? 0;
  const listRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    if (nav.target?.desk === 'messages') wanted.current = nav.target.id;
  }, [nav.target]);
  useEffect(() => nav.setOpen('messages', open?.id ?? null), [nav, open]);

  /** After the filter's own address: the search and the page. */
  const tail = useCallback(
    (limit: number, offset: number) => {
      const extra = new URLSearchParams();
      if (q) extra.set('q', q);
      extra.set('limit', String(limit));
      if (offset) extra.set('offset', String(offset));
      return `${filter === 'unread' ? '&' : '?'}${extra.toString()}`;
    },
    [filter, q]
  );

  const load = useCallback(
    async (silent = false) => {
      const turn = ++asked.current;
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const limit = silent ? Math.min(100, Math.max(PAGE, shownCount.current)) : PAGE;
        const d = await api.get<{ chats: ChatRow[]; has_more?: boolean }>(
          `/api/admin/chats${filter === 'unread' ? '?filter=unread' : ''}` + tail(limit, 0),
          // `headers` keeps it out of the GETs api.ts shares: news must not be answered by a read that left before it.
          silent ? { mascot: 'silent', headers: {} } : undefined
        );
        // A slow answer to an older question never replaces a newer one.
        if (turn !== asked.current) return;
        const chats = d.chats || [];
        setRows(chats);
        setHasMore(d.has_more === true);
        setError('');
        if (wanted.current) {
          const hit = chats.find((r) => r.id === wanted.current);
          if (hit) setOpen(hit);
          wanted.current = null;
        }
      } catch {
        if (!silent) setError(loadError);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [filter, tail, loadError]
  );

  const loadMore = async () => {
    if (more || !rows) return;
    setMore(true);
    const turn = asked.current;
    try {
      const d = await api.get<{ chats: ChatRow[]; has_more?: boolean }>(`/api/admin/chats${filter === 'unread' ? '?filter=unread' : ''}` + tail(PAGE, rows.length), {
        mascot: 'silent',
      });
      if (turn !== asked.current) return;
      setRows((prev) => {
        const seen = new Set((prev ?? []).map((r) => r.id));
        return [...(prev ?? []), ...(d.chats || []).filter((r) => !seen.has(r.id))];
      });
      setHasMore(d.has_more === true);
    } catch {
      toast.error(loadError);
    } finally {
      setMore(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load]);

  // On a phone an open thread covers the list, which is read again on the way back.
  useDeskNews(
    () => {
      void refreshSupportCounts();
      return wide || !open ? load(true) : undefined;
    },
    { wants: (e) => e.type === 'message' || e.type === 'change' || e.type === 'read', pollMs: LIST_POLL_MS }
  );

  const { rows: shown, news, release, handlers } = useDeskOrder(rows ?? NONE, waits);
  const order = useMemo(() => shown.map((r) => r.id), [shown]);
  const stop = tabStopId(order, open?.id ?? null);

  const openRow = useCallback(
    (id: string) => {
      const row = shown.find((r) => r.id === id);
      if (row) setOpen(row);
    },
    [shown]
  );

  /**
   * Opening a thread reads it, and reading it is what clears the badge. The
   * panel says when the server has taken the read, so the row and the counts
   * are asked for then, and not after a guessed delay.
   */
  const onRead = useCallback(() => {
    void refreshSupportCounts();
    void load(true);
  }, [load]);

  const back = useCallback(() => {
    setOpen(null);
    void load(true);
    void refreshSupportCounts();
  }, [load]);

  const list = (
    <>
      <DeskListHead
        loading={loading}
        onRefresh={() => {
          release();
          void load();
        }}
        news={news}
        onShowNews={() => {
          release();
          listRef.current?.scrollTo({ top: 0 });
        }}
        wide={wide}
        onHelp={nav.help}
        views={
          <StatusTabs
            label={cs.messagesTitle}
            value={filter}
            onChange={(f) => {
              release();
              setFilter(f === 'unread' ? 'unread' : 'all');
            }}
            options={[
              { id: 'all', label: cs.allThreads },
              { id: 'unread', label: cs.unreadOnly },
            ]}
          />
        }
        search={
          <SearchInput
            value={q}
            onChange={(v) => {
              release();
              setQ(v.trim());
            }}
            placeholder={cs.searchThreads}
          />
        }
      />

      {error && (
        <div role="alert" className="adm-sup-error">
          <p>{error}</p>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            {retry}
          </Button>
        </div>
      )}

      {rows === null ? (
        error ? null : (
          <div className="adm-sup-rows" aria-busy="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="adm-sup-skelrow">
                <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                <div className="adm-grow adm-stack">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ))}
          </div>
        )
      ) : shown.length === 0 ? (
        <p className="adm-sup-empty">{q ? cs.emptySearch : cs.messagesEmpty}</p>
      ) : (
        <div className="adm-sup-rows">
          <ul ref={listRef} {...handlers} aria-label={cs.messagesTitle} className="adm-sup-ul" data-support-chat-list>
            {shown.map((r) => {
              const k = r.last_message.kind;
              const preview = k === 'deleted' ? cs.deletedLine : r.last_message.body || previewLabel(k, cs);
              const current = open?.id === r.id;
              const waiting = r.unread > 0;
              const since = waiting && r.last_customer_at ? r.last_customer_at : r.last_message.at;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(r)}
                    data-chat-id={r.id}
                    {...deskRowProps(r.id, current, r.id === stop)}
                    className="adm-sup-row"
                    data-waiting={waiting || undefined}
                  >
                    <Avatar name={nameOf(r)} size={36} />
                    <span className="adm-sup-row-main">
                      <span className="adm-sup-row-top">
                        <span dir="auto" className="adm-sup-name adm-trunc">
                          {nameOf(r)}
                        </span>
                        <span className="adm-sup-wait" data-tone={waiting ? waitTone(since) : 'quiet'} title={waiting ? cs.waitingFor : cs.lastLine}>
                          {waitWords(since, lang)}
                        </span>
                      </span>
                      <span className="adm-sup-row-sub adm-sup-preview">
                        {!r.last_message.from_customer && <span className="adm-muted">{cs.fromTeam}:</span>}
                        {k === 'image' && <ImageIcon aria-hidden />}
                        {k === 'video' && <Video aria-hidden />}
                        {k === 'audio' && <Mic aria-hidden />}
                        {k === 'file' && <FileText aria-hidden />}
                        <span dir="auto" className="adm-trunc">
                          {preview}
                        </span>
                      </span>
                      <span className="adm-sup-row-meta">
                        <span className="adm-trunc adm-grow">
                          {cs.order} <bdi className="adm-num">{r.order_id}</bdi> · {statusLabel(lang, r.order_status)}
                        </span>
                        {r.unread > 0 && (
                          <StatusPill tone="info" dot={false}>
                            {cs.unreadBadge(r.unread)}
                          </StatusPill>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {hasMore && (
            <div className="adm-sup-more">
              <Button variant="secondary" size="sm" loading={more} onClick={() => void loadMore()} data-desk-more>
                {cs.loadMore}
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );

  const thread = open && <ChatThread open={open} wide={wide} onRead={onRead} />;

  return <DeskSplit wide={wide} openId={open?.id ?? null} order={order} onOpen={openRow} onBack={back} onHelp={nav.help} list={list} thread={thread} empty={cs.pickThread} />;
}
