/**
 * ONE REQUEST AT THE DESK v3 (admin redesign 2026-12-14; spec §6.13, trade-in design B.5): a kit
 * DetailPane beside the queue — docked on a wide desk, a drawer below it, a full page on a phone
 * whose Back closes it. In the order the desk reads it:
 *
 *   the next step       one sentence: what to do now, and who may;
 *   the value           the offer, the AI's adjustment, the ceiling at intake, the counter-offer
 *                       the customer is deciding on, the final value, the credit and its last day —
 *                       and «why this price», the lines the customer was shown;
 *   the condition       every answer the customer gave, beside what the desk saw (the differences
 *                       marked), and the intake record with the serial ON RECORD;
 *   the photographs     one gallery (the customer's, the intake's), captioned; a viewer with
 *                       next / previous, a swipe and a zoom, which Escape and Back close first;
 *   the AI looks        all of them, in words;
 *   the request         the order, the dates, the warranty, the new device, the customer;
 *   the history         every event, from → to, by whom, why.
 *
 * The decision bar under it (ValuePanel) carries the one act that moves the request and asks
 * first. The owner's valuation record is its own lazy panel, for the owner only. A button the
 * server would refuse is not offered; the server still decides.
 */
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronLeft, ChevronRight, ExternalLink, Info, X, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../../lib/api';
import { refusalLang, refusalText } from '../../lib/refusalStrings';
import {
  FAMILY_LABELS,
  OBSERVATION_LABELS,
  OPTIONAL_PHOTO,
  REQUIRED_PHOTOS,
  anglesFor,
  blankInputs,
  checklistOf,
  pricedObservations,
  type ComponentInputs,
  type TradeInFamily,
} from '../../../packages/pricing/src/tradeIn';
import { timeLeftWords, warrantyTimeLeft } from '../../../packages/pricing/src/warrantyTime';
import VariantImg from '../ui/VariantImg';
import { IconButton } from '../ui/Button';
import { UI_LAYERS } from '../ui/overlayLayers';
import { layerAbove, pushLayer } from '../ui/overlayStack';
import { DetailPane, KeyValueList, Panel, StaffNotes, StatusPill, Timeline, useBackClose, type KeyValue, type TimelineEvent } from '../adminKit';
import { dateText, labelOf, nameOf, triText } from '../tradeIn/model';
import { useA } from './useA';
import { chipTone, flagsOf } from './TradeInQueue';
import { refreshServicesBadge } from './servicesBadge';
import ValuePanel from './ValuePanel';
import { AiAssessmentPanel } from './AiCheck';
import { ownerReviewOfView, type AdminRequestView, type DetailResponse, type QueueChip } from './types';
import { ADMIN_COPY, type AdminKey } from './copy';

/** The owner's record of the computation: its own chunk, fetched by the owner only. */
const OwnerValuationPanel = React.lazy(() => import('./OwnerValuationPanel'));

const INTAKE_OPEN = ['submitted', 'under_review', 'value_changed', 'awaiting_payment', 'completed'];

/** The desk's chip for a request, from the customer's stage. */
export function chipOf(r: Pick<AdminRequestView, 'stage'>): QueueChip {
  switch (r.stage) {
    case 'awaiting_device':
      return 'awaiting_device';
    case 'inspecting':
      return 'inspecting';
    case 'decision':
      return 'decision';
    case 'credit_ready':
      return 'credit_ready';
    case 'awaiting_new_device':
      return 'awaiting_new_device';
    case 'completed':
    case 'credit_reissued':
      return 'completed';
    case 'device_to_collect':
      return 'device_to_collect';
    default:
      return 'closed';
  }
}

/** The customer's answers by name (ComponentInputs keys): the desk never reads a raw key. */
const ANSWER_LABELS: Record<string, AdminKey> = {
  hours: 'f.hours',
  cleanliness: 'f.cleanliness',
  exterior: 'f.exterior',
  scratches: 'f.scratches',
  faults: 'f.faults',
  repairs_count: 'f.repairs_count',
  replaced_parts: 'f.replaced_parts',
  accessory_condition: 'f.accessory_condition',
  original_accessories: 'f.original_accessories',
  fault_notes: 'f.fault_notes',
  repair_notes: 'f.repair_notes',
  notes: 'f.notes',
  observations: 'f.observations',
};
const ANSWER_ORDER = Object.keys(ANSWER_LABELS);
function withObservations(family: TradeInFamily, answers: Partial<ComponentInputs> = {}): Record<string, unknown> {
  const observations = pricedObservations({ ...blankInputs(family), ...answers });
  return { ...answers, ...(observations.length ? { observations } : {}) };
}
const SCORES = new Set(['cleanliness', 'exterior', 'scratches', 'accessory_condition']);
const ORDER_STATUSES = new Set(['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned']);
const STATUSES = new Set(['draft', 'submitted', 'under_review', 'approved_as_estimated', 'value_changed', 'customer_accepted', 'customer_rejected', 'awaiting_payment', 'completed', 'cancelled']);

export interface GalleryPhoto {
  id: string;
  url: string;
  caption: string;
  group: 'customer' | 'intake';
}

/**
 * `onIntake` opens the counter intake: the page mounts it OUTSIDE the split view (a drawer on a desk,
 * a full page on a phone), and bumps `reload` when it closes so the request is read again.
 */
export default function TradeInDetail({
  id,
  reload = 0,
  onClose,
  onChanged,
  onIntake,
}: {
  id: string;
  reload?: number;
  onClose: () => void;
  onChanged: () => void;
  onIntake: (r: AdminRequestView, ownerScope: boolean) => void;
}) {
  const { a, money, loc, lang, dir, fail } = useA();
  /** A signed dinar figure, the minus a real minus. */
  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n))}`;
  const [data, setData] = useState<DetailResponse | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api.get<DetailResponse>(`/api/admin/trade-in/requests/${encodeURIComponent(id)}`));
      setError('');
    } catch (e) {
      setError(fail(e, 'loadError'));
    }
  }, [id, fail]);
  useEffect(() => {
    void load();
  }, [load, reload]);

  const changed = useCallback(
    (r: AdminRequestView) => {
      setData((cur) => (cur ? { ...cur, request: r } : cur));
      onChanged();
      void refreshServicesBadge();
    },
    [onChanged]
  );

  const r = data?.request;
  const ownerScope = data?.owner_scope === true;
  const money0 = data?.financial_scope === true;
  const canIntake = !!r && !r.intake && INTAKE_OPEN.includes(r.status) && !r.credit_order;

  const familyName = (f: TradeInFamily) => loc(FAMILY_LABELS[f].ar, FAMILY_LABELS[f].en, FAMILY_LABELS[f].ckb);
  const partName = (role: string) => a(role === 'ams' ? 'part.ams' : 'part.device');
  /** The family's checklist: the staff questions, or (the owner's view) the rules they come from. */
  const listOf = (family: TradeInFamily, kind: 'faults' | 'replaced_parts') => {
    const q = r?.questions?.[family]?.[kind];
    if (q) return q;
    const rules = r?.rules?.[family] as Parameters<typeof checklistOf>[0] | undefined;
    return rules ? checklistOf(rules, kind) : [];
  };
  const angleLabel = (family: TradeInFamily, angle: string) => {
    const x = [...anglesFor(family, 2), ...REQUIRED_PHOTOS[family], OPTIONAL_PHOTO].find((p) => p.id === angle);
    return x ? loc(x.label_ar, x.label_en, x.label_ckb) : a('photo.other');
  };
  /** A photograph's caption: a damage close-up by its fault's name in the reader's language, else its angle. */
  const photoCaption = (family: TradeInFamily, p: { angle: string; proves?: string | null }) => {
    if (p.proves && p.proves !== 'hours') {
      const faults = listOf(family, 'faults');
      const f = faults.find((x) => x.id === p.proves);
      if (f) return labelOf(f, loc);
    }
    if (p.proves === 'hours') return a('proves.hours');
    if (p.angle === 'intake') return p.proves === 'serial' ? a('proves.serial') : a('proves.general');
    return angleLabel(family, p.angle);
  };
  /** An event's reason: a system code in words (the desk's copy, or a refusal's sentence), a person's own words as typed. */
  const reasonText = (raw: string) => {
    if (`reason.${raw}` in ADMIN_COPY) return a(`reason.${raw}` as AdminKey);
    if (/^[A-Z][A-Z0-9_]+$/.test(raw)) return refusalText(raw, refusalLang(lang), a('reason.system'));
    // A code the desk has no words for yet (snake_case, no spaces) is never shown raw.
    if (/^[a-z]+(_[a-z0-9]+)+$/.test(raw)) return a('reason.system');
    return raw;
  };
  const answerLabel = (field: string) => (ANSWER_LABELS[field] ? a(ANSWER_LABELS[field]) : a('f.other'));
  /** One answer in words: checklist ids by their names, scores out of five, the accessories by name. */
  const answerText = (role: string, field: string, v: unknown): string => {
    if (v === null || v === undefined || v === '') return '—';
    const family = r?.components.find((c) => c.role === role)?.family;
    if (Array.isArray(v)) {
      if (field === 'observations') return v.map((id: keyof typeof OBSERVATION_LABELS) => triText(OBSERVATION_LABELS[id], loc)).join(' · ') || '—';
      if (!v.length) return field === 'faults' ? a('intake.noFaults') : '—';
      const list = family && (field === 'faults' || field === 'replaced_parts') ? listOf(family, field) : undefined;
      return v.map((id) => list?.find((x) => x.id === id)).map((x, i) => (x ? labelOf(x, loc) : String(v[i]))).join('، ');
    }
    if (field === 'original_accessories') return a(v === 'all' ? 'acc.all' : v === 'partial' ? 'acc.some' : 'acc.none');
    if (SCORES.has(field) && typeof v === 'number') return a('f.score', { n: v });
    if (typeof v === 'boolean') return a(v ? 'yes' : 'no');
    return typeof v === 'object' ? '—' : String(v);
  };
  const statusWord = (s: string | null) => (s && STATUSES.has(s) ? a(`st.${s}` as AdminKey) : '');

  const photos = useMemo<GalleryPhoto[]>(() => {
    if (!r) return [];
    const two = r.components.length > 1;
    const customer = r.components.flatMap((c) =>
      c.photos.map((p) => ({ id: p.id, url: p.url, group: 'customer' as const, caption: `${two ? `${partName(c.role)} · ` : ''}${photoCaption(c.family, p)}` }))
    );
    const intake = (r.intake_photos ?? []).map((p) => {
      const c = r.components.find((x) => x.role === p.component) ?? r.components[0];
      return { id: p.id, url: p.url, group: 'intake' as const, caption: `${two ? `${partName(p.component)} · ` : ''}${photoCaption(c?.family ?? r.family, { angle: p.angle, proves: p.proves })}` };
    });
    return [...customer, ...intake];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r, lang]);

  const title = r ? r.source.name || a('detail.title') : a('detail.title');
  const subtitle = (
    <bdi dir="ltr" className="adm-ti-id">
      {id}
    </bdi>
  );

  return (
    <>
      <DetailPane
        open
        fill
        onClose={onClose}
        title={title}
        subtitle={subtitle}
        label={title}
        footer={r ? <ValuePanel req={r} money0={money0} ownerScope={ownerScope} canIntake={canIntake} onIntake={() => onIntake(r, ownerScope)} onDone={changed} /> : undefined}
      >
        {!r ? (
          <p className={error ? 'adm-ti-err' : 'adm-muted adm-ti-wait'} role={error ? 'alert' : undefined}>
            {error || a('loading')}
          </p>
        ) : (
          <div className="adm-stack adm-ti-detail" data-admin-trade-in={r.id} data-stage={r.stage}>
            {head(r)}
            {nextStep(r)}
            {valueSection(r)}
            {conditionSection(r)}
            {photos.length ? <PhotoGallery photos={photos} /> : null}
            {r.ai_assessments?.length ? <AiAssessmentPanel list={r.ai_assessments} /> : null}
            {requestSection(r, data?.customer ?? null)}
            <Panel>
              <StaffNotes subjectType="trade_in" subjectId={r.id} />
            </Panel>
            <Panel title={a('history')} as="h3">
              <Timeline
                label={a('history')}
                events={r.events.map((e, n): TimelineEvent => {
                  const reason = typeof e.detail.reason === 'string' && e.detail.reason ? reasonText(e.detail.reason as string) : '';
                  const moved =
                    statusWord(e.from_status) && statusWord(e.to_status) && e.from_status !== e.to_status
                      ? `${statusWord(e.from_status)} ${dir === 'rtl' ? '←' : '→'} ${statusWord(e.to_status)}`
                      : '';
                  const value = typeof e.detail.value_iqd === 'number' ? money(e.detail.value_iqd as number) : '';
                  return {
                    id: `${n}`,
                    title: `${`ev.${e.action}` in ADMIN_COPY ? a(`ev.${e.action}` as AdminKey) : a('ev.other')}${value ? ` · ${value}` : ''}`,
                    meta: (
                      <>
                        {a(`role.${e.actor_role}` as AdminKey)} · {dateText(e.created_at, lang)}
                        {moved ? <span className="adm-ti-moved"> · {moved}</span> : null}
                      </>
                    ),
                    body: reason || undefined,
                    tone: e.action === 'cancel' || e.action === 'reject' || e.action.endsWith('_failed') ? 'danger' : e.action === 'complete' || e.action === 'approve' || e.action === 'accept' ? 'success' : 'neutral',
                  };
                })}
              />
            </Panel>
          </div>
        )}
      </DetailPane>
    </>
  );

  // ------------------------------------------------------------------ the parts of the pane (plain render functions: no hooks)

  function head(r: AdminRequestView) {
    const chip = chipOf(r);
    const scopeKey: AdminKey = r.scope === 'ams_only' ? 'scope.ams' : r.scope === 'printer_only' ? 'scope.printer' : 'scope.whole';
    const flags = flagsOf({
      serial: r.intake?.serial_match === 'match' || r.intake?.serial_match === 'not_applicable' ? null : (r.intake?.serial_match ?? null),
      hours: !!r.intake?.hours_flag,
      above_ceiling: !!r.above_ceiling,
      overdue: false,
      cutover: !!r.cutover,
      needs_owner: ownerReviewOfView(r) !== null,
    });
    return (
      <div className="adm-ti-head">
        <span className="adm-ti-thumb adm-ti-thumb-lg" aria-hidden="true">
          {r.source.image ? <VariantImg sizes="56px" src={r.source.image} alt="" /> : null}
        </span>
        <div className="adm-grow">
          <p className="adm-ti-sub">
            {r.source.variant ? `${r.source.variant} · ` : ''}
            {familyName(r.family)} · {a(scopeKey)}
          </p>
          <div className="adm-ti-flags">
            <StatusPill tone={chipTone(chip)}>{chip === 'closed' ? triText(r.stage_label, loc) : a(`chip.${chip}` as AdminKey)}</StatusPill>
            {r.intake?.serial_match === 'match' ? (
              <StatusPill tone="success" dot={false}>
                <span data-flag-serial="match">{a('intake.match')}</span>
              </StatusPill>
            ) : null}
            {flags.map((f) => (
              <StatusPill key={f.key} tone={f.warn ? 'warning' : 'neutral'} dot={false} icon={f.warn ? <AlertTriangle aria-hidden="true" /> : undefined}>
                <span data-flag={f.key}>{a(f.key)}</span>
              </StatusPill>
            ))}
          </div>
        </div>
      </div>
    );
  }

  function nextStep(r: AdminRequestView) {
    // «بانتظار مراجعة المالك»: the queue's own definition (ownerReviewOf), so the pane and the list agree.
    const review = ownerReviewOfView(r);
    let key: AdminKey;
    let warn = false;
    if (canIntake) key = 'next.receive';
    else if (r.intake && ['submitted', 'under_review'].includes(r.status)) {
      if (review === 'serial') {
        key = ownerScope ? 'next.ownerReviewSerial' : 'next.ownerSerial';
        warn = true;
      } else if (!money0) key = 'noMoneyScope';
      else key = 'next.decide';
    } else if (r.stage === 'decision') key = 'next.customer';
    else if (review === 'complete') {
      key = ownerScope ? 'next.complete' : 'next.completeOwner';
      warn = true;
    } else if (r.stage === 'credit_ready') key = 'next.creditReady';
    else if (r.stage === 'awaiting_new_device') key = 'next.newDevice';
    else if (r.stage === 'device_to_collect') {
      key = 'next.handBack';
      warn = true;
    } else if (r.stage === 'completed' || r.stage === 'credit_reissued') key = 'next.done';
    else if (r.stage === 'inspecting') key = 'value.waitIntake';
    else key = 'next.closed';
    return (
      <div className="adm-ti-next" data-warn={warn || undefined} data-next={key}>
        {warn ? <AlertTriangle aria-hidden="true" /> : <Info aria-hidden="true" />}
        <div>
          <p>{a(key, { x: money(r.value_proposal?.value_iqd ?? r.final_value_iqd), date: dateText(r.credit_expires_at ?? null, lang) })}</p>
          {r.cancel_reason && (r.stage === 'device_to_collect' || chipOf(r) === 'closed') ? <p className="adm-muted adm-small">{reasonText(r.cancel_reason)}</p> : null}
        </div>
      </div>
    );
  }

  function valueSection(r: AdminRequestView) {
    const offer = r.offer?.offer_iqd ?? r.estimated_iqd;
    const lastAi = r.ai_assessments?.find((x) => x.status === 'ok' && x.verdict);
    const rows: KeyValue[] = [];
    rows.push({ id: 'offer', label: a('f.offer'), value: valueLine(offer, r.offer?.offer_at ?? r.submitted_at) });
    if (r.offer_expires_at && !r.intake) rows.push({ id: 'until', label: a('f.offerUntil'), value: dateText(r.offer_expires_at, lang) });
    if (lastAi?.verdict) rows.push({ id: 'ai', label: a('value.ai'), value: <bdi dir="ltr" className="adm-num">{pct(lastAi.verdict.adjust_bp)}</bdi> });
    if (r.ceiling_iqd !== null && r.ceiling_iqd !== undefined) {
      const delta = offer !== null && offer !== undefined ? r.ceiling_iqd - offer : 0;
      rows.push({
        id: 'ceiling',
        label: a('ceiling'),
        value: (
          <span data-ceiling={r.ceiling_iqd}>
            {valueLine(r.ceiling_iqd, r.ceiling_at ?? null)}
            {delta ? <span className="adm-ti-delta" data-down={delta < 0 || undefined}>{a('value.vsOffer', { x: `\u2066${signed(delta)}\u2069` })}</span> : null}
          </span>
        ),
      });
    }
    if (r.value_proposal && r.status === 'value_changed') {
      rows.push({
        id: 'proposal',
        label: a('value.proposal'),
        value: (
          <span className="adm-stack adm-ti-tight" data-value-proposal>
            {valueLine(r.value_proposal.value_iqd, r.value_proposal.valued_at)}
            {r.value_proposal.reason ? <span className="adm-muted adm-small">«{reasonText(r.value_proposal.reason)}»</span> : null}
            <span className="adm-muted adm-small">{a('value.proposalWait')}</span>
          </span>
        ),
      });
    }
    if (r.final_value_iqd !== null) rows.push({ id: 'final', label: a('f.final'), value: valueLine(r.final_value_iqd, r.decided_at) });
    if (r.pickup_fee_iqd) rows.push({ id: 'fee', label: a('p.pickupFee'), value: <bdi dir="ltr" className="adm-num">−{money(r.pickup_fee_iqd)}</bdi> });
    if (r.credit_iqd !== null) rows.push({ id: 'credit', label: a('f.credit'), value: <bdi dir="ltr" className="adm-num">{money(r.credit_iqd)}</bdi> });
    if (r.difference_iqd !== null) rows.push({ id: 'diff', label: a('f.difference'), value: <bdi dir="ltr" className="adm-num">{money(r.difference_iqd)}</bdi> });
    if (r.credit_expires_at)
      rows.push({
        id: 'expires',
        label: a('value.creditUntil'),
        value: r.credit_expired ? <StatusPill tone="danger">{a('value.creditExpired', { date: dateText(r.credit_expires_at, lang) })}</StatusPill> : dateText(r.credit_expires_at, lang),
      });
    if (r.reissue) rows.push({ id: 'reissue', label: a('ev.credit_reissued'), value: a('value.reissueUntil', { date: dateText(r.reissue.ends_at, lang) }) });
    const why = r.offer_why?.items ?? [];
    return (
      <Panel title={a('value.title')} as="h3" className="adm-ti-value">
        <KeyValueList items={rows} />
        {why.length ? (
          <div className="adm-ti-why" data-offer-why>
            <p className="adm-ti-label">{a('why.title')}</p>
            <ul>
              {why.map((w, i) => (
                <li key={`${w.group}-${i}`}>
                  <span className="adm-stack adm-ti-tight">
                    <span>{a(`why.${w.group}`)}{w.group === 'hours' && w.value != null ? ` · ${w.value}` : ''}</span>
                    {w.last_hour_iqd != null ? (
                      <small className="adm-muted">
                        {a('why.lastHour')} <bdi dir="ltr" className="adm-num">{signed(-w.last_hour_iqd)}</bdi>
                      </small>
                    ) : null}
                  </span>
                  <bdi dir="ltr" className="adm-num" data-down={w.delta_iqd < 0 || undefined}>
                    {w.group === 'base' ? money(w.delta_iqd) : signed(w.delta_iqd)}
                  </bdi>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {ownerScope ? (
          <Suspense fallback={<p className="adm-muted adm-small">{a('loading')}</p>}>
            <OwnerValuationPanel requestId={r.id} />
          </Suspense>
        ) : null}
      </Panel>
    );
  }

  function valueLine(n: number | null | undefined, date: string | null | undefined) {
    return (
      <span className="adm-ti-vline">
        <bdi dir="ltr" className="adm-num adm-ti-strong">
          {money(n)}
        </bdi>
        {date ? <span className="adm-muted adm-small">{dateText(date, lang)}</span> : null}
      </span>
    );
  }

  function conditionSection(r: AdminRequestView) {
    const seenAny = !!r.intake;
    const intakeRows: KeyValue[] = [];
    if (r.intake) {
      const serialTone = r.intake.serial_match === 'match' ? 'success' : r.intake.serial_match === 'not_applicable' ? 'neutral' : 'warning';
      const serialKey: AdminKey =
        r.intake.serial_match === 'match' ? 'intake.match' : r.intake.serial_match === 'mismatch' ? 'intake.mismatch' : r.intake.serial_match === 'unrecorded' ? 'intake.unrecorded' : 'intake.notApplicable';
      intakeRows.push({ id: 'by', label: a('intake.receivedBy'), value: a('intake.by', { name: r.intake.by_name ?? '—', date: dateText(r.intake.received_at, lang) }) });
      intakeRows.push({
        id: 'serial',
        label: a('intake.serial'),
        value: (
          <span className="adm-ti-flags">
            <bdi dir="ltr" className="adm-ti-mono">
              {r.intake.serial_norm ?? '—'}
            </bdi>
            <StatusPill tone={serialTone} dot={false}>
              {a(serialKey)}
            </StatusPill>
            {r.intake.serial_override ? <span className="adm-muted adm-small">{a('intake.overridden')}</span> : null}
          </span>
        ),
      });
      intakeRows.push({
        id: 'hours',
        label: a('intake.hours'),
        value: (
          <span className="adm-ti-flags">
            <bdi dir="ltr" className="adm-num">
              {r.intake.hours_seen ?? '—'}
            </bdi>
            {r.intake.hours_declared !== null && r.intake.hours_declared !== undefined ? (
              <span className="adm-muted adm-small">{a('intake.declaredN', { n: r.intake.hours_declared })}</span>
            ) : null}
            {r.intake.hours_flag ? (
              <StatusPill tone="warning" dot={false}>
                {a('hoursFlag')}
              </StatusPill>
            ) : null}
          </span>
        ),
      });
      if (r.intake.findings) intakeRows.push({ id: 'findings', label: a('intake.findings'), value: r.intake.findings });
    }
    if (r.scope !== 'ams_only') intakeRows.push({ id: 'expected', label: a('intake.expected'), value: r.expected_serial ? <bdi dir="ltr" className="adm-ti-mono">{r.expected_serial}</bdi> : a('intake.unrecorded') });
    return (
      <Panel title={a('cond.title')} subtitle={seenAny ? a('declaredVsSeen') : a('cond.declaredOnly')} as="h3">
        <div className="adm-stack">
          {r.components.map((c) => {
            const declared = withObservations(c.family, c.inputs);
            const seen = withObservations(c.family, c.intake_inputs);
            const fields = ANSWER_ORDER.filter((k) => k in declared || k in seen);
            if (!fields.length) return null;
            return (
              <div key={c.role} data-component={c.role}>
                {r.components.length > 1 ? <p className="adm-ti-label">{partName(c.role)}</p> : null}
                <div className="adm-ti-tablewrap">
                  <table className="adm-ti-table" data-declared-vs-seen>
                    <thead>
                      <tr>
                        <th scope="col">{a('col.field')}</th>
                        <th scope="col">{a('col.declared')}</th>
                        {seenAny ? <th scope="col">{a('col.seen')}</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {fields.map((f) => {
                        const differs = seenAny && f in seen && JSON.stringify(seen[f]) !== JSON.stringify(declared[f]);
                        return (
                          <tr key={f} data-diff={differs || undefined}>
                            <th scope="row">{answerLabel(f)}</th>
                            <td>{answerText(c.role, f, declared[f])}</td>
                            {seenAny ? <td>{f in seen ? answerText(c.role, f, seen[f]) : <span className="adm-muted">{a('cond.same')}</span>}</td> : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
          {r.customer_note ? (
            <div>
              <p className="adm-ti-label">{a('customerNote')}</p>
              <p className="adm-ti-note">{r.customer_note}</p>
            </div>
          ) : null}
          {intakeRows.length ? (
            <div data-intake-record={r.intake ? '' : undefined}>
              <p className="adm-ti-label">{a('intake')}</p>
              <KeyValueList items={intakeRows} />
            </div>
          ) : null}
        </div>
      </Panel>
    );
  }

  function requestSection(r: AdminRequestView, customer: DetailResponse['customer']) {
    const left = warrantyTimeLeft(r.source.warranty_end_at, new Date().toISOString());
    const items: KeyValue[] = [
      {
        id: 'order',
        label: a('f.order'),
        value: (
          <a className="adm-ti-link" href={`/admin?tab=orders&order=${encodeURIComponent(r.order_id)}`}>
            <bdi dir="ltr">{r.order_id}</bdi> <ExternalLink aria-hidden="true" />
          </a>
        ),
      },
      { id: 'delivered', label: a('f.delivered'), value: dateText(r.source.delivered_at, lang) },
      {
        id: 'warranty',
        label: a('f.warrantyLeft'),
        value: left.months > 0 || left.days > 0 ? loc(timeLeftWords(left, 'ar'), timeLeftWords(left, 'en'), timeLeftWords(left, 'ckb')) : a('f.warrantyOver'),
      },
      { id: 'family', label: a('family.label'), value: familyName(r.family) },
      { id: 'target', label: a('f.target'), value: r.target ? nameOf(r.target, loc) : '—' },
      { id: 'targetPrice', label: a('f.targetPrice'), value: <bdi dir="ltr" className="adm-num">{money(r.target?.price_iqd)}</bdi> },
      { id: 'handover', label: a('f.handover'), value: r.handover ? a(`handover.${r.handover}` as AdminKey) : '—' },
    ];
    if (typeof r.previews === 'number') items.push({ id: 'previews', label: a('f.previews'), value: <bdi dir="ltr" className="adm-num">{r.previews}</bdi> });
    if (r.credit_order)
      items.push({
        id: 'creditOrder',
        label: a('f.creditOrder'),
        value: (
          <a className="adm-ti-link" href={`/admin?tab=orders&order=${encodeURIComponent(r.credit_order.id)}`}>
            <bdi dir="ltr">{r.credit_order.id}</bdi>
            {ORDER_STATUSES.has(r.credit_order.status) ? ` · ${a(`ord.${r.credit_order.status}` as AdminKey)}` : ''} <ExternalLink aria-hidden="true" />
          </a>
        ),
      });
    if (r.device_returned_at) items.push({ id: 'returned', label: a('f.returned'), value: dateText(r.device_returned_at, lang) });
    items.push({ id: 'sent', label: a('f.sent'), value: dateText(r.submitted_at ?? r.created_at, lang) });
    if (r.completed_at) items.push({ id: 'completed', label: a('st.completed'), value: dateText(r.completed_at, lang) });
    if (r.cancelled_at) items.push({ id: 'cancelled', label: a('st.cancelled'), value: dateText(r.cancelled_at, lang) });
    const cust: KeyValue[] = customer
      ? [
          { id: 'name', label: a('f.name'), value: customer.name || '—' },
          ...(customer.phone_e164 ? [{ id: 'phone', label: a('f.phone'), value: <a className="adm-ti-link" href={`tel:${customer.phone_e164}`}><bdi dir="ltr">{customer.phone_e164}</bdi></a> }] : []),
          { id: 'email', label: a('f.email'), value: <bdi dir="ltr">{customer.email}</bdi> },
        ]
      : [];
    return (
      <>
        {customer ? (
          <Panel
            title={a('customer')}
            as="h3"
            actions={
              <a className="adm-ti-link adm-small" href={`/admin?tab=users&user=${encodeURIComponent(customer.id)}`} data-customer-link>
                {a('customer.open')} <ExternalLink aria-hidden="true" />
              </a>
            }
          >
            <KeyValueList items={cust} />
          </Panel>
        ) : null}
        <Panel title={a('detail.request')} as="h3">
          <KeyValueList items={items} />
        </Panel>
      </>
    );
  }
}

const pct = (bp: number) => `${bp > 0 ? '+' : bp < 0 ? '−' : ''}${(Math.abs(bp) / 100).toFixed(bp % 100 === 0 ? 0 : 1)}%`;

/**
 * THE PHOTOGRAPHS: one gallery, the customer's and the intake's as two tabs, each captioned. A
 * photo opens the viewer: the original, next / previous (buttons, arrow keys, a swipe), a zoom, its
 * caption and where it stands («3 / 8»). Escape and the phone's Back close the viewer first, the
 * request after.
 */
function PhotoGallery({ photos }: { photos: GalleryPhoto[] }) {
  const { a } = useA();
  const customer = photos.filter((p) => p.group === 'customer');
  const intake = photos.filter((p) => p.group === 'intake');
  const [tab, setTab] = useState<'customer' | 'intake'>(customer.length ? 'customer' : 'intake');
  const [shown, setShown] = useState<number | null>(null);
  const list = tab === 'customer' ? customer : intake;
  return (
    <Panel
      title={a('photos.title')}
      as="h3"
      actions={
        customer.length && intake.length ? (
          <div className="adm-tabs adm-ti-ptabs" role="group" aria-label={a('photos.title')}>
            <button type="button" aria-pressed={tab === 'customer'} onClick={() => setTab('customer')}>
              {a('photos.customer')} <span className="adm-n" dir="ltr">{customer.length}</span>
            </button>
            <button type="button" aria-pressed={tab === 'intake'} onClick={() => setTab('intake')}>
              {a('intake.photos')} <span className="adm-n" dir="ltr">{intake.length}</span>
            </button>
          </div>
        ) : (
          <span className="adm-muted adm-small">{customer.length ? a('photos.customer') : a('intake.photos')}</span>
        )
      }
    >
      <ul className="adm-ti-photos" data-photo-group={tab}>
        {list.map((p, i) => (
          <li key={p.id}>
            <button type="button" onClick={() => setShown(i)} title={p.caption} aria-label={p.caption}>
              <img src={p.url} alt="" loading="lazy" />
              <span className="adm-ti-cap">{p.caption}</span>
            </button>
          </li>
        ))}
      </ul>
      {shown !== null && list[shown] ? <PhotoViewer items={list} index={shown} onIndex={setShown} onClose={() => setShown(null)} /> : null}
    </Panel>
  );
}

function PhotoViewer({ items, index, onIndex, onClose }: { items: GalleryPhoto[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const { a, dir } = useA();
  const ref = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onClose);
  const [zoom, setZoom] = useState(false);
  const touch = useRef<number | null>(null);
  useEffect(() => {
    latest.current = onClose;
  });
  useBackClose(true, onClose);
  const z = layerAbove(UI_LAYERS.overlay);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const pop = pushLayer({ z, trap: () => ref.current, onEscape: () => latest.current() });
    ref.current?.focus({ preventScroll: true });
    return () => {
      pop();
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => setZoom(false), [index]);
  const go = (step: number) => onIndex((index + step + items.length) % items.length);
  const item = items[index];
  const photo = item.url;
  const Prev = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const Next = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return createPortal(
    <div
      ref={ref}
      className="adm-ti-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={item.caption}
      tabIndex={-1}
      dir={dir}
      style={{ zIndex: z }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(dir === 'rtl' ? 1 : -1);
        if (e.key === 'ArrowRight') go(dir === 'rtl' ? -1 : 1);
      }}
      onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
      onTouchEnd={(e) => {
        const x0 = touch.current;
        touch.current = null;
        const x1 = e.changedTouches[0]?.clientX;
        if (zoom || x0 === null || x1 === undefined || Math.abs(x1 - x0) < 50) return;
        // A swipe towards the reading direction's start brings the next photo.
        const towardsStart = dir === 'rtl' ? x1 > x0 : x1 < x0;
        go(towardsStart ? 1 : -1);
      }}
    >
      <header className="adm-ti-viewer-h">
        <span className="adm-ti-viewer-n" dir="ltr">
          {index + 1} / {items.length}
        </span>
        <span className="adm-grow adm-trunc">{item.caption}</span>
        <IconButton label={zoom ? a('photo.zoomOut') : a('photo.zoomIn')} icon={zoom ? <ZoomOut aria-hidden="true" /> : <ZoomIn aria-hidden="true" />} onClick={() => setZoom((v) => !v)} />
        <IconButton label={a('close')} icon={<X aria-hidden="true" />} onClick={onClose} />
      </header>
      <div className="adm-ti-viewer-b" data-zoom={zoom || undefined} onClick={(e) => e.target === e.currentTarget && onClose()}>
        <img src={photo} alt={item.caption} onClick={() => setZoom((v) => !v)} />
      </div>
      {items.length > 1 ? (
        <footer className="adm-ti-viewer-f">
          <IconButton variant="secondary" label={a('photo.prev')} icon={<Prev aria-hidden="true" />} onClick={() => go(-1)} />
          <IconButton variant="secondary" label={a('photo.next')} icon={<Next aria-hidden="true" />} onClick={() => go(1)} />
        </footer>
      ) : null}
    </div>,
    document.body
  );
}
