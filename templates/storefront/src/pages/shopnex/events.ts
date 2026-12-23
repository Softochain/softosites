// POST /shopnex/events: the tracking runtime's events (src/runtime/track.ts), on the shop's own origin so no ad
// blocker list or CORS rule is involved. Passed on to ShopNex (/api/marketing/events), which sends them server-side to
// Meta and TikTok with the same event id as the browser pixel. The buyer's IP and browser go along: both platforms
// match events with them. Nothing here is stored.
import type { APIRoute } from 'astro'
import { shopHeaders } from '../../core/marketing'

const baseUrl = () => (process.env.SHOPNEX_URL ?? import.meta.env?.SHOPNEX_URL ?? 'http://localhost:3000').replace(/\/$/, '')

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const body = await request.text()
  if (body.length > 16_000) return new Response(null, { status: 413 })
  let ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || ''
  if (!ip) {
    try {
      ip = clientAddress
    } catch {
      ip = ''
    }
  }
  try {
    const response = await fetch(`${baseUrl()}/api/marketing/events`, {
      method: 'POST',
      body,
      headers: {
        ...shopHeaders(),
        'content-type': 'application/json',
        'x-softo-client-ip': ip.slice(0, 64),
        'x-softo-client-ua': (request.headers.get('user-agent') ?? '').slice(0, 500),
      },
      signal: AbortSignal.timeout(3000),
    })
    return new Response(null, { status: response.ok ? 204 : response.status, headers: { 'cache-control': 'no-store' } })
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } })
  }
}
