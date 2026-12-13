/**
 * ONE WAVE OF READS, ONE ROUND TRIP (money-fix F2, G110; DECISIONS row 397).
 *
 * Reads that need none of each other's answers are queued here and sent as ONE
 * `db.batch`: one round trip instead of one request per statement, and one
 * consistent snapshot (D1 runs a batch as a single transaction), so a screen
 * never mixes a state before and after a concurrent write between its reads.
 *
 * Each queued read gets its own promise of the statement's result, the shape
 * `.all()` answers; `send()` must be called once every read is queued. A failed
 * batch rejects every read of the wave with its error, as a failed statement
 * rejected its own `Promise.all` before.
 *
 * Read-only statements only, and never while another batch of the same request
 * may be in flight beside it (the tests' sqlite adapter runs a batch as one
 * BEGIN … COMMIT, which a second batch at the same moment would nest).
 */
type Queued = { statement: D1PreparedStatement; resolve: (result: D1Result<Record<string, unknown>>) => void; reject: (error: unknown) => void };

export class ReadWave {
  private queued: Queued[] = [];
  constructor(private readonly db: D1Database) {}

  /** Queue a read; its rows arrive when the wave is sent. */
  all<T = Record<string, unknown>>(statement: D1PreparedStatement): Promise<D1Result<T>> {
    return new Promise<D1Result<T>>((resolve, reject) => {
      this.queued.push({ statement, resolve: resolve as Queued['resolve'], reject });
    });
  }

  /** Queue a read of its first row (null when none), as `.first()` answers. */
  first<T = Record<string, unknown>>(statement: D1PreparedStatement): Promise<T | null> {
    return this.all<T>(statement).then((r) => r.results?.[0] ?? null);
  }

  /** Send every queued read as ONE batch. */
  send(): void {
    const queued = this.queued;
    this.queued = [];
    if (!queued.length) return;
    this.db.batch<Record<string, unknown>>(queued.map((q) => q.statement)).then(
      (out) => queued.forEach((q, i) => q.resolve(out[i])),
      (error: unknown) => queued.forEach((q) => q.reject(error)),
    );
  }
}

