/**
 * THE SCREEN WAS DRAWN FOR SOMEBODY ELSE (DECISIONS row 390). The session
 * cookie belongs to the browser, not to the tab: sign out and in as another
 * person in one tab, and a conversation still open in a second one sends under
 * the new person's name. The tab cannot see that happen. So a screen says whom
 * it was drawn for (`CHAT_ACCOUNT_HEADER`), and a writing door refuses when the
 * session is another account's.
 *
 * IT ONLY EVER REFUSES. Who is asking is the session and nothing else: the
 * header is compared here, in one place, and never read for any other purpose.
 * No header is a tab from before this rule, and it works as it did. It reads no
 * database, and stands before the route's own limits and checks.
 */
import type { Context, Next } from 'hono';
import { CHAT_ACCOUNT_CHANGED, CHAT_ACCOUNT_HEADER } from '../../packages/contracts/src/chatLive';
import { HttpError } from './http';
import type { AppContext } from './types';

export function assertSameAccount(c: Context<AppContext>): void {
  const drawnFor = c.req.header(CHAT_ACCOUNT_HEADER)?.trim();
  const user = c.get('user');
  // Signed out: the route's own 401 says so.
  if (drawnFor && user && drawnFor !== user.id) {
    throw new HttpError(409, 'Another account is signed in on this browser now. Reload the page.', CHAT_ACCOUNT_CHANGED);
  }
}

/** For a whole router: every method but a read. Registered BEFORE the admin check, so a desk tab learns the real reason. */
export async function sameAccount(c: Context<AppContext>, next: Next): Promise<void> {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') assertSameAccount(c);
  await next();
}
