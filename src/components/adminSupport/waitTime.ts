/**
 * HOW LONG A CUSTOMER HAS WAITED, IN WORDS (admin redesign, 2026-12-14).
 *
 * The old queue wrote `12m` / `3h` in the middle of an Arabic or Sorani line,
 * and measured from when the ticket was OPENED: a nine-day-old ticket the
 * customer answered a minute ago read «9 أيام». The inbox measures from the
 * customer's LAST line (`last_customer_msg_at`, `last_customer_at`) and says
 * it in the reader's language, with Arabic's dual and plural forms.
 *
 * `waitTone`: over an hour is a warning, over four hours is late.
 */
export type WaitLang = 'ar' | 'en' | 'ckb';

type Unit = 'min' | 'hour' | 'day';

function arabic(n: number, u: Unit): string {
  const forms: Record<Unit, [string, string, string, string]> = {
    // one, two, 3–10, 11+
    min: ['دقيقة', 'دقيقتان', 'دقائق', 'دقيقة'],
    hour: ['ساعة', 'ساعتان', 'ساعات', 'ساعة'],
    day: ['يوم', 'يومان', 'أيام', 'يومًا'],
  };
  const f = forms[u];
  if (n === 1) return f[0];
  if (n === 2) return f[1];
  return `${n} ${n <= 10 ? f[2] : f[3]}`;
}

function english(n: number, u: Unit): string {
  const word = u === 'min' ? 'min' : u === 'hour' ? (n === 1 ? 'hour' : 'hours') : n === 1 ? 'day' : 'days';
  return `${n} ${word}`;
}

function sorani(n: number, u: Unit): string {
  return `${n} ${u === 'min' ? 'خولەک' : u === 'hour' ? 'کاتژمێر' : 'ڕۆژ'}`;
}

const NOW: Record<WaitLang, string> = { ar: 'الآن', en: 'just now', ckb: 'ئێستا' };

/** «١٢ دقيقة», «3 hours», «2 ڕۆژ» — or «—» for no time. */
export function waitWords(iso: string | null | undefined, lang: string, now = Date.now()): string {
  const l: WaitLang = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return '—';
  const mins = Math.max(0, Math.floor((now - at) / 60_000));
  if (mins < 1) return NOW[l];
  const [n, u]: [number, Unit] = mins < 60 ? [mins, 'min'] : mins < 48 * 60 ? [Math.floor(mins / 60), 'hour'] : [Math.floor(mins / 1440), 'day'];
  return l === 'en' ? english(n, u) : l === 'ckb' ? sorani(n, u) : arabic(n, u);
}

export function waitTone(iso: string | null | undefined, now = Date.now()): 'late' | 'warn' | 'ok' {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return 'ok';
  const mins = (now - at) / 60_000;
  return mins > 240 ? 'late' : mins > 60 ? 'warn' : 'ok';
}
