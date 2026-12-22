// SoftoChain: phone identity for Bangladeshi buyers. Many have no email, so checkout and sign-in work by mobile number.
// Pure functions, no database: the hosted checkout's browser code and the landing page form use the same rules.

/** The BTRC mobile operator prefixes: 013 to 019 (Grameenphone, Banglalink, Robi, Airtel, Teletalk) */
const BD_LOCAL = /^01[3-9]\d{8}$/

/**
 * A Bangladeshi mobile number in its local 11-digit form (01XXXXXXXXX), or null. Accepts the forms buyers type:
 * spaces, dashes, dots and brackets, a +88 / 88 / +880 / 880 prefix, and Bangla digits.
 */
export function bdMobile(raw: string | null | undefined): string | null {
  if (!raw) return null
  const digits = raw
    .replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6))
    .replace(/[\s\-().]/g, '')
    .replace(/^\+/, '')
  const local = digits.startsWith('880') ? `0${digits.slice(3)}` : digits.startsWith('88') ? digits.slice(2) : digits
  return BD_LOCAL.test(local) ? local : null
}

export const isBdMobile = (raw: string | null | undefined) => bdMobile(raw) !== null

/** +8801XXXXXXXXX, for SMS gateways */
export const bdMobileE164 = (raw: string | null | undefined) => {
  const local = bdMobile(raw)
  return local ? `+88${local}` : null
}

/** Where a phone-only buyer is filed: a stable address on the reserved .invalid domain (RFC 2606), never emailed */
export const placeholderEmail = (phone: string) => `p${phone.replace(/\D/g, '')}@phone.invalid`

/** True for an address made by placeholderEmail: no email goes to it, and screens show the phone instead */
export const isPlaceholderEmail = (email: string | null | undefined) =>
  typeof email === 'string' && email.toLowerCase().endsWith('@phone.invalid')
