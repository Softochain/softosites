// /lp/<slug>: an ad landing page (modules/landing). ShopNex renders the whole page (one HTML document, inline CSS and
// a small script, no theme or framework JS) so it stays fast on phones; this route passes it through under the shop's
// own domain and tells ShopNex the origin buyers see and where the browser should post the order.
import type { APIRoute } from 'astro'
import { browserBaseUrl, browserConfig, publicOrigin, requestContext } from '../../core/shopnex'

const apiUrl = process.env.SHOPNEX_URL ?? import.meta.env?.SHOPNEX_URL ?? 'http://localhost:3000'
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/

const notFound = () =>
  new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=60' } })

export const GET: APIRoute = async ({ params, url }) => {
  const slug = params.slug ?? ''
  if (!SLUG.test(slug)) return notFound()
  const headers = new Headers({
    accept: 'text/html',
    'x-landing-origin': publicOrigin(url),
    'x-landing-api': browserBaseUrl(),
  })
  const host = requestContext.getStore()?.host
  if (process.env.TENANCY_MODE === 'multi' && host) headers.set('x-forwarded-host', host)
  if (browserConfig.publishableKey) headers.set('x-shopnex-key', browserConfig.publishableKey)
  let res: Response
  try {
    res = await fetch(`${apiUrl}/api/lp/${slug}`, { headers, signal: AbortSignal.timeout(10_000) })
  } catch {
    return new Response('Service unavailable', { status: 503, headers: { 'retry-after': '30' } })
  }
  if (res.status === 404) return notFound()
  if (!res.ok) return new Response('Service unavailable', { status: 502 })
  return new Response(res.body, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Prices and stock change: a minute in shared caches, served stale while it refreshes
      'cache-control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
      'x-robots-tag': res.headers.get('x-robots-tag') ?? 'noindex',
    },
  })
}
