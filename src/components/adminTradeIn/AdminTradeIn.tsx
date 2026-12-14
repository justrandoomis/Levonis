/**
 * «الخدمات › الاستبدال» — THE TRADE-IN DESK v3 (admin redesign 2026-12-14, DECISIONS row 403; the
 * desk of Services S-P2, row 238, rebuilt in the admin kit).
 *
 *   THE QUEUE (any admin)       stage tabs with counts, «متأخر» and «بانتظار المالك», search, family,
 *                               oldest-first on the work tabs; a table on a desk, cards on a phone
 *                               (TradeInQueue);
 *   THE REQUEST (any admin)     a kit DetailPane beside the list (a drawer, a full page on a phone —
 *                               the phone's Back closes it; `?request=` keeps it in the address): the
 *                               next step, the value and why, the condition declared and seen, the
 *                               photographs, the AI looks, the customer, the history — and the
 *                               decision bar (ValuePanel) with a confirm step on every act
 *                               (TradeInDetail; the counter intake is IntakeSheet);
 *   THE SETTINGS (the owner)    P&L, values, policy, AI, component references and the rules, one
 *                               sub-page each (TradeInSettings, its own lazy chunk).
 *
 * Staff read the offer, the ceiling and the final value — never a cost, a margin or a parameter
 * (B.10): those are the owner's, behind cost_read doors the server refuses to anyone else. Every
 * string is in Arabic, English and Sorani (copy.ts).
 */
import React, { Suspense, useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../AuthContext';
import { PageHeader, SplitView } from '../adminKit';
import { useA } from './useA';
import TradeInQueue from './TradeInQueue';
import TradeInDetail from './TradeInDetail';
import IntakeSheet from './IntakeSheet';
import { refreshServicesBadge } from './servicesBadge';
import { SETTINGS_SECTIONS, type AdminRequestView, type SettingsSection } from './types';

/** The owner's settings: their own chunk (the rules editor carries the engine and its calculator). */
const TradeInSettings = React.lazy(() => import('./TradeInSettings'));

const REQUEST_ID = /^tin_[0-9a-f]{20}$/;

function fromUrl(): { request: string | null; view: SettingsSection | null } {
  try {
    const q = new URLSearchParams(window.location.search);
    const id = q.get('request') ?? '';
    const view = q.get('view') ?? '';
    return { request: REQUEST_ID.test(id) ? id : null, view: (SETTINGS_SECTIONS as readonly string[]).includes(view) ? (view as SettingsSection) : null };
  } catch {
    return { request: null, view: null };
  }
}

/** One address parameter, written in place (the admin keeps its tab in `?tab=` the same way). */
function writeParam(key: string, value: string | null) {
  try {
    const url = new URL(window.location.href);
    if ((url.searchParams.get(key) ?? null) === value) return;
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
    window.history.replaceState(window.history.state, '', url);
  } catch {
    /* an address we cannot write keeps the screen working */
  }
}

export default function AdminTradeIn() {
  const { a, dir } = useA();
  const { user } = useAuth();
  // The settings are cost reads: offered to the verified owner only (the server refuses everyone else).
  const owner = user?.can_view_cost === true && user?.is_owner === true;
  const [initial] = useState(fromUrl);
  const [section, setSection] = useState<SettingsSection | null>(initial.view);
  const [open, setOpen] = useState<string | null>(initial.request);
  const [version, setVersion] = useState(0);
  const view: 'requests' | 'settings' = owner && section ? 'settings' : 'requests';

  // The open request lives in the address: a link, a reload or a Telegram button opens it again.
  // This runs after the DetailPane's own effect, so on a phone the `?request=` lands on the history
  // entry the pane pushed, and Back returns to the address without it.
  useEffect(() => writeParam('request', view === 'requests' ? open : null), [open, view]);
  useEffect(() => writeParam('view', view === 'settings' ? section : null), [view, section]);

  const close = useCallback(() => setOpen(null), []);
  const changed = useCallback(() => setVersion((v) => v + 1), []);
  // The counter intake: its own layer, outside the split view (a drawer on a desk, a page on a phone).
  const [intake, setIntake] = useState<{ req: AdminRequestView; ownerScope: boolean } | null>(null);
  const [reload, setReload] = useState(0);
  const openIntake = useCallback((req: AdminRequestView, ownerScope: boolean) => setIntake({ req, ownerScope }), []);

  return (
    <div className="adm-ti" dir={dir} data-panel="trade-in">
      <PageHeader title={a('tab.tradeIn')} subtitle={a('desk.sub')} />
      {owner ? (
        <nav className="adm-tabs adm-ti-views" aria-label={a('group')}>
          <button type="button" aria-pressed={view === 'requests'} onClick={() => setSection(null)} data-trade-in-view="requests">
            {a('view.requests')}
          </button>
          <button type="button" aria-pressed={view === 'settings'} onClick={() => setSection((s) => s ?? 'pnl')} data-trade-in-view="settings">
            {a('settings')}
          </button>
        </nav>
      ) : null}
      {view === 'settings' && section ? (
        <Suspense fallback={<p className="adm-muted adm-ti-wait">{a('loading')}</p>}>
          <TradeInSettings section={section} onSection={setSection} />
        </Suspense>
      ) : (
        <SplitView
          open={!!open}
          paneWidth={520} fillOffset={166}
          list={<TradeInQueue onOpen={setOpen} openId={open} version={version} owner={owner} />}
          detail={open ? <TradeInDetail key={open} id={open} reload={reload} onClose={close} onChanged={changed} onIntake={openIntake} /> : null}
        />
      )}
      {intake && open === intake.req.id ? (
        <IntakeSheet
          req={intake.req}
          ownerScope={intake.ownerScope}
          onClose={() => {
            setIntake(null);
            setReload((n) => n + 1);
          }}
          onDone={() => {
            setIntake(null);
            setReload((n) => n + 1);
            changed();
            void refreshServicesBadge();
          }}
        />
      ) : null}
    </div>
  );
}
