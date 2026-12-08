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
import { useLiveEvents, useLiveSync, type LiveChannel } from './chatLive';
import { mergeThread } from './supportThread';
import { supportOutbox, type OutLine, type Reply, type SupportLine, type SupportPaths } from './supportOutbox';

export interface DrawnLine extends SupportLine {
  /** The bubble's React key: the same before and after the line is stored. */
  key: string;
  mine: boolean;
  /** Set while the line is this browser's alone. */
  out?: OutLine;
}

/** The stored lines, then what is still on its way. */
export function drawnLines(stored: readonly SupportLine[], out: readonly OutLine[], staff: boolean, keys: ReadonlyMap<string, string>): DrawnLine[] {
  return [
    ...stored.map((m) => ({ ...m, key: keys.get(m.id) ?? m.id, mine: m.is_staff === staff })),
    ...out.map((o) => ({ id: o.key, key: o.key, body: o.body, is_staff: staff, mine: true, created_at: o.created_at, kind: o.kind, file_url: o.preview ?? null, out: o })),
  ];
}

export interface SupportThreadOptions {
  userId: string;
  paths: SupportPaths;
  /** The desk's side of the thread. */
  staff: boolean;
  channel: LiveChannel;
  /** How often it is read with no live connection. */
  pollMs: number;
  loadError: string;
  /** Every stored answer to a send: the state the thread moved to, for the header and the list. */
  onStored?: (reply: Reply) => void;
}

export function useSupportThread<D extends { messages?: SupportLine[] }>({ userId, paths, staff, channel, pollMs, loadError, onStored }: SupportThreadOptions) {
  const [data, setData] = useState<D | null>(null);
  const [stored, setStored] = useState<SupportLine[]>([]);
  const [error, setError] = useState('');
  const refusal = useRef(loadError);
  refusal.current = loadError;
  const heard = useRef(onStored);
  heard.current = onStored;
  const { read, write, purpose, id } = paths;

  const box = useMemo(
    () => supportOutbox(userId, { read, write, purpose, id }, staff, () => refusal.current),
    [userId, read, write, purpose, id, staff]
  );
  const out = useSyncExternalStore(box.watch, box.get, box.get);

  const load = useCallback(
    async (silent: boolean) => {
      try {
        // `headers` opts out of sharing a GET that may have left before the news it answers.
        const d = await api.get<D>(read, silent ? { mascot: 'silent', headers: {} } : undefined);
        const lines = d.messages ?? [];
        box.settleFrom(lines);
        setData(d);
        setStored((prev) => mergeThread(prev, lines));
        setError('');
      } catch (e) {
        if (!silent) setError(e instanceof ApiError ? e.message : refusal.current);
      }
    },
    [read, box]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(
    () =>
      box.onStored((reply) => {
        const row = reply.message;
        if (row) setStored((prev) => (prev.some((m) => m.id === row.id) ? prev : [...prev, row]));
        heard.current?.(reply);
      }),
    [box]
  );

  useLiveEvents((e) => void (e.type === 'ticket' && e.id === id && load(true)), true, channel);
  useLiveSync(() => load(true), { channel, pollMs });

  const lines = useMemo(() => drawnLines(stored, out, staff, box.keys), [stored, out, staff, box]);
  const newest = stored.length ? stored[stored.length - 1].created_at : '';
  return {
    data,
    setData,
    lines,
    error,
    loading: !data && !error,
    reload: () => load(false),
    send: useCallback((text: string) => box.addText(text, newest), [box, newest]),
    sendFile: useCallback((file: File, caption: string) => box.addFile(file, caption, newest), [box, newest]),
    retry: useCallback((key: string) => box.retry(key), [box]),
    discard: useCallback((key: string) => box.discard(key), [box]),
  };
}
