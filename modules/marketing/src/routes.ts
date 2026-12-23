// Public HTTP surface, mounted under /api by modules/api. The storefront server calls the first two while rendering a
// page; the third receives the browser's events through the storefront's own /shopnex/events (first-party).
//   GET  /api/marketing/page?path=&template=&handle=   head/body code, SEO overrides, JSON-LD (shop-level, cacheable)
//   GET  /api/marketing/redirect?path=                 the redirect for a path that is a 404, if any
//   POST /api/marketing/events                         an event from softoTrack(), sent on to Meta/TikTok server-side
// The shop comes from the request host (or the publishable key), like every storefront call.
import { Hono, type Context } from 'hono'
import { db } from '@shopnex/db'
import { resolveStorefrontShop } from '@shopnex/tenancy'
import { findRedirect, pageConfig } from './data'
import { registerPurchaseHook } from './purchase'
import { startMarketingWorker } from './queue'
import { ingestBeacon, BeaconError } from './beacon'
import { eventClient } from './client'

registerPurchaseHook()
startMarketingWorker(db)

export const marketingRoutes = new Hono()

async function shopOf(c: Context) {
  const resolved = await resolveStorefrontShop(c.req.raw.headers)
  return resolved.ok ? resolved.shop : null
}

const originOf = (c: Context) => {
  const host = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host') || 'localhost'
  const proto =
    c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() || (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto}://${host}`
}

marketingRoutes.get('/marketing/page', async (c) => {
  const shop = await shopOf(c)
  if (!shop) return c.json({ error: 'shop_not_found' }, 404)
  const path = (c.req.query('path') ?? '/').slice(0, 500)
  const template = c.req.query('template')?.slice(0, 60)
  const handle = c.req.query('handle')?.slice(0, 300)
  const config = await pageConfig(db, { id: shop.id, name: shop.name }, { path, template, handle }, originOf(c))
  c.header('cache-control', 'private, max-age=30')
  return c.json(config)
})

marketingRoutes.get('/marketing/redirect', async (c) => {
  const shop = await shopOf(c)
  if (!shop) return c.json({ error: 'shop_not_found' }, 404)
  const found = await findRedirect(db, shop.id, (c.req.query('path') ?? '').slice(0, 500))
  return found ? c.json(found) : c.json({ error: 'not_found' }, 404)
})

marketingRoutes.post('/marketing/events', async (c) => {
  const raw = await c.req.text()
  if (raw.length > 16_000) return c.json({ error: 'too_large' }, 413)
  const shop = await shopOf(c)
  if (!shop) return c.json({ error: 'shop_not_found' }, 404)
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return c.json({ error: 'bad_json' }, 400)
  }
  // The relayed buyer IP/UA only with the storefront's signature; otherwise the address our proxy saw (client.ts)
  const { ip, userAgent } = eventClient(c.req.raw.headers)
  try {
    const queued = await ingestBeacon(db, shop.id, body, { ip, userAgent })
    return c.json({ ok: true, queued })
  } catch (error) {
    if (error instanceof BeaconError) return c.json({ error: error.code }, error.status as 400)
    throw error
  }
})
