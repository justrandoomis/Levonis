import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BadgeCheck, Loader2, MessageCircle, Search, Store, X } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import { api, ApiError } from '../../../lib/api';
import { apiAs } from '../../../lib/chatAccount';
import type { CommunityStore } from '../../community/hub/api';
import { Sheet } from '../../ui/Sheet';
import VariantImg from '../../ui/VariantImg';

type Page = { merchants: CommunityStore[]; next_cursor: string | null };

export default function SellerSheet({ uid, initial, onClose }: {
  uid: string | null; initial: string; onClose: () => void;
}) {
  const { loc } = useLanguage();
  const navigate = useNavigate();
  const titleId = useId();
  const [query, setQuery] = useState(initial);
  const [items, setItems] = useState<CommunityStore[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<'closed' | 'load' | 'chat' | null>(null);
  const [pending, setPending] = useState('');
  const opening = useRef<AbortController | null>(null);
  const term = query.trim().replace(/^@/, '');

  useEffect(() => () => opening.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError(null);
    setLoading(true);
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ limit: '16' });
      if (term) params.set('q', term);
      if (more) params.set('cursor', more);
      try {
        const data = await api.get<Page>('/api/community/merchants?' + params, { signal, mascot: 'silent' });
        if (signal.aborted) return;
        const rows = data.merchants.filter(m => m.user_id !== uid);
        setItems(old => {
          const next = new Map((more ? old : []).map(m => [m.id, m]));
          for (const m of rows) next.set(m.id, m);
          return [...next.values()];
        });
        setCursor(data.next_cursor);
      } catch (e) {
        if (!signal.aborted) setError(e instanceof ApiError && e.code === 'COMMUNITY_CLOSED' ? 'closed' : 'load');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }, term && !more ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, more, uid, attempt]);

  async function start(seller: CommunityStore) {
    if (opening.current || seller.user_id === uid) return;
    const login = () => {
      const params = new URLSearchParams({ start: 'seller', q: (seller.store_name || seller.name).slice(0, 60) });
      navigate('/auth?next=' + encodeURIComponent('/chats?' + params), { replace: true });
    };
    if (!uid) return login();
    const request = new AbortController();
    opening.current = request;
    setPending(seller.id);
    setError(null);
    try {
      const { chatId } = await apiAs(() => uid).post<{ chatId: string }>('/api/chats/open',
        { merchantId: seller.id }, { signal: request.signal, mascot: 'silent' });
      if (!chatId) throw new Error('Missing conversation');
      if (!request.signal.aborted) navigate('/chat/' + encodeURIComponent(chatId), { replace: true });
    } catch (e) {
      if (request.signal.aborted) return;
      if (e instanceof ApiError && e.status === 401) return login();
      setError('chat');
    } finally {
      opening.current = null;
      if (!request.signal.aborted) setPending('');
    }
  }

  const search = loc('اسم المتجر أو المعرّف', 'Store name or handle', 'ناوی فرۆشگا یان ناسنامە');
  return (
    <Sheet open onClose={onClose} testId="chat-sellers" labelledBy={titleId} detents={['large']}
      panelClassName="sm:max-w-[480px] sm:w-[92vw]"
      header={<div className="px-4 pt-1 pb-3 border-b border-border-subtle">
        <div className="flex justify-between gap-2 items-center">
          <h2 id={titleId} className="font-bold text-text-primary">
            {loc('تواصل مع البائعين', 'Contact sellers', 'پەیوەندی بە فرۆشیاران')}
          </h2>
          <button type="button" className="size-11 flex items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-focus" aria-label={loc('إغلاق', 'Close', 'داخستن')} onClick={onClose}>
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        <label className="relative block mt-3">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" aria-hidden="true" />
          <input className="lv-input min-h-11 ps-10 w-full" type="search" aria-label={search} placeholder={search}
            maxLength={60} value={query} disabled={!!pending} data-seller-search
            onChange={e => {
              const value = e.target.value;
              setQuery(value);
              if (value.trim().replace(/^@/, '') === term) return;
              setItems([]); setCursor(null); setMore(null); setLoading(true);
            }} />
        </label>
        {!uid && <p className="text-xs text-text-muted mt-2">{loc('اختر المتجر ثم سجّل الدخول لمراسلته.', 'Choose a store and sign in to message it.', 'فرۆشگایەک هەڵبژێرە و بچۆ ژوورەوە بۆ نامەناردن.')}</p>}
        {error === 'chat' && <p role="alert" className="text-danger text-sm mt-2">{loc('تعذّر فتح المحادثة. حاول مرة أخرى.', 'Could not open the chat. Try again.', 'گفتوگۆکە نەکرایەوە. دووبارە هەوڵ بدەرەوە.')}</p>}
      </div>}>
      <div className="px-3 py-2" aria-busy={loading}>
        {items.map(m => {
          const name = m.store_name || m.name;
          const logo = m.logoUrl || m.avatarUrl;
          return (
            <button type="button" key={m.id} data-seller-id={m.id} disabled={!!pending}
              className="flex w-full text-start items-center gap-3 p-3 rounded-xl hover:bg-surface-selected focus-visible:ring-2 focus-visible:ring-focus"
              onClick={() => void start(m)}>
              <span className="flex size-11 shrink-0 rounded-full items-center justify-center bg-surface-raised overflow-hidden">
                {logo ? <VariantImg src={logo} alt="" sizes="44px" className="w-full h-full object-cover" /> : <Store className="size-5" aria-hidden="true" />}
              </span>
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-1">
                  <bdi className="truncate text-text-primary text-sm font-bold">{name}</bdi>
                  {m.verified && <BadgeCheck className="size-4 shrink-0 text-info" aria-label={loc('موثّق', 'Verified', 'پشتڕاستکراو')} />}
                </span>
                <span className="block text-xs text-text-muted truncate"><bdi>{m.tagline || (m.store_slug && '@' + m.store_slug)}</bdi></span>
              </span>
              {pending === m.id ? <Loader2 className="size-5 animate-spin" /> : <MessageCircle className="size-5 text-text-secondary" aria-hidden="true" />}
            </button>
          );
        })}
        <div role="status" className="p-3 text-center text-sm text-text-muted">
          {loading ? <Loader2 className="size-5 animate-spin mx-auto" aria-label={loc('جارٍ البحث', 'Searching', 'گەڕان')} />
            : error === 'closed' ? loc('دليل المتاجر تحت الصيانة. يمكنك متابعة محادثاتك السابقة.', 'Store search is under maintenance. Existing chats are available.', 'ڕێبەری فرۆشگاکان لە چاککردندایە. گفتوگۆکانی پێشووت بەردەستن.')
            : error === 'load' ? <button type="button" className="lv-button lv-button-secondary" onClick={() => setAttempt(n => n + 1)}>{loc('تعذّر البحث. أعد المحاولة', 'Search failed. Try again', 'گەڕان سەرکەوتوو نەبوو. دووبارە هەوڵ بدەرەوە')}</button>
            : cursor ? <button type="button" disabled={!!pending} className="lv-button lv-button-secondary" onClick={() => setMore(cursor)}>{loc('عرض المزيد', 'Show more', 'زیاتر پیشان بدە')}</button>
            : !items.length ? loc('لا توجد متاجر مطابقة.', 'No matching stores.', 'هیچ فرۆشگایەک نەدۆزرایەوە.') : null}
        </div>
      </div>
    </Sheet>
  );
}
