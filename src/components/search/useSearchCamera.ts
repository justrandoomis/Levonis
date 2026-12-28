import { useEffect, useRef, useState } from 'react';
import { DecodeEngine, guideCrop } from '../scanner/decodeEngine';
import type { DecodedCode } from '../../../packages/catalog/src/deviceSerials';

type CameraState = 'starting' | 'ready' | 'denied' | 'unavailable' | 'failed';
type Lens = 'user' | 'environment';

/** Only one stream owns the video. A late permission grant after a close, flip or background must be released too. */
export function useSearchCamera(scan: boolean, onCodes: (codes: DecodedCode[]) => void) {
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
    if (!view) return;
    let stream: MediaStream | undefined;
    let generation = 0;
    const release = () => {
      generation++;
      stream?.getTracks().forEach(track => track.stop());
      stream = undefined;
      view.srcObject = null;
    };
    const start = async () => {
      release();
      setState('starting');
      setTorch(null);
      if (document.hidden) return;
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
    void start();
    document.addEventListener('visibilitychange', start);
    window.addEventListener('pagehide', release);
    return () => {
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [lens, attempt]);

  useEffect(() => {
    setScanFailed(false);
    if (state !== 'ready' || !scan) return;
    let cancelled = false;
    let timer: number;
    const reader = new DecodeEngine({ qr: true });
    const failed = () => { if (!cancelled) setScanFailed(true); };
    const tick = async () => {
      if (cancelled) return;
      const view = video.current;
      const crop = view && guide.current && guideCrop(view, guide.current);
      if (view && crop && view.readyState >= 2) {
        const codes = await reader.decode(view, crop);
        if (cancelled) return;
        if (codes.length) return deliver.current(codes);
      }
      timer = window.setTimeout(() => { void tick().catch(failed); }, 160);
    };
    void reader.init().then(tick).catch(failed);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [scan, state]);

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
