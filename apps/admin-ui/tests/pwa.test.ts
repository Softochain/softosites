// The installable admin: the web app manifest (required fields, icons on disk at their stated sizes) and the service
// worker, run in a stand-in worker scope: it never answers or stores the API, server functions or anything but a GET,
// keeps hashed assets, shows the offline page for admin pages without a connection and drops old caches.
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const publicDir = fileURLToPath(new URL('../public/', import.meta.url))
const read = (path: string) => readFileSync(publicDir + path)

type Icon = { src: string; sizes: string; type: string; purpose?: string }
const manifest = JSON.parse(read('manifest.webmanifest').toString('utf8')) as Record<string, unknown> & {
  icons: Icon[]
}

/** Width and height from a PNG's IHDR chunk */
function pngSize(file: Buffer) {
  assert.equal(file.subarray(1, 4).toString('latin1'), 'PNG', 'a PNG file')
  return `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`
}

describe('manifest.webmanifest', () => {
  test('names, start URL, scope, display and colours', () => {
    assert.equal(manifest.name, 'SoftoSites Admin')
    assert.equal(manifest.short_name, 'SoftoSites')
    assert.equal(manifest.start_url, '/admin')
    assert.equal(manifest.scope, '/')
    assert.equal(manifest.display, 'standalone')
    for (const key of ['theme_color', 'background_color']) assert.match(String(manifest[key]), /^#[0-9a-f]{6}$/i, key)
  })

  test('192 and 512 PNG icons and a maskable one, each on disk at the size it claims', () => {
    const sizes = manifest.icons.map((i) => `${i.sizes} ${i.purpose ?? 'any'}`)
    for (const needed of ['192x192 any', '512x512 any']) assert.ok(sizes.includes(needed), needed)
    assert.ok(
      manifest.icons.some((i) => i.purpose?.split(' ').includes('maskable')),
      'a maskable icon',
    )
    for (const icon of manifest.icons) {
      assert.equal(icon.type, 'image/png')
      assert.match(icon.src, /^\/[\w/.-]+\.png$/)
      const path = icon.src.slice(1)
      assert.ok(existsSync(publicDir + path), `${icon.src} exists`)
      assert.equal(pngSize(read(path)), icon.sizes, icon.src)
    }
    assert.equal(pngSize(read('pwa/apple-touch-icon.png')), '180x180')
  })

  test('the offline page the worker falls back to exists', () => {
    assert.match(read('offline.html').toString('utf8'), /offline/i)
  })
})

// A stand-in for the worker's global scope: Cache Storage in memory, a fetch that is online or not
function workerScope() {
  const stores = new Map<string, Map<string, Response>>()
  const fetched: string[] = []
  const state = { online: true }
  const key = (r: Request | string) => (typeof r === 'string' ? new URL(r, 'https://admin.test').href : r.url)
  const store = (name: string) => {
    let s = stores.get(name)
    if (!s) stores.set(name, (s = new Map()))
    return s
  }
  const cacheApi = (name: string) => ({
    match: (r: Request | string) => Promise.resolve(store(name).get(key(r))?.clone()),
    put: (r: Request | string, res: Response) => {
      store(name).set(key(r), res)
      return Promise.resolve()
    },
    addAll: async (requests: (Request | string)[]) => {
      for (const r of requests) store(name).set(key(r), new Response(`shell ${key(r)}`))
    },
    keys: () => Promise.resolve([...store(name).keys()].map((url) => new Request(url))),
    delete: (r: Request | string) => Promise.resolve(store(name).delete(key(r))),
  })
  const caches = {
    open: (name: string) => Promise.resolve(cacheApi(name)),
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => Promise.resolve(stores.delete(name)),
    match: (r: Request | string, options?: { cacheName?: string }) =>
      Promise.resolve(options?.cacheName ? store(options.cacheName).get(key(r))?.clone() : undefined),
  }
  const listeners = new Map<string, (event: unknown) => void>()
  const self = {
    location: { origin: 'https://admin.test' },
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  }
  const fetch = (request: Request) => {
    fetched.push(`${request.method} ${new URL(request.url).pathname}`)
    if (!state.online) return Promise.reject(new TypeError('Failed to fetch'))
    // Response.type is 'default' for a constructed Response; the browser gives 'basic' for same-origin answers
    const res = new Response(`network ${request.url}`)
    Object.defineProperty(res, 'type', { value: 'basic' })
    return Promise.resolve(res)
  }
  // In a worker a relative URL is read against its origin
  class WorkerRequest extends Request {
    constructor(input: string | Request, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, self.location.origin) : input, init)
    }
  }
  vm.runInNewContext(read('sw.js').toString('utf8'), {
    self,
    caches,
    fetch,
    Request: WorkerRequest,
    Response,
    URL,
    Promise,
    console,
  })

  async function dispatch(type: string, extra: Record<string, unknown> = {}) {
    let responded: Promise<Response> | undefined
    let waited: Promise<unknown> | undefined
    listeners.get(type)!({
      ...extra,
      respondWith: (p: Promise<Response>) => (responded = p),
      waitUntil: (p: Promise<unknown>) => (waited = p),
    })
    await waited
    return responded
  }
  const request = (path: string, init: RequestInit & { navigate?: boolean } = {}) => {
    const r = new Request(`https://admin.test${path}`, init)
    // Node's Request has no navigate mode; the worker reads request.mode
    if (init.navigate) Object.defineProperty(r, 'mode', { value: 'navigate' })
    return r
  }
  return { stores, fetched, state, dispatch, request }
}

describe('sw.js', () => {
  test('the API, server functions, the checkout and other sites are never answered or stored, whatever the method', async () => {
    const sw = workerScope()
    await sw.dispatch('install')
    const before = JSON.stringify([...sw.stores].map(([name, s]) => [name, [...s.keys()]]))
    for (const r of [
      sw.request('/api/rpc/admin/orders/list'),
      sw.request('/api/v1/admin/orders'),
      sw.request('/api/rpc/admin/orders/create', { method: 'POST', body: '{}' }),
      sw.request('/_serverFn/abc'),
      sw.request('/checkout/abc'),
      sw.request('/api/auth/session', { navigate: true }),
      new Request('https://cdn.example.com/assets/x.js'),
      sw.request('/assets/app-123.js', { method: 'POST', body: 'x' }),
      sw.request('/admin/orders', { method: 'POST', body: 'x' }),
    ]) {
      assert.equal(await sw.dispatch('fetch', { request: r }), undefined, `${r.method} ${r.url} is left alone`)
    }
    assert.equal(JSON.stringify([...sw.stores].map(([name, s]) => [name, [...s.keys()]])), before)
  })

  test('the source never caches /api: it is excluded before any cache is read or written', () => {
    const source = read('sw.js').toString('utf8')
    assert.match(source, /\(api\|_serverFn\|checkout\)/)
    assert.match(source, /request\.method !== 'GET'/)
    // The one place that writes to a cache is cacheFirst, used for /assets and /fonts only
    assert.equal(source.match(/\.put\(/g)?.length, 1)
    assert.equal(source.match(/respondWith\(cacheFirst\(/g)?.length, 1)
    assert.match(source, /if \(isAsset\(url\)\) \{\s+event\.respondWith\(cacheFirst\(request\)\)/)
  })

  test('hashed assets: fetched once, then served from the cache even offline', async () => {
    const sw = workerScope()
    await sw.dispatch('install')
    const first = await sw.dispatch('fetch', { request: sw.request('/assets/app-123.js') })
    assert.match(await first!.text(), /^network/)
    sw.state.online = false
    const second = await sw.dispatch('fetch', { request: sw.request('/assets/app-123.js') })
    assert.match(await second!.text(), /^network/)
    assert.deepEqual(
      sw.fetched.filter((f) => f.includes('/assets/')),
      ['GET /assets/app-123.js'],
    )
  })

  test('admin pages come from the network, never a cache, and offline show the offline page', async () => {
    const sw = workerScope()
    await sw.dispatch('install')
    const online = await sw.dispatch('fetch', { request: sw.request('/admin/orders', { navigate: true }) })
    assert.match(await online!.text(), /^network/)
    assert.ok(![...sw.stores.values()].some((s) => [...s.keys()].some((k) => k.includes('/admin/orders'))))
    sw.state.online = false
    const offline = await sw.dispatch('fetch', { request: sw.request('/admin/orders', { navigate: true }) })
    assert.equal(await offline!.text(), 'shell https://admin.test/offline.html')
    // A storefront page on the same host is not the admin's to answer
    assert.equal(await sw.dispatch('fetch', { request: sw.request('/products/tee', { navigate: true }) }), undefined)
  })

  test('caches are named by version, and activating deletes the admin caches of other versions only', async () => {
    const sw = workerScope()
    sw.stores.set('softosites-admin-assets-v0', new Map())
    sw.stores.set('softosites-admin-shell-v0', new Map())
    sw.stores.set('someone-else', new Map())
    await sw.dispatch('install')
    await sw.dispatch('fetch', { request: sw.request('/assets/a.js') }).then((r) => r?.text())
    await sw.dispatch('activate')
    const names = [...sw.stores.keys()].sort()
    assert.deepEqual(names, ['softosites-admin-assets-v1', 'softosites-admin-shell-v1', 'someone-else'])
  })
})

describe('server.mjs', () => {
  test('serves sw.js and the manifest without letting HTTP caches keep an old one', () => {
    const server = readFileSync(fileURLToPath(new URL('../server.mjs', import.meta.url)), 'utf8')
    for (const path of ['/sw.js', '/manifest.webmanifest']) {
      const block = server.slice(server.indexOf(`app.use('${path}'`))
      assert.ok(server.includes(`app.use('${path}'`), path)
      assert.match(block.slice(0, 300), /'cache-control', 'no-cache'/, path)
    }
    // ...and before the static handler, which would otherwise answer first
    assert.ok(server.indexOf("app.use('/sw.js'") < server.indexOf('serveStatic({'))
  })
})
