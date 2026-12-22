// The blog: /blog (newest posts), /blog/category/{handle}, /blog/tag/{tag}, /blog/{handle} (one post) and the RSS feed at
// /blog/rss.xml. Themes render the lists with templates/blog.liquid and a post with templates/article.liquid, and see
// objects shaped like Shopify's `blog` and `article` (article.title, .content, .excerpt, .url, .image, .author,
// .published_at, .tags; blog.title, blog.articles). The data comes from the Storefront API (`articles`, `blogCategories`).
import { Drop } from 'liquidjs'
import { ORPCError, type Article, type BlogCategory, type PageInfo } from '@shopnex/storefront-sdk'
import { ImageDrop, SafeHtml } from './drops'
import { orNull, shopnex } from './shopnex'

/** Posts on one page of a blog list */
export const BLOG_PAGE_SIZE = 12

export const BLOG_PATH = '/blog'
export const RSS_PATH = '/blog/rss.xml'
export const articlePath = (handle: string) => `${BLOG_PATH}/${encodeURIComponent(handle)}`
export const categoryPath = (handle: string) => `${BLOG_PATH}/category/${encodeURIComponent(handle)}`
export const tagPath = (tag: string) => `${BLOG_PATH}/tag/${encodeURIComponent(tag)}`

/** What the blog list routes render (template `blog`) */
export interface BlogPage {
  template: 'blog'
  articles: Article[]
  pageInfo: PageInfo
  /** Every category, by title (for a theme's category links) */
  categories: BlogCategory[]
  /** On /blog/category/{handle} */
  category: BlogCategory | null
  /** On /blog/tag/{tag}, lowercase */
  tag: string | null
}

/** What /blog/{handle} renders (template `article`) */
export interface ArticlePage {
  template: 'article'
  article: Article
  categories: BlogCategory[]
}

// ── loading ───────────────────────────────────────────────────────────────────

/** A ShopNex without the blog API (older) answers NOT_FOUND for it: that's an empty blog */
const noBlog =
  <T>(fallback: T) =>
  (error: unknown) => {
    if (error instanceof ORPCError && error.code === 'NOT_FOUND') return fallback
    throw error
  }

const categoriesOf = () => shopnex.blogCategories.list().catch(noBlog([] as BlogCategory[]))

/** A blog list page; null (404) for an unknown category */
export async function loadBlog(url: URL, filter: { category?: string; tag?: string } = {}): Promise<BlogPage | null> {
  const after = url.searchParams.get('after') ?? undefined
  const tag = filter.tag?.trim().toLowerCase() || undefined
  const [categories, list] = await Promise.all([
    categoriesOf(),
    shopnex.articles
      .list({ first: BLOG_PAGE_SIZE, after, category: filter.category, tag })
      .catch(noBlog({ nodes: [] as Article[], pageInfo: { hasNextPage: false, endCursor: null } })),
  ])
  const category = filter.category ? (categories.find((c) => c.handle === filter.category) ?? null) : null
  if (filter.category && !category) return null
  return { template: 'blog', articles: list.nodes, pageInfo: list.pageInfo, categories, category, tag: tag ?? null }
}

/** One post; null (404) when there's no such live post */
export async function loadArticle(handle: string): Promise<ArticlePage | null> {
  const [article, categories] = await Promise.all([orNull(shopnex.articles.getByHandle({ handle })), categoriesOf()])
  return article ? { template: 'article', article, categories } : null
}

// ── Liquid objects ────────────────────────────────────────────────────────────

/** Shopify's `article` */
export class ArticleDrop extends Drop {
  #article: Article
  constructor(article: Article) {
    super()
    this.#article = article
  }
  get id() {
    return this.#article.id
  }
  get handle() {
    return this.#article.handle
  }
  get title() {
    return this.#article.title
  }
  get url() {
    return articlePath(this.#article.handle)
  }
  /** Sanitized HTML from the admin */
  get content() {
    return new SafeHtml(this.#article.body)
  }
  /** Plain text: the merchant's excerpt, else the start of the post */
  get excerpt() {
    return this.#article.excerpt
  }
  get excerpt_or_content() {
    return this.#article.excerpt || this.content
  }
  get image() {
    return this.#article.image ? new ImageDrop(this.#article.image) : null
  }
  /** The author's name ('' when none was given) */
  get author() {
    return this.#article.authorName ?? ''
  }
  /** ISO 8601; `| date: '%B %-d, %Y'` formats it */
  get published_at() {
    return this.#article.publishedAt
  }
  get created_at() {
    return this.#article.createdAt
  }
  get updated_at() {
    return this.#article.updatedAt
  }
  /** Lowercase */
  get tags() {
    return this.#article.tags
  }
  /** Each tag with the address of its list: `{% for tag in article.tag_links %}<a href="{{ tag.url }}">{{ tag.title }}</a>` */
  get tag_links() {
    return this.#article.tags.map((tag) => ({ title: tag, url: tagPath(tag) }))
  }
  /** The post's category (Shopify: its blog), or nil */
  get category() {
    const c = this.#article.category
    return c ? { id: c.id, handle: c.handle, title: c.title, url: categoryPath(c.handle) } : null
  }
  get comments_enabled() {
    return false
  }
  get comments_count() {
    return 0
  }
  toJSON() {
    return this.#article
  }
}

const categoryLinks = (categories: BlogCategory[], active: string | null) =>
  categories.map((c) => ({
    id: c.id,
    handle: c.handle,
    title: c.title,
    description: c.description,
    url: categoryPath(c.handle),
    active: c.handle === active,
  }))

/**
 * Shopify's `blog`: on a list, the posts shown and what they're filtered by; on a post, the way back. `title` is the
 * category's, else `defaultTitle` (the theme's `blog.title` text).
 */
export function blogObject(page: BlogPage | ArticlePage, defaultTitle: string) {
  const category = page.template === 'blog' ? page.category : null
  const tag = page.template === 'blog' ? page.tag : null
  const articles = page.template === 'blog' ? page.articles.map((a) => new ArticleDrop(a)) : []
  const tags = page.template === 'blog' ? [...new Set(page.articles.flatMap((a) => a.tags))].sort() : []
  return {
    id: category?.id ?? null,
    handle: category?.handle ?? 'blog',
    title: category?.title ?? defaultTitle,
    description: category?.description ?? '',
    url: category ? categoryPath(category.handle) : tag ? tagPath(tag) : BLOG_PATH,
    /** The whole blog */
    root_url: BLOG_PATH,
    rss_url: RSS_PATH,
    articles,
    articles_count: articles.length,
    /** The tags of the posts shown */
    all_tags: tags,
    tags,
    categories: categoryLinks(page.categories, category?.handle ?? null),
    current_category: category ? (categoryLinks([category], category.handle)[0] ?? null) : null,
    /** On /blog/tag/{tag} */
    current_tag: tag,
    comments_enabled: false,
  }
}

// ── search engines and feeds ──────────────────────────────────────────────────

const absolute = (url: string, origin: string) => {
  try {
    return new URL(url, origin).href
  } catch {
    return url
  }
}

/** Google's Article rich result for a post */
export function articleData(
  article: Article,
  options: { canonical: string; origin: string; shopName: string; logo?: string | null },
) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    mainEntityOfPage: { '@type': 'WebPage', '@id': options.canonical },
    headline: article.title.slice(0, 110),
    description: (article.seo.description ?? article.excerpt) || undefined,
    url: options.canonical,
    image: article.image ? [absolute(article.image.url, options.origin)] : undefined,
    datePublished: article.publishedAt,
    dateModified: article.updatedAt,
    author: article.authorName
      ? { '@type': 'Person', name: article.authorName }
      : { '@type': 'Organization', name: options.shopName, url: `${options.origin}/` },
    publisher: {
      '@type': 'Organization',
      name: options.shopName,
      url: `${options.origin}/`,
      logo: options.logo ? { '@type': 'ImageObject', url: absolute(options.logo, options.origin) } : undefined,
    },
    keywords: article.tags.length ? article.tags.join(', ') : undefined,
    articleSection: article.category?.title,
  }
}

const xml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)

/** The blog's RSS 2.0 feed: newest posts first, every address absolute */
export function rssFeed(options: {
  origin: string
  title: string
  description?: string | null
  /** BCP 47 */
  language?: string | null
  articles: Article[]
}): string {
  const { origin, articles } = options
  const link = `${origin}${BLOG_PATH}`
  const newest = articles.reduce<string | null>(
    (latest, a) => (!latest || a.publishedAt > latest ? a.publishedAt : latest),
    null,
  )
  const items = articles.map((a) => {
    const url = `${origin}${articlePath(a.handle)}`
    return [
      '<item>',
      `<title>${xml(a.title)}</title>`,
      `<link>${xml(url)}</link>`,
      `<guid isPermaLink="true">${xml(url)}</guid>`,
      `<pubDate>${new Date(a.publishedAt).toUTCString()}</pubDate>`,
      a.excerpt && `<description>${xml(a.excerpt)}</description>`,
      a.authorName && `<dc:creator>${xml(a.authorName)}</dc:creator>`,
      ...(a.category ? [`<category>${xml(a.category.title)}</category>`] : []),
      ...a.tags.map((t) => `<category>${xml(t)}</category>`),
      a.image && `<enclosure url="${xml(absolute(a.image.url, origin))}" type="${imageType(a.image.url)}" length="0"/>`,
      '</item>',
    ]
      .filter(Boolean)
      .join('')
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">',
    '<channel>',
    `<title>${xml(options.title)}</title>`,
    `<link>${xml(link)}</link>`,
    `<description>${xml(options.description || options.title)}</description>`,
    `<atom:link href="${xml(origin + RSS_PATH)}" rel="self" type="application/rss+xml"/>`,
    options.language ? `<language>${xml(options.language)}</language>` : '',
    newest ? `<lastBuildDate>${new Date(newest).toUTCString()}</lastBuildDate>` : '',
    ...items,
    '</channel>',
    '</rss>',
  ]
    .filter(Boolean)
    .join('\n')
}

function imageType(url: string) {
  const ext = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase()
  if (ext === 'png') return 'image/png'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'avif') return 'image/avif'
  if (ext === 'svg') return 'image/svg+xml'
  return 'image/jpeg'
}
