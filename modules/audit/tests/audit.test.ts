// The audit log and the permissions gate on real admin routes: fake login (no Better Auth), the embedded database. A
// route that writes leaves one row (secrets dropped), a read leaves none, the log filters, and a restricted member is
// refused what their areas do not include, from the moment an owner changes them.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { ORPCError, call } from '@orpc/server'
import { z } from 'zod'

// Set before the modules load: they read these when first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'
delete process.env.TENANCY_MODE

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { eq, inArray } = await import('drizzle-orm')
const { shops, user } = await import('@shopnex/core/schema')
const { shopMembers } = await import('@shopnex/tenancy/schema')
const { staffSecurityEvent } = await import('@shopnex/tenancy')
const { configureRpc, createProcedures } = await import('@shopnex/rpc')
const { auditLog: auditLogTable } = await import('../src/audit.schema')
const { clearPermissionsCache, safeDetails, clientIpOf, DETAILS_MAX } = await import('../src')
// Loading the router registers the gate, the listener and the hooks (as modules/api does at startup)
const { auditLog, staff } = await import('../src/audit.router')

type Role = 'owner' | 'admin' | 'member'
type ShopRow = typeof shops.$inferSelect

// Who the fake login says is calling, and their membership as read from the database (as the real resolver does)
let signedIn: { id: string; email: string } | null = null
let superAdmin = false

configureRpc({
  session: () =>
    Promise.resolve(signedIn && { session: { activeOrganizationId: shop.id }, user: { id: signedIn.id, email: signedIn.email } }),
  adminShop: async (session) => {
    const [row] = await db
      .select({ role: shopMembers.role })
      .from(shopMembers)
      .where(eq(shopMembers.userId, (session as { user: { id: string } }).user.id))
    if (!row && !superAdmin) return null
    return { shop, role: (superAdmin ? 'owner' : row!.role) as Role, superAdmin }
  },
  token: () => Promise.resolve(null),
  hasScope: () => false,
})

// Two routes of a pretend products module: one that writes, one that reads
const { admin } = createProcedures()
const productsUpdate = admin
  .route({ method: 'PATCH', path: '/admin/products/{id}' })
  .input(z.object({ id: z.string() }).passthrough())
  .handler(({ input }) => ({ id: input.id }))
const productsList = admin.route({ method: 'GET', path: '/admin/products' }).handler(() => [])
const ordersList = admin.route({ method: 'GET', path: '/admin/orders' }).handler(() => [])

const run = <T>(procedure: unknown, path: string[], input?: unknown, headers: Record<string, string> = {}) =>
  call(procedure as Parameters<typeof call>[0], input, {
    context: { headers: new Headers(headers) },
    path,
  } as never) as Promise<T>

const missing = (area: string) => (error: unknown) =>
  error instanceof ORPCError && error.code === 'FORBIDDEN' && (error.data as { area?: string }).area === area

let counter = 0
const unique = () => `${Date.now().toString(36)}${(++counter).toString(36)}`
let shop: ShopRow
let owner: typeof user.$inferSelect
const made = { users: [] as string[], shops: [] as string[] }

async function person(name: string, role: Role, permissions: string[] | null = null) {
  const id = `u-${unique()}`
  const [row] = await db.insert(user).values({ id, name, email: `${id}@example.test` }).returning()
  made.users.push(id)
  const [membership] = await db
    .insert(shopMembers)
    .values({ id: `m-${unique()}`, organizationId: shop.id, userId: id, role, permissions })
    .returning()
  return { ...row!, memberId: membership!.id }
}
const as = (who: { id: string; email: string }) => {
  signedIn = { id: who.id, email: who.email }
}
const rows = () => db.select().from(auditLogTable).where(eq(auditLogTable.shopId, shop.id))

before(prepareDatabase)
beforeEach(async () => {
  clearPermissionsCache()
  superAdmin = false
  const id = `s-${unique()}`
  ;[shop] = (await db.insert(shops).values({ id, name: `Shop ${id}`, slug: id }).returning()) as [ShopRow]
  made.shops.push(id)
  owner = await person('Olive Owner', 'owner')
  as(owner)
})
after(async () => {
  if (made.shops.length) await db.delete(shops).where(inArray(shops.id, made.shops))
  if (made.users.length) await db.delete(user).where(inArray(user.id, made.users))
})

describe('the audit log listener', () => {
  test('a route that writes leaves one row: who, what, on which record, from where, without secrets', async () => {
    await run(
      productsUpdate,
      ['admin', 'products', 'update'],
      {
        id: 'prod-1',
        title: 'Red shirt',
        price: 1200,
        published: true,
        tags: ['summer', 'red'],
        password: 'hunter2',
        apiKey: 'sk_live_123',
        webhookSecret: 'whsec_1',
        accessToken: 'tok',
        otpCode: '123456',
        cardNumber: '4242424242424242',
        nested: { anything: 'dropped' },
      },
      { 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'user-agent': 'test' },
    )
    const [row, ...others] = await rows()
    assert.equal(others.length, 0)
    assert.equal(row!.userId, owner.id)
    assert.equal(row!.actorName, 'Olive Owner')
    assert.equal(row!.actorEmail, owner.email)
    assert.equal(row!.actorType, 'staff')
    assert.equal(row!.area, 'products')
    assert.equal(row!.action, 'products.update')
    assert.equal(row!.method, 'PATCH')
    assert.equal(row!.resourceId, 'prod-1')
    assert.equal(row!.ip, '203.0.113.7')
    assert.deepEqual(row!.details, { title: 'Red shirt', price: 1200, published: true, tags: ['summer', 'red'] })
    assert.doesNotMatch(JSON.stringify(row), /hunter2|sk_live|whsec|tok"|123456|4242/)
  })

  test('reads write nothing', async () => {
    await run(productsList, ['admin', 'products', 'list'])
    await run(staff.me, ['admin', 'staff', 'me'])
    await run(auditLog.list, ['admin', 'auditLog', 'list'], {})
    assert.equal((await rows()).length, 0)
  })

  test('a refused or failed request writes nothing', async () => {
    const clerk = await person('Cora Clerk', 'member', ['orders'])
    as(clerk)
    await assert.rejects(run(productsUpdate, ['admin', 'products', 'update'], { id: 'p' }), missing('products'))
    assert.equal((await rows()).length, 0)
  })

  test('a super admin is recorded as one', async () => {
    const support = await db
      .insert(user)
      .values({ id: `u-${unique()}`, name: 'Sam Support', email: `sam-${unique()}@example.test` })
      .returning()
    made.users.push(support[0]!.id)
    superAdmin = true
    as(support[0]!)
    await run(productsUpdate, ['admin', 'products', 'update'], { id: 'p' })
    const [row] = await rows()
    assert.equal(row!.actorType, 'superadmin')
    assert.equal(row!.actorName, 'Sam Support')
  })

  test('details stay small and only keep plain values', () => {
    assert.equal(safeDetails('text'), null)
    assert.equal(safeDetails(['a']), null)
    assert.equal(safeDetails({ id: 'x' }), null)
    const big = safeDetails(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`field${i}`, 'x'.repeat(150)])))
    assert.ok(JSON.stringify(big).length <= DETAILS_MAX)
    assert.equal(clientIpOf(new Headers({ 'cf-connecting-ip': '198.51.100.1', 'x-real-ip': '10.0.0.2' })), '198.51.100.1')
    assert.equal(clientIpOf(new Headers()), null)
  })

  test("2FA changes of a member's own account are written to every shop they are on", async () => {
    const other = `s-${unique()}`
    await db.insert(shops).values({ id: other, name: 'Other', slug: other })
    made.shops.push(other)
    await db.insert(shopMembers).values({ id: `m-${unique()}`, organizationId: other, userId: owner.id, role: 'admin' })
    await staffSecurityEvent.run(db, {
      userId: owner.id,
      action: 'two_factor.enabled',
      headers: new Headers({ 'x-real-ip': '192.0.2.9' }),
    })
    const written = await db.select().from(auditLogTable).where(eq(auditLogTable.userId, owner.id))
    assert.deepEqual(written.map((r) => r.shopId).sort(), [shop.id, other].sort())
    assert.ok(written.every((r) => r.action === 'account.twoFactor.enable' && r.ip === '192.0.2.9'))
  })
})

describe('staff permissions on the routes', () => {
  test('a member limited to orders can open orders and the shared reads, not products.update', async () => {
    const clerk = await person('Cora Clerk', 'member', ['orders'])
    as(clerk)
    await run(ordersList, ['admin', 'orders', 'list'])
    await run(productsList, ['admin', 'products', 'list']) // an order picks products
    await assert.rejects(run(productsUpdate, ['admin', 'products', 'update'], { id: 'p' }), missing('products'))
    const me = await run<{ permissions: string[]; restricted: boolean; twoFactorEnabled: boolean }>(staff.me, [
      'admin',
      'staff',
      'me',
    ])
    assert.deepEqual(me, { ...me, permissions: ['orders'], restricted: true, twoFactorEnabled: false })
  })

  test('an owner changes them, the change applies at once and is in the log; owners and admins cannot be limited', async () => {
    const clerk = await person('Cora Clerk', 'member', ['orders'])
    const boss = await person('Ada Admin', 'admin')
    as(clerk)
    await assert.rejects(run(productsUpdate, ['admin', 'products', 'update'], { id: 'p' }), missing('products'))

    as(owner)
    const updated = await run<{ permissions: string[] | null }>(
      staff.updatePermissions,
      ['admin', 'staff', 'updatePermissions'],
      { id: clerk.memberId, permissions: ['products', 'orders', 'products'] },
    )
    assert.deepEqual(updated.permissions?.slice().sort(), ['orders', 'products'])
    await assert.rejects(
      run(staff.updatePermissions, ['admin', 'staff', 'updatePermissions'], { id: boss.memberId, permissions: ['orders'] }),
      (e: unknown) => e instanceof ORPCError && e.code === 'FORBIDDEN',
    )

    // The cached list was dropped: the new areas apply to the next request
    as(clerk)
    await run(productsUpdate, ['admin', 'products', 'update'], { id: 'p' })

    const log = await rows()
    const change = log.find((r) => r.action === 'staff.updatePermissions')
    assert.equal(change?.resourceId, clerk.memberId)
    assert.equal(change?.area, 'settings')
    assert.equal(change?.method, 'PUT')
    assert.equal(change?.userId, owner.id)

    // A member cannot change anyone's areas (owners and admins only)
    await assert.rejects(
      run(staff.updatePermissions, ['admin', 'staff', 'updatePermissions'], { id: clerk.memberId, permissions: null }),
      (e: unknown) => e instanceof ORPCError && e.code === 'FORBIDDEN',
    )
  })

  test('null gives a member everything again', async () => {
    const clerk = await person('Cora Clerk', 'member', ['orders'])
    await run(staff.updatePermissions, ['admin', 'staff', 'updatePermissions'], { id: clerk.memberId, permissions: null })
    as(clerk)
    await run(productsUpdate, ['admin', 'products', 'update'], { id: 'p' })
    const me = await run<{ restricted: boolean; permissions: string[] }>(staff.me, ['admin', 'staff', 'me'])
    assert.equal(me.restricted, false)
    assert.equal(me.permissions.length, 7)
    assert.ok(me.permissions.includes('pos'))
  })
})

describe('the audit log page', () => {
  test('newest first, filtered by person, area, action text and dates, paged; members cannot open it', async () => {
    const clerk = await person('Cora Clerk', 'member', null)
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000)
    const entry = (patch: Partial<typeof auditLogTable.$inferInsert>) => ({
      shopId: shop.id,
      userId: owner.id,
      actorName: 'Olive Owner',
      actorEmail: owner.email,
      area: 'products',
      action: 'products.update',
      method: 'PATCH',
      ...patch,
    })
    await db.insert(auditLogTable).values([
      entry({ createdAt: at(50) }),
      entry({ action: 'orders.cancel', area: 'orders', createdAt: at(40) }),
      entry({ userId: clerk.id, actorName: 'Cora Clerk', action: 'orders.fulfill', area: 'orders', createdAt: at(30) }),
      entry({ action: 'discounts.create', area: 'marketing', createdAt: at(20) }),
      entry({ action: 'products_x.update', area: 'products', createdAt: at(10) }),
    ])
    type Page = { items: { action: string; userId: string | null }[]; total: number; actors: { userId: string }[] }
    const list = (input: Record<string, unknown>) => run<Page>(auditLog.list, ['admin', 'auditLog', 'list'], input)

    const all = await list({})
    assert.equal(all.total, 5)
    assert.deepEqual(all.items.map((i) => i.action), [
      'products_x.update',
      'discounts.create',
      'orders.fulfill',
      'orders.cancel',
      'products.update',
    ])
    assert.deepEqual(all.actors.map((a) => a.userId).sort(), [owner.id, clerk.id].sort())

    assert.deepEqual((await list({ userId: clerk.id })).items.map((i) => i.action), ['orders.fulfill'])
    assert.equal((await list({ area: 'orders' })).total, 2)
    assert.deepEqual((await list({ action: 'CANCEL' })).items.map((i) => i.action), ['orders.cancel'])
    // The action text is matched literally: _ is not a wildcard
    assert.deepEqual((await list({ action: 'products_' })).items.map((i) => i.action), ['products_x.update'])
    const window = await list({ from: at(45).toISOString(), to: at(25).toISOString() })
    assert.deepEqual(window.items.map((i) => i.action), ['orders.fulfill', 'orders.cancel'])
    const page2 = await list({ limit: 2, offset: 2 })
    assert.equal(page2.total, 5)
    assert.deepEqual(page2.items.map((i) => i.action), ['orders.fulfill', 'orders.cancel'])

    as(clerk)
    await assert.rejects(list({}), (e: unknown) => e instanceof ORPCError && e.code === 'FORBIDDEN')
  })
})
