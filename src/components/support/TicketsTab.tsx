/**
 * «تذاكري» — the customer's tickets and complaints, and the open one as a
 * conversation (DECISIONS row 390; it was part of src/pages/Support.tsx).
 *
 * A reply from the team appears while the thread is open: the `ticket` event
 * on the account's own live channel names the thread and it is read again
 * (src/lib/useSupportThread.ts). Without a live connection it is read on a
 * timer. The list follows the same news.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, MessageSquare, RefreshCw } from 'lucide-react';
import { useAuth } from '../../AuthContext';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { useLiveEvents, useLiveSync } from '../../lib/chatLive';
import { useSignInPrompt } from '../../lib/guest';
import type { Reply, SupportLine, SupportPaths } from '../../lib/supportOutbox';
import { listWhen } from '../../lib/threadWhen';
import { useSupportThread } from '../../lib/useSupportThread';
import type { SupportStrings, Ticket } from '../../pages/Support';
import { IconButton } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import type { AssistAttachment } from './AssistAttach';
import AttachmentThumb from './AttachmentThumb';
import SupportThread from './SupportThread';

/**
 * WHICH CONVERSATION TO OPEN, handed in from the page's query string — the
 * address a notification carries (worker/lib/engagementNotify.ts
 * `supportTicketLink` / `complaintThreadLink`) — or the ticket just created.
 * `nonce` changes on every navigation (the page re-reads the target on each
 * `location.key`), so the same link tapped twice opens the thread twice.
 */
export interface ThreadTarget {
  kind: 'ticket' | 'complaint';
  id: string;
  nonce: number;
}

interface Complaint {
  id: string;
  category: string;
  description: string;
  status: string;
  resolution?: string;
  created_at: string;
  updated_at: string;
  community_order_id: string | null;
  merchant_name: string | null;
  message_count?: number;
}

interface ThreadReply {
  ticket?: Ticket;
  complaint?: Complaint;
  messages: SupportLine[];
  /** What the assistant chat handed to this ticket (0209). */
  attachments?: Array<{ kind: string; file_url: string; mime?: string }>;
}

/** How often the open thread and the list are read with no live connection. */
const THREAD_POLL_MS = 12_000;
const LIST_POLL_MS = 45_000;

function threadPaths(kind: 'ticket' | 'complaint', id: string): SupportPaths {
  return kind === 'ticket'
    ? { read: `/api/support/tickets/${id}`, write: `/api/support/tickets/${id}/messages`, purpose: 'support' as const, id }
    : { read: `/api/marketplace/complaints/${id}`, write: `/api/marketplace/complaints/${id}/messages`, purpose: 'complaint' as const, id };
}

const STATE_STYLES: Record<Ticket['state'], string> = {
  open: 'lv-chip [--chip:var(--color-info)]',
  waiting_customer: 'lv-chip [--chip:var(--color-warning)]',
  waiting_staff: 'bg-white/[0.06] text-text-secondary',
  resolved: 'lv-chip [--chip:var(--color-success)]',
};

function stateLabel(s: SupportStrings, state: Ticket['state']): string {
  if (state === 'open') return s.stateOpen;
  if (state === 'waiting_customer') return s.stateWaitingCustomer;
  if (state === 'waiting_staff') return s.stateWaitingStaff;
  return s.stateResolved;
}

/** The server's answer to a send, as the open thread and its row both read it. */
const patchTicket = (t: Ticket, r: Reply): Ticket => ({
  ...t,
  state: (r.ticket_state as Ticket['state'] | undefined) ?? 'waiting_staff',
  updated_at: (r.updated_at as string | undefined) ?? t.updated_at,
});
const patchComplaint = (c: Complaint, r: Reply): Complaint => ({
  ...c,
  status: (r.status as string | undefined) ?? c.status,
  updated_at: (r.updated_at as string | undefined) ?? c.updated_at,
});

function OpenThread({
  s,
  userId,
  kind,
  id,
  onBack,
  onSent,
}: {
  s: SupportStrings;
  userId: string;
  kind: 'ticket' | 'complaint';
  id: string;
  onBack: () => void;
  onSent: (kind: 'ticket' | 'complaint', id: string, reply: Reply) => void;
}) {
  const [paths] = useState(() => threadPaths(kind, id));
  const thread = useSupportThread<ThreadReply>({
    userId,
    paths,
    staff: false,
    channel: 'me',
    pollMs: THREAD_POLL_MS,
    loadError: s.loadError,
    onStored: (reply) => {
      thread.setData((d) => d && { ...d, ...(d.ticket ? { ticket: patchTicket(d.ticket, reply) } : {}), ...(d.complaint ? { complaint: patchComplaint(d.complaint, reply) } : {}) });
      onSent(kind, id, reply);
    },
  });
  const { ticket, complaint } = thread.data ?? {};
  const attachments: AssistAttachment[] = (thread.data?.attachments ?? [])
    .filter((a) => a.kind === 'image' || a.kind === 'video' || a.kind === 'audio')
    .map((a) => ({ key: a.file_url, url: a.file_url, kind: a.kind as AssistAttachment['kind'], mime: a.mime }));

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-support-thread>
      {/* The way back and what this is about stay on screen however long the thread grows. */}
      <div className="shrink-0 border-b border-border-subtle px-4 py-2">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
          <button type="button" onClick={onBack} className="inline-flex min-h-11 items-center gap-1 text-xs font-bold text-text-secondary hover:text-text-primary">
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
            {s.back}
          </button>
          {ticket && (
            <>
              <h2 dir="auto" className="min-w-0 flex-1 truncate text-sm font-bold text-text-primary" title={ticket.subject}>
                {ticket.subject}
              </h2>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${STATE_STYLES[ticket.state]}`}>{stateLabel(s, ticket.state)}</span>
            </>
          )}
          {complaint && (
            <>
              <h2 className="min-w-0 flex-1 truncate text-sm font-bold text-text-primary">
                {s.complaintLabel}
                {complaint.merchant_name ? ` ${s.complaintOn} ${complaint.merchant_name}` : ''}
              </h2>
              <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-bold text-text-secondary">{s.complaintStatus[complaint.status] ?? complaint.status}</span>
            </>
          )}
        </div>
      </div>
      {thread.data ? (
        <SupportThread
          userId={userId}
          threadKey={`${kind}:${id}`}
          lines={thread.lines}
          staff={false}
          names={{ staff: s.staff, customer: s.you }}
          placeholder={s.replyPlaceholder}
          onText={thread.send}
          onFile={thread.sendFile}
          onRetry={thread.retry}
          onDiscard={thread.discard}
          focusOnOpen
          listClassName="px-4 pb-3"
          composerClassName="z-40 border-t border-border-subtle bg-surface-raised/98 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          header={
            <>
              {(ticket?.order_id || ticket?.priority === 1) && (
                <p className="mt-2 text-center text-xs text-text-muted">
                  {ticket.order_id && <span className="font-mono">{ticket.order_id}</span>}
                  {ticket.priority === 1 && <span className="ms-2 font-bold">{s.proPriority}</span>}
                </p>
              )}
              {complaint && <p className="lv-surface mt-2 whitespace-pre-wrap break-words p-3 text-xs text-text-secondary">{complaint.description}</p>}
              {attachments.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2" data-support-ticket-attachments>
                  {attachments.map((a) => (
                    <AttachmentThumb key={a.key} a={a} label={s.voiceNote} compact />
                  ))}
                </div>
              )}
            </>
          }
        />
      ) : thread.error ? (
        <div role="alert" className="space-y-2 py-8 text-center text-sm text-danger">
          <p>{thread.error}</p>
          <button type="button" onClick={() => void thread.reload()} className="lv-button lv-button-secondary px-4">
            {s.retry}
          </button>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-3xl flex-1 space-y-3 p-4" aria-busy="true" aria-label={s.loading}>
          <Skeleton className="ms-auto h-12 w-56 rounded-xl" />
          <Skeleton className="h-16 w-56 rounded-xl" />
          <Skeleton className="ms-auto h-12 w-40 rounded-xl" />
        </div>
      )}
    </div>
  );
}

export default function TicketsTab({
  s,
  lang,
  refreshKey,
  target,
  onTargetOpened,
}: {
  s: SupportStrings;
  lang: string;
  refreshKey: number;
  target?: ThreadTarget | null;
  /** The link has been followed; the page forgets it, so switching tabs and
   *  back does not reopen a thread the customer already closed. */
  onTargetOpened?: () => void;
}) {
  const { isAuthenticated, user } = useAuth();
  const { signIn } = useSignInPrompt();
  const { loc } = useLanguage();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ kind: 'ticket' | 'complaint'; id: string; nonce: number } | null>(null);
  const opens = useRef(0);
  const openThread = useCallback((kind: 'ticket' | 'complaint', id: string) => setOpen({ kind, id, nonce: (opens.current += 1) }), []);

  /** `silent` for news: no spinner over a list somebody is reading, no error over one that is there. */
  const load = useCallback(
    async (silent = false) => {
      if (!isAuthenticated) {
        setLoading(false);
        return;
      }
      if (!silent) {
        setLoading(true);
        setError('');
      }
      const how = silent ? ({ mascot: 'silent', headers: {} } as const) : undefined;
      try {
        const [d, cd] = await Promise.all([
          api.get<{ tickets: Ticket[] }>('/api/support/tickets', how),
          // A customer who never filed a complaint gets an empty list; one whose
          // complaints cannot be read right now still gets their tickets.
          api.get<{ complaints: Complaint[] }>('/api/marketplace/complaints', how).catch(() => null),
        ]);
        setTickets(d.tickets || []);
        if (cd) setComplaints(cd.complaints || []);
        setError('');
      } catch (e) {
        if (!silent) setError(e instanceof ApiError ? e.message : s.loadError);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isAuthenticated, s.loadError]
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  useLiveEvents((e) => void (e.type === 'ticket' && load(true)), isAuthenticated && !open, 'me');
  useLiveSync(() => load(true), { enabled: isAuthenticated && !open, pollMs: LIST_POLL_MS });

  /**
   * «افتح «تذاكري»» OPENS THE TICKET. A staff reply's notification links here
   * with the ticket (or complaint) named, and the page hands it down; it is
   * opened once per navigation, after sign-in is known.
   */
  const targetKey = target && isAuthenticated ? `${target.kind}:${target.id}:${target.nonce}` : '';
  useEffect(() => {
    if (!targetKey || !target) return;
    openThread(target.kind, target.id);
    onTargetOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, openThread]);

  const onSent = useCallback((kind: 'ticket' | 'complaint', id: string, reply: Reply) => {
    const more = (n?: number) => (typeof n === 'number' ? n + 1 : n);
    if (kind === 'ticket') setTickets((prev) => prev.map((t) => (t.id === id ? { ...patchTicket(t, reply), message_count: more(t.message_count) } : t)));
    else setComplaints((prev) => prev.map((c) => (c.id === id ? { ...patchComplaint(c, reply), message_count: more(c.message_count) } : c)));
  }, []);

  if (!isAuthenticated || !user) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="lv-surface mx-auto max-w-3xl space-y-3 py-12 text-center text-text-secondary">
          <p>{s.ticketsSignIn}</p>
          <button onClick={() => signIn()} className="lv-button lv-button-primary px-4">
            {s.signIn}
          </button>
        </div>
      </div>
    );
  }

  if (open) {
    return (
      <OpenThread
        key={`${open.kind}:${open.id}:${open.nonce}`}
        s={s}
        userId={user.id}
        kind={open.kind}
        id={open.id}
        onBack={() => {
          setOpen(null);
          void load(true);
        }}
        onSent={onSent}
      />
    );
  }

  const row = 'w-full rounded-lg bg-surface p-3 text-start transition-colors hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
  const meta = (at: string, count?: number, extra?: string) => (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-muted">
      <span>{listWhen(at, lang)}</span>
      {extra && <span className="font-bold">{extra}</span>}
      {typeof count === 'number' && (
        <span className="flex items-center gap-1">
          <MessageSquare className="h-3 w-3" aria-hidden /> {count}
          <span className="sr-only">{loc('رسالة', 'messages', 'نامە')}</span>
        </span>
      )}
    </div>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mx-auto max-w-3xl space-y-3">
        <div className="flex justify-end">
          <IconButton
            onClick={() => {
              void load();
            }}
            label={loc('تحديث', 'Refresh', 'نوێکردنەوە')}
            variant="secondary"
            icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
          />
        </div>
        {error ? (
          <div role="alert" className="space-y-2 py-8 text-center text-sm text-danger">
            <div>{error}</div>
            <button onClick={() => void load()} className="min-h-11 text-xs text-text-secondary underline">
              {s.retry}
            </button>
          </div>
        ) : loading && tickets.length === 0 && complaints.length === 0 ? (
          <div className="space-y-3" aria-busy="true" aria-label={s.loading}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : tickets.length === 0 && complaints.length === 0 ? (
          <div className="lv-surface py-12 text-center text-text-muted">{s.ticketsEmpty}</div>
        ) : (
          <>
            {tickets.map((t) => (
              <button key={t.id} onClick={() => openThread('ticket', t.id)} className={row} data-support-ticket={t.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <span dir="auto" className="min-w-0 flex-1 break-words text-sm font-bold text-text-primary">
                    {t.subject}
                  </span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${STATE_STYLES[t.state]}`}>{stateLabel(s, t.state)}</span>
                </div>
                {meta(t.updated_at || t.created_at, t.message_count, t.priority === 1 ? s.proPriority : undefined)}
              </button>
            ))}
            {/* «شكاواي» — a complaint filed from a community order, and the
                shop's answers to it. It lives beside the tickets because it is
                the same thing to the customer: a conversation with support
                about something that went wrong. */}
            {complaints.length > 0 && (
              <section className="space-y-2 pt-2" aria-label={s.complaintsTitle} data-support-complaints>
                <h2 className="px-1 text-xs font-bold text-text-muted">{s.complaintsTitle}</h2>
                {complaints.map((c) => (
                  <button key={c.id} onClick={() => openThread('complaint', c.id)} className={row}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 break-words text-sm font-bold text-text-primary">
                        {s.complaintLabel}
                        {c.merchant_name ? ` ${s.complaintOn} ${c.merchant_name}` : ''}
                      </span>
                      <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-bold text-text-secondary">{s.complaintStatus[c.status] ?? c.status}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 break-words text-xs text-text-secondary">{c.description}</p>
                    {meta(c.updated_at || c.created_at, c.message_count)}
                  </button>
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
