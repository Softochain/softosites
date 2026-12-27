// Admin routes of the chat builder (builder.ts): the merchant's own session (the SSO from the customer dashboard lands
// here). Reading is open to the shop's staff; sending messages, restoring and publishing need the owner or an admin,
// because they change the live site's design and use the plan's AI quota.
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { createProcedures } from '@shopnex/rpc'
import * as builderService from './builder'
import { takeBuilderRun, takeTranscribeRun } from './builder-guard'
import { db } from '@shopnex/db'
import { eq } from 'drizzle-orm'
import { shopDomains } from '@shopnex/tenancy/schema'
import { attachDomain, detachDomain, domainStatus } from './domains'
import { isUnpaid } from './gate'
import { billingUrl } from './config'

const { admin, shopManager } = createProcedures()

const attachment = z.object({
  url: z
    .string()
    .max(2000)
    .refine(builderService.isAllowedAttachmentUrl, 'Must be a root-relative path or an https URL on this platform'),
  kind: z.enum(['logo', 'image']),
})

const userOf = (context: object) => (context as { user?: { id?: string } }).user?.id ?? null

export const builder = {
  state: admin
    .route({ method: 'GET', path: '/admin/builder' })
    .handler(async ({ context }) => builderService.state(context.shop.id)),

  /** Streams BuilderEvent objects: the stored message, steps, the reply in pieces, then done or error */
  chat: shopManager
    .input(
      z.object({
        message: z.string().trim().min(1).max(builderService.MAX_MESSAGE),
        attachments: z.array(attachment).max(builderService.MAX_ATTACHMENTS).optional(),
        /** The section (and block) clicked in the preview that the message is about */
        target: z
          .object({ sectionId: z.string().min(1).max(100), blockId: z.string().min(1).max(100).optional() })
          .optional(),
      }),
    )
    .handler(async function* ({ context, input, signal }) {
      const guard = takeBuilderRun(userOf(context), context.headers)
      if (!guard.ok) {
        const bn = builderService.languageOf(input.message, context.shop) === 'bn'
        const mins = Math.max(1, Math.ceil(guard.retryAfterS / 60))
        yield {
          type: 'error' as const,
          code: 'limit' as const,
          message:
            guard.reason === 'busy'
              ? bn ? 'আগের মেসেজটি এখনো চলছে। শেষ হলে আবার পাঠান।' : 'Your previous message is still running. Send the next one when it finishes.'
              : bn ? `অনেক দ্রুত মেসেজ পাঠানো হয়েছে। প্রায় ${mins} মিনিট পর আবার চেষ্টা করুন।` : `You're sending messages too fast. Please try again in about ${mins} min.`,
          credits: await builderService.credits(context.shop.id),
        }
        return
      }
      try {
        yield* builderService.chat(context.shop.id, userOf(context), input, signal)
      } finally {
        guard.release()
      }
    }),

  /** The sections of the live site by name, for naming what the owner clicks in the preview */
  sections: admin
    .route({ method: 'GET', path: '/admin/builder/sections' })
    .handler(async ({ context }) => ({ sections: await builderService.sections(context.shop.id) })),

  /** A text rewritten in place in the preview: saved as a version (Undo works), no AI credit used */
  inlineEdit: shopManager
    .route({ method: 'POST', path: '/admin/builder/inline-edit' })
    .input(
      z.object({
        sectionId: z.string().min(1).max(100),
        blockId: z.string().min(1).max(100).optional(),
        originalText: z.string().min(1).max(2000),
        newText: z.string().max(2000),
      }),
    )
    .handler(async ({ context, input }) => builderService.inlineEdit(context.shop.id, userOf(context), input)),

  restore: shopManager
    .route({ method: 'POST', path: '/admin/builder/restore' })
    .input(z.object({ turnId: z.string().min(1).max(100), which: z.enum(['before', 'after']) }))
    .handler(async ({ context, input }) => {
      try {
        return await builderService.restore(context.shop.id, input.turnId, input.which, userOf(context))
      } catch (err) {
        if ((err as { code?: string }).code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: (err as Error).message })
        throw err
      }
    }),

  undo: shopManager
    .route({ method: 'POST', path: '/admin/builder/undo' })
    .handler(async ({ context }) => ({ turn: await builderService.undo(context.shop.id, userOf(context)) })),

  publish: shopManager
    .route({ method: 'POST', path: '/admin/builder/publish' })
    .handler(async ({ context }) => builderService.publish(context.shop.id)),

  /** Transcribes a short voice clip (<=25s, <=2MB) via Groq Whisper without auto-sending a chat turn. */
  transcribe: shopManager
    .route({ method: 'POST', path: '/admin/builder/transcribe' })
    .input(
      z.object({
        file: z.file(),
        language: z.enum(['bn', 'en']).optional(),
      }),
    )
    .handler(async ({ context, input }) => {
      if (!(await builderService.isManaged(context.shop.id))) {
        throw new ORPCError('FORBIDDEN', { message: 'Voice input is only available for sites hosted by SoftoChain.' })
      }
      const guard = takeTranscribeRun(userOf(context), context.headers)
      if (!guard.ok) {
        const mins = Math.max(1, Math.ceil(guard.retryAfterS / 60))
        throw new ORPCError('TOO_MANY_REQUESTS', {
          message:
            guard.reason === 'busy'
              ? 'Your previous voice recording is still transcribing. Please wait a moment.'
              : `Too many voice transcriptions. Please try again in about ${mins} min.`,
        })
      }
      try {
        if (!builderService.normalizeAudioMime(input.file.type)) {
          throw new ORPCError('BAD_REQUEST', { message: 'Unsupported audio format. Please record WebM, OGG, MP4, MP3, or WAV audio.' })
        }
        if (input.file.size <= 0) {
          throw new ORPCError('BAD_REQUEST', { message: 'Audio recording is empty.' })
        }
        if (input.file.size > builderService.MAX_AUDIO_BYTES) {
          throw new ORPCError('PAYLOAD_TOO_LARGE', { message: 'Audio recording exceeds the 2 MB limit.' })
        }
        const bytes = new Uint8Array(await input.file.arrayBuffer())
        return await builderService.transcribeAudio(bytes, input.file.type, {
          shopId: context.shop.id,
          ...(input.language && { language: input.language }),
        })
      } catch (err) {
        if (err instanceof ORPCError) throw err
        if (err instanceof builderService.TranscribeError) {
          if (err.code === 'INVALID_AUDIO') throw new ORPCError('BAD_REQUEST', { message: err.message })
          if (err.code === 'TOO_LARGE') throw new ORPCError('PAYLOAD_TOO_LARGE', { message: err.message })
          if (err.code === 'NOT_CONFIGURED') throw new ORPCError('SERVICE_UNAVAILABLE', { message: err.message })
          if (err.code === 'RATE_LIMITED') throw new ORPCError('TOO_MANY_REQUESTS', { message: err.message })
          throw new ORPCError('BAD_GATEWAY', { message: err.message })
        }
        throw err
      } finally {
        guard.release()
      }
    }),

  /** The domain step: the shop's own domain (DNS records to set, and whether DNS is found yet). Connecting is for paid
   *  sites only; an unpaid preview is told to subscribe first. Buying a domain is done in billing (same checkout). */
  domain: {
    get: admin.route({ method: 'GET', path: '/admin/builder/domain' }).handler(async ({ context }) => {
      const [row] = await db.select().from(shopDomains).where(eq(shopDomains.shopId, context.shop.id)).limit(1)
      const unpaid = await isUnpaid(db, context.shop.id)
      const publicOrigin = billingUrl().replace('://billing.', '://').replace(/\/+$/, '')
      const buy = new URL(`${publicOrigin}/domains`)
      const appOrigin = (process.env.APP_URL?.trim() || 'https://aisitebuilder.softochain.com').replace(/\/+$/, '')
      const returnBase = (() => {
        try {
          const u = new URL(appOrigin)
          return u.protocol === 'https:' ? u.origin : 'https://aisitebuilder.softochain.com'
        } catch {
          return 'https://aisitebuilder.softochain.com'
        }
      })()
      buy.searchParams.set('return_to', `${returnBase}/admin/builder`)
      return {
        unpaid,
        buyUrl: buy.toString(),
        domain: row ? await domainStatus(context.shop.id, row.domain) : null,
      }
    }),
    connect: shopManager
      .route({ method: 'POST', path: '/admin/builder/domain' })
      .input(z.object({ domain: z.string().trim().min(3).max(253) }))
      .handler(async ({ context, input }) => {
        if (await isUnpaid(db, context.shop.id)) throw new ORPCError('FORBIDDEN', { message: 'Subscribe to a plan before connecting a domain.' })
        return attachDomain(context.shop.id, input.domain)
      }),
    check: shopManager
      .route({ method: 'POST', path: '/admin/builder/domain/check' })
      .input(z.object({ domain: z.string().trim().min(3).max(253) }))
      .handler(async ({ context, input }) => domainStatus(context.shop.id, input.domain)),
    remove: shopManager
      .route({ method: 'DELETE', path: '/admin/builder/domain' })
      .input(z.object({ domain: z.string().trim().min(3).max(253) }))
      .handler(async ({ context, input }) => detachDomain(context.shop.id, input.domain)),
  },
}
