// SSLCommerz for ShopNex (SoftoChain WS-2): a bundled payments app. The flow, settings and ShopNex side are shared
// (@shopnex/bd-payments); ./gateway.ts speaks SSLCommerz's API.
import { readFileSync } from 'node:fs'
import { startGatewayApp } from '@shopnex/bd-payments/server'
import { sslcommerzGateway } from './gateway'

startGatewayApp(sslcommerzGateway, {
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_sslcommerz',
  env: 'SSLCOMMERZ',
  defaultPort: 5530,
})
