// How a shop sends email (Settings → Email): any SMTP server. Off by default; messages are then only logged.
// email_deliveries points at orders and carts: that is why this module sits above them.
import { sql } from 'drizzle-orm'
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'
import { carts } from '@shopnex/cart/schema'
import { orders } from '@shopnex/orders/schema'

// Presets only prefill the form; every provider is configured the same way (all of them offer SMTP)
export const SMTP_PRESETS = ['resend', 'postmark', 'sendgrid', 'mailgun', 'ses', 'brevo', 'gmail', 'other'] as const
export type SmtpPreset = (typeof SMTP_PRESETS)[number]

export type SmtpConfig = {
  preset: SmtpPreset
  host: string
  /** 465 = TLS from the start; anything else upgrades with STARTTLS (required when logging in) */
  port: number
  /** Empty = no login (a local relay or Mailpit) */
  username: string
  fromName: string
  fromEmail: string
}

export const emailSettings = pgTable('email_settings', {
  shopId: text('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  config: jsonb('config').$type<SmtpConfig>().notNull(),
  // AES-256-GCM, keyed from SHOPNEX_SECRET (see @shopnex/db/secrets); null without a login
  password: text('password'),
  // Off keeps the setup, so switching back on doesn't mean typing it again
  active: boolean('active').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export type EmailSettings = typeof emailSettings.$inferSelect

// Emails ShopNex sends by itself (Settings → Notifications). `layout` wraps every other one (header, footer).
export const NOTIFICATIONS = [
  'order_confirmation',
  'shipping_confirmation',
  'order_cancelled',
  'staff_order',
  'login_code',
  'abandoned_cart',
  // SoftoChain: the rest of a Shopify shop's customer emails
  'payment_received',
  'order_delivered',
  'order_refunded',
  'customer_welcome',
  'customer_verify',
  'password_reset',
  'layout',
] as const

/** Notifications that are marketing (they carry an unsubscribe link and List-Unsubscribe header); all others are transactional */
export const MARKETING_NOTIFICATIONS: readonly Notification[] = ['abandoned_cart']
export type Notification = (typeof NOTIFICATIONS)[number]

// A shop's edits to a notification's Liquid. No row, or null subject/body = the built-in default.
export const emailTemplates = pgTable(
  'email_templates',
  {
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    notification: text('notification').$type<Notification>().notNull(),
    subject: text('subject'),
    body: text('body'),
    enabled: boolean('enabled').notNull().default(true),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.notification] })],
)

export type EmailTemplate = typeof emailTemplates.$inferSelect

// Emails a shop writes itself (Settings → Notifications → Your own emails), for automations to send. Unlike the built-in
// ones they have no default and no fixed event: the Liquid is theirs, and the same layout wraps it.
export const emailCustomTemplates = pgTable(
  'email_custom_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('email_custom_templates_shop_idx').on(t.shopId)],
)

export type EmailCustomTemplate = typeof emailCustomTemplates.$inferSelect

// What an email in the outbox is: one of the built-in notifications, or a custom email an automation sent
export type DeliveryKind = Notification | 'custom'

export const EMAIL_DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'skipped'] as const
export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number]

// Outbox: queued in the transaction that changed the order, rendered then (a snapshot), sent by the worker.
// timestamptz: the worker compares these with JS dates, like webhook deliveries.
export const emailDeliveries = pgTable(
  'email_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    notification: text('notification').$type<DeliveryKind>().notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'cascade' }),
    // Abandoned cart reminders belong to a checkout, not an order
    cartId: uuid('cart_id').references(() => carts.id, { onDelete: 'cascade' }),
    to: text('to').notNull(),
    subject: text('subject').notNull(),
    html: text('html').notNull(),
    status: text('status').$type<EmailDeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    lastError: text('last_error'),
    // Abandoned cart sequence: which reminder of the sequence this is (0 = first). Always 0 for other emails.
    step: integer('step').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('email_deliveries_due_idx').on(t.status, t.nextAttemptAt),
    index('email_deliveries_shop_created_idx').on(t.shopId, t.createdAt),
    // Each order gets a notification once per recipient, however often its event fires
    uniqueIndex('email_deliveries_order_once_idx')
      .on(t.orderId, t.notification, t.to)
      .where(sql`${t.orderId} is not null`),
    // A checkout gets each reminder of the sequence once, however often the detector runs
    uniqueIndex('email_deliveries_cart_step_once_idx')
      .on(t.cartId, t.notification, t.step)
      .where(sql`${t.cartId} is not null`),
  ],
)

export type EmailDelivery = typeof emailDeliveries.$inferSelect

// Settings → Notifications → Abandoned cart emails. Off by default; the delay is how long a checkout with an
// email must sit untouched before the reminder is queued.
export const abandonedCartSettings = pgTable('abandoned_cart_settings', {
  shopId: text('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  delayMinutes: integer('delay_minutes').notNull().default(60),
  // The whole sequence, minutes after the cart went quiet (SoftoChain: 1 h, 24 h, 72 h). The first equals delayMinutes.
  stepsMinutes: jsonb('steps_minutes').$type<number[]>().notNull().default([60, 1440, 4320]),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export type AbandonedCartSettings = typeof abandonedCartSettings.$inferSelect

// Addresses that unsubscribed from reminders (the link in every one), per shop
export const emailSuppressions = pgTable(
  'email_suppressions',
  {
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.email] })],
)

// SoftoChain: who a shop's email comes from when it uses the platform sender (no SMTP of its own), and an optional sending
// domain of its own. Until the domain's DNS records check out, mail goes from the platform address with the shop's name and
// its reply-to; after, from an address at the shop's domain, DKIM-signed with the key below.
export const emailSender = pgTable('email_sender', {
  shopId: text('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  // Empty = the shop's name
  fromName: text('from_name'),
  // Where customer replies go (the platform address doesn't read mail)
  replyTo: text('reply_to'),
  // Button and link colour in the email layout, #rrggbb
  accentColor: text('accent_color'),
  // Sending domain (e.g. mail.myshop.com or myshop.com) and the local part used on it
  domain: text('domain'),
  fromLocalPart: text('from_local_part').notNull().default('orders'),
  dkimSelector: text('dkim_selector'),
  dkimPublicKey: text('dkim_public_key'),
  // AES-256-GCM like the SMTP password
  dkimPrivateKey: text('dkim_private_key'),
  domainVerifiedAt: timestamp('domain_verified_at', { withTimezone: true }),
  // The last check, record by record, for the admin
  dnsCheck: jsonb('dns_check').$type<{ record: string; ok: boolean; found: string | null }[]>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export type EmailSender = typeof emailSender.$inferSelect
