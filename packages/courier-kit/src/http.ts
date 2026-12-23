// The one place the kit talks to a courier: JSON in and out, a timeout, retries with backoff for what is safe to
// retry, and errors that never carry a secret (credentials are scrubbed from every message).
import { timingSafeEqual } from 'node:crypto'
import { CourierError, type CourierCtx } from './types'

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers?: Record<string, string>
  query?: Record<string, string | number | undefined>
  body?: unknown
  timeoutMs?: number
  /** Retries for 429, 5xx and network errors. A POST that books a parcel must not be retried after the courier may have seen it. */
  retries?: number
  /** Values to scrub from error text, on top of the credentials */
  secrets?: string[]
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504])

export function scrub(text: string, secrets: Iterable<string>) {
  let out = text
  for (const secret of secrets) if (secret.length >= 4) out = out.split(secret).join('***')
  return out
}

export function defaultCtxParts(): Pick<CourierCtx, 'fetch' | 'sleep'> {
  return { fetch: (...args) => globalThis.fetch(...args), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }
}

/** Returns the parsed JSON body (null when empty). Throws CourierError on a non-2xx answer or an unreachable courier. */
export async function request<T = unknown>(ctx: CourierCtx, url: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  // A POST is retried only on 429 (the courier did not process it) unless the caller says otherwise
  const retries = options.retries ?? (method === 'GET' ? 2 : 0)
  const secrets = [...Object.values(ctx.creds), ...(options.secrets ?? [])]
  const target = new URL(url)
  for (const [k, v] of Object.entries(options.query ?? {})) if (v !== undefined) target.searchParams.set(k, String(v))

  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await ctx.fetch(target, {
        method,
        headers: {
          accept: 'application/json',
          ...(options.body !== undefined && { 'content-type': 'application/json' }),
          ...options.headers,
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        // 45s: from our server some courier APIs (Pathao over IPv4) take ~20s to answer even when healthy
        signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
      })
    } catch (error) {
      // No answer: a GET (or an explicit retries) may try again; a booking POST is not repeated blind
      if (attempt < retries && (method === 'GET' || options.retries !== undefined)) {
        await ctx.sleep(backoff(attempt))
        continue
      }
      throw new CourierError(`Could not reach the courier (${scrub(reason(error), secrets)})`, undefined, true)
    }
    const text = await res.text().catch(() => '')
    if (res.ok) {
      if (!text) return null as T
      try {
        return JSON.parse(text) as T
      } catch {
        throw new CourierError('The courier answered with something that is not JSON', res.status)
      }
    }
    const retryable = RETRY_STATUS.has(res.status)
    const mayRetry = method === 'GET' || res.status === 429 || options.retries !== undefined
    if (retryable && mayRetry && attempt < retries) {
      await ctx.sleep(retryDelay(res, attempt))
      continue
    }
    throw new CourierError(
      `The courier answered ${res.status}: ${scrub(summary(text), secrets)}`,
      res.status,
      retryable,
    )
  }
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
const backoff = (attempt: number) => Math.min(500 * 2 ** attempt, 8_000)
function retryDelay(res: Response, attempt: number) {
  const after = Number(res.headers.get('retry-after'))
  return Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 30_000) : backoff(attempt)
}

/** The courier's error message when it is JSON, else the first part of the text */
function summary(text: string) {
  try {
    const body = JSON.parse(text) as Record<string, unknown>
    const msg = body.message ?? body.error ?? body.errors ?? body.detail
    if (msg) return (typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 300)
  } catch {
    // not JSON
  }
  return text.slice(0, 200) || 'no details'
}

/** Compares secrets in constant time (a webhook's shared secret) */
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
