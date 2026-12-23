import { defineModule } from '@shopnex/kit'
import './orders.hooks'
import { analytics, draftOrders as draftRoutes, invoices, orders as orderRoutes, pos } from './orders.router'
import {
  discountRedemptions,
  draftOrders,
  fulfillments,
  orderEvents,
  orderRefunds,
  orderReturns,
  orderItems,
  orderShippingLines,
  orderTransactions,
  orders,
} from './orders.schema'

// Cancelling and refunding an order are routes of @shopnex/payments (they send the refund to the payments app, which depends on orders)
export const ordersModule = defineModule({
  name: 'orders',
  dependsOn: [
    'catalog',
    'channels',
    'core',
    'custom-fields',
    'customers',
    'db',
    'pricing',
    'rpc',
    'storefront-sdk',
    'webhooks',
  ],
  tables: {
    discountRedemptions,
    draftOrders,
    fulfillments,
    orderEvents,
    orderItems,
    orderRefunds,
    orderReturns,
    orderShippingLines,
    orderTransactions,
    orders,
  },
  router: { orders: orderRoutes, analytics, draftOrders: draftRoutes, invoices, pos },
})
