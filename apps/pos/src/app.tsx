// The routes. Everything but the static assets is for staff inside the admin (session token from the app bridge), and
// only for a shop whose plan includes POS and a staff member with the `pos` permission (owners and admins always).
//
//   GET  /                          The counter screen (or why it is not available)
//   GET  /api/state                 Settings, registers, open sessions, held carts
//   GET  /api/products?q=           Search by name/SKU, exact barcode first
//   GET  /api/customers?q=          Find a customer by phone or name
//   POST /api/sales                 Ring up a sale (idempotent by its client key: offline replays are safe)
//   GET  /api/sales                 Recent POS sales (for returns and reprints)
//   GET  /api/orders/:id            A POS order, for a return
//   POST /api/returns               Return items of a POS sale, refunding by a method (idempotent by key)
//   GET  /api/receipt/:orderId      The 80 mm receipt (HTML)
//   POST /api/receipt/:orderId/email|sms   Send the receipt
//   POST /api/sessions              Open a register with a cash float
//   GET  /api/sessions/:id/x        X report
//   POST /api/sessions/:id/close    Close with counted cash: Z report
//   GET  /api/sessions              Recent sessions with their Z reports
//   POST /api/hold, GET /api/held, POST /api/held/:id/resume   Hold and resume carts
//   GET  /api/reports/daily         Daily POS sales (from ShopNex)
//   POST /api/settings, POST /api/registers   Owners and admins: settings, registers (capped at the plan's POS outlets)
import { Hono, type Context } from 'hono'
import { ShopnexError, type Session as ShopSession, type ShopnexApp } from '@shopnex/app'
import { previewPayment } from './cart.js'
import { adminCore, type CoreOrder, type PosCore } from './core'
import { textsFor } from './i18n'
import { NoAccessPage, PosPage } from './pages'
import { Receipt, receiptText, type ReceiptExtras } from './receipt'
import { SettingsError, parseSettings, readSettings, saveSettings, type PosSettings } from './settings'
import { PosStoreError, type SaleRow, type ShopKey, type Store, type TakenTender } from './store'

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 502,
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}

type Access = {
  session: ShopSession
  core: PosCore
  key: ShopKey
  user: string
  cashier: string
  role: string | null
  entitled: boolean
  /** The plan's POS outlets (active registers): null = no limit */
  outlets: number | null
  allowed: boolean
}

const KEY_RE = /^[A-Za-z0-9_-]{8,36}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ACCESS_TTL = 60_000
const body = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : Number.NaN)

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'register'

export function buildApp(deps: {
  shopnex: ShopnexApp
  store: Store
  icon: string
  assets: { cart: string; client: string; css: string }
  /** Overrides, for tests */
  coreFor?: (session: ShopSession) => PosCore
  fetchSms?: typeof fetch
}) {
  const { shopnex, store } = deps
  const coreFor = deps.coreFor ?? ((session: ShopSession) => adminCore(session.admin))
  const fetchSms = deps.fetchSms ?? fetch
  // Whether a staff member may sell, and the plan check: asked once a minute, not on every scan
  const accessCache = new Map<
    string,
    {
      at: number
      entitled: boolean
      outlets: number | null
      allowed: boolean
      role: string | null
      name: string | null
    }
  >()

  const app = new Hono()
  app.route('/', shopnex.routes)

  app.onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.message, code: error.code }, error.status)
    if (error instanceof PosStoreError) {
      const status =
        error.code === 'NOT_FOUND' ? 404 : error.code === 'INVALID' ? 400 : error.code === 'LIMIT_REACHED' ? 422 : 409
      return c.json({ error: error.message, code: error.code }, status)
    }
    if (error instanceof SettingsError) return c.json({ error: error.message }, 400)
    if (error instanceof ShopnexError) {
      const status = ([400, 401, 403, 404, 409, 422].includes(error.status) ? error.status : 502) as 400
      return c.json({ error: error.message, code: error.code }, status)
    }
    if ((error as { status?: number }).status === 401) return c.json({ error: 'Session expired: reload the page' }, 401)
    throw error
  })

  const static_ = (text: string, type: string) => (c: Context) =>
    c.body(text, 200, { 'content-type': type, 'cache-control': 'max-age=300' })
  app.get('/icon.svg', static_(deps.icon, 'image/svg+xml'))
  app.get('/assets/cart.js', static_(deps.assets.cart, 'text/javascript'))
  app.get('/assets/pos.js', static_(deps.assets.client, 'text/javascript'))
  app.get('/assets/pos.css', static_(deps.assets.css, 'text/css'))

  async function access(c: Context): Promise<Access> {
    const session = await shopnex.authenticate(c.req.raw)
    const core = coreFor(session)
    const cacheKey = `${session.instance}|${session.shopId}|${session.userId}`
    let cached = accessCache.get(cacheKey)
    if (!cached || Date.now() - cached.at > ACCESS_TTL) {
      const [plan, who] = await Promise.all([core.plan(), core.access(session.userId)])
      cached = {
        at: Date.now(),
        entitled: plan.entitled,
        outlets: plan.outlets,
        allowed: who.allowed,
        role: who.role,
        name: who.name,
      }
      accessCache.set(cacheKey, cached)
      if (accessCache.size > 5000) accessCache.delete(accessCache.keys().next().value!)
    }
    return {
      session,
      core,
      key: { instance: session.instance, shopId: session.shopId },
      user: session.userId,
      cashier: cached.name || 'Staff',
      role: cached.role,
      entitled: cached.entitled,
      outlets: cached.outlets,
      allowed: cached.allowed,
    }
  }

  async function guard(c: Context) {
    const a = await access(c)
    if (!a.entitled)
      throw new HttpError(403, 'Point of Sale is not part of your plan. Upgrade your plan to use it.', 'plan_feature')
    if (!a.allowed)
      throw new HttpError(403, 'You do not have the Point of sale permission. Ask the shop owner.', 'no_permission')
    return a
  }

  async function manager(c: Context) {
    const a = await guard(c)
    if (a.role !== 'owner' && a.role !== 'admin')
      throw new HttpError(403, 'Only the owner or an admin can change POS settings', 'not_manager')
    return a
  }

  // --- the page ---

  app.get('/', async (c) => {
    const a = await access(c)
    const settings = await readSettings(a.session.data)
    const texts = textsFor(settings.language)
    if (!a.entitled) return c.html(<NoAccessPage reason="plan" texts={texts} />, 403)
    if (!a.allowed) return c.html(<NoAccessPage reason="permission" texts={texts} />, 403)
    await store.ensureRegister(a.key)
    return c.html(
      <PosPage
        config={{
          language: settings.language,
          texts,
          currency: a.session.shop.currency || 'BDT',
          shopName: a.session.shop.name,
          cashier: a.cashier,
          manager: a.role === 'owner' || a.role === 'admin',
          shopKey: `${a.key.instance}|${a.key.shopId}`,
        }}
      />,
    )
  })

  app.get('/api/state', async (c) => {
    const a = await guard(c)
    const [settings, registers, sessions, held] = await Promise.all([
      readSettings(a.session.data),
      store.registers(a.key),
      store.openSession(a.key),
      store.heldCarts(a.key),
    ])
    return c.json({
      settings: publicSettings(settings),
      registers,
      sessions,
      held,
      cashier: a.cashier,
      manager: a.role === 'owner' || a.role === 'admin',
    })
  })

  // --- catalog and customers ---

  app.get('/api/products', async (c) => {
    const a = await guard(c)
    const q = (c.req.query('q') ?? '').trim().slice(0, 200)
    return c.json(await a.core.variants(q, 40))
  })

  app.get('/api/customers', async (c) => {
    const a = await guard(c)
    const q = (c.req.query('q') ?? '').trim().slice(0, 200)
    if (q.length < 2) return c.json([])
    return c.json(await a.core.customers(q))
  })

  // --- sales ---

  app.post('/api/sales', async (c) => {
    const a = await guard(c)
    const input = await body(c)
    const key = String(input.key ?? '')
    if (!KEY_RE.test(key)) throw new HttpError(400, 'A sale needs a client key (8-36 letters, digits, - or _)')
    // A replay of a sale already rung up: the same answer, nothing sold twice
    const existing = await store.saleByKey(a.key, key)
    if (existing) return c.json(await saleAnswer(a, existing, true))

    const register = await store.register(a.key, String(input.registerId ?? ''))
    if (!register) throw new HttpError(400, 'Choose a register')
    const offline = input.offline === true
    // The session it was rung in if that is still open, else whatever is open on the register now
    const claimed = typeof input.sessionId === 'string' ? await store.session(a.key, input.sessionId) : null
    const session =
      claimed && !claimed.closedAt && claimed.registerId === register.id
        ? claimed
        : await store.currentSession(a.key, register.id)
    if (!session && !offline) throw new HttpError(409, 'Open the register before selling', 'no_session')

    const settings = await readSettings(a.session.data)
    const tenders = Array.isArray(input.tenders) ? input.tenders : []
    const result = await a.core.createSale({
      key,
      customerId: typeof input.customerId === 'string' && UUID_RE.test(input.customerId) ? input.customerId : undefined,
      phone: typeof input.phone === 'string' && input.phone.trim() ? input.phone.trim().slice(0, 30) : undefined,
      name: typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 200) : undefined,
      items: input.items,
      orderDiscountCents: input.orderDiscountCents,
      tax:
        settings.taxRatePercent > 0 ? { ratePercent: settings.taxRatePercent, included: settings.taxIncluded } : null,
      roundingStepCents: settings.roundingStepCents,
      tenders,
      register: slug(register.name),
      cashier: a.cashier,
      note: typeof input.note === 'string' ? input.note.slice(0, 2000) : undefined,
      offline,
      soldAt: offline && typeof input.soldAt === 'string' ? input.soldAt : undefined,
    })
    const order = result.order
    const payment = previewPayment(order.totalCents, tenders as never, true)
    const row = await store.recordSale(a.key, {
      clientKey: key,
      kind: 'sale',
      sessionId: session?.id ?? null,
      registerId: register.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      cashier: a.cashier,
      totalCents: order.totalCents,
      discountCents: order.discountCents,
      taxCents: order.taxCents,
      changeCents: result.replayed ? 0 : result.changeCents,
      dueCents: result.dueCents,
      tenders: payment.taken,
      stockConflict: result.stockConflicts.length > 0,
      offline,
      createdAt: Date.parse(order.createdAt) || Date.now(),
    })
    return c.json(await saleAnswer(a, row, result.replayed, order))
  })

  async function saleAnswer(a: Access, row: SaleRow, replayed: boolean, order?: CoreOrder) {
    return {
      replayed,
      sale: row,
      order: order ? summary(order) : { id: row.orderId, orderNumber: row.orderNumber, totalCents: row.totalCents },
      changeCents: row.changeCents,
      dueCents: row.dueCents,
      stockConflict: row.stockConflict,
    }
  }

  const summary = (o: CoreOrder) => ({
    id: o.id,
    orderNumber: o.orderNumber,
    totalCents: o.totalCents,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    taxCents: o.taxCents,
    createdAt: o.createdAt,
  })

  app.get('/api/sales', async (c) => {
    const a = await guard(c)
    return c.json(await store.recentSales(a.key, { limit: 50 }))
  })

  app.get('/api/orders/:id', async (c) => {
    const a = await guard(c)
    const id = c.req.param('id')
    if (!UUID_RE.test(id)) throw new HttpError(404, 'No such order')
    // Only orders this app rang up: the log knows them
    const rows = await store.salesOfOrder(a.key, id)
    if (!rows.some((r) => r.kind === 'sale')) throw new HttpError(404, 'Not a POS sale of this shop')
    const order = await a.core.order(id)
    return c.json({
      ...summary(order),
      customer: order.customer ? { name: order.customer.name ?? null, phone: order.customer.phone ?? null } : null,
      items: order.items.map((i) => ({
        id: i.id,
        title: i.title,
        variantTitle: i.variantTitle,
        quantity: i.quantity,
        refundedQuantity: i.refundedQuantity ?? 0,
        unitPriceCents: i.unitPriceCents,
        discountCents: i.discountCents,
      })),
      returns: rows.filter((r) => r.kind === 'return'),
    })
  })

  app.post('/api/returns', async (c) => {
    const a = await guard(c)
    const input = await body(c)
    const key = String(input.key ?? '')
    if (!KEY_RE.test(key)) throw new HttpError(400, 'A return needs a client key')
    const existing = await store.saleByKey(a.key, key)
    if (existing) return c.json({ replayed: true, sale: existing })
    const orderId = String(input.orderId ?? '')
    const rows = UUID_RE.test(orderId) ? await store.salesOfOrder(a.key, orderId) : []
    const original = rows.find((r) => r.kind === 'sale')
    if (!original) throw new HttpError(404, 'Not a POS sale of this shop')
    const method = input.method === 'card' || input.method === 'bkash' ? input.method : 'cash'
    const lines = Array.isArray(input.lines) ? input.lines : []
    if (!lines.length) throw new HttpError(400, 'Choose what comes back')
    // The refund leaves the drawer of the till that is doing the return: the session it names if still open, else the open
    // session of the register it names, else of the sale's register. No open till: refuse BEFORE any money moves,
    // otherwise the refund would be missing from the X and Z reports.
    const claimed = typeof input.sessionId === 'string' ? await store.session(a.key, input.sessionId) : null
    const returnRegisterId =
      typeof input.registerId === 'string' && input.registerId ? input.registerId : original.registerId
    const session =
      claimed && !claimed.closedAt
        ? claimed
        : returnRegisterId
          ? await store.currentSession(a.key, returnRegisterId)
          : null
    if (!session) throw new HttpError(409, 'Open the register before taking a return', 'no_session')
    const before = await a.core.order(orderId)
    const known = new Set((before.refunds ?? []).map((r) => r.id))
    const answered = await a.core.refund(orderId, {
      lines,
      amountCents: Number.isInteger(input.amountCents) ? input.amountCents : undefined,
      note: typeof input.note === 'string' ? input.note.slice(0, 2000) : undefined,
      author: a.cashier,
    })
    // The refund route answers with the plain order row, WITHOUT its `refunds` (its output is `orderOutput`, not the detail), so
    // reading them from that answer gave 0 and the return never reached the X/Z report. Read them from the order detail.
    const after = answered.refunds ? answered : await a.core.order(orderId)
    const refunded = (after.refunds ?? []).filter((r) => !known.has(r.id)).reduce((s, r) => s + r.amountCents, 0)
    const reference = typeof input.reference === 'string' ? input.reference.trim().slice(0, 100) || null : null
    const row = await store.recordSale(a.key, {
      clientKey: key,
      kind: 'return',
      sessionId: session.id,
      registerId: session.registerId,
      orderId,
      orderNumber: original.orderNumber,
      cashier: a.cashier,
      totalCents: refunded,
      discountCents: 0,
      taxCents: 0,
      changeCents: 0,
      dueCents: 0,
      tenders: refunded > 0 ? [{ method, amountCents: refunded, reference }] : [],
      stockConflict: false,
      offline: false,
    })
    return c.json({ replayed: false, sale: row, refundedCents: refunded })
  })

  // --- receipts ---

  async function receiptOf(a: Access, orderId: string) {
    if (!UUID_RE.test(orderId)) throw new HttpError(404, 'No such order')
    const rows = await store.salesOfOrder(a.key, orderId)
    const sale = rows.find((r) => r.kind === 'sale')
    if (!sale) throw new HttpError(404, 'Not a POS sale of this shop')
    const [order, settings, register] = await Promise.all([
      a.core.order(orderId),
      readSettings(a.session.data),
      sale.registerId ? store.register(a.key, sale.registerId) : null,
    ])
    const extras: ReceiptExtras = {
      shopName: a.session.shop.name,
      register: register ? { name: register.name, location: register.location } : null,
      cashier: sale.cashier,
      // Cash is kept net of change: the receipt shows the first cash tender as handed over, then the change
      tenders: (sale.tenders as TakenTender[]).map((t, i, all) =>
        t.method === 'cash' && all.findIndex((x) => x.method === 'cash') === i
          ? { ...t, amountCents: t.amountCents + sale.changeCents }
          : t,
      ),
      changeCents: sale.changeCents,
      dueCents: sale.dueCents,
      language: settings.language,
      stockConflict: sale.stockConflict,
    }
    if (sale.changeCents > 0 && !extras.tenders.some((t) => t.method === 'cash')) {
      extras.tenders.push({ method: 'cash', amountCents: sale.changeCents, reference: null })
    }
    return { order: { ...order, currency: order.currency ?? a.session.shop.currency }, extras, settings }
  }

  app.get('/api/receipt/:orderId', async (c) => {
    const a = await guard(c)
    const { order, extras, settings } = await receiptOf(a, c.req.param('orderId'))
    extras.reprint = c.req.query('reprint') === '1'
    return c.html(<Receipt order={order} extras={extras} settings={settings} />)
  })

  app.post('/api/receipt/:orderId/email', async (c) => {
    const a = await guard(c)
    const { order, extras, settings } = await receiptOf(a, c.req.param('orderId'))
    const to = String((await body(c)).to ?? order.customer?.email ?? '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.endsWith('.invalid')) {
      throw new HttpError(400, 'Enter the customer email address')
    }
    const html = String(<Receipt order={order} extras={extras} settings={settings} />)
    const { sent } = await a.core.sendEmail({
      to,
      subject: `${extras.shopName}: receipt #${order.orderNumber}`,
      text: receiptText(order, extras, settings),
      html,
    })
    if (!sent) throw new HttpError(409, 'Email is turned off for this shop (Settings → Email)', 'email_off')
    return c.json({ message: 'Receipt emailed' })
  })

  app.post('/api/receipt/:orderId/sms', async (c) => {
    const a = await guard(c)
    const { order, extras, settings } = await receiptOf(a, c.req.param('orderId'))
    if (!settings.smsWebhookUrl) throw new HttpError(409, 'Add an SMS gateway in POS settings first', 'sms_off')
    const to = String((await body(c)).to ?? order.customer?.phone ?? '').replace(/[\s-]/g, '')
    if (!/^(\+?880|0)1[3-9]\d{8}$/.test(to)) throw new HttpError(400, 'Enter a Bangladeshi mobile number')
    const res = await fetchSms(settings.smsWebhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to, message: receiptText(order, extras, settings, { short: true }) }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (!res?.ok) throw new HttpError(502, 'The SMS gateway did not accept the message')
    return c.json({ message: 'Receipt sent by SMS' })
  })

  // --- registers and sessions ---

  app.post('/api/sessions', async (c) => {
    const a = await guard(c)
    const input = await body(c)
    const float = input.openingFloatCents === undefined ? 0 : int(input.openingFloatCents)
    const session = await store.startSession(a.key, String(input.registerId ?? ''), float, a.cashier)
    return c.json(session)
  })

  app.get('/api/sessions', async (c) => {
    const a = await guard(c)
    return c.json(await store.recentSessions(a.key))
  })

  app.get('/api/sessions/:id/x', async (c) => {
    const a = await guard(c)
    return c.json(await store.xReport(a.key, c.req.param('id')))
  })

  app.post('/api/sessions/:id/close', async (c) => {
    const a = await guard(c)
    const input = await body(c)
    const { session, report } = await store.closeSession(
      a.key,
      c.req.param('id'),
      int(input.countedCashCents),
      a.cashier,
      typeof input.note === 'string' ? input.note : undefined,
    )
    return c.json({ session, report })
  })

  // --- held carts ---

  app.post('/api/hold', async (c) => {
    const a = await guard(c)
    const input = await body(c)
    const held = await store.holdCart(a.key, {
      registerId: typeof input.registerId === 'string' ? input.registerId : null,
      label: input.label,
      cart: input.cart,
      user: a.cashier,
    })
    return c.json(held)
  })

  app.get('/api/held', async (c) => {
    const a = await guard(c)
    return c.json(await store.heldCarts(a.key))
  })

  app.post('/api/held/:id/resume', async (c) => {
    const a = await guard(c)
    const cart = await store.resumeCart(a.key, c.req.param('id'))
    if (!cart) throw new HttpError(404, 'That cart was already resumed or removed')
    return c.json(cart)
  })

  // --- reports ---

  app.get('/api/reports/daily', async (c) => {
    const a = await guard(c)
    const days = Math.min(Math.max(Math.trunc(Number(c.req.query('days'))) || 7, 1), 90)
    const tz = Math.min(Math.max(Math.trunc(Number(c.req.query('tz'))) || 0, -840), 840)
    const to = new Date()
    const from = new Date(to.getTime() - days * 86_400_000)
    return c.json(await a.core.daily({ from: from.toISOString(), to: to.toISOString(), tzOffsetMinutes: tz }))
  })

  // --- settings (owners and admins) ---

  app.post('/api/settings', async (c) => {
    const a = await manager(c)
    const settings = parseSettings(await body(c), await readSettings(a.session.data))
    await saveSettings(a.session.data, settings)
    return c.json({ message: 'Saved', settings: publicSettings(settings) })
  })

  // A new (or switched back on) register past the plan's POS outlets: 422 LIMIT_REACHED
  app.post('/api/registers', async (c) => {
    const a = await manager(c)
    const input = await body(c)
    const register = await store.saveRegister(
      a.key,
      {
        id: typeof input.id === 'string' && input.id ? input.id : undefined,
        name: input.name,
        location: input.location,
        active: input.active,
      },
      a.outlets,
    )
    return c.json(register)
  })

  return app
}

/** What the counter screen gets: everything but the SMS gateway URL, which only says whether one is set */
function publicSettings(s: PosSettings) {
  const { smsWebhookUrl, ...rest } = s
  return { ...rest, smsEnabled: !!smsWebhookUrl }
}
