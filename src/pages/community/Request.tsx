/**
 * A PRINT REQUEST — /requests/:id (docs/COMMUNITY_ECOSYSTEM.md §9.5
 * «Client», Client 5c). The request's own address: the old
 * `/requests?request=<id>` redirects here with its hash
 * (src/pages/Requests.tsx), so every notice, card and chat button that links
 * the old way lands on this page — `#discussion` and `#timeline` included.
 *
 * ONE PAGE, IN THE OWNER'S ORDER:
 *   header (title, state chip, customer / chosen merchant) → status strip →
 *   files (AttachmentList, 3D doors minted on demand) → details (the fields,
 *   the customer's notes, PrintSummary with the estimate) → DISCUSSION →
 *   OFFERS (the customer compares, the workshop composes) → comparison →
 *   chat door → accepted offer → timeline (a line and a door; the whole
 *   record is Client 5d's OrderTimeline) → the money (held / released, never
 *   a key) → delivery (the other party's contact, frozen at acceptance) →
 *   review (when the work is complete).
 *
 * WHO SEES WHAT is the server's: the request is `publicRequest()`'s
 * whitelist, a merchant reads only their own offers, a party gets the other
 * party's contact only after acceptance, and no file key reaches this page
 * for anybody but its uploader. The page draws what it is given and decides
 * nothing about money.
 *
 * `RequestDetail` is also mounted by src/pages/Requests.tsx under the
 * maintenance card (PendingOffersWhileClosed): with the community shut the
 * request's own read is refused, so the detail starts from the row it is
 * handed and keeps it when the re-read fails.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import * as Motion from 'motion/react-m';
import { Box, FilePen, MapPin, MessageCircle, MoreHorizontal, Phone, Plus, Store } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { useAuth } from '../../AuthContext';
import { useSignInPrompt } from '../../lib/guest';
import { useGoBack } from '../../lib/useGoBack';
import { useMotion } from '../../lib/motion';
import { MotionFeatures } from '../../lib/motionFeatures';
import { api, ApiError } from '../../lib/api';
import { apiRefusal } from '../../lib/refusalStrings';
import { merchantApi, type MerchantMe } from '../../lib/merchant';
import { merchantHref } from '../../lib/merchantRoutes';
import { applicationCta } from '../../components/merchantApplication/approvalWords';
import { GOVERNORATE_LABELS } from '../../lib/governorates';
import { printApi } from '../../lib/printApi';
import { requestPath } from '../../components/community/requests/requestStates';
import { formatDate } from '../../components/orders/format';
import { AttachmentList, type RequestFile } from '../../components/media/RequestAttachments';
import PrintSummary, { type PrintModelExtra } from '../../components/print/PrintSummary';
import { coverageOf, isPartialOffer, listSep, offerIsLive, partialLabel, partName, readerDir, substitutionPieces, type PartRef } from '../../components/community/requests/offerParts';
import { SubstitutionText } from '../../components/community/requests/SubstitutionText';
import { SourceLinkCard } from '../../components/community/links/LinkCard';
import { localColour, localMaterial } from '../../components/community/requests/mirrors';
import ConfirmSheet from '../../components/print/ConfirmSheet';
import ChannelNudge from '../../components/notify/ChannelNudge';
import WorkshopRequestCard from '../../components/merchant/workshop/WorkshopRequestCard';
import type { OfferPrefill } from '../../components/merchant/workshop/api';
import { StoreReviewCard, useEligibleReviews } from '../../components/community/reviews/StoreReviews';
import { viewerHref } from '../../components/community/files/api';
import { forgetCommunityFeed } from '../../components/community/hub/feedCache';
import { timeAgo } from '../../components/community/hub/copy';
import { offersApi, type OrderContact } from '../../components/community/offers/types';
import OfferCompare, { Breakdown, OfferFiles } from '../../components/community/requests/OfferCompare';
import { MerchantOfferSection } from '../../components/community/requests/OfferComposer';
import Discussion from '../../components/community/requests/Discussion';
import { discussionApi, offersV2Api, requestsApi, type CatalogMaterial, type OfferV2, type OrderTimeline as OrderTimelineData } from '../../components/community/requests/api';
import { latestEvent, REQUEST_STEPS, requestStepIndex, requestTakesOffers } from '../../components/community/requests/requestStates';
import RequestHeaderCard from '../../components/community/requests/RequestHeaderCard';
import { AttachmentsSheet } from '../../components/community/requests/AttachmentsPreview';
import { asCardLang } from '../../components/community/requests/requestWords';
import SectionPageHeader from '../../components/community/kit/SectionPageHeader';
import { KitIconButton } from '../../components/community/kit/buttons';
import { Menu, type MenuEntry } from '../../components/ui/Menu';
import {
  daysLabel,
  escrowSentence,
  fill,
  fillNodes,
  handoverLabel,
  orderStateWord,
  requestLang,
  useRequestStrings,
  useTimelineStrings,
  type RequestLang,
  type RequestStrings,
} from '../../components/community/requests/strings';
import { Button } from '../../components/ui/Button';
import { StatusChip } from '../../components/ui/Badge';
import { PublicDecision, type PublicQuote } from '../../components/community/requests/PublicDecision';
import PaymentTerms from '../../components/community/requests/PaymentTerms';
import { Money } from '../../components/ui/Money';
import { Sheet } from '../../components/ui/Sheet';
import { NotFoundState } from '../../components/ui/AsyncStates';
import { Skeleton, SkeletonGroup } from '../../components/ui/Skeleton';
import { useToast } from '../../components/ui/Toast';
import { CommunityLoadError } from './access';
import { approvalGateText } from '../../lib/approvalGate';
import CommunitySurface from '../../components/community/CommunitySurface';

/** THE ORDER'S TIMELINE is Client 5d's — mounted in a sheet behind the «آخر تحديث» line. */
const OrderTimeline = lazy(() => import('../../components/community/requests/OrderTimeline'));

export interface RequestRow {
  id: string;
  title: string;
  description: string;
  category?: string;
  quantity: number;
  material: string;
  color: string;
  dimensions: string;
  budget_iqd: number | null;
  deadline: string | null;
  governorate: string;
  delivery_pref?: string;
  state: string;
  offer_count: number;
  created_at: string;
  /** The customer's name — only on the parties' own view (the customer, the workshop dealing with them); absent for everyone else (acceptance 34). */
  customer_name?: string | null;
  expires_at?: string | null;
  /** Notes the customer wrote for the merchants (0130). */
  customer_notes?: string;
  revision?: number;
  file_count?: number;
}

/** What a caller hands the detail: at least the id; a list row when it has one. */
export type RequestSeed = Pick<RequestRow, 'id'> & Partial<RequestRow>;

/** A request file as GET /api/marketplace/requests/:id lists it — with what THIS caller may do with its bytes. */
export type PageFile = RequestFile & { access?: 'download' | 'view' | 'preview' | 'none' };

/** GET /api/marketplace/orders/:id — the order a party sees: the other side's contact and the money's state. */
export interface OrderView {
  role: 'customer' | 'merchant';
  order: { id: string; state: string; price_iqd: number; auto_complete_at?: string | null; delivery_method?: string };
  contact: OrderContact | null;
  thread: { request_id: string; merchant_id: string };
  escrow: {
    state: string;
    gross_iqd: number;
    platform_fee_iqd: number;
    merchant_receivable_iqd: number;
    released_at: string | null;
    refunded_at: string | null;
  } | null;
  can: Record<string, boolean>;
}

/** The two tabs of the owner page. */
type RequestTab = 'offers' | 'details';

/**
 * The tab a hash in the address lives in: `#offers` the offers, `#details`, `#discussion` and `#timeline`
 * the details. `#files` changes no tab: the files sit in the header, above both.
 */
export function hashTab(hash: string): RequestTab | null {
  const h = decodeURIComponent(hash.replace(/^#/, ''));
  if (h === 'offers') return 'offers';
  return h === 'details' || h === 'discussion' || h === 'timeline' ? 'details' : null;
}

/** A full list row, or only an id to fetch. */
function isRow(r: RequestSeed): r is RequestRow {
  return typeof r.title === 'string' && typeof r.state === 'string';
}

/** The wizard left `{ published: true }` in the router state: this person just published the request. */
function justPublished(state: unknown): boolean {
  return !!state && typeof state === 'object' && (state as { published?: unknown }).published === true;
}

// ------------------------------------------------------------------- route

export default function RequestPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const goBack = useGoBack('/requests');
  const { user, isLoaded } = useAuth();
  const { signIn } = useSignInPrompt();
  /** The account's merchant standing; `undefined` while it is being asked, so a workshop never flashes the onlooker's card. */
  const [me, setMe] = useState<MerchantMe | null | undefined>(undefined);
  useEffect(() => {
    if (!isLoaded) return;
    if (!user) {
      setMe(null);
      return;
    }
    let alive = true;
    setMe(undefined);
    merchantApi
      .me()
      .then((d) => alive && setMe(d))
      .catch(() => alive && setMe(null));
    return () => {
      alive = false;
    };
  }, [user, isLoaded]);

  /**
   * A REQUEST THIS PERSON JUST PUBLISHED. Latched from the router state the
   * editor left (src/pages/community/RequestNew.tsx), never from a list: a
   * merchant sent here by a match notice must not be
   * asked about the customer's notification channels. The state is dropped
   * from the history entry at once, so Back, Forward or a reload never pops
   * the window again. It is read on every arrival, not only the first
   * render: the editor steps back onto this page and marks the entry as it
   * lands (RequestNew.tsx `returnPublished`), so the page can be on screen a
   * moment before its mark.
   */
  const [requestJustCreated, setRequestJustCreated] = useState(() => justPublished(location.state));
  useEffect(() => {
    if (!justPublished(location.state)) return;
    setRequestJustCreated(true);
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null });
    // On each arrival (the router hands a new location object for every entry): a new entry, or the mark landing on this one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  /**
   * THE EDITOR HAS ITS OWN ADDRESS (community UI plan B4): a published
   * request is edited at /requests/:id/edit and a draft is continued at
   * /requests/new/:id (src/pages/community/RequestNew.tsx), so Back, a reload
   * and Android Back all return to the same screen. A draft is never
   * published from here without the review (critique 5). «أكمل وانشر» (the
   * draft opened at its review, `?step=4`) is NOT offered yet: the wizard of
   * today opens at its first step whatever the address says, so the label
   * would promise what the tap does not do. The draft card says only «أكمل
   * التعديل» until C4 builds the editor that reads the step; wiring
   * `onFinish` back is then one line here. The editor comes back with
   * `{ published: true }` in the router state when it published.
   */
  const editPath = (rid: string, draft: boolean) =>
    draft ? `/requests/new/${encodeURIComponent(rid)}` : `/requests/${encodeURIComponent(rid)}/edit`;

  /**
   * THE WINDOW IS RENDERED ONCE, after the detail, so a request just
   * published reveals it once and a dismissal stays dismissed.
   */
  const nudge = <ChannelNudge context="request" active={requestJustCreated} />;

  return (
    <CommunitySurface key={user?.id ?? 'guest'}>
      <>
        <RequestDetail
          // Keyed on the request: another request never inherits the offers, files or answers of this one.
          key={id}
          request={{ id }}
          me={me ?? null}
          meReady={me !== undefined}
          onBack={goBack}
          onEdit={(rid, draft) => navigate(editPath(rid, !!draft))}
          onNewRequest={() => (user ? navigate('/requests/new') : signIn())}
        />
        {nudge}
      </>
    </CommunitySurface>
  );
}

// ------------------------------------------------------------------ detail

export function RequestDetail({
  request,
  me,
  onBack,
  onEdit,
  onFinish,
  onNewRequest,
  version = 0,
  meReady = true,
}: {
  request: RequestSeed;
  me: MerchantMe | null;
  /** False while the account's merchant standing is still being asked: the offers wait for it. */
  meReady?: boolean;
  onBack: () => void;
  /** Open the editor on this request: a draft to continue (`draft`), or a published one to edit. */
  onEdit?: (id: string, draft?: boolean) => void;
  /** «أكمل وانشر»: the draft, opened at its review. Offered only by an editor that opens at the review (C4); none passes it today. */
  onFinish?: (id: string) => void;
  /** «اطلب مثله»: the wizard, for a visitor who wants something like this. */
  onNewRequest?: () => void;
  /** Bumped by the parent after an edit: everything is read again. */
  version?: number;
}) {
  const s = useRequestStrings();
  const { loc, lang } = useLanguage();
  const L = requestLang(lang);
  const m = useMotion();
  const location = useLocation();
  const { user, isLoaded } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const openCosting = searchParams.get('cost') === '1';

  /**
   * The request as the server has it NOW. The seed is whatever a list read;
   * publishing a draft or closing the request changes its state on this very
   * screen, so the page re-reads it rather than trusting a copy.
   */
  const [current, setCurrent] = useState<RequestRow | null>(isRow(request) ? request : null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [files, setFiles] = useState<PageFile[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [publicQuotes, setPublicQuotes] = useState<PublicQuote[] | null>(null);
  const [offers, setOffers] = useState<OfferV2[] | null>(null);
  const [myDraft, setMyDraft] = useState<OfferV2 | null>(null);
  const [offersError, setOffersError] = useState<unknown>(null);
  const [isCustomer, setIsCustomer] = useState(false);
  const [materials, setMaterials] = useState<CatalogMaterial[]>([]);
  const [primaryFile, setPrimaryFile] = useState<string | null>(null);
  /** The model link a link request is about (R1) — from the print summary, drawn as its card here and above the offer. */
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  /** P1-05: the parts and summary of the job, read by the print summary and shared with the offers. */
  const [modelExtra, setModelExtra] = useState<PrintModelExtra>({ parts: [], summary: null, revisionHash: '' });
  const partRefs = useMemo(() => modelExtra.parts.map((p) => ({ id: p.id, name: p.name, position: p.position })), [modelExtra.parts]);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState('');
  /** Closing a PUBLISHED request (the server always allowed it; the page has the door). */
  const [closeOpen, setCloseOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState('');
  // «استخدم هذا كعرضي»: a private costing handed to the offer composer (W5-B).
  const [prefill, setPrefill] = useState<OfferPrefill | null>(null);
  const [orderVersion, setOrderVersion] = useState(0);
  const [timelineOpen, setTimelineOpen] = useState(false);
  /** The discussion's read was refused by the maintenance wall: its section folds away. */
  const [discussionShut, setDiscussionShut] = useState(false);
  const seed = useRef(request);
  /** The owner tabs (plan C3): a hash in the address picks its tab before the page scrolls to it. */
  const [tab, setTab] = useState<RequestTab>(() => hashTab(location.hash) ?? 'offers');
  useEffect(() => {
    const t = hashTab(location.hash);
    if (t) setTab(t);
  }, [location.hash]);
  const [filesOpen, setFilesOpen] = useState(false);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [repeating, setRepeating] = useState(false);
  const [repeatError, setRepeatError] = useState('');

  const loadRequest = useCallback(() => {
    api
      .get<{ request: RequestRow; files: PageFile[]; is_owner: boolean; public_offers?: PublicQuote[] }>(`/api/marketplace/requests/${encodeURIComponent(request.id)}`)
      .then((d) => {
        setLoadError(null);
        if (d.request) setCurrent(d.request);
        setFiles(d.files ?? []);
        setIsOwner(!!d.is_owner);
        setPublicQuotes(d.public_offers ?? null);
      })
      .catch((e: unknown) => {
        // Under the maintenance card the read is refused while the offers
        // are not (DECISIONS 110): keep the row we were handed.
        if (isRow(seed.current)) return;
        setLoadError(e);
      });
  }, [request.id]);

  const load = useCallback(() => {
    setOffersError(null);
    // Nobody is decided until the session is known: a signed-in customer must not flash the onlooker's card.
    if (!isLoaded) return;
    // The offers are a signed-in read: a guest is an onlooker, with nothing to load.
    if (!user) {
      setOffers([]);
      setMyDraft(null);
      setIsCustomer(false);
      return;
    }
    offersV2Api
      .list(request.id)
      .then((d) => {
        setOffers(d.offers ?? []);
        setMyDraft(d.draft ?? null);
        setIsCustomer(!!d.is_customer);
        setOrderVersion((v) => v + 1);
      })
      .catch((e: unknown) => setOffersError(e));
  }, [request.id, user, isLoaded]);

  useEffect(loadRequest, [loadRequest, version]);
  useEffect(load, [load, version]);
  // The catalogue names the materials an offer lists and the composer offers.
  useEffect(() => {
    let alive = true;
    requestsApi
      .catalog()
      .then((c) => alive && setMaterials(c.materials))
      .catch(() => alive && setMaterials([]));
    return () => {
      alive = false;
    };
  }, []);

  const refreshAll = useCallback(() => {
    loadRequest();
    load();
  }, [loadRequest, load]);

  const accepted = useMemo(() => offers?.find((o) => o.state === 'accepted') ?? null, [offers]);
  const orderId = accepted?.order_id ?? null;
  const { view: order, timeline, timelineFailed, retryTimeline } = useOrderView(orderId, orderVersion);

  // A notice's hash (`#discussion`, `#timeline`) lands on its section once the page is there.
  const scrolled = useRef(false);
  const unanchor = useRef<(() => void) | null>(null);
  useEffect(() => {
    const hash = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (scrolled.current || !hash || !current || offers === null) return;
    const el = document.getElementById(hash);
    // In a tab not shown yet: the tab switches first (above), then this runs again.
    if (!el || el.closest('[hidden]')) return;
    scrolled.current = true;
    el.scrollIntoView({ block: 'start', behavior: m.reduced ? 'auto' : 'smooth' });
    /**
     * AND STAYS THERE WHILE THE PAGE ABOVE IT GROWS (review 2026-09-30): the
     * estimate card and the attachments arrive after the offers, and pushed the
     * «النقاش» heading ~370 px under the fold of a link that named it. Until
     * the reader scrolls, touches or types — or a few seconds pass — every
     * change in the page's size lands the section again.
     */
    const root = el.closest<HTMLElement>('[data-request-page]') ?? document.body;
    const stopOn = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    let observer: ResizeObserver | null = null;
    const stop = () => {
      observer?.disconnect();
      observer = null;
      for (const t of stopOn) window.removeEventListener(t, stop);
      window.clearTimeout(timer);
      unanchor.current = null;
    };
    const timer = window.setTimeout(stop, 4000);
    if (typeof ResizeObserver === 'function') {
      // The observer's first call is the observation starting, not a change: the smooth scroll keeps its way.
      let first = true;
      observer = new ResizeObserver(() => {
        if (first) {
          first = false;
          return;
        }
        if (el.isConnected) el.scrollIntoView({ block: 'start', behavior: 'auto' });
      });
      observer.observe(root);
    }
    for (const t of stopOn) window.addEventListener(t, stop, { passive: true });
    unanchor.current = stop;
  }, [location.hash, current, offers, orderId, m.reduced, tab]);
  useEffect(() => () => unanchor.current?.(), []);

  const fallback = s.couldNot;

  async function closePublished() {
    if (!current) return;
    setClosing(true);
    setCloseError('');
    try {
      await api.post(`/api/marketplace/requests/${current.id}/cancel`);
      forgetCommunityFeed('requests');
      setCloseOpen(false);
      refreshAll();
    } catch (e) {
      setCloseError(apiRefusal(e, L, fallback));
    } finally {
      setClosing(false);
    }
  }

  async function discardDraft() {
    if (!current) return;
    setDiscarding(true);
    setDiscardError('');
    try {
      await api.post(`/api/marketplace/requests/${current.id}/cancel`);
      forgetCommunityFeed('requests');
      setDiscardOpen(false);
      loadRequest();
    } catch (e) {
      setDiscardError(apiRefusal(e, L, fallback));
    } finally {
      setDiscarding(false);
    }
  }

  async function openChat(merchantId?: string) {
    if (!current) return;
    try {
      const r = !merchantId && !myLive
        ? await offersApi.openThread(current.id, undefined, true)
        : await offersApi.openThread(current.id, merchantId);
      navigate(`/chat/${encodeURIComponent(r.chatId)}`);
    } catch (e) {
      toast.error(apiRefusal(e, L, s.couldNotOpenChat));
    }
  }

  async function repeatRequest() {
    if (!current) return;
    setRepeating(true);
    setRepeatError('');
    try {
      const d = await printApi.repeat(current.id);
      setRepeatOpen(false);
      forgetCommunityFeed('requests');
      // A repeat is always a DRAFT (W5-A): said before the page turns to it, so the copy is not taken for the original.
      if (!d.published) toast.info(s.repeatedDraft);
      navigate(requestPath(d.request_id));
    } catch (e) {
      setRepeatError(apiRefusal(e, L, s.couldNotRepeat));
    } finally {
      setRepeating(false);
    }
  }

  /** «مشاركة الرابط»: the system share sheet where there is one, else the address copied. */
  async function shareLink() {
    if (!current) return;
    const url = `${window.location.origin}${requestPath(current.id)}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: current.title, url });
      } catch {
        // Closed by the reader: nothing to say.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      toast.success(s.linkCopied);
    } catch {
      toast.error(fallback);
    }
  }

  const frame = (body: ReactNode, trailing?: ReactNode) => (
    <div className="min-h-screen pb-28 text-text-primary" data-request-page={request.id}>
      <div className="mx-auto max-w-2xl px-4">
        <SectionPageHeader title={isOwner ? s.myRequestTitle : s.details} onBack={onBack} trailing={trailing} />
        {body}
      </div>
    </div>
  );

  if (!current) {
    if (loadError instanceof ApiError && loadError.status === 404) {
      return frame(
        <div className="pt-8" data-request-missing>
          <NotFoundState title={s.notFoundTitle} description={s.notFoundBody} />
          <div className="mt-2 flex justify-center">
            <Link to="/requests" className="lv-button lv-button-secondary lv-button-sm">
              {s.toBoard}
            </Link>
          </div>
        </div>
      );
    }
    if (loadError) return frame(<div className="pt-8"><CommunityLoadError error={loadError} onRetry={loadRequest} /></div>);
    return frame(<PageSkeleton />);
  }

  const open = requestTakesOffers(current.state);
  const canOffer = !!me?.store && !!me?.can.offers && !isCustomer && open;
  /** Neither the customer nor a merchant who can answer: a visitor reading someone's request. */
  const onlookers = !isCustomer && !me?.store;
  const draft = current.state === 'draft';
  const step = requestStepIndex(current.state);
  const chosenName = accepted?.merchant?.name ?? null;
  const myLive = !isCustomer ? offers?.find((o) => o.state === 'pending' || o.state === 'superseded' || o.state === 'accepted') ?? null : null;
  /** THE CHAT DOOR has one counterpart: the chosen merchant for the customer, the customer for a merchant with an offer standing. */
  const chatWith: 'merchant' | 'customer' | null = isCustomer ? (accepted ? 'merchant' : null) : myLive || canOffer ? 'customer' : null;
  const role: 'customer' | 'merchant' | null = order?.role ?? (isCustomer ? 'customer' : accepted ? 'merchant' : null);
  const gov = GOVERNORATE_LABELS[current.governorate];
  /** THE OWNER TABS (plan C3): «العروض (n)» and «تفاصيل الطلب». A workshop and an onlooker read one column, as before. */
  const tabbed = isOwner && !draft;
  /** «العروض (n)» and «بانتظار الاختيار»: the offers the customer can still take, as OfferCompare counts them. */
  const liveOffers = offers?.filter(offerIsLive).length ?? 0;
  const others = accepted ? (offers ?? []).filter((o) => o.id !== accepted.id) : [];
  const canEditFiles = isOwner && ['open', 'receiving_offers', 'draft'].includes(current.state);
  const panel = (id: RequestTab) =>
    tabbed ? { role: 'tabpanel', id: `request-panel-${id}`, 'aria-labelledby': `request-tab-${id}`, hidden: tab !== id, 'data-request-panel': id } : {};

  /** «⋯»: what the reader may do with the request as a whole. */
  const menu: MenuEntry[] = [];
  if (isOwner && draft) {
    if (onEdit) menu.push({ id: 'continue', label: s.continueEditing, onSelect: () => onEdit(current.id, true) });
    menu.push({ id: 'discard', label: s.discardDraft, destructive: true, onSelect: () => { setDiscardError(''); setDiscardOpen(true); } });
  } else {
    if (isOwner && open && onEdit) menu.push({ id: 'edit', label: s.editRequest, onSelect: () => onEdit(current.id) });
    if (isOwner && open) menu.push({ id: 'close', label: s.closeRequest, destructive: true, onSelect: () => { setCloseError(''); setCloseOpen(true); } });
    if (isOwner) menu.push({ id: 'repeat', label: s.repeatRequest, onSelect: () => { setRepeatError(''); setRepeatOpen(true); } });
    menu.push({ id: 'share', label: s.shareLink, onSelect: shareLink });
  }
  const trailing = (
    <Menu
      label={s.requestActions}
      items={menu}
      align="end"
      trigger={(p) => <KitIconButton {...p} shape="square" icon={<MoreHorizontal aria-hidden="true" className="h-5 w-5" />} label={s.requestActions} data-request-menu />}
    />
  );

  /**
   * A tab the reader picks is written into the address (replaced, never pushed), so a reload or a Back
   * from the next page returns to it. The page does not scroll for it: the reader is already there.
   */
  const chooseTab = (t: RequestTab) => {
    setTab(t);
    if (hashTab(location.hash) === t) return;
    scrolled.current = true;
    unanchor.current?.();
    navigate({ pathname: location.pathname, search: location.search, hash: `#${t}` }, { replace: true });
  };

  /** Tabs follow the writing direction with the arrows (the house strip does the same). */
  const onTabKey = (e: KeyboardEvent<HTMLElement>) => {
    const { key } = e;
    const rtl = document.documentElement.dir === 'rtl';
    const forward = key === (rtl ? 'ArrowLeft' : 'ArrowRight');
    const back = key === (rtl ? 'ArrowRight' : 'ArrowLeft');
    if (!forward && !back && key !== 'Home' && key !== 'End') return;
    e.preventDefault();
    const next: RequestTab = key === 'Home' ? 'offers' : key === 'End' ? 'details' : tab === 'offers' ? 'details' : 'offers';
    chooseTab(next);
    document.getElementById(`request-tab-${next}`)?.focus();
  };


  // ------------------------------------------------------------ the pieces
  const statusSection = (
    <section aria-label={s.status} data-request-section="status" className="lv-section">
      {step >= 0 ? (
        <>
          <ol className="flex gap-1.5" data-request-steps>
            {REQUEST_STEPS.map((k, i) => (
              <li key={k} aria-current={i === step ? 'step' : undefined} data-step={k} data-step-state={i < step ? 'done' : i === step ? 'current' : 'next'} className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span aria-hidden="true" className={`block h-1 rounded-full ${i <= step ? 'bg-gold' : 'bg-surface-selected'}`} />
                {/* Six words do not fit the width of a phone: there, the current one is said in full below —
                    and the words stay in the accessibility tree, so the list is never six empty items.
                    The column's gap spaces the word from its bar once it is shown (an sr-only item is out of the flow). */}
                <span className={`sr-only text-[11px] leading-tight sm:not-sr-only ${i === step ? 'font-semibold text-text-primary' : 'text-text-muted'}`}>{s.steps[k]}</span>
              </li>
            ))}
          </ol>
          <p aria-hidden="true" className="mt-2 text-[12.5px] text-text-secondary sm:hidden" data-request-step-line>
            {fill(s.stepOf, { n: step + 1, total: REQUEST_STEPS.length, label: s.steps[REQUEST_STEPS[step]] })}
          </p>
        </>
      ) : draft && isOwner ? null : (
        // The owner of a draft reads it on the draft card below — said once, not twice.
        <p className={`lv-alert ${current.state === 'disputed' ? 'lv-alert-danger' : 'lv-alert-info'} text-[13px] text-text-primary`} data-request-status-line={current.state}>
          {current.state === 'draft' ? s.statusDraft : current.state === 'expired' ? s.statusExpired : current.state === 'disputed' ? s.statusDisputed : s.statusClosed}
        </p>
      )}

      {isOwner && draft && (
        <div className="lv-surface p-4" data-requests="draft">
          <p className="flex items-center gap-2 text-[13.5px] font-semibold text-text-primary">
            <FilePen aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted" />
            {s.draftTitle}
          </p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-text-secondary">{s.draftBody}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {onFinish && (
              <Button variant="primary" size="sm" onClick={() => onFinish(current.id)} data-requests="publish-draft">
                {loc('أكمل وانشر', 'Finish and publish', 'تەواوی بکە و بڵاوی بکەرەوە')}
              </Button>
            )}
            {/* With no «أكمل وانشر» beside it, continuing is the way forward: the primary button. */}
            {onEdit && (
              <Button variant={onFinish ? 'secondary' : 'primary'} size="sm" onClick={() => onEdit(current.id, true)} data-requests="continue-draft">
                {s.continueEditing}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setDiscardError('');
                setDiscardOpen(true);
              }}
              data-requests="discard-draft"
            >
              {s.discardDraft}
            </Button>
          </div>
        </div>
      )}
    </section>
  );

  const detailsSection = (
    <section id="details" aria-labelledby="request-details-title" data-request-section="details" className="lv-section scroll-mt-14">
      <h2 id="request-details-title" className="mb-3 text-[15px] font-bold text-text-primary">
        {s.details}
      </h2>
      {(current.customer_name || chosenName) && (
        <p className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-text-muted">
          {current.customer_name && <span data-request-customer>{fillNodes(s.by, { name: <bdi>{current.customer_name}</bdi> })}</span>}
          {chosenName && <span data-request-merchant>{fillNodes(s.chosenMerchant, { name: <bdi className="font-semibold text-text-secondary">{chosenName}</bdi> })}</span>}
        </p>
      )}
      {current.description && (
        <p dir="auto" className="mb-3 whitespace-pre-wrap break-words text-start text-[14px] leading-relaxed text-text-secondary">
          {current.description}
        </p>
      )}
      {sourceUrl && (
        <div className="mb-3" data-request="source-link">
          <p className="mb-1 text-[11.5px] text-text-muted">{s.sourceLink}</p>
          <SourceLinkCard url={sourceUrl} />
        </div>
      )}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-4 rounded-xl border border-border-subtle bg-surface p-4 sm:grid-cols-3" data-request-facts>
        {/* Q2: the server sends a budget to its owner (and an eligible merchant when shown); never to the public. */}
        {current.budget_iqd !== null && current.budget_iqd !== undefined && <Fact label={s.budget} value={<Money iqd={current.budget_iqd} />} />}
        {current.quantity > 1 && <Fact label={s.quantity} value={`×${current.quantity}`} />}
        {/* The mirrors are stored in English; each reader gets their own words (R8). */}
        {current.material && <Fact label={s.material} value={localMaterial(current.material, L, materials)} />}
        {current.color && <Fact label={s.colour} value={localColour(current.color, L)} />}
        {current.dimensions && <Fact label={s.dimensions} value={current.dimensions} />}
        {current.deadline && <Fact label={s.deadline} value={formatDate(current.deadline, lang) || current.deadline} />}
        {/* Where it goes, when it was asked, and until when offers are taken. */}
        {current.governorate && <Fact label={s.governorate} value={gov ? gov[L] : current.governorate} />}
        {current.state !== 'draft' && formatDate(current.created_at, lang) && <Fact label={s.publishedOn} value={formatDate(current.created_at, lang)} />}
        {open && formatDate(current.expires_at, lang) && (
          <Fact label={s.offersClose} value={formatDate(current.expires_at, lang)} />
        )}
      </dl>
      {current.customer_notes && (
        <div className="lv-well mt-3 rounded-md px-3 py-2.5" data-request="customer-notes">
          <p className="mb-0.5 text-[11.5px] text-text-muted">{s.notesForMerchants}</p>
          <p dir="auto" className="whitespace-pre-wrap break-words text-start text-[13px] leading-relaxed text-text-secondary">
            {current.customer_notes}
          </p>
        </div>
      )}
      {/* What Levonis measured and estimated — the estimate card. Renders
          nothing for a request that carries no print row. */}
      {current.state !== 'awarded' && <div className="mt-4">
        <PrintSummary
          requestId={current.id}
          onLoaded={(f, extra) => {
            setPrimaryFile(f?.primary_file_id ?? null);
            setSourceUrl(f?.source_url ? f.source_url : null);
            if (extra) setModelExtra(extra);
          }}
        />
      </div>}
    </section>
  );

  const discussionSection = !draft && !discussionShut && (
    <section id="discussion" aria-labelledby="request-discussion-title" data-request-section="discussion" className="lv-section scroll-mt-14">
      <h2 id="request-discussion-title" className="mb-3 text-[15px] font-bold text-text-primary">
        {s.discussion}
      </h2>
      <Discussion requestId={current.id} open={open} onUnavailable={() => setDiscussionShut(true)} />
    </section>
  );

  const offersSection = !draft && !(accepted && !isCustomer) && (
    <section
      id="offers"
      aria-label={isCustomer ? s.offers : onlookers ? s.wantLikeThis : s.yourOffer}
      data-request-section="offers"
      className="lv-section scroll-mt-14"
    >
      {/* «عرضك» is the heading of a merchant; a visitor gets the card below instead. The owner reads the tab name. */}
      {!tabbed && (isCustomer || !onlookers) && !(isCustomer && accepted) && (
        <h2 className="mb-3 text-[13px] font-semibold text-text-muted">{isCustomer ? s.offers : s.yourOffer}</h2>
      )}
      {/* The own verdict of the workshop on this request, with the reasons and
          the screen that fixes each, and its private costing (W5-B). */}
      {me?.store && !isCustomer && !isOwner && open && (
        <div className="mb-3">
          <WorkshopRequestCard requestId={current.id} takingOffers={open} openCosting={openCosting} onUseAsOffer={setPrefill} />
        </div>
      )}
      {offers === null || !meReady ? (
        offersError ? (
          <CommunityLoadError error={offersError} onRetry={load} compact />
        ) : (
          <SkeletonGroup className="space-y-2">
            <Skeleton className="h-40 w-full rounded-2xl" />
          </SkeletonGroup>
        )
      ) : isCustomer ? (
        accepted ? (
          // The choice is made: the accepted card leads, and the other offers stay on the record, folded.
          <>
            <AcceptedOffer o={accepted} s={s} lang={L} materials={materials} mine={false} orderState={order?.order.state ?? null} parts={partRefs} />
            {others.length > 0 && (
              <details className="group mt-3" data-request-other-offers>
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg text-[13px] font-semibold text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                  {fill(s.otherOffers, { n: others.length })}
                </summary>
                <div className="pt-2">
                  <OfferCompare requestId={current.id} offers={others} takingOffers={false} materials={materials} onChanged={refreshAll} parts={partRefs} />
                </div>
              </details>
            )}
          </>
        ) : (
          <OfferCompare requestId={current.id} offers={offers} takingOffers={open} materials={materials} onChanged={refreshAll} parts={partRefs} />
        )
      ) : onlookers ? (
        <OnlookerCard me={me} onNewRequest={onNewRequest} />
      ) : (
        <MerchantOfferSection
          requestId={current.id}
          offers={offers}
          draft={myDraft}
          canOffer={canOffer}
          gate={me?.store && me.approved === false ? approvalGateText(loc) : null}
          takingOffers={open}
          materials={materials}
          defaultQuantity={current.quantity}
          deliveryPref={current.delivery_pref}
          parts={modelExtra.parts}
          requestHash={modelExtra.revisionHash}
          onChanged={load}
          prefill={prefill}
          onPrefillDone={() => setPrefill(null)}
          jobFiles={files}
          sourceUrl={sourceUrl}
        />
      )}
    </section>
  );

  const chatSection = chatWith && (
    <section aria-labelledby="request-chat-title" data-request-section="chat" className="lv-section">
      <h2 id="request-chat-title" className="text-[13px] font-semibold text-text-muted">
        {s.chat}
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-text-secondary">{chatWith === 'merchant' ? s.chatWithMerchant : s.chatWithCustomer}</p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        icon={<MessageCircle aria-hidden="true" className="h-4 w-4" />}
        onClick={() => openChat(chatWith === 'merchant' ? accepted?.merchant_id : undefined)}
        data-request-chat={chatWith}
      >
        {chatWith === 'merchant' ? s.openConversation : s.messageCustomer}
      </Button>
    </section>
  );

  // The workshop reads the offer its customer accepted; the customer reads it at the head of the offers tab.
  const acceptedSection = accepted && !isCustomer && (
    <section aria-labelledby="request-accepted-title" data-request-section="accepted" className="lv-section">
      <h2 id="request-accepted-title" className="mb-3 text-[15px] font-bold text-text-primary">
        {s.accepted}
      </h2>
      <AcceptedOffer o={accepted} s={s} lang={L} materials={materials} mine={!isCustomer} orderState={order?.order.state ?? null} parts={partRefs} />
    </section>
  );

  const orderSections = (
    <>
      {orderId && (
        <section id="timeline" aria-labelledby="request-timeline-title" data-request-section="timeline" className="lv-section scroll-mt-14">
          <h2 id="request-timeline-title" className="mb-3 text-[15px] font-bold text-text-primary">
            {s.timeline}
          </h2>
          <TimelinePeek timeline={timeline} failed={timelineFailed} onRetry={retryTimeline} s={s} lang={L} onOpen={() => setTimelineOpen(true)} />
        </section>
      )}
      {order && (
        <section aria-labelledby="request-escrow-title" data-request-section="escrow" className="lv-section">
          <h2 id="request-escrow-title" className="mb-3 text-[15px] font-bold text-text-primary">
            {s.escrow}
          </h2>
          <EscrowLine order={order} s={s} lang={L} />
        </section>
      )}
      {order && (
        <section aria-labelledby="request-delivery-title" data-request-section="delivery" className="lv-section">
          <h2 id="request-delivery-title" className="mb-3 text-[15px] font-bold text-text-primary">
            {s.delivery}
          </h2>
          <ContactCard order={order} s={s} lang={L} />
        </section>
      )}
      {orderId && role === 'customer' && order?.order.state === 'completed' && <ReviewSection orderId={orderId} s={s} />}
    </>
  );

  return frame(
    <MotionFeatures>
      <Motion.article initial={{ opacity: 0, y: m.travel(10) }} animate={{ opacity: 1, y: 0 }} transition={m.spring('ui')} className="flex flex-col" data-request={current.id} data-request-state={current.state}>
        {/* ---------------------------------------------------------- header */}
        <RequestHeaderCard
          request={current}
          files={files}
          isOwner={isOwner}
          waitingOffers={accepted ? 0 : liveOffers}
          piecesPerSet={modelExtra.summary?.pieces_per_set ?? 1}
          lang={asCardLang(lang)}
          s={s}
          onOpenFiles={() => setFilesOpen(true)}
          canAddFiles={canEditFiles}
        >
          {modelExtra.summary?.review_state === 'needs_technical_review' && (
            <p className="mt-1.5" data-request-review>
              <StatusChip tone="warning">{s.reviewChip}</StatusChip>
            </p>
          )}
        </RequestHeaderCard>

        {publicQuotes && !isOwner && <PublicDecision offers={publicQuotes} myShop={me?.store?.merchant_id} />}
        {tabbed ? (
          <>
            <div role="tablist" aria-label={s.requestTabs} onKeyDown={onTabKey} className="mt-3 flex gap-2 border-b border-border-subtle" data-request-tabs>
              {(['offers', 'details'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  id={`request-tab-${t}`}
                  aria-selected={tab === t}
                  aria-controls={`request-panel-${t}`}
                  tabIndex={tab === t ? 0 : -1}
                  onClick={() => chooseTab(t)}
                  className={`relative flex min-h-12 flex-1 items-center justify-center text-[15px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${tab === t ? 'font-bold text-gold' : 'font-medium text-text-secondary hover:text-text-primary'}`}
                  data-request-tab={t}
                >
                  {t === 'offers' ? fill(s.offersTab, { n: liveOffers }) : s.details}
                  {tab === t && <span aria-hidden="true" style={{ insetInline: '24%' }} className="absolute bottom-0 h-[3px] rounded-full bg-gold" />}
                </button>
              ))}
            </div>
            <div {...panel('offers')} className="flex flex-col">
              {offersSection}
              {chatSection}
            </div>
            <div {...panel('details')} className="flex flex-col">
              {statusSection}
              {detailsSection}
              {discussionSection}
              {orderSections}
            </div>
          </>
        ) : (
          <>
            {statusSection}
            {detailsSection}
            {discussionSection}
            {offersSection}
            {chatSection}
            {acceptedSection}
            {orderSections}
          </>
        )}
      </Motion.article>

      {/* EVERY FILE: the list with the owner add and remove, and the model doors. */}
      <AttachmentsSheet open={filesOpen} onClose={() => setFilesOpen(false)} title={s.files}>
        <AttachmentList
          requestId={current.id}
          files={files}
          /* Adding or removing is only offered while the request still
             takes offers — the merchants priced against these files. */
          canEdit={canEditFiles}
          onChanged={() => {
            loadRequest();
            // A change to a published job makes standing offers stale.
            load();
          }}
        />
        <ModelDoors requestId={current.id} files={files} skip={primaryFile} lang={L} s={s} />
      </AttachmentsSheet>

      {/* THE ORDER'S TIMELINE (Client 5d), behind the «آخر تحديث» door. */}
      {orderId && (
        <Sheet
          open={timelineOpen}
          onClose={() => setTimelineOpen(false)}
          label={s.timeline}
          detents={['medium', 'large']}
          dragHandle
          testId="request-order-timeline"
          header={
            <div className="px-4 pb-2 pt-1">
              <h2 className="text-[16px] font-bold text-text-primary">{s.timeline}</h2>
              <p dir="auto" className="truncate text-start text-[12.5px] text-text-secondary">
                {current.title}
              </p>
            </div>
          }
        >
          {timelineOpen && (
            <div className="px-4 pb-4" data-request-timeline-sheet={orderId}>
              <Suspense
                fallback={
                  <SkeletonGroup className="space-y-3">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-1/2" />
                  </SkeletonGroup>
                }
              >
                <OrderTimeline
                  orderId={orderId}
                  onChanged={() => {
                    load();
                    setOrderVersion((v) => v + 1);
                  }}
                />
              </Suspense>
            </div>
          )}
        </Sheet>
      )}

      <ConfirmSheet
        open={discardOpen}
        testId="discard-draft"
        tone="danger"
        title={s.discardQ}
        confirmLabel={s.discardDraft}
        busyLabel={s.discarding}
        busy={discarding}
        error={discardError}
        onConfirm={discardDraft}
        onClose={() => setDiscardOpen(false)}
      >
        {s.discardBody}
      </ConfirmSheet>
      <ConfirmSheet
        open={closeOpen}
        testId="close-request"
        tone="danger"
        title={s.closeQ}
        confirmLabel={s.closeRequest}
        busyLabel={s.closing}
        busy={closing}
        error={closeError}
        onConfirm={closePublished}
        onClose={() => setCloseOpen(false)}
      >
        {s.closeBody}
      </ConfirmSheet>
      <ConfirmSheet
        open={repeatOpen}
        testId="repeat-request"
        title={s.repeatQ}
        confirmLabel={s.repeatConfirm}
        busyLabel={s.repeating}
        busy={repeating}
        error={repeatError}
        onConfirm={repeatRequest}
        onClose={() => setRepeatOpen(false)}
      >
        {fill(s.repeatBody, { title: current.title })}
      </ConfirmSheet>
    </MotionFeatures>,
    trailing
  );
}

// ------------------------------------------------------------------- order

/** The order a request became, as its two parties read it: the view (money, contact) and the timeline. */
function useOrderView(
  orderId: string | null,
  version: number
): { view: OrderView | null; timeline: OrderTimelineData | null; timelineFailed: boolean; retryTimeline: () => void } {
  const [view, setView] = useState<OrderView | null>(null);
  const [timeline, setTimeline] = useState<OrderTimelineData | null>(null);
  // A failed read is not an empty one (review 2026-09-30): «لا تحديثات بعد» over an order
  // whose updates could not be read told the customer nothing had happened.
  const [timelineFailed, setTimelineFailed] = useState(false);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!orderId) {
      setView(null);
      setTimeline(null);
      setTimelineFailed(false);
      return;
    }
    let alive = true;
    api
      .get<OrderView>(`/api/marketplace/orders/${encodeURIComponent(orderId)}`)
      .then((d) => alive && setView(d))
      .catch(() => alive && setView(null));
    discussionApi
      .orderTimeline(orderId)
      .then((d) => {
        if (!alive) return;
        setTimeline(d);
        setTimelineFailed(false);
      })
      .catch(() => {
        if (!alive) return;
        setTimeline(null);
        setTimelineFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [orderId, version, again]);
  const retryTimeline = useCallback(() => setAgain((n) => n + 1), []);
  return { view, timeline, timelineFailed, retryTimeline };
}

export function AcceptedOffer({
  o,
  s,
  lang,
  materials,
  mine,
  orderState,
  parts = [],
}: {
  o: OfferV2;
  s: RequestStrings;
  lang: RequestLang;
  materials: CatalogMaterial[];
  /** The reader is the workshop whose offer this is. */
  mine: boolean;
  orderState: string | null;
  /** P1-05: the parts of the job, to name what the agreement covers. */
  parts?: PartRef[];
}) {
  const sep = listSep(lang);
  const { covered, uncovered } = coverageOf(o, parts);
  // The agreement in the reader language (P1-05 review 3): catalogue names through localMaterial, palette colours by name.
  const subs = substitutionPieces(o, parts, s, lang, materials);
  // PARTIAL WHATEVER LOADED (P1-05 review 4): the chip comes from the offer
  // itself — «جزئي» bare until the parts arrive, then with its count — so a
  // failed or slow read of the parts never shows a partial order as the whole job.
  const partial = partialLabel(o, parts.length, s);
  const names = o.material_ids.map((id) => localMaterial(id, lang, materials) || id).join(sep);
  const facts: Array<[string, ReactNode]> = [
    [s.completion, o.completion_days ? daysLabel(o.completion_days, lang) : '—'],
    [s.handover, handoverLabel(o.delivery_method, s)],
  ];
  if (o.quantity != null) facts.push([s.quantity, `×${o.quantity}`]);
  if (o.color) facts.push([s.colour, <bdi key="c">{o.color}</bdi>]);
  if (names) facts.push([s.materials, names]);
  if (o.included) facts.push([s.included, <bdi key="i">{o.included}</bdi>]);
  if (o.warranty_terms) facts.push([s.warranty, <bdi key="w">{o.warranty_terms}</bdi>]);
  if (o.terms) facts.push([s.terms, <bdi key="t">{o.terms}</bdi>]);
  // THE AGREEMENT (P1-05): the parts as agreed, the substitutes, and what was left out.
  if (parts.length > 1) facts.push([s.agreedParts, covered.map((p) => partName(p, s)).join(sep) || '—']);
  if (subs.length) {
    facts.push([
      s.substitutesLabel,
      <span key="subs" dir={readerDir(lang)} className="block" data-accepted-substitutions>
        {subs.map((x) => (
          <span key={x.line} className="block">
            <SubstitutionText x={x} s={s} dir={readerDir(lang)} />
          </span>
        ))}
      </span>,
    ]);
  }
  return (
    <div className="lv-surface p-4" data-accepted-offer={o.id}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[13px] font-semibold text-text-primary">
            <bdi>{o.merchant?.name ?? s.theMerchant}</bdi>
          </p>
          <p className="text-[12px] text-text-muted">{fill(s.version, { n: o.revision })}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {orderState && <StatusChip tone={orderState === 'completed' ? 'success' : orderState === 'disputed' ? 'danger' : 'info'}>{orderStateWord(orderState, s)}</StatusChip>}
          {partial && (
            <span data-accepted-partial>
              <StatusChip tone="warning">{partial}</StatusChip>
            </span>
          )}
        </div>
      </div>
      <p className="mt-2 text-[20px] font-bold text-text-primary" data-offer-total={o.total_iqd ?? ''}>
        <Money iqd={o.total_iqd} />
      </p>
      <Breakdown o={o} s={s} />
      <PaymentTerms plan={o.payment_plan} options={o.payment_options} deliveryIqd={o.delivery_fee_iqd} total={o.total_iqd} />
      <dl className="mt-2 divide-y divide-border-subtle/60">
        {facts.map(([k, v]) => (
          <div key={k} className="flex items-start justify-between gap-3 py-2">
            <dt className="shrink-0 text-[12px] text-text-muted">{k}</dt>
            <dd className="min-w-0 break-words text-end text-[12.5px] text-text-primary">{v}</dd>
          </div>
        ))}
      </dl>
      {o.message && (
        <p className="mt-2 whitespace-pre-line rounded-lg bg-surface-raised px-3 py-2 text-[12.5px] leading-relaxed text-text-secondary" dir="auto">
          {o.message}
        </p>
      )}
      <OfferFiles files={o.files ?? []} label={s.offerFiles} />
      {isPartialOffer(o) && uncovered.length > 0 && (
        <p className="mt-2 text-[12px] leading-relaxed text-warning" data-accepted-uncovered>
          {fill(s.uncoveredNeedNew, { parts: uncovered.map((p) => partName(p, s)).join(sep) })}
        </p>
      )}
      {mine && <p className="mt-3 text-[13px] text-success">{s.acceptedByCustomer}</p>}
    </div>
  );
}

/**
 * «آخر تحديث: بدأ العمل · قبل ساعتين» and the door to the whole record — the
 * event worded by the timeline's own table (Client 5d, ./timelineStrings.ts),
 * so the line and the sheet it opens never say one moment two ways.
 */
function TimelinePeek({
  timeline,
  failed = false,
  onRetry,
  s,
  lang,
  onOpen,
}: {
  timeline: OrderTimelineData | null;
  /** The read failed — said as a failure, with a retry, never as «no updates yet». */
  failed?: boolean;
  onRetry?: () => void;
  s: RequestStrings;
  lang: RequestLang;
  onOpen: () => void;
}) {
  const t = useTimelineStrings();
  const last = latestEvent(timeline);
  const words = t.event as Record<string, string>;
  return (
    <div data-request-timeline-peek>
      <p className="text-[13px] leading-relaxed text-text-secondary">
        {failed && !last ? (
          <span className="text-text-muted" data-request-timeline-failed>
            {s.updatesFailed}{' '}
            {onRetry && (
              <button type="button" onClick={onRetry} className="inline-flex min-h-11 items-center font-semibold text-text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                {s.updatesRetry}
              </button>
            )}
          </span>
        ) : last ? (
          <>
            <span className="text-text-muted">{s.lastUpdate}: </span>
            <span className="font-semibold text-text-primary" data-request-last-event={last.kind}>
              {words[last.kind] ?? t.event.other}
            </span>
            <span className="text-text-muted">
              {' · '}
              <time dateTime={last.at}>{timeAgo(last.at, lang)}</time>
            </span>
          </>
        ) : (
          <span className="text-text-muted">{s.noUpdatesYet}</span>
        )}
      </p>
      <Button variant="secondary" size="sm" className="mt-2" onClick={onOpen} data-request-timeline-door>
        {s.openTimeline}
      </Button>
    </div>
  );
}

/** THE MONEY, in words: held, released, returned — the amounts the server keeps, never a key or an account. */
function EscrowLine({ order, s, lang }: { order: OrderView; s: RequestStrings; lang: RequestLang }) {
  const e = order.escrow;
  const merchant = order.role === 'merchant';
  return (
    <div className="space-y-1.5 text-[13px]" data-request-escrow={e?.state ?? 'none'}>
      {e && <p className="text-text-primary">{escrowSentence(e.state, s)}</p>}
      {e && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-text-muted">
          <span>
            {lang === 'ar' ? 'داخل ليفو' : lang === 'ckb' ? 'لە لیڤۆ' : 'On Levo'} · <Money iqd={e.gross_iqd} className="font-semibold text-text-primary" />
          </span>
          {merchant && e.merchant_receivable_iqd > 0 && (
            <span data-request-receivable>{fillNodes(s.youReceive, { amount: <Money iqd={e.merchant_receivable_iqd} className="font-semibold text-text-primary" /> })}</span>
          )}
        </p>
      )}
      {order.order.state === 'merchant_marked_delivered' && order.order.auto_complete_at && (
        <p className="text-[12.5px] text-text-muted">{fill(s.autoConfirms, { date: formatDate(order.order.auto_complete_at, lang) })}</p>
      )}
      {order.order.state === 'merchant_marked_delivered' && !merchant && <p className="text-[12.5px] text-text-secondary">{s.confirmFromOrders}</p>}
      <Link
        to={merchant ? merchantHref.customOrder(order.order.id) : '/requests?view=orders'}
        className="inline-flex min-h-11 items-center text-[12.5px] font-semibold text-text-secondary underline-offset-4 hover:text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        data-request-orders-link
      >
        {merchant ? s.merchantOrders : s.myCustomOrders}
      </Link>
    </div>
  );
}

/** THE OTHER PARTY, frozen at acceptance (§4.7): the merchant reads the customer's delivery contact, the customer the store's. */
function ContactCard({ order, s, lang }: { order: OrderView; s: RequestStrings; lang: RequestLang }) {
  const c = order.contact;
  const merchant = order.role === 'merchant';
  const gov = c?.governorate ? GOVERNORATE_LABELS[c.governorate] : undefined;
  const place = [gov ? gov[lang] : c?.governorate ?? '', c?.area, c?.address, c?.landmark].filter(Boolean).join(' · ');
  return (
    <div className="lv-surface p-4" data-order-contact={order.order.id} data-order-contact-role={order.role}>
      <p className="text-[12px] font-semibold text-text-muted">{merchant ? s.contactCustomer : s.contactMerchant}</p>
      {c ? (
        <div className="mt-2 space-y-1.5 text-[13px]">
          <p className="flex items-center gap-2 font-semibold text-text-primary">
            {!merchant && <Store aria-hidden="true" className="h-4 w-4 text-text-muted" />}
            <bdi>{merchant ? c.name : c.store_name}</bdi>
          </p>
          {c.phone ? (
            <a href={`tel:${c.phone}`} className="inline-flex min-h-11 items-center gap-2 rounded text-text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" dir="ltr" data-order-contact-phone>
              <Phone aria-hidden="true" className="h-4 w-4 text-text-muted" />
              {c.phone}
            </a>
          ) : (
            <p className="text-text-muted">{s.noPhone}</p>
          )}
          {merchant && (
            <p className="flex items-start gap-2 text-text-secondary">
              <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" />
              <span dir="auto" className="min-w-0 break-words">
                {c.delivery_method === 'pickup' ? s.collectsFromWorkshop : place || s.noAddressAsk}
              </span>
            </p>
          )}
          {c.delivery_method && <p className="text-[12px] text-text-muted">{handoverLabel(c.delivery_method, s)}</p>}
        </div>
      ) : (
        <p className="mt-1.5 text-[12.5px] text-text-secondary">{s.talkInChat}</p>
      )}
    </div>
  );
}

/** «قيّم الورشة» — the completed order's rating, when it is still waiting for one. */
function ReviewSection({ orderId, s }: { orderId: string; s: RequestStrings }) {
  const [done, setDone] = useState(false);
  const rows = useEligibleReviews('custom');
  const item = rows?.find((r) => r.community_order_id === orderId) ?? null;
  if (!item && !done) return null;
  return (
    <section aria-labelledby="request-review-title" data-request-section="review" className="lv-section">
      <h2 id="request-review-title" className="mb-3 text-[15px] font-bold text-text-primary">
        {s.review}
      </h2>
      {item && !done ? <StoreReviewCard item={item} onDone={() => setDone(true)} /> : <p className="text-[13px] text-success">{s.reviewThanks}</p>}
    </section>
  );
}

// ------------------------------------------------------------------ pieces

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-text-secondary">{label}</dt>
      <dd className="mt-1 break-words text-start text-sm font-semibold text-text-primary">
        <bdi>{value}</bdi>
      </dd>
    </div>
  );
}

/**
 * «عرض ثلاثي الأبعاد» for each model the caller may preview (the files' own
 * `access`, the W5-B matrix) — minted on demand, never on page load: minting
 * is rate-limited and writes a row. The primary model already has its door
 * in PrintSummary, so it is not offered twice.
 */
function ModelDoors({ requestId, files, skip, lang, s }: { requestId: string; files: PageFile[]; skip: string | null; lang: RequestLang; s: RequestStrings }) {
  const { isAuthenticated } = useAuth();
  const { signIn } = useSignInPrompt();
  const toast = useToast();
  const inFlight = useRef(new Set<string>());
  const doors = files.filter((f) => f.kind === 'model' && (f.access === 'preview' || f.access === 'download') && f.id !== skip);
  if (!doors.length) return null;
  const view = async (f: PageFile) => {
    if (!isAuthenticated) {
      signIn();
      return;
    }
    if (inFlight.current.has(f.id)) return;
    inFlight.current.add(f.id);
    try {
      const t = await printApi.viewerToken(requestId, f.id);
      window.open(t.url && t.url.startsWith('/') ? t.url : viewerHref(t.token), '_blank', 'noopener');
    } catch (e) {
      toast.error(apiRefusal(e, lang, s.couldNotOpenViewer));
    } finally {
      inFlight.current.delete(f.id);
    }
  };
  return (
    <ul className="mt-2 flex flex-wrap gap-2" data-request-model-doors>
      {doors.map((f) => (
        <li key={f.id} className="max-w-full">
          <Button variant="secondary" size="sm" icon={<Box aria-hidden="true" className="h-4 w-4" />} onClick={() => view(f)} className="max-w-full" data-request-view3d={f.id}>
            <bdi className="truncate">{fill(s.view3dOf, { name: f.file_name })}</bdi>
          </Button>
        </li>
      ))}
    </ul>
  );
}

/**
 * A VISITOR READING SOMEONE'S REQUEST — signed out, or signed in without a
 * store. It says what they CAN do: ask for something like it, or (to print
 * for others) open a store. (Review of Levo Community, 2026-09-28.)
 */
function OnlookerCard({ me, onNewRequest }: { me: MerchantMe | null; onNewRequest?: () => void }) {
  const s = useRequestStrings();
  const { user } = useAuth();
  const { loc } = useLanguage();
  return (
    <div className="lv-surface space-y-3 p-4" data-request-onlooker>
      <div>
        <p className="text-[13.5px] font-semibold text-text-primary">{s.wantLikeThis}</p>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-secondary">{s.askYourself}</p>
        {onNewRequest && (
          <Button variant="primary" size="sm" className="mt-2.5" icon={<Plus aria-hidden="true" className="h-4 w-4" />} onClick={onNewRequest} data-request-onlooker-new>
            {user ? s.askLikeIt : s.signInAndAsk}
          </Button>
        )}
      </div>
      <div className="border-t border-border-subtle pt-3">
        <p className="text-[12.5px] leading-relaxed text-text-secondary">{s.printForOthers}</p>
        {/* Every way to selling starts at the merchant application — never a
            PLUS page before it (owner decision C3). /merchant/start signs a
            visitor in first and sends an approved store owner on to the store. */}
        <a
          href="/merchant/start"
          className="mt-1 inline-flex min-h-11 items-center rounded text-[12.5px] font-semibold text-text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          data-request-onlooker-store
        >
          {user && (me?.store || me?.approved === true) ? s.openYourStore : applicationCta(user ? me?.application : null, loc)}
        </a>
      </div>
    </div>
  );
}

function PageSkeleton() {
  const s = useRequestStrings();
  return (
    <SkeletonGroup label={s.loadingRequest} className="space-y-4 pt-4">
      <Skeleton className="h-6 w-3/4" />
      <Skeleton className="h-3 w-1/3" />
      <Skeleton className="h-2 w-full" />
      <Skeleton className="h-24 w-full rounded-2xl" />
      <Skeleton className="h-40 w-full rounded-2xl" />
    </SkeletonGroup>
  );
}
