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
 * The button shows only while the owner's switch is on (one question per page
 * load, `useDraftStatus`); the server still decides on every press.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Sparkles } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { toast } from '../../lib/toastStore';
import { useLanguage } from '../../LanguageContext';
import { IconButton } from '../ui/Button';
import type { UseExtras } from '../support/ThreadComposer';
import { useQuickReplies } from './useQuickReplies';
import { consoleStrings } from './strings';

type Status = { enabled: boolean; ckb: boolean };
let status: Status | null = null;
let asked: Promise<void> | null = null;
const listeners = new Set<() => void>();

function askStatus(): void {
  if (asked) return;
  asked = api
    .get<Status>('/api/support/admin/draft-status', { mascot: 'silent' })
    .then((d) => {
      status = { enabled: d.enabled === true, ckb: d.ckb === true };
    })
    .catch(() => {
      status = { enabled: false, ckb: false };
    })
    .finally(() => listeners.forEach((l) => l()));
}

/** Whether the owner's Claude switch is on, or null while asking. */
export function useDraftStatus(): Status | null {
  useEffect(askStatus, []);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
    () => null
  );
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
  return cs.draftFailed;
}

/** The composer's extras for one thread: build it once per thread (`useMemo`). */
export function deskExtras(target: DraftTarget): UseExtras {
  return function useDeskExtras(o) {
    const quick = useQuickReplies(o);
    const { lang } = useLanguage();
    const cs = consoleStrings(lang);
    const on = useDraftStatus()?.enabled === true;
    const [busy, setBusy] = useState(false);
    const draft = async () => {
      if (busy) return;
      setBusy(true);
      try {
        const r = await api.post<{ draft: string }>(draftPath(target), {}, { mascot: 'silent' });
        const text = String(r.draft ?? '').trim();
        if (!text) throw new ApiError(502, 'empty', 'AI_FAILED');
        const now = o.value.trim();
        o.onChange(now ? `${o.value.replace(/\s+$/, '')}\n\n${text}` : text);
        requestAnimationFrame(() => o.inputRef.current?.focus());
      } catch (e) {
        toast.error(draftRefusal(e instanceof ApiError ? e.code : undefined, cs));
      } finally {
        setBusy(false);
      }
    };
    const button = (
      <>
        {quick.button}
        {on && (
          <span className="shrink-0">
            <IconButton
              type="button"
              variant="ghost"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void draft()}
              loading={busy}
              aria-busy={busy || undefined}
              label={busy ? cs.draftBusy : cs.draftButton}
              title={`${cs.draftButton} — ${cs.draftNote}`}
              data-claude-draft
              icon={<Sparkles className="h-4 w-4" aria-hidden />}
            />
          </span>
        )}
      </>
    );
    return { ...quick, button };
  };
}

/** `deskExtras` held for one thread. */
export function useDeskExtrasFor(kind: DraftTarget['kind'], id: string): UseExtras {
  return useMemo(() => deskExtras({ kind, id }), [kind, id]);
}
