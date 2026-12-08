import type { AssistAttachment } from './AssistAttach';

/**
 * ONE ATTACHMENT, SMALL: a picture as a thumbnail, a clip or a voice note as
 * its own player. `/files/…` is the private address the server composed; the
 * gate there decides who may read it.
 */
export default function AttachmentThumb({ a, label, compact = false }: { a: AssistAttachment; label: string; compact?: boolean }) {
  if (a.kind === 'audio') {
    return <audio src={a.url} controls preload="metadata" aria-label={label} className={compact ? 'w-56 max-w-full' : 'w-full max-w-xs'} />;
  }
  if (a.kind === 'video') {
    return <video src={a.url} controls playsInline preload="metadata" className={`rounded-lg bg-black ${compact ? 'h-20 w-28 object-cover' : 'max-h-56 w-full max-w-xs'}`} />;
  }
  return (
    <a href={a.url} target="_blank" rel="noopener noreferrer" className="block">
      <img src={a.url} alt="" referrerPolicy="no-referrer" className={`rounded-lg bg-surface-raised ${compact ? 'h-20 w-20 object-cover' : 'max-h-56 max-w-full object-contain'}`} />
    </a>
  );
}
