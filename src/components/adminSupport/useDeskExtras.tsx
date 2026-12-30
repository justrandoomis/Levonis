/**
 * THE DESK'S COMPOSER EXTRAS: the quick replies (./useQuickReplies.tsx, which
 * has no way to send) and «مسودة Claude» beside them (admin redesign,
 * 2026-12-14).
 *
 * THE DRAFT ONLY FILLS THE BOX. The button asks the server for a first draft
 * of the team's next line (worker/lib/assist/ai/staffDraft.ts: the owner's
 * Claude switch, the Sorani switch, the budget) and puts it in the box — after
 * what is already typed, never over it. A person reads it, fixes the `[…]`
 * gaps and presses send. Nothing here sends.
 *
 * The button shows only while the owner's switch is on. Recheck for a new
 * thread or after reconnecting. The server still decides on every press.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, IconButton } from '../ui/Button';
import type { UseExtras } from '../support/ThreadComposer';
import { useQuickReplies } from './useQuickReplies';
import { consoleStrings } from './strings';

type Status = { enabled: boolean; ckb: boolean };

/** Whether the owner's Claude switch is on, or null while asking. */
export function useDraftStatus(): Status | null {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    let live = true;
    const check = () => {
      if (document.hidden) return;
      void api.get<Status>('/api/support/admin/draft-status', { mascot: 'silent' })
        .then((d) => { if (live) setStatus(d); })
        .catch(() => { /* A transient failure must not disable drafts for the whole session. */ });
    };
    check();
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      live = false;
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return status;
}

export type DraftTarget = { kind: 'ticket' | 'chat'; id: string };

export const draftPath = (t: DraftTarget) =>
  t.kind === 'ticket' ? `/api/support/admin/tickets/${encodeURIComponent(t.id)}/draft` : `/api/admin/chats/${encodeURIComponent(t.id)}/draft`;

/** The words for a refused draft, by the server's code — never its raw text. */
export function draftRefusal(code: string | undefined, cs: ReturnType<typeof consoleStrings>): string {
  if (code === 'AI_OFF') return cs.draftOff;
  if (code === 'CKB_OFF') return cs.draftCkbOff;
  if (code === 'NOTHING_TO_ANSWER') return cs.draftNothing;
  if (code === 'AI_BUSY' || code === 'RATE_LIMITED') return cs.draftLimit;
  if (code === 'AI_UNAVAILABLE') return cs.draftUnavailable;
  if (code === 'TIMEOUT') return cs.draftTimeout;
  if (code === 'NETWORK') return cs.draftOffline;
  return cs.draftFailed;
}

/** The composer's extras for one thread: build it once per thread (`useMemo`). */
export function deskExtras(target: DraftTarget): UseExtras {
  return function useDeskExtras(o) {
    const path = draftPath(target);
    const { lang, loc } = useLanguage();
    const cs = consoleStrings(lang);
    const on = useDraftStatus()?.enabled === true;
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState('');
    const [inserted, setInserted] = useState<{ before: string; after: string; local: boolean } | null>(null);
    const pending = useRef<AbortController | null>(null);
    const cancel = () => {
      pending.current?.abort();
      pending.current = null;
      setBusy(false);
      setFailure('');
      setInserted(null);
    };
    // A late response must never land in another conversation, an edit,
    // a recording, or the empty box after a staff member already replied.
    useLayoutEffect(() => {
      cancel();
      return () => pending.current?.abort();
    }, [path, o.disabled, o.customerText]);
    useEffect(() => {
      if (inserted && inserted.after !== o.value) setInserted(null);
    }, [inserted, o.value]);
    const quick = useQuickReplies({
      ...o,
      desk: true,
      onChange: (value) => {
        cancel();
        o.onChange(value);
      },
    });
    const insert = (text: string, local: boolean) => {
      const el = o.inputRef.current;
      if (!el) return;
      // Read the live editor, including anything typed during the request.
      const before = el.value;
      const now = before.trimEnd();
      const after = now ? `${now}\n\n${text}` : text;
      if (o.maxLength && after.length > o.maxLength) {
        setFailure(loc('لا تتّسع الرسالة للمسودة. اختصر النص أولًا.', 'Shorten the message to make room for the draft.', 'بۆ ڕەشنووسەکە نامەکە کورت بکەوە.'));
        return;
      }
      setInserted({ before, after, local });
      o.onChange(after);
      requestAnimationFrame(() => {
        if (!el.isConnected || el.value !== after) return;
        const gap = /\[[^\]]+\]/.exec(text);
        const start = gap ? after.length - text.length + gap.index : after.length;
        if (document.activeElement === document.body || document.activeElement === el) el.focus({ preventScroll: true });
        el.setSelectionRange(start, start + (gap?.[0].length ?? 0));
      });
    };
    const draft = async () => {
      if (pending.current || o.disabled) return;
      quick.dismiss();
      const request = new AbortController();
      pending.current = request;
      setFailure('');
      setInserted(null);
      setBusy(true);
      try {
        // Allow for the server's 30-second provider deadline and the mobile round trip.
        const r = await api.post<{ draft: string }>(path, {}, {
          mascot: 'silent', timeoutMs: 40_000, signal: request.signal,
        });
        if (request.signal.aborted) return;
        const text = typeof r.draft === 'string' ? r.draft.trim() : '';
        if (!text) throw new ApiError(502, 'empty', 'AI_FAILED');
        insert(text, false);
      } catch (e) {
        if (request.signal.aborted || (e instanceof ApiError && e.code === 'ABORTED')) return;
        const code = e instanceof ApiError ? e.code : undefined;
        // A reviewed template can rescue a provider outage. Permission,
        // language and owner refusals always stand. Never change existing copy.
        if (code && ['AI_FAILED', 'AI_UNAVAILABLE', 'TIMEOUT', 'NETWORK'].includes(code)
            && quick.fallback && !o.value && !o.inputRef.current?.value) {
          insert(quick.fallback, true);
        } else {
          setFailure(draftRefusal(code, cs));
        }
      } finally {
        if (pending.current === request) {
          pending.current = null;
          setBusy(false);
        }
      }
    };
    const tools = (
      <>
        <div className="adm-sup-tools">
          {quick.button}
          {on && (
            <Button
              variant="ghost"
              size="sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void draft()}
              loading={busy}
              aria-label={busy ? cs.draftBusy : cs.draftButton}
              title={`${cs.draftButton} — ${cs.draftNote}`}
              data-claude-draft
              icon={<Sparkles className="h-4 w-4" aria-hidden />}
            >
              {busy ? loc('جاري التحضير', 'Drafting…', 'دەنووسرێت…') : loc('مسودة', 'Draft', 'ڕەشنووس')}
            </Button>
          )}
          {busy ? (
            <IconButton
              variant="ghost"
              onClick={cancel}
              label={loc('إلغاء المسودة', 'Cancel draft', 'هەڵوەشاندنەوەی ڕەشنووس')}
              icon={<X className="h-4 w-4" aria-hidden />}
            />
          ) : quick.suggestion}
        </div>
        {!quick.open && (failure || inserted) && (
          <div className="adm-sup-draft-note" data-draft-status={failure ? 'error' : 'ready'}>
            <span role="status">
              {failure || (inserted?.local
                ? loc('تعذّر التوليد. راجع الرد الجاهز قبل الإرسال.', 'Drafting failed. Review this quick reply before sending.', 'ڕەشنووس دروست نەکرا. پێش ناردن ئەم وەڵامە ئامادەیە بپشکنە.')
                : loc('راجع المسودة قبل الإرسال', 'Review before sending', 'پێش ناردن ڕەشنووسەکە بپشکنە'))}
            </span>
            {inserted && (
              <Button variant="ghost" size="sm" onClick={() => {
                if (o.value === inserted.after) o.onChange(inserted.before);
                cancel();
                o.inputRef.current?.focus({ preventScroll: true });
              }}>{cs.undo}</Button>
            )}
            <IconButton variant="ghost" label={loc('إغلاق', 'Dismiss', 'داخستن')} onClick={cancel} icon={<X className="h-4 w-4" aria-hidden />} />
          </div>
        )}
      </>
    );
    return { ...quick, button: null, tools, dismiss: () => { cancel(); quick.dismiss(); } };
  };
}

/** `deskExtras` held for one thread. */
export function useDeskExtrasFor(kind: DraftTarget['kind'], id: string): UseExtras {
  return useMemo(() => deskExtras({ kind, id }), [kind, id]);
}
