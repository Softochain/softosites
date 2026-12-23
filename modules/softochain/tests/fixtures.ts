// Shared by the softochain tests: the embedded database, multi-shop mode and a signed-request helper. The environment is
// read when the modules first load, so a test imports this file before anything else (`await import('./fixtures')`).
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
process.env.TENANCY_MODE = 'multi'
process.env.ROOT_DOMAIN = 'sites.example.test'
process.env.APP_URL = 'https://app.example.test'
process.env.SOFTOCHAIN_SHARED_SECRET = 'test-shared-secret-0123456789abcdef'
process.env.SOFTOCHAIN_SERVER_IP = '203.0.113.10'
process.env.SOFTOCHAIN_SWEEPER = 'off'
process.env.SOFTOCHAIN_SITE_BUILD = 'off'
delete process.env.STOREFRONT_URL
delete process.env.TLS_ASK_TOKEN
delete process.env.SOFTOCHAIN_PLAN_LIMITS

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { shops, user } = await import('@shopnex/core/schema')
const { like, or } = await import('drizzle-orm')

export { db, prepareDatabase }
export const SECRET = process.env.SOFTOCHAIN_SHARED_SECRET

let n = 0
export const unique = () => `${Date.now().toString(36)}${(++n).toString(36)}`

/** Removes what the tests made: the shops (everything shop-scoped cascades) and the users created for owners */
export async function cleanup() {
  await db.delete(shops).where(or(like(shops.slug, 'p9%'), like(shops.slug, 't-%'), like(shops.slug, 'rong%'), like(shops.slug, 'keep%'), like(shops.slug, 'plain%')))
  await db.delete(user).where(like(user.email, '%@sc-test.example'))
}

export const owner = (label = unique()) => ({ ref: `fb_client_${label}`, email: `${label}@sc-test.example`, name: `Owner ${label}` })
