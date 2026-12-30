import {
  availablePaymentPlans, communityPayment, type CommunityPaymentOptions,
} from '@levonis/contracts/communityPayment';
import { useLanguage } from '../../../LanguageContext';
import { MerchantPaymentChoices } from '../../community/requests/PaymentChoice';
import { planLabel } from '../../community/requests/PaymentTerms';
import { Money } from '../../ui/Money';

/** A product gets its shipping price in checkout. A quote already includes it. */
export default function PaymentPlanField({ options, onChange, price, deliveryIqd, disabled }: {
  options: CommunityPaymentOptions;
  onChange: (options: CommunityPaymentOptions) => void;
  price: number;
  deliveryIqd?: number;
  disabled?: boolean;
}) {
  const { lang, loc } = useLanguage();
  const total = price + (deliveryIqd ?? 0);
  const valid = Number.isSafeInteger(price) && price > 0 && Number.isSafeInteger(total) && total >= price;
  const plans = valid ? availablePaymentPlans(options, total, deliveryIqd ?? 0) : [];
  return (
    <div className="space-y-2" data-chat-payment-plan>
      <MerchantPaymentChoices options={options} onChange={onChange} total={valid ? total : null}
        deliveryIqd={deliveryIqd} disabled={disabled} />
      {deliveryIqd === undefined && <p className="text-xs leading-relaxed text-text-secondary">{loc(
        'يختار الزبون طريقة الدفع في السلة. الأرقام تقديرية قبل إضافة أجرة التوصيل والخصومات.',
        'The buyer chooses at checkout. Estimates exclude delivery and discounts.',
        'کڕیار لە سەبەتەدا هەڵدەبژێرێت. ژمارەکان پێش کرێی گەیاندن و داشکاندنن.'
      )}</p>}
      {valid && (
        <details className="rounded-xl bg-surface-raised px-3 py-2 text-xs leading-relaxed">
          <summary className="cursor-pointer font-semibold">
            {loc('الإجمالي', 'Total', 'کۆی گشتی')} <Money iqd={total} /> · {loc('معاينة الدفعات والعمولة', 'Preview payments and fees', 'پێشبینی پارەدان و کرێ')}
          </summary>
          {plans.map((plan) => {
            const { paidIqd, feeIqd, netIqd } = communityPayment(total, plan, undefined, { fixedIqd: options.fixed_iqd, deliveryIqd });
            return (
              <div key={plan} className="mt-2 border-t border-border-subtle pt-2">
                <p className="font-semibold">{planLabel(plan, lang === 'en' || lang === 'ckb' ? lang : 'ar')}</p>
                {loc('داخل ليفو', 'On Levo', 'لە لیڤۆ')} <Money iqd={paidIqd} /> · {loc('العمولة', 'Fee', 'کرێ')} <Money iqd={feeIqd} />
                <p>{loc('صافي التحويل أو الاسترداد', 'Net payout or refund', 'بڕی گواستنەوە یان گەڕاندنەوە')} <Money iqd={netIqd} /></p>
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}
