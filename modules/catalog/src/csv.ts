// Shopify-compatible product CSV: one row per variant, the product's fields on its first row, extra images on rows of their own.
// Pure (no database): `toCsv` turns products into text, `parseProducts` turns text into product inputs plus per-row problems.
// Money is written as decimal units with two places ("12.50"); the shop's currency is assumed to have two minor-unit digits.
import type { ProductWithDetails } from './products'
import type { InventoryPolicy, ProductStatus } from './catalog.schema'

export const SHOPIFY_COLUMNS = [
  'Handle',
  'Title',
  'Body (HTML)',
  'Vendor',
  'Product Category',
  'Type',
  'Tags',
  'Published',
  'Option1 Name',
  'Option1 Value',
  'Option2 Name',
  'Option2 Value',
  'Option3 Name',
  'Option3 Value',
  'Variant SKU',
  'Variant Grams',
  'Variant Inventory Tracker',
  'Variant Inventory Qty',
  'Variant Inventory Policy',
  'Variant Fulfillment Service',
  'Variant Price',
  'Variant Compare At Price',
  'Variant Requires Shipping',
  'Variant Taxable',
  'Variant Barcode',
  'Image Src',
  'Image Position',
  'Image Alt Text',
  'Gift Card',
  'SEO Title',
  'SEO Description',
  'Variant Image',
  'Variant Weight Unit',
  'Status',
] as const

// ---- CSV text ----

/** RFC 4180: quoted fields with "" escapes, newlines inside quotes, CRLF or LF rows, optional BOM. Blank lines are skipped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let started = false
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const endRow = () => {
    row.push(field)
    if (row.length > 1 || row[0] !== '') rows.push(row)
    row = []
    field = ''
    started = false
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"' && !started) {
      quoted = true
      started = true
    } else if (c === ',') {
      row.push(field)
      field = ''
      started = false
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      endRow()
    } else {
      field += c
      started = true
    }
  }
  if (quoted) throw new Error('A quoted value is never closed')
  if (field !== '' || row.length) endRow()
  return rows
}

const quote = (v: string) => (/[",\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v)
export const serializeCsv = (rows: string[][]) => rows.map((r) => r.map(quote).join(',')).join('\n') + '\n'

// ---- money ----

export const centsToDecimal = (cents: number) => {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** "12.5", "1,299.00" and "12" are accepted; null when it isn't a price */
export function decimalToCents(text: string): number | null {
  const t = text.trim().replace(/,/g, '')
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}

// ---- export ----

const bool = (b: boolean) => (b ? 'TRUE' : 'FALSE')

export function toCsv(list: ProductWithDetails[]): string {
  const out: string[][] = [[...SHOPIFY_COLUMNS]]
  const col = (name: (typeof SHOPIFY_COLUMNS)[number]) => SHOPIFY_COLUMNS.indexOf(name)
  const blank = () => SHOPIFY_COLUMNS.map(() => '')
  for (const p of list) {
    const rowsForProduct = Math.max(p.variants.length, p.images.length, 1)
    for (let i = 0; i < rowsForProduct; i++) {
      const r = blank()
      const set = (name: (typeof SHOPIFY_COLUMNS)[number], v: string) => (r[col(name)] = v)
      set('Handle', p.slug)
      if (i === 0) {
        set('Title', p.title)
        set('Body (HTML)', p.descriptionHtml ?? p.description ?? '')
        set('Vendor', p.vendor)
        set('Type', p.productType)
        set('Tags', p.tags.join(', '))
        set('Published', bool(p.status === 'active'))
        set('Gift Card', bool(p.isGiftCard))
        set('SEO Title', p.seoTitle ?? '')
        set('SEO Description', p.seoDescription ?? '')
        set('Status', p.status)
      }
      const v = p.variants[i]
      if (v) {
        p.options.forEach((o, n) => {
          if (n > 2) return
          // Shopify repeats option names only on the first row of a product; the values are on every row
          if (i === 0) set(`Option${n + 1} Name` as 'Option1 Name', o.name)
          set(`Option${n + 1} Value` as 'Option1 Value', v.options[o.name] ?? '')
        })
        if (!p.options.length && i === 0) {
          set('Option1 Name', 'Title')
        }
        if (!p.options.length) set('Option1 Value', 'Default Title')
        set('Variant SKU', v.sku ?? '')
        set('Variant Grams', v.weightGrams == null ? '' : String(v.weightGrams))
        set('Variant Inventory Tracker', v.inventoryQuantity == null ? '' : 'shopify')
        set('Variant Inventory Qty', v.inventoryQuantity == null ? '' : String(v.inventoryQuantity))
        set('Variant Inventory Policy', v.inventoryPolicy)
        set('Variant Fulfillment Service', 'manual')
        set('Variant Price', centsToDecimal(v.priceCents))
        set('Variant Compare At Price', v.compareAtPriceCents == null ? '' : centsToDecimal(v.compareAtPriceCents))
        set('Variant Requires Shipping', bool(!p.isGiftCard))
        set('Variant Taxable', 'TRUE')
        set('Variant Barcode', v.barcode ?? '')
        set('Variant Image', v.imageUrl ?? '')
        set('Variant Weight Unit', 'g')
      }
      const img = p.images[i]
      if (img) {
        set('Image Src', img.url)
        set('Image Position', String(i + 1))
        set('Image Alt Text', img.alt ?? '')
      }
      out.push(r)
    }
  }
  return serializeCsv(out)
}

// ---- import ----

export type ParsedProduct = {
  handle: string
  title: string
  status: ProductStatus
  descriptionHtml: string | null
  vendor: string
  productType: string
  tags: string[]
  isGiftCard: boolean
  seo: { title: string | null; description: string | null }
  options: { name: string; values: string[] }[]
  variants: {
    options: Record<string, string>
    sku: string | null
    priceCents: number
    compareAtPriceCents: number | null
    inventoryQuantity: number | null
    inventoryPolicy: InventoryPolicy
    barcode: string | null
    weightGrams: number | null
    imageUrl: string | null
  }[]
  images: { url: string; alt: string | null; position?: number }[]
  /** First CSV line of the product, for messages */
  line: number
}

export type ImportProblem = { line: number; handle: string | null; message: string }

const truthy = (t: string) => ['true', 'yes', '1'].includes(t.trim().toLowerCase())

export function parseProducts(text: string): { products: ParsedProduct[]; problems: ImportProblem[]; missingColumns: string[] } {
  let rows: string[][]
  try {
    rows = parseCsv(text)
  } catch (e) {
    return { products: [], problems: [{ line: 1, handle: null, message: (e as Error).message }], missingColumns: [] }
  }
  const header = rows[0]?.map((h) => h.trim()) ?? []
  // Column names are matched ignoring case, so exports from other tools work too
  const index = new Map(header.map((h, i) => [h.toLowerCase(), i]))
  const missingColumns = ['Handle', 'Title', 'Variant Price'].filter((c) => !index.has(c.toLowerCase()))
  if (missingColumns.length) return { products: [], problems: [], missingColumns }
  const get = (r: string[], name: string) => (r[index.get(name.toLowerCase()) ?? -1] ?? '').trim()

  const problems: ImportProblem[] = []
  const byHandle = new Map<string, ParsedProduct>()
  // Which Option<N> columns hold which option, as named on the product's first row
  const optionSlots = new Map<string, { name: string; slot: number }[]>()
  for (const [n, r] of rows.slice(1).entries()) {
    const line = n + 2
    const handle = get(r, 'Handle').toLowerCase()
    if (!handle) {
      problems.push({ line, handle: null, message: 'Handle is empty' })
      continue
    }
    let p = byHandle.get(handle)
    if (!p) {
      const title = get(r, 'Title')
      if (!title) {
        problems.push({ line, handle, message: 'The first row of a product needs a Title' })
        continue
      }
      const statusText = get(r, 'Status').toLowerCase()
      const published = get(r, 'Published')
      const status: ProductStatus =
        statusText === 'active' || statusText === 'draft' || statusText === 'archived'
          ? statusText
          : published && !truthy(published)
            ? 'draft'
            : 'active'
      p = {
        handle,
        title,
        status,
        descriptionHtml: get(r, 'Body (HTML)') || null,
        vendor: get(r, 'Vendor'),
        productType: get(r, 'Type'),
        tags: get(r, 'Tags')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        isGiftCard: truthy(get(r, 'Gift Card')),
        seo: { title: get(r, 'SEO Title') || null, description: get(r, 'SEO Description') || null },
        options: [],
        variants: [],
        images: [],
        line,
      }
      byHandle.set(handle, p)
      optionSlots.set(
        handle,
        [1, 2, 3]
          .map((slot) => ({ name: get(r, `Option${slot} Name`), slot }))
          .filter((o) => o.name && o.name.toLowerCase() !== 'title'),
      )
    }
    const slots = optionSlots.get(handle)!

    const image = get(r, 'Image Src')
    if (image) {
      const position = Number(get(r, 'Image Position'))
      p.images.push({ url: image, alt: get(r, 'Image Alt Text') || null, position: Number.isFinite(position) && position > 0 ? position : p.images.length + 1 })
    }

    const priceText = get(r, 'Variant Price')
    const hasVariantData = priceText !== '' || get(r, 'Variant SKU') !== '' || [1, 2, 3].some((k) => get(r, `Option${k} Value`) !== '')
    if (!hasVariantData) continue // an extra image row

    const priceCents = decimalToCents(priceText)
    if (priceCents == null || priceCents < 0) {
      problems.push({ line, handle, message: `Variant Price "${priceText}" is not a price` })
      continue
    }
    const compareText = get(r, 'Variant Compare At Price')
    const compare = compareText ? decimalToCents(compareText) : null
    if (compareText && compare == null) {
      problems.push({ line, handle, message: `Variant Compare At Price "${compareText}" is not a price` })
      continue
    }
    const tracked = get(r, 'Variant Inventory Tracker') !== ''
    const qtyText = get(r, 'Variant Inventory Qty')
    const qty = tracked ? (qtyText === '' ? 0 : Number(qtyText)) : null
    if (qty != null && !Number.isInteger(qty)) {
      problems.push({ line, handle, message: `Variant Inventory Qty "${qtyText}" is not a whole number` })
      continue
    }
    const policy = get(r, 'Variant Inventory Policy').toLowerCase() === 'continue' ? 'continue' : 'deny'
    const gramsText = get(r, 'Variant Grams')
    const grams = gramsText === '' ? null : Number(gramsText)
    if (grams != null && (!Number.isFinite(grams) || grams < 0)) {
      problems.push({ line, handle, message: `Variant Grams "${gramsText}" is not a weight` })
      continue
    }
    const options: Record<string, string> = {}
    for (const { name, slot } of slots) {
      const value = get(r, `Option${slot} Value`)
      if (value) options[name] = value
    }
    p.variants.push({
      options,
      sku: get(r, 'Variant SKU') || null,
      priceCents,
      compareAtPriceCents: compare,
      inventoryQuantity: qty,
      inventoryPolicy: policy,
      barcode: get(r, 'Variant Barcode').replace(/^'/, '') || null,
      weightGrams: grams == null ? null : Math.round(grams),
      imageUrl: get(r, 'Variant Image') || null,
    })
  }

  const products: ParsedProduct[] = []
  for (const p of byHandle.values()) {
    if (!p.variants.length) {
      // A variant row that was refused already said why
      if (!problems.some((x) => x.handle === p.handle)) {
        problems.push({ line: p.line, handle: p.handle, message: 'No variant (a Variant Price is needed)' })
      }
      continue
    }
    // Options in the order named; values in the order first seen
    const names = optionSlots.get(p.handle)!.map((o) => o.name)
    p.options = names.map((name) => ({
      name,
      values: [...new Set(p.variants.map((v) => v.options[name]).filter((v): v is string => !!v))],
    }))
    const incomplete = p.variants.find((v) => names.some((n) => !v.options[n]))
    if (incomplete) {
      problems.push({ line: p.line, handle: p.handle, message: 'Every variant needs a value for each option' })
      continue
    }
    p.images = p.images
      .map((img, i) => ({ img, i }))
      .sort((a, b) => (a.img.position ?? 0) - (b.img.position ?? 0) || a.i - b.i)
      .map(({ img }) => ({ url: img.url, alt: img.alt }))
    products.push(p)
  }
  return { products, problems, missingColumns: [] }
}
