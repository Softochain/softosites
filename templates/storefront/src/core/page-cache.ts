// Incremental static regeneration for shop pages, in memory: a rendered page is kept per host + URL + visitor choices
// (language and country cookies) and answered from memory; once it is older than FRESH_MS the stored copy is still
// answered, and the page is rendered again in the background (stale-while-revalidate). ShopNex purges a shop's pages when
// anything in it changes (modules/rpc/src/storefront-purge.ts → POST /shopnex/cache/purge), so a change shows on the next
// visit; FRESH_MS only bounds what a missed purge can leave behind.
//
// What is never cached here (and gets `private, no-store` or no shared-cache header): anything but GET/HEAD, a signed-in
// customer (their cookie), the theme editor's preview, account pages, a shop that is closed or missing (render() answers
// those with no-store before this cache sees them), errors, and every response that does not mark itself cacheable.
// Responses mark themselves with CACHEABLE_HEADER (set by render() for theme pages), which is removed before they leave.
//
// The shared cache in front (nginx microcache, CDN) gets `s-maxage` from sharedCacheControl(): short, since it cannot be
// purged by ShopNex. Browsers get max-age=0 and an ETag, so going back to a page is a 304.
import { createHash, timingSafeEqual } from 'node:crypto'
import { THEME_PREVIEW_PARAM } from '@shopnex/storefront-sdk'
import type { ThemePage } from './theme'

export const CACHEABLE_HEADER = 'x-shopnex-cacheable'
/** The shop a cached page belongs to, so a purge by shop finds its pages on every host (subdomain, custom domain) */
export const SHOP_HEADER = 'x-shopnex-shop'

export const CUSTOMER_COOKIE = 'shopnex_customer'
const VARY_COOKIES = ['shopnex_language', 'shopnex_country'] as const

/** Paths that are never served from this cache (they are personal, or not pages) */
const NEVER = [
  /^\/account(\/|$)/,
  /^\/cart(\/|$)/,
  /^\/checkout(\/|$)/,
  /^\/api(\/|$)/,
  /^\/admin(\/|$)/,
  /^\/shopnex\//,
  /^\/localization(\/|$)/,
]

export const DEFAULTS = {
  /** Served without a re-render */
  freshMs: 5 * 60_000,
  /** After this, a stored copy is not served at all (rendered while the visitor waits) */
  staleMs: 24 * 60 * 60_000,
  maxEntries: 5000,
  maxBytes: 200 * 1024 * 1024,
  /** Query strings longer than this are not cached (random parameters must not fill the cache) */
  maxQuery: 512,
  /** What nginx / a CDN may keep (seconds) and serve stale while it refetches */
  sharedMaxAge: 10,
  sharedStale: 60,
}

/** Header value for a cacheable page: browsers revalidate (ETag), shared caches keep it briefly */
export const sharedCacheControl = (opts = DEFAULTS) =>
  `public, max-age=0, s-maxage=${opts.sharedMaxAge}, stale-while-revalidate=${opts.sharedStale}`

const cookieValue = (header: string | null, name: string) => {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return undefined
}

/**
 * The cache key for a request, or null when the request must not be answered from (or stored in) the cache.
 * Pure: everything it decides on is in the request.
 */
export function cacheKey(request: Request, host: string, opts = DEFAULTS): string | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const url = new URL(request.url)
  if (NEVER.some((re) => re.test(url.pathname))) return null
  if (url.searchParams.has(THEME_PREVIEW_PARAM)) return null
  if (url.search.length > opts.maxQuery) return null
  const cookies = request.headers.get('cookie')
  // A signed-in customer may see their name or their prices: never shared
  if (cookieValue(cookies, CUSTOMER_COOKIE)) return null
  // An explicit no-cache from the browser (a hard reload) still gets a fresh page from the cache's point of view: we serve
  // the stored copy anyway, as shared caches do; only `authorization` opts out
  if (request.headers.has('authorization')) return null
  const params = [...url.searchParams].sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
  const query = new URLSearchParams(params).toString()
  // Only a value that looks like a language or country code: anything else renders as no choice, and must not make keys
  const vary = VARY_COOKIES.map((c) => {
    const value = cookieValue(cookies, c) ?? ''
    return `${c}=${/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(value) ? value.toLowerCase() : ''}`
  }).join('&')
  return `${host.toLowerCase()}|${url.pathname}${query ? `?${query}` : ''}|${vary}`
}

export interface CachedPage {
  status: number
  headers: [string, string][]
  body: Uint8Array
  etag: string
  shopId: string | null
  host: string
  storedAt: number
  bytes: number
}

export class PageCache {
  private entries = new Map<string, CachedPage>()
  private bytes = 0
  /** Keys being rendered again in the background: one re-render per key at a time */
  private refreshing = new Set<string>()

  constructor(
    readonly opts = DEFAULTS,
    private now: () => number = Date.now,
  ) {}

  get size() {
    return this.entries.size
  }

  /** The stored page and whether it is fresh; undefined when there is none or it is too old to serve */
  get(key: string): { page: CachedPage; fresh: boolean } | undefined {
    const page = this.entries.get(key)
    if (!page) return undefined
    const age = this.now() - page.storedAt
    if (age > this.opts.staleMs) {
      this.delete(key)
      return undefined
    }
    // Recently used last (LRU)
    this.entries.delete(key)
    this.entries.set(key, page)
    return { page, fresh: age <= this.opts.freshMs }
  }

  set(key: string, page: Omit<CachedPage, 'storedAt' | 'bytes'>) {
    const bytes = page.body.byteLength + 512
    if (bytes > this.opts.maxBytes / 10) return
    this.delete(key)
    this.entries.set(key, { ...page, storedAt: this.now(), bytes })
    this.bytes += bytes
    while (this.entries.size > this.opts.maxEntries || this.bytes > this.opts.maxBytes) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.delete(oldest)
    }
  }

  delete(key: string) {
    const page = this.entries.get(key)
    if (!page) return
    this.entries.delete(key)
    this.bytes -= page.bytes
  }

  /** Drops a shop's pages (by its id, or every page of a host); everything when neither is given. Returns how many. */
  purge(filter: { shopId?: string; host?: string } = {}) {
    let removed = 0
    for (const [key, page] of [...this.entries]) {
      const match =
        (!filter.shopId && !filter.host) ||
        (filter.shopId && page.shopId === filter.shopId) ||
        (filter.host && page.host.toLowerCase() === filter.host.toLowerCase())
      if (match) {
        this.delete(key)
        removed++
      }
    }
    return removed
  }

  /** Starts a background refresh unless one is running for this key; true when this call should do it */
  claimRefresh(key: string) {
    if (this.refreshing.has(key)) return false
    this.refreshing.add(key)
    return true
  }
  releaseRefresh(key: string) {
    this.refreshing.delete(key)
  }
}

export const etagOf = (body: Uint8Array) => `W/"${createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`

/** True when the browser's copy (If-None-Match) is this page */
export function notModified(request: Request, etag: string) {
  const header = request.headers.get('if-none-match')
  if (!header) return false
  return header.split(',').some((t) => t.trim() === etag || t.trim() === '*')
}

/** The response for a stored page (or a 304), with how it was served in x-cache for debugging */
export function responseFor(request: Request, page: CachedPage, state: 'HIT' | 'STALE' | 'MISS') {
  const headers = new Headers(page.headers)
  headers.set('etag', page.etag)
  headers.set('x-cache', state)
  headers.set('age', String(Math.max(0, Math.floor((Date.now() - page.storedAt) / 1000))))
  if (notModified(request, page.etag)) return new Response(null, { status: 304, headers })
  return new Response(request.method === 'HEAD' ? null : (page.body as BodyInit), { status: page.status, headers })
}

/** Turns a rendered response into what the cache stores; null when it must not be stored */
export async function toCached(
  response: Response,
  host: string,
): Promise<Omit<CachedPage, 'storedAt' | 'bytes'> | null> {
  if (response.headers.get(CACHEABLE_HEADER) !== '1') return null
  // A page that sets a cookie is someone's own
  if (response.headers.has('set-cookie')) return null
  if (response.status !== 200 && response.status !== 404) return null
  const body = new Uint8Array(await response.arrayBuffer())
  const shopId = response.headers.get(SHOP_HEADER)
  const headers = [...response.headers].filter(([name]) => name !== CACHEABLE_HEADER && name !== SHOP_HEADER)
  return { status: response.status, headers, body, etag: etagOf(body), shopId, host: host.toLowerCase() }
}

/** Removes the internal marker headers from a response that will not be stored (e.g. a HEAD or uncacheable request) */
export function stripInternal(response: Response) {
  if (!response.headers.has(CACHEABLE_HEADER) && !response.headers.has(SHOP_HEADER)) return response
  const headers = new Headers(response.headers)
  headers.delete(CACHEABLE_HEADER)
  headers.delete(SHOP_HEADER)
  // Not cacheable for this visitor (signed in, preview…): shared caches must not keep it either
  headers.set('cache-control', 'private, no-cache')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/** The shareable builder previews (`p<project>.<platform domain>`): short-lived sites the owner is editing right now */
const PREVIEW_HOST = /^p\d+\./

/**
 * Who may keep a page. The same for every visitor (catalog, product, content pages, the 404): the storefront's page cache
 * and shared caches (core/page-cache), which the middleware skips for a signed-in customer. Someone's own orders and the
 * editor's preview: nobody, and the preview is kept out of search engines too. A builder preview address is kept by this
 * server's page cache only (purged on every change), never by a shared cache: nginx cannot be purged, and the owner
 * must see an edit at once. Paid shops keep the shared cache.
 */
export function cacheHeaders(
  page: ThemePage,
  loaded: { preview: boolean },
  shopId: string | null,
  host = '',
): Record<string, string> {
  if (page.template === 'account') return { 'cache-control': 'private, no-store' }
  if (loaded.preview) return { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' }
  if (!shopId) return {}
  const control = PREVIEW_HOST.test(host) ? 'private, no-cache' : sharedCacheControl()
  return { 'cache-control': control, [CACHEABLE_HEADER]: '1', [SHOP_HEADER]: shopId }
}

// ── purge endpoint auth ───────────────────────────────────────────────────────────────────────────────────────────────

/** Same derivation as modules/rpc/src/storefront-purge.ts: STOREFRONT_PURGE_TOKEN, else from SHOPNEX_SECRET */
export function purgeToken(env: Record<string, string | undefined> = process.env): string | null {
  if (env.STOREFRONT_PURGE_TOKEN) return env.STOREFRONT_PURGE_TOKEN
  if (!env.SHOPNEX_SECRET) return null
  return createHash('sha256').update(`shopnex-storefront-purge:${env.SHOPNEX_SECRET}`).digest('hex')
}

export function authorizedPurge(header: string | null, token: string | null) {
  if (!token || !header) return false
  const given = header.replace(/^Bearer\s+/i, '')
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The one cache of this server process */
export const pageCache = new PageCache(
  process.env.STOREFRONT_CACHE === 'off'
    ? { ...DEFAULTS, maxEntries: 0 }
    : {
        ...DEFAULTS,
        freshMs: Number(process.env.STOREFRONT_CACHE_FRESH_S ?? DEFAULTS.freshMs / 1000) * 1000,
      },
)
