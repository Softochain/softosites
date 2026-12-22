// Export and import of products as a Shopify-format CSV (see csv.ts for the format).
// Import matches products by handle (the slug): a known handle is updated, a new one is created. Variants are matched by
// their option combination, so their ids (which carts and orders refer to) survive a re-import. Each product is saved on
// its own: a bad product is reported and the rest still import.
import { asc, eq } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { CatalogError } from './catalog.errors'
import { products } from './catalog.schema'
import { parseProducts, toCsv, type ImportProblem, type ParsedProduct } from './csv'
import * as productService from './products'

const BATCH = 200

export async function exportCsv(shopId: string, conn: Conn, opts: { status?: 'draft' | 'active' | 'archived' } = {}) {
  const out: productService.ProductWithDetails[] = []
  for (let offset = 0; ; offset += BATCH) {
    const rows = await conn
      .select()
      .from(products)
      .where(eq(products.shopId, shopId))
      .orderBy(asc(products.createdAt), asc(products.id))
      .limit(BATCH)
      .offset(offset)
    if (!rows.length) break
    out.push(...(await productService.withDetails(rows, conn)).filter((p) => !opts.status || p.status === opts.status))
    if (rows.length < BATCH) break
  }
  return toCsv(out)
}

export type ImportResult = { created: number; updated: number; problems: ImportProblem[] }

const variantInputs = (p: ParsedProduct) =>
  p.variants.map((v) => ({
    ...(p.options.length && { options: v.options }),
    sku: v.sku,
    priceCents: v.priceCents,
    compareAtPriceCents: v.compareAtPriceCents,
    inventoryQuantity: v.inventoryQuantity,
    inventoryPolicy: v.inventoryPolicy,
    barcode: v.barcode,
    weightGrams: v.weightGrams,
    imageUrl: v.imageUrl,
  }))

export async function importCsv(shopId: string, text: string, conn: Conn): Promise<ImportResult> {
  const parsed = parseProducts(text)
  if (parsed.missingColumns.length) {
    throw new CatalogError('INVALID_CSV', `The file has no ${parsed.missingColumns.join(', ')} column`)
  }
  const result: ImportResult = { created: 0, updated: 0, problems: [...parsed.problems] }
  for (const p of parsed.products) {
    try {
      await conn.transaction(async (tx) => {
        const content = {
          title: p.title,
          status: p.status,
          descriptionHtml: p.descriptionHtml,
          vendor: p.vendor,
          productType: p.productType,
          tags: p.tags,
          isGiftCard: p.isGiftCard,
          seo: p.seo,
          images: p.images.map((i) => ({ url: i.url, alt: i.alt })),
        }
        const existing = await productService.getBySlug(shopId, p.handle, tx)
        if (existing) {
          await productService.update(shopId, existing.id, content, tx)
          await productService.setVariants(shopId, existing.id, { options: p.options, variants: variantInputs(p) }, tx)
          result.updated++
        } else {
          await productService.create(
            shopId,
            { ...content, slug: p.handle, options: p.options, variants: variantInputs(p) },
            tx,
          )
          result.created++
        }
      })
    } catch (e) {
      // The counters are bumped last, so a product that failed was never counted
      result.problems.push({ line: p.line, handle: p.handle, message: e instanceof Error ? e.message : String(e) })
    }
  }
  return result
}
