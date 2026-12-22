// The platform's own AI keys (SoftoSites AI): many Gemini keys and many Groq keys from the environment, used round-robin
// with health. A key that is rate limited (429) cools down, one whose daily quota is spent cools down for longer, one
// that keeps failing with 5xx has its circuit opened for a while, and one the provider refuses (401/403) is set aside.
// Keys are never logged, returned or stored: every report names a key only by its label (gemini#1, groq#2).
//
// The pool is per process. Counters reset on restart; durable per-shop metering lives in the shop's usage rows.

export const PLATFORM_PROVIDERS = ['gemini', 'groq'] as const
export type PlatformProvider = (typeof PLATFORM_PROVIDERS)[number]

/** Why a call failed, as far as the pool cares */
export type FailureKind = 'rate_limited' | 'quota_exhausted' | 'server_error' | 'auth' | 'timeout'

export interface PoolTiming {
  /** Cool-down after a 429 without Retry-After */
  rateLimitMs: number
  /** Cool-down after the provider says the key's quota is spent */
  quotaMs: number
  /** Consecutive 5xx/timeouts that open a key's circuit */
  breakerThreshold: number
  /** How long an open circuit stays open */
  breakerMs: number
  /** A key the provider refused (401/403) is set aside this long */
  authMs: number
}

export const DEFAULT_TIMING: PoolTiming = {
  rateLimitMs: 60_000,
  quotaMs: 60 * 60_000,
  breakerThreshold: 3,
  breakerMs: 2 * 60_000,
  authMs: 24 * 60 * 60_000,
}

interface KeyState {
  provider: PlatformProvider
  label: string
  /** Kept in a closure-only field; never part of a snapshot */
  readonly secret: string
  requests: number
  successes: number
  failures: number
  inputTokens: number
  outputTokens: number
  consecutiveErrors: number
  unavailableUntil: number
  lastFailure: FailureKind | null
}

/** What may be shown or logged about a key: everything but the key */
export interface KeyHealth {
  provider: PlatformProvider
  label: string
  available: boolean
  unavailableUntil: string | null
  requests: number
  successes: number
  failures: number
  inputTokens: number
  outputTokens: number
  lastFailure: FailureKind | null
}

/** A key handed out for one call; report the outcome on it */
export interface Lease {
  provider: PlatformProvider
  label: string
  key: string
}

/** Splits a comma (or newline) separated list, dropping blanks and duplicates */
export function parseKeys(value: string | undefined): string[] {
  if (!value) return []
  return [...new Set(value.split(/[,\n]/).map((k) => k.trim()).filter(Boolean))]
}

export class KeyPool {
  private readonly keys: KeyState[] = []
  private readonly cursor: Record<PlatformProvider, number> = { gemini: 0, groq: 0 }

  constructor(
    keys: Partial<Record<PlatformProvider, string[]>>,
    readonly timing: PoolTiming = DEFAULT_TIMING,
    private readonly clock: () => number = Date.now,
  ) {
    for (const provider of PLATFORM_PROVIDERS) {
      ;(keys[provider] ?? []).forEach((secret, i) => {
        this.keys.push({
          provider,
          label: `${provider}#${String(i + 1)}`,
          secret,
          requests: 0,
          successes: 0,
          failures: 0,
          inputTokens: 0,
          outputTokens: 0,
          consecutiveErrors: 0,
          unavailableUntil: 0,
          lastFailure: null,
        })
      })
    }
  }

  size(provider?: PlatformProvider) {
    return provider ? this.keys.filter((k) => k.provider === provider).length : this.keys.length
  }

  /**
   * The next healthy key of a provider, round-robin, skipping keys in `exclude` (labels already tried for this
   * call). Null when none is available.
   */
  next(provider: PlatformProvider, exclude: ReadonlySet<string> = new Set()): Lease | null {
    const list = this.keys.filter((k) => k.provider === provider)
    const now = this.clock()
    for (let step = 0; step < list.length; step++) {
      const i = (this.cursor[provider] + step) % list.length
      const k = list[i]
      if (!k || exclude.has(k.label) || k.unavailableUntil > now) continue
      this.cursor[provider] = (i + 1) % list.length
      k.requests++
      return { provider, label: k.label, key: k.secret }
    }
    return null
  }

  succeeded(lease: Lease, usage: { inputTokens?: number; outputTokens?: number } = {}) {
    const k = this.find(lease)
    k.successes++
    k.consecutiveErrors = 0
    k.inputTokens += usage.inputTokens ?? 0
    k.outputTokens += usage.outputTokens ?? 0
  }

  failed(lease: Lease, kind: FailureKind, retryAfterMs?: number) {
    const k = this.find(lease)
    const now = this.clock()
    k.failures++
    k.lastFailure = kind
    const until = (ms: number) => (k.unavailableUntil = Math.max(k.unavailableUntil, now + ms))
    switch (kind) {
      case 'rate_limited':
        until(retryAfterMs && retryAfterMs > 0 ? retryAfterMs : this.timing.rateLimitMs)
        break
      case 'quota_exhausted':
        until(Math.max(retryAfterMs ?? 0, this.timing.quotaMs))
        break
      case 'auth':
        until(this.timing.authMs)
        break
      case 'server_error':
      case 'timeout':
        k.consecutiveErrors++
        if (k.consecutiveErrors >= this.timing.breakerThreshold) {
          until(this.timing.breakerMs)
          k.consecutiveErrors = 0
        }
        break
    }
  }

  health(): KeyHealth[] {
    const now = this.clock()
    return this.keys.map((k) => ({
      provider: k.provider,
      label: k.label,
      available: k.unavailableUntil <= now,
      unavailableUntil: k.unavailableUntil > now ? new Date(k.unavailableUntil).toISOString() : null,
      requests: k.requests,
      successes: k.successes,
      failures: k.failures,
      inputTokens: k.inputTokens,
      outputTokens: k.outputTokens,
      lastFailure: k.lastFailure,
    }))
  }

  private find(lease: Lease) {
    const k = this.keys.find((x) => x.label === lease.label)
    if (!k) throw new Error(`Unknown key ${lease.label}`)
    return k
  }
}
