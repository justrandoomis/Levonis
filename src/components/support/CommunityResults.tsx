import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { useAuth } from '../../AuthContext';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { GOVERNORATE_LABELS } from '../../lib/governorates';
import { productName } from '../../lib/productText';
import type { Language } from '../../translations';
import type { CommunityStore } from '../community/hub/api';
import { creatorHref, projectHref } from '../community/projects/api';
import { cleanTerm, searchApi } from '../community/search/api';

export interface CommunityQuery {
  type: 'stores' | 'creators' | 'products' | 'projects' | 'requests';
  term: string;
  governorate?: string;
  tech?: 'fdm' | 'resin';
  design?: boolean;
}

type Props = { query: CommunityQuery; onReady?: () => void };
type Row = { title: string; to: string; detail?: string; seller?: string };
type Result = Row[] | 'closed' | 'error';
const limit = 3;
const enc = encodeURIComponent;

// These reads use the same gate and viewer exclusions as the public directory.
// Keep the rows in the current answer only. A saved chat must never cache them.
async function results(query: CommunityQuery, viewer: string | undefined, lang: Language, signal: AbortSignal): Promise<Row[]> {
  const { type, governorate, tech, design } = query;
  const term = cleanTerm(query.term);
  const store = (m: CommunityStore): Row => ({
    title: m.store_name || m.name,
    detail: m.governorate ? GOVERNORATE_LABELS[m.governorate]?.[lang] : undefined,
    to: '/community/store/' + enc(m.store_slug || m.id),
    seller: m.user_id === viewer ? undefined : m.store_slug || m.store_name || m.name,
  });

  if (type === 'stores' && (governorate || tech || design)) {
    const filters = new URLSearchParams({ limit: String(limit) });
    if (term) filters.set('q', term);
    if (governorate) filters.set('governorate', governorate);
    if (tech) filters.set('tech', tech);
    if (design) filters.set('service', 'design');
    const { merchants } = await api.get<{ merchants: CommunityStore[] }>('/api/community/merchants?' + filters, { signal, mascot: 'silent' });
    return merchants.map(store);
  }

  if (!term) return [];
  const { sections } = await searchApi.search(term, { types: [type], limit, signal });
  if (sections[type].error) throw new Error('Community search unavailable');
  switch (type) {
    case 'stores':
      return sections.stores.rows.map(store);
    case 'creators':
      return sections.creators.rows.map(c => ({ title: c.name || c.username, detail: '@' + c.username, to: creatorHref(c.username) }));
    case 'projects':
      return sections.projects.rows.map(p => ({ title: p.title, to: projectHref(p.id) }));
    case 'requests':
      return sections.requests.rows.map(r => ({ title: r.title, to: '/requests/' + enc(r.id) }));
    case 'products':
      return sections.products.rows.map(p => ({
        title: productName(p, lang),
        detail: p.store?.name,
        to: p.store?.slug ? '/community/store/' + enc(p.store.slug) + '/p/' + enc(p.slug) : '/product/' + enc(p.slug),
      }));
  }
}

export default function CommunityResults({ query, onReady }: Props) {
  const { user, isLoaded } = useAuth();
  const { lang } = useLanguage();
  if (!isLoaded) return null;
  // A new viewer or question unmounts the old list before the next paint.
  return <Matches key={JSON.stringify([user?.id, lang, query])} viewer={user?.id} query={query} onReady={onReady} />;
}

function Matches({ query, viewer, onReady }: Props & { viewer?: string }) {
  const { loc, lang, dir } = useLanguage();
  const [answer, setAnswer] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const ready = useRef(onReady);
  const { type, term, governorate, tech, design } = query;

  useEffect(() => { ready.current = onReady; }, [onReady]);
  useEffect(() => { if (answer !== null) ready.current?.(); }, [answer]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    results({ type, term, governorate, tech, design }, viewer, lang, signal)
      .then(rows => { if (!signal.aborted) setAnswer(rows.slice(0, limit)); })
      .catch(error => {
        if (!signal.aborted) setAnswer(error instanceof ApiError && error.code === 'COMMUNITY_CLOSED' ? 'closed' : 'error');
      });
    return () => controller.abort();
  }, [type, term, governorate, tech, design, viewer, lang, attempt]);

  const message = loc('راسل البائع', 'Message seller', 'پەیام بۆ فرۆشیار');
  return (
    <div data-community-results={type} dir={dir} aria-live="polite" aria-busy={answer === null}
      className="min-w-0 rounded-xl border border-border-subtle bg-surface px-3 py-1 text-sm text-text-secondary">
      {answer === null ? (
        <p className="py-2">{loc('أبحث في المجتمع…', 'Searching the community…', 'لە کۆمەڵگا دەگەڕێم…')}</p>
      ) : answer === 'closed' ? (
        <p className="py-2">{loc('المجتمع مغلق حالياً.', 'The community is currently closed.', 'کۆمەڵگا ئێستا داخراوە.')}</p>
      ) : answer === 'error' ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{loc('تعذّر تحميل النتائج.', 'Could not load results.', 'ئەنجامەکان بار نەکران.')}</span>
          <button type="button" className="lv-button lv-button-ghost min-h-11 px-2 text-xs"
            onClick={() => { setAnswer(null); setAttempt(n => n + 1); }}>
            {loc('حاول مجدداً', 'Retry', 'دووبارە هەوڵ بدەوە')}
          </button>
        </div>
      ) : !answer.length ? (
        <p className="py-2">{loc('ما لقيت نتيجة مطابقة. جرّب كلمة ثانية أو شروط أقل.', 'No matches. Try another word or fewer filters.', 'هیچ ئەنجامێک نەدۆزرایەوە. وشەیەکی تر یان پاڵاوتنی کەمتر تاقی بکەوە.')}</p>
      ) : (
        <ul className="divide-y divide-border-subtle">
          {answer.map(row => (
            <li key={row.to} className="flex min-w-0 items-center gap-2">
              <Link to={row.to} data-community-result className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg py-2 focus-visible:ring-2 focus-visible:ring-focus">
                <bdi className="line-clamp-2 break-words text-sm font-bold text-text-primary">{row.title}</bdi>
                {row.detail && <bdi className="truncate text-xs">{row.detail}</bdi>}
              </Link>
              {row.seller && (
                <Link data-community-message to={'/chats?start=seller&q=' + enc(row.seller)}
                  aria-label={message + ' ' + row.title} title={message}
                  className="flex size-11 shrink-0 items-center justify-center rounded-full bg-gold/10 text-text-primary focus-visible:ring-2 focus-visible:ring-focus">
                  <MessageCircle className="size-5" aria-hidden="true" />
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
