import { defineModule } from '@shopnex/kit'
import { features } from './features.router'
import { softochainIdempotency, softochainNonces, softochainShops, softochainSsoTokens, softochainUsage } from './softochain.schema'

export const softochainModule = defineModule({
  name: 'softochain',
  dependsOn: ['auth', 'catalog', 'channels', 'content', 'core', 'db', 'rpc', 'tenancy'],
  tables: { softochainShops, softochainUsage, softochainNonces, softochainIdempotency, softochainSsoTokens },
  router: { features },
})
