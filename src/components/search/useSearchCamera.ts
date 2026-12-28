import { useEffect, useRef, useState } from 'react';
import { guideCrop } from '../scanner/decodeEngine';
import { drawRegion } from './visualImage';
import type { CameraMode } from './searchPhoto';
import type { VisualCode } from './visualCode';

type CameraState = 'starting' | 'ready' | 'denied' | 'unavailable' | 'failed';
type Lens = 'user' | 'environment';

export function cameraFrame(view: HTMLVideoElement, guide: HTMLElement, maxSide?: number) {
  // guideCrop uses the video's transformed bounds, so digital zoom needs no
  // hardware zoom support and the capture matches the centred on-screen guide.
  const crop = guideCrop(view, guide, 0);
  if (!crop || view.readyState < 2) throw new Error('BAD_IMAGE');
  return drawRegion(view, { x: crop.sx, y: crop.sy, width: crop.sw, height: crop.sh }, maxSide);
}

/** Only one stream owns the video. A late permission grant after a close, flip or background must be released too. */
export function useSearchCamera(session: AbortSignal, scan: boolean, onCodes: (codes: VisualCode[]) => void, zoom: number, mode: CameraMode) {
  const video = useRef<HTMLVideoElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState<Lens>('environment');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CameraState>('starting');
  const [torch, setTorch] = useState<boolean | null>(null);
  const [canFlip, setCanFlip] = useState(false);
  const [mirrored, setMirrored] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  const deliver = useRef(onCodes);
  useEffect(() => { deliver.current = onCodes; }, [onCodes]);

  useEffect(() => {
    const view = video.current;
    if (!view || session.aborted) return;
    let stream: MediaStream | undefined;
    let generation = 0;
    const release = () => {
      generation++;
      stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
      stream = undefined;
      view.srcObject = null;
    };
    const start = async () => {
      release();
      setState('starting');
      setTorch(null);
      setCanFlip(false);
      if (document.hidden || session.aborted) return;
      const devices = navigator.mediaDevices;
      if (!window.isSecureContext || !devices?.getUserMedia) return setState('unavailable');
      const id = generation;
      try {
        const live = await devices.getUserMedia({
          video: { facingMode: { ideal: lens }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (id !== generation) {
          live.getTracks().forEach(track => track.stop());
          return;
        }
        stream = live;
        const track = live.getVideoTracks()[0];
        if (!track) throw new Error('No video track');
        track.onended = () => {
          if (id !== generation) return;
          release();
          setState('failed');
        };
        const caps = track.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
        if (caps?.torch) setTorch(false);
        setMirrored((track.getSettings?.().facingMode ?? lens) === 'user');
        void devices.enumerateDevices?.().then(all => {
          if (id === generation) setCanFlip(all.filter(d => d.kind === 'videoinput').length > 1);
        }).catch(() => {});
        view.srcObject = live;
        await view.play();
        if (id === generation) setState('ready');
      } catch (error) {
        if (id !== generation) return;
        release();
        const name = (error as Error)?.name;
        setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied'
          : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'unavailable' : 'failed');
      }
    };
    // Defer to avoid duplicate permission prompts when React replays a mount.
    void Promise.resolve().then(() => { if (generation === 0) return start(); });
    session.addEventListener('abort', release, { once: true });
    document.addEventListener('visibilitychange', start);
    window.addEventListener('pagehide', release);
    return () => {
      session.removeEventListener('abort', release);
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [lens, attempt, session, mode]);

  useEffect(() => {
    // A zoom adjustment invalidates any partial scan of the previous framing.
    setScanFailed(false);
    if (state !== 'ready' || !scan || session.aborted) return;
    let timer: number;
    const reader = new AbortController();
    const stop = () => { reader.abort(); window.clearTimeout(timer); };
    session.addEventListener('abort', stop, { once: true });
    const failed = () => { if (!reader.signal.aborted) setScanFailed(true); };
    const tick = async () => {
      const { readCodes } = await import('./visualBarcode');
      if (reader.signal.aborted) return;
      const view = video.current;
      if (view && guide.current && view.readyState >= 2) {
        const stream = view.srcObject;
        const frame = cameraFrame(view, guide.current, 960);
        try {
          const { codes, excluded } = await readCodes(frame, reader.signal, true);
          if (reader.signal.aborted || !stream || view.srcObject !== stream) return;
          if (codes.length || excluded) return deliver.current(codes);
        } finally {
          frame.width = frame.height = 0;
        }
      }
      timer = window.setTimeout(() => { void tick().catch(failed); }, 240);
    };
    void tick().catch(failed);
    return () => { session.removeEventListener('abort', stop); stop(); };
  }, [scan, state, session, zoom]);

  async function toggleTorch() {
    const view = video.current;
    const stream = view?.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks()[0];
    if (!track || torch === null) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] });
      if (view?.srcObject === stream) setTorch(!torch);
    } catch {
      if (view?.srcObject === stream) setTorch(null);
    }
  }
  return {
    video, guide, state, mirrored, scanFailed, torch, toggleTorch, canFlip,
    flip: () => setLens(mirrored ? 'environment' : 'user'),
    retry: () => setAttempt(n => n + 1),
  };
}
