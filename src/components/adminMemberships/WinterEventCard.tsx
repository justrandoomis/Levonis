/**
 * «مهرجان الشتاء» — THE OWNER'S CARD (owner 2026-12-05; DECISIONS row 386).
 *
 * The master switch, the window (Baghdad time, UTC+3) and the six perks, each
 * on by default. Saved through PUT /api/memberships/admin/winter-event, which
 * is the owner's alone, validates strictly in three languages and moves the
 * memberships' clocks with the switch (worker/routes/memberships.ts); this
 * card only reads and sends. GET also settles the freeze in bulk, so opening
 * the card after midnight applies a start nobody pressed a button for.
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, Save, Sparkles } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { useOptionalAuth } from '../../AuthContext';
import { api, ApiError } from '../../lib/api';
import { WINTER_EVENT_DEFAULT, WINTER_EVENT_PERKS, normalizeWinterEvent, type WinterEventConfig, type WinterEventPerk } from '../../../packages/pricing/src/winterEvent';

/** Baghdad has no daylight saving: the shop's clock is UTC+3 all year. */
const BAGHDAD_OFFSET_MS = 3 * 3_600_000;

/** ISO (UTC) → the `datetime-local` value in Baghdad time. */
export function toBaghdadInput(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + BAGHDAD_OFFSET_MS).toISOString().slice(0, 16);
}

/** A `datetime-local` value read as Baghdad time → ISO (UTC); '' → null; junk → undefined. */
export function fromBaghdadInput(value: string): string | null | undefined {
  if (value.trim() === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.trim())) return undefined;
  const ms = Date.parse(`${value.trim()}:00+03:00`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

type View = {
  config: WinterEventConfig;
  state: 'running' | 'scheduled' | 'ended' | 'off';
  memberships_frozen: number;
};

const PERK_LABEL: Record<WinterEventPerk, [string, string, string]> = {
  freeHomeDelivery: ['توصيل مجاني إلى البيت (تكلفة التوصيل = 0)', 'Free home delivery (delivery fee = 0)', 'گەیاندنی بێبەرامبەر بۆ ماڵەوە (تێچووی گەیاندن = 0)'],
  noCourierTax: ['لا ضريبة شركة التوصيل', 'No courier tax', 'هیچ باجی کۆمپانیای گەیاندن نییە'],
  noPrinterAdvance: ['لا عربون 50,000 للطابعات ولا مقدّم أجور توصيلها', 'No 50,000 printer advance and no printer delivery-fee advance', 'هیچ پێشەکیی 50,000 بۆ چاپکەر و هیچ پێشەکیی کرێی گەیاندنی نییە'],
  noFilamentLimit: ['لا حد شهري للفلامنت', 'No monthly filament limit', 'هیچ سنووری مانگانەی فیلامێنت نییە'],
  winterFilamentPack: [
    'باقة فلامنت الشتاء: مع أي طابعة بكرات eSUN PLA+ ‏1 كغم (1 أو 4) بسعر 21,000 للبكرة، ولون لكل بكرة',
    'Winter filament pack: eSUN PLA+ 1 kg spools (1 or 4) with any printer at 21,000 a spool, a colour per spool',
    'پاکێجی فیلامێنتی زستان: لەگەڵ هەر پرینتەرێک ڕۆڵی eSUN PLA+ ‏1 کگم (1 یان 4) بە 21,000 بۆ هەر ڕۆڵێک، ڕەنگێک بۆ هەر ڕۆڵێک',
  ],
  pauseMemberships: [
    'إيقاف كل الاشتراكات وتجميد أيام المشتركين حتى نهاية المهرجان',
    'Pause every membership and freeze members’ days until the event ends',
    'ڕاگرتنی هەموو ئەندامێتییەکان و بەستنی ڕۆژەکانی ئەندامان تا کۆتایی فێستیڤاڵ',
  ],
};

export default function WinterEventCard() {
  const { loc } = useLanguage();
  // A HINT, NEVER THE GATE: the route refuses anyone but the verified owner.
  const owner = useOptionalAuth()?.user?.is_owner === true;
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState(() => ({
    enabled: WINTER_EVENT_DEFAULT.enabled,
    starts: toBaghdadInput(WINTER_EVENT_DEFAULT.starts_at),
    ends: '',
    perks: { ...WINTER_EVENT_DEFAULT.perks },
    // The free-delivery minimum (owner, 2026-12-05), as typed — validated on save.
    minIqd: String(WINTER_EVENT_DEFAULT.freeDeliveryMinIqd),
  }));
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  const adopt = useCallback((v: View) => {
    const cfg = normalizeWinterEvent(v.config);
    setView({ ...v, config: cfg });
    setForm({
      enabled: cfg.enabled,
      starts: toBaghdadInput(cfg.starts_at),
      ends: toBaghdadInput(cfg.ends_at),
      perks: { ...cfg.perks },
      minIqd: String(cfg.freeDeliveryMinIqd),
    });
  }, []);

  useEffect(() => {
    let live = true;
    api
      .get<View>('/api/memberships/admin/winter-event')
      .then((r) => live && adopt(r))
      .catch(() => live && setView({ config: normalizeWinterEvent(null), state: 'off', memberships_frozen: 0 }));
    return () => {
      live = false;
    };
  }, [adopt]);

  const edit = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setState('idle');
    setError(null);
  };

  const save = async () => {
    const starts = fromBaghdadInput(form.starts);
    const ends = fromBaghdadInput(form.ends);
    if (!starts || ends === undefined) {
      setState('error');
      setError(loc('اكتب تاريخ بداية صحيحًا (والنهاية إن وُجدت).', 'Enter a valid start (and end, if any).', 'بەروارێکی دروستی دەستپێک بنووسە (و کۆتایی ئەگەر هەبێت).'));
      return;
    }
    const minIqd = Number(form.minIqd.replace(/[,\s]/g, ''));
    if (!Number.isInteger(minIqd) || minIqd < 0 || minIqd > 100_000_000) {
      setState('error');
      setError(
        loc(
          'الحد الأدنى للتوصيل المجاني رقم صحيح من 0 إلى 100,000,000 د.ع.',
          'The free-delivery minimum is a whole number of IQD from 0 to 100,000,000.',
          'کەمترین بڕ بۆ گەیاندنی بێبەرامبەر ژمارەیەکی تەواوە لە 0 تا 100,000,000 د.ع.'
        )
      );
      return;
    }
    setState('saving');
    setError(null);
    try {
      const r = await api.put<View>('/api/memberships/admin/winter-event', {
        value: { enabled: form.enabled, starts_at: starts, ends_at: ends, perks: form.perks, freeDeliveryMinIqd: minIqd },
      });
      adopt(r);
      setState('saved');
    } catch (e) {
      setState('error');
      setError(e instanceof ApiError ? e.message : loc('تعذّر الحفظ', 'Save failed', 'پاشەکەوتکردن سەرکەوتوو نەبوو'));
    }
  };

  const disabled = view === null || !owner;
  const stateText =
    view === null
      ? ''
      : view.state === 'running'
        ? loc(`قائم الآن — ${view.memberships_frozen} اشتراك مجمّد`, `Running now — ${view.memberships_frozen} memberships frozen`, `ئێستا بەردەوامە — ${view.memberships_frozen} ئەندامێتی بەستراوە`)
        : view.state === 'scheduled'
          ? loc('مجدول — يبدأ في الموعد أدناه', 'Scheduled — starts at the time below', 'خشتەکراوە — لە کاتی خوارەوە دەست پێدەکات')
          : view.state === 'ended'
            ? loc('انتهى', 'Ended', 'کۆتایی هات')
            : loc('متوقف', 'Off', 'کوژاوە');

  return (
    <div className="lv-surface p-6" data-winter-event-card data-state={view?.state ?? 'loading'}>
      <div className="flex items-center gap-3 mb-2">
        <Sparkles className="w-5 h-5 shrink-0 text-text-secondary" aria-hidden="true" />
        <h3 className="text-lg font-bold text-text-primary">{loc('مهرجان الشتاء', 'Winter Event', 'فێستیڤاڵی زستان')}</h3>
      </div>
      {stateText && (
        <p className={`text-sm font-bold mb-2 ${view?.state === 'running' ? 'text-success' : 'text-text-secondary'}`} role="status">
          {stateText}
        </p>
      )}
      <p className="text-sm text-text-secondary mb-4">
        {loc(
          'لكل الزبائن خلال المهرجان. الوقت بتوقيت بغداد. اترك النهاية فارغة ليستمر حتى توقفه. عند الإيقاف تُعاد للمشتركين أيامهم المجمّدة كاملة.',
          'For every customer while it runs. Times are Baghdad time. Leave the end empty to run until you switch it off. When it stops, members get back every frozen day.',
          'بۆ هەموو کڕیاران لە ماوەی فێستیڤاڵدا. کاتەکان بە کاتی بەغدان. کۆتایی بەتاڵ بهێڵەوە تا خۆت دەیکوژێنیتەوە. کاتێک ڕادەگیرێت، ئەندامان هەموو ڕۆژە بەستراوەکانیان وەردەگرنەوە.'
        )}
      </p>
      <label className="flex items-center gap-2 mb-4 text-sm font-bold text-text-primary">
        <input type="checkbox" checked={form.enabled} disabled={disabled} onChange={(e) => edit({ enabled: e.target.checked })} data-winter-event-enabled />
        {loc('تشغيل المهرجان', 'Event on', 'هەڵکردنی فێستیڤاڵ')}
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        <label className="space-y-2">
          <span className="block text-sm font-bold text-text-secondary">{loc('البداية', 'Starts', 'دەستپێک')}</span>
          <input className="lv-input tabular-nums disabled:opacity-50" type="datetime-local" dir="ltr" value={form.starts} disabled={disabled}
            onChange={(e) => edit({ starts: e.target.value })} data-winter-event-starts />
        </label>
        <label className="space-y-2">
          <span className="block text-sm font-bold text-text-secondary">{loc('النهاية (اختياري)', 'Ends (optional)', 'کۆتایی (ئارەزوومەندانە)')}</span>
          <input className="lv-input tabular-nums disabled:opacity-50" type="datetime-local" dir="ltr" value={form.ends} disabled={disabled}
            onChange={(e) => edit({ ends: e.target.value })} data-winter-event-ends />
        </label>
      </div>
      <label className="block space-y-2 mb-4">
        <span className="block text-sm font-bold text-text-secondary">
          {loc(
            'الحد الأدنى للتوصيل المجاني (د.ع) — قيمة المنتجات بعد الخصومات وقبل التوصيل',
            'Free-delivery minimum (IQD) — the items after discounts, before delivery',
            'کەمترین بڕ بۆ گەیاندنی بێبەرامبەر (د.ع) — نرخی بەرهەمەکان دوای داشکاندن و پێش گەیاندن'
          )}
        </span>
        <input className="lv-input tabular-nums disabled:opacity-50" type="text" inputMode="numeric" dir="ltr" value={form.minIqd} disabled={disabled}
          onChange={(e) => edit({ minIqd: e.target.value })} data-winter-event-min />
      </label>
      <fieldset className="space-y-2" disabled={disabled}>
        <legend className="text-sm font-bold text-text-secondary mb-1">{loc('المزايا', 'Perks', 'تایبەتمەندییەکان')}</legend>
        {WINTER_EVENT_PERKS.map((perk) => (
          <label key={perk} className="flex items-start gap-2 text-sm text-text-primary">
            <input type="checkbox" className="mt-1" checked={form.perks[perk]} onChange={(e) => edit({ perks: { ...form.perks, [perk]: e.target.checked } })}
              data-winter-event-perk={perk} />
            <span>{loc(...PERK_LABEL[perk])}</span>
          </label>
        ))}
      </fieldset>
      <div className="mt-4">
        {owner ? (
          <button type="button" onClick={save} disabled={state === 'saving' || view === null} className="lv-button lv-button-primary w-full">
            <Save className="w-4 h-4" aria-hidden="true" /> {loc('حفظ', 'Save', 'پاشەکەوتکردن')}
          </button>
        ) : (
          <p className="text-[12px] leading-snug font-semibold text-text-secondary">{loc('يعدّله المالك فقط.', 'Only the owner can change this.', 'تەنها خاوەن دەتوانێت ئەمە بگۆڕێت.')}</p>
        )}
        {state === 'saved' && (
          <p className="text-xs font-semibold text-text-muted flex items-center gap-1 mt-2">
            <Check className="w-3 h-3 text-success" aria-hidden="true" /> {loc('تم الحفظ', 'Saved', 'پاشەکەوت کرا')}
          </p>
        )}
        {state === 'error' && error && <p className="text-xs font-semibold text-danger mt-2" role="alert">{error}</p>}
      </div>
    </div>
  );
}
