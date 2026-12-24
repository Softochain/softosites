// Themes and rendering. A theme is a folder in themes/ (SHOPNEX_THEMES_DIR) with Liquid templates, no code
// that runs on the server:
//
//   theme.json             its ThemeDefinition (settings, sections, default pages, styles)
//   layout/theme.liquid    every page: {{ content_for_header }} in <head>, {{ content_for_layout }} in <body>
//   templates/             index, collection, product, page, 404 (.liquid)
//   sections/{type}.liquid one per section type in theme.json; `{% sections 'home' %}` renders a page's
//   snippets/              for {% render %}
//   assets/                served at /shopnex/assets/{theme}/…; `{{ 'theme.css' | asset_url }}`
//
// themes/index.json lists the themes; the first is the default. Each request asks ShopNex which theme is live
// (`storefront.theme.current`) and renders its template for the route with the merchant's settings; in the
// theme editor's preview (?shopnex_preview=token) the draft instead. Falls back to the default theme (with its
// defaults) when the live theme isn't one of ours or ShopNex can't be reached. Files the merchant edited
// (Edit code) replace the theme's own: they're loaded with `storefront.theme.files` when their version changes.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Context, type Liquid } from 'liquidjs'
import {
  ORPCError,
  THEME_BLOCK_ATTRIBUTE,
  THEME_STATIC_PAGE,
  THEME_PREVIEW_PARAM,
  THEME_MAIN_SECTION,
  THEME_TEMPLATE_PARAM,
  ThemeDefinition,
  activeTemplate,
  alternateTemplates,
  parseTemplatePageId,
  type ThemeTemplateBase,
  defaultDocument,
  resolveDocument,
  resolveSettings,
  type Collection,
  type Page,
  type PageInfo,
  type Product,
  type ThemeDocument,
  type ThemeSection,
  type ThemeSettings,
  globalGroupSections,
  resolveBlocks,
  themeStyleCss,
  themeStyleVariables,
  withSectionLibrary,
} from '@shopnex/storefront-sdk'
import { catalogHref, labelText, sayFilters, sortOptions, type CatalogFilters } from './catalog'
import {
  CollectionDrop,
  Lazy,
  LinklistsDrop,
  Loader,
  ProductDrop,
  SafeHtml,
  collectionsObject,
  pageObject,
  settingsObject,
  shopObject,
} from './drops'
import { RENDER, assetPath, createLiquid, type RenderData, type SectionObject } from './liquid'
import { consentScriptUrl } from './consent-script'
import { previewScriptUrl } from './preview-script'
import { navigationTags, optimizeImages, stickyAddToCartTags } from './html-perf'
import { withPoweredBy } from './powered-by'
import { cacheHeaders } from './page-cache'
import { seoTags } from './seo'
import * as marketing from './marketing'
import { trackScriptUrl } from './track-script'
import { ArticleDrop, blogObject, type ArticlePage, type BlogPage } from './blog'
import { appHeaderTags } from './app-scripts'
import { localizationObject } from './localization'
import { messagesFor, scriptMessages, translateKey } from './locales'
import type { Messages } from '@shopnex/storefront-sdk/i18n'
import { accountText, type Say as AccountSay } from './account-text'
import { browserBaseUrl, browserConfig, publicOrigin, requestContext, shopnex } from './shopnex'

const dev = import.meta.env.DEV

const escapeAttribute = (value: string) => value.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)

export const THEMES_DIR = resolve(process.env.SHOPNEX_THEMES_DIR ?? 'themes')

export const TEMPLATES = ['index', 'collection', 'product', 'page', 'blog', 'article', '404'] as const
export type TemplateName = (typeof TEMPLATES)[number]

export interface Theme {
  id: string
  /** The theme's folder */
  dir: string
  definition: ThemeDefinition
  liquid: Liquid
}

function readTheme(id: string): Theme {
  const dir = join(THEMES_DIR, id)
  const file = join(dir, 'theme.json')
  const parsed = ThemeDefinition.safeParse(JSON.parse(readFileSync(file, 'utf8')))
  if (!parsed.success) throw new Error(`[theme] ${file} is not a valid theme definition: ${parsed.error.message}`)
  const definition = parsed.data
  // assets/screenshot.jpg is the theme's picture in the admin, unless theme.json points elsewhere
  if (!definition.screenshot && existsSync(join(dir, 'assets/screenshot.jpg'))) {
    definition.screenshot = assetPath(id, 'screenshot.jpg')
  }
  if (definition.id !== id) throw new Error(`[theme] ${file}: the id is "${definition.id}", the folder "${id}"`)
  const missing = [
    'layout/theme',
    ...TEMPLATES.map((t) => `templates/${t}`),
    ...Object.keys(definition.sections).map((s) => `sections/${s}`),
  ].filter((f) => !existsSync(join(dir, `${f}.liquid`)))
  if (missing.length) throw new Error(`[theme] ${id} is missing ${missing.map((f) => `${f}.liquid`).join(', ')}`)
  // Plus the shared section library (hero, FAQ, product grid…), rendered from the storefront's library folder
  return { id, dir, definition: withSectionLibrary(definition), liquid: createLiquid(id, dir) }
}

function readThemes(): Theme[] {
  const index = JSON.parse(readFileSync(join(THEMES_DIR, 'index.json'), 'utf8')) as { themes: string[] }
  if (!index.themes?.length) throw new Error(`[theme] ${THEMES_DIR}/index.json lists no themes`)
  return index.themes.map(readTheme)
}

let cached: Theme[] | undefined
/** The storefront's themes; the first is the default. Read once (in dev on every request, so edits show). */
export function themes(): Theme[] {
  if (dev) return readThemes()
  return (cached ??= readThemes())
}

export const findTheme = (id: string) => themes().find((t) => t.id === id)

// Engines for copies with edited files, by copy and files version (a save makes a new one). The preview shows
// the code draft, so it's keyed apart from the published files. Small: a shop renders its live copy, plus the
// copy in the editor's preview.
const MAX_EDITED = 20
const edited = new Map<string, Promise<Liquid>>()

function editedLiquid(theme: Theme, files: { copyId: string; version: number }, previewToken?: string) {
  const key = `${theme.id}:${files.copyId}:${previewToken ? 'draft' : 'live'}:${files.version}`
  let liquid = edited.get(key)
  if (!liquid) {
    liquid = shopnex.theme.files({ previewToken }).then((loaded) => createLiquid(theme.id, theme.dir, loaded.files))
    // A failed load is retried on the next request
    liquid.catch(() => edited.delete(key))
    edited.set(key, liquid)
    if (edited.size > MAX_EDITED) edited.delete(edited.keys().next().value!)
  }
  return liquid
}

export interface LoadedTheme {
  /** Multi-tenant: no shop is served on this host (render() answers 404) */
  shopMissing: boolean
  /** SoftoChain: the shop exists but is suspended, its preview ended, or it was deleted (ShopNex answers 403 with the reason) */
  shopClosed: ShopClosedReason | null
  theme: Theme
  /** The theme's engine, with the merchant's edited files when there are some */
  liquid: Liquid
  /** Global settings, every field resolved (defaults applied) */
  settings: ThemeSettings
  /** True inside the editor's preview: the draft is shown and the page listens to the editor */
  preview: boolean
  /** A page's visible sections, known types only, settings resolved; each with its visible blocks, resolved too */
  sections(page: string): ThemeSection[]
  /** Whether the merchant arranged this page (the document has it), so its sections replace the template's layout */
  hasPage(page: string): boolean
  /**
   * Which template page renders an item: in the preview the one the editor shows (THEME_TEMPLATE_PARAM), else the
   * item's assigned alternate when the document has alternates for the base, else the base.
   */
  templatePage(base: ThemeTemplateBase, resourceId: string | null): Promise<string>
}

export async function loadTheme(url: URL): Promise<LoadedTheme> {
  const previewToken = url.searchParams.get(THEME_PREVIEW_PARAM) ?? undefined
  let current: {
    themeId: string | null
    document: ThemeDocument | null
    preview: boolean
    files: { copyId: string; version: number } | null
  } = { themeId: null, document: null, preview: false, files: null }
  let shopMissing = false
  let shopClosed: ShopClosedReason | null = null
  try {
    current = await shopnex.theme.current({ previewToken })
  } catch (error) {
    if (error instanceof ORPCError && error.code === 'NOT_FOUND') {
      // Every shop-scoped call answers this for a host no shop is served on: that's no store, not an outage
      shopMissing = true
    } else if (
      error instanceof ORPCError &&
      error.code === 'FORBIDDEN' &&
      isClosedReason((error.data as { reason?: unknown } | undefined)?.reason)
    ) {
      shopClosed = (error.data as { reason: ShopClosedReason }).reason
    } else {
      // The store keeps working on the default theme if ShopNex is unreachable
      console.error('[theme] could not load the shop’s theme:', error)
    }
  }
  const all = themes()
  const found = current.themeId ? all.find((t) => t.id === current.themeId) : undefined
  const theme = found ?? all[0]!
  const { definition } = theme
  const defaults = defaultDocument(definition)
  // What the theme owns (its global sections) is completed, so a document saved before the footer was editable still has one
  const document = resolveDocument(definition, (found && current.document) || defaults)
  let liquid = theme.liquid
  if (found && current.files) {
    try {
      liquid = await editedLiquid(theme, current.files, previewToken)
    } catch (error) {
      console.error('[theme] could not load the shop’s edited theme files:', error)
    }
  }

  return {
    shopMissing,
    shopClosed,
    theme,
    liquid,
    settings: resolveSettings(definition.settings, document.settings),
    preview: !!found && current.preview,
    hasPage: (page) => page in document.pages,
    async templatePage(base, resourceId) {
      const shown = url.searchParams.get(THEME_TEMPLATE_PARAM)
      if (found && current.preview && shown && parseTemplatePageId(shown)?.base === base) {
        return activeTemplate(document, base, shown)
      }
      if (!resourceId || !alternateTemplates(document, base).length) return base
      try {
        const { template } = await shopnex.theme.template({ resourceType: base, resourceId })
        return activeTemplate(document, base, template)
      } catch (error) {
        console.error('[theme] could not load the item’s template:', error)
        return base
      }
    },
    sections(page) {
      const sections = document.pages[page]?.sections ?? defaults.pages[page]?.sections ?? []
      return sections.flatMap((s) => {
        // The template's own content, placed among the merchant's sections on a template page
        // (never hidden: an offer page without its product would be broken)
        if (s.type === THEME_MAIN_SECTION) return [{ id: s.id, type: s.type, settings: {}, blocks: [] }]
        const section = definition.sections[s.type]
        if (!section || s.disabled) return []
        const blocks = resolveBlocks(section, s.blocks).filter((b) => !b.disabled)
        return [{ ...s, settings: resolveSettings(section.settings, s.settings), blocks }]
      })
    },
  }
}

/** What a route renders: a template and its objects */
export type ThemePage =
  | { template: 'index' }
  | {
      template: 'collection'
      /** null: all products (/products) */
      collection: Collection | null
      products: Product[]
      pageInfo: PageInfo
      /** Slug of the sort option in use (see core/catalog), null for the default */
      sort: string | null
      /** The search terms on /search ('' when none were entered), null on other listings */
      search: string | null
      filters: CatalogFilters
    }
  | { template: 'product'; product: Product }
  | { template: 'page'; page: Page }
  /** /blog, /blog/category/{handle}, /blog/tag/{tag}, and one post at /blog/{handle} (core/blog) */
  | BlogPage
  | ArticlePage
  | { template: '404' }
  /**
   * A page the storefront builds itself (customer account), shown in the theme's layout. `build` makes its title and
   * trusted markup (core/account-pages) in the visitor's language, which is known only here; themes don't have to provide
   * a template for it.
   */
  | {
      template: 'account'
      build: (say: AccountSay, language: string) => { title: string; html: string }
      status?: number
    }

/** The kind of item a page shows, when it can have alternate templates */
function templateBase(page: ThemePage): ThemeTemplateBase | null {
  return page.template === 'product' || page.template === 'collection' || page.template === 'page' ? page.template : null
}

/** The id an item's template is assigned under (null: /products and /search, which have no collection) */
function templateResourceId(page: ThemePage): string | null {
  if (page.template === 'product') return page.product.id
  if (page.template === 'collection') return page.collection?.id ?? null
  if (page.template === 'page') return page.page.id
  return null
}

type PageMeta = { title: string | null; description: string | null; image: string | null }

function templateObjects(
  page: ThemePage,
  url: URL,
  loader: Loader,
  say: Parameters<typeof labelText>[1],
): [Record<string, unknown>, PageMeta] {
  switch (page.template) {
    case 'collection': {
      const { collection } = page
      const paged = url.searchParams.has('after')
      const filters = sayFilters(page.filters, say)
      const drop = new CollectionDrop(collection, loader, {
        products: page.products,
        filters: filters.groups,
        active_filters: filters.active,
        clear_filters_url: page.filters.clearUrl,
        sort_by: page.sort ?? '',
        sort_options: sortOptions.map((o) => ({
          name: labelText(o.title, say),
          value: o.slug ?? '',
          url: catalogHref(url, { sort: o.slug, after: null }),
          selected: o.slug === page.sort,
        })),
      })
      const paginate = {
        next:
          page.pageInfo.hasNextPage && page.pageInfo.endCursor
            ? { url: catalogHref(url, { after: page.pageInfo.endCursor }) }
            : null,
        /** Back to the first page (paging is forward-only) */
        first: paged ? { url: catalogHref(url, { after: null }) } : null,
      }
      // Shopify's `search` object, on /search
      const search = {
        performed: page.search !== null,
        terms: page.search ?? '',
        url: '/search',
      }
      return [
        { collection: drop, paginate, search },
        {
          title:
            page.search !== null
              ? page.search
                ? `Search: ${page.search}`
                : 'Search'
              : (collection?.seo.title ?? collection?.title ?? 'All products'),
          description: collection ? (collection.seo.description ?? collection.description) || null : null,
          image: collection?.image?.url ?? null,
        },
      ]
    }
    case 'product': {
      const { product } = page
      const drop = new ProductDrop(product, url.searchParams.get('variant'), loader)
      // Shopify's product recommendations: others from the product's first collection
      const first = product.collectionHandles[0]
      const recommendations = {
        products: first
          ? new Lazy(() =>
              loader.products(first).then((all) =>
                all
                  .filter((p) => p.id !== product.id)
                  .slice(0, 4)
                  .map((p) => new ProductDrop(p)),
              ),
            )
          : [],
      }
      return [
        { product: drop, recommendations },
        {
          title: product.seo.title ?? product.title,
          description: product.seo.description ?? product.description.slice(0, 160),
          image: product.featuredImage?.url ?? null,
        },
      ]
    }
    case 'page':
      return [
        { page: pageObject(page.page) },
        {
          title: page.page.seo.title ?? page.page.title,
          description: page.page.seo.description ?? page.page.bodySummary,
          image: null,
        },
      ]
    case 'blog': {
      const blogTitle = say('blog.title') ?? 'Blog'
      const blog = blogObject(page, blogTitle)
      const paged = url.searchParams.has('after')
      const paginate = {
        next:
          page.pageInfo.hasNextPage && page.pageInfo.endCursor
            ? { url: `${url.pathname}?after=${encodeURIComponent(page.pageInfo.endCursor)}` }
            : null,
        /** Back to the first page (paging is forward-only) */
        first: paged ? { url: url.pathname } : null,
      }
      const { category, tag } = page
      return [
        { blog, paginate },
        {
          title: category ? (category.seo.title ?? category.title) : tag ? `${blogTitle}: ${tag}` : blogTitle,
          description: category ? (category.seo.description ?? category.description) || null : null,
          image: null,
        },
      ]
    }
    case 'article': {
      const { article } = page
      return [
        { article: new ArticleDrop(article), blog: blogObject(page, say('blog.title') ?? 'Blog') },
        {
          title: article.seo.title ?? article.title,
          description: (article.seo.description ?? article.excerpt) || null,
          image: article.image?.url ?? null,
        },
      ]
    }
    default:
      return [{}, { title: null, description: null, image: null }]
  }
}

const adminOrigin = new URL(browserConfig.baseUrl).origin

/**
 * What the storefront adds to every page's head: Storefront API settings for theme scripts, the preview, the consent
 * runtime and the page's SEO tags (core/seo)
 */
function themeStyleTags(definition: ThemeDefinition, settings: ThemeSettings): string[] {
  const css = themeStyleCss(themeStyleVariables(definition, settings))
  return css ? [`<style data-shopnex-styles>${css}</style>`] : []
}

function contentForHeader(
  preview: boolean,
  seo: string[] = [],
  cookieBanner = false,
  apps: string[] = [],
  messages: Messages = {},
  banglaDigits = false,
) {
  const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  return [
    `<meta name="shopnex-url" content="${attr(browserBaseUrl())}">`,
    // Prices the theme's scripts write (formatMoney from the SDK) use Bangla digits too
    banglaDigits && `<meta name="shopnex-digits" content="beng">`,
    browserConfig.publishableKey && `<meta name="shopnex-key" content="${attr(browserConfig.publishableKey)}">`,
    // In the theme editor's preview iframe: reload after a save, highlight the picked section
    preview && `<meta name="shopnex-admin-origin" content="${attr(adminOrigin)}">`,
    preview && `<script type="module" src="${previewScriptUrl()}"></script>`,
    // Holds back scripts marked data-consent until the visitor agrees; with the banner off it lets them run. Not in the
    // editor's preview, where a banner would be in the way of the page being edited
    !preview && `<meta name="shopnex-consent" content="${cookieBanner ? 'banner' : 'off'}">`,
    !preview && `<script type="module" src="${consentScriptUrl()}"></script>`,
    // First-party visitor analytics (modules/visitors): no cookies, nothing about the visitor in the HTML, so cached pages
    // stay shareable. The stub queues window.softoTrack(event, value) calls made before the tracker has loaded.
    !preview &&
      `<script>window.softoTrack=window.softoTrack||function(){(softoTrack.q=softoTrack.q||[]).push(arguments)}</script>` +
        `<script defer src="${attr(browserBaseUrl())}/api/visitors/t.js"></script>`,
    // The theme's text its scripts show (the cart drawer…), in the visitor's language; read there with `t` from @shopnex/storefront-sdk/i18n
    Object.keys(messages).length > 0 &&
      `<script type="application/json" id="shopnex-i18n">${JSON.stringify(messages).replace(/[<>&]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}</script>`,
    ...seo,
    // Links fetched before the click and pages that fade into each other (core/html-perf); not in the editor's preview
    ...(preview ? [] : navigationTags()),
    // The scripts of installed apps (a reviews widget…) and the page they are on (core/app-scripts)
    ...apps,
  ]
    .filter(Boolean)
    .join('\n')
}

// Multi-tenant: a host that no shop is served on (a mistyped <slug>.ROOT_DOMAIN, a deleted shop). Plain HTML, since
// there is no shop to take a theme from; noindex so crawlers don't keep it.
function shopNotFound(): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<meta name="robots" content="noindex"><title>Store not found</title></head>` +
      `<body style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color:#1f2937;text-align:center">` +
      `<main style="padding:1.5rem"><h1 style="font-size:1.5rem;margin:0 0 .5rem">Store not found</h1>` +
      `<p style="margin:0;color:#6b7280">There is no store at this address. Check the link and try again.</p></main></body></html>`,
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  )
}

export type ShopClosedReason = 'shop_suspended' | 'shop_expired' | 'shop_deleted'
const isClosedReason = (value: unknown): value is ShopClosedReason =>
  value === 'shop_suspended' || value === 'shop_expired' || value === 'shop_deleted'

const CLOSED_TEXT: Record<ShopClosedReason, { status: number; bn: [string, string]; en: [string, string] }> = {
  shop_suspended: {
    status: 403,
    bn: ['এই দোকানটি সাময়িকভাবে বন্ধ আছে', 'দোকানের মালিক সাবস্ক্রিপশন নবায়ন করলে আবার চালু হবে।'],
    en: ['This store is temporarily closed', 'It will reopen as soon as the owner renews the subscription.'],
  },
  shop_expired: {
    status: 410,
    bn: [
      'প্রিভিউর মেয়াদ শেষ',
      'এই প্রিভিউ দোকানটির সময় শেষ হয়েছে। মালিক SoftoChain ড্যাশবোর্ড থেকে আবার চালু করতে পারবেন।',
    ],
    en: ['This preview has ended', 'The owner can bring it back from the SoftoChain dashboard.'],
  },
  shop_deleted: {
    status: 404,
    bn: ['দোকানটি আর নেই', 'এই ঠিকানায় এখন কোনো দোকান নেই।'],
    en: ['This store is no longer available', 'There is no store at this address any more.'],
  },
}

// SoftoChain: a suspended shop, an ended preview or a deleted shop. Plain HTML (no theme, since the shop must not be
// served), no technical words, Bangla first; noindex and never cached.
function shopClosedPage(reason: ShopClosedReason): Response {
  const t = CLOSED_TEXT[reason]
  return new Response(
    `<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<meta name="robots" content="noindex"><title>${t.en[0]}</title></head>` +
      `<body style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;color:#1f2937;text-align:center">` +
      `<main style="padding:1.5rem;max-width:32rem"><h1 style="font-size:1.5rem;margin:0 0 .5rem">${t.bn[0]}</h1>` +
      `<p style="margin:0 0 1.25rem;color:#6b7280">${t.bn[1]}</p>` +
      `<h2 style="font-size:1.05rem;margin:0 0 .25rem">${t.en[0]}</h2><p style="margin:0;color:#6b7280">${t.en[1]}</p></main></body></html>`,
    {
      status: t.status,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
    },
  )
}

/**
 * Renders a page with the theme: the template, then layout/theme.liquid around it. Both share one scope, so
 * a template can `{% assign page_title = … %}` for the layout.
 */
export async function render(loaded: LoadedTheme, url: URL, page: ThemePage): Promise<Response> {
  if (loaded.shopMissing) return shopNotFound()
  if (loaded.shopClosed) return shopClosedPage(loaded.shopClosed)
  try {
    // SoftoChain marketing: a missing page the shop owner redirected (Settings → Marketing → Redirects)
    if (page.template === '404' && !loaded.preview) {
      const redirect = await marketing.redirectFor(url)
      if (redirect) return new Response(null, { status: redirect.status, headers: { location: redirect.to } })
    }
    return await renderPage(loaded, url, page)
  } catch (error) {
    if (!loaded.preview) throw error
    // In the editor's preview, show what broke (likely an edited file) instead of an error page
    console.error('[theme] render failed:', error)
    // Paths relative to the theme ("snippets/x.liquid"), not the server's folders
    const message = (error instanceof Error ? error.message : String(error)).replaceAll(`file:${loaded.theme.dir}/`, '')
    const escaped = message.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
    return new Response(
      `<!doctype html><meta charset="utf-8"><title>Liquid error</title>${contentForHeader(true)}` +
        `<body style="font:14px/1.5 system-ui;padding:2rem;color:#7f1d1d">` +
        `<h1 style="font-size:1rem">This page can’t be shown</h1><pre style="white-space:pre-wrap">${escaped}</pre>`,
      { status: 500, headers: { 'content-type': 'text/html; charset=utf-8' } },
    )
  }
}

async function renderPage(loaded: LoadedTheme, url: URL, page: ThemePage): Promise<Response> {
  const { theme, liquid } = loaded
  const loader = new Loader(url)
  const shop = await loader.shop()
  const localization = localizationObject(
    {
      shipTo: shop?.shipToCountries ?? [],
      country: requestContext.getStore()?.country,
      shopLanguage: shop?.languageCode ?? 'en',
      languages: shop?.languages ?? [],
      language: requestContext.getStore()?.language,
    },
    shop?.currencyCode ?? null,
  )
  // The words core writes for a listing (sort, filters) in the theme's text, English where a theme has none
  const language = localization.language.iso_code
  const messages = messagesFor(theme.dir, language)
  const say = (key: string, vars?: Record<string, string>) =>
    key in messages ? translateKey(theme.dir, language, key, vars) : undefined
  const [objects, meta] = templateObjects(page, url, loader, say)
  // The collection a breadcrumb goes through: the page's own, or the product's first
  const crumbCollection =
    page.template === 'collection'
      ? page.collection
      : page.template === 'product'
        ? ((await loader.collections()).find((c) => c.handle === page.product.collectionHandles[0]) ?? null)
        : null
  // The account pages' words: core's, or the theme's own `customer.*` text
  const account = page.template === 'account' ? page.build(accountText(language, messages), language) : null
  if (account) meta.title = account.title
  // The homepage's title and description are the shop's (Settings → General)
  if (page.template === 'index' && shop) Object.assign(meta, shop.seo)
  // SoftoChain marketing (core/marketing): the owner's SEO overrides, schema, head/body code and tracking
  const promo = await marketing.marketingFor(page, url, loaded.preview)
  marketing.applyMeta(meta, promo)

  const objectOf = (s: ThemeSection): SectionObject => {
    if (s.type === THEME_MAIN_SECTION) return { id: s.id, type: s.type, settings: {}, blocks: [], block_order: [] }
    const definition = theme.definition.sections[s.type]!
    const blocks = (s.blocks ?? []).map((b) => ({
      id: b.id,
      type: b.type,
      settings: settingsObject(definition.blocks[b.type]!.settings, b.settings, loader, { dynamic: true }),
      // What Shopify themes print on a block's element so the editor finds it: {{ block.shopify_attributes }}
      shopify_attributes: new SafeHtml(`${THEME_BLOCK_ATTRIBUTE}="${escapeAttribute(b.id)}"`),
    }))
    return {
      id: s.id,
      type: s.type,
      ...(s.visibility && { visibility: s.visibility }),
      settings: settingsObject(definition.settings, s.settings, loader, { dynamic: true }),
      blocks,
      block_order: blocks.map((b) => b.id),
    }
  }
  // Alternate templates: the product, collection or page renders its assigned template page (`product-offer`). A theme
  // that lays out the base page itself (`{% sections 'collection' %}`) renders the alternate's sections in its place;
  // for the others, sections the merchant arranged go around the template's output (the `main` section).
  const base = templateBase(page)
  const templatePage = base ? await loaded.templatePage(base, templateResourceId(page)) : null
  const layoutOwnedByTheme = !!base && base in theme.definition.pages
  const composed = !!base && !layoutOwnedByTheme && !!templatePage && loaded.hasPage(templatePage)
  const renderData: RenderData = {
    sections: (pageId) =>
      loaded.sections(layoutOwnedByTheme && pageId === base && templatePage ? templatePage : pageId).map(objectOf),
    section(name) {
      // Global sections live on the page "static" (the editor lists it as such): the one with this id, else the first of
      // this type (a section the merchant added in the editor has an id of its own). One the merchant has not touched, or
      // that the theme's static page does not list, shows with its defaults
      const global = loaded.sections(THEME_STATIC_PAGE)
      const found = global.find((s) => s.id === name) ?? global.find((s) => s.type === name)
      if (found) return objectOf(found)
      const definition = theme.definition.sections[name]
      if (!definition) return null
      return objectOf({ id: name, type: name, settings: resolveSettings(definition.settings), blocks: [] })
    },
    sectionGroup(name) {
      const global = loaded.sections(THEME_STATIC_PAGE)
      const found = global.find((s) => s.id === name) ?? global.find((s) => s.type === name)
      if (!found) return { before: [], after: [] }
      const known = (s: ThemeSection) => s.type in theme.definition.sections
      const { before, after } = globalGroupSections(theme.definition, global, found)
      return { before: before.filter(known).map(objectOf), after: after.filter(known).map(objectOf) }
    },
  }
  const globals = {
    shop: shopObject(shop),
    localization,
    settings: settingsObject(theme.definition.settings, loaded.settings, loader),
    collections: collectionsObject(loader),
    linklists: new LinklistsDrop(loader),
    // Where the storefront's own pages live, for links in themes ({{ routes.account_url }})
    // With customer accounts off these are empty, and themes show no Account link
    routes: {
      root_url: '/',
      account_url: shop?.customerAccounts === false ? '' : '/account',
      account_login_url: shop?.customerAccounts === false ? '' : '/account/login',
      account_logout_url: shop?.customerAccounts === false ? '' : '/account/logout',
    },
    request: { path: url.pathname, origin: publicOrigin(url), page_type: page.template, design_mode: loaded.preview },
    template: { name: page.template, suffix: (templatePage && parseTemplatePageId(templatePage)?.suffix) ?? null },
    theme: { id: theme.id, name: theme.definition.name, version: theme.definition.version ?? null },
    content_for_header: new SafeHtml(
      contentForHeader(
        loaded.preview,
        [
          ...marketing.adjustSeoTags(
            seoTags(page, url, shop, loaded.preview, crumbCollection, { language: localization.language.iso_code }),
            promo,
            publicOrigin(url),
          ),
          ...marketing.headHtml(promo, trackScriptUrl(), page),
        ],
        Boolean(shop?.cookieBanner),
        [
          // The theme's colors and fonts as variables, for the section library (and any theme CSS that wants them)
          ...themeStyleTags(theme.definition, loaded.settings),
          ...appHeaderTags(page, shop?.scripts ?? [], loaded.preview),
          ...(page.template === 'product' && !loaded.preview ? stickyAddToCartTags() : []),
        ],
        scriptMessages(theme.dir, localization.language.iso_code),
        Boolean(shop?.banglaDigits) && /^bn(?:-|$)/i.test(localization.language.iso_code),
      ),
    ),
    [RENDER]: renderData,
  }

  const scope = { ...objects, page_title: meta.title, page_description: meta.description, page_image: meta.image }
  const context = new Context(scope, liquid.options, { globals })
  let content = account ? account.html : await liquid.renderFile(`templates/${page.template}`, context)
  if (composed) {
    // A template page saved without its content section still shows the content, first
    const hasMain = loaded.sections(templatePage).some((s) => s.type === THEME_MAIN_SECTION)
    const template = content
    renderData.main = template
    content = await liquid.parseAndRender(`{% sections '${templatePage}' %}`, context)
    if (!hasMain) content = template + content
  }
  context.push({ content_for_layout: new SafeHtml(content) })
  const html = withPoweredBy(
    marketing.finishHtml(optimizeImages(await liquid.renderFile('layout/theme', context)), promo),
  )

  return new Response(html, {
    status: page.template === '404' ? 404 : page.template === 'account' ? (page.status ?? 200) : 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Imported products point at the old store's images, and many stores refuse a request that comes with another
      // site's address as Referer (hotlink protection). Our own pages keep it; other sites get none.
      'referrer-policy': 'same-origin',
      ...cacheHeaders(page, loaded, shop?.id ?? null, url.hostname),
    },
  })
}
