import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageCircle, CheckCircle2 } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import { useAuth } from '../../../AuthContext';
import { useSignInPrompt } from '../../../lib/guest';
import { chatApi } from '../../../lib/chatAccount';
import { Money } from '../../ui/Money';
import type { CommunityPaymentPlan, CommunityPaymentOptions } from '@levonis/contracts/communityPayment';
import { paymentSummary } from './PaymentTerms';
import { daysLabel, requestLang } from './strings';

export interface PublicQuote {
  merchant_id: string;
  store_name: string;
  total_iqd: number;
  payment_plan: CommunityPaymentPlan;
  payment_options?: CommunityPaymentOptions;
  completion_days: number;
  chosen: number;
}

/** The visitor starts a separate conversation with the store, never the buyer's thread. */
export function PublicDecision({ offers, myShop }: { offers: PublicQuote[]; myShop?: string }) {
  const { lang, loc } = useLanguage();
  const { user } = useAuth();
  const { signIn } = useSignInPrompt();
  const navigate = useNavigate();
  const [pending, setPending] = useState('');
  const [failed, setFailed] = useState(false);
  const ranked = [...offers].sort((a, b) => Number(b.chosen) - Number(a.chosen));
  const L = requestLang(lang);
  async function contact(merchantId: string) {
    if (!user) return signIn();
    if (pending) return;
    setFailed(false);
    setPending(merchantId);
    try {
      const { chatId } = await chatApi.post<{ chatId: string }>('/api/chats/open', { merchantId });
      navigate('/chat/' + encodeURIComponent(chatId));
    } catch {
      setFailed(true);
    } finally {
      setPending('');
    }
  }
  return (
    <section className="lv-surface mt-4 px-4 pt-4 pb-1" data-public-decision>
      <h2 className="flex items-center gap-2 text-base font-bold text-text-primary">
        <CheckCircle2 aria-hidden="true" size={19} className="shrink-0 text-success" />
        {loc('اختار الزبون عرضًا', 'The customer chose an offer', 'کڕیار ئۆفەرێکی هەڵبژارد')}
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-text-secondary">{loc(
        'أُغلق تقديم العروض لهذا الطلب. يمكنك مراسلة المتاجر لطلب مماثل.',
        'Bidding is closed. Contact a store about a similar job.',
        'پێشکەشکردنی ئۆفەر داخراوە. بۆ کارێکی هاوشێوە پەیوەندی بە فرۆشگا بکە.'
      )}</p>
      <ul className="mt-3 divide-y divide-border-subtle border-t border-border-subtle">
        {ranked.map((o) => (
          <li key={o.merchant_id} data-chosen={o.chosen ? 'true' : undefined} className="flex items-center gap-2 py-3">
            <div className="min-w-0 flex-1">
              {!!o.chosen && (
                <p className="mb-1 text-xs font-semibold text-success">
                  {loc('العرض المقبول', 'Accepted offer', 'ئۆفەری قبوڵکراو')}
                </p>
              )}
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-[15px] font-bold text-text-primary">
                <bdi className="min-w-0 break-words">{o.store_name}</bdi>
                <Money iqd={o.total_iqd} className="tabular-nums" />
              </div>
              <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                {paymentSummary(o.payment_options?.plans ?? [o.payment_plan], L)}
                {o.completion_days > 0 && ' · ' + daysLabel(o.completion_days, L)}
              </p>
            </div>
            {o.merchant_id !== myShop && (
              <button type="button" className="ms-1 flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface-raised text-sm font-semibold text-text-primary hover:bg-surface-selected focus-visible:ring-2 focus-visible:ring-focus sm:px-3" disabled={!!pending}
                aria-label={loc('مراسلة', 'Message', 'نامە بۆ') + ' ' + o.store_name} onClick={() => void contact(o.merchant_id)}>
                <MessageCircle aria-hidden="true" size={18} />
                <span className="hidden sm:inline">{loc('مراسلة', 'Message', 'نامە')}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {failed && <p role="alert" className="text-[12px] text-danger">{loc('تعذّر فتح المحادثة. حاول مجددًا.', 'Could not open chat. Try again.', 'گفتوگۆ نەکرایەوە.')}</p>}
    </section>
  );
}
