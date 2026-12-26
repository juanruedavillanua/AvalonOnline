export interface RateLimitRule {
  maxRequests: number;
  windowMs: number;
}

interface BucketEntry {
  timestamps: number[];
}

export class RateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Returns true if allowed, false if rate-limited. */
  allow(bucketName: string, clientKey: string, rule: RateLimitRule): boolean {
    const now = this.now();
    const cutoff = now - rule.windowMs;
    const key = `${bucketName}:${clientKey}`;
    const entry = this.buckets.get(key) ?? { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    if (entry.timestamps.length >= rule.maxRequests) {
      this.buckets.set(key, entry);
      return false;
    }
    entry.timestamps.push(now);
    this.buckets.set(key, entry);
    return true;
  }

  cleanup(maxWindowMs = 15 * 60 * 1000): void {
    const cutoff = this.now() - maxWindowMs;
    for (const [key, entry] of this.buckets.entries()) {
      entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
      if (entry.timestamps.length === 0) this.buckets.delete(key);
    }
  }
}
