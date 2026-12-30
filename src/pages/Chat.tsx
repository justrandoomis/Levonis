/**
 * ONE CONVERSATION (DECISIONS row 390). This page puts the parts together and
 * owns what belongs to none of them: the header, the sheets, and what a send,
 * an edit or a card does.
 *
 *   src/lib/chatThreadStore.ts   what the server has said about the thread
 *   src/lib/chatOutbox.ts        what I wrote and it has not confirmed
 *   components/chat/thread/*     the lines, the composer, the picture viewer
 *
 * News comes over the live socket (src/lib/chatLive.ts). Without one the same
 * `/sync` is asked every 2.5 s, so the page works either way.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, Calculator, Camera, FileText, Image as ImageIcon, Link2, MapPin, MessageSquare, Printer, Receipt,
  ShoppingBag, Sparkles, Store as StoreIcon, UserCircle,
} from 'lucide-react';
import { useAuth } from '../AuthContext';
import { useMoney } from '../CurrencyContext';
import { useLanguage } from '../LanguageContext';
import { MotionCharacterHome, useCharacterBusy } from '../components/bloub/MotionCharacterAnchor';
import { attachmentKindOfFile } from '../components/chat/ChatAttachment';
import { QuoteCardView } from '../components/chat/cards/DealCards';
import { ChatCardActionsContext, type ChatCardActions, type CustomProductPrefill, type QuotePrefill } from '../components/chat/cards/cardContext';
import Composer, { type ComposerHandle, type Picked, type PlusOption } from '../components/chat/thread/Composer';
import { copyable } from '../components/chat/thread/MessageMenu';
import type { ViewerPhoto } from '../components/chat/thread/PhotoViewer';
import ProductStrip from '../components/chat/thread/ProductStrip';
import { CHAT_CSS } from '../components/chat/thread/styles';
import ThreadList from '../components/chat/thread/ThreadList';
import { useKeyboardFit } from '../components/chat/thread/useKeyboardFit';
import { kindWord, useChatWords } from '../components/chat/thread/words';
import { postChatLink } from '../components/community/links/api';
import { useLinkStrings } from '../components/community/links/strings';
import { IconButton } from '../components/ui/Button';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { SkeletonGroup } from '../components/ui/Skeleton';
import VariantImg from '../components/ui/VariantImg';
import { UploadTile } from '../components/upload/UploadTile';
import { api, ApiError } from '../lib/api';
import { chatApi, chatFetch } from '../lib/chatAccount';
import { readDraft, readList, writeList, writeThread } from '../lib/chatCache';
import { newClientId } from '../lib/chatCards';
import { useLiveEvents, useLiveSync } from '../lib/chatLive';
import { retryPolicy } from '../lib/chatOutbox';
import { cardNames, localPreview, outbox, refreshChatCopies, threadOf } from '../lib/chatRuntime';
import { CHAT_EDIT_WINDOW_MS } from '../../packages/contracts/src/chatLive';
import { lineKey, quoteNow, quoteOf, unseenCount, type ChatLine, type ReplyPreview } from '../lib/chatThread';
import { copyText } from '../lib/copyText';
import { mascot } from '../lib/mascot';
import { merchantHref } from '../lib/merchantRoutes';
import { toast } from '../lib/toastStore';
import { pickUpload, type UploadLargeResult } from '../lib/uploadSession';
import { useChatPresence } from '../lib/useChatPresence';

// The sheets and the viewer load when first opened: a plain conversation never pays for them.
const ProductPickerSheet = React.lazy(() => import('../components/chat/ProductPickerSheet'));
const QuoteSheet = React.lazy(() => import('../components/chat/commerce/QuoteSheet'));
const PrintRequestSheet = React.lazy(() => import('../components/chat/commerce/PrintRequestSheet'));
const CustomProductSheet = React.lazy(() => import('../components/chat/commerce/CustomProductSheet'));
const OrdersSheet = React.lazy(() => import('../components/chat/commerce/OrdersSheet'));
const LinkSheet = React.lazy(() => import('../components/community/links/LinkSheet'));
const PhotoViewer = React.lazy(() => import('../components/chat/thread/PhotoViewer'));

type SheetName = 'product' | 'print' | 'orders' | 'link';
/** A file above 8 MiB takes the resumable session (§9.4): a tile in the thread until the server has the whole of it. */
interface LargeUpload { id: string; file: File; body: string; reply: ReplyPreview | null }

/** The shape of a conversation, before the first one this browser has ever seen of it. */
const BONES = [[58, 0], [42, 0], [64, 1], [36, 1], [70, 0], [48, 1], [54, 0]] as const;

export default function Chat() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  // Another thread or another account is another page: nothing of the one before is left in it.
  return user && id ? <Conversation key={`${user.id}:${id}`} id={id} uid={user.id} /> : null;
}

function Conversation({ id, uid }: { id: string; uid: string }) {
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const { dir, lang, loc } = useLanguage();
  const { user } = useAuth();
  const w = useChatWords();
  const { money } = useMoney();
  const [showOffer, setShowOffer] = useState(false);
  const linkStrings = useLinkStrings();

  const [store] = useState(() => threadOf(uid, id));
  const state = useSyncExternalStore(store.subscribe, store.get);
  const out = useSyncExternalStore(outbox.subscribe, useCallback(() => outbox.of(id), [id]));
  const thread = state.info;
  const gone = state.status === 'gone';
  // A refused session listens to nothing: the connection starts again only once its last listener has left.
  const listening = !gone && state.status !== 'signedOut';

  const layout = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const [jumpSlot, setJumpSlot] = useState<HTMLDivElement | null>(null);
  const [answering, setReply] = useState<ReplyPreview | null>(() => readDraft(uid, id)?.replyTo ?? null);
  const reply = useMemo(() => answering && quoteNow(answering, state.lines), [answering, state.lines]);
  const [editing, setEditing] = useState<ChatLine | null>(null);
  const [sends, setSends] = useState(0);
  const [large, setLarge] = useState<LargeUpload[]>([]);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [quoteFor, setQuoteFor] = useState<QuotePrefill | null>(null);
  const [customFor, setCustomFor] = useState<CustomProductPrefill | null>(() => search.get('privateProduct') === '1' ? {} : null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [heard, setHeard] = useState<{ id: string; text: string } | null>(null);
  const [dropping, setDropping] = useState(false);
  const [confirm, dialog] = useConfirm();
  useKeyboardFit(layout);
  useCharacterBusy(state.status === 'loading' || out.some((e) => e.state === 'uploading'));

  const otherName = (thread?.store && thread.role !== 'merchant' ? thread.store.name : thread?.other?.name || thread?.other?.username) || '';
  // Staff read the store and the customer: each line is drawn as the one who wrote it, never all as the store.
  const sides = thread?.role === 'staff' && thread.store ? thread.sides ?? null : null;
  const whoOf = useMemo(() => {
    if (!sides || !thread?.store) return undefined;
    const shop = { name: thread.store.name, avatar: thread.store.logoUrl };
    const buyer = { name: sides.customer.name || sides.customer.username || w.customer, avatar: null };
    return (senderId: string) => (senderId === sides.store_user_id ? shop : senderId === sides.customer_id ? buyer : null);
  }, [sides, thread?.store, w.customer]);
  const nameFor = (senderId: string) => whoOf?.(senderId)?.name ?? otherName;

  // ---------------------------------------------------------------- staying true

  const presence = useChatPresence(id, listening && !state.readOnly, { poll: false });
  const now = useRef({ w, nameFor });
  now.current = { w, nameFor };
  useEffect(() => {
    store.onTyping = presence.report;
    store.onArrival = (lines) => {
      mascot.trigger('notify');
      const m = lines[lines.length - 1];
      setHeard({ id: m.id, text: `${now.current.nameFor(m.sender_id)}: ${m.body || kindWord(m.kind, now.current.w)}` });
    };
    return () => {
      store.onTyping = null;
      store.onArrival = null;
    };
  }, [store, presence.report]);

  const [trouble, setTrouble] = useState(false);
  const track = useCallback((job: Promise<void>) => job.then(
    () => setTrouble(false),
    (e: unknown) => setTrouble(e instanceof ApiError && (e.status === 0 || e.status >= 500))
  ), []);
  useEffect(() => { void track(store.open()); }, [store, track]);
  useLiveEvents((e) => {
    refreshChatCopies(uid, e);
    store.onEvent(e, uid);
  }, listening);
  useLiveSync(() => track(store.sync()), { enabled: listening, ...(state.readOnly ? { heard: false, pollMs: 5_000 } : {}) });
  useEffect(() => {
    const off = () => setTrouble(true);
    const on = () => void track(store.sync());
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    if (navigator.onLine === false) off();
    return () => {
      window.removeEventListener('offline', off);
      window.removeEventListener('online', on);
    };
  }, [store, track]);
  // A connection that comes back within two seconds was never worth a word.
  const [cut, setCut] = useState(false);
  useEffect(() => {
    if (!trouble) {
      setCut(false);
      return;
    }
    const t = setTimeout(() => setCut(true), 2000);
    return () => clearTimeout(t);
  }, [trouble]);

  useEffect(() => {
    if (state.status === 'signedOut') navigate('/auth');
  }, [state.status, navigate]);

  // What the next opening starts from, and the list's own count for this thread.
  useEffect(() => {
    const keep = () => {
      const t = store.snapshot();
      if (t) writeThread(uid, id, t);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = store.subscribe(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        keep();
      }, 1000);
    });
    const leave = () => {
      keep();
      void store.flushRead();
      const s = store.get();
      const rows = readList<{ id: string; unread: number }>(uid);
      if (rows && s.fresh && !s.readOnly) writeList(uid, rows.map((r) => (r.id === id ? { ...r, unread: unseenCount(s.lines, s.readUpTo) } : r)));
    };
    window.addEventListener('pagehide', leave);
    return () => {
      stop();
      clearTimeout(timer);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [store, uid, id]);

  useEffect(() => {
    if (!notice || notice.bad) return;
    const t = setTimeout(() => setNotice(null), 16_000);
    return () => clearTimeout(t);
  }, [notice]);

  // ---------------------------------------------------------------- sending

  const sent = () => {
    setSends((n) => n + 1);
    setNotice(null);
  };
  const sendText = (text: string) => {
    const body = text.trim();
    if (!body) return;
    outbox.text(id, newClientId(), body, reply);
    setReply(null);
    sent();
  };
  const send = (text: string, files: Picked[]) => {
    if (!files.length) {
      sendText(text);
      return;
    }
    // One caption and one quote for what leaves together: the small files go first, and carry them.
    const small = files.filter((f) => pickUpload(f.file) !== 'session');
    const big = files.filter((f) => pickUpload(f.file) === 'session');
    if (small.length) outbox.files(id, small.map((f) => ({ clientId: f.id, file: f.file, kind: f.kind, media: f.media })), text, reply);
    if (big.length) setLarge((list) => [...list, ...big.map((f, i) => ({ id: f.id, file: f.file, body: i || small.length ? '' : text, reply: i || small.length ? null : reply }))]);
    setReply(null);
    sent();
  };
  const sendVoice = (file: File) => {
    outbox.files(id, [{ clientId: newClientId(), file, kind: 'audio' }], '', reply);
    setReply(null);
    sent();
  };
  /** The session filed the bytes under this conversation and answered their address; the outbox writes the line. */
  const finishLarge = (u: LargeUpload, result: UploadLargeResult) => {
    const key = result.key ?? result.url.replace(/^\/files\//, '');
    outbox.stored(id, u.id, attachmentKindOfFile(u.file), { key, url: result.url }, u.body, u.reply && quoteNow(u.reply, store.get().lines));
    setLarge((list) => list.filter((x) => x.id !== u.id));
  };

  /**
   * ONE TAP, ONE CARD (src/lib/sendNames.ts). When the answer is lost, the
   * thread is asked whether the line is in it before anybody is told it failed:
   * null then stands for the answer.
   */
  const once = <T,>(what: string, go: (name: string) => Promise<T>): Promise<T | null> =>
    cardNames.send(`${id}\n${what}`, (name) =>
      go(name).catch(async (err: unknown) => {
        if (retryPolicy(err) !== 'never') {
          await store.sync().catch(() => {});
          if (store.get().lines.some((m) => m.client_id === name)) return null;
        }
        throw err;
      })
    );

  /**
   * A LINK AS A CARD (§9.4): the server resolves the card and writes the line
   * in one step, once per `client_id`. A refusal (not an address, a host the
   * server will not touch) is thrown to the sheet, which says why under its field.
   */
  const sendLink = async (url: string) => {
    presence.onStop();
    const res = await once(`link\n${url}`, (name) => postChatLink(id, url, name));
    if (!res) return sent();
    if (res.message) store.apply(res.message as unknown as ChatLine);
    else void store.sync().catch(() => {});
    sent();
    if (res.card?.status === 'failed') setNotice({ text: linkStrings.fetchFailed });
  };

  /**
   * A CARD, BY ITS ID: the server builds it from the database and refuses one
   * that is not this thread's (worker/lib/chatCards.ts).
   */
  const sendCard = async (type: 'product' | 'store', ref: string) => {
    try {
      await once(`${type}\n${ref}`, (name) => chatApi.post(`/api/chats/${encodeURIComponent(id)}/messages`, { card: { type, ref }, client_id: name }, { mascot: 'silent' }));
    } catch (err) {
      await refuse(err, w.cardFailed);
      throw err;
    }
    sent();
    await store.sync().catch(() => {});
  };
  const refuse = async (err: unknown, fallback: string) => {
    const { apiRefusal } = await import('../lib/refusalStrings');
    toast.error(err instanceof ApiError ? apiRefusal(err, lang, fallback) : fallback);
  };

  /**
   * Where the sender is, as a maps link: coordinates, because a driver needs
   * the pin and a street name would be a guess. Every ordinary way this fails
   * (a refused prompt, no GPS indoors, a time out) says its own sentence.
   */
  const shareLocation = () => {
    if (!navigator.geolocation) {
      setNotice({ text: w.geoNone, bad: true });
      return;
    }
    setNotice({ text: w.geoFinding });
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => sendText(`https://maps.google.com/?q=${coords.latitude.toFixed(6)},${coords.longitude.toFixed(6)}`),
      (err) => setNotice({ text: err.code === err.PERMISSION_DENIED ? w.geoDenied : w.geoFailed, bad: true }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 }
    );
  };

  /**
   * ONLY A LINK THAT EXISTS: there is no public page of an ordinary account, so
   * a merchant's card is their store's link and everyone else's is their name.
   */
  const sendProfileCard = async () => {
    const name = (user?.name || user?.username || '').trim();
    let link = '';
    try {
      const mine = await api.get<{ merchant: { id?: string } | null }>('/api/community/my-store');
      if (mine?.merchant?.id) link = `${window.location.origin}/community/store/${mine.merchant.id}`;
    } catch {
      /* no store, or not reachable: the card is still worth sending */
    }
    const card = `${name}${user?.username ? ` (@${user.username})` : ''}`.trim() || w.myCard;
    sendText(link ? `${card}\n${link}` : card);
  };

  // ---------------------------------------------------------------- what is done with a line

  const changed = (job: Promise<void>) => job.catch((err: unknown) => {
    const code = err instanceof ApiError ? err.code : '';
    if (code === 'EDIT_WINDOW_CLOSED') toast.error(w.editClosed);
    else if (code === 'UNSEND_WINDOW_CLOSED') toast.error(w.unsendClosed);
    else if (err instanceof ApiError && err.status > 0 && err.status < 500) void refuse(err, w.changeFailed);
    else toast.error(w.changeFailed);
  });
  const startReply = (m: ChatLine) => {
    setEditing(null);
    setReply(quoteOf(m));
    composer.current?.focus();
  };
  const startEdit = (m: ChatLine) => setEditing(m);
  const unsend = async (m: ChatLine) => {
    const yes = await confirm({ title: w.unsendTitle, consequence: w.unsendBody, confirmLabel: w.unsendYes, cancelLabel: w.unsendNo, destructive: true });
    if (yes) void changed(store.unsend(m.id));
  };
  const latest = useRef({ startReply, startEdit, unsend, changed, w, role: thread?.role });
  latest.current = { startReply, startEdit, unsend, changed, w, role: thread?.role };
  // One object for the life of the page: typing or a notice never redraws the list.
  const listActions = useMemo(() => ({
    onReact: (m: ChatLine, emoji: string | null) => void latest.current.changed(store.react(m.id, emoji)),
    onReply: (m: ChatLine) => latest.current.startReply(m),
    onEdit: (m: ChatLine) => latest.current.startEdit(m),
    onUnsend: (m: ChatLine) => void latest.current.unsend(m),
    onCopy: (m: ChatLine) => void copyText(copyable(m)).then((ok) => (ok ? toast.success(latest.current.w.copied) : toast.error(latest.current.w.copyFailed))),
    retry: (clientId: string) => outbox.retry(clientId),
    remove: (clientId: string) => outbox.remove(clientId),
    photo: (key: string) => setPhoto(key),
    orderHref: (order: string) =>
      latest.current.role === 'customer' || latest.current.role === 'member' ? `/orders/${encodeURIComponent(order)}`
      : latest.current.role === 'merchant' ? merchantHref.order(order)
      : null,
  }), [store]);
  const missing = useCallback(() => toast.info(latest.current.w.quoteGone), []);
  const toComposer = useCallback(() => composer.current?.focus(), []);

  const editLast = () => {
    for (let i = state.lines.length - 1; i >= 0; i--) {
      if (!state.lines[i].mine) continue;
      if (state.lines[i].can?.edit && Date.now() - Date.parse(state.lines[i].created_at) < CHAT_EDIT_WINDOW_MS) setEditing(state.lines[i]);
      return;
    }
  };

  const photos = useMemo<ViewerPhoto[]>(() => {
    if (!photo) return [];
    const stored = state.lines.filter((m) => m.kind === 'image' && (!m.deleted || state.readOnly) && !!(localPreview(m) ?? m.fileUrl)).map((m) => ({
      key: lineKey(m), url: localPreview(m) ?? m.fileUrl!, stored: m.fileUrl, at: m.created_at, from: m.mine ? w.you : nameFor(m.sender_id), caption: m.body ?? '',
    }));
    const going = out.filter((e) => e.kind === 'image' && e.localUrl).map((e) => ({ key: e.clientId, url: e.localUrl!, stored: null, at: e.createdAt, from: w.you, caption: e.body }));
    return [...stored, ...going];
  }, [photo, state.lines, state.readOnly, out, w, otherName, whoOf]); // eslint-disable-line react-hooks/exhaustive-deps -- nameFor reads these two

  // ---------------------------------------------------------------- the menus

  /**
   * IN A STORE'S CONVERSATION, REAL CARDS FIRST (docs/COMMUNITY_COMMERCE_CHAT.md):
   * making a deal is what it is for. Each is offered only when the server said
   * this side may (GET /api/chats/:id `can`), so the menu never offers a refusal.
   * The two entries that would move money between users stay out until the
   * owner has set their rules; a button that only says «soon» helps nobody.
   */
  const inStore = !!thread?.store && (thread.role === 'customer' || thread.role === 'merchant');
  const board = thread?.request;
  const posted = board?.offer;
  const openingShop = useRef(false);
  const openSeparateOrder = async () => {
    if (!board || openingShop.current || !thread?.store?.open || state.readOnly) return;
    openingShop.current = true;
    try {
      let chatId = board.store_chat_id;
      if (!chatId && thread.role === 'customer' && board.store_merchant_id) {
        const result = await chatApi.post<{ chatId: string }>('/api/chats/open', {
          merchantId: board.store_merchant_id, fromRequest: true,
        });
        chatId = result.chatId;
      }
      if (chatId) navigate(`/chat/${encodeURIComponent(chatId)}${thread.role === 'merchant' ? '?privateProduct=1' : ''}`);
    } catch (err) {
      await refuse(err, loc('تعذّر فتح محادثة المتجر.', 'Could not open the store chat.', 'گفتوگۆی فرۆشگا نەکرایەوە.'));
    } finally {
      openingShop.current = false;
    }
  };
  const openQuote = () => setQuoteFor(board ? { requestId: board.id, board: { title: board.title, hash: board.hash } } : {});
  const commerce: PlusOption[] = [
    ...(thread?.can?.quote ? [{ icon: Calculator, label: w.quote, onClick: openQuote }] : []),
    ...(thread?.store?.open && (board?.store_chat_id || (thread.role === 'customer' && board?.store_merchant_id)) ? [{
      icon: Sparkles,
      label: thread.role === 'merchant'
        ? loc('إنشاء منتج مستقل في محادثة المتجر', 'Create a separate product in store chat', 'بەرهەمێکی جیاواز لە گفتوگۆی فرۆشگا دروست بکە')
        : loc('فتح محادثة المتجر لطلب مستقل', 'Open store chat for a separate order', 'گفتوگۆی فرۆشگا بۆ داواکارییەکی جیاواز بکەرەوە'),
      onClick: () => void openSeparateOrder(),
    }] : []),
    ...(thread?.can?.custom_product ? [{ icon: Sparkles, label: w.customProduct, onClick: () => setCustomFor({}) }] : []),
    ...(thread?.can?.print_request ? [{ icon: Printer, label: w.printRequest, onClick: () => setSheet('print') }] : []),
    ...(thread?.can?.product_card ? [{ icon: ShoppingBag, label: w.product, onClick: () => setSheet('product') }] : []),
    ...(inStore ? [{ icon: Receipt, label: w.orders, onClick: () => setSheet('orders') }] : []),
    ...(thread?.can?.store_card && thread.store ? [{ icon: StoreIcon, label: w.storeCard, onClick: () => void sendCard('store', thread.store!.id).catch(() => {}) }] : []),
  ];
  const plus: PlusOption[] = [
    ...commerce.map((option) => ({ ...option, commerce: true })),
    { icon: FileText, label: loc('ملف أو مجسم 3D', 'File or 3D model', 'فایل یان مۆدێلی 3D'), pick: 'file' },
    { icon: ImageIcon, label: w.album, pick: 'album' },
    { icon: Camera, label: w.camera, pick: 'camera' },
    // «رابط» (§9.4): an address the server turns into a card instead of a bare line of text.
    { icon: Link2, label: linkStrings.link, onClick: () => setSheet('link') },
    // Outside a store's conversation, a link to the catalogue as ordinary text; inside one the store card replaces it.
    ...(!thread?.store ? [{ icon: StoreIcon, label: w.store, onClick: () => sendText(`${window.location.origin}/products`) }] : []),
    { icon: MapPin, label: w.location, onClick: shareLocation },
    { icon: UserCircle, label: w.profileCard, onClick: () => void sendProfileCard() },
  ];

  // Offered to open a conversation, or to answer one; never over what the reader wrote last.
  const lastLine = state.lines[state.lines.length - 1];
  const quick = state.fresh && !out.length && (!lastLine || (!lastLine.mine && !lastLine.system)) ? (thread?.role === 'merchant' ? w.quickStore : w.quickCustomer) : null;

  // What a card may ask of this conversation (src/components/chat/cards/cardContext.ts).
  const role = thread?.role;
  const refresh = useCallback(async () => {
    await Promise.all([store.sync().catch(() => {}), store.get().info?.context.type === 'request' && store.loadInfo()]);
  }, [store]);
  const lastDeal = board && state.lines.filter((l) => l.card?.type === 'quote' || l.card?.type === 'custom_order').at(-1);
  const dealState = lastDeal ? `${lastDeal.id}-${lastDeal.card?.current.status}` : '';
  useEffect(() => {
    if (dealState) void store.loadInfo();
  }, [store, dealState]);
  const cardActions = useMemo<ChatCardActions | null>(
    () => (role ? { chatId: id, role, refresh, openQuote: setQuoteFor, openCustomProduct: setCustomFor } : null),
    [id, role, refresh]
  );

  const productId = search.get('product');
  const closeProduct = () => setSearch((q) => {
    q.delete('product');
    return q;
  }, { replace: true });

  const tail = useMemo(() => large.map((u) => (
    <div key={u.id} className="lvc-row" data-mine data-wide data-first data-last data-chat-large-upload>
      <div className="lvc-col">
        <UploadTile file={u.file} purpose="chat" entityId={id} fetchImpl={chatFetch} onDone={(r) => finishLarge(u, r)} onCancel={() => setLarge((list) => list.filter((x) => x.id !== u.id))} />
      </div>
    </div>
    // `finishLarge` uses the id and setters only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  )), [large, id]);
  const empty = useMemo(() => (
    <div className="flex-1 flex flex-col items-center justify-center text-text-muted gap-2 px-6 text-center">
      <MessageSquare className="w-12 h-12 opacity-40" strokeWidth={1} aria-hidden="true" />
      <p className="text-sm">{w.empty}</p>
    </div>
  ), [w]);

  if (gone) {
    return (
      <div className="h-full min-h-0 w-full flex flex-col items-center justify-center gap-4 p-8 font-sans">
        <MessageSquare className="w-14 h-14 text-text-muted opacity-60" strokeWidth={1} aria-hidden="true" />
        <p className="max-w-md text-text-secondary text-center leading-relaxed">{w.gone}</p>
        <button type="button" onClick={() => navigate('/chats')} className="lv-button lv-button-secondary">{w.backToChats}</button>
      </div>
    );
  }

  const hasFiles = (e: React.DragEvent) => !state.readOnly && Array.from(e.dataTransfer.types).includes('Files');
  return (
    <ChatCardActionsContext.Provider value={cardActions}>
    <style>{CHAT_CSS}</style>
    <div
      ref={layout}
      data-chat-layout
      className="lvc h-full min-h-0 w-full flex flex-col font-sans text-text-secondary"
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDropping(false);
        composer.current?.add(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="lv-character-header shrink-0 bg-canvas px-3 sm:px-4 py-2 items-center border-b border-border-subtle/70">
        <div className="flex items-center gap-3 min-w-0">
          <IconButton
            label={w.back}
            // Opened from a notification there is nothing behind this page but the list.
            onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/chats', { replace: true }))}
            className="-ms-2 text-text-primary"
            icon={dir === 'rtl' ? <ArrowRight className="w-5 h-5" strokeWidth={2} /> : <ArrowLeft className="w-5 h-5" strokeWidth={2} />}
          />
          {thread?.store && thread.role !== 'merchant' && (
            <button
              type="button"
              onClick={() => navigate(thread.store!.url)}
              aria-label={loc(`افتح صفحة ${thread.store.name}`, `Open ${thread.store.name}`, `پەڕەی ${thread.store.name} بکەرەوە`)}
              className="relative lv-hit w-9 h-9 rounded-full overflow-hidden bg-surface-raised flex items-center justify-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              {thread.store.logoUrl
                ? <VariantImg sizes="40px" referrerPolicy="no-referrer" src={thread.store.logoUrl} alt="" className="w-full h-full object-cover" />
                : <StoreIcon className="w-4 h-4 text-text-muted" strokeWidth={1.5} aria-hidden="true" />}
            </button>
          )}
          <div className="flex flex-col min-w-0">
            <h1 dir="auto" className="font-bold text-base sm:text-lg leading-tight text-text-primary truncate">{otherName || w.chat}</h1>
            {/* One line under the name: what the thread is, or that they are writing. */}
            <p role="status" className="text-xs text-text-secondary leading-tight truncate" data-chat-context>
              {presence.typing
                ? <span className="text-gold" data-chat-typing>{w.typing}</span>
                : thread?.store
                  ? thread.role === 'merchant'
                    ? loc(`زبون ${thread.store.name}`, `Customer of ${thread.store.name}`, `کڕیاری ${thread.store.name}`)
                    : thread.store.open ? w.communityStore : w.storeClosed
                  : null}
            </p>
          </div>
        </div>
        <MotionCharacterHome busy={state.status === 'loading'} />
        <div className="flex items-center gap-1 justify-end">
          <div ref={setJumpSlot} className="lvc-jump-slot" />
          {inStore && (
            <button type="button" onClick={() => setSheet('orders')} aria-label={w.orders} data-chat-orders
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-text-primary hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
              <Receipt className="size-5" strokeWidth={1.75} aria-hidden />
              <span className="hidden min-[380px]:inline">{w.orders}</span>
            </button>
          )}
        </div>
      </header>

      {board && (
        <aside className="border-b border-border-subtle bg-surface px-3" data-chat-request>
          <div className="mx-auto flex max-w-2xl items-center gap-2">
            <Printer className="h-4 w-4 shrink-0" aria-hidden />
            <button type="button" className="min-h-11 min-w-0 flex-1 truncate text-start text-sm font-semibold"
              onClick={() => navigate(`/requests/${encodeURIComponent(board.id)}`)}><bdi>{board.title}</bdi></button>
            {thread.can.quote && (
              <button type="button" className="lv-button lv-button-primary min-h-11 text-sm" onClick={openQuote}>{w.quote}</button>
            )}
            {posted && (
              <button type="button" className="lv-button lv-button-secondary min-h-11 text-sm" aria-expanded={showOffer}
                onClick={() => {
                  if (!showOffer) void store.loadInfo();
                  setShowOffer((shown) => !shown);
                }}>
                {w.quote} · {money(Number(posted.price_iqd) + Number(posted.delivery_fee_iqd ?? 0))}
              </button>
            )}
          </div>
          {showOffer && posted && (
            <div style={{ maxHeight: '42dvh' }} className="flex justify-center overflow-y-auto pb-3">
              <QuoteCardView key={`${posted.offer_id}/${posted.revision}`} mine={thread.role === 'merchant'} card={{
                type: 'quote', kind: 'quote_card', ref: String(posted.offer_id), original: posted,
                current: { status: 'pending', actions: board.actions },
              }} />
            </div>
          )}
        </aside>
      )}
      <div className="lvc-stage min-h-0 flex-1">
        {state.status === 'loading' ? (
          <SkeletonGroup label={w.loading} className="lvc-list min-h-0 flex-1 overflow-hidden">
            <div className="lvc-in">
              {BONES.map(([width, mine], i) => (
                <div key={i} className="lvc-row" data-mine={mine || undefined} data-first>
                  <span aria-hidden="true" className="bg-surface-selected animate-pulse motion-reduce:animate-none" style={{ width: `${width}%`, maxWidth: 380, height: 40, borderRadius: 18 }} />
                </div>
              ))}
            </div>
          </SkeletonGroup>
        ) : state.status === 'failed' ? (
          <div role="alert" className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm text-text-secondary">{w.failedLoad}</p>
            <button type="button" className="lv-button lv-button-secondary" onClick={() => void track(store.open())}>{w.retry}</button>
          </div>
        ) : (
          <ThreadList
            store={store}
            state={state}
            out={out}
            uid={uid}
            sends={sends}
            name={otherName}
            whoOf={whoOf}
            avatar={thread?.store && thread.role === 'customer' ? thread.store.logoUrl : null}
            lang={lang}
            w={w}
            tail={tail}
            tailCount={large.length}
            empty={empty}
            actions={listActions}
            onMissing={missing}
            onEscape={toComposer}
            jumpSlot={jumpSlot}
          />
        )}
        {cut && state.status !== 'failed' && <p role="status" className="lvc-net" data-chat-net>{out.some((e) => e.state !== 'failed') ? w.waiting : w.reconnecting}</p>}
        {dropping && <div className="lvc-drop">{w.drop}</div>}
      </div>
      <p className="sr-only" aria-live="polite" data-chat-heard>{heard && !state.lines.some((m) => m.id === heard.id && m.deleted) && heard.text}</p>

      {notice && (
        <p role={notice.bad ? 'alert' : 'status'} className={notice.bad ? 'lv-alert lv-alert-danger mx-3 mt-2 text-xs' : 'text-center text-xs text-text-muted font-medium'}>{notice.text}</p>
      )}

      {/* A thread this viewer may read but not write in (staff on a merchant's order thread): no composer, and it says why. */}
      {state.readOnly ? (
        <div data-chat-read-only className="shrink-0 border-t border-border-subtle/70 bg-surface px-4 py-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] text-center text-xs text-text-secondary">{w.readOnly}</div>
      ) : (
        <Composer
          ref={composer}
          chatId={id}
          uid={uid}
          name={otherName}
          lang={lang}
          w={w}
          quick={quick}
          reply={reply}
          editing={editing}
          plus={plus}
          strip={productId && thread?.can?.product_card
            ? <ProductStrip chatId={id} productId={productId} lang={lang} w={w} onSend={(ref) => sendCard('product', ref)} onClose={closeProduct} />
            : null}
          onSend={send}
          onVoice={sendVoice}
          onSaveEdit={(m, text) => {
            setEditing(null);
            // Against the stored words: after a failed save `m` already has the corrected ones.
            if (text === (state.lines.find((x) => x.id === m.id)?.body ?? '')) return;
            const job = store.edit(m.id, text);
            void changed(job);
            job.catch((err: unknown) => {
              // The words come back: to the edit, or, when the line can no longer be edited, to an empty box as a new message.
              if (err instanceof ApiError && /WINDOW_CLOSED|NOT_EDITABLE/.test(err.code ?? '')) composer.current?.fill(text);
              else setEditing((now) => now ?? { ...m, body: text });
            });
          }}
          onCancel={() => (editing ? setEditing(null) : setReply(null))}
          onEditLast={editLast}
          onEdit={presence.onEdit}
          onStop={presence.onStop}
        />
      )}

      <React.Suspense fallback={null}>
        {sheet === 'product' && <ProductPickerSheet open onClose={() => setSheet(null)} chatId={id} onPick={(ref) => sendCard('product', ref)} />}
        {quoteFor && <QuoteSheet open onClose={() => setQuoteFor(null)} chatId={id} prefill={quoteFor} onSent={refresh} />}
        {thread?.can?.custom_product && customFor && <CustomProductSheet open onClose={() => {
          setCustomFor(null);
          if (search.has('privateProduct')) setSearch((q) => { q.delete('privateProduct'); return q; }, { replace: true });
        }} chatId={id} prefill={customFor} onSent={refresh} />}
        {sheet === 'print' && <PrintRequestSheet open onClose={() => setSheet(null)} chatId={id} storeName={thread?.store?.name ?? ''} onSent={refresh} />}
        {sheet === 'orders' && <OrdersSheet open onClose={() => setSheet(null)} chatId={id} />}
        {sheet === 'link' && <LinkSheet open onClose={() => setSheet(null)} onSend={sendLink} />}
        {photo && photos.length > 0 && <PhotoViewer photos={photos} start={photo} onClose={() => setPhoto(null)} lang={lang} w={w} />}
      </React.Suspense>
      {dialog}
    </div>
    </ChatCardActionsContext.Provider>
  );
}
