// Puts the audit module to work: the permissions gate on every admin route, the audit log listener on every admin route
// that writes, and the staff hooks tenancy and auth run. Called once at startup (when the module's router loads, see
// audit.router.ts); registering again replaces, so a dev server that reloads does not run anything twice.
import { db, type Conn } from '@shopnex/db'
import { addAdminRouteListener, addRouteGate } from '@shopnex/rpc'
import { staffAccessChanged, staffSecurityEvent } from '@shopnex/tenancy'
import { recordAdminRoute, recordSecurityEvent } from './audit'
import { forgetMemberPermissions, gatePermissions } from './gate'

export function registerAudit(conn: Conn = db) {
  addRouteGate('audit.permissions', (info) => gatePermissions(conn, info))
  addAdminRouteListener('audit.log', (event) => recordAdminRoute(conn, event))
  staffAccessChanged.on('audit.permissions-cache', (_conn, { shopId, userId }) => forgetMemberPermissions(shopId, userId))
  staffSecurityEvent.on('audit.log', async (listenerConn, event) => {
    try {
      await recordSecurityEvent(listenerConn, event)
    } catch (error) {
      console.error('audit log: could not record a security event', error)
    }
  })
}
