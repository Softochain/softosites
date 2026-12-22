export * as customerService from './customers'
export * as accountService from './accounts'
export {
  AccountError,
  LOGIN_CODE_ATTEMPTS,
  LOGIN_CODE_LENGTH,
  LOGIN_CODE_TTL_S,
  MAX_ADDRESSES,
  PASSWORD_MAX,
  PASSWORD_MIN,
  RESET_TTL_MIN,
  VERIFY_TTL_H,
  type AccountErrorCode,
  type AccountMailer,
  type AddressInput,
  type SendLoginCode,
} from './accounts'
export { type Customer, type CustomerAddress, type NewCustomer } from './customers.schema'
export * as phoneLoginService from './phone-login'
export { setOtpSender, type OtpMessage, type OtpSender } from './phone-login'
export { bdMobile, bdMobileE164, isBdMobile, isPlaceholderEmail, placeholderEmail } from './phone'
