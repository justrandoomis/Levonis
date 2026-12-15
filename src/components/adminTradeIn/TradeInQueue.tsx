/**
 * THE QUEUE v3 (admin redesign 2026-12-14; S-P2 spec §6.13, G18): ONE search over the customer
 * (name, e-mail, the phone's last digits), the request and order numbers, the serials (the one
 * scanned at intake and the one on record for the unit) and the device names; the stage tabs, each
 * with its count; two work filters across the stages — «متأخر» and «بانتظار المالك»; the family; the
 * order (what waited longest first on a work tab); keyset pages of thirty. A table where the list
 * is wide, cards on a phone (the kit's DataView). Each row says where the request stands, how long
 * it has waited (red past its time) and what is unusual about it. Staff figures only: offer,
 * ceiling, final. The owner may take the loaded rows away as a CSV.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, Info, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import VariantImg from '../ui/VariantImg';
import { Button, IconButton } from '../ui/Button';
import { DataView, FilterChips, SearchInput, SortSelect, StatusPill, StatusTabs, Toolbar, type DataColumn, type PillTone } from '../adminKit';
import { FAMILY_LABELS, TRADE_IN_FAMILIES, type TradeInFamily } from '../../../packages/pricing/src/tradeIn';
import { dateText } from '../tradeIn/model';
import { useA } from './useA';
import { csvCell } from './csv';
import { OLDEST_FIRST, QUEUE_CHIPS, WORK_FILTERS, type QueueAnswer, type QueueChip, type QueueRow, type SerialMatch } from './types';
import type { AdminKey, AdminVars } from './copy';

/** A stage's colour: what waits on the desk is a warning, money settled is a success, nothing is gold. */
export function chipTone(chip: QueueChip): PillTone {
  switch (chip) {
    case 'completed':
      return 'success';
    case 'inspecting':
    case 'device_to_collect':
    case 'overdue':
    case 'needs_owner':
      return 'warning';
    case 'decision':
    case 'credit_ready':
    case 'awaiting_new_device':
      return 'info';
    default:
      return 'neutral';
  }
}

const HOUR = 3_600_000;
/** A span in hours under two days, in days above. */
function span(ms: number): { key: AdminKey; n: number } {
  const h = Math.max(0, Math.floor(Math.abs(ms) / HOUR));
  return h < 48 ? { key: 'age.h', n: Math.max(1, h) } : { key: 'age.d', n: Math.floor(h / 24) };
}

/**
 * How long a request has waited where it stands: a device due → the time left (or how late); a
 * received device → since it came in; anything else open → since it was sent. Red past its time
 * (the server's own «متأخر»). Closed and completed rows read their last date instead.
 */
export function ageOf(
  r: Pick<QueueRow, 'chip' | 'flags' | 'offer_expires_at' | 'submitted_at' | 'created_at' | 'updated_at'> & { intake_at?: string | null },
  now: number
): { key: AdminKey; vars: AdminVars; late: boolean } | null {
  if (r.chip === 'completed' || r.chip === 'closed') return null;
  if (r.chip === 'awaiting_device' && r.offer_expires_at) {
    const left = Date.parse(r.offer_expires_at) - now;
    const s = span(left);
    return { key: left >= 0 ? 'age.dueIn' : 'age.late', vars: { t: `${s.n}`, u: s.key }, late: r.flags.overdue || left < 0 };
  }
  const from = (r.chip === 'inspecting' && r.intake_at) || r.submitted_at || r.created_at;
  const s = span(now - Date.parse(from));
  return { key: 'age.since', vars: { t: `${s.n}`, u: s.key }, late: r.flags.overdue };
}

/** What is unusual about a request, in words: the warnings first. */
export function flagsOf(flags: QueueRow['flags'] & { serial?: SerialMatch | null }): Array<{ key: AdminKey; warn: boolean }> {
  const out: Array<{ key: AdminKey; warn: boolean }> = [];
  if (flags.needs_owner) out.push({ key: 'chip.needs_owner', warn: true });
  if (flags.serial === 'mismatch') out.push({ key: 'intake.mismatch', warn: true });
  if (flags.serial === 'unrecorded') out.push({ key: 'intake.unrecorded', warn: true });
  if (flags.hours) out.push({ key: 'hoursFlag', warn: true });
  if (flags.overdue) out.push({ key: 'chip.overdue', warn: true });
  if (flags.above_ceiling) out.push({ key: 'aboveCeilingFlag', warn: true });
  if (flags.cutover) out.push({ key: 'cutoverFlag', warn: false });
  return out;
}

export default function TradeInQueue({ onOpen, openId, version, owner }: { onOpen: (id: string) => void; openId: string | null; version: number; owner: boolean }) {
  const { a, money, loc, lang, dir } = useA();
  const [q, setQ] = useState('');
  const [chip, setChip] = useState<QueueChip | ''>('');
  const [family, setFamily] = useState<TradeInFamily | ''>('');
  const [sort, setSort] = useState<'new' | 'old'>('new');
  const [rows, setRows] = useState<QueueRow[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const seq = useRef(0);
  const now = Date.now();

  const load = useCallback(
    async (after: string | null) => {
      const mine = ++seq.current;
      const p = new URLSearchParams();
      if (q.trim().length >= 2) p.set('q', q.trim());
      if (chip) p.set('chip', chip);
      if (family) p.set('family', family);
      if (sort === 'old') p.set('sort', 'old');
      if (after) p.set('cursor', after);
      if (!after) setBusy(true);
      try {
        const d = await api.get<QueueAnswer>(`/api/admin/trade-in/requests?${p.toString()}`);
        if (mine !== seq.current) return;
        setError(null);
        setRows((cur) => (after && cur ? [...cur, ...d.requests] : d.requests));
        setCounts(d.counts ?? {});
        setCursor(d.next_cursor ?? null);
      } catch (e) {
        if (mine === seq.current) setError(e ?? new Error('load'));
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    },
    [q, chip, family, sort]
  );

  useEffect(() => {
    void load(null);
  }, [load, version]);

  /** A tab, and the order that suits it: what waited longest first where work waits. */
  const pick = (next: QueueChip | '') => {
    setChip(next);
    setSort(OLDEST_FIRST.has(next) ? 'old' : 'new');
  };

  const total = useMemo(() => QUEUE_CHIPS.reduce((n, c) => n + (counts[c] ?? 0), 0), [counts]);
  const familyName = (f: TradeInFamily) => loc(FAMILY_LABELS[f].ar, FAMILY_LABELS[f].en, FAMILY_LABELS[f].ckb);
  const figureOf = (r: QueueRow) =>
    r.final_value_iqd !== null
      ? a('row.final', { x: money(r.final_value_iqd) })
      : r.ceiling_iqd !== null
        ? a('row.ceiling', { x: money(r.ceiling_iqd) })
        : r.offer_iqd !== null
          ? a('row.offer', { x: money(r.offer_iqd) })
          : '—';
  const ageText = (r: QueueRow) => {
    const age = ageOf(r, now);
    if (!age) return <span className="adm-muted adm-small">{dateText(r.updated_at, lang)}</span>;
    const t = a(age.vars.u as AdminKey, { n: age.vars.t });
    return (
      <span className="adm-ti-age" data-late={age.late || undefined}>
        {age.late ? <AlertTriangle aria-hidden="true" /> : null}
        {a(age.key, { t })}
      </span>
    );
  };

  const exportCsv = () => {
    if (!rows?.length) return;
    const head = ['id', 'stage', 'family', 'device', 'target', 'customer', 'phone', 'order', 'offer_iqd', 'ceiling_iqd', 'final_value_iqd', 'submitted_at', 'intake_at', 'flags'];
    const lines = rows.map((r) =>
      [
        r.id,
        a(`chip.${r.chip}` as AdminKey),
        familyName(r.family),
        r.name,
        r.target_name,
        r.customer_name ?? '',
        r.customer_phone ?? '',
        r.order_id,
        r.offer_iqd ?? '',
        r.ceiling_iqd ?? '',
        r.final_value_iqd ?? '',
        r.submitted_at ?? r.created_at,
        r.intake_at ?? '',
        flagsOf(r.flags).map((f) => a(f.key)).join(' / '),
      ]
        .map(csvCell)
        .join(',')
    );
    const blob = new Blob([`\uFEFF${[head.join(','), ...lines].join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `trade-in-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const columns: DataColumn<QueueRow>[] = [
    {
      id: 'device',
      header: a('col.device'),
      card: 'title',
      cell: (r) => (
        <span className="adm-ti-dev">
          <span className="adm-ti-thumb" aria-hidden="true">
            {r.image ? <VariantImg sizes="40px" src={r.image} alt="" loading="lazy" /> : null}
          </span>
          <span className="adm-ti-dev-t">
            <span className="adm-ti-name">{r.name || '—'}</span>
            <span className="adm-ti-sub">
              {familyName(r.family)} {dir === 'rtl' ? '←' : '→'} {r.target_name || '—'}
            </span>
          </span>
        </span>
      ),
    },
    {
      id: 'stage',
      header: a('col.stage'),
      card: 'badge',
      width: '10rem',
      cell: (r) => <StatusPill tone={chipTone(r.chip)}>{a(`chip.${r.chip}` as AdminKey)}</StatusPill>,
    },
    {
      id: 'customer',
      header: a('customer'),
      card: 'meta',
      cell: (r) => (
        <span className="adm-ti-cust">
          {r.customer_name ?? '—'}
          {r.customer_phone ? (
            <>
              {' · '}
              <bdi dir="ltr">{r.customer_phone}</bdi>
            </>
          ) : null}
        </span>
      ),
    },
    { id: 'figure', header: a('col.figure'), numeric: true, width: '9.5rem', cell: (r) => <span className="adm-num">{figureOf(r)}</span> },
    { id: 'age', header: a('col.age'), width: '8.5rem', cell: ageText },
    {
      id: 'flags',
      header: a('col.flags'),
      cell: (r) => {
        const all = flagsOf(r.flags);
        if (!all.length) return <span className="adm-muted">—</span>;
        const shown = all.slice(0, 2);
        return (
          <span className="adm-ti-flags">
            {shown.map((f) => (
              <StatusPill key={f.key} tone={f.warn ? 'warning' : 'neutral'} dot={false} className="adm-ti-flag">
                <span data-flag={f.key}>{a(f.key)}</span>
              </StatusPill>
            ))}
            {all.length > 2 ? (
              <span className="adm-muted adm-small" title={all.slice(2).map((f) => a(f.key)).join('، ')}>
                +{all.length - 2}
              </span>
            ) : null}
          </span>
        );
      },
    },
  ];

  const isWork = (WORK_FILTERS as readonly string[]).includes(chip);
  return (
    <div className="adm-stack" data-trade-in-queue>
      <Toolbar label={a('filters')}>
        <StatusTabs
          label={a('col.stage')}
          value={isWork ? '' : chip || 'all'}
          onChange={(id) => pick(id === 'all' ? '' : (id as QueueChip))}
          options={[{ id: 'all', label: a('chip.all'), count: total }, ...QUEUE_CHIPS.map((c) => ({ id: c, label: a(`chip.${c}` as AdminKey), count: counts[c] ?? 0 }))]}
        />
        <FilterChips
          label={a('needsAction')}
          value={isWork ? chip : ''}
          onChange={(next) => pick((next as QueueChip) || '')}
          options={WORK_FILTERS.map((c) => ({ id: c, label: a(`chip.${c}` as AdminKey), count: counts[c] ?? 0 }))}
        />
        <SearchInput value={q} onChange={setQ} placeholder={a('search')} />
        <SortSelect
          label={a('family.label')}
          value={family || 'all'}
          onChange={(v) => setFamily(v === 'all' ? '' : (v as TradeInFamily))}
          options={[{ id: 'all', label: a('family.all') }, ...TRADE_IN_FAMILIES.map((f) => ({ id: f, label: familyName(f) }))]}
        />
        <SortSelect
          label={a('sort.label')}
          value={sort}
          onChange={(v) => setSort(v === 'old' ? 'old' : 'new')}
          options={[
            { id: 'new', label: a('sort.new') },
            { id: 'old', label: a('sort.old') },
          ]}
        />
        <IconButton label={a('refresh')} icon={<RefreshCw aria-hidden="true" />} onClick={() => load(null)} loading={busy && rows !== null} />
        {owner ? (
          <Button variant="secondary" size="sm" icon={<Download aria-hidden="true" />} onClick={exportCsv} disabled={!rows?.length} data-queue-csv>
            {a('csv')}
          </Button>
        ) : null}
      </Toolbar>
      {chip === 'needs_owner' ? (
        <p className="adm-ti-next" data-owner-review-note={owner ? 'owner' : 'staff'}>
          <Info aria-hidden="true" />
          <span>{a(owner ? 'ownerReview.ownerNote' : 'ownerReview.staffNote')}</span>
        </p>
      ) : null}
      <DataView
        label={a('view.requests')}
        rows={rows}
        rowKey={(r) => r.id}
        columns={columns}
        loading={busy}
        error={rows === null ? error : null}
        onRetry={() => load(null)}
        onRowClick={(r) => onOpen(r.id)}
        activeKey={openId}
        rowLabel={(r) => r.name || r.id}
        wideAt={760}
        loadMore={{
          hasMore: !!cursor,
          loading: more,
          label: a('queue.more'),
          onLoadMore: async () => {
            setMore(true);
            await load(cursor);
            setMore(false);
          },
        }}
        empty={{ title: a('queue.empty'), description: q || chip || family ? a('queue.emptyHint') : undefined }}
      />
      {error && rows !== null ? (
        <p className="adm-ti-err" role="alert">
          {a('loadError')}
        </p>
      ) : null}
    </div>
  );
}
