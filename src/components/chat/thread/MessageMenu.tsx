/** WHAT CAN BE DONE WITH A LINE: the six reactions, then reply, copy, edit and delete, each only when the server says so. */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { CHAT_EDIT_WINDOW_MS, CHAT_REACTIONS } from '../../../../packages/contracts/src/chatLive';
import type { ChatLine } from '../../../lib/chatThread';
import { Anchored } from '../../ui/Overlay';
import { CopyIcon, EditIcon, ReplyIcon, TrashIcon } from './icons';
import type { ChatWords } from './words';

export interface MenuActions {
  onReact: (line: ChatLine, emoji: string | null) => void;
  onReply: (line: ChatLine) => void;
  onCopy: (line: ChatLine) => void;
  onEdit: (line: ChatLine) => void;
  onUnsend: (line: ChatLine) => void;
}

/** What there is to copy: the words, or the address a link card stands for. */
export const copyable = (line: ChatLine): string => (line.deleted || line.card ? '' : line.body || line.link?.url || '');
export const hasMenu = (line: ChatLine): boolean => !line.system && !line.deleted && (!!copyable(line) || !!line.can && Object.values(line.can).some(Boolean));

export default function MessageMenu({
  line,
  anchor,
  focus,
  onClose,
  w,
  actions,
}: {
  line: ChatLine | null;
  anchor: RefObject<HTMLElement | null>;
  /** Opened without a finger: the first entry takes the focus. Under a finger it would close the phone's keyboard. */
  focus: boolean;
  onClose: () => void;
  w: ChatWords;
  actions: MenuActions;
}) {
  const body = useRef<HTMLDivElement>(null);
  // The menu shrinks away with its own content after it was closed.
  const last = useRef<ChatLine | null>(null);
  if (line) last.current = line;
  const m = line ?? last.current;
  // A cached line can outlive its permissions even if no message arrives.
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (!line || (!line.can?.edit && !line.can?.unsend)) return;
    const remaining = Date.parse(line.created_at) + CHAT_EDIT_WINDOW_MS - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setExpired(line.id), Math.min(remaining, CHAT_EDIT_WINDOW_MS));
    return () => clearTimeout(timer);
  }, [line]);

  useEffect(() => {
    if (!line || !focus) return;
    const f = requestAnimationFrame(() => requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })));
    return () => cancelAnimationFrame(f);
  }, [line, focus]);

  const onKeyDown = (e: KeyboardEvent) => {
    const items = Array.from(body.current?.querySelectorAll<HTMLElement>('button') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const rtl = document.documentElement.dir === 'rtl';
    const faces = items.filter((b) => b.hasAttribute('data-emoji')).length;
    let to = -1;
    if (e.key === 'ArrowDown') to = i < faces ? faces : i + 1;
    else if (e.key === 'ArrowUp') to = i === faces ? 0 : i < faces ? items.length - 1 : i - 1;
    else if (e.key === 'ArrowRight') to = i + (rtl ? -1 : 1);
    else if (e.key === 'ArrowLeft') to = i + (rtl ? 1 : -1);
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = items.length - 1;
    else if (e.key === 'Tab') {
      e.preventDefault();
      onClose();
      anchor.current?.focus({ preventScroll: true });
      return;
    } else return;
    e.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };

  if (!m) return null;
  const run = (fn: () => void, back = true) => () => {
    const inside = body.current?.contains(document.activeElement);
    onClose();
    if (back && inside) anchor.current?.focus({ preventScroll: true });
    fn();
  };
  const canChange = m.id !== expired && Date.parse(m.created_at) + CHAT_EDIT_WINDOW_MS > Date.now();
  const mine = m.reactions?.find((r) => r.mine)?.emoji;
  return (
    <Anchored open={!!line} onClose={onClose} anchor={anchor} align={m.mine ? 'end' : 'start'} label={w.options} testId="chat-message-menu" className="lvc-menu">
      <div ref={body} onKeyDown={onKeyDown} role="presentation">
        {m.can?.react && (
          <div className="lvc-faces" role="group" aria-label={w.react}>
            {CHAT_REACTIONS.map((emoji) => (
              <button key={emoji} type="button" role="menuitemradio" aria-checked={mine === emoji} data-emoji aria-label={`${mine === emoji ? w.unreact : w.react} ${emoji}`} onClick={run(() => actions.onReact(m, mine === emoji ? null : emoji))}>
                {emoji}
              </button>
            ))}
          </div>
        )}
        {m.can?.reply && <button type="button" role="menuitem" onClick={run(() => actions.onReply(m), false)}><ReplyIcon />{w.reply}</button>}
        {copyable(m) && <button type="button" role="menuitem" onClick={run(() => actions.onCopy(m))}><CopyIcon />{w.copy}</button>}
        {canChange && m.can?.edit && <button type="button" role="menuitem" onClick={run(() => actions.onEdit(m), false)}><EditIcon />{w.edit}</button>}
        {canChange && m.can?.unsend && <button type="button" role="menuitem" data-danger onClick={run(() => actions.onUnsend(m))}><TrashIcon />{w.unsend}</button>}
      </div>
    </Anchored>
  );
}
