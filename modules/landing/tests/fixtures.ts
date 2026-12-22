// What the landing tests share: the embedded database, products on the Online Store, a shipping rate and a manual
// payment method, cleaned up afterwards. Importing this file picks the database, so it must come first.
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET ??= 'landing-test-secret-0123456789-abcdefghij'
process.env.APP_URL = 'http://localhost:3000'
delete process.env.TENANCY_MODE

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
// These tests delete rows: never against a real database
requireEmbeddedDatabase()
const { eq, inArray } = await import('drizzle-orm')
const { shops } = await import('@shopnex/core/schema')
const { productService } = await import('@shopnex/catalog')
const { products } = await import('@shopnex/catalog/schema')
const { orders } = await import('@shopnex/orders/schema')
const { carts, shippingRates } = await import('@shopnex/cart/schema')
const { paymentMethodService } = await import('@shopnex/payments')
const { paymentMethods } = await import('@shopnex/payments/schema')
const { resolveStorefrontShop } = await import('@shopnex/tenancy')
const { landingPages, landingOrders } = await import('../src/landing.schema')
const landing = await import('../src')

export { db, prepareDatabase, eq, landing, landingPages, landingOrders, orders }
export const SHOP = 'default'
export const OTHER_SHOP = 'landing-other-shop'

let counter = 0
export const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`
const made = { methods: [] as string[] }

/** The default shop exists and has its Online Store; this is its channel */
export async function storefront() {
  const resolved = await resolveStorefrontShop(new Headers())
  if (!resolved.ok) throw new Error(`no storefront: ${resolved.reason}`)
  return resolved
}

export async function otherShop() {
  await db.insert(shops).values({ id: OTHER_SHOP, name: 'Other', slug: OTHER_SHOP }).onConflictDoNothing()
}

export async function product(patch: Record<string, unknown> = {}, shopId = SHOP) {
  const price = patch.variants ? {} : { priceCents: 125000 }
  return productService.create(shopId, { title: 'Demo Panjabi', ...price, ...patch } as never, db)
}

export async function manualMethod(name = 'Cash on delivery') {
  const row = await paymentMethodService.create(
    SHOP,
    { name, active: true, additionalDetails: null, instructions: 'Pay the rider' },
    db,
  )
  made.methods.push(row.id)
  return row
}

export async function shippingRate(patch: Partial<typeof shippingRates.$inferInsert> = {}) {
  const [row] = await db
    .insert(shippingRates)
    .values({ shopId: SHOP, name: 'Inside Dhaka', priceCents: 6000, ...patch })
    .returning()
  return row!
}

export const buyer = (variantId: string, patch: Record<string, unknown> = {}) => ({
  name: 'Demo Buyer',
  phone: '01712345678',
  address: 'House 1, Road 2, Dhanmondi, Dhaka',
  lines: [{ variantId, quantity: 1 }],
  eventId: `evt_${unique()}`,
  attribution: { utmSource: 'facebook', utmCampaign: 'eid-sale', fbclid: 'IwAR-demo' },
  ...patch,
})

export async function cleanup() {
  const shopIds = [SHOP, OTHER_SHOP]
  await db.delete(landingOrders).where(inArray(landingOrders.shopId, shopIds))
  await db.delete(landingPages).where(inArray(landingPages.shopId, shopIds))
  await db.delete(carts).where(inArray(carts.shopId, shopIds))
  await db.delete(orders).where(inArray(orders.shopId, shopIds))
  await db.delete(shippingRates).where(inArray(shippingRates.shopId, shopIds))
  if (made.methods.length) await db.delete(paymentMethods).where(inArray(paymentMethods.id, made.methods))
  await db.delete(products).where(inArray(products.shopId, shopIds))
  made.methods.length = 0
}
