/**
 * THE DECISION BAR of a request (admin redesign 2026-12-14; owner decision 3, spec §6.6;
 * worker/lib/moneyAuthority.ts) — under the request, on a phone and a desk alike, the ONE act that
 * moves it on in gold, and every act asks first, saying exactly what the customer will get:
 *
 *   waiting for the device     «استلام الجهاز» — the counter intake (IntakeSheet, any admin)
 *   received, not valued       «اعتماد X» — the SERVER's ceiling from intake (never a figure typed
 *                              here); when that ceiling is below the offer the same press PROPOSES it
 *                              to the customer instead, and the button and its question say so;
 *                              «عرض مقابل…» — a counter-offer with the reason the customer reads, the
 *                              customer's sums before it is sent; above the ceiling the owner's alone,
 *                              with a private reason and, past the store's own cap, the
 *                              acknowledgement that the margin shrinks (TRADE_IN_MARGIN_ACK_REQUIRED)
 *   cancelled after intake     «سجّل إعادة الجهاز للزبون» (any admin, once)
 *   delivered, not completed   «إتمام الاستبدال» (the owner; normally automatic)
 *   any open request           «إلغاء الطلب…» with the reason the customer reads
 *
 * An assistant sees no money button (the server refuses them anyway: FINANCIAL_SCOPE_REQUIRED). A
 * unit received with no serial on record, or over a mismatch, is approved by the owner with a
 * reason. A press stays busy until the server answers (no second tap). Nothing here decides money.
 */
import React, { useId, useState } from 'react';
import { Ban, CheckCircle2, PackageCheck, PencilLine, ScanLine, ShieldAlert, Undo2, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { Button, IconButton } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { toast } from '../ui/Toast';
import { ConfirmAction, useBackClose } from '../adminKit';
import { withFee } from '../tradeIn/model';
import { useA } from './useA';
import { ownerReviewOfView, type AdminRequestView } from './types';

/** What the customer's offer stands at now: an open counter-offer below the offer, else the offer. */
export function referenceOf(req: Pick<AdminRequestView, 'status' | 'offer' | 'estimated_iqd' | 'value_proposal'>): number | null {
  const offer = req.offer?.offer_iqd ?? req.estimated_iqd ?? null;
  if (req.status === 'value_changed' && req.value_proposal && offer !== null) return Math.min(offer, req.value_proposal.value_iqd);
  return offer;
}

type SheetKind = '' | 'approve' | 'counter' | 'cancel';

export default function ValuePanel({
  req,
  money0,
  ownerScope,
  canIntake,
  onIntake,
  onDone,
}: {
  req: AdminRequestView;
  money0: boolean;
  ownerScope: boolean;
  canIntake: boolean;
  onIntake: () => void;
  onDone: (r: AdminRequestView) => void;
}) {
  const { a, money, fail } = useA();
  const [sheet, setSheet] = useState<SheetKind>('');

  const ceiling = req.ceiling_iqd ?? null;
  const reference = referenceOf(req);
  const canValue = !!req.intake && (req.status === 'under_review' || req.status === 'value_changed' || req.status === 'submitted');
  const serialNeedsOwner = req.intake?.serial_match === 'unrecorded' || req.intake?.serial_match === 'mismatch';
  const approveProposes = ceiling !== null && reference !== null && ceiling < reference;
  const canApprove = canValue && money0 && ceiling !== null && (!serialNeedsOwner || ownerScope);
  // The owner's completion: the queue's «بانتظار مراجعة المالك» definition (ownerReviewOf), not a copy of it.
  const deliveredNotDone = ownerReviewOfView(req) === 'complete';

  const post = async (path: string, body: Record<string, unknown>, done: string) => {
    const d = await api.post<{ request: AdminRequestView }>(`/api/admin/trade-in/requests/${encodeURIComponent(req.id)}/${path}`, body);
    onDone(d.request);
    toast.success(done);
  };

  let primary: React.ReactNode = null;
  if (canIntake) {
    primary = (
      <Button variant="primary" className="adm-primary" icon={<ScanLine aria-hidden="true" />} onClick={onIntake} data-act="intake">
        {a('intake')}
      </Button>
    );
  } else if (canApprove) {
    primary = (
      <Button variant="primary" className="adm-primary" icon={<CheckCircle2 aria-hidden="true" />} onClick={() => setSheet('approve')} data-act="approve" data-proposes={approveProposes || undefined}>
        {approveProposes ? a('approve.proposeX', { x: money(ceiling) }) : a('approveX', { x: money(ceiling) })}
      </Button>
    );
  } else if (req.stage === 'device_to_collect') {
    primary = (
      <ConfirmAction
        title={a('returned.q')}
        consequence={a('returned.why')}
        confirmLabel={a('act.returned')}
        errorText={(e) => fail(e)}
        onConfirm={() => post('device-returned', {}, a('done.returned'))}
      >
        {(open) => (
          <Button variant="primary" className="adm-primary" icon={<Undo2 aria-hidden="true" />} onClick={open} data-act="device-returned">
            {a('act.returned')}
          </Button>
        )}
      </ConfirmAction>
    );
  } else if (ownerScope && deliveredNotDone) {
    primary = (
      <ConfirmAction
        title={a('complete.q')}
        consequence={a('complete.why')}
        confirmLabel={a('act.complete')}
        errorText={(e) => fail(e)}
        onConfirm={() => post('complete', {}, a('done.complete'))}
      >
        {(open) => (
          <Button variant="primary" className="adm-primary" icon={<PackageCheck aria-hidden="true" />} onClick={open} data-act="complete" title={a('act.completeHint')}>
            {a('act.complete')}
          </Button>
        )}
      </ConfirmAction>
    );
  }

  const counter =
    canValue && money0 ? (
      <Button variant="secondary" icon={<PencilLine aria-hidden="true" />} onClick={() => setSheet('counter')} data-act="value">
        {a('counter.open')}
      </Button>
    ) : null;
  const cancel = req.can.cancel ? (
    <Button variant="ghost" className="adm-ti-danger" icon={<Ban aria-hidden="true" />} onClick={() => setSheet('cancel')} data-act="cancel">
      {a('act.cancel')}
    </Button>
  ) : null;

  if (!primary && !counter && !cancel) return null;
  return (
    <div className="adm-ti-bar" data-decision-bar>
      {cancel}
      {counter}
      {primary}
      {sheet === 'approve' ? (
        <ApproveSheet req={req} ceiling={ceiling ?? 0} reference={reference} proposes={approveProposes} ownerScope={ownerScope} serialNeedsOwner={serialNeedsOwner} onClose={() => setSheet('')} post={post} />
      ) : null}
      {sheet === 'counter' ? <CounterSheet req={req} ceiling={ceiling} reference={reference} ownerScope={ownerScope} serialNeedsOwner={serialNeedsOwner} onClose={() => setSheet('')} post={post} /> : null}
      {sheet === 'cancel' ? <CancelSheet req={req} onClose={() => setSheet('')} post={post} /> : null}
    </div>
  );
}

type Post = (path: string, body: Record<string, unknown>, done: string) => Promise<void>;

/** A decision's sheet: its title, what will happen, the fields, and the one button that does it. */
function DecisionSheet({ title, onClose, dirty, children, footer, testId }: { title: string; onClose: () => void; dirty?: boolean; children: React.ReactNode; footer: React.ReactNode; testId: string }) {
  const { a } = useA();
  const titleId = useId();
  useBackClose(true, onClose);
  return (
    <Sheet
      open
      onClose={onClose}
      labelledBy={titleId}
      dragHandle
      dirty={dirty}
      panelClassName="w-full sm:max-w-xl max-h-[92dvh]"
      header={
        <div className="adm-ti-sheet-h">
          <h2 id={titleId}>{title}</h2>
          <IconButton label={a('close')} icon={<X aria-hidden="true" />} onClick={onClose} />
        </div>
      }
      footer={<div className="adm-ti-sheet-f">{footer}</div>}
    >
      <div className="adm-ti-sheet" data-decision-sheet={testId}>
        {children}
      </div>
    </Sheet>
  );
}

/** «If the customer takes X»: the credit, what they still pay, the fee taken off. */
function CustomerSums({ req, value }: { req: AdminRequestView; value: number }) {
  const { a, money } = useA();
  const target = req.target?.price_iqd ?? null;
  if (target === null) return null;
  const fee = req.pickup_fee_iqd ?? 0;
  const s = withFee(target, value, fee);
  return (
    <dl className="adm-ti-sums" data-customer-sums>
      <div>
        <dt>{a('sum.credit')}</dt>
        <dd>
          <bdi dir="ltr" className="adm-num">
            {money(s.credit)}
          </bdi>
        </dd>
      </div>
      <div>
        <dt>{a('sum.pays')}</dt>
        <dd>
          <bdi dir="ltr" className="adm-num">
            {money(s.pay)}
          </bdi>
        </dd>
      </div>
      {fee ? (
        <div>
          <dt>{a('p.pickupFee')}</dt>
          <dd>
            <bdi dir="ltr" className="adm-num">
              −{money(fee)}
            </bdi>
          </dd>
        </div>
      ) : null}
      {s.excess ? (
        <div>
          <dt>{a('sum.excess')}</dt>
          <dd>
            <bdi dir="ltr" className="adm-num">
              {money(s.excess)}
            </bdi>
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

function ApproveSheet({
  req,
  ceiling,
  reference,
  proposes,
  ownerScope,
  serialNeedsOwner,
  onClose,
  post,
}: {
  req: AdminRequestView;
  ceiling: number;
  reference: number | null;
  proposes: boolean;
  ownerScope: boolean;
  serialNeedsOwner: boolean;
  onClose: () => void;
  post: Post;
}) {
  const { a, money, fail } = useA();
  const [reason, setReason] = useState('');
  const [ownerReason, setOwnerReason] = useState('');
  const [error, setError] = useState('');
  const needOwnerReason = serialNeedsOwner && ownerScope;
  const blocked = needOwnerReason && ownerReason.trim().length < 5;
  const go = async () => {
    setError('');
    try {
      await post(
        'approve',
        { ...(proposes && reason.trim() ? { reason: reason.trim() } : {}), ...(needOwnerReason ? { owner_reason: ownerReason.trim() } : {}) },
        proposes ? a('done.proposal', { x: money(ceiling) }) : a('done.approve', { x: money(ceiling) })
      );
      onClose();
    } catch (e) {
      setError(fail(e));
    }
  };
  return (
    <DecisionSheet
      testId="approve"
      title={proposes ? a('approve.proposeQ', { x: money(ceiling) }) : a('approve.q', { x: money(ceiling) })}
      onClose={onClose}
      dirty={!!reason.trim() || !!ownerReason.trim()}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {a('back')}
          </Button>
          <Button variant="primary" className="adm-primary" disabled={blocked} onClick={go} data-confirm-approve>
            {proposes ? a('approve.proposeX', { x: money(ceiling) }) : a('approveX', { x: money(ceiling) })}
          </Button>
        </>
      }
    >
      <div className="adm-ti-outcome" data-proposes={proposes || undefined}>
        <p>{proposes ? a('approve.proposeWhy', { x: money(ceiling), o: money(reference) }) : a('approve.why', { x: money(ceiling) })}</p>
        <p className="adm-muted adm-small">{proposes ? a('approve.ifAccepts') : a('approve.customerGets')}</p>
        <CustomerSums req={req} value={ceiling} />
      </div>
      {proposes ? (
        <label className="adm-ti-field">
          <span>{a('reasonCustomer')}</span>
          <textarea className="lv-input" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={a('approve.reasonHint')} data-value-reason />
        </label>
      ) : null}
      {serialNeedsOwner ? (
        <div className="adm-ti-warn">
          <ShieldAlert aria-hidden="true" />
          <p>{a('value.ownerSerial')}</p>
        </div>
      ) : null}
      {needOwnerReason ? (
        <label className="adm-ti-field" data-owner-reason>
          <span>{a('value.ownerReason')}</span>
          <input className="lv-input" maxLength={500} value={ownerReason} onChange={(e) => setOwnerReason(e.target.value)} />
          <small className="adm-muted">{a('min5')}</small>
        </label>
      ) : null}
      {error ? (
        <p className="adm-ti-err" role="alert">
          {error}
        </p>
      ) : null}
    </DecisionSheet>
  );
}

function CounterSheet({
  req,
  ceiling,
  reference,
  ownerScope,
  serialNeedsOwner,
  onClose,
  post,
}: {
  req: AdminRequestView;
  ceiling: number | null;
  reference: number | null;
  ownerScope: boolean;
  serialNeedsOwner: boolean;
  onClose: () => void;
  post: Post;
}) {
  const { a, money, fail } = useA();
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [ownerReason, setOwnerReason] = useState('');
  const [ack, setAck] = useState(false);
  const [needAck, setNeedAck] = useState(false);
  const [error, setError] = useState('');
  const proposed = Number(value.replace(/[^0-9]/g, '')) || 0;
  const above = ceiling !== null && proposed > ceiling;
  const ownerOnly = above || serialNeedsOwner;
  const ownerReasonOk = ownerReason.trim().length >= 5;
  const blocked = proposed <= 0 || (ownerOnly && (!ownerScope || !ownerReasonOk)) || (needAck && !ack);

  const send = async () => {
    setError('');
    try {
      await post(
        'value',
        {
          value_iqd: proposed,
          reason: reason.trim(),
          ...(ownerOnly ? { owner_reason: ownerReason.trim() } : {}),
          ...(above && ack ? { ack_below_margin: true } : {}),
        },
        a('done.counter', { x: money(proposed) })
      );
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TRADE_IN_MARGIN_ACK_REQUIRED') {
        setNeedAck(true);
        setAck(false);
        setStep('form');
      }
      setError(fail(e));
    }
  };

  return (
    <DecisionSheet
      testId="counter"
      title={a('counter.title')}
      onClose={onClose}
      dirty={!!value || !!reason.trim() || !!ownerReason.trim()}
      footer={
        step === 'form' ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              {a('back')}
            </Button>
            <Button variant="primary" className="adm-primary" disabled={blocked} onClick={() => setStep('confirm')} data-counter-review>
              {a('counter.review')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setStep('form')}>
              {a('counter.edit')}
            </Button>
            <Button variant="primary" className="adm-primary" disabled={blocked} onClick={send} data-send-value>
              {a('counter.send', { x: money(proposed) })}
            </Button>
          </>
        )
      }
    >
      {step === 'form' ? (
        <div className="adm-stack" data-value-form>
          <p className="adm-muted adm-small">{a('counter.hint', { c: money(ceiling), o: money(reference) })}</p>
          <label className="adm-ti-field">
            <span>{a('value.amount')}</span>
            <input
              className="lv-input adm-num"
              inputMode="numeric"
              dir="ltr"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[^0-9]/g, ''))}
              data-value-input
            />
          </label>
          <label className="adm-ti-field">
            <span>{a('reasonCustomer')}</span>
            <textarea className="lv-input" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-value-reason />
          </label>
          {above ? (
            ownerScope ? (
              <div className="adm-ti-warn" data-above-ceiling>
                <ShieldAlert aria-hidden="true" />
                <p>{a('counter.aboveOwner', { d: money(proposed - (ceiling ?? 0)) })}</p>
              </div>
            ) : (
              <div className="adm-ti-warn" role="status" data-above-ceiling>
                <ShieldAlert aria-hidden="true" />
                <p>{a('value.aboveNeedsOwner')}</p>
              </div>
            )
          ) : null}
          {serialNeedsOwner && !above ? (
            <div className="adm-ti-warn">
              <ShieldAlert aria-hidden="true" />
              <p>{a('value.ownerSerial')}</p>
            </div>
          ) : null}
          {ownerOnly && ownerScope ? (
            <label className="adm-ti-field" data-owner-reason>
              <span>{above ? a('overrideReason') : a('value.ownerReason')}</span>
              <input className="lv-input" maxLength={500} value={ownerReason} onChange={(e) => setOwnerReason(e.target.value)} />
              <small className="adm-muted">{a('min5')}</small>
            </label>
          ) : null}
          {above && ownerScope ? (
            <label className="adm-ti-check" data-ack>
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span>{a('ackLoss')}</span>
            </label>
          ) : null}
          {proposed > 0 ? <CustomerSums req={req} value={proposed} /> : null}
        </div>
      ) : (
        <div className="adm-ti-outcome" data-counter-confirm>
          <p>{a('counter.confirm', { x: money(proposed), o: money(reference) })}</p>
          {reason.trim() ? <p className="adm-ti-quote">«{reason.trim()}»</p> : <p className="adm-muted adm-small">{a('counter.noReason')}</p>}
          <p className="adm-muted adm-small">{a('approve.ifAccepts')}</p>
          <CustomerSums req={req} value={proposed} />
          <p className="adm-muted adm-small">{a('counter.ifDeclines')}</p>
          {above ? <p className="adm-ti-warn-text">{a('counter.aboveOwner', { d: money(proposed - (ceiling ?? 0)) })}</p> : null}
        </div>
      )}
      {error ? (
        <p className="adm-ti-err" role="alert">
          {error}
        </p>
      ) : null}
    </DecisionSheet>
  );
}

function CancelSheet({ req, onClose, post }: { req: AdminRequestView; onClose: () => void; post: Post }) {
  const { a, fail } = useA();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const go = async () => {
    setError('');
    try {
      await post('cancel', { reason: reason.trim() }, a('done.cancel'));
      onClose();
    } catch (e) {
      setError(fail(e));
    }
  };
  return (
    <DecisionSheet
      testId="cancel"
      title={a('cancel.q')}
      onClose={onClose}
      dirty={!!reason.trim()}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {a('back')}
          </Button>
          <Button variant="danger" disabled={reason.trim().length < 3} onClick={go} data-confirm-cancel>
            {a('act.confirmCancel')}
          </Button>
        </>
      }
    >
      <div className="adm-ti-outcome" data-danger>
        <p>{req.intake ? a('cancel.whyReceived') : a('cancel.why')}</p>
      </div>
      <label className="adm-ti-field">
        <span>{a('reasonCustomer')}</span>
        <textarea className="lv-input" rows={3} maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} data-cancel-reason />
        <small className="adm-muted">{a('min3')}</small>
      </label>
      {error ? (
        <p className="adm-ti-err" role="alert">
          {error}
        </p>
      ) : null}
    </DecisionSheet>
  );
}
