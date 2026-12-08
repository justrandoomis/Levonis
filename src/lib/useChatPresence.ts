import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { chatApi } from './chatAccount';
import { liveConnection, useLiveEvents, useLiveStatus, type LiveChannel } from './chatLive';
import { mascot } from './mascot';

/** «Typing» is published at most this often while the writer writes. */
const PUBLISH_MS = 3_000;
/** Shown this long after the last news of it. */
const SHOW_MS = 6_000;

/**
 * «TYPING…», both directions, for customer/merchant chat and the admin order
 * thread. Local edits ONLY publish a boolean; no text leaves via presence.
 * Only the participant-filtered server's word may acquire a mascot typing
 * lease.
 *
 * It arrives over the live socket. Without one the hook asks every 2 s, unless
 * the screen says its own `/sync` already brings the answer (`poll: false`);
 * that screen hands it in through `report`.
 */
export function useChatPresence(
  chatId: string | undefined | null,
  enabled = true,
  opts: { channel?: LiveChannel; poll?: boolean } = {}
) {
  const { channel = 'me', poll: mayPoll = true } = opts;
  const [typing, setTyping] = useState(false);
  const editRef = useRef<(hasText: boolean) => void>(() => {});
  const stopRef = useRef<() => void>(() => {});
  const hearRef = useRef<(result: { typing: boolean; remainingMs: number }) => void>(() => {});
  const live = useLiveStatus(channel) === 'live';
  useLiveEvents((e) => {
    if (e.type === 'typing' && e.chat_id === chatId) hearRef.current({ typing: e.typing, remainingMs: e.ttl_ms });
    // The line they were typing has arrived.
    if (e.type === 'message' && e.chat_id === chatId && (e.message as { mine?: boolean } | null)?.mine !== true) hearRef.current({ typing: false, remainingMs: 0 });
  }, enabled && !!chatId, channel);

  useEffect(() => {
    if (!chatId || !enabled) { setTyping(false); return; }
    const endpoint = `/api/chats/${encodeURIComponent(chatId)}/typing`;
    setTyping(false);
    let alive = true;
    let denied = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let releaseTyping: (() => void) | undefined;
    let publishing = false;
    let wanted = false;
    let announced = false;
    let sentAt = 0;
    const clearRemote = () => {
      clearTimeout(expiry); releaseTyping?.(); releaseTyping = undefined;
      if (alive) setTyping(false);
    };
    // Serialize start/stop so a late start response cannot overtake stop.
    const publish = (value: boolean) => {
      wanted = value;
      if (denied || publishing || (value && (!alive || document.hidden))) return;
      if (value === announced && (!value || Date.now() - sentAt < PUBLISH_MS)) return;
      publishing = true; sentAt = Date.now();
      void chatApi.post(endpoint, { typing: value }, { mascot: 'silent', timeoutMs: 5000 })
        .then(() => { announced = value; })
        .catch((e: unknown) => { if (e instanceof ApiError && [401,403,404].includes(e.status)) denied = true; })
        .finally(() => { publishing = false; if (wanted !== value) publish(wanted); });
    };
    const stop = () => { clearTimeout(stopTimer); publish(false); };
    hearRef.current = (result) => {
      if (!alive || document.hidden) return;
      clearTimeout(expiry);
      const ttl = Number.isFinite(result.remainingMs) ? Math.min(SHOW_MS, Math.max(0, result.remainingMs)) : 0;
      if (result.typing === true && ttl > 0) {
        if (!releaseTyping) releaseTyping = mascot.begin('typing');
        setTyping(true); expiry = setTimeout(clearRemote, ttl);
      } else clearRemote();
    };
    editRef.current = (hasText) => {
      if (!hasText) { stop(); return; }
      publish(true);
      clearTimeout(stopTimer); stopTimer = setTimeout(stop, PUBLISH_MS);
    };
    stopRef.current = stop;
    const visibility = () => { if (document.hidden) { stop(); clearRemote(); } };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', stop);
    return () => {
      alive = false; stop(); clearRemote();
      editRef.current = () => {}; stopRef.current = () => {}; hearRef.current = () => {};
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', stop);
    };
  }, [chatId, enabled]);

  // No socket: ask. One question at a time, never from a hidden tab, and not at all once the server said no.
  useEffect(() => {
    if (!chatId || !enabled || !mayPoll || live) return;
    const endpoint = `/api/chats/${encodeURIComponent(chatId)}/typing`;
    const ask = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let again = true;
      if (!document.hidden && liveConnection(channel).getStatus() !== 'live') {
        try {
          hearRef.current(await api.get<{ typing: boolean; remainingMs: number }>(endpoint, { mascot: 'silent', timeoutMs: 5000, signal: ask.signal }));
        } catch (e) {
          hearRef.current({ typing: false, remainingMs: 0 });
          again = !(e instanceof ApiError && [401,403,404].includes(e.status));
        }
      }
      if (again && !ask.signal.aborted) timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => { clearTimeout(timer); ask.abort(); };
  }, [chatId, enabled, mayPoll, live, channel]);

  return { typing, onEdit: useCallback((text: string) => editRef.current(text.trim().length > 0), []),
    onStop: useCallback(() => stopRef.current(), []),
    report: useCallback((value: boolean, remainingMs: number) => hearRef.current({ typing: value, remainingMs }), []) };
}
