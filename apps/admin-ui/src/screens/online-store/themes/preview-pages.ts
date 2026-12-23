import {
  THEME_STATIC_PAGE,
  THEME_TEMPLATE_BASES,
  THEME_TEMPLATE_PARAM,
  alternateTemplates,
  parseTemplatePageId,
  type ThemeDefinition,
  type ThemeDocument,
} from '@shopnex/storefront-sdk/theme'

export type PreviewCatalog = {
  products: { handle: string; title: string }[]
  collections: { handle: string; title: string }[]
  pages: { handle: string; title: string }[]
}

export type PreviewPageOption = { value: string; label: string }

// What the editor calls the pages every theme has; any other page uses the name its theme gives it
const PAGE_LABELS: Record<string, string> = {
  home: 'Home page',
  collection: 'Collection',
  product: 'Product',
  page: 'Content page',
  '404': '404 page',
}

/** An alternate template's name in the editor: "Product · offer" */
export function templateLabel(page: string): string | null {
  const parsed = parseTemplatePageId(page)
  if (!parsed?.suffix) return null
  return `${PAGE_LABELS[parsed.base]} · ${parsed.suffix}`
}

/**
 * What the editor's header calls the open page: the same name as the page picker (usual pages, alternate templates, the
 * theme's own name), and for an id nobody named a readable form of it ("product.json" → "Product", "gift_card" → "Gift
 * card"), never a raw id.
 */
export function pageLabel(page: string, definition: Pick<ThemeDefinition, 'pages'> | null): string {
  const named = PAGE_LABELS[page] ?? templateLabel(page) ?? definition?.pages[page]?.name
  if (named) return named
  const base = page.replace(/^templates\//, '').replace(/\.(json|liquid)$/, '')
  if (PAGE_LABELS[base === 'index' ? 'home' : base]) return PAGE_LABELS[base === 'index' ? 'home' : base]!
  // An internal id (uuid, long hex) says nothing to a merchant
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(base) || /^[0-9a-f]{16,}$/i.test(base)) {
    return 'Page'
  }
  const words = base.replace(/[._-]+/g, ' ').trim()
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Page'
}

export function previewPageOptions(
  definition: ThemeDefinition | null,
  catalog: PreviewCatalog,
  document?: Pick<ThemeDocument, 'pages'> | null,
): PreviewPageOption[] {
  const pages = definition?.pages ?? {}
  const declared = Object.entries(pages)
    // The global sections are a group on every page, not a page to preview
    .filter(([value]) => value !== THEME_STATIC_PAGE)
    .map(([value, page]) => ({ value, label: PAGE_LABELS[value] ?? page.name }))
  // These are offered even when a theme does not list them
  const missing = ['collection', 'product', 'page', '404']
    .filter((value) => !pages[value])
    .map((value) => ({ value, label: PAGE_LABELS[value]! }))
  const base = [...declared, ...missing]
  if (!document) return base
  // Alternate templates (`product-offer`) right after their base
  return base.flatMap((option) => {
    const kind = THEME_TEMPLATE_BASES.find((b) => b === option.value)
    if (!kind) return [option]
    return [option, ...alternateTemplates(document, kind).map((value) => ({ value, label: templateLabel(value)! }))]
  })
}

export function previewPagePath(page: string, definition: ThemeDefinition | null, catalog: PreviewCatalog): string {
  // An alternate template: its base's page, shown with this template (the storefront honours it only in the preview)
  const parsed = parseTemplatePageId(page)
  if (parsed?.suffix) {
    const path = previewPagePath(parsed.base, definition, catalog)
    return `${path}${path.includes('?') ? '&' : '?'}${THEME_TEMPLATE_PARAM}=${encodeURIComponent(page)}`
  }
  if (page === '404') return '/shopnex/theme-editor-404-preview'
  if (page === 'product') return catalog.products[0] ? `/products/${catalog.products[0].handle}` : '/products'
  if (page === 'collection') {
    return catalog.collections[0]
      ? `/collections/${catalog.collections[0].handle}`
      : (definition?.pages[page]?.path ?? '/products')
  }
  if (page === 'page') return catalog.pages[0] ? `/pages/${catalog.pages[0].handle}` : '/'

  const declaredPath = definition?.pages[page]?.path
  if (declaredPath) return declaredPath
  return '/'
}

export function templatePreviewPage(file: string): string | null {
  if (!file.startsWith('templates/')) return null
  const template = file.slice('templates/'.length).replace(/\.liquid$/, '')
  if (template === 'index') return 'home'
  return ['404', 'product', 'collection', 'page'].includes(template) ? template : null
}

export function previewPageForPath(path: string, definition: ThemeDefinition | null, catalog: PreviewCatalog): string {
  if (path === '/shopnex/theme-editor-404-preview') return '404'
  const declared = Object.entries(definition?.pages ?? {}).find(([, page]) => page.path === path)
  if (declared) return declared[0]
  if (catalog.products.some((item) => path === `/products/${item.handle}`)) return 'product'
  if (catalog.collections.some((item) => path === `/collections/${item.handle}`)) return 'collection'
  if (catalog.pages.some((item) => path === `/pages/${item.handle}`)) return 'page'
  if (path === '/products') return 'collection'
  return 'home'
}
