/**
 * Best effort protection for one Worker isolate. The authoritative controls
 * are the edge bindings and the server-side limits on the account and action.
 * No request, response, session or in-flight Promise is shared here.
 */
export const LOCAL_LIMITS = {
  SHOP_BURST: { limit: 600, period: 10 },
  SHOP_SUSTAINED: { limit: 2400, period: 60 },
  SHOP_PRESSURE: { limit: 12000, period: 10 },
} as const;
type Tier = keyof typeof LOCAL_LIMITS;

// Network keys are short digests, used only when the corresponding binding
// fails. When full, new keys share an overflow budget per class until rollover.
// Existing counters and the separate aggregate ceiling are never evicted.
const MAX_LOCAL_KEYS = 2048;
type Window = { until: number; used: Map<string, number> };
export class StandbyCounters {
  private readonly windows = new Map<Tier, Window>();

  admit(tier: Tier, kind: string, digest: string, weight: number, now: number): boolean {
    const { limit, period } = LOCAL_LIMITS[tier];
    let window = this.windows.get(tier);
    if (!window || now >= window.until) {
      window = { until: now + period * 1000, used: new Map() };
      this.windows.set(tier, window);
    }
    const counters = window.used;
    let key = tier === 'SHOP_PRESSURE' ? kind : kind + '|' + digest;
    if (tier !== 'SHOP_PRESSURE' && counters.size >= MAX_LOCAL_KEYS && !counters.has(key)) {
      key = kind + '|overflow';
    }
    const cost = (counters.get(key) ?? 0) + weight;
    if (cost > limit) return false;
    counters.set(key, cost);
    return true;
  }
}

/**
 * Do not build a queue of payloads. Hold a slot only until a short JSON
 * handler returns. A short-lived lease prevents an interrupted request that
 * never unwinds from permanently occupying a slot. No request is cancelled.
 */
export class WorkSlots {
  private readonly active = new Set<{ until: number }>();

  constructor(private readonly capacity: number) {}

  acquire(now: number): (() => void) | null {
    if (this.active.size >= this.capacity) {
      for (const token of this.active) if (token.until <= now) this.active.delete(token);
      if (this.active.size >= this.capacity) return null;
    }
    const token = { until: now + 120_000 };
    this.active.add(token);
    return () => { this.active.delete(token); };
  }
}
