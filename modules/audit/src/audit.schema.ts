// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// Audit log (SoftoChain WS-8): one row per admin action that changed something (every admin route that is not a read),
// who did it (a staff member, or an API token / app), from where, and on what. Kept per shop; never written by reads.
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { shops, user } from '@shopnex/core/schema'

export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    // Null for an API token, or once the account is deleted (name and email stay)
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    actorName: text('actor_name'),
    actorEmail: text('actor_email'),
    // staff | token | superadmin
    actorType: text('actor_type').notNull().default('staff'),
    // The admin area (orders, products…) and the action in it: "orders.cancel", "products.update"
    area: text('area').notNull(),
    action: text('action').notNull(),
    method: text('method').notNull(),
    // The record it was done to, when the route names one
    resourceId: text('resource_id'),
    // A few safe input fields (never passwords, secrets or tokens)
    details: jsonb('details').$type<Record<string, unknown>>(),
    ip: text('ip'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('audit_log_shop_created_idx').on(t.shopId, t.createdAt),
    index('audit_log_shop_user_idx').on(t.shopId, t.userId),
  ],
)

export type AuditEntry = typeof auditLog.$inferSelect
