/**
 * WHERE A MESSAGE IS WRITTEN (DECISIONS row 390). It owns its text, so a
 * keystroke draws this box and not the conversation above it.
 *
 *   A box that grows to 160 px and then scrolls. With a mouse and keyboard,
 *   Enter sends and Shift+Enter breaks the line; on a phone Enter breaks the
 *   line, because there the send button is under the thumb. A word still being
 *   composed (an input method) is never sent by the Enter that ends it.
 *
 *   What is picked, pasted or dropped waits in the tray with the caption being
 *   written. The phone's keyboard stays open after sending.
 *
 *   What is not sent is kept: 300 ms after the last key and when the page goes
 *   away, with the line it answers. An edit in progress is never a draft.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type ElementType, type KeyboardEvent, type ReactNode } from 'react';
import { Mic, Plus, Send, Smile, X } from 'lucide-react';
import { readDraft, writeDraft } from '../../../lib/chatCache';
import type { ChatLine, ReplyPreview } from '../../../lib/chatThread';
import { newClientId } from '../../../lib/chatCards';
import { formatElapsed, useVoiceRecorder } from '../../../lib/voiceRecorder';
import { IconButton } from '../../ui/Button';
import { requestFileAccept } from '../../../../packages/contracts/src/requestFiles';
import { attachmentKindOfFile, CHAT_FILE_ACCEPT, type ChatAttachmentKind } from '../ChatAttachment';
import { CloseIcon } from './icons';
import { quoteText } from './MessageRow';
import { kindWord, type ChatWords } from './words';

export const MAX_BODY = 4000;
/** Shorter than this is a slip of the finger, not a voice message. */
const MIN_VOICE_MS = 700;
const EMOJI = ['😀', '😂', '😅', '😍', '😊', '😎', '🤔', '😭', '👍', '🙏', '❤️', '🔥', '✨', '🎉', '💯'];

export interface Picked {
  id: string;
  file: File;
  kind: ChatAttachmentKind;
  url: string | null;
  media: { w: number; h: number } | null;
}
export interface PlusOption {
  commerce?: boolean;
  icon: ElementType;
  label: string;
  /** One of the composer's own file pickers… */
  pick?: 'album' | 'camera' | 'file';
  /** …or something the page does. */
  onClick?: () => void;
}
export interface ComposerHandle {
  focus: () => void;
  add: (files: File[]) => void;
  /** Words for an empty box; one in use keeps its own. */
  fill: (words: string) => void;
}

export interface ComposerProps {
  chatId: string;
  uid: string;
  name: string;
  lang: string;
  w: ChatWords;
  quick: string[] | null;
  reply: ReplyPreview | null;
  editing: ChatLine | null;
  plus: PlusOption[];
  strip: ReactNode;
  onSend: (text: string, files: Picked[]) => void;
  onVoice: (file: File) => void;
  onSaveEdit: (line: ChatLine, text: string) => void;
  onCancel: () => void;
  onEditLast: () => void;
  onEdit: (text: string) => void;
  onStop: () => void;
}

const finePointer = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;
/** A press on a button of the composer leaves the focus, and so the phone's keyboard, where it is. */
const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(p, handle) {
  const { chatId, uid, w, lang, editing, reply } = p;
  const [text, setText] = useState(() => readDraft(uid, chatId)?.text ?? '');
  const [files, setFiles] = useState<Picked[]>([]);
  const [panel, setPanel] = useState<'plus' | 'emoji' | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const papers = useRef<HTMLInputElement>(null);
  const voice = useVoiceRecorder();
  const voiceFrom = useRef(0);

  const focus = useCallback(() => {
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const add = useCallback((list: File[]) => {
    if (!list.length) return;
    setPanel(null);
    setFiles((now) => [
      ...now,
      ...list.map((file) => {
        const kind = attachmentKindOfFile(file);
        return { id: newClientId(), file, kind, url: kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : null, media: null };
      }),
    ]);
  }, []);
  const fill = useCallback((words: string) => setText((now) => now || words), []);
  useImperativeHandle(handle, () => ({ focus, add, fill }), [focus, add, fill]);

  const give = (list: Picked[]) => list.forEach((f) => f.url && URL.revokeObjectURL(f.url));
  const left = useRef(files);
  left.current = files;
  useEffect(() => () => give(left.current), []);

  // ---------------------------------------------------------------- what is kept

  /** The words that were in the box when an edit took it over; they come back after it. */
  const aside = useRef<string | null>(null);
  const kept = useRef({ text, reply });
  kept.current = { text: editing ? aside.current ?? '' : text, reply };
  const keep = useCallback(() => writeDraft(uid, chatId, { text: kept.current.text, replyTo: kept.current.reply }), [uid, chatId]);
  useEffect(() => {
    if (editing) return;
    const t = setTimeout(keep, 300);
    return () => clearTimeout(t);
  }, [text, reply, editing, keep]);
  useEffect(() => {
    window.addEventListener('pagehide', keep);
    return () => {
      window.removeEventListener('pagehide', keep);
      keep();
    };
  }, [keep]);

  useLayoutEffect(() => {
    if (editing) {
      aside.current ??= text;
      setText(editing.body ?? '');
    } else if (aside.current !== null) {
      setText(aside.current);
      aside.current = null;
    }
    // Only the line being edited decides; the text of the moment is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);
  useEffect(() => {
    if (editing || reply) requestAnimationFrame(focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id, reply?.id]);
  // On a phone the keyboard opens when it is asked for, never by itself.
  useEffect(() => {
    if (finePointer()) focus();
  }, [focus]);

  // ---------------------------------------------------------------- sending

  const body = text.trim();
  const long = body.length > MAX_BODY;
  const ready = !long && (editing ? !!body || editing.kind !== 'text' : !!body || files.length > 0);

  const change = (value: string) => {
    setText(value);
    if (!editing) p.onEdit(value);
  };
  const send = () => {
    if (!ready) return;
    setPanel(null);
    p.onStop();
    if (editing) {
      p.onSaveEdit(editing, body);
      return;
    }
    p.onSend(body, files);
    // Each sent file gets its own address from the outbox; these were the tray's.
    give(files);
    setFiles([]);
    setText('');
    kept.current = { text: '', reply: null };
    keep();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && (e.ctrlKey || e.metaKey || finePointer())) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape' && (editing || reply || panel)) {
      e.preventDefault();
      if (panel) setPanel(null);
      else p.onCancel();
    } else if (e.key === 'ArrowUp' && !text && !editing && !e.shiftKey) {
      e.preventDefault();
      p.onEditLast();
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const pasted = Array.from(e.clipboardData.files);
    if (!pasted.length || editing) return;
    e.preventDefault();
    add(pasted);
  };
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    add(Array.from(e.target.files ?? []));
    e.target.value = '';
  };
  const insert = (emoji: string) => {
    const el = box.current;
    const from = el?.selectionStart ?? text.length;
    const to = el?.selectionEnd ?? from;
    change(text.slice(0, from) + emoji + text.slice(to));
    requestAnimationFrame(() => el?.setSelectionRange(from + emoji.length, from + emoji.length));
  };

  const startVoice = async () => {
    setPanel(null);
    p.onStop();
    if (await voice.start()) voiceFrom.current = performance.now();
  };
  const sendVoice = async () => {
    const short = performance.now() - voiceFrom.current < MIN_VOICE_MS;
    if (short) {
      voice.cancel();
      return;
    }
    const file = await voice.stop();
    if (file) p.onVoice(file);
  };

  const error = long ? w.tooLong : voice.error === 'denied' ? w.micDenied : voice.error === 'failed' ? w.micFailed : '';
  const sendButton = (label: string, onClick: () => void, off = false) => (
    <button type="button" aria-label={label} data-mascot="send" disabled={off} onMouseDown={keepFocus} onClick={onClick} className="lv-button lv-button-primary w-11 shrink-0 px-0">
      <Send className="w-4 h-4 rtl:-scale-x-100" strokeWidth={2.2} />
    </button>
  );

  return (
    <div data-chat-composer className="relative z-10 shrink-0 bg-surface border-t border-border-subtle/70 pb-[max(env(safe-area-inset-bottom),0.5rem)]">
      <input type="file" multiple accept="image/*" className="hidden" ref={album} onChange={onPick} />
      <input type="file" accept="image/*" capture="environment" className="hidden" ref={camera} onChange={onPick} />
      <input type="file" multiple accept={`${CHAT_FILE_ACCEPT},${requestFileAccept(['model'])}`} className="hidden" ref={papers} onChange={onPick} data-chat-document-input />

      {p.strip}

      {p.quick && !text && !files.length && !editing && !reply && !panel && !voice.recording && (
        <div data-chat-suggestions role="group" className="flex overflow-x-auto overscroll-x-contain px-3 sm:px-4 pt-2 gap-2 hide-scrollbar w-full" aria-label={w.quick}>
          {p.quick.map((s) => (
            <button
              type="button"
              key={s}
              onMouseDown={keepFocus}
              onClick={() => { change(s); focus(); }}
              className="whitespace-nowrap min-h-11 bg-surface-raised px-3 py-1.5 rounded-full text-xs text-text-secondary font-semibold hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      {(editing || reply) && (
        <div className="lvc-bar" data-chat-reply={editing ? 'edit' : 'reply'}>
          <div className="lvc-quote">
            <b dir="auto">{editing ? w.editing : `${w.replyTo} ${reply!.mine ? w.you : p.name}`}</b>
            <span dir="auto">{quoteText(editing ?? reply!, w)}</span>
          </div>
          <button type="button" className="lvc-x" aria-label={editing ? w.cancelEdit : w.cancelReply} onMouseDown={keepFocus} onClick={p.onCancel}><CloseIcon /></button>
        </div>
      )}

      {files.length > 0 && !editing && (
        <ul className="lvc-tray" aria-label={w.picked} data-chat-tray>
          {files.map((f, i) => (
            <li key={f.id}>
              {f.kind === 'image' && f.url ? (
                <img
                  src={f.url}
                  alt={f.file.name}
                  onLoad={(e) => {
                    const { naturalWidth: wide, naturalHeight: high } = e.currentTarget;
                    if (wide && high) setFiles((now) => now.map((x) => (x.id === f.id ? { ...x, media: { w: wide, h: high } } : x)));
                  }}
                />
              ) : f.kind === 'video' && f.url ? (
                <video src={f.url} muted playsInline preload="metadata" />
              ) : (
                <p>{kindWord(f.kind, w)}<bdi>{f.file.name.slice(0, 24)}</bdi></p>
              )}
              <button
                type="button"
                aria-label={`${w.remove}: ${f.file.name || kindWord(f.kind, w)} (${i + 1})`}
                onMouseDown={keepFocus}
                onClick={() => {
                  give([f]);
                  setFiles((now) => now.filter((x) => x.id !== f.id));
                }}
              >
                <CloseIcon size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && <p role="alert" id="lvc-error" className="lv-alert lv-alert-danger mx-3 mt-2 text-xs">{error}</p>}

      {voice.recording ? (
        // Recording replaces the bar: one thing to do, send it or throw it away, and the running time says the microphone is on.
        <div data-chat-recording className="px-3 sm:px-4 py-2 flex items-center gap-2">
          <IconButton onClick={() => voice.cancel()} label={w.discard} icon={<X className="w-5 h-5" strokeWidth={1.5} />} />
          <p className="flex-1 min-h-11 flex items-center gap-2 text-sm text-text-primary">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" aria-hidden="true" />
            <span role="status">{w.recording}</span>
            <span className="tabular-nums" dir="ltr">{formatElapsed(voice.elapsed)}</span>
          </p>
          {sendButton(w.sendVoice, () => void sendVoice())}
        </div>
      ) : (
        <div className="px-3 sm:px-4 py-2 flex items-end gap-2">
          {!editing && (
            <IconButton
              data-chat-plus
              data-mascot="upload"
              label={w.attach}
              aria-expanded={panel === 'plus'}
              onMouseDown={keepFocus}
              onClick={() => setPanel(panel === 'plus' ? null : 'plus')}
              icon={
                <span className={`inline-flex transition-transform duration-200 ${panel === 'plus' ? 'rotate-45' : 'rotate-0'}`}>
                  <Plus className="w-5 h-5" strokeWidth={1.5} />
                </span>
              }
            />
          )}
          <div className="flex-1 min-w-0 min-h-11 lv-well rounded-lg flex items-end px-3 border border-[var(--clay-field)] focus-within:border-focus relative">
            <div className="lvc-grow" data-v={text}>
              <textarea
                ref={box}
                rows={1}
                dir="auto"
                value={text}
                onChange={(e) => change(e.target.value)}
                onBlur={p.onStop}
                onFocus={() => setPanel((now) => (now === 'plus' ? null : now))}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                placeholder={files.length ? w.caption : w.placeholder}
                aria-label={w.text}
                aria-invalid={long || undefined}
                aria-describedby={error ? 'lvc-error' : undefined}
                autoComplete="off"
                data-chat-input
                // An empty box takes its side from the page, not from a placeholder the browser cannot read.
                style={text ? undefined : { direction: lang === 'en' ? 'ltr' : 'rtl' }}
              />
            </div>
            <button
              type="button"
              aria-label={w.emoji}
              aria-expanded={panel === 'emoji'}
              onMouseDown={keepFocus}
              className={`${panel === 'emoji' ? 'text-gold' : 'text-text-secondary'} min-w-10 min-h-11 inline-flex items-center justify-center hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded-md ms-1`}
              onClick={() => setPanel(panel === 'emoji' ? null : 'emoji')}
            >
              <Smile className="w-5 h-5" strokeWidth={1.5} />
            </button>
          </div>
          {/* A browser with no recorder gets no microphone, rather than one that fails on every tap. */}
          {ready || long || editing || !voice.supported
            ? sendButton(editing ? w.save : w.send, send, !ready)
            : <IconButton onClick={() => void startVoice()} data-chat-voice label={w.record} title={w.record} icon={<Mic className="w-5 h-5" strokeWidth={1.5} />} />}
        </div>
      )}

      {/* Part of the composer's flow: they make room for themselves and never cover the last message. */}
      {panel === 'emoji' && (
        <div className="px-3 sm:px-4 py-3 overflow-y-auto" style={{ maxHeight: '28dvh' }}>
          <div className="flex flex-wrap gap-1.5 justify-between" role="group" aria-label={w.emoji}>
            {EMOJI.map((emoji) => (
              <button type="button" key={emoji} onMouseDown={keepFocus} onClick={() => insert(emoji)} className="min-w-11 min-h-11 rounded-md text-xl hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}
      {panel === 'plus' && (
        <div role="group" aria-label={w.attach} style={{ maxHeight: 'min(45dvh, 24rem)' }} className="mx-3 sm:mx-4 overflow-y-auto overscroll-contain border-t border-border-subtle divide-y divide-border-subtle motion-safe:animate-in motion-safe:slide-in-from-bottom-2 motion-safe:fade-in">
          {[true, false].map((commerce) => (
            <div key={String(commerce)} className="grid grid-cols-2 sm:grid-cols-3 gap-2 px-1 py-3 empty:hidden">
              {p.plus.filter((opt) => !!opt.commerce === commerce).map((opt) => (
                <button
                  type="button"
                  key={opt.label}
                  onClick={() => {
                    setPanel(null);
                    if (opt.pick) ({ album, camera, file: papers })[opt.pick].current?.click();
                    else opt.onClick?.();
                  }}
                  className={`min-h-12 flex items-center gap-2 rounded-xl px-2.5 py-2 text-start text-sm font-medium text-text-primary hover:bg-surface-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${commerce ? 'bg-surface-raised' : ''}`}
                >
                  <opt.icon className={`size-5 shrink-0 ${commerce || opt.pick === 'file' ? 'text-gold' : 'text-text-secondary'}`} strokeWidth={1.75} aria-hidden />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{opt.label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export default Composer;
