import { defineError, type ErrorCode } from '@shopnex/kit'

export type CartErrorData = {
  variantIds?: string[]
  lineIds?: string[]
  variantId?: string
  available?: number
  /** CHECKOUT_FIELD_REQUIRED: the empty field */
  field?: 'phone' | 'company' | 'address2' | 'email' | 'division' | 'district' | 'thana'
  /** DUPLICATE_ORDER: the order placed a moment ago with the same contact and items */
  orderNumber?: number
}

// Each code's status is the one the Admin API answers with; the Storefront maps the same errors to its typed ones
const CartErrorBase = defineError('CartError', {
  CART_NOT_FOUND: 'NOT_FOUND',
  CART_COMPLETED: 'CONFLICT',
  EMPTY_CART: 'BAD_REQUEST',
  LINE_NOT_FOUND: 'BAD_REQUEST',
  // variant unknown, from another shop, or its product isn't active
  VARIANT_NOT_FOUND: 'NOT_FOUND',
  OUT_OF_STOCK: 'BAD_REQUEST',
  // checkout: unknown/inactive shipping rate or payment method, or none chosen when the shop requires one
  INVALID_SHIPPING_RATE: 'BAD_REQUEST',
  INVALID_PAYMENT_METHOD: 'BAD_REQUEST',
  // checkout: the carrier rate needs a pickup point and none (or an unusable one) was given
  PICKUP_POINT_REQUIRED: 'BAD_REQUEST',
  // checkout: a field the shop requires (Settings → General → Checkout fields) is empty; details.field says which
  CHECKOUT_FIELD_REQUIRED: 'BAD_REQUEST',
  // checkout: the gift card code can't be used (unknown, disabled, expired, empty)
  GIFT_CARD_NOT_APPLICABLE: 'BAD_REQUEST',
  // SoftoChain checkout: the buyer gave no way to reach them, a phone that isn't a Bangladeshi mobile, a malformed email,
  // or a division/district/thana that don't belong together (details.field says which)
  CONTACT_REQUIRED: 'BAD_REQUEST',
  INVALID_PHONE: 'BAD_REQUEST',
  INVALID_EMAIL: 'BAD_REQUEST',
  INVALID_ADDRESS: 'BAD_REQUEST',
  // SoftoChain checkout: the same contact ordered the same items minutes ago (details.orderNumber); pass allowDuplicate
  DUPLICATE_ORDER: 'CONFLICT',
  // a carrier service: not an installed app, or a rates URL outside the app's origin
  NOT_A_CARRIER_APP: 'FORBIDDEN',
  INVALID_RATES_URL: 'BAD_REQUEST',
})
export type CartErrorCode = ErrorCode<typeof CartErrorBase>

export class CartError extends CartErrorBase {
  constructor(
    code: CartErrorCode,
    message: string,
    readonly data: CartErrorData = {},
  ) {
    super(code, message)
  }
}
