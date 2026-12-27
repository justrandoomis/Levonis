import React, { useEffect, useId, useRef, useState } from 'react';
import { Calculator, ChevronDown } from 'lucide-react';
import { MAX_HOURS, familyCountsHours, parseOperatingHours } from '../../../packages/pricing/src/tradeIn';
import { api } from '../../lib/api';
import { Button } from '../ui/Button';
import { Money } from '../ui/Money';
import { ErrorLine, useErrText } from './parts';
import { useT } from './useT';
import type { EligibleUnit } from './model';

type MeterScope = 'whole' | 'printer_only';
type EstimateSource = { request_id: string } | { order_item_id: string; unit_index: number; scope: MeterScope };
type Estimate = { hours: number; offer_iqd: number | null; now_price_iqd: number | null; basis_iqd?: number | null; no_offer_reason: string | null };

// Never let presentation rounding turn a malformed server amount into a quote.
export function validEstimate(estimate: Estimate | undefined, hours: number) {
  const amount = (n: number | null) => n === null || (Number.isSafeInteger(n) && n > 0);
  return estimate?.hours === hours && amount(estimate.offer_iqd) && amount(estimate.now_price_iqd) &&
    (estimate.basis_iqd === undefined || amount(estimate.basis_iqd));
}

export function meterScopes(unit: EligibleUnit): MeterScope[] {
  if (unit.can_estimate_hours === false || !unit.available || unit.in_shop || !familyCountsHours(unit.family)) return [];
  return (['whole', 'printer_only'] as const).filter((scope) =>
    unit.scopes.some((s) => s.scope === scope && s.available && s.components.some((c) => c.role === 'device' && familyCountsHours(c.family)))
  );
}

export function NewPriceReference({ iqd, basis }: { iqd?: number | null; basis?: number | null }) {
  const { t } = useT();
  if (iqd == null && basis == null) return null;
  return (
    <div className="mt-2 text-[12.5px] leading-5 text-text-secondary">
      {iqd != null ? (
        <p data-estimate-reference={iqd}>
          {t('quick.reference')} <Money iqd={iqd} className="font-semibold" />
        </p>
      ) : null}
      {basis != null ? (
        <>
          <p data-estimate-basis={basis}>
            {t('quick.basis')} <Money iqd={basis} className="font-bold text-text-primary" />
          </p>
          <p className="text-[12px] text-text-muted">{t('quick.basisHint')}</p>
        </>
      ) : null}
    </div>
  );
}

export function EstimateResult({ estimate }: { estimate: Estimate }) {
  const { t } = useT();
  return (
    <div className="lv-well rounded-md p-3 text-start">
      {estimate.offer_iqd === null ? (
        <p className="text-[13px] font-semibold text-text-primary" data-estimate-none>
          {t(estimate.no_offer_reason === 'no_price_today' ? 'quick.noPrice' : estimate.no_offer_reason === 'scope_unavailable' ? 'reason.scope' : 'quick.none')}
        </p>
      ) : (
        <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px] font-semibold text-text-secondary">
          {t('quick.credit', { n: estimate.hours })}
          <strong className="text-lg font-black text-text-primary" data-estimate-iqd={estimate.offer_iqd}>
            <Money iqd={estimate.offer_iqd} />
          </strong>
        </p>
      )}
      <NewPriceReference iqd={estimate.now_price_iqd} basis={estimate.basis_iqd} />
      {estimate.offer_iqd !== null ? <p className="mt-2 text-[12px] leading-5 text-text-muted">{t('quick.assumes')}</p> : null}
    </div>
  );
}

type EstimateProps = { source: EstimateSource; hours: number | null };

/** Each meter reading and scope owns its result, including when typing A → B → A. */
export function HoursEstimate({ source, hours }: EstimateProps) {
  return <EstimateAction key={JSON.stringify([source, hours])} source={source} hours={hours} />;
}

function EstimateAction({ source, hours }: EstimateProps) {
  const { t } = useT();
  const errText = useErrText();
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const ask = async () => {
    if (hours === null) return;
    const call = new AbortController();
    controller.current = call;
    setError('');
    setEstimate(null);
    try {
      const response = await api.post<{ success: true; estimate: Estimate }>('/api/trade-in/hours-estimate', { ...source, hours }, { signal: call.signal });
      if (call.signal.aborted) return;
      if (!response.success || !validEstimate(response.estimate, hours)) {
        setError(t('quick.error'));
        return;
      }
      setEstimate(response.estimate);
    } catch (e) {
      if (!call.signal.aborted) setError(errText(e, t('quick.error')));
    }
  };

  return (
    <>
      <Button size="sm" variant="secondary" block={'request_id' in source} disabled={hours === null} onClick={ask} loadingLabel={t('quick.loading')} data-estimate-submit>
        {t(error ? 'retry' : 'request_id' in source ? 'quick.draft' : 'quick.ask')}
      </Button>
      <div className={error || estimate ? 'w-full' : 'sr-only'} aria-live="polite" aria-atomic="true">
        {error ? <div data-estimate-error><ErrorLine>{error}</ErrorLine></div> : null}
        {estimate ? <EstimateResult estimate={estimate} /> : null}
      </div>
    </>
  );
}

/** An optional estimate alongside the device button. No draft, photos or reservation. */
export function DeviceHoursEstimate({ unit }: { unit: EligibleUnit }) {
  const { t } = useT();
  const id = useId();
  const [raw, setRaw] = useState('');
  const [chosen, setChosen] = useState<MeterScope>('whole');
  const scopes = meterScopes(unit);
  if (!scopes.length) return null;
  const scope = scopes.includes(chosen) ? chosen : scopes[0];
  const hours = parseOperatingHours(raw);
  const invalid = !!raw.trim() && hours === null;
  return (
    <details className="group px-2" data-estimate-unit={unit.key}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-[13px] font-bold text-gold">
        <Calculator className="h-4 w-4 shrink-0" aria-hidden />
        {t('quick.open')}
        <span className="sr-only">{unit.name}</span>
        <ChevronDown className="ms-auto h-4 w-4 shrink-0 group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-2 pb-3">
        <p className="text-[12.5px] text-text-secondary">{t('quick.before')}</p>
        {scopes.length > 1 ? (
          <select className="lv-input text-[13px]" aria-label={t('scope.q')} value={scope} onChange={(e) => setChosen(e.target.value as MeterScope)} data-estimate-scope>
            {scopes.map((s) => <option key={s} value={s}>{t(s === 'whole' ? 'scope.whole' : 'scope.printer')}</option>)}
          </select>
        ) : unit.is_combo ? (
          <p className="text-[13px] font-semibold text-text-primary">{t(scope === 'whole' ? 'scope.whole' : 'scope.printer')}</p>
        ) : null}
        <label className="block text-[13px] font-semibold text-text-primary" htmlFor={id}>{t('quick.hours')}</label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id={id}
            type="text"
            dir="ltr"
            className="lv-input min-w-0 flex-1 font-bold tabular-nums"
            inputMode="numeric"
            autoComplete="off"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : undefined}
            placeholder="0"
            data-estimate-hours
          />
          <HoursEstimate source={{ order_item_id: unit.order_item_id, unit_index: unit.unit_index, scope }} hours={hours} />
        </div>
        {invalid ? <ErrorLine id={`${id}-error`}>{t('quick.invalid', { max: MAX_HOURS })}</ErrorLine> : null}
      </div>
    </details>
  );
}
