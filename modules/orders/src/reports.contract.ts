// Inputs and outputs of the report routes (admin.analytics.*, see reports.ts)
import { z } from 'zod'
import { MAX_DAYS, MAX_PAGE } from './reports'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use YYYY-MM-DD' })

export const timezone = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz })
      return true
    } catch {
      return false
    }
  },
  { message: 'Unknown timezone' },
)

const DAY_MS = 86_400_000
const rangeShape = { from: day, to: day, timezone: timezone.default('UTC') }
const validRange = <T extends { from: string; to: string }>(v: T) => {
  const span = (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / DAY_MS
  return Number.isFinite(span) && span >= 0 && span < MAX_DAYS
}
const rangeMessage = { message: `"to" must be on or after "from", at most ${MAX_DAYS} days apart` }

export const reportRangeInput = z.object(rangeShape).refine(validRange, rangeMessage)

const page = {
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}
export const reportListInput = z.object({ ...rangeShape, ...page }).refine(validRange, rangeMessage)

const threshold = z.coerce.number().int().min(0).max(1_000_000).default(5)
export const lowStockInput = z.object({ threshold, ...page })

export const reportCsvInput = z
  .object({ report: z.enum(['salesByDay', 'salesByProduct', 'salesByCollection', 'topCustomers']), ...rangeShape })
  .refine(validRange, rangeMessage)
export const lowStockCsvInput = z.object({ threshold })

const salesDay = z.object({
  date: z.string(),
  orders: z.number().int(),
  grossSalesCents: z.number(),
  discountsCents: z.number(),
  refundsCents: z.number(),
  netSalesCents: z.number(),
  shippingCents: z.number(),
  taxCents: z.number(),
  totalSalesCents: z.number(),
})
export const salesByDayOutput = z.object({ days: z.array(salesDay), totals: salesDay.omit({ date: true }) })

const list = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number().int() })

export const salesByProductOutput = list(
  z.object({
    productId: z.string().nullable(),
    title: z.string(),
    quantity: z.number().int(),
    salesCents: z.number(),
    orders: z.number().int(),
  }),
)

export const salesByCollectionOutput = list(
  z.object({
    collectionId: z.string(),
    title: z.string(),
    quantity: z.number().int(),
    salesCents: z.number(),
    orders: z.number().int(),
  }),
)

export const topCustomersOutput = list(
  z.object({
    customerId: z.string(),
    name: z.string().nullable(),
    email: z.string(),
    orders: z.number().int(),
    spentCents: z.number(),
    lastOrderAt: z.string(),
  }),
)

export const lowStockOutput = list(
  z.object({
    variantId: z.string(),
    productId: z.string(),
    productTitle: z.string(),
    variantTitle: z.string().nullable(),
    sku: z.string().nullable(),
    quantity: z.number().int(),
  }),
)

export const csvOutput = z.object({ filename: z.string(), csv: z.string() })
