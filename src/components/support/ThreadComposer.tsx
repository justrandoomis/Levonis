/**
 * WHERE A TICKET, A COMPLAINT OR AN ORDER'S THREAD IS ANSWERED (DECISIONS row 390).
 *
 * It owns its text, so a key draws this box and not the conversation above it.
 * With a mouse and keyboard Enter sends and Shift+Enter breaks the line; on a
 * phone Enter breaks the line, because there the button is under the thumb.
 * What is picked, pasted or dropped waits in the tray with its caption.
 *
 * What is not sent is kept under the account and the thread, with the line it
 * answers: 300 ms after the last key, and at once when the page or the thread
 * is left. An edit in progress has its own text and never becomes a draft.
 *
 * Microphone, camera and other files are the order thread's: a ticket's route
 * takes pictures and clips.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';
import { Camera, Check, FileText, Mic, Paperclip, Send, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { readDraft, writeDraft } from '../../lib/chatCache';
import type { ReplyPreview } from '../../lib/chatThread';
import { POINTER_FINE_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { formatElapsed, useVoiceRecorder } from '../../lib/voiceRecorder';
import { IconButton } from '../ui/Button';

/** The box grows to this, then scrolls inside itself. */
const BOX_MAX_PX = 160;
const FILES_MAX = 6;
const SAVE_MS = 300;
export const MAX_BODY = 4000;
/** Shorter than this is a slip of the finger, not a voice message. */
const MIN_VOICE_S = 1;

/** What a composer lends the quick-reply picker, which only the desk loads. */
export interface ComposerExtras {
  button: React.ReactNode;
  /** Desk tools occupy their own row, leaving the full reply width on a phone. */
  tools?: React.ReactNode;
  dismiss?: () => void;
  panel: React.ReactNode;
  onKeyDown: (e: React.KeyboardEvent) => boolean;
  readSlash: (el: HTMLTextAreaElement) => void;
  inputProps: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
}
export type UseExtras = (o: {
  value: string;
  onChange: (next: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  customerText?: string | null;
  disabled?: boolean;
  maxLength?: number;
}) => ComposerExtras;
const noExtras: UseExtras = () => ({ button: null, panel: null, onKeyDown: () => false, readSlash: () => undefined, inputProps: {} });

export interface PickedFile {
  file: File;
  url: string;
  media: { w: number; h: number } | null;
}
export interface ComposerHandle {
  add: (files: File[]) => void;
  focus: () => void;
}

type Hook = Record<`data-${string}`, string>;

export interface ThreadComposerProps {
  userId: string;
  /** The draft's name. Mount another composer for another thread (`key`). */
  threadKey: string;
  placeholder: string;
  onSend: (text: string, files: PickedFile[]) => void;
  /** The picker's `accept`; what is dropped or pasted is held to `takes`. */
  accept?: string;
  takes?: (file: File) => boolean;
  attachLabel: string;
  focusOnOpen?: boolean;
  customerText?: string | null;
  useExtras?: UseExtras;
  className?: string;
  /** The names tests and scripts know the parts by. */
  hooks?: { root?: Hook; input?: Hook; send?: Hook; attach?: Hook; file?: Hook };
  camera?: boolean;
  onVoice?: (file: File) => void;
  onEdit?: (text: string) => void;
  onStop?: () => void;
  /** What stands above the box: the line being answered or edited. */
  bar?: React.ReactNode;
  reply?: ReplyPreview | null;
  editing?: { id: string; text: string; mayBeEmpty: boolean } | null;
  onSaveEdit?: (id: string, text: string) => void;
  onCancel?: () => void;
  /** ↑ in an empty box. */
  onEditLast?: () => void;
}

const media = (f: File) => f.type.startsWith('image/') || f.type.startsWith('video/');
/** A press on a button of the composer leaves the focus, and so a phone's keyboard, where it is. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

const ThreadComposer = forwardRef<ComposerHandle, ThreadComposerProps>(function ThreadComposer(p, handle) {
  const { userId, threadKey, editing = null, reply = null, takes = media, useExtras = noExtras, hooks = {}, focusOnOpen = false } = p;
  const { loc } = useLanguage();
  const fine = useMediaQuery(POINTER_FINE_QUERY);
  const [draft, setDraft] = useState(() => readDraft(userId, threadKey)?.text ?? '');
  const [fixed, setFixed] = useState('');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const voice = useVoiceRecorder();

  const text = editing ? fixed : draft;
  const change = (next: string) => {
    if (editing) setFixed(next);
    else {
      setDraft(next);
      p.onEdit?.(next);
    }
  };
  const extras = useExtras({
    value: text,
    onChange: change,
    inputRef,
    customerText: p.customerText,
    disabled: !!editing || voice.recording,
    maxLength: MAX_BODY,
  });

  // ---------------------------------------------------------------- what is kept

  const kept = useRef({ text: draft, replyTo: reply });
  kept.current = { text: draft, replyTo: reply };
  const keep = useCallback(() => writeDraft(userId, threadKey, kept.current), [userId, threadKey]);
  useEffect(() => {
    const t = setTimeout(keep, SAVE_MS);
    return () => clearTimeout(t);
  }, [draft, reply, keep]);
  useEffect(() => {
    window.addEventListener('pagehide', keep);
    return () => {
      window.removeEventListener('pagehide', keep);
      keep();
    };
  }, [keep]);

  // ---------------------------------------------------------------- files

  const held = useRef(files);
  held.current = files;
  /** More were chosen than one send takes. */
  const [full, setFull] = useState(false);

  const take = useCallback(
    (list: File[]) => {
      const wanted = list.filter(takes);
      if (!wanted.length) return false;
      const room = Math.max(0, FILES_MAX - held.current.length);
      setFull(wanted.length > room);
      const picked = wanted.slice(0, room).map((file) => ({ file, url: media(file) ? URL.createObjectURL(file) : '', media: null }));
      // Counted at once: two drops can come before the next draw.
      held.current = [...held.current, ...picked];
      setFiles((prev) => [...prev, ...picked]);
      for (const f of picked) {
        if (!f.file.type.startsWith('image/')) continue;
        // Its size, before it leaves: the bubble has its place before the picture loads.
        const img = new Image();
        img.onload = () => setFiles((prev) => prev.map((x) => (x.url === f.url ? { ...x, media: { w: img.naturalWidth, h: img.naturalHeight } } : x)));
        img.src = f.url;
      }
      return true;
    },
    [takes]
  );
  const focus = useCallback(() => {
    const el = inputRef.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useImperativeHandle(handle, () => ({ add: (list) => void (take(list) && focus()), focus }), [take, focus]);
  useEffect(() => () => held.current.forEach((f) => f.url && URL.revokeObjectURL(f.url)), []);
  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = [...(e.target.files ?? [])];
    // Cleared before anything else: the same file picked twice fires no `change`.
    e.target.value = '';
    take(list);
  };

  // ---------------------------------------------------------------- the box

  // As tall as what is written, to a limit. No animation: it would cost a layout on every frame.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(BOX_MAX_PX, el.scrollHeight + 2)}px`;
    // A short visual viewport may impose a smaller CSS max-height.
    el.style.overflowY = 'auto';
  }, [text, voice.recording]);
  useEffect(() => {
    // Never under a thumb: opening a thread must not raise the keyboard.
    if (focusOnOpen && fine) focus();
  }, [focusOnOpen, fine, focus]);
  useLayoutEffect(() => {
    if (editing) setFixed(editing.text);
    // Only which line is edited decides; its text is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);
  useEffect(() => {
    if (!editing && !reply) return;
    const f = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id, reply?.id]);

  const body = text.trim();
  const ready = editing ? !!body || editing.mayBeEmpty : !!body || files.length > 0;
  const submit = () => {
    if (!ready) return;
    extras.dismiss?.();
    p.onStop?.();
    if (editing) {
      p.onSaveEdit?.(editing.id, body);
      return;
    }
    p.onSend(body, files);
    // Each sent file gets its own address from the outbox; these were the tray's.
    files.forEach((f) => f.url && URL.revokeObjectURL(f.url));
    setFiles([]);
    setFull(false);
    setDraft('');
    kept.current = { text: '', replyTo: null };
    keep();
    inputRef.current?.focus({ preventScroll: true });
  };
  const sendVoice = async () => {
    if (voice.elapsed < MIN_VOICE_S) {
      voice.cancel();
      return;
    }
    const file = await voice.stop();
    if (file) p.onVoice?.(file);
  };

  const voiceError =
    voice.error === 'denied'
      ? loc('الميكروفون غير مسموح. فعّله من إعدادات المتصفح ثم حاول مجددًا.', 'The microphone is blocked. Allow it in your browser settings, then try again.', 'مایکرۆفۆن ڕێگەپێدراو نییە. لە ڕێکخستنەکانی وێبگەڕ چالاکی بکە و دووبارە هەوڵ بدەوە.')
      : voice.error === 'failed'
        ? loc('تعذّر بدء التسجيل. حاول مجددًا.', 'The recording could not start. Try again.', 'تۆمارکردن دەستی پێ نەکرد. دووبارە هەوڵ بدەوە.')
        : '';
  const words = {
    discard: loc('إلغاء التسجيل', 'Discard the recording', 'هەڵوەشاندنەوەی تۆمار'),
    sendVoice: loc('إرسال الرسالة الصوتية', 'Send the voice message', 'ناردنی نامەی دەنگی'),
    record: loc('تسجيل رسالة صوتية', 'Record a voice message', 'تۆمارکردنی نامەی دەنگی'),
    photo: loc('التقاط صورة', 'Take a photo', 'وێنە بگرە'),
    send: editing ? loc('حفظ التعديل', 'Save the edit', 'پاشەکەوتی دەستکاری') : loc('إرسال', 'Send', 'ناردن'),
  };
  // Four buttons share a phone's width with the box: its prompt is one word there.
  const prompt = p.camera && !fine ? loc('رسالة', 'Message', 'نامە') : p.placeholder;
  const mic = !!p.onVoice && voice.supported && !ready && !editing;

  return (
    <div className={p.className} data-desk-composer={extras.tools ? '' : undefined} {...hooks.root}>
      <div className="relative mx-auto max-w-3xl">
        {extras.panel}
        {!editing && !voice.recording && extras.tools}
        {p.bar}
        {files.length > 0 && !editing && (
          <ul className="mb-2 flex flex-wrap gap-2" data-composer-tray aria-label={loc('المرفقات', 'Attachments', 'هاوپێچەکان')}>
            {files.map((f, i) => (
              <li key={f.url || `${f.file.name}-${i}`} className="relative">
                {f.file.type.startsWith('video/') ? (
                  <video src={f.url} muted playsInline preload="metadata" className="h-16 w-16 rounded-lg bg-black object-cover" />
                ) : f.url ? (
                  <span className="block h-16 w-16 rounded-lg bg-surface-raised" style={{ backgroundImage: `url("${f.url}")`, backgroundSize: 'cover', backgroundPosition: 'center' }} role="img" aria-label={f.file.name} />
                ) : (
                  <span className="flex h-16 items-center gap-2 rounded-lg bg-surface-raised px-3 text-xs text-text-secondary">
                    <FileText className="h-4 w-4 shrink-0" aria-hidden />
                    <bdi className="truncate" style={{ maxWidth: 140 }}>{f.file.name}</bdi>
                  </span>
                )}
                <button
                  type="button"
                  onMouseDown={keepFocus}
                  onClick={() => {
                    if (f.url) URL.revokeObjectURL(f.url);
                    setFiles((prev) => prev.filter((_, at) => at !== i));
                    setFull(false);
                  }}
                  aria-label={`${loc('إزالة المرفق', 'Remove attachment', 'لابردنی هاوپێچ')}: ${f.file.name}`}
                  className="lv-button lv-button-secondary absolute -top-2 -end-2 min-h-7 w-7 rounded-full px-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {full && !editing && (
          <p role="alert" className="mb-2 text-xs text-danger" data-composer-full>
            {loc(`حتى ${FILES_MAX} ملفات في الرسالة الواحدة. لم يُضف الباقي.`, `Up to ${FILES_MAX} files in one message. The rest were not added.`, `تا ${FILES_MAX} فایل لە یەک نامەدا. ئەوانی تر زیاد نەکران.`)}
          </p>
        )}
        {voiceError && (
          <p role="alert" className="mb-2 text-xs text-danger">
            {voiceError}
          </p>
        )}
        {voice.recording ? (
          // Recording replaces the box: one thing to do, send it or throw it away, and the running time says the microphone is on.
          <div className="flex items-center gap-2" data-order-chat-recording>
            <IconButton type="button" variant="ghost" onClick={voice.cancel} data-order-chat-voice-cancel label={words.discard} title={words.discard} icon={<X className="h-4 w-4" aria-hidden />} />
            <p className="flex min-w-0 flex-1 items-center gap-2 text-sm text-text-primary">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-danger" aria-hidden />
              <span role="status">{loc('جارٍ التسجيل', 'Recording', 'تۆمار دەکرێت')}</span>
              <span className="tabular-nums" dir="ltr">
                {formatElapsed(voice.elapsed)}
              </span>
            </p>
            <button type="button" onClick={() => void sendVoice()} data-order-chat-voice-send aria-label={words.sendVoice} title={words.sendVoice} className="lv-button lv-button-primary w-11 shrink-0 px-0">
              <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden />
            </button>
          </div>
        ) : (
          <form
            className="flex items-end gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {!editing && (
              <>
                {/* Hidden inputs, visible buttons: the browser writes a bare file input's label in its own language. */}
                <input ref={fileRef} type="file" accept={p.accept ?? 'image/*,video/*'} multiple className="hidden" onChange={onPick} {...hooks.file} />
                <IconButton type="button" variant="ghost" onClick={() => fileRef.current?.click()} label={p.attachLabel} title={p.attachLabel} icon={<Paperclip className="h-4 w-4" aria-hidden />} {...hooks.attach} />
                {p.camera && (
                  <>
                    <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" data-order-chat-camera onChange={onPick} />
                    {/* A computer has no camera to open; on a phone it gives its place to the words once there are some. */}
                    {!fine && !text && (
                      <IconButton type="button" variant="ghost" onClick={() => cameraRef.current?.click()} data-order-chat-camera-button label={words.photo} title={words.photo} icon={<Camera className="h-4 w-4" aria-hidden />} />
                    )}
                  </>
                )}
                {extras.button}
              </>
            )}
            <textarea
              ref={inputRef}
              rows={1}
              // Empty, the placeholder reads in the page's direction; written, the words decide.
              dir={text ? 'auto' : undefined}
              className="lv-input min-h-11 min-w-0 flex-1 resize-none py-2.5 text-base"
              value={text}
              onChange={(e) => {
                change(e.target.value);
                extras.readSlash(e.target);
              }}
              onSelect={(e) => extras.readSlash(e.currentTarget)}
              onBlur={p.onStop}
              onKeyDown={(e) => {
                // An input method is still choosing a word: the key belongs to it.
                if (e.nativeEvent.isComposing) return;
                if (extras.onKeyDown(e)) return;
                if (e.key === 'Escape' && (editing || reply)) {
                  e.preventDefault();
                  e.stopPropagation();
                  p.onCancel?.();
                } else if (e.key === 'ArrowUp' && !text && !editing && !e.shiftKey && !e.altKey && p.onEditLast) {
                  e.preventDefault();
                  p.onEditLast();
                } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && (fine || e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
              onPaste={(e) => {
                // Words pasted beside a picture keep going into the box.
                if (!editing && take([...e.clipboardData.files]) && !e.clipboardData.getData('text/plain')) e.preventDefault();
              }}
              maxLength={MAX_BODY}
              placeholder={files.length ? loc('أضف تعليقًا', 'Add a caption', 'سەردێڕێک زیاد بکە') : prompt}
              aria-label={p.placeholder}
              {...hooks.input}
              {...extras.inputProps}
            />
            {mic ? (
              <IconButton type="button" variant="ghost" onClick={() => void voice.start()} data-order-chat-voice label={words.record} title={words.record} icon={<Mic className="h-4 w-4" aria-hidden />} />
            ) : (
              <button type="submit" disabled={!ready} onMouseDown={keepFocus} aria-label={words.send} title={words.send} className="lv-button lv-button-primary w-11 shrink-0 px-0" {...hooks.send}>
                {editing ? <Check className="h-4 w-4" aria-hidden /> : <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden />}
              </button>
            )}
          </form>
        )}
      </div>
    </div>
  );
});

export default ThreadComposer;
