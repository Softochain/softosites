// The storefront gate (A1) and the limit check (A3), registered on the kit hooks that core calls. Core knows only the
// hook names; this module is the one that fills them in. Listeners use the connection they are given (never `db`):
// the embedded database has a single connection and a read on `db` inside a transaction would wait for ever.
import { and, eq, ne, sql } from 'drizzle-orm'
import { db, type Conn } from '@shopnex/db'
import { products } from '@shopnex/catalog/schema'
import { files } from '@shopnex/files/schema'
import { shopLimit, storefrontGate, type StorefrontRefusal } from '@shopnex/tenancy'
import { shopDomains, shopInvitations, shopMembers } from '@shopnex/tenancy/schema'
import { aiMeter, meterAi } from './ai-meter'
import { SoftochainError } from './errors'
import { registerFeatureGate } from './features'
import { registerStatusGate } from './status-gate'
import { LIMIT_LABEL, exceeds, formatBytes, limitOf, limitsOf, type LimitedResource } from './plans'
import { softochainShops } from './softochain.schema'

export type { StorefrontRefusal }
// `adding` is a count, or bytes for storage. `current` lets a module whose table this one does not know (landing pages)
// pass its own count; without it the count is read here.
export type ShopLimitPayload = { shopId: string; resource: LimitedResource; adding?: number; current?: number }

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

/** A preview (or an ended preview) that has not been paid for: only the chat builder is open to its customer */
export async function isUnpaid(conn: Conn, shopId: string): Promise<boolean> {
  const [row] = await conn.select({ status: softochainShops.status }).from(softochainShops).where(eq(softochainShops.shopId, shopId))
  return row?.status === 'trial' || row?.status === 'expired'
}

async function currentCount(conn: Conn, shopId: string, resource: LimitedResource) {
  if (resource === 'products') {
    return conn.$count(products, and(eq(products.shopId, shopId), ne(products.status, 'archived')))
  }
  if (resource === 'domains') return conn.$count(shopDomains, eq(shopDomains.shopId, shopId))
  if (resource === 'storage') {
    const [row] = await conn
      .select({ bytes: sql<string | number | null>`coalesce(sum(${files.size}), 0)` })
      .from(files)
      .where(eq(files.shopId, shopId))
    return Number(row?.bytes ?? 0)
  }
  if (resource === 'landingPages') return 0 // the landing module passes `current`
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
  const limit = limitOf(limitsOf(row), input.resource)
  if (limit === null) return
  const current = input.current ?? (await currentCount(conn, input.shopId, input.resource))
  if (!exceeds(limit, current, input.adding ?? 1)) return
  if (input.resource === 'storage') {
    throw new SoftochainError(
      'LIMIT_REACHED',
      `Your plan includes ${formatBytes(limit)} of storage and ${formatBytes(current)} is used, so this file does not fit. ` +
        'Delete images you no longer use, or upgrade the plan for more storage.',
    )
  }
  throw new SoftochainError(
    'LIMIT_REACHED',
    `Your plan allows ${limit} ${LIMIT_LABEL[input.resource]}. Upgrade the plan to add more.`,
  )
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
