/** Bangladesh mobile numbers as couriers want them: 11 digits, 01XXXXXXXXX. Returns null when it is not one. */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null
  let digits = input.replace(/[^\d]/g, '')
  if (digits.startsWith('00880')) digits = digits.slice(4)
  if (digits.startsWith('880')) digits = digits.slice(2)
  if (digits.length === 10 && digits.startsWith('1')) digits = `0${digits}`
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null
}
