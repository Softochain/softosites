// Admin API: Marketing → Landing pages. Staff only (like pages and themes).
import { createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import {
  landingDocument,
  landingFromTemplateInput,
  landingPageInput,
  landingPageUpdate,
  landingProductRef,
} from './landing.contract'
import { landingOrders, landingPages, type LandingPage } from './landing.schema'
import * as landingService from './landing'
import { renderLandingPage } from './render'
import { LANDING_TEMPLATES, templateById } from './templates'

const { admin } = createProcedures()

const id = z.object({ id: z.uuid() })
const pageOutput = createSelectSchema(landingPages)
const listOutput = pageOutput.extend({ orders: z.number().int(), revenueCents: z.number().int() })
const orderOutput = createSelectSchema(landingOrders)
const templateOutput = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  bestFor: z.string(),
  products: z.object({ min: z.number().int(), max: z.number().int() }),
})

const appUrl = () => process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'

export const landingPagesRouter = {
  templates: admin
    .route({ method: 'GET', path: '/admin/landing-pages/templates' })
    .output(z.array(templateOutput))
    .handler(() => LANDING_TEMPLATES.map(({ build: _, ...t }) => t)),
  list: admin
    .route({ method: 'GET', path: '/admin/landing-pages' })
    .output(z.array(listOutput))
    .handler(({ context }) => landingService.list(context.shop.id, db)),
  get: admin
    .route({ method: 'GET', path: '/admin/landing-pages/{id}' })
    .input(id)
    .output(pageOutput)
    .handler(({ input, context }) => landingService.getOrThrow(context.shop.id, input.id, db)),
  createFromTemplate: admin
    .route({ method: 'POST', path: '/admin/landing-pages/from-template' })
    .input(landingFromTemplateInput)
    .output(pageOutput)
    .handler(({ input, context }) => landingService.createFromTemplate(context.shop.id, input, db)),
  create: admin
    .route({ method: 'POST', path: '/admin/landing-pages' })
    .input(landingPageInput)
    .output(pageOutput)
    .handler(({ input, context }) => landingService.create(context.shop.id, input, db)),
  update: admin
    .route({ method: 'PATCH', path: '/admin/landing-pages/{id}' })
    .input(id.extend(landingPageUpdate.shape))
    .output(pageOutput)
    .handler(({ input: { id, ...patch }, context }) => landingService.update(context.shop.id, id, patch, db)),
  duplicate: admin
    .route({ method: 'POST', path: '/admin/landing-pages/{id}/duplicate' })
    .input(id)
    .output(pageOutput)
    .handler(({ input, context }) => landingService.duplicate(context.shop.id, input.id, db)),
  delete: admin
    .route({ method: 'DELETE', path: '/admin/landing-pages/{id}' })
    .input(id)
    .output(z.object({ ok: z.literal(true) }))
    .handler(async ({ input, context }) => {
      await landingService.remove(context.shop.id, input.id, db)
      return { ok: true as const }
    }),
  /** The page as buyers would see it, with the editor's unsaved changes (document, products, template) */
  preview: admin
    .route({ method: 'POST', path: '/admin/landing-pages/{id}/preview' })
    .input(
      id.extend({
        document: landingDocument.optional(),
        products: z.array(landingProductRef).max(24).optional(),
        template: z.string().max(40).optional(),
      }),
    )
    .output(z.object({ html: z.string() }))
    .handler(async ({ input, context }) => {
      const saved = await landingService.getOrThrow(context.shop.id, input.id, db)
      const draft: LandingPage = {
        ...saved,
        ...(input.document && { document: input.document as Record<string, unknown> }),
        ...(input.products && {
          products: input.products.map((p) => ({ productId: p.productId, highlight: p.highlight ?? null })),
        }),
        ...(input.template && templateById(input.template) && { template: input.template }),
      }
      const view = await landingService.buildView(draft, db, { preview: true })
      const origin = context.shop.storefrontUrl ?? appUrl()
      return { html: renderLandingPage(view, { origin, orderUrl: '#', preview: true }) }
    }),
  orders: admin
    .route({ method: 'GET', path: '/admin/landing-pages/{id}/orders' })
    .input(id)
    .output(z.array(orderOutput))
    .handler(async ({ input, context }) => {
      await landingService.getOrThrow(context.shop.id, input.id, db)
      return landingService.orders(context.shop.id, input.id, db)
    }),
}
