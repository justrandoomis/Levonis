/**
 * ONE SEND, ONE LINE — for the support tickets and the complaints (0260,
 * DECISIONS row 390), the rule the chats have had since 0150.
 *
 * A browser may repeat a POST by itself after a connection reset (Chromium was
 * seen doing it), and the two copies can arrive together, so asking «is it
 * there already?» before writing is not enough. THE UNIQUE INDEX DECIDES: the
 * copy that loses breaks it, which undoes everything in its own batch, and is
 * answered with the line the other one stored. The caller returns that answer
 * before anybody is told a second time.
 */
import { isSchemaMissing } from './membershipBenefits';

/**
 * `write(true)` stores the line with its `client_id`, in ONE batch with every
 * other change it makes. Answers null when this call wrote it, or the stored
 * row when it was already there. A database without 0260 writes as before
 * (`write(false)`), without the guarantee.
 */
export async function onceByClientId<T>(
  clientId: string | null,
  write: (withClientId: boolean) => Promise<unknown>,
  stored: () => Promise<T | null>
): Promise<T | null> {
  try {
    await write(clientId !== null);
    return null;
  } catch (e) {
    if (clientId === null) throw e;
    if (isSchemaMissing(e)) {
      await write(false);
      return null;
    }
    if (!/UNIQUE constraint failed:[^\n]*\.client_id/i.test(e instanceof Error ? e.message : String(e))) throw e;
    const line = await stored();
    if (!line) throw e;
    return line;
  }
}

/** A line's `client_id`, for the person who sent it and nobody else. */
export const ownClientId = (m: Record<string, unknown>, viewerId: string): string | null =>
  m.sender_id === viewerId && typeof m.client_id === 'string' ? m.client_id : null;
