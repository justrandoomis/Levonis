/**
 * «إعدادات الاستبدال» — THE OWNER'S SIDE OF THE DESK (spec §4.4, §6.11, §6.13, §10.3; redesigned
 * 2026-12-14 as six sub-pages, one at a time, each its own address `?view=`):
 *
 *   pnl     the trade-in P&L over a chosen period (GET /pnl?from&to; presets and two dates);
 *   values  the smart value table — every printer's value at 3–24 months (ValueTable, row 353);
 *   policy  how long an offer and a credit hold, the collection fee, the hours tolerance and the
 *           serial rule (GET/PUT /policy) — an emptied field stays empty and says so, a refused
 *           field is marked by the server's own list;
 *   ai      the AI check's switch and daily checks;
 *   refs    the component reference prices (picked products);
 *   rules   the condition rules with the offer parameters of each family (RulesEditor).
 *
 * Every read here is a cost read — the server answers the verified owner only (COST_ACCESS_DENIED
 * for everyone else) — and the view is not offered to anyone else. Nothing here is cached. This
 * whole module is its own lazy chunk (AdminTradeIn), so the rules and the value table never reach
 * a desk that does not open them.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as T from '../adminProducts/theme';
import '../adminProducts/theme.css';
import { api } from '../../lib/api';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';
import { toast } from '../ui/Toast';
import { FormRow, Panel, Stat, StickyActionBar } from '../adminKit';
import { useA } from './useA';
import ComponentRefs from './ComponentRefs';
import RulesEditor from './RulesEditor';
import ValueTable from './ValueTable';
import { AiSettingsCard } from './AiCheck';
import { PNL_COUNT, type AdminKey } from './copy';
import { countedText } from '../tradeIn/copy';
import { SETTINGS_SECTIONS, type SettingsSection } from './types';

interface Policy {
  offer_valid_days: number;
  credit_valid_days: number;
  reissue_valid_days: number;
  pickup_fee_iqd: number;
  hours_tolerance_pct: number;
  hours_tolerance_abs: number;
  require_serial_match: boolean;
}
type PolicyNumber = Exclude<keyof Policy, 'require_serial_match' | 'reissue_valid_days'>;
interface Pnl {
  credits_fixed: { count: number; total_iqd: number };
  in_stock: { count: number; cost_iqd: number };
  resold: { count: number; revenue_iqd: number; cogs_iqd: number; margin_iqd: number };
  write_offs: { count: number; cost_iqd: number };
  above_ceiling: { count: number; over_iqd: number };
  reissued: { count: number; total_iqd: number };
}

const FIELDS: Array<[PolicyNumber, AdminKey, AdminKey]> = [
  ['offer_valid_days', 'p.offerDays', 'p.offerDaysHint'],
  ['credit_valid_days', 'p.creditDays', 'p.creditDaysHint'],
  ['pickup_fee_iqd', 'p.pickupFee', 'p.pickupFeeHint'],
  ['hours_tolerance_pct', 'p.hoursTolPct', 'p.hoursTolHint'],
  ['hours_tolerance_abs', 'p.hoursTolAbs', 'p.hoursTolHint'],
];

const SECTION_LABEL: Record<SettingsSection, AdminKey> = {
  pnl: 'pnl',
  values: 'set.values',
  policy: 'policy.title',
  ai: 'ai.settings',
  refs: 'refs',
  rules: 'rules.title',
};

export default function TradeInSettings({ section, onSection }: { section: SettingsSection; onSection: (s: SettingsSection) => void }) {
  const { a, dir } = useA();
  const nav = useRef<HTMLElement | null>(null);
  // On a phone the sub-pages are one scrolling row: the open one is brought into view.
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section]);
  return (
    <div className="adm-ti-settings" data-trade-in-settings>
      <nav ref={nav} className="adm-ti-subnav" aria-label={a('settings')}>
        {SETTINGS_SECTIONS.map((s) => (
          <button key={s} type="button" aria-current={s === section ? 'page' : undefined} onClick={() => onSection(s)} data-settings-section={s}>
            {a(SECTION_LABEL[s])}
          </button>
        ))}
      </nav>
      <div className="adm-ti-setbody">
        {section === 'pnl' ? <PnlPage /> : null}
        {section === 'policy' ? <PolicyPage /> : null}
        {section === 'ai' ? <AiSettingsCard /> : null}
        {/* The value table, the rules and the product picker still draw in the products theme. */}
        {section === 'values' || section === 'refs' || section === 'rules' ? (
          <div className={T.AP} dir={dir}>
            {section === 'values' ? <ValueTable /> : null}
            {section === 'refs' ? <ComponentRefs /> : null}
            {section === 'rules' ? (
              <Panel title={a('rules.title')} subtitle={a('rules.hint')} as="h2">
                <RulesEditor />
              </Panel>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------ P&L

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));
const PRESETS: Array<[string, AdminKey, () => [string, string]]> = [
  ['7', 'pnl.p7', () => [daysAgo(6), daysAgo(0)]],
  ['30', 'pnl.p30', () => [daysAgo(29), daysAgo(0)]],
  ['90', 'pnl.p90', () => [daysAgo(89), daysAgo(0)]],
  ['month', 'pnl.pMonth', () => [`${daysAgo(0).slice(0, 8)}01`, daysAgo(0)]],
  ['year', 'pnl.pYear', () => [`${daysAgo(0).slice(0, 4)}-01-01`, daysAgo(0)]],
];

function PnlPage() {
  const { a, money, lang, fail } = useA();
  const [range, setRange] = useState<[string, string]>(() => PRESETS[1][2]());
  const [preset, setPreset] = useState('30');
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [error, setError] = useState('');
  const bad = !range[0] || !range[1] || range[0] > range[1];

  const load = useCallback(async () => {
    if (bad) return;
    setError('');
    setPnl(null);
    // The server's `to` is the start of a day, exclusive: the chosen last day is counted whole.
    const to = iso(new Date(Date.parse(`${range[1]}T00:00:00Z`) + 86_400_000));
    try {
      const d = await api.get<{ pnl: Pnl }>(`/api/admin/trade-in/pnl?from=${range[0]}&to=${to}`);
      setPnl(d.pnl);
    } catch (e) {
      setError(fail(e, 'loadError'));
    }
  }, [range, bad, fail]);
  useEffect(() => {
    void load();
  }, [load]);

  const count = (n: number) => countedText(PNL_COUNT, n, lang);
  return (
    <Panel title={a('pnl')} subtitle={a('pnl.rangeHint')} as="h2">
      <div className="adm-stack" data-trade-in-pnl>
        <div className="adm-chips" role="group" aria-label={a('pnl.range')}>
          {PRESETS.map(([id, key, make]) => (
            <button
              key={id}
              type="button"
              className="adm-chip"
              aria-pressed={preset === id}
              onClick={() => {
                setPreset(id);
                setRange(make());
              }}
              data-pnl-preset={id}
            >
              {a(key)}
            </button>
          ))}
        </div>
        <div className="adm-ti-range">
          <label className="adm-ti-field">
            <span>{a('pnl.from')}</span>
            <input
              type="date"
              className="lv-input"
              dir="ltr"
              value={range[0]}
              max={range[1] || undefined}
              onChange={(e) => {
                setPreset('');
                setRange([e.target.value, range[1]]);
              }}
              data-pnl-from
            />
          </label>
          <label className="adm-ti-field">
            <span>{a('pnl.to')}</span>
            <input
              type="date"
              className="lv-input"
              dir="ltr"
              value={range[1]}
              min={range[0] || undefined}
              onChange={(e) => {
                setPreset('');
                setRange([range[0], e.target.value]);
              }}
              data-pnl-to
            />
          </label>
        </div>
        {bad ? <p className="adm-ti-err">{a('pnl.badRange')}</p> : null}
        {error ? (
          <p className="adm-ti-err" role="alert">
            {error}
          </p>
        ) : null}
        {pnl ? (
          <div className="adm-grid adm-ti-stats">
            <Stat label={a('pnl.credits')} value={money(pnl.credits_fixed.total_iqd)} hint={count(pnl.credits_fixed.count)} />
            <Stat label={a('pnl.inStock')} value={money(pnl.in_stock.cost_iqd)} hint={count(pnl.in_stock.count)} />
            <Stat label={a('pnl.resold')} value={money(pnl.resold.revenue_iqd)} hint={`${count(pnl.resold.count)} · ${a('owner.margin')}: ${money(pnl.resold.margin_iqd)}`} />
            <Stat label={a('pnl.writeOffs')} value={money(pnl.write_offs.cost_iqd)} hint={count(pnl.write_offs.count)} />
            <Stat label={a('pnl.overrides')} value={money(pnl.above_ceiling.over_iqd)} hint={count(pnl.above_ceiling.count)} />
            <Stat label={a('pnl.reissued')} value={money(pnl.reissued.total_iqd)} hint={count(pnl.reissued.count)} />
          </div>
        ) : !error && !bad ? (
          <p className="adm-muted">{a('loading')}</p>
        ) : null}
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------------------------ policy

type Draft = Record<PolicyNumber, string> & { require_serial_match: boolean };

function PolicyPage() {
  const { a, money, fail } = useA();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [defaults, setDefaults] = useState<Policy | null>(null);
  const [ranges, setRanges] = useState<Record<string, [number, number]>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [bad, setBad] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const toDraft = (p: Policy): Draft => ({ ...(Object.fromEntries(FIELDS.map(([k]) => [k, String(p[k])])) as Record<PolicyNumber, string>), require_serial_match: p.require_serial_match });
  useEffect(() => {
    api
      .get<{ policy: Policy; defaults: Policy; ranges?: Record<string, [number, number]> }>('/api/admin/trade-in/policy')
      .then((d) => {
        setPolicy(d.policy);
        setDraft(toDraft(d.policy));
        setDefaults(d.defaults);
        setRanges(d.ranges ?? {});
      })
      .catch((e) => setError(fail(e, 'loadError')));
  }, [fail]);

  /** Fields out of range here, before the server says so: an empty one is never sent as 0. */
  const local = useMemo(() => {
    if (!draft) return [] as string[];
    return FIELDS.filter(([k]) => {
      const v = draft[k];
      if (v.trim() === '') return true;
      const r = ranges[k];
      return r ? Number(v) < r[0] || Number(v) > r[1] : false;
    }).map(([k]) => k);
  }, [draft, ranges]);
  const dirty = !!draft && !!policy && JSON.stringify(draft) !== JSON.stringify(toDraft(policy));

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError('');
    setBad([]);
    try {
      const body: Record<string, unknown> = { require_serial_match: draft.require_serial_match };
      for (const [k] of FIELDS) body[k] = Number(draft[k]);
      const d = await api.put<{ policy: Policy }>('/api/admin/trade-in/policy', body);
      setPolicy(d.policy);
      setDraft(toDraft(d.policy));
      toast.success(a('saved'));
    } catch (e) {
      const list = (e as { details?: { errors?: unknown } }).details?.errors;
      if (Array.isArray(list)) setBad(list.filter((x): x is string => typeof x === 'string'));
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };

  const shown = (k: PolicyNumber, n: number) => (k === 'pickup_fee_iqd' ? money(n) : String(n));
  return (
    <Panel title={a('policy.title')} subtitle={a('policy.hint')} as="h2">
      <div className="adm-stack" data-trade-in-policy>
        {draft ? (
          <>
            {FIELDS.map(([k, label, hint]) => {
              const r = ranges[k];
              const wrong = local.includes(k) || bad.includes(k);
              return (
                <FormRow
                  key={k}
                  label={a(label)}
                  htmlFor={`ti-policy-${k}`}
                  hint={`${a(hint)}${defaults ? ` · ${a('p.default', { x: shown(k, defaults[k]) })}` : ''}`}
                  error={wrong ? (draft[k].trim() === '' ? a('p.empty') : r ? a('p.range', { lo: r[0], hi: r[1] }) : a('p.invalid')) : undefined}
                >
                  <input
                    id={`ti-policy-${k}`}
                    className="lv-input adm-num adm-ti-short"
                    dir="ltr"
                    inputMode="numeric"
                    aria-invalid={wrong || undefined}
                    value={draft[k]}
                    onChange={(e) => setDraft({ ...draft, [k]: e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[^0-9]/g, '') })}
                    data-policy={k}
                  />
                </FormRow>
              );
            })}
            <FormRow label={a('p.reissueDays')} hint={a('p.reissueHint')}>
              <span className="adm-num" dir="ltr">
                {policy?.reissue_valid_days ?? '—'}
              </span>
            </FormRow>
            <Switch
              checked={draft.require_serial_match}
              onChange={(v) => setDraft({ ...draft, require_serial_match: v })}
              label={a('p.requireSerial')}
              description={a('p.requireSerialHint')}
            />
            {error ? (
              <p className="adm-ti-err" role="alert">
                {error}
              </p>
            ) : null}
            <StickyActionBar>
              <Button variant="ghost" disabled={!dirty || busy} onClick={() => policy && (setDraft(toDraft(policy)), setBad([]))}>
                {a('discard')}
              </Button>
              <Button variant="primary" className="adm-primary" loading={busy} disabled={busy || !dirty || local.length > 0} onClick={save} data-policy-save>
                {a('save')}
              </Button>
            </StickyActionBar>
          </>
        ) : !error ? (
          <p className="adm-muted">{a('loading')}</p>
        ) : (
          <p className="adm-ti-err" role="alert">
            {error}
          </p>
        )}
      </div>
    </Panel>
  );
}
