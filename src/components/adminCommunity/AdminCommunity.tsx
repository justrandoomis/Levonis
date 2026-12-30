/**
 * Platform administration of LEVO Community.
 *
 * Seven sections, one for each thing an admin actually has to do: see the
 * shape of the marketplace, act on a merchant, moderate the request board,
 * settle a dispute, move money, review standing and ratings, and set the
 * rules.
 *
 * TWO THINGS SHAPE EVERY SCREEN HERE.
 *
 * Suspending is not deleting. Nothing in this file removes a merchant, an
 * order, a review or a payout row. A suspended merchant stops trading and
 * keeps their whole history — and so do their customers, because punishing a
 * merchant must not erase what someone else bought (§46).
 *
 * A settlement is a decision on the record. Releasing or refunding a disputed
 * escrow appends events; it never edits amounts. So every money control here
 * asks for a REASON before it will act, and shows the full escrow event log
 * next to the decision rather than a summary of it (§45).
 *
 * These endpoints answer 404 on any merchant subdomain. This component is only
 * ever mounted inside the platform admin, on the apex host.
 */

import { communityRefund } from '@levonis/contracts/communityPayment';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Loader2, Search, BadgeCheck, Ban, ShieldCheck, Store, AlertTriangle, Wallet,
  Scale, Settings2, TrendingUp, ChevronLeft, Check, ClipboardList, Star, Printer, Paperclip,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { screenOwner, useScreenAccount } from '../../lib/chatAccount';
import { uploadChatFile } from '../../lib/chatUpload';
import { newClientId } from '../../lib/chatCards';
import MessageMedia from '../adminSupport/MessageMedia';
import { refreshSupportCounts } from '../adminSupport/supportCounts';
import { mergeThread, pollWhileVisible, settleThread, useThreadScroll } from '../../lib/supportThread';
import PrintPricingAdmin from './PrintPricingAdmin';
import CommunityGatePanel from './CommunityGatePanel';
import ReasonSheet, { type ReasonRequest } from './ReasonSheet';
import PayoutSheet from './PayoutSheet';
import PayoutQueue from './PayoutQueue';
import { useConfirm } from '../ui/ConfirmDialog';
import { usePrompt } from '../ui/PromptDialog';
import { toast } from '../ui/Toast';
import { StatusChip, type Tone } from '../ui/Badge';
import { refusalText } from '../../lib/refusalStrings';
import { useAuth } from '../../AuthContext';
import { CapabilityRefusal } from '../adminScope/CapabilityGrants';
import {
  adminCommunityApi, iqd, badgeLabel,
  type CommunityOverview, type AdminMerchantRow, type AdminMerchantProduct, type AdminComplaintRow,
  type AdminRequestRow, type AdminReviewRow, type AdminReputation, type AdminComplaintMessage,
} from '../../lib/merchant';
import VariantImg from '../ui/VariantImg';
import { Button } from '../ui/Button';
import { useLanguage } from '../../LanguageContext';
import { adminSubstitutionSides, reviewLang } from './reviewWords';
import { requestsApi, type CatalogMaterial } from '../community/requests/api';
import { DEMO_CARD_STRINGS } from './demoStrings';

// P1-05: the technical review queue loads only when an admin opens it.
const TechnicalReviewPanel = lazy(() => import('./TechnicalReviewPanel'));

type Section =
  | 'overview' | 'merchants' | 'board' | 'disputes' | 'finance' | 'reputation' | 'settings' | 'print';

export default function AdminCommunity({ dir }: { dir: 'ltr' | 'rtl' }) {
  const rtl = dir === 'rtl';
  const { lang } = useLanguage();
  const t: T = (ar, en, ckb) => (lang === 'ckb' && ckb ? ckb : rtl ? ar : en);
  const [section, setSection] = useState<Section>('overview');
  /** «النزاعات والشكاوى» is the disputes desk (DECISIONS row 261): owner, full admins, an assistant with DISPUTES. */
  const canHandleDisputes = useAuth().user?.can_handle_disputes === true;

  const SECTIONS: Array<{ id: Section; label: string; icon: React.ElementType }> = [
    { id: 'overview', label: t('نظرة عامة', 'Overview'), icon: TrendingUp },
    { id: 'merchants', label: t('التجار والمتاجر', 'Merchants & stores'), icon: Store },
    { id: 'board', label: t('الطلبات والعروض', 'Requests & offers'), icon: ClipboardList },
    ...(canHandleDisputes ? [{ id: 'disputes' as const, label: t('النزاعات والشكاوى', 'Disputes'), icon: Scale }] : []),
    { id: 'finance', label: t('الأموال', 'Money'), icon: Wallet },
    { id: 'reputation', label: t('التقييمات والسمعة', 'Reviews & reputation'), icon: Star },
    { id: 'settings', label: t('الإعدادات', 'Settings'), icon: Settings2 },
    /* The numbers behind every print estimate. They live here rather than in
       the code because the price of a kilo of PETG in Baghdad is not a
       constant — the owner changes it, and the next quote follows. */
    { id: 'print', label: t('تسعير الطباعة', 'Print pricing'), icon: Printer },
  ];

  return (
    <div className="text-text-primary">
      <div className="flex gap-1.5 overflow-x-auto hide-scrollbar mb-6 pb-1">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            onClick={() => setSection(s.id)}
            className={`shrink-0 flex items-center gap-2 px-4 min-h-[42px] rounded-full text-[13px] font-semibold border transition-colors ${
              section === s.id
                ? 'border-transparent bg-[var(--clay-well-bg)] text-text-primary shadow-press'
                : 'border-border-subtle bg-surface-raised text-text-secondary shadow-xs hover:text-text-primary'
            }`}
          >
            <s.icon className="w-4 h-4" />
            {s.label}
          </button>
        ))}
      </div>

      {section === 'overview' && <Overview t={t} canHandleDisputes={canHandleDisputes} />}
      {section === 'merchants' && <Merchants t={t} />}
      {section === 'board' && <Board t={t} />}
      {section === 'disputes' && (canHandleDisputes ? <Disputes t={t} /> : <CapabilityRefusal code="DISPUTES_FORBIDDEN" />)}
      {section === 'finance' && <Finance t={t} />}
      {section === 'reputation' && <Reputation t={t} />}
      {section === 'settings' && (
        <div className="space-y-4">
          {/* The door comes first: an admin opening this screen during
              maintenance is far more likely to be here for the switch than
              for a commission percentage. */}
          <CommunityGatePanel t={t} />
          <DemoDataCard />
          <SettingsSection t={t} />
        </div>
      )}
      {section === 'print' && <PrintPricingAdmin dir={dir} />}
    </div>
  );
}

/** Arabic, English, and — where the screen has it — real Sorani (DECISIONS row 183). */
type T = (ar: string, en: string, ckb?: string) => string;

/**
 * A refused admin action, in words from the refusal table — never the
 * server's raw sentence (which is English whatever the admin reads). The code
 * rides along in brackets: an admin reporting a problem needs it.
 */
function refused(e: unknown, t: T): string {
  const code = e instanceof ApiError ? e.code ?? '' : '';
  const text = refusalText(code, t('ar', 'en', 'ckb') as 'ar' | 'en' | 'ckb', t('تعذّر تنفيذ الإجراء.', 'The action could not be completed.', 'نەتوانرا کردارەکە ئەنجام بدرێت.'));
  return code ? `${text} (${code})` : text;
}

/**
 * «الشكاوى» in the support console (src/components/adminSupport/SupportQueue.tsx)
 * — THIS screen, the same list and the same detail, not a copy of them. The
 * owner looked for one place to answer customers; a complaint desk that
 * existed only three menus deep under the community panel was not in it.
 */
export function ComplaintsDesk({ dir }: { dir: 'ltr' | 'rtl' }) {
  useScreenAccount();
  const { lang } = useLanguage();
  const rtl = dir === 'rtl';
  const t: T = (ar, en, ckb) => (lang === 'ckb' && ckb ? ckb : rtl ? ar : en);
  return <Disputes t={t} />;
}

// ---------------------------------------------------------------- overview

function Overview({ t, canHandleDisputes }: { t: T; canHandleDisputes: boolean }) {
  const [d, setD] = useState<CommunityOverview | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    adminCommunityApi
      .overview()
      .then(setD)
      .catch((e) => setErr(e instanceof ApiError ? e.message : 'error'));
  }, []);

  if (err) return <Err text={err} />;
  if (!d) return <Spin />;

  // Escrow by state, because "how much money is the platform holding right
  // now" is the first question an operator asks and the hardest to get from
  // a list of orders.
  const held = d.escrows.find((e) => e.state === 'held');
  const disputed = d.escrows.find((e) => e.state === 'disputed');

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-gold font-bold text-[13px] mb-3">{t('الأموال المحتجزة الآن', 'Money held right now')}</h3>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat
            label={t('محتجز في الضمان', 'In escrow')}
            value={iqd(held?.total ?? 0)}
            sub={t(`${held?.n ?? 0} طلب`, `${held?.n ?? 0} orders`)}
            accent
          />
          <Stat
            label={t('متنازع عليه', 'Disputed')}
            value={iqd(disputed?.total ?? 0)}
            sub={t(`${disputed?.n ?? 0} طلب`, `${disputed?.n ?? 0} orders`)}
            danger={!!disputed?.n}
          />
          {/* Money that moved and stayed (audit 04 #22): custom work from
              funding on, plus store sales — nothing cancelled or refunded. */}
          <Stat
            label={t('إجمالي المبيعات', 'Gross volume')}
            value={iqd(d.orders.gross + (d.store_sales?.gross ?? 0))}
            sub={t('طلبات مخصصة + متاجر، بلا الملغى والمسترد', 'Custom + store orders, cancelled and refunded excluded')}
          />
          {/* The platform's commission is its profit — the owner's and the
              financial role's only (§11); an assistant gets null and no tile. */}
          {d.orders.fees !== null && (
            <Stat
              label={t('عمولة المنصة', 'Platform fees')}
              value={iqd((d.orders.fees ?? 0) + (d.store_sales?.fees ?? 0))}
              accent
            />
          )}
        </div>
      </div>

      <div>
        <h3 className="text-gold font-bold text-[13px] mb-3">{t('المجتمع', 'The community')}</h3>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat
            label={t('التجار', 'Merchants')}
            value={String(d.merchants.total)}
            sub={t(
              `${d.merchants.verified} موثّق · ${d.merchants.suspended} موقوف`,
              `${d.merchants.verified} verified · ${d.merchants.suspended} suspended`
            )}
          />
          <Stat
            label={t('المتاجر', 'Stores')}
            value={`${d.stores.active}/${d.stores.total}`}
            sub={t('نشط', 'active')}
          />
          <Stat
            label={t('المنتجات', 'Products')}
            value={`${d.products.active}/${d.products.total}`}
            sub={t('منشور', 'published')}
          />
          <Stat
            label={t('الطلبات المفتوحة', 'Open requests')}
            value={String(d.requests.open)}
            sub={t(`${d.offers.total} عرض`, `${d.offers.total} offers`)}
          />
        </div>
      </div>

      {/* The complaints counter belongs to the disputes desk; the server sends null outside it. */}
      {canHandleDisputes && d.complaints && d.complaints.open > 0 && (
        <div className="lv-alert lv-alert-warning flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-warning shrink-0" />
          <p className="text-text-primary text-[13px]">
            {t(
              `${d.complaints.open} شكوى تنتظر المراجعة.`,
              `${d.complaints.open} complaints are waiting for review.`
            )}
          </p>
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------- merchants

/**
 * WHAT A SHOPPER SEES, from the two separate sanctions (audit 04 B2).
 *
 * The merchant row and the store row are two decisions and neither writes the
 * other, so the panel derives the store's EFFECTIVE state from both: a store
 * whose own row says `active` is still shut while its merchant is suspended.
 */
function storeState(m: AdminMerchantRow, t: T): { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } | null {
  if (!m.store_id) return null;
  if (m.store_status === 'suspended') return { label: t('المتجر موقوف من الإدارة', 'Store suspended by Levonis'), tone: 'bad' };
  if (m.status === 'suspended') return { label: t('المتجر غير متاح — التاجر موقوف', 'Store unavailable — merchant suspended'), tone: 'bad' };
  if (m.store_status === 'paused') return { label: t('المتجر متوقف بقرار التاجر', 'Paused by the merchant'), tone: 'muted' };
  if (m.status === 'restricted') return { label: t('المتجر مفتوح — التاجر مقيّد', 'Store open — merchant restricted'), tone: 'warn' };
  return { label: t('المتجر مفتوح', 'Store open'), tone: 'ok' };
}

function Merchants({ t }: { t: T }) {
  const [rows, setRows] = useState<AdminMerchantRow[] | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<AdminMerchantRow | null>(null);
  // Per-row feedback, in place of a native alert: an error, or what the
  // decision left in force («ما زال المتجر موقوفًا»).
  const [notes, setNotes] = useState<Record<string, { text: string; error?: boolean }>>({});
  const [ask, setAsk] = useState<ReasonRequest | null>(null);

  const load = useCallback(() => {
    adminCommunityApi.merchants(q).then((d) => setRows(d.merchants)).catch(() => setRows([]));
  }, [q]);
  useEffect(load, [load]);

  if (open) return <MerchantDetail merchant={open} t={t} onBack={() => { setOpen(null); load(); }} />;
  if (rows === null) return <Spin />;

  const note = (id: string, text: string, error = false) => setNotes((n) => ({ ...n, [id]: { text, error } }));

  /** One decision, with its row locked while it is in flight. */
  async function act(m: AdminMerchantRow, fn: () => Promise<string | void>) {
    setBusy(m.id);
    setNotes((n) => ({ ...n, [m.id]: { text: '' } }));
    try {
      const after = await fn();
      if (after) note(m.id, after);
      load();
    } catch (e) {
      note(m.id, e instanceof ApiError ? e.message : t('تعذّر الحفظ.', 'Could not save.'), true);
    } finally {
      setBusy('');
    }
  }

  /** Where the STORE stands after a merchant decision — said, never assumed. */
  const afterMerchant = (storeStatus: string | null | undefined): string =>
    storeStatus === 'suspended'
      ? t('ما زال المتجر موقوفًا بقرار منفصل — أعد فتحه إن كان ذلك مقصودًا.', 'The store is still suspended by its own decision — re-open it if that is intended.')
      : storeStatus === 'paused'
        ? t('المتجر متوقف بقرار التاجر نفسه، ويعيد فتحه متى شاء.', 'The store is paused by the merchant, who re-opens it when they choose.')
        : '';

  /** A sanction that needs a reason: asked in the sheet, then sent. */
  const sanction = (m: AdminMerchantRow, req: Omit<ReasonRequest, 'onConfirm'>, send: (reason: string) => Promise<string | void>) =>
    setAsk({
      ...req,
      onConfirm: async (reason) => {
        setBusy(m.id);
        try {
          const after = await send(reason);
          note(m.id, after || '');
          load();
        } finally {
          setBusy('');
        }
      },
    });

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="w-4 h-4 text-text-muted absolute start-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
        <input
          className="lv-input min-h-[44px] rounded-full ps-10 pe-4 text-[13px]"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('ابحث باسم التاجر أو المتجر…', 'Search by merchant or store name…')}
          aria-label={t('بحث', 'Search')}
          name="merchant-search"
          autoComplete="off"
        />
      </div>

      {!rows.length && <Empty text={t('لا يوجد تجار', 'No merchants')} />}

      {rows.map((m) => {
        const state = storeState(m, t);
        const rowBusy = busy === m.id;
        const address = m.store_url ? m.store_url.replace(/^https?:\/\//, '') : m.store_slug ? `@${m.store_slug}` : '';
        return (
          <div key={m.id} className="lv-surface p-4" data-admin-merchant={m.id}>
            <div className="flex items-start justify-between gap-3 mb-3">
              <button onClick={() => setOpen(m)} className="min-w-0 text-start">
                <div className="flex items-center gap-1.5">
                  <span className="text-text-primary font-semibold text-[14px] truncate">{m.name}</span>
                  {!!m.verified && <BadgeCheck className="w-4 h-4 text-gold shrink-0" aria-label={t('موثّق', 'Verified')} />}
                </div>
                <p className="text-text-muted text-[11.5px] truncate">
                  <span dir="ltr" translate="no">{address || t('لا يوجد متجر', 'no store')}</span> · {m.owner_email}
                </p>
                <div className="flex items-center gap-2 mt-1 text-[11px]">
                  <span className="text-gold/80">{badgeLabel(m.badge_override || m.badge, (ar, en) => t(ar, en))}</span>
                  {!!m.rating_count && (
                    <span className="text-text-muted tabular-nums">
                      {(m.rating_avg_x100 / 100).toFixed(1)} ★ ({m.rating_count})
                    </span>
                  )}
                  <span className="text-text-muted">
                    {t(`${m.completed_orders} مكتمل`, `${m.completed_orders} completed`)}
                  </span>
                </div>
              </button>
              <StatusPill status={m.status} t={t} />
            </div>

            {state && (
              <p
                className={`text-[11.5px] mb-3 ${
                  state.tone === 'bad' ? 'text-danger' : state.tone === 'warn' ? 'text-warning' : state.tone === 'ok' ? 'text-success' : 'text-text-muted'
                }`}
                data-store-state
              >
                {state.label}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <Act
                label={m.verified ? t('إلغاء التوثيق', 'Unverify') : t('توثيق', 'Verify')}
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
                disabled={rowBusy}
                onClick={() => act(m, () => adminCommunityApi.verify(m.id, !m.verified).then(() => undefined))}
              />
              {m.status === 'suspended' ? (
                <Act
                  label={t('إعادة تفعيل التاجر', 'Restore merchant')}
                  icon={<Check className="w-3.5 h-3.5" />}
                  disabled={rowBusy}
                  onClick={() => act(m, async () => afterMerchant((await adminCommunityApi.setStatus(m.id, 'active', '')).store_status))}
                />
              ) : (
                <>
                  {m.status === 'restricted' ? (
                    <Act
                      label={t('رفع التقييد', 'Lift restriction')}
                      icon={<Check className="w-3.5 h-3.5" />}
                      disabled={rowBusy}
                      onClick={() => act(m, async () => afterMerchant((await adminCommunityApi.setStatus(m.id, 'active', '')).store_status))}
                    />
                  ) : (
                    <Act
                      label={t('تقييد', 'Restrict')}
                      disabled={rowBusy}
                      onClick={() =>
                        sanction(
                          m,
                          {
                            title: t(`تقييد ${m.name}`, `Restrict ${m.name}`),
                            consequence: t(
                              'يبقى المتجر ظاهرًا، ولا يستقبل التاجر طلبات جديدة ولا عروضًا حتى يُرفع التقييد.',
                              'The store stays visible; the merchant takes no new orders or offers until the restriction is lifted.'
                            ),
                            confirmLabel: t('قيّد التاجر', 'Restrict merchant'),
                            danger: true,
                          },
                          async (reason) => afterMerchant((await adminCommunityApi.setStatus(m.id, 'restricted', reason)).store_status)
                        )
                      }
                    />
                  )}
                  <Act
                    label={t('إيقاف التاجر', 'Suspend merchant')}
                    icon={<Ban className="w-3.5 h-3.5" />}
                    danger
                    disabled={rowBusy}
                    onClick={() =>
                      sanction(
                        m,
                        {
                          title: t(`إيقاف ${m.name}`, `Suspend ${m.name}`),
                          consequence: t(
                            'يتوقف التاجر عن كل بيع، ويظهر متجره للزبائن «غير متاح حاليًا». لا يُحذف شيء، ويبقى متجره كما هو عند إعادة التفعيل.',
                            'The merchant stops trading and their store shows as unavailable. Nothing is deleted, and the store is left exactly as it was when they are restored.'
                          ),
                          confirmLabel: t('أوقف التاجر', 'Suspend merchant'),
                          danger: true,
                        },
                        async (reason) => afterMerchant((await adminCommunityApi.setStatus(m.id, 'suspended', reason)).store_status)
                      )
                    }
                  />
                </>
              )}
              {/* Shutting a STOREFRONT is a different sanction from shutting
                  its merchant: a bad banner should not cancel work the merchant
                  already owes other customers. */}
              {m.store_id && (m.store_status === 'suspended' ? (
                <Act
                  label={t('إعادة فتح المتجر', 'Re-open store')}
                  icon={<Store className="w-3.5 h-3.5" />}
                  disabled={rowBusy || m.status === 'suspended'}
                  onClick={() => act(m, () => adminCommunityApi.setStoreStatus(m.store_id!, 'active', '').then(() => undefined))}
                />
              ) : (
                <Act
                  label={t('إيقاف المتجر فقط', 'Suspend store only')}
                  icon={<Store className="w-3.5 h-3.5" />}
                  danger
                  disabled={rowBusy}
                  onClick={() =>
                    sanction(
                      m,
                      {
                        title: t('إيقاف المتجر فقط', 'Suspend the store only'),
                        consequence: t(
                          'تظهر صفحة المتجر للزبائن «غير متاح حاليًا» ولا تُعرض منتجاته، ويبقى التاجر قادرًا على إكمال أعماله القائمة.',
                          'The storefront shows as unavailable and serves no products; the merchant can still finish the work they already owe.'
                        ),
                        confirmLabel: t('أوقف المتجر', 'Suspend store'),
                        danger: true,
                      },
                      (reason) => adminCommunityApi.setStoreStatus(m.store_id!, 'suspended', reason).then(() => undefined)
                    )
                  }
                />
              ))}
            </div>

            {m.store_status === 'suspended' && m.status === 'suspended' && (
              <p className="text-text-muted text-[11.5px] mt-2">
                {t('أعد تفعيل التاجر أولًا، ثم أعد فتح المتجر إن لزم.', 'Restore the merchant first, then re-open the store if needed.')}
              </p>
            )}
            {m.status_reason && (
              <p className="text-warning text-[11.5px] mt-2">
                {t('سبب حالة التاجر', 'Merchant status reason')}: {m.status_reason}
              </p>
            )}
            {m.store_status === 'suspended' && m.store_status_reason && (
              <p className="text-warning text-[11.5px] mt-1">
                {t('سبب إيقاف المتجر', 'Store suspension reason')}: {m.store_status_reason}
              </p>
            )}
            {notes[m.id]?.text && (
              <p
                role={notes[m.id].error ? 'alert' : 'status'}
                className={`text-[11.5px] mt-2 ${notes[m.id].error ? 'text-danger' : 'text-text-secondary'}`}
              >
                {notes[m.id].text}
              </p>
            )}
          </div>
        );
      })}

      <ReasonSheet request={ask} onClose={() => setAsk(null)} t={t} />
    </div>
  );
}

function MerchantDetail({ merchant, t, onBack }: { merchant: AdminMerchantRow; t: T; onBack: () => void }) {
  const [fin, setFin] = useState<Awaited<ReturnType<typeof adminCommunityApi.finance>> | null>(null);
  // The money routes answer an assistant-scope admin 403 FINANCIAL_SCOPE_REQUIRED
  // (audit 04 B2): that is a state to explain, not a spinner that never ends.
  const [finRefused, setFinRefused] = useState<'' | 'scope' | 'error'>('');
  const [rep, setRep] = useState(false);

  const load = useCallback(() => {
    adminCommunityApi
      .finance(merchant.id)
      .then((d) => {
        setFin(d);
        setFinRefused('');
      })
      .catch((e) => setFinRefused(e instanceof ApiError && e.code === 'FINANCIAL_SCOPE_REQUIRED' ? 'scope' : 'error'));
  }, [merchant.id]);
  useEffect(load, [load]);

  // The payout is asked in its own sheet (PayoutSheet): amount, note, and the
  // route's refusals in words — never a browser prompt or the raw English code.
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState('');

  // A merchant with no reviews yet is unreachable from the ratings list, and
  // that is exactly the merchant whose standing an admin most often has to
  // check before verifying them.
  if (rep) return <MerchantReputation id={merchant.id} name={merchant.name} t={t} onBack={() => setRep(false)} />;

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-text-secondary text-[13px]">
        <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
        {t('رجوع', 'Back')}
      </button>

      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-text-primary font-bold text-[15px]">{merchant.name}</h3>
          <p className="text-text-muted text-[12px] truncate">{merchant.owner_email}</p>
        </div>
        <Act
          label={t('السمعة والتقييمات', 'Reputation')}
          icon={<Star className="w-3.5 h-3.5" />}
          onClick={() => setRep(true)}
        />
      </div>

      {finRefused === 'scope' ? (
        <p className="lv-alert lv-alert-info text-text-secondary text-[12.5px]" data-finance-scope>
          {t(
            'رصيد التاجر وسجله المالي والتحويلات للمالك أو الدور المالي فقط.',
            "The merchant's balance, ledger and payouts are for the owner or a financial admin only."
          )}
        </p>
      ) : finRefused === 'error' ? (
        <Err text={t('تعذّر تحميل الأموال.', 'Could not load the money.')} />
      ) : !fin ? (
        <Spin />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Stat label={t('متاح', 'Available')} value={iqd(fin.balance.available_iqd)} accent />
            <Stat label={t('معلّق', 'Pending')} value={iqd(fin.balance.pending_iqd)} />
            <Stat label={t('مدفوع', 'Paid out')} value={iqd(Math.abs(fin.balance.paid_iqd))} />
          </div>

          <button
            onClick={() => {
              setPaid('');
              setPaying(true);
            }}
            disabled={fin.balance.available_iqd <= 0}
            className="lv-button lv-button-primary w-full"
          >
            <Wallet className="w-4 h-4" aria-hidden="true" />
            {t('تسجيل تحويل للتاجر', 'Record a payout')}
          </button>
          <p role="status" className={paid ? 'text-success text-[12px] -mt-2' : 'sr-only'}>
            {paid}
          </p>
          <PayoutSheet
            open={paying}
            merchant={merchant}
            available={fin.balance.available_iqd}
            onClose={() => setPaying(false)}
            onRecorded={(replayed) => {
              setPaid(
                replayed
                  ? t('هذا التحويل مسجّل مسبقًا — لم يُسجَّل مرتين.', 'That payout was already recorded — it was not recorded twice.')
                  : t('سُجّل التحويل.', 'Payout recorded.')
              );
              load();
            }}
            t={t}
          />
          <p className="text-text-muted text-[11px] -mt-2">
            {t(
              'يُسجَّل التحويل طلبَ سحب مدفوعًا: ينتقل المبلغ من «متاح» إلى «مدفوع» في السجل — الرصيد يظل مجموع الحركات ولا يُعدَّل يدويًا.',
              'A payout is recorded as a paid payout request: the amount moves from Available to Paid in the ledger — the balance stays a sum of entries and is never edited by hand.'
            )}
          </p>

          <Section title={t('الضمانات', 'Escrows')}>
            {!fin.escrows.length ? (
              <p className="text-text-muted text-[12.5px]">{t('لا توجد', 'None')}</p>
            ) : (
              <div className="space-y-2">
                {fin.escrows.map((e) => (
                  <div key={e.id} className="flex items-center justify-between gap-3 text-[12.5px]">
                    <span className="text-text-secondary truncate" dir="ltr">{e.community_order_id}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <EscrowPill state={e.state} t={t} />
                      <span className="text-text-primary font-semibold" dir="ltr">{iqd(e.gross_iqd)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title={t('سجل الحركات', 'Ledger')}>
            {!fin.ledger.length ? (
              <p className="text-text-muted text-[12.5px]">{t('لا توجد حركات', 'No entries')}</p>
            ) : (
              <div className="space-y-1.5">
                {fin.ledger.slice(0, 40).map((l) => (
                  <div key={String(l.id)} className="flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-text-secondary truncate">
                      {String(l.kind)} · {String(l.bucket ?? l.state ?? '')}
                    </span>
                    <span
                      className={`font-semibold shrink-0 ${Number(l.amount_iqd) < 0 ? 'text-text-muted' : 'text-gold'}`}
                      dir="ltr"
                    >
                      {Number(l.amount_iqd) < 0 ? '−' : '+'}
                      {iqd(Math.abs(Number(l.amount_iqd)))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </>
      )}

      <MerchantProducts merchantId={merchant.id} t={t} />
    </div>
  );
}

/**
 * A MERCHANT'S PRODUCTS, FOR MODERATION (audit 01 B9, audit 04 #27).
 *
 * The product hide had an endpoint and no control anywhere. It is Levonis's
 * own decision now, kept apart from the merchant's lifecycle (migration 0118):
 * the merchant cannot re-publish a hidden product, sees the reason given here,
 * and lifting the hide puts back exactly what they had chosen.
 */
function MerchantProducts({ merchantId, t }: { merchantId: string; t: T }) {
  const [rows, setRows] = useState<AdminMerchantProduct[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState<ReasonRequest | null>(null);

  const load = useCallback(() => {
    adminCommunityApi
      .merchantProducts(merchantId)
      .then((d) => setRows(d.products))
      .catch((e) => setErr(e instanceof ApiError ? e.message : t('تعذّر التحميل.', 'Could not load.')));
  }, [merchantId, t]);
  useEffect(load, [load]);

  async function lift(p: AdminMerchantProduct) {
    setBusy(p.id);
    setErr('');
    try {
      await adminCommunityApi.hideProduct(p.id, false);
      load();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : t('تعذّر الحفظ.', 'Could not save.'));
    } finally {
      setBusy('');
    }
  }

  return (
    <Section title={t('المنتجات', 'Products')}>
      {err && <p role="alert" className="text-danger text-[12px] mb-2">{err}</p>}
      {rows === null ? (
        !err && <Spin />
      ) : !rows.length ? (
        <p className="text-text-muted text-[12.5px]">{t('لا توجد منتجات', 'No products')}</p>
      ) : (
        <ul className="space-y-2" data-admin-products>
          {rows.map((p) => (
            <li key={p.id} className="flex items-center gap-3 min-w-0">
              {p.image ? (
                <VariantImg sizes="40px" src={p.image} alt="" width={40} height={40} loading="lazy" className="w-10 h-10 rounded-sm object-cover bg-surface-selected shrink-0" />
              ) : (
                <span className="w-10 h-10 rounded-sm bg-surface-selected shrink-0" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-text-primary text-[13px] font-semibold truncate" dir="auto">{p.name_ar || p.name}</p>
                <p className="text-[11px] truncate">
                  {p.admin_hidden ? (
                    <span className="text-danger">
                      {t('مخفي من الإدارة', 'Hidden by Levonis')}
                      {p.admin_hidden_reason ? ` — ${p.admin_hidden_reason}` : ''}
                    </span>
                  ) : (
                    <span className={p.live ? 'text-success' : 'text-text-muted'}>
                      {p.live ? t('ظاهر في المتجر', 'Live on the store') : t('غير منشور', 'Not published')}
                    </span>
                  )}
                </p>
              </div>
              {p.admin_hidden ? (
                <Act label={t('إظهار', 'Unhide')} disabled={busy === p.id} onClick={() => lift(p)} />
              ) : (
                <Act
                  label={t('إخفاء', 'Hide')}
                  danger
                  disabled={busy === p.id}
                  onClick={() =>
                    setAsk({
                      title: t('إخفاء المنتج', 'Hide the product'),
                      consequence: t(
                        'يختفي المنتج من المتجر فورًا، ولا يستطيع التاجر نشره حتى ترفع الإدارة الإخفاء. يرى التاجر السبب الذي تكتبه.',
                        'The product leaves the store at once, and the merchant cannot publish it until Levonis lifts the hide. The merchant sees the reason you write.'
                      ),
                      confirmLabel: t('أخفِ المنتج', 'Hide product'),
                      danger: true,
                      onConfirm: async (reason) => {
                        await adminCommunityApi.hideProduct(p.id, true, reason);
                        load();
                      },
                    })
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <ReasonSheet request={ask} onClose={() => setAsk(null)} t={t} />
    </Section>
  );
}

// ------------------------------------------------------- requests & offers

const REQUEST_STATES = [
  '', 'open', 'receiving_offers', 'offer_selected', 'in_progress',
  'delivered', 'completed', 'disputed', 'cancelled', 'expired',
] as const;

function requestStateLabel(s: string, t: T): string {
  switch (s) {
    case '': return t('الكل', 'All');
    case 'draft': return t('مسودة', 'Draft');
    case 'open': return t('مفتوح', 'Open');
    case 'receiving_offers': return t('يستقبل عروضًا', 'Receiving offers');
    case 'offer_selected': return t('تم اختيار عرض', 'Offer selected');
    case 'in_progress': return t('قيد التنفيذ', 'In progress');
    case 'delivered': return t('تم التسليم', 'Delivered');
    case 'completed': return t('مكتمل', 'Completed');
    case 'disputed': return t('نزاع', 'Disputed');
    case 'cancelled': return t('ملغي', 'Cancelled');
    case 'expired': return t('منتهي', 'Expired');
    default: return s;
  }
}

/**
 * The request board, moderated.
 *
 * The public board hides who is asking (§24). This one names them, because an
 * admin answering "who posted this and what became of it" cannot do it from
 * an anonymous list — and this screen only ever loads on the apex host, where
 * the API answers at all.
 */
function Board({ t }: { t: T }) {
  const [rows, setRows] = useState<AdminRequestRow[] | null>(null);
  const [state, setState] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const { loc } = useLanguage();

  const load = useCallback(() => {
    adminCommunityApi.requests(state, q).then((d) => setRows(d.requests)).catch(() => setRows([]));
  }, [state, q]);
  useEffect(load, [load]);

  if (open) return <RequestDetail id={open} t={t} onBack={() => { setOpen(null); load(); }} />;
  if (reviewing) {
    return (
      <Suspense fallback={<Spin />}>
        <TechnicalReviewPanel onBack={() => setReviewing(false)} />
      </Suspense>
    );
  }

  return (
    <div className="space-y-4">
      <Button size="sm" variant="secondary" onClick={() => setReviewing(true)} data-technical-review-open>
        {loc('المراجعة الفنية', 'Technical review', 'پێداچوونەوەی تەکنیکی')}
      </Button>
      <div className="relative">
        <Search className="w-4 h-4 text-text-muted absolute start-3 top-1/2 -translate-y-1/2" />
        <input
          className="lv-input min-h-[44px] rounded-full ps-10 pe-4 text-[13px]"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('ابحث بعنوان الطلب أو رقمه', 'Search by request title or id')}
        />
      </div>

      <div className="flex gap-1.5 overflow-x-auto hide-scrollbar pb-1">
        {REQUEST_STATES.map((s) => (
          <button
            key={s || 'all'}
            onClick={() => setState(s)}
            className={`shrink-0 min-h-[34px] px-3 rounded-full text-[12px] font-semibold border transition-colors ${
              state === s
                ? 'border-transparent bg-[var(--clay-well-bg)] text-text-primary shadow-press'
                : 'border-border-subtle bg-surface-raised text-text-secondary shadow-xs hover:text-text-primary'
            }`}
          >
            {requestStateLabel(s, t)}
          </button>
        ))}
      </div>

      {rows === null && <Spin />}
      {rows !== null && !rows.length && <Empty text={t('لا توجد طلبات', 'No requests')} />}

      {rows?.map((r) => (
        <button
          key={r.id}
          onClick={() => setOpen(r.id)}
          className="w-full text-start lv-surface p-4 transition-colors hover:bg-surface-raised"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-text-primary font-semibold text-[14px] truncate">{r.title}</p>
              <p className="text-text-muted text-[11.5px] truncate">
                {r.customer_name || r.customer_email} · {r.governorate || t('غير محدد', 'no location')}
              </p>
            </div>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 bg-white/[0.06] text-text-secondary">
              {requestStateLabel(r.state, t)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-[11.5px]">
            <span className="text-gold font-semibold">
              {t(`${r.offers_pending} عرض قيد الانتظار`, `${r.offers_pending} pending offers`)}
            </span>
            <span className="text-text-muted">
              {t(`${r.offers_total} إجمالي`, `${r.offers_total} total`)}
            </span>
            {r.budget_iqd ? (
              <span className="text-text-secondary" dir="ltr">{t('الميزانية', 'Budget')} {iqd(r.budget_iqd)}</span>
            ) : null}
            {r.community_order_id && (
              <span className="text-success">{t('يوجد طلب مرتبط', 'Has an order')}</span>
            )}
          </div>
        </button>
      ))}
    </div>
  );
}

function RequestDetail({ id, t, onBack }: { id: string; t: T; onBack: () => void }) {
  const { loc, lang } = useLanguage();
  const [d, setD] = useState<Awaited<ReturnType<typeof adminCommunityApi.request>> | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  // The admin's reasons are asked in the panel's own dialog, never the browser's own (W3-B).
  const [prompt, promptDialog] = usePrompt();
  // The live catalogue, for a substitute beyond the seed list (P1-05 review 5).
  const [catalogue, setCatalogue] = useState<CatalogMaterial[]>([]);

  const load = useCallback(() => {
    adminCommunityApi
      .request(id)
      .then(setD)
      .catch((e) => setErr(e instanceof ApiError ? e.message : 'error'));
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => {
    let live = true;
    requestsApi.catalog().then((c) => live && setCatalogue(c.materials ?? [])).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      load();
    } catch (e) {
      toast.error(refused(e, t));
    } finally {
      setBusy('');
    }
  }

  if (err) return <Err text={err} />;
  if (!d) return <Spin />;

  const r = d.request as Record<string, string | number | null>;
  const state = String(r.state ?? '');
  // A request with work under way or money settled is not something to sweep
  // off the board — that is a dispute decision, and the API refuses it here
  // too. The button is absent rather than disabled-with-a-tooltip.
  const removable = !['completed', 'in_progress', 'delivered'].includes(state);

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-text-secondary text-[13px]">
        <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
        {t('رجوع', 'Back')}
      </button>

      <div>
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-text-primary font-bold text-[15px]">{String(r.title ?? '')}</h3>
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/[0.06] text-text-secondary">
            {requestStateLabel(state, t)}
          </span>
        </div>
        <p className="text-text-muted text-[12px]">
          {String(r.customer_name ?? '')} · {String(r.customer_email ?? '')}
        </p>
      </div>

      {!!String(r.description ?? '') && (
        <Section title={t('الوصف', 'Description')}>
          <p className="text-text-secondary text-[12.5px] whitespace-pre-wrap">{String(r.description)}</p>
        </Section>
      )}

      <Section title={t('التفاصيل', 'Details')}>
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
          <Field label={t('الفئة', 'Category')} value={String(r.category || '—')} />
          <Field label={t('الكمية', 'Quantity')} value={String(r.quantity ?? 1)} />
          <Field label={t('المادة', 'Material')} value={String(r.material || '—')} />
          <Field label={t('اللون', 'Colour')} value={String(r.color || '—')} />
          <Field label={t('الأبعاد', 'Dimensions')} value={String(r.dimensions || '—')} />
          <Field label={t('المحافظة', 'Governorate')} value={String(r.governorate || '—')} />
          <Field label={t('الميزانية', 'Budget')} value={r.budget_iqd ? iqd(Number(r.budget_iqd)) : '—'} />
          <Field label={t('الموعد النهائي', 'Deadline')} value={String(r.deadline || '—')} />
        </div>
      </Section>

      {/* P1-05: a job of parts — each part with what it is made in. */}
      {(d.model?.parts.length ?? 0) > 1 && (
        <Section title={loc('القطع', 'Parts', 'پارچەکان')}>
          <div className="space-y-1.5" data-admin-request-parts>
            {d.model!.parts.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 text-[12px]">
                <span className="text-text-secondary truncate">{p.name || `#${p.position + 1}`}</span>
                <span className="text-text-muted shrink-0" dir="ltr">
                  ×{p.quantity} · {p.materials.map((m) => (m.material_unsure || !m.material_id ? '?' : m.material_id.toUpperCase())).join(' + ')}
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {!!d.files.length && (
        <Section title={t('المرفقات', 'Attachments')}>
          {/* File keys are never sent to a browser (§67) — an admin sees what
              exists, not how to address the bucket. */}
          <div className="space-y-1.5">
            {d.files.map((f) => (
              <div key={f.id} className="flex items-center justify-between gap-3 text-[12px]">
                <span className="text-text-secondary truncate">{f.file_name}</span>
                <span className="text-text-muted shrink-0" dir="ltr">
                  {f.kind} · {Math.round(f.size_bytes / 1024)} KB
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title={t(`العروض (${d.offers.length})`, `Offers (${d.offers.length})`)}>
        {!d.offers.length ? (
          <p className="text-text-muted text-[12.5px]">{t('لا توجد عروض', 'No offers')}</p>
        ) : (
          <div className="space-y-3">
            {d.offers.map((o) => (
              <div key={o.id} className="rounded-lg bg-surface-raised p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-text-primary font-semibold text-[13px] truncate">{o.merchant_name}</span>
                      {!!o.verified && <BadgeCheck className="w-3.5 h-3.5 text-gold shrink-0" />}
                    </div>
                    <p className="text-text-muted text-[11px] truncate">
                      {/* The slug names the store; the domain is configuration,
                          never typed into the panel (audit 04 #25). */}
                      {o.store_slug ? <span dir="ltr" translate="no">@{o.store_slug}</span> : t('لا يوجد متجر', 'no store')}
                      {o.merchant_status !== 'active' && ` · ${o.merchant_status}`}
                    </p>
                  </div>
                  <div className="text-end shrink-0">
                    <p className="text-gold font-bold text-[13.5px]" dir="ltr">{iqd(o.price_iqd)}</p>
                    <p className="text-text-muted text-[10.5px]">
                      {t(`${o.completion_days} يوم`, `${o.completion_days} days`)}
                    </p>
                  </div>
                </div>

                {(o.coverage?.covers_all === false || !!o.substitutions?.length) && (
                  <p className="text-warning text-[11.5px] mt-1" data-admin-offer-coverage>
                    {o.coverage?.covers_all === false
                      ? loc(`جزئي — القطع المشمولة ${o.coverage.parts?.length ?? 0}`, `Partial — parts covered: ${o.coverage.parts?.length ?? 0}`, `بەشەکی — ${o.coverage.parts?.length ?? 0} پارچە گیراوە`)
                      : ''}
                    {o.coverage?.covers_all === false && !!o.substitutions?.length ? ' · ' : ''}
                    {o.substitutions?.map((x, i) => {
                      const v = adminSubstitutionSides(x, reviewLang(lang), catalogue);
                      return (
                        <span key={i} dir={lang === 'en' ? 'ltr' : 'rtl'} data-admin-offer-substitution>
                          {i > 0 && (lang === 'en' ? ', ' : '، ')}
                          <bdi dir={lang === 'en' ? 'ltr' : 'rtl'}>{v.to}</bdi> {v.word} <bdi dir={lang === 'en' ? 'ltr' : 'rtl'}>{v.from}</bdi>
                        </span>
                      );
                    })}
                  </p>
                )}
                {!!o.message && (
                  <p className="text-text-secondary text-[12px] mt-2 whitespace-pre-wrap">{o.message}</p>
                )}

                <div className="flex items-center justify-between gap-3 mt-2.5">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/[0.06] text-text-secondary">
                    {offerStateLabel(o.state, t)}
                  </span>
                  {o.state === 'pending' && (
                    <Act
                      label={t('رفض العرض', 'Reject offer')}
                      icon={<Ban className="w-3.5 h-3.5" />}
                      danger
                      disabled={busy === o.id}
                      onClick={async () => {
                        const reason = await prompt({
                          title: t('رفض العرض؟', 'Reject this offer?'),
                          label: t('سبب الرفض', 'Reason for rejecting'),
                          required: true,
                          multiline: true,
                          maxLength: 500,
                          confirmLabel: t('رفض العرض', 'Reject offer'),
                          destructive: true,
                        });
                        if (reason === null) return;
                        act(o.id, () => adminCommunityApi.rejectOffer(o.id, reason));
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      {d.order && (
        <Section title={t('الطلب والأموال', 'The order and the money')}>
          <div className="grid grid-cols-3 gap-3 mb-3">
            <Stat label={t('السعر', 'Price')} value={iqd(Number(d.order.price_iqd ?? 0))} />
            <Stat label={t('عمولة المنصة', 'Platform fee')} value={iqd(Number(d.order.platform_fee_iqd ?? 0))} accent />
            <Stat label={t('للتاجر', 'To merchant')} value={iqd(Number(d.order.merchant_receivable_iqd ?? 0))} />
          </div>
          {d.escrow ? (
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <span className="text-text-secondary">{t('حالة الضمان', 'Escrow state')}</span>
              <EscrowPill state={d.escrow.state} t={t} />
            </div>
          ) : (
            <p className="text-text-muted text-[12.5px]">{t('لا يوجد ضمان بعد', 'No escrow yet')}</p>
          )}
          <p className="text-text-muted text-[11px] mt-2">
            {t(
              'تحرير الأموال أو إرجاعها يتم من قسم النزاعات، مع سبب مسجَّل.',
              'Releasing or refunding is done from the Disputes section, with a recorded reason.'
            )}
          </p>
        </Section>
      )}

      {removable && (
        <div>
          <Act
            label={t('إزالة الطلب من اللوحة', 'Remove request from the board')}
            icon={<Ban className="w-3.5 h-3.5" />}
            danger
            disabled={busy === 'remove'}
            onClick={async () => {
              const reason = await prompt({
                title: t('إزالة الطلب من اللوحة؟', 'Remove the request from the board?'),
                description: t(
                  'الإزالة تُلغي الطلب ولا تحذفه — يبقى في السجل مع سببه.',
                  'Removal cancels the request; nothing is deleted. It stays on the record with its reason.'
                ),
                label: t('سبب الإزالة', 'Reason for removal'),
                required: true,
                multiline: true,
                maxLength: 500,
                confirmLabel: t('إزالة الطلب', 'Remove request'),
                destructive: true,
              });
              if (reason === null) return;
              act('remove', async () => {
                await adminCommunityApi.removeRequest(id, reason);
                onBack();
              });
            }}
          />
          <p className="text-text-muted text-[11px] mt-2">
            {t(
              'الإزالة تُلغي الطلب ولا تحذفه — يبقى في السجل مع سببه.',
              'Removal cancels the request; nothing is deleted. It stays on the record with its reason.'
            )}
          </p>
        </div>
      )}
      {promptDialog}
    </div>
  );
}

function offerStateLabel(s: string, t: T): string {
  switch (s) {
    case 'pending': return t('قيد الانتظار', 'Pending');
    case 'accepted': return t('مقبول', 'Accepted');
    case 'rejected': return t('مرفوض', 'Rejected');
    case 'withdrawn': return t('مسحوب', 'Withdrawn');
    case 'expired': return t('منتهي', 'Expired');
    case 'superseded': return t('مُستبدل', 'Superseded');
    default: return s;
  }
}

// --------------------------------------------------- reviews & reputation

/**
 * Ratings moderation and the standing behind them.
 *
 * Hidden reviews are listed and marked rather than filtered away: a merchant
 * appealing "you hid my review" cannot be answered from a list that no longer
 * contains it. Hiding recomputes the merchant's rating server-side, so the
 * score always matches the reviews a visitor can actually read (§40).
 */
function Reputation({ t }: { t: T }) {
  const [rows, setRows] = useState<AdminReviewRow[] | null>(null);
  const [hidden, setHidden] = useState('');
  const [maxRating, setMaxRating] = useState(5);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(() => {
    adminCommunityApi
      .reviews({ hidden, maxRating })
      .then((d) => setRows(d.reviews))
      .catch(() => setRows([]));
  }, [hidden, maxRating]);
  useEffect(load, [load]);

  if (open) return <MerchantReputation id={open.id} name={open.name} t={t} onBack={() => { setOpen(null); load(); }} />;

  async function toggle(rv: AdminReviewRow) {
    setBusy(rv.id);
    try {
      await adminCommunityApi.hideReview(rv.id, !rv.hidden);
      load();
    } catch (e) {
      toast.error(refused(e, t));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5">
        {[
          { v: '', label: t('الكل', 'All') },
          { v: '0', label: t('المنشورة', 'Visible') },
          { v: '1', label: t('المخفية', 'Hidden') },
        ].map((f) => (
          <button
            key={f.v || 'all'}
            onClick={() => setHidden(f.v)}
            className={`min-h-[34px] px-3 rounded-full text-[12px] font-semibold border transition-colors ${
              hidden === f.v ? 'border-transparent bg-[var(--clay-well-bg)] text-text-primary shadow-press' : 'border-border-subtle bg-surface-raised text-text-secondary shadow-xs hover:text-text-primary'
            }`}
          >
            {f.label}
          </button>
        ))}
        <span className="w-px bg-border-subtle mx-1" />
        {[5, 3, 2].map((n) => (
          <button
            key={n}
            onClick={() => setMaxRating(n)}
            className={`min-h-[34px] px-3 rounded-full text-[12px] font-semibold border transition-colors ${
              maxRating === n ? 'border-transparent bg-[var(--clay-well-bg)] text-text-primary shadow-press' : 'border-border-subtle bg-surface-raised text-text-secondary shadow-xs hover:text-text-primary'
            }`}
          >
            {n === 5 ? t('كل التقييمات', 'Any rating') : t(`${n} نجوم فأقل`, `${n}★ and below`)}
          </button>
        ))}
      </div>

      {rows === null && <Spin />}
      {rows !== null && !rows.length && <Empty text={t('لا توجد تقييمات', 'No reviews')} />}

      {rows?.map((rv) => (
        <div
          key={rv.id}
          className={`p-4 ${rv.hidden ? 'rounded-xl border border-amber-500/25 bg-amber-500/[0.05]' : 'lv-surface'}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <button
                onClick={() => setOpen({ id: rv.merchant_id, name: rv.merchant_name })}
                className="text-text-primary font-semibold text-[13.5px] truncate hover:text-gold transition-colors"
              >
                {rv.merchant_name}
              </button>
              <p className="text-text-muted text-[11.5px] truncate">
                {rv.customer_name || rv.customer_email} ·{' '}
                {rv.community_order_id ? t('طلب مجتمع', 'community order') : t('طلب متجر', 'store order')}
              </p>
            </div>
            <div className="shrink-0 text-end">
              <p className="text-gold font-bold text-[13px]">{'★'.repeat(rv.rating)}<span className="text-text-muted">{'★'.repeat(5 - rv.rating)}</span></p>
              {!!rv.hidden && (
                <span className="text-warning text-[10px] font-bold">{t('مخفي', 'Hidden')}</span>
              )}
            </div>
          </div>

          {!!rv.body && <p className="text-text-secondary text-[12.5px] mt-2 whitespace-pre-wrap">{rv.body}</p>}
          {!!rv.merchant_reply && (
            <p className="text-text-secondary text-[12px] mt-2 ps-3 border-s-2 border-border-subtle">
              <span className="text-text-muted">{t('رد التاجر', 'Merchant reply')}: </span>
              {rv.merchant_reply}
            </p>
          )}

          <div className="flex items-center justify-between gap-3 mt-3">
            <span className="text-text-muted text-[11px]">
              {t(
                `متوسط التاجر ${(rv.rating_avg_x100 / 100).toFixed(1)} من ${rv.rating_count}`,
                `Merchant averages ${(rv.rating_avg_x100 / 100).toFixed(1)} over ${rv.rating_count}`
              )}
              {rv.edited_count > 0 && t(` · عُدّل ${rv.edited_count} مرة`, ` · edited ${rv.edited_count}×`)}
            </span>
            <Act
              label={rv.hidden ? t('إظهار', 'Unhide') : t('إخفاء', 'Hide')}
              danger={!rv.hidden}
              disabled={busy === rv.id}
              onClick={() => toggle(rv)}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

const BADGES = ['', 'new', 'trusted', 'professional', 'elite'] as const;

function MerchantReputation({
  id, name, t, onBack,
}: { id: string; name: string; t: T; onBack: () => void }) {
  const [d, setD] = useState<AdminReputation | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [prompt, promptDialog] = usePrompt();

  const load = useCallback(() => {
    adminCommunityApi
      .reputation(id)
      .then(setD)
      .catch((e) => setErr(e instanceof ApiError ? e.message : 'error'));
  }, [id]);
  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      load();
    } catch (e) {
      toast.error(refused(e, t));
    } finally {
      setBusy(false);
    }
  }

  if (err) return <Err text={err} />;
  if (!d) return <Spin />;

  const total = d.breakdown.reduce((n, b) => n + b.n, 0);

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-text-secondary text-[13px]">
        <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
        {t('رجوع', 'Back')}
      </button>

      <h3 className="text-text-primary font-bold text-[15px]">{name}</h3>

      <div className="grid grid-cols-3 gap-3">
        <Stat
          label={t('المتوسط', 'Average')}
          value={total ? (Number(d.merchant.rating_avg_x100 ?? 0) / 100).toFixed(1) : '—'}
          sub={t(`${total} تقييم`, `${total} reviews`)}
          accent
        />
        <Stat label={t('طلبات مكتملة', 'Completed')} value={String(d.merchant.completed_orders ?? 0)} />
        <Stat label={t('نقاط السمعة', 'Reputation points')} value={String(d.reputation_points)} />
      </div>

      <Section title={t('الشارة', 'Badge')}>
        {/* The earned badge and the override are shown side by side on
            purpose: pinning one should be a decision made in full view of
            what the published criteria already award (§42). */}
        <div className="flex items-center justify-between gap-3 text-[12.5px] mb-3">
          <span className="text-text-secondary">{t('المستحقة بالمعايير', 'Earned by the criteria')}</span>
          <span className="text-text-primary font-semibold">{badgeLabel(d.earned_badge, (ar, en) => t(ar, en))}</span>
        </div>
        <div className="flex items-center justify-between gap-3 text-[12.5px] mb-3">
          <span className="text-text-secondary">{t('المثبتة إداريًا', 'Pinned by an admin')}</span>
          <span className={d.badge_override ? 'text-gold font-semibold' : 'text-text-muted'}>
            {d.badge_override ? badgeLabel(d.badge_override, (ar, en) => t(ar, en)) : t('لا شيء', 'none')}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {BADGES.map((b) => (
            <Act
              key={b || 'clear'}
              label={b ? badgeLabel(b, (ar, en) => t(ar, en)) : t('إلغاء التثبيت', 'Clear override')}
              disabled={busy || d.badge_override === b}
              onClick={() => act(() => adminCommunityApi.setBadge(id, b))}
            />
          ))}
        </div>
        <p className="text-text-muted text-[11px] mt-2">
          {t(
            'إلغاء التثبيت يعيد التاجر إلى الشارة التي تستحقها معاييره تلقائيًا.',
            'Clearing the override returns the merchant to the badge their record earns.'
          )}
        </p>
      </Section>

      <Section title={t('توزيع التقييمات', 'Rating breakdown')}>
        {!total ? (
          <p className="text-text-muted text-[12.5px]">{t('لا توجد تقييمات ظاهرة', 'No visible reviews')}</p>
        ) : (
          <div className="space-y-1.5">
            {[5, 4, 3, 2, 1].map((star) => {
              const n = d.breakdown.find((b) => b.rating === star)?.n ?? 0;
              return (
                <div key={star} className="flex items-center gap-2 text-[11.5px]">
                  <span className="text-text-muted w-6 shrink-0" dir="ltr">{star}★</span>
                  <div className="flex-1 h-2 rounded-full lv-well overflow-hidden">
                    <div className="h-full bg-gold/70" style={{ width: `${total ? (n / total) * 100 : 0}%` }} />
                  </div>
                  <span className="text-text-muted w-8 text-end shrink-0" dir="ltr">{n}</span>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title={t('سجل السمعة', 'Reputation log')}>
        <button
          onClick={async () => {
            const raw = await prompt({
              title: t('تعديل إداري على السمعة', 'An admin reputation adjustment'),
              label: t('النقاط (موجبة أو سالبة)', 'Points (positive or negative)'),
              inputMode: 'numeric',
              required: true,
              validate: (v) =>
                /^[-+]?\d{1,6}$/.test(v) && Number(v) !== 0
                  ? null
                  : t('أدخل عددًا صحيحًا غير الصفر، مثل 10 أو ‎-5.', 'Enter a whole number other than zero, like 10 or -5.'),
              confirmLabel: t('التالي', 'Next'),
            });
            if (raw === null) return;
            const note = await prompt({
              title: t('سبب التعديل', 'Reason for the adjustment'),
              description: t('يُسجَّل مع الحدث ولا يُحذف.', 'It is recorded with the event and never deleted.'),
              label: t('السبب', 'Reason'),
              required: true,
              multiline: true,
              maxLength: 500,
              confirmLabel: t('إضافة التعديل', 'Add adjustment'),
            });
            if (note === null) return;
            act(() => adminCommunityApi.adjustReputation(id, Math.trunc(Number(raw)), note));
          }}
          disabled={busy}
          className="lv-button lv-button-secondary w-full mb-3"
        >
          {t('إضافة تعديل إداري', 'Add an admin adjustment')}
        </button>
        <p className="text-text-muted text-[11px] mb-3">
          {t(
            'الخطأ في السمعة يُصحَّح بحدث جديد يُضاف، لا بتعديل حدث قديم أو حذفه.',
            'A mistaken reputation event is corrected by adding another event, never by editing or deleting the first.'
          )}
        </p>

        {!d.events.length ? (
          <p className="text-text-muted text-[12.5px]">{t('لا توجد أحداث', 'No events')}</p>
        ) : (
          <div className="space-y-1.5">
            {d.events.map((e) => (
              <div key={e.id} className="flex items-start justify-between gap-3 text-[12px]">
                <div className="min-w-0">
                  <span className="text-text-secondary">{reputationKindLabel(e.kind, t)}</span>
                  {!!e.note && <p className="text-text-muted text-[11px] truncate">{e.note}</p>}
                </div>
                <span
                  className={`font-semibold shrink-0 ${e.points < 0 ? 'text-danger' : e.points > 0 ? 'text-success' : 'text-text-muted'}`}
                  dir="ltr"
                >
                  {e.points > 0 ? '+' : ''}{e.points}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
      {promptDialog}
    </div>
  );
}

function reputationKindLabel(k: string, t: T): string {
  switch (k) {
    case 'order_completed': return t('طلب مكتمل', 'Order completed');
    case 'order_cancelled': return t('طلب ملغي', 'Order cancelled');
    case 'order_refunded': return t('طلب مُعاد', 'Order refunded');
    case 'review_received': return t('تقييم جديد', 'Review received');
    // A review edited within its window: the difference in points, appended
    // (audit 04 #16) — the original event stays on the record.
    case 'review_edited': return t('تعديل تقييم', 'Review edited');
    case 'dispute_opened': return t('فتح نزاع', 'Dispute opened');
    case 'dispute_won': return t('كسب النزاع', 'Dispute won');
    case 'dispute_lost': return t('خسر النزاع', 'Dispute lost');
    case 'on_time': return t('تسليم في الموعد', 'Delivered on time');
    case 'late': return t('تأخر التسليم', 'Delivered late');
    case 'offer_accepted': return t('قُبل عرضه', 'Offer accepted');
    case 'repeat_customer': return t('عميل متكرر', 'Repeat customer');
    case 'admin_adjustment': return t('تعديل إداري', 'Admin adjustment');
    default: return k;
  }
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-text-muted text-[11px]">{label}</p>
      <p className="text-text-secondary">{value}</p>
    </div>
  );
}

// ---------------------------------------------------------------- disputes

function Disputes({ t }: { t: T }) {
  const [rows, setRows] = useState<AdminComplaintRow[] | null>(null);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => {
    adminCommunityApi.complaints(filter).then((d) => setRows(d.complaints)).catch(() => setRows([]));
  }, [filter]);
  useEffect(load, [load]);

  // Back from a case re-reads the console's counts too: an answer just sent
  // is what takes this complaint off the «الشكاوى» badge.
  if (open) return <DisputeDetail id={open} t={t} onBack={() => { setOpen(null); load(); void refreshSupportCounts(); }} />;
  if (rows === null) return <Spin />;

  return (
    <div className="space-y-4">
      <div className="adm-chips">
        {/* Every status the desk can put a complaint in has a chip: a
            complaint parked «بانتظار العميل» could not be listed on its own,
            so the one the customer had just answered was hard to find. */}
        {['', 'submitted', 'under_review', 'waiting_customer', 'waiting_merchant', 'resolved', 'rejected', 'closed'].map((s) => (
          <button
            key={s || 'all'}
            type="button"
            onClick={() => setFilter(s)}
            className="adm-chip"
            aria-pressed={filter === s}
            data-filter={s || 'all'}
          >
            {s ? complaintStatusLabel(s, t) : t('الكل', 'All', 'هەموو')}
          </button>
        ))}
      </div>

      {!rows.length && <Empty text={t('لا توجد شكاوى', 'No complaints', 'هیچ سکاڵایەک نییە')} />}

      {rows.map((c) => (
        <button
          key={c.id}
          onClick={() => setOpen(c.id)}
          className="w-full text-start lv-surface p-4 transition-colors hover:bg-surface-raised"
        >
          <div className="flex items-start justify-between gap-3 mb-1.5">
            <span className="text-text-primary font-semibold text-[13.5px]">
              {c.merchant_name ?? t('شكوى عامة', 'General complaint', 'سکاڵای گشتی')}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {/* The same rule as the console's «الشكاوى» count: the reporter
                  (or the merchant) wrote last, or nobody has answered yet. */}
              {c.awaiting_reply === 1 && (
                <span data-complaint-awaiting className="text-[10px] font-bold px-1.5 py-0.5 rounded-full lv-chip [--chip:var(--color-info)]">
                  {t('بانتظار الرد', 'Awaiting a reply', 'چاوەڕوانی وەڵام')}
                </span>
              )}
              {c.priority === 'urgent' && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full lv-chip [--chip:var(--color-danger)] [--chip-ink:var(--color-error-ink)]">
                  {t('عاجل', 'Urgent', 'بەپەلە')}
                </span>
              )}
              <ComplaintPill status={c.status} t={t} />
            </div>
          </div>
          <p className="text-text-secondary text-[12.5px] line-clamp-2 leading-relaxed">{c.description}</p>
          <p className="text-text-muted text-[11px] mt-1.5">
            {t('من', 'From', 'لەلایەن')}: {c.reporter_name} · {c.category}
          </p>
        </button>
      ))}
    </div>
  );
}

function DisputeDetail({ id, t, onBack }: { id: string; t: T; onBack: () => void }) {
  const [confirm, confirmDialog] = useConfirm();
  const [prompt, promptDialog] = usePrompt();
  const [d, setD] = useState<Awaited<ReturnType<typeof adminCommunityApi.complaint>> | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * THE REPLY BOX. The thread has been fetched by `complaint(id)` since this
   * screen existed and was never drawn, and nothing in the product could write
   * to it — so an admin could move a complaint to «بانتظار العميل» and the
   * customer was waiting on a message the shop had no way to send.
   *
   * `internal` is a deliberate, visible switch rather than a default: the
   * difference between the two is whether the person who complained reads what
   * was typed, and that is not a difference to leave to a remembered setting.
   * It resets to «رد» after every send for the same reason.
   */
  const [reply, setReply] = useState('');
  const [internal, setInternal] = useState(false);
  const [replyError, setReplyError] = useState('');
  const [uploading, setUploading] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const tempCounter = useRef(0);
  /** The last send nobody answered for. The same words sent again are that send, not a second line. */
  const unanswered = useRef<{ what: string; name: string } | null>(null);
  const nameOfSend = (...parts: unknown[]): string => {
    const what = JSON.stringify(parts);
    if (unanswered.current?.what !== what) unanswered.current = { what, name: newClientId() };
    return unanswered.current.name;
  };

  const load = useCallback(() => {
    adminCommunityApi.complaint(id).then(setD).catch(() => {});
  }, [id]);
  useEffect(load, [load]);

  /**
   * THE THREAD RE-READS ITSELF — the reporter can answer now
   * (POST /api/marketplace/complaints/:id/messages), and a reply that only
   * appeared when the admin left and came back is the defect the ticket
   * console had. Silent, merged by id, and only the thread and the status are
   * taken from it: the escrow block above is a decision surface and must not
   * move under the admin's finger.
   */
  const loaded = !!d;

  /**
   * THE REPLY BOX ON SCREEN WHEN THE CASE OPENS. The complaint text sits above
   * the conversation, so on a phone the composer started below the fold and
   * «أين أكتب الرد؟» was a scroll away. `nearest` moves the page only as far
   * as needed — on a tablet where everything fits, it does not move at all.
   */
  useEffect(() => {
    if (!loaded) return;
    const frame = requestAnimationFrame(() => composerRef.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [loaded]);

  useEffect(() => {
    if (!loaded) return;
    return pollWhileVisible(() => {
      api
        .get<Awaited<ReturnType<typeof adminCommunityApi.complaint>>>(`/api/admin/community/complaints/${id}`, { mascot: 'silent' })
        .then((fresh) =>
          setD((prev) =>
            prev
              ? {
                  ...prev,
                  complaint: prev.complaint.status === fresh.complaint.status ? prev.complaint : { ...prev.complaint, status: fresh.complaint.status },
                  messages: mergeThread(prev.messages, fresh.messages),
                }
              : prev
          )
        )
        .catch(() => undefined);
    }, 12_000);
  }, [id, loaded]);

  // The newest message in view, inside the list only (never the page) — and
  // again once an attached photo has loaded (src/lib/supportThread.ts).
  const messageCount = d ? d.messages.length : 0;
  const lastPending = !!d?.messages[d.messages.length - 1]?.pending;
  useThreadScroll(listRef, `${id}:${loaded ? 1 : 0}`, messageCount, lastPending);

  async function settle(decision: 'release' | 'refund' | 'partial_refund') {
    if (!d?.escrow) return;
    // A reason is REQUIRED, and it goes on the record with the decision.
    const gross = d.escrow.gross_iqd;
    const reason = await prompt({
      title: t('سبب القرار', 'Reason for this decision', 'هۆکاری بڕیارەکە'),
      description: t('يُسجَّل بشكل دائم مع القرار.', 'It is recorded permanently with the decision.', 'بە هەمیشەیی لەگەڵ بڕیارەکە تۆمار دەکرێت.'),
      label: t('السبب', 'Reason', 'هۆکار'),
      required: true,
      multiline: true,
      maxLength: 500,
      confirmLabel: t('التالي', 'Next', 'دواتر'),
    });
    if (reason === null) return;

    let amount: number | undefined;
    if (decision === 'partial_refund') {
      const raw = await prompt({
        title: t('الاسترداد قبل خصم العمولة', 'Refund before commission', 'بڕی گەڕانەوە پێش کەمکردنەوەی کرێ'),
        description: t(`الإجمالي ${gross} د.ع.`, `The total is ${gross} IQD.`, `کۆی گشتی ${gross} دینارە.`),
        label: t('المبلغ بالدينار', 'Amount in IQD', 'بڕەکە بە دینار'),
        inputMode: 'numeric',
        required: true,
        validate: (v) => {
          const n = Number(v.replace(/[,\s]/g, ''));
          return /^\d[\d,\s]*$/.test(v) && n > 0 && n < gross
            ? null
            : t(`أدخل مبلغًا بين 1 و${gross - 1} د.ع.`, `Enter an amount between 1 and ${gross - 1} IQD.`, `بڕێک لە نێوان 1 و ${gross - 1} دینار بنووسە.`);
        },
        confirmLabel: t('التالي', 'Next', 'دواتر'),
      });
      if (raw === null) return;
      amount = Number(raw.replace(/[,\s]/g, ''));
    }

    const { customerIqd, refundFee } = communityRefund(gross, d.escrow.refund_fee_iqd ?? 0, amount ?? gross);
    const confirmText =
      decision === 'release'
        ? t(
            `سيُدفع ${d.escrow.merchant_receivable_iqd} د.ع للتاجر نهائيًا. متابعة؟`,
            `${d.escrow.merchant_receivable_iqd} IQD will be paid to the merchant permanently. Continue?`,
            `${d.escrow.merchant_receivable_iqd} دینار بە یەکجاری دەدرێت بە بازرگان. بەردەوام دەبیت؟`
          )
        : t(
            `يسترد العميل ${customerIqd} د.ع بعد خصم عمولة قدرها ${refundFee} د.ع. متابعة؟`,
            `The customer receives ${customerIqd} IQD after a fee of ${refundFee} IQD. Continue?`,
            `دوای کەمکردنەوەی ${refundFee} دینار، ${customerIqd} دینار بۆ کڕیار دەگەڕێتەوە. بەردەوام دەبیت؟`
          );
    const ok = await confirm({
      title: decision === 'release' ? t('تحرير المبلغ للتاجر؟', 'Release the money to the merchant?', 'پارەکە بۆ بازرگان ئازاد بکرێت؟') : t('إعادة المبلغ للعميل؟', 'Refund the customer?', 'گەڕاندنەوەی پارە بۆ کڕیار؟'),
      consequence: confirmText,
      confirmLabel: t('متابعة', 'Continue', 'بەردەوام بە'),
      cancelLabel: t('إلغاء', 'Cancel', 'هەڵوەشاندنەوە'),
      destructive: true,
    });
    if (!ok) return;

    setBusy(true);
    try {
      const r = await adminCommunityApi.resolveEscrow(d.escrow.id, decision, reason, amount);
      if (r.replayed) toast.info(t('هذا القرار مسجّل مسبقًا.', 'That decision was already recorded.', 'ئەم بڕیارە پێشتر تۆمار کراوە.'));
      await adminCommunityApi.setComplaintStatus(id, 'resolved', `${decision}: ${reason}`);
      load();
    } catch (e) {
      toast.error(refused(e, t));
    } finally {
      setBusy(false);
    }
  }

  /**
   * A bubble on screen before anything leaves — the ticket console's rule. It
   * carries the note flag it will be stored with, so an internal note looks
   * like one from the first frame.
   */
  function addPending(body: string, kind: 'text' | 'image' | 'video', fileUrl: string | null, asNote: boolean): string {
    tempCounter.current += 1;
    const tempId = `temp-${Date.now()}-${tempCounter.current}`;
    setD((prev) =>
      prev
        ? {
            ...prev,
            messages: [
              ...prev.messages,
              {
                id: tempId,
                complaint_id: id,
                sender_id: '',
                sender_role: 'admin',
                sender_name: null,
                body,
                file_key: null,
                file_url: fileUrl,
                kind,
                internal: asNote ? 1 : 0,
                created_at: new Date().toISOString(),
                pending: true,
              },
            ],
          }
        : prev
    );
    return tempId;
  }

  const dropPending = (tempId: string) =>
    setD((prev) => (prev ? { ...prev, messages: prev.messages.filter((m) => m.id !== tempId) } : prev));

  const settleReply = (tempId: string, message: AdminComplaintMessage | undefined) =>
    setD((prev) =>
      prev
        ? {
            ...prev,
            messages: message
              ? settleThread(prev.messages, tempId, { ...message, pending: false })
              : prev.messages.map((m) => (m.id === tempId ? { ...m, pending: false } : m)),
          }
        : prev
    );

  /**
   * THE REPLY APPENDS. It used to call `load()` after every send — the whole
   * complaint, escrow and event log fetched again for one sentence. The route
   * returns the row it wrote; that row replaces the pending bubble.
   */
  async function send() {
    const text = reply.trim();
    if (!text || busy) return;
    const asNote = internal;
    setBusy(true);
    setReplyError('');
    setReply('');
    const tempId = addPending(text, 'text', null, asNote);
    try {
      const r = await adminCommunityApi.replyToComplaint(id, text, asNote, nameOfSend(id, text, asNote));
      unanswered.current = null;
      settleReply(tempId, r?.message);
      setInternal(false);
      void refreshSupportCounts();
    } catch (e) {
      // The paragraph goes back in the box: a network failure that also ate
      // it is the one way to make this worse.
      dropPending(tempId);
      setReply(text);
      setReplyError(e instanceof ApiError ? e.message : t('تعذّر الإرسال', 'Could not send', 'نەتوانرا بنێردرێت'));
    } finally {
      setBusy(false);
    }
  }

  /**
   * «ولا يمكن إرسال وسائط» — the photograph of the replacement part, the
   * courier's receipt. Uploaded under THIS complaint (`purpose:'complaint'`,
   * checked on the server before a byte is stored), then sent as the message,
   * with whatever is in the box as its caption and the reply/note choice the
   * admin has made.
   */
  async function attach(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy || uploading) return;
    const caption = reply.trim();
    const asNote = internal;
    const kind: 'image' | 'video' = file.type.startsWith('video/') ? 'video' : 'image';
    const localUrl = URL.createObjectURL(file);
    setUploading(true);
    setReplyError('');
    setReply('');
    const tempId = addPending(caption, kind, localUrl, asNote);
    try {
      const uploaded = await uploadChatFile(file, id, { owner: screenOwner(), purpose: 'complaint' });
      const r = await adminCommunityApi.replyToComplaint(id, caption, asNote, nameOfSend(id, caption, asNote, file.name, file.size, file.lastModified), uploaded.key);
      unanswered.current = null;
      settleReply(tempId, r?.message);
      setInternal(false);
      void refreshSupportCounts();
    } catch (err) {
      dropPending(tempId);
      setReply(caption);
      setReplyError(err instanceof ApiError ? err.message : t('تعذّر الإرسال', 'Could not send', 'نەتوانرا بنێردرێت'));
    } finally {
      setUploading(false);
      URL.revokeObjectURL(localUrl);
    }
  }

  if (!d) return <Spin />;
  const settled = d.escrow && !['held', 'disputed'].includes(d.escrow.state);

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-text-secondary text-[13px]">
        <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
        {t('رجوع', 'Back', 'گەڕانەوە')}
      </button>

      <Section title={t('الشكوى', 'The complaint', 'سکاڵاکە')}>
        <p className="text-text-primary text-[13px] leading-relaxed whitespace-pre-wrap mb-3">{d.complaint.description}</p>
        <div className="flex flex-wrap gap-2 text-[11.5px] text-text-muted">
          <span>{t('من', 'From', 'لەلایەن')}: {d.complaint.reporter_name}</span>
          <span>·</span>
          <span>{d.complaint.category}</span>
          <span>·</span>
          <ComplaintPill status={d.complaint.status} t={t} />
        </div>
      </Section>

      <Section title={t('المحادثة', 'The conversation', 'گفتوگۆکە')}>
        {!d.messages.length && (
          <p className="text-text-muted text-[12px] mb-3">
            {t('لا توجد رسائل بعد — أول رد يبدأ من هنا.', 'No messages yet — the first reply starts here.', 'هێشتا هیچ نامەیەک نییە — یەکەم وەڵام لێرەوە دەست پێدەکات.')}
          </p>
        )}
        {/* THE THREAD SCROLLS IN ITS OWN BOX, with the composer right under
            it — a long dispute used to push the reply box below every message
            and the escrow controls, so answering meant scrolling past the
            whole case. */}
        <div ref={listRef} className="space-y-2 mb-3 max-h-[55dvh] overflow-y-auto overscroll-contain pe-1" data-complaint-thread>
          {d.messages.map((m) => (
            <div
              key={m.id}
              className={`rounded-xl px-3.5 py-2.5 border ${
                m.internal
                  ? 'border-amber-500/30 bg-amber-500/5'
                  : m.sender_role === 'admin'
                    ? 'border-olive/40 bg-olive/10'
                    : 'border-border-subtle bg-surface-raised'
              } ${m.pending ? 'opacity-60' : ''}`}
            >
              <div className="flex items-center gap-2 mb-1">
                <span className="text-text-secondary text-[11px]">{m.sender_name ?? m.sender_role}</span>
                {!!m.internal && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full lv-chip [--chip:var(--color-warning)]">
                    {t('ملاحظة داخلية — لا يراها أحد الطرفين', 'Internal note — neither party sees it', 'تێبینیی ناوخۆیی — هیچ کام لە دوو لایەنەکە نایبینێت')}
                  </span>
                )}
              </div>
              <MessageMedia
                kind={m.kind ?? (m.file_key ? 'image' : 'text')}
                url={m.file_url ?? (m.file_key ? `/files/${m.file_key}` : null)}
                openLabel={t('فتح الصورة بالحجم الكامل', 'Open the full-size image', 'کردنەوەی وێنەکە بە قەبارەی تەواو')}
              />
              {!!m.body && <p className="text-text-primary text-[13px] leading-relaxed whitespace-pre-wrap">{m.body}</p>}
            </div>
          ))}
        </div>

        {/* THE COMPOSER IS RIGHT UNDER THE NEWEST MESSAGE, and both are on
            screen when the case opens: the thread scrolls inside its own
            bounded box, and opening the complaint brings this box to the
            bottom edge of the screen (see `composerRef`). It is not sticky on
            purpose — a sticky bar here covered the newest message of the very
            box above it on a phone (measured at 360px). */}
        <div ref={composerRef} className="border-t border-border-subtle pt-3" data-complaint-composer>
        <textarea
          className="lv-input py-2.5 text-[13px]"
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          rows={2}
          maxLength={4000}
          placeholder={t('اكتب ردك على الشكوى…', 'Write your reply to the complaint…', 'وەڵامی سکاڵاکە بنووسە…')}
        />
        <div className="flex flex-wrap items-center gap-2 mt-2">
          {/* Two named buttons, not one checkbox: the admin picks what this
              sentence IS before sending it, and the choice is visible in the
              same glance as the text. */}
          <button
            type="button"
            onClick={() => setInternal(false)}
            className={`px-3.5 min-h-[36px] rounded-full text-[12px] font-semibold border transition-colors ${
              !internal ? 'border-transparent bg-[var(--clay-well-bg)] text-text-primary shadow-press' : 'border-border-subtle bg-surface-raised text-text-secondary shadow-xs hover:text-text-primary'
            }`}
          >
            {t('رد يراه صاحب الشكوى', 'Reply the reporter sees', 'وەڵامێک کە خاوەنی سکاڵاکە دەیبینێت')}
          </button>
          <button
            type="button"
            onClick={() => setInternal(true)}
            className={`px-3.5 min-h-[36px] rounded-full text-[12px] font-semibold border transition-colors ${
              internal
                ? 'border-transparent bg-[var(--clay-well-bg)] text-warning shadow-press'
                : 'border-border-subtle bg-surface-raised text-text-secondary shadow-xs hover:text-text-primary'
            }`}
          >
            {t('ملاحظة داخلية', 'Internal note', 'تێبینیی ناوخۆیی')}
          </button>
          <input ref={fileRef} type="file" accept="image/*,video/*" className="hidden" onChange={attach} data-complaint-attach-input />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy || uploading}
            aria-label={t('إرفاق صورة أو فيديو', 'Attach a photo or video', 'هاوپێچکردنی وێنە یان ڤیدیۆ')}
            title={t('إرفاق صورة أو فيديو', 'Attach a photo or video', 'هاوپێچکردنی وێنە یان ڤیدیۆ')}
            data-complaint-attach
            className="ms-auto lv-button lv-button-secondary w-11 px-0"
          >
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Paperclip className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={send}
            disabled={busy || uploading || !reply.trim()}
            className="lv-button lv-button-primary px-5"
          >
            {t('إرسال', 'Send', 'ناردن')}
          </button>
        </div>
        {!!replyError && <p className="text-danger text-[12px] mt-2">{replyError}</p>}
        </div>
      </Section>

      {d.escrow && (
        <Section title={t('الأموال المحتجزة', 'The money', 'پارەی ڕاگیراو')}>
          <div className="grid grid-cols-3 gap-3 mb-4">
            <Stat label={t('الإجمالي', 'Gross', 'کۆی گشتی')} value={iqd(d.escrow.gross_iqd)} />
            <Stat label={t('للتاجر', 'To merchant', 'بۆ بازرگان')} value={iqd(d.escrow.merchant_receivable_iqd)} accent />
            <Stat label={t('عمولة', 'Fee', 'کۆمیسیۆن')} value={iqd(d.escrow.platform_fee_iqd)} />
          </div>

          {settled ? (
            <div className="rounded-lg bg-surface-raised px-4 py-3">
              <p className="text-text-secondary text-[12.5px]">
                {t('تمت التسوية:', 'Already settled:', 'یەکلاکرایەوە:')} <EscrowPill state={d.escrow.state} t={t} />
              </p>
              <p className="text-text-muted text-[11.5px] mt-1">
                {t(
                  'لا يمكن تغيير تسوية منتهية — أي تصحيح يكون حركة جديدة.',
                  'A completed settlement cannot be changed — a correction is a new movement.',
                  'یەکلاکردنەوەیەکی تەواوبوو ناگۆڕدرێت — هەر ڕاستکردنەوەیەک جووڵەیەکی نوێیە.'
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                onClick={() => settle('release')}
                disabled={busy}
                className="lv-button lv-button-primary w-full"
              >
                {t('تحرير المبلغ للتاجر', 'Release to the merchant', 'ئازادکردنی پارەکە بۆ بازرگان')}
              </button>
              <button
                onClick={() => settle('refund')}
                disabled={busy}
                className="lv-button lv-button-secondary w-full text-warning"
              >
                {t('إرجاع كامل للعميل', 'Refund the customer in full', 'گەڕاندنەوەی هەموو پارەکە بۆ کڕیار')}
              </button>
              <button
                onClick={() => settle('partial_refund')}
                disabled={busy}
                className="lv-button lv-button-secondary w-full"
              >
                {t('إرجاع جزئي', 'Partial refund', 'گەڕاندنەوەی بەشێک لە پارەکە')}
              </button>
            </div>
          )}
        </Section>
      )}

      {/* The full event log, not a summary of it. A decision is made against
          the record. */}
      {!!d.escrow_events.length && (
        <Section title={t('سجل الضمان', 'Escrow event log', 'تۆماری پارەی ڕاگیراو')}>
          <div className="space-y-2">
            {d.escrow_events.map((e) => (
              <div key={String(e.id)} className="flex items-start justify-between gap-3 text-[12px]">
                <div className="min-w-0">
                  <p className="text-text-secondary">
                    {String(e.kind)} <span className="text-text-muted">· {String(e.actor_role)}</span>
                  </p>
                  {!!e.reason && <p className="text-text-muted text-[11px] truncate">{String(e.reason)}</p>}
                </div>
                <span className="text-text-secondary shrink-0" dir="ltr">
                  {Number(e.amount_iqd) ? iqd(Number(e.amount_iqd)) : '—'}
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title={t('حالة الشكوى', 'Complaint status', 'دۆخی سکاڵا')}>
        <div className="flex flex-wrap gap-2">
          {['under_review', 'waiting_customer', 'waiting_merchant', 'resolved', 'rejected', 'closed'].map((s) => (
            <button
              key={s}
              disabled={busy}
              onClick={async () => {
                // Cancel now means «do not change the status» — the native
                // prompt's Cancel used to change it anyway, with no note.
                const note = await prompt({
                  title: complaintStatusLabel(s, t),
                  label: t('ملاحظة', 'Note', 'تێبینی'),
                  multiline: true,
                  maxLength: 500,
                  confirmLabel: t('تغيير الحالة', 'Change status', 'گۆڕینی دۆخ'),
                });
                if (note === null) return;
                setBusy(true);
                try {
                  await adminCommunityApi.setComplaintStatus(id, s, note);
                  load();
                } finally {
                  setBusy(false);
                }
              }}
              className="lv-button lv-button-secondary lv-button-sm"
            >
              {complaintStatusLabel(s, t)}
            </button>
          ))}
        </div>
      </Section>
      {confirmDialog}
      {promptDialog}
    </div>
  );
}

// ----------------------------------------------------------------- finance

function Finance({ t }: { t: T }) {
  const [d, setD] = useState<CommunityOverview | null>(null);
  useEffect(() => {
    adminCommunityApi.overview().then(setD).catch(() => {});
  }, []);

  if (!d) return <Spin />;

  const total = d.escrows.reduce((a, e) => a + Number(e.total), 0);

  return (
    <div className="space-y-4">
      {/* Merchants' payout requests, from the append-only ledger (W2-B). */}
      <PayoutQueue t={t} />

      <Section title={t('الأموال حسب الحالة', 'Money by escrow state')}>
        {!d.escrows.length ? (
          <p className="text-text-muted text-[12.5px]">{t('لا توجد ضمانات', 'No escrows yet')}</p>
        ) : (
          <div className="space-y-2.5">
            {d.escrows.map((e) => (
              <div key={e.state} className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <EscrowPill state={e.state} t={t} />
                  <span className="text-text-muted text-[11.5px]">
                    {t(`${e.n} طلب`, `${e.n} orders`)}
                  </span>
                </div>
                <span className="text-text-primary font-semibold text-[13px] shrink-0" dir="ltr">
                  {iqd(e.total)}
                </span>
              </div>
            ))}
            <div className="pt-2.5 mt-1 border-t border-border-subtle flex items-center justify-between">
              <span className="text-text-secondary text-[12.5px] font-semibold">{t('الإجمالي', 'Total')}</span>
              <span className="text-gold font-bold text-[14px]" dir="ltr">{iqd(total)}</span>
            </div>
          </div>
        )}
      </Section>

      <Section title={t('إيرادات المنصة', 'Platform revenue')}>
        <div className="grid grid-cols-2 gap-3">
          <Stat label={t('عمولة محقّقة', 'Commission earned')} value={iqd(d.orders.fees)} accent />
          <Stat label={t('حجم التداول', 'Gross volume')} value={iqd(d.orders.gross)} />
        </div>
        <p className="text-text-muted text-[11px] mt-3 leading-relaxed">
          {t(
            'كل طلب يحمل نسخة من نسبة العمولة وقت البيع. تغيير النسبة لا يُعيد حساب أي طلب سابق.',
            'Every order carries a snapshot of the commission rate at the time of sale. Changing the rate never recalculates a past order.'
          )}
        </p>
      </Section>

      <StoreOrderReconciliation t={t} />
    </div>
  );
}

/**
 * «مطابقة أموال طلبات المتاجر» — STORE-ORDER MONEY THE OLD CODE LEFT WRONG
 * (review F4, worker/lib/storeOrderOps.ts `storeOrderMoneyDrift`).
 *
 * Two shapes no customer or merchant door can reach any more: an order that
 * was refunded and then re-opened (the merchant still stands to be paid for
 * goods the customer has the price of), and a cancelled, paid order the old
 * merchant cancel never refunded (the customer is out of pocket). Looking
 * changes nothing. Each row is put right by its OWN decision — one order, one
 * reason in the panel's sheet, one audit row in the same batch as the money —
 * never by a bulk button or a migration. A row leaves the list once it is
 * reconciled, so an empty list is the proof nothing is left.
 *
 * Owner or financial admin only: the routes answer an assistant 403
 * FINANCIAL_SCOPE_REQUIRED, which is a state to explain, not a spinner.
 */
function StoreOrderReconciliation({ t }: { t: T }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof adminCommunityApi.storeOrderDrift>> | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'scope' | 'error'>('loading');
  const [ask, setAsk] = useState<ReasonRequest | null>(null);
  const [done, setDone] = useState('');

  const load = useCallback(() => {
    adminCommunityApi
      .storeOrderDrift()
      .then((d) => {
        setData(d);
        setState('ready');
      })
      .catch((e) => setState(e instanceof ApiError && e.code === 'FINANCIAL_SCOPE_REQUIRED' ? 'scope' : 'error'));
  }, []);
  useEffect(load, [load]);

  /** The route's refusals in the panel's words — thrown so the sheet shows them beside the reason. */
  const refused = (e: unknown): Error =>
    new Error(
      e instanceof ApiError && e.code === 'RECONCILE_NOT_APPLICABLE'
        ? t('تغيّر هذا الطلب منذ تحميل القائمة — أغلق وحدّث القائمة.', 'This order changed since the list loaded — close and refresh the list.')
        : e instanceof ApiError && e.code === 'FINANCIAL_SCOPE_REQUIRED'
          ? t('هذا القرار للمالك أو الدور المالي فقط.', 'Only the owner or a financial admin can make this decision.')
          : t('تعذّر التنفيذ — حاول مجددًا.', 'Could not complete it — try again.')
    );

  const people = (o: { customer_name: string | null; merchant_name: string | null }) =>
    `${o.customer_name || t('زبون', 'Customer')} · ${o.merchant_name || t('متجر', 'Store')}`;

  return (
    <Section title={t('مطابقة أموال طلبات المتاجر', 'Store-order money to reconcile')}>
      {state === 'loading' ? (
        <Spin />
      ) : state === 'scope' ? (
        <p className="text-text-secondary text-[12.5px]" data-finance-scope>
          {t('هذه القائمة وقراراتها للمالك أو الدور المالي فقط.', 'This list and its decisions are for the owner or a financial admin only.')}
        </p>
      ) : state === 'error' || !data ? (
        <Err text={t('تعذّر تحميل القائمة.', 'Could not load the list.')} />
      ) : !data.refunded_reopened.length && !data.cancelled_unrefunded.length ? (
        <p className="text-text-muted text-[12.5px]" data-reconcile-empty>
          {t('لا توجد طلبات تحتاج مطابقة.', 'Nothing needs reconciling.')}
        </p>
      ) : (
        <div className="space-y-4" data-store-reconciliation>
          <p className="text-text-muted text-[11.5px] leading-relaxed">
            {t(
              'طلبات تركها النظام القديم بمال في غير مكانه. العرض لا يغيّر شيئًا؛ كل طلب يُصحَّح بقرار منفرد وسبب يُسجَّل.',
              'Orders the old code left with money in the wrong place. Looking changes nothing; each order is put right by its own decision, with a reason on the record.'
            )}
          </p>

          {data.cancelled_unrefunded.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-text-secondary text-[12.5px] font-semibold">
                {t('ملغاة ومدفوعة ولم يُعَد مبلغها', 'Cancelled and paid, never refunded')}
              </h4>
              {data.cancelled_unrefunded.map((o) => (
                <div key={o.order_id} className="flex items-center justify-between gap-3 border-t border-border-subtle pt-2">
                  <div className="min-w-0">
                    <p className="text-text-primary text-[12.5px] font-semibold truncate" dir="ltr">{o.order_id}</p>
                    <p className="text-text-muted text-[11.5px] truncate">{people(o)}</p>
                    <p className="text-text-secondary text-[11.5px]">
                      {t('دُفع من المحفظة:', 'Paid from the wallet:')}{' '}
                      <span dir="ltr" className="tabular-nums">{iqd(o.paid_iqd ?? o.total_iqd)}</span>
                    </p>
                  </div>
                  <Act
                    label={t('إعادة المبلغ للزبون', 'Refund the customer')}
                    icon={<Wallet className="w-3.5 h-3.5" aria-hidden="true" />}
                    onClick={() => {
                      setDone('');
                      setAsk({
                        title: t(`إعادة مبلغ الطلب ${o.order_id}`, `Refund order ${o.order_id}`),
                        consequence: t(
                          'يعود للزبون ما دفعه من محفظته لهذا الطلب الملغى، مرة واحدة، ولا يُحتسب للتاجر شيء عنه. المخزون والكوبون لا يُمسّان.',
                          'The customer gets back what their wallet paid for this cancelled order, once, and the merchant is credited nothing for it. Stock and the coupon are not touched.'
                        ),
                        confirmLabel: t('إعادة المبلغ', 'Refund'),
                        onConfirm: async (reason) => {
                          try {
                            const r = await adminCommunityApi.reconcileRefund(o.order_id, reason);
                            setDone(
                              r.replayed
                                ? t('أُعيد هذا المبلغ مسبقًا — لم يُعَد مرتين.', 'That refund was already made — it was not made twice.')
                                : t('أُعيد المبلغ للزبون.', 'The customer was refunded.')
                            );
                            load();
                          } catch (e) {
                            throw refused(e);
                          }
                        },
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {data.refunded_reopened.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-text-secondary text-[12.5px] font-semibold">
                {t('أُعيد مبلغها ثم أُعيد فتحها', 'Refunded, then re-opened')}
              </h4>
              {data.refunded_reopened.map((o) => (
                <div key={o.order_id} className="flex items-center justify-between gap-3 border-t border-border-subtle pt-2">
                  <div className="min-w-0">
                    <p className="text-text-primary text-[12.5px] font-semibold truncate" dir="ltr">{o.order_id}</p>
                    <p className="text-text-muted text-[11.5px] truncate">{people(o)}</p>
                    <p className="text-text-secondary text-[11.5px]">
                      {t('مستحقات التاجر:', 'Merchant credit:')}{' '}
                      <span dir="ltr" className="tabular-nums">{iqd(o.credit_iqd)}</span>{' '}
                      {o.credit_state === 'available' ? t('(متاحة)', '(available)') : t('(معلّقة)', '(pending)')}
                    </p>
                  </div>
                  <Act
                    label={t('إلغاء مستحقات التاجر', 'Reverse the credit')}
                    danger
                    onClick={() => {
                      setDone('');
                      setAsk({
                        title: t(`مستحقات الطلب ${o.order_id}`, `Credit on order ${o.order_id}`),
                        consequence: t(
                          `استرد الزبون مبلغ هذا الطلب، فتُلغى مستحقات التاجر عنه (${iqd(o.credit_iqd)}). يبقى الطلب نفسه كما هو.`,
                          `The customer was refunded for this order, so the merchant's credit for it (${iqd(o.credit_iqd)}) is reversed. The order itself is left as it is.`
                        ),
                        confirmLabel: t('إلغاء المستحقات', 'Reverse'),
                        danger: true,
                        onConfirm: async (reason) => {
                          try {
                            const r = await adminCommunityApi.reconcileReverseCredit(o.order_id, reason);
                            setDone(
                              r.replayed
                                ? t('أُلغيت هذه المستحقات مسبقًا.', 'That credit was already reversed.')
                                : t('أُلغيت مستحقات التاجر عن الطلب.', "The merchant's credit on the order was reversed.")
                            );
                            load();
                          } catch (e) {
                            throw refused(e);
                          }
                        },
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <p role="status" className={done ? 'text-success text-[12px] mt-3' : 'sr-only'}>
        {done}
      </p>
      <ReasonSheet request={ask} onClose={() => setAsk(null)} t={t} />
    </Section>
  );
}

// ---------------------------------------------------------------- settings

function SettingsSection({ t }: { t: T }) {
  const [s, setS] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    adminCommunityApi.settings().then((d) => setS(d.settings)).catch(() => setS({}));
  }, []);

  if (!s) return <Spin />;

  const num = (k: string) => Number(s[k] ?? 0);

  async function save() {
    setSaving(true);
    setErr('');
    setSaved(false);
    try {
      await adminCommunityApi.saveSettings({
        communityFeeStorePercentX100: num('communityFeeStorePercentX100'),
        communityFeeRequestPercentX100: num('communityFeeRequestPercentX100'),
        communityFeeMinIqd: num('communityFeeMinIqd'),
        communityAutoCompleteDays: num('communityAutoCompleteDays'),
        communityRequestExpiryDays: num('communityRequestExpiryDays'),
        merchantDeliveryFeeMaxIqd: num('merchantDeliveryFeeMaxIqd'),
      });
      setSaved(true);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'error');
    } finally {
      setSaving(false);
    }
  }

  const set = (k: string, v: string) => setS({ ...s, [k]: v });

  return (
    <div className="space-y-4">
      <Section title={t('العمولة', 'Commission')}>
        <div className="space-y-4">
          <PercentField
            label={t('عمولة مبيعات المتاجر', 'Direct store sales')}
            valueX100={num('communityFeeStorePercentX100')}
            onChange={(v) => set('communityFeeStorePercentX100', String(v))}
            t={t}
          />
          <PercentField
            label={t('عمولة الطلبات المخصصة', 'Custom request work')}
            valueX100={num('communityFeeRequestPercentX100')}
            onChange={(v) => set('communityFeeRequestPercentX100', String(v))}
            t={t}
          />
          <NumField
            label={t('حد أدنى للعمولة (د.ع)', 'Minimum fee (IQD)')}
            value={num('communityFeeMinIqd')}
            onChange={(v) => set('communityFeeMinIqd', String(v))}
          />
        </div>
        <div className="mt-4 space-y-2">
          {/* The platform's maximum merchant delivery fee (owner decision 2026-09-25). */}
          <NumField
            label={t('أعلى أجرة توصيل يحددها التاجر (د.ع)', 'Maximum merchant delivery fee (IQD)')}
            value={num('merchantDeliveryFeeMaxIqd')}
            onChange={(v) => set('merchantDeliveryFeeMaxIqd', String(v))}
          />
          <p className="text-text-muted text-[11.5px] leading-relaxed">
            {t(
              'العمولة على البضاعة لا على التوصيل، فالحد يمنع نقل السعر إلى أجرة التوصيل. أي أجرة محفوظة أعلى منه تُحسب عند الدفع بقيمة الحد.',
              'Commission is on the goods, not the delivery, so this cap stops the price moving into the delivery fee. Any saved fee above it is charged at the cap.'
            )}
          </p>
        </div>
        <p className="text-warning text-[11.5px] mt-4 leading-relaxed">
          {t(
            'التغيير يسري على المعاملات الجديدة فقط. كل طلب سابق يحتفظ بنسبته المسجّلة وقت البيع.',
            'A change applies to NEW transactions only. Every past order keeps the rate recorded at the time of sale.'
          )}
        </p>
      </Section>

      <Section title={t('دورة حياة الطلب', 'Order lifecycle')}>
        <div className="space-y-4">
          <NumField
            label={t('أيام التأكيد قبل التحرير التلقائي', 'Days to confirm before auto-release')}
            value={num('communityAutoCompleteDays')}
            onChange={(v) => set('communityAutoCompleteDays', String(v))}
          />
          <p className="text-text-muted text-[11.5px] leading-relaxed -mt-2">
            {num('communityAutoCompleteDays') === 0
              ? t(
                  'القيمة 0 تعني: لا تحرير تلقائي إطلاقًا. الأموال لا تتحرك إلا بتأكيد إنسان.',
                  '0 means: no automatic release at all. Money only ever moves when a human confirms.'
                )
              : t(
                  'بعد تعليم التاجر للطلب كمُسلَّم، يملك العميل هذه المدة للتأكيد أو فتح نزاع.',
                  'After the merchant marks it delivered, the customer has this long to confirm or dispute.'
                )}
          </p>
          <NumField
            label={t('مدة صلاحية الطلب (أيام)', 'Request expiry (days)')}
            value={num('communityRequestExpiryDays')}
            onChange={(v) => set('communityRequestExpiryDays', String(v))}
          />
        </div>
      </Section>

      {err && <Err text={err} />}

      <button
        onClick={save}
        disabled={saving}
        className="lv-button lv-button-primary w-full"
      >
        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <Check className="w-4 h-4" /> : null}
        {saved ? t('تم الحفظ', 'Saved') : t('حفظ الإعدادات', 'Save settings')}
      </button>
    </div>
  );
}

/**
 * A percentage the operator reads as a percentage.
 *
 * Stored in hundredths so the money split stays integer arithmetic; showing
 * "500" to someone setting a commission would be an invitation to type 5 and
 * charge 0.05%.
 */
function PercentField({
  label,
  valueX100,
  onChange,
  t,
}: {
  label: string;
  valueX100: number;
  onChange: (x100: number) => void;
  t: T;
}) {
  return (
    <div>
      <label className="block text-text-secondary text-[12.5px] font-semibold mb-2">{label}</label>
      <div className="flex items-center gap-2">
        <input
          className="lv-input flex-1 text-[14px]"
          type="number"
          step="0.01"
          min="0"
          max="100"
          value={(valueX100 / 100).toFixed(2)}
          onChange={(e) => onChange(Math.round(Number(e.target.value) * 100))}
          dir="ltr"
        />
        <span className="text-text-secondary text-[14px] font-semibold w-6">%</span>
      </div>
      <p className="text-text-muted text-[11px] mt-1.5" dir="ltr">
        {t('مثال: 50,000 د.ع →', 'e.g. 50,000 IQD →')} {iqd(Math.floor((50000 * valueX100) / 10000))}{' '}
        {t('عمولة', 'fee')}
      </p>
    </div>
  );
}

function NumField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <label className="block text-text-secondary text-[12.5px] font-semibold mb-2">{label}</label>
      <input
        className="lv-input text-[14px]"
        type="number"
        min="0"
        value={value}
        onChange={(e) => onChange(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
        dir="ltr"
      />
    </div>
  );
}

// ------------------------------------------------------------------- bits

// ------------------------------------------------------------ demo data

interface DemoStatus {
  present: boolean;
  total: number;
  counts: Record<string, number>;
  community_open: boolean;
}

/**
 * «بيانات تجريبية» (worker/lib/communityDemo.ts): the owner's demo content for
 * testing the closed community — the counts, one press to add the set, one
 * to remove all of it behind the app's own confirm. The owner or a full
 * admin only: an assistant's status read is refused, and the card is not
 * drawn. Adding is disabled, with the reason, while the community is open.
 */
function DemoDataCard() {
  const { lang } = useLanguage();
  const s = DEMO_CARD_STRINGS[lang] ?? DEMO_CARD_STRINGS.ar;
  const [confirm, confirmDialog] = useConfirm();
  const [st, setSt] = useState<DemoStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setSt(await api.get<DemoStatus>('/api/admin/community/demo'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setHidden(true);
      else toast.error(s.failed);
    }
  }, [s.failed]);

  useEffect(() => {
    void load();
  }, [load]);

  if (hidden) return null;
  if (!st) return <Spin />;

  const failure = (e: unknown) => {
    const code = e instanceof ApiError ? e.code ?? '' : '';
    toast.error(code ? `${s.failed} (${code})` : s.failed);
  };

  async function seed() {
    setBusy(true);
    try {
      const r = await api.post<{ created: boolean; already_present: boolean; counts: Record<string, number> }>('/api/admin/community/demo/seed', {});
      const n = Object.values(r.counts ?? {}).reduce((a, b) => a + b, 0);
      if (r.created) toast.success(s.seeded(n));
      else toast.info(s.alreadyPresent);
    } catch (e) {
      failure(e);
    } finally {
      setBusy(false);
      void load();
    }
  }

  async function remove() {
    if (!st) return;
    const ok = await confirm({
      title: s.removeTitle,
      consequence: s.removeConsequence(st.total),
      confirmLabel: s.removeConfirm,
      cancelLabel: s.cancel,
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.post<{ total: number }>('/api/admin/community/demo/remove', {});
      toast.success(s.removed(r.total));
    } catch (e) {
      failure(e);
    } finally {
      setBusy(false);
      void load();
    }
  }

  const rows = Object.entries(st.counts).filter(([, n]) => n > 0);
  return (
    <div className="lv-surface p-4" data-demo-card>
      <h3 className="text-gold font-bold text-[13px] mb-3">{s.title}</h3>
      <p className="text-text-muted text-[11.5px] leading-relaxed">{s.intro}</p>
      {rows.length ? (
        <div className="mt-3 space-y-1">
          <p className="text-text-primary text-[12.5px] font-semibold">{s.total(st.total)}</p>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px] text-text-secondary">
            {rows.map(([k, n]) => (
              <li key={k} className="flex justify-between gap-2">
                <span>{s.tables[k] ?? k}</span>
                <span className="tabular-nums">{n}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-text-secondary text-[12.5px]">{s.none}</p>
      )}
      {st.community_open && <p className="text-warning text-[11.5px] mt-3 leading-relaxed">{s.openBlocked}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={seed}
          disabled={busy || st.community_open || st.present}
          className="lv-button lv-button-secondary lv-button-sm"
          data-demo-seed
        >
          {s.seed}
        </button>
        <button
          type="button"
          onClick={remove}
          disabled={busy || st.total === 0}
          className="lv-button lv-button-danger lv-button-sm"
          data-demo-remove
        >
          {s.remove}
        </button>
      </div>
      {confirmDialog}
    </div>
  );
}

function Spin() {
  return (
    <div className="py-12 flex justify-center">
      <Loader2 className="w-5 h-5 text-gold animate-spin" />
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="py-12 text-center text-text-muted text-[13px]">{text}</p>;
}

function Err({ text }: { text: string }) {
  return (
    <div className="lv-alert lv-alert-danger">
      <p className="text-text-primary text-[12.5px]">{text}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="lv-surface p-4">
      <h3 className="text-gold font-bold text-[13px] mb-3">{title}</h3>
      {children}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  accent,
  danger,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
  danger?: boolean;
}) {
  return (
    <div
      className={`rounded-lg p-3 ${danger ? 'bg-danger/10' : 'lv-well'}`}
    >
      <p className="text-text-muted text-[11px] mb-1">{label}</p>
      <p
        className={`font-bold text-[15px] tabular-nums ${danger ? 'text-danger' : accent ? 'text-gold' : 'text-text-primary'}`}
        dir="ltr"
      >
        {value}
      </p>
      {sub && <p className="text-text-muted text-[10.5px] mt-0.5">{sub}</p>}
    </div>
  );
}

function Act({
  label,
  icon,
  onClick,
  danger,
  disabled,
}: {
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`lv-button lv-button-sm ${danger ? 'lv-button-danger' : 'lv-button-secondary'}`}
    >
      {icon}
      {label}
    </button>
  );
}

function StatusPill({ status, t }: { status: string; t: T }) {
  // A status is information: a flat chip in its semantic tone (build plan §5).
  const map: Record<string, Tone> = {
    active: 'success',
    restricted: 'warning',
    suspended: 'danger',
  };
  const label: Record<string, string> = {
    active: t('نشط', 'Active'),
    restricted: t('مقيّد', 'Restricted'),
    suspended: t('موقوف', 'Suspended'),
  };
  return (
    <StatusChip tone={map[status] ?? map.active} className="shrink-0">
      {label[status] ?? status}
    </StatusChip>
  );
}

function EscrowPill({ state, t }: { state: string; t: T }) {
  const map: Record<string, Tone> = {
    held: 'info',
    released: 'success',
    refunded: 'neutral',
    partially_refunded: 'warning',
    disputed: 'danger',
    pending: 'neutral',
    cancelled: 'neutral',
  };
  const label: Record<string, string> = {
    held: t('محتجز', 'Held', 'ڕاگیراو'),
    released: t('محرَّر', 'Released', 'ئازادکراو'),
    refunded: t('مُعاد', 'Refunded', 'گەڕێندراوەتەوە'),
    partially_refunded: t('مُعاد جزئيًا', 'Partly refunded', 'بەشێکی گەڕێندراوەتەوە'),
    disputed: t('نزاع', 'Disputed', 'ناکۆکی'),
    pending: t('قيد الإنشاء', 'Pending', 'لە دروستکردندایە'),
    cancelled: t('ملغي', 'Cancelled', 'هەڵوەشێنراوە'),
  };
  return (
    <StatusChip tone={map[state] ?? map.pending} className="shrink-0">
      {label[state] ?? state}
    </StatusChip>
  );
}

function ComplaintPill({ status, t }: { status: string; t: T }) {
  const map: Record<string, Tone> = {
    submitted: 'warning',
    under_review: 'info',
    waiting_customer: 'neutral',
    waiting_merchant: 'neutral',
    resolved: 'success',
    rejected: 'neutral',
    closed: 'neutral',
  };
  return (
    <StatusChip tone={map[status] ?? map.submitted} className="shrink-0">
      {complaintStatusLabel(status, t)}
    </StatusChip>
  );
}

function complaintStatusLabel(s: string, t: T): string {
  switch (s) {
    case 'submitted': return t('جديدة', 'New', 'نوێ');
    case 'under_review': return t('قيد المراجعة', 'Under review', 'لە پێداچوونەوەدایە');
    case 'waiting_customer': return t('بانتظار العميل', 'Waiting on customer', 'چاوەڕوانی کڕیار');
    case 'waiting_merchant': return t('بانتظار التاجر', 'Waiting on merchant', 'چاوەڕوانی بازرگان');
    case 'resolved': return t('محلولة', 'Resolved', 'چارەسەرکراو');
    case 'rejected': return t('مرفوضة', 'Rejected', 'ڕەتکراوە');
    case 'closed': return t('مغلقة', 'Closed', 'داخراو');
    default: return s;
  }
}
