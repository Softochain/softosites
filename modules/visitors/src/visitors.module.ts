import { defineModule } from '@shopnex/kit'
import { visitorsRouter } from './visitors.router'
import { visitorConversions, visitorDaily, visitorHits, visitorSettings } from './visitors.schema'

export const visitorsModule = defineModule({
  name: 'visitors',
  dependsOn: ['core', 'db', 'rpc', 'tenancy'],
  tables: { visitorHits, visitorDaily, visitorSettings, visitorConversions },
  router: { visitors: visitorsRouter },
})
