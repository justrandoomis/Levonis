/**
 * «لماذا هذا السعر؟» — WHY THIS PRICE (owner, 2026-11-26; DECISIONS row 369). What each group of
 * the customer's answers moved the offer by (the server prices the offer with that group at its
 * neutral answer and reports the difference), the AI look's own words and the issues it saw, or
 * — when the look did not run or was not sure — that the price is confirmed at inspection.
 * Rendered on the offer screen and on the sent request; it lives in the trade-in chunk only.
 */
import React from 'react';
import { Sparkles } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { Money } from '../ui/Money';
import { useT } from './useT';
import { aiReasonText, type OfferWhy, type WhyLine } from './model';
import type { CopyKey } from './copy';

const LABEL: Record<WhyLine['group'], CopyKey> = {
  base: 'why.base',
  notes: 'why.notes',
  repairs: 'why.repairs',
  age: 'why.age',
  hours: 'why.hours',
  condition: 'why.condition',
  faults: 'why.faults',
  accessories: 'why.accessories',
  warranty: 'why.warranty',
  ai: 'why.ai',
};

export default function WhyPrice({ why }: { why: OfferWhy | null | undefined }) {
  const { t } = useT();
  const { lang } = useLanguage();
  if (!why) return null;
  // Historical requests retain their original independent comparisons.
  const sequential = why.items[0]?.group === 'base';
  const ai = why.ai;
  // The reader's own language only (a look before 2026-12-15 has no Sorani: a ckb reader sees none).
  const reason = ai ? aiReasonText(ai, lang, 'none') : '';
  return (
    <details className="lv-surface group p-4" data-why-price>
      <summary className="cursor-pointer text-[14px] font-bold text-text-primary">{t('why.title')}</summary>
      <p className="mt-2 text-[12.5px] leading-5 text-text-secondary">{t(sequential ? 'why.running' : 'why.intro')}</p>
      <dl className="mt-2 divide-y divide-border-subtle text-[13px]">
        {why.items.map((l) => (
          <div key={l.group} className="flex items-baseline justify-between gap-3 py-2" data-why={l.group}>
            <dt className="min-w-0 text-text-secondary">
              {t(sequential && l.group === 'faults' ? 'why.faultsOnly' : LABEL[l.group], { n: l.value ?? 0 })}
              {l.group === 'hours' && l.last_hour_iqd != null && l.last_hour_iqd > 0 ? (
                <span className="mt-1 block text-[12px] font-semibold text-text-secondary" data-last-hour>
                  {t('why.lastHour')} <Money iqd={-l.last_hour_iqd} signed />
                </span>
              ) : null}
            </dt>
            <dd className={`shrink-0 tabular-nums ${l.group !== 'base' && l.delta_iqd > 0 ? 'text-success' : 'text-text-primary'}`}>
              {l.delta_iqd === 0 && l.group !== 'base' ? t('why.none') : <Money iqd={l.delta_iqd} signed={l.group !== 'base'} />}
            </dd>
          </div>
        ))}
        {sequential ? (
          <div className="flex items-baseline justify-between gap-3 pt-3 font-bold text-text-primary">
            <dt>{t('why.total')}</dt>
            <dd><Money iqd={why.items.reduce((sum, item) => sum + item.delta_iqd, 0)} /></dd>
          </div>
        ) : null}
      </dl>
      {ai ? (
        <div className="mt-3 rounded-xl bg-surface p-3" data-why-ai>
          <p className="flex items-center gap-1.5 text-[12.5px] font-bold text-text-primary">
            <Sparkles className="h-4 w-4 shrink-0" aria-hidden />
            {t('why.aiChecked')}
          </p>
          {reason ? <p className="mt-1 text-[12.5px] leading-5 text-text-secondary">{reason}</p> : null}
          {ai.issues.length ? (
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {ai.issues.map((i) => (
                <li key={i.code} className="rounded-full border border-border-subtle px-2 py-0.5 text-[11.5px] text-text-secondary">
                  {lang === 'en' ? i.en : lang === 'ckb' ? i.ckb : i.ar}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : why.ai_status === 'off' ? null : (
        <p className="mt-3 text-[12px] leading-5 text-text-muted" data-why-ai-status={why.ai_status}>
          {t(why.ai_status === 'waiting_photos' ? 'why.aiPending' : 'why.confirm')}
        </p>
      )}
    </details>
  );
}
