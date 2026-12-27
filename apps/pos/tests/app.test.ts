// The routes, with ShopNex replaced by stubs: who is asking (shop, staff member), the shop's app storage, and the
// ShopNex POS endpoints (plan, permission, sales, refunds). The database is real (embedded Postgres).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import { Hono, type Context } from 'hono'
import type { ShopnexApp } from '@shopnex/app'
import { buildApp } from '../src/app'
import type { CoreOrder, PosCore } from '../src/core'
import type { Store } from '../src/store'
import { testDatabase } from './db'

const shop = { instance: 'https://shop.example.com', shopId: 'default' }
const ORDER = '22222222-2222-4222-8222-222222222222'
const VARIANT = '33333333-3333-4333-8333-333333333333'

// Each test sets these
let user = 'owner-1'
let entitled = true
let outlets: number | null = null
let staff: Record<string, { allowed: boolean; role: string | null; name: string | null }> = {}
const saved = new Map<string, unknown>()
const calls: { createSale: Record<string, unknown>[]; refund: unknown[]; email: unknown[] } = {
  createSale: [],
  refund: [],
  email: [],
}
let refunds: { id: string; amountCents: number; createdAt: string }[] = []
let smsRequests: { url: string; body: unknown }[] = []

const order = (): CoreOrder => ({
  id: ORDER,
  orderNumber: 1042,
  createdAt: '2026-12-23T08:00:00.000Z',
  currency: 'BDT',
  subtotalCents: 50_000,
  discountCents: 2_000,
  taxCents: 6_261,
  taxesIncluded: true,
  totalCents: 48_000,
  items: [
    { id: 'i1', title: 'Panjabi', variantTitle: 'L / Blue', quantity: 2, unitPriceCents: 25_000, discountCents: 2_000 },
  ],
  customer: { id: 'c1', name: 'Karim', email: 'karim@example.com', phone: '01712345678' },
  refunds,
})

const core: PosCore = {
  plan: async () => ({ entitled, outlets }),
  access: async (id) => staff[id] ?? { allowed: false, role: null, name: null },
  createSale: async (body) => {
    calls.createSale.push(body)
    return { replayed: false, order: order(), changeCents: 2_000, dueCents: 0, stockConflicts: [] }
  },
  refund: async (_id, body) => {
    calls.refund.push(body)
    refunds = [...refunds, { id: `r${refunds.length + 1}`, amountCents: 23_000, createdAt: new Date().toISOString() }]
    // As the real core answers (POST /admin/pos/sales/{id}/refund is declared `.output(orderOutput)`): the plain order row,
    // WITHOUT `refunds`. Only GET /admin/orders/{id} (the order detail) carries them. See modules/orders/tests/router.test.ts.
    const { refunds: _omitted, ...plain } = order()
    return plain as CoreOrder
  },
  order: async () => order(),
  variants: async () => [{ id: VARIANT, title: 'Panjabi' }],
  customers: async () => [],
  daily: async (query) => [{ query }],
  sendEmail: async (body) => {
    calls.email.push(body)
    return { sent: true }
  },
}

const shopnex = {
  routes: new Hono(),
  authenticate: async () => ({
    ...shop,
    userId: user,
    shop: { name: 'Dhaka Fashion', currency: 'BDT' },
    data: {
      get: async (key: string) => saved.get(key) ?? null,
      set: async (key: string, value: unknown) => void saved.set(key, value),
    },
  }),
} as unknown as ShopnexApp

let db: Awaited<ReturnType<typeof testDatabase>>
let store: Store
// A fresh app per test: the minute-long access cache must not carry a test's plan or permission into the next
let app: ReturnType<typeof buildApp>
before(async () => {
  db = await testDatabase()
  store = db.store
})
beforeEach(async () => {
  await db.reset()
  saved.clear()
  user = 'owner-1'
  entitled = true
  outlets = null
  staff = {
    'owner-1': { allowed: true, role: 'owner', name: 'Sohan' },
    'cashier-1': { allowed: true, role: 'staff', name: 'Rahim' },
    'packer-1': { allowed: false, role: 'staff', name: 'Jamal' },
  }
  calls.createSale = []
  calls.refund = []
  calls.email = []
  refunds = []
  smsRequests = []
  app = buildApp({
    shopnex,
    store,
    icon: '<svg/>',
    assets: { cart: '/* cart */', client: '/* client */', css: '/* css */' },
    coreFor: () => core,
    fetchSms: (async (url: string, init: RequestInit) => {
      smsRequests.push({ url, body: JSON.parse(String(init.body)) })
      return new Response('ok')
    }) as unknown as typeof fetch,
  })
})
after(() => db.close())

const post = (path: string, body: unknown = {}) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function openRegister() {
  const register = await store.ensureRegister(shop)
  const res = await post('/api/sessions', { registerId: register.id, openingFloatCents: 100_000 })
  assert.equal(res.status, 200)
  return { register, session: (await res.json()) as { id: string } }
}

const saleBody = (registerId: string, key = 'sale-key-0001', extra: Record<string, unknown> = {}) => ({
  key,
  registerId,
  items: [{ variantId: VARIANT, quantity: 2, discountCents: 2_000 }],
  tenders: [{ method: 'cash', amountCents: 50_000 }],
  ...extra,
})

describe('who may use it', () => {
  test('a plan without POS: the page and the API say so (403 plan_feature)', async () => {
    entitled = false
    const page = await app.request('/')
    assert.equal(page.status, 403)
    assert.match(await page.text(), /plan/i)
    const api = await app.request('/api/state')
    assert.equal(api.status, 403)
    assert.equal(((await api.json()) as { code: string }).code, 'plan_feature')
  })

  test('staff without the pos permission are refused (403 no_permission)', async () => {
    user = 'packer-1'
    assert.equal((await app.request('/')).status, 403)
    const res = await post('/api/sales', saleBody('x'))
    assert.equal(res.status, 403)
    assert.equal(((await res.json()) as { code: string }).code, 'no_permission')
    assert.equal(calls.createSale.length, 0)
  })

  test('a cashier sells, but only owners and admins change settings and registers', async () => {
    user = 'cashier-1'
    const page = await app.request('/')
    assert.equal(page.status, 200)
    assert.match(await page.text(), /pos-config/)
    assert.equal((await post('/api/settings', { taxRatePercent: 5 })).status, 403)
    assert.equal((await post('/api/registers', { name: 'Back door' })).status, 403)
  })

  test('the counter page escapes its config', async () => {
    saved.set('pos_settings', { receiptHeader: '</script><script>alert(1)</script>' })
    const html = await (await app.request('/')).text()
    assert.doesNotMatch(html, /<\/script><script>alert/)
  })
})

describe('selling', () => {
  test('a register must be open, unless the sale was rung up offline', async () => {
    const register = await store.ensureRegister(shop)
    const res = await post('/api/sales', saleBody(register.id))
    assert.equal(res.status, 409)
    assert.equal(((await res.json()) as { code: string }).code, 'no_session')
    const offline = await post(
      '/api/sales',
      saleBody(register.id, 'offline-key-01', { offline: true, soldAt: '2026-12-23T07:00:00.000Z' }),
    )
    assert.equal(offline.status, 200)
    assert.equal(calls.createSale[0]!.offline, true)
    assert.equal(calls.createSale[0]!.soldAt, '2026-12-23T07:00:00.000Z')
  })

  test('a sale goes to ShopNex once, with the shop settings; a replay of its key gets the same answer', async () => {
    saved.set('pos_settings', { taxRatePercent: 15, taxIncluded: true, roundingStepCents: 100 })
    const { register, session } = await openRegister()
    const first = await post('/api/sales', saleBody(register.id))
    assert.equal(first.status, 200)
    const answer = (await first.json()) as {
      replayed: boolean
      changeCents: number
      sale: { sessionId: string; tenders: unknown }
    }
    assert.equal(answer.replayed, false)
    assert.equal(answer.changeCents, 2_000)
    assert.equal(answer.sale.sessionId, session.id)
    // Cash kept is net of the change
    assert.deepEqual(answer.sale.tenders, [{ method: 'cash', amountCents: 48_000, reference: null }])
    const sent = calls.createSale[0]!
    assert.deepEqual(sent.tax, { ratePercent: 15, included: true })
    assert.equal(sent.roundingStepCents, 100)
    assert.equal(sent.register, 'counter-1')
    assert.equal(sent.cashier, 'Sohan')

    const again = await post('/api/sales', saleBody(register.id))
    assert.equal(((await again.json()) as { replayed: boolean }).replayed, true)
    assert.equal(calls.createSale.length, 1, 'nothing sold twice')

    const x = (await (await app.request(`/api/sessions/${session.id}/x`)).json()) as {
      byMethod: { cash: number }
      expectedCashCents: number
    }
    assert.equal(x.byMethod.cash, 48_000)
    assert.equal(x.expectedCashCents, 148_000)
  })

  test('a bad client key is refused before anything is sold', async () => {
    const { register } = await openRegister()
    assert.equal((await post('/api/sales', saleBody(register.id, 'short'))).status, 400)
    assert.equal((await post('/api/sales', saleBody(register.id, 'has space in it'))).status, 400)
    assert.equal(calls.createSale.length, 0)
  })

  test('close the register: Z report with over/short', async () => {
    const { register, session } = await openRegister()
    await post('/api/sales', saleBody(register.id))
    const res = await post(`/api/sessions/${session.id}/close`, { countedCashCents: 147_000 })
    const { report, session: closed } = (await res.json()) as {
      report: { overShortCents: number }
      session: { zNumber: number }
    }
    assert.equal(report.overShortCents, -1_000)
    assert.equal(closed.zNumber, 1)
    assert.equal((await post('/api/sales', saleBody(register.id, 'after-close-1'))).status, 409)
  })
})

describe('returns and receipts', () => {
  test('a return refunds through ShopNex once and comes off the drawer', async () => {
    const { register, session } = await openRegister()
    await post('/api/sales', saleBody(register.id))
    const body = { key: 'return-key-01', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }] }
    const res = await post('/api/returns', body)
    assert.equal(res.status, 200)
    assert.equal(((await res.json()) as { refundedCents: number }).refundedCents, 23_000)
    assert.equal(((await (await post('/api/returns', body)).json()) as { replayed: boolean }).replayed, true)
    assert.equal(calls.refund.length, 1)
    const x = (await (await app.request(`/api/sessions/${session.id}/x`)).json()) as {
      byMethod: { cash: number }
      refundsCents: number
    }
    assert.equal(x.refundsCents, 23_000)
    assert.equal(x.byMethod.cash, 25_000)
  })

  test('only POS sales of this shop can be returned or printed', async () => {
    assert.equal(
      (await post('/api/returns', { key: 'return-key-02', orderId: ORDER, lines: [{ itemId: 'i1', quantity: 1 }] }))
        .status,
      404,
    )
    assert.equal((await app.request(`/api/receipt/${ORDER}`)).status, 404)
    assert.equal((await app.request('/api/orders/not-a-uuid')).status, 404)
  })

  test('the receipt is 80 mm HTML with the header, VAT number, change and footer; it can be emailed and texted', async () => {
    saved.set('pos_settings', {
      receiptHeader: 'Dhanmondi 27, Dhaka',
      receiptFooter: 'No exchange after 7 days',
      taxNumber: 'BIN 000123456',
      smsWebhookUrl: 'https://sms.example.com/send',
    })
    const { register } = await openRegister()
    await post('/api/sales', saleBody(register.id))
    const html = await (await app.request(`/api/receipt/${ORDER}`)).text()
    for (const text of [
      '80mm',
      'Dhaka Fashion',
      'Dhanmondi 27, Dhaka',
      'BIN 000123456',
      '#1042',
      'Panjabi',
      'No exchange after 7 days',
    ]) {
      assert.ok(html.includes(text), `receipt shows ${text}`)
    }
    // Handed over ৳500 cash, ৳20 change
    assert.match(html, /500\.00/)
    assert.match(html, /20\.00/)

    assert.equal((await post(`/api/receipt/${ORDER}/email`, {})).status, 200)
    assert.equal((calls.email[0] as { to: string }).to, 'karim@example.com')
    assert.equal((await post(`/api/receipt/${ORDER}/email`, { to: 'nope' })).status, 400)

    assert.equal((await post(`/api/receipt/${ORDER}/sms`, {})).status, 200)
    assert.equal(smsRequests[0]!.url, 'https://sms.example.com/send')
    assert.equal((smsRequests[0]!.body as { to: string }).to, '01712345678')
    assert.equal((await post(`/api/receipt/${ORDER}/sms`, { to: '12345' })).status, 400)
  })
})

describe('settings, holds and reports', () => {
  test('settings are checked; the SMS gateway must be public https and is never sent to the screen', async () => {
    assert.equal((await post('/api/settings', { taxRatePercent: 150 })).status, 400)
    assert.equal((await post('/api/settings', { roundingStepCents: 300 })).status, 400)
    assert.equal((await post('/api/settings', { smsWebhookUrl: 'http://sms.example.com' })).status, 400)
    assert.equal((await post('/api/settings', { smsWebhookUrl: 'https://127.0.0.1/x' })).status, 400)
    assert.equal((await post('/api/settings', { smsWebhookUrl: 'https://192.168.1.5/x' })).status, 400)
    assert.equal((await post('/api/settings', { smsWebhookUrl: 'https://localhost/x' })).status, 400)
    const ok = await post('/api/settings', {
      taxRatePercent: 7.5,
      language: 'bn',
      smsWebhookUrl: 'https://sms.example.com/send',
    })
    assert.equal(ok.status, 200)
    const state = (await (await app.request('/api/state')).json()) as { settings: Record<string, unknown> }
    assert.equal(state.settings.smsEnabled, true)
    assert.equal(state.settings.smsWebhookUrl, undefined)
    assert.equal(state.settings.language, 'bn')
  })

  test('hold a cart and resume it once', async () => {
    const held = (await (
      await post('/api/hold', { label: 'Mr. Alam', cart: { lines: [{ variantId: VARIANT, quantity: 1 }] } })
    ).json()) as { id: string }
    assert.equal(((await (await app.request('/api/held')).json()) as unknown[]).length, 1)
    assert.equal((await post(`/api/held/${held.id}/resume`)).status, 200)
    assert.equal((await post(`/api/held/${held.id}/resume`)).status, 404)
  })

  test('daily sales come from ShopNex for the asked days and time zone', async () => {
    const [{ query }] = (await (await app.request('/api/reports/daily?days=3&tz=360')).json()) as [
      { query: { from: string; to: string; tzOffsetMinutes: number } },
    ]
    assert.equal(query.tzOffsetMinutes, 360)
    assert.equal(Math.round((Date.parse(query.to) - Date.parse(query.from)) / 86_400_000), 3)
  })

  test('assets are served', async () => {
    assert.equal((await app.request('/assets/pos.js')).headers.get('content-type'), 'text/javascript')
    assert.equal(await (await app.request('/assets/cart.js')).text(), '/* cart */')
  })
})

describe('POS outlets (the plan caps active registers)', () => {
  const addRegister = async (body: Record<string, unknown>) => {
    const res = await post('/api/registers', body)
    return { status: res.status, json: (await res.json()) as { id?: string; code?: string; error?: string } }
  }

  test('Online Store (1 outlet): the first register is made, a second is refused with 422 LIMIT_REACHED', async () => {
    outlets = 1
    assert.equal((await app.request('/')).status, 200, 'the counter page still makes the first register')
    const second = await addRegister({ name: 'Back door' })
    assert.equal(second.status, 422)
    assert.equal(second.json.code, 'LIMIT_REACHED')
    assert.match(second.json.error!, /1 POS outlet/)
    assert.equal((await store.registers(shop)).length, 1)
  })

  test('renaming works at the limit; a switched-off register frees the outlet but cannot come back past it', async () => {
    outlets = 1
    const first = await store.ensureRegister(shop)
    assert.equal((await addRegister({ id: first.id, name: 'Front counter', active: true })).status, 200)
    assert.equal((await addRegister({ id: first.id, name: 'Front counter', active: false })).status, 200)
    const second = await addRegister({ name: 'Back door' })
    assert.equal(second.status, 200)
    const back = await addRegister({ id: first.id, name: 'Front counter', active: true })
    assert.equal(back.status, 422)
    assert.equal(back.json.code, 'LIMIT_REACHED')
  })

  test('Store Pro (unlimited) and an older ShopNex without posOutlets: no limit', async () => {
    outlets = null
    await store.ensureRegister(shop)
    for (const name of ['Two', 'Three', 'Four']) assert.equal((await addRegister({ name })).status, 200)
    assert.equal((await store.registers(shop)).length, 4)
  })
})

type Xr = { byMethod: Record<string, number>; refundsCents: number; returns: number; sales: number; expectedCashCents: number; netSalesCents: number }
const xOf = async (sessionId: string) => (await (await app.request(`/api/sessions/${sessionId}/x`)).json()) as Xr
const closeOf = async (sessionId: string, countedCashCents: number) =>
  (await (await post(`/api/sessions/${sessionId}/close`, { countedCashCents })).json()) as { report: Xr }
const openSecond = async (name: string, float = 10_000) => {
  const register = await store.saveRegister(shop, { name })
  const res = await post('/api/sessions', { registerId: register.id, openingFloatCents: float })
  assert.equal(res.status, 200)
  return { register, session: (await res.json()) as { id: string } }
}

describe('return refunds in the cash report (X and Z)', () => {
  test('a cash sale then a cash return: X and Z expected cash = float + sale - refund', async () => {
    const { register, session } = await openRegister() // float 100000
    await post('/api/sales', saleBody(register.id))
    await post('/api/returns', { key: 'return-key-10', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }] })
    const x = await xOf(session.id)
    assert.equal(x.refundsCents, 23_000)
    assert.equal(x.expectedCashCents, 100_000 + 48_000 - 23_000)
    const z = await closeOf(session.id, 125_000)
    assert.equal(z.report.refundsCents, 23_000)
    assert.equal(z.report.expectedCashCents, 125_000)
    assert.equal(z.report.netSalesCents, 48_000 - 23_000)
  })

  test('a return rung at another till comes off THAT till drawer, not the original sale register', async () => {
    const { register: one, session: s1 } = await openRegister()
    await post('/api/sales', saleBody(one.id))
    const { register: two, session: s2 } = await openSecond('Counter 2')
    const res = await post('/api/returns', {
      key: 'return-key-11', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }],
      registerId: two.id, sessionId: s2.id,
    })
    assert.equal(res.status, 200)
    assert.equal((await xOf(s2.id)).expectedCashCents, 10_000 - 23_000, 'the cash left till 2')
    assert.equal((await xOf(s2.id)).returns, 1)
    assert.equal((await xOf(s1.id)).expectedCashCents, 100_000 + 48_000, 'till 1 is untouched')
    assert.equal((await xOf(s1.id)).returns, 0)
  })

  test('a return with the sale register closed lands in the till that is open (never lost)', async () => {
    const { register: one, session: s1 } = await openRegister()
    await post('/api/sales', saleBody(one.id))
    await closeOf(s1.id, 148_000)
    const { register: two, session: s2 } = await openSecond('Counter 2')
    const res = await post('/api/returns', {
      key: 'return-key-12', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }], registerId: two.id,
    })
    assert.equal(res.status, 200)
    assert.equal((await xOf(s2.id)).refundsCents, 23_000)
  })

  test('no open till: the return is refused before any money moves', async () => {
    const { register, session } = await openRegister()
    await post('/api/sales', saleBody(register.id))
    await closeOf(session.id, 148_000)
    const res = await post('/api/returns', { key: 'return-key-13', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }] })
    assert.equal(res.status, 409)
    assert.equal(calls.refund.length, 0)
  })

  test('a card return does not touch the cash drawer; split payment sale keeps its parts', async () => {
    const { register, session } = await openRegister()
    await post('/api/sales', saleBody(register.id, 'sale-key-0002', { tenders: [
      { method: 'card', amountCents: 30_000, reference: '1111' }, { method: 'cash', amountCents: 20_000 } ] }))
    let x = await xOf(session.id)
    assert.equal(x.byMethod.card, 30_000)
    assert.equal(x.byMethod.cash, 18_000)
    await post('/api/returns', { key: 'return-key-14', orderId: ORDER, method: 'card', lines: [{ itemId: 'i1', quantity: 1 }] })
    x = await xOf(session.id)
    assert.equal(x.byMethod.card, 7_000)
    assert.equal(x.byMethod.cash, 18_000)
    assert.equal(x.expectedCashCents, 100_000 + 18_000)
  })

  test('the Z report freezes the refund; a replayed return and a replayed sale count once', async () => {
    const { register, session } = await openRegister()
    await post('/api/sales', saleBody(register.id))
    await post('/api/sales', saleBody(register.id)) // same key: no double sale
    const ret = { key: 'return-key-15', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }] }
    await post('/api/returns', ret)
    await post('/api/returns', ret)
    const z = await closeOf(session.id, 125_000)
    assert.equal(z.report.sales, 1)
    assert.equal(z.report.returns, 1)
    assert.equal(z.report.refundsCents, 23_000)
    assert.equal((await xOf(session.id)).refundsCents, 23_000, 'X of a closed session shows the frozen Z')
  })

  test('an offline sale synced later is counted once, and its return comes off the drawer', async () => {
    const { register, session } = await openRegister()
    const sale = saleBody(register.id, 'sale-offline-01', { offline: true, soldAt: '2026-12-23T08:00:00.000Z', sessionId: session.id })
    await post('/api/sales', sale)
    await post('/api/sales', sale) // the queue retries
    await post('/api/returns', { key: 'return-key-16', orderId: ORDER, method: 'cash', lines: [{ itemId: 'i1', quantity: 1 }] })
    const x = await xOf(session.id)
    assert.equal(x.sales, 1)
    assert.equal(x.expectedCashCents, 100_000 + 48_000 - 23_000)
  })
})

describe('admin iframe compatibility', () => {
  test('counter page sets Content-Security-Policy frame-ancestors when authenticated with Hono context', async () => {
    const cspShopnex = {
      routes: new Hono(),
      authenticate: async (c: Context | Request) => {
        if (!(c instanceof Request)) c.header('Content-Security-Policy', `frame-ancestors ${shop.instance}`)
        return {
          ...shop,
          userId: user,
          shop: { name: 'Dhaka Fashion', currency: 'BDT' },
          data: {
            get: async (key: string) => saved.get(key) ?? null,
            set: async (key: string, value: unknown) => void saved.set(key, value),
          },
        }
      },
    } as unknown as ShopnexApp
    const cspApp = buildApp({
      shopnex: cspShopnex,
      store,
      icon: '<svg/>',
      assets: { cart: '/* cart */', client: '/* client */', css: '/* css */' },
      coreFor: () => core,
    })
    const res = await cspApp.request('/')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-security-policy'), `frame-ancestors ${shop.instance}`)
  })

  test('counter page includes stacked prompt dialog and avoids iframe-blocked native modals', async () => {
    const html = await (await app.request('/')).text()
    assert.match(html, /<dialog[^>]*id="prompt-sheet"/)
    assert.match(html, /id="prompt-body"/)

    const clientJs = readFileSync(new URL('../src/pos-client.js', import.meta.url), 'utf8')
    const withoutComments = clientJs.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.doesNotMatch(
      withoutComments,
      /(?<![.\w$])(?:window\.)?(?:alert|confirm|prompt)\s*\(/,
      'pos-client.js must not call native alert/confirm/prompt (blocked inside sandboxed iframe without allow-modals)',
    )
    assert.match(clientJs, /function openPrintPopup\(/)
    assert.match(clientJs, /function askConfirm\(/)
    assert.match(clientJs, /function askPrompt\(/)
    assert.equal(
      (withoutComments.match(/\blocalStorage\.(?:getItem|setItem)\s*\(/g) ?? []).length,
      2,
      'localStorage access must stay confined to readStore/writeStore helpers',
    )
  })
})
