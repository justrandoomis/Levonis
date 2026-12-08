import type { CSSProperties } from 'react';

/**
 * The desk's panels and the order modal are the very colour of the other side's
 * bubbles on /chats, so on them those bubbles are a step darker than any surface.
 */
export const THEIRS_ON_SURFACE = { '--lvc-them': 'color-mix(in oklab,var(--color-text-primary) 8%,var(--color-surface-raised))' } as CSSProperties;
