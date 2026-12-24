import { defineModule } from '@shopnex/kit'
import { builder } from './builder.router'
import { features } from './features.router'
import { softochainBuilderTurns, softochainIdempotency, softochainNonces, softochainShops, softochainSiteBuilds, softochainSsoTokens, softochainUsage } from './softochain.schema'

export const softochainModule = defineModule({
  name: 'softochain',
  dependsOn: ['ai', 'auth', 'catalog', 'channels', 'content', 'core', 'db', 'files', 'marketplace-sdk', 'rpc', 'storefront-sdk', 'tenancy', 'theme'],
  tables: { softochainShops, softochainUsage, softochainNonces, softochainIdempotency, softochainSsoTokens, softochainSiteBuilds, softochainBuilderTurns },
  router: { features, builder },
})
