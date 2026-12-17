// Extension points for modules that sit above tenancy (SoftoChain: shop status and plan limits). Hooks are found by name
// (see @shopnex/kit hooks), so tenancy never imports the module that listens. With no listener each of them does nothing.
import { defineHook } from '@shopnex/kit'
import type { Conn } from '@shopnex/db'

/** Run after a storefront request resolved to a shop; a listener sets `refusal` to keep the storefront from serving it */
export type StorefrontRefusal = 'shop_suspended' | 'shop_expired' | 'shop_deleted'
export const storefrontGate = defineHook<{ shopId: string; refusal?: StorefrontRefusal }, Conn>('shop.storefront-gate')

/** Run before something a plan may cap is added; a listener throws to refuse */
export const shopLimit = defineHook<{ shopId: string; resource: 'products' | 'staff' | 'domains'; adding?: number }, Conn>('shop.limit')
