/**
 * ONE LINE OF THE CONVERSATION. Memoised on values that change only when the
 * line itself does, so typing, a new message or a read receipt draws the lines
 * it concerns and no other (DECISIONS row 390).
 *
 * Pointer gestures, the menu and moving between lines by keyboard are handled
 * once by the list (ThreadList.tsx); a row only says what it is.
 */
import { memo, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLanguage } from '../../../LanguageContext';
import { ApiError } from '../../../lib/api';
import { clockText, type ChatLine, type ReplyPreview } from '../../../lib/chatThread';
import { emojiOnly, parseText } from '../../../lib/chatText';
import type { OutEntry } from '../../../lib/chatOutbox';
import { localPreview } from '../../../lib/chatRuntime';
import LinkCard from '../../community/links/LinkCard';
import type { ChatLink } from '../../community/links/api';
import VariantImg from '../../ui/VariantImg';
import { hasMenu } from './MessageMenu';
import ChatAttachment, { attachmentErrorText, isAttachmentKind, type ChatAttachmentKind } from '../ChatAttachment';
import ChatCardView, { SystemEventCard } from '../cards/ChatCardView';
import { AlertIcon, ClockIcon, CloseIcon, MoreIcon, PictureIcon, ReplyIcon, TickIcon, TicksIcon } from './icons';
import VoicePlayer from './VoicePlayer';
import { kindWord, type ChatWords } from './words';

/** The list's own doors, one object for the life of the list so it never breaks a row's memo. */
export interface RowActions {
  menu: (key: string) => void;
  jump: (id: string) => void;
  react: (line: ChatLine, emoji: string | null) => void;
  retry: (clientId: string) => void;
  remove: (clientId: string) => void;
  photo: (key: string) => void;
  /** Where an order id in the text leads for this reader, or null when it leads nowhere. */
  orderHref: (id: string) => string | null;
}

export interface MessageRowProps {
  rowKey: string;
  line: ChatLine;
  /** Still in the outbox: how far it is. */
  out: OutEntry | null;
  first: boolean;
  last: boolean;
  seen: boolean;
  withCard: boolean;
  enter: boolean;
  flash: boolean;
  open: boolean;
  tab: boolean;
  name: string;
  /** Two people on this side (staff reading): each group of lines says whose it is. */
  named?: boolean;
  /** Staff reading a thread they are not part of: an unsent line keeps its words and its file for them, an edited one what it said before, and for nobody else (CONTRACT.md). */
  evidence?: boolean;
  /** Who wrote the line this one quotes, when more than «me or them» is known. */
  quoteName?: string;
  avatar: string | null;
  lang: string;
  w: ChatWords;
  actions: RowActions;
}

/** No icon for the first second: a send that goes through in that time never shows a clock at all. */
function PendingIcon({ at, w }: { at: string; w: ChatWords }) {
  const [late, setLate] = useState(() => Date.now() - Date.parse(at) >= 1000);
  useEffect(() => {
    if (late) return;
    const t = setTimeout(() => setLate(true), Math.max(0, Date.parse(at) + 1000 - Date.now()));
    return () => clearTimeout(t);
  }, [late, at]);
  return late ? <><ClockIcon /><span className="sr-only">{w.sending}</span></> : null;
}

function Meta({ line, out, seen, lang, w, className = '' }: { line: ChatLine; out: OutEntry | null; seen: boolean; lang: string; w: ChatWords; className?: string }) {
  return (
    <span className={`lvc-meta ${className}`} dir={lang === 'en' ? 'ltr' : 'rtl'} data-seen={seen || undefined}>
      {line.edited && !line.deleted && <span>{w.edited}</span>}
      <time dateTime={line.created_at}>{clockText(line.created_at, lang)}</time>
      {line.mine && !line.deleted && (
        // The width is there from the start, so the tick never pushes the last word to a new line.
        <span style={{ display: 'inline-grid', placeItems: 'center', width: 15, height: 12 }}>
          {out ? (out.state === 'failed' ? null : <PendingIcon at={out.createdAt} w={w} />) : seen ? <TicksIcon /> : <TickIcon />}
          {!out && <span className="sr-only">{seen ? w.seen : w.sent}</span>}
        </span>
      )}
    </span>
  );
}

function Words({ text, actions }: { text: string; actions: RowActions }) {
  const navigate = useNavigate();
  return (
    <>
      {parseText(text).map((p, i) => {
        if (p.t === 'text') return p.v;
        if (p.t === 'phone') return <a key={i} className="lvc-ltr" href={p.href}>{p.v}</a>;
        if (p.t === 'order') {
          const href = actions.orderHref(p.id);
          if (!href) return p.v;
          return <a key={i} className="lvc-ltr" href={href} onClick={(e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); navigate(href); } }}>{p.v}</a>;
        }
        return <a key={i} className="lvc-ltr" href={p.href} target="_blank" rel="noopener noreferrer nofollow">{p.v}</a>;
      })}
    </>
  );
}

export function quoteText(q: { kind: string; body: string | null; deleted?: boolean; mine: boolean }, w: ChatWords): string {
  if (q.deleted) return q.mine ? w.deletedMine : w.deletedTheirs;
  const kind = kindWord(q.kind, w);
  const body = (q.body ?? '').replace(/\s+/g, ' ').trim();
  // «…»: a text whose words are not known here (src/lib/chatThread.ts `quoteNow`).
  return kind && body ? `${kind} · ${body}` : body || kind || '…';
}

function Quote({ q, name, w, onJump }: { q: ReplyPreview; name: string; w: ChatWords; onJump: (id: string) => void }) {
  return (
    <button type="button" className="lvc-quote" onClick={() => onJump(q.id)}>
      <b dir="auto">{name}</b>
      <span dir="auto">{quoteText(q, w)}</span>
    </button>
  );
}

/** The picture's place, known before it loads: the list must not move when it does. */
function frame(media: { w: number; h: number } | null | undefined): CSSProperties {
  const big = typeof window !== 'undefined' && window.innerWidth >= 640;
  const [maxW, maxH] = big ? [420, 400] : [340, 340];
  if (!media || !(media.w > 0) || !(media.h > 0)) return { width: 260, aspectRatio: '4 / 3' };
  // A very long or very thin picture is cropped here and whole in the viewer.
  const ratio = Math.min(2.4, Math.max(0.5, media.w / media.h));
  const scale = Math.min(maxW, maxH * ratio, Math.max(media.w, 120));
  return { width: Math.round(scale), aspectRatio: String(Math.round(ratio * 1000) / 1000) };
}

const RING = 2 * Math.PI * 21;
function Ring({ share, label, onCancel }: { share: number; label: string; onCancel: () => void }) {
  return (
    <button type="button" className="lvc-ring" aria-label={label} onClick={onCancel}>
      <svg viewBox="0 0 48 48" width={48} height={48} aria-hidden="true">
        <circle cx="24" cy="24" r="21" />
        <circle cx="24" cy="24" r="21" strokeDasharray={RING} strokeDashoffset={RING * (1 - Math.max(0.04, share))} />
      </svg>
      <CloseIcon />
    </button>
  );
}

function Picture({ line, rowKey, w, actions, children }: { line: ChatLine; rowKey: string; w: ChatWords; actions: RowActions; children?: ReactNode }) {
  const [broken, setBroken] = useState(false);
  const fileUrl = localPreview(line) ?? line.fileUrl;
  if (!fileUrl || broken) {
    return <span className="lvc-none"><PictureIcon size={24} />{broken ? w.photoBroken : ''}</span>;
  }
  return (
    <>
      <button type="button" data-chat-image aria-label={w.openPhoto} onClick={() => actions.photo(rowKey)} style={{ display: 'block', width: '100%', height: '100%' }}>
        <img referrerPolicy="no-referrer" src={fileUrl} alt="" draggable={false} decoding="async" onError={() => setBroken(true)} />
      </button>
      {children}
    </>
  );
}

/** Why it did not go, in the reader's language; the sentences load on the first refusal. */
function useReason(out: OutEntry | null, w: ChatWords): string {
  const { lang } = useLanguage();
  const [text, setText] = useState('');
  const err = out?.state === 'failed' ? out.error : undefined;
  const isFile = !!out && out.kind !== 'text';
  useEffect(() => {
    setText('');
    if (!err) return;
    const fallback = isFile ? w.sendFailed : '';
    if (!(err instanceof ApiError)) {
      setText(attachmentErrorText(err, fallback));
      return;
    }
    let alive = true;
    void import('../../../lib/refusalStrings').then(({ apiRefusal }) => alive && setText(apiRefusal(err, lang, fallback)), () => {});
    return () => { alive = false; };
  }, [err, lang, isFile, w]);
  return text;
}

function Failed({ out, w, actions }: { out: OutEntry; w: ChatWords; actions: RowActions }) {
  const reason = useReason(out, w);
  return (
    <div className="lvc-fail" role="group" aria-label={w.failed} data-chat-failed>
      <span><AlertIcon size={14} />{w.failed}</span>
      <button type="button" onClick={() => actions.retry(out.clientId)}>{w.retry}</button>
      <button type="button" onClick={() => actions.remove(out.clientId)}>{w.remove}</button>
      {reason && <small>{reason}</small>}
    </div>
  );
}

function MessageRow(p: MessageRowProps) {
  const { line, out, w, lang, actions, rowKey, name } = p;
  const { loc } = useLanguage();

  if (line.system) {
    return (
      <div className="lvc-row" data-line={rowKey} data-sys data-enter={p.enter || undefined} data-flash={p.flash || undefined}>
        <SystemEventCard card={line.card ?? null} fallback={line.body} withCard={p.withCard} />
      </div>
    );
  }

  const meta = (className = '') => <Meta line={line} out={out} seen={p.seen} lang={lang} w={w} className={className} />;
  const quote = line.reply_to && !line.deleted ? <Quote q={line.reply_to} name={p.quoteName || (line.reply_to.mine ? w.you : name)} w={w} onJump={actions.jump} /> : null;
  const big = !quote && !line.card && !line.link && line.kind === 'text' && !line.deleted ? emojiOnly(line.body) : 0;
  const busy = !!out && out.kind !== 'text' && out.state !== 'failed' && !out.fileKey;
  const ring = busy ? <Ring share={out.progress} label={w.cancel} onCancel={() => actions.remove(out.clientId)} /> : null;

  let fill = true;
  let wide = false;
  let content: ReactNode;
  if (line.deleted) {
    const file = p.evidence && isAttachmentKind(line.kind) ? line.fileUrl : null;
    const seen = line.kind === 'image' || line.kind === 'video';
    content = (
      <>
        {file && (
          <div className={seen ? 'lvc-pic' : 'lvc-file'} data-in data-chat-evidence style={line.kind === 'video' ? { width: 300, aspectRatio: '16 / 9' } : seen ? frame(null) : undefined}>
            {line.kind === 'image' ? <Picture line={line} rowKey={rowKey} w={w} actions={actions} /> : <ChatAttachment kind={line.kind as ChatAttachmentKind} url={file} loc={loc} />}
          </div>
        )}
        <div className="lvc-t lvc-gone">
          {line.mine ? w.deletedMine : w.deletedTheirs}
          {p.evidence && line.body && <span dir="auto" style={{ display: 'block', textDecoration: 'line-through' }}>{line.body}</span>}
          {meta()}
        </div>
      </>
    );
  } else if (line.card) {
    fill = false;
    wide = true;
    content = <>{quote}<ChatCardView card={line.card} mine={line.mine} fallback={line.body} /></>;
  } else if (line.link) {
    fill = false;
    wide = true;
    content = <>{quote}<LinkBubble link={line.link} /></>;
  } else if (line.kind === 'image' || line.kind === 'video') {
    const captioned = !!quote || !!line.body;
    const clip = line.kind === 'video';
    const url = localPreview(line) ?? line.fileUrl;
    content = (
      <>
        {quote}
        <div className="lvc-pic" data-in={captioned || undefined} data-no-swipe={clip || undefined} style={clip && !line.media ? { width: 300, aspectRatio: '16 / 9' } : frame(line.media)}>
          {clip
            ? url ? <ChatAttachment kind="video" url={url} loc={loc} /> : <span className="lvc-none">{w.video}</span>
            : <Picture line={line} rowKey={rowKey} w={w} actions={actions} />}
          {ring && <span className="lvc-up">{ring}</span>}
          {!line.body && !clip && meta()}
        </div>
        {line.body ? <div className="lvc-t" data-cap dir="auto"><Words text={line.body} actions={actions} />{meta()}</div> : clip ? <div className="lvc-foot"><span />{meta()}</div> : null}
      </>
    );
  } else if (isAttachmentKind(line.kind)) {
    const url = localPreview(line) ?? line.fileUrl;
    content = (
      <>
        {quote}
        {line.kind === 'audio' && url
          ? <VoicePlayer url={url} w={w} meta={line.body ? null : meta()} />
          : <div className="lvc-file">{url ? <ChatAttachment kind={line.kind as ChatAttachmentKind} url={url} loc={loc} /> : w.file}</div>}
        {ring && <div className="lvc-file">{ring}</div>}
        {line.body
          ? <div className="lvc-t" data-cap dir="auto"><Words text={line.body} actions={actions} />{meta()}</div>
          : line.kind === 'audio' && url ? null : <div className="lvc-foot"><span />{meta()}</div>}
      </>
    );
  } else if (big) {
    fill = false;
    content = <><div className="lvc-big" style={big > 1 ? { fontSize: 36 } : undefined}>{line.body}</div>{meta('lvc-under')}</>;
  } else {
    content = <>{quote}<div className="lvc-t" dir="auto"><Words text={line.body ?? ''} actions={actions} />{meta()}</div></>;
  }

  const reactions = line.deleted ? [] : line.reactions ?? [];
  return (
    <div
      className="lvc-row"
      data-line={rowKey}
      data-mine={line.mine || undefined}
      data-first={p.first || undefined}
      data-last={p.last || undefined}
      data-wide={wide || undefined}
      data-enter={p.enter || undefined}
      data-flash={p.flash || undefined}
    >
      {!line.mine && (
        <span className="lvc-av" data-on={p.last || undefined} aria-hidden="true">
          {p.last && (p.avatar ? <VariantImg sizes="28px" referrerPolicy="no-referrer" src={p.avatar} alt="" /> : (name || '?').charAt(0).toUpperCase())}
        </span>
      )}
      <div className="lvc-col">
        {p.named && p.first && !line.mine && !line.system && <b dir="auto" className="block px-1 pb-0.5 text-xs font-semibold text-text-secondary truncate">{name}</b>}
        <div className="lvc-bub" role="article" tabIndex={p.tab ? 0 : -1} data-fill={fill || undefined} data-open={p.open || undefined}>
          <span className="sr-only">{line.mine ? w.you : name}</span>
          {content}
          {p.evidence && line.earlier_texts?.map((t, i) => (
            <div key={i} className="lvc-was" data-chat-earlier>
              <b>{w.beforeEdit} · <time dateTime={t.replaced_at}>{clockText(t.replaced_at, lang)}</time></b>
              <span dir="auto">{t.body || w.noText}</span>
            </div>
          ))}
        </div>
        {(line.card || line.link) && !line.deleted ? meta('lvc-under') : null}
        {reactions.length > 0 && (
          <div className="lvc-reacts">
            {reactions.map((r) =>
              line.can?.react ? (
                <button key={r.emoji} type="button" data-on={r.mine || undefined} aria-pressed={r.mine} aria-label={`${r.mine ? w.unreact : w.react} ${r.emoji}`} onClick={() => actions.react(line, r.mine ? null : r.emoji)}>
                  {r.emoji}{r.count > 1 && <b>{r.count}</b>}
                </button>
              ) : (
                <span key={r.emoji} data-on={r.mine || undefined}>{r.emoji}{r.count > 1 && <b>{r.count}</b>}</span>
              )
            )}
          </div>
        )}
        {out?.state === 'failed' && <Failed out={out} w={w} actions={actions} />}
      </div>
      {!out && hasMenu(line) && (
        <button type="button" className="lvc-more" tabIndex={-1} aria-label={w.options} aria-haspopup="menu" aria-expanded={p.open} onClick={() => actions.menu(rowKey)}>
          <MoreIcon />
        </button>
      )}
      {line.can?.reply && <span className="lvc-swipe" aria-hidden="true"><ReplyIcon /></span>}
    </div>
  );
}

/**
 * A LINK'S LINE (§9.4): the card the server stored with the message, with its
 * title, host, our copy of the picture and «request a print» on a model page,
 * in place of the bare address.
 */
function LinkBubble({ link }: { link: ChatLink }) {
  return (
    <div data-chat-link>
      <LinkCard card={link} variant="compact" />
    </div>
  );
}

export default memo(MessageRow);
