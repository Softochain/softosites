// Who sent a browser event to POST /api/marketing/events. Meta and TikTok match server-side events with the buyer's IP
// and browser, and the beacon rate limit is per IP, so neither may be chosen by the caller.
//
// The storefront server (templates/storefront/src/pages/shopnex/events.ts) relays the buyer's event and says who the
// buyer is in x-softo-client-ip / x-softo-client-ua. Those headers are believed only with x-softo-client-sig, an HMAC
// of both values under a key only ShopNex and the storefront have (MARKETING_PROXY_TOKEN, else derived from
// SHOPNEX_SECRET, which both processes in the container read). Anyone else calling the endpoint directly gets the
// address our proxy saw: the API runs behind nginx and is handed a Request without its socket (routes/api/$.ts), so the
// proxy's X-Real-IP / rightmost X-Forwarded-For entries are the socket address (same rule as @shopnex/visitors).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

type Env = Record<string, string | undefined>

/** The key both sides compute; null when neither variable is set (then the relay headers are never believed) */
export function clientRelayKey(env: Env = process.env): string | null {
  if (env.MARKETING_PROXY_TOKEN) return env.MARKETING_PROXY_TOKEN
  if (!env.SHOPNEX_SECRET) return null
  return createHash('sha256').update(`shopnex-marketing-client-relay:${env.SHOPNEX_SECRET}`).digest('hex')
}

/** The x-softo-client-sig value for this IP and user agent */
export function signClient(key: string, ip: string, userAgent: string): string {
  return createHmac('sha256', key).update(`${ip}\n${userAgent}`).digest('hex')
}

const clean = (ip: string | undefined | null) => {
  const v = (ip ?? '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/^::ffff:(?=\d+\.)/i, '')
  return isIP(v) ? v : ''
}

function trustedHops(env: Env): number {
  const n = Number(env.VISITORS_TRUSTED_HOPS ?? 1)
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 1
}

/** The connecting address as our own proxy reported it ('' when no trusted proxy said) */
export function proxiedIp(headers: Headers, env: Env = process.env): string {
  const hops = trustedHops(env)
  if (hops === 0) return ''
  const forwarded = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (forwarded.length >= hops) return clean(forwarded[forwarded.length - hops])
  if (hops === 1) return clean(headers.get('x-real-ip'))
  return ''
}

function sameHex(a: string, b: string) {
  if (!/^[0-9a-f]{64}$/.test(a)) return false
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length === y.length && timingSafeEqual(x, y)
}

/** The buyer behind an event: the relayed values when the storefront signed them, else what the proxy saw */
export function eventClient(
  headers: Headers,
  env: Env = process.env,
): { ip: string; userAgent: string; relayed: boolean } {
  const ip = headers.get('x-softo-client-ip')
  const sig = headers.get('x-softo-client-sig')
  const key = clientRelayKey(env)
  if (ip != null && sig && key) {
    const userAgent = headers.get('x-softo-client-ua') ?? ''
    if (sameHex(sig.trim().toLowerCase(), signClient(key, ip, userAgent)))
      return { ip: clean(ip), userAgent, relayed: true }
  }
  return { ip: proxiedIp(headers, env), userAgent: headers.get('user-agent') ?? '', relayed: false }
}
