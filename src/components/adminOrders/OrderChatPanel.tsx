import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../../AuthContext';
import { useLanguage } from '../../LanguageContext';
import { chatApi } from '../../lib/chatAccount';
import { readDraft } from '../../lib/chatCache';
import { newClientId } from '../../lib/chatCards';
import { useLiveEvents, useLiveSync, type LiveChannel } from '../../lib/chatLive';
import { localPreview, outbox, threadOf } from '../../lib/chatRuntime';
import { quoteNow, quoteOf, type ChatLine, type ReplyPreview } from '../../lib/chatThread';
import { toast } from '../../lib/toastStore';
import { useChatPresence } from '../../lib/useChatPresence';
import { useQuickReplies } from '../adminSupport/useQuickReplies';
import { attachmentKindOfFile, CHAT_FILE_ACCEPT } from '../chat/ChatAttachment';
import { CloseIcon } from '../chat/thread/icons';
import { copyable } from '../chat/thread/MessageMenu';
import { quoteText } from '../chat/thread/MessageRow';
import { CHAT_CSS } from '../chat/thread/styles';
import ThreadList from '../chat/thread/ThreadList';
import { useChatWords } from '../chat/thread/words';
import ThreadComposer, { type ComposerHandle, type UseExtras } from '../support/ThreadComposer';
import { THEIRS_ON_SURFACE } from '../support/threadLook';
import { ErrorState } from '../ui/AsyncStates';
import { useConfirm } from '../ui/ConfirmDialog';
import Spinner from '../ui/Spinner';
import { teamLines } from './orderChatLines';

const PhotoViewer = lazy(() => import('../chat/thread/PhotoViewer'));

/**
 * The conversation about ONE order, inside the order modal and in the support
 * console's «الرسائل».
 *
 * WHY IT IS NOT A LINK TO /chats. Answering "which colour did you mean?" while
 * packing a box should not cost the admin the screen they are packing from. So
 * this is a tab in the same modal: the order stays loaded behind it. The
 * thread is scoped to the order (chats.order_id, migration 0026), so it is a
 * different conversation from the customer's general DM with support and stays
 * findable months later.
 *
 * THE SAME CONVERSATION AS THE CUSTOMER'S (DECISIONS row 390). The lines, the
 * outbox and the list are the chat's own (src/components/chat/thread), so a
 * reply, a reaction, an edit or a deleted line means the same on both sides,
 * and every send carries its `client_id`: a retry is never stored twice.
 * What differs is whose side a line stands on (./orderChatLines.ts), and the
 * composer, which has the staff's saved replies.
 *
 * A MERCHANT-STORE order's thread is the customer's and the seller's: staff
 * READ it (audited on the server) and never join or write (audit 04 B6).
 */
export interface OrderChatPanelProps {
  orderId: string;
  active: boolean;
  /** Whose order it is, when the caller knows: every other writer is the team. */
  customerId?: string;
  customerName?: string | null;
  /** A thread opened with a mouse or a key puts the caret in the box. */
  focusOnOpen?: boolean;
  /** The server has taken the read: the queue's badge may be asked for again. */
  onRead?: () => void;
  /** What the desk adds to the composer (the support inbox: quick replies and «مسودة Claude»). Quick replies when absent. */
  useExtras?: UseExtras;
}

/** Without a live connection; `useLiveSync` never asks from a hidden tab. */
const POLL_MS = 4_000;
/** A connection that comes back within this is nobody's business. */
const QUIET_NET_MS = 2_000;

const Centered = ({ children }: { children: React.ReactNode }) => <div className="flex flex-1 items-center justify-center py-16">{children}</div>;

export default function OrderChatPanel(p: OrderChatPanelProps) {
  const { loc } = useLanguage();
  const { user } = useAuth();
  const { orderId, active } = p;
  const [opened, setOpened] = useState<{ chatId: string | null; readOnly: boolean; channel: LiveChannel } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const openedFor = useRef<string | null>(null);

  const open = useCallback(async () => {
    setOpened(null);
    setError(null);
    try {
      // Opening is idempotent: the server returns the existing thread when
      // there is one and creates it only the first time.
      const r = await chatApi.post<{ chatId: string | null; readOnly?: boolean; desk?: boolean }>('/api/chats/open', { orderId });
      if (openedFor.current === orderId) setOpened({ chatId: r.chatId, readOnly: !!r.readOnly, channel: r.desk ? 'desk' : 'me' });
    } catch (e) {
      if (openedFor.current === orderId) setError(e);
    }
  }, [orderId]);

  // Open the thread the first time the tab is actually shown — creating a
  // chat row for every order an admin merely glances at would litter the
  // customer's chat list with empty conversations.
  useEffect(() => {
    if (!active || openedFor.current === orderId) return;
    openedFor.current = orderId;
    void open();
  }, [active, orderId, open]);

  if (error != null) {
    return (
      <div className="p-4">
        <ErrorState error={error} onRetry={() => void open()} />
      </div>
    );
  }
  if (!opened || !user) {
    return (
      <Centered>
        <Spinner size="md" />
      </Centered>
    );
  }
  if (!opened.chatId) {
    // A store order whose customer and seller have not talked yet: there is
    // nothing to read, and staff do not start their conversation.
    return (
      <div className="flex h-full min-h-0 flex-col" data-order-chat>
        <Centered>
          <p className="px-4 text-center text-sm text-text-muted">
            {loc('لم يتراسل الزبون والمتجر بخصوص هذا الطلب بعد.', 'The customer and the store have not written about this order yet.', 'کڕیار و فرۆشگا هێشتا دەربارەی ئەم داواکارییە نامەیان نەگۆڕیوەتەوە.')}
          </p>
        </Centered>
        <ReadOnlyNote />
      </div>
    );
  }
  return <Thread {...p} key={opened.chatId} uid={user.id} chatId={opened.chatId} readOnly={opened.readOnly} channel={opened.channel} />;
}

function ReadOnlyNote() {
  const { loc } = useLanguage();
  return (
    <p data-order-chat-read-only className="shrink-0 border-t border-border-subtle p-3 text-center text-xs text-text-secondary">
      {loc(
        'للقراءة فقط: محادثة بين الزبون والمتجر. لا تنضم الإدارة إليها، وكل اطلاع عليها يُسجَّل.',
        'Read-only: a conversation between the customer and the store. Staff do not join it, and every view is recorded.',
        'تەنها بۆ خوێندنەوە: گفتوگۆیەک لە نێوان کڕیار و فرۆشگادا. کارمەندان بەشداری ناکەن، و هەر بینینێکی تۆمار دەکرێت.'
      )}
    </p>
  );
}

function Thread({ uid, chatId, readOnly, channel, active, customerId, customerName, focusOnOpen, onRead, useExtras = useQuickReplies }: OrderChatPanelProps & { uid: string; chatId: string; readOnly: boolean; channel: LiveChannel }) {
  const { lang, loc } = useLanguage();
  const words = useChatWords();
  const store = threadOf(uid, chatId);
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  const out = useSyncExternalStore(outbox.subscribe, () => outbox.of(chatId), () => outbox.of(chatId));
  const presence = useChatPresence(readOnly ? null : chatId, active && !readOnly, { channel, poll: false });
  const [confirm, confirmElement] = useConfirm();
  const [sends, setSends] = useState(0);
  const [answering, setReply] = useState<ReplyPreview | null>(() => (readOnly ? null : (readDraft(uid, chatId)?.replyTo ?? null)));
  const reply = useMemo(() => answering && quoteNow(answering, state.lines), [answering, state.lines]);
  const [editing, setEditing] = useState<ChatLine | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [said, setSaid] = useState<{ id: string; text: string } | null>(null);
  const [over, setOver] = useState(false);
  const [down, setDown] = useState(false);
  const composer = useRef<ComposerHandle | null>(null);

  const customer = customerName || loc('الزبون', 'Customer', 'کڕیار');
  /** My line and a colleague's are both the team's; in a store's thread that side is the store. */
  const w = useMemo(
    () => ({ ...words, you: readOnly ? loc('المتجر', 'Store', 'فرۆشگا') : loc('الفريق', 'Team', 'تیم'), deletedMine: words.deletedTheirs }),
    [words, readOnly, loc]
  );

  // ---------------------------------------------------------------- staying true

  useEffect(() => {
    store.open().catch(() => undefined);
    store.onTyping = presence.report;
    store.onArrival = (lines) => {
      const last = lines.filter((m) => !customerId || m.sender_id === customerId).pop();
      if (last) setSaid({ id: last.id, text: `${customer}: ${quoteText(last, words)}` });
    };
    return () => {
      store.onTyping = null;
      store.onArrival = null;
    };
    // Once per opening; the names are only read when a line arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  useLiveEvents((e) => {
    // A colleague who opens the thread has not read it for the customer.
    if (e.type === 'read' && e.user_id !== uid && e.user_id !== customerId) return;
    store.onEvent(e, uid);
  }, active, channel);
  useLiveSync(
    () =>
      store.sync().then(
        () => setDown(false),
        (e: unknown) => {
          setDown(true);
          throw e;
        }
      ),
    { channel, enabled: active, pollMs: POLL_MS, heard: !readOnly }
  );

  /**
   * Reading is what clears the badge in the queue. The store sends the mark by
   * itself; this sends the same one and says when the server has taken it.
   */
  const heard = useRef(onRead);
  heard.current = onRead;
  const firstRead = useRef('');
  useEffect(() => {
    if (!state.fresh || readOnly) return;
    if (!firstRead.current) firstRead.current = state.divider?.unreadBefore ?? state.readUpTo;
    if (state.readUpTo <= firstRead.current) return;
    const t = setTimeout(() => void store.flushRead().then(() => heard.current?.()), 450);
    return () => clearTimeout(t);
  }, [store, state.fresh, state.readUpTo, state.divider, readOnly]);

  // ---------------------------------------------------------------- what is drawn

  const shown = useMemo(
    () => ({ ...state, lines: teamLines(state.lines, customerId), ...(readOnly ? { othersReadAt: null, divider: null } : {}) }),
    [state, customerId, readOnly]
  );
  const lastWords = useMemo(() => [...shown.lines].reverse().find((m) => !m.mine && !m.system && m.body?.trim())?.body ?? null, [shown.lines]);
  const photos = useMemo(
    () =>
      photo === null
        ? []
        : shown.lines.flatMap((m) => {
            const url = localPreview(m) ?? m.fileUrl;
            return m.kind === 'image' && url && (!m.deleted || readOnly)
              ? [{ key: m.client_id || m.id, url, stored: m.fileUrl, at: m.created_at, from: m.mine ? w.you : customer, caption: m.body ?? '' }]
              : [];
          }),
    [photo, shown.lines, w.you, customer]
  );

  // ---------------------------------------------------------------- what is done

  /** True when the server said the time for it has passed, so asking again is no use. */
  const refused = (e: unknown, closed: string): boolean => {
    const late = /WINDOW_CLOSED/.test(String((e as { code?: unknown } | null)?.code));
    toast.error(late ? closed : w.changeFailed);
    return late;
  };
  const actions = {
    onReact: (line: ChatLine, emoji: string | null) => void store.react(line.id, emoji).catch(() => toast.error(w.changeFailed)),
    onReply: (line: ChatLine) => {
      setEditing(null);
      setReply(quoteOf(line));
    },
    onCopy: (line: ChatLine) =>
      void Promise.resolve(navigator.clipboard?.writeText(copyable(line)) ?? Promise.reject(new Error('no clipboard'))).then(
        () => toast.success(w.copied),
        () => toast.error(w.copyFailed)
      ),
    onEdit: (line: ChatLine) => {
      setReply(null);
      setEditing(line);
    },
    onUnsend: (line: ChatLine) =>
      void (async () => {
        if (!(await confirm({ title: w.unsendTitle, consequence: w.unsendBody, confirmLabel: w.unsendYes, cancelLabel: w.unsendNo, destructive: true }))) return;
        if (editing?.id === line.id) setEditing(null);
        await store.unsend(line.id).catch((e) => refused(e, w.unsendClosed));
      })(),
    retry: (id: string) => outbox.retry(id),
    remove: (id: string) => outbox.remove(id),
    photo: setPhoto,
    orderHref: () => null,
  };

  const sendFiles = (files: Array<{ file: File; media?: { w: number; h: number } | null }>, text: string) =>
    outbox.files(chatId, files.map((f) => ({ clientId: newClientId(), file: f.file, kind: attachmentKindOfFile(f.file), media: f.media })), text, reply);
  const sent = () => {
    setReply(null);
    setSends((n) => n + 1);
  };

  const waiting = out.some((e) => e.state === 'waiting');
  const net = useLate(waiting || down, QUIET_NET_MS);

  if (state.status === 'loading') {
    return (
      <Centered>
        <Spinner size="md" />
      </Centered>
    );
  }
  if (state.status !== 'ready') {
    return (
      <div className="p-4">
        <ErrorState error={new Error(state.status === 'gone' ? w.gone : w.failedLoad)} onRetry={() => void store.open().catch(() => undefined)} />
      </div>
    );
  }

  const quoted = editing ?? reply;
  // The last thing in the conversation, and always there: «typing» never pushes a line, and no band is kept above the box.
  const typing = readOnly ? null : (
    <p role="status" className="text-xs text-text-secondary" style={{ height: 16, margin: '0 4px -6px' }} data-order-chat-typing>
      {presence.typing ? w.typing : ''}
    </p>
  );
  return (
    <div
      className="lvc flex h-full min-h-0 flex-col"
      style={THEIRS_ON_SURFACE}
      data-order-chat
      onDragOver={(e) => {
        if (readOnly || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (readOnly || !e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        composer.current?.add([...e.dataTransfer.files]);
      }}
    >
      <style>{CHAT_CSS}</style>
      <div className="lvc-stage min-h-0 flex-1">
        <ThreadList
          store={store}
          state={shown}
          out={out}
          uid={uid}
          sends={sends}
          name={customer}
          avatar={null}
          lang={lang}
          w={w}
          tail={typing}
          tailCount={0}
          empty={
            <p className="py-10 text-center text-sm text-text-muted">
              {loc('لا رسائل بعد. اكتب أول رسالة بخصوص هذا الطلب.', 'No messages yet. Write the first one about this order.', 'هێشتا هیچ نامەیەک نییە. یەکەم نامە دەربارەی ئەم داواکارییە بنووسە.')}
            </p>
          }
          actions={actions}
          onMissing={() => toast.info(w.deletedTheirs)}
          onEscape={() => undefined}
        />
        {net && (
          <p className="lvc-net" role="status" data-order-chat-net>
            {waiting ? w.waiting : w.reconnecting}
          </p>
        )}
        {over && <div className="lvc-drop">{w.drop}</div>}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {said && !state.lines.some((m) => m.id === said.id && m.deleted) && said.text}
      </p>
      {readOnly ? (
        <ReadOnlyNote />
      ) : (
        <>
          <ThreadComposer
            ref={composer}
            userId={uid}
            threadKey={chatId}
            placeholder={w.placeholder}
            accept={CHAT_FILE_ACCEPT}
            takes={anyFile}
            attachLabel={loc('إرفاق ملف', 'Attach a file', 'هاوپێچکردنی فایل')}
            focusOnOpen={focusOnOpen}
            customerText={lastWords}
            useExtras={useExtras}
            className="shrink-0 border-t border-border-subtle p-2"
            hooks={HOOKS}
            camera
            onSend={(text, files) => {
              if (files.length) sendFiles(files, text);
              else outbox.text(chatId, newClientId(), text, reply);
              sent();
            }}
            onVoice={(file) => {
              sendFiles([{ file }], '');
              sent();
            }}
            onEdit={presence.onEdit}
            onStop={presence.onStop}
            reply={reply}
            editing={editing && { id: editing.id, text: editing.body ?? '', mayBeEmpty: editing.kind !== 'text' }}
            onSaveEdit={(id, text) => {
              const was = editing;
              setEditing(null);
              // Against the stored words: after a failed save `was` already has the corrected ones.
              if (!was || text === (state.lines.find((m) => m.id === id)?.body ?? '')) return;
              // Not taken: the corrected words come back to the box, unless it is in use again.
              store.edit(id, text).catch((e) => refused(e, w.editClosed) || setEditing((now) => now ?? { ...was, body: text }));
            }}
            onCancel={() => {
              if (editing) setEditing(null);
              else setReply(null);
            }}
            onEditLast={() => {
              const last = [...state.lines].reverse().find((m) => m.mine);
              if (last?.can?.edit) setEditing(last);
            }}
            bar={
              quoted && (
                <div className="lvc-bar" style={{ padding: '0 0 8px' }} data-order-chat-bar={editing ? 'edit' : 'reply'}>
                  <div className="lvc-quote">
                    <b dir="auto">{editing ? w.editing : `${w.replyTo} ${quoted.mine ? w.you : customer}`}</b>
                    <span dir="auto">{quoteText(quoted, w)}</span>
                  </div>
                  <button
                    type="button"
                    className="lvc-x"
                    aria-label={editing ? w.cancelEdit : w.cancelReply}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => (editing ? setEditing(null) : setReply(null))}
                  >
                    <CloseIcon />
                  </button>
                </div>
              )
            }
          />
        </>
      )}
      {photo !== null && photos.length > 0 && (
        <Suspense fallback={null}>
          <PhotoViewer photos={photos} start={photo} onClose={() => setPhoto(null)} lang={lang} w={w} />
        </Suspense>
      )}
      {confirmElement}
    </div>
  );
}

const anyFile = () => true;
const HOOKS = {
  input: { 'data-order-chat-input': '' },
  send: { 'data-order-chat-send': '' },
  attach: { 'data-order-chat-attach': '' },
  file: { 'data-order-chat-file': '' },
};

/** True once `on` has lasted `ms`; false at once. */
function useLate(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) {
      setLate(false);
      return;
    }
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && late;
}
