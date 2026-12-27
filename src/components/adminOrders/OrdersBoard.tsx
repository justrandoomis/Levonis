/**
 * ===========================================================================
 *  THE ADMIN ORDER BOARD — «أريد ترتيب إدارة الطلبات في اللوحة الإدارة بشكل
 *  أفضل وأكثر تنسيقا»
 * ===========================================================================
 * «أكثر تنسيقا» is BETTER ORGANISED, not more controls. That sentence is the
 * whole design brief, and it is the one to check every addition against.
 *
 * FOUR THINGS, NOT A FILTER PANEL:
 *
 *   1. ONE HEADER LINE of counts, as text — «اليوم ٦ · غدًا ٣ · متأخر ١».
 *      Overdue is the only thing on this screen allowed to be red. If
 *      everything is coloured, nothing is urgent.
 *   2. ONE SEARCH BOX, debounced, whose result is labelled with the reading
 *      the server chose (see OrderSearchField).
 *   3. ONE ROW OF THREE CONTROLS. Two dimensions are real here — WHEN a box
 *      goes out and WHAT KIND of order it is — but only ONE of them is a
 *      control, because the WHEN dimension is answered by the shape of the
 *      list itself.
 *   4. THE LIST, GROUPED BY DAY with sticky headers. No click is needed for
 *      the question the owner asks every morning.
 *
 * THE ARCHIVE («المكتملة») IS NOT A DAY LIST (DECISIONS row 323): one list by
 * when each order was delivered or cancelled — «الأحدث أولًا», or «الأقدم
 * أولًا» on its own switch — each row saying «سُلّم …» / «أُلغي …», and a
 * header line of the half shown and its total. A finished order has no day
 * left to be late on. AN ORDER- OR PHONE-NUMBER LOOKUP IS ONE LIST TOO, from
 * either half — «نتائج البحث N», no day groups and no «متأخر» count — because
 * it may find a customer's delivered and cancelled orders beside a live one
 * (the review of row 323). What an answer draws is OrdersBoardList.tsx's, from
 * the answer alone; this file keeps the state, the requests and the controls.
 *
 * WHAT REPLACED WHAT. Seven status chips bound to one `statusFilter`, plus a
 * per-row status dropdown, plus a phone card and an 820px table that both
 * identified the customer by their EMAIL. The chips are two selects and a
 * switch; the dropdown moved into the modal's stage panel, which is already
 * the authority; the email is the delivery name and governorate, which were
 * already on the payload.
 *
 * ---------------------------------------------------------------------------
 *  THE JOURNEYS ARE THE «النوع» SELECT, AND «الكل» IS ONE OF THEM
 * ---------------------------------------------------------------------------
 * «فصلها في الطلبات المسبقة» — a container forty days out is a different kind
 * of waiting from a box that has to go out this morning, and interleaving them
 * by day is what made the old board useless. On the server that separation is
 * a SCOPE (`open` is direct-only, `preorder` is everything else), so each
 * option here maps to exactly one (scope, type) pair:
 *
 *      مباشر  → scope=open                          جوي  → preorder + air
 *      بحري   → scope=preorder, type=preorder_sea   بري  → preorder + land
 *      الكل   → scope=all (work list) / NO `type` at all (archive)
 *
 * «الكل» WAS ADDED, AND WHAT THIS NOTE USED TO REJECT IS STILL REJECTED.
 * The option this file refused was an aggregate spelled `scope=preorder`: the
 * archive reaches delivered and cancelled orders through `scope=delivered` /
 * `scope=cancelled`, where the journey can only be expressed as `type`, and
 * `type` has no value meaning "any pre-order" — so that spelling would have
 * worked in the work list and silently shown direct orders in the archive.
 * «الكل» is a different thing and it is honest in BOTH halves, because in both
 * it is an ABSENCE rather than a value: in the work list it is `scope=all`,
 * whose WHERE is the partial index's own and carries no `shipping_type` clause
 * at all; in the archive it is simply no `type` parameter. There is no
 * combination in which it can name the wrong population. The owner asked for
 * it — «الكل» — and this is the spelling that can be given.
 *
 * ---------------------------------------------------------------------------
 *  THE NUMBER BESIDE EACH OPTION
 * ---------------------------------------------------------------------------
 * «عدد بجانب كل خيار». Both vectors come from the server's `options` block,
 * folded from one GROUP BY, and each honours the OTHER select while ignoring
 * its own — so the number beside the option currently chosen is the same
 * number as the board's total, and the other numbers answer "how many would I
 * get if I tapped this". A count computed from `orders` on this page would
 * answer neither: the page is thirty rows of a set that may be three hundred.
 *
 * `options` is NULL during a pierced lookup (an order number, a phone number),
 * and then no option carries a number. That is not a gap — a lookup has no
 * alternatives to count, and a stale number beside an option is worse than
 * none.
 *
 * ---------------------------------------------------------------------------
 *  EVERY DECISION IS THE SERVER'S
 * ---------------------------------------------------------------------------
 * The filter, the page, the day, the bucket and the reading of the search box
 * are all computed in `worker/routes/admin.ts`. This file renders them.
 *
 *  * NO CLIENT-SIDE RE-FILTERING. The page's own older comment already argues
 *    it — «Filtering a page client-side hid every matching order that happened
 *    to fall on another page» — and for the SEARCH it is worse than a hidden
 *    row: the server folds Arabic orthography on both sides, so «احمد» finds
 *    «أحمد علي», and a `.toLowerCase().includes()` laid on top would hide
 *    exactly the rows the feature was built to find.
 *  * NO BUCKET DERIVED FROM A DATE. Between 00:00 and 03:00 Baghdad a
 *    UTC-derived "today" is still yesterday — precisely the early-morning
 *    shift when the delivery runs are planned.
 *  * NO `new Date(day)`. `new Date('2026-09-23')` is UTC midnight, which a
 *    browser west of Baghdad renders as the 22nd. The server sends the label.
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createKeyedQueue } from '../../lib/keyedQueue';
import { Archive, RefreshCw, Tag } from 'lucide-react';
import { loc as locOutside, useLanguage } from '../../LanguageContext';
import {
  api,
  ApiError,
  type AdminOrderRow,
  type AdminOrdersResponse,
  type OrderServiceFilter,
  type OrderStatus,
} from '../../lib/api';
import OrderDetailModal from './OrderDetailModal';
import CourierReceiptMatch from './CourierReceiptMatch';
import { confirmPickup, pickupReceiptMessage } from './cashHandoff';
import OrderBoardRow from './OrderBoardRow';
import OrderSearchField from './OrderSearchField';
import { countText } from './OrderBoardBadges';
import { ARCHIVE_SCOPES, readArchiveSort, saveArchiveSort, type ArchiveScope, type ArchiveSort } from './archiveSort';
import { ArchiveSortSwitch, BoardHeaderLine, BoardNote, BoardTrays } from './OrdersBoardList';
import { apiRefusal, refusalText } from '../../lib/refusalStrings';
import { estimateRefusalText } from '../../../packages/contracts/src/priceEstimates';
import { gateRefusalOf } from './serials/SerialGateRefusal';

/** Unchanged from the board this replaces: thirty rows and their items in two
 *  queries, rather than two hundred rows and two hundred and one. */
const PAGE_SIZE = 30;
const WarehouseSale = lazy(() => import('./WarehouseSale'));

/** The four journeys, as the server's `type` values, plus «الكل» — which is
 *  the ABSENCE of a journey rather than one of them. See the header note. */
type Journey = 'all' | 'prepare' | 'direct' | 'preorder_air' | 'preorder_sea' | 'preorder_land';

/**
 * ONE WORD EACH, AND THE SEPARATION CARRIED BY AN `<optgroup>`.
 *
 * «مسبق — جوي» would not fit a third of a 390px row, and a select clips its
 * own text without saying so. The three transports therefore sit under a
 * group heading — «الطلبات المسبقة», the owner's own words — which shows when
 * the list is open and costs nothing when it is closed. The four words are
 * also exactly the four badges a row carries, so the control and the rows
 * name the same things the same way.
 */
const PREORDER_JOURNEYS: Array<{ id: Journey; ar: string; en: string; ckb: string }> = [
  { id: 'preorder_air', ar: 'جوي', en: 'Air', ckb: 'ئاسمانی' },
  { id: 'preorder_sea', ar: 'بحري', en: 'Sea', ckb: 'دەریایی' },
  { id: 'preorder_land', ar: 'بري', en: 'Land', ckb: 'وشکانی' },
];

/** What a live order can be. `delivered` and `cancelled` are the ARCHIVE —
 *  «الطلبات الملغية والطلبات التي تم توصيلها يتم عزلها» — so they are not
 *  offered here; the switch beside this select reaches them. */
const OPEN_STATUSES: Array<{ id: OrderStatus; ar: string; en: string; ckb: string }> = [
  { id: 'pending', ar: 'قيد الانتظار', en: 'Pending', ckb: 'چاوەڕوان' },
  { id: 'confirmed', ar: 'مؤكد', en: 'Confirmed', ckb: 'پشتڕاستکراو' },
  { id: 'processing', ar: 'قيد التجهيز', en: 'Processing', ckb: 'ئامادەکردن' },
  { id: 'shipped', ar: 'تم الشحن', en: 'Shipped', ckb: 'نێردرا' },
];

/*
 * The day groups («اليوم / غدًا / هذا الأسبوع / لاحقًا / بلا موعد»), the header
 * line, the note and the archive's switch are drawn from the answer in
 * OrdersBoardList.tsx; the archive's two halves (ARCHIVE_SCOPES) are
 * archiveSort.ts's.
 */

/**
 * The board's answer since migration 0218 (worker/routes/admin.ts): the
 * «بانتظار تأكيد السعر» filter's state and its board-wide count. (Each row's
 * `price_estimate_open` is read by the row's price badge, `EstimateBoardRow`.)
 * An older server sends neither, and the filter then never shows — absence
 * reads as "no such order".
 */
type BoardResponse = AdminOrdersResponse & {
  can_sell_pos?: boolean;
  price_estimate?: boolean;
  price_estimate_count?: number;
};

export default function OrdersBoard({ pendingOnly = false }: { pendingOnly?: boolean }) {
  const { loc, lang } = useLanguage();
  const latin = lang === 'en';

  const [data, setData] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * «مباشر» IS STILL THE DEFAULT, AND «الكل» IS AN OPTION, NOT THE OPENING
   * SCREEN. «فصلها في الطلبات المسبقة» is a decision about what the board
   * shows when nobody has asked for anything: a container forty days out
   * interleaved by day among this morning's boxes is what made the old board
   * useless, and adding an «الكل» option must not quietly restore that as the
   * first thing an owner sees every morning. The number beside «الكل» says
   * how much is behind it, which is what makes one tap enough.
   */
  // The overview's pending count covers direct orders and pre-orders together.
  const [journey, setJourney] = useState<Journey>(pendingOnly ? 'all' : 'direct');
  /** The one-tap move in flight, so the row can spin and nothing double-fires. */
  /**
   * THE ORDERS BEING MOVED RIGHT NOW (owner, 2026-12-01: «do confirm on
   * multiple button, no need to reply before go to another», DECISIONS row
   * 377). Each row moves on its own: a tap never waits for another order's
   * answer, and only the tapped row shows its spinner. The ref is the truth
   * (a second tap in the same frame reads it), the state draws the spinners.
   */
  const [advancing, setAdvancing] = useState<ReadonlySet<string>>(() => new Set());
  const advancingRef = useRef<Set<string>>(new Set());
  /** Moves of ONE order are sent strictly one after another, in tap order. */
  const orderQueue = useRef(createKeyedQueue());
  /** Only the newest board read may draw: an older, slower answer is dropped. */
  const loadSeq = useRef(0);
  const [status, setStatus] = useState<'' | OrderStatus>(pendingOnly ? 'pending' : '');
  const [archive, setArchive] = useState(false);
  const [selling, setSelling] = useState(false);
  // The search box owns its draft. Remount only for a newly completed sale.
  const [saleLookup, setSaleLookup] = useState('');
  const [channel, setChannel] = useState<'' | 'web' | 'pos'>('');
  /** «بانتظار موافقة الزبون على السعر» (0140) — narrows whatever else is chosen. */
  const [priceHold, setPriceHold] = useState(false);
  /**
   * «بانتظار تأكيد السعر» (0218) — orders whose estimated lines wait for their
   * final price, the work only a financial admin can clear. Narrows whatever
   * else is chosen, like the hold; the live board only (an archived order has
   * no line left waiting — a cancel voids them).
   */
  const [priceEstimate, setPriceEstimate] = useState(false);
  /**
   * «خدمات الطابعة» (row 364) — ONE service filter at a time: orders with a serviced printer, an inspection
   * to do, a store pickup, Levo Care, a session to schedule, a membership waiting. Narrows whatever else is
   * chosen; «أكاديمية للجدولة» alone also lists delivered orders (the session is arranged after delivery).
   */
  const [service, setService] = useState<'' | OrderServiceFilter>('');
  const [archiveScope, setArchiveScope] = useState<ArchiveScope>('delivered');
  /**
   * «الأحدث أولًا / الأقدم أولًا» (row 323) — the archive's order, by when each
   * order was delivered or cancelled. Newest first unless this browser chose
   * otherwise; remembered per browser as a convenience only (archiveSort.ts
   * reads and writes it inside try/catch).
   */
  const [archiveSort, setArchiveSort] = useState<ArchiveSort>(() => readArchiveSort());
  const chooseArchiveSort = (s: ArchiveSort) => {
    setArchiveSort(s);
    saveArchiveSort(s);
  };
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);

  // «🔗 فتح في لوحة الإدارة» on the Telegram order message lands here as
  // `/admin?tab=orders&order=<id>` and opens that order straight away — the
  // admin tapped a button about ONE order, not a request to browse the board.
  const [openOrderId, setOpenOrderId] = useState<string | null>(() => {
    try {
      const id = new URLSearchParams(window.location.search).get('order') ?? '';
      return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  });
  // …once. The parameter is taken off the address after it has been read, so
  // coming back to this tab later opens the board, not that order again.
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('order')) return;
      url.searchParams.delete('order');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* no history API — the modal still opened */
    }
  }, []);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadOrders = useCallback(async (keepMessages = false) => {
    const seq = ++loadSeq.current;
    setLoading(true);
    if (!keepMessages) setError(null);
    /**
     * `lang` IS SENT, AND IT IS NOT DECORATION. Three strings on this payload
     * are rendered by the SERVER — `due_label` («اليوم» / «الأربعاء ٢٣ أيلول»),
     * `prepare_label` (the day to pack it, row 322) and `quick_next.label`
     * (the stage the button moves to) — and `langOf` reads
     * exactly this parameter, defaulting to Arabic. Without it an English or
     * Sorani admin gets an otherwise-translated board with two Arabic strings
     * in the middle of it, one of them on a button that changes an order.
     */
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE), lang });
    if (archive) {
      // In the archive the scope is the STATE, so the journey has to be sent
      // as `type` — it is no longer implied by the scope the way `open` implies
      // direct. «الكل» sends NO `type`, which is the one spelling of "any
      // journey" this half understands; see the header note.
      params.set('scope', archiveScope);
      if (journey !== 'all' && journey !== 'prepare') params.set('type', journey);
      // When each order was finished, newest or oldest first — the archive only.
      params.set('sort', archiveSort);
    } else if (journey === 'prepare') {
      // «يجب تجهيزها» — direct orders from «تم تأكيد الطلب» until they leave,
      // and pre-orders in «جارٍ تجهيز التوصيل المحلي». Its own server scope
      // (worker/routes/admin.ts PREPARE_WHERE_SQL), not a client filter.
      params.set('scope', 'prepare');
      if (status) params.set('status', status);
    } else if (journey === 'all') {
      // The live set with no `shipping_type` clause at all — the partial
      // index's own WHERE, and the cheapest of the three live scopes.
      params.set('scope', 'all');
      if (status) params.set('status', status);
    } else if (journey === 'direct') {
      // AND NOT `type=direct` BESIDE IT. `scope=open` already restricts to
      // direct orders through a clause written to match `idx_orders_board_open`
      // character for character; adding an indexable equality on
      // `shipping_type` makes the planner prefer `idx_orders_shipping_type` and
      // abandon that partial index, which widens the scan from "open orders" to
      // "every direct order ever placed" with EXPLAIN still reading healthy
      // (worker/routes/admin.ts, migration 0094).
      params.set('scope', 'open');
      if (status) params.set('status', status);
    } else {
      params.set('scope', 'preorder');
      params.set('type', journey);
      if (status) params.set('status', status);
    }
    if (query) params.set('q', query);
    if (channel) params.set('sales_channel', channel);
    if (priceHold && !archive) params.set('price_hold', '1');
    if (priceEstimate && !archive) params.set('price_estimate', '1');
    if (service) params.set('service', service);
    try {
      const answer = await api.get<BoardResponse>(`/api/admin/orders?${params}`);
      if (seq === loadSeq.current) setData(answer);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      // The STANDALONE `loc`, which LanguageContext documents for exactly this:
      // the context's own is a fresh closure on every provider render, and a
      // fetch callback that depends on it re-fires whenever anything above this
      // panel re-renders.
      setError(e instanceof ApiError ? e.message : locOutside('تعذّر تحميل الطلبات', 'Failed to load orders', 'داواکارییەکان بار نەبوون'));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [archive, archiveScope, archiveSort, journey, status, query, page, lang, priceHold, priceEstimate, service, channel]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  /**
   * EVERY CONTROL RESETS THE PAGE, and the search box most of all. Narrowing a
   * board from page 4 asks the server for rows 90-120 of a result set that now
   * has eleven rows in it, and an admin who just typed a customer's name lands
   * on an empty screen for a search that matched.
   */
  const commitSearch = useCallback((q: string) => {
    setQuery(q);
    setPage(0);
  }, []);

  const orders = data?.orders ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  /**
   * «مباشر ٦» — the option and what tapping it would return.
   *
   * A MISSING NUMBER IS NO NUMBER, not a zero. `options` is null during a
   * pierced lookup, and writing «مباشر ٠» there would be a claim about the
   * board that the server explicitly declined to make.
   */
  const opt = (label: string, n: number | undefined): string =>
    n === undefined ? label : `${label} ${countText(n, latin)}`;
  const typeOpts = data?.options?.type;
  const statusOpts = data?.options?.status;

  /**
   * ONE TAP FORWARD, and the move is the SERVER'S — `order.quick_next.stage`,
   * through the same `PATCH /orders/:id/stage` door the modal's stage panel
   * uses. Not a status PATCH: the stage is the authority for what the customer
   * is told, and the two doors must not be able to say different things about
   * the same order.
   *
   * THE SERVER'S REFUSAL IS SHOWN VERBATIM. A Gini receipt that was never
   * scanned, an offer allowance already spent, a stage somebody else moved
   * while this board was open — each has its own sentence, and «تعذّر» in
   * place of any of them sends an admin hunting the wrong problem.
   */
  const advance = (order: AdminOrderRow) => {
    const next = order.quick_next;
    if (!next || advancingRef.current.has(order.id)) return;
    if (!confirmPickup(next.stage, pickupReceiptMessage(order, loc))) return;
    advancingRef.current.add(order.id);
    setAdvancing(new Set(advancingRef.current));
    setError(null);
    setNotice(null);
    const run = async () => {
      try {
        await api.patch(`/api/admin/orders/${order.id}/stage`, { stage: next.stage });
        setNotice(loc(`تم النقل إلى: ${next.label}`, `Moved to: ${next.label}`, `گوازرایەوە بۆ: ${next.label}`));
      } catch (e) {
        // §19 (0178): the serial gate's refusal reads in the admin's language
        // and says how many units still need a serial; the order's own window
        // names them and leads to each one. With several moves in flight the
        // refusal names ITS order, so it is never read as another row's.
        const l = lang === 'en' || lang === 'ckb' ? lang : 'ar';
        const gate = gateRefusalOf(e);
        let text: string;
        if (gate) {
          const n = gate.missing.length;
          text = `${refusalText('SERIALS_REQUIRED', l, e instanceof Error ? e.message : '')}${n ? ` (${n})` : ''}`;
        } else {
          // An estimate gate's refusal (0218: PRICE_ESTIMATE_UNCONFIRMED …) reads in the
          // admin's language from the contract; the shop's table covers the rest.
          text =
            e instanceof ApiError
              ? (estimateRefusalText(e, l) ?? apiRefusal(e, l, e.message))
              : loc('تعذّر تحديث الحالة', 'Failed to update the status', 'دۆخ نوێ نەکرایەوە');
        }
        setError(`#${order.id}: ${text}`);
      } finally {
        advancingRef.current.delete(order.id);
        setAdvancing(new Set(advancingRef.current));
        // ONE quiet re-read when the last move lands, not one per tap: the
        // board keeps answering taps while the server catches up.
        if (advancingRef.current.size === 0) void loadOrders(true);
      }
    };
    void orderQueue.current.run(order.id, run);
  };

  const deleteCancelled = async (order: AdminOrderRow) => {
    if (order.status !== 'cancelled' || deletingId) return;
    const ok = window.confirm(
      loc(
        `حذف الطلب ${order.id} نهائياً من قاعدة البيانات؟ لا يمكن التراجع عن هذا الإجراء.`,
        `Permanently delete order ${order.id} from the database? This cannot be undone.`,
        `داواکاری ${order.id} بۆ هەمیشە لە بنکەدراوە بسڕێتەوە؟ ئەمە ناگەڕێتەوە.`
      )
    );
    if (!ok) return;
    setDeletingId(order.id);
    setNotice(null);
    try {
      await api.delete(`/api/admin/orders/${order.id}`);
      setNotice(loc('حُذف الطلب نهائياً من قاعدة البيانات.', 'Order permanently deleted.', 'داواکاری بۆ هەمیشە سڕایەوە.'));
      await loadOrders();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : loc('تعذّر حذف الطلب', 'Failed to delete order', 'سڕینەوە سەرکەوتوو نەبوو'));
    } finally {
      setDeletingId(null);
    }
  };

  /** One row, the same in the day groups and in the one list of the archive or a lookup (`flat`). */
  const rowOf = (o: AdminOrderRow, flat: boolean) => (
    <OrderBoardRow
      key={o.id}
      order={o}
      loc={loc}
      onOpen={setOpenOrderId}
      onDelete={deleteCancelled}
      onAdvance={advance}
      advancing={advancing.has(o.id)}
      deleting={deletingId === o.id}
      latin={latin}
      flat={flat}
    />
  );

  return (
    <div className="space-y-4 min-w-0">
      {/* ------------------------------------------------- 1. THE HEADER LINE */}
      <div className="flex items-start justify-between gap-3 min-w-0">
        <div className="min-w-0">
          <h2 className="text-lg leading-tight font-black text-text-primary">
            {loc('الطلبات', 'Orders', 'داواکارییەکان')}
          </h2>
          {/* «اليوم ٦ · غدًا ٣ · متأخر ١» over the day groups; the half and its
              total in the archive; «نتائج البحث N» for a lookup — and the note
              over the day groups only. Drawn from the answer alone. */}
          <BoardHeaderLine data={data} loc={loc} latin={latin} pages={pages} />
          <BoardNote data={data} loc={loc} />
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Stickers for the orders not yet dispatched. "New" is decided on
              the SERVER (stage received or confirmed) — printing a sticker for
              a parcel already on a motorbike is how the same order goes out
              twice. */}
          <a
            href="/api/admin/labels?print=1"
            target="_blank"
            rel="noopener noreferrer"
            data-print-new-labels
            className="lv-button lv-button-secondary lv-button-sm press-scale"
            title={loc('طباعة ستيكرات الطلبات الجديدة', 'Print labels for new orders', 'چاپکردنی ستیکەری داواکارییە نوێیەکان')}
          >
            <Tag className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">{loc('ستيكرات الجديدة', 'New labels', 'ستیکەرە نوێیەکان')}</span>
          </a>
          <button
            type="button"
            onClick={() => void loadOrders()}
            aria-label={loc('تحديث', 'Refresh', 'نوێکردنەوە')}
            title={loc('تحديث', 'Refresh', 'نوێکردنەوە')}
            className="lv-button lv-button-secondary press-scale w-11 px-0"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden />
          </button>
        </div>
      </div>

      {data?.can_sell_pos === true && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" data-warehouse-sale className="lv-button lv-button-primary press-scale" onClick={() => setSelling(true)}>
            ＋ {loc('بيع من المخزن', 'Warehouse sale', 'فرۆشتن لە کۆگا')}
          </button>
          <select className="lv-input min-w-0" style={{ width: 'auto', maxWidth: '100%' }}
            aria-label={loc('مصدر البيع', 'Sales channel', 'سەرچاوەی فرۆشتن')}
            value={channel} onChange={event => {
              const value = event.target.value;
              setChannel(value === 'web' || value === 'pos' ? value : '');
              setPage(0);
              if (value === 'pos') {
                setArchive(true);
                setArchiveScope('delivered');
                setJourney('all');
                setService('');
              }
            }}>
            <option value="">{loc('كل المصادر', 'All sources', 'هەموو سەرچاوەکان')}</option>
            <option value="web">{loc('الموقع', 'Website', 'ماڵپەڕ')}</option>
            <option value="pos">{loc('المخزن', 'Warehouse', 'کۆگا')}</option>
          </select>
        </div>
      )}
      {selling && (
        <Suspense fallback={<p role="status">{loc('جارٍ فتح البيع…', 'Opening till…', 'فرۆشتن دەکرێتەوە…')}</p>}>
          <WarehouseSale onClose={() => setSelling(false)}
            onSaved={id => {
              setChannel('');
              setService('');
              setPriceHold(false);
              setPriceEstimate(false);
              setArchive(true);
              setArchiveScope('delivered');
              setJourney('all');
              setSaleLookup(id);
              commitSearch(id);
            }}
            onOpenOrder={id => { setSelling(false); setOpenOrderId(id); }} />
        </Suspense>
      )}

      {/* ---------------------------------------------------- 2. THE ONE BOX */}
      <OrderSearchField
        key={saleLookup}
        value={query}
        onCommit={commitSearch}
        kind={data?.search_kind ?? 'none'}
        search={data?.search ?? null}
        lang={lang}
        loc={loc}
      />

      {/* --------------------------------------------- 3. THE THREE CONTROLS */}
      {/* `auto` for the switch and `minmax(0, 1fr)` for the two selects: the
          switch's label is short and fixed, and giving the rest to the selects
          is what keeps «قيد الانتظار» readable in a third of a 390px row. The
          `minmax(0, …)` is what stops a select's intrinsic width from pushing
          the row wider than the screen. */}
      <div data-order-filters className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 min-w-0">
        <select
          className="lv-input min-w-0 px-2 text-[14px] leading-[1.4] font-bold"
          data-order-filter="type"
          value={journey}
          onChange={(e) => {
            setJourney(e.target.value as Journey);
            setPage(0);
          }}
          aria-label={loc('نوع الطلب', 'Order type', 'جۆری داواکاری')}
        >
          <option value="all">{opt(loc('الكل', 'All', 'هەموو'), typeOpts?.all)}</option>
          {/* «يجب تجهيزها» — every box to pack now, direct or pre-order. The
              archive has nothing left to prepare, so it is offered live only. */}
          {!archive && (
            <option value="prepare">{opt(loc('يجب تجهيزها', 'To prepare', 'بۆ ئامادەکردن'), typeOpts?.prepare)}</option>
          )}
          <option value="direct">{opt(loc('مباشر', 'Direct', 'ڕاستەوخۆ'), typeOpts?.direct)}</option>
          <optgroup label={loc('الطلبات المسبقة', 'Pre-orders', 'داواکارییە پێشوەختەکان')}>
            {PREORDER_JOURNEYS.map((j) => (
              <option key={j.id} value={j.id}>
                {opt(loc(j.ar, j.en, j.ckb), typeOpts?.[j.id])}
              </option>
            ))}
          </optgroup>
        </select>

        <select
          className="lv-input min-w-0 px-2 text-[14px] leading-[1.4] font-bold"
          data-order-filter="status"
          value={archive ? archiveScope : status}
          onChange={(e) => {
            if (archive) setArchiveScope(e.target.value as ArchiveScope);
            else setStatus(e.target.value as '' | OrderStatus);
            setPage(0);
          }}
          aria-label={loc('حالة الطلب', 'Order status', 'دۆخی داواکاری')}
        >
          {/* The archive IS a state, so inside it this select chooses WHICH
              completed state rather than offering live ones that cannot
              co-exist with it. */}
          {archive ? (
            ARCHIVE_SCOPES.map((s) => (
              <option key={s.id} value={s.id}>
                {opt(loc(s.ar, s.en, s.ckb), statusOpts?.[s.id])}
              </option>
            ))
          ) : (
            <>
              <option value="">{opt(loc('كل الحالات', 'Any status', 'هەموو دۆخەکان'), statusOpts?.any)}</option>
              {OPEN_STATUSES.map((s) => (
                <option key={s.id} value={s.id}>
                  {opt(loc(s.ar, s.en, s.ckb), statusOpts?.[s.id])}
                </option>
              ))}
            </>
          )}
        </select>

        {/* «كذلك الطلبات الملغية والطلبات التي تم توصيلها يتم عزلها» — isolated
            behind one switch rather than mixed into the day list. */}
        <button
          type="button"
          data-order-filter="archive"
          aria-pressed={archive}
          onClick={() => {
            setArchive((v) => !v);
            // «يجب تجهيزها» has no archive half; fall back to «الكل».
            if (!archive && journey === 'prepare') setJourney('all');
            setPage(0);
          }}
          className="lv-choice press-scale flex min-w-0 items-center justify-center gap-1.5 px-2 text-[13px] leading-[1.4] font-bold"
        >
          <Archive className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate">{loc('المكتملة', 'Completed', 'تەواوبووەکان')}</span>
        </button>
      </div>

      {/* «الأحدث أولًا / الأقدم أولًا» (owner, row 323) — the archive only, and
          not during an order- or phone-number lookup, whose results keep the
          work list's order. Its own row under the three controls, never a
          fourth inside theirs (the e2e pins that row at three). A choice starts
          again from the first page, like every control here. */}
      <ArchiveSortSwitch
        archive={archive}
        data={data}
        value={archiveSort}
        onChoose={(s) => {
          chooseArchiveSort(s);
          setPage(0);
        }}
        loc={loc}
      />

      {/* THE TWO PRICE HOLDS, side by side — each shown only while some order
          is held that way (or its filter is on), with the board-wide count:
            «بانتظار موافقة الزبون على السعر» (0140) — the customer decides;
            «بانتظار تأكيد السعر» (0218) — a financial admin settles estimated
            lines; until then the order cannot leave «تم استلام الطلب».
          The second is ABSENCE-TOLERANT: an older server sends no count, and a
          database without 0218 counts none, so it simply never appears. */}
      {!archive && (priceHold || priceEstimate || (data?.price_hold_count ?? 0) > 0 || (data?.price_estimate_count ?? 0) > 0) && (
        <div data-order-price-filters className="flex flex-wrap gap-2 min-w-0">
          {(priceHold || (data?.price_hold_count ?? 0) > 0) && (
            <button
              type="button"
              data-order-filter="price-hold"
              aria-pressed={priceHold}
              onClick={() => {
                setPriceHold((v) => !v);
                setPage(0);
              }}
              className="lv-choice press-scale inline-flex min-h-[44px] items-center gap-2 px-3 text-[13px] leading-[1.4] font-bold"
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
              {loc('بانتظار موافقة الزبون على السعر', 'Waiting for the customer to approve a price', 'چاوەڕێی پەسەندکردنی نرخ لەلایەن کڕیارەوە')}
              <span className="tabular-nums text-text-secondary">{countText(data?.price_hold_count ?? 0, latin)}</span>
            </button>
          )}
          {(priceEstimate || (data?.price_estimate_count ?? 0) > 0) && (
            <button
              type="button"
              data-order-filter="price-estimate"
              aria-pressed={priceEstimate}
              onClick={() => {
                setPriceEstimate((v) => !v);
                setPage(0);
              }}
              className="lv-choice press-scale inline-flex min-h-[44px] items-center gap-2 px-3 text-[13px] leading-[1.4] font-bold"
            >
              <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
              {loc('بانتظار تأكيد السعر', 'Awaiting price confirmation', 'چاوەڕێی پشتڕاستکردنەوەی نرخ')}
              <span className="tabular-nums text-text-secondary">{countText(data?.price_estimate_count ?? 0, latin)}</span>
            </button>
          )}
        </div>
      )}

      {/* «خدمات الطابعة» (row 364): one filter at a time. The three that WAIT ON STAFF carry their board-wide
          count and an amber dot; the other three are plain facts. The row is drawn once the store has sold a
          serviced printer at all (a count above zero, a row with a service badge) or a filter is on. */}
      {(service || (data?.orders ?? []).some((o) => o.service_flags) || Object.values(data?.service_counts ?? {}).some((n) => n > 0)) && (
        <div data-order-service-filters className="min-w-0">
          <p className="mb-1.5 text-[12px] leading-[1.5] font-bold text-text-secondary">{loc('خدمات الطابعة', 'Printer services', 'خزمەتگوزارییەکانی پرینتەر')}</p>
          <div className="flex flex-wrap gap-2">
            {([
              ['inspection', loc('بانتظار الفحص', 'Awaiting inspection', 'چاوەڕێی پشکنین'), data?.service_counts?.inspection],
              ['academy', loc('أكاديمية للجدولة', 'Training to schedule', 'فێرکاری بۆ کات‌دانان'), data?.service_counts?.academy],
              ['membership_pending', loc('عضوية معلّقة', 'Membership pending', 'ئەندامێتیی هەڵپەسێردراو'), data?.service_counts?.membership_pending],
              ['printer_services', loc('فيها خدمات طابعة', 'With printer services', 'خزمەتگوزاریی پرینتەری تێدایە'), undefined],
              ['pickup', loc('استلام من المخزن', 'Store pickup', 'وەرگرتن لە کۆگا'), undefined],
              ['care', loc('ليفو كير', 'Levo Care', 'لیڤۆ کێر'), undefined],
            ] as const).map(([id, label, count]) =>
              // A work filter with nothing waiting is not offered (unless it is the one in force).
              count === 0 && service !== id ? null : (
                <button
                  key={id}
                  type="button"
                  data-order-filter={`service-${id}`}
                  aria-pressed={service === id}
                  onClick={() => {
                    setService((v) => (v === id ? '' : id));
                    setPage(0);
                  }}
                  className="lv-choice press-scale inline-flex min-h-[44px] items-center gap-2 px-3 text-[13px] leading-[1.4] font-bold"
                >
                  {typeof count === 'number' ? <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden /> : null}
                  {label}
                  {typeof count === 'number' ? <span className="tabular-nums text-text-secondary">{countText(count, latin)}</span> : null}
                </button>
              )
            )}
          </div>
          {service === 'academy' && (
            <p className="mt-1.5 text-[12px] leading-[1.5] text-text-muted">
              {loc(
                'تشمل الطلبات المسلَّمة: الدورة تُجدول بعد وصول الطابعة.',
                'Includes delivered orders: the session is arranged after the printer arrives.',
                'داواکارییە گەیەنراوەکانیش دەگرێتەوە: خولەکە دوای گەیشتنی پرینتەرەکە کاتی بۆ دادەنرێت.'
              )}
            </p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="lv-alert lv-alert-danger text-[13px] leading-[1.6] text-text-primary">
          {error}
        </p>
      )}
      {notice && (
        <p className="lv-alert lv-alert-warning text-[13px] leading-[1.6] text-text-primary">{notice}</p>
      )}

      {/* ------------------------------------------------- 4. THE LIST — one
          tray per day on the live board; one tray in the server's order for
          the archive and for a lookup (OrdersBoardList.tsx). */}
      {archive && archiveScope === 'delivered' && !loading && !error && <CourierReceiptMatch orders={orders} />}
      <BoardTrays data={data} loc={loc} latin={latin} rowOf={rowOf} />

      {orders.length === 0 && (
        <p className="py-12 text-center text-[14px] leading-[1.6] font-medium text-text-muted">
          {loading
            ? loc('جارٍ التحميل...', 'Loading...', 'بار دەبێت...')
            : loc('لا توجد طلبات', 'No orders found', 'هیچ داواکارییەک نییە')}
        </p>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            data-orders-prev
            disabled={page === 0 || loading}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="lv-button lv-button-secondary lv-button-sm press-scale"
          >
            {loc('السابق', 'Previous', 'پێشوو')}
          </button>
          <span className="text-[12px] leading-[1.5] tabular-nums text-text-muted">
            {countText(page + 1, latin)} / {countText(pages, latin)} · {countText(total, latin)}{' '}
            {loc('طلب', 'orders', 'داواکاری')}
          </span>
          <button
            type="button"
            data-orders-next
            disabled={page + 1 >= pages || loading}
            onClick={() => setPage((p) => p + 1)}
            className="lv-button lv-button-secondary lv-button-sm press-scale"
          >
            {loc('التالي', 'Next', 'دواتر')}
          </button>
        </div>
      )}

      {openOrderId && (
        <OrderDetailModal
          orderId={openOrderId}
          onClose={() => {
            setOpenOrderId(null);
            // A stage or a status may have changed inside the modal, and a
            // stale row is worse than a second of loading.
            loadOrders();
          }}
        />
      )}
    </div>
  );
}
