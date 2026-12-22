// The storefront gate (A1) and the limit check (A3), registered on the kit hooks that core calls. Core knows only the
// hook names; this module is the one that fills them in. Listeners use the connection they are given (never `db`):
// the embedded database has a single connection and a read on `db` inside a transaction would wait for ever.
import { and, eq, ne, sql } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { products } from '@shopnex/catalog/schema'
import { shopLimit, storefrontGate, type StorefrontRefusal } from '@shopnex/tenancy'
import { shopDomains, shopInvitations, shopMembers } from '@shopnex/tenancy/schema'
import { aiMeter, meterAi } from './ai-meter'
import { SoftochainError } from './errors'
import { registerFeatureGate } from './features'
import { registerStatusGate } from './status-gate'
import { LIMIT_LABEL, exceeds, limitsOf, type LimitedResource } from './plans'
import { softochainShops } from './softochain.schema'

export type { StorefrontRefusal }
export type ShopLimitPayload = { shopId: string; resource: LimitedResource; adding?: number }

// The hooks are declared by tenancy (core calls them by name); this module only listens
export { shopLimit, storefrontGate }

/** Why the storefront must refuse this shop, or null when it may be served. A shop with no row is not ours: served. */
export async function refusalFor(conn: Conn, shopId: string, now = new Date()): Promise<StorefrontRefusal | null> {
  const [row] = await conn
    .select({ status: softochainShops.status, trialEndsAt: softochainShops.trialEndsAt })
    .from(softochainShops)
    .where(eq(softochainShops.shopId, shopId))
  if (!row) return null
  if (row.status === 'suspended') return 'shop_suspended'
  if (row.status === 'deleted') return 'shop_deleted'
  if (row.status === 'expired') return 'shop_expired'
  // A trial that ended counts as over even before the sweeper has marked it
  if (row.status === 'trial' && row.trialEndsAt && row.trialEndsAt.getTime() <= now.getTime()) return 'shop_expired'
  return null
}

async function currentCount(conn: Conn, shopId: string, resource: LimitedResource) {
  if (resource === 'products') {
    return conn.$count(products, and(eq(products.shopId, shopId), ne(products.status, 'archived')))
  }
  if (resource === 'domains') return conn.$count(shopDomains, eq(shopDomains.shopId, shopId))
  const members = await conn.$count(shopMembers, eq(shopMembers.organizationId, shopId))
  const pending = await conn.$count(
    shopInvitations,
    and(eq(shopInvitations.organizationId, shopId), eq(shopInvitations.status, 'pending'), sql`${shopInvitations.expiresAt} > now()`),
  )
  return members + pending
}

/** Throws LIMIT_REACHED when adding would pass the shop's plan limit. No row: unlimited. */
export async function assertWithinLimit(conn: Conn, input: ShopLimitPayload) {
  const [row] = await conn.select().from(softochainShops).where(eq(softochainShops.shopId, input.shopId))
  if (!row) return
  const limit = limitsOf(row)[input.resource]
  if (limit === null) return
  const current = await currentCount(conn, input.shopId, input.resource)
  if (exceeds(limit, current, input.adding ?? 1)) {
    throw new SoftochainError(
      'LIMIT_REACHED',
      `Your plan allows ${limit} ${LIMIT_LABEL[input.resource]}. Upgrade the plan to add more.`,
    )
  }
}

let registered = false
export function registerHooks() {
  if (registered) return
  registered = true
  storefrontGate.on('softochain', async (conn, payload) => {
    const refusal = await refusalFor(conn, payload.shopId)
    if (refusal) payload.refusal = refusal
  })
  shopLimit.on('softochain', (conn, payload) => assertWithinLimit(conn, payload))
  // Every AI run: the plan's daily limit before the call, the tokens after (H5)
  aiMeter.on('softochain', (conn, payload) => meterAi(conn, payload))
  // Shop routes of a feature that is off answer 403 (admin) or 404 (storefront)
  registerFeatureGate(db)
  // H4: suspended and ended shops are read-only in the admin and the token API, deleted ones are refused (403)
  registerStatusGate(db)
}
