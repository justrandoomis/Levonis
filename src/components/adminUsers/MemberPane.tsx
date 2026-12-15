/**
 * THE MEMBER, AS A DETAIL PANE (admin redesign, 2026-12-14) — the old
 * «ملف العضو» window rebuilt in the admin kit: docked beside the list on a
 * wide screen, a drawer below that, full screen with a back button on a phone
 * (kit DetailPane; the phone's back button closes it first).
 *
 * Eight tabs, each answering one question: Profile (who), Orders (what they
 * bought), Wallet (their money — only when the server sent it), Membership
 * (what they hold, its history, and the REAL grant), Support (tickets and
 * restrictions), Devices (their units and trade-ins), Security (sign-ins,
 * role, investor) and Activity (who changed what, from the audit log).
 *
 * EVERY FIGURE OF MONEY IS BEHIND THE SERVER'S ANSWER, not behind a role test:
 *
 *   «cost وجميع تفاصيل الربح متاحة فقط للمالك/الدور المالي. مساعد الأدمن
 *    العادي لا يراها في API ولا في HTML ولا في export»
 *
 * For a restricted admin `GET /users/:id/detail` has no `financial` key at all
 * (the handler never reads the numbers), so there is nothing to render and the
 * Wallet tab says why. The session's own hints are never consulted for money
 * here — this pane reflects the answer to THIS request. Cost is never shown on
 * this screen at all.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  BadgeCheck,
  ClipboardList,
  Coins,
  Copy,
  LifeBuoy,
  Lock,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { api, ApiError, formatIqd, formatUsdCents, formatWalletIqd } from '../../lib/api';
import { useWallet } from '../../WalletContext';
import { useAuth } from '../../AuthContext';
import { Button, IconButton } from '../ui/Button';
import { toast } from '../ui/Toast';
import { DetailPane, KeyValueList, Section, StaffNotes, Stat, StatusPill, StatusTabs, Timeline, EmptyState, type TimelineEvent } from '../adminKit';
import { useUsersStrings } from './strings';
import { useMemberWords, type MemberWords } from './words';
import { WalletAdjustPanel } from './WalletAdjustPanel';
import { MembershipGrant } from './MembershipGrant';
import { RoleEditor } from './RoleEditor';
import type {
  AdminScope,
  MemberActivityEvent,
  MemberDetailResponse,
  MemberDevice,
  MemberTradeIn,
  SupportMemberView,
} from './types';

export type MemberTab = 'profile' | 'orders' | 'wallet' | 'membership' | 'support' | 'devices' | 'security' | 'activity';

/** Where a quick link goes: another admin tab, with the search it should open on. */
export type NavigateTo = (tab: 'orders' | 'support' | 'trade_in' | 'memberships', params: Record<string, string>) => void;

/**
 * THE MEMBER'S BALANCE AS THE MEMBER SEES IT — the server's dinars
 * (`wallet_iqd`, the same `walletIqdAvailable` their wallet page reads), not
 * the cents converted at today's rate: a member who typed 50,000 د.ع read
 * 49,994 here. A server older than the field still converts the cents.
 */
function memberWalletIqd(f: { wallet_iqd?: number; wallet_usd_cents: number }, exchangeRate: number): string {
  return typeof f.wallet_iqd === 'number' && Number.isFinite(f.wallet_iqd)
    ? formatIqd(f.wallet_iqd)
    : formatWalletIqd(f.wallet_usd_cents, exchangeRate);
}

const num = (n: number) => <bdi dir="ltr" className="adm-num">{n.toLocaleString('en-US')}</bdi>;

export function MemberPane({
  userId,
  onClose,
  onChanged,
  onManageAccess,
  onNavigate,
}: {
  userId: string | null;
  onClose: () => void;
  /** The list row should show what the server now stores. */
  onChanged: (id: string, patch: { role?: 'customer' | 'merchant' | 'admin'; admin_scope?: AdminScope; is_investor?: number }) => void;
  /** Open «صلاحية المساعد» with this email. */
  onManageAccess: (email: string) => void;
  onNavigate: NavigateTo;
}) {
  const { exchangeRate } = useWallet();
  const s = useUsersStrings();
  const w = useMemberWords();
  const { loc } = w;
  const { user: viewer } = useAuth();
  const open = userId !== null;

  const [view, setView] = useState<MemberDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [support, setSupport] = useState<SupportMemberView | null>(null);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [tab, setTab] = useState<MemberTab>('profile');

  const load = useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      try {
        const d = await api.get<MemberDetailResponse>(`/api/admin/users/${encodeURIComponent(id)}/detail`);
        setView(d);
      } catch (err) {
        setError(w.error(err, w.loadFailed));
      } finally {
        setLoading(false);
      }
    },
    [w]
  );

  const loadSupport = useCallback(
    async (id: string) => {
      setSupportError(null);
      try {
        setSupport(await api.get<SupportMemberView>(`/api/support/admin/members/${encodeURIComponent(id)}`));
      } catch (err) {
        setSupportError(w.error(err, w.loadFailed));
      }
    },
    [w]
  );

  useEffect(() => {
    if (!userId) return;
    // The previous member's numbers must not sit under the new member's name
    // for even one frame — a mis-read waiting to happen on a "who is this" screen.
    setView(null);
    setSupport(null);
    void load(userId);
    void loadSupport(userId);
  }, [userId, load, loadSupport]);

  const m = view?.member;
  const who = m ? (
    <>
      <strong>{m.identity.name || m.identity.username || s.unnamed}</strong> · <bdi dir="ltr">{m.identity.email}</bdi>
    </>
  ) : null;

  const tabs: Array<{ id: MemberTab; label: string }> = [
    { id: 'profile', label: loc('الملف', 'Profile', 'پرۆفایل') },
    { id: 'orders', label: loc('الطلبات', 'Orders', 'داواکارییەکان') },
    { id: 'wallet', label: loc('المحفظة', 'Wallet', 'جزدان') },
    { id: 'membership', label: loc('العضوية', 'Membership', 'ئەندامێتی') },
    { id: 'support', label: loc('الدعم', 'Support', 'پشتگیری') },
    { id: 'devices', label: loc('الأجهزة والاستبدال', 'Devices & trade-ins', 'ئامێر و گۆڕینەوە') },
    { id: 'security', label: loc('الأمان والدور', 'Security & role', 'ئاسایش و ڕۆڵ') },
    { id: 'activity', label: loc('السجل', 'Activity', 'تۆمار') },
  ];

  const copyId = async () => {
    if (!m) return;
    try {
      await navigator.clipboard.writeText(m.identity.id);
      toast.success(loc('نُسخ المعرّف', 'ID copied', 'ناسنامە کۆپی کرا'));
    } catch {
      toast.error(loc('تعذّر النسخ', 'Could not copy', 'کۆپی نەکرا'));
    }
  };

  const contact = m?.identity.phone_e164 || m?.identity.email || '';

  return (
    <DetailPane
      open={open}
      onClose={onClose}
      label={m ? m.identity.name || m.identity.email : s.memberTitle}
      title={m ? m.identity.name || m.identity.username || s.unnamed : s.memberTitle}
      subtitle={m ? <bdi dir="ltr">{m.identity.email}</bdi> : null}
      actions={m ? <IconButton label={loc('نسخ معرّف العضو', 'Copy member ID', 'کۆپیکردنی ناسنامەی ئەندام')} icon={<Copy size={16} aria-hidden="true" />} onClick={() => void copyId()} /> : undefined}
      className="adm-users-pane"
      footer={
        m ? (
          <>
            <Button variant="secondary" icon={<ClipboardList size={16} aria-hidden="true" />} onClick={() => onNavigate('orders', { q: contact })} data-member-link="orders">
              {loc('طلباته', 'Their orders', 'داواکارییەکانی')}
            </Button>
            <Button variant="secondary" icon={<LifeBuoy size={16} aria-hidden="true" />} onClick={() => onNavigate('support', { q: m.identity.email, user: m.identity.id })} data-member-link="support">
              {loc('محادثاته وتذاكره', 'Their support threads', 'پەیامەکانی پشتگیری')}
            </Button>
          </>
        ) : undefined
      }
    >
      {loading && !view && <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>}
      {error && (
        <div className="lv-alert lv-alert-danger adm-users-err" role="alert">
          <span>{error}</span>{' '}
          {userId && (
            <Button size="sm" variant="secondary" onClick={() => void load(userId)}>
              {s.retry}
            </Button>
          )}
        </div>
      )}
      {view && m && (
        <div className="adm-stack" data-member-pane={m.identity.id}>
          <div className="adm-row" data-wrap>
            <StatusPill tone={m.identity.role === 'admin' ? 'info' : m.identity.role === 'merchant' ? 'accent' : 'neutral'} dot={false}>
              {w.role(m.identity.role)}
            </StatusPill>
            {m.identity.is_owner && (
              <StatusPill tone="success" icon={<ShieldCheck size={12} aria-hidden="true" />} dot={false}>
                {s.ownerBadge}
              </StatusPill>
            )}
            {m.identity.is_self && <StatusPill tone="info">{s.selfBadge}</StatusPill>}
            {m.identity.role === 'admin' && !m.identity.is_owner && (
              <StatusPill tone={m.identity.admin_scope === 'assistant' ? 'warning' : 'info'} icon={m.identity.admin_scope === 'assistant' ? <Lock size={12} aria-hidden="true" /> : undefined} dot={false}>
                {m.identity.admin_scope === 'assistant' ? s.assistantBadge : s.fullBadge}
              </StatusPill>
            )}
            {m.membership.is_investor && (
              <StatusPill tone="success" icon={<TrendingUp size={12} aria-hidden="true" />} dot={false}>
                {s.fInvestor}
              </StatusPill>
            )}
            {m.active_restrictions > 0 && (
              <StatusPill tone="danger" icon={<Ban size={12} aria-hidden="true" />} dot={false}>
                {s.secRestrictions}: {num(m.active_restrictions)}
              </StatusPill>
            )}
            {!m.identity.email_verified_at && <StatusPill tone="warning">{loc('البريد غير مؤكَّد', 'Email not verified', 'ئیمەیڵ پشتڕاست نەکراوەتەوە')}</StatusPill>}
          </div>

          <StatusTabs label={loc('أقسام ملف العضو', 'Member sections', 'بەشەکانی پرۆفایلی ئەندام')} value={tab} onChange={(t) => setTab(t as MemberTab)} options={tabs} className="adm-users-tabs" />

          {tab === 'profile' && <ProfileTab view={view} w={w} />}
          {tab === 'orders' && (
            <div className="adm-stack" data-member-tab="orders">
              <div className="adm-grid" style={{ '--adm-col': '130px' } as React.CSSProperties}>
                <Stat label={s.fOrders} value={num(m.activity.orders_total)} />
                <Stat label={s.fDelivered} value={num(m.activity.orders_delivered)} />
                <Stat label={s.fOpen} value={num(m.activity.orders_open)} />
                <Stat label={s.fCancelled} value={num(m.activity.orders_cancelled)} />
              </div>
              <KeyValueList
                items={[
                  { label: s.fLastOrder, value: w.dateTime(m.activity.last_order_at, s.never) },
                  // Money only when the server sent it.
                  ...(view.financial
                    ? [
                        { label: s.fLifetime, value: formatIqd(view.financial.lifetime_value_iqd), ltr: true },
                        { label: s.fDeliveredValue, value: formatIqd(view.financial.delivered_value_iqd), ltr: true },
                      ]
                    : []),
                ]}
              />
              {view.financial && <p className="adm-users-note">{s.lifetimeNote}</p>}
              <div>
                <Button variant="secondary" icon={<ClipboardList size={16} aria-hidden="true" />} onClick={() => onNavigate('orders', { q: contact })}>
                  {loc('افتح طلباته في «الطلبات»', 'Open their orders in «Orders»', 'داواکارییەکانی لە «داواکارییەکان» بکەرەوە')}
                </Button>
              </div>
            </div>
          )}
          {tab === 'wallet' && (
            <div className="adm-stack" data-member-tab="wallet">
              {/*
                THE ONE TAB THAT IS AUTHORIZATION AND NOT LAYOUT. `view.financial`
                is present only when the SERVER decided this account may see
                money. No `hidden`, no role test — for a restricted admin these
                numbers were never read out of the database.
              */}
              {view.financial ? (
                <div className="adm-grid" style={{ '--adm-col': '150px' } as React.CSSProperties} data-member-section="financial">
                  <Stat label={s.fWalletUsd} value={<bdi dir="ltr">{memberWalletIqd(view.financial, exchangeRate)}</bdi>} hint={<bdi dir="ltr">{formatUsdCents(view.financial.wallet_usd_cents)}</bdi>} />
                  <Stat label={s.fWalletPoints} value={num(view.financial.wallet_points)} />
                  <Stat label={s.fBnplLimit} value={<bdi dir="ltr">{formatIqd(view.financial.bnpl_credit_limit_iqd)}</bdi>} />
                  <Stat label={s.fBnplDue} value={<bdi dir="ltr">{formatIqd(view.financial.bnpl_outstanding_iqd)}</bdi>} tone={view.financial.bnpl_outstanding_iqd > 0 ? 'warning' : undefined} />
                </div>
              ) : (
                <EmptyState
                  icon={<Lock size={20} aria-hidden="true" />}
                  title={loc('المحفظة مخفية عن حسابك', 'The wallet is hidden from your account', 'جزدانەکە لە هەژمارەکەت شاراوەیە')}
                  description={s.moneyHidden}
                />
              )}
              {/* «تعديل الرصيد والنقاط» — behind the same server decision as the
                  figures above: no `financial`, no control. */}
              {view.financial && (
                <Section title={s.adjTitle} as="h3">
                  <WalletAdjustPanel
                    key={m.identity.id}
                    userId={m.identity.id}
                    who={who}
                    balanceIqd={
                      typeof view.financial.wallet_iqd === 'number' && Number.isFinite(view.financial.wallet_iqd)
                        ? view.financial.wallet_iqd
                        : Math.floor((view.financial.wallet_usd_cents * exchangeRate) / 100)
                    }
                    points={view.financial.wallet_points}
                    onDone={() => void load(m.identity.id)}
                  />
                </Section>
              )}
            </div>
          )}
          {tab === 'membership' && (
            <MembershipTab
              view={view}
              support={support}
              supportError={supportError}
              w={w}
              who={who}
              mayGrant={viewer?.can_move_money === true}
              onReload={() => {
                void load(m.identity.id);
                void loadSupport(m.identity.id);
              }}
            />
          )}
          {tab === 'support' && (
            <SupportTab
              support={support}
              supportError={supportError}
              w={w}
              onOpenSupport={() => onNavigate('support', { q: m.identity.email, user: m.identity.id })}
              onOpenMembers={() => onNavigate('memberships', { q: m.identity.email })}
            />
          )}
          {tab === 'devices' && (
            <DevicesTab userId={m.identity.id} email={m.identity.email} w={w} onOpenTradeIns={() => onNavigate('trade_in', { q: m.identity.email })} />
          )}
          {tab === 'security' && (
            <div className="adm-stack" data-member-tab="security">
              <Section title={loc('الدخول', 'Sign-ins', 'چوونەژوورەوە')} as="h3">
                <KeyValueList
                  items={[
                    { label: s.fLastSeen, value: w.dateTime(m.activity.newest_session_at, s.never) },
                    { label: s.fLiveSessions, value: num(m.activity.live_sessions) },
                    { label: s.fEmailVerified, value: m.identity.email_verified_at ? w.date(m.identity.email_verified_at, s.never) : s.no },
                  ]}
                />
                <p className="adm-users-note">{s.lastSeenNote}</p>
              </Section>
              <RoleEditor
                key={`${m.identity.id}:${m.identity.role}:${m.identity.admin_scope}:${m.membership.is_investor}`}
                target={{
                  id: m.identity.id,
                  role: m.identity.role,
                  admin_scope: m.identity.admin_scope,
                  is_owner: m.identity.is_owner,
                  is_self: m.identity.is_self,
                  is_investor: m.membership.is_investor,
                }}
                who={who}
                onManageAccess={() => onManageAccess(m.identity.email)}
                onSaved={(next) => {
                  onChanged(m.identity.id, { role: next.role, admin_scope: next.admin_scope, is_investor: next.is_investor ? 1 : 0 });
                  void load(m.identity.id);
                }}
              />
            </div>
          )}
          {tab === 'activity' && <ActivityTab userId={m.identity.id} w={w} />}
        </div>
      )}
    </DetailPane>
  );
}

// ------------------------------------------------------------------ Profile

function ProfileTab({ view, w }: { view: MemberDetailResponse; w: MemberWords }) {
  const s = useUsersStrings();
  const { loc } = w;
  const m = view.member;
  return (
    <div className="adm-stack" data-member-tab="profile">
      <Section title={s.secIdentity} as="h3">
        <KeyValueList
          items={[
            { label: s.fEmail, value: m.identity.email, ltr: true },
            { label: s.fUsername, value: m.identity.username || s.none, ltr: !!m.identity.username },
            { label: s.fPhone, value: m.identity.phone_e164 || s.none, ltr: !!m.identity.phone_e164 },
            { label: s.fCountry, value: w.country(m.identity.country) },
            { label: s.fLocale, value: w.locale(m.identity.locale) },
            { label: s.fEmailVerified, value: m.identity.email_verified_at ? w.date(m.identity.email_verified_at, s.never) : s.no },
            { label: s.fJoined, value: w.dateTime(m.identity.created_at, s.never) },
            { label: loc('آخر تحديث للحساب', 'Account last updated', 'دوا نوێکردنەوەی هەژمار'), value: w.dateTime(m.identity.updated_at, s.never) },
            { label: loc('معرّف العضو', 'Member ID', 'ناسنامەی ئەندام'), value: m.identity.id, ltr: true },
          ]}
        />
      </Section>

      <StaffNotes subjectType="user" subjectId={m.identity.id} />

      <Section title={s.secChannels} as="h3">
        {m.channels.length === 0 ? (
          <p className="adm-users-note">{s.noChannels}</p>
        ) : (
          <div className="adm-row" data-wrap>
            {m.channels.map((ch) => (
              <StatusPill key={ch.channel} tone={!ch.enabled ? 'neutral' : ch.is_primary ? 'success' : 'info'}>
                {w.channel(ch.channel)}
                {ch.is_primary ? ` · ${s.primaryChannel}` : ''}
                {!ch.enabled ? ` · ${s.channelOff}` : ''}
              </StatusPill>
            ))}
          </div>
        )}
      </Section>

      <Section title={s.secAddress} as="h3">
        {m.approved_address ? (
          <KeyValueList
            items={[
              { label: s.fState, value: <StatusPill tone={m.approved_address.state === 'approved' ? 'success' : 'neutral'}>{w.address(m.approved_address.state)}</StatusPill> },
              { label: s.fVersion, value: num(m.approved_address.version) },
              { label: s.fSubmitted, value: w.dateTime(m.approved_address.requested_at, s.never) },
              { label: s.fApproved, value: w.dateTime(m.approved_address.approved_at, s.never) },
            ]}
          />
        ) : (
          <p className="adm-users-note">{s.noAddress}</p>
        )}
      </Section>

      {/* The KYC desk's section (DECISIONS row 261): the server omits `kyc` outside it. */}
      {m.kyc !== undefined && (
        <Section title={s.secKyc} as="h3">
          <p className="adm-users-note">{s.kycNote}</p>
          {m.kyc ? (
            <KeyValueList
              items={[
                {
                  label: s.fState,
                  value: <StatusPill tone={m.kyc.state === 'verified' ? 'success' : m.kyc.state === 'rejected' ? 'danger' : 'neutral'}>{w.kyc(m.kyc.state)}</StatusPill>,
                },
                { label: s.fSubmitted, value: w.dateTime(m.kyc.submitted_at, s.never) },
                { label: loc('تاريخ القرار', 'Decided', 'ڕێکەوتی بڕیار'), value: w.dateTime(m.kyc.decided_at, s.never) },
                ...(m.kyc.reason ? [{ label: s.fReason, value: <span dir="auto">{m.kyc.reason}</span> }] : []),
              ]}
            />
          ) : (
            <p className="adm-users-note">{s.noKyc}</p>
          )}
        </Section>
      )}
    </div>
  );
}

// --------------------------------------------------------------- Membership

function MembershipTab({
  view,
  support,
  supportError,
  w,
  who,
  mayGrant,
  onReload,
}: {
  view: MemberDetailResponse;
  support: SupportMemberView | null;
  supportError: string | null;
  w: MemberWords;
  who: React.ReactNode;
  mayGrant: boolean;
  onReload: () => void;
}) {
  const s = useUsersStrings();
  const { loc } = w;
  const m = view.member;
  const history = support?.member.memberships ?? [];
  const nowIso = new Date().toISOString();
  const liveRow = history.find((r) => (r.state === 'active' && (!r.expires_at || r.expires_at >= nowIso)) || r.state === 'prepaid_pending_launch') ?? null;
  const current = liveRow ? `${w.tier(liveRow.tier)} · ${w.membershipState(liveRow.state)}` : w.membershipState('none');
  const debt = support?.member.debt;
  const months = (n: number) => loc(`${n} شهر`, n === 1 ? '1 month' : `${n} months`, `${n} مانگ`);

  return (
    <div className="adm-stack" data-member-tab="membership">
      <div className="adm-grid" style={{ '--adm-col': '150px' } as React.CSSProperties}>
        <Stat label={loc('العضوية الآن', 'Membership now', 'ئەندامێتی ئێستا')} value={liveRow ? w.tier(liveRow.tier) : w.tier('free')} hint={liveRow ? w.membershipState(liveRow.state) : undefined} />
        <Stat label={s.fExpiry} value={liveRow ? w.date(liveRow.expires_at, '—') : '—'} />
        <Stat label={s.fStreak} value={num(m.membership.checkin_streak)} />
      </div>
      <KeyValueList
        items={[
          { label: s.fBnplState, value: w.bnplState(m.bnpl_state) },
          ...(debt
            ? [{ label: loc('أهلية الدفع الآجل', 'Pay-later eligibility', 'شیاویی پارەدانی دواخراو'), value: debt.eligible ? loc('مؤهل الآن', 'Eligible now', 'ئێستا گونجاوە') : w.bnplReason(debt.eligibility_reason) || loc('غير مؤهل', 'Not eligible', 'گونجاو نییە') }]
            : []),
        ]}
      />

      <Section title={loc('سجل العضويات', 'Membership history', 'مێژووی ئەندامێتی')} as="h3">
        {supportError ? (
          <p className="adm-users-note" role="alert">{supportError}</p>
        ) : !support ? (
          <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>
        ) : history.length === 0 ? (
          <p className="adm-users-note">{loc('لم يحمل هذا العضو أي عضوية.', 'This member has never held a membership.', 'ئەم ئەندامە هەرگیز ئەندامێتی نەبووە.')}</p>
        ) : (
          <ul className="adm-users-list">
            {history.map((r) => (
              <li key={r.id} className="adm-users-item">
                <div className="adm-row" data-wrap>
                  <strong>{w.tier(r.tier)}</strong>
                  <span className="adm-muted">{months(r.duration_months)}</span>
                  <StatusPill tone={r.state === 'active' ? 'success' : r.state === 'prepaid_pending_launch' ? 'info' : 'neutral'}>{w.membershipState(r.state)}</StatusPill>
                  <span className="adm-muted">{w.membershipSource(r.source)}</span>
                </div>
                <p className="adm-small adm-muted">
                  {w.date(r.starts_at ?? r.purchased_at, '—')} ← {w.date(r.expires_at, '—')}
                  {/* The price paid is money: present only when the server sent it. */}
                  {typeof r.price_paid_iqd === 'number' && (
                    <>
                      {' · '}
                      <bdi dir="ltr">{formatIqd(r.price_paid_iqd)}</bdi>
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={loc('منح عضوية', 'Grant a membership', 'بەخشینی ئەندامێتی')} as="h3">
        {mayGrant ? (
          support ? (
            <MembershipGrant userId={m.identity.id} who={who} current={current} live={!!liveRow} onGranted={onReload} />
          ) : (
            <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>
          )
        ) : (
          <p className="adm-users-note" data-tone="warning">
            <Lock size={14} aria-hidden="true" />{' '}
            {loc(
              'منح العضوية للمالك أو لأدمن بصلاحية كاملة فقط.',
              'Granting a membership is for the owner or a full-access admin only.',
              'بەخشینی ئەندامێتی تەنها بۆ خاوەن یان بەڕێوەبەرێکی خاوەن دەسەڵاتی تەواوە.'
            )}
          </p>
        )}
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------ Support

function SupportTab({
  support,
  supportError,
  w,
  onOpenSupport,
  onOpenMembers,
}: {
  support: SupportMemberView | null;
  supportError: string | null;
  w: MemberWords;
  onOpenSupport: () => void;
  onOpenMembers: () => void;
}) {
  const s = useUsersStrings();
  const { loc } = w;
  if (supportError) return <p className="adm-users-note" role="alert">{supportError}</p>;
  if (!support) return <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>;
  const cases = support.member.restriction_cases;
  return (
    <div className="adm-stack" data-member-tab="support">
      <div className="adm-grid" style={{ '--adm-col': '150px' } as React.CSSProperties}>
        <Stat label={loc('تذاكر الدعم', 'Support tickets', 'تیکێتەکانی پشتگیری')} value={num(support.member.support_ticket_count)} />
        <Stat label={s.secRestrictions} value={num(cases.filter((c) => c.state === 'active').length)} tone={cases.some((c) => c.state === 'active') ? 'danger' : undefined} />
      </div>
      <div className="adm-row" data-wrap>
        <Button variant="secondary" icon={<LifeBuoy size={16} aria-hidden="true" />} onClick={onOpenSupport}>
          {loc('افتح محادثاته وتذاكره', 'Open their threads and tickets', 'پەیام و تیکێتەکانی بکەرەوە')}
        </Button>
        <Button variant="ghost" onClick={onOpenMembers}>
          {loc('فتح أو رفع قيد في «الأعضاء والدعم»', 'Open or lift a restriction in «Members & support»', 'کردنەوە یان لابردنی سنوور لە «ئەندامان و پشتگیری»')}
        </Button>
      </div>
      <Section title={loc('قضايا القيود', 'Restriction cases', 'کەیسەکانی سنووردارکردن')} as="h3">
        {cases.length === 0 ? (
          <p className="adm-users-note">{s.noRestrictions}</p>
        ) : (
          <ul className="adm-users-list">
            {cases.map((r) => (
              <li key={r.id} className="adm-users-item" data-state={r.state}>
                <div className="adm-row" data-wrap>
                  <StatusPill tone={r.state === 'active' ? 'danger' : 'neutral'}>{w.restrictionState(r.state)}</StatusPill>
                  <strong>{w.caseType(r.case_type || r.kind)}</strong>
                  {r.decision && <span className="adm-muted">{w.decision(r.decision)}</span>}
                  <span className="adm-muted adm-small">{w.date(r.opened_at, '—')}</span>
                </div>
                {r.benefit_flags.length > 0 && (
                  <div className="adm-row" data-wrap>
                    {r.benefit_flags.map((f) => (
                      <StatusPill key={f} tone="warning" dot={false}>
                        {w.benefit(f)}
                      </StatusPill>
                    ))}
                  </div>
                )}
                {r.reason && (
                  <p dir="auto" className="adm-small">
                    {r.reason}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------ Devices

function DevicesTab({ userId, email, w, onOpenTradeIns }: { userId: string; email: string; w: MemberWords; onOpenTradeIns: () => void }) {
  const { loc, lang } = w;
  const [units, setUnits] = useState<MemberDevice[] | null>(null);
  const [trades, setTrades] = useState<MemberTradeIn[] | null>(null);
  const [unitsError, setUnitsError] = useState<string | null>(null);
  const [tradesError, setTradesError] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    setUnits(null);
    setTrades(null);
    api
      .get<{ units: MemberDevice[] }>(`/api/devices/admin/units?user_id=${encodeURIComponent(userId)}`)
      .then((d) => !off && setUnits(d.units ?? []))
      .catch((err) => !off && setUnitsError(w.error(err, w.loadFailed)));
    api
      .get<{ requests?: MemberTradeIn[] }>(`/api/admin/trade-in/requests?q=${encodeURIComponent(email)}`)
      .then((d) => !off && setTrades(d.requests ?? []))
      .catch((err) => !off && setTradesError(w.error(err, w.loadFailed)));
    return () => {
      off = true;
    };
  }, [userId, email, w]);

  const nameOf = (u: MemberDevice) => (lang === 'ar' && u.product.name_ar) || (lang === 'ckb' && (u.product.name_ckb || u.product.name_ar)) || u.product.name;

  return (
    <div className="adm-stack" data-member-tab="devices">
      <Section title={loc('أجهزته', 'Their devices', 'ئامێرەکانی')} as="h3">
        {unitsError ? (
          <p className="adm-users-note" role="alert">{unitsError}</p>
        ) : !units ? (
          <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>
        ) : units.length === 0 ? (
          <p className="adm-users-note">{loc('لا أجهزة مسجّلة لهذا العضو.', 'No devices on record for this member.', 'هیچ ئامێرێک بۆ ئەم ئەندامە تۆمار نەکراوە.')}</p>
        ) : (
          <ul className="adm-users-list">
            {units.map((u) => (
              <li key={u.unit_id} className="adm-users-item">
                <div className="adm-row" data-wrap>
                  <strong dir="auto">{nameOf(u)}</strong>
                  <StatusPill tone={u.warranty.state === 'active' ? 'success' : u.warranty.state === 'expired' ? 'neutral' : 'warning'}>{w.warranty(u.warranty.state)}</StatusPill>
                </div>
                <p className="adm-small adm-muted">
                  {u.serial ? <bdi dir="ltr">{u.serial}</bdi> : loc('بلا رقم تسلسلي', 'No serial', 'بێ ژمارەی زنجیرە')}
                  {' · '}
                  {loc('ينتهي الضمان', 'Warranty ends', 'گەرەنتی کۆتایی دێت')} {w.date(u.warranty.cover_end_at ?? u.warranty.end_at, '—')}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section
        title={loc('طلبات الاستبدال', 'Trade-ins', 'داواکارییەکانی گۆڕینەوە')}
        as="h3"
        actions={
          <Button size="sm" variant="ghost" onClick={onOpenTradeIns}>
            {loc('فتح في «الاستبدال»', 'Open in «Trade-in»', 'لە «گۆڕینەوە» بکەرەوە')}
          </Button>
        }
      >
        {tradesError ? (
          <p className="adm-users-note" role="alert">{tradesError}</p>
        ) : !trades ? (
          <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>
        ) : trades.length === 0 ? (
          <p className="adm-users-note">{loc('لا طلبات استبدال.', 'No trade-ins.', 'هیچ داواکارییەکی گۆڕینەوە نییە.')}</p>
        ) : (
          <ul className="adm-users-list">
            {trades.slice(0, 10).map((t) => (
              <li key={t.id} className="adm-users-item">
                <div className="adm-row" data-wrap>
                  <strong dir="auto">{t.name}</strong>
                  {t.chip && <StatusPill tone="info">{w.tradeChip(t.chip)}</StatusPill>}
                  <span className="adm-muted adm-small">{w.date(t.created_at, '—')}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

// ----------------------------------------------------------------- Activity

/** The words for one audit row — never its action code. */
export function activityTitle(e: MemberActivityEvent, w: MemberWords): string {
  const { loc } = w;
  const d = e.detail;
  const fields = Array.isArray(d.fields) ? (d.fields as string[]) : [];
  switch (e.action) {
    case 'admin.user_update': {
      const parts: string[] = [];
      if (fields.includes('role') && typeof d.role === 'string') parts.push(loc(`صار الدور: ${w.role(d.role)}`, `Role set to ${w.role(d.role)}`, `ڕۆڵ کرا بە ${w.role(d.role)}`));
      if (fields.includes('admin_scope'))
        parts.push(
          d.admin_scope === 'assistant'
            ? loc('صلاحية الأدمن: مساعد', 'Admin access: assistant', 'دەسەڵاتی بەڕێوەبەر: یاریدەدەر')
            : loc('صلاحية الأدمن: كاملة (بلا تكاليف)', 'Admin access: full (no costs)', 'دەسەڵاتی بەڕێوەبەر: تەواو (بەبێ تێچوون)')
        );
      if (fields.includes('is_investor')) parts.push(d.is_investor ? loc('عُيّن مستثمرًا', 'Marked as investor', 'وەک وەبەرهێنەر دیاری کرا') : loc('أُزيلت صفة المستثمر', 'Investor status removed', 'دۆخی وەبەرهێنەر لابرا'));
      if (fields.includes('membership_tier')) parts.push(loc('تغيّرت فئة العرض (القديمة)', 'Display tier changed (old control)', 'پلەی پیشاندان گۆڕا (کۆنترۆڵی کۆن)'));
      return parts.length ? parts.join(' · ') : loc('تعديل على الحساب', 'Account changed', 'هەژمار گۆڕدرا');
    }
    case 'wallet.manual_adjust': {
      const pts = d.kind === 'points';
      const credit = d.direction === 'credit';
      const base = pts
        ? credit ? loc('أُضيفت نقاط', 'Points added', 'خاڵ زیادکرا') : loc('خُصمت نقاط', 'Points deducted', 'خاڵ کەمکرایەوە')
        : credit ? loc('أُضيف رصيد', 'Balance added', 'باڵانس زیادکرا') : loc('خُصم رصيد', 'Balance deducted', 'باڵانس کەمکرایەوە');
      const amount = pts ? (typeof d.points === 'number' ? ` · ${d.points.toLocaleString('en-US')}` : '') : typeof d.amount_iqd === 'number' ? ` · ${formatIqd(d.amount_iqd)}` : '';
      return base + amount;
    }
    case 'wallet.manual_credit':
    case 'wallet.rounding_drift':
      return loc('تصحيح في المحفظة', 'Wallet corrected', 'جزدان ڕاستکرایەوە');
    case 'admin.membership_granted': {
      const base = loc(`مُنحت عضوية ${w.tier(String(d.tier ?? ''))}`, `Membership granted: ${w.tier(String(d.tier ?? ''))}`, `ئەندامێتی ${w.tier(String(d.tier ?? ''))} بەخشرا`);
      if (typeof d.ends_at !== 'string' || !d.ends_at) return base;
      const until = w.date(d.ends_at, '');
      if (!until) return base;
      return d.custom_end === true
        ? `${base} · ${loc(`حتى ${until} (يوم مختار)`, `until ${until} (chosen day)`, `تا ${until} (ڕۆژی هەڵبژێردراو)`)}`
        : `${base} · ${loc(`حتى ${until}`, `until ${until}`, `تا ${until}`)}`;
    }
    case 'membership.cancel':
      return loc('أُلغيت عضوية', 'Membership cancelled', 'ئەندامێتی هەڵوەشێنرایەوە');
    case 'restriction.open':
      return loc(`فُتح قيد: ${w.caseType(String(d.case_type ?? 'other'))}`, `Restriction opened: ${w.caseType(String(d.case_type ?? 'other'))}`, `سنوور کرایەوە: ${w.caseType(String(d.case_type ?? 'other'))}`);
    case 'restriction.update':
      return loc('تغيّر قرار القيد', 'Restriction decision changed', 'بڕیاری سنوور گۆڕا');
    case 'restriction.resume':
      return loc('أُعيدت المزايا ورُفع القيد', 'Benefits resumed, restriction lifted', 'سوودەکان گەڕانەوە، سنوور لابرا');
    case 'bnpl.account_update':
      return loc(`حساب الدفع الآجل: ${w.bnplState(String(d.state ?? 'none'))}`, `Pay-later account: ${w.bnplState(String(d.state ?? 'none'))}`, `هەژماری پارەدانی دواخراو: ${w.bnplState(String(d.state ?? 'none'))}`);
    case 'bnpl.repayment':
      return loc('سداد دفعة آجلة', 'Pay-later repayment', 'دانەوەی پارەی دواخراو');
    case 'referral.enter':
      return loc('أدخل رمز إحالة', 'Entered a referral code', 'کۆدی ناساندنی نووسی');
    default:
      if (e.action.startsWith('auth.') || e.action.startsWith('security.')) return loc('حدث دخول أو أمان', 'Sign-in or security event', 'ڕووداوی چوونەژوورەوە یان ئاسایش');
      if (e.action.startsWith('order.')) return loc('تغيير على طلب', 'Order change', 'گۆڕانکاری لە داواکاری');
      if (e.action.startsWith('wallet.')) return loc('حركة محفظة', 'Wallet movement', 'جووڵەی جزدان');
      if (e.action.startsWith('invest.')) return loc('تغيير في الاستثمار', 'Investment change', 'گۆڕانکاری لە وەبەرهێنان');
      return loc('تغيير آخر مسجَّل', 'Other recorded change', 'گۆڕانکارییەکی تری تۆمارکراو');
  }
}

function ActivityTab({ userId, w }: { userId: string; w: MemberWords }) {
  const { loc } = w;
  const [events, setEvents] = useState<MemberActivityEvent[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const fetchPage = useCallback(
    async (before: number | null) => {
      const qs = before ? `?before=${before}` : '';
      return api.get<{ events: MemberActivityEvent[]; next_before: number | null }>(`/api/admin/users/${encodeURIComponent(userId)}/activity${qs}`);
    },
    [userId]
  );

  useEffect(() => {
    let off = false;
    setEvents(null);
    setError(null);
    fetchPage(null)
      .then((d) => {
        if (off) return;
        setEvents(d.events);
        setNext(d.next_before);
      })
      .catch((err) => !off && setError(err instanceof ApiError && err.status === 404 ? w.loadFailed : w.error(err, w.loadFailed)));
    return () => {
      off = true;
    };
  }, [fetchPage, w]);

  const items: TimelineEvent[] = useMemo(
    () =>
      (events ?? []).map((e) => {
        const actor = !e.actor
          ? loc('النظام', 'System', 'سیستەم')
          : e.actor.is_member
            ? loc('العضو نفسه', 'The member', 'ئەندامەکە خۆی')
            : e.actor.name || loc('أدمن', 'Admin', 'بەڕێوەبەر');
        const reason = typeof e.detail.reason === 'string' && e.detail.reason ? e.detail.reason : null;
        return {
          id: String(e.id),
          title: activityTitle(e, w),
          // Each part isolated: an Arabic name beside an English date must not swap places.
          meta: (
            <>
              <bdi>{actor}</bdi> · <bdi>{w.dateTime(e.at, '')}</bdi>
            </>
          ),
          tone: e.action.startsWith('restriction.open') ? 'danger' : e.action.startsWith('wallet.') ? 'warning' : e.action === 'admin.user_update' ? 'info' : 'neutral',
          body: reason ? (
            <span>
              {loc('السبب', 'Reason', 'هۆکار')}: <bdi>{reason}</bdi>
            </span>
          ) : undefined,
        } as TimelineEvent;
      }),
    [events, w, loc]
  );

  if (error) return <p className="adm-users-note" role="alert">{error}</p>;
  if (!events) return <p className="adm-users-note">{loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…')}</p>;
  if (events.length === 0)
    return (
      <EmptyState
        icon={<BadgeCheck size={20} aria-hidden="true" />}
        title={loc('لا تغييرات مسجّلة', 'No recorded changes', 'هیچ گۆڕانکارییەک تۆمار نەکراوە')}
        description={loc('كل تغيير يجريه الفريق على هذا الحساب يظهر هنا مع اسمه وسببه.', 'Every change the team makes to this account shows here with who and why.', 'هەر گۆڕانکارییەک تیم لەم هەژمارەدا بیکات لێرە دەردەکەوێت لەگەڵ کێ و بۆچی.')}
      />
    );
  return (
    <div className="adm-stack" data-member-tab="activity">
      <Timeline label={loc('سجل التغييرات', 'Change log', 'تۆماری گۆڕانکارییەکان')} events={items} />
      {next && (
        <div>
          <Button
            variant="secondary"
            loading={more}
            onClick={async () => {
              setMore(true);
              try {
                const d = await fetchPage(next);
                setEvents((cur) => [...(cur ?? []), ...d.events]);
                setNext(d.next_before);
              } catch (err) {
                toast.error(w.error(err, w.loadFailed));
              } finally {
                setMore(false);
              }
            }}
          >
            {loc('عرض الأقدم', 'Show older', 'کۆنترەکان پیشان بدە')}
          </Button>
        </div>
      )}
      <p className="adm-users-note">
        <Coins size={14} aria-hidden="true" />{' '}
        {loc('حركات المال تظهر فقط لحساب يملك صلاحية المال.', 'Money movements show only to an account with money access.', 'جووڵەی پارە تەنها بۆ هەژمارێک دەردەکەوێت کە دەسەڵاتی پارەی هەبێت.')}
      </p>
    </div>
  );
}
