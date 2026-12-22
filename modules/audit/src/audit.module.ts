import { defineModule } from '@shopnex/kit'
import { auditLog as auditLogRoutes, staff } from './audit.router'
import { auditLog } from './audit.schema'

export const auditModule = defineModule({
  name: 'audit',
  dependsOn: ['core', 'db', 'rpc', 'tenancy'],
  tables: { auditLog },
  router: { auditLog: auditLogRoutes, staff },
})
