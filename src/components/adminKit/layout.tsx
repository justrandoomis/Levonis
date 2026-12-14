/**
 * The kit's frames: Panel (a bordered box with a header), Section (a titled
 * group without a box), FieldGroup + FormRow (forms), StickyActionBar (save
 * bar), ConfirmAction (a button that asks first). Flat and hairline.
 */
import React, { useId, useState } from 'react';
import { ConfirmDialog } from '../ui/ConfirmDialog';

/**
 * A bordered box. `title` draws a header row (with `actions` at its end);
 * `flush` drops the body padding (a DataView or a KeyValueList inside).
 */
export function Panel({ title, subtitle, actions, flush = false, as: Heading = 'h2', children, className = '', id }: {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  flush?: boolean;
  as?: 'h2' | 'h3';
  children: React.ReactNode;
  className?: string;
  id?: string;
}) {
  const uid = useId();
  const headingId = title ? `${uid}-h` : undefined;
  return (
    <section className={`adm-panel ${className}`} aria-labelledby={headingId} id={id}>
      {title != null && (
        <header className="adm-panel-h">
          <div className="adm-grow">
            <Heading id={headingId}>{title}</Heading>
            {subtitle != null && <p>{subtitle}</p>}
          </div>
          {actions}
        </header>
      )}
      <div className="adm-panel-b" data-flush={flush || undefined}>
        {children}
      </div>
    </section>
  );
}

/** A titled group on the canvas, no box: «Recent activity», «Settings». */
export function Section({ title, actions, as: Heading = 'h2', children, className = '' }: {
  title: React.ReactNode;
  actions?: React.ReactNode;
  as?: 'h2' | 'h3';
  children: React.ReactNode;
  className?: string;
}) {
  const uid = useId();
  return (
    <section className={`adm-section ${className}`} aria-labelledby={`${uid}-h`}>
      <header>
        <Heading id={`${uid}-h`}>{title}</Heading>
        {actions}
      </header>
      {children}
    </section>
  );
}

/** A `<fieldset>` with its legend and an optional line under it. */
export function FieldGroup({ legend, description, children, className = '' }: {
  legend: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <fieldset className={`adm-fg ${className}`}>
      <legend>{legend}</legend>
      {description != null && <p className="adm-fg-desc">{description}</p>}
      {children}
    </fieldset>
  );
}

/**
 * One form row: the label beside the control on a wide screen, above it on a
 * phone. `htmlFor` must name the control's id (or wrap a control that has
 * `aria-labelledby` pointing at `labelId`).
 */
export function FormRow({ label, htmlFor, hint, error, children, className = '' }: {
  label: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const uid = useId();
  return (
    <div className={`adm-fr ${className}`}>
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <div className="adm-fr-label" id={`${uid}-l`}>{label}</div>}
      <div className="adm-grow" role={htmlFor ? undefined : 'group'} aria-labelledby={htmlFor ? undefined : `${uid}-l`}>
        {children}
        {hint != null && !error && <p className="adm-fr-hint">{hint}</p>}
        {error != null && error !== false && <p className="adm-fr-err" role="alert">{error}</p>}
      </div>
    </div>
  );
}

/**
 * The save bar of a form or a detail: sticks to the bottom of the content
 * (above the phone's tab bar), the buttons at the inline end, an optional
 * note («تغييرات غير محفوظة») at the start. On a phone it spans the width and
 * its buttons share it.
 */
export function StickyActionBar({ note, children, className = '' }: { note?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`adm-sab ${className}`} data-sticky-actions>
      {note != null && <p className="adm-sab-note" aria-live="polite">{note}</p>}
      {children}
    </div>
  );
}

/**
 * A button that asks before it acts (ui/ConfirmDialog underneath):
 *
 *   <ConfirmAction title="حذف المراجعة؟" consequence="…" confirmLabel="حذف" destructive
 *     onConfirm={() => api.delete(...)}>
 *     {(open) => <Button variant="danger" onClick={open}>حذف</Button>}
 *   </ConfirmAction>
 *
 * `onConfirm` may return a promise: the dialog stays busy until it settles,
 * and a thrown error is shown inside it (its message) instead of closing.
 */
export function ConfirmAction({ children, onConfirm, title, consequence, confirmLabel, cancelLabel, destructive = false, errorText }: {
  children: (open: () => void) => React.ReactNode;
  onConfirm: () => unknown;
  title: React.ReactNode;
  consequence?: React.ReactNode;
  confirmLabel?: React.ReactNode;
  cancelLabel?: React.ReactNode;
  destructive?: boolean;
  /** Turns a failure into the sentence shown in the dialog. Default: the error's message. */
  errorText?: (err: unknown) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<React.ReactNode>(null);
  const run = async () => {
    setError(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (err) {
      setError(errorText ? errorText(err) : err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <>
      {children(() => {
        setError(null);
        setOpen(true);
      })}
      <ConfirmDialog
        open={open}
        title={title}
        consequence={consequence}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        destructive={destructive}
        error={error}
        onConfirm={run}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
