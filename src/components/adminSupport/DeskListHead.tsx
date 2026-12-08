/**
 * THE TOP OF A QUEUE: its filter, refresh, and ONE line under them that never
 * changes height — the keyboard's hint, or «رسائل جديدة (3)» when people are
 * waiting above an order that is being held (./deskList.ts). A line that
 * appeared and went would push every row, which is what holding prevents. On
 * a phone there is no keyboard to explain and no line: the button floats over
 * the first row.
 */
import type React from 'react';
import { ArrowUp, RefreshCw } from 'lucide-react';
import { IconButton } from '../ui/Button';
import { useLanguage } from '../../LanguageContext';
import { useLiveStatus } from '../../lib/chatLive';
import { consoleStrings } from './strings';

export default function DeskListHead({
  title,
  filter,
  loading,
  onRefresh,
  news,
  onShowNews,
  wide,
}: {
  title: string;
  filter: React.ReactNode;
  loading: boolean;
  onRefresh: () => void;
  news: number;
  onShowNews: () => void;
  wide: boolean;
}) {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const down = useLiveStatus('desk') === 'down';
  return (
    <div className="shrink-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 text-sm font-black text-text-primary">{title}</h3>
        <div className="flex items-center gap-2">
          {filter}
          <IconButton
            variant="secondary"
            onClick={onRefresh}
            label={cs.refresh}
            title={down ? cs.reconnecting : cs.refresh}
            icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
          />
        </div>
      </div>
      <div className={wide ? 'flex h-9 items-center' : 'relative z-10 h-0'} data-desk-status>
        {news > 0 ? (
          <button type="button" onClick={onShowNews} data-desk-news className={`lv-button lv-button-secondary min-h-9 w-full rounded-full px-3 text-xs ${wide ? '' : 'absolute top-0 start-0'}`}>
            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
            {cs.newLines(news)}
          </button>
        ) : wide ? (
          <p className="truncate text-[11px] text-text-muted" data-desk-keys title={cs.keysHint}>
            {cs.keysHint}
          </p>
        ) : null}
        <span className="sr-only" role="status">
          {news > 0 ? cs.newLines(news) : ''}
        </span>
      </div>
    </div>
  );
}
