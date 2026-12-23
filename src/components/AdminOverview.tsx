import React, { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '../LanguageContext';
import { api, ApiError, type WalletTx, formatIqd, formatUsdCents, formatWalletIqd } from '../lib/api';
import { useWallet } from '../WalletContext';
import { useAuth } from '../AuthContext';
import { adminDate, EmptyState, PageHeader, Panel, StatusPill, useBackClose } from './adminKit';
import { OverviewTrend } from './admin/OverviewTrend';
import type { OrderDay } from './admin/overviewSeries';
import { ErrorState } from './ui/AsyncStates';
import { Button } from './ui/Button';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Skeleton, SkeletonGroup } from './ui/Skeleton';
import type { Tone } from './ui/Badge';
import { statusLabel } from './orders/format';
import {
  ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock, LifeBuoy, MessageSquare,
  RefreshCw, ShoppingCart, Wallet, X, type LucideIcon,
} from 'lucide-react';

interface OverviewStats {
  orders_total: number;
  orders_pending: number;
  orders_delivered: number;
  revenue_iqd?: number;
  users_total: number;
  pro_subscribers: number;
  plus_subscribers: number;
  investors: number;
  incoming_usd_cents?: number;
  outgoing_usd_cents?: number;
  pending_wallet_requests: number;
  open_community_requests: number;
  /** Tickets whose ball is on THIS side of the desk: `open` + `waiting_staff`
   *  (worker/routes/admin.ts). `waiting_customer` is not a queue. */
  support_tickets_waiting: number;
  /** Order threads with a customer line no staff member has seen, and
   *  complaints still `submitted`/`under_review` (worker/routes/adminChats.ts).
   *  Absent from an older Worker, hence optional. */
  support_chats_unread?: number;
  support_complaints_open?: number;
}

interface RecentOrder {
  id: string;
  status: string;
  total_iqd?: number;
  created_at: string;
  user_id?: string;
}

type PendingWalletRequest = WalletTx & { email?: string; username?: string };

const EMPTY_STATS: OverviewStats = {
  orders_total: 0,
  orders_pending: 0,
  orders_delivered: 0,
  revenue_iqd: 0,
  users_total: 0,
  pro_subscribers: 0,
  plus_subscribers: 0,
  investors: 0,
  incoming_usd_cents: 0,
  outgoing_usd_cents: 0,
  pending_wallet_requests: 0,
  open_community_requests: 0,
  support_tickets_waiting: 0,
};

/**
 * The owner's exchange rates at a glance (FX programme plan §12). Its own
 * chunk, mounted for `can_write_cost === true` only — the same fail-closed
 * hint as «التسعير والشحن»; the server refuses everyone else regardless.
 */
const OwnerRatesCard = React.lazy(() => import('./admin/OwnerRatesCard'));

/** A status is information: a flat chip in its semantic tone (build plan §5). */
const ORDER_STATUS_TONES: Record<string, Tone> = {
  pending: 'warning',
  confirmed: 'info',
  processing: 'info',
  shipped: 'info',
  delivered: 'success',
  cancelled: 'danger',
};
interface Overview {
  stats: OverviewStats;
  can_move_money: boolean;
  pending_wallet_requests: PendingWalletRequest[];
  recent_orders: RecentOrder[];
  daily_orders?: OrderDay[];
  previous_daily_orders?: OrderDay[];
}

type Decision = { req: PendingWalletRequest; status: 'approved' | 'rejected' };

const count = (n: number) => <bdi dir="ltr" className="adm-num">{n.toLocaleString('en')}</bdi>;

// A recorded amount takes precedence over converting the ledger at today's rate.
function walletAmount(req: PendingWalletRequest, exchangeRate: number) {
  const iqd = req.withdrawal?.declared_amount_iqd ?? req.deposit?.declared_amount_iqd ?? req.amount_iqd;
  return iqd != null ? formatIqd(iqd) : formatWalletIqd(req.amount, exchangeRate);
}

function Queue({ label, value, icon: Icon, onClick }: {
  label: string;
  value: number;
  icon: LucideIcon;
  onClick?: () => void;
}) {
  const { dir } = useLanguage();
  const Arrow = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const tile = (
    <span className={onClick ? 'h-full' : 'h-full shadow-xs'}>
      <span className="adm-ov-queue" data-waiting={value > 0 || undefined}>
        <span className="adm-ov-symbol"><Icon aria-hidden="true" size={20} /></span>
        <span className="adm-grow">{label}</span>
        <strong>{count(value)}</strong>
        {onClick && <Arrow aria-hidden="true" size={16} />}
      </span>
    </span>
  );
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 text-start rounded-xl no-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      {tile}
    </button>
  ) : <div>{tile}</div>;
}

export default function AdminOverview({ onNavigateTab }: { onNavigateTab?: (tab: string, filter?: 'pending') => void }) {
  const { dir, lang, loc } = useLanguage();
  const { exchangeRate } = useWallet();
  const { user } = useAuth();
  const canSeeRates = user?.can_write_cost === true;
  const [data, setData] = useState<Overview | null>(null);
  const [updated, setUpdated] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<Decision['status'] | null>(null);
  const stats = data?.stats ?? EMPTY_STATS;
  const money = data?.can_move_money === true && user?.can_move_money !== false;
  const Arrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const support = (stats.support_tickets_waiting || 0) +
    (stats.support_chats_unread || 0) +
    (stats.support_complaints_open || 0);

  const fetchOverviewData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.get<Overview>('/api/admin/overview', { signal });
      if (signal?.aborted) return;
      setData(result);
      setUpdated(new Date());
    } catch (e) {
      if (signal?.aborted) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setData(null);
        setUpdated(null);
      }
      setError(e);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchOverviewData(controller.signal);
    return () => controller.abort();
  }, [fetchOverviewData]);

  function review(req: PendingWalletRequest, status: Decision['status']) {
    setNote('');
    setCompleted(null);
    setActionError(null);
    setDecision({ req, status });
  }

  useBackClose(!!decision, () => { if (!saving) setDecision(null); });
  const rejecting = decision?.status === 'rejected';
  const reasonRequired = rejecting && (decision.req.type === 'deposit' || !!decision.req.withdrawal);
  const approve = loc('موافقة', 'Approve', 'پەسەندکردن');
  const reject = loc('رفض', 'Reject', 'ڕەتکردنەوە');
  const deposit = loc('إيداع', 'Deposit', 'دانان');
  const withdrawal = loc('سحب', 'Withdrawal', 'کێشانەوە');

  async function decideWallet() {
    if (!decision || saving || !money || loading || error != null) return;
    const { req, status } = decision;
    const wd = req.type === 'withdrawal' ? req.withdrawal : null;
    const isDeposit = req.type === 'deposit';
    const adminNote = rejecting ? note.trim() || undefined : undefined;
    if (reasonRequired && (!adminNote || adminNote.length < 3)) return;
    setSaving(true);
    setActionError(null);
    try {
      if (wd) {
        const base = `/api/wallet/admin/withdrawals/${wd.id}`;
        if (status === 'approved') await api.post(`${base}/approve`, {});
        else await api.post(`${base}/reject`, { reason: (adminNote ?? '').trim() });
      } else if (isDeposit) {
        const base = `/api/wallet/admin/deposits/${req.id}`;
        if (status === 'approved') await api.post(`${base}/approve`, {});
        else await api.post(`${base}/reject`, { reason: (adminNote ?? '').trim() });
      } else {
        await api.post(`/api/admin/wallet-requests/${req.id}/decide`, { status, adminNote });
      }
      setDecision(null);
      setCompleted(status);
      // Never offer a second decision from stale data if the follow-up read fails.
      setData((old) => old && ({
        ...old,
        pending_wallet_requests: old.pending_wallet_requests.filter((row) => row.id !== req.id),
      }));
      await fetchOverviewData();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : loc('تعذّر تنفيذ الإجراء', 'Action failed', 'کردارەکە سەرنەکەوت'));
    } finally {
      setSaving(false);
    }
  }

  const delivered = stats.orders_total ? stats.orders_delivered / stats.orders_total : null;
  const walletTitle = loc('طلبات المحفظة', 'Wallet requests', 'داواکارییەکانی جزدان');
  const ordersTitle = loc('أحدث الطلبات', 'Recent orders', 'دوایین داواکارییەکان');
  const viewAll = (tab: string, title: string) => onNavigateTab && (
    <Button variant="ghost" size="sm" onClick={() => onNavigateTab(tab)} iconEnd={<Arrow size={15} />}
      aria-label={loc('عرض الكل', 'View all', 'هەموو ببینە') + ' · ' + title}>
      {loc('عرض الكل', 'View all', 'هەموو ببینە')}
    </Button>
  );

  return (
    <div className="adm-ov" dir={dir}>
      <PageHeader
        title={loc('لوحة القيادة والإحصائيات', 'Dashboard and statistics', 'داشبۆرد و ئامارەکان')}
        subtitle={updated && <span role="status" className="adm-ov-updated">
          {loc('آخر تحديث', 'Last updated', 'دوایین نوێکردنەوە')} · {adminDate(updated, lang, { time: true })}
        </span>}
        primary={{
          label: loc('تحديث', 'Refresh', 'نوێکردنەوە'),
          icon: <RefreshCw size={16} />, loading, disabled: saving || !!decision,
          onClick: () => { setCompleted(null); return fetchOverviewData(); },
        }}
      />

      {error != null && (!data ? <ErrorState error={error} onRetry={() => fetchOverviewData()} /> : (
        <div role="alert" className="lv-alert lv-alert-danger">
          {loc('تعذّر التحديث. تظهر آخر بيانات متاحة. حدّث الصفحة قبل مراجعة المحفظة.',
            'Refresh failed. Showing the last available data. Refresh before reviewing wallet requests.',
            'نوێکردنەوە سەرنەکەوت. دوایین داتاکان پیشان دەدرێن. پێش پشکنینی جزدان نوێی بکەرەوە.')}
        </div>
      ))}
      {!data && loading && (
        <SkeletonGroup>
          <div className="adm-ov-skeleton">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="adm-ov-loading" />)}</div>
          <Skeleton className="adm-ov-loading" />
        </SkeletonGroup>
      )}
      {data && (
        <>
          <div className="adm-ov-pair">
            {!!data.daily_orders?.length && (
              <OverviewTrend days={data.daily_orders} previous={data.previous_daily_orders} showMoney={money} />
            )}
            <Panel as="h3" className="adm-ov-queues" title={loc('بحاجة إلى متابعة', 'Needs attention', 'پێویستی بە بەدواداچوونە')}>
              <Queue label={loc('طلبات قيد الانتظار', 'Pending orders', 'داواکارییە چاوەڕوانەکان')}
                icon={Clock} value={stats.orders_pending} onClick={onNavigateTab && (() => onNavigateTab('orders', 'pending'))} />
              <Queue label={loc('طلبات المحفظة المعلّقة', 'Pending wallet requests', 'داواکارییە هەڵپەسێردراوەکانی جزدان')}
                icon={Wallet} value={stats.pending_wallet_requests} onClick={money && onNavigateTab ? () => onNavigateTab('wallet_requests') : undefined} />
              <Queue label={loc('بانتظار رد الدعم', 'Awaiting support', 'چاوەڕێی وەڵامی پشتگیری')}
                icon={LifeBuoy} value={support} onClick={onNavigateTab && (() => onNavigateTab('support'))} />
              <Queue label={loc('طلبات المجتمع المفتوحة', 'Open community requests', 'داواکارییە کراوەکانی کۆمەڵگە')}
                icon={MessageSquare} value={stats.open_community_requests} onClick={onNavigateTab && (() => onNavigateTab('community'))} />
            </Panel>
          </div>

          <section className="adm-ov-summary adm-panel" aria-label={loc('إجماليات المتجر', 'Store totals', 'کۆی گشتیی فرۆشگا')}>
            {money && stats.revenue_iqd != null && (
              <div>
                {loc('إجمالي الإيرادات', 'Lifetime revenue', 'کۆی داهات')}
                <strong><bdi dir="ltr">{formatIqd(stats.revenue_iqd)}</bdi></strong>
                <small>{loc('باستثناء الطلبات الملغاة', 'Excludes cancellations', 'بەبێ داواکارییە هەڵوەشاوەکان')}</small>
              </div>
            )}
            <button type="button" disabled={!onNavigateTab} onClick={() => onNavigateTab?.('orders')}>
              {loc('إجمالي الطلبات', 'Total orders', 'کۆی داواکارییەکان')}
              <strong>{count(stats.orders_total)}</strong>
              <small>{loc('عرض الطلبات', 'View orders', 'داواکارییەکان ببینە')} <Arrow size={14} aria-hidden="true" /></small>
            </button>
            <div className="adm-ov-delivery">
              {loc('نسبة التوصيل', 'Delivery rate', 'ڕێژەی گەیاندن')}
              <strong><bdi dir="ltr">{delivered == null ? '—' : (delivered * 100).toFixed(1) + '%'}</bdi></strong>
              <small>{loc('تم توصيلها', 'Delivered', 'گەیەندراو')} {count(stats.orders_delivered)}</small>
              {delivered != null && (
                <svg viewBox="0 0 40 40" aria-hidden="true">
                  <circle cx="20" cy="20" r="16" />
                  <circle cx="20" cy="20" r="16" pathLength="100" strokeDasharray={`${delivered * 100} 100`} />
                </svg>
              )}
            </div>
            <button type="button" disabled={!onNavigateTab} onClick={() => onNavigateTab?.('users')}>
              {loc('المستخدمون', 'Users', 'بەکارهێنەران')} <Arrow size={14} aria-hidden="true" />
              <strong>{count(stats.users_total)}</strong>
              <small>
                <bdi dir="ltr">Pro {count(stats.pro_subscribers)}</bdi> · <bdi dir="ltr">Plus {count(stats.plus_subscribers)}</bdi> ·
                <span>{loc('المستثمرون', 'Investors', 'وەبەرهێنەران')} {count(stats.investors)}</span>
              </small>
            </button>
          </section>

          <div className="adm-ov-pair adm-ov-lists">
            <Panel as="h3" flush title={ordersTitle} actions={viewAll('orders', ordersTitle)}>
              {data.recent_orders.length === 0 ? (
                <EmptyState icon={<ShoppingCart />} title={loc('لا توجد طلبات بعد', 'No orders yet', 'هێشتا هیچ داواکارییەک نییە')} />
              ) : data.recent_orders.map((o) => (
                <a key={o.id} className="adm-ov-order" href={`/admin?tab=orders&order=${encodeURIComponent(o.id)}`}>
                  <span>
                    <bdi dir="ltr">{o.id}</bdi>
                    <small>{adminDate(o.created_at, lang, { time: true })}</small>
                  </span>
                  {money && o.total_iqd != null && <strong><bdi dir="ltr">{formatIqd(o.total_iqd)}</bdi></strong>}
                  <StatusPill tone={ORDER_STATUS_TONES[o.status] ?? 'neutral'}>{statusLabel(lang, o.status)}</StatusPill>
                  <Arrow size={15} aria-hidden="true" />
                </a>
              ))}
            </Panel>

            {(money || canSeeRates) && (
              <div className="adm-ov-wallet">
                {canSeeRates && (
                  <React.Suspense fallback={null}>
                    <OwnerRatesCard key={updated?.getTime()} onOpen={onNavigateTab ? () => onNavigateTab('pricing') : undefined} />
                  </React.Suspense>
                )}
                {money && <Panel as="h3" flush title={walletTitle} actions={viewAll('wallet_requests', walletTitle)}>
                  {stats.incoming_usd_cents != null && stats.outgoing_usd_cents != null && (
                    <div className="adm-ov-totals">
                      <div>
                        {loc('الإيداعات المعتمدة', 'Approved deposits', 'دانانە پەسەندکراوەکان')}
                        <strong><bdi dir="ltr">{formatWalletIqd(stats.incoming_usd_cents, exchangeRate)}</bdi></strong>
                      </div>
                      <div>
                        {loc('السحوبات المعتمدة', 'Approved withdrawals', 'کێشانەوە پەسەندکراوەکان')}
                        <strong><bdi dir="ltr">{formatWalletIqd(stats.outgoing_usd_cents, exchangeRate)}</bdi></strong>
                      </div>
                    </div>
                  )}
                  {completed && <div className="lv-alert lv-alert-success" role="status">
                    {completed === 'approved'
                      ? loc('تمت الموافقة على الطلب', 'Request approved', 'داواکارییەکە پەسەند کرا')
                      : loc('تم رفض الطلب', 'Request rejected', 'داواکارییەکە ڕەت کرایەوە')}
                  </div>}
                  {!data.pending_wallet_requests.length && !loading && error == null && (
                    <EmptyState icon={<CheckCircle2 />} title={loc('لا توجد طلبات معلّقة', 'No pending requests', 'هیچ داواکارییەکی هەڵپەسێردراو نییە')} />
                  )}
                  {data.pending_wallet_requests.map((req) => (
                    <div key={req.id} className="adm-ov-request">
                      <div className="adm-grow">
                        <div className="adm-row" data-wrap="">
                          {req.type === 'deposit' ? deposit : withdrawal}
                          <strong><bdi dir="ltr">{walletAmount(req, exchangeRate)}</bdi></strong>
                          <bdi dir="ltr" className="adm-muted adm-small">{formatUsdCents(req.amount)}</bdi>
                        </div>
                        <small>
                          <bdi>{req.email || req.username || '—'}</bdi>
                          {req.paymentMethod && <> · <bdi>{req.paymentMethod}</bdi></>}
                        </small>
                      </div>
                      {req.type === 'withdrawal' && req.withdrawal && req.withdrawal.state !== 'requested' ? (
                        <Button size="sm" variant="ghost" iconEnd={<Arrow size={15} />}
                          onClick={() => onNavigateTab?.('wallet_requests')} disabled={!onNavigateTab}>
                          {req.withdrawal.state === 'approved'
                            ? loc('موافق على المعالجة', 'Approved for processing', 'پەسەندکراو بۆ پرۆسە')
                            : req.withdrawal.state === 'processing'
                              ? loc('قيد المعالجة', 'Processing', 'لە پرۆسەدا')
                              : walletTitle}
                        </Button>
                      ) : (
                        <div className="adm-row">
                          <Button size="sm" variant="secondary" icon={<Check size={15} />}
                            onClick={() => review(req, 'approved')} disabled={loading || saving || error != null}>{approve}</Button>
                          <Button size="sm" variant="ghost" icon={<X size={15} />}
                            onClick={() => review(req, 'rejected')} disabled={loading || saving || error != null}>{reject}</Button>
                        </div>
                      )}
                    </div>
                  ))}
                </Panel>}
              </div>
            )}
          </div>
        </>
      )}
      {decision && (
        <ConfirmDialog
          open
          title={rejecting
            ? loc('رفض طلب المحفظة؟', 'Reject wallet request?', 'داواکاریی جزدان ڕەت دەکەیتەوە؟')
            : loc('تأكيد الموافقة على الطلب', 'Confirm approval', 'پەسەندکردن پشتڕاست بکەرەوە')}
          consequence={
            <span className="adm-ov-confirm">
              <strong>{decision.req.type === 'deposit' ? deposit : withdrawal} · <bdi dir="ltr">{walletAmount(decision.req, exchangeRate)}</bdi></strong>
              <bdi>{decision.req.email || decision.req.username || decision.req.id}</bdi>
              {!rejecting && decision.req.withdrawal && (
                <span>{loc('الموافقة للمعالجة فقط. يتم الدفع من طلبات المحفظة.',
                  'This approves processing only. Complete the payout in Wallet requests.',
                  'تەنها بۆ پرۆسەکردن پەسەند دەکرێت. پارەدان لە داواکارییەکانی جزدان تەواو بکە.')}</span>
              )}
              {rejecting && (
                <label>
                  {reasonRequired
                    ? loc('سبب الرفض (3 أحرف على الأقل)', 'Reason for rejection (at least 3 characters)', 'هۆکاری ڕەتکردنەوە (لانیکەم 3 پیت)')
                    : loc('سبب الرفض (اختياري)', 'Reason for rejection (optional)', 'هۆکاری ڕەتکردنەوە (ئارەزوومەندانە)')}
                  <textarea className="lv-input" rows={2} required={reasonRequired} value={note} disabled={saving}
                    onChange={(e) => { setNote(e.target.value); setActionError(null); }} />
                </label>
              )}
            </span>
          }
          destructive={rejecting}
          confirmLabel={rejecting ? reject : approve}
          confirmDisabled={reasonRequired && note.trim().length < 3}
          busy={saving}
          error={actionError}
          onCancel={() => setDecision(null)}
          onConfirm={decideWallet}
        />
      )}
    </div>
  );
}
