/**
 * DATES ON AN ADMIN SCREEN — one look on every desk (admin redesign round 2,
 * 2026-12-15).
 *
 *   · Latin digits in every language (the admin's habit: «14 كانون الأول 2026»,
 *     never «١٤ كانون الأول ٢٠٢٦»);
 *   · Sorani month names (orders/format CKB_MONTHS, the ones the chat uses) —
 *     never English, never the Arabic calendar words;
 *   · Baghdad's calendar, so a line written at 01:00 is not «yesterday».
 *
 * The same rules the Users desk (adminUsers/words.ts `localeOf`) and the price
 * reports (adminPriceReports/model.ts `dateText`) follow, in one generic place.
 */
import { CKB_MONTHS } from '../orders/format';

export type AdminDateLang = 'ar' | 'en' | 'ckb';

const BAGHDAD = 'Asia/Baghdad';

/** The locales to hand Intl, best first (Intl picks the first it has data for). */
export function adminDateLocales(lang: string): string[] {
  if (lang === 'en') return ['en-GB'];
  if (lang === 'ckb') return ['ckb-IQ-u-nu-latn', 'ar-IQ-u-nu-latn'];
  return ['ar-IQ-u-nu-latn'];
}

const cache = new Map<string, Intl.DateTimeFormat>();
function formatter(lang: string, kind: 'day' | 'short' | 'dayTime' | 'numbers'): Intl.DateTimeFormat {
  const key = `${lang}|${kind}`;
  let f = cache.get(key);
  if (!f) {
    const opts: Intl.DateTimeFormatOptions =
      kind === 'numbers'
        ? { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: BAGHDAD }
        : kind === 'short'
        ? { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: BAGHDAD }
        : kind === 'dayTime'
          ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: BAGHDAD }
          : { day: 'numeric', month: 'short', year: 'numeric', timeZone: BAGHDAD };
    f = new Intl.DateTimeFormat(adminDateLocales(lang), opts);
    cache.set(key, f);
  }
  return f;
}

const valid = (iso: string | number | Date | null | undefined): Date | null => {
  if (iso === null || iso === undefined || iso === '' || iso === 0) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * «14 Dec 2026» / «14 كانون الأول 2026»; with `time`, «14 Dec 2026, 09:05».
 * `none` (default «—») for a missing or broken value.
 */
export function adminDate(iso: string | number | Date | null | undefined, lang: string, opts: { time?: boolean; none?: string } = {}): string {
  const d = valid(iso);
  if (!d) return opts.none ?? '—';
  try {
    if (lang === 'ckb') {
      // Baghdad's day/month/year as numbers, then the Sorani month by name.
      const parts = formatter('en', 'numbers').formatToParts(d);
      const part = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
      const month = CKB_MONTHS[Number(part('month')) - 1];
      if (month) {
        const day = `${Number(part('day'))} ${month} ${part('year')}`;
        return opts.time ? `${day}، ${part('hour')}:${part('minute')}` : day;
      }
    }
    return formatter(lang, opts.time ? 'dayTime' : 'day').format(d);
  } catch {
    return d.toISOString().slice(0, opts.time ? 16 : 10).replace('T', ' ');
  }
}

/**
 * «23/01/2027» — for a table cell or a tight row, where a month's name would
 * wrap. Built from the parts: the Arabic locale's own string carries direction
 * marks that reorder it inside an LTR cell.
 */
export function adminShortDate(iso: string | number | Date | null | undefined, lang: string, none = '—'): string {
  const d = valid(iso);
  if (!d) return none;
  try {
    const parts = formatter(lang, 'short').formatToParts(d);
    const part = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
    return `${part('day')}/${part('month')}/${part('year')}`;
  } catch {
    const [y, m, day] = d.toISOString().slice(0, 10).split('-');
    return `${day}/${m}/${y}`;
  }
}
