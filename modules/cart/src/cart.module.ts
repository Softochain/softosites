import { defineModule } from '@shopnex/kit'
import './cart.hooks'
import {
  carrierServices as carrierServiceRoutes,
  carrierServicesApp as carrierAppRoutes,
  shippingRates as shippingRateRoutes,
  shippingZones as shippingZoneRoutes,
} from './cart.router'
import { cartLines, carts, carrierServices, shippingRates, shippingZones } from './cart.schema'

// email_deliveries points at carts, so email sits above this
export const cartModule = defineModule({
  name: 'cart',
  dependsOn: [
    'apps',
    'catalog',
    'channels',
    'core',
    'custom-fields',
    'customers',
    'db',
    'marketplace-sdk',
    'orders',
    'payments',
    'pricing',
    'rpc',
  ],
  tables: { cartLines, carts, carrierServices, shippingRates, shippingZones },
  router: {
    shippingRates: shippingRateRoutes,
    shippingZones: shippingZoneRoutes,
    carrierServices: carrierServiceRoutes,
    carrierServicesApp: carrierAppRoutes,
  },
})
