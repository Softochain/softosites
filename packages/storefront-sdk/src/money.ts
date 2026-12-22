// Formatting ShopNex money (dependency-free, for servers and theme scripts alike)
import type { Money } from './schemas'

const formats = new Map<string, Intl.NumberFormat>()

/** How a price is written beyond its language */
export interface MoneyFormatOptions {
  /**
   * Bangla digits (০-৯) when the language is Bangla (the shop's Settings → General choice, `Shop.banglaDigits`); Latin
   * digits otherwise. Ignored for every other language. The default is off on a server and the page's choice in a browser.
   */
  banglaDigits?: boolean
}

/** In a browser, the language of the page (<html lang>), so a theme script needs no setup; English anywhere else */
const pageLanguage = () =>
  (globalThis as { document?: { documentElement?: { lang?: string } } }).document?.documentElement?.lang || 'en'

/** In a browser, whether the page writes prices in Bangla digits (the storefront says so in <meta name="shopnex-digits">) */
const pageBanglaDigits = () =>
  (
    globalThis as { document?: { querySelector?: (s: string) => { getAttribute(name: string): string | null } | null } }
  ).document
    ?.querySelector?.('meta[name="shopnex-digits"]')
    ?.getAttribute('content') === 'beng'

/** Bangla (bn, bn-BD…): its own digits by default in Intl, so they are always chosen explicitly */
const isBangla = (locale: string) => /^bn(?:-|$)/i.test(locale)

/** The digits a language is written in here: Bangla only on request, else Latin; other languages keep their own */
const numberingOf = (locale: string, banglaDigits: boolean) =>
  isBangla(locale) ? (banglaDigits ? 'beng' : 'latn') : undefined

function format(currencyCode: string, locale: string, banglaDigits = false) {
  const numberingSystem = numberingOf(locale, banglaDigits)
  const key = `${locale}|${currencyCode}|${numberingSystem ?? ''}`
  let f = formats.get(key)
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { style: 'currency', currency: currencyCode, numberingSystem })
    } catch {
      // A tag the runtime can't parse must not break a price: fall back to English
      f = new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode })
    }
    formats.set(key, f)
  }
  return f
}

const takas = new Map<string, Intl.NumberFormat>()

/**
 * Bangladeshi taka the way shops in Bangladesh write it, in any language: the ৳ sign first, South Asian grouping
 * (৳1,25,000), no paisa when the amount is whole (৳1,250, ৳1,250.50). Intl writes "BDT 1,250.00" in English and puts
 * the sign last in Bangla.
 */
function formatTaka(amountMinor: number, locale: string, banglaDigits: boolean) {
  const whole = amountMinor % 100 === 0
  const numberingSystem = isBangla(locale) && banglaDigits ? 'beng' : 'latn'
  const key = `${numberingSystem}|${whole}`
  let f = takas.get(key)
  if (!f) {
    const digits = whole ? 0 : 2
    f = new Intl.NumberFormat('bn', { numberingSystem, minimumFractionDigits: digits, maximumFractionDigits: digits })
    takas.set(key, f)
  }
  return `${amountMinor < 0 ? '-' : ''}৳${f.format(Math.abs(amountMinor) / 100)}`
}

/**
 * "$19.99" from ShopNex money (integer minor units: cents for USD, yen for JPY), written the way `locale` writes it:
 * "19,99 $US" in French. The default is English on a server and the page's language in a browser. Taka is always
 * "৳1,250" (see formatTaka); Bangla is written in Latin digits unless `banglaDigits` asks for its own.
 */
export function formatMoney(
  money: Money,
  locale: string = pageLanguage(),
  { banglaDigits = pageBanglaDigits() }: MoneyFormatOptions = {},
) {
  if (money.currencyCode.toUpperCase() === 'BDT') return formatTaka(money.amountMinor, locale, banglaDigits)
  const f = format(money.currencyCode, locale, banglaDigits)
  const digits = f.resolvedOptions().maximumFractionDigits ?? 2
  return f.format(money.amountMinor / 10 ** digits)
}

/** "19.99": the amount in major units with the currency's own number of decimals, no symbol or grouping */
export function moneyAmount(money: Money) {
  const digits = format(money.currencyCode, 'en').resolvedOptions().maximumFractionDigits ?? 2
  return (money.amountMinor / 10 ** digits).toFixed(digits)
}

/** How many digits follow the decimal point in `currencyCode`: 0 for JPY, 2 for USD, 3 for BHD */
export function currencyDigits(currencyCode: string) {
  return format(currencyCode, 'en').resolvedOptions().maximumFractionDigits ?? 2
}

/** Text typed in a price field ("19.99", "1,000") → integer minor units, null when empty, NaN for junk or too many decimals */
export function parseMoney(text: string, currencyCode: string): number | null {
  const trimmed = text.trim().replace(/,/g, '')
  if (trimmed === '') return null
  const digits = currencyDigits(currencyCode)
  const pattern = digits === 0 ? /^-?\d+$/ : new RegExp(`^-?\\d*(\\.\\d{0,${digits}})?$`)
  if (!pattern.test(trimmed) || !/\d/.test(trimmed)) return Number.NaN
  return Math.round(Number(trimmed) * 10 ** digits)
}
