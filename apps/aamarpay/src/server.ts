// aamarPay for ShopNex (SoftoChain WS-2): a bundled payments app. The flow, settings and ShopNex side are shared
// (@shopnex/bd-payments); ./gateway.ts speaks aamarPay's API.
import { readFileSync } from 'node:fs'
import { startGatewayApp } from '@shopnex/bd-payments/server'
import { aamarpayGateway } from './gateway'

startGatewayApp(aamarpayGateway, {
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_aamarpay',
  env: 'AAMARPAY',
  defaultPort: 5540,
})
