import { useId } from 'react';
import {
  COMMUNITY_PAYMENT_PLANS, availablePaymentPlans, communityPayment,
  type CommunityPaymentOptions, type CommunityPaymentPlan,
} from '@levonis/contracts/communityPayment';
import { useLanguage } from '../../../LanguageContext';
import { Field } from '../../ui/Field';
import { Money } from '../../ui/Money';
import { NumberInput } from '../../ui/NumberInput';
import { requestLang } from './strings';
import { Check } from 'lucide-react';
import { shortPlanLabel } from './PaymentTerms';

interface Choices {
  options: CommunityPaymentOptions;
  disabled?: boolean;
  name?: string;
}

const control = 'absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0';
function choiceClass(selected: boolean) {
  return `relative flex min-h-12 min-w-0 items-center gap-2 rounded-lg border px-2.5 py-2 text-start text-[13px] leading-snug transition-colors focus-within:ring-2 focus-within:ring-focus motion-reduce:transition-none ${
    selected ? 'border-gold bg-gold/10 text-text-primary' : 'border-text-muted/50 bg-canvas/50 text-text-secondary hover:border-text-muted'
  }`;
}

/** Delivery is unknown in a storefront until an address is selected. */
export function MerchantPaymentChoices({ options, onChange, total, deliveryIqd, disabled, name }: Choices & {
  onChange: (value: CommunityPaymentOptions) => void;
  total?: number | null;
  deliveryIqd?: number | null;
}) {
  const { lang, loc } = useLanguage();
  const L = requestLang(lang);
  const fixed = options.fixed_iqd;
  const hasFixed = options.plans.includes('fixed');
  const invalid = hasFixed && (!fixed || !Number.isSafeInteger(fixed) || fixed < 1 || fixed > 1_000_000_000 || (!!total && fixed >= total));
  const toggle = (plan: CommunityPaymentPlan) => {
    if (plan === 'full' || disabled) return;
    const selected = new Set(options.plans);
    if (selected.has(plan)) selected.delete(plan);
    else selected.add(plan);
    onChange({
      plans: COMMUNITY_PAYMENT_PLANS.filter((p) => p === 'full' || selected.has(p)),
      ...(selected.has('fixed') && fixed !== undefined ? { fixed_iqd: fixed } : {}),
    });
  };
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2" data-payment-options>
      <legend className="text-start text-sm font-bold text-text-primary">
        {loc('خيارات الدفع للزبون', 'Payment options for the buyer', 'شێوازەکانی پارەدان بۆ کڕیار')}
      </legend>
      <p className="text-start text-xs leading-relaxed text-text-secondary">{loc(
        'الدفع الكامل بالمحفظة متاح دائمًا. اختر طرقًا إضافية، ويُدفع الباقي عند الاستلام.',
        'Full payment is always available. Enable any additional options. The balance is due on receipt.',
        'پارەدانی تەواو هەمیشە بەردەستە. شێوازی زیاتر هەڵبژێرە. ماوەکە لە کاتی وەرگرتن دەدرێت.'
      )}</p>
      <div className="grid min-w-0 grid-cols-2 gap-1.5">
        {COMMUNITY_PAYMENT_PLANS.map((p) => {
          const checked = p === 'full' || options.plans.includes(p);
          const noDelivery = p === 'delivery' && deliveryIqd != null && deliveryIqd <= 0;
          return (
            <label key={p} className={choiceClass(checked) + (noDelivery && !checked ? ' opacity-60' : '')}>
              <input type="checkbox" className={control} checked={checked} name={name}
                data-payment-option={p} value={p} disabled={p === 'full' || (noDelivery && !checked)} onChange={() => toggle(p)} />
              <span aria-hidden="true" className={`grid size-4 shrink-0 place-items-center rounded border ${checked ? 'border-gold bg-gold text-canvas' : 'border-text-muted'}`}>
                {checked && <Check size={13} strokeWidth={3} />}
              </span>
              <span className="min-w-0 break-words font-medium">{shortPlanLabel(p, L)}</span>
            </label>
          );
        })}
      </div>
      {hasFixed && (
        <Field required label={loc('المبلغ المطلوب مقدمًا بالدينار', 'Advance in IQD', 'پێشەکی بە دینار')} error={invalid ? loc(
          total ? 'أدخل مبلغًا موجبًا أقل من الإجمالي.' : 'أدخل مبلغًا من ١ إلى ١٬٠٠٠٬٠٠٠٬٠٠٠ د.ع.',
          total ? 'Enter a positive advance below the total.' : 'Enter 1 to 1,000,000,000 IQD.',
          total ? 'بڕێکی ئەرێنی کەمتر لە کۆی گشتی بنووسە.' : 'لە ١ بۆ ١٬٠٠٠٬٠٠٠٬٠٠٠ دینار بنووسە.'
        ) : undefined}>
          <NumberInput kind="money" min={1} max={1_000_000_000} decimals={0} value={fixed ?? null} data-payment-fixed
            onValueChange={(amount) => onChange({ ...options, fixed_iqd: amount ?? undefined })} />
        </Field>
      )}
      {deliveryIqd != null && deliveryIqd <= 0 && <p className="text-start text-xs text-text-muted">{loc(
        'يتاح خيار التوصيل فقط عند إضافة أجرة توصيل.', 'Delivery only requires a delivery fee.', 'تەنها گەیاندن پێویستی بە کرێی گەیاندن هەیە.'
      )}</p>}
    </fieldset>
  );
}

export function BuyerPaymentChoice({ options, plan, onChange, total, deliveryIqd, disabled, name }: Choices & {
  plan: CommunityPaymentPlan;
  onChange: (value: CommunityPaymentPlan) => void;
  total: number;
  deliveryIqd: number;
}) {
  const { lang, loc } = useLanguage();
  const uid = useId();
  const plans = availablePaymentPlans(options, total, deliveryIqd);
  if (plans.length < 2 || !Number.isSafeInteger(total) || total <= 0) return null;
  return (
    <fieldset className="my-2 min-w-0 space-y-2" disabled={disabled} data-payment-choices>
      <legend className="text-start text-sm font-bold text-text-primary">{loc(
        'كم تدفع الآن من محفظة ليفو؟', 'Pay now from your Levo wallet', 'ئێستا چەند لە جزدانی لیڤۆ دەدەیت؟'
      )}</legend>
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr))' }}>
        {plans.map((p) => {
          const { paidIqd } = communityPayment(total, p, undefined, { fixedIqd: options.fixed_iqd, deliveryIqd });
          return (
            <label key={p} className={choiceClass(plan === p)}>
              <input type="radio" name={name ?? uid} value={p} checked={plan === p} data-payment-choice={p}
                className={control} onChange={() => onChange(p)} />
              <span aria-hidden="true" className={`grid size-4 shrink-0 place-items-center rounded-full border ${plan === p ? 'border-gold' : 'border-text-muted'}`}>
                {plan === p && <span className="size-2 rounded-full bg-gold" />}
              </span>
              <span className="min-w-0 break-words">
                <span className="block text-xs">{shortPlanLabel(p, requestLang(lang))}</span>
                <span className="mt-0.5 block font-bold tabular-nums text-text-primary">
                  <span className="sr-only">{loc('الآن', 'Now', 'ئێستا')} </span>
                  <Money iqd={paidIqd} />
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
