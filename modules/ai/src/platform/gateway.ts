// SoftoSites AI: the platform's own AI, for shops that have not set up a key of their own (Settings → AI). One call:
//   kill switch → global daily/monthly budget → Gemini keys round-robin (a key that fails is put on cool-down and the
//   next one is tried) → Groq keys the same way → a clear error when nothing could answer.
// Per-shop plan limits are not checked here: every AI run (this one, a shop's own key, an app) is metered in
// generations.run through the ai.meter hook, before the call and after it.
//
// Configuration is read from the environment once (see docs/softochain/ai-gateway.md). Keys are never logged.
import { z } from 'zod'
import { CLIENTS, ProviderError, type ChatRequest, type ChatResult, type FetchLike } from './clients'
import { DEFAULT_TIMING, KeyPool, PLATFORM_PROVIDERS, parseKeys, type PlatformProvider, type PoolTiming } from './pool'

export interface PlatformConfig {
  keys: Record<PlatformProvider, string[]>
  models: Record<PlatformProvider, string>
  /** Kill switch: no platform AI call is made at all */
  disabled: boolean
  /** Whole-platform caps, null = none. Counted in this process (see the doc) */
  dailyRequestCap: number | null
  dailyTokenCap: number | null
  monthlyTokenCap: number | null
  timing: PoolTiming
}

export const DEFAULT_MODELS: Record<PlatformProvider, string> = {
  gemini: 'gemini-2.5-flash',
  groq: 'llama-3.3-70b-versatile',
}

const positive = (value: string | undefined) => {
  const n = Number(value?.trim())
  return value?.trim() && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
}
/** A set, non-blank value, trimmed */
const text = (value: string | undefined) => {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  return trimmed
}
const seconds = (value: string | undefined, fallbackMs: number) => {
  const n = positive(value)
  return n === null ? fallbackMs : n * 1000
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): PlatformConfig {
  return {
    keys: { gemini: parseKeys(env.SOFTOSITES_AI_GEMINI_KEYS), groq: parseKeys(env.SOFTOSITES_AI_GROQ_KEYS) },
    models: {
      gemini: text(env.SOFTOSITES_AI_GEMINI_MODEL) ?? DEFAULT_MODELS.gemini,
      groq: text(env.SOFTOSITES_AI_GROQ_MODEL) ?? DEFAULT_MODELS.groq,
    },
    disabled: /^(1|true|yes|on)$/i.test(env.SOFTOSITES_AI_DISABLED?.trim() ?? ''),
    dailyRequestCap: positive(env.SOFTOSITES_AI_DAILY_REQUEST_CAP),
    dailyTokenCap: positive(env.SOFTOSITES_AI_DAILY_TOKEN_CAP),
    monthlyTokenCap: positive(env.SOFTOSITES_AI_MONTHLY_TOKEN_CAP),
    timing: {
      ...DEFAULT_TIMING,
      rateLimitMs: seconds(env.SOFTOSITES_AI_COOLDOWN_SECONDS, DEFAULT_TIMING.rateLimitMs),
      quotaMs: seconds(env.SOFTOSITES_AI_QUOTA_COOLDOWN_SECONDS, DEFAULT_TIMING.quotaMs),
    },
  }
}

/** Codes a caller can act on; the messages are written for shop staff */
export type PlatformAiFailure = 'DISABLED' | 'NOT_CONFIGURED' | 'BUDGET_EXHAUSTED' | 'UNAVAILABLE' | 'REJECTED'

export class PlatformAiError extends Error {
  constructor(
    readonly code: PlatformAiFailure,
    message: string,
    /** Labels and reasons of the keys tried, for logs (never the keys) */
    readonly attempts: { label: string; reason: string }[] = [],
  ) {
    super(message)
  }
}

export interface PlatformResult extends ChatResult {
  provider: PlatformProvider
  /** gemini#2: which key answered, for cost attribution */
  keyLabel: string
}

export class PlatformAi {
  readonly pool: KeyPool
  private day = ''
  private month = ''
  private dayRequests = 0
  private dayTokens = 0
  private monthTokens = 0

  constructor(
    readonly config: PlatformConfig,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
    private readonly clock: () => number = Date.now,
  ) {
    this.pool = new KeyPool(config.keys, config.timing, clock)
  }

  /** True when a call could be attempted at all (keys exist and the kill switch is off) */
  get configured() {
    return !this.config.disabled && this.pool.size() > 0
  }

  usage() {
    this.roll()
    return {
      day: this.day,
      requests: this.dayRequests,
      tokens: this.dayTokens,
      monthTokens: this.monthTokens,
      keys: this.pool.health(),
    }
  }

  async complete(req: ChatRequest): Promise<PlatformResult> {
    if (this.config.disabled) throw new PlatformAiError('DISABLED', 'SoftoSites AI is switched off for now. Try again later.')
    if (this.pool.size() === 0) throw new PlatformAiError('NOT_CONFIGURED', 'SoftoSites AI is not set up on this server.')
    this.assertBudget()
    this.dayRequests++

    const attempts: { label: string; reason: string }[] = []
    for (const provider of PLATFORM_PROVIDERS) {
      const tried = new Set<string>()
      for (let lease = this.pool.next(provider, tried); lease; lease = this.pool.next(provider, tried)) {
        tried.add(lease.label)
        try {
          const result = await CLIENTS[provider](this.fetchFn, lease.key, this.config.models[provider], req)
          this.pool.succeeded(lease, result)
          this.spend((result.inputTokens ?? 0) + (result.outputTokens ?? 0))
          return { ...result, provider, keyLabel: lease.label }
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error
          attempts.push({ label: lease.label, reason: error.kind ?? `rejected ${String(error.status)}` })
          // A bad request fails the same on every key of this provider: go on to the next provider
          if (!error.kind) break
          this.pool.failed(lease, error.kind, error.retryAfterMs)
        }
      }
    }
    const rejected = attempts.length > 0 && attempts.every((a) => a.reason.startsWith('rejected'))
    throw rejected
      ? new PlatformAiError('REJECTED', 'SoftoSites AI could not handle this request. Try rewording it.', attempts)
      : new PlatformAiError('UNAVAILABLE', 'SoftoSites AI is busy right now. Try again in a few minutes.', attempts)
  }

  private roll() {
    const now = new Date(this.clock()).toISOString()
    if (now.slice(0, 10) !== this.day) {
      this.day = now.slice(0, 10)
      this.dayRequests = 0
      this.dayTokens = 0
    }
    if (now.slice(0, 7) !== this.month) {
      this.month = now.slice(0, 7)
      this.monthTokens = 0
    }
  }

  private assertBudget() {
    this.roll()
    const { dailyRequestCap, dailyTokenCap, monthlyTokenCap } = this.config
    const over =
      (dailyRequestCap !== null && this.dayRequests >= dailyRequestCap) ||
      (dailyTokenCap !== null && this.dayTokens >= dailyTokenCap) ||
      (monthlyTokenCap !== null && this.monthTokens >= monthlyTokenCap)
    if (over) throw new PlatformAiError('BUDGET_EXHAUSTED', "SoftoSites AI has reached today's limit. Try again tomorrow.")
  }

  private spend(tokens: number) {
    this.roll()
    this.dayTokens += tokens
    this.monthTokens += tokens
  }
}

let instance: PlatformAi | null = null

/** The process's platform AI, configured from the environment on first use */
export function platformAi(): PlatformAi {
  return (instance ??= new PlatformAi(configFromEnv()))
}

/** Tests (and a config reload) replace it */
export function setPlatformAi(next: PlatformAi | null) {
  instance = next
}

/** Parses the model's JSON answer; models sometimes wrap it in a ``` fence */
export function parseJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  return JSON.parse(trimmed)
}

/** The output schema as JSON Schema, for the prompt */
export const schemaText = (schema: z.ZodType) => JSON.stringify(z.toJSONSchema(schema, { unrepresentable: 'any' }))
