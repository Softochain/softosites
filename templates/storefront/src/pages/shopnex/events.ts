// POST /shopnex/events: the tracking runtime's events (src/runtime/track.ts), on the shop's own origin so no ad
// blocker list or CORS rule is involved. Passed on to ShopNex (/api/marketing/events), which sends them server-side to
// Meta and TikTok with the same event id as the browser pixel. The buyer's IP and browser go along: both platforms
// match events with them. They are signed (core/client-relay.ts), so ShopNex believes them from this server only.
// Nothing here is stored.
import type { APIRoute } from 'astro'
import { shopHeaders } from '../../core/marketing'
import { buyerIp, relayHeaders } from '../../core/client-relay'

const baseUrl = () =>
  (process.env.SHOPNEX_URL ?? import.meta.env?.SHOPNEX_URL ?? 'http://localhost:3000').replace(/\/$/, '')

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const body = await request.text()
  if (body.length > 16_000) return new Response(null, { status: 413 })
  let socket = ''
  try {
    socket = clientAddress
  } catch {
    socket = ''
  }
  const ip = buyerIp(request.headers, socket)
  try {
    const response = await fetch(`${baseUrl()}/api/marketing/events`, {
      method: 'POST',
      body,
      headers: {
        ...shopHeaders(),
        'content-type': 'application/json',
        ...relayHeaders(ip, request.headers.get('user-agent') ?? ''),
      },
      signal: AbortSignal.timeout(3000),
    })
    return new Response(null, { status: response.ok ? 204 : response.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
}
