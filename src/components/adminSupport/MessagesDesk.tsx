import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, FileText, ImageIcon, MessageCircle, Mic, Video } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { STRINGS } from '../adminMemberships/strings';
import OrderChatPanel from '../adminOrders/OrderChatPanel';
import { Skeleton } from '../ui/Skeleton';
import { consoleStrings, previewLabel } from './strings';
import { refreshSupportCounts } from './supportCounts';
import { listTime } from '../../lib/chatThread';
import { useDeskOrder } from './deskList';
import { useDeskNews } from './useDeskNews';
import DeskListHead from './DeskListHead';
import DeskSplit, { deskRowProps, tabStopId, useDeskWide } from './DeskSplit';

/**
 * «الرسائل» — every customer who wrote in «محادثة حول هذا الطلب», in one list.
 *
 * Until this screen the only door into an order's thread was that order's own
 * modal, so a customer's message was seen when somebody happened to open the
 * right order, and not otherwise. The list comes from /api/admin/chats
 * (worker/routes/adminChats.ts): the shop's own order threads, the ones waiting
 * on staff first, each with how many customer lines nobody on the team has
 * read.
 *
 * THE THREAD IS THE ORDER MODAL'S OWN PANEL, not a copy of it. `OrderChatPanel`
 * opens the thread through `/api/chats/open`, which joins this admin as a
 * participant, and reading it stamps `last_read_at` — which is what clears the
 * unread count here. One panel means the camera, the file picker and whatever
 * the order chat learns next arrive in both places at once.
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
}

const LIST_POLL_MS = 8_000;
const waits = (r: ChatRow) => r.unread > 0;
const nameOf = (r: ChatRow) => r.customer.name || r.customer.username || r.customer.email || r.customer.id;
const NONE: ChatRow[] = [];

export default function MessagesDesk() {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const loadError = (STRINGS[lang] ?? STRINGS.ar).loadError;
  const wide = useDeskWide();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [rows, setRows] = useState<ChatRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  /** The row as it was opened: under «غير المقروءة» it leaves the list by being read. */
  const [open, setOpen] = useState<ChatRow | null>(null);
  const asked = useRef(0);

  const load = useCallback(
    async (silent = false) => {
      const turn = ++asked.current;
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const d = await api.get<{ chats: ChatRow[] }>(
          `/api/admin/chats${filter === 'unread' ? '?filter=unread' : ''}`,
          // `headers` keeps it out of the GETs api.ts shares: news must not be answered by a read that left before it.
          silent ? { mascot: 'silent', headers: {} } : undefined
        );
        // A slow answer to an older question never replaces a newer one.
        if (turn !== asked.current) return;
        setRows(d.chats || []);
        setError('');
      } catch (e) {
        if (!silent) setError(e instanceof ApiError ? e.message : loadError);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [filter, loadError]
  );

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
  const order = shown.map((r) => r.id);
  const stop = tabStopId(order, open?.id ?? null);

  const openRow = (id: string) => {
    const row = shown.find((r) => r.id === id);
    if (row) setOpen(row);
  };

  /**
   * Opening a thread reads it, and reading it is what clears the badge. The
   * panel says when the server has taken the read, so the row and the counts
   * are asked for then, and not after a guessed delay.
   */
  const onRead = useCallback(() => {
    void refreshSupportCounts();
    void load(true);
  }, [load]);

  const back = () => {
    setOpen(null);
    void load(true);
    void refreshSupportCounts();
  };

  const list = (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <DeskListHead
        title={cs.messagesTitle}
        loading={loading}
        onRefresh={() => {
          release();
          void load();
        }}
        news={news}
        onShowNews={() => {
          release();
          document.querySelector<HTMLElement>('[data-support-chat-list]')?.scrollTo({ top: 0 });
        }}
        wide={wide}
        filter={
          <div className="lv-well flex rounded-full border border-border-subtle p-0.5" role="group" aria-label={cs.messagesTitle}>
            {(['all', 'unread'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => {
                  release();
                  setFilter(f);
                }}
                aria-pressed={filter === f}
                className={`min-h-8 rounded-full border px-3 text-xs font-bold transition-colors ${
                  filter === f ? 'border-border-subtle bg-surface-raised text-text-primary shadow-1' : 'border-transparent text-text-secondary hover:text-text-primary'
                }`}
              >
                {f === 'all' ? cs.allThreads : cs.unreadOnly}
              </button>
            ))}
          </div>
        }
      />

      {error && (
        <div role="alert" className="lv-alert lv-alert-danger text-sm text-text-primary">
          {error}
        </div>
      )}

      {rows === null ? (
        error ? null : (
          <div className="lv-surface divide-y divide-border-subtle overflow-hidden" aria-busy="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-3 p-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ))}
          </div>
        )
      ) : shown.length === 0 ? (
        <div className="lv-surface py-10 text-center text-sm text-text-muted">{cs.messagesEmpty}</div>
      ) : (
        <ul
          {...handlers}
          aria-label={cs.messagesTitle}
          className={`lv-surface divide-y divide-border-subtle ${wide ? 'min-h-0 overflow-y-auto overscroll-contain' : 'overflow-hidden'}`}
          data-support-chat-list
        >
          {shown.map((r) => {
            const k = r.last_message.kind;
            const preview = k === 'deleted' ? cs.deletedLine : r.last_message.body || previewLabel(k, cs);
            const current = open?.id === r.id;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setOpen(r)}
                  data-chat-id={r.id}
                  {...deskRowProps(r.id, current, r.id === stop)}
                  className={`flex w-full items-start gap-3 p-3 text-start transition-colors hover:bg-surface-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
                    current ? 'bg-surface-selected' : r.unread > 0 ? 'bg-surface-raised' : ''
                  }`}
                >
                  <span className="lv-well mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full text-text-secondary">
                    <MessageCircle className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span dir="auto" className={`min-w-0 truncate text-sm ${r.unread > 0 ? 'font-bold text-text-primary' : 'text-text-primary'}`}>
                        {nameOf(r)}
                      </span>
                      <span className="shrink-0 text-[11px] text-text-muted">{listTime(r.last_message.at, lang)}</span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-text-secondary">
                      {!r.last_message.from_customer && <span className="shrink-0 text-text-muted">{cs.fromTeam}:</span>}
                      {k === 'image' && <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                      {k === 'video' && <Video className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                      {k === 'audio' && <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                      {k === 'file' && <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                      <span dir="auto" className="min-w-0 truncate">
                        {preview}
                      </span>
                    </span>
                    <span className="mt-1 flex items-center gap-2 text-[11px] text-text-muted">
                      <span className="min-w-0 truncate">
                        {cs.order} <span className="font-mono">{r.order_id}</span>
                      </span>
                      {r.unread > 0 && (
                        <span className="lv-chip shrink-0 rounded-full px-2 py-0.5 font-bold [--chip:var(--color-info)]">{cs.unreadBadge(r.unread)}</span>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const thread = open && (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-support-chat-thread>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border-subtle bg-surface px-3 py-2">
        {!wide && (
          <button onClick={back} className="inline-flex min-h-11 items-center gap-1 text-xs font-bold text-text-secondary hover:text-text-primary">
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
            {cs.back}
          </button>
        )}
        <span dir="auto" className="min-w-0 break-words text-sm font-bold text-text-primary">
          {nameOf(open)}
        </span>
        <span className="text-xs text-text-secondary">
          {cs.order} <span className="font-mono">{open.order_id}</span>
        </span>
        {open.customer.email && open.customer.email !== nameOf(open) && <span className="break-all text-xs text-text-muted">{open.customer.email}</span>}
      </div>
      {/* The panel is `h-full` inside its parent; this box is the parent,
          and it is what bounds the list so the composer stays on screen. */}
      <div className="lv-surface min-h-0 flex-1 overflow-hidden">
        <OrderChatPanel key={open.order_id} orderId={open.order_id} active customerId={open.customer.id} customerName={nameOf(open)} focusOnOpen={wide} onRead={onRead} />
      </div>
    </div>
  );

  return <DeskSplit wide={wide} openId={open?.id ?? null} order={order} onOpen={openRow} onBack={back} list={list} thread={thread} empty={cs.pickThread} />;
}
