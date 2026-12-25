import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, Copy, Pause, Play, Plus, Ticket, Trash2 } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api } from '../../lib/api';
import { copyText } from '../../lib/copyText';
import { toast } from '../../lib/toastStore';
import { useIsPhone } from '../../lib/useMediaQuery';
import {
  adminDate, ConfirmAction, EmptyState, PageHeader, SearchInput, SortSelect, StatusPill,
  StatusTabs, Toolbar, type PillTone,
} from '../adminKit';
import { ErrorState } from '../ui/AsyncStates';
import { Button, IconButton } from '../ui/Button';
import { CreateCoupon } from './CreateCoupon';
import { CouponScope, type Product, type Targets } from './CouponProducts';

interface CouponRow {
  id: string;
  code: string;
  tier_required: string | null;
  kind: 'fixed_iqd' | 'percent';
  value: number;
  min_total_iqd: number;
  starts_at: string | null;
  ends_at: string | null;
  max_global: number | null;
  max_per_user: number;
  active: number;
  redeemed: number;
  targets?: Targets;
}

type Phase = 'active' | 'paused' | 'scheduled' | 'expired' | 'spent';

function phase(row: CouponRow, now: number): Phase {
  if (!row.active) return 'paused';
  if (row.ends_at && Date.parse(row.ends_at) < now) return 'expired';
  if (row.starts_at && Date.parse(row.starts_at) > now) return 'scheduled';
  if (row.max_global != null && row.redeemed >= row.max_global) return 'spent';
  return 'active';
}

const feedback = { id: 'admin-coupon', duration: 2500 };
const tones: Record<Phase, PillTone> = {
  active: 'success', paused: 'warning', scheduled: 'info', expired: 'neutral', spent: 'neutral',
};

function CouponCard({ row, status, label, owner, onChange }: {
  row: CouponRow;
  status: Phase;
  label: string;
  owner: boolean;
  onChange: (row: CouponRow | null) => void;
}) {
  const { loc, lang } = useLanguage();
  const [busy, setBusy] = useState(false);
  const path = `/api/admin/coupons/${encodeURIComponent(row.id)}`;
  const unit = loc('د.ع', 'IQD', 'د.ع');
  const copy = loc('نسخ الكود', 'Copy code', 'کۆدەکە کۆپی بکە');
  const remove = loc('حذف', 'Delete', 'سڕینەوە');
  const toggle = async () => {
    setBusy(true);
    try {
      if (row.active) await api.delete(path);
      else await api.patch(path, { active: true });
      onChange({ ...row, active: row.active ? 0 : 1 });
      // The live status on the card announces the change. A toast here
      // would cover Resume and Delete on a short phone.
      toast.dismiss(feedback.id);
    } catch {
      toast.error(loc('تعذّر تغيير حالة الكود. أعد تحميل الصفحة وحاول مجدداً.', 'Could not update the code. Refresh and try again.', 'دۆخی کۆدەکە نەگۆڕا. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.'), { id: feedback.id });
    } finally {
      setBusy(false);
    }
  };
  const facts = [
    [loc('الاستخدام', 'Uses', 'بەکارهێنان'), <bdi dir="ltr" key="uses">{row.redeemed} / {row.max_global ?? '∞'}</bdi>],
    [loc('لكل زبون', 'Per customer', 'بۆ هەر کڕیارێک'), row.max_per_user],
    [loc('أقل طلب', 'Minimum order', 'کەمترین داواکاری'), row.min_total_iqd
      ? <bdi key="min">{row.min_total_iqd.toLocaleString('en-US')} {unit}</bdi>
      : loc('بلا حد أدنى', 'No minimum', 'بێ سنوور')],
    [loc('العضوية', 'Membership', 'ئەندامێتی'), row.tier_required?.toUpperCase() ?? loc('الجميع', 'Everyone', 'هەمووان')],
  ] as const;

  return (
    <article className="adm-panel adm-stack adm-num" aria-label={row.code} data-coupon={row.code}>
      <header className="adm-panel-b adm-coupon-head">
        <div className="adm-row" data-wrap>
          <strong dir="ltr" style={{ fontSize: 29, lineHeight: 1.3 }}>
            {row.value.toLocaleString('en-US')}{row.kind === 'percent' ? '%' : <small style={{ fontSize: 15 }}> {unit}</small>}
          </strong>
          <span className="adm-grow" />
          <span role="status"><StatusPill tone={tones[status]}>{label}</StatusPill></span>
        </div>
        <div className="adm-row">
          <h3 className="adm-grow" style={{ overflowWrap: 'anywhere' }}><code dir="ltr">{row.code}</code></h3>
          <IconButton label={`${copy} ${row.code}`} title={copy} icon={<Copy size={18} aria-hidden />} variant="ghost"
            onClick={async () => {
              if (await copyText(row.code)) toast.success(loc('تم نسخ الكود', 'Code copied', 'کۆدەکە کۆپی کرا'), feedback);
              else toast.error(loc('تعذّر النسخ. حدّد الكود وانسخه يدوياً.', 'Select the code and copy it manually.', 'کۆدەکە دیاری بکە و بە دەستی کۆپی بکە.'), { id: feedback.id });
            }} />
        </div>
      </header>
      <CouponScope code={row.code} targets={row.targets} editPath={owner && !busy ? path : undefined}
        onSaved={targets => onChange({ ...row, targets })} />
      <dl className="adm-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', paddingInline: 16 }}>
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="adm-small adm-muted">{name}</dt>
            <dd style={{ fontSize: 14, fontWeight: 700 }}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="adm-row adm-small" style={{ marginInline: 16, color: 'var(--color-text-secondary)' }}>
        <CalendarDays size={16} aria-hidden style={{ flexShrink: 0 }} />
        <div>
          {row.starts_at && <div>{loc('يبدأ', 'Starts', 'دەستپێک')} <bdi>{adminDate(row.starts_at, lang, { time: true })}</bdi></div>}
          {row.ends_at
            ? <div>{loc('ينتهي', 'Ends', 'کۆتایی')} <bdi>{adminDate(row.ends_at, lang, { time: true })}</bdi></div>
            : loc('بلا تاريخ انتهاء', 'No expiry', 'بێ بەرواری کۆتایی')}
        </div>
      </div>
      {(owner || !!row.active) && (
        <footer className="adm-row" style={{ marginBlockStart: 'auto', padding: '10px 14px', borderBlockStart: '1px solid var(--adm-line)' }}>
          <Button size="sm" onClick={toggle} loading={busy} icon={row.active ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}>
            {row.active ? loc('إيقاف مؤقت', 'Pause', 'ڕاگرتن') : loc('تفعيل', 'Resume', 'چالاککردنەوە')}
          </Button>
          <span className="adm-grow" />
          {owner && <ConfirmAction
            destructive
            title={<>{loc('حذف الكود', 'Delete code', 'سڕینەوەی کۆد')} <bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>{row.code}</bdi>{loc('؟', '?', '؟')}</>}
            consequence={loc(
              'لا يمكن التراجع عن الحذف. ستبقى الطلبات السابقة كما هي، ويمكنك استخدام نفس الكود لخصم جديد.',
              'This cannot be undone. Past orders keep their discounts. You can reuse the code for a new offer.',
              'ئەم کارە ناگەڕێتەوە. داشکاندنی داواکارییەکانی پێشوو دەمێنێتەوە. دەتوانیت کۆدەکە بۆ پێشکەشێکی نوێ بەکاربهێنیتەوە.'
            )}
            confirmLabel={loc('حذف نهائي', 'Delete permanently', 'سڕینەوەی یەکجاری')}
            cancelLabel={loc('إلغاء', 'Cancel', 'پاشگەزبوونەوە')}
            errorText={() => loc('تعذّر حذف الكود. حدّث الصفحة وحاول مجدداً.', 'Could not delete the code. Refresh and try again.', 'کۆدەکە نەسڕایەوە. پەڕەکە نوێ بکەرەوە و دووبارە هەوڵ بدەرەوە.')}
            onConfirm={async () => {
              await api.delete(path + '/permanent');
              onChange(null);
              toast.success(loc('تم حذف الكود', 'Code deleted', 'کۆدەکە سڕایەوە'), feedback);
            }}
          >
            {(open) => <Button size="sm" variant="ghost" disabled={busy} onClick={() => { toast.dismiss(feedback.id); open(); }} icon={<Trash2 size={17} aria-hidden />}
              style={{ color: 'var(--color-error-ink)' }}>{remove}</Button>}
          </ConfirmAction>}
        </footer>
      )}
    </article>
  );
}

export default function AdminCoupons({ owner }: { owner: boolean }) {
  const { loc } = useLanguage();
  const phone = useIsPhone();
  const [rows, setRows] = useState<CouponRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [now, setNow] = useState(Date.now);
  const search = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.get<{ coupons: CouponRow[]; products?: Product[] }>('/api/admin/coupons');
      const products = new Map(data.products?.map(p => [p.id, p]));
      setRows(data.coupons.map(row => ({
        ...row,
        targets: row.targets?.map(t => ({ ...t, product: products.get(t.product_id) })) ?? row.targets,
      })));
      setNow(Date.now());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const labels = {
    all: loc('الكل', 'All', 'هەموو'),
    active: loc('فعّال', 'Active', 'چالاک'),
    paused: loc('متوقف', 'Paused', 'ڕاگیراو'),
    scheduled: loc('مجدول', 'Scheduled', 'خشتەکراو'),
    expired: loc('منتهي', 'Expired', 'بەسەرچوو'),
    spent: loc('مستنفد', 'Limit reached', 'گەیشتووەتە سنوور'),
  };
  const codes = rows.map(row => ({ row, status: phase(row, now) }));
  const options = Object.entries(labels).map(([id, label]) => ({
    id, label, count: id === 'all' ? rows.length : codes.filter(c => c.status === id).length,
  })).filter(o => o.count || o.id === filter || o.id === 'all');
  const visible = codes.filter(({ row, status }) =>
    (filter === 'all' || status === filter) && row.code.includes(query.toUpperCase().replace(/\s/g, '')));
  const reset = () => { setQuery(''); setFilter('all'); };
  const newCode = loc('كود جديد', 'New code', 'کۆدی نوێ');
  const statusLabel = loc('حالة الكود', 'Code status', 'دۆخی کۆد');
  return (
    <div data-admin-coupons>
      <PageHeader title={loc('أكواد الخصم', 'Promo codes', 'کۆدەکانی داشکاندن')}
        primary={owner && !creating ? { label: newCode, icon: <Plus size={18} aria-hidden />, onClick: () => { toast.dismiss(feedback.id); setCreating(true); }, disabled: loading } : undefined} />
      {owner && creating && <CreateCoupon onClose={() => setCreating(false)} onCreated={() => {
        toast.success(loc('تم إنشاء الكود', 'Code created', 'کۆدەکە دروست کرا'), feedback);
        setCreating(false);
        reset();
        void load();
      }} />}
      {loading ? <p role="status">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>
        : error ? <ErrorState error={error} onRetry={load} />
        : rows.length === 0 ? !creating && <EmptyState icon={<Ticket aria-hidden />}
          title={loc('لا توجد أكواد بعد', 'No codes yet', 'هێشتا هیچ کۆدێک نییە')}
          description={owner ? loc('اختر «كود جديد» لإنشاء أول خصم.', 'Select New code to create your first discount.', '«کۆدی نوێ» هەڵبژێرە بۆ دروستکردنی یەکەم داشکاندن.') : undefined} />
        : <>
          <Toolbar className="adm-coupon-tools">
            <SearchInput value={query} inputRef={search} onChange={setQuery} debounceMs={100}
              label={loc('ابحث عن كود', 'Search codes', 'گەڕان بەدوای کۆد')}
              placeholder={phone ? loc('بحث', 'Search', 'گەڕان') : loc('ابحث عن كود', 'Search codes', 'گەڕان بەدوای کۆد')} />
            {phone
              ? <SortSelect options={options.map(o => ({ id: o.id, label: `${o.label} (${o.count})` }))} value={filter} onChange={setFilter} label={statusLabel} />
              : <StatusTabs options={options} value={filter} onChange={setFilter} label={statusLabel} />}
          </Toolbar>
          {visible.length === 0 ? <EmptyState title={loc('لا توجد نتائج', 'No matching codes', 'هیچ کۆدێک نەدۆزرایەوە')}
            action={<Button onClick={reset}>{loc('مسح الفلاتر', 'Clear filters', 'سڕینەوەی پاڵێوەرەکان')}</Button>} />
            : <div className="adm-grid adm-coupons">
              {visible.map(({ row, status }) => (
                <CouponCard key={row.id} row={row} status={status} label={labels[status]} owner={owner}
                  onChange={next => {
                    setRows(prev => next ? prev.map(r => r.id === row.id ? next : r) : prev.filter(r => r.id !== row.id));
                    if (!next || filter !== 'all') search.current?.focus({ preventScroll: true });
                  }} />
              ))}
            </div>}
        </>}
    </div>
  );
}
