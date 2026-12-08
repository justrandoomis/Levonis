/**
 * The chat's own small icons, drawn here: one shared with another lazy screen
 * would move into the icon chunk every storefront page downloads
 * (tests/bundleBudget.test.ts).
 */
import type { ReactNode, SVGProps } from 'react';

const Icon = ({ children, size = 18, ...p }: SVGProps<SVGSVGElement> & { size?: number; children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    {children}
  </svg>
);
type P = { size?: number; className?: string };

export const TickIcon = (p: P) => <Icon {...p} viewBox="0 0 18 12" width={15} height={10} strokeWidth={1.7}><path d="m4.5 6.4 3 3L14 2.6" /></Icon>;
export const TicksIcon = (p: P) => <Icon {...p} viewBox="0 0 18 12" width={15} height={10} strokeWidth={1.7}><path d="m1 6.4 3 3 6.5-6.8M8.2 9.1l.4.3L15.1 2.6" /></Icon>;
export const ClockIcon = (p: P) => <Icon {...p} size={11} strokeWidth={2.4}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Icon>;
export const AlertIcon = (p: P) => <Icon {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5M12 16v.1" /></Icon>;
export const ReplyIcon = (p: P) => <Icon {...p}><path d="m9 8-5 5 5 5" /><path d="M4 13h10a6 6 0 0 0 6-6V6" /></Icon>;
export const CopyIcon = (p: P) => <Icon {...p}><rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15" /></Icon>;
export const EditIcon = (p: P) => <Icon {...p}><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" /></Icon>;
export const TrashIcon = (p: P) => <Icon {...p}><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></Icon>;
export const MoreIcon = (p: P) => <Icon {...p} strokeWidth={2.6}><path d="M6 12v.01M12 12v.01M18 12v.01" /></Icon>;
export const DownIcon = (p: P) => <Icon {...p}><path d="m6 9 6 6 6-6" /></Icon>;
export const NextIcon = (p: P) => <Icon {...p} size={24}><path d="m9 5 7 7-7 7" /></Icon>;
export const CloseIcon = (p: P) => <Icon {...p}><path d="m6 6 12 12M18 6 6 18" /></Icon>;
export const DownloadIcon = (p: P) => <Icon {...p}><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></Icon>;
export const PictureIcon = (p: P) => <Icon {...p}><rect x="3" y="4.5" width="18" height="15" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="m4 18 5-5 3 3 3.5-3.5L21 17" /></Icon>;
/** Optically centred: a triangle's middle is right of its box's. */
export const PlayIcon = (p: P) => <Icon {...p} fill="currentColor" strokeWidth={1.4}><path d="M8.5 5.8v12.4L18.5 12z" /></Icon>;
export const PauseIcon = (p: P) => <Icon {...p} strokeWidth={3.4}><path d="M9 6.5v11M15 6.5v11" /></Icon>;
