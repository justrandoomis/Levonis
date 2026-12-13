/**
 * «REMEMBERED ONCE TRUE» — an installation probe asked once per binding per
 * isolate (money-fix F2, DECISIONS row 397).
 *
 * The finance pages asked sqlite_master whether a migration had landed on
 * every request, and «الأشخاص» once per person: about 25 of the people tab's
 * ~70 sequential D1 waits. A migration never un-lands, so a «yes» is kept for
 * the binding (a WeakMap, so a test's fresh database never reads another's
 * answer). A «no» is never kept: the next call asks again, and a table created
 * later is seen at once. A failed probe throws as before and remembers nothing.
 * Each caller keeps its own probe SQL, so what counts as installed is unchanged.
 */
const PRESENT = new WeakMap<object, Set<string>>();
/** A probe in flight: callers side by side (the people of «الأشخاص») share one question. Dropped when answered. */
const ASKING = new WeakMap<object, Map<string, Promise<boolean>>>();

export function installedOnce(db: D1Database, key: string, ask: () => Promise<boolean>): Promise<boolean> {
  const binding = db as unknown as object;
  if (PRESENT.get(binding)?.has(key)) return Promise.resolve(true);
  let asking = ASKING.get(binding);
  if (!asking) ASKING.set(binding, (asking = new Map()));
  const pending = asking.get(key);
  if (pending) return pending;
  const answer = ask().then((yes) => {
    if (yes) {
      let seen = PRESENT.get(binding);
      if (!seen) PRESENT.set(binding, (seen = new Set()));
      seen.add(key);
    }
    return yes;
  }).finally(() => asking.delete(key));
  asking.set(key, answer);
  return answer;
}

/** Tests only: forget every remembered «yes» of a binding (a test that renames a table away mid-life; a migration never does). */
export function forgetInstalled(db: D1Database): void { PRESENT.delete(db as unknown as object); }

/** Is table `name` on this database? Remembered once true. */
export const tableInstalled = (db: D1Database, name: string) =>
  installedOnce(db, `table:${name}`, async () => !!(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(name).first()));

/**
 * Which of `names` are on this database? `ask` runs the caller's own probe and
 * returns the names it found. The whole set is remembered once every name is
 * there (a set that is still growing is asked again next time).
 */
export async function presentTables(db: D1Database, names: readonly string[], ask: () => Promise<string[]>): Promise<Set<string>> {
  const key = `tables:${names.join(',')}`;
  if (PRESENT.get(db as unknown as object)?.has(key)) return new Set(names);
  const found = new Set(await ask());
  if (names.every((name) => found.has(name))) await installedOnce(db, key, () => Promise.resolve(true));
  return found;
}
