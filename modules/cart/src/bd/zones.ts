// SoftoChain: shipping zones for Bangladesh. A zone covers thanas and/or districts (or everything left: the fallback)
// and prices a parcel by weight tiers, with an optional per-kg charge past the last tier and a free-shipping threshold.
// Pure, so the server, the hosted checkout's live preview and the landing order form compute the same price.
import { bdThana, DHAKA_DISTRICT_ID, DHAKA_SUBURB_DISTRICT_IDS, thanasOf } from './geo'

export interface WeightTier {
  /** The tier covers parcels up to and including this weight */
  upToGrams: number
  priceCents: number
}

export interface ZoneRule {
  id: string
  name: string
  districtIds: string[]
  thanaIds: string[]
  /** Covers every BD address no other zone covers */
  fallback: boolean
  /** Price when there are no tiers, or the parcel's weight is unknown */
  priceCents: number
  weightTiers: WeightTier[]
  /** Past the last tier: this much per started kg over it */
  extraPerKgCents: number
  freeAboveCents: number | null
  minDays: number | null
  maxDays: number | null
  /** Overrides the generated estimate, e.g. "Same day if ordered before 2pm" */
  estimateText: string | null
  active: boolean
  position: number
}

export interface ZoneQuote {
  zoneId: string
  name: string
  priceCents: number
  /** Price before the free-shipping threshold, for "Free (was ৳120)" */
  basePriceCents: number
  free: boolean
  estimate: string | null
  /** Spend this much more for free shipping, when the zone has a threshold */
  freeShippingGapCents: number | null
}

/**
 * The zone that covers an address: a zone naming the thana beats one naming the district, which beats the
 * fallback; ties go to the lowest position. Inactive zones never match.
 */
export function matchZone<Z extends ZoneRule>(
  zones: Z[],
  address: { districtId?: string | null; thanaId?: string | null },
): Z | null {
  const active = zones.filter((z) => z.active).sort((a, b) => a.position - b.position)
  const thanaId = address.thanaId ?? null
  // The district can be inferred from the thana
  const districtId = address.districtId ?? bdThana(thanaId)?.districtId ?? null
  if (thanaId) {
    const zone = active.find((z) => z.thanaIds.includes(thanaId))
    if (zone) return zone
  }
  if (districtId) {
    const zone = active.find((z) => z.districtIds.includes(districtId))
    if (zone) return zone
  }
  return active.find((z) => z.fallback) ?? null
}

/** The zone's price for a parcel; weight null (unknown) uses the flat price */
export function zonePrice(zone: ZoneRule, weightGrams: number | null): number {
  const tiers = [...zone.weightTiers].sort((a, b) => a.upToGrams - b.upToGrams)
  if (weightGrams === null || tiers.length === 0) return zone.priceCents
  const tier = tiers.find((t) => weightGrams <= t.upToGrams)
  if (tier) return tier.priceCents
  const last = tiers[tiers.length - 1]!
  const extraKg = Math.ceil((weightGrams - last.upToGrams) / 1000)
  return last.priceCents + extraKg * zone.extraPerKgCents
}

/** "Delivery in 1–2 days" style text, or the zone's own wording */
export function deliveryEstimate(zone: Pick<ZoneRule, 'minDays' | 'maxDays' | 'estimateText'>): string | null {
  if (zone.estimateText?.trim()) return zone.estimateText.trim()
  const { minDays, maxDays } = zone
  if (minDays === null && maxDays === null) return null
  const lo = minDays ?? maxDays!
  const hi = maxDays ?? minDays!
  if (lo === hi) return lo === 0 ? 'Same-day delivery' : `Delivery in ${lo} ${lo === 1 ? 'day' : 'days'}`
  return `Delivery in ${lo}–${hi} days`
}

export function quoteZone(zone: ZoneRule, input: { subtotalCents: number; weightGrams: number | null }): ZoneQuote {
  const basePriceCents = zonePrice(zone, input.weightGrams)
  const threshold = zone.freeAboveCents
  const free = threshold !== null && input.subtotalCents >= threshold
  return {
    zoneId: zone.id,
    name: zone.name,
    priceCents: free ? 0 : basePriceCents,
    basePriceCents,
    free,
    estimate: deliveryEstimate(zone),
    freeShippingGapCents: threshold !== null && !free ? threshold - input.subtotalCents : null,
  }
}

/** Match and price in one step; null when no zone covers the address */
export function quoteAddress(
  zones: ZoneRule[],
  address: { districtId?: string | null; thanaId?: string | null },
  cart: { subtotalCents: number; weightGrams: number | null },
): ZoneQuote | null {
  const zone = matchZone(zones, address)
  return zone ? quoteZone(zone, cart) : null
}

/** Total parcel weight; null when any line's weight is unknown and the parcel can't be weighed */
export function parcelWeight(lines: { weightGrams: number | null; quantity: number }[]): number | null {
  let total = 0
  for (const line of lines) {
    if (line.weightGrams === null) return null
    total += line.weightGrams * line.quantity
  }
  return total
}

/**
 * The common Bangladesh setup the admin can create in one click and then edit: inside Dhaka city, Dhaka's
 * sub-areas (the rest of Dhaka district, Gazipur, Narayanganj) and everywhere else. Prices are in poisha (৳1 = 100).
 */
export function defaultBdZones(): Omit<ZoneRule, 'id'>[] {
  // City thanas name Inside Dhaka; the district itself falls to the sub-area zone (a thana match beats a district one)
  const metro = thanasOf(DHAKA_DISTRICT_ID).filter((t) => t.metro)
  const common = { fallback: false, extraPerKgCents: 0, freeAboveCents: null, estimateText: null, active: true }
  return [
    {
      ...common,
      name: 'Inside Dhaka',
      districtIds: [],
      thanaIds: metro.map((t) => t.id),
      priceCents: 6000,
      weightTiers: [{ upToGrams: 1000, priceCents: 6000 }],
      extraPerKgCents: 1500,
      minDays: 1,
      maxDays: 2,
      position: 0,
    },
    {
      ...common,
      name: 'Dhaka sub-area',
      districtIds: [DHAKA_DISTRICT_ID, ...DHAKA_SUBURB_DISTRICT_IDS],
      thanaIds: [],
      priceCents: 10000,
      weightTiers: [{ upToGrams: 1000, priceCents: 10000 }],
      extraPerKgCents: 2000,
      minDays: 2,
      maxDays: 3,
      position: 1,
    },
    {
      ...common,
      name: 'Outside Dhaka',
      fallback: true,
      districtIds: [],
      thanaIds: [],
      priceCents: 12000,
      weightTiers: [{ upToGrams: 1000, priceCents: 12000 }],
      extraPerKgCents: 2000,
      minDays: 3,
      maxDays: 5,
      position: 2,
    },
  ]
}
