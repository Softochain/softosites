// Normalising and hashing customer data for the conversions APIs: platforms match people on SHA-256 of the
// normalised value and never receive the plain email or phone.
import { createHash } from 'node:crypto'

export const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

export function normalizeEmail(email: string | null | undefined): string | null {
  const v = (email ?? '').trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null
}

/**
 * Digits only, with the country code (Meta and TikTok require it): "+880 1712-345678" → 8801712345678. A local number
 * ("01712345678") gets the shop's country code when one is set; without it the number is used as it is.
 */
export function normalizePhone(phone: string | null | undefined, countryCode = ''): string | null {
  const raw = (phone ?? '').trim()
  if (!raw) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) return digits.length >= 7 ? digits : null
  if (digits.startsWith('00')) digits = digits.slice(2)
  else if (countryCode && digits.startsWith('0')) digits = countryCode + digits.slice(1)
  else if (countryCode && !digits.startsWith(countryCode) && digits.length <= 10) digits = countryCode + digits
  return digits.length >= 7 ? digits : null
}

export const hashEmail = (email: string | null | undefined) => {
  const v = normalizeEmail(email)
  return v ? sha256(v) : null
}
export const hashPhone = (phone: string | null | undefined, countryCode = '') => {
  const v = normalizePhone(phone, countryCode)
  return v ? sha256(v) : null
}
