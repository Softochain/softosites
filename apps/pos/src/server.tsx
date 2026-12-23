// Point of Sale for ShopNex: a bundled app on @shopnex/app. Runs next to ShopNex (its own process). A sale is a ShopNex
// order rung up through the orders module's POS routes (channel pos, stock through the orders module, tagged pos); this
// app keeps registers, cash sessions (X/Z), the sale log and held carts in a Postgres schema of its own (app_pos,
// APP_DATABASE_URL), and each shop's POS settings in that shop's own ShopNex storage. See app.tsx for the routes.
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { createShopnexApp } from '@shopnex/app'
import { openAppDatabase } from '@shopnex/app/store'
import { buildApp } from './app'
import { log } from './log'
import { migrationsFolder } from './migrations'
import { SCHEMA } from './schema'
import { openStore } from './store'

// Public origin ShopNex and the admin (iframe) reach this app at
const APP_URL = (process.env.POS_APP_URL || 'http://localhost:5800').replace(/\/$/, '')
const PORT = Number(process.env.PORT || new URL(APP_URL).port || 5800)

const database = await openAppDatabase({ schema: SCHEMA })
await database.migrate(migrationsFolder())
const store = openStore(database.db)

const icon = readFileSync(new URL('./icon.svg', import.meta.url), 'utf8')
// Its identity is POS_APP_KEY (env only). ShopNex reads the public key from /.well-known/shopnex-app.json
const shopnex = createShopnexApp({ icon, clientId: 'app_pos', appUrl: APP_URL, appKey: process.env.POS_APP_KEY })

const app = buildApp({
  shopnex,
  store,
  icon,
  assets: {
    cart: readFileSync(new URL('./cart.js', import.meta.url), 'utf8'),
    client: readFileSync(new URL('./pos-client.js', import.meta.url), 'utf8'),
    css: readFileSync(new URL('./pos.css', import.meta.url), 'utf8'),
  },
})

serve({ fetch: app.fetch, port: PORT }, () => log.info('POS app on %s (port %d)', APP_URL, PORT))
