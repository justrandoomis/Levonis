/**
 * THE ONE CONFIRM STEP FOR EVERY ROLE, INVESTOR AND MEMBERSHIP CHANGE on the
 * users screen (owner decision 2026-12-14): it names WHO, shows each value
 * BEFORE → AFTER, says what will happen, and will not go on without a reason
 * of five characters or more — the reason goes into the audit row.
 *
 * The work runs INSIDE the window: the confirm button spins and refuses a
 * second press (a ref guards the tap that lands before React re-renders), and
 * a refusal keeps the window open with the reason in the admin's language
 * (`refusalWords`), never closing on a lie. Escape and Back close it only
 * while nothing is running; the scrim does not (a half-typed reason is work).
 * The panel scrolls itself, so on a small phone the buttons stay reachable.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Overlay } from '../ui/Overlay';
import { Button } from '../ui/Button';
import { useLanguage } from '../../LanguageContext';
import { useMemberWords } from './words';

export interface ChangeRow {
  label: string;
  before: React.ReactNode;
  after: React.ReactNode;
}

export const REASON_MIN = 5;

export function ChangeConfirm({
  open,
  title,
  who,
  rows,
  consequence,
  confirmLabel,
  destructive = false,
  onConfirm,
  onClose,
  testId,
}: {
  open: boolean;
  title: string;
  /** The account, as the admin will recognise it: name · email. */
  who: React.ReactNode;
  rows: ChangeRow[];
  consequence?: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Runs the change with the typed reason; a rejection keeps the window open. */
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
  testId?: string;
}) {
  const { loc } = useLanguage();
  const w = useMemberWords();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError(null);
    setBusy(false);
    running.current = false;
  }, [open]);

  const ok = reason.trim().length >= REASON_MIN;
  const close = () => {
    if (!running.current) onClose();
  };

  const run = async () => {
    if (running.current || !ok) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      running.current = false;
      onClose();
    } catch (err) {
      setError(w.error(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Overlay
      open={open}
      onClose={close}
      mode="modal"
      labelledBy={`${id}-t`}
      describedBy={`${id}-d`}
      dismissOnScrim={false}
      dirty={reason.trim().length > 0}
      testId={testId ?? 'admin-user-change'}
      panelClassName="adm-users-dialog w-full max-w-md max-h-[90dvh] overflow-y-auto"
    >
      <div className="adm-users-confirm" data-change-confirm>
        <h2 id={`${id}-t`} className="adm-users-confirm-t">
          {title}
        </h2>
        <p className="adm-users-who" dir="auto">
          {who}
        </p>
        <dl className="adm-users-diff" id={`${id}-d`}>
          {rows.map((r) => (
            <div key={r.label} className="adm-users-diff-row">
              <dt>{r.label}</dt>
              <dd>
                <span className="adm-users-before">{r.before}</span>
                {/* One arrow, turned by the sheet in RTL (users.css): reading order, not language. */}
                <ArrowRight size={14} className="adm-users-arrow" aria-label={loc('يصبح', 'becomes', 'دەبێتە')} />
                <strong className="adm-users-after">{r.after}</strong>
              </dd>
            </div>
          ))}
        </dl>
        {consequence != null && <p className="adm-users-consequence">{consequence}</p>}
        <label htmlFor={`${id}-r`} className="adm-users-reason-l">
          {loc('السبب (إلزامي، يُحفظ في سجل التدقيق)', 'Reason (required, kept in the audit log)', 'هۆکار (پێویستە، لە تۆماری وردبینیدا دەمێنێتەوە)')}
        </label>
        <textarea
          id={`${id}-r`}
          className="lv-input adm-users-reason"
          dir="auto"
          rows={2}
          maxLength={300}
          value={reason}
          disabled={busy}
          aria-invalid={reason.length > 0 && !ok ? true : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
        {reason.length > 0 && !ok && (
          <p className="adm-users-hint">
            {loc('اكتب سببًا من 5 أحرف على الأقل.', 'Write a reason of at least 5 characters.', 'هۆکارێک بنووسە کە لانیکەم 5 پیت بێت.')}
          </p>
        )}
        {error && (
          <p role="alert" className="lv-alert lv-alert-danger adm-users-err">
            {error}
          </p>
        )}
        <div className="adm-users-confirm-a">
          <Button variant="ghost" onClick={close} disabled={busy}>
            {loc('رجوع', 'Back', 'گەڕانەوە')}
          </Button>
          <Button
            variant={destructive ? 'danger' : 'primary'}
            className={destructive ? undefined : 'adm-primary'}
            disabled={!ok}
            loading={busy}
            onClick={() => void run()}
            data-confirm-change
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
