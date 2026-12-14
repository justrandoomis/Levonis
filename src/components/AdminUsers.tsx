/**
 * «المستخدمون» — THE USERS SCREEN, rebuilt in the admin kit (2026-12-14,
 * DECISIONS row 403; audit D:/lv-tmp/adm/audit-users.md).
 *
 * The daily job is LOOKING SOMEONE UP: search by name, email, phone or id,
 * narrow with filters, see how many match, and open the member beside the
 * list (kit SplitView + DetailPane: docked on a wide screen, a drawer below
 * that, full screen with a back button on a phone). Everything that changes
 * an account lives in the pane, behind a confirm step that shows before →
 * after and asks for a reason (adminUsers/ChangeConfirm).
 *
 * THE NUMBERS ARE THE SERVER'S. `total` counts what matches the filters, not
 * the page; paging is real (offset, 50 at a time) — the old screen stopped at
 * 100 and called it the total. The «has a wallet balance» filter is offered
 * only to a session the server says may move money (`can_move_money`), and
 * the route refuses it to anyone else (FINANCIAL_SCOPE_REQUIRED). The list
 * itself never carries a balance.
 *
 * Two authority jobs sit behind their own segments, out of the daily path:
 * «صلاحية المساعد» (appoint / widen / remove an admin) and Telegram identities.
 * Page styles: adminKit/pages/users.css (the admin-only sheet).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useLanguage } from '../LanguageContext';
import { useAuth } from '../AuthContext';
import { api } from '../lib/api';
import { Segmented } from './ui/Segmented';
import { Button } from './ui/Button';
import { Avatar, DataView, FilterChips, PageHeader, SearchInput, SortSelect, SplitView, StatusPill, Toolbar, type DataColumn } from './adminKit';
import AssistantAccess from './adminUsers/AssistantAccess';
import TelegramIdentities from './adminUsers/TelegramIdentities';
import { MemberPane, type NavigateTo } from './adminUsers/MemberPane';
import { useUsersStrings } from './adminUsers/strings';
import { useMemberWords } from './adminUsers/words';
import type { AdminUserRow, AdminUsersPage } from './adminUsers/types';

/** Which of the three jobs this screen is doing. */
type UsersView = 'members' | 'assistant' | 'telegram';

const PAGE = 50;

interface Filters {
  role: string;
  tier: string;
  membership: string;
  verified: string;
  restricted: string;
  investor: string;
  balance: string;
  joinedFrom: string;
  joinedTo: string;
}

const NO_FILTERS: Filters = { role: '', tier: '', membership: '', verified: '', restricted: '', investor: '', balance: '', joinedFrom: '', joinedTo: '' };

/** The member a deep link (`?tab=users&user=<id>`) asks to open. */
function linkedUser(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('user');
  } catch {
    return null;
  }
}

function setUserParam(id: string | null) {
  try {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('user', id);
    else url.searchParams.delete('user');
    window.history.replaceState(window.history.state, '', url);
  } catch {
    /* an address we cannot write is not worth a crash */
  }
}

const n = (v: number) => v.toLocaleString('en-US');

export default function AdminUsers({ onNavigateTab }: { onNavigateTab?: (tab: string) => void }) {
  const { loc } = useLanguage();
  const { user: viewer } = useAuth();
  const s = useUsersStrings();
  const w = useMemberWords();
  // Hints, never the gate (the routes refuse): compared with `=== true`.
  const mayFilterBalance = viewer?.can_move_money === true;
  const mayFilterInvestor = viewer?.is_owner === true;

  const [view, setView] = useState<UsersView>('members');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState('new');
  const [showFilters, setShowFilters] = useState(false);
  const [rows, setRows] = useState<AdminUserRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(linkedUser);
  const [accessEmail, setAccessEmail] = useState('');
  const seq = useRef(0);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (search.trim()) p.set('search', search.trim());
    if (filters.role) p.set('role', filters.role);
    if (filters.tier) p.set('tier', filters.tier);
    if (filters.membership) p.set('membership', filters.membership);
    if (filters.verified) p.set('verified', filters.verified);
    if (filters.restricted) p.set('restricted', filters.restricted);
    if (filters.investor && mayFilterInvestor) p.set('investor', filters.investor);
    if (filters.balance && mayFilterBalance) p.set('has_balance', 'yes');
    if (filters.joinedFrom) p.set('joined_from', filters.joinedFrom);
    if (filters.joinedTo) p.set('joined_to', filters.joinedTo);
    if (sort !== 'new') p.set('sort', sort);
    p.set('limit', String(PAGE));
    return p.toString();
  }, [search, filters, sort, mayFilterBalance, mayFilterInvestor]);

  const fetchPage = useCallback((offset: number) => api.get<AdminUsersPage>(`/api/admin/users?${query}&offset=${offset}`), [query]);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const d = await fetchPage(0);
      if (mine !== seq.current) return; // a newer search has started
      setRows(d.users);
      setTotal(d.total);
      setTotalAll(typeof d.total_all === 'number' ? d.total_all : null);
      setHasMore(d.has_more ?? d.users.length < d.total);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(w.error(err, w.loadFailed));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [fetchPage, w]);

  useEffect(() => {
    if (view === 'members') void reload();
  }, [reload, view]);

  const loadMore = async () => {
    if (loadingMore || !rows) return;
    setLoadingMore(true);
    const mine = seq.current;
    try {
      const d = await fetchPage(rows.length);
      if (mine !== seq.current) return;
      setRows((cur) => {
        const seen = new Set((cur ?? []).map((r) => r.id));
        return [...(cur ?? []), ...d.users.filter((u) => !seen.has(u.id))];
      });
      setTotal(d.total);
      setHasMore(d.has_more ?? rows.length + d.users.length < d.total);
    } catch (err) {
      setError(w.error(err, w.loadFailed));
    } finally {
      setLoadingMore(false);
    }
  };

  const open = (id: string | null) => {
    setOpenId(id);
    setUserParam(id);
  };

  /** A quick link: the other tab opens with the member's search in the address. */
  const navigate: NavigateTo = (tab, params) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('user');
      for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
      window.history.replaceState(window.history.state, '', url);
    } catch {
      /* the tab still opens */
    }
    onNavigateTab?.(tab);
  };

  const setFilter = (key: keyof Filters, value: string) => setFilters((f) => ({ ...f, [key]: value }));
  const activeFilters =
    (filters.tier ? 1 : 0) +
    (filters.membership ? 1 : 0) +
    (filters.verified ? 1 : 0) +
    (filters.restricted ? 1 : 0) +
    (filters.investor && mayFilterInvestor ? 1 : 0) +
    (filters.balance && mayFilterBalance ? 1 : 0) +
    (filters.joinedFrom || filters.joinedTo ? 1 : 0);

  const all = { id: '', label: loc('الكل', 'All', 'هەموو') };
  const roleOptions = [
    all,
    { id: 'customer', label: w.role('customer') },
    { id: 'merchant', label: w.role('merchant') },
    { id: 'admin', label: w.role('admin') },
    { id: 'assistant', label: s.assistantBadge },
  ];

  const membershipCell = (u: AdminUserRow) => {
    const m = u.membership;
    if (!m) return <span className="adm-muted">{w.tier('free')}</span>;
    const tone = m.state === 'active' ? 'success' : m.state === 'prepaid_pending_launch' ? 'info' : 'neutral';
    return (
      <StatusPill tone={tone}>
        {w.tier(m.tier)}
        {m.state !== 'active' ? ` · ${w.membershipState(m.state)}` : m.expires_at ? <> · <bdi dir="ltr" className="adm-num">{w.shortDate(m.expires_at, '')}</bdi></> : null}
      </StatusPill>
    );
  };

  const roleCell = (u: AdminUserRow) =>
    u.role !== 'admin' ? (
      <StatusPill tone={u.role === 'merchant' ? 'accent' : 'neutral'} dot={false}>
        {w.role(u.role)}
      </StatusPill>
    ) : (
      // The owner is told from a full admin by the server's flag, `=== true`.
      <StatusPill tone={u.is_owner === true ? 'success' : u.admin_scope === 'assistant' ? 'warning' : 'info'} dot={false}>
        {u.is_owner === true ? s.ownerBadge : u.admin_scope === 'assistant' ? s.assistantBadge : s.fullBadge}
      </StatusPill>
    );

  const columns: DataColumn<AdminUserRow>[] = [
    {
      id: 'name',
      header: s.colUser,
      card: 'title',
      cell: (u) => (
        <div className="adm-users-id">
          <Avatar name={u.name || u.email} size={32} />
          <div className="adm-users-id-t">
            <span className="adm-trunc adm-users-name" dir="auto">
              {u.name || u.username || s.unnamed}
            </span>
            <bdi dir="ltr" className="adm-trunc adm-muted adm-small">
              {u.email}
            </bdi>
          </div>
        </div>
      ),
    },
    { id: 'role', header: s.fRole, card: 'badge', cell: roleCell },
    {
      id: 'phone',
      header: s.fPhone,
      card: 'meta',
      // With the member pane docked beside it, the table keeps who / role / plan / flags.
      tableHidden: openId !== null,
      cell: (u) => (u.phone_e164 ? <bdi dir="ltr" className="adm-num">{u.phone_e164}</bdi> : <span className="adm-muted">—</span>),
    },
    { id: 'membership', header: loc('العضوية', 'Membership', 'ئەندامێتی'), card: 'field', cell: membershipCell },
    {
      id: 'flags',
      header: loc('تنبيهات', 'Flags', 'ئاگادارییەکان'),
      card: 'field',
      cell: (u) => {
        const flags: React.ReactNode[] = [];
        if (u.active_restrictions && u.active_restrictions > 0)
          flags.push(
            <StatusPill key="r" tone="danger">
              {loc('عليه قيد', 'Restricted', 'سنووردارکراو')}
            </StatusPill>
          );
        if (u.email_verified === false)
          flags.push(
            <StatusPill key="v" tone="warning">
              {loc('غير مؤكَّد', 'Unverified', 'پشتڕاست نەکراوە')}
            </StatusPill>
          );
        if (u.is_investor)
          flags.push(
            <StatusPill key="i" tone="success">
              {s.fInvestor}
            </StatusPill>
          );
        return flags.length ? <div className="adm-row" data-wrap>{flags}</div> : <span className="adm-muted">—</span>;
      },
    },
    { id: 'joined', header: s.fJoined, card: 'meta', tableHidden: openId !== null, cell: (u) => <bdi dir="ltr" className="adm-muted adm-small adm-num">{w.shortDate(u.created_at, '—')}</bdi> },
  ];

  const left = Math.max(0, total - (rows?.length ?? 0));
  const countLine =
    totalAll !== null && totalAll !== total
      ? loc(`${n(total)} من ${n(totalAll)} حساب`, `${n(total)} of ${n(totalAll)} accounts`, `${n(total)} لە ${n(totalAll)} هەژمار`)
      : loc(`${n(total)} حساب`, `${n(total)} accounts`, `${n(total)} هەژمار`);

  const list = (
    <div className="adm-stack">
      <Toolbar label={loc('بحث وتصفية المستخدمين', 'Search and filter users', 'گەڕان و پاڵاوتنی بەکارهێنەران')}>
        <SearchInput
          value={search}
          onChange={setSearch}
          label={s.searchPlaceholder}
          placeholder={loc('الاسم أو البريد أو الهاتف أو المعرّف', 'Name, email, phone or ID', 'ناو، ئیمەیڵ، تەلەفۆن یان ناسنامە')}
          className="adm-grow adm-users-search"
        />
        <Button
          variant={showFilters || activeFilters ? 'secondary' : 'ghost'}
          icon={<SlidersHorizontal size={16} aria-hidden="true" />}
          aria-expanded={showFilters}
          aria-controls="adm-users-filters"
          onClick={() => setShowFilters((v) => !v)}
        >
          {loc('تصفية', 'Filters', 'پاڵاوتن')}
          {activeFilters > 0 ? ` · ${activeFilters}` : ''}
        </Button>
        <SortSelect
          label={loc('الترتيب', 'Sort', 'ڕیزکردن')}
          value={sort}
          onChange={setSort}
          options={[
            { id: 'new', label: loc('الأحدث انضمامًا', 'Newest first', 'نوێترین') },
            { id: 'old', label: loc('الأقدم انضمامًا', 'Oldest first', 'کۆنترین') },
            { id: 'name', label: loc('بالاسم', 'By name', 'بە ناو') },
          ]}
        />
      </Toolbar>
      <FilterChips label={s.fRole} options={roleOptions} value={filters.role} onChange={(v) => setFilter('role', String(v))} className="adm-users-roles" />
      {showFilters && (
        <div id="adm-users-filters" className="adm-users-filters" data-users-filters>
          <FilterChips
            label={loc('الخطة', 'Plan', 'پلان')}
            options={[all, ...(['free', 'plus', 'pro', 'prime'] as const).map((t) => ({ id: t, label: w.tier(t) }))]}
            value={filters.tier}
            onChange={(v) => setFilter('tier', String(v))}
          />
          <FilterChips
            label={loc('حالة العضوية', 'Membership state', 'دۆخی ئەندامێتی')}
            options={[
              all,
              { id: 'active', label: w.membershipState('active') },
              { id: 'expiring', label: loc('تنتهي خلال 30 يومًا', 'Ends within 30 days', 'لە 30 ڕۆژدا کۆتایی دێت') },
              { id: 'expired', label: w.membershipState('expired') },
              { id: 'pending_launch', label: w.membershipState('prepaid_pending_launch') },
            ]}
            value={filters.membership}
            onChange={(v) => setFilter('membership', String(v))}
          />
          <FilterChips
            label={loc('البريد', 'Email', 'ئیمەیڵ')}
            options={[all, { id: 'yes', label: loc('مؤكَّد', 'Verified', 'پشتڕاستکراوە') }, { id: 'no', label: loc('غير مؤكَّد', 'Unverified', 'پشتڕاست نەکراوە') }]}
            value={filters.verified}
            onChange={(v) => setFilter('verified', String(v))}
          />
          <FilterChips
            label={s.secRestrictions}
            options={[all, { id: 'yes', label: loc('عليه قيد', 'Restricted', 'سنووردارکراو') }, { id: 'no', label: loc('بلا قيود', 'No restriction', 'بێ سنوور') }]}
            value={filters.restricted}
            onChange={(v) => setFilter('restricted', String(v))}
          />
          {mayFilterInvestor && (
            <FilterChips
              label={s.fInvestor}
              options={[all, { id: 'yes', label: s.yes }, { id: 'no', label: s.no }]}
              value={filters.investor}
              onChange={(v) => setFilter('investor', String(v))}
            />
          )}
          {mayFilterBalance && (
            <FilterChips
              label={loc('المحفظة', 'Wallet', 'جزدان')}
              options={[all, { id: 'yes', label: loc('لديه رصيد', 'Has a balance', 'باڵانسی هەیە') }]}
              value={filters.balance}
              onChange={(v) => setFilter('balance', String(v))}
            />
          )}
          <div className="adm-users-dates" role="group" aria-label={loc('تاريخ الانضمام', 'Joined between', 'ڕێکەوتی بەشداربوون')}>
            <label className="adm-users-date">
              <span className="adm-small adm-muted">{loc('انضم من', 'Joined from', 'بەشداربوو لە')}</span>
              <input type="date" className="lv-input" dir="ltr" value={filters.joinedFrom} max={filters.joinedTo || undefined} onChange={(e) => setFilter('joinedFrom', e.target.value)} />
            </label>
            <label className="adm-users-date">
              <span className="adm-small adm-muted">{loc('إلى', 'to', 'تا')}</span>
              <input type="date" className="lv-input" dir="ltr" value={filters.joinedTo} min={filters.joinedFrom || undefined} onChange={(e) => setFilter('joinedTo', e.target.value)} />
            </label>
          </div>
          {activeFilters > 0 && (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setFilters((f) => ({ ...NO_FILTERS, role: f.role }))}>
                {loc('مسح التصفية', 'Clear filters', 'سڕینەوەی پاڵاوتن')}
              </Button>
            </div>
          )}
        </div>
      )}
      <p className="adm-users-count" aria-live="polite" data-users-total={total}>
        {loading && rows === null ? loc('جارٍ التحميل…', 'Loading…', 'باردەکرێت…') : countLine}
      </p>
      <DataView<AdminUserRow>
        label={loc('المستخدمون', 'Users', 'بەکارهێنەران')}
        columns={columns}
        rows={rows}
        rowKey={(u) => u.id}
        rowLabel={(u) => u.name || u.email}
        loading={loading}
        error={error}
        onRetry={() => void reload()}
        onRowClick={(u) => open(u.id)}
        activeKey={openId}
        empty={{
          title: loc('لا أحد يطابق', 'Nobody matches', 'کەس ناگونجێت'),
          description: loc('غيّر البحث أو امسح التصفية.', 'Change the search or clear the filters.', 'گەڕانەکە بگۆڕە یان پاڵاوتنەکان بسڕەوە.'),
        }}
        loadMore={{
          hasMore,
          loading: loadingMore,
          onLoadMore: () => void loadMore(),
          label: loc(`عرض المزيد (${n(left)} متبقٍ)`, `Show more (${n(left)} left)`, `زیاتر پیشان بدە (${n(left)} ماوە)`),
        }}
      />
    </div>
  );

  return (
    <div className="adm-users" data-admin-users>
      <PageHeader
        title={loc('المستخدمون', 'Users', 'بەکارهێنەران')}
        subtitle={loc('ابحث عن أي حساب وافتح ملفه: طلباته ومحفظته وعضويته ودعمه وسجله.', 'Find any account and open its file: orders, wallet, membership, support and history.', 'هەر هەژمارێک بدۆزەرەوە و فایلەکەی بکەرەوە: داواکاری، جزدان، ئەندامێتی، پشتگیری و مێژوو.')}
      />
      {/*
        THREE JOBS, ONE SCREEN — a radio group rather than tabs: choosing
        «صلاحية المساعد» changes what this screen IS doing, and each choice
        owns its own data and requests. The authority jobs stay out of the
        way of the daily one, which is looking someone up.
      */}
      <Segmented
        group="admin-users-view"
        label={s.sectionsLabel}
        dataAttr="data-users-view"
        value={view}
        onChange={(id) => setView(id as UsersView)}
        // Words only: at 390px three labels and three icons do not fit one row.
        items={[
          { id: 'members', label: s.tabMembers },
          { id: 'assistant', label: s.tabAssistant },
          { id: 'telegram', label: s.tabTelegram },
        ]}
      />

      {view === 'assistant' && (
        <AssistantAccess
          key={accessEmail}
          initialEmail={accessEmail}
          onChanged={() => {
            // A grant changes a row that is already in the list behind this
            // panel: re-read it so «الأعضاء» shows the new badge.
            void reload();
          }}
        />
      )}
      {view === 'telegram' && <TelegramIdentities />}

      {view === 'members' && (
        <SplitView
          open={openId !== null}
          paneWidth={480}
          list={list}
          detail={
            <MemberPane
              userId={openId}
              onClose={() => open(null)}
              onNavigate={navigate}
              onManageAccess={(email) => {
                setAccessEmail(email);
                open(null);
                setView('assistant');
              }}
              onChanged={(id, patch) => setRows((cur) => (cur ? cur.map((r) => (r.id === id ? { ...r, ...patch } : r)) : cur))}
            />
          }
        />
      )}
    </div>
  );
}
