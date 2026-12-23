// Drops stored pages from the storefront's page cache (core/page-cache) when a shop changes. ShopNex calls it after every
// owner change (theme publish, products, pages, settings), a checkout (stock) and a status change (suspended, deleted):
// modules/rpc/src/storefront-purge.ts. Only with the shared token (STOREFRONT_PURGE_TOKEN, else derived from
// SHOPNEX_SECRET); without one configured the endpoint does not exist. nginx also refuses /shopnex/cache/ from outside
// (deploy/nginx): ShopNex reaches it on the container's own address.
//
//   POST /shopnex/cache/purge   authorization: Bearer <token>   {"shopId":"…"} | {"host":"shop.example.com"} | {"all":true}
import type { APIRoute } from 'astro'
import { authorizedPurge, pageCache, purgeToken } from '../../../core/page-cache'
import { clearMarketingCache } from '../../../core/marketing'

export const prerender = false

const json = (status: number, body: object) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })

export const POST: APIRoute = async ({ request }) => {
  const token = purgeToken()
  if (!token) return json(404, { error: 'not_found' })
  if (!authorizedPurge(request.headers.get('authorization'), token)) return json(401, { error: 'unauthorized' })
  let body: { shopId?: unknown; host?: unknown; all?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return json(400, { error: 'invalid_json' })
  }
  const shopId = typeof body.shopId === 'string' && body.shopId ? body.shopId : undefined
  const host = typeof body.host === 'string' && body.host ? body.host : undefined
  if (!shopId && !host && body.all !== true) return json(400, { error: 'shopId, host or all is required' })
  const purged = pageCache.purge({ shopId, host })
  clearMarketingCache()
  return json(200, { purged })
}

export const ALL: APIRoute = () => json(405, { error: 'method_not_allowed' })
