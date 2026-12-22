// The shapes of this module's API: what the admin routes accept and answer. Plain Zod, no oRPC or server code, so the
// admin UI imports the same schemas for its forms.
import { createInsertSchema, createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { DISCOUNT_METHODS, DISCOUNT_SCOPES, DISCOUNT_TYPES, discounts, taxRates } from './pricing.schema'

// Buy X get Y: for every `buyQuantity` units bought, `getQuantity` units get `getPercent` off (100 = free)
const scope = z.enum(DISCOUNT_SCOPES)
export const buyXGetYInput = z.object({
  buyQuantity: z.number().int().min(1),
  getQuantity: z.number().int().min(1),
  getPercent: z.number().int().min(1).max(100),
  getAppliesTo: scope.optional(),
  getProductIds: z.array(z.uuid()).optional(),
  getCollectionIds: z.array(z.uuid()).optional(),
})

// Discounts (money in minor units; percentage as a whole percent)
export const discountInput = createInsertSchema(discounts, {
  code: (s) => s.trim().min(1).max(100).regex(/^\S+$/, "Codes can't contain spaces"),
  method: () => z.enum(DISCOUNT_METHODS),
  title: (s) => s.trim().max(120),
  type: () => z.enum(DISCOUNT_TYPES),
  value: (s) => s.int().nonnegative(),
  appliesTo: () => z.enum(DISCOUNT_SCOPES),
  productIds: () => z.array(z.uuid()).max(500),
  collectionIds: () => z.array(z.uuid()).max(100),
  minSubtotalCents: (s) => s.nonnegative(),
  minQuantity: (s) => s.int().min(1),
  buyXGetY: () => buyXGetYInput.nullable(),
  countryCodes: () => z.array(z.string().regex(/^[A-Za-z]{2}$/, 'Use two-letter country codes')).max(250),
  usageLimit: (s) => s.int().min(1),
  usageLimitPerCustomer: (s) => s.int().min(1),
  // JSON clients send ISO strings
  startsAt: () => z.coerce.date(),
  endsAt: () => z.coerce.date(),
}).pick({
  code: true,
  method: true,
  title: true,
  type: true,
  value: true,
  appliesTo: true,
  productIds: true,
  collectionIds: true,
  minSubtotalCents: true,
  minQuantity: true,
  buyXGetY: true,
  countryCodes: true,
  usageLimit: true,
  usageLimitPerCustomer: true,
  oncePerCustomer: true,
  combinesWithProduct: true,
  combinesWithOrder: true,
  combinesWithShipping: true,
  active: true,
  startsAt: true,
  endsAt: true,
})

// Cross-field rules (the service enforces them too, for partial updates)
export const discountCreateInput = discountInput.superRefine((d, ctx) => {
  if (d.method !== 'automatic' && !d.code) {
    ctx.addIssue({ code: 'custom', path: ['code'], message: 'Enter the code buyers type' })
  }
  if (d.method === 'automatic' && !d.title) {
    ctx.addIssue({ code: 'custom', path: ['title'], message: 'Enter a title buyers will see' })
  }
  if (d.type === 'buy_x_get_y' && !d.buyXGetY) {
    ctx.addIssue({ code: 'custom', path: ['buyXGetY'], message: 'Set what to buy and what to get' })
  }
  if (d.appliesTo === 'products' && !d.productIds?.length) {
    ctx.addIssue({ code: 'custom', path: ['productIds'], message: 'Choose at least one product' })
  }
  if (d.appliesTo === 'collections' && !d.collectionIds?.length) {
    ctx.addIssue({ code: 'custom', path: ['collectionIds'], message: 'Choose at least one collection' })
  }
  if (d.type === 'percentage' && (d.value < 1 || d.value > 100)) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'Enter a percentage from 1 to 100' })
  }
  if (d.type === 'fixed_amount' && d.value < 1) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'Enter an amount above 0' })
  }
  if (d.startsAt && d.endsAt && d.endsAt <= d.startsAt) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Must be after the start date' })
  }
})

// Settings → Taxes
export const taxRateInput = createInsertSchema(taxRates, {
  countryCode: () => z.string().regex(/^[A-Z]{2}$/, 'Choose a country'),
  // Blank = the whole country
  province: (s) => s.trim().max(100),
  name: (s) => s.trim().min(1).max(60),
  ratePercent: (s) => s.min(0).max(100),
}).pick({ countryCode: true, province: true, name: true, ratePercent: true })

export const discountOutput = createSelectSchema(discounts, {
  method: z.enum(DISCOUNT_METHODS),
  type: z.enum(DISCOUNT_TYPES),
  appliesTo: z.enum(DISCOUNT_SCOPES),
  buyXGetY: buyXGetYInput.nullable(),
})
export const taxRateOutput = createSelectSchema(taxRates)
