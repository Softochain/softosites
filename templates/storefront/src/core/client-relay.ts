// The buyer's IP and browser, passed on with a tracking event to ShopNex (modules/marketing/src/client.ts), which
// believes them only with x-softo-client-sig: an HMAC under the key both sides derive the same way
// (MARKETING_PROXY_TOKEN, else from SHOPNEX_SECRET). Without either, the headers are sent unsigned and ShopNex ignores
// them. Keep the derivation in step with modules/marketing/src/client.ts.
import { createHash, createHmac } from 'node:crypto'
import { isIP } from 'node:net'

type Env = Record<string, string | undefined>

export function clientRelayKey(env: Env = process.env): string | null {
  if (env.MARKETING_PROXY_TOKEN) return env.MARKETING_PROXY_TOKEN
  if (!env.SHOPNEX_SECRET) return null
  return createHash('sha256').update(`shopnex-marketing-client-relay:${env.SHOPNEX_SECRET}`).digest('hex')
}

const clean = (ip: string | undefined | null) => {
  const v = (ip ?? '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/^::ffff:(?=\d+\.)/i, '')
  return isIP(v) ? v : ''
}

/**
 * The buyer's address: what our nginx added (rightmost VISITORS_TRUSTED_HOPS entries of X-Forwarded-For, or the
 * X-Real-IP it always overwrites), else the socket. Never the leftmost entry, which the visitor can write.
 */
export function buyerIp(headers: Headers, socket: string, env: Env = process.env): string {
  const n = Number(env.VISITORS_TRUSTED_HOPS ?? 1)
  const hops = Number.isInteger(n) && n >= 0 && n <= 5 ? n : 1
  if (hops > 0) {
    const forwarded = (headers.get('x-forwarded-for') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (forwarded.length >= hops) return clean(forwarded[forwarded.length - hops])
    if (hops === 1 && headers.get('x-real-ip')) return clean(headers.get('x-real-ip'))
  }
  return clean(socket)
}

/** x-softo-client-ip / -ua, plus -sig when a key is configured */
export function relayHeaders(ip: string, userAgent: string, env: Env = process.env): Record<string, string> {
  const headers: Record<string, string> = {
    'x-softo-client-ip': ip.slice(0, 64),
    'x-softo-client-ua': userAgent.slice(0, 500),
  }
  const key = clientRelayKey(env)
  if (key) {
    headers['x-softo-client-sig'] = createHmac('sha256', key)
      .update(`${headers['x-softo-client-ip']}\n${headers['x-softo-client-ua']}`)
      .digest('hex')
  }
  return headers
}
