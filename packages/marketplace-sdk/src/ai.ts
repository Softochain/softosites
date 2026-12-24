// AI apps: the contract between a ShopNex instance and an app that provides AI capabilities (product
// descriptions, SEO, image alt text, classification, collection and page copy, storefront sections). ShopNex owns the commerce side (who may ask, which data the app sees, what is saved); the
// app owns the AI side (provider, model, prompts, keys). Any provider works without changing ShopNex.
//
//   1. The app registers what it provides for the shop: POST /api/v1/admin/ai-app/configure
//      (scope write_ai_capabilities) with a URL per capability on its own origin.
//   2. Staff (or an integration) ask ShopNex: POST /api/v1/admin/ai/run { capability, productId | collectionId |
//      pageId, input }. ShopNex loads the subject itself and POSTs a signed AiRunRequest to the capability's URL.
//   3. The app answers 200 AiRunResponse { output, usage? } within 60 seconds. ShopNex checks the output
//      against the capability's schema and returns it as a suggestion: nothing is saved until staff save it.
//
// Capabilities are versioned and only ever change additively; a breaking change is a new capability name.
// Requests are signed with the instance's key (see ./signed-request).
import { z } from 'zod'
import type { KeyResolver, Signer } from './keys'
import { signInstanceRequest, verifyInstanceRequest } from './signed-request'

const instructions = z.string().trim().max(500)

export const AI_TONES = ['neutral', 'warm', 'playful', 'luxury', 'technical'] as const
export const AI_LENGTHS = ['short', 'medium', 'long'] as const

const seoOutput = z.object({
  /** Page title; search engines show about 60 characters */
  title: z.string().trim().min(1).max(200),
  /** Meta description; search engines show about 160 characters */
  description: z.string().trim().min(1).max(500),
})
const descriptionOutput = z.object({
  /** Basic HTML (p, ul, li, strong, em…); ShopNex sanitizes it like any description */
  descriptionHtml: z.string().trim().min(1).max(100_000),
})

/** The pages a shop usually needs; "other" is whatever the instructions ask for */
export const AI_PAGE_KINDS = ['about', 'faq', 'shipping', 'returns', 'privacy', 'terms', 'other'] as const

// theme.section: a storefront section drafted from a prompt. The caller lists the section types the theme editor can
// place (their settings and block types); the answer fills one of them with settings, never code: ShopNex checks it
// against that section's schema and it goes into the theme's unpublished draft.
const sectionId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const sectionSettingSummary = z.object({
  id: sectionId,
  label: z.string().max(100),
  /** The setting's type: text, textarea, url, image, color, range, select, checkbox */
  type: z.string().max(20),
  /** For select: the values it allows */
  options: z.array(z.string().max(100)).max(20).optional(),
  /** For range */
  min: z.number().optional(),
  max: z.number().optional(),
})
const sectionSettingsSummary = z.array(sectionSettingSummary).max(40)
export const aiSectionType = z.object({
  type: sectionId,
  name: z.string().max(100),
  settings: sectionSettingsSummary,
  blocks: z.array(z.object({ type: sectionId, name: z.string().max(100), settings: sectionSettingsSummary })).max(10),
  /** How many blocks it takes at most */
  maxBlocks: z.number().int().min(0).max(50),
})
export type AiSectionType = z.infer<typeof aiSectionType>
/** A setting's value as text: numbers and true/false too (models answer most reliably in one shape) */
const sectionSettingValues = z.array(z.object({ id: sectionId, value: z.string().max(2000) })).max(40)

/** Every capability: what the subject is, what the caller may pass, what the app must answer */
export const aiCapabilities = {
  'product.description': {
    version: 1,
    subject: 'product',
    input: z.object({
      tone: z.enum(AI_TONES).optional(),
      length: z.enum(AI_LENGTHS).optional(),
      /** Free text from staff, e.g. "mention it's machine washable" */
      instructions: instructions.optional(),
    }),
    output: descriptionOutput,
  },
  'product.seo': {
    version: 1,
    subject: 'product',
    input: z.object({ instructions: instructions.optional() }),
    output: seoOutput,
  },
  'product.image_alt': {
    version: 1,
    subject: 'product',
    // Needs a model that can see images
    input: z.object({
      /** Keep the alt text images already have */
      onlyMissing: z.boolean().optional(),
      instructions: instructions.optional(),
    }),
    output: z.object({
      /** One entry per image described; position is the image's index in the product's images (from 0) */
      images: z
        .array(z.object({ position: z.number().int().min(0).max(99), alt: z.string().trim().min(1).max(300) }))
        .max(100),
    }),
  },
  'product.classify': {
    version: 1,
    subject: 'product',
    input: z.object({ instructions: instructions.optional() }),
    output: z.object({
      productType: z.string().trim().max(100),
      tags: z.array(z.string().trim().min(1).max(50)).max(20),
      /** Handles of the shop's existing collections the product belongs in; never new ones */
      collections: z.array(z.string().trim().min(1).max(200)).max(20),
    }),
  },
  'collection.description': {
    version: 1,
    subject: 'collection',
    input: z.object({
      tone: z.enum(AI_TONES).optional(),
      length: z.enum(AI_LENGTHS).optional(),
      instructions: instructions.optional(),
    }),
    output: descriptionOutput,
  },
  'collection.seo': {
    version: 1,
    subject: 'collection',
    input: z.object({ instructions: instructions.optional() }),
    output: seoOutput,
  },
  'page.content': {
    version: 1,
    // A page being written may not exist yet: the subject is the page when it does
    subject: 'page',
    input: z.object({
      kind: z.enum(AI_PAGE_KINDS),
      tone: z.enum(AI_TONES).optional(),
      length: z.enum(AI_LENGTHS).optional(),
      /** The facts the page can't be written without (return window, shipping times…) */
      instructions: z.string().trim().max(2000).optional(),
    }),
    output: z.object({
      /** Suggested page title, e.g. "Shipping & returns" */
      title: z.string().trim().min(1).max(200),
      /** Basic HTML (p, h2, h3, ul, ol, li, strong, em, a); sanitized like any page body */
      bodyHtml: z.string().trim().min(1).max(200_000),
    }),
  },
  'theme.section': {
    version: 1,
    // Nothing to read: the prompt and the shop's name are what the section is written from
    subject: 'page',
    input: z.object({
      /** What the merchant wants, e.g. "three reasons to buy from us, with icons" */
      prompt: z.string().trim().min(3).max(1000),
      tone: z.enum(AI_TONES).optional(),
      /** The section types to choose from */
      sections: z.array(aiSectionType).min(1).max(30),
    }),
    output: z.object({
      /** One of the listed section types */
      type: sectionId,
      /** A short name for the section in the editor's list */
      name: z.string().trim().min(1).max(100),
      settings: sectionSettingValues,
      blocks: z.array(z.object({ type: sectionId, settings: sectionSettingValues })).max(30),
    }),
  },
  // site.build: a whole starter site written from the owner's description of their business (the AI site builder).
  // Like theme.section the answer only fills listed section types and picks listed fonts, never code: the caller
  // checks every section against its schema, sanitizes the copy and keeps links on the shop.
  'site.build': {
    version: 1,
    subject: 'page',
    input: z.object({
      /** What the owner said the business is, in their own words */
      description: z.string().trim().min(3).max(2000),
      /** What the site is for (ecommerce, business, restaurant…) */
      category: z.string().trim().min(1).max(40),
      /** The language the site is written in: Bangla or English */
      language: z.enum(['bn', 'en']),
      /** Whether the site sells online: only then starter products are written */
      ecommerce: z.boolean(),
      /** The section types the home page may use */
      sections: z.array(aiSectionType).min(1).max(30),
      /** The fonts the theme offers */
      fonts: z.array(z.string().max(60)).max(40),
      /** An edit of a site that exists: the change the owner asked for, and the site as it is now */
      change: z.string().trim().max(2000).optional(),
      current: z
        .object({
          palette: z.object({ primary: z.string().max(20), background: z.string().max(20), text: z.string().max(20) }),
          fonts: z.object({ heading: z.string().max(60), body: z.string().max(60) }),
          sections: z
            .array(
              z.object({
                type: sectionId,
                name: z.string().max(100),
                settings: sectionSettingValues,
                blocks: z.array(z.object({ type: sectionId, settings: sectionSettingValues })).max(30),
              }),
            )
            .max(12),
        })
        .optional(),
    }),
    output: z.object({
      siteName: z.string().trim().min(1).max(100),
      tagline: z.string().trim().max(200),
      palette: z.object({
        primary: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        background: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        text: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      }),
      fonts: z.object({ heading: z.string().max(60), body: z.string().max(60) }),
      /** The home page, top to bottom */
      sections: z
        .array(
          z.object({
            type: sectionId,
            name: z.string().trim().min(1).max(100),
            settings: sectionSettingValues,
            blocks: z.array(z.object({ type: sectionId, settings: sectionSettingValues })).max(30),
          }),
        )
        .min(1)
        .max(10),
      /** The About page: plain paragraphs, no HTML */
      about: z.object({ title: z.string().trim().min(1).max(100), paragraphs: z.array(z.string().max(1500)).max(6) }),
      /** Starter products (ecommerce only), saved as drafts */
      products: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(150),
            description: z.string().trim().max(2000),
            productType: z.string().trim().max(60),
            /** A suggested price in the shop's currency (whole units); the owner sets the real one */
            price: z.number().nonnegative().max(10_000_000),
          }),
        )
        .max(6),
      /** Labels for the main menu, in the site's language */
      menu: z.object({ home: z.string().max(40), shop: z.string().max(40), about: z.string().max(40) }),
      footerText: z.string().max(300),
      seo: z.object({ title: z.string().trim().max(200), description: z.string().trim().max(500) }),
    }),
  },
} as const

export type AiCapability = keyof typeof aiCapabilities
export const AI_CAPABILITIES = Object.keys(aiCapabilities) as [AiCapability, ...AiCapability[]]
export type AiInput<C extends AiCapability = AiCapability> = z.infer<(typeof aiCapabilities)[C]['input']>
export type AiOutput<C extends AiCapability = AiCapability> = z.infer<(typeof aiCapabilities)[C]['output']>

/** What the app may report about the call (shown to staff, kept with the generation) */
export const aiUsage = z.object({
  model: z.string().max(200).optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
})
export type AiUsage = z.infer<typeof aiUsage>

/** Checks an app's answer for a capability */
export const aiRunResponse = <C extends AiCapability>(capability: C) =>
  z.object({ output: aiCapabilities[capability].output, usage: aiUsage.optional() })

export type AiRunResponse<C extends AiCapability = AiCapability> = { output: AiOutput<C>; usage?: AiUsage }

/** The product as the app sees it: what a description or SEO text needs, nothing about orders or customers */
export type AiProduct = {
  id: string
  title: string
  /** The current description as plain text ('' when there is none) */
  description: string
  vendor: string
  productType: string
  tags: string[]
  seo: { title: string | null; description: string | null }
  options: { name: string; values: string[] }[]
  /** Up to 50 */
  variants: { title: string; sku: string | null; price: { cents: number; currency: string } }[]
  images: { url: string; alt: string | null }[]
  /** Collection handles */
  collections: string[]
}

/** The collection as the app sees it: its own text and a sample of what's in it */
export type AiCollection = {
  id: string
  title: string
  handle: string
  /** The current description as plain text ('' when there is none) */
  description: string
  seo: { title: string | null; description: string | null }
  productCount: number
  /** Up to 30 products */
  products: { title: string; productType: string; tags: string[] }[]
}

/** The page being edited, or null when it hasn't been saved yet */
export type AiPage = { id: string; title: string; handle: string; body: string }

type AiRunRequestBase = {
  kind: 'ai.run'
  /** The generation id: idempotency key for retries, and what staff feedback refers to */
  id: string
  /** The ShopNex instance's public origin: its keys sign this request */
  instance: string
  shopId: string
  version: number
  shop: {
    name: string
    currency: string
    storefrontUrl: string | null
    /** The shop's catalog, for what needs it (product.classify, page.content): never more than listed here */
    catalog?: {
      collections: { handle: string; title: string }[]
      productTypes: string[]
      tags: string[]
      /** A sample of what the shop sells */
      products: { title: string; productType: string }[]
    }
  }
}

type AiSubjects = {
  product: { type: 'product'; product: AiProduct }
  collection: { type: 'collection'; collection: AiCollection }
  page: { type: 'page'; page: AiPage | null }
}

export type AiRunRequest = {
  [C in AiCapability]: AiRunRequestBase & {
    capability: C
    input: AiInput<C>
    subject: AiSubjects[(typeof aiCapabilities)[C]['subject']]
  }
}[AiCapability]

/** Instance side: headers for one request with this exact body */
export const signAiRequest = (signer: Signer, id: string, body: string, now = new Date()) =>
  signInstanceRequest(signer, id, body, 'Shopnex-AI/1.0', now)

/**
 * App side: checks the signature (with the keys of the instance the body names) and that it's under 5 minutes
 * old, and returns the parsed request, or null. Pass the raw body text, not re-serialized JSON.
 */
export async function verifyAiRequest(
  headers: Headers,
  body: string,
  options: { keys: KeyResolver; toleranceSeconds?: number },
) {
  const request = await verifyInstanceRequest<AiRunRequest>(headers, body, options)
  return request?.kind === 'ai.run' ? request : null
}
