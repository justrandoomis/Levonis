import StaffBalanceBreakdown, { wagesWaiting, type StaffBalance } from './StaffBalanceBreakdown';
import { useEffect, useRef, useState } from 'react';
import { useFreshOnReturn } from '../../lib/useFreshOnReturn';
import { Check, ClipboardCheck, Handshake, Pencil, Plus, RotateCcw, Trash2, Users, X } from 'lucide-react';
import WageChangeDialog from './WageChangeDialog';
import WageSettlementDialog from './WageSettlementDialog';
import { dayText, lastSettledDay, moneyText } from './wageSettlement';
import WageBasisFields from './WageBasisFields';
import StaffHistorySheet from './StaffHistorySheet';
import WageAuditDialog from './WageAuditDialog';
import type { WalletFigures } from './WalletCards';
import EmploymentPeriodsFields, { readEmploymentPeriods, validEmploymentPeriods } from './EmploymentPeriodsFields';
import { createStaffReconciliationRunner, type ReconciliationActivity, type StaffReconciliation as Reconciliation } from './staffReconciliationRunner';
import ProductPicker from '../adminProducts/form/ProductPicker';
import { NumberInput } from '../ui/NumberInput';
import { Select } from '../ui/Field';
import { AccountPicker, api, Button, dateLabel, Dialog, Empty, Feedback, Field, Input, Loading, Money, PEOPLE, Surface, useLanguage, useMutation, useReloadOn, useRemote, type Account, type PanelProps } from './shared';
import { PersonSheet, WorkHolds, WorkStatus, type PersonFinance } from './PersonFinanceView';
import { personFinanceStrings } from '../../lib/personFinanceStrings';
import { personStatementStrings } from '../../lib/personStatementStrings';
import { MoneyFlow, PeopleSummary } from './PersonStatement';

type Named = { id: string; name?: string; name_ar?: string; name_en?: string; parent_id?: string | null };
type Scope = { catalog_ids: string[]; product_ids: string[]; excluded_product_ids: string[] };
type Staff = { id: string; name: string; role: string; active: number; user_id: string | null; employment_version: number; inactive_periods_json?: string; cutoff_earnings?: { orders: number; first_day: string } | null; start_work_date?: string | null; archived_at?: string | null; period?: {earned_iqd:number;paid_iqd:number;adjustments_iqd:number;pending_costs:number}; account_name?: string; account_email?: string; balance?: StaffBalance; settlement?: { through_day: string; owed_iqd: number; settlement_day: string } | null };
type Rule = { id: string; version: number; name: string; staff_id: string | null; amount: number; basis: string; milestone: string; requires_assignment: number; active: number; scope?: Scope; target_type?: string; target_id?: string; cap_iqd?: number | null; group_key?: string; category_id?: string; center_id?: string | null; priority?: number; effective_from?: string; effective_to?: string | null; employment_effective_default?: number };
type StaffWrite = { staff?: Staff; reconciliation?: Reconciliation | null };
type Config = { can_manage_staff?: boolean; staff: Staff[]; catalogs: Named[]; rules: Rule[]; scope_products: Named[]; reconciliations?: Reconciliation[] };
const label = (n: Named | undefined) => n?.name_ar || n?.name || n?.name_en || n?.id || '';
const emptyScope = (): Scope => ({ catalog_ids: [], product_ids: [], excluded_product_ids: [] });
const todayInBaghdad = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const firstEarningDay = (value: string) => { const day = new Date(`${value}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1); return Number.isNaN(day.getTime()) ? '' : day.toISOString().slice(0, 10); };
function ruleScope(rule: Rule): Scope { return rule.scope ?? { catalog_ids: rule.target_type === 'catalog' && rule.target_id ? [rule.target_id] : [], product_ids: rule.target_type === 'product' && rule.target_id ? [rule.target_id] : [], excluded_product_ids: [] }; }

/** A removed employee is still paid what is owed: show it, and any wage settlement (DECISIONS row 306). */
function ArchivedBalance({ pf, staffId, s }: { pf: PersonFinance | undefined; staffId: string; s: ReturnType<typeof personFinanceStrings> }) {
  const role = pf?.work?.roles.find((r) => r.staff_id === staffId);
  // The balance is the person's; show it here only when no live role carries it.
  if (!pf?.work || !role || pf.work.roles.some((r) => r.status !== 'archived')) return null;
  return <>{role.settlement && <WorkStatus role={role} s={s} />}
    <p className="fp-row-meta">{pf.work.balance_iqd > 0 ? <>{s.stillOwed}: <Money value={pf.work.balance_iqd} /></> : s.nothingOwed}</p></>;
}

export default function PeoplePanel({ onChanged, from, to, month, openOrder, revision }: PanelProps = {}) {
  const { loc, lang, dir } = useLanguage();
  const s = personFinanceStrings(lang), t = personStatementStrings(lang);
  const query = new URLSearchParams(from || to ? {from: from || '', to: to || ''} : month ? {month} : {});
  const staffRemote = useRemote<Config>(`${PEOPLE}/staff?${query}`), op = useMutation();
  // The one-person picture (worker/lib/personFinance.ts): work status, why
  // wages wait, and — for someone who also invests — the full account.
  const people = useRemote<{ people: PersonFinance[] }>(`${PEOPLE}/people?${query}`);
  useReloadOn(revision, people.load);
  // Background reads (the 30-second poll, each reconciliation page) refresh the
  // staff list only; the people read follows saves and the final page.
  const remote = staffRemote;
  const personOf = (staffId: string) => people.data?.people.find((p) => p.staff_id === staffId || p.work?.roles.some((r) => r.staff_id === staffId));
  const [sheet, setSheet] = useState<PersonFinance | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [editor, setEditor] = useState<{ rule?: Rule; staff: Staff } | null>(null);
  const [personEditor, setPersonEditor] = useState<{ person?: Staff } | null>(null);
  const [history, setHistory] = useState<Staff | null>(null), [auditing, setAuditing] = useState<Staff | null>(null);
  const [removing, setRemoving] = useState<Staff | null>(null);
  const [linking, setLinking] = useState<Staff | null>(null), [linkAccount, setLinkAccount] = useState<Account | null>(null);
  // «تسوية الأجور» (owner only; DECISIONS row 306), for a live or a removed employee.
  const [settling, setSettling] = useState<Staff | null>(null);
  const [jobs, setJobs] = useState<Record<string, Reconciliation>>({});
  const refresh = async () => { await Promise.all([remote.load(), people.load()]); if (mounted.current) onChanged?.(); };
  const config = remote.data;
  const canManage = config?.can_manage_staff === true;
  // The staff list carries every employee's latest settlement (an unlinked removed one too); the people picture is the fallback.
  const lastSettlement = (staffId: string) => config?.staff.find((p) => p.id === staffId)?.settlement ?? personOf(staffId)?.work?.roles.find((r) => r.staff_id === staffId)?.settlement ?? null;
  const settleButton = (person: Staff) => canManage && <Button size="sm" icon={<Handshake size={14} />} disabled={op.busy} onClick={() => { op.clear(); setSettling(person); }}>{s.settle.action}</Button>;
  useFreshOnReturn(async () => { await remote.load(); if (mounted.current) onChanged?.(); }, {
    pollWhileVisibleMs: 30_000, minIntervalMs: 30_000,
    enabled: !!config?.staff.some(person => person.period?.pending_costs || person.balance?.pending_costs || person.balance?.reconciliation_pending) && !remote.loading && !op.busy && !editor && !personEditor && !history && !removing && !linking && !settling,
  });
  const live = config?.staff.filter((person) => !person.archived_at) ?? [];
  const archived = config?.staff.filter((person) => person.archived_at) ?? [];
  const describe = (rule: Rule) => rule.basis.endsWith('percent') ? `${rule.amount / 100}% ${rule.basis === 'profit_percent' ? loc('من الربح', 'of profit') : loc('من البيع', 'of sales')}` : `${rule.amount.toLocaleString('en-US')} ${loc('د.ع', 'IQD')} ${rule.basis === 'unit' ? loc('لكل قطعة', 'per unit') : loc('لكل طلب', 'per order')}`;
  const backgroundNotice = () => loc('حُفظ التعديل. تظهر حالة احتساب المستحقات أدناه وتتحدث تلقائيًا.', 'Your change is saved. Calculation progress appears below and updates automatically.');
  const [activities, setActivities] = useState<Record<string, ReconciliationActivity>>({});
  const runtime = useRef({ load: remote.load, loadPeople: people.load, onChanged });
  runtime.current = { load: remote.load, loadPeople: people.load, onChanged };
  const runner = useRef<ReturnType<typeof createStaffReconciliationRunner> | null>(null);
  if (!runner.current) runner.current = createStaffReconciliationRunner({
    advance: async (job) => (await api.post<{ reconciliation: Reconciliation }>(`${PEOPLE}/staff/${encodeURIComponent(job.staff_id)}/reconcile`, { revision: job.revision }, { mascot: 'silent' })).reconciliation,
    read: async (staffId) => (await api.get<{ reconciliation: Reconciliation }>(`${PEOPLE}/staff/${encodeURIComponent(staffId)}/reconcile`, { mascot: 'silent' })).reconciliation,
    refresh: async (final) => { await runtime.current.load(); if (final) await runtime.current.loadPeople(); if (final && mounted.current) runtime.current.onChanged?.(); },
    onJob: (job) => setJobs((old) => ({ ...old, [job.staff_id]: job })),
    onActivity: (staffId, activity) => setActivities((old) => ({ ...old, [staffId]: activity })),
  });
  useEffect(() => {
    const current = runner.current!;
    if (canManage) current.start();
    return () => current.stop();
  }, [canManage]);
  useEffect(() => { if (canManage) runner.current!.sync(config?.reconciliations ?? []); }, [canManage, config?.reconciliations]);
  const reconcile = async (job: Reconciliation, retry = false) => {
    setJobs((old) => ({ ...old, [job.staff_id]: job }));
    if (canManage) { if (retry) runner.current!.retry(job); else runner.current!.sync([job]); }
    return job.state === 'complete';
  };
  const saved = (result: StaffWrite, message = loc('تم حفظ الموظف.', 'Employee saved.')) => {
    setPersonEditor(null); setEditor(null);
    let background = false;
    if (result.reconciliation) { background = result.reconciliation.state !== 'complete'; void reconcile(result.reconciliation); }
    void op.run(refresh, () => background ? backgroundNotice() : message);
  };
  const resume = (job: Reconciliation) => { if (canManage) { op.clear(); void reconcile(job, true); } };
  const latestJob = (person: Staff) => [jobs[person.id], config?.reconciliations?.find((item) => item.staff_id === person.id)].filter((item): item is Reconciliation => !!item).sort((a, b) => b.revision - a.revision || Date.parse(b.updated_at) - Date.parse(a.updated_at) || Number(b.state === 'complete') - Number(a.state === 'complete'))[0];
  const jobNotice = (person: Staff) => {
    const job = latestJob(person);
    if (!job) return null;
    if (job.state === 'complete') return person.active && person.start_work_date && job.processed_orders === 0 && config?.rules.some((r) => r.staff_id === person.id && r.active)
      ? <p className="fp-note">{loc('اكتمل الحساب ولم يجد طلبات مسلّمة بعد تاريخ البداية. راجع التاريخ إن كنت تقصد احتساب طلبات أقدم.', 'Calculation complete: no deliveries were found after the start date. Check the date if earlier orders should qualify.')}</p> : <p className="fp-note" role="status">{loc(`تمت مراجعة ${job.processed_orders} طلب وفق قواعد الأجر`, `${job.processed_orders} orders reviewed against earning rules`)}</p>;
    const activity = activities[person.id];
    return <div className="fp-note"><p role="status">{job.state === 'failed' ? loc('حُفظ التعديل ويحتاج حساب المستحقات إلى متابعة.', 'Saved. The earnings calculation needs to be resumed.') : loc(`احتساب المستحقات السابقة · تمت مراجعة ${job.processed_orders} طلب`, `Calculating past earnings · ${job.processed_orders} orders reviewed`)}</p>{activity?.deferred && job.state !== 'failed' && <p className="fp-muted">{loc('يتابع الخادم الحساب في الخلفية؛ يتحدث العدد هنا خلال دقائق.', 'The server keeps calculating in the background; the count here updates within a few minutes.', 'سێرڤەرەکە لە پشتەوە بەردەوامە لە حیسابکردن؛ ژمارەکە لێرە لە ماوەی چەند خولەکێکدا نوێ دەبێتەوە.')}</p>}{activity?.error && <p role="alert">{activity.error} {activity.retrying ? loc('سنتحقق من التقدم المحفوظ ثم نتابع تلقائيًا.', 'We will verify saved progress and resume automatically.') : loc('تعذرت المتابعة التلقائية؛ أعد المحاولة.', 'Automatic continuation stopped. Please retry.')}</p>}{canManage && !activity?.busy && (job.state === 'failed' || activity?.error && !activity.retrying) && <Button size="sm" className="mt-2" onClick={() => resume(job)}>{loc('متابعة الحساب', 'Continue calculation')}</Button>}</div>;
  };
  // One line per employee, since the start (DECISIONS row 342): work and, for someone who also invests, investing, and what can be withdrawn now.
  const staffSummary = () => {
    const seen = new Set<string>(), rows = live.flatMap((person) => {
      const pf = personOf(person.id), key = pf?.user_id ?? pf?.staff_id ?? person.id;
      if (!pf?.work || seen.has(key)) return [];
      seen.add(key);
      return [{ pf, person }];
    });
    const investing = rows.some((r) => r.pf.investor);
    const columns = [t.colWork, ...(investing ? [t.colInvest] : []), t.paid, t.waiting, t.canWithdraw];
    return <PeopleSummary title={t.staffSummary} columns={columns} rows={rows.map(({ pf, person }) => ({ key: person.id, name: pf.name || person.name,
      onOpen: () => document.getElementById(`fp-staff-${person.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      cells: [pf.work!.earned_iqd, ...(investing ? [pf.investor?.profit.earned_iqd ?? 0] : []), pf.combined.paid_iqd, pf.combined.held_iqd + pf.combined.reserved_iqd, pf.combined.available_iqd] }))} />;
  };
  return <div className="ap fp fp-stack" dir={dir}>
    <Surface title={loc('الموظفون والأجور', 'Staff and earnings')} hint={loc('الأجر يُحتسب تلقائيًا عند تسليم الطلب، وفق المنتجات المشمولة وقاعدة الموظف وتاريخ استحقاقه.', 'Pay is calculated automatically on delivery from eligible products, the employee’s rule and earning date.')} action={<Button variant="primary" icon={<Plus size={16} />} disabled={!canManage || op.busy} onClick={() => { op.clear(); setPersonEditor({}); }}>{loc('إضافة موظف', 'Add employee')}</Button>}>
      <Feedback error={op.error} notice={op.notice} />
      {!config ? <Loading error={remote.error} retry={remote.load} /> : <>
        <Feedback error={remote.error} />
        {remote.error && <div className="fp-row-actions"><p className="fp-muted" role="status">{loc('تعذر تحديث الأرصدة المعروضة. أعد تحميلها لمعرفة آخر نتيجة محفوظة.', 'Displayed balances could not refresh. Reload to see the latest saved result.')}</p><Button size="sm" loading={remote.loading} onClick={remote.load}>{loc('تحديث الأرصدة', 'Refresh balances')}</Button></div>}
        {live.length > 1 && people.data && staffSummary()}
        {!live.length ? <Empty><Users size={26} className="mb-3" aria-hidden="true" />{loc('أضف أول موظف ليبدأ إعداد أجره.', 'Add your first employee to set up their pay.')}</Empty> : <div className="fp-stack">{live.map((person) => {
          const rules = config.rules.filter((rule) => rule.staff_id === person.id);
          const pf = personOf(person.id), role = pf?.work?.roles.find((r) => r.staff_id === person.id);
          return <article className="fp-rule" key={person.id} id={`fp-staff-${person.id}`}>
            <div className="fp-rule-heading fp-staff-heading"><div className="flex items-center gap-3 min-w-0"><span className="fp-avatar" aria-hidden="true">{person.name.slice(0, 1)}</span><div className="min-w-0"><h3>{person.name}</h3><p className="fp-muted">{person.role || loc('موظف', 'Staff')}</p></div></div>{!role && <span className={`fp-status ${person.active ? 'fp-status-available' : ''}`}>{person.active ? loc('نشط', 'Active', 'چالاک') : loc('متوقف', 'Paused', 'وەستاوە')}</span>}</div>
            {role && <WorkStatus role={role} s={s} />}
            {person.start_work_date && <p className="fp-row-meta">{loc('بدء العمل: ', 'Started: ', 'دەستپێکی کار: ')}{dateLabel(person.start_work_date, lang)} · {loc('الاستحقاق من ', 'Eligible from ', 'شایستەبوون لە: ')}{dateLabel(firstEarningDay(person.start_work_date), lang)}</p>}
            {pf?.investor && <div className="fp-row-actions"><span className="fp-status fp-status-approved">{s.investor}</span><Button size="sm" variant="ghost" onClick={() => setSheet(pf)}>{loc('حسابه الكامل: العمل والاستثمار', 'Full account: work and investment', 'هەژماری تەواو: کار و وەبەرهێنان')}</Button></div>}
            {person.cutoff_earnings && <p className="fp-note" role="status">{loc(`هناك ${person.cutoff_earnings.orders} طلبات بأجور سابقة أُلغيت وأصبحت خارج تاريخ بدء العمل الحالي، أقدمها ${dateLabel(person.cutoff_earnings.first_day, lang)}. إذا استُخدم تاريخ الإيقاف أو العودة كتاريخ بداية، صحّح تاريخ التعيين وسجّل فترة التوقف من «البيانات والإيقاف والاستئناف».`, `${person.cutoff_earnings.orders} previously earned orders are now excluded by the current work start date, beginning ${dateLabel(person.cutoff_earnings.first_day, lang)}. If a pause or return date was entered as the start date, correct the hiring date and record the pause under Details, pause and resume.`)}</p>}
            {pf?.work ? <MoneyFlow person={pf} /> : person.balance && <div className="fp-stats">
              <div className="fp-stat"><span>{s.wagesEarned}</span><Money value={person.balance.staff_iqd ?? null} /></div>
              <div className="fp-stat"><span>{s.wagesPaid}</span><Money value={person.balance.staff_paid_iqd ?? null} /></div>
              <div className={`fp-stat${person.balance.staff_available_iqd > 0 ? ' fp-stat-good' : ''}`}><span>{s.availableNow}</span><Money value={person.balance.staff_available_iqd} /></div>
              {wagesWaiting(person.balance) > 0 && <div className="fp-stat fp-stat-wait"><span>{s.wagesHeld}</span><Money value={wagesWaiting(person.balance)} /></div>}
              {!!person.balance.staff_debt_iqd && <div className="fp-stat"><span>{loc('الدين المتبقي', 'Remaining debt', 'قەرزی ماوە')}</span><Money value={person.balance.staff_debt_iqd} /></div>}
            </div>}
            {pf?.work && <WorkHolds work={pf.work} owner s={s} />}
            {person.period && (person.period.earned_iqd !== 0 || person.period.paid_iqd !== 0) && <p className="fp-row-meta">{s.period}: {loc('مستحق', 'earned', 'شایستە')} <Money value={person.period.earned_iqd} /> · {loc('مسدد', 'paid', 'دراوە')} <Money value={person.period.paid_iqd} />{!!person.period.adjustments_iqd && <> · {loc('منها تعديلات', 'of which adjustments', 'لەوە ڕێکخستنەوە')} <Money value={person.period.adjustments_iqd} /></>}</p>}
            {person.balance && <WorkByStatus wallet={(person.balance as StaffBalance & { wallets?: { work: WalletFigures } }).wallets?.work} />}
            {person.balance && <StaffBalanceBreakdown balance={person.balance} />}<div className="fp-staff-actions">{canManage && <Button size="sm" icon={<ClipboardCheck size={14} />} disabled={op.busy} onClick={() => { op.clear(); setAuditing(person); }}>{loc('تدقيق الأجور', 'Audit wages', 'پشکنینی کرێ')}</Button>}<Button size="sm" onClick={() => setHistory(person)}>{loc('السجل والتفاصيل','History and details')}</Button><Button size="sm" icon={<Pencil size={14} />} disabled={!canManage || op.busy} onClick={() => { op.clear(); setPersonEditor({ person }); }}>{loc('البيانات والإيقاف والاستئناف', 'Details, pause and resume')}</Button><Button size="sm" icon={<Plus size={15} />} disabled={!canManage || op.busy || !person.active} onClick={() => setEditor({ staff: person })}>{loc('إضافة أجر', 'Add earning rule')}</Button>{settleButton(person)}<Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={!canManage || op.busy} onClick={() => { op.clear(); setRemoving(person); }}>{loc('حذف الموظف', 'Delete employee')}</Button></div>
            {!person.user_id && <div className="fp-rule-heading fp-staff-heading"><p className="fp-muted">{loc('اربط حسابه ليشاهد أرباحه ويطلب السحب.', 'Link an account for earnings and withdrawals.')}</p><Button size="sm" disabled={!canManage || op.busy} onClick={() => { setLinking(person); setLinkAccount(null); op.clear(); }}>{loc('ربط الحساب', 'Link account')}</Button></div>}
            {jobNotice(person)}
            {!!(person.period?.pending_costs || person.balance?.pending_costs) && <p className="fp-note">{loc('تُحتسب الأجور تلقائيًا وفق القواعد وتواريخ الاستحقاق المحفوظة. تظهر البيانات الناقصة، إن وجدت، في تفاصيل الطلب؛ وتتحدث الأرصدة هنا تلقائيًا.', 'Wages are calculated automatically from the saved rules and earning dates. Any missing inputs appear in order details; balances refresh here automatically.')}</p>}
            {rules.length === 0 ? <p className="fp-muted">{loc('لم تُضف قاعدة أجور بعد.', 'No earning rule yet.')}</p> : rules.map((rule) => {
              const scope = ruleScope(rule), all = !scope.catalog_ids.length && !scope.product_ids.length;
              return <div key={rule.id} className="fp-detail"><div className="fp-rule-heading"><strong>{describe(rule)}</strong><Button size="sm" variant="ghost" icon={<Pencil size={14} />} disabled={!canManage || op.busy || !person.active} onClick={() => setEditor({ rule, staff: person })}>{loc('تغيير الأجر', 'Change pay')}</Button></div><div className="fp-chips mt-2">{all && <span className="fp-status">{loc('كل المنتجات', 'All products')}</span>}{scope.catalog_ids.map((id) => <span className="fp-status" key={id}>{config.catalogs.find((c) => c.id === id) ? label(config.catalogs.find((c) => c.id === id)) : loc('قسم', 'Category')}</span>)}{scope.product_ids.map((id) => <span className="fp-status" key={id}>{config.scope_products?.find((p) => p.id === id) ? label(config.scope_products.find((p) => p.id === id)) : loc('منتج محدد', 'Selected product')}</span>)}{scope.excluded_product_ids.length > 0 && <span className="fp-status fp-status-rejected">{loc(`باستثناء ${scope.excluded_product_ids.length} منتج`, `${scope.excluded_product_ids.length} product exclusions`)}</span>}{!rule.active && <span className="fp-status">{loc('متوقفة', 'Paused')}</span>}</div><p className="fp-row-meta">{rule.milestone === 'prepared' && !person.start_work_date ? loc('عند إنجاز التجهيز', 'On preparation') : loc('عند التسليم', 'On delivery')}{rule.requires_assignment ? loc(' · يتطلب إسناد العمل', ' · requires assignment') : ''}</p>{((rule.employment_effective_default !== 1 && rule.effective_from) || rule.effective_to) && <p className="fp-row-meta">{loc('نفاذ محدد للقاعدة: ', 'Rule date limits: ')}{rule.employment_effective_default !== 1 && rule.effective_from && <>{loc('من ', 'from ')}{dateLabel(rule.effective_from, lang)} </>}{rule.effective_to && <>{loc('حتى ', 'through ')}{dateLabel(rule.effective_to, lang)}</>}</p>}</div>;
            })}
          </article>;
        })}</div>}
        {archived.length > 0 && <details className="fp-detail"><summary>{loc(`موظفون محذوفون (${archived.length})`, `Deleted employees (${archived.length})`)}</summary><div className="fp-stack">{archived.map((person) => <article key={person.id} className="fp-rule"><div className="fp-rule-heading fp-staff-heading"><div><h3>{person.name}</h3><p className="fp-muted">{loc('السجل والمستحقات السابقة محفوظة.', 'Previous earnings and history are preserved.')}</p><ArchivedBalance pf={personOf(person.id)} staffId={person.id} s={s} />{canManage && <div className="fp-row-actions">{settleButton(person)}</div>}</div><Button size="sm" icon={<RotateCcw size={14} />} loading={op.busy} disabled={!canManage} onClick={() => { let background = false; return op.run(async () => { const result = await api.patch<StaffWrite>(`${PEOPLE}/staff/${encodeURIComponent(person.id)}`, { active: true, restore: true }); await refresh(); if (result.reconciliation) { background = !await reconcile(result.reconciliation); if (mounted.current) await refresh(); } }, () => background ? backgroundNotice() : loc('تمت إعادة الموظف.', 'Employee restored.')); }}>{loc('إعادة الموظف', 'Restore employee')}</Button></div>{jobNotice(person)}</article>)}</div></details>}
      </>}
    </Surface>
    {personEditor && <StaffEditor person={personEditor.person} onClose={() => setPersonEditor(null)} onSaved={saved} />}
    {history && <StaffHistorySheet staff={history} onClose={() => setHistory(null)} />}
    {auditing && <WageAuditDialog staff={auditing} onClose={() => setAuditing(null)} onChanged={() => void refresh()} />}
    {settling && <WageSettlementDialog staff={settling} last={lastSettlement(settling.id)} onClose={() => setSettling(null)} onStale={() => void refresh()} onDone={(done) => { const name = `\u2068${settling.name}\u2069`; setSettling(null); void op.run(refresh, () => s.settle.done(name, dayText(lastSettledDay(done.through_day), lang), moneyText(done.owed_iqd, lang))); }} />}
    {sheet && <PersonSheet person={people.data?.people.find((p) => p.user_id === sheet.user_id) ?? sheet} onClose={() => setSheet(null)} openOrder={openOrder ? (id, focus) => { setSheet(null); openOrder(id, focus); } : undefined} />}
    {editor && config && (editor.rule ? <WageChangeDialog rule={editor.rule} staff={editor.staff} catalogs={config.catalogs} products={config.scope_products} onClose={() => setEditor(null)} onSaved={(result) => saved(result, loc('تم تسجيل تغيير الأجر والتسوية.', 'Pay change and adjustment recorded.'))} /> : <RuleBuilder config={config} initial={editor} onClose={() => setEditor(null)} onSaved={(result) => saved(result, loc('تم حفظ الأجر.', 'Pay saved.'))} />)}
    <Dialog open={!!removing} onClose={() => setRemoving(null)} title={loc('حذف الموظف', 'Delete employee')} busy={op.busy}>
      <p className="fp-note">{loc(`سيُزال ${removing?.name ?? ''} من الموظفين النشطين وتتوقف مستحقاته الجديدة. تبقى الأرباح والسحوبات السابقة وحسابه محفوظة، ويمكنك إعادته لاحقًا.`, `${removing?.name ?? ''} will leave the active list and stop earning new pay. Past earnings, withdrawals and the user account are preserved. You can restore this employee later.`)}</p><Feedback error={op.error} />
      <footer className="fp-footer"><Button variant="ghost" disabled={op.busy} onClick={() => setRemoving(null)}>{loc('رجوع', 'Back')}</Button><Button variant="danger" loading={op.busy} disabled={!canManage} onClick={() => { const person = removing; if (!person) return; let background = false; return op.run(async () => { const result = await api.delete<StaffWrite>(`${PEOPLE}/staff/${encodeURIComponent(person.id)}`); setRemoving(null); await refresh(); if (result.reconciliation) { background = !await reconcile(result.reconciliation); if (mounted.current) await refresh(); } }, () => background ? backgroundNotice() : loc('حُذف الموظف من القائمة النشطة وحُفظ سجله.', 'Employee removed from the active list; history preserved.')); }}>{loc('حذف الموظف', 'Delete employee')}</Button></footer>
    </Dialog>
    <Dialog open={!!linking} onClose={() => setLinking(null)} title={loc('ربط حساب الموظف', 'Link staff account')} busy={op.busy}><AccountPicker value={linkAccount} onChange={setLinkAccount} /><Feedback error={op.error} /><footer className="fp-footer"><Button variant="ghost" disabled={op.busy} onClick={() => setLinking(null)}>{loc('رجوع', 'Back')}</Button><Button variant="primary" loading={op.busy} disabled={!canManage || !linkAccount} onClick={() => { const person = linking, account = linkAccount; if (!person || !account) return; let background = false; return op.run(async () => { const result = await api.patch<StaffWrite>(`${PEOPLE}/staff/${encodeURIComponent(person.id)}`, { user_id: account.id }); setLinking(null); await refresh(); if (result.reconciliation) { background = !await reconcile(result.reconciliation); if (mounted.current) await refresh(); } }, () => background ? backgroundNotice() : loc('تم ربط الحساب.', 'Account linked.')); }}>{loc('ربط الحساب', 'Link account')}</Button></footer></Dialog>
  </div>;
}

function StaffEditor({ person, onClose, onSaved }: { person?: Staff; onClose: () => void; onSaved: (result: StaffWrite) => void }) {
  const { loc, lang } = useLanguage(), op = useMutation();
  const [account, setAccount] = useState<Account | null>(null), [name, setName] = useState(person?.name ?? '');
  const [role, setRole] = useState(person?.role ?? ''), [startDate, setStartDate] = useState(person ? person.start_work_date ?? '' : todayInBaghdad());
  const [periods, setPeriods] = useState(() => readEmploymentPeriods(person?.inactive_periods_json));
  const eligibleDay = firstEarningDay(startDate);
  const dirty = person ? name !== person.name || role !== person.role || startDate !== (person.start_work_date ?? '') || JSON.stringify(periods) !== JSON.stringify(readEmploymentPeriods(person.inactive_periods_json)) : !!account;
  const valid = person ? !!name.trim() && (!startDate || !!eligibleDay) && validEmploymentPeriods(periods) : !!account && !!eligibleDay;
  const save = () => op.run(async () => {
    if (!valid) return;
    const value = { name: name.trim() || account?.name || account?.email, role: role.trim(), start_work_date: startDate || null, ...(person ? { inactive_periods: periods, employment_version: person.employment_version } : { active: true }) };
    const result = person ? await api.patch<StaffWrite>(`${PEOPLE}/staff/${encodeURIComponent(person.id)}`, value) : await api.post<StaffWrite>(`${PEOPLE}/staff`, { ...value, user_id: account?.id });
    onSaved(result);
  });
  return <Dialog open title={person ? loc('تعديل الموظف', 'Edit employee') : loc('إضافة موظف', 'Add employee')} onClose={onClose} dirty={dirty} busy={op.busy}>
    <div className="fp-stack">
      {!person && <AccountPicker value={account} onChange={setAccount} />}
      {person && <Field label={loc('اسم الموظف', 'Employee name')} required><Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} autoComplete="off" /></Field>}
      <Field label={loc('تاريخ بدء العمل', 'Work start date')} required={!person} hint={eligibleDay ? loc(`تبدأ أهلية الطلبات المسلّمة من ${dateLabel(eligibleDay, lang)} بتوقيت بغداد. تُراجع الطلبات السابقة بحسب قواعد الأجر.`, `Delivered orders become eligible from ${dateLabel(eligibleDay, lang)} in Baghdad time. Past orders are reviewed under the earning rules.`) : loc('بلا تاريخ محدد؛ تبقى قواعد الاستحقاق الحالية كما هي.', 'No date set; existing earning rules remain unchanged.')}><Input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} dir="ltr" /></Field>
      <Field label={loc('المسمى الوظيفي', 'Job title')} optional><Input value={role} maxLength={120} onChange={(event) => setRole(event.target.value)} placeholder={loc('مثال: تجهيز الطلبات', 'e.g. Order preparation')} autoComplete="organization-title" /></Field>
      {person && <><p className="fp-note">{loc('تاريخ بدء العمل هو تاريخ التعيين الأول. للإيقاف أو الاستئناف استخدم الفترات أدناه؛ تغيير البداية يعيد حساب الأجور السابقة.', 'The work start date is the original hiring date. Use the periods below to pause or resume; changing the start date recalculates earlier earnings.')}</p><EmploymentPeriodsFields periods={periods} onChange={setPeriods} /></>}
      <Feedback error={op.error} />
    </div>
    <footer className="fp-footer"><Button variant="ghost" disabled={op.busy} onClick={onClose}>{loc('رجوع', 'Back')}</Button><Button variant="primary" loading={op.busy} disabled={!valid || !!person && !dirty} onClick={save}>{person ? loc('حفظ التعديل', 'Save changes') : loc('إضافة الموظف', 'Add employee')}</Button></footer>
  </Dialog>;
}

function RuleBuilder({ config, initial, onClose, onSaved }: { config: Config; initial: { rule?: Rule; staff: Staff }; onClose: () => void; onSaved: (result: StaffWrite) => void }) {
  const { loc, lang } = useLanguage(), op = useMutation();
  const existing = initial.rule;
  const [step, setStep] = useState(existing ? 1 : 0);
  const originalScope = existing ? ruleScope(existing) : emptyScope();
  const [scope, setScope] = useState<Scope>(originalScope), [mode, setMode] = useState(originalScope.catalog_ids.length ? 'categories' : originalScope.product_ids.length ? 'products' : 'all');
  const [products, setProducts] = useState<Named[]>(config.scope_products ?? []);
  const [basis, setBasis] = useState(existing?.basis ?? 'unit'), [amount, setAmount] = useState<number | null>(existing ? existing.amount / (existing.basis.endsWith('percent') ? 100 : 1) : null), [milestone, setMilestone] = useState(initial.staff.start_work_date ? 'delivered' : existing?.milestone ?? 'delivered'), [assignment, setAssignment] = useState(!!existing?.requires_assignment), [active, setActive] = useState(existing ? !!existing.active : true), [cap, setCap] = useState<number | null>(existing?.cap_iqd ?? null), [name, setName] = useState(existing?.name ?? '');
  const [quantity, setQuantity] = useState<number | null>(6), [sampleProfit, setSampleProfit] = useState<number | null>(100000);
  const isPercent = basis.endsWith('percent'), accountName = initial.staff.name;
  const employmentFrom = initial.staff.start_work_date ? firstEarningDay(initial.staff.start_work_date) : '';
  const explicitFrom = existing?.employment_effective_default !== 1 ? existing?.effective_from ?? '' : '';
  const effectiveFrom = explicitFrom > employmentFrom ? explicitFrom : employmentFrom;
  const canNext = step === 0 ? mode === 'all' || (mode === 'categories' ? scope.catalog_ids.length > 0 : scope.product_ids.length > 0) : amount != null && amount > 0 && (!isPercent || amount <= 100);
  const calculation = amount == null ? 0 : basis === 'unit' ? amount * (quantity ?? 0) : basis === 'order' ? amount : Math.floor((sampleProfit ?? 0) * Math.round(amount * 100) / 10000);
  const toggle = (key: keyof Scope, id: string) => setScope((s) => ({ ...s, [key]: s[key].includes(id) ? s[key].filter((x) => x !== id) : [...s[key], id] }));
  const chooseMode = (next: string) => { setMode(next); setScope((s) => ({ ...s, catalog_ids: next === 'categories' ? s.catalog_ids : [], product_ids: next === 'products' ? s.product_ids : [] })); };
  const addProduct = (key: 'product_ids' | 'excluded_product_ids', id: string, p: Named | null) => {
    if (!id || !p) return;
    setProducts((old) => [...old.filter((x) => x.id !== id), p]);
    setScope((s) => ({ ...s, [key]: s[key].includes(id) ? s[key] : [...s[key], id] }));
  };
  const save = () => op.run(async () => {
    if (amount == null || amount <= 0) return;
    const payload = { ...existing, staff_id: initial.staff.id, name: name || undefined, basis, amount: isPercent ? Math.round(amount * 100) : amount, scope, milestone, requires_assignment: assignment ? 1 : 0, active, cap_iqd: cap, target_type: 'all', target_id: '' };
    const result = existing ? await api.put<StaffWrite>(`/api/admin/finance-operations/rules/${encodeURIComponent(existing.id)}`, payload) : await api.post<StaffWrite>('/api/admin/finance-operations/rules', payload);
    onSaved(result);
  });
  const productList = (key: 'product_ids' | 'excluded_product_ids') => <div className="fp-stack"><div className="fp-chips">{scope[key].map((id) => <button key={id} type="button" className={`fp-chip ${key === 'excluded_product_ids' ? 'fp-chip-excluded' : 'fp-chip-selected'}`} onClick={() => toggle(key, id)} aria-label={loc(`إزالة ${label(products.find((p) => p.id === id) ?? { id })}`, `Remove ${label(products.find((p) => p.id === id) ?? { id })}`)}><span>{label(products.find((p) => p.id === id) ?? { id })}</span><X size={13} aria-hidden="true" /></button>)}</div><ProductPicker value="" keepOpen excludeComposition={false} ariaLabel={key === 'product_ids' ? loc('ابحث عن منتج مشمول', 'Search eligible products') : loc('ابحث عن منتج مستثنى', 'Search excluded products')} onChange={(id, p) => addProduct(key, id, p)} /></div>;
  return <Dialog open onClose={onClose} busy={op.busy} dirty title={existing ? loc('تعديل قاعدة الأجر', 'Edit earning rule') : loc('إعداد الأجر', 'Set up earnings')}>
    <p className="fp-muted mb-3">{accountName}</p><ol className="fp-steps">{[loc('المشمول', 'Scope'), loc('الأجر', 'Pay'), loc('المراجعة', 'Review')].map((text, i) => <li key={i} aria-current={step === i ? 'step' : undefined} data-done={step > i}>{i + 1}. {text}</li>)}</ol>
    <Feedback error={op.error} />
    {step === 0 && <div className="fp-stack"><div className="fp-chips">{[['all', loc('كل المنتجات', 'All products')], ['categories', loc('أقسام معينة', 'Categories')], ['products', loc('منتجات معينة', 'Products')]].map(([id, text]) => <button type="button" className="fp-chip" aria-pressed={mode === id} key={id} onClick={() => chooseMode(id)}>{text}</button>)}</div>{mode === 'categories' && <div className="fp-chips">{config.catalogs.map((c) => <button type="button" key={c.id} className="fp-chip" aria-pressed={scope.catalog_ids.includes(c.id)} onClick={() => toggle('catalog_ids', c.id)}>{scope.catalog_ids.includes(c.id) && <Check size={14} aria-hidden="true" />}{label(c)}</button>)}</div>}{mode === 'products' && productList('product_ids')}<details className="fp-detail" open={scope.excluded_product_ids.length > 0 || undefined}><summary>{loc('استثناء منتجات', 'Exclude products')}{scope.excluded_product_ids.length > 0 ? ` (${scope.excluded_product_ids.length})` : ''}</summary>{productList('excluded_product_ids')}</details><p className="fp-note">{loc('الأقسام تشمل أقسامها الفرعية. المنتج المستثنى لا يولّد أجرًا لهذه القاعدة.', 'Categories include their children. Excluded products do not earn pay under this rule.')}</p></div>}
    {step === 1 && <div className="fp-stack"><WageBasisFields basis={basis} amount={amount} onBasisChange={setBasis} onAmountChange={setAmount} cap={cap} /><details className="fp-detail"><summary>{loc('خيارات إضافية', 'More options')}</summary><div className="fp-stack">{!initial.staff.start_work_date && <Field label={loc('الاستحقاق عند', 'Earned when')}><Select value={milestone} onChange={(e) => setMilestone(e.target.value)}><option value="delivered">{loc('تسليم الطلب', 'Order delivery')}</option><option value="prepared">{loc('إنجاز التجهيز', 'Preparation complete')}</option></Select></Field>}<label className="fp-check"><input type="checkbox" checked={assignment} onChange={(e) => setAssignment(e.target.checked)} />{loc('يتطلب إسناد المهمة لهذا الموظف', 'Requires assigning the task to this employee')}</label><Field label={loc('سقف الأجر', 'Pay cap')} optional><NumberInput kind="money" value={cap} onValueChange={(n, valid) => setCap(valid ? n : null)} /></Field><Field label={loc('اسم القاعدة', 'Rule name')} optional><Input value={name} onChange={(e) => setName(e.target.value)} /></Field><label className="fp-check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />{loc('القاعدة فعّالة', 'Rule enabled')}</label></div></details></div>}
    {step === 2 && <div className="fp-stack"><div className="fp-account"><span className="fp-avatar" aria-hidden="true">{accountName.slice(0, 1)}</span><div><strong>{accountName}</strong><p>{isPercent ? `${amount}% ${basis === 'profit_percent' ? loc('من الربح', 'of profit') : loc('من البيع', 'of sales')}` : `${amount?.toLocaleString('en-US')} ${loc('د.ع', 'IQD')} ${basis === 'unit' ? loc('لكل قطعة', 'per unit') : loc('لكل طلب', 'per order')}`}</p></div></div><p className="fp-note">{mode === 'all' ? loc('تشمل جميع المنتجات', 'All products included') : mode === 'categories' ? scope.catalog_ids.map((id) => label(config.catalogs.find((c) => c.id === id) ?? { id })).join('، ') : scope.product_ids.map((id) => label(products.find((p) => p.id === id) ?? { id })).join('، ')}{scope.excluded_product_ids.length > 0 && <> · {loc(`باستثناء ${scope.excluded_product_ids.length} منتج`, `${scope.excluded_product_ids.length} exclusions`)}</>}</p><details className="fp-detail"><summary>{loc('تجربة الحساب', 'Try the calculation')}</summary><div className="fp-stack">{basis === 'unit' && <Field label={loc('عدد القطع المشمولة', 'Eligible quantity')}><NumberInput kind="quantity" min={1} value={quantity} onValueChange={(n) => setQuantity(n)} /></Field>}{isPercent && <Field label={basis === 'profit_percent' ? loc('ربح المنتجات المشمولة', 'Eligible product profit') : loc('صافي مبيعات المنتجات المشمولة', 'Eligible net sales')}><NumberInput kind="money" value={sampleProfit} onValueChange={(n) => setSampleProfit(n)} /></Field>}<div className="fp-rule-heading"><span>{loc('الأجر في هذا المثال', 'Pay in this example')}</span><Money value={cap == null ? calculation : Math.min(cap, calculation)} /></div><p className="fp-muted">{loc('هذه معاينة فقط ولا تسجل أي مستحقات.', 'This preview does not create earnings.')}</p></div></details><p className="fp-muted">{initial.staff.start_work_date ? loc(`تُراجع الطلبات المسلّمة المؤهلة من ${dateLabel(effectiveFrom, lang)} بتوقيت بغداد لحساب المستحقات السابقة.`, `Eligible delivered orders from ${dateLabel(effectiveFrom, lang)} in Baghdad time are reviewed for past earnings.`) : loc('تسري القاعدة حسب تاريخها الحالي. أضف تاريخ بدء العمل لاحتساب الطلبات السابقة.', 'The current rule start date applies. Add a work start date to calculate past orders.')}{existing?.effective_to && <> {loc('تنتهي أهلية هذه القاعدة في ', 'This rule ends on ')}{dateLabel(existing.effective_to, lang)}.</>}</p></div>}
    <footer className="fp-footer"><Button variant="ghost" disabled={op.busy} onClick={() => step ? setStep(step - 1) : onClose()}>{step ? loc('السابق', 'Back') : loc('إلغاء', 'Cancel')}</Button>{step < 2 ? <Button variant="primary" disabled={!canNext} onClick={() => setStep(step + 1)}>{loc('التالي', 'Continue')}</Button> : <Button variant="primary" loading={op.busy} onClick={save}>{loc('حفظ القاعدة', 'Save rule')}</Button>}</footer>
  </Dialog>;
}
export { PeoplePanel };

/** The work wallet by status (DECISIONS row 379): the same ledger the person's «أرباحي» reads, not a period mix. */
function WorkByStatus({ wallet }: { wallet?: WalletFigures }) {
  const { loc, lang } = useLanguage();
  if (!wallet || (!wallet.available_iqd && !wallet.pending_iqd && !wallet.held_iqd && !wallet.withdrawn_iqd)) return null;
  return <p className="fp-row-meta" data-work-by-status>{loc('متاح', 'available', 'بەردەست')} <Money value={wallet.available_iqd} /> · {loc('قيد الانتظار', 'pending', 'چاوەڕوان')} <Money value={wallet.pending_iqd} />
    {wallet.held_iqd > 0 && <> · {loc('محجوز', 'reserved', 'گیراو')} <Money value={wallet.held_iqd} /></>} · {loc('مسحوب', 'withdrawn', 'ڕاکێشراو')} <Money value={wallet.withdrawn_iqd} />
    {wallet.next_release_day && <> · {loc('أول إتاحة ', 'next release ', 'یەکەم بەردەستبوون ')}{dateLabel(wallet.next_release_day, lang)}</>}</p>;
}
