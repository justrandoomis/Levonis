/**
 * THE TOP OF A QUEUE (admin redesign, 2026-12-14): the views with their
 * counts, the search, a filter, refresh — and ONE line under them that never
 * changes height: the keyboard's hint, «رسائل جديدة (3)» when people are
 * waiting above an order that is being held (./deskList.ts), or, when the
 * live connection is down, that the list is being read on a timer. A line
 * that appeared and went would push every row, which is what holding
 * prevents. On a phone there is no keyboard to explain: the line holds only
 * the news button or the lost connection, and is empty otherwise.
 */
import type React from 'react';
import { ArrowUp, Keyboard, RefreshCw } from 'lucide-react';
import { IconButton } from '../ui/Button';
import { useLanguage } from '../../LanguageContext';
import { useLiveStatus } from '../../lib/chatLive';
import { consoleStrings } from './strings';

export default function DeskListHead({
  views,
  search,
  filter,
  loading,
  onRefresh,
  news,
  onShowNews,
  wide,
  onHelp,
}: {
  views: React.ReactNode;
  search: React.ReactNode;
  filter?: React.ReactNode;
  loading: boolean;
  onRefresh: () => void;
  news: number;
  onShowNews: () => void;
  wide: boolean;
  onHelp?: () => void;
}) {
  const { lang } = useLanguage();
  const cs = consoleStrings(lang);
  const down = useLiveStatus('desk') === 'down';
  return (
    <div className="adm-sup-head">
      <div className="adm-sup-views">{views}</div>
      <div className="adm-row adm-sup-find">
        <div className="adm-grow" data-desk-search>
          {search}
        </div>
        {filter}
        <IconButton
          variant="ghost"
          onClick={onRefresh}
          label={cs.refresh}
          title={down ? cs.reconnecting : cs.refresh}
          icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
        />
      </div>
      <div className={wide ? 'adm-sup-status' : 'adm-sup-status-phone'} data-desk-status>
        {news > 0 ? (
          <button type="button" onClick={onShowNews} data-desk-news className="adm-sup-news">
            <ArrowUp aria-hidden />
            {cs.newLines(news)}
          </button>
        ) : down ? (
          <p className="adm-sup-down adm-trunc" data-desk-down>
            {cs.liveDown}
          </p>
        ) : wide ? (
          <>
            <p className="adm-trunc adm-grow adm-muted adm-sup-keys" data-desk-keys title={cs.keysHint}>
              {cs.keysHint}
            </p>
            {onHelp && (
              <button type="button" className="adm-sup-keybtn" onClick={onHelp} title={`${cs.shortcutsButton} ( ? )`}>
                <Keyboard aria-hidden />
                <span>{cs.shortcutsButton}</span>
              </button>
            )}
          </>
        ) : null}
        <span className="sr-only" role="status">
          {news > 0 ? cs.newLines(news) : down ? cs.liveDown : ''}
        </span>
      </div>
    </div>
  );
}
