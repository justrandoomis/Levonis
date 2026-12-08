/**
 * ONE OPEN SUPPORT THREAD — a ticket or a complaint, read by the customer who
 * wrote it or by the desk (DECISIONS row 390).
 *
 * The thread on the server is the truth. It is read on open, again on every
 * `ticket` event that names it, on every (re)connection, and on a timer when
 * there is no live connection (src/lib/chatLive.ts). What this browser is
 * still sending is kept apart (src/lib/supportOutbox.ts) and joined only here,
 * for drawing.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError } from './api';
import { useLiveEvents, useLiveSync } from './chatLive';
import { mergeThread } from './supportThread';
import type { OutEntry } from './chatOutbox';
import { adoptSupportUser, boxId, bubbleKeys, lineName, onStored as hearStored, pathsOf, settleFrom, supportOut, type Reply, type Side, type SupportLine } from './supportOutbox';

export interface DrawnLine extends SupportLine {
  /** The bubble's React key: the same before and after the line is stored. */
  key: string;
  mine: boolean;
  /** Set while the line is this browser's alone. */
  out?: OutEntry;
}

/** The stored lines, then what is still on its way. */
export function drawnLines(stored: readonly SupportLine[], out: readonly OutEntry[], staff: boolean, keys: ReadonlyMap<string, string>): DrawnLine[] {
  return [
    ...stored.map((m) => ({ ...m, key: keys.get(m.id) ?? m.id, mine: m.is_staff === staff })),
    ...out.map((o) => ({
      id: o.clientId,
      key: o.clientId,
      body: o.body,
      is_staff: staff,
      mine: true,
      created_at: o.createdAt,
      kind: o.kind === 'file' ? ('image' as const) : o.kind,
      file_url: o.localUrl ?? o.fileUrl ?? null,
      out: o,
    })),
  ];
}

export interface SupportThreadOptions {
  userId: string;
  kind: 'ticket' | 'complaint';
  id: string;
  side: Side;
  /** How often it is read with no live connection. */
  pollMs: number;
  loadError: string;
  /** Every stored answer to a send: the state the thread moved to, for the header and the list. */
  onStored?: (reply: Reply) => void;
}

export function useSupportThread<D extends { messages?: SupportLine[] }>({ userId, kind, id, side, pollMs, loadError, onStored }: SupportThreadOptions) {
  const [data, setData] = useState<D | null>(null);
  const [stored, setStored] = useState<SupportLine[]>([]);
  const [error, setError] = useState('');
  const refusal = useRef(loadError);
  refusal.current = loadError;
  const heard = useRef(onStored);
  heard.current = onStored;
  const staff = side === 'staff';
  const channel = staff ? ('desk' as const) : ('me' as const);
  const box = boxId(side, kind === 'ticket' ? 'support' : 'complaint', id);
  useEffect(() => adoptSupportUser(userId), [userId]);
  const read = () => supportOut.of(box);
  const out = useSyncExternalStore(supportOut.subscribe, read, read);

  const load = useCallback(
    async (silent: boolean) => {
      try {
        // `headers` opts out of sharing a GET that may have left before the news it answers.
        const d = await api.get<D>(pathsOf(box).read, silent ? { mascot: 'silent', headers: {} } : undefined);
        const lines = d.messages ?? [];
        settleFrom(box, lines);
        setData(d);
        setStored((prev) => mergeThread(prev, lines));
        setError('');
      } catch (e) {
        if (!silent) setError(e instanceof ApiError ? e.message : refusal.current);
      }
    },
    [box]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(
    () =>
      hearStored(box, (reply) => {
        const row = reply.message;
        setStored((prev) => (prev.some((m) => m.id === row.id) ? prev : [...prev, row]));
        heard.current?.(reply);
      }),
    [box]
  );

  useLiveEvents((e) => void (e.type === 'ticket' && e.id === id && load(true)), true, channel);
  useLiveSync(() => load(true), { channel, pollMs });

  const lines = useMemo(() => drawnLines(stored, out, staff, bubbleKeys), [stored, out, staff]);
  const newest = stored.length ? stored[stored.length - 1].created_at : '';
  return {
    data,
    setData,
    lines,
    error,
    reload: () => load(false),
    send: useCallback((text: string) => supportOut.text(box, lineName(newest), text), [box, newest]),
    sendFiles: useCallback(
      (files: File[], caption: string) =>
        supportOut.files(box, files.map((file) => ({ clientId: lineName(newest), file, kind: file.type.startsWith('video/') ? ('video' as const) : ('image' as const) })), caption),
      [box, newest]
    ),
    retry: useCallback((key: string) => supportOut.retry(key), []),
    discard: useCallback((key: string) => supportOut.remove(key), []),
  };
}
