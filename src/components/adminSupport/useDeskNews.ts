/**
 * THE DESK'S NEWS, AS ONE «READ AGAIN». The `desk` channel says that something
 * happened, never what was written (packages/contracts/src/chatLive.ts), so a
 * queue answers by asking the server. A burst — five customers in a second —
 * is one question: the first event asks at once, and whatever follows while
 * that is fresh is asked about once more at the end. With no socket the same
 * question is asked on a timer (`useLiveSync`).
 */
import { useEffect, useRef } from 'react';
import type { ChatLiveEvent } from '../../../packages/contracts/src/chatLive';
import { useLiveEvents, useLiveSync } from '../../lib/chatLive';

const BURST_MS = 400;

export function useDeskNews(read: () => unknown, opts: { wants: (e: ChatLiveEvent) => boolean; enabled?: boolean; pollMs: number }): void {
  const { wants, enabled = true, pollMs } = opts;
  const job = useRef(read);
  job.current = read;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const last = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLiveEvents(
    (e) => {
      if (!wants(e) || timer.current) return;
      const wait = Math.max(0, last.current + BURST_MS - Date.now());
      timer.current = setTimeout(() => {
        timer.current = undefined;
        last.current = Date.now();
        void job.current();
      }, wait);
    },
    enabled,
    'desk'
  );
  useLiveSync(() => job.current(), { enabled, channel: 'desk', pollMs });
}
