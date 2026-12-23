// bKash for ShopNex (SoftoChain WS-2): a bundled payments app. The flow, settings and ShopNex side are shared
// (@shopnex/bd-payments); ./gateway.ts speaks bKash's API.
import { readFileSync } from 'node:fs'
import { startGatewayApp } from '@shopnex/bd-payments/server'
import { bkashGateway } from './gateway'

startGatewayApp(bkashGateway, {
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_bkash',
  env: 'BKASH',
  defaultPort: 5510,
})
