// Admin routes of the chat builder (builder.ts): the merchant's own session (the SSO from the customer dashboard lands
// here). Reading is open to the shop's staff; sending messages, restoring and publishing need the owner or an admin,
// because they change the live site's design and use the plan's AI quota.
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { createProcedures } from '@shopnex/rpc'
import * as builderService from './builder'
import { takeBuilderRun } from './builder-guard'

const { admin, shopManager } = createProcedures()

const attachment = z.object({
  url: z
    .string()
    .max(2000)
    .regex(/^(https:\/\/|\/)[^\s"'<>]+$/, 'An https or site-relative URL'),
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
      }),
    )
    .handler(async function* ({ context, input, signal }) {
      const guard = takeBuilderRun(userOf(context), context.headers)
      if (!guard.ok) {
        const bn = /[\u0980-\u09FF]/.test(input.message) || !context.shop.language?.toLowerCase().startsWith('en')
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
}
