import { defineError, type ErrorCode } from '@shopnex/kit'

// Domain error; each code's status is the one the Admin API (and the public order route) answers with
export const LandingError = defineError('LandingError', {
  PAGE_NOT_FOUND: 'NOT_FOUND',
  SLUG_TAKEN: 'CONFLICT',
  TEMPLATE_NOT_FOUND: 'BAD_REQUEST',
  // the template takes fewer or more products than given
  PRODUCT_COUNT: 'BAD_REQUEST',
  // a product id that isn't this shop's
  PRODUCT_NOT_FOUND: 'BAD_REQUEST',
  // order form: a variant that isn't on this page, or a bundle missing one of its products
  INVALID_LINES: 'BAD_REQUEST',
  INVALID_DOCUMENT: 'BAD_REQUEST',
  // order form: not a mobile number the couriers can call
  INVALID_PHONE: 'BAD_REQUEST',
})
export type LandingError = InstanceType<typeof LandingError>
export type LandingErrorCode = ErrorCode<typeof LandingError>
