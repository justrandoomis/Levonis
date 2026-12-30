/**
 * THE DOORS A CONVERSATION'S CARDS USE — every one of them an existing route
 * (docs/COMMUNITY_COMMERCE_CHAT.md §5). Nothing here computes a price, a total
 * or a permission: the server decides, and the card shows what it answered.
 *
 *   print requests, quotes, private products   /api/chats/:id/…  (worker/routes/chatCommerce.ts)
 *   accept · decline · withdraw · re-confirm   /api/marketplace/offers/:id/…  (the existing escrow)
 *   the custom order's steps                   /api/marketplace/orders/:id/…
 *   «استلمت طلبي» for a store order            /api/orders/:id/confirm-receipt
 *
 * Every write names the account the screen was drawn for (src/lib/chatAccount.ts):
 * a card's step from a tab left open under another account is refused, not done.
 */
import type { CommunityPaymentOptions, CommunityPaymentPlan } from '@levonis/contracts/communityPayment';
import { api } from './api';
import { chatApi } from './chatAccount';
import { newClientId } from './chatCards';

const enc = encodeURIComponent;

export interface QuoteInput {
  delivery_fee_iqd?: number;
  payment_plan?: CommunityPaymentPlan;
  payment_options?: CommunityPaymentOptions;
  request_id?: string;
  /** Only when there is no request: the job the quote makes for the customer. */
  title?: string;
  description?: string;
  quantity?: number;
  material?: string;
  color?: string;
  price_iqd: number;
  completion_days: number;
  delivery_method: string;
  message: string;
  included: string;
  warranty_terms: string;
  valid_days: number;
  /** This send's name (0150): a retry of it is the same quote, never a second one. */
  client_id?: string;
}

export interface PrintRequestInput {
  title: string;
  description: string;
  quantity: number;
  material: string;
  color: string;
  dimensions: string;
  budget_iqd: number | null;
  deadline: string;
  customer_notes: string;
}

export interface CustomProductInput {
  payment_plan?: CommunityPaymentPlan;
  payment_options?: CommunityPaymentOptions;
  name: string;
  description: string;
  price_iqd: number;
  prep_days: number;
  valid_days: number;
  image?: string | null;
  quote_id?: string | null;
  /** This send's name (0150): a retry of it is the same product, never a second one. */
  client_id?: string;
}

export interface ThreadOrders {
  role: 'customer' | 'merchant';
  store_orders: Array<{ id: string; status: string; stage: string | null; total_iqd: number; items: number; first_item: string; created_at: string }>;
  custom_orders: Array<{ id: string; state: string; price_iqd: number; request_id: string; title: string; created_at: string }>;
}

export const chatCommerceApi = {
  // ---- the customer print request: draft → files → send. The files take
  //      the door the limits table picks (src/components/media/
  //      RequestAttachments.tsx `uploadRequestFiles`), never always the
  //      whole-body route.
  draftPrintRequest: (chatId: string, b: PrintRequestInput) =>
    chatApi.post<{ request: { id: string } }>(`/api/chats/${enc(chatId)}/print-requests`, b),
  sendPrintRequest: (chatId: string, requestId: string) =>
    chatApi.post(`/api/chats/${enc(chatId)}/print-requests/${enc(requestId)}/send`, { client_id: newClientId() }),
  cancelRequest: (requestId: string) => chatApi.post(`/api/marketplace/requests/${enc(requestId)}/cancel`, {}),

  // ---- the store's quote
  quote: (chatId: string, b: QuoteInput) => chatApi.post<{ offer: { id: string } }>(`/api/chats/${enc(chatId)}/quotes`, b),
  boardQuote: (chatId: string, requestId: string, hash: string | null | undefined, terms: QuoteInput) =>
    chatApi.post(`/api/marketplace/requests/${enc(requestId)}/offers`, {
      ...terms, expected_request_hash: hash || undefined, chat_id: chatId,
    }),
  editQuote: (chatId: string, offerId: string, b: Partial<QuoteInput>) =>
    chatApi.patch(`/api/chats/${enc(chatId)}/quotes/${enc(offerId)}`, b),
  withdraw: (offerId: string) => chatApi.post(`/api/marketplace/offers/${enc(offerId)}/withdraw`, {}),
  reconfirm: (offerId: string) => chatApi.post(`/api/marketplace/offers/${enc(offerId)}/reconfirm`, {}),

  // ---- the customer's answer — acceptance is the escrow's own door
  accept: (offerId: string, seen: {
    price_iqd: number; revision: number; payment_plan: CommunityPaymentPlan;
    expected_paid_iqd: number; expected_refund_iqd: number; address_id?: string;
  }) =>
    chatApi.post<{ order: { id: string }; replayed?: boolean }>(`/api/marketplace/offers/${enc(offerId)}/accept`, {
      expected_total_iqd: seen.price_iqd,
      expected_paid_iqd: seen.expected_paid_iqd,
      expected_refund_iqd: seen.expected_refund_iqd,
      payment_plan: seen.payment_plan,
      address_id: seen.address_id,
      offer_revision: seen.revision,
    }),
  decline: (offerId: string) => chatApi.post(`/api/marketplace/offers/${enc(offerId)}/decline`, {}),

  // ---- a private product
  customProduct: (chatId: string, b: CustomProductInput) =>
    chatApi.post<{ product: { id: string } }>(`/api/chats/${enc(chatId)}/custom-products`, b),
  cancelCustomProduct: (chatId: string, productId: string) =>
    chatApi.post(`/api/chats/${enc(chatId)}/custom-products/${enc(productId)}/cancel`, {}),

  // ---- the orders, both flows
  orders: (chatId: string) => api.get<ThreadOrders>(`/api/chats/${enc(chatId)}/orders`, { mascot: 'silent' }),
  startWork: (orderId: string) => chatApi.post(`/api/marketplace/orders/${enc(orderId)}/start`, {}),
  markDelivered: (orderId: string) => chatApi.post(`/api/marketplace/orders/${enc(orderId)}/delivered`, {}),
  confirmCustomOrder: (orderId: string) => chatApi.post(`/api/marketplace/orders/${enc(orderId)}/confirm`, {}),
  confirmReceipt: (orderId: string) => chatApi.post(`/api/orders/${enc(orderId)}/confirm-receipt`, {}),
};

/** How a quote is handed over — the closed list the server accepts (worker/lib/requestRevisions.ts). */
export const DELIVERY_METHODS = ['merchant_delivery', 'courier', 'pickup'] as const;
