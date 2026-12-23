// The app's tables, in its own Postgres schema next to ShopNex's. The sale itself is a ShopNex order (channel pos,
// stock through the orders module); this schema keeps what only the counter needs: registers, the cash sessions opened
// and closed on them (float, counted cash, X/Z numbers), a log of every sale and return rung up (for the X/Z report and
// for offline replays: one row per client key), and carts put on hold. Rows are scoped to a shop of an instance.
// Change them here, then `pnpm generate` writes the migration into ./drizzle; the app applies it on start.
import { bigint, boolean, index, integer, jsonb, pgSchema, text, unique, uniqueIndex } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const SCHEMA = 'app_pos'
const posSchema = pgSchema(SCHEMA)

export const registers = posSchema.table(
  'registers',
  {
    id: text().primaryKey(),
    instance: text().notNull(),
    shopId: text('shop_id').notNull(),
    name: text().notNull(),
    /** Where the till stands (branch, counter): printed on receipts */
    location: text().notNull().default(''),
    active: boolean().notNull().default(true),
    /** The last Z report number taken on this register */
    zCount: integer('z_count').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => [index('registers_shop_idx').on(t.instance, t.shopId)],
)

export const sessions = posSchema.table(
  'sessions',
  {
    id: text().primaryKey(),
    instance: text().notNull(),
    shopId: text('shop_id').notNull(),
    registerId: text('register_id').notNull(),
    openedBy: text('opened_by').notNull(),
    openedAt: bigint('opened_at', { mode: 'number' }).notNull(),
    openingFloatCents: integer('opening_float_cents').notNull(),
    closedBy: text('closed_by'),
    closedAt: bigint('closed_at', { mode: 'number' }),
    countedCashCents: integer('counted_cash_cents'),
    /** The Z report, frozen when the session closes */
    zReport: jsonb('z_report'),
    zNumber: integer('z_number'),
    note: text(),
  },
  (t) => [
    // One open session per register at a time
    uniqueIndex('sessions_one_open_idx')
      .on(t.instance, t.shopId, t.registerId)
      .where(sql`${t.closedAt} is null`),
    index('sessions_register_idx').on(t.instance, t.shopId, t.registerId, t.openedAt),
  ],
)

export const sales = posSchema.table(
  'sales',
  {
    id: text().primaryKey(),
    instance: text().notNull(),
    shopId: text('shop_id').notNull(),
    /** The client's key for this sale or return: a replay of the same key is the same row */
    clientKey: text('client_key').notNull(),
    kind: text().notNull(),
    sessionId: text('session_id'),
    registerId: text('register_id'),
    orderId: text('order_id').notNull(),
    orderNumber: integer('order_number'),
    cashier: text().notNull(),
    totalCents: integer('total_cents').notNull(),
    discountCents: integer('discount_cents').notNull().default(0),
    taxCents: integer('tax_cents').notNull().default(0),
    changeCents: integer('change_cents').notNull().default(0),
    dueCents: integer('due_cents').notNull().default(0),
    /** [{ method, amountCents, reference }] as kept on the order (cash net of change) */
    tenders: jsonb().notNull(),
    stockConflict: boolean('stock_conflict').notNull().default(false),
    offline: boolean().notNull().default(false),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => [
    unique('sales_client_key').on(t.instance, t.shopId, t.clientKey),
    index('sales_session_idx').on(t.sessionId),
    index('sales_shop_time_idx').on(t.instance, t.shopId, t.createdAt),
  ],
)

export const heldCarts = posSchema.table(
  'held_carts',
  {
    id: text().primaryKey(),
    instance: text().notNull(),
    shopId: text('shop_id').notNull(),
    registerId: text('register_id'),
    label: text().notNull(),
    cart: jsonb().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (t) => [index('held_carts_shop_idx').on(t.instance, t.shopId, t.createdAt)],
)
