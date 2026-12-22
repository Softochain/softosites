// Order status by SMS: an interface for a Bangladeshi SMS gateway (SSL Wireless, BulkSMSBD, Alpha SMS, …), off by default.
// Nothing is sent until a process registers a gateway with setSmsGateway: there is no built-in provider, no setting, and no
// table, so an install that doesn't plug one in behaves exactly as before. Texts are short (one SMS segment where the
// language allows) and in the language the customer ordered in.
import { type Conn } from '@shopnex/db'
import { shops } from '@shopnex/core/schema'
import { eq } from 'drizzle-orm'
import type { OrderEvent } from '@shopnex/orders'
import { localeOf, type EmailLocale } from './defaults'
import { log } from './log'
import type { OrderView } from './notifications'

export interface SmsMessage {
  shopId: string
  /** E.164, e.g. +8801712345678 */
  to: string
  text: string
  /** What the message is about, for the gateway's own logs */
  event: OrderEvent
  orderId: string
}

/** What a gateway adapter implements. `send` throws when the gateway refuses; the failure is logged, never retried. */
export interface SmsGateway {
  readonly name: string
  send(message: SmsMessage): Promise<void>
}

let gateway: SmsGateway | null = null

/** Plugs a gateway in (null takes it out). Until one is set, order SMS is off. */
export function setSmsGateway(next: SmsGateway | null) {
  gateway = next
}

export const smsGateway = () => gateway

/** A Bangladeshi mobile number as +8801XXXXXXXXX, or null (landlines and other countries are not texted) */
export function bdMobile(raw: string | null | undefined) {
  if (!raw) return null
  const digits = raw.replace(/[\s\-().]/g, '').replace(/^\+/, '')
  const local = digits.startsWith('880') ? digits.slice(3) : digits.startsWith('0') ? digits.slice(1) : digits
  return /^1[3-9]\d{8}$/.test(local) ? `+880${local}` : null
}

const TEXTS: Record<EmailLocale, Partial<Record<OrderEvent, string>>> = {
  en: {
    'order.created': '{shop}: order #{number} received. Total {total}. We will update you here.',
    'order.paid': '{shop}: payment for order #{number} received. We are preparing it now.',
    'order.fulfilled': '{shop}: order #{number} is on its way.{tracking}',
    'order.delivered': '{shop}: order #{number} was delivered. Thank you!',
    'order.cancelled': '{shop}: order #{number} was cancelled.',
    'order.refunded': '{shop}: a refund for order #{number} was issued.',
  },
  bn: {
    'order.created': '{shop}: অর্ডার #{number} পেয়েছি। মোট {total}। আপডেট এখানেই জানাব।',
    'order.paid': '{shop}: অর্ডার #{number} এর পেমেন্ট পেয়েছি। অর্ডার প্রস্তুত হচ্ছে।',
    'order.fulfilled': '{shop}: অর্ডার #{number} পাঠানো হয়েছে।{tracking}',
    'order.delivered': '{shop}: অর্ডার #{number} ডেলিভারি হয়েছে। ধন্যবাদ!',
    'order.cancelled': '{shop}: অর্ডার #{number} বাতিল হয়েছে।',
    'order.refunded': '{shop}: অর্ডার #{number} এর টাকা ফেরত দেওয়া হয়েছে।',
  },
}

/** The text for an order event, or null when the event sends none */
export function smsText(event: OrderEvent, order: OrderView, shopName: string, locale: EmailLocale) {
  const template = TEXTS[locale][event]
  if (!template) return null
  const total = new Intl.NumberFormat(locale === 'bn' ? 'bn-BD' : 'en', {
    style: 'currency',
    currency: order.currency,
  }).format(order.totalCents / 100)
  const tracking = order.fulfillments.at(-1)?.trackingNumber
  const track = tracking ? (locale === 'bn' ? ` ট্র্যাকিং: ${tracking}` : ` Tracking: ${tracking}`) : ''
  return template
    .replace('{shop}', shopName.slice(0, 30))
    .replace('{number}', String(order.orderNumber))
    .replace('{total}', total)
    .replace('{tracking}', track)
}

/**
 * Texts the customer about an order event, when a gateway is plugged in. Sent after the order's transaction commits
 * would be ideal; as listeners run inside it, the send is started in the background instead so a slow gateway never
 * holds the order's locks, and a gateway error never fails the order change.
 */
export async function notifySms(
  conn: Conn,
  shopId: string,
  event: OrderEvent,
  load: () => Promise<OrderView | null>,
) {
  const current = gateway
  if (!current) return
  try {
    const order = await load()
    if (!order) return
    const to = bdMobile(order.phone ?? order.shippingAddress?.phone ?? order.customer?.phone)
    if (!to) return
    const [shop] = await conn.select({ name: shops.name, language: shops.language }).from(shops).where(eq(shops.id, shopId))
    if (!shop) return
    const text = smsText(event, order, shop.name, localeOf(order.languageCode ?? shop.language))
    if (!text) return
    void current
      .send({ shopId, to, text, event, orderId: order.id })
      .catch((err) => log.warn({ err, shopId, event, gateway: current.name }, 'order SMS failed'))
  } catch (err) {
    log.warn({ err, shopId, event }, 'order SMS skipped')
  }
}
