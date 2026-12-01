/**
 * WORK FOR ONE KEY RUNS IN THE ORDER IT WAS ASKED FOR; DIFFERENT KEYS DO NOT
 * WAIT FOR EACH OTHER (owner, 2026-12-01, DECISIONS row 377: tap the next
 * stage on several orders without waiting for each answer).
 *
 * A failed job never stops the jobs queued behind it on the same key: each job
 * handles its own error, and the next one starts when the previous settles.
 */
export function createKeyedQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, job: () => Promise<T>): Promise<T> {
      const result = (tails.get(key) ?? Promise.resolve()).then(job, job);
      const tail = result.then(
        () => undefined,
        () => undefined
      );
      tails.set(key, tail);
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return result;
    },
    /** Keys with work queued or running. */
    get size() {
      return tails.size;
    },
  };
}
