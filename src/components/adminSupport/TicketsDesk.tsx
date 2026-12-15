import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, MessageSquare, MoreHorizontal, RotateCcw } from 'lucide-react';
import { useAuth } from '../../AuthContext';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { chatApi } from '../../lib/chatAccount';
import { toast } from '../../lib/toastStore';
import type { Reply, SupportLine } from '../../lib/supportOutbox';
import { useSupportThread } from '../../lib/useSupportThread';
import { STRINGS, type S } from '../adminMemberships/strings';
import SupportThread from '../support/SupportThread';
import { Button, IconButton } from '../ui/Button';
import { Menu, type MenuEntry } from '../ui/Menu';
import { Skeleton } from '../ui/Skeleton';
import { Avatar, KeyValueList, SearchInput, SortSelect, StaffNotes, StatusPill, StatusTabs, type KeyValue } from '../adminKit';
import { consoleStrings } from './strings';
import { refreshSupportCounts } from './supportCounts';
import { useDeskOrder, waitingFirst } from './deskList';
import { useDeskNews } from './useDeskNews';
import DeskListHead from './DeskListHead';
import DeskSplit, { ContextPane, ContextToggle, ThreadPane, deskRowProps, tabStopId, useDeskWide, useThreadKeys } from './DeskSplit';
import { useDeskExtrasFor } from './useDeskExtras';
import CustomerContext, { dayOf, ticketStateWord, ticketTone } from './CustomerContext';
import { useSupportNav } from './supportNav';
import { waitTone, waitWords } from './waitTime';

/**
 * «التذاكر» — the ticket queue, the thread an agent answers from beside it,
 * and the customer beside that (admin redesign, 2026-12-14).
 *
 * THE QUEUE has four views: «بانتظار ردّنا» (the ball is on the desk, the
 * customer who has waited longest first — measured from their LAST line, not
 * from when the ticket was opened), «تذاكري» (the ones I hold), «كل المفتوحة»
 * and «المحلولة»; a search across names, phones, ids and every line; pages
 * instead of a cap. It is live on the `desk` channel and holds its order under
 * the pointer (./deskList.ts).
 *
 * THE THREAD is the customer's own (../support/SupportThread.tsx), read from
 * the other side: the composer pinned under a list that scrolls by itself,
 * the customer's next line arriving while it is open, a picked file on screen
 * before its first byte leaves, and a line that did not go out kept where it
 * was written with a way to try again. What only the desk has is here: ONE
 * gold «حلّ التذكرة» (with «تراجع»), who holds the ticket, what the assistant
 * handed over, the quick replies and «مسودة Claude» — which fill the box and
 * never send.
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
  last_customer_msg_at?: string | null;
  message_count?: number;
  user_id?: string;
  email?: string | null;
  username?: string | null;
  customer_name?: string | null;
  source?: string;
  assigned_staff?: string | null;
  assigned_name?: string | null;
  last_line?: { body: string; kind: string; is_staff: boolean };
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

/** How often an open thread and the queue are read again with no live connection. */
const THREAD_POLL_MS = 10_000;
const QUEUE_POLL_MS = 30_000;
const PAGE = 50;

type View = 'waiting' | 'mine' | 'open' | 'closed';

/** The summary and attachments from the assistant, folded so the thread keeps its height. Pictures whole, never cropped. */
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
  const items: KeyValue[] = [];
  if (handoff?.model) items.push({ label: cs.hfPrinter, value: handoff.model === 'other' ? cs.hfOtherPrinter : handoff.model });
  if (handoff?.symptom) items.push({ label: cs.hfProblem, value: pick(handoff.symptom.label) });
  if (handoff && !handoff.symptom && handoff.part) items.push({ label: cs.hfPart, value: pick(handoff.part.label) });
  if (handoff?.code) items.push({ label: cs.hfCode, value: handoff.code, ltr: true });
  if (handoff && handoff.tried.length > 0)
    items.push({
      label: cs.hfTried,
      value: (
        <ol className="adm-sup-ol">
          {handoff.tried.map((t) => (
            <li key={t.key}>{pick(t.text)}</li>
          ))}
        </ol>
      ),
    });
  if (handoff && handoff.products.length > 0)
    items.push({
      label: cs.hfProducts,
      value: (
        <span className="adm-row" data-wrap>
          {handoff.products.map((p) => (
            <a key={p.id} href={`/product/${encodeURIComponent(p.slug || p.id)}`} target="_blank" rel="noopener noreferrer" className="adm-sup-link">
              {productName(p)}
            </a>
          ))}
        </span>
      ),
    });
  return (
    <details open={startOpen} className="adm-sup-handoff" data-ticket-handoff>
      <summary>{cs.fromAssistant}</summary>
      {items.length > 0 && <KeyValueList items={items} />}
      {attachments.length > 0 && (
        <div className="adm-sup-attach">
          <div className="adm-muted adm-small">{cs.hfAttachments}</div>
          <div className="adm-row" data-wrap>
            {attachments.map((a) =>
              a.kind === 'image' ? (
                <a key={a.file_url} href={a.file_url} target="_blank" rel="noopener noreferrer" aria-label={cs.openImage} title={cs.openImage} className="adm-sup-thumb">
                  <img src={a.file_url} alt="" referrerPolicy="no-referrer" />
                </a>
              ) : a.kind === 'video' ? (
                <video key={a.file_url} src={a.file_url} controls playsInline preload="metadata" className="adm-sup-clip" />
              ) : (
                <audio key={a.file_url} src={a.file_url} controls preload="metadata" className="adm-sup-audio" />
              )
            )}
          </div>
        </div>
      )}
    </details>
  );
}

const waits = (t: AdminTicket) => t.state === 'open' || t.state === 'waiting_staff';
const whoOf = (t: AdminTicket) => t.customer_name || t.username || t.email || t.user_id || '—';
const STATES = ['open', 'waiting_customer', 'waiting_staff', 'resolved'] as const;
const NONE: AdminTicket[] = [];

/** The team, for «أسند إلى»: asked once per page load. */
type Staff = { id: string; name: string; me: boolean };
let staffList: Promise<Staff[]> | null = null;
function useStaff(): Staff[] {
  const [list, setList] = useState<Staff[]>([]);
  useEffect(() => {
    let live = true;
    staffList ??= api
      .get<{ staff: Staff[] }>('/api/support/admin/staff', { mascot: 'silent' })
      .then((d) => d.staff ?? [])
      .catch(() => {
        staffList = null;
        return [];
      });
    void staffList.then((s) => live && setList(s));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

/** A refused change, in the desk's words — never the server's raw text. */
const refusal = (e: unknown, cs: ReturnType<typeof consoleStrings>) => (e instanceof ApiError && e.code === 'ASSIGNEE_NOT_STAFF' ? cs.notStaff : cs.actionFailed);

function TicketThread({
  id,
  row,
  wide,
  onChanged,
  onResolved,
}: {
  id: string;
  /** The row as the queue drew it: the header has a name before the thread arrives. */
  row: AdminTicket | null;
  wide: boolean;
  /** The ticket moved: its row is patched, and the queue re-read when `reread`. */
  onChanged: (id: string, patch: Partial<AdminTicket>, reread: boolean) => void;
  onResolved: (id: string) => void;
}) {
  const { lang } = useLanguage();
  const { user } = useAuth();
  const s: S = STRINGS[lang as keyof typeof STRINGS] ?? STRINGS.ar;
  const cs = consoleStrings(lang);
  const nav = useSupportNav();
  const staff = useStaff();
  const busy = useRef(false);
  const userId = user?.id ?? '';
  const useExtras = useDeskExtrasFor('ticket', id);
  const thread = useSupportThread<ThreadReply>({
    userId,
    kind: 'ticket',
    id,
    side: 'staff',
    pollMs: THREAD_POLL_MS,
    loadError: s.loadError,
    onStored: (r: Reply) => {
      // The first staff reply on a free ticket makes the sender its holder
      // (server, 2026-12-15): the row and «تذاكري» follow without a reload.
      const before = holderRef.current;
      const took = !before && typeof r.assigned_staff === 'string' && r.assigned_staff === userId;
      const patch: Partial<AdminTicket> = {
        state: (r.ticket_state as AdminTicket['state'] | undefined) ?? ('waiting_customer' as const),
        ...(typeof r.updated_at === 'string' ? { updated_at: r.updated_at } : {}),
        ...(typeof r.assigned_staff === 'string' ? { assigned_staff: r.assigned_staff, assigned_name: typeof r.assigned_name === 'string' ? r.assigned_name : null } : {}),
      };
      thread.setData((d) => d && { ...d, ticket: { ...d.ticket, ...patch } });
      onChanged(id, patch, took);
      void refreshSupportCounts();
      if (took) toast.success(cs.tookOnReply);
    },
  });
  const ticket = thread.data?.ticket ?? null;
  const shown = ticket ?? row;
  // The holder as this screen last knew it, for the send's answer (which arrives later).
  const holderRef = useRef<string | null>(null);
  holderRef.current = shown?.assigned_staff ?? null;
  const handoff = thread.data?.handoff ?? null;
  const attachments = thread.data?.attachments ?? [];

  /**
   * ONE CHANGE, ONE PRESS: the state or the holder. The thread is patched in
   * place, the queue re-read (a resolved ticket leaves «بانتظار ردّنا»), the
   * counts asked again, and the toast offers «تراجع» back to what it was.
   */
  const change = async (body: { state?: AdminTicket['state']; assigned_staff?: string | null }, done: string, undo?: typeof body): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    try {
      const r = await chatApi.patch<{ ticket?: Partial<AdminTicket> }>(`/api/support/admin/tickets/${encodeURIComponent(id)}`, body);
      const patch: Partial<AdminTicket> = { ...(body.state ? { state: body.state } : {}), ...(r.ticket ?? {}) };
      thread.setData((d) => d && { ...d, ticket: { ...d.ticket, ...patch } });
      onChanged(id, patch, true);
      void refreshSupportCounts();
      toast.success(done, undo ? { action: { label: cs.undo, onClick: () => void change(undo, cs.undo) } } : undefined);
      return true;
    } catch (e) {
      toast.error(refusal(e, cs));
      return false;
    } finally {
      busy.current = false;
    }
  };

  const resolved = shown?.state === 'resolved';
  const resolve = async () => {
    if (!shown) return;
    if (resolved) {
      await change({ state: 'open' }, cs.reopenedToast, { state: 'resolved' });
      return;
    }
    const before = shown.state;
    if (await change({ state: 'resolved' }, cs.resolvedToast, { state: before })) onResolved(id);
  };
  const mine = !!shown?.assigned_staff && shown.assigned_staff === userId;
  const assign = (to: string | null, name: string) =>
    change({ assigned_staff: to }, to ? cs.assignedToast(name) : cs.unassignedToast, { assigned_staff: shown?.assigned_staff ?? null });
  useThreadKeys({ resolve: shown ? () => void resolve() : undefined, assign: shown && !mine ? () => void assign('me', cs.assignedMe) : undefined });

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => toast.success(cs.copied),
      () => undefined
    );
  };

  const menu: MenuEntry[] = shown
    ? [
        ...STATES.filter((st) => st !== shown.state).map((st) => ({
          id: `state-${st}`,
          label: `${cs.setState}: ${ticketStateWord(s, st)}`,
          onSelect: () => void change({ state: st }, `${cs.setState}: ${ticketStateWord(s, st)}`, { state: shown.state }),
        })),
        { id: 'sep-1', separator: true as const },
        ...(!mine ? [{ id: 'assign-me', label: cs.assignToMe, onSelect: () => void assign('me', cs.assignedMe) }] : []),
        ...staff
          .filter((p) => !p.me && p.id !== shown.assigned_staff)
          .map((p) => ({ id: `assign-${p.id}`, label: cs.assignTo(p.name), onSelect: () => void assign(p.id, p.name) })),
        ...(shown.assigned_staff ? [{ id: 'unassign', label: cs.unassign, onSelect: () => void assign(null, '') }] : []),
        { id: 'sep-2', separator: true as const },
        { id: 'copy-ticket', label: cs.copyTicketId, onSelect: () => copy(shown.id) },
        ...(shown.order_id
          ? [
              { id: 'copy-order', label: cs.copyOrderId, onSelect: () => copy(shown.order_id!) },
              { id: 'open-order', label: cs.openOrder, href: nav.orderHref(shown.order_id) },
            ]
          : []),
      ]
    : [];

  const holder = shown?.assigned_staff ? (mine ? cs.assignedMe : cs.assignedTo(shown.assigned_name || '—')) : cs.unassigned;

  const actions = shown ? (
    <div className="adm-row adm-sup-actions">
      <ContextToggle />
      <Menu
        label={cs.moreActions}
        items={menu}
        align="end"
        trigger={(props) => (
          <IconButton {...props} variant="ghost" label={cs.moreActions} title={cs.moreActions} data-ticket-menu icon={<MoreHorizontal className="h-4 w-4" aria-hidden />} />
        )}
      />
      <Button
        variant={resolved ? 'secondary' : 'primary'}
        size="sm"
        className={resolved ? '' : 'adm-primary'}
        onClick={() => void resolve()}
        title={`${resolved ? cs.reopen : cs.resolve} ( E )`}
        icon={resolved ? <RotateCcw className="h-4 w-4" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
        data-ticket-resolve
      >
        <span className="adm-sup-act-label">{resolved ? cs.reopen : cs.resolve}</span>
      </Button>
    </div>
  ) : undefined;

  const subtitle = shown ? (
    <span className="adm-row adm-sup-subrow">
      <span className="adm-trunc" dir="auto">
        {shown.subject}
      </span>
      {shown.priority === 1 && <span className="adm-sup-pro">{s.proBadge}</span>}
      <StatusPill tone={ticketTone(shown.state)}>{ticketStateWord(s, shown.state)}</StatusPill>
    </span>
  ) : undefined;

  const ticketFacts: KeyValue[] = shown
    ? [
        { label: cs.ctxTicket, value: <button type="button" className="adm-sup-link adm-num" dir="ltr" onClick={() => copy(shown.id)} title={cs.copyTicketId}>{shown.id}</button> },
        { label: cs.ctxOpened, value: dayOf(shown.created_at, lang) },
        { label: cs.ctxSource, value: shown.source === 'manual' ? cs.sourceManual : cs.sourceAssistant },
        { label: cs.ctxAssignee, value: holder },
        ...(shown.order_id
          ? [{ label: cs.order, value: <a href={nav.orderHref(shown.order_id)} onClick={(e: React.MouseEvent) => nav.openOrder(e, shown.order_id!)} className="adm-sup-link adm-num" dir="ltr">{shown.order_id}</a> }]
          : []),
        ...(shown.unit_id ? [{ label: cs.ctxUnit, value: shown.unit_id, ltr: true }] : []),
      ]
    : [];

  return (
    <>
      <ThreadPane title={shown ? <span dir="auto">{whoOf(shown)}</span> : s.loading} label={shown ? whoOf(shown) : s.loading} subtitle={subtitle} actions={actions}>
        <div className="adm-sup-thread" data-support-thread>
          {thread.data && ticket ? (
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
              useExtras={useExtras}
              header={
                handoff || attachments.length > 0 ? <AssistantPanel handoff={handoff} attachments={attachments} startOpen={wide} lang={lang} cs={cs} /> : undefined
              }
            />
          ) : thread.error ? (
            <div role="alert" className="adm-sup-error">
              <p>{thread.error}</p>
              <Button variant="secondary" size="sm" onClick={() => void thread.reload()}>
                {s.retry}
              </Button>
            </div>
          ) : (
            <div className="adm-sup-loading" aria-busy="true" aria-label={s.loading}>
              <Skeleton className="h-12 w-56 rounded-xl" />
              <Skeleton className="ms-auto h-16 w-56 rounded-xl" />
            </div>
          )}
        </div>
      </ThreadPane>
      {shown?.user_id && (
        <ContextPane title={cs.customer}>
          <CustomerContext
            userId={shown.user_id}
            name={whoOf(shown)}
            currentTicketId={shown.id}
            after={<StaffNotes subjectType="ticket" subjectId={shown.id} compact />}
          >
            <KeyValueList items={ticketFacts} />
          </CustomerContext>
        </ContextPane>
      )}
    </>
  );
}

function TicketRow({ t, current, stop, onOpen }: { t: AdminTicket; current: boolean; stop: boolean; onOpen: (id: string) => void }) {
  const { lang } = useLanguage();
  const s: S = STRINGS[lang as keyof typeof STRINGS] ?? STRINGS.ar;
  const cs = consoleStrings(lang);
  const { user } = useAuth();
  const waiting = waits(t);
  const since = waiting ? (t.last_customer_msg_at ?? t.created_at) : t.updated_at;
  const last = t.last_line;
  const preview = last ? (last.body || (last.kind !== 'text' ? cs.file : '')) : '';
  const holder = t.assigned_staff ? (t.assigned_staff === user?.id ? cs.assignedMe : t.assigned_name || '—') : null;
  return (
    <li>
      <button type="button" onClick={() => onOpen(t.id)} data-ticket-id={t.id} {...deskRowProps(t.id, current, stop)} className="adm-sup-row" data-waiting={waiting || undefined}>
        <Avatar name={whoOf(t)} size={36} />
        <span className="adm-sup-row-main">
          <span className="adm-sup-row-top">
            <span className="adm-sup-name adm-trunc" dir="auto">
              {whoOf(t)}
            </span>
            {t.priority === 1 && <span className="adm-sup-pro">{s.proBadge}</span>}
            <span className="adm-sup-wait" data-tone={waiting ? waitTone(since) : 'quiet'} title={waiting ? cs.waitingFor : cs.lastLine}>
              {waitWords(since, lang)}
            </span>
          </span>
          <span className="adm-sup-row-sub adm-trunc" dir="auto">
            {t.subject}
          </span>
          <span className="adm-sup-row-meta">
            <StatusPill tone={ticketTone(t.state)}>{ticketStateWord(s, t.state)}</StatusPill>
            {preview && (
              <span className="adm-trunc adm-grow" dir="auto">
                {last?.is_staff && <span className="adm-muted">{cs.fromTeam}: </span>}
                {preview}
              </span>
            )}
            {!preview && <span className="adm-grow" />}
            {holder && (
              <span className="adm-sup-holder" title={cs.assignedTo(holder)}>
                {holder}
              </span>
            )}
            <span className="adm-sup-count" aria-hidden>
              <MessageSquare aria-hidden /> {t.message_count ?? 0}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

export default function TicketsDesk() {
  const { lang } = useLanguage();
  const s: S = STRINGS[lang as keyof typeof STRINGS] ?? STRINGS.ar;
  const cs = consoleStrings(lang);
  const wide = useDeskWide();
  const nav = useSupportNav();
  const [view, setView] = useState<View>('waiting');
  const [q, setQ] = useState('');
  const [source, setSource] = useState('');
  const [tickets, setTickets] = useState<AdminTicket[] | null>(null);
  const [counts, setCounts] = useState<{ waiting: number; mine: number; open: number } | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(() => (nav.target?.desk === 'tickets' ? nav.target.id : null));
  const asked = useRef(0);
  const listRef = useRef<HTMLUListElement | null>(null);
  const shownCount = useRef(0);
  shownCount.current = tickets?.length ?? 0;

  // A ticket named elsewhere (the customer panel, the address) opens here.
  useEffect(() => {
    if (nav.target?.desk === 'tickets') setOpenId(nav.target.id);
  }, [nav.target]);
  useEffect(() => nav.setOpen('tickets', openId), [nav, openId]);

  const path = useCallback(
    (limit: number, offset: number) => {
      const p = new URLSearchParams();
      if (view === 'waiting') p.set('state', 'waiting');
      if (view === 'mine') p.set('assigned', 'me');
      if (view === 'closed') p.set('state', 'resolved');
      p.set('sort', view === 'closed' ? 'recent' : 'waiting');
      if (q) p.set('q', q);
      if (source) p.set('source', source);
      p.set('limit', String(limit));
      if (offset) p.set('offset', String(offset));
      return `/api/support/admin/tickets?${p.toString()}`;
    },
    [view, q, source]
  );

  /** `silent` for news: no spinner, no error banner, and the rows already loaded are read again. */
  const load = useCallback(
    async (silent = false) => {
      const turn = ++asked.current;
      if (!silent) {
        setLoading(true);
        setError('');
      }
      try {
        const limit = silent ? Math.min(200, Math.max(PAGE, shownCount.current)) : PAGE;
        const d = await api.get<{ tickets: AdminTicket[]; has_more?: boolean; counts?: { waiting: number; mine: number; open: number } }>(
          path(limit, 0),
          silent ? { mascot: 'silent', headers: {} } : undefined
        );
        if (turn !== asked.current) return;
        setTickets(waitingFirst(d.tickets || [], waits));
        setHasMore(d.has_more === true);
        if (d.counts) setCounts(d.counts);
        setError('');
      } catch {
        if (!silent) setError(s.loadError);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [path, s.loadError]
  );

  const loadMore = async () => {
    if (more || !tickets) return;
    setMore(true);
    const turn = asked.current;
    try {
      const d = await api.get<{ tickets: AdminTicket[]; has_more?: boolean }>(path(PAGE, tickets.length), { mascot: 'silent' });
      if (turn !== asked.current) return;
      setTickets((prev) => {
        const seen = new Set((prev ?? []).map((t) => t.id));
        return [...(prev ?? []), ...(d.tickets || []).filter((t) => !seen.has(t.id))];
      });
      setHasMore(d.has_more === true);
    } catch {
      toast.error(s.loadError);
    } finally {
      setMore(false);
    }
  };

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
  const order = useMemo(() => shown.map((t) => t.id), [shown]);
  const stop = tabStopId(order, openId);
  const openRow = shown.find((t) => t.id === openId) ?? null;

  const onChanged = useCallback(
    (id: string, patch: Partial<AdminTicket>, reread: boolean) => {
      setTickets((prev) => prev && prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
      if (reread) void load(true);
    },
    [load]
  );
  const back = useCallback(() => {
    setOpenId(null);
    void load(true);
  }, [load]);
  /** Resolved: on a wide desk the next one waiting opens; on a phone, back to the list. */
  const onResolved = useCallback(
    (id: string) => {
      if (!wide) {
        back();
        return;
      }
      const at = order.indexOf(id);
      const next = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at))].find((x) => {
        const t = shown.find((r) => r.id === x);
        return t && waits(t) && x !== id;
      });
      setOpenId(next ?? null);
    },
    [wide, order, shown, back]
  );

  const pick = (v: View) => {
    release();
    setView(v);
  };
  const emptyText = q ? cs.emptySearch : view === 'waiting' ? cs.emptyWaiting : view === 'mine' ? cs.emptyMine : s.ticketsEmpty;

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
            label={cs.viewsLabel}
            value={view}
            onChange={(v) => pick(v as View)}
            options={[
              { id: 'waiting', label: cs.viewWaiting, count: counts?.waiting },
              { id: 'mine', label: cs.viewMine, count: counts?.mine },
              { id: 'open', label: cs.viewOpen, count: counts?.open },
              { id: 'closed', label: cs.viewClosed },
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
            placeholder={cs.searchTickets}
          />
        }
        filter={
          <SortSelect
            label={cs.sourceLabel}
            value={source}
            onChange={(v) => {
              release();
              setSource(v);
            }}
            options={[
              { id: '', label: cs.sourceAll },
              { id: 'assistant', label: cs.sourceAssistant },
              { id: 'manual', label: cs.sourceManual },
            ]}
          />
        }
      />
      {error && (
        <div role="alert" className="adm-sup-error">
          <p>{error}</p>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            {s.retry}
          </Button>
        </div>
      )}
      {tickets === null ? (
        error ? null : (
          <div className="adm-sup-rows" aria-busy="true" aria-label={s.loading}>
            {[0, 1, 2, 3].map((i) => (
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
        <p className="adm-sup-empty">{emptyText}</p>
      ) : (
        <div className="adm-sup-rows">
          <ul ref={listRef} {...handlers} aria-label={s.queueTitle} className="adm-sup-ul" data-support-ticket-list>
            {shown.map((t) => (
              <TicketRow key={t.id} t={t} current={openId === t.id} stop={t.id === stop} onOpen={setOpenId} />
            ))}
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

  return (
    <DeskSplit
      wide={wide}
      openId={openId}
      order={order}
      onOpen={setOpenId}
      onBack={back}
      onHelp={nav.help}
      list={list}
      thread={openId ? <TicketThread key={openId} id={openId} row={openRow} wide={wide} onChanged={onChanged} onResolved={onResolved} /> : null}
      empty={cs.pickTicket}
    />
  );
}
