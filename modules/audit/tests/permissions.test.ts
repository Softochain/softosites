// Which admin routes a restricted staff member may call, and the gate that refuses the rest. No database: the gate is
// given the member's areas the way the request resolver passes them.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ORPCError } from '@orpc/server'
import type { RouteGateInfo } from '@shopnex/rpc'
import type { Conn } from '@shopnex/db'
import { gatePermissions } from '../src/gate'
import {
  OPEN_ROUTES,
  STAFF_PERMISSIONS,
  areaOfRoute,
  canCallRoute,
  canUsePos,
  effectivePermissions,
  routeAccess,
} from '../src/permissions'

// The gate must not touch the database when it is given the areas: a connection that fails if used proves it
const noDb = new Proxy({}, { get: () => assert.fail('the gate read the database') }) as unknown as Conn

const member = (permissions: readonly string[] | null, path: string[], method = 'POST'): RouteGateInfo => ({
  shopId: 'shop-1',
  path,
  method,
  userId: 'user-1',
  role: 'member',
  viaToken: false,
  superAdmin: false,
  permissions,
})

const refusedFor = (area: string) => (error: unknown) =>
  error instanceof ORPCError &&
  error.code === 'FORBIDDEN' &&
  (error.data as { code?: string; area?: string }).code === 'missing_permission' &&
  (error.data as { area?: string }).area === area

describe('the area of a route', () => {
  test('follows the admin router key, and an unknown key is settings', () => {
    assert.deepEqual(STAFF_PERMISSIONS, ['orders', 'products', 'customers', 'marketing', 'reports', 'settings', 'pos'])
    const cases: [string, string][] = [
      ['orders', 'orders'],
      ['giftCards', 'orders'],
      ['products', 'products'],
      ['collections', 'products'],
      ['customFields', 'products'],
      ['files', 'products'],
      ['storeImport', 'products'],
      ['languages', 'products'],
      ['customers', 'customers'],
      ['discounts', 'marketing'],
      ['menus', 'marketing'],
      ['pages', 'marketing'],
      ['blogPosts', 'marketing'],
      ['landingPages', 'marketing'],
      ['themes', 'marketing'],
      ['visitors', 'marketing'],
      ['automations', 'marketing'],
      ['emailTemplates', 'marketing'],
      ['analytics', 'reports'],
      ['auditLog', 'reports'],
      ['shop', 'settings'],
      ['staff', 'settings'],
      ['domains', 'settings'],
      ['paymentMethods', 'settings'],
      ['shippingRates', 'settings'],
      ['taxRates', 'settings'],
      ['apiTokens', 'settings'],
      ['webhooks', 'settings'],
      ['somethingNew', 'settings'],
    ]
    for (const [key, area] of cases) assert.equal(areaOfRoute(['admin', key, 'x']), area, key)
  })

  test('the routes the admin shell needs are open to everyone; other surfaces are not this gate’s business', () => {
    for (const route of ['features.get', 'shop.get', 'languages.list', 'staff.me', 'ai.run']) {
      const [key, procedure] = route.split('.')
      assert.equal(routeAccess(['admin', key!, procedure!], 'GET'), 'open', route)
    }
    assert.ok(OPEN_ROUTES.has('features'))
    assert.deepEqual(routeAccess(['admin', 'shop', 'update'], 'PATCH'), ['settings'])
    assert.deepEqual(routeAccess(['admin', 'staff', 'list'], 'GET'), ['settings'])
    assert.equal(routeAccess(['storefront', 'cart', 'create']), 'open')
  })

  test('a few reads are shared with the areas whose pages show them; writes are not', () => {
    assert.ok(canCallRoute(['orders'], ['admin', 'products', 'list'], 'GET'))
    assert.ok(!canCallRoute(['orders'], ['admin', 'products', 'update'], 'PATCH'))
    assert.ok(canCallRoute(['customers'], ['admin', 'orders', 'list'], 'GET'))
    assert.ok(!canCallRoute(['customers'], ['admin', 'orders', 'cancel'], 'POST'))
    assert.ok(canCallRoute(['marketing'], ['admin', 'files', 'upload'], 'POST'))
    // A method that is not declared counts as a write (oRPC's default is POST)
    assert.ok(!canCallRoute(['orders'], ['admin', 'products', 'list']))
  })

  test('effective permissions: everything unless a member is restricted', () => {
    assert.deepEqual(effectivePermissions({ role: 'owner', permissions: ['orders'] }), [...STAFF_PERMISSIONS])
    assert.deepEqual(effectivePermissions({ role: 'member', permissions: null }), [...STAFF_PERMISSIONS])
    assert.deepEqual(effectivePermissions({ role: 'member', superAdmin: true, permissions: [] }), [...STAFF_PERMISSIONS])
    assert.deepEqual(effectivePermissions({ role: 'member', permissions: ['reports', 'orders', 'bogus'] }), [
      'orders',
      'reports',
    ])
  })
})

describe('the permissions gate', () => {
  test("a member with ['orders'] can list orders and is refused products.update", async () => {
    await gatePermissions(noDb, member(['orders'], ['admin', 'orders', 'list'], 'GET'))
    await gatePermissions(noDb, member(['orders'], ['admin', 'orders', 'cancel'], 'POST'))
    await assert.rejects(
      gatePermissions(noDb, member(['orders'], ['admin', 'products', 'update'], 'PATCH')),
      refusedFor('products'),
    )
    await assert.rejects(
      gatePermissions(noDb, member(['orders'], ['admin', 'webhooks', 'list'], 'GET')),
      refusedFor('settings'),
    )
  })

  test('null permissions open every area', async () => {
    await gatePermissions(noDb, member(null, ['admin', 'products', 'update'], 'PATCH'))
    await gatePermissions(noDb, member(null, ['admin', 'paymentMethods', 'list'], 'GET'))
  })

  test('an empty list still opens the routes every staff member needs', async () => {
    await gatePermissions(noDb, member([], ['admin', 'features', 'get'], 'GET'))
    await gatePermissions(noDb, member([], ['admin', 'staff', 'me'], 'GET'))
    await assert.rejects(gatePermissions(noDb, member([], ['admin', 'orders', 'list'], 'GET')), refusedFor('orders'))
  })

  test('owners, admins and super admins always pass, whatever list their row has', async () => {
    const path = ['admin', 'products', 'update']
    await gatePermissions(noDb, { ...member(['orders'], path), role: 'owner' })
    await gatePermissions(noDb, { ...member(['orders'], path), role: 'admin' })
    await gatePermissions(noDb, { ...member(['orders'], path), superAdmin: true })
  })

  test('tokens are left to their scopes, and routes outside the admin are not gated', async () => {
    await gatePermissions(noDb, { ...member(['orders'], ['admin', 'products', 'update']), userId: null, role: null, viaToken: true })
    await gatePermissions(noDb, member(['orders'], ['storefront', 'cart', 'create']))
  })
})

describe('the point of sale permission', () => {
  test('owners, admins and unrestricted members may use the POS; restricted members only with the pos area', () => {
    assert.ok(canUsePos({ role: 'owner', permissions: [] }))
    assert.ok(canUsePos({ role: 'admin', permissions: ['orders'] }))
    assert.ok(canUsePos({ role: 'member', permissions: null }))
    assert.ok(canUsePos({ role: 'member', permissions: ['pos'] }))
    assert.ok(!canUsePos({ role: 'member', permissions: ['orders', 'products'] }))
    assert.ok(!canUsePos({ role: 'member', permissions: [] }))
    // Not a member of the shop at all
    assert.ok(!canUsePos({ role: null, permissions: null }))
    assert.ok(canUsePos({ role: null, superAdmin: true, permissions: null }))
  })

  test("the POS core routes are the pos area: a member with only ['pos'] reaches them and nothing else", async () => {
    assert.equal(areaOfRoute(['admin', 'pos', 'createSale']), 'pos')
    assert.ok(canCallRoute(['pos'], ['admin', 'pos', 'createSale'], 'POST'))
    assert.ok(!canCallRoute(['orders'], ['admin', 'pos', 'createSale'], 'POST'))
    assert.ok(!canCallRoute(['pos'], ['admin', 'orders', 'cancel'], 'POST'))
    await assert.rejects(gatePermissions(noDb, member(['orders'], ['admin', 'pos', 'createSale'])), refusedFor('pos'))
    await gatePermissions(noDb, member(['pos'], ['admin', 'pos', 'createSale']))
  })
})
