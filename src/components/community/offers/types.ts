/**
 * OFFERS v2 — the shapes worker/routes/marketplace.ts returns (`offerShape`,
 * `/my-offers`, `/orders/:id`) and the words for their closed vocabularies.
 */
import { api } from '../../../lib/api';
import { chatApi } from '../../../lib/chatAccount';
import { CKB_MONTHS } from '../../orders/format';
import type { OfferDeliveryMethod } from '../requests/api';

export type Loc = (ar: string, en: string, ckb?: string) => string;

export interface OfferHistoryEntry {
  revision: number;
  request_revision: number;
  price_iqd: number;
  completion_days: number | null;
  delivery_method: string;
  reason: string;
  created_at: string;
}

export interface OfferV2 {
  id: string;
  request_id: string;
  merchant_id: string;
  price_iqd: number;
  completion_days: number;
  delivery_method: string;
  message: string;
  materials: string;
  material_ids: string[];
  included: string;
  warranty_terms: string;
  state: 'pending' | 'accepted' | 'rejected' | 'withdrawn' | 'expired' | 'superseded' | 'draft' | string;
  /** A saved draft the customer has never seen (0159): `state: 'draft'`, revision 0, price possibly unset. */
  draft?: boolean;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
  request_revision: number;
  stale: boolean;
  expired: boolean;
  history?: OfferHistoryEntry[];
  /** The order this offer became (the winning offer only). */
  order_id?: string | null;
  /** The workshop can no longer make this job as it stands (review F2); it cannot be accepted. */
  workshop_unable?: boolean;
  merchant: {
    id: string;
    name: string;
    verified: boolean;
    pro_badge?: boolean;
    premium_badge?: boolean;
    badge: string;
    rating: number | null;
    rating_count: number;
    completed_orders: number;
    store_slug: string | null;
  } | null;
}

export interface OfferTermsInput {
  price_iqd: number;
  completion_days: number;
  delivery_method: OfferDeliveryMethod;
  material_ids: string[];
  included: string;
  warranty_terms: string;
  valid_days: number;
  message: string;
  /** The workshop's private costing this offer came from («استخدم هذا كعرضي», W5-B); marks it `offered`. */
  quote_id?: string;
}

export interface MyOfferRow extends OfferV2 {
  request: { id: string; title: string; state: string; revision: number; expires_at: string | null };
  order_id: string | null;
}

export interface OrderContact {
  name?: string;
  phone?: string;
  governorate?: string;
  area?: string;
  address?: string;
  landmark?: string;
  address_notes?: string;
  store_name?: string;
  store_slug?: string;
  delivery_method?: string;
}

export const offersApi = {
  list: (requestId: string) =>
    api.get<{ offers: OfferV2[]; is_customer: boolean }>(`/api/marketplace/requests/${encodeURIComponent(requestId)}/offers`),
  create: (requestId: string, t: OfferTermsInput) =>
    api.post<{ offer: OfferV2 }>(`/api/marketplace/requests/${encodeURIComponent(requestId)}/offers`, t),
  edit: (offerId: string, t: Partial<OfferTermsInput>) => api.patch<{ offer: OfferV2 }>(`/api/marketplace/offers/${encodeURIComponent(offerId)}`, t),
  withdraw: (offerId: string) => api.post(`/api/marketplace/offers/${encodeURIComponent(offerId)}/withdraw`),
  reconfirm: (offerId: string) => api.post<{ offer: OfferV2 }>(`/api/marketplace/offers/${encodeURIComponent(offerId)}/reconfirm`),
  decline: (offerId: string) => api.post(`/api/marketplace/offers/${encodeURIComponent(offerId)}/decline`),
  accept: (offerId: string, b: { expected_price_iqd: number; offer_revision: number; address_id?: string }) =>
    api.post<{ order: { id: string } }>(`/api/marketplace/offers/${encodeURIComponent(offerId)}/accept`, b),
  mine: (cursor = '', state = '') =>
    api.get<{ offers: MyOfferRow[]; next_cursor: string | null }>(
      `/api/marketplace/my-offers?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${state ? `&state=${state}` : ''}`
    ),
  order: (orderId: string) =>
    api.get<{ role: 'customer' | 'merchant'; contact: OrderContact | null; thread: { request_id: string; merchant_id: string }; order: { id: string; state: string } }>(
      `/api/marketplace/orders/${encodeURIComponent(orderId)}`
    ),
  openThread: (requestId: string, merchantId?: string, inquire = false) =>
    chatApi.post<{ chatId: string }>('/api/chats/open', merchantId ? { requestId, merchantId } : inquire ? { requestId, inquire: true } : { requestId }),
};

export function deliveryLabel(method: string, loc: Loc): string {
  switch (method) {
    case 'pickup':
      return loc('يستلمه الزبون من الورشة', 'Customer collects', 'کڕیار لە وۆرکشۆپەکە وەریدەگرێت');
    case 'merchant_delivery':
      return loc('يوصله التاجر', 'Merchant delivers', 'بازرگان دەیگەیەنێت');
    case 'courier':
      return loc('شركة توصيل', 'Courier', 'کۆمپانیای گەیاندن');
    case '':
      return loc('غير محدد', 'Not stated', 'دیاری نەکراوە');
    default:
      // A free-text method from before offers v2, shown as the merchant wrote it.
      return method;
  }
}

export function offerStateLabel(o: Pick<OfferV2, 'state' | 'stale' | 'expired' | 'draft'>, loc: Loc): { text: string; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' } {
  // A DRAFT (0159) rides the first page of «عروضي» and was never sent: it must
  // not wear the «قائم» a live offer wears (review 2026-09-30).
  if (o.draft || o.state === 'draft') return { text: loc('مسودة — لم تُرسل', 'Draft — not sent', 'ڕەشنووس — نەنێردراوە'), tone: 'warning' };
  if (o.state === 'accepted') return { text: loc('مقبول', 'Accepted', 'پەسەندکراو'), tone: 'success' };
  if (o.state === 'superseded' || (o.state === 'pending' && o.stale)) return { text: loc('بانتظار تأكيد التاجر', 'Awaiting re-confirmation', 'چاوەڕوانی پشتڕاستکردنەوەی بازرگان'), tone: 'warning' };
  if (o.state === 'expired' || o.expired) return { text: loc('منتهي الصلاحية', 'Expired', 'بەسەرچوو'), tone: 'neutral' };
  if (o.state === 'rejected') return { text: loc('لم يُختر', 'Not chosen', 'هەڵنەبژێردرا'), tone: 'neutral' };
  if (o.state === 'withdrawn') return { text: loc('مسحوب', 'Withdrawn', 'کشێنرایەوە'), tone: 'neutral' };
  return { text: loc('قائم', 'Open', 'کراوە'), tone: 'info' };
}

/** «3 تشرين الأول», «3 Oct», «3ی تشرینی یەکەم» — in the reader's calendar, or null. */
export function validUntil(iso: string | null, lang: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // Sorani months by hand, as order dates write them: `Intl` has none, and
  // the Arabic ones are not Sorani.
  if (lang === 'ckb') return `${d.getDate()}ی ${CKB_MONTHS[d.getMonth()]}`;
  // Latin digits in every language, as every other figure in the app.
  return d.toLocaleDateString(lang === 'en' ? 'en-GB' : 'ar-IQ-u-nu-latn', { day: 'numeric', month: 'short' });
}
