// Plan limits (A3). Set with the prices on 2026-12-24 (docs/softochain/PRICING.md): Business Site ৳499/mo (5 GB), Online
// Store ৳999/mo (10 GB), Store Pro ৳1,499/mo (15 GB). Override them without a code change with SOFTOCHAIN_PLAN_LIMITS, a JSON object like
//   {"store":{"products":1000},"trial":{"aiEditsPerDay":30}}
// A limit of null means unlimited. `pos` is a plan feature (true: included), e.g. {"business":{"pos":true,"posOutlets":1}};
// POS counts as off while posOutlets is 0 (posOf). A shop with no softochain row has no limits at all.
import type { Plan, SoftochainShop } from './softochain.schema'

export type LimitedResource = 'products' | 'staff' | 'domains' | 'storage' | 'landingPages'
export type Limits = {
  products: number | null
  staff: number | null
  domains: number | null
  aiBuildsPerDay: number | null
  aiEditsPerDay: number | null
  /** Uploaded files, in MB (1 GB = 1024 MB) */
  storageMb: number | null
  landingPages: number | null
  /** POS outlets (registers) the plan includes; 0 = POS not included */
  posOutlets: number | null
  /** Plan feature: the POS app (apps/pos) may be used */
  pos: boolean
}
export type LimitKey = Plan | 'trial'

const GB = 1024
export const DEFAULT_LIMITS: Record<LimitKey, Limits> = {
  // The free 24 h preview: "20 AI edits, demo checkout only" (PLAN §6), no custom domain
  trial: {
    products: 20,
    staff: 1,
    domains: 0,
    aiBuildsPerDay: 5,
    aiEditsPerDay: 20,
    storageMb: 500,
    landingPages: 2,
    pos: true,
    posOutlets: 1,
  },
  none: {
    products: 20,
    staff: 1,
    domains: 0,
    aiBuildsPerDay: 5,
    aiEditsPerDay: 20,
    storageMb: 500,
    landingPages: 2,
    pos: false,
    posOutlets: 0,
  },
  // Business Site ৳499/mo · ৳1,349/3 mo · ৳4,788/yr
  business: {
    products: 500,
    staff: 3,
    domains: 1,
    aiBuildsPerDay: 10,
    aiEditsPerDay: 50,
    storageMb: 5 * GB,
    landingPages: 10,
    pos: false,
    posOutlets: 0,
  },
  // Online Store ৳999/mo · ৳2,699/3 mo · ৳9,588/yr
  store: {
    products: 5000,
    staff: 10,
    domains: 2,
    aiBuildsPerDay: 20,
    aiEditsPerDay: 200,
    storageMb: 10 * GB,
    landingPages: 50,
    pos: true,
    posOutlets: 1,
  },
  // Store Pro ৳1,499/mo · ৳4,049/3 mo · ৳14,388/yr
  store_pro: {
    products: null,
    staff: 25,
    domains: 5,
    aiBuildsPerDay: 50,
    aiEditsPerDay: 500,
    storageMb: 15 * GB,
    landingPages: null,
    pos: true,
    posOutlets: null,
  },
}

function overrides(): Partial<Record<LimitKey, Partial<Limits>>> {
  const raw = process.env.SOFTOCHAIN_PLAN_LIMITS?.trim()
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Partial<Record<LimitKey, Partial<Limits>>>) : {}
  } catch {
    return {}
  }
}

export function limitsFor(key: LimitKey): Limits {
  return { ...DEFAULT_LIMITS[key], ...(overrides()[key] ?? {}) }
}

/** The limits that apply to a shop: its plan's, or the trial's while it has no plan */
export function limitsOf(row: Pick<SoftochainShop, 'plan' | 'status'>): Limits {
  return limitsFor(row.plan === 'none' || row.status === 'trial' ? 'trial' : (row.plan as Plan))
}

/**
 * The POS a plan really gives: `pos` is off whenever `posOutlets` is 0, and no outlets without `pos`, so an override of
 * either one (SOFTOCHAIN_PLAN_LIMITS) keeps the two consistent. `posOutlets` null = unlimited.
 */
export function posOf(limits: Pick<Limits, 'pos' | 'posOutlets'>): { pos: boolean; posOutlets: number | null } {
  const pos = limits.pos === true && limits.posOutlets !== 0
  return { pos, posOutlets: pos ? (limits.posOutlets ?? null) : 0 }
}

/** Would adding `adding` more to `current` break `limit`? */
export const exceeds = (limit: number | null, current: number, adding = 1) => limit !== null && current + adding > limit

export const LIMIT_LABEL: Record<LimitedResource, string> = {
  products: 'products',
  staff: 'staff members',
  domains: 'custom domains',
  storage: 'storage',
  landingPages: 'landing pages',
}

/** The limit of one resource in the unit it is counted in: bytes for storage, a count for the rest */
export function limitOf(limits: Limits, resource: LimitedResource): number | null {
  switch (resource) {
    case 'storage':
      return limits.storageMb === null ? null : limits.storageMb * 1024 * 1024
    case 'landingPages':
      return limits.landingPages
    default:
      return limits[resource]
  }
}

/** 5368709120 → "5 GB", 734003200 → "700 MB" */
export function formatBytes(bytes: number) {
  const gb = bytes / 1024 ** 3
  if (gb >= 1) return `${Number.isInteger(gb) ? gb : gb.toFixed(2)} GB`
  return `${Math.ceil(bytes / 1024 ** 2)} MB`
}
