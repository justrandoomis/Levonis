/**
 * A review's photos and videos, one at a time over the page (they opened in a
 * new tab before). Arrow keys and the two buttons move between them; Escape,
 * the close button, the scrim and a phone's back button close it.
 */
import React from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { Overlay } from '../ui/Overlay';
import { IconButton } from '../ui/Button';
import { KIT_WORDS, say, useBackClose } from '../adminKit';
import { rw } from './reviewsWords';

export interface LightboxItem {
  url: string;
  kind: 'image' | 'video';
}

export function MediaLightbox({ items, index, onIndex, onClose }: {
  items: LightboxItem[];
  /** The open item, or null while closed. */
  index: number | null;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const { loc, dir } = useLanguage();
  const open = index !== null && index >= 0 && index < items.length;
  useBackClose(open, onClose);
  const item = open ? items[index!] : null;
  const many = items.length > 1;
  const go = (step: number) => {
    if (!open) return;
    onIndex((index! + step + items.length) % items.length);
  };
  const Prev = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const Next = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const label = item
    ? rw(loc, item.kind === 'video' ? 'videoOf' : 'photoOf', { i: (index ?? 0) + 1, n: items.length })
    : '';
  return (
    <Overlay open={open} onClose={onClose} label={label} placement="center" panelClassName="adm-rv-lb" solid>
      {() =>
        item && (
          <div
            className="adm-rv-lb-body"
            onKeyDown={(e) => {
              if (!many) return;
              const forward = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
              const back = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
              if (e.key === forward) go(1);
              if (e.key === back) go(-1);
            }}
          >
            <div className="adm-rv-lb-top">
              <span className="adm-muted adm-small">{label}</span>
              <a className="adm-rv-link" href={item.url} target="_blank" rel="noreferrer">
                {rw(loc, 'openOriginal')} <ExternalLink aria-hidden="true" />
              </a>
              <IconButton label={say(loc, KIT_WORDS.close)} icon={<X aria-hidden="true" />} onClick={onClose} />
            </div>
            <div className="adm-rv-lb-stage">
              {item.kind === 'video' ? (
                <video key={item.url} src={item.url} controls preload="metadata" />
              ) : (
                <img key={item.url} src={item.url} alt={label} />
              )}
            </div>
            {many && (
              <div className="adm-rv-lb-nav">
                <IconButton label={say(loc, KIT_WORDS.prev)} icon={<Prev aria-hidden="true" />} onClick={() => go(-1)} />
                <span className="adm-num adm-small" dir="ltr">
                  {(index ?? 0) + 1} / {items.length}
                </span>
                <IconButton label={say(loc, KIT_WORDS.next)} icon={<Next aria-hidden="true" />} onClick={() => go(1)} />
              </div>
            )}
          </div>
        )
      }
    </Overlay>
  );
}
