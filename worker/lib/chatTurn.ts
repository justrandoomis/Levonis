/**
 * DOES THIS LINE START A TURN? — the one question behind «رسالة جديدة» to a
 * store, its customer and the support desk. Somebody typing four lines in a row
 * is one question waiting, so only the first of them rings.
 *
 * A LINE THAT WAS UNSENT IS NOT AN EARLIER LINE (0260). «Unsend and write again»
 * is how a mistake is corrected, and the corrected line is the only one the
 * other side can read: it rings although its writer's unsent line stands before
 * it. Each of those would be one more ring for one more unsend, so they have a
 * limit of their own; a line after somebody ELSE spoke is never limited, also
 * when that person has unsent what they said.
 */
import { isSchemaMissing } from './membershipBenefits';

/** How often one person may ring the other side of one thread again by rewriting an unsent line, per hour. */
export const REWRITE_RINGS_PER_HOUR = 3;

export interface SpokeBefore {
  /** Who wrote the line before, unsent or not. */
  any: string | null;
  /** Who wrote the last line that can still be read. */
  live: string | null;
}

/**
 * A system card («تم إنشاء الطلب», 0150) records an action, it is not somebody
 * speaking: a customer who places an order and then writes «أرجو الإسراع» is
 * starting a turn, and must still be heard.
 */
const spokeBeforeSql = (schema: 'full' | 'no-unsend' | 'oldest'): string => {
  const last = (only: string) =>
    `(SELECT sender_id FROM chat_messages WHERE chat_id = ?1 AND id <> ?2${schema === 'oldest' ? '' : ' AND is_system = 0'}${only}
       ORDER BY created_at DESC, rowid DESC LIMIT 1)`;
  return `SELECT ${last('')} AS any, ${last(schema === 'full' ? ' AND deleted_at IS NULL' : '')} AS live`;
};

/** For the send's own batch, where it runs before the line is written. */
export const spokeBeforeStatement = (db: D1Database, chatId: string, messageId: string): D1PreparedStatement =>
  db.prepare(spokeBeforeSql('full')).bind(chatId, messageId);

/** The same, asked afterwards. Without 0260 nothing is unsent; without 0150 there are no system cards to skip. */
async function spokeBefore(db: D1Database, chatId: string, messageId: string): Promise<SpokeBefore> {
  for (const schema of ['full', 'no-unsend', 'oldest'] as const) {
    try {
      const row = await db.prepare(spokeBeforeSql(schema)).bind(chatId, messageId).first<SpokeBefore>();
      return row ?? { any: null, live: null };
    } catch (e) {
      if (!isSchemaMissing(e) || schema === 'oldest') throw e;
    }
  }
  return { any: null, live: null };
}

/** `known` when the caller read it with the write (a line sent a moment later must not look like this one's predecessor). */
export async function startsTurn(db: D1Database, chatId: string, senderId: string, messageId: string, known?: SpokeBefore): Promise<boolean> {
  const before = known ?? (await spokeBefore(db, chatId, messageId));
  if (before.any !== senderId) return true;
  if (before.live === senderId) return false;
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
         window_start = ?2
       RETURNING count`
    )
    .bind(`chat-rewrite:${senderId}:${chatId}`, now - (now % 3600))
    .first<{ count: number }>();
  return Number(row?.count ?? 1) <= REWRITE_RINGS_PER_HOUR;
}
