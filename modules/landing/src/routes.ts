// The public side of landing pages, mounted under /api by modules/api (the shop's proxy sends /api/* there):
//   GET  /api/lp/{slug}         the page as HTML (the storefront's /lp/{slug} serves it on the shop's domain)
//   POST /api/lp/{slug}/order   the order form: places a real order, answers JSON
// The shop comes from the host (or the storefront's publishable key), as for the Storefront API.
import { Hono, type Context } from 'hono'
import { ZodError } from 'zod'
import { db } from '@shopnex/db'
import { clientIp, takeRate } from '@shopnex/auth'
import { domainErrorStatus, isDomainError } from '@shopnex/kit'
import { createLogger } from '@shopnex/log'
import { resolveStorefrontShop } from '@shopnex/tenancy'
import { buildView, getPublishedBySlug } from './landing'
import { place } from './order'
import { renderLandingPage } from './render'

const log = createLogger('landing')

const STATUS: Record<string, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_MANY_REQUESTS: 429,
}
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// Orders per visitor address: plenty for a family ordering twice, too few for a script
const ORDER_LIMIT = { max: 8, windowMs: 10 * 60_000 }
const MAX_BODY = 20_000

const fail = (c: Context, status: number, code: string, message: string) =>
  c.json({ code, message }, status as 400)

/** A URL the storefront passed on, when it is one (http/https, no credentials) */
function originHeader(value: string | null | undefined) {
  if (!value) return null
  try {
    const u = new URL(value)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.origin : null
  } catch {
    return null
  }
}

// The origin buyers see: what the storefront says (x-landing-origin), else the forwarded host, else the shop's URL
function publicOrigin(c: Context, storefrontUrl: string | null) {
  const told = originHeader(c.req.header('x-landing-origin'))
  if (told) return told
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host')
  if (host && /^[a-z0-9.:-]+$/i.test(host)) {
    const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() === 'http' ? 'http' : 'https'
    return `${proto}://${host}`
  }
  return originHeader(storefrontUrl) ?? new URL(c.req.url).origin
}

export const landingRoutes = new Hono()

// The order form may post from the storefront's own origin when the API lives elsewhere (single shop, external
// storefront): a plain JSON request with no cookies, so any origin may send one
landingRoutes.use('/lp/*', async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    c.header('access-control-allow-origin', '*')
    c.header('access-control-allow-methods', 'GET, POST, OPTIONS')
    c.header('access-control-allow-headers', 'content-type, x-shopnex-key')
    c.header('access-control-max-age', '86400')
    return c.body(null, 204)
  }
  await next()
  c.header('access-control-allow-origin', '*')
})

landingRoutes.get('/lp/:slug', async (c) => {
  const slug = c.req.param('slug')
  if (!SLUG.test(slug)) return c.text('Not found', 404)
  const resolved = await resolveStorefrontShop(c.req.raw.headers)
  if (!resolved.ok) return c.text('Not found', 404)
  const page = await getPublishedBySlug(resolved.shop.id, slug, db)
  if (!page) return c.text('Not found', 404)
  const view = await buildView(page, db)
  const origin = publicOrigin(c, resolved.shop.storefrontUrl ?? null)
  const api = originHeader(c.req.header('x-landing-api')) ?? origin
  const html = renderLandingPage(view, {
    origin,
    orderUrl: `${api}/api/lp/${slug}/order`,
    publishableKey: c.req.header('x-shopnex-key') ?? null,
  })
  // Prices and stock change: a minute in shared caches, then served stale while it refreshes. A page built from the
  // caller's x-landing-* headers is for that caller only (the storefront caches its own copy), so a request with
  // made-up headers can never put its links into a shared cache.
  const told = c.req.header('x-landing-origin') !== undefined || c.req.header('x-landing-api') !== undefined
  c.header('cache-control', told ? 'private, no-store' : 'public, max-age=0, s-maxage=60, stale-while-revalidate=300')
  c.header('x-robots-tag', page.noindex ? 'noindex, nofollow' : 'all')
  return c.html(html)
})

landingRoutes.post('/lp/:slug/order', async (c) => {
  const slug = c.req.param('slug')
  if (!SLUG.test(slug)) return fail(c, 404, 'PAGE_NOT_FOUND', 'Landing page not found')
  const resolved = await resolveStorefrontShop(c.req.raw.headers)
  if (!resolved.ok) return fail(c, 404, 'PAGE_NOT_FOUND', 'Landing page not found')
  const ip = clientIp(c.req.raw.headers)
  const wait = await takeRate(`landing-order:${resolved.shop.id}:${ip ?? 'unknown'}`, ORDER_LIMIT.max, ORDER_LIMIT.windowMs)
  if (wait !== null) {
    c.header('retry-after', String(wait))
    return fail(c, 429, 'RATE_LIMITED', 'Too many orders from this connection. Try again in a few minutes or call us.')
  }
  const text = await c.req.text()
  if (text.length > MAX_BODY) return fail(c, 413, 'TOO_LARGE', 'Request too large')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return fail(c, 400, 'BAD_REQUEST', 'Invalid request')
  }
  // The hidden field only bots fill: they get a refusal that looks like any other
  if (typeof (body as { website?: unknown }).website === 'string' && (body as { website: string }).website.trim()) {
    log.info({ shopId: resolved.shop.id, slug }, 'landing order honeypot')
    return fail(c, 400, 'BAD_REQUEST', 'Invalid request')
  }
  const page = await getPublishedBySlug(resolved.shop.id, slug, db)
  if (!page) return fail(c, 404, 'PAGE_NOT_FOUND', 'Landing page not found')
  const origin = publicOrigin(c, resolved.shop.storefrontUrl ?? null)
  try {
    const placed = await place(
      page,
      resolved.channelId,
      body as never,
      {
        visitorIp: ip,
        // After paying online, the buyer lands on the order's confirmation page (the hosted checkout's)
        returnUrl: (token) => `${origin}/checkout/${token}`,
      },
      db,
    )
    return c.json(placed)
  } catch (error) {
    if (error instanceof ZodError) {
      const issue = error.issues[0]
      return fail(c, 400, 'INVALID_INPUT', issue?.message ?? 'Check the form')
    }
    if (isDomainError(error)) {
      const status = STATUS[domainErrorStatus(error) ?? 'BAD_REQUEST'] ?? 400
      return fail(c, status, error.code, error.message)
    }
    log.error({ err: error, shopId: resolved.shop.id, slug }, 'landing order failed')
    return fail(c, 500, 'INTERNAL', 'Could not place the order')
  }
})
