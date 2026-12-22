// SoftoChain: a shop's Bangladesh shipping zones (Settings → Shipping) and the quotes checkout and landing pages use.
// Matching and pricing are the pure functions in ./bd/zones.ts; this file stores zones and weighs carts.
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { productVariants } from '@shopnex/catalog/schema'
import { shippingZones, type ShippingZone } from './cart.schema'
import { defaultBdZones, parcelWeight, quoteAddress, type WeightTier, type ZoneQuote } from './bd/zones'
import { bdDistrict, bdThana } from './bd/geo'

/** Rate ids for zone rates: kept apart from flat rates (uuid) and carrier rates (carrier:…) */
export const ZONE_RATE_PREFIX = 'zone:'
export const isZoneRateId = (id: string | null | undefined) => !!id?.startsWith(ZONE_RATE_PREFIX)
export const zoneRateId = (zoneId: string) => `${ZONE_RATE_PREFIX}${zoneId}`

export type ZoneInput = {
  name: string
  districtIds?: string[]
  thanaIds?: string[]
  fallback?: boolean
  priceCents: number
  weightTiers?: WeightTier[]
  extraPerKgCents?: number
  freeAboveCents?: number | null
  minDays?: number | null
  maxDays?: number | null
  estimateText?: string | null
  active?: boolean
  position?: number
}

export class ZoneError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZoneError'
  }
}

// Unknown ids are dropped (the dataset is the authority), tiers sorted, blank text nulled
function clean(input: Partial<ZoneInput>) {
  const out: Partial<typeof shippingZones.$inferInsert> = {}
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (!name) throw new ZoneError('Give the zone a name')
    out.name = name
  }
  if (input.districtIds) out.districtIds = [...new Set(input.districtIds)].filter((id) => bdDistrict(id))
  if (input.thanaIds) out.thanaIds = [...new Set(input.thanaIds)].filter((id) => bdThana(id))
  if (input.fallback !== undefined) out.fallback = input.fallback
  if (input.priceCents !== undefined) out.priceCents = Math.max(0, Math.round(input.priceCents))
  if (input.weightTiers) {
    out.weightTiers = input.weightTiers
      .filter((t) => t.upToGrams > 0)
      .map((t) => ({ upToGrams: Math.round(t.upToGrams), priceCents: Math.max(0, Math.round(t.priceCents)) }))
      .sort((a, b) => a.upToGrams - b.upToGrams)
  }
  if (input.extraPerKgCents !== undefined) out.extraPerKgCents = Math.max(0, Math.round(input.extraPerKgCents))
  if (input.freeAboveCents !== undefined) out.freeAboveCents = input.freeAboveCents
  if (input.minDays !== undefined) out.minDays = input.minDays
  if (input.maxDays !== undefined) out.maxDays = input.maxDays
  if (input.estimateText !== undefined) out.estimateText = input.estimateText?.trim() || null
  if (input.active !== undefined) out.active = input.active
  if (input.position !== undefined) out.position = input.position
  return out
}

export async function list(shopId: string, opts: { activeOnly?: boolean }, conn: Conn): Promise<ShippingZone[]> {
  return conn
    .select()
    .from(shippingZones)
    .where(and(eq(shippingZones.shopId, shopId), opts.activeOnly ? eq(shippingZones.active, true) : undefined))
    .orderBy(asc(shippingZones.position), asc(shippingZones.createdAt))
}

export async function create(shopId: string, input: ZoneInput, conn: Conn) {
  const values = clean(input)
  const [row] = await conn
    .insert(shippingZones)
    .values({ ...values, shopId, name: values.name!, priceCents: values.priceCents ?? 0 })
    .returning()
  return row!
}

export async function update(shopId: string, id: string, input: Partial<ZoneInput>, conn: Conn) {
  const [row] = await conn
    .update(shippingZones)
    .set({ ...clean(input), updatedAt: sql`now()` })
    .where(and(eq(shippingZones.shopId, shopId), eq(shippingZones.id, id)))
    .returning()
  return row ?? null
}

export async function remove(shopId: string, id: string, conn: Conn) {
  const rows = await conn
    .delete(shippingZones)
    .where(and(eq(shippingZones.shopId, shopId), eq(shippingZones.id, id)))
    .returning({ id: shippingZones.id })
  return rows.length > 0
}

/** Creates the usual inside Dhaka / sub-area / outside Dhaka zones, only when the shop has none yet */
export async function createDefaults(shopId: string, conn: Conn) {
  const existing = await list(shopId, {}, conn)
  if (existing.length > 0) return existing
  await conn.insert(shippingZones).values(defaultBdZones().map((z) => ({ ...z, shopId })))
  return list(shopId, {}, conn)
}

/** The parcel's weight from its variants; null when any variant's weight is unknown */
export async function cartWeight(shopId: string, lines: { variantId: string; quantity: number }[], conn: Conn) {
  if (lines.length === 0) return 0
  const rows = await conn
    .select({ id: productVariants.id, weightGrams: productVariants.weightGrams })
    .from(productVariants)
    .where(
      and(
        eq(productVariants.shopId, shopId),
        inArray(
          productVariants.id,
          lines.map((l) => l.variantId),
        ),
      ),
    )
  const weight = new Map(rows.map((r) => [r.id, r.weightGrams]))
  return parcelWeight(lines.map((l) => ({ weightGrams: weight.get(l.variantId) ?? null, quantity: l.quantity })))
}

export type BdDestination = { districtId?: string | null; thanaId?: string | null }

/**
 * The zone price for a cart going to a Bangladeshi address, or null when the shop has no zone for it (or the address
 * has no district or thana yet). Landing-page order forms call this too.
 */
export async function quote(
  shopId: string,
  destination: BdDestination,
  cart: { subtotalCents: number; lines: { variantId: string; quantity: number }[] },
  conn: Conn,
): Promise<ZoneQuote | null> {
  if (!destination.districtId && !destination.thanaId) return null
  const zones = await list(shopId, { activeOnly: true }, conn)
  if (zones.length === 0) return null
  const weightGrams = await cartWeight(shopId, cart.lines, conn)
  return quoteAddress(zones, destination, { subtotalCents: cart.subtotalCents, weightGrams })
}
