// Automatic collections: a collection with rules holds exactly the products matching them. The matcher is pure; the
// sync functions keep `product_collections` in step with it whenever a product (or its variants) or the rules change.
// Business logic only. Imports the schema, never products.ts or collections.ts, so those can call it.
import { and, asc, eq, inArray, isNotNull, max } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import {
  collections,
  productCollections,
  productVariants,
  products,
  RULE_FIELDS,
  RULE_OPERATORS,
  type CollectionRules,
  type RuleField,
  type RuleOperator,
} from './catalog.schema'
import { CatalogError } from './catalog.errors'

/** What the rules can look at for one product */
export type ProductFacts = {
  title: string
  tags: string[]
  vendor: string
  type: string
  status: string
  /** Variant prices, cents */
  prices: number[]
  /** Variants priced under their compare-at price are on sale */
  compareAt: number[]
  /** Units on hand of the tracked variants; null when a variant isn't tracked (always in stock) */
  stock: number | null
}

const NUMERIC: RuleField[] = ['price', 'compare_at_price', 'stock']

export function validateRules(rules: CollectionRules): CollectionRules {
  if (rules.match !== 'all' && rules.match !== 'any') throw new CatalogError('INVALID_RULES', 'match must be "all" or "any"')
  if (!rules.conditions.length) throw new CatalogError('INVALID_RULES', 'An automatic collection needs at least one condition')
  for (const c of rules.conditions) {
    if (!RULE_FIELDS.includes(c.field)) throw new CatalogError('INVALID_RULES', `Unknown rule field "${c.field}"`)
    if (!RULE_OPERATORS.includes(c.operator)) throw new CatalogError('INVALID_RULES', `Unknown rule operator "${c.operator}"`)
    const needsValue = c.operator !== 'is_set' && c.operator !== 'is_not_set'
    if (needsValue && !c.value?.trim()) throw new CatalogError('INVALID_RULES', `"${c.field}" ${c.operator} needs a value`)
    if (NUMERIC.includes(c.field) && needsValue && !Number.isFinite(Number(c.value))) {
      throw new CatalogError('INVALID_RULES', `"${c.field}" compares with a number`)
    }
    if (NUMERIC.includes(c.field) && ['contains', 'not_contains', 'starts_with', 'ends_with'].includes(c.operator)) {
      throw new CatalogError('INVALID_RULES', `"${c.field}" can't use "${c.operator}"`)
    }
  }
  return {
    match: rules.match,
    conditions: rules.conditions.map((c) => ({ field: c.field, operator: c.operator, ...(c.value !== undefined && { value: c.value.trim() }) })),
  }
}

function text(f: RuleField, p: ProductFacts): string[] {
  switch (f) {
    case 'title':
      return [p.title]
    case 'tag':
      return p.tags
    case 'vendor':
      return [p.vendor]
    case 'type':
      return [p.type]
    case 'status':
      return [p.status]
    default:
      return []
  }
}

function numbers(f: RuleField, p: ProductFacts): number[] {
  if (f === 'price') return p.prices
  if (f === 'compare_at_price') return p.compareAt
  if (f === 'stock') return p.stock == null ? [] : [p.stock]
  return []
}

const lower = (s: string) => s.trim().toLowerCase()

/** Whether one condition holds. A product with several values for a field (tags, variant prices) matches when any one does. */
export function matchesCondition(c: CollectionRules['conditions'][number], p: ProductFacts): boolean {
  const op: RuleOperator = c.operator
  const value = c.value ?? ''
  if (NUMERIC.includes(c.field)) {
    const have = numbers(c.field, p)
    if (op === 'is_set') return have.length > 0
    if (op === 'is_not_set') return have.length === 0
    // Prices are typed in the shop currency (30 = 30.00); stock is a plain count
    const n = c.field === 'stock' ? Number(value) : Math.round(Number(value) * 100)
    switch (op) {
      case 'equals':
        return have.some((x) => x === n)
      case 'not_equals':
        return have.length > 0 && have.every((x) => x !== n)
      case 'greater_than':
        return have.some((x) => x > n)
      case 'less_than':
        return have.some((x) => x < n)
      default:
        return false
    }
  }
  const have = text(c.field, p).map(lower).filter(Boolean)
  const want = lower(value)
  switch (op) {
    case 'is_set':
      return have.length > 0
    case 'is_not_set':
      return have.length === 0
    case 'equals':
      return have.some((x) => x === want)
    case 'not_equals':
      return have.every((x) => x !== want)
    case 'contains':
      return have.some((x) => x.includes(want))
    case 'not_contains':
      return have.every((x) => !x.includes(want))
    case 'starts_with':
      return have.some((x) => x.startsWith(want))
    case 'ends_with':
      return have.some((x) => x.endsWith(want))
    default:
      return false
  }
}

export function matchesRules(rules: CollectionRules, p: ProductFacts): boolean {
  const results = rules.conditions.map((c) => matchesCondition(c, p))
  return rules.match === 'all' ? results.every(Boolean) : results.some(Boolean)
}

async function loadFacts(shopId: string, productIds: string[] | null, conn: Conn): Promise<Map<string, ProductFacts>> {
  const productRows = await conn
    .select({
      id: products.id,
      title: products.title,
      tags: products.tags,
      vendor: products.vendor,
      type: products.productType,
      status: products.status,
    })
    .from(products)
    .where(and(eq(products.shopId, shopId), productIds ? inArray(products.id, productIds) : undefined))
  if (!productRows.length) return new Map()
  const variantRows = await conn
    .select({
      productId: productVariants.productId,
      price: productVariants.priceCents,
      compareAt: productVariants.compareAtPriceCents,
      qty: productVariants.inventoryQuantity,
    })
    .from(productVariants)
    .where(
      and(
        eq(productVariants.shopId, shopId),
        productIds ? inArray(productVariants.productId, productIds) : undefined,
      ),
    )
  const facts = new Map<string, ProductFacts>()
  for (const p of productRows) {
    facts.set(p.id, { ...p, prices: [], compareAt: [], stock: 0 })
  }
  for (const v of variantRows) {
    const f = facts.get(v.productId)
    if (!f) continue
    f.prices.push(v.price)
    if (v.compareAt != null && v.compareAt > v.price) f.compareAt.push(v.compareAt)
    if (v.qty == null || f.stock == null) f.stock = null
    else f.stock += v.qty
  }
  return facts
}

/** Recomputes who is in one automatic collection (new members go to the end, in product-title order) */
export async function syncCollection(shopId: string, collectionId: string, conn: Conn) {
  const [collection] = await conn
    .select({ id: collections.id, rules: collections.rules })
    .from(collections)
    .where(and(eq(collections.shopId, shopId), eq(collections.id, collectionId)))
  if (!collection?.rules) return { added: 0, removed: 0 }
  const rules = collection.rules
  const facts = await loadFacts(shopId, null, conn)
  const wanted = new Set([...facts].filter(([, f]) => matchesRules(rules, f)).map(([id]) => id))
  const current = await conn
    .select({ productId: productCollections.productId })
    .from(productCollections)
    .where(eq(productCollections.collectionId, collectionId))
  const have = new Set(current.map((c) => c.productId))
  const toRemove = [...have].filter((id) => !wanted.has(id))
  const toAdd = [...wanted].filter((id) => !have.has(id))
  if (toRemove.length) {
    await conn
      .delete(productCollections)
      .where(and(eq(productCollections.collectionId, collectionId), inArray(productCollections.productId, toRemove)))
  }
  if (toAdd.length) {
    const [{ last } = { last: null }] = await conn
      .select({ last: max(productCollections.position) })
      .from(productCollections)
      .where(eq(productCollections.collectionId, collectionId))
    const ordered = toAdd.sort((a, b) => facts.get(a)!.title.localeCompare(facts.get(b)!.title))
    await conn
      .insert(productCollections)
      .values(ordered.map((productId, i) => ({ collectionId, productId, position: (last ?? -1) + 1 + i })))
      .onConflictDoNothing()
  }
  return { added: toAdd.length, removed: toRemove.length }
}

/** After products change: puts them in or out of every automatic collection of the shop */
export async function syncProducts(shopId: string, productIds: string[], conn: Conn) {
  if (!productIds.length) return
  const autos = await conn
    .select({ id: collections.id, rules: collections.rules })
    .from(collections)
    .where(and(eq(collections.shopId, shopId), isNotNull(collections.rules)))
    .orderBy(asc(collections.createdAt))
  if (!autos.length) return
  const facts = await loadFacts(shopId, productIds, conn)
  for (const collection of autos) {
    const rules = collection.rules!
    const inside = (
      await conn
        .select({ productId: productCollections.productId })
        .from(productCollections)
        .where(and(eq(productCollections.collectionId, collection.id), inArray(productCollections.productId, productIds)))
    ).map((r) => r.productId)
    const insideSet = new Set(inside)
    const out = productIds.filter((id) => insideSet.has(id) && !(facts.has(id) && matchesRules(rules, facts.get(id)!)))
    const into = productIds.filter((id) => !insideSet.has(id) && facts.has(id) && matchesRules(rules, facts.get(id)!))
    if (out.length) {
      await conn
        .delete(productCollections)
        .where(and(eq(productCollections.collectionId, collection.id), inArray(productCollections.productId, out)))
    }
    if (into.length) {
      const [{ last } = { last: null }] = await conn
        .select({ last: max(productCollections.position) })
        .from(productCollections)
        .where(eq(productCollections.collectionId, collection.id))
      await conn
        .insert(productCollections)
        .values(into.map((productId, i) => ({ collectionId: collection.id, productId, position: (last ?? -1) + 1 + i })))
        .onConflictDoNothing()
    }
  }
}

/** Whether a collection is automatic (its members can't be added or removed by hand) */
export async function isAutomatic(shopId: string, collectionId: string, conn: Conn) {
  const [row] = await conn
    .select({ rules: collections.rules })
    .from(collections)
    .where(and(eq(collections.shopId, shopId), eq(collections.id, collectionId)))
  return row?.rules != null
}
