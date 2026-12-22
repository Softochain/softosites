// What a storefront page gets from the marketing settings, rendered once per shop and path and cached with the page
// HTML: verification tags, the tracking config, custom snippets and the SEO overrides. Shop-level only: nothing here
// depends on the visitor, so the HTML page cache stays correct.
import { VERIFICATION_META, validateJsonLd, type MarketingConfig, type VerificationKey } from './config'
import type { ConsentCategory, Hreflang, MarketingSeo, MarketingSnippet, SnippetLocation } from './marketing.schema'

export const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** JSON inside a <script>: no `</script>`, no `<!--`, no line separators that break older parsers */
export const scriptJson = (value: unknown) =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

export type PageInfo = { path: string; template?: string; handle?: string }

/** `/products/*` matches /products/x and deeper; `/` matches only the home page; a pattern without `*` is exact */
export function pathMatches(patterns: string[], path: string) {
  if (!patterns.length) return true
  const clean = normalizePath(path)
  return patterns.some((raw) => {
    const pattern = normalizePath(raw.trim())
    if (!pattern) return false
    if (!pattern.includes('*')) return pattern === clean
    const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
    return re.test(clean)
  })
}

export function normalizePath(path: string) {
  let p = (path || '/').split(/[?#]/)[0]!.trim()
  if (!p.startsWith('/')) p = `/${p}`
  p = p.replace(/\/{2,}/g, '/')
  if (p.length > 1 && p.endsWith('/') && !p.endsWith('*/')) p = p.slice(0, -1)
  return p
}

/**
 * Holds back a snippet until the visitor allows its category, through the storefront's consent script: its scripts
 * become `type="text/plain" data-consent=…` and its iframes keep their address in data-src.
 */
export function gateByConsent(code: string, consent: ConsentCategory) {
  if (consent === 'none') return code
  const gatedScripts = code.replace(/<script\b([^>]*)>/gi, (whole, attrs: string) => {
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase()
    if (type && !['text/javascript', 'application/javascript', 'module'].includes(type)) return whole
    if (type === 'module') return whole // modules cannot be re-typed safely; the owner keeps such snippets ungated
    const rest = attrs.replace(/\btype\s*=\s*["']?[^"'\s>]+["']?/i, '')
    return `<script type="text/plain" data-consent="${consent}"${rest}>`
  })
  return gatedScripts.replace(/<iframe\b([^>]*?)\bsrc\s*=/gi, `<iframe$1data-consent="${consent}" data-src=`)
}

export type RenderedSnippets = Record<SnippetLocation, string>

export function renderSnippets(snippets: Pick<MarketingSnippet, 'id' | 'name' | 'location' | 'code' | 'enabled' | 'position' | 'pages' | 'consent'>[], path: string): RenderedSnippets {
  const out: RenderedSnippets = { head: '', body_start: '', body_end: '' }
  const active = snippets
    .filter((s) => s.enabled && pathMatches(s.pages, path))
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
  for (const s of active) {
    // The name is the owner's own text: escaped so it cannot close the comment
    out[s.location] += `<!-- softo:${escapeHtml(s.name).replace(/--/g, '- -')} -->\n${gateByConsent(s.code, s.consent)}\n`
  }
  return out
}

export function verificationTags(verification: MarketingConfig['verification']) {
  return (Object.entries(verification) as [VerificationKey, string | undefined][])
    .filter(([, code]) => !!code)
    .map(([key, code]) => `<meta name="${escapeHtml(VERIFICATION_META[key])}" content="${escapeHtml(code!)}">`)
    .join('\n')
}

/** The browser half of the tracking settings: ids only (no tokens, no test codes) */
export function publicTracking(config: MarketingConfig) {
  const ga4 = config.ga4.enabled && config.ga4.measurementId ? config.ga4.measurementId : null
  const gtm = config.gtm.enabled && config.gtm.containerId ? config.gtm.containerId : null
  const meta = config.meta.enabled && config.meta.pixelId ? config.meta.pixelId : null
  const tiktok = config.tiktok.enabled && config.tiktok.pixelId ? config.tiktok.pixelId : null
  if (!ga4 && !gtm && !meta && !tiktok) return null
  return {
    ga4,
    gtm,
    meta,
    tiktok,
    consent: config.respectConsent,
    loading: config.loading,
    /** Which platforms also get the event from the server: the browser then sends it there with the same event id */
    server: { meta: !!meta && config.meta.serverSide, tiktok: !!tiktok && config.tiktok.serverSide, ga4: !!ga4 && config.ga4.serverSide },
  }
}

/** Queues calls made before /shopnex/track.js arrives; that script replays them */
export const BUS_STUB = `window.softoTrack=window.softoTrack||function(){(window.softoTrack.q=window.softoTrack.q||[]).push(arguments)};`

export function organizationJsonLd(config: MarketingConfig, origin: string, shopName: string) {
  const o = config.seo.organization
  const name = o.name || shopName
  if (!name) return null
  const address =
    o.streetAddress || o.locality || o.country
      ? {
          '@type': 'PostalAddress',
          ...(o.streetAddress && { streetAddress: o.streetAddress }),
          ...(o.locality && { addressLocality: o.locality }),
          ...(o.region && { addressRegion: o.region }),
          ...(o.postalCode && { postalCode: o.postalCode }),
          ...(o.country && { addressCountry: o.country }),
        }
      : undefined
  const local = o.type !== 'Organization'
  return {
    '@context': 'https://schema.org',
    '@type': o.type,
    '@id': `${origin}/#organization`,
    name,
    url: `${origin}/`,
    ...(o.logo && { logo: o.logo, ...(local && { image: o.logo }) }),
    ...(o.sameAs.length && { sameAs: o.sameAs }),
    ...(o.telephone && { telephone: o.telephone }),
    ...(o.email && { email: o.email }),
    ...(address && { address }),
    ...(local && o.priceRange && { priceRange: o.priceRange }),
    ...(local && o.openingHours.length && { openingHours: o.openingHours }),
  }
}

export type SeoOverride = {
  title: string | null
  titleTemplate: string
  description: string | null
  canonical: string | null
  robots: string | null
  image: string | null
  socialTitle: string | null
  socialDescription: string | null
  twitterSite: string
  hreflang: Hreflang[]
  /** Shop-wide fallbacks for pages that have none of their own */
  defaultDescription: string
  defaultImage: string
}

export type PageConfig = {
  head: string
  bodyStart: string
  bodyEnd: string
  /** Load /shopnex/track.js (some pixel or tag is on) */
  tracking: boolean
  seo: SeoOverride
  jsonLd: unknown[]
  schema: { searchAction: boolean; faq: boolean }
}

export function renderPage(input: {
  config: MarketingConfig
  snippets: Parameters<typeof renderSnippets>[0]
  seo: Pick<MarketingSeo, 'title' | 'description' | 'canonical' | 'noindex' | 'nofollow' | 'socialTitle' | 'socialDescription' | 'socialImage' | 'jsonLd' | 'hreflang'> | null
  page: PageInfo
  origin: string
  shopName: string
}): PageConfig {
  const { config, seo, page } = input
  const path = normalizePath(page.path)
  const snippets = renderSnippets(input.snippets, path)
  const tracking = publicTracking(config)
  const head: string[] = []
  const verify = verificationTags(config.verification)
  if (verify) head.push(verify)
  if (tracking) {
    head.push(`<script type="application/json" id="softo-marketing">${scriptJson(tracking)}</script>`)
    head.push(`<script>${BUS_STUB}</script>`)
  }
  if (snippets.head) head.push(snippets.head.trimEnd())
  let bodyStart = snippets.body_start
  // GTM's <noscript> fallback only where nobody has to agree first: it would load without asking
  if (tracking?.gtm && !config.respectConsent) {
    bodyStart = `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${escapeHtml(tracking.gtm)}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>\n${bodyStart}`
  }

  const jsonLd: unknown[] = []
  if (path === '/') {
    const org = organizationJsonLd(config, input.origin, input.shopName)
    if (org) jsonLd.push(org)
  }
  const shared = validateJsonLd(config.seo.customJsonLd)
  if (shared.ok) jsonLd.push(...shared.value)
  const own = validateJsonLd(seo?.jsonLd ?? '')
  if (own.ok) jsonLd.push(...own.value)

  const robots = seo && (seo.noindex || seo.nofollow) ? [seo.noindex ? 'noindex' : 'index', seo.nofollow ? 'nofollow' : 'follow'].join(',') : null
  return {
    head: head.join('\n'),
    bodyStart: bodyStart.trimEnd(),
    bodyEnd: snippets.body_end.trimEnd(),
    tracking: !!tracking,
    seo: {
      title: seo?.title || null,
      titleTemplate: config.seo.titleTemplate,
      description: seo?.description || null,
      canonical: seo?.canonical || null,
      robots,
      image: seo?.socialImage || null,
      socialTitle: seo?.socialTitle || null,
      socialDescription: seo?.socialDescription || null,
      twitterSite: config.seo.twitterSite ? `@${config.seo.twitterSite.replace(/^@/, '')}` : '',
      hreflang: seo?.hreflang ?? [],
      defaultDescription: config.seo.defaultDescription ?? '',
      defaultImage: config.seo.defaultImage ?? '',
    },
    jsonLd,
    schema: { searchAction: config.seo.searchAction, faq: config.seo.faq },
  }
}

/** The override that applies to a page: its resource (product, collection, page, landing page) first, then its path */
export function seoTargetsFor(page: PageInfo): { target: MarketingSeo['target']; key: string }[] {
  const out: { target: MarketingSeo['target']; key: string }[] = []
  const t = page.template ?? ''
  if (page.handle) {
    if (t.startsWith('product')) out.push({ target: 'product', key: page.handle })
    else if (t.startsWith('collection')) out.push({ target: 'collection', key: page.handle })
    else if (t.startsWith('landing')) out.push({ target: 'landing', key: page.handle })
    else if (t.startsWith('page')) out.push({ target: 'page', key: page.handle }, { target: 'landing', key: page.handle })
  }
  out.push({ target: 'path', key: normalizePath(page.path) })
  return out
}
