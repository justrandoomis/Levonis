/**
 * «استلام الجهاز» — THE DEVICE REACHES THE SHOP (owner decision 2, spec §6.5; redesigned for the
 * counter 2026-12-14). Any admin, an assistant too (no money moves here), never on their own
 * request. A step at a time, thumb-sized, on the phone at the counter (a full page; a drawer on a
 * desk):
 *
 *   1 serial      scan the label (or type it); the serial ON RECORD for the unit sold is shown
 *                 beside it (owner decision 2026-12-14) and a mismatch is said BEFORE the receipt
 *                 is sent — the owner may receive it with a recorded reason, the desk may not;
 *   2 hours       read off the device's screen (required: never the customer's figure by default);
 *   3 condition   per part, beside what the customer declared;
 *   4 photos      several at once, each filed under the part it shows and what it proves; a wrong
 *                 one is taken back (DELETE …/photos/:pid) while the device is at the counter;
 *   5 notes       the findings and how the device came in;
 *   6 review      everything on one screen, then «سجّل الاستلام».
 *
 * A half-typed intake is never lost: the draft is kept for this request in the tab's session
 * storage (a stray tap outside, the Back button, a reload) and cleared only when the receipt is
 * recorded. The photos are on the server as soon as they are taken. The server matches the serial,
 * flags the hours and works out the ceiling — none of it is decided here.
 */
import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Check, ScanLine, ShieldAlert, Trash2 } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { apiRefusal, refusalLang, type Lang } from '../../lib/refusalStrings';
import { estimateRefusalText } from '../../../packages/contracts/src/priceEstimates';
import { normalizeSerial } from '../../../packages/catalog/src/deviceSerials';
import { Overlay } from '../ui/Overlay';
import Spinner from '../ui/Spinner';
import { Button, IconButton } from '../ui/Button';
import { toast } from '../ui/Toast';
import { DetailPane } from '../adminKit';
import { checklistOf, familyCountsHours, type TradeInFamily } from '../../../packages/pricing/src/tradeIn';
import { uploadTradeInPhoto } from '../tradeIn/photoUpload';
import { labelOf, type PhotoView } from '../tradeIn/model';
import type { ScanRead } from '../scanner/BarcodeScanner';
import { useA } from './useA';
import type { AdminRequestView } from './types';
import type { AdminKey } from './copy';

// The camera and its reader are their own lazy chunks: a desk that types the serial downloads neither.
const BarcodeScanner = React.lazy(() => import('../scanner/BarcodeScanner'));

type Overall = 'excellent' | 'good' | 'care';
const PRESET: Record<Overall, 5 | 4 | 2> = { excellent: 5, good: 4, care: 2 };
interface PartInput {
  overall: Overall | null;
  faults: string[];
  original_accessories: 'all' | 'partial' | 'none';
}
type Step = 'serial' | 'hours' | 'condition' | 'photos' | 'notes' | 'review';
interface Draft {
  serial: string;
  hours: string;
  findings: string;
  handover: 'store' | 'pickup';
  parts: Record<string, PartInput>;
  overrideReason: string;
  step: Step;
}

/**
 * A refusal in the reader's language: an estimate refusal (the intake door answers 503
 * PRICE_ESTIMATES_READ_FAILED when the paid-net read fails) in the contract's words, any other as before.
 */
export const intakeRefusalText = (e: unknown, lang: Lang, fallback: string): string => estimateRefusalText(e, lang) ?? apiRefusal(e, lang, fallback);

/** The customer's own answers as the preset nearest them (a score of 5 / 4 / 2 or below). */
function initialPart(inputs: Record<string, unknown> | undefined): PartInput {
  const i = (inputs ?? {}) as { cleanliness?: number; exterior?: number; scratches?: number; faults?: string[]; original_accessories?: PartInput['original_accessories'] };
  const scores = [i.cleanliness, i.exterior, i.scratches].filter((x): x is number => typeof x === 'number');
  const low = scores.length ? Math.min(...scores) : null;
  const overall: Overall | null = low === null ? null : low >= 5 ? 'excellent' : low >= 4 ? 'good' : 'care';
  return { overall, faults: Array.isArray(i.faults) ? i.faults : [], original_accessories: i.original_accessories ?? 'all' };
}

function readDraft(key: string): Partial<Draft> | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Partial<Draft>) : null;
  } catch {
    return null;
  }
}

export default function IntakeSheet({ req, ownerScope, onDone, onClose }: { req: AdminRequestView; ownerScope: boolean; onDone: (r: AdminRequestView) => void; onClose: () => void }) {
  const { a, loc, lang, fail } = useA();
  const draftKey = `lv-ti-intake:${req.id}`;
  const [kept] = useState(() => readDraft(draftKey));
  const scanButton = useRef<HTMLButtonElement>(null);
  const [serial, setSerial] = useState(kept?.serial ?? '');
  const [hours, setHours] = useState(kept?.hours ?? '');
  const [findings, setFindings] = useState(kept?.findings ?? '');
  const [handover, setHandover] = useState<'store' | 'pickup'>(kept?.handover ?? req.handover ?? 'store');
  const [parts, setParts] = useState<Record<string, PartInput>>(() => ({
    ...Object.fromEntries(req.components.map((c) => [c.role, initialPart(c.inputs as Record<string, unknown>)])),
    ...(kept?.parts ?? {}),
  }));
  const [overrideReason, setOverrideReason] = useState(kept?.overrideReason ?? '');
  const [photos, setPhotos] = useState<Array<PhotoView & { proves?: string }>>(req.intake_photos ?? []);
  const [photoPart, setPhotoPart] = useState<string>(req.components[0]?.role ?? 'device');
  const [proves, setProves] = useState('');
  const [uploading, setUploading] = useState(0);
  const [scanner, setScanner] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [photoError, setPhotoError] = useState('');

  const countsHours = req.components.some((c) => c.role === 'device' && familyCountsHours(c.family));
  const amsOnly = req.scope === 'ams_only';
  const steps = useMemo<Step[]>(() => [...(amsOnly ? [] : ['serial' as const]), ...(countsHours ? ['hours' as const] : []), 'condition', 'photos', 'notes', 'review'], [amsOnly, countsHours]);
  const [step, setStep] = useState<Step>(kept?.step && steps.includes(kept.step) ? kept.step : steps[0]);
  const at = steps.indexOf(step);

  // The hours are READ OFF THE DEVICE (review F-20): never left to default to the customer's own figure.
  const declaredHours = (() => {
    const h = (req.components.find((c) => c.role === 'device')?.inputs as { hours?: unknown } | undefined)?.hours;
    return typeof h === 'number' && Number.isFinite(h) ? h : null;
  })();
  const hoursMissing = countsHours && hours.trim() === '';
  const expected = req.expected_serial ?? null;
  const scanned = normalizeSerial(serial);
  /** Said before the receipt is sent: the server would refuse the desk (TRADE_IN_SERIAL_MISMATCH). */
  const localMismatch = !amsOnly && !!expected && scanned.length > 0 && scanned !== expected;
  const serialOff = mismatch || localMismatch;

  // Keep the draft for this request: a stray tap, the Back button or a reload never loses it.
  useEffect(() => {
    try {
      const draft: Draft = { serial, hours, findings, handover, parts, overrideReason, step };
      window.sessionStorage.setItem(draftKey, JSON.stringify(draft));
    } catch {
      /* private mode: the draft lives as long as the sheet */
    }
  }, [draftKey, serial, hours, findings, handover, parts, overrideReason, step]);

  const faultsOf = (family: TradeInFamily) => {
    const q = req.questions?.[family]?.faults;
    if (q) return q;
    const rules = req.rules?.[family] as Parameters<typeof checklistOf>[0] | undefined;
    return rules ? checklistOf(rules, 'faults') : [];
  };
  const partName = (role: string) => a(role === 'ams' ? 'part.ams' : 'part.device');
  const two = req.components.length > 1;
  const provesOptions = (role: string): Array<{ id: string; label: string }> => {
    const family = req.components.find((c) => c.role === role)?.family ?? req.family;
    const base = [
      { id: '', label: a('proves.general') },
      ...(role === 'device' && !amsOnly ? [{ id: 'serial', label: a('proves.serial') }] : []),
      ...(role === 'device' && countsHours ? [{ id: 'hours', label: a('proves.hours') }] : []),
    ];
    return [...base, ...faultsOf(family).map((f) => ({ id: f.id, label: labelOf(f, loc) }))];
  };
  const captionOf = (p: { component: string; proves?: string }) => {
    const label = provesOptions(p.component).find((o) => o.id === (p.proves ?? ''))?.label ?? a('proves.general');
    return two ? `${partName(p.component)} · ${label}` : label;
  };

  const upload = async (files: File[]) => {
    setPhotoError('');
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const p = await uploadTradeInPhoto(
          `/api/admin/trade-in/requests/${encodeURIComponent(req.id)}/photos`,
          file,
          { component: photoPart === 'ams' ? 'ams' : 'device', ...(proves ? { proves } : {}) },
          () => undefined
        );
        setPhotos((cur) => [...cur, { ...p, component: photoPart === 'ams' ? 'ams' : 'device', proves }]);
      } catch (e) {
        setError(intakeRefusalText(e, refusalLang(lang), a('failed')));
        break;
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const removePhoto = async (id: string) => {
    setPhotoError('');
    try {
      await api.delete(`/api/admin/trade-in/requests/${encodeURIComponent(req.id)}/photos/${encodeURIComponent(id)}`);
      setPhotos((cur) => cur.filter((p) => p.id !== id));
    } catch (e) {
      setPhotoError(fail(e));
    }
  };

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const components: Record<string, Record<string, unknown>> = {};
      for (const c of req.components) {
        const p = parts[c.role];
        if (!p) continue;
        components[c.role] = {
          ...(p.overall ? { cleanliness: PRESET[p.overall], exterior: PRESET[p.overall], scratches: PRESET[p.overall] } : {}),
          faults: p.faults,
          original_accessories: p.original_accessories,
        };
      }
      const d = await api.post<{ request: AdminRequestView }>(`/api/admin/trade-in/requests/${encodeURIComponent(req.id)}/intake`, {
        serial: serial.trim(),
        hours: countsHours ? Number(hours) : null,
        components,
        findings: findings.trim(),
        handover,
        ...(serialOff && ownerScope && overrideReason.trim() ? { serial_override_reason: overrideReason.trim() } : {}),
      });
      try {
        window.sessionStorage.removeItem(draftKey);
      } catch {
        /* nothing kept */
      }
      toast.success(a('done.intake'));
      onDone(d.request);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TRADE_IN_SERIAL_MISMATCH') {
        setMismatch(true);
        setStep(steps[0]);
      }
      setError(intakeRefusalText(e, refusalLang(lang), a('failed')));
    } finally {
      setBusy(false);
    }
  };

  const onScanned = (read: ScanRead) => {
    setScanner(false);
    const text = read.productSn ?? read.boxSn ?? '';
    if (text) {
      setSerial(text);
      setMismatch(false);
    }
  };

  /** What keeps a step from going on. */
  const blockerOf = (s: Step): AdminKey | null => {
    if (s === 'serial' && !serial.trim()) return 'intake.needSerial';
    if (s === 'serial' && serialOff && !ownerScope) return 'intake.mismatchOwner';
    if (s === 'serial' && serialOff && ownerScope && overrideReason.trim().length < 5) return 'intake.needOverride';
    if (s === 'hours' && hoursMissing) return 'intake.hoursRequired';
    if (s === 'condition' && req.components.some((c) => !parts[c.role]?.overall)) return 'intake.needCondition';
    return null;
  };
  const firstBlocked = steps.find((s) => s !== 'review' && blockerOf(s));
  const canSubmit = !(hoursMissing || busy || uploading > 0 || !!firstBlocked);
  const stepLabel = (s: Step) => a(`step.${s}` as AdminKey);

  const footer =
    step === 'review' ? (
      <div className="adm-ti-bar">
        <Button variant="ghost" onClick={() => setStep(steps[at - 1])}>
          {a('back')}
        </Button>
        <Button variant="primary" className="adm-primary" loading={busy} disabled={!canSubmit} onClick={submit} data-intake-submit>
          {a('intake.submit')}
        </Button>
      </div>
    ) : (
      <div className="adm-ti-bar">
        {at > 0 ? (
          <Button variant="ghost" onClick={() => setStep(steps[at - 1])}>
            {a('back')}
          </Button>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            {a('intake.later')}
          </Button>
        )}
        <Button variant="primary" className="adm-primary" disabled={!!blockerOf(step) || (step === 'photos' && uploading > 0)} onClick={() => setStep(steps[at + 1])} data-intake-next>
          {a('next')}
        </Button>
      </div>
    );

  const part = (c: AdminRequestView['components'][number]) => {
    const p = parts[c.role] ?? initialPart(undefined);
    const set = (patch: Partial<PartInput>) => setParts((cur) => ({ ...cur, [c.role]: { ...p, ...patch } }));
    const faults = faultsOf(c.family);
    const said = initialPart(c.inputs as Record<string, unknown>);
    return (
      <fieldset key={c.role} className="adm-fg adm-ti-part" data-intake-part={c.role}>
        {two ? <legend>{partName(c.role)}</legend> : <legend className="sr-only">{partName(c.role)}</legend>}
        <p className="adm-ti-label">{a('intake.condition')}</p>
        <div className="adm-chips" role="group" aria-label={a('intake.condition')}>
          {(['excellent', 'good', 'care'] as const).map((o) => (
            <button key={o} type="button" className="adm-chip" aria-pressed={p.overall === o} onClick={() => set({ overall: o })} data-intake-overall={o}>
              {a(`cond.${o}` as AdminKey)}
            </button>
          ))}
        </div>
        {said.overall ? <p className="adm-muted adm-small">{a('intake.customerSaid', { x: a(`cond.${said.overall}` as AdminKey) })}</p> : null}
        {faults.length ? (
          <>
            <p className="adm-ti-label">{a('intake.faults')}</p>
            <div className="adm-chips">
              <button type="button" className="adm-chip" aria-pressed={p.faults.length === 0} onClick={() => set({ faults: [] })}>
                {a('intake.noFaults')}
              </button>
              {faults.map((f) => {
                const on = p.faults.includes(f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    className="adm-chip"
                    aria-pressed={on}
                    onClick={() => set({ faults: on ? p.faults.filter((x) => x !== f.id) : [...p.faults, f.id] })}
                    data-intake-fault={f.id}
                    data-declared={said.faults.includes(f.id) || undefined}
                  >
                    {labelOf(f, loc)}
                  </button>
                );
              })}
            </div>
            {said.faults.length ? (
              <p className="adm-muted adm-small">
                {a('intake.customerSaid', { x: said.faults.map((id) => faults.find((f) => f.id === id)).filter(Boolean).map((f) => labelOf(f!, loc)).join('، ') || '—' })}
              </p>
            ) : null}
          </>
        ) : null}
        <p className="adm-ti-label">{a('intake.accessories')}</p>
        <div className="adm-chips">
          {(
            [
              ['all', 'acc.all'],
              ['partial', 'acc.some'],
              ['none', 'acc.none'],
            ] as const
          ).map(([id, key]) => (
            <button key={id} type="button" className="adm-chip" aria-pressed={p.original_accessories === id} onClick={() => set({ original_accessories: id })}>
              {a(key)}
            </button>
          ))}
        </div>
      </fieldset>
    );
  };

  return (
    <DetailPane open onClose={onClose} title={a('intake')} subtitle={a('step.of', { n: at + 1, of: steps.length, name: stepLabel(step) })} label={a('intake')} footer={footer}>
      <section className="adm-stack adm-ti-intake" data-intake-sheet data-step={step}>
        <ol className="adm-ti-steps" aria-label={a('intake')}>
          {steps.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                aria-current={s === step ? 'step' : undefined}
                data-done={i < at || undefined}
                // A step is reached in order: no jumping past one that still blocks.
                disabled={i > at && steps.slice(0, i).some((x) => x !== 'review' && blockerOf(x))}
                onClick={() => setStep(s)}
              >
                <span className="adm-ti-step-n" dir="ltr">
                  {i < at ? <Check aria-hidden="true" /> : i + 1}
                </span>
                <span className="adm-ti-step-l">{stepLabel(s)}</span>
              </button>
            </li>
          ))}
        </ol>
        {kept && at === 0 && (kept.serial || kept.hours || kept.findings) ? <p className="adm-muted adm-small">{a('intake.draftKept')}</p> : null}

        {step === 'serial' ? (
          <div className="adm-stack">
            <label className="adm-ti-field">
              <span>{a('intake.serial')}</span>
              <span className="adm-row">
                <input
                  id="ti-serial"
                  className="lv-input adm-ti-mono adm-grow"
                  dir="ltr"
                  autoComplete="off"
                  autoCapitalize="characters"
                  value={serial}
                  onChange={(e) => {
                    setSerial(e.target.value);
                    setMismatch(false);
                  }}
                  data-intake-serial
                />
                <Button ref={scanButton} variant="secondary" icon={<ScanLine aria-hidden="true" />} onClick={() => setScanner(true)} data-intake-scan>
                  {a('intake.scan')}
                </Button>
              </span>
            </label>
            <div className="adm-ti-expected" data-expected-serial={expected ?? ''}>
              <span className="adm-muted adm-small">{a('intake.expected')}</span>
              {expected ? (
                <bdi dir="ltr" className="adm-ti-mono">
                  {expected}
                </bdi>
              ) : (
                <span className="adm-small">{a('intake.unrecordedHint')}</span>
              )}
              {expected && scanned ? (
                serialOff ? (
                  <span className="adm-ti-tag" data-tone="warning">
                    {a('intake.mismatch')}
                  </span>
                ) : (
                  <span className="adm-ti-tag" data-tone="success">
                    {a('intake.match')}
                  </span>
                )
              ) : null}
            </div>
            {serialOff ? (
              ownerScope ? (
                <label className="adm-ti-field" data-intake-override>
                  <span>{a('intake.overrideReason')}</span>
                  <input className="lv-input" maxLength={500} value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
                  <small className="adm-muted">{a('min5')}</small>
                </label>
              ) : (
                <div className="adm-ti-warn">
                  <ShieldAlert aria-hidden="true" />
                  <p>{a('intake.mismatchOwner')}</p>
                </div>
              )
            ) : null}
          </div>
        ) : null}

        {step === 'hours' ? (
          <label className="adm-ti-field">
            <span>
              {a('intake.hours')} <span aria-hidden="true">*</span>
            </span>
            <input
              id="ti-hours"
              className="lv-input adm-num adm-ti-short"
              dir="ltr"
              inputMode="numeric"
              required
              aria-required="true"
              aria-describedby="ti-hours-hint"
              value={hours}
              onChange={(e) => setHours(e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[^0-9]/g, ''))}
              data-intake-hours
            />
            <small id="ti-hours-hint" className={hoursMissing ? 'adm-ti-warn-text' : 'adm-muted'} data-intake-hours-hint>
              {declaredHours !== null ? a('intake.hoursDeclared', { n: declaredHours }) : null}
              {declaredHours !== null && hoursMissing ? ' · ' : null}
              {hoursMissing ? a('intake.hoursRequired') : null}
            </small>
          </label>
        ) : null}

        {step === 'condition' ? <div className="adm-stack">{req.components.map(part)}</div> : null}

        {step === 'photos' ? (
          <div className="adm-stack">
            {two ? (
              <div className="adm-tabs" role="group" aria-label={a('photo.part')}>
                {req.components.map((c) => (
                  <button key={c.role} type="button" aria-pressed={photoPart === c.role} onClick={() => setPhotoPart(c.role)} data-photo-part={c.role}>
                    {partName(c.role)}
                  </button>
                ))}
              </div>
            ) : null}
            <label className="adm-ti-field">
              <span>{a('photo.proves')}</span>
              <select className="adm-sort adm-ti-select" value={proves} onChange={(e) => setProves(e.target.value)} data-photo-proves>
                {provesOptions(photoPart).map((o) => (
                  <option key={o.id || 'general'} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="lv-button lv-button-secondary adm-ti-upload" data-busy={uploading > 0 || undefined}>
              {uploading > 0 ? <Spinner size="sm" /> : <Camera aria-hidden="true" />}
              {uploading > 0 ? a('photo.uploading', { n: uploading }) : a('intake.addPhoto')}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="sr-only"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  if (files.length) void upload(files);
                }}
                data-intake-photo
              />
            </label>
            {photos.length ? (
              <ul className="adm-ti-photos adm-ti-photos-edit">
                {photos.map((p) => (
                  <li key={p.id}>
                    <a href={p.url} target="_blank" rel="noreferrer" title={captionOf(p)}>
                      <img src={p.url} alt={captionOf(p)} loading="lazy" />
                      <span className="adm-ti-cap">{captionOf(p)}</span>
                    </a>
                    <IconButton variant="danger" className="adm-ti-del" label={a('photo.delete')} icon={<Trash2 aria-hidden="true" />} onClick={() => removePhoto(p.id)} data-photo-delete={p.id} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="adm-muted adm-small">{a('photo.none')}</p>
            )}
            {photoError ? (
              <p className="adm-ti-err" role="alert">
                {photoError}
              </p>
            ) : null}
          </div>
        ) : null}

        {step === 'notes' ? (
          <div className="adm-stack">
            <label className="adm-ti-field">
              <span>{a('intake.findings')}</span>
              <textarea className="lv-input" rows={4} maxLength={1000} value={findings} onChange={(e) => setFindings(e.target.value)} data-intake-findings />
            </label>
            <div>
              <p className="adm-ti-label">{a('f.handover')}</p>
              <div className="adm-chips">
                {(['store', 'pickup'] as const).map((h) => (
                  <button key={h} type="button" className="adm-chip" aria-pressed={handover === h} onClick={() => setHandover(h)} data-intake-handover={h}>
                    {a(`handover.${h}` as AdminKey)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {step === 'review' ? (
          <dl className="adm-kv" data-intake-review>
            {!amsOnly ? (
              <div>
                <dt>{a('intake.serial')}</dt>
                <dd>
                  <bdi dir="ltr" className="adm-ti-mono">
                    {serial.trim() || '—'}
                  </bdi>
                  {serialOff ? <span className="adm-ti-warn-text"> · {a('intake.mismatch')}</span> : null}
                </dd>
              </div>
            ) : null}
            {countsHours ? (
              <div>
                <dt>{a('intake.hours')}</dt>
                <dd>
                  <bdi dir="ltr" className="adm-num">
                    {hours || '—'}
                  </bdi>
                </dd>
              </div>
            ) : null}
            {req.components.map((c) => {
              const p = parts[c.role];
              const faults = faultsOf(c.family);
              return (
                <div key={c.role}>
                  <dt>{two ? partName(c.role) : a('intake.condition')}</dt>
                  <dd>
                    {p?.overall ? a(`cond.${p.overall}` as AdminKey) : '—'}
                    {' · '}
                    {p?.faults.length ? p.faults.map((id) => faults.find((f) => f.id === id)).filter(Boolean).map((f) => labelOf(f!, loc)).join('، ') : a('intake.noFaults')}
                    {' · '}
                    {a(p?.original_accessories === 'partial' ? 'acc.some' : p?.original_accessories === 'none' ? 'acc.none' : 'acc.all')}
                  </dd>
                </div>
              );
            })}
            <div>
              <dt>{a('intake.photos')}</dt>
              <dd>
                <bdi dir="ltr" className="adm-num">
                  {photos.length}
                </bdi>
              </dd>
            </div>
            <div>
              <dt>{a('intake.findings')}</dt>
              <dd>{findings.trim() || '—'}</dd>
            </div>
            <div>
              <dt>{a('f.handover')}</dt>
              <dd>{a(`handover.${handover}` as AdminKey)}</dd>
            </div>
          </dl>
        ) : null}

        {step !== 'review' && blockerOf(step) && step !== 'serial' ? <p className="adm-muted adm-small">{a(blockerOf(step)!)}</p> : null}
        {step === 'review' && firstBlocked ? (
          <p className="adm-ti-warn-text" role="status">
            {a('intake.blockedAt', { step: stepLabel(firstBlocked) })}
          </p>
        ) : null}
        {error ? (
          <p className="adm-ti-err" role="alert">
            {error}
          </p>
        ) : null}
      </section>

      <Overlay
        open={scanner}
        onClose={() => setScanner(false)}
        labelledBy="ti-scanner-title"
        anchor={scanButton}
        solid
        z={210}
        // Scrolls, not hidden: on an iPhone SE the camera picture, the title
        // and the typed-serial row are taller than the screen, and the window
        // is capped there (tests/overlayViewportFit.test.ts).
        panelClassName="w-full max-w-md bg-surface-raised border border-border-subtle overflow-y-auto"
      >
        <Suspense
          fallback={
            <div className="flex items-center justify-center py-16">
              <Spinner size="md" delayMs={150} decorative />
            </div>
          }
        >
          <BarcodeScanner
            mode="single"
            frame="strip"
            titleId="ti-scanner-title"
            title={a('intake.scan')}
            onRead={onScanned}
            onManual={(text) => onScanned({ productSn: text } as ScanRead)}
            onClose={() => setScanner(false)}
          />
        </Suspense>
      </Overlay>
    </DetailPane>
  );
}
