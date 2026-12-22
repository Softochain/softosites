// The public settings of a shop's marketing integrations and their validation. Everything here may end up in cached
// storefront HTML (ids, verification codes, schema info): secrets live in their own sealed columns, never here.
import { z } from 'zod'

export const GA4_ID = /^G-[A-Z0-9]{4,16}$/
export const GTM_ID = /^GTM-[A-Z0-9]{4,12}$/
export const META_PIXEL_ID = /^\d{6,20}$/
export const TIKTOK_PIXEL_ID = /^[A-Z0-9]{10,32}$/
/** A verification token: letters, digits and the few signs providers use. Never quotes or angle brackets */
export const VERIFICATION_TOKEN = /^[A-Za-z0-9_\-=.:+/]{1,200}$/
const TEST_CODE = /^[A-Za-z0-9_-]{1,40}$/

const id = (re: RegExp, what: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v === '' || re.test(v), `Not a valid ${what}`)

export const VERIFICATION_KEYS = ['google', 'bing', 'meta', 'pinterest', 'yandex', 'baidu', 'tiktok'] as const
export type VerificationKey = (typeof VERIFICATION_KEYS)[number]
/** The meta tag each verification code goes in */
export const VERIFICATION_META: Record<VerificationKey, string> = {
  google: 'google-site-verification',
  bing: 'msvalidate.01',
  meta: 'facebook-domain-verification',
  pinterest: 'p:domain_verify',
  yandex: 'yandex-verification',
  baidu: 'baidu-site-verification',
  tiktok: 'tiktok-developers-site-verification',
}

/**
 * Accepts the bare code or the whole tag the provider shows (`<meta name="google-site-verification" content="abc" />`),
 * so the owner can paste either. Returns '' for empty input and null when it is not a usable code.
 */
export function normalizeVerification(input: string): string | null {
  const raw = input.trim()
  if (!raw) return ''
  const content = /content\s*=\s*["']([^"']*)["']/i.exec(raw)
  const code = (content ? content[1]! : raw).trim()
  return VERIFICATION_TOKEN.test(code) ? code : null
}

const verification = z
  .string()
  .max(400)
  .transform((v, ctx) => {
    const code = normalizeVerification(v)
    if (code === null) {
      ctx.addIssue({ code: 'custom', message: 'Paste the code or the whole meta tag the provider gave you' })
      return z.NEVER
    }
    return code
  })

const url = z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2000)])
const text = (max: number) => z.string().trim().max(max)

export const organizationSchema = z.object({
  /** Organization, or a LocalBusiness type for a shop with a place customers visit */
  type: z.enum(['Organization', 'LocalBusiness', 'Store', 'Restaurant', 'ProfessionalService']).default('Organization'),
  name: text(200).default(''),
  logo: url.default(''),
  /** Social profiles and other pages about the business */
  sameAs: z.array(z.url({ protocol: /^https?$/ }).max(500)).max(20).default([]),
  telephone: text(40).default(''),
  email: z.union([z.literal(''), z.email().max(200)]).default(''),
  streetAddress: text(200).default(''),
  locality: text(100).default(''),
  region: text(100).default(''),
  postalCode: text(20).default(''),
  /** ISO 3166-1 alpha-2, e.g. BD */
  country: z.union([z.literal(''), z.string().regex(/^[A-Z]{2}$/)]).default(''),
  priceRange: text(20).default(''),
  /** schema.org openingHours, e.g. "Sa-Th 10:00-20:00" */
  openingHours: z.array(text(60)).max(14).default([]),
})

export const marketingConfigSchema = z.object({
  /** Pixels and tags wait for the visitor's consent (the shop's cookie banner) before loading */
  respectConsent: z.boolean().default(true),
  /** When third-party tags load: once the browser is idle (default), on the first interaction, or right away */
  loading: z.enum(['idle', 'interaction', 'immediate']).default('idle'),
  /** Country calling code without +, used to complete local phone numbers before hashing (880 for Bangladesh) */
  phoneCountryCode: z.union([z.literal(''), z.string().regex(/^\d{1,4}$/)]).default(''),
  ga4: z
    .object({ enabled: z.boolean().default(false), measurementId: id(GA4_ID, 'GA4 measurement ID (G-XXXXXXX)').default(''), serverSide: z.boolean().default(false) })
    .default({ enabled: false, measurementId: '', serverSide: false }),
  gtm: z
    .object({ enabled: z.boolean().default(false), containerId: id(GTM_ID, 'Tag Manager container ID (GTM-XXXXXX)').default('') })
    .default({ enabled: false, containerId: '' }),
  meta: z
    .object({
      enabled: z.boolean().default(false),
      pixelId: z.string().trim().refine((v) => v === '' || META_PIXEL_ID.test(v), 'Not a valid Meta pixel ID (digits only)').default(''),
      serverSide: z.boolean().default(false),
      /** From Events Manager → Test events. Server-only: never rendered into a page */
      testEventCode: z.string().trim().refine((v) => v === '' || TEST_CODE.test(v), 'Not a valid test event code').default(''),
    })
    .default({ enabled: false, pixelId: '', serverSide: false, testEventCode: '' }),
  tiktok: z
    .object({
      enabled: z.boolean().default(false),
      pixelId: id(TIKTOK_PIXEL_ID, 'TikTok pixel ID').default(''),
      serverSide: z.boolean().default(false),
      testEventCode: z.string().trim().refine((v) => v === '' || TEST_CODE.test(v), 'Not a valid test event code').default(''),
    })
    .default({ enabled: false, pixelId: '', serverSide: false, testEventCode: '' }),
  verification: z.partialRecord(z.enum(VERIFICATION_KEYS), verification).default({}),
  seo: z
    .object({
      /** `%s` is the page title, e.g. "%s | Rong Bazar". Empty leaves the theme's title alone */
      titleTemplate: text(120).refine((v) => v === '' || v.includes('%s'), 'The template needs %s where the page title goes').default(''),
      defaultDescription: text(320).default(''),
      defaultImage: url.default(''),
      /** @handle of the shop's X/Twitter account */
      twitterSite: z.union([z.literal(''), z.string().regex(/^@?\w{1,15}$/)]).default(''),
      /** WebSite SearchAction. Google retired the sitelinks search box in 2024; other consumers may still read it */
      searchAction: z.boolean().default(false),
      /** Mark up visible FAQ sections as FAQPage (no Google rich result since 2026, still read by other engines) */
      faq: z.boolean().default(true),
      organization: organizationSchema.default(organizationSchema.parse({})),
      /** Extra JSON-LD on every page (validated JSON) */
      customJsonLd: z.string().max(20_000).default(''),
    })
    .default({
      titleTemplate: '',
      defaultDescription: '',
      defaultImage: '',
      twitterSite: '',
      searchAction: false,
      faq: true,
      organization: organizationSchema.parse({}),
      customJsonLd: '',
    }),
})

export type MarketingConfig = z.infer<typeof marketingConfigSchema>
export type MarketingConfigInput = z.input<typeof marketingConfigSchema>

/** A stored config read with today's defaults, so rows saved by an older version still have every field */
export function readConfig(stored: unknown): MarketingConfig {
  const parsed = marketingConfigSchema.safeParse(stored ?? {})
  return parsed.success ? parsed.data : marketingConfigSchema.parse({})
}

export type JsonLdCheck = { ok: true; value: unknown[] } | { ok: false; error: string }

/**
 * A custom JSON-LD block: one object or an array of objects, each with @type (and @context, added when missing).
 * Returns the objects to print, or a readable error for the editor.
 */
export function validateJsonLd(source: string): JsonLdCheck {
  if (!source.trim()) return { ok: true, value: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    return { ok: false, error: `Not valid JSON: ${(error as Error).message}` }
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  if (!items.length) return { ok: false, error: 'Empty list' }
  const out: unknown[] = []
  for (const [i, item] of items.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: `Item ${i + 1} is not an object` }
    const obj = item as Record<string, unknown>
    if (!obj['@type'] && !obj['@graph']) return { ok: false, error: `Item ${i + 1} has no "@type"` }
    out.push({ '@context': 'https://schema.org', ...obj })
  }
  return { ok: true, value: out }
}

/** What a platform needs before it can send server-side events */
export function serverReady(config: MarketingConfig, secrets: { meta: boolean; ga4: boolean; tiktok: boolean }) {
  return {
    meta: config.meta.enabled && config.meta.serverSide && !!config.meta.pixelId && secrets.meta,
    ga4: config.ga4.enabled && config.ga4.serverSide && !!config.ga4.measurementId && secrets.ga4,
    tiktok: config.tiktok.enabled && config.tiktok.serverSide && !!config.tiktok.pixelId && secrets.tiktok,
  }
}
