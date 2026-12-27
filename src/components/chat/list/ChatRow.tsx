/** One conversation in the list: who, when, and the last thing said, or what is happening there now. */
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../../../LanguageContext';
import { listPreview, type ChatListRow } from '../../../lib/chatList';
import type { OutState } from '../../../lib/chatOutbox';
import { listTime } from '../../../lib/chatThread';
import VariantImg from '../../ui/VariantImg';
import { AlertIcon, ClockIcon, TickIcon, TicksIcon } from '../thread/icons';
import { kindWord, useChatWords } from '../thread/words';

/** The newest line of mine the server has not confirmed. */
export interface RowPending { body: string; kind: string; at: string; state: OutState }

interface Props {
  row: ChatListRow;
  name: string;
  typing: boolean;
  draft: string;
  pending: RowPending | null;
  onWarm: (id: string) => void;
}

export default memo(function ChatRow({ row, name, typing, draft, pending, onWarm }: Props) {
  const { lang, loc } = useLanguage();
  const context = row.order_id
    ? loc('طلب', 'Order', 'داواکاری')
    : row.context_type === 'request'
      ? loc('طلب مخصص', 'Custom request', 'داواکاریی تایبەت')
      : row.store?.mine ? loc('زبون', 'Customer', 'کڕیار')
        : row.store ? loc('متجر', 'Store', 'فرۆشگا') : null;
  const w = useChatWords();
  const p = listPreview(row);
  const mine = !!row.last_mine;
  const logo = row.store && !row.store.mine ? row.store.logoUrl : null;

  let line;
  if (typing) line = <span className="text-gold" data-chat-row-typing>{w.typing}</span>;
  else if (draft) line = <><span className="text-gold font-bold">{w.draft}: </span><bdi>{draft}</bdi></>;
  else if (pending) {
    line = (
      <>
        {pending.state === 'failed' ? <AlertIcon className="inline shrink-0 text-danger" /> : <ClockIcon className="inline shrink-0" />}
        <span className="sr-only">{pending.state === 'failed' ? w.failed : w.sending}</span>{' '}
        {w.you}: <bdi>{pending.body || kindWord(pending.kind, w)}</bdi>
      </>
    );
  } else if (p.what === 'empty') line = w.noMessages;
  else if (p.what === 'deleted') line = <i>{mine ? w.deletedMine : w.deletedTheirs}</i>;
  else {
    const what = p.what ? kindWord(p.what, w) : '';
    line = (
      <>
        {mine && (
          <>
            {row.last_read ? <TicksIcon className="inline shrink-0 text-gold" /> : <TickIcon className="inline shrink-0" />}
            <span className="sr-only">{row.last_read ? w.seen : w.sent}</span>{' '}{w.you}:{' '}
          </>
        )}
        {what}{what && p.text ? ' · ' : ''}<bdi>{p.text}</bdi>
      </>
    );
  }
  const unread = row.unread > 0;
  return (
    <li>
      <Link
        to={`/chat/${encodeURIComponent(row.id)}`}
        data-chat-row={row.id}
        onPointerDown={() => onWarm(row.id)}
        onFocus={() => onWarm(row.id)}
        className="flex items-center gap-3 px-4 py-3 min-h-[64px] transition-colors border-b text-start w-full hover:bg-white/5 active:bg-[var(--clay-well-bg)] border-border-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
      >
        <span aria-hidden="true" className="w-12 h-12 rounded-full flex items-center justify-center shrink-0 overflow-hidden border bg-surface-raised border-border-subtle">
          {logo
            ? <VariantImg sizes="48px" src={logo} alt="" className="w-full h-full object-cover" />
            : <span className="text-lg font-bold text-text-primary">{Array.from(name.trim())[0]?.toUpperCase()}</span>}
        </span>
        <span className="flex-1 min-w-0">
          <span className="flex justify-between items-center gap-2">
            <span dir="auto" className="text-[15px] font-bold truncate text-text-primary">{name}</span>
            <time dateTime={(pending?.at ?? row.last_at) || undefined} className={`text-[12px] whitespace-nowrap shrink-0 ${unread ? 'text-gold font-bold' : 'text-text-muted'}`}>
              {listTime(pending?.at ?? row.last_at, lang)}
            </time>
          </span>
          {context && (
            <span className="block text-[11px] text-text-muted truncate" data-chat-row-context>
              {context}{row.order_id && <> <bdi dir="ltr">#{row.order_id}</bdi></>}
              {row.store?.mine && <> · <bdi>{row.store.name}</bdi></>}
            </span>
          )}
          <span className="flex items-center gap-2 mt-1">
            <span className={`flex-1 min-w-0 text-[14px] truncate ${unread ? 'text-text-primary' : 'text-text-secondary'}`}>{line}</span>
            {unread && (
              <span className="shrink-0 bg-crimson text-snow text-[11px] font-bold rounded-full flex items-center justify-center tabular-nums" style={{ minWidth: 20, height: 20, padding: '0 6px' }}>
                <span aria-hidden="true">{row.unread > 99 ? '99+' : row.unread}</span>
                <span className="sr-only">{w.unread(row.unread)}</span>
              </span>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
});
