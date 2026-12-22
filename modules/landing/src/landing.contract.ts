// The shapes of the landing module's API: page documents (sections + settings), admin inputs, and the public order form.
// Plain Zod, no server code: the admin UI imports it for its forms.
import { z } from 'zod'

const text = (max: number) => z.string().trim().max(max)
const line = text(200)
const para = text(2000)
const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/)
// A link or image: https, or a path on the shop (/api/files/…). Never javascript:
const url = z
  .string()
  .trim()
  .max(2000)
  .regex(/^(https:\/\/|\/)/i, 'Use a full https:// address or a path starting with /')
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #e11d48')

const base = { id, enabled: z.boolean().default(true) }

export const SECTION_TYPES = [
  'hero',
  'trust',
  'countdown',
  'benefits',
  'gallery',
  'video',
  'description',
  'products',
  'bundle',
  'steps',
  'testimonials',
  'guarantee',
  'faq',
  'order',
] as const
export type SectionType = (typeof SECTION_TYPES)[number]

export const heroSection = z.object({
  ...base,
  type: z.literal('hero'),
  badge: line.default(''),
  headline: text(160).min(1, 'Enter a headline'),
  subheadline: text(400).default(''),
  ctaLabel: text(60).min(1).default('Order now'),
  /** Empty = the first product's first image */
  image: url.or(z.literal('')).default(''),
  showPrice: z.boolean().default(true),
  /** Short proof under the button ("4.8★ from 1,200 buyers"). Only what the shop can back up. */
  proof: line.default(''),
})

export const trustSection = z.object({
  ...base,
  type: z.literal('trust'),
  items: z.array(text(60).min(1)).max(6).default([]),
})

export const countdownSection = z.object({
  ...base,
  type: z.literal('countdown'),
  title: line.default(''),
  /** A fixed end (ISO time). When empty, `minutes` counts down from each visitor's first visit (evergreen). */
  endsAt: z.iso.datetime({ offset: true }).or(z.literal('')).default(''),
  minutes: z.number().int().min(5).max(7 * 24 * 60).default(60),
  /** What shows once it has ended */
  endedText: line.default(''),
})

export const benefitsSection = z.object({
  ...base,
  type: z.literal('benefits'),
  title: line.default(''),
  items: z
    .array(z.object({ title: text(80).min(1), text: text(300).default('') }))
    .max(8)
    .default([]),
})

export const gallerySection = z.object({ ...base, type: z.literal('gallery'), title: line.default('') })

export const videoSection = z.object({
  ...base,
  type: z.literal('video'),
  title: line.default(''),
  /** YouTube, Facebook or an .mp4 link; loads only when the buyer taps play */
  url: url.or(z.literal('')).default(''),
  poster: url.or(z.literal('')).default(''),
})

export const descriptionSection = z.object({ ...base, type: z.literal('description'), title: line.default('') })

export const productsSection = z.object({
  ...base,
  type: z.literal('products'),
  title: line.default(''),
  subtitle: line.default(''),
})

export const bundleSection = z.object({
  ...base,
  type: z.literal('bundle'),
  title: line.default(''),
  /** "Save ৳300 when you buy the combo": shown as is, the price is the products' own */
  saveText: line.default(''),
})

export const stepsSection = z.object({
  ...base,
  type: z.literal('steps'),
  title: line.default(''),
  items: z
    .array(z.object({ title: text(80).min(1), text: text(300).default('') }))
    .max(6)
    .default([]),
})

export const testimonialsSection = z.object({
  ...base,
  type: z.literal('testimonials'),
  title: line.default(''),
  items: z
    .array(
      z.object({
        name: text(80).min(1),
        location: text(80).default(''),
        rating: z.number().int().min(1).max(5).default(5),
        text: text(600).min(1),
      }),
    )
    .max(12)
    .default([]),
})

export const guaranteeSection = z.object({
  ...base,
  type: z.literal('guarantee'),
  title: line.default(''),
  text: para.default(''),
})

export const faqSection = z.object({
  ...base,
  type: z.literal('faq'),
  title: line.default(''),
  items: z
    .array(z.object({ q: text(200).min(1), a: text(1000).min(1) }))
    .max(15)
    .default([]),
})

export const ORDER_MODES = ['order', 'preorder'] as const
export type OrderMode = (typeof ORDER_MODES)[number]

export const orderSection = z.object({
  ...base,
  type: z.literal('order'),
  title: line.default(''),
  subtitle: line.default(''),
  buttonLabel: text(60).min(1).default('Confirm order'),
  /** order: buy now · preorder: the same order, marked as a pre-order in its note */
  mode: z.enum(ORDER_MODES).default('order'),
  askEmail: z.boolean().default(false),
  askNote: z.boolean().default(false),
  /** Shown under the button ("Pay when you receive the parcel") */
  note: line.default(''),
  successTitle: line.default(''),
  successText: para.default(''),
})

export const landingSection = z.discriminatedUnion('type', [
  heroSection,
  trustSection,
  countdownSection,
  benefitsSection,
  gallerySection,
  videoSection,
  descriptionSection,
  productsSection,
  bundleSection,
  stepsSection,
  testimonialsSection,
  guaranteeSection,
  faqSection,
  orderSection,
])
export type LandingSection = z.output<typeof landingSection>
export type SectionOf<T extends SectionType> = Extract<LandingSection, { type: T }>

export const landingSettings = z.object({
  /** The page's one accent colour (buttons, prices) */
  accent: hex.default('#e11d48'),
  /** Fixed bottom bar on phones with the price and a button to the order form */
  stickyCta: z.boolean().default(true),
  stickyLabel: text(40).default('Order now'),
  /** A "Call to order" button, for buyers who would rather phone */
  phone: z
    .string()
    .trim()
    .max(20)
    .regex(/^[+0-9 ()-]*$/, 'Digits, spaces and + only')
    .default(''),
  whatsapp: z
    .string()
    .trim()
    .max(20)
    .regex(/^[+0-9 ()-]*$/, 'Digits, spaces and + only')
    .default(''),
  /** The shop's name and logo at the top (no menu: a landing page has one goal) */
  showHeader: z.boolean().default(true),
  footerText: line.default(''),
  /** Where orders ship to (ISO country), for the address */
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .default('BD'),
  /** The page's language, for <html lang> and number formats */
  language: z.enum(['bn', 'en']).default('bn'),
})
export type LandingSettings = z.output<typeof landingSettings>

export const landingDocument = z.object({
  sections: z.array(landingSection).max(30).default([]),
  settings: landingSettings.default(landingSettings.parse({})),
})
export type LandingDocument = z.output<typeof landingDocument>
export type LandingDocumentInput = z.input<typeof landingDocument>

const slug = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens')

export const landingProductRef = z.object({
  productId: z.uuid(),
  highlight: text(40).nullish(),
})

export const landingPageInput = z.object({
  title: text(200).min(1, 'Enter a name'),
  slug: slug.optional(),
  template: z.string().min(1).max(40),
  products: z.array(landingProductRef).max(24).default([]),
  document: landingDocument.optional(),
  seo: z
    .object({
      title: text(200).nullable().optional(),
      description: text(500).nullable().optional(),
      image: url.nullable().optional(),
    })
    .optional(),
  noindex: z.boolean().optional(),
  published: z.boolean().optional(),
})
export type LandingPageInput = z.input<typeof landingPageInput>

/** A change: only the fields sent (no defaults, so a change never empties the product list) */
export const landingPageUpdate = landingPageInput.extend({ products: z.array(landingProductRef).max(24) }).partial()
export type LandingPageUpdate = z.input<typeof landingPageUpdate>

/** Create from a template: the template's sections, written for these products */
export const landingFromTemplateInput = z.object({
  template: z.string().min(1).max(40),
  products: z.array(landingProductRef).min(1).max(24),
  title: text(200).optional(),
  language: z.enum(['bn', 'en']).optional(),
})

// ── public order form ────────────────────────────────────────────────────────────────────────────────────────────────

const attr = z.string().trim().max(500).nullish()
export const landingAttributionInput = z
  .object({
    utmSource: attr,
    utmMedium: attr,
    utmCampaign: attr,
    utmContent: attr,
    utmTerm: attr,
    fbclid: attr,
    ttclid: attr,
    gclid: attr,
    fbp: attr,
    fbc: attr,
    referrer: attr,
  })
  .partial()

export const landingOrderInput = z.object({
  name: text(120).min(2, 'Enter your name'),
  phone: z.string().trim().min(6, 'Enter your phone number').max(24),
  address: text(500).min(5, 'Enter your full address'),
  email: z.email().max(200).optional().or(z.literal('')),
  note: text(1000).optional(),
  lines: z
    .array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(50) }))
    .min(1, 'Choose a product')
    .max(24),
  shippingRateId: z.string().max(200).optional(),
  paymentMethodId: z.string().max(200).optional(),
  eventId: z
    .string()
    .regex(/^[A-Za-z0-9._-]{8,80}$/)
    .optional(),
  attribution: landingAttributionInput.optional(),
  /** Honeypot: a hidden field people never fill */
  website: z.string().max(200).optional(),
})
export type LandingOrderInput = z.input<typeof landingOrderInput>
