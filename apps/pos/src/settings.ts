// Each shop's POS settings, kept in its own (encrypted) ShopNex app storage: receipt header and footer, VAT, cash
// rounding, the language of the counter screen, and an optional SMS gateway for text receipts.
import type { AppData } from '@shopnex/app'

export type PosSettings = {
  receiptHeader: string
  receiptFooter: string
  /** VAT/TIN or BIN number printed on the receipt */
  taxNumber: string
  taxRatePercent: number
  taxIncluded: boolean
  /** Cash totals rounded down to this many minor units (0: none) */
  roundingStepCents: number
  language: 'en' | 'bn'
  /** Ask for a cash float when a register is opened (else 0) */
  askFloat: boolean
  /** Optional: an https URL the app POSTs { to, message } to for SMS receipts (the shop's own gateway) */
  smsWebhookUrl: string
}

export const DEFAULT_SETTINGS: PosSettings = {
  receiptHeader: '',
  receiptFooter: 'Thank you! / ধন্যবাদ!',
  taxNumber: '',
  taxRatePercent: 0,
  taxIncluded: true,
  roundingStepCents: 0,
  language: 'en',
  askFloat: true,
  smsWebhookUrl: '',
}

export const ROUNDING_CHOICES = [0, 100, 500, 1000]
const KEY = 'pos_settings'

export class SettingsError extends Error {}

/** A clean copy of what the form sent, or a SettingsError naming the field that is wrong */
export function parseSettings(input: Record<string, unknown>, current: PosSettings = DEFAULT_SETTINGS): PosSettings {
  const text = (name: keyof PosSettings, max: number) => {
    const value = input[name] === undefined ? String(current[name]) : String(input[name] ?? '')
    const trimmed = value.replace(/\r\n/g, '\n').trim()
    if (trimmed.length > max) throw new SettingsError(`${name} can be up to ${max} characters`)
    return trimmed
  }
  const bool = (name: keyof PosSettings) =>
    input[name] === undefined ? (current[name] as boolean) : input[name] === true || input[name] === 'on' || input[name] === 'true'
  const rate = input.taxRatePercent === undefined ? current.taxRatePercent : Number(input.taxRatePercent)
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new SettingsError('VAT must be between 0 and 100 percent')
  const rounding = input.roundingStepCents === undefined ? current.roundingStepCents : Number(input.roundingStepCents)
  if (!ROUNDING_CHOICES.includes(rounding)) throw new SettingsError('Choose a rounding step from the list')
  const language = input.language === undefined ? current.language : input.language
  if (language !== 'en' && language !== 'bn') throw new SettingsError('Choose English or বাংলা')
  const sms = text('smsWebhookUrl', 500)
  if (sms) {
    let url: URL
    try {
      url = new URL(sms)
    } catch {
      throw new SettingsError('The SMS gateway must be a full https:// URL')
    }
    // https only, and never an address inside the app's own network
    if (url.protocol !== 'https:' || isPrivateHost(url.hostname)) {
      throw new SettingsError('The SMS gateway must be a public https:// URL')
    }
  }
  return {
    receiptHeader: text('receiptHeader', 500),
    receiptFooter: text('receiptFooter', 500),
    taxNumber: text('taxNumber', 60),
    taxRatePercent: Math.round(rate * 100) / 100,
    taxIncluded: bool('taxIncluded'),
    roundingStepCents: rounding,
    language,
    askFloat: bool('askFloat'),
    smsWebhookUrl: sms,
  }
}

/** Hosts an SMS gateway URL must not point at: loopback, private ranges, link-local, metadata endpoints */
export function isPrivateHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return true
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (!v4) return !host.includes('.')
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
}

export async function readSettings(data: Pick<AppData, 'get'>): Promise<PosSettings> {
  const saved = await data.get<Partial<PosSettings>>(KEY).catch(() => null)
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) }
}

export async function saveSettings(data: Pick<AppData, 'set'>, settings: PosSettings) {
  await data.set(KEY, settings)
}
