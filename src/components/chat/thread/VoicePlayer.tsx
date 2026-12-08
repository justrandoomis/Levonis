/**
 * A VOICE MESSAGE: play, move along it, its time, 1×/1.5×/2×, and one at a
 * time in the whole tab. Drawn like a bubble instead of the browser's own grey
 * bar, which is a different size in every browser and cuts its time off in a
 * phone's bubble.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { duration } from '../../../lib/chatThread';
import { PauseIcon, PlayIcon } from './icons';
import type { ChatWords } from './words';

let playing: HTMLAudioElement | null = null;
const RATES = [1, 1.5, 2];
/** The speed one chose stays chosen for the next message, as on every phone. */
let chosenRate = 1;

export default function VoicePlayer({ url, w, meta }: { url: string; w: ChatWords; meta: ReactNode }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [total, setTotal] = useState(0);
  const [rate, setRate] = useState(chosenRate);
  const [failed, setFailed] = useState(false);
  /** A browser's own recording has no length in its header; asking for its end makes the player find it. */
  const measuring = useRef(false);

  useEffect(() => {
    const a = audio.current;
    return () => {
      a?.pause();
      if (playing === a) playing = null;
    };
  }, []);

  // While it plays the line follows every frame; `timeupdate` alone moves it four times a second.
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const step = () => {
      if (audio.current) setAt(audio.current.currentTime);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [on]);

  const learn = () => {
    const a = audio.current;
    if (!a) return;
    if (Number.isFinite(a.duration) && a.duration > 0) {
      setTotal(a.duration);
      if (measuring.current) {
        measuring.current = false;
        a.currentTime = 0;
      }
    } else if (a.duration === Infinity && !measuring.current) {
      measuring.current = true;
      a.currentTime = 1e7;
    }
  };

  const toggle = async () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) {
      a.pause();
      return;
    }
    if (playing && playing !== a) playing.pause();
    playing = a;
    a.playbackRate = chosenRate;
    setRate(chosenRate);
    setFailed(false);
    try {
      await a.play();
    } catch (e) {
      // A pause asked for while it was still starting is not a failure.
      if ((e as Error)?.name !== 'AbortError') setFailed(true);
    }
  };

  const share = total ? Math.min(100, (at / total) * 100) : 0;
  return (
    <>
      <div className="lvc-voice" dir="ltr" data-no-swipe>
        <audio
          ref={audio}
          data-chat-audio
          preload="metadata"
          src={url}
          onLoadedMetadata={learn}
          onDurationChange={learn}
          onPlay={() => setOn(true)}
          onPause={() => setOn(false)}
          onEnded={() => {
            setOn(false);
            setAt(0);
            if (audio.current) audio.current.currentTime = 0;
          }}
          onError={() => setOn(false)}
        />
        <button type="button" className="lvc-play" onClick={() => void toggle()} aria-label={on ? w.pause : w.play}>
          {on ? <PauseIcon /> : <PlayIcon />}
        </button>
        <input
          type="range"
          className="lvc-track"
          min={0}
          max={total || 1}
          step={0.05}
          value={Math.min(at, total || 1)}
          disabled={!total}
          style={{ ['--p' as string]: `${share}%` }}
          aria-label={w.position}
          aria-valuetext={`${duration(at)} / ${duration(total)}`}
          onChange={(e) => {
            const t = Number(e.target.value);
            setAt(t);
            if (audio.current) audio.current.currentTime = t;
          }}
        />
        <button
          type="button"
          className="lvc-rate"
          aria-label={`${w.speed}: ${rate}×`}
          onClick={() => {
            chosenRate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
            setRate(chosenRate);
            if (audio.current) audio.current.playbackRate = chosenRate;
          }}
        >
          {rate}×
        </button>
      </div>
      <span className="sr-only" role="alert">{failed ? w.playFailed : ''}</span>
      <div className="lvc-foot">
        <span className="lvc-meta" style={failed ? { color: 'var(--color-danger)' } : undefined}>
          {failed ? w.playFailed : <span dir="ltr">{duration(on || at ? at : total)}</span>}
        </span>
        {meta}
      </div>
    </>
  );
}
