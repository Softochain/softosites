// Small shared helpers: money as gateway decimal strings, the session id as a gateway-safe ref, signed URL tokens,
// and fetch with a timeout.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { GatewayError } from './types'

/** 12345 → "123.45" (BDT has 2 decimals; every gateway here takes a decimal string) */
export function toDecimal(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new GatewayError(`Invalid amount ${cents}`)
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
}

/** "123.45" / 123.45 / "123.4" → 12345; null for anything that isn't a plain non-negative amount */
export function fromDecimal(value: unknown): number | null {
  const s = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(s)
  if (!m) return null
  const frac = (m[2] ?? '').padEnd(4, '0')
  // 4 decimals in, rounded to the poisha (SSLCommerz reports "100.0000")
  const tenThousandths = Number(m[1]) * 10_000 + Number(frac)
  return Math.round(tenThousandths / 100)
}

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** A UUID as 22 base62 characters: fits every gateway's transaction id (SSLCommerz tran_id ≤ 30) */
export function refOf(sessionId: string): string {
  const hex = sessionId.replace(/-/g, '')
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new GatewayError(`Not a session id: ${sessionId}`)
  let n = BigInt(`0x${hex}`)
  let out = ''
  while (n > 0n) {
    out = B62[Number(n % 62n)] + out
    n /= 62n
  }
  return out.padStart(22, '0')
}

export function sessionOf(ref: string): string | null {
  if (!/^[0-9A-Za-z]{22}$/.test(ref)) return null
  let n = 0n
  for (const ch of ref) n = n * 62n + BigInt(B62.indexOf(ch))
  if (n >= 1n << 128n) return null
  const hex = n.toString(16).padStart(32, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// --- signed tokens in the callback / IPN URLs: which shop and session, unforgeable ---

export type UrlClaims = { i: string; s: string; p: string }

const b64 = (input: Buffer | string) => Buffer.from(input).toString('base64url')
const keyFrom = (appKey: string, label: string) =>
  Buffer.from(hkdfSync('sha256', appKey, `shopnex-${label}`, 'callback-token', 32))

export function signToken(appKey: string, label: string, claims: UrlClaims) {
  const body = b64(JSON.stringify(claims))
  return `${body}.${b64(createHmac('sha256', keyFrom(appKey, label)).update(body).digest())}`
}

export function readToken(appKey: string, label: string, token: string): UrlClaims | null {
  const [body, mac, extra] = token.split('.')
  if (!body || !mac || extra !== undefined) return null
  const want = createHmac('sha256', keyFrom(appKey, label)).update(body).digest()
  const got = Buffer.from(mac, 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as UrlClaims
    return typeof c.i === 'string' && typeof c.s === 'string' && typeof c.p === 'string' ? c : null
  } catch {
    return null
  }
}

/** Constant-time string compare */
export function sameText(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** fetch → parsed JSON with a timeout; a non-2xx or non-JSON answer is a GatewayError (body not echoed: may hold keys) */
export async function fetchJson<T>(
  f: typeof fetch,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 30_000) })
  const text = await res.text()
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new GatewayError(`Gateway answered ${res.status} with a non-JSON body`)
  }
  if (!res.ok) {
    const msg = (json as Record<string, unknown> | null) ?? {}
    const detail = String(msg.errorMessage ?? msg.errorMessageEn ?? msg.message ?? msg.failedreason ?? '')
    throw new GatewayError(`Gateway answered ${res.status}${detail ? `: ${detail}` : ''}`)
  }
  return json as T
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
