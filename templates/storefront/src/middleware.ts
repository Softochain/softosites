// Records which host each request came in on, for core/shopnex (multi-tenant: the host picks the shop).
// The host is the Host header the proxy passes on (Caddy keeps the buyer's), never a client-set x-forwarded-host.
import { defineMiddleware } from 'astro:middleware'
import { readCountry, readLanguage } from './core/localization'
import { requestContext } from './core/shopnex'
import { cacheKey, pageCache, responseFor, stripInternal, toCached } from './core/page-cache'

// Multi-tenant: the admin's own host (APP_URL) has no shop, so its front page would be a dead end. Send it to the admin,
// which is where a visitor there is headed (sign in, or create a shop). Single shop: the storefront owns "/".
const adminHost = (() => {
  if (process.env.TENANCY_MODE !== 'multi' || !process.env.APP_URL) return null
  try {
    return new URL(process.env.APP_URL).host.toLowerCase()
  } catch {
    return null
  }
})()

export const onRequest = defineMiddleware((context, next) => {
  const host = (context.request.headers.get('host') ?? context.url.host).toLowerCase()
  if (adminHost && host === adminHost && context.url.pathname === '/') return context.redirect('/admin', 302)
  const forwarded = context.request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const protocol = forwarded === 'http' || forwarded === 'https' ? forwarded : context.url.protocol.slice(0, -1)
  return requestContext.run(
    {
      host,
      origin: `${protocol}://${host}`,
      country: readCountry(context.cookies),
      language: readLanguage(context.cookies),
    },
    () => cached(context.request, host, next),
  )
})

// The page cache (core/page-cache): a stored page is answered at once; a stale one too, while it is rendered again in
// the background; a page that marks itself cacheable is stored on its way out. Everything else passes through untouched,
// apart from the internal marker headers.
async function cached(request: Request, host: string, next: () => Promise<Response>): Promise<Response> {
  const key = pageCache.opts.maxEntries > 0 ? cacheKey(request, host) : null
  if (!key) return stripInternal(await next())
  const hit = pageCache.get(key)
  if (hit) {
    if (!hit.fresh && pageCache.claimRefresh(key)) {
      // Rendered again in the same request context (host, language): the context is still active here
      void next()
        .then(async (response) => {
          const page = await toCached(response, host)
          // No longer cacheable (the shop was closed, the page is gone): the stored copy must not be served again
          if (page) pageCache.set(key, page)
          else pageCache.delete(key)
        })
        .catch((error) => console.error('[page-cache] could not refresh a page:', error))
        .finally(() => pageCache.releaseRefresh(key))
    }
    return responseFor(request, hit.page, hit.fresh ? 'HIT' : 'STALE')
  }
  const response = await next()
  const page = await toCached(response, host)
  if (!page) return stripInternal(response)
  pageCache.set(key, page)
  return responseFor(request, { ...page, storedAt: Date.now(), bytes: 0 }, 'MISS')
}
