import { useState, type FormEvent, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { FieldGroup, Panel, StickyActionBar } from '../adminKit';
import { Button } from '../ui/Button';
import { canSaveTargets, CouponProducts, targetsForSave, type Targets } from './CouponProducts';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="adm-stack adm-small" style={{ gap: 4, minInlineSize: 0 }}>
      {label}
      {children}
    </label>
  );
}

export function CreateCoupon({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { loc } = useLanguage();
  const [kind, setKind] = useState('percent');
  const [targets, setTargets] = useState<Targets>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const unit = loc('د.ع', 'IQD', 'د.ع');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !canSaveTargets(targets)) return;
    const data = new FormData(event.currentTarget);
    const code = String(data.get('code')).replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z0-9_-]{3,60}$/.test(code)) {
      setError(loc('استخدم 3 إلى 60 حرفاً إنجليزياً أو رقماً أو - أو _.', 'Use 3–60 letters (A–Z), digits, hyphens or underscores.', 'لە ٣ تا ٦٠ پیتی ئینگلیزی، ژمارە، - یان _ بەکاربهێنە.'));
      return;
    }
    const start = data.get('starts_at');
    const end = data.get('ends_at');
    if (start && end && String(end) <= String(start)) {
      setError(loc('يجب أن يكون الانتهاء بعد البداية.', 'End time must be after start time.', 'کاتی کۆتایی دەبێت دوای دەستپێک بێت.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.post('/api/admin/coupons', {
        code, kind, value: Number(data.get('value')),
        targets: targetsForSave(targets),
        min_total_iqd: Number(data.get('min_total_iqd')),
        tier_required: data.get('tier_required') || undefined,
        starts_at: start ? new Date(`${start}+03:00`).toISOString() : undefined,
        ends_at: end ? new Date(`${end}+03:00`).toISOString() : undefined,
        max_global: data.get('max_global') ? Number(data.get('max_global')) : null,
        max_per_user: Number(data.get('max_per_user')),
      });
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'CODE_TAKEN'
        ? loc('هذا الكود موجود. اختر كوداً آخر.', 'That code already exists. Choose another.', 'ئەم کۆدە هەیە. کۆدێکی تر هەڵبژێرە.')
        : loc('تعذّر إنشاء الكود. راجع البيانات وحاول مجدداً.', 'Could not create the code. Check the details and try again.', 'کۆدەکە دروست نەکرا. زانیارییەکان بپشکنە و دووبارە هەوڵ بدەرەوە.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} style={{ marginBlockEnd: 20 }}>
      <Panel title={loc('كود جديد', 'New code', 'کۆدی نوێ')} as="h3">
        <fieldset disabled={saving} className="adm-stack" style={{ minInlineSize: 0 }}>
          <div className="adm-grid">
            <Field label={loc('الكود', 'Code', 'کۆد')}>
              <input className="lv-input" id="cpn-code" name="code" dir="ltr" required autoFocus autoComplete="off"
                maxLength={60} placeholder="SAVE10" style={{ textTransform: 'uppercase', fontFamily: 'monospace' }} />
            </Field>
            <Field label={loc('نوع الخصم', 'Discount type', 'جۆری داشکاندن')}>
              <select className="lv-input" id="cpn-kind" value={kind} onChange={e => setKind(e.target.value)}>
                <option value="percent">{loc('نسبة مئوية', 'Percentage', 'ڕێژەی سەدی')}</option>
                <option value="fixed_iqd">{loc('مبلغ ثابت', 'Fixed amount', 'بڕی دیاریکراو')}</option>
              </select>
            </Field>
            <Field label={`${loc('الخصم', 'Discount', 'داشکاندن')} (${kind === 'percent' ? '%' : unit})`}>
              <input className="lv-input" id="cpn-value" name="value" dir="ltr" type="number" min={1}
                max={kind === 'percent' ? 100 : 100_000_000} required defaultValue={10} />
            </Field>
          </div>
          <CouponProducts value={targets} onChange={setTargets} />
          <FieldGroup legend={loc('شروط الاستخدام', 'Usage rules', 'مەرجەکانی بەکارهێنان')}>
            <div className="adm-grid">
              <Field label={`${loc('أقل طلب', 'Minimum order', 'کەمترین داواکاری')} (${unit})`}>
                <input className="lv-input" id="cpn-min" name="min_total_iqd" dir="ltr" type="number" min={0} max={1_000_000_000} defaultValue={0} />
              </Field>
              <Field label={loc('العضوية المطلوبة', 'Minimum tier', 'کەمترین پلەی ئەندامێتی')}>
                <select className="lv-input" id="cpn-tier" name="tier_required">
                  <option value="">{loc('الجميع', 'Everyone', 'هەمووان')}</option>
                  <option value="plus">PLUS</option>
                  <option value="prime">PRIME</option>
                  <option value="pro">PRO</option>
                </select>
              </Field>
              <Field label={loc('إجمالي الاستخدامات', 'Total uses', 'کۆی بەکارهێنان')}>
                <input className="lv-input" id="cpn-global" name="max_global" dir="ltr" type="number" min={1} max={1_000_000}
                  placeholder={loc('بلا حد', 'Unlimited', 'بێ سنوور')} />
              </Field>
              <Field label={loc('لكل زبون', 'Per customer', 'بۆ هەر کڕیارێک')}>
                <input className="lv-input" id="cpn-user" name="max_per_user" dir="ltr" type="number" min={1} max={1000} defaultValue={1} required />
              </Field>
            </div>
          </FieldGroup>
          <FieldGroup legend={loc('المدة بتوقيت بغداد (اختياري)', 'Schedule in Baghdad time (optional)', 'کات بە کاتی بەغدا (ئارەزوومەندانە)')}>
            <div className="adm-grid">
              <Field label={loc('يبدأ', 'Starts', 'دەستپێک')}>
                <input className="lv-input" id="cpn-starts" name="starts_at" type="datetime-local" dir="ltr" />
              </Field>
              <Field label={loc('ينتهي', 'Ends', 'کۆتایی')}>
                <input className="lv-input" id="cpn-ends" name="ends_at" type="datetime-local" dir="ltr" />
              </Field>
            </div>
          </FieldGroup>
          {error && <div role="alert" className="lv-alert lv-alert-danger">{error}</div>}
        </fieldset>
        <StickyActionBar>
          <Button disabled={saving} onClick={onClose}>{loc('إلغاء', 'Cancel', 'پاشگەزبوونەوە')}</Button>
          <Button type="submit" variant="primary" className="adm-primary" disabled={!canSaveTargets(targets)} loading={saving} icon={<Plus size={18} aria-hidden />}>
            {loc('إنشاء الكود', 'Create coupon', 'دروستکردنی کۆد')}
          </Button>
        </StickyActionBar>
      </Panel>
    </form>
  );
}
