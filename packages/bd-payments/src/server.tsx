/** @jsxRuntime automatic */
/** @jsxImportSource hono/jsx */
// Starts one gateway app: createShopnexApp + the shared routes, listening on its port. Each app's src/server.ts is
// one call to this with its adapter.
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { createLogger, createShopnexApp } from '@shopnex/app'
import { gatewayRoutes, type GatewayDeps } from './routes'
import type { GatewayAdapter } from './types'
import { message } from './util'

export function startGatewayApp(
  adapter: GatewayAdapter,
  opts: { icon: string; clientId: string; env: string; defaultPort: number },
) {
  const log = createLogger(adapter.id)
  const APP_URL = (process.env[`${opts.env}_APP_URL`] || `http://localhost:${opts.defaultPort}`).replace(/\/$/, '')
  const PORT = Number(process.env.PORT || new URL(APP_URL).port || opts.defaultPort)
  const APP_KEY = process.env[`${opts.env}_APP_KEY`] ?? ''

  const shopnex = createShopnexApp({
    icon: opts.icon,
    clientId: opts.clientId,
    appUrl: APP_URL,
    appKey: APP_KEY,
    // Listed as "Setup needed" right away; ready once keys are saved and tested
    onInstalled: async (shop) => void (await gw.configure(shop, Boolean(await shop.data.get(`gw:${adapter.id}`)))),
  })
  const gw = gatewayRoutes({
    adapter,
    // The SDK's generic types the request by its kind; the core's per-kind map is the same thing
    verify: shopnex.verifyPaymentsRequest as unknown as GatewayDeps['verify'],
    forShop: shopnex.forShop,
    authenticate: shopnex.authenticate,
    appUrl: APP_URL,
    appKey: APP_KEY,
    log,
  })
  const app = new Hono()
  app.route('/', shopnex.routes)
  app.route('/', gw.routes)
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    log.error({ err: error }, 'unhandled error')
    return c.json({ error: message(error) }, 500)
  })
  serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST || undefined }, () =>
    log.info('%s app on %s (port %s)', adapter.name, APP_URL, PORT),
  )
  return app
}
