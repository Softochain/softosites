// In-process rate limits for the public ingest: a token bucket per key (IP, visitor). Mobile carriers in Bangladesh put
// many phones behind one address (CGNAT), so the per-IP limit is generous and the per-visitor one is the tight one.
// One server process owns the ingest (compose runs one app container); with several, each counts its own share.

export type Bucket = { tokens: number; at: number }

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>()
  constructor(
    /** most requests in a burst */
    readonly burst: number,
    /** tokens refilled per second */
    readonly perSecond: number,
    private readonly maxKeys = 200_000,
  ) {}

  /** true when the request may go on (and takes a token) */
  take(key: string, now = Date.now()): boolean {
    let b = this.buckets.get(key)
    if (!b) {
      if (this.buckets.size >= this.maxKeys) this.sweep(now)
      b = { tokens: this.burst, at: now }
      this.buckets.set(key, b)
    } else {
      b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.perSecond)
      b.at = now
    }
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
  }

  /** Drops full buckets (idle keys); when still too many, drops everything (a flood of new keys) */
  sweep(now = Date.now()) {
    for (const [k, b] of this.buckets) {
      if (b.tokens + ((now - b.at) / 1000) * this.perSecond >= this.burst) this.buckets.delete(k)
    }
    if (this.buckets.size >= this.maxKeys) this.buckets.clear()
  }

  get size() {
    return this.buckets.size
  }
}

const num = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** Per IP: 600 a minute, bursts of 120 (a CGNAT address is many phones) */
export const perIp = new RateLimiter(num('VISITORS_RATE_IP_BURST', 120), num('VISITORS_RATE_IP_PER_MIN', 600) / 60)
/** Per visitor id: 60 a minute, bursts of 30 */
export const perVisitor = new RateLimiter(num('VISITORS_RATE_VISITOR_BURST', 30), num('VISITORS_RATE_VISITOR_PER_MIN', 60) / 60)
