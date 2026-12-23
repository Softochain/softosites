import { defineModule } from '@shopnex/kit'
import './payments.hooks'
import {
  orders as orderRoutes,
  paymentApps,
  paymentMethods as paymentMethodRoutes,
  paymentSessions as paymentSessionRoutes,
  paymentsAppApi,
  codPolicy,
} from './payments.router'
import { codPolicies, orderRiskAssessments, paymentMethods, paymentSessions, walletPayments } from './payments.schema'

export const paymentsModule = defineModule({
  name: 'payments',
  dependsOn: ['apps', 'core', 'customers', 'db', 'marketplace-sdk', 'orders', 'rpc', 'webhooks'],
  tables: { paymentMethods, paymentSessions, codPolicies, orderRiskAssessments, walletPayments },
  router: {
    paymentMethods: paymentMethodRoutes,
    paymentApps,
    paymentsApp: paymentsAppApi,
    paymentSessions: paymentSessionRoutes,
    orders: orderRoutes,
    codPolicy,
  },
})
