/**
 * WHAT WAS BEING WRITTEN IN A SUPPORT THREAD, kept in this browser under the
 * account and the thread: 300 ms after the last key, and at once when the page
 * or the thread is left. Sending empties it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const DRAFT = 'levonis-support-draft:';
const SAVE_MS = 300;

export function readDraft(userId: string, thread: string): string {
  try {
    return localStorage.getItem(`${DRAFT}${userId}:${thread}`) ?? '';
  } catch {
    return '';
  }
}

export function useThreadDraft(userId: string, thread: string): [string, (next: string) => void] {
  const [text, setText] = useState(() => readDraft(userId, thread));
  const latest = useRef(text);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useCallback(() => {
    clearTimeout(timer.current);
    try {
      const at = `${DRAFT}${userId}:${thread}`;
      if (latest.current.trim()) localStorage.setItem(at, latest.current);
      else localStorage.removeItem(at);
    } catch {
      /* storage is off: the draft lives as long as the thread is open */
    }
  }, [userId, thread]);
  useEffect(() => {
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [save]);
  const set = useCallback(
    (next: string) => {
      latest.current = next;
      setText(next);
      clearTimeout(timer.current);
      if (next.trim()) timer.current = setTimeout(save, SAVE_MS);
      else save();
    },
    [save]
  );
  return [text, set];
}
