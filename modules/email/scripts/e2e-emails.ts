// Local end-to-end run of the customer emails: an embedded database, the fake SMTP server from the tests, and the real
// code path (order event → outbox → worker → SMTP; account emails sent right away). Every message the fake server
// receives is decoded and written to docs/softochain/reports/emails/ as .eml and .html, for review and screenshots.
// Nothing leaves this machine: the only SMTP server is the fake one on 127.0.0.1.
//
//   node ../../node_modules/tsx/dist/cli.mjs scripts/e2e-emails.ts   (from modules/email)
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import * as fx from '../tests/fixtures'
import { shops } from '@shopnex/core/schema'
import { carts } from '@shopnex/cart/schema'
import { fulfillments, orderItems, orderShippingLines, orders } from '@shopnex/orders/schema'

process.env.STOREFRONT_URL = 'https://dhakathreads.example'
const OUT = resolve(import.meta.dirname, '../../../docs/softochain/reports/emails')
mkdirSync(OUT, { recursive: true })

const { db, eq, SHOP, received } = fx
const { processDue } = await import('../src/worker')
const { notify, previewOrder, accountMailer } = await import('../src/notifications')
const { abandonedCartService, queueAbandonedCartEmails } = await import('../src')
const { updateSender } = await import('../src/sender')

function htmlOf(stuffed: string) {
  // SMTP doubles a dot that starts a line; a real server takes it off again, the fake one keeps it
  const raw = stuffed.replace(/\r\n\.\./g, '\r\n.')
  const body = raw.slice(raw.indexOf('\r\n\r\n') + 4)
  if (/^Content-Transfer-Encoding: base64/im.test(raw)) return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
  const qp = body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
  return Buffer.from(qp, 'latin1').toString('utf8')
}

let saved = 0
function save(name: string) {
  const mail = received.at(-1)
  if (!mail) throw new Error(`${name}: nothing arrived at the fake SMTP server`)
  writeFileSync(join(OUT, `${name}.eml`), mail.raw.replace(/\r\n\.\./g, '\r\n.').replace(/\r\n/g, '\n'))
  writeFileSync(join(OUT, `${name}.html`), htmlOf(mail.raw))
  const headers = mail.raw.slice(0, mail.raw.indexOf('\r\n\r\n'))
  const pick = (h: string) => new RegExp(`^${h}:\\s*(.*(?:\\r\\n[ \\t].*)*)`, 'im').exec(headers)?.[1]?.replace(/\r\n\s*/g, ' ')
  const subject = (pick('Subject') ?? '').replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/gi, (_, b: string) => Buffer.from(b, 'base64').toString('utf8'))
  console.log(`✔ ${name}  to=${mail.to.join(',')}  subject=${subject}  list-unsubscribe=${pick('List-Unsubscribe') ? 'yes' : 'no'}`)
  saved++
}

async function orderWithLines(patch: Partial<typeof orders.$inferInsert>) {
  const o = await fx.order({
    currency: 'BDT',
    subtotalCents: 4_150_00,
    shippingCents: 120_00,
    totalCents: 4_270_00,
    phone: '01712345678',
    shippingAddress: {
      firstName: 'Rahim',
      lastName: 'Uddin',
      company: null,
      address1: 'House 12, Road 5, Dhanmondi',
      address2: null,
      city: 'Dhaka',
      province: null,
      countryCode: 'BD',
      zip: '1205',
      phone: '01712345678',
    },
    ...patch,
  } as Partial<typeof orders.$inferInsert>)
  await db.insert(orderItems).values([
    { orderId: o.id, title: 'Handloom cotton panjabi', variantTitle: 'M / Indigo', unitPriceCents: 2_450_00, quantity: 1 },
    { orderId: o.id, title: 'Jamdani scarf', variantTitle: null, unitPriceCents: 850_00, quantity: 2 },
  ])
  await db.insert(orderShippingLines).values({ orderId: o.id, title: 'Inside Dhaka (Pathao)', priceCents: 120_00 })
  return o
}
// The latest order as orders hands it over (read before the event: listeners run inside its transaction)
async function event(name: Parameters<typeof notify>[2]) {
  const [shop] = await db.select().from(shops).where(eq(shops.id, SHOP))
  const view = (await previewOrder(shop!, db)).order
  await notify(db, SHOP, name, () => Promise.resolve(view))
  await processDue(db)
}

await fx.prepareDatabase()
await fx.startSmtp()
try {
  await fx.cleanup()
  fx.resetSmtp()
  const logo = join(OUT, 'logo.svg')
  writeFileSync(
    logo,
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="40"><rect width="40" height="40" rx="8" fill="#0a7d4f"/><text x="20" y="27" font-family="Arial" font-size="20" font-weight="bold" fill="#fff" text-anchor="middle">DT</text><text x="50" y="27" font-family="Arial" font-size="18" font-weight="bold" fill="#18181b">Dhaka Threads</text></svg>\n',
  )
  await db
    .update(shops)
    .set({ name: 'Dhaka Threads', currency: 'BDT', language: 'en', logo: 'logo.svg' /* relative: the saved .html files sit next to it */ })
    .where(eq(shops.id, SHOP))
  await fx.turnOn({ config: fx.smtpConfig({ fromName: 'Dhaka Threads', fromEmail: 'orders@dhakathreads.example' }) })
  await updateSender(SHOP, { accentColor: '#0a7d4f', replyTo: 'support@dhakathreads.example' }, db)

  // 1. Order placed (manual payment, English)
  const en = await orderWithLines({ email: 'rahim@example.test' })
  await event('order.created')
  save('01-order-confirmation-en')

  // 2. Payment received (bKash marked paid)
  await event('order.paid')
  save('02-payment-received-en')

  // 3. Shipped with tracking, in Bangla (a second order placed in Bangla)
  await db.delete(orders).where(eq(orders.id, en.id))
  const bn = await orderWithLines({ email: 'karim@example.test', languageCode: 'bn', fulfillmentStatus: 'fulfilled' })
  await db.insert(fulfillments).values({
    orderId: bn.id,
    trackingCompany: 'Pathao Courier',
    trackingNumber: 'PTH-24-778899',
    trackingUrl: 'https://merchant.pathao.com/tracking?consignment_id=PTH-24-778899',
  })
  await event('order.fulfilled')
  save('03-shipped-bn')

  // 4. Delivered, 5. Refunded (Bangla order)
  await db.update(fulfillments).set({ deliveredAt: new Date() }).where(eq(fulfillments.orderId, bn.id))
  await event('order.delivered')
  save('04-delivered-bn')
  await db.update(orders).set({ financialStatus: 'refunded' }).where(eq(orders.id, bn.id))
  await event('order.refunded')
  save('05-refunded-bn')

  // 6–8. Abandoned cart, the 1 h / 24 h / 72 h sequence
  await abandonedCartService.updateSettings(SHOP, { enabled: true }, db)
  const cart = await fx.cart({ idleMinutes: 61, email: 'shopper@example.test', lines: 2 })
  for (const [i, minutes] of [61, 24 * 60 + 1, 72 * 60 + 1].entries()) {
    await db.update(carts).set({ updatedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(carts.id, cart.id))
    await queueAbandonedCartEmails(db)
    await processDue(db)
    save(`0${6 + i}-abandoned-cart-${i + 1}-en`)
  }

  // 9–11. Account emails
  const mailer = accountMailer(SHOP, db)
  const person = { email: 'nusrat@example.test', name: 'Nusrat Jahan' }
  await mailer.verify(person.email, 'sample-verify-token', person)
  save('09-confirm-email-en')
  await mailer.welcome(person)
  await processDue(db)
  save('10-welcome-en')
  await accountMailer(SHOP, db, 'bn').reset(person.email, 'sample-reset-token', person)
  save('11-password-reset-bn')

  console.log(`\n${saved} emails received by the fake SMTP server, written to ${OUT}`)
} finally {
  await fx.cleanup()
  await fx.stopSmtp()
  setImmediate(() => process.exit())
}
