// Every customer email, end to end: an order event or an account action queues (or sends) the email, the worker hands it to
// a real SMTP conversation with the fake server in fixtures.ts, and the test reads what arrived. Also the platform sender
// (From, Reply-To, DKIM on a verified domain, the hourly limit), the unsubscribe header on marketing mail only, the 1 h /
// 24 h / 72 h abandoned cart sequence and how it stops, Bangla emails, and the order SMS hook.
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { emailDeliveries, emailSender } from '../src/email.schema'
import { carts } from '@shopnex/cart/schema'
import { shops } from '@shopnex/core/schema'

process.env.STOREFRONT_URL = 'https://shop.example.test'

const { db, eq, SHOP, received } = fx
const { processDue } = await import('../src/worker')
const { notify, accountMailer } = await import('../src/notifications')
type View = import('../src/notifications').OrderView
const { abandonedCartService, queueAbandonedCartEmails, setSmsGateway, smsGateway, bdMobile, smsText } = await import(
  '../src'
)
const { notifySms } = await import('../src/sms')
const { updateSender, verifyDomain, resetPlatformLimits } = await import('../src/sender')

before(async () => {
  await fx.prepareDatabase()
  await fx.startSmtp()
})
beforeEach(async () => {
  await fx.cleanup()
  await db.delete(emailSender).where(eq(emailSender.shopId, SHOP))
  await db.update(shops).set({ language: 'en', customerAccounts: true }).where(eq(shops.id, SHOP))
  fx.resetSmtp()
  resetPlatformLimits()
})
afterEach(() => {
  delete process.env.SHOPNEX_SMTP_URL
  delete process.env.SHOPNEX_MAIL_FROM
  delete process.env.SHOPNEX_PLATFORM_EMAILS_PER_HOUR
  setSmsGateway(null)
})
after(async () => {
  await fx.cleanup()
  await db.delete(emailSender).where(eq(emailSender.shopId, SHOP))
  await fx.stopSmtp()
})

/** The decoded text of a received message: headers, and every part decoded (quoted-printable or base64) */
function decoded(stuffed: string) {
  // SMTP doubles a dot that starts a line; a real server takes it off again, the fake one keeps it
  const raw = stuffed.replace(/\r\n\.\./g, '\r\n.')
  const qp = raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  let text = Buffer.from(qp, 'latin1').toString('utf8')
  for (const m of raw.matchAll(/Content-Transfer-Encoding: base64\r\n(?:[^\r\n]+\r\n)*\r\n([A-Za-z0-9+/=\r\n]+)/g))
    text += `\n${Buffer.from(m[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8')}`
  return text
}
const header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, 'im').exec(raw)?.[1] ?? null

const view = (o: Awaited<ReturnType<typeof fx.order>>, patch: Partial<View> = {}) =>
  ({ ...o, items: [], shippingLines: [], fulfillments: [], customer: null, ...patch }) as unknown as View

async function event(name: Parameters<typeof notify>[2], o: Awaited<ReturnType<typeof fx.order>>, patch: Partial<View> = {}) {
  await notify(db, SHOP, name, () => Promise.resolve(view(o, patch)))
  await processDue(db)
}
const deliveries = () => db.select().from(emailDeliveries).where(eq(emailDeliveries.shopId, SHOP))

describe('order emails, sent through SMTP', () => {
  beforeEach(() => fx.turnOn())

  test('placed (manual payment): the buyer gets the confirmation with the order number', async () => {
    const o = await fx.order()
    await event('order.created', o)
    const mail = received.find((m) => m.to.includes('buyer@example.test'))
    assert.ok(mail, 'the confirmation arrived')
    assert.match(decoded(mail.subject), new RegExp(String(o.orderNumber)))
    assert.match(decoded(mail.raw), new RegExp(`#${o.orderNumber}`))
  })

  test('payment received, shipped with its tracking number, delivered, refunded: one email each, in that order', async () => {
    const o = await fx.order()
    await event('order.paid', o)
    const shipment = { id: 'f1', status: 'success', trackingCompany: 'Pathao', trackingNumber: 'PTH-778899', trackingUrl: 'https://track.example.test/PTH-778899', deliveredAt: null, createdAt: new Date(), items: [] } as unknown as View['fulfillments'][number]
    await event('order.fulfilled', o, { fulfillmentStatus: 'fulfilled', fulfillments: [shipment] } as Partial<View>)
    await event('order.delivered', o, { fulfillments: [{ ...shipment, deliveredAt: new Date() }] } as Partial<View>)
    await event('order.refunded', o, { financialStatus: 'refunded' } as Partial<View>)
    const rows = (await deliveries()).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    assert.deepEqual(
      rows.map((r) => [r.notification, r.status]),
      [
        ['payment_received', 'sent'],
        ['shipping_confirmation', 'sent'],
        ['order_delivered', 'sent'],
        ['order_refunded', 'sent'],
      ],
    )
    assert.equal(received.length, 4)
    assert.ok(received.every((m) => m.to[0] === 'buyer@example.test'))
    assert.match(decoded(received[1]!.raw), /PTH-778899/)
    // A second refund event (a partial refund after the first) doesn't send the email twice
    await event('order.refunded', o)
    assert.equal(received.length, 4)
  })

  test('cancelled: only a buyer who got the confirmation hears about it', async () => {
    const o = await fx.order()
    await event('order.created', o)
    received.length = 0
    await event('order.cancelled', o, { cancelledAt: new Date(), cancelReason: 'customer' } as Partial<View>)
    assert.deepEqual(
      received.map((m) => m.to[0]),
      ['buyer@example.test'],
    )
  })

  test('an order placed in Bangla gets its emails in Bangla', async () => {
    const o = await fx.order({ languageCode: 'bn' })
    await event('order.created', o)
    const row = (await deliveries()).find((r) => r.notification === 'order_confirmation')!
    assert.match(row.subject, /[\u0980-\u09FF]/, row.subject)
    assert.match(row.html, /lang="bn"/)
    assert.match(row.html, /Noto Sans Bengali/)
  })

  test('the shop’s accent colour and Reply-To are used', async () => {
    await updateSender(SHOP, { accentColor: '#0a7d4f', replyTo: 'help@shop.example.test' }, db)
    const o = await fx.order()
    await event('order.created', o)
    const mail = received.find((m) => m.to.includes('buyer@example.test'))!
    assert.match(decoded(mail.raw), /#0a7d4f/i)
    assert.equal(header(mail.raw, 'Reply-To'), 'help@shop.example.test')
  })

  test('a failed send is retried and its error is kept for the admin list', async () => {
    fx.behavior.rejectRecipients = true
    const o = await fx.order()
    await event('order.created', o)
    const row = (await deliveries()).find((r) => r.notification === 'order_confirmation')!
    assert.equal(row.status, 'pending')
    assert.equal(row.attempts, 1)
    assert.match(row.lastError ?? '', /550|mailbox|recipients/i)
  })
})

describe('the platform sender (a shop without its own SMTP server)', () => {
  beforeEach(() => {
    process.env.SHOPNEX_SMTP_URL = `smtp://127.0.0.1:${fx.smtpPort}`
    process.env.SHOPNEX_MAIL_FROM = 'orders@mail.platform.test'
  })

  test('sends From the shop’s name at the platform address, with the shop’s Reply-To', async () => {
    await updateSender(SHOP, { fromName: 'Dhaka Threads', replyTo: 'owner@dhakathreads.test' }, db)
    const o = await fx.order()
    await event('order.created', o)
    const mail = received.find((m) => m.to.includes('buyer@example.test'))!
    assert.equal(mail.from, 'orders@mail.platform.test')
    assert.match(header(mail.raw, 'From') ?? '', /Dhaka Threads.*<orders@mail\.platform\.test>/)
    assert.equal(header(mail.raw, 'Reply-To'), 'owner@dhakathreads.test')
    assert.equal(header(mail.raw, 'DKIM-Signature'), null)
  })

  test('a verified domain sends from that domain, DKIM-signed; until all three records are found it does not', async () => {
    const saved = await updateSender(SHOP, { domain: 'DhakaThreads.test', fromLocalPart: 'hello' }, db)
    assert.deepEqual(
      saved.records.map((r) => [r.purpose, r.host]),
      [
        ['spf', 'dhakathreads.test'],
        ['dkim', `${saved.records[1]!.host.split('.')[0]}._domainkey.dhakathreads.test`],
        ['dmarc', '_dmarc.dhakathreads.test'],
      ],
    )
    const published = new Map(saved.records.map((r) => [r.host, [[r.value]]]))
    // Only SPF published: not verified
    const partial = await verifyDomain(SHOP, db, async (host) => (host === 'dhakathreads.test' ? published.get(host)! : []))
    assert.equal(partial.domainVerified, false)
    assert.deepEqual(
      partial.records.map((r) => r.ok),
      [true, false, false],
    )
    // DNS splits long TXT values into 255-byte strings; they're joined before comparing
    const split = async (host: string) =>
      (published.get(host) ?? []).map(([v]) => v!.match(/.{1,255}/g)!)
    const full = await verifyDomain(SHOP, db, split)
    assert.equal(full.domainVerified, true)
    const o = await fx.order()
    await event('order.created', o)
    const mail = received.find((m) => m.to.includes('buyer@example.test'))!
    assert.equal(mail.from, 'hello@dhakathreads.test')
    assert.match(mail.raw, /^DKIM-Signature: .*d=dhakathreads\.test/im)
    // The record removed later: the next check turns the domain off again
    const gone = await verifyDomain(SHOP, db, async () => [])
    assert.equal(gone.domainVerified, false)
  })

  test('past the hourly limit a shop’s emails wait instead of failing', async () => {
    process.env.SHOPNEX_PLATFORM_EMAILS_PER_HOUR = '1'
    const o = await fx.order()
    await notify(db, SHOP, 'order.created', () => Promise.resolve(view(o)))
    await notify(db, SHOP, 'order.paid', () => Promise.resolve(view(o)))
    await processDue(db)
    const rows = await deliveries()
    const sent = rows.filter((r) => r.status === 'sent')
    const waiting = rows.filter((r) => r.status === 'pending')
    assert.equal(sent.length, 1)
    assert.ok(waiting.length >= 1)
    for (const w of waiting) {
      assert.equal(w.attempts, 0, 'waiting is not a failed attempt')
      assert.ok(w.nextAttemptAt.getTime() > Date.now() + 5 * 60_000)
      assert.match(w.lastError ?? '', /too many/)
    }
  })

  test('without a platform sender and without SMTP nothing is queued or sent', async () => {
    delete process.env.SHOPNEX_SMTP_URL
    const o = await fx.order()
    await event('order.created', o)
    assert.equal((await deliveries()).length, 0)
    assert.equal(received.length, 0)
  })
})

describe('account emails', () => {
  beforeEach(() => fx.turnOn())

  test('confirm-your-email and reset links point at the storefront account pages and arrive right away', async () => {
    const mailer = accountMailer(SHOP, db)
    await mailer.verify('new@example.test', 'tok-verify_123', { email: 'new@example.test', name: 'Rahim Uddin' })
    await mailer.reset('new@example.test', 'tok-reset_456', { email: 'new@example.test', name: 'Rahim Uddin' })
    assert.equal(received.length, 2)
    const [verify, reset] = received.map((m) => decoded(m.raw))
    assert.match(verify!, /https:\/\/shop\.example\.test\/account\/verify\?token=tok-verify_123/)
    assert.match(verify!, /Rahim/)
    assert.match(reset!, /https:\/\/shop\.example\.test\/account\/reset\?token=tok-reset_456/)
    assert.match(reset!, /60/)
    // Links are never written to the outbox, where staff could read them
    assert.equal((await deliveries()).length, 0)
  })

  test('the welcome email is queued like order emails and sent by the worker, in the shop’s language', async () => {
    await db.update(shops).set({ language: 'bn' }).where(eq(shops.id, SHOP))
    await accountMailer(SHOP, db).welcome({ email: 'new@example.test', name: 'Rahim' })
    await processDue(db)
    const [row] = await deliveries()
    assert.deepEqual([row?.notification, row?.status], ['customer_welcome', 'sent'])
    assert.match(row!.subject, /[\u0980-\u09FF]/)
    assert.equal(received.length, 1)
  })

  test('a shop with customer accounts turned off sends no links (EMAIL_OFF)', async () => {
    await db.update(shops).set({ customerAccounts: false }).where(eq(shops.id, SHOP))
    await assert.rejects(
      accountMailer(SHOP, db).reset('x@example.test', 't', { email: 'x@example.test' }),
      (e: Error & { code?: string }) => e.code === 'EMAIL_OFF',
    )
    assert.equal(received.length, 0)
  })

  test('a reset email the shop turned off is not sent', async () => {
    const { update } = await import('../src/notifications')
    await update(SHOP, 'password_reset', { enabled: false }, db)
    await assert.rejects(
      accountMailer(SHOP, db).reset('x@example.test', 't', { email: 'x@example.test' }),
      (e: Error & { code?: string }) => e.code === 'EMAIL_OFF',
    )
    assert.equal(received.length, 0)
  })
})

describe('the abandoned cart sequence', () => {
  beforeEach(async () => {
    await fx.turnOn()
    await abandonedCartService.updateSettings(SHOP, { enabled: true }, db)
  })
  const idle = (id: string, minutes: number) =>
    db.update(carts).set({ updatedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(carts.id, id))
  const steps = async (cartId: string) =>
    (await deliveries())
      .filter((d) => d.cartId === cartId)
      .sort((a, b) => a.step - b.step)
      .map((d) => [d.step, d.status])

  test('1 h, 24 h and 72 h after the cart went quiet, each with a link back to the same cart, and no fourth', async () => {
    const c = await fx.cart({ idleMinutes: 61 })
    assert.equal(await queueAbandonedCartEmails(db), 1)
    await processDue(db)
    assert.equal(await queueAbandonedCartEmails(db), 0, 'the second waits for 24 h')
    await idle(c.id, 24 * 60 + 1)
    assert.equal(await queueAbandonedCartEmails(db), 1)
    await processDue(db)
    await idle(c.id, 72 * 60 + 1)
    assert.equal(await queueAbandonedCartEmails(db), 1)
    await processDue(db)
    await idle(c.id, 30 * 24 * 60)
    assert.equal(await queueAbandonedCartEmails(db), 0)
    assert.deepEqual(await steps(c.id), [
      [0, 'sent'],
      [1, 'sent'],
      [2, 'sent'],
    ])
    assert.equal(received.length, 3)
    for (const mail of received) {
      const text = decoded(mail.raw)
      assert.match(text, new RegExp(`/checkout/${c.token}`), 'the recovery link restores this cart')
      assert.match(text, /\/unsubscribe\//)
      assert.match(mail.raw, /^List-Unsubscribe:\s+<[^>]*\/unsubscribe\/[^>]+>/im)
      assert.match(mail.raw, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/im)
    }
    // Each reminder reads differently
    assert.equal(new Set(received.map((m) => m.subject)).size, 3)
  })

  test('ordering stops it: nothing more is queued, and a reminder already queued is dropped before sending', async () => {
    const c = await fx.cart({ idleMinutes: 61 })
    await queueAbandonedCartEmails(db)
    await processDue(db)
    await idle(c.id, 24 * 60 + 1)
    await queueAbandonedCartEmails(db)
    // The customer checks out before the worker sends the second
    await db.update(carts).set({ status: 'completed' }).where(eq(carts.id, c.id))
    await processDue(db)
    await idle(c.id, 72 * 60 + 1)
    assert.equal(await queueAbandonedCartEmails(db), 0)
    assert.deepEqual(await steps(c.id), [
      [0, 'sent'],
      [1, 'skipped'],
    ])
    assert.equal(received.length, 1)
  })

  test('unsubscribing stops it too, and order emails still carry no unsubscribe header', async () => {
    const c = await fx.cart({ idleMinutes: 61 })
    await queueAbandonedCartEmails(db)
    await processDue(db)
    await abandonedCartService.unsubscribe(abandonedCartService.unsubscribeToken(SHOP, c.email!), db)
    await idle(c.id, 24 * 60 + 1)
    await queueAbandonedCartEmails(db)
    await processDue(db)
    assert.equal(received.length, 1)
    const o = await fx.order()
    await event('order.created', o)
    const confirmation = received.find((m) => m.to.includes('buyer@example.test'))!
    assert.equal(header(confirmation.raw, 'List-Unsubscribe'), null)
    assert.doesNotMatch(decoded(confirmation.raw), /\/unsubscribe\//)
  })

  test('a custom sequence (2 h, 48 h) sends two', async () => {
    await abandonedCartService.updateSettings(SHOP, { stepsMinutes: [120, 2880] }, db)
    const c = await fx.cart({ idleMinutes: 121 })
    assert.equal(await queueAbandonedCartEmails(db), 1)
    await processDue(db)
    await idle(c.id, 2881)
    assert.equal(await queueAbandonedCartEmails(db), 1)
    await processDue(db)
    assert.equal(await queueAbandonedCartEmails(db), 0)
    assert.equal(received.length, 2)
  })
})

describe('order SMS (interface only)', () => {
  test('off until a gateway is plugged in', async () => {
    assert.equal(smsGateway(), null)
    const o = await fx.order({ phone: '01712345678' })
    await notifySms(db, SHOP, 'order.paid', () => Promise.resolve(view(o)))
  })

  test('a plugged-in gateway gets the text for a Bangladeshi mobile, in the order’s language; others are not texted', async () => {
    const texts: { to: string; text: string }[] = []
    setSmsGateway({ name: 'fake', send: async (m) => void texts.push({ to: m.to, text: m.text }) })
    const o = await fx.order({ phone: '017-1234 5678' })
    await notifySms(db, SHOP, 'order.fulfilled', () =>
      Promise.resolve(view(o, { fulfillments: [{ trackingNumber: 'PTH-1' }] } as unknown as Partial<View>)),
    )
    const bn = await fx.order({ phone: '+8801812345678', languageCode: 'bn' })
    await notifySms(db, SHOP, 'order.delivered', () => Promise.resolve(view(bn)))
    const abroad = await fx.order({ phone: '+14155550100' })
    await notifySms(db, SHOP, 'order.paid', () => Promise.resolve(view(abroad)))
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(
      texts.map((t) => t.to),
      ['+8801712345678', '+8801812345678'],
    )
    assert.match(texts[0]!.text, new RegExp(`#${o.orderNumber} is on its way. Tracking: PTH-1`))
    assert.match(texts[1]!.text, /ডেলিভারি/)
  })

  test('a failing gateway never fails the order change', async () => {
    setSmsGateway({ name: 'down', send: () => Promise.reject(new Error('gateway down')) })
    const o = await fx.order({ phone: '01712345678' })
    await notifySms(db, SHOP, 'order.paid', () => Promise.resolve(view(o)))
    await new Promise((r) => setImmediate(r))
  })

  test('bdMobile and smsText', () => {
    assert.deepEqual(
      ['01712345678', '8801712345678', '+880 1712-345678', '01212345678', '029876543', '', null].map(bdMobile),
      ['+8801712345678', '+8801712345678', '+8801712345678', null, null, null, null],
    )
    const order = { orderNumber: 1042, currency: 'BDT', totalCents: 150_000, fulfillments: [] } as unknown as View
    assert.match(smsText('order.created', order, 'Dhaka Threads', 'en')!, /^Dhaka Threads: order #1042 received\. Total/)
    assert.match(smsText('order.created', order, 'Dhaka Threads', 'bn')!, /অর্ডার #1042/)
  })
})

