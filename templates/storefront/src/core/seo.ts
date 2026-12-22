// What search engines and link previews read, added to every page's head by the storefront (through
// `{{ content_for_header }}`), so every theme gets it without writing it: the canonical URL, og:url and og:type,
// product prices for link previews, and structured data (schema.org JSON-LD) for Google's rich results.
// Themes keep the visible parts: <title>, the meta description, og:title/og:description/og:image.
import type { Collection, Product, Shop } from '@shopnex/storefront-sdk'
import { moneyAmount } from '@shopnex/storefront-sdk/money'
import { publicOrigin } from './shopnex'
import type { ThemePage } from './theme'
import { BLOG_PATH, articleData, articlePath, categoryPath } from './blog'

const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** JSON inside <script>: `<` escaped, so a product description can't close the tag */
const jsonLd = (data: object) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`

/**
 * The page's one address: no sort order or selected variant, which show the same content. Pages of a catalog
 * keep their cursor (each is its own page to Google). None for the 404 page.
 */
export function canonicalUrl(page: ThemePage, url: URL): string | null {
  const origin = publicOrigin(url)
  switch (page.template) {
    case '404':
    case 'account':
      return null
    case 'product':
      return `${origin}/products/${encodeURIComponent(page.product.handle)}`
    case 'article':
      return `${origin}${articlePath(page.article.handle)}`
    case 'blog':
    case 'collection': {
      const after = url.searchParams.get('after')
      return `${origin}${url.pathname}${after ? `?after=${encodeURIComponent(after)}` : ''}`
    }
    default:
      return `${origin}${url.pathname}`
  }
}

const AVAILABILITY = { true: 'https://schema.org/InStock', false: 'https://schema.org/OutOfStock' }

/** Google's Product rich result: one Offer per variant */
function productData(product: Product, canonical: string, origin: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    url: canonical,
    description: product.description || undefined,
    image: product.images.length ? product.images.map((i) => new URL(i.url, origin).href) : undefined,
    brand: product.vendor ? { '@type': 'Brand', name: product.vendor } : undefined,
    sku: product.variants.length === 1 ? (product.variants[0]!.sku ?? undefined) : undefined,
    offers: product.variants.map((v) => ({
      '@type': 'Offer',
      url: product.variants.length > 1 ? `${canonical}?variant=${v.id}` : canonical,
      sku: v.sku ?? undefined,
      name: product.variants.length > 1 ? v.title : undefined,
      price: moneyAmount(v.price),
      priceCurrency: v.price.currencyCode,
      availability: AVAILABILITY[`${v.availableForSale}`],
    })),
  }
}

/** Google's knowledge panel and logo in results: the shop as an organization (on the homepage) */
function organizationData(shop: Shop, origin: string, extra: NonNullable<SeoExtras['organization']>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: shop.name,
    url: `${origin}/`,
    logo: extra.logo ? new URL(extra.logo, origin).href : undefined,
    sameAs: extra.sameAs?.length ? extra.sameAs : undefined,
    email: extra.email || undefined,
    telephone: extra.telephone || undefined,
  }
}

/** Google's breadcrumb trail (shown instead of the bare URL): home, the collection if there is one, then the page */
function breadcrumbData(trail: { name: string; url: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  }
}

/**
 * What other parts of the store add to the head (marketing / SEO settings: the shop's logo and social profiles for the
 * Organization data, verification tags, extra structured data). Everything is optional; a missing field adds nothing.
 */
export interface SeoExtras {
  /** For Organization: the logo's URL (absolute or on this host) and the shop's profiles elsewhere (Facebook, Instagram…) */
  organization?: { logo?: string | null; sameAs?: string[]; email?: string | null; telephone?: string | null }
  /** Twitter/X handle for twitter:site, with or without @ */
  twitterSite?: string | null
  /** More JSON-LD objects for this page */
  jsonLd?: object[]
  /** Raw tags, already escaped by whoever made them (site verification metas…) */
  tags?: string[]
}

type SeoProvider = (context: { page: ThemePage; url: URL; shop: Shop | null }) => SeoExtras | null | undefined
const providers: SeoProvider[] = []

/** Adds to every page's SEO tags (modules that own settings call this once at start-up); returns a function that removes it */
export function registerSeoProvider(provider: SeoProvider) {
  providers.push(provider)
  return () => {
    const i = providers.indexOf(provider)
    if (i >= 0) providers.splice(i, 1)
  }
}

/** og:locale wants language_TERRITORY with an underscore (en_US); a bare language is accepted */
export const ogLocale = (language: string) => {
  const [lang, region] = language.split(/[-_]/)
  return region ? `${lang!.toLowerCase()}_${region.toUpperCase()}` : lang!.toLowerCase()
}

/**
 * The tags for one page; `preview` (the theme editor) keeps search engines out. `collection`: the one the breadcrumb
 * goes through (a collection page's own, a product's first)
 */
export function seoTags(
  page: ThemePage,
  url: URL,
  shop: Shop | null,
  preview: boolean,
  collection: Collection | null = null,
  options: { language?: string; extras?: SeoExtras } = {},
): string[] {
  const extras = [options.extras, ...providers.map((p) => p({ page, url, shop }))].filter((e): e is SeoExtras => !!e)
  const organization = Object.assign({}, ...extras.map((e) => e.organization ?? {})) as NonNullable<
    SeoExtras['organization']
  >
  const twitterSite = extras.map((e) => e.twitterSite).find(Boolean)
  const canonical = canonicalUrl(page, url)
  const tags: (string | false | null)[] = [
    (preview ||
      page.template === '404' ||
      page.template === 'account' ||
      (page.template === 'collection' && page.search !== null)) &&
      `<meta name="robots" content="noindex">`,
    canonical && `<link rel="canonical" href="${attr(canonical)}">`,
    canonical && `<meta property="og:url" content="${attr(canonical)}">`,
    `<meta property="og:type" content="${page.template === 'product' ? 'product' : page.template === 'article' ? 'article' : 'website'}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    !!options.language && `<meta property="og:locale" content="${attr(ogLocale(options.language))}">`,
    !!twitterSite && `<meta name="twitter:site" content="${attr(`@${twitterSite.replace(/^@/, '')}`)}">`,
  ]
  if (page.template === 'product' && canonical) {
    const { minVariantPrice } = page.product.priceRange
    tags.push(
      `<meta property="og:price:amount" content="${moneyAmount(minVariantPrice)}">`,
      `<meta property="og:price:currency" content="${attr(minVariantPrice.currencyCode)}">`,
      jsonLd(productData(page.product, canonical, publicOrigin(url))),
    )
  }
  const origin = publicOrigin(url)
  const home = { name: 'Home', url: `${origin}/` }
  const inCollection = collection && {
    name: collection.title,
    url: `${origin}/collections/${encodeURIComponent(collection.handle)}`,
  }
  if (page.template === 'product' && canonical) {
    tags.push(
      jsonLd(
        breadcrumbData([home, ...(inCollection ? [inCollection] : []), { name: page.product.title, url: canonical }]),
      ),
    )
  }
  if (page.template === 'collection' && page.search === null && inCollection) {
    tags.push(jsonLd(breadcrumbData([home, inCollection])))
  }
  if (page.template === 'article' && canonical) {
    const { article } = page
    const blog = { name: 'Blog', url: `${origin}${BLOG_PATH}` }
    const category = article.category && {
      name: article.category.title,
      url: `${origin}${categoryPath(article.category.handle)}`,
    }
    tags.push(
      `<meta property="article:published_time" content="${attr(article.publishedAt)}">`,
      `<meta property="article:modified_time" content="${attr(article.updatedAt)}">`,
      ...article.tags.map((t) => `<meta property="article:tag" content="${attr(t)}">`),
      jsonLd(articleData(article, { canonical, origin, shopName: shop?.name ?? '', logo: organization.logo })),
      jsonLd(breadcrumbData([home, blog, ...(category ? [category] : []), { name: article.title, url: canonical }])),
    )
  }
  if (page.template === 'blog' && page.category) {
    tags.push(
      jsonLd(
        breadcrumbData([
          home,
          { name: 'Blog', url: `${origin}${BLOG_PATH}` },
          { name: page.category.title, url: `${origin}${categoryPath(page.category.handle)}` },
        ]),
      ),
    )
  }
  if (page.template === 'index' && shop) {
    // Google's site name in search results
    tags.push(
      jsonLd({ '@context': 'https://schema.org', '@type': 'WebSite', name: shop.name, url: `${origin}/` }),
      jsonLd(organizationData(shop, origin, organization)),
    )
  }
  for (const e of extras) {
    for (const data of e.jsonLd ?? []) tags.push(jsonLd(data))
    tags.push(...(e.tags ?? []))
  }
  return tags.filter((t): t is string => !!t)
}
