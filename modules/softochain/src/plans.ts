// Plan limits (A3). The numbers are PLACEHOLDERS until the owner decides plan prices and limits (PLAN §6, "needed from
// the owner"): override them without a code change with SOFTOCHAIN_PLAN_LIMITS, a JSON object like
//   {"store":{"products":1000},"trial":{"aiEditsPerDay":30}}
// A limit of null means unlimited. `pos` is a plan feature (true: included), e.g. {"business":{"pos":true}}. A shop with no softochain row has no limits at all.
import type { Plan, SoftochainShop } from './softochain.schema'

export type LimitedResource = 'products' | 'staff' | 'domains'
export type Limits = {
  products: number | null
  staff: number | null
  domains: number | null
  aiBuildsPerDay: number | null
  aiEditsPerDay: number | null
  /** Plan feature: the POS app (apps/pos) may be used. Placeholder per plan until the pricing decision lands. */
  pos: boolean
}
export type LimitKey = Plan | 'trial'

export const DEFAULT_LIMITS: Record<LimitKey, Limits> = {
  // The free 24 h preview: "20 AI edits, demo checkout only" (PLAN §6), no custom domain
  trial: { products: 20, staff: 1, domains: 0, aiBuildsPerDay: 5, aiEditsPerDay: 20, pos: true },
  none: { products: 20, staff: 1, domains: 0, aiBuildsPerDay: 5, aiEditsPerDay: 20, pos: false },
  business: { products: 20, staff: 2, domains: 1, aiBuildsPerDay: 10, aiEditsPerDay: 50, pos: false },
  store: { products: 500, staff: 3, domains: 2, aiBuildsPerDay: 10, aiEditsPerDay: 100, pos: true },
  store_pro: { products: 5000, staff: 10, domains: 5, aiBuildsPerDay: 30, aiEditsPerDay: 300, pos: true },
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

/** Would adding `adding` more to `current` break `limit`? */
export const exceeds = (limit: number | null, current: number, adding = 1) => limit !== null && current + adding > limit

export const LIMIT_LABEL: Record<LimitedResource, string> = {
  products: 'products',
  staff: 'staff members',
  domains: 'custom domains',
}
