export * as customerService from './customers'
export * as accountService from './accounts'
export {
  AccountError,
  LOGIN_CODE_ATTEMPTS,
  LOGIN_CODE_LENGTH,
  LOGIN_CODE_TTL_S,
  type AccountErrorCode,
  type SendLoginCode,
} from './accounts'
export { type Customer, type NewCustomer } from './customers.schema'
export * as phoneLoginService from './phone-login'
export { setOtpSender, type OtpMessage, type OtpSender } from './phone-login'
export { bdMobile, bdMobileE164, isBdMobile, isPlaceholderEmail, placeholderEmail } from './phone'
