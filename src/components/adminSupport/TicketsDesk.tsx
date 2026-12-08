import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, MessageSquare } from 'lucide-react';
import { useAuth } from '../../AuthContext';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { chatApi } from '../../lib/chatAccount';
import type { Reply, SupportLine } from '../../lib/supportOutbox';
import { useSupportThread } from '../../lib/useSupportThread';
import { STRINGS, type S } from '../adminMemberships/strings';
import SupportThread from '../support/SupportThread';
import { IconButton } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { consoleStrings } from './strings';
import { refreshSupportCounts } from './supportCounts';
import { useDeskOrder, waitingFirst } from './deskList';
import { useDeskNews } from './useDeskNews';
import DeskListHead from './DeskListHead';
import DeskSplit, { deskRowProps, tabStopId, useDeskWide } from './DeskSplit';
import { useQuickReplies } from './useQuickReplies';

/**
 * «التذاكر» — the ticket queue, and the thread an agent answers from beside it.
 *
 * THE QUEUE: tickets waiting for the team first, and inside that the server's
 * own order (PRO priority, then age; the age is always visible). It is live on
 * the `desk` channel and holds its order under the pointer (./deskList.ts).
 *
 * THE THREAD is the customer's own (../support/SupportThread.tsx), read from
 * the other side: the composer pinned under a list that scrolls by itself,
 * the customer's next line arriving while it is open, a picked file on screen
 * before its first byte leaves, and a line that did not go out kept where it
 * was written with a way to try again. What only the desk has is here: the
 * state, what the assistant handed over, and the quick replies, which fill the
 * box and never send.
 */

interface AdminTicket {
  id: string;
  subject: string;
  order_id: string | null;
  unit_id: string | null;
  priority: number;
  state: 'open' | 'waiting_customer' | 'waiting_staff' | 'resolved';
  created_at: string;
  updated_at: string;
  message_count?: number;
  user_id?: string;
  email?: string | null;
  username?: string | null;
}

type L3 = { ar: string; en: string; ckb: string };

/**
 * «من المساعد» — WHAT THE SUPPORT ASSISTANT HANDED OVER (0209).
 *
 * The triage in closed-set values, already labelled by the server from the
 * curated set in all three languages (worker/lib/assist/handoff.ts
 * `handoffForStaff`), and the photos, clips and voice notes the customer
 * attached in the assistant chat. Staff only: the customer never reads this
 * summary back.
 */
interface TicketHandoff {
  model: string | null;
  symptom: { key: string; label: L3 } | null;
  /** The part a fault was named in, when no symptom was named (absent on a summary stored before it existed). */
  part?: { key: string; label: L3 } | null;
  tried: Array<{ key: string; text: L3 }>;
  code: string | null;
  products: Array<{ id: string; slug: string; name: string; name_ar: string; name_ku: string }>;
  attachments: number;
}
interface TicketAttachment {
  kind: 'image' | 'video' | 'audio';
  file_url: string;
  mime: string;
  bytes: number;
  created_at: string;
}
type ThreadReply = { ticket: AdminTicket; messages: SupportLine[]; handoff?: TicketHandoff | null; attachments?: TicketAttachment[] };

/** A state is information: a flat chip in its tone (build plan §5). */
const STATE_STYLES: Record<AdminTicket['state'], string> = {
  open: 'lv-chip [--chip:var(--color-info)]',
  waiting_customer: 'lv-chip [--chip:var(--color-warning)]',
  waiting_staff: 'lv-chip [--chip:var(--color-gold)]',
  resolved: 'lv-chip [--chip:var(--color-success)]',
};

function ticketStateLabel(s: S, state: AdminTicket['state']): string {
  if (state === 'open') return s.stateOpen;
  if (state === 'waiting_customer') return s.stateWaitingCustomer;
  if (state === 'waiting_staff') return s.stateWaitingStaff;
  return s.stateResolved;
}

function ageOf(iso: string, s: S): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)} ${s.days}`;
}

/** How often an open thread and the queue are read again with no live connection. */
const THREAD_POLL_MS = 10_000;
const QUEUE_POLL_MS = 30_000;

/** The summary and attachments from the assistant, folded so the thread keeps its height. */
function AssistantPanel({
  handoff,
  attachments,
  startOpen,
  lang,
  cs,
}: {
  handoff: TicketHandoff | null;
  attachments: TicketAttachment[];
  /** Folded on a phone, where it would leave no room for the conversation. */
  startOpen: boolean;
  lang: string;
  cs: ReturnType<typeof consoleStrings>;
}) {
  const pick = (l: L3) => (lang === 'en' ? l.en : lang === 'ckb' ? l.ckb : l.ar);
  const productName = (p: TicketHandoff['products'][number]) =>
    (lang === 'en' ? p.name : lang === 'ckb' ? p.name_ku || p.name_ar : p.name_ar) || p.name || p.id;
  return (
    <details open={startOpen} className="lv-surface shrink-0 p-3 text-xs" data-ticket-handoff>
      <summary className="cursor-pointer select-none text-xs font-black text-text-primary">{cs.fromAssistant}</summary>
      {handoff && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-text-secondary">
          {handoff.model && (
            <>
              <dt className="font-bold">{cs.hfPrinter}</dt>
              <dd className="text-text-primary">{handoff.model === 'other' ? cs.hfOtherPrinter : handoff.model}</dd>
            </>
          )}
          {handoff.symptom && (
            <>
              <dt className="font-bold">{cs.hfProblem}</dt>
              <dd className="text-text-primary">{pick(handoff.symptom.label)}</dd>
            </>
          )}
          {!handoff.symptom && handoff.part && (
            <>
              <dt className="font-bold">{cs.hfPart}</dt>
              <dd className="text-text-primary">{pick(handoff.part.label)}</dd>
            </>
          )}
          {handoff.code && (
            <>
              <dt className="font-bold">{cs.hfCode}</dt>
              <dd className="font-mono text-text-primary" dir="ltr">
                {handoff.code}
              </dd>
            </>
          )}
          {handoff.tried.length > 0 && (
            <>
              <dt className="font-bold">{cs.hfTried}</dt>
              <dd>
                <ol className="list-decimal space-y-0.5 ps-4 text-text-primary">
                  {handoff.tried.map((t) => (
                    <li key={t.key}>{pick(t.text)}</li>
                  ))}
                </ol>
              </dd>
            </>
          )}
          {handoff.products.length > 0 && (
            <>
              <dt className="font-bold">{cs.hfProducts}</dt>
              <dd className="flex flex-wrap gap-x-2 gap-y-0.5">
                {handoff.products.map((p) => (
                  <a key={p.id} href={`/product/${encodeURIComponent(p.slug || p.id)}`} target="_blank" rel="noopener noreferrer" className="text-gold underline">
                    {productName(p)}
                  </a>
                ))}
              </dd>
            </>
          )}
        </dl>
      )}
      {attachments.length > 0 && (
        <div className="mt-2">
          <div className="mb-1 font-bold text-text-secondary">{cs.hfAttachments}</div>
          <div className="flex flex-wrap gap-2">
            {attachments.map((a) =>
              a.kind === 'image' ? (
                <a key={a.file_url} href={a.file_url} target="_blank" rel="noopener noreferrer" aria-label={cs.openImage} title={cs.openImage}>
                  <img src={a.file_url} alt="" referrerPolicy="no-referrer" className="h-24 w-24 rounded-lg bg-black/30 object-cover" />
                </a>
              ) : a.kind === 'video' ? (
                <video key={a.file_url} src={a.file_url} controls playsInline preload="metadata" className="h-24 w-40 rounded-lg bg-black" />
              ) : (
                <audio key={a.file_url} src={a.file_url} controls preload="metadata" className="w-60 max-w-full" />
              )
            )}
          </div>
        </div>
      )}
    </details>
  );
}

const waits = (t: AdminTicket) => t.state === 'open' || t.state === 'waiting_staff';
const whoOf = (t: AdminTicket) => t.username || t.email || t.user_id || '—';
const STATES = ['open', 'waiting_customer', 'waiting_staff', 'resolved'] as const;
const NONE: AdminTicket[] = [];

function TicketThread({
  id,
  wide,
  onBack,
  onChanged,
}: {
  id: string;
  wide: boolean;
  onBack: () => void;
  /** The ticket moved: its row is patched, and the queue re-read when `reread`. */
  onChanged: (id: string, patch: Partial<AdminTicket>, reread: boolean) => void;
}) {
  const { lang } = useLanguage();
  const { user } = useAuth();
  const s: S = STRINGS[lang] ?? STRINGS.ar;
  const cs = consoleStrings(lang);
  const [busy, setBusy] = useState(false);
  const [stateError, setStateError] = useState('');
  const userId = user?.id ?? '';
  const thread = useSupportThread<ThreadReply>({
    userId,
    kind: 'ticket',
    id,
    side: 'staff',
    pollMs: THREAD_POLL_MS,
    loadError: s.loadError,
    onStored: (r: Reply) => {
      const patch = {
        state: (r.ticket_state as AdminTicket['state'] | undefined) ?? ('waiting_customer' as const),
        ...(typeof r.updated_at === 'string' ? { updated_at: r.updated_at } : {}),
      };
      thread.setData((d) => d && { ...d, ticket: { ...d.ticket, ...patch } });
      onChanged(id, patch, false);
      void refreshSupportCounts();
    },
  });
  const ticket = thread.data?.ticket;
  const handoff = thread.data?.handoff ?? null;
  const attachments = thread.data?.attachments ?? [];

  /**
   * A STATE CHANGE REFRESHES THE QUEUE: moving a ticket to «محلولة» takes it
   * out of the default queue, so the list has to be read again; the thread is
   * patched in place.
   */
  const changeState = async (next: string) => {
    if (!next) return;
    setBusy(true);
    setStateError('');
    try {
      await chatApi.patch(`/api/support/admin/tickets/${id}`, { state: next });
      const state = next as AdminTicket['state'];
      thread.setData((d) => d && { ...d, ticket: { ...d.ticket, state } });
      onChanged(id, { state }, true);
      void refreshSupportCounts();
    } catch (e) {
      setStateError(e instanceof ApiError ? e.message : s.loadError);
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <IconButton variant="ghost" onClick={onBack} label={s.tabQueue} title={s.tabQueue} icon={<ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />} />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-support-thread>
      <div className="lv-surface shrink-0 space-y-1 px-3 py-2">
        {!wide && !ticket && back}
        {ticket && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {!wide && back}
              <span dir="auto" className="min-w-0 flex-1 break-words text-sm font-bold text-text-primary" style={{ flexBasis: '60%' }}>
                {ticket.subject}
              </span>
              {ticket.priority === 1 && <span className="lv-chip rounded-full px-2 py-0.5 text-[11px] font-bold [--chip:var(--color-gold)]">{s.proBadge}</span>}
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATE_STYLES[ticket.state]}`}>{ticketStateLabel(s, ticket.state)}</span>
              <span className="text-[11px] font-bold text-text-muted">
                {s.colAge}: {ageOf(ticket.created_at, s)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 text-xs text-text-muted">
                <span className="break-all">{ticket.email || ticket.username || ticket.user_id}</span>
                {ticket.order_id && <span className="font-mono"> · {ticket.order_id}</span>}
                <bdi className="block break-all font-mono" data-ticket-id-shown>{ticket.id}</bdi>
              </div>
              <select
                className="lv-input w-auto min-h-9 px-2 py-1.5 text-xs disabled:opacity-50"
                value=""
                disabled={busy}
                onChange={(e) => void changeState(e.target.value)}
                aria-label={s.moveTo}
              >
                <option value="" disabled>
                  {s.moveTo}
                </option>
                {STATES.filter((st) => st !== ticket.state).map((st) => (
                  <option key={st} value={st}>
                    {ticketStateLabel(s, st)}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        {stateError && (
          <p role="alert" className="text-xs text-danger">
            {stateError}
          </p>
        )}
      </div>
      {thread.data && ticket ? (
        <div className="lv-surface flex min-h-0 flex-1 flex-col overflow-hidden">
          <SupportThread
            userId={userId}
            threadKey={`ticket:${id}`}
            lines={thread.lines}
            staff
            names={{ staff: s.staffLabel, customer: whoOf(ticket) }}
            placeholder={s.replyPlaceholder}
            onText={thread.send}
            onFiles={thread.sendFiles}
            onRetry={thread.retry}
            onDiscard={thread.discard}
            focusOnOpen={wide}
            useExtras={useQuickReplies}
            header={
              handoff || attachments.length > 0 ? <AssistantPanel handoff={handoff} attachments={attachments} startOpen={wide} lang={lang} cs={cs} /> : undefined
            }
          />
        </div>
      ) : thread.error ? (
        <div role="alert" className="lv-surface space-y-2 py-8 text-center text-sm text-danger">
          <p>{thread.error}</p>
          <button type="button" onClick={() => void thread.reload()} className="lv-button lv-button-secondary px-4">
            {s.retry}
          </button>
        </div>
      ) : (
        <div className="lv-surface flex-1 space-y-3 p-4" aria-busy="true" aria-label={s.loading}>
          <Skeleton className="h-12 w-56 rounded-xl" />
          <Skeleton className="ms-auto h-16 w-56 rounded-xl" />
        </div>
      )}
    </div>
  );
}

export default function TicketsDesk() {
  const { lang } = useLanguage();
  const s: S = STRINGS[lang] ?? STRINGS.ar;
  const cs = consoleStrings(lang);
  const wide = useDeskWide();
  const [stateFilter, setStateFilter] = useState('');
  const [tickets, setTickets] = useState<AdminTicket[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const asked = useRef(0);
  const listRef = useRef<HTMLUListElement | null>(null);

  /** `silent` for news: no spinner, no error banner. */
  const load = useCallback(
    async (silent = false) => {
      const turn = ++asked.current;
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const qs = stateFilter ? `?state=${encodeURIComponent(stateFilter)}` : '';
        const d = await api.get<{ tickets: AdminTicket[] }>(`/api/support/admin/tickets${qs}`, silent ? { mascot: 'silent', headers: {} } : undefined);
        if (turn !== asked.current) return;
        setTickets(waitingFirst(d.tickets || [], waits));
        setError('');
      } catch (e) {
        if (!silent) setError(e instanceof ApiError ? e.message : s.loadError);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [stateFilter, s.loadError]
  );

  useEffect(() => {
    void load();
  }, [load]);

  useDeskNews(
    () => {
      void refreshSupportCounts();
      return wide || !openId ? load(true) : undefined;
    },
    { wants: (e) => e.type === 'ticket' && e.kind === 'ticket', pollMs: QUEUE_POLL_MS }
  );

  const { rows: shown, news, release, handlers } = useDeskOrder(tickets ?? NONE, waits);
  const order = shown.map((t) => t.id);
  const stop = tabStopId(order, openId);

  const onChanged = useCallback(
    (id: string, patch: Partial<AdminTicket>, reread: boolean) => {
      setTickets((prev) => prev && prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
      if (reread) void load(true);
    },
    [load]
  );
  const back = () => {
    setOpenId(null);
    void load(true);
  };

  const list = (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <DeskListHead
        title={cs.tabTickets}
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
        filter={
          <select
            className="lv-input w-auto min-h-9 px-2 py-1.5 text-xs"
            value={stateFilter}
            onChange={(e) => {
              release();
              setStateFilter(e.target.value);
            }}
            aria-label={s.qState}
          >
            <option value="">{s.unresolved}</option>
            <option value="all">{s.all}</option>
            {STATES.map((st) => (
              <option key={st} value={st}>
                {ticketStateLabel(s, st)}
              </option>
            ))}
          </select>
        }
      />
      {error && (
        <div role="alert" className="lv-alert lv-alert-danger text-sm text-text-primary">
          {error}{' '}
          <button onClick={() => void load()} className="underline">
            {s.retry}
          </button>
        </div>
      )}
      {tickets === null ? (
        error ? null : (
          <div className="lv-surface divide-y divide-border-subtle overflow-hidden" aria-busy="true" aria-label={s.loading}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-2 p-3">
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-24" />
              </div>
            ))}
          </div>
        )
      ) : shown.length === 0 ? (
        <div className="lv-surface py-10 text-center text-text-muted">{s.ticketsEmpty}</div>
      ) : (
        <ul
          ref={listRef}
          {...handlers}
          aria-label={s.queueTitle}
          className={`lv-surface divide-y divide-border-subtle ${wide ? 'min-h-0 overflow-y-auto overscroll-contain' : 'overflow-hidden'}`}
          data-support-ticket-list
        >
          {shown.map((t) => {
            const current = openId === t.id;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(t.id)}
                  data-ticket-id={t.id}
                  {...deskRowProps(t.id, current, t.id === stop)}
                  className={`w-full p-3 text-start transition-colors hover:bg-surface-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
                    current ? 'bg-surface-selected' : waits(t) ? 'bg-surface-raised' : ''
                  }`}
                >
                  <span className="flex items-start justify-between gap-2">
                    <span dir="auto" className={`min-w-0 break-words text-sm text-text-primary ${waits(t) ? 'font-bold' : ''}`}>
                      {t.subject}
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${STATE_STYLES[t.state]}`}>{ticketStateLabel(s, t.state)}</span>
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-text-muted">
                    <span className="min-w-0 truncate">{whoOf(t)}</span>
                    <span>
                      {s.colAge}: {ageOf(t.created_at, s)}
                    </span>
                    {t.priority === 1 && <span className="font-bold text-gold">{s.proBadge}</span>}
                    <span className="flex items-center gap-1">
                      <MessageSquare className="h-3 w-3" aria-hidden /> {t.message_count ?? 0}
                    </span>
                    <bdi className="break-all font-mono">{t.id}</bdi>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  return (
    <DeskSplit
      wide={wide}
      openId={openId}
      order={order}
      onOpen={setOpenId}
      onBack={back}
      list={list}
      thread={openId ? <TicketThread key={openId} id={openId} wide={wide} onBack={back} onChanged={onChanged} /> : null}
      empty={cs.pickTicket}
    />
  );
}
