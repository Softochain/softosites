import { defineModule } from '@shopnex/kit'
import { marketing } from './marketing.router'
import { marketingBrowserContext, marketingEvents, marketingRedirects, marketingSeo, marketingSettings, marketingSnippets } from './marketing.schema'

export const marketingModule = defineModule({
  name: 'marketing',
  dependsOn: ['cart', 'core', 'db', 'kit', 'log', 'orders', 'rpc', 'tenancy'],
  tables: { marketingSettings, marketingSnippets, marketingSeo, marketingRedirects, marketingEvents, marketingBrowserContext },
  router: { marketing },
})
