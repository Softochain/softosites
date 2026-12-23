// The admin product routes over HTTP: the fixed paths (export, import, bulk) must not be taken for /admin/products/{id}.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import * as fx from './fixtures'

// @orpc/openapi is the API module's dependency, so it is resolved from there
const { createRequire } = await import('node:module')
const { pathToFileURL } = await import('node:url')
const fetchEntry = createRequire(new URL('../../api/package.json', import.meta.url)).resolve('@orpc/openapi/fetch')
const { OpenAPIHandler } = await import(pathToFileURL(fetchEntry).href)
const { configureRpc } = await import('@shopnex/rpc')
const { hasScope } = await import('@shopnex/core/scopes')
const { catalogModule } = await import('../src/catalog.module')

before(async () => {
  await fx.prepareDatabase()
  configureRpc({
    session: () => Promise.resolve({ session: { activeOrganizationId: fx.SHOP }, user: { id: 'u1' } } as never),
    adminShop: () => Promise.resolve({ shop: { id: fx.SHOP, storefrontUrl: null } as never, role: 'admin' as const, superAdmin: false }),
    token: () => Promise.resolve(null),
    hasScope,
  })
})
after(fx.cleanup)

const handler = new OpenAPIHandler(catalogModule.router as never, {})
const call = async (method: string, path: string, body?: unknown) => {
  const { matched, response } = await handler.handle(
    new Request(`http://x.test${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { prefix: '/', context: { headers: new Headers() } } as never,
  )
  return { matched, status: response?.status, json: response ? await response.json().catch(() => null) : null }
}

test('GET /admin/products/export reaches the export, not the product by id', async () => {
  const r = await call('GET', '/admin/products/export')
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(typeof (r.json as { csv: string }).csv, 'string')
})
test('PATCH /admin/products/bulk reaches the bulk editor, POST /import the importer', async () => {
  // An empty list is refused by the bulk route's own validation (rows needs 1 or more): proof it was reached
  const bulk = await call('PATCH', '/admin/products/bulk', { rows: [] })
  assert.equal(bulk.status, 400)
  assert.deepEqual((bulk.json as any).data.issues[0].path, ['rows'])
  const imp = await call('POST', '/admin/products/import', { csv: 'Handle\n' })
  assert.notEqual(imp.status, 404, JSON.stringify(imp.json))
  assert.ok(JSON.stringify(imp.json).includes('INVALID_CSV') || imp.status === 200, JSON.stringify(imp.json))
})
test('GET /admin/products/{id} still works with an id', async () => {
  const r = await call('GET', '/admin/products/00000000-0000-4000-8000-000000000000')
  assert.equal(r.status, 404)
})
