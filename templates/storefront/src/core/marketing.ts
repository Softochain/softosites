// SoftoChain marketing (modules/marketing): what the shop owner set up under Settings → Marketing, added to every
// rendered page. Verification tags, the tracking bus (window.softoTrack, see docs/softochain/TRACKING-EVENTS.md) and
// the owner's own head/body code; SEO overrides (title, description, canonical, robots, social, hreflang) and extra
// JSON-LD (Organization, custom, FAQPage from the page's FAQ section). Everything here is per shop and per path, never
// per visitor, so a cached page stays the same for every buyer.
//
// It builds on core/seo (its tags are adjusted, not repeated) and never breaks a page: when ShopNex is slow or down
// the page renders without it.
import type { ThemePage } from './theme'
import { requestContext } from './shopnex'

const env = (name: 'SHOPNEX_URL' | 'SHOPNEX_PUBLISHABLE_KEY') => process.env[name] ?? import.meta.env?.[name]
const baseUrl = () => (env('SHOPNEX_URL') ?? 'http://localhost:3000').replace(/\/$/, '')
const multiTenant = () => process.env.TENANCY_MODE === 'multi'

/** The answer of GET /api/marketing/page (modules/marketing/src/render.ts, PageConfig) */
export type MarketingPage = {
  head: string
  bodyStart: string
  bodyEnd: string
  tracking: boolean
  seo: {
    title: string | null
    titleTemplate: string
    description: string | null
    canonical: string | null
    robots: string | null
    image: string | null
    socialTitle: string | null
    socialDescription: string | null
    twitterSite: string
    hreflang: { lang: string; url: string }[]
    defaultDescription?: string
    defaultImage?: string
  }
  jsonLd: unknown[]
  schema: { searchAction: boolean; faq: boolean }
}

const TIMEOUT_MS = 1500
const TTL_MS = 30_000
const cache = new Map<string, { at: number; value: MarketingPage | null }>()

/** Headers that tell ShopNex which shop this is, like every storefront call (core/shopnex) */
export function shopHeaders(): Record<string, string> {
  const headers: Record<string, string> = {}
  const host = multiTenant() ? requestContext.getStore()?.host : undefined
  if (host) headers['x-forwarded-host'] = host
  const key = env('SHOPNEX_PUBLISHABLE_KEY')
  if (key) headers['x-shopnex-key'] = key
  return headers
}

export function pageInfo(page: ThemePage, url: URL) {
  const handle =
    page.template === 'product'
      ? page.product.handle
      : page.template === 'collection'
        ? (page.collection?.handle ?? undefined)
        : page.template === 'page'
          ? page.page.handle
          : undefined
  return { path: url.pathname, template: page.template, handle }
}

async function getJson<T>(path: string, params: Record<string, string | undefined>): Promise<T | null> {
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) query.set(k, v)
  const response = await fetch(`${baseUrl()}/api${path}?${query}`, {
    headers: shopHeaders(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) return null
  return (await response.json()) as T
}

/** The marketing setup of this page, or null (none, or ShopNex did not answer in time) */
/** Forgets every shop's settings: the page cache was purged (an admin change), so the next render reads them afresh */
export function clearMarketingCache() {
  cache.clear()
}

export async function marketingFor(page: ThemePage, url: URL, preview: boolean): Promise<MarketingPage | null> {
  if (process.env.SOFTO_MARKETING === 'off') return null
  const info = pageInfo(page, url)
  const key = `${requestContext.getStore()?.host ?? ''}|${info.path}|${info.template}|${info.handle ?? ''}`
  const hit = cache.get(key)
  let value: MarketingPage | null
  if (hit && Date.now() - hit.at < TTL_MS) value = hit.value
  else {
    try {
      value = await getJson<MarketingPage>('/marketing/page', info)
    } catch {
      value = null
    }
    if (cache.size > 2000) cache.clear()
    cache.set(key, { at: Date.now(), value })
  }
  if (!value || !preview) return value
  // The theme editor's preview: SEO shows, the owner's code and the pixels do not run there
  return { ...value, head: '', bodyStart: '', bodyEnd: '', tracking: false }
}

/** A 404: the owner's redirect for this path, if any (Settings → Marketing → Redirects) */
export async function redirectFor(url: URL): Promise<{ to: string; status: number } | null> {
  if (process.env.SOFTO_MARKETING === 'off') return null
  try {
    const found = await getJson<{ to: string; status: number }>('/marketing/redirect', {
      path: url.pathname + url.search,
    })
    if (!found || typeof found.to !== 'string' || !found.to) return null
    return { to: found.to, status: found.status === 302 ? 302 : found.status === 308 ? 308 : 301 }
  } catch {
    return null
  }
}

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const ldScript = (data: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}</script>`

/** The page's <title>, description and image before the theme prints them */
export function applyMeta(
  meta: { title: string | null; description: string | null; image: string | null },
  m: MarketingPage | null,
) {
  if (!m) return
  const s = m.seo
  if (s.title) meta.title = s.title
  else if (s.titleTemplate && meta.title) meta.title = s.titleTemplate.replace('%s', meta.title)
  if (s.description) meta.description = s.description
  else if (!meta.description && s.defaultDescription) meta.description = s.defaultDescription
  if (s.image) meta.image = s.image
  else if (!meta.image && s.defaultImage) meta.image = s.defaultImage
}

/** core/seo's tags with the owner's canonical, robots and the extra schema; plus hreflang and twitter:site */
export function adjustSeoTags(tags: string[], m: MarketingPage | null, origin: string): string[] {
  if (!m) return tags
  const s = m.seo
  let out = tags.slice()
  if (s.canonical) {
    const href = s.canonical.startsWith('/') ? origin + s.canonical : s.canonical
    out = out.filter((t) => !t.startsWith('<link rel="canonical"') && !t.startsWith('<meta property="og:url"'))
    out.unshift(`<link rel="canonical" href="${attr(href)}">`, `<meta property="og:url" content="${attr(href)}">`)
  }
  if (s.robots) {
    out = out.filter((t) => !t.startsWith('<meta name="robots"'))
    // A page core marks noindex (search results, 404, account) stays noindex
    const forced = tags.some((t) => t.startsWith('<meta name="robots"'))
    out.unshift(`<meta name="robots" content="${attr(forced ? s.robots.replace('index', 'noindex').replace('nonoindex', 'noindex') : s.robots)}">`)
  }
  if (m.schema.searchAction) {
    out = out.map((t) => {
      if (!t.includes('"@type":"WebSite"')) return t
      const json = t.slice(t.indexOf('>') + 1, t.lastIndexOf('</script>'))
      try {
        const data = JSON.parse(json) as Record<string, unknown>
        data.potentialAction = {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${origin}/search?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        }
        return ldScript(data)
      } catch {
        return t
      }
    })
  }
  for (const h of s.hreflang) out.push(`<link rel="alternate" hreflang="${attr(h.lang)}" href="${attr(h.url)}">`)
  if (s.twitterSite) out.push(`<meta name="twitter:site" content="${attr(s.twitterSite)}">`)
  // The shop's organization (Settings → Marketing → SEO) refines core's Organization instead of adding a second one
  const isOrg = (d: unknown): d is Record<string, unknown> =>
    !!d &&
    typeof d === 'object' &&
    (String((d as Record<string, unknown>)['@id'] ?? '').endsWith('#organization') ||
      ORGANIZATION_TYPES.has(String((d as Record<string, unknown>)['@type'])))
  const org = m.jsonLd.find(isOrg)
  let merged = false
  if (org) {
    out = out.map((t) => {
      if (merged || !t.includes('"@type":"Organization"')) return t
      const json = t.slice(t.indexOf('>') + 1, t.lastIndexOf('</script>'))
      try {
        const data = JSON.parse(json) as Record<string, unknown>
        merged = true
        return ldScript({ ...data, ...org })
      } catch {
        return t
      }
    })
  }
  for (const data of m.jsonLd) if (!(merged && data === org)) out.push(ldScript(data))
  return out
}

const ORGANIZATION_TYPES = new Set(['Organization', 'LocalBusiness', 'Store', 'Restaurant', 'ProfessionalService'])

/** What the tracking runtime needs to know about the page (the product a ViewContent is about); same for every visitor */
export function pageData(page: ThemePage) {
  if (page.template !== 'product') return { template: page.template }
  const p = page.product
  const price = p.priceRange.minVariantPrice
  const digits = (() => {
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency: price.currencyCode }).resolvedOptions()
        .maximumFractionDigits ?? 2
    } catch {
      return 2
    }
  })()
  return {
    template: page.template,
    product: {
      id: p.id,
      title: p.title,
      price: price.amountMinor / 10 ** digits,
      currency: price.currencyCode,
      variant: p.variants.length === 1 ? p.variants[0]?.id : undefined,
    },
  }
}

/** The head code that goes after core's tags: verification, the tracking bus and track.js, the owner's head code */
export function headHtml(m: MarketingPage | null, trackScriptUrl: string, page?: ThemePage): string[] {
  if (!m) return []
  return [
    m.head,
    m.tracking && page && `<script type="application/json" id="softo-page">${JSON.stringify(pageData(page)).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}</script>`,
    m.tracking && `<script type="module" src="${trackScriptUrl}"></script>`,
  ].filter((t): t is string => !!t)
}

const decode = (v: string) =>
  v
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * FAQPage from the questions the page shows: elements marked data-faq-question / data-faq-answer (in pairs, in page
 * order; the ks-bootshop FAQ section has them). Google no longer shows FAQ rich results for most sites, but the markup
 * still describes the page to search and AI answers. Only visible text is used, so the schema matches the page.
 */
export function faqJsonLd(html: string): Record<string, unknown> | null {
  const questions = [...html.matchAll(/<([a-z0-9]+)\b[^>]*\bdata-faq-question\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) =>
    decode(m[2] ?? ''),
  )
  const answers = [...html.matchAll(/<(div|p|section|dd)\b[^>]*\bdata-faq-answer\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(
    (m) => decode(m[2] ?? ''),
  )
  const pairs = questions
    .map((q, i) => ({ q, a: answers[i] ?? '' }))
    .filter((p) => p.q && p.a)
    .slice(0, 50)
  if (pairs.length === 0) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: pairs.map((p) => ({
      '@type': 'Question',
      name: p.q,
      acceptedAnswer: { '@type': 'Answer', text: p.a },
    })),
  }
}

/** The rendered page with the body code, the FAQ schema and the social text the owner set */
export function finishHtml(html: string, m: MarketingPage | null): string {
  if (!m) return html
  let out = html
  const head: string[] = []
  if (m.schema.faq && !out.includes('"@type":"FAQPage"')) {
    const faq = faqJsonLd(out)
    if (faq) head.push(ldScript(faq))
  }
  const s = m.seo
  const replaceMeta = (prop: string, value: string | null) => {
    if (!value) return
    const tag = new RegExp(`<meta\\s+(?:property|name)="${prop}"[^>]*>`, 'i')
    const fresh = `<meta property="${prop}" content="${attr(value)}">`
    if (tag.test(out)) out = out.replace(tag, fresh)
    else head.push(fresh)
  }
  replaceMeta('og:title', s.socialTitle)
  replaceMeta('og:description', s.socialDescription)
  if (s.socialTitle) head.push(`<meta name="twitter:title" content="${attr(s.socialTitle)}">`)
  if (s.socialDescription) head.push(`<meta name="twitter:description" content="${attr(s.socialDescription)}">`)
  if (head.length) out = out.replace(/<\/head>/i, `${head.join('\n')}\n</head>`)
  if (m.bodyStart) out = out.replace(/<body\b[^>]*>/i, (tag) => `${tag}\n${m.bodyStart}`)
  if (m.bodyEnd) {
    const at = out.toLowerCase().lastIndexOf('</body>')
    out = at === -1 ? out + m.bodyEnd : `${out.slice(0, at)}${m.bodyEnd}\n${out.slice(at)}`
  }
  return out
}
