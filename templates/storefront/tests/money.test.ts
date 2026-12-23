// Prices on the storefront: taka with its own sign, and Bangla digits when the shop asks for them and the visitor reads Bangla.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { formatMoney } from '@shopnex/storefront-sdk/money'
import { shopObject } from '../src/core/drops'
import { createLiquid } from '../src/core/liquid'

const taka = (amountMinor: number) => ({ amountMinor, currencyCode: 'BDT' })
const dollars = (amountMinor: number) => ({ amountMinor, currencyCode: 'USD' })

describe('formatMoney: taka and Bangla digits', () => {
  test('taka is written with ৳ in English, with no paisa when the amount is whole', () => {
    assert.equal(formatMoney(taka(125000), 'en'), '৳1,250')
    assert.equal(formatMoney(taka(125050), 'en'), '৳1,250.50')
    assert.equal(formatMoney(taka(0), 'en'), '৳0')
    assert.equal(formatMoney(taka(-50000), 'en'), '-৳500')
  })

  test('taka groups the South Asian way (lakh, crore)', () => {
    assert.equal(formatMoney(taka(12500000), 'en'), '৳1,25,000')
    assert.equal(formatMoney(taka(1000000000), 'en'), '৳1,00,00,000')
  })

  test('in Bangla: Latin digits by default, Bangla digits when the shop asks for them', () => {
    assert.equal(formatMoney(taka(125000), 'bn'), '৳1,250')
    assert.equal(formatMoney(taka(125000), 'bn', { banglaDigits: true }), '৳১,২৫০')
    assert.equal(formatMoney(taka(12500050), 'bn-BD', { banglaDigits: true }), '৳১,২৫,০০০.৫০')
  })

  test('Bangla digits only in Bangla: other languages keep Latin digits', () => {
    assert.equal(formatMoney(taka(125000), 'en', { banglaDigits: true }), '৳1,250')
    assert.equal(formatMoney(dollars(125000), 'en', { banglaDigits: true }), '$1,250.00')
  })

  test('other currencies are unchanged', () => {
    assert.equal(formatMoney(dollars(125000), 'en'), '$1,250.00')
    assert.equal(formatMoney(dollars(1999)), '$19.99')
    // Bangla writes other currencies its own way, in Latin digits unless asked
    assert.doesNotMatch(formatMoney(dollars(125000), 'bn'), /[০-৯]/)
    assert.match(formatMoney(dollars(125000), 'bn', { banglaDigits: true }), /১,২৫০/)
  })

  test('in a browser the page says whether to use Bangla digits', () => {
    const globals = globalThis as { document?: unknown }
    const page = (lang: string, digits: string | null) => ({
      documentElement: { lang },
      querySelector: (selector: string) =>
        digits && selector === 'meta[name="shopnex-digits"]' ? { getAttribute: () => digits } : null,
    })
    try {
      globals.document = page('bn', 'beng')
      assert.equal(formatMoney(taka(125000)), '৳১,২৫০')
      globals.document = page('bn', null)
      assert.equal(formatMoney(taka(125000)), '৳1,250')
      // An explicit choice wins over the page's
      globals.document = page('bn', 'beng')
      assert.equal(formatMoney(taka(125000), 'bn', { banglaDigits: false }), '৳1,250')
    } finally {
      delete globals.document
    }
  })
})

describe('the money filter', () => {
  const dir = join(import.meta.dirname, '../themes/hydrogen')
  const render = (template: string, language: string, shop: Record<string, unknown>, scope = {}) =>
    createLiquid('test', dir).parseAndRender(template, {
      ...scope,
      shop,
      localization: { language: { iso_code: language } },
    })
  const shop = (banglaDigits: boolean) =>
    shopObject({
      id: 's',
      name: 'Dokan',
      handle: 'dokan',
      currencyCode: 'BDT',
      languageCode: 'bn',
      languages: [],
      seo: { title: null, description: null },
      cookieBanner: false,
      customerAccounts: true,
      banglaDigits,
      shipToCountries: ['BD'],
    })

  test('the shop object says whether prices use Bangla digits', () => {
    assert.equal(shop(true).bangla_digits, true)
    assert.equal(shopObject(null).bangla_digits, false)
  })

  test('writes taka in Bangla digits only when the shop asks and the visitor reads Bangla', async () => {
    assert.equal(await render('{{ 125000 | money }}', 'bn', shop(true)), '৳১,২৫০')
    assert.equal(await render('{{ 125000 | money }}', 'bn', shop(false)), '৳1,250')
    assert.equal(await render('{{ 125000 | money }}', 'en', shop(true)), '৳1,250')
  })
})
