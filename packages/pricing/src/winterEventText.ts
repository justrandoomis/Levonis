/**
 * «مهرجان الشتاء» — the sentences and the admin validator (DECISIONS row 386).
 *
 * Apart from ./winterEvent.ts so the storefront's first load (which judges
 * "is the event on" through that module) does not carry three languages of
 * copy it may never show: only the lazy screens and the Worker import this.
 */
import {
  WINTER_EVENT_DEFAULT_PERKS,
  WINTER_EVENT_PERKS,
  freeDeliveryMinOf,
  isoOrNull,
  type WinterEventConfig,
  type WinterEventPerk,
  type WinterEventPerks,
} from './winterEvent';

export interface WinterEventText {
  ar: string;
  en: string;
  ckb: string;
}

export type WinterEventValidation =
  | { ok: true; value: Pick<WinterEventConfig, 'enabled' | 'starts_at' | 'ends_at' | 'perks'> & { freeDeliveryMinIqd?: number } }
  | { ok: false; error: WinterEventText; field: string };

const refuse = (field: string, ar: string, en: string, ckb: string): WinterEventValidation => ({
  ok: false,
  field,
  error: { ar, en, ckb },
});

/**
 * The admin's write, STRICT: a typo is refused in three languages, never
 * stored. Only the four fields the owner edits are accepted; the bookkeeping
 * (`ended_at`, `updated_*`) is the route's to write.
 */
export function validateWinterEvent(raw: unknown): WinterEventValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return refuse('value', 'قيمة غير صالحة', 'The value must be an object', 'نرخەکە دروست نییە');
  }
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (k !== 'enabled' && k !== 'starts_at' && k !== 'ends_at' && k !== 'perks' && k !== 'freeDeliveryMinIqd') {
      return refuse(k, `حقل غير معروف: ${k}`, `Unknown field: ${k}`, `خانەی نەناسراو: ${k}`);
    }
  }
  if (typeof o.enabled !== 'boolean') {
    return refuse('enabled', 'المفتاح الرئيسي يجب أن يكون تشغيل أو إيقاف', 'enabled must be true or false', 'کلیلی سەرەکی دەبێت هەڵکراو یان کوژاوە بێت');
  }
  const starts = isoOrNull(o.starts_at);
  if (!starts) {
    return refuse('starts_at', 'تاريخ البداية غير صالح', 'The start date is not a valid date', 'بەرواری دەستپێک دروست نییە');
  }
  let ends: string | null = null;
  if (o.ends_at !== null && o.ends_at !== undefined && o.ends_at !== '') {
    ends = isoOrNull(o.ends_at);
    if (!ends) return refuse('ends_at', 'تاريخ النهاية غير صالح', 'The end date is not a valid date', 'بەرواری کۆتایی دروست نییە');
    if (Date.parse(ends) <= Date.parse(starts)) {
      return refuse('ends_at', 'تاريخ النهاية يجب أن يكون بعد البداية', 'The end must be after the start', 'کۆتایی دەبێت دوای دەستپێک بێت');
    }
  }
  const p = o.perks === undefined ? {} : o.perks;
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    return refuse('perks', 'المزايا غير صالحة', 'perks must be an object', 'تایبەتمەندییەکان دروست نین');
  }
  const perks = { ...WINTER_EVENT_DEFAULT_PERKS } as WinterEventPerks;
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (!(WINTER_EVENT_PERKS as readonly string[]).includes(k)) {
      return refuse(`perks.${k}`, `ميزة غير معروفة: ${k}`, `Unknown perk: ${k}`, `تایبەتمەندیی نەناسراو: ${k}`);
    }
    if (typeof v !== 'boolean') {
      return refuse(`perks.${k}`, `الميزة ${k} يجب أن تكون تشغيل أو إيقاف`, `${k} must be true or false`, `${k} دەبێت هەڵکراو یان کوژاوە بێت`);
    }
    perks[k as WinterEventPerk] = v;
  }
  // The free-delivery minimum (owner, 2026-12-05): whole dinars, 0 … 100,000,000; absent = unchanged (the route
  // keeps the stored one, which reads as the 100,000 default until the owner edits it).
  let freeDeliveryMinIqd: number | undefined;
  if (o.freeDeliveryMinIqd !== undefined) {
    const min = freeDeliveryMinOf(o.freeDeliveryMinIqd);
    if (min === null) {
      return refuse(
        'freeDeliveryMinIqd',
        'الحد الأدنى للتوصيل المجاني يجب أن يكون رقماً صحيحاً من 0 إلى 100,000,000 د.ع',
        'The free-delivery minimum must be a whole number of IQD from 0 to 100,000,000',
        'کەمترین بڕ بۆ گەیاندنی بێبەرامبەر دەبێت ژمارەیەکی تەواو بێت لە 0 تا 100,000,000 د.ع',
      );
    }
    freeDeliveryMinIqd = min;
  }
  return { ok: true, value: { enabled: o.enabled, starts_at: starts, ends_at: ends, perks, ...(freeDeliveryMinIqd !== undefined ? { freeDeliveryMinIqd } : {}) } };
}

/** The event's name and the sentences every surface shares, in the three languages. */
export const WINTER_EVENT_TEXT = {
  name: { ar: 'مهرجان الشتاء', en: 'Winter Event', ckb: 'فێستیڤاڵی زستان' },
  freeDelivery: { ar: 'توصيل مجاني — مهرجان الشتاء', en: 'Free delivery — Winter Event', ckb: 'گەیاندنی بێبەرامبەر — فێستیڤاڵی زستان' },
  noCourierTax: {
    ar: 'لا رسوم إضافية للتوصيل — مهرجان الشتاء',
    en: 'No extra delivery fee — Winter Event',
    ckb: 'هیچ کرێیەکی زیادەی گەیاندن نییە — فێستیڤاڵی زستان',
  },
  /**
   * THE MEMBERSHIP PAGE'S MESSAGE (WinterMembershipOverlay) and the home story's — the owner's own words
   * (2026-12-05), kept HERE only so they can be tuned in one place.
   */
  /*
   * Round 2 (owner, 2026-12-05): free delivery from the minimum — written at the shipped 100,000; a screen
   * that knows the served minimum passes the text through `withFreeDeliveryMin`.
   */
  overlayMessage: {
    ar: 'خلال مهرجان الشتاء: توصيل مجاني للطلبات من 100,000 د.ع فأكثر وفلامنت بلا حدود للجميع — لا حاجة لاشتراك',
    en: 'During the Winter Event: free delivery on orders of 100,000 IQD or more and unlimited filament for everyone — no subscription needed',
    ckb: 'لە ماوەی فێستیڤاڵی زستاندا: گەیاندنی بێبەرامبەر بۆ داواکاریی 100,000 د.ع و زیاتر و فیلامێنتی بێسنوور بۆ هەمووان — پێویست بە بەشداریکردن ناکات',
  },
  membershipsPaused: {
    ar: 'الاشتراكات متوقفة خلال مهرجان الشتاء، وأيام المشتركين محفوظة وتُستأنف بعده',
    en: 'Memberships are paused during the Winter Event; members keep their days, which resume after it',
    ckb: 'ئەندامێتییەکان لە ماوەی فێستیڤاڵی زستاندا ڕاگیراون؛ ڕۆژەکانی ئەندامان پارێزراون و دوای ئەو بەردەوام دەبنەوە',
  },
} as const satisfies Record<string, WinterEventText>;

/**
 * A sentence written at the shipped 100,000 minimum, told the SERVED one (the owner edits it on the card).
 * Unchanged when the minimum is unknown or is the shipped one.
 */
export function withFreeDeliveryMin(text: string, minIqd: number | null | undefined): string {
  return typeof minIqd === 'number' && Number.isInteger(minIqd) && minIqd >= 0 ? text.split('100,000').join(minIqd.toLocaleString('en-US')) : text;
}
