// Nagad for ShopNex (SoftoChain WS-2): a bundled payments app. The flow, settings and ShopNex side are shared
// (@shopnex/bd-payments); ./gateway.ts speaks Nagad's API.
import { readFileSync } from 'node:fs'
import { startGatewayApp } from '@shopnex/bd-payments/server'
import { nagadGateway } from './gateway'

startGatewayApp(nagadGateway, {
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_nagad',
  env: 'NAGAD',
  defaultPort: 5520,
})
