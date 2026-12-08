/**
 * «ABOUT THIS PRODUCT»: a conversation opened from a product
 * (`/chat/<id>?product=<id>`) offers that product above the composer. It is
 * sent only by a tap, through the same card as the product picker's; nobody
 * wants a message written in their name because they opened a page.
 */
import { useEffect, useState } from 'react';
import { ShoppingBag } from 'lucide-react';
import { useMoney } from '../../../CurrencyContext';
import { api } from '../../../lib/api';
import { productName, type PickerProduct } from '../../../lib/chatCards';
import VariantImg from '../../ui/VariantImg';
import { CloseIcon } from './icons';
import type { ChatWords } from './words';

/** The store's newest 120 products; an older one is still in the picker's search. */
const PAGES = 3;

export default function ProductStrip({ chatId, productId, lang, w, onSend, onClose }: { chatId: string; productId: string; lang: string; w: ChatWords; onSend: (id: string) => Promise<void>; onClose: () => void }) {
  const { money } = useMoney();
  const [product, setProduct] = useState<PickerProduct | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const left = new AbortController();
    setProduct(null);
    const find = async () => {
      let cursor: string | null = null;
      for (let page = 0; page < PAGES; page++) {
        const r: { products: PickerProduct[]; next_cursor: string | null } = await api.get(
          `/api/chats/${encodeURIComponent(chatId)}/products?limit=40${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
          { mascot: 'silent', signal: left.signal }
        );
        const found = r.products.find((x) => x.id === productId);
        if (left.signal.aborted) return;
        if (found) setProduct(found);
        if (found || !r.next_cursor) return;
        cursor = r.next_cursor;
      }
    };
    // Not this store's, hidden since, or not reachable: the conversation is there either way.
    find().catch(() => {});
    return () => left.abort();
  }, [chatId, productId]);

  if (!product) return null;
  return (
    <div className="lvc-strip" data-chat-product-strip>
      <span>{product.image ? <VariantImg sizes="44px" referrerPolicy="no-referrer" src={product.image} alt="" /> : <ShoppingBag className="w-5 h-5 text-text-muted" strokeWidth={1.5} aria-hidden="true" />}</span>
      <p>
        <b dir="auto">{productName(product, lang)}</b>
        <span>{money(product.price_iqd)}</span>
      </p>
      <button
        type="button"
        className="lv-button lv-button-secondary lv-button-sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          onSend(product.id).then(onClose, () => setBusy(false));
        }}
      >
        {w.productAsk}
      </button>
      <button type="button" className="lvc-x" aria-label={w.productClose} onClick={onClose}><CloseIcon /></button>
    </div>
  );
}
