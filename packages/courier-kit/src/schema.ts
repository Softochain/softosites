// The tables every courier app keeps, in the app's own Postgres schema (each app passes its schema name).
// The app's own src/schema.ts calls courierTables('app_<courier>') so drizzle-kit can generate its migration.
import { boolean, index, integer, pgSchema, primaryKey, serial, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

export function courierTables(schemaName: string) {
  const s = pgSchema(schemaName)
  const consignments = s.table(
    'consignments',
    {
      instance: text().notNull(),
      shopId: text('shop_id').notNull(),
      orderId: text('order_id').notNull(),
      orderNumber: integer('order_number').notNull(),
      /** What we sent as the merchant's reference */
      reference: text().notNull(),
      consignmentId: text('consignment_id'),
      trackingCode: text('tracking_code'),
      trackingUrl: text('tracking_url'),
      /** Unguessable id in the public printable label's address */
      labelToken: text('label_token').notNull(),
      codAmount: integer('cod_amount').notNull().default(0),
      recipientName: text('recipient_name').notNull().default(''),
      recipientPhone: text('recipient_phone').notNull().default(''),
      recipientAddress: text('recipient_address').notNull().default(''),
      weightKg: text('weight_kg').notNull().default('0.5'),
      /** booking: being booked right now, so a double click can't book twice; booked: has a consignment; failed: booking failed */
      state: text().notNull(),
      status: text().notNull().default('booked'),
      rawStatus: text('raw_status'),
      error: text(),
      createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
      updatedAt: timestamp('updated_at', { mode: 'string' }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ columns: [t.instance, t.shopId, t.orderId] }),
      uniqueIndex('consignments_label_token').on(t.labelToken),
      index('consignments_cid').on(t.instance, t.shopId, t.consignmentId),
      index('consignments_ref').on(t.instance, t.shopId, t.reference),
    ],
  )
  /** One row per fulfilment event kind per order: the unique key makes publishing an event idempotent */
  const events = s.table(
    'events',
    {
      id: serial().primaryKey(),
      instance: text().notNull(),
      shopId: text('shop_id').notNull(),
      orderId: text('order_id').notNull(),
      kind: text().notNull(),
      status: text().notNull(),
      rawStatus: text('raw_status'),
      message: text(),
      source: text().notNull(),
      /** Whether the order was updated for it (a shipped event fulfils the order) */
      applied: boolean().notNull().default(false),
      createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
    },
    (t) => [uniqueIndex('events_once').on(t.instance, t.shopId, t.orderId, t.kind)],
  )
  /** The address a courier calls: an unguessable token tells which shop it is for */
  const hooks = s.table(
    'hooks',
    {
      token: text().primaryKey(),
      instance: text().notNull(),
      shopId: text('shop_id').notNull(),
    },
    (t) => [uniqueIndex('hooks_shop').on(t.instance, t.shopId)],
  )
  return { consignments, events, hooks }
}

export type CourierTables = ReturnType<typeof courierTables>
