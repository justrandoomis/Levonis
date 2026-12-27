/**
 * ONE ORDER, AS THE PERSON PACKING THE BOX READS IT.
 *
 * The row this replaces identified the customer by `o.email || o.username ||
 * o.user_id` — an email address is the least useful thing to put in front of
 * someone packing a parcel, and the delivery NAME and GOVERNORATE were already
 * on the payload at zero extra cost (`orderPublic` returns the parsed address
 * snapshot). So the row leads with the person the parcel is FOR and where it
 * is going.
 *
 * A CARD AT EVERY WIDTH, NOT A TABLE THAT BECOMES ONE. The list above this row
 * has sticky day headers, and a sticky header inside an `overflow-x-auto`
 * table does not stick: the overflow container becomes the scrollport and the
 * header quietly stops sticking on the desktop breakpoint ONLY, which is the
 * breakpoint nobody re-checks after testing on a phone.
 *
 * ONE PRIMARY ACTION, AND ONE NAMED MOVE. The per-row status DROPDOWN that
 * used to sit here moved into the modal's stage panel, which is already the
 * authority for where an order is — the page's own history records the mis-tap
 * it caused («عند تحديث الطلب يظهر خيارين فقط») as a real incident. What the
 * owner then asked for is not that dropdown back: «زر سريع لتغيير الحالة»,
 * one tap to advance. The difference is the whole of why this is safe to put
 * back on the row:
 *
 *   * IT IS ONE DESTINATION, NOT A LIST. There is nothing to pick wrongly.
 *   * IT SAYS THE DESTINATION ON ITS FACE — «مؤكد», «جارٍ التجهيز للشحن
 *     الجوي» — in the customer's own stage wording, so the admin reads what
 *     will happen before tapping rather than after. The dropdown's incident
 *     was precisely that it showed the wrong options with no such label.
 *   * THE SERVER CHOSE IT. `order.quick_next` is the next stage on THIS
 *     order's path, decided in `worker/routes/admin.ts`; this file does not
 *     know what follows what, which is the rule the stage panel already keeps.
 *   * IT DISAPPEARS WHERE IT WOULD LIE. `quick_next` is null at the end of the
 *     path and for a cancelled order, and no button is drawn — never a
 *     disabled one, which reads as "this screen is broken" rather than "there
 *     is nowhere to go".
 *
 * IT IS NOT THE LOUDEST THING ON THE ROW. Thirty cream fills down a dark list
 * is the same mistake as a header of coloured chips — see the note on «تجهيز»
 * below, which this shares.
 */
import { Check, ChevronsRight, Loader2, ScanLine, Trash2 } from 'lucide-react';
import { formatIqd, type AdminOrderRow, type OrderStatus } from '../../lib/api';
import { SERIAL_STRINGS } from './serials/strings';
import { GOVERNORATE_LABELS } from '../../lib/governorates';
import { DayChip, DoneChip, OrderKindBadge, PriceHoldBadge, ProBadge, ServiceBadges, TypeBadge, countText, lateReasonOfRow } from './OrderBoardBadges';
import { DeliveryMethodBadge } from './deliveryMethod';
import { isFinished } from './archiveSort';

/**
 * «يظهر بشكل صغير سطر بجانب رقم الطلب المنتجات التي طلبها» — WHAT IS IN THE
 * BOX, ON ONE LINE, WITHOUT OPENING IT.
 *
 * The items were ALREADY on this payload: `GET /api/admin/orders` fetches every
 * page row's lines in one IN query and `orderPublic` maps them to
 * `{name, variant, qty}`. The row simply never read them, so the person packing
 * had to open every order to learn whether it was the printer or the spool.
 *
 * TOP-LEVEL LINES ONLY. A bundle is one line here — the thing the customer
 * bought — and its `bundle.components` are never spelled out: they are the
 * modal's detail, and four component names on a one-line summary would push
 * the thing actually sold off the edge of a phone. A mystery line prints the
 * name the admin projection already returns for it.
 *
 * The quantity is written in the digits of the language being read, the same
 * `countText` the header counts use, so «×٢» never sits beside Latin digits.
 *
 * A PRINTER'S KIT AND ADD-ONS ARE ITS OWN, NOT MORE LINES (DECISIONS row 364). They used to be flattened
 * into the list, so «طابعة ×1 · PLA ×2 · فوهة ×1» read as three things to find; they are one box:
 * «طابعة ×1 + معها: PLA ×2، فوهة ×1». The membership bought with the order is marked as one — it is
 * not packed — and a gift line says so. `loc` supplies the three words; without it (the older callers)
 * the marks are symbols only.
 */
export function itemsSummary(
  order: Pick<AdminOrderRow, 'items'>,
  latin: boolean,
  loc?: (ar: string, en: string, ckb?: string) => string
): string {
  const items = (Array.isArray(order.items) ? order.items : []).filter((it) => it && String(it.name ?? '').trim());
  const one = (it: (typeof items)[number]) => {
    const qty = Number(it.qty);
    const n = Number.isFinite(qty) && qty > 0 ? Math.trunc(qty) : 1;
    const variant = String(it.variant ?? '').trim();
    return `${String(it.name).trim()}${variant ? ` (${variant})` : ''} ×${countText(n, latin)}`;
  };
  const ids = new Set(items.map((it) => it.id));
  const parentOf = (it: (typeof items)[number]): string | null => {
    const p = it.kit?.printer_item_id ?? it.addon?.printer_item_id ?? null;
    return p && ids.has(p) ? p : null;
  };
  const withIt = loc ? loc('معها', 'with', 'لەگەڵی') : '+';
  const sep = latin ? ', ' : '، ';
  return items
    .filter((it) => !parentOf(it))
    .map((it) => {
      if (it.kind === 'membership' || it.line_kind === 'membership') return `${loc ? loc('عضوية', 'Membership', 'ئەندامێتی') : '◇'}: ${String(it.name).trim()}`;
      const attached = items.filter((x) => parentOf(x) === it.id);
      const text = `${it.is_gift ? '🎁 ' : ''}${one(it)}`;
      return attached.length ? `${text} + ${withIt}: ${attached.map(one).join(sep)}` : text;
    })
    .join(' · ');
}

const STATUS_TEXT: Record<OrderStatus, { ar: string; en: string; ckb: string }> = {
  pending: { ar: 'قيد الانتظار', en: 'Pending', ckb: 'چاوەڕوان' },
  confirmed: { ar: 'مؤكد', en: 'Confirmed', ckb: 'پشتڕاستکراو' },
  processing: { ar: 'قيد التجهيز', en: 'Processing', ckb: 'ئامادەکردن' },
  shipped: { ar: 'تم الشحن', en: 'Shipped', ckb: 'نێردرا' },
  delivered: { ar: 'تم التسليم', en: 'Delivered', ckb: 'گەیەنرا' },
  cancelled: { ar: 'ملغى', en: 'Cancelled', ckb: 'هەڵوەشێنرا' },
};

export function statusText(status: OrderStatus, loc: (ar: string, en: string, ckb?: string) => string): string {
  const entry = STATUS_TEXT[status];
  if (!entry) return status;
  return loc(entry.ar, entry.en, entry.ckb);
}

export default function OrderBoardRow({
  order,
  loc,
  onOpen,
  onDelete,
  onAdvance,
  advancing,
  deleting,
  latin = false,
  flat = false,
}: {
  order: AdminOrderRow;
  loc: (ar: string, en: string, ckb?: string) => string;
  onOpen: (id: string) => void;
  onDelete: (order: AdminOrderRow) => void;
  onAdvance: (order: AdminOrderRow) => void;
  advancing: boolean;
  deleting: boolean;
  /** English reads Latin digits; Arabic and Sorani read ٠-٩. */
  latin?: boolean;
  /** In a list with no day headers (a lookup's results): the row names its day to prepare itself. */
  flat?: boolean;
}) {
  const gov = order.address?.governorate ? GOVERNORATE_LABELS[order.address.governorate] : undefined;
  const govLabel = gov ? loc(gov.ar, gov.en, gov.ckb) : '';
  // The parcel's name, then the account holder's, then nothing — never the
  // email, which is what this row used to lead with.
  const fromWarehouse = 'sales_channel' in order && order.sales_channel === 'pos';
  const name = order.address?.name || order.customer_name || (fromWarehouse ? loc('زبون حضوري', 'Walk-in', 'کڕیاری ئامادە') : '');
  const items = itemsSummary(order, latin, loc);

  return (
    <article
      data-order-card={order.id}
      className="flex items-start gap-3 p-3 min-w-0"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* A finished order says when it was delivered or cancelled (row
              323) — never its delivery day, so never «متأخر». */}
          {isFinished(order.status) ? (
            <DoneChip status={order.status} label={order.done_label} loc={loc} />
          ) : (
            <DayChip
              label={order.due_label}
              bucket={order.due_bucket}
              postponed={!!order.delivery_day_changed_at}
              prepareLabel={order.prepare_label}
              lateReason={lateReasonOfRow(order)}
              flat={flat}
              loc={loc}
            />
          )}
          <ProBadge order={order} />
          <PriceHoldBadge order={order} loc={loc} />
          <OrderKindBadge order={order} loc={loc} />
          {fromWarehouse && <span className="text-[12px] font-bold text-text-secondary" data-pos-order>{loc('بيع من المخزن', 'Warehouse sale', 'فرۆشتن لە کۆگا')}</span>}
          <ServiceBadges order={order} loc={loc} />
        </div>

        <p className="truncate text-[14px] leading-[1.45] font-bold text-text-primary" dir="auto">
          {name || loc('بلا اسم', 'No name', 'بێ ناو')}
        </p>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-[1.5] text-text-secondary">
          {govLabel && <span>{govLabel}</span>}
          <TypeBadge type={order.shipping_type} loc={loc} />
          {/* Latin digits mean English here; Arabic and Sorani both read the
              method's Arabic title (it carries no Sorani one). */}
          <DeliveryMethodBadge method={order.delivery_method} lang={latin ? 'en' : 'ar'} />
          {/* The status is INFORMATION here, not a control, and it is not a
              seventh colour: if everything on the row is coloured, the one
              red thing on it stops meaning "late". */}
          <span className="text-text-muted">{statusText(order.status, loc)}</span>
        </div>

        <p className="truncate font-mono text-[11px] leading-[1.5] text-text-muted" dir="ltr">
          {order.id}
        </p>

        {/* The products, small and on one line. Truncated at the card's edge
            with the whole list in `title`, so a long order is still readable
            by hovering — and nothing at all is drawn for an order with no
            lines, rather than an empty row of height. */}
        {items && (
          <p
            data-order-items
            className="truncate text-[11px] leading-[1.5] text-text-muted"
            dir="auto"
            title={items}
          >
            {items}
          </p>
        )}
      </div>

      <div className="flex shrink-0 flex-col items-end gap-2">
        <p className="whitespace-nowrap text-[14px] leading-[1.45] font-bold tabular-nums text-text-primary" dir="ltr">
          {formatIqd(order.total_iqd)}
        </p>
        <div className="flex items-center gap-1.5">
          {/* Cancelled orders are kept for seven days
              (CANCELLED_ORDER_RETENTION_DAYS); this is the owner's deliberate
              override, and it only exists where it can apply. */}
          {order.status === 'cancelled' && (
            <button
              type="button"
              data-action="delete-order-permanently"
              data-order-id={order.id}
              disabled={deleting}
              onClick={() => onDelete(order)}
              className="lv-button lv-button-danger lv-button-sm press-scale w-11 px-0"
              title={loc('حذف نهائي من قاعدة البيانات', 'Delete permanently from the database', 'سڕینەوەی هەمیشەیی')}
              aria-label={loc('حذف الطلب نهائياً', 'Permanently delete order', 'سڕینەوەی هەمیشەیی')}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          )}
          {/*
            EXACTLY «تجهيز», and the label is load-bearing beyond this screen:
            scripts/e2e-order-stages.mjs matches this button by EXACT text
            because the status «قيد التجهيز» contains «تجهيز», and a loose
            match there picks a control that is not this one.

            A GHOST: ONE RAISED ACTION PER ROW (clay — raised means
            pressable, and a row of two raised buttons has no first one). It
            repeats on every row, and thirty raised fills down a list is the
            same mistake as a header of coloured chips: weight that marks
            everything marks nothing. The raised one is the quick move below,
            the row's actual next step; «تجهيز» opens the order, which the
            whole row also says.
          */}
          <button
            type="button"
            data-action="prepare"
            data-order-id={order.id}
            onClick={() => onOpen(order.id)}
            className="lv-button lv-button-ghost lv-button-sm press-scale"
          >
            {loc('تجهيز', 'Prepare', 'ئامادەکردن')}
          </button>
        </div>

        {/*
          «زر سريع لتغيير الحالة» — ONE TAP, AND IT NAMES WHERE IT GOES.

          ON ITS OWN LINE, not beside «تجهيز». The label is the customer's own
          stage wording and the longest of them is «جارٍ التجهيز للشحن الجوي»;
          squeezed into the action row it would either clip without saying so
          or push this whole column past the width of a 390px screen. Capped
          and truncated here, with the full sentence in `title` for the few
          that reach the cap.

          THE ICON IS DIRECTIONAL AND THE STYLESHEET TURNS IT. `ChevronsRight`
          inside an RTL row points the way the list reads; it is marked
          aria-hidden because the label already says everything.

          DASHED WHERE THE MOVE IS NOT NORMALLY OURS — the same mark the stage
          panel puts on a courier-owned or clock-owned move, so an admin can
          see that they are doing by hand what Al-Waseet or the sweep would
          otherwise do, and the title says so in words.
        */}
        {/* A price-held order does not move (0140) — the server would refuse
            with PRICE_APPROVAL_PENDING, so the button is not offered. */}
        {/*
          «الأرقام n/m» (serial scan, 0178; spec §5.5) — how many of the units
          on this order's shelf carry their serial. It opens the order, where
          each unit has its slot. When the owner's §19 gate would refuse the
          one-tap move below, the chip says so and the button is not drawn: a
          button that can only answer SERIALS_REQUIRED is the lie the note
          above refuses to tell.
        */}
        {order.serials && order.serials.required > 0 && (
          <SerialsChip order={order} serials={order.serials} loc={loc} latin={latin} onOpen={onOpen} />
        )}
        {order.quick_next && !order.price_hold_id && !order.serials?.holds_next && (
          <button
            type="button"
            data-action="quick-advance"
            data-order-id={order.id}
            data-quick-stage={order.quick_next.stage}
            disabled={advancing}
            onClick={() => onAdvance(order)}
            title={
              order.quick_next.source === 'manual'
                ? order.quick_next.label
                : loc(
                    `${order.quick_next.label} — عادةً تحدّدها شركة التوصيل أو النظام`,
                    `${order.quick_next.label} — normally set by the courier or the system`,
                    `${order.quick_next.label} — بەزۆری کۆمپانیای گەیاندن یان سیستەمەکە دیاری دەکات`
                  )
            }
            aria-label={loc(
              `نقل الطلب إلى: ${order.quick_next.label}`,
              `Move order to: ${order.quick_next.label}`,
              `داواکارییەکە بگوازەرەوە بۆ: ${order.quick_next.label}`
            )}
            className={`lv-button lv-button-secondary lv-button-sm press-scale max-w-[11rem] justify-start gap-1 ${
              order.quick_next.source === 'manual' ? '' : 'border-dashed'
            }`}
          >
            {advancing ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
            ) : (
              <ChevronsRight className="h-4 w-4 shrink-0 rtl:-scale-x-100" aria-hidden />
            )}
            <span className="truncate">{order.quick_next.label}</span>
          </button>
        )}
      </div>
    </article>
  );
}

/** One of the three languages' serial-scan lines, through the row's own `loc`. */
const sl = <K extends keyof (typeof SERIAL_STRINGS)['ar']>(loc: (ar: string, en: string, ckb?: string) => string, k: K, ...args: number[]): string => {
  const pick = (lang: 'ar' | 'en' | 'ckb') => {
    const v = SERIAL_STRINGS[lang][k] as unknown;
    return typeof v === 'function' ? String((v as (...a: number[]) => string)(...args)) : String(v);
  };
  return loc(pick('ar'), pick('en'), pick('ckb'));
};

function SerialsChip({
  order,
  serials,
  loc,
  latin,
  onOpen,
}: {
  order: AdminOrderRow;
  serials: NonNullable<AdminOrderRow['serials']>;
  loc: (ar: string, en: string, ckb?: string) => string;
  latin: boolean;
  onOpen: (id: string) => void;
}) {
  const done = serials.linked >= serials.required;
  // ONE cue per state (apple-design §3): green with a check when complete,
  // amber only when the owner's gate actually holds this order, neutral
  // otherwise — a missing serial that holds nothing is not a warning.
  const tone = done ? 'text-success' : serials.gate ? 'text-warning' : 'text-text-secondary';
  const title = `${sl(loc, 'boardChipTitle', serials.linked, serials.required)}${serials.holds_next ? ` · ${sl(loc, 'boardHeld')}` : ''}`;
  return (
    <button
      type="button"
      data-serial-board-chip={done ? 'complete' : serials.gate ? 'held' : 'open'}
      data-order-id={order.id}
      onClick={() => onOpen(order.id)}
      title={title}
      // The accessible name starts with what the chip SAYS (voice control: «tap
      // Serials»), then the sentence (UX review #9).
      aria-label={`${sl(loc, 'boardChip')} ${serials.linked}/${serials.required} · ${title}`}
      className={`lv-button lv-button-secondary lv-button-sm press-scale gap-1 tabular-nums ${tone}`}
    >
      {done ? <Check className="h-4 w-4 shrink-0" aria-hidden /> : <ScanLine className="h-4 w-4 shrink-0" aria-hidden />}
      <span>{sl(loc, 'boardChip')}</span>
      <span dir="ltr">
        {countText(serials.linked, latin)}/{countText(serials.required, latin)}
      </span>
    </button>
  );
}
