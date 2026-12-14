import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Field, Money, Status, Surface } from './ui';
import { WORKSPACE_API } from './types';
import { cds, figureWords, type CdsKey } from './correctionsStrings';

/**
 * «الأشهر المغلقة والأرقام المخزّنة» (money-fix stage F5, owner decision (b) 2026-12-14; DECISIONS row 402;
 * /api/admin/finance-workspace/books*, worker/lib/closedBooks.ts).
 *
 * The owner's freeze switch (default OFF: every report exactly as before), the stored months (closed and baseline,
 * each with its time), the two owner actions — store the closed months now, save the baseline once — and the month
 * bridge: the journal against the workspace per month, with whether they agree.
 */
interface Snapshot { month: string; kind: 'baseline' | 'closed'; created_at: string; headline: Record<string, number | null>; lines: number }
interface Unstored { month: string; reason: 'waiting' | 'failed' | 'unknown' | 'too_big' | 'headline_only'; attempts: number; last_at: string | null; figures: string[] }
interface Books { freeze: { on: boolean; changed_at: string | null }; snapshots: Snapshot[]; closed_months: Array<{ month: string; closed_at: string }>; unstored?: Unstored[] }
type BridgeKey = 'sale' | 'cogs' | 'wages' | 'investors' | 'expenses' | 'corrections';
interface BridgeMonth { month: string; journal: Record<BridgeKey, number>; workspace: Record<BridgeKey, number | null>; difference: Record<BridgeKey, number | null>; parity: boolean }
const BRIDGE_KEYS: BridgeKey[] = ['sale', 'cogs', 'wages', 'investors', 'expenses', 'corrections'];

export default function ClosedBooksPanel({ onChanged }: { onChanged?: () => void }) {
  const { loc } = useLanguage();
  const thisMonth = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 7);
  const [books, setBooks] = useState<Books | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [range, setRange] = useState({ from: thisMonth, to: thisMonth });
  const [bridge, setBridge] = useState<BridgeMonth[] | null>(null);

  const read = useCallback(() => { api.get<Books>(`${WORKSPACE_API}/books`).then(setBooks).catch(() => setBooks(null)); }, []);
  useEffect(() => { read(); }, [read]);

  const act = async (key: string, run: () => Promise<string | null>) => {
    setBusy(key);
    setMessage(null);
    try { setMessage(await run()); read(); onChanged?.(); } catch (e) {
      // The switch stays off while a closed month has no stored figures: name the months in the reader's language.
      if (e instanceof ApiError && e.code === 'FREEZE_MONTHS_MISSING' && Array.isArray(e.details?.months)) setMessage(cds(loc, 'freezeMissing', { months: (e.details.months as string[]).join('، ') }));
      else setMessage(e instanceof Error ? e.message : cds(loc, 'failed'));
      read();
    } finally { setBusy(null); }
  };
  const saved = (months: string[]) => (months.length ? cds(loc, 'saved', { months: months.join('، ') }) : cds(loc, 'nothingNew'));
  const toggle = () => act('freeze', async () => { await api.put(`${WORKSPACE_API}/books/freeze`, { on: !books?.freeze.on }); return null; });
  // A press stores a couple of months; `waiting` says how many are left for the next press (or the quarter-hour runs).
  const storeNow = () => act('store', async () => {
    const run = await api.post<{ written: string[]; waiting: number }>(`${WORKSPACE_API}/books/close-snapshots`, {});
    return [saved(run.written), run.waiting > 0 ? cds(loc, 'moreWaiting', { count: run.waiting }) : ''].filter(Boolean).join(' ');
  });
  // The baseline is saved twelve months a request: the screen follows `next` until every month is saved.
  const baseline = () => act('baseline', async () => {
    const written: string[] = [];
    for (let guard = 0; guard < 20; guard++) {
      const res = await api.post<{ written: string[]; next: string | null }>(`${WORKSPACE_API}/books/baseline`, {});
      written.push(...res.written);
      if (!res.next) break;
    }
    return saved(written);
  });
  const showBridge = () => act('bridge', async () => { setBridge((await api.get<{ months: BridgeMonth[] }>(`${WORKSPACE_API}/books/bridge?from=${range.from}&to=${range.to}`)).months); return null; });

  const on = !!books?.freeze.on;
  return <Surface title={cds(loc, 'booksTitle')} subtitle={cds(loc, 'booksSubtitle')}>
    <div data-closed-books>
      <div className="fw-fields">
        <span><strong>{cds(loc, 'freeze')}</strong> <Status tone={on ? 'positive' : 'neutral'}>{cds(loc, on ? 'freezeOn' : 'freezeOff')}</Status></span>
        <Button variant={on ? 'secondary' : 'primary'} busy={busy === 'freeze'} disabled={!books || busy !== null} onClick={toggle} data-freeze-toggle>{cds(loc, on ? 'turnOff' : 'turnOn')}</Button>
        <Button busy={busy === 'store'} disabled={busy !== null} onClick={storeNow}>{cds(loc, 'storeNow')}</Button>
        <Button busy={busy === 'baseline'} disabled={busy !== null} onClick={baseline} data-baseline-save>{cds(loc, 'baseline')}</Button>
      </div>
      <p className="fw-note">{cds(loc, 'storedHint')} {cds(loc, 'baselineHint')}</p>
      {message && <p className="fw-note" role="status">{message}</p>}
      {!!books?.unstored?.length && <div data-unstored-months><strong>{cds(loc, 'unstored')}</strong><ul className="fw-att">{books.unstored.map((u) => <li key={u.month}>
        <small dir="ltr">{u.month}</small>
        <div><small>{u.reason === 'unknown' ? cds(loc, 'unstoredUnknown', { figures: figureWords(loc, u.figures) })
          : u.reason === 'too_big' ? cds(loc, 'unstoredTooBig')
          : u.reason === 'headline_only' ? cds(loc, 'headlineOnly')
          : u.attempts && u.last_at ? cds(loc, 'unstoredLine', { count: u.attempts, at: u.last_at.slice(0, 16).replace('T', ' ') }) : cds(loc, 'unstoredWaiting')}</small></div>
        <span><Status tone={u.attempts >= 3 ? 'warning' : 'neutral'}>{cds(loc, 'closedLabel')}</Status></span>
      </li>)}</ul></div>}
      {!!books?.snapshots.length && <ul className="fw-att" data-snapshots>{books.snapshots.map((s) => <li key={`${s.month}:${s.kind}`}>
        <small dir="ltr">{s.month}</small>
        <div><strong>{cds(loc, s.kind === 'closed' ? 'closedLabel' : 'baselineLabel')}</strong><small>{cds(loc, 'storedAt')} <bdi dir="ltr">{s.created_at.slice(0, 16).replace('T', ' ')}</bdi></small></div>
        <span>{cds(loc, 'ownerNet')} <Money value={s.headline.owner_period_net_after_report_adjustments_iqd ?? s.headline.owner_period_net_iqd ?? null} /></span>
      </li>)}</ul>}
      <details className="fw-advanced"><summary>{cds(loc, 'bridge')}</summary>
        <p className="fw-note">{cds(loc, 'bridgeHint')}</p>
        <div className="fw-fields">
          <Field label={cds(loc, 'month')}><input className="fw-input" type="month" dir="ltr" max={thisMonth} value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></Field>
          <Field label={cds(loc, 'month')}><input className="fw-input" type="month" dir="ltr" max={thisMonth} value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></Field>
          <Button busy={busy === 'bridge'} disabled={busy !== null} onClick={showBridge} data-bridge-show>{cds(loc, 'show')}</Button>
        </div>
        {bridge && <div className="fw-table-wrap"><table className="fw-table" data-bridge>
          <thead><tr><th>{cds(loc, 'month')}</th>{BRIDGE_KEYS.map((k) => <th key={k}>{cds(loc, `f_${k}` as CdsKey)}</th>)}<th /></tr></thead>
          <tbody>{bridge.flatMap((m) => [
            <tr key={`${m.month}:j`}><th dir="ltr">{m.month} · {cds(loc, 'journal')}</th>{BRIDGE_KEYS.map((k) => <td key={k}><Money value={m.journal[k]} /></td>)}<td rowSpan={3}><Status tone={m.parity ? 'positive' : 'warning'}>{cds(loc, m.parity ? 'parityOk' : 'parityOff')}</Status></td></tr>,
            <tr key={`${m.month}:w`}><th>{cds(loc, 'workspace')}</th>{BRIDGE_KEYS.map((k) => <td key={k}><Money value={m.workspace[k]} /></td>)}</tr>,
            <tr key={`${m.month}:d`}><th>{cds(loc, 'difference')}</th>{BRIDGE_KEYS.map((k) => <td key={k}><Money value={m.difference[k]} /></td>)}</tr>,
          ])}</tbody>
        </table></div>}
      </details>
    </div>
  </Surface>;
}
