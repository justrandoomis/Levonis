import { useEffect, useRef, useState } from 'react';
import { FileText, LockKeyhole, Pencil } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { useAuth } from '../../AuthContext';
import { ApiError } from '../../lib/api';
import { apiAs } from '../../lib/chatAccount';
import { useSignInPrompt } from '../../lib/guest';
import { GOVERNORATE_LABELS } from '../../lib/governorates';
import { requestsApi, type DraftShape } from '../community/requests/api';
import { printColor, printCopy, readPrintFields, seedPrintDraft } from './printBrief';

type Props = {
  fields: Record<string, string>;
  clientId: string;
  onSaved: (id: string) => void;
  onReady: () => void;
  onBusy: (busy: boolean) => void;
};

/** A preview does not create a job. The only write here is the customer's
 * explicit request for a private draft. A retry reuses this turn's token. */
export default function PrintDraftCard({ fields, clientId, onSaved, onReady, onBusy }: Props) {
  const { lang, loc } = useLanguage();
  const { user, isLoaded } = useAuth();
  const { signIn } = useSignInPrompt();
  const account = user?.id;
  const f = readPrintFields(fields);
  const copy = printCopy(f, lang);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const ready = useRef(onReady);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    ready.current();
    return () => { alive.current = false; };
  }, []);

  if (!Object.keys(f).length) return null;

  const save = async () => {
    if (!isLoaded || saving.current) return;
    if (!account) return signIn();
    saving.current = true;
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      const catalog = await requestsApi.catalog();
      if (!alive.current) return;
      const brief = seedPrintDraft(f, copy, catalog);
      const result = await apiAs(() => account).post<{ request_id: string; draft: DraftShape }>(
        '/api/marketplace/print/requests',
        { entry: { kind: 'assistant', client_id: clientId }, brief, lang }
      );
      const id = result.request_id;
      if (!id || result.draft?.id !== id || result.draft.state !== 'draft' || !result.draft.assistant || result.draft.direct) {
        throw new Error('Expected a private assistant draft');
      }
      if (alive.current) onSaved(id);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.status === 401) return signIn();
      setError(e instanceof ApiError && e.code === 'REQUEST_NOT_DRAFT'
        ? loc('لم تعد هذه مسودة. راجع طلباتك.', 'This is no longer a draft. Check your requests.', 'ئەمە چیتر ڕەشنووس نییە. داواکارییەکانت ببینە.')
        : e instanceof ApiError && e.code === 'COMMUNITY_CLOSED'
          ? loc('المجتمع مغلق حالياً. جرّب لاحقاً.', 'Community is closed. Try again later.', 'کۆمەڵگا داخراوە. دواتر هەوڵ بدەوە.')
          : loc('تَعذّر فتح المسودة. جرّب مرة ثانية، ما نُشر شي.', 'Could not open the draft. Retry safely. Nothing was published.', 'ڕەشنووسەکە نەکرایەوە. دووبارە هەوڵ بدەوە. هیچ بڵاو نەکراوەتەوە.'));
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
      onBusy(false);
    }
  };

  const size = f.x ? [f.x, f.y, f.z].join(' × ') + ' mm' : f.dimension;
  const material = [f.material || f.process?.toUpperCase(), f.color && printColor(f.color, lang)].filter(Boolean).join(' · ');
  const where = [f.gov && GOVERNORATE_LABELS[f.gov]?.[lang],
    f.delivery === 'delivery' ? loc('توصيل', 'Delivery', 'گەیاندن') :
    f.delivery === 'pickup' ? loc('استلام', 'Pickup', 'وەرگرتن') : ''].filter(Boolean).join(' · ');
  const facts = [
    [loc('العدد', 'Quantity', 'ژمارە'), f.qty || loc('١ افتراضياً', '1 by default', '١ بە بنەڕەت')],
    [loc('القياس', 'Size', 'قەبارە'), size],
    [loc('الخامة واللون', 'Material and colour', 'ماددە و ڕەنگ'), material],
    [loc('التسليم', 'Handover', 'ڕادەستکردن'), where],
    [loc('الموعد', 'Deadline', 'کات'), f.deadline],
    [loc('ميزانية مخفية', 'Hidden budget', 'بودجەی شاراوە'), f.budget && Number(f.budget).toLocaleString('en-US') + ' ' + loc('د.ع', 'IQD', 'د.ع')],
  ];
  return (
    <section aria-label={loc('معاينة طلب الطباعة', 'Print request preview', 'پێشبینینی داوای چاپ')}
      data-assist-print-preview className="min-w-0 rounded-2xl border border-border-subtle bg-surface-raised p-3 text-sm text-text-primary">
      <div className="flex items-center justify-between gap-2 text-xs font-bold text-text-secondary">
        <span className="flex items-center gap-1.5"><FileText className="size-4 text-gold" aria-hidden="true" />
          {loc('معاينة الطلب', 'Request preview', 'پێشبینینی داواکاری')}</span>
        <span className="flex items-center gap-1"><LockKeyhole aria-hidden="true" className="size-3.5" />
          {loc('خاص', 'Private', 'تایبەت')}</span>
      </div>
      <h3 className="mt-2 break-words text-base font-bold" dir="auto">{copy.title}</h3>
      <p className="mt-1 break-words text-xs leading-relaxed text-text-secondary">{copy.description}</p>
      <dl className="my-2 divide-y divide-border-subtle">
        {facts.map(([label, value]) => value && (
          <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-2 py-1.5 text-xs">
            <dt className="text-text-secondary">{label}</dt>
            <dd className="min-w-0 break-words font-bold"><bdi>{value}</bdi></dd>
          </div>
        ))}
      </dl>
      <p className="mb-2 text-xs leading-relaxed text-text-secondary">
        {loc('تقدر تعدّل التفاصيل وتضيف ملفاتك بالمراجعة. يبقى الطلب خاص لحد ما توافق على النشر.',
          'Edit details or add files during review. Only your confirmation publishes this request.',
          'لە پێداچوونەوەدا وردەکاری بگۆڕە و فایل زیاد بکە. تەنها بە ڕەزامەندی تۆ بڵاو دەبێتەوە.')}
      </p>
      {error && <p role="alert" className="lv-field-error mb-2">{error}</p>}
      <button type="button" data-assist-print-review disabled={busy || !isLoaded} onClick={save}
        className="lv-button lv-button-primary min-h-11 w-full gap-2 rounded-xl px-2 py-2 text-sm">
        <Pencil aria-hidden="true" className="size-4" />
        {busy ? loc('جارٍ الحفظ…', 'Saving…', 'پاشەکەوت دەکرێت…') : account
          ? loc('احفظ مسودة وراجعها', 'Save draft and review', 'ڕەشنووس پاشەکەوت بکە و بیپشکنە')
          : loc('سجّل الدخول لمراجعة الطلب', 'Sign in to review', 'بچۆ ژوورەوە بۆ پێداچوونەوە')}
      </button>
    </section>
  );
}
