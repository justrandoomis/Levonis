/** One clip per exposure. Continuous play, not the seek position or a wall
 * clock, is the evidence. A repeated section never adds a second view. */
export interface VideoReading {
  mediaId: string;
  durationMs: number;
  watchMs: number;
  finished: boolean;
  replayed: boolean;
  skipped: boolean;
}

export function clipMeter(mediaId: string) {
  let last: { position: number; now: number } | undefined;
  let durationMs = 0;
  let watchMs = 0;
  let finished = false;
  let replayed = false;
  let replayIntent = false;
  const spans: Array<[number, number]> = [];

  function count(start: number, end: number) {
    // Bounded even when a viewer repeatedly scrubs through a long clip.
    let i = 0;
    while (i < spans.length && spans[i][1] < start) i++;
    while (i < spans.length && spans[i][0] <= end) {
      const [a, b] = spans.splice(i, 1)[0];
      start = Math.min(start, a);
      end = Math.max(end, b);
      watchMs -= b - a;
    }
    if (spans.length < 128) {
      spans.splice(i, 0, [start, end]);
      watchMs += end - start;
    }
  }

  return {
    /** Call only after a visible, playing video reports a real time sample. */
    sample(seconds: number, duration: number, rate: number, now: number) {
      if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(seconds)) {
        last = undefined;
        return;
      }
      if (!durationMs) durationMs = Math.round(duration * 1000);
      const position = Math.max(0, Math.min(durationMs, Math.round(seconds * 1000)));
      if (last) {
        const elapsed = now - last.now;
        const advanced = position - last.position;
        // Also reject discontinuities if the browser missed a seeking event.
        if (elapsed > 0 && elapsed <= 2500 && advanced > 0 && advanced <= elapsed * rate + 125) {
          count(last.position, position);
          if (replayIntent) replayed = true;
        }
      }
      last = { position, now };
    },
    pause() { last = undefined; },
    ended() {
      if (last && last.position >= durationMs - 250 && watchMs > 0 && watchMs >= 0.9 * durationMs) finished = true;
      last = undefined;
    },
    /** Only the explicit play button can arm a replay. */
    restart() { replayIntent = finished; },
    reading(leaving = false): VideoReading | undefined {
      if (!watchMs) return;
      return {
        mediaId, durationMs, watchMs, finished, replayed,
        skipped: leaving && watchMs < 3000 && watchMs < durationMs * 0.25,
      };
    },
  };
}

/** A hidden tab or dipping below the threshold restarts the full second. */
export function qualifyImpression(send: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sent = false;
  return (visible: boolean) => {
    if (!visible) {
      clearTimeout(timer);
      timer = undefined;
    } else if (!sent && timer === undefined) {
      timer = setTimeout(() => {
        sent = true;
        send();
      }, 1000);
    }
  };
}
