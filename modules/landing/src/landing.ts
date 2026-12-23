// Landing pages (admin: Marketing → Landing pages): CRUD, creating from a template, and the view a page renders from.
// Business logic only; every query is scoped by shopId. Product data is never copied into a page: buildView reads titles,
// prices, images, variants and stock live, so a page always shows what the shop sells now.
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { defineHook } from '@shopnex/kit'
import { productService, sanitizeHtml, slugify, type ProductWithDetails } from '@shopnex/catalog'
import { shops } from '@shopnex/core/schema'
import { checkoutService } from '@shopnex/cart'
import { LandingError } from './landing.errors'
import { landingOrders, landingPages, type LandingPage, type LandingProductRef } from './landing.schema'
import {
  landingDocument,
  landingPageInput,
  landingPageUpdate,
  type LandingPageUpdate,
  type LandingDocument,
  type LandingPageInput,
} from './landing.contract'
import { templateById, type TemplateLanguage } from './templates'

// ── reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function list(shopId: string, conn: Conn) {
  const rows = await conn
    .select()
    .from(landingPages)
    .where(eq(landingPages.shopId, shopId))
    .orderBy(desc(landingPages.updatedAt))
  if (rows.length === 0) return []
  // Orders and revenue per page, for the list
  const stats = await conn
    .select({
      pageId: landingOrders.landingPageId,
      orders: sql<number>`count(*)::int`,
      revenueCents: sql<number>`coalesce(sum(${landingOrders.totalCents}), 0)::int`,
    })
    .from(landingOrders)
    .where(
      and(
        eq(landingOrders.shopId, shopId),
        inArray(
          landingOrders.landingPageId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .groupBy(landingOrders.landingPageId)
  const by = new Map(stats.map((s) => [s.pageId, s]))
  return rows.map((r) => ({ ...r, orders: by.get(r.id)?.orders ?? 0, revenueCents: by.get(r.id)?.revenueCents ?? 0 }))
}

export async function getById(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(landingPages)
    .where(and(eq(landingPages.shopId, shopId), eq(landingPages.id, id)))
  return row ?? null
}

export async function getOrThrow(shopId: string, id: string, conn: Conn) {
  const row = await getById(shopId, id, conn)
  if (!row) throw new LandingError('PAGE_NOT_FOUND', 'Landing page not found')
  return row
}

async function getBySlug(shopId: string, slug: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(landingPages)
    .where(and(eq(landingPages.shopId, shopId), eq(landingPages.slug, slug)))
  return row ?? null
}

/** For the storefront: null when there's no such page or it isn't published */
export async function getPublishedBySlug(shopId: string, slug: string, conn: Conn) {
  const row = await getBySlug(shopId, slug, conn)
  return row && row.status === 'published' ? row : null
}

/** The orders a page brought in, newest first, with the ad click behind each */
export async function orders(shopId: string, pageId: string, conn: Conn, limit = 100) {
  return conn
    .select()
    .from(landingOrders)
    .where(and(eq(landingOrders.shopId, shopId), eq(landingOrders.landingPageId, pageId)))
    .orderBy(desc(landingOrders.createdAt))
    .limit(limit)
}

// ── writes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

async function assertSlugFree(conn: Conn, shopId: string, slug: string, exceptId?: string) {
  const existing = await getBySlug(shopId, slug, conn)
  if (existing && existing.id !== exceptId) {
    throw new LandingError('SLUG_TAKEN', `The address /lp/${slug} is already used by another landing page`)
  }
}

// "summer-offer", then "summer-offer-2"… Titles in Bangla have no Latin letters: those start from "offer"
async function freeSlug(conn: Conn, shopId: string, title: string) {
  const base = slugify(title, 'offer').slice(0, 60).replace(/-$/, '')
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${String(n)}`
    if (!(await getBySlug(shopId, slug, conn))) return slug
  }
}

// Products must be this shop's; the template decides how many
async function checkProducts(shopId: string, template: string, refs: LandingProductRef[], conn: Conn) {
  const t = templateById(template)
  if (!t) throw new LandingError('TEMPLATE_NOT_FOUND', `Unknown template "${template}"`)
  const ids = [...new Set(refs.map((r) => r.productId))]
  if (ids.length !== refs.length) throw new LandingError('PRODUCT_COUNT', 'A product is on the page twice')
  if (ids.length < t.products.min || ids.length > t.products.max) {
    throw new LandingError(
      'PRODUCT_COUNT',
      t.products.min === t.products.max
        ? `The "${t.name}" template takes ${String(t.products.min)} product`
        : `The "${t.name}" template takes ${String(t.products.min)} to ${String(t.products.max)} products`,
    )
  }
  const found = await productService.getManyByIds(shopId, ids, conn)
  if (found.length !== ids.length) throw new LandingError('PRODUCT_NOT_FOUND', 'A product was not found in this shop')
  return found
}

const parseDocument = (doc: unknown): LandingDocument => {
  const parsed = landingDocument.safeParse(doc ?? {})
  if (!parsed.success) throw new LandingError('INVALID_DOCUMENT', parsed.error.issues[0]?.message ?? 'Invalid page')
  const ids = parsed.data.sections.map((s) => s.id)
  if (new Set(ids).size !== ids.length) throw new LandingError('INVALID_DOCUMENT', 'Two sections share an id')
  return parsed.data
}

/** A new page from a template: its sections, written for these products */
export async function createFromTemplate(
  shopId: string,
  input: { template: string; products: LandingProductRef[]; title?: string; language?: TemplateLanguage },
  conn: Conn,
) {
  const t = templateById(input.template)
  if (!t) throw new LandingError('TEMPLATE_NOT_FOUND', `Unknown template "${input.template}"`)
  const found = await checkProducts(shopId, input.template, input.products, conn)
  const first = found.find((p) => p.id === input.products[0]!.productId)!
  const [shop] = await conn.select({ language: shops.language }).from(shops).where(eq(shops.id, shopId))
  const language: TemplateLanguage = input.language ?? (shop?.language.startsWith('en') ? 'en' : 'bn')
  const title = input.title?.trim() || first.title
  // A page about several products leads with its own name (the combo, the collection), not the first product's
  const headline = input.products.length > 1 && input.title?.trim() ? input.title.trim() : first.title
  const document = t.build({ language, productTitle: headline })
  return create(shopId, { title, template: t.id, products: input.products, document }, conn)
}

// Plan limit (SoftoChain): the listener of hook `shop.limit` throws when the plan's landing pages are used up
const shopLimit = defineHook<{ shopId: string; resource: 'landingPages'; current: number }, Conn>('shop.limit')

export async function create(shopId: string, raw: LandingPageInput, conn: Conn) {
  const input = landingPageInput.parse(raw)
  await checkProducts(shopId, input.template, input.products, conn)
  const document = input.document ? parseDocument(input.document) : landingDocument.parse({})
  return conn.transaction(async (tx) => {
    await shopLimit.run(tx, { shopId, resource: 'landingPages', current: await tx.$count(landingPages, eq(landingPages.shopId, shopId)) })
    const slug = input.slug ?? (await freeSlug(tx, shopId, input.title))
    if (input.slug) await assertSlugFree(tx, shopId, slug)
    const published = input.published ?? false
    const [row] = await tx
      .insert(landingPages)
      .values({
        shopId,
        slug,
        title: input.title,
        template: input.template,
        status: published ? 'published' : 'draft',
        publishedAt: published ? new Date() : null,
        products: input.products.map((p) => ({ productId: p.productId, highlight: p.highlight ?? null })),
        document,
        seoTitle: input.seo?.title ?? null,
        seoDescription: input.seo?.description ?? null,
        ogImage: input.seo?.image ?? null,
        noindex: input.noindex ?? true,
      })
      .returning()
    return row!
  })
}

export async function update(shopId: string, id: string, raw: LandingPageUpdate, conn: Conn) {
  const input = landingPageUpdate.parse(raw)
  const current = await getOrThrow(shopId, id, conn)
  const template = input.template ?? current.template
  if (input.products !== undefined || input.template !== undefined) {
    await checkProducts(shopId, template, input.products ?? current.products, conn)
  }
  if (input.slug !== undefined && input.slug !== current.slug) await assertSlugFree(conn, shopId, input.slug, id)
  const published = input.published
  const [row] = await conn
    .update(landingPages)
    .set({
      ...(input.title !== undefined && { title: input.title }),
      ...(input.slug !== undefined && { slug: input.slug }),
      ...(input.template !== undefined && { template: input.template }),
      ...(input.products !== undefined && {
        products: input.products.map((p) => ({ productId: p.productId, highlight: p.highlight ?? null })),
      }),
      ...(input.document !== undefined && { document: parseDocument(input.document) }),
      ...(input.seo?.title !== undefined && { seoTitle: input.seo.title }),
      ...(input.seo?.description !== undefined && { seoDescription: input.seo.description }),
      ...(input.seo?.image !== undefined && { ogImage: input.seo.image }),
      ...(input.noindex !== undefined && { noindex: input.noindex }),
      ...(published !== undefined && {
        status: published ? ('published' as const) : ('draft' as const),
        publishedAt: published ? (current.publishedAt ?? new Date()) : null,
      }),
      updatedAt: new Date(),
    })
    .where(and(eq(landingPages.shopId, shopId), eq(landingPages.id, id)))
    .returning()
  return row!
}

/** A copy, as a draft, at a new address */
export async function duplicate(shopId: string, id: string, conn: Conn) {
  const src = await getOrThrow(shopId, id, conn)
  return create(
    shopId,
    {
      title: `${src.title} (copy)`,
      template: src.template,
      products: src.products,
      document: parseDocument(src.document),
      seo: { title: src.seoTitle, description: src.seoDescription, image: src.ogImage },
      noindex: src.noindex,
    },
    conn,
  )
}

export async function remove(shopId: string, id: string, conn: Conn) {
  const rows = await conn
    .delete(landingPages)
    .where(and(eq(landingPages.shopId, shopId), eq(landingPages.id, id)))
    .returning({ id: landingPages.id })
  if (rows.length === 0) throw new LandingError('PAGE_NOT_FOUND', 'Landing page not found')
}

// ── the view a page renders from ──────────────────────────────────────────────────────────────────────────────────────

export interface LandingVariantView {
  id: string
  title: string
  priceCents: number
  compareAtPriceCents: number | null
  available: boolean
  /** Units in stock when the shop tracks it and it's low (≤ 10), for "Only 3 left"; null otherwise */
  lowStock: number | null
  imageUrl: string | null
  options: Record<string, string>
}

export interface LandingProductView {
  id: string
  title: string
  highlight: string | null
  descriptionHtml: string
  images: { url: string; alt: string }[]
  /** Options with more than one value (size, colour); a single-variant product has none */
  options: { name: string; values: string[] }[]
  variants: LandingVariantView[]
  /** The first available variant: what the page preselects */
  defaultVariantId: string | null
  priceCents: number
  compareAtPriceCents: number | null
  available: boolean
}

export interface LandingView {
  page: Pick<
    LandingPage,
    'id' | 'slug' | 'title' | 'template' | 'status' | 'seoTitle' | 'seoDescription' | 'ogImage' | 'noindex'
  >
  document: LandingDocument
  shop: { id: string; name: string; logo: string | null; currency: string; storefrontUrl: string | null }
  products: LandingProductView[]
  shipping: { id: string; title: string; priceCents: number; freeAboveCents: number | null }[]
  payments: { id: string; name: string; offsite: boolean }[]
}

const LOW_STOCK = 10

function productView(p: ProductWithDetails, highlight: string | null): LandingProductView {
  const variants: LandingVariantView[] = p.variants.map((v) => ({
    id: v.id,
    title: v.title,
    priceCents: v.priceCents,
    compareAtPriceCents: v.compareAtPriceCents && v.compareAtPriceCents > v.priceCents ? v.compareAtPriceCents : null,
    available: v.available,
    lowStock:
      v.available && v.inventoryQuantity != null && v.inventoryQuantity > 0 && v.inventoryQuantity <= LOW_STOCK
        ? v.inventoryQuantity
        : null,
    imageUrl: v.imageUrl ?? null,
    options: v.options,
  }))
  const first = variants.find((v) => v.available) ?? variants[0] ?? null
  return {
    id: p.id,
    title: p.title,
    highlight,
    descriptionHtml: p.descriptionHtml
      ? sanitizeHtml(p.descriptionHtml)
      : p.description
        ? p.description
            .replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`)
            .split(/\n{2,}/)
            .map((par) => `<p>${par.trim().replace(/\n/g, '<br>')}</p>`)
            .join('')
        : '',
    images: p.images.map((i) => ({ url: i.url, alt: i.alt ?? p.title })),
    options: p.options.filter((o) => o.values.length > 1).map((o) => ({ name: o.name, values: o.values })),
    variants,
    defaultVariantId: first?.id ?? null,
    priceCents: first?.priceCents ?? 0,
    compareAtPriceCents: first?.compareAtPriceCents ?? null,
    available: variants.some((v) => v.available),
  }
}

/**
 * Everything the page needs, read now: products in page order (only active ones, unless `preview`), shipping rates and
 * payment methods. `preview` (the admin) also shows draft products, so a page can be built before the product goes live.
 */
export async function buildView(page: LandingPage, conn: Conn, opts: { preview?: boolean } = {}): Promise<LandingView> {
  const ids = page.products.map((p) => p.productId)
  const [shop] = await conn
    .select({
      id: shops.id,
      name: shops.name,
      logo: shops.logo,
      currency: shops.currency,
      storefrontUrl: shops.storefrontUrl,
    })
    .from(shops)
    .where(eq(shops.id, page.shopId))
  const rows = (await productService.getManyByIds(page.shopId, ids, conn)).filter(
    (r) => opts.preview || r.status === 'active',
  )
  const details = await productService.withDetails(rows, conn)
  const byId = new Map(details.map((d) => [d.id, d]))
  const products = page.products.flatMap((ref) => {
    const d = byId.get(ref.productId)
    return d ? [productView(d, ref.highlight ?? null)] : []
  })
  const options = await checkoutService.options(page.shopId, 0, conn)
  return {
    page: {
      id: page.id,
      slug: page.slug,
      title: page.title,
      template: page.template,
      status: page.status,
      seoTitle: page.seoTitle,
      seoDescription: page.seoDescription,
      ogImage: page.ogImage,
      noindex: page.noindex,
    },
    document: landingDocument.parse(page.document ?? {}),
    shop: shop!,
    products,
    shipping: options.shippingRates.map((r) => ({
      id: r.id,
      title: r.title,
      priceCents: r.priceCents,
      freeAboveCents: r.freeAboveCents,
    })),
    payments: options.paymentMethods.map((m) => ({ id: m.id, name: m.name, offsite: m.offsite })),
  }
}
