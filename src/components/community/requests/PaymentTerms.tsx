import { communityPayment, type CommunityPaymentOptions, type CommunityPaymentPlan } from '@levonis/contracts/communityPayment';
import { useLanguage } from '../../../LanguageContext';
import { Money } from '../../ui/Money';
import type { RequestLang } from './strings';

const labels = {
  ar: { full: 'كامل المبلغ من محفظة ليفو', half: 'نصف المبلغ', quarter: 'ربع المبلغ', fixed: 'مبلغ محدد', direct: 'الدفع عند الاستلام', delivery: 'التوصيل فقط' },
  en: { full: 'Full amount from Levo wallet', half: 'Half upfront', quarter: 'Quarter upfront', fixed: 'Fixed advance', direct: 'Pay on receipt', delivery: 'Delivery only' },
  ckb: { full: 'هەموو بڕەکە لە جزدانی لیڤۆ', half: 'نیوەی بڕەکە', quarter: 'چارەکی بڕەکە', fixed: 'پێشەکی دیاریکراو', direct: 'پارەدان لە کاتی وەرگرتن', delivery: 'تەنها گەیاندن' },
};

export function planLabel(plan: CommunityPaymentPlan = 'full', lang: RequestLang) {
  return labels[lang][plan];
}

/** Compact captions for small selectors. The receipt names the wallet explicitly. */
export function shortPlanLabel(plan: CommunityPaymentPlan, lang: RequestLang) {
  if (plan === 'full') return { ar: 'كامل المبلغ', en: 'Full amount', ckb: 'هەموو بڕەکە' }[lang];
  if (plan === 'direct') return { ar: 'عند الاستلام', en: 'On receipt', ckb: 'لە کاتی وەرگرتن' }[lang];
  return planLabel(plan, lang);
}

export function paymentSummary(plans: CommunityPaymentPlan[], lang: RequestLang) {
  const n = plans.length;
  if (n < 2) return planLabel(plans[0], lang);
  if (lang === 'en') return `${n} payment options`;
  if (lang === 'ckb') return `${n} شێوازی پارەدان`;
  return n === 2 ? 'طريقتان للدفع' : `${n} طرق للدفع`;
}

export default function PaymentTerms({ plan = 'full', total, explain = false, options, deliveryIqd, paid }: {
  options?: CommunityPaymentOptions;
  deliveryIqd?: number;
  paid?: number;
  plan?: CommunityPaymentPlan;
  total: number | null;
  explain?: boolean;
}) {
  const { loc } = useLanguage();
  if (total === null || !Number.isSafeInteger(total) || total < 1) return null;
  const terms = { fixedIqd: paid ?? options?.fixed_iqd, deliveryIqd: paid ?? deliveryIqd };
  const exact = plan === 'delivery' ? terms.deliveryIqd : plan === 'fixed' ? terms.fixedIqd : total;
  if (!exact || !Number.isSafeInteger(exact) || exact < 1 || exact > total) return null;
  const { paidIqd, remainingIqd, feeIqd, netIqd } = communityPayment(total, plan, undefined, terms);
  return (
    <div data-payment-plan={plan} aria-live="polite" aria-atomic="true"
      className="my-2 space-y-1.5 rounded-lg bg-canvas/50 px-3.5 py-3 text-start text-[13px] leading-relaxed text-text-secondary">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 font-semibold text-text-primary">
        <span>{explain
          ? loc('الآن من محفظة ليفو', 'From your Levo wallet now', 'ئێستا لە جزدانی لیڤۆ')
          : loc('المدفوع من محفظة ليفو', 'Paid from Levo wallet', 'دراوە لە جزدانی لیڤۆ')}</span>
        <Money iqd={paidIqd} className="text-[17px] font-bold tabular-nums" />
      </div>
      {remainingIqd > 0 && (
        <div className="flex flex-wrap justify-between gap-1">
          <span>{loc('للتاجر عند الاستلام', 'To merchant on receipt', 'بۆ بازرگان لە کاتی وەرگرتن')}</span>
          <Money iqd={remainingIqd} className="font-semibold text-text-primary" />
        </div>
      )}
      {explain && (
        <div className="border-t border-dashed border-text-muted/50 pt-2 text-xs leading-relaxed">
          {paidIqd > 0
            ? (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span>{loc('الاسترداد عند الاستحقاق', 'Eligible refund', 'گەڕاندنەوە لە کاتی شایستەبوون')}</span>
                  <Money iqd={netIqd} className="font-semibold text-text-primary" />
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span>{loc('بعد خصم عمولة ١٫٧٪', 'After the 1.7% fee', 'دوای کەمکردنەوەی کرێی ١٫٧٪')}</span>
                  <Money iqd={feeIqd} />
                </div>
                {remainingIqd > 0 && <p className="mt-1">{loc('ضمان ليفو يشمل ما تدفعه بالمحفظة فقط.', 'Levo only covers wallet payments.', 'گەرەنتی لیڤۆ تەنها پارەی جزدان دەگرێتەوە.')}</p>}
              </>
            )
            : loc('لن يُخصم شيء من محفظتك. الدفع المباشر للتاجر خارج ضمان ليفو ولا يمكن استرداده عبر الموقع.', 'No wallet charge. Payments made directly to a merchant are outside Levo protection and cannot be refunded on the site.', 'هیچ بڕێک لە جزدان کەم ناکرێتەوە. پارەی ڕاستەوخۆ لە دەرەوەی گەرەنتی لیڤۆیە.')}
        </div>
      )}
    </div>
  );
}
