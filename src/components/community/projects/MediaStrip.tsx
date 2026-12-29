/**
 * THE PICTURES OF A PROJECT, ONE AT A TIME — a native snap strip.
 *
 * The browser scrolls it (`snap-x snap-mandatory`), so a flick behaves like
 * every other strip on the phone; a mouse gets the rail's drag and arrows
 * (src/lib/useRail.ts). The active dot is one element that moves between
 * slots with the app's `move` spring, not N dots toggling. A video plays on
 * tap, muted and inline, and pauses when it scrolls out of view; nothing
 * autoplays and nothing preloads more than its poster frame.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import { useMotion } from '../../../lib/motion';
import { useRail } from '../../../lib/useRail';
import type { PostMedia } from './api';
import VariantImg from '../../ui/VariantImg';
import { observeFeedVisibility, type ProjectMetrics } from '../feed/feedMetrics';
import { clipMeter } from '../feed/feedPlayback';

export default function MediaStrip({ media, title, metrics }: { media: PostMedia[]; title: string; metrics?: ProjectMetrics }) {
  const { loc, dir } = useLanguage();
  const m = useMotion();
  const rail = useRail({ snap: true });
  const [active, setActive] = useState(0);
  const touched = useRef(false);
  const el = useRef<HTMLDivElement | null>(null);
  const setRef = (node: HTMLDivElement | null) => {
    el.current = node;
    rail.ref(node);
  };

  // Which slide is under the viewport's centre — read on scroll, passively.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const onScroll = () => {
      const centre = node.getBoundingClientRect().left + node.clientWidth / 2;
      let best = 0;
      let bestDist = Infinity;
      Array.from(node.children).forEach((child, i) => {
        const c = child as HTMLElement;
        const mid = c.getBoundingClientRect().left + c.offsetWidth / 2;
        const d = Math.abs(mid - centre);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      setActive(best);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, [media.length]);

  // Seeing a poster or the initial still is not a photo interaction.
  useEffect(() => {
    const slide = el.current?.children[active];
    if (!metrics || !slide || !touched.current || media[active]?.kind !== 'image') return;
    return observeFeedVisibility(slide, visible => {
      if (visible && touched.current) {
        touched.current = false;
        metrics.photo();
      }
    });
  }, [active, media, metrics]);

  if (media.length === 0) return null;
  const single = media.length === 1;
  const portrait = single && (media[0].height ?? 0) > (media[0].width ?? 1);
  const ratio = portrait ? 'aspect-[4/5]' : 'aspect-[4/3]';
  const Prev = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const Next = dir === 'rtl' ? ChevronLeft : ChevronRight;

  return (
    <figure className="relative -mx-4 sm:mx-0">
      <div
        ref={setRef}
        onPointerDown={() => { touched.current = true; }}
        onWheel={() => { touched.current = true; }}
        onKeyDown={() => { touched.current = true; }}
        role="group"
        aria-roledescription={loc('شريط صور', 'carousel', 'شریتی وێنە')}
        aria-label={title}
        className={`flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain hide-scrollbar sm:rounded-xl ${single ? '' : 'gap-1'}`}
      >
        {media.map((item, i) => (
          <div key={item.id} className={`relative w-full shrink-0 snap-center overflow-hidden bg-surface-selected ${ratio}`} aria-roledescription={loc('شريحة', 'slide', 'سلاید')} aria-label={`${i + 1} / ${media.length}`}>
            {item.kind === 'video' ? (
              <Video src={item.url} visible={i === active} mediaId={item.id} metrics={metrics} />
            ) : (
              <VariantImg
                sizes="(min-width: 1024px) 720px, 100vw"
                src={item.url}
                alt={i === 0 ? title : ''}
                loading={i === 0 ? 'eager' : 'lazy'}
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            )}
          </div>
        ))}
      </div>

      {!single && (
        <>
          {/* the dots: one moving indicator over fixed slots */}
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
            <div className="relative flex gap-1.5 rounded-full bg-onyx/55 px-2 py-1.5">
              {media.map((item, i) => (
                <span key={item.id} className="relative h-[5px] w-[5px] rounded-full bg-white/40">
                  {i === active && (
                    <motion.span
                      layoutId="project-media-dot"
                      transition={m.spring('move')}
                      className="absolute inset-0 rounded-full bg-snow"
                    />
                  )}
                </span>
              ))}
            </div>
          </div>
          {/* arrows for a pointer; a finger has the strip itself */}
          <button
            type="button"
            aria-label={loc('السابقة', 'Previous', 'پێشوو')}
            onClick={() => { touched.current = true; rail.page(-1); }}
            className="absolute start-2 top-1/2 hidden size-11 -translate-y-1/2 items-center justify-center rounded-full bg-onyx/55 text-snow transition-colors hover:bg-onyx/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus sm:flex"
          >
            <Prev aria-hidden="true" className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label={loc('التالية', 'Next', 'دواتر')}
            onClick={() => { touched.current = true; rail.page(1); }}
            className="absolute end-2 top-1/2 hidden size-11 -translate-y-1/2 items-center justify-center rounded-full bg-onyx/55 text-snow transition-colors hover:bg-onyx/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus sm:flex"
          >
            <Next aria-hidden="true" className="h-5 w-5" />
          </button>
        </>
      )}
    </figure>
  );
}

/** Tap to play; pauses when it leaves the active slot. */
function Video({ src, visible, mediaId, metrics }: { src: string; visible: boolean; mediaId: string; metrics?: ProjectMetrics }) {
  const { loc } = useLanguage();
  const ref = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const meter = useMemo(() => metrics && clipMeter(mediaId), [mediaId, metrics]);
  useEffect(() => {
    const video = ref.current;
    if (!visible || !video || !meter || !metrics) return;
    let inView = false;
    let sent = 0;
    const report = (leaving = false) => {
      const value = meter.reading(leaving);
      if (value) {
        sent = value.watchMs;
        metrics.video(value);
      }
    };
    const sample = () => {
      if (!inView || document.visibilityState !== 'visible' || video.seeking || video.readyState < 2) {
        meter.pause();
        return;
      }
      meter.sample(video.currentTime, video.duration, video.playbackRate, performance.now());
      if (video.ended) {
        meter.ended();
        report();
      } else if (video.paused) {
        meter.pause();
      } else if ((meter.reading()?.watchMs ?? 0) - sent >= 10_000) report();
    };
    const stop = () => {
      meter.pause();
      report();
    };
    const closing = () => {
      report(true);
      metrics.flush();
    };
    const disconnect = observeFeedVisibility(video, visibleNow => {
      inView = visibleNow;
      if (!visibleNow) stop();
      else if (!video.paused) sample();
    });
    const samples = ['playing', 'timeupdate', 'ended'];
    const interruptions = ['pause', 'seeking', 'waiting', 'ratechange'];
    samples.forEach(name => video.addEventListener(name, sample));
    interruptions.forEach(name => video.addEventListener(name, stop));
    window.addEventListener('pagehide', closing);
    return () => {
      disconnect?.();
      samples.forEach(name => video.removeEventListener(name, sample));
      interruptions.forEach(name => video.removeEventListener(name, stop));
      window.removeEventListener('pagehide', closing);
      report(true);
    };
  }, [meter, metrics, visible]);
  useEffect(() => {
    if (!visible && ref.current && !ref.current.paused) {
      ref.current.pause();
    }
  }, [visible]);
  return (
    <div className="relative h-full w-full">
      <video
        ref={ref}
        src={src}
        preload="metadata"
        playsInline
        muted
        loop={!metrics}
        controls={playing}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        className="h-full w-full object-cover"
      />
      {!playing && (
        <button
          type="button"
          aria-label={loc('تشغيل الفيديو', 'Play video', 'ڤیدیۆکە لێبدە')}
          onClick={() => {
            if (ref.current?.ended) meter?.restart();
            void ref.current?.play();
          }}
          className="press-scale absolute inset-0 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
        >
          <span className="flex size-14 items-center justify-center rounded-full bg-onyx/65 text-snow">
            <Play aria-hidden="true" className="h-6 w-6 fill-current" />
          </span>
        </button>
      )}
    </div>
  );
}
