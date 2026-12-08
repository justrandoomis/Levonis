/**
 * WHEN, AS A CHAT LIST SAYS IT: the time today, «أمس», the weekday this week,
 * then the date. Latin digits and the hand-written Sorani months, the site's
 * rule for dates (src/components/orders/format.ts).
 */
import { dateLocale, formatDate, formatDayMonth } from '../components/orders/format';

const CKB_DAYS = ['یەکشەممە', 'دووشەممە', 'سێشەممە', 'چوارشەممە', 'پێنجشەممە', 'هەینی', 'شەممە'] as const;
const WORDS = {
  ar: { today: 'اليوم', yesterday: 'أمس' },
  en: { today: 'Today', yesterday: 'Yesterday' },
  ckb: { today: 'ئەمڕۆ', yesterday: 'دوێنێ' },
} as const;

const words = (lang: string) => WORDS[lang === 'en' || lang === 'ckb' ? lang : 'ar'];
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** Whole days between two local dates; a clock change never makes it a fraction. */
const daysBetween = (d: Date, now: Date) => Math.round((dayStart(now) - dayStart(d)) / 86_400_000);

export function clockTime(iso: string, lang: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (lang === 'ckb') return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return new Intl.DateTimeFormat(dateLocale(lang), { hour: '2-digit', minute: '2-digit' }).format(d);
}

function dayWord(d: Date, iso: string, lang: string, now: Date): string {
  const days = daysBetween(d, now);
  if (days === 1) return words(lang).yesterday;
  if (days > 1 && days < 7) return lang === 'ckb' ? CKB_DAYS[d.getDay()] : new Intl.DateTimeFormat(dateLocale(lang), { weekday: 'long' }).format(d);
  return d.getFullYear() === now.getFullYear() ? formatDayMonth(iso, lang) : formatDate(iso, lang);
}

/** A row in the queue. */
export function listWhen(iso: string, lang: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return daysBetween(d, now) <= 0 ? clockTime(iso, lang) : dayWord(d, iso, lang, now);
}

/** The header above a day's lines. */
export function dayHeader(iso: string, lang: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return daysBetween(d, now) <= 0 ? words(lang).today : dayWord(d, iso, lang, now);
}

/** Two instants on the same local day. */
export const sameDay = (a: string, b: string): boolean => dayStart(new Date(a)) === dayStart(new Date(b));
