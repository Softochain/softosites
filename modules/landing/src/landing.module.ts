import { defineModule } from '@shopnex/kit'
import { landingPagesRouter } from './landing.router'
import { landingOrders, landingPages } from './landing.schema'

export const landingModule = defineModule({
  name: 'landing',
  dependsOn: ['cart', 'catalog', 'core', 'db', 'orders', 'rpc', 'tenancy'],
  tables: { landingPages, landingOrders },
  router: { landingPages: landingPagesRouter },
})
