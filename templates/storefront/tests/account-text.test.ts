// The customer account pages in the visitor's language: core's texts, the theme's own over them.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { flattenMessages } from '@shopnex/storefront-sdk/i18n'
import bn from '../src/core/account-locales/bn.json'
import de from '../src/core/account-locales/de.json'
import en from '../src/core/account-locales/en.json'
import es from '../src/core/account-locales/es.json'
import fr from '../src/core/account-locales/fr.json'
import {
  accountPage,
  addressesPage,
  loginCodeForm,
  loginEmailForm,
  orderPage,
  resetForm,
  sentPage,
  verifyForm,
} from '../src/core/account-pages'
import { accountText } from '../src/core/account-text'

describe('the account texts', () => {
  test('every translation has exactly the English keys and placeholders', () => {
    const source = flattenMessages(en)
    const names = (text: unknown) =>
      String(text)
        .match(/\{\{\s*\w+\s*\}\}/g)
        ?.sort() ?? []
    for (const [name, locale] of Object.entries({ fr, de, es, bn })) {
      const own = flattenMessages(locale)
      assert.deepEqual(Object.keys(own).sort(), Object.keys(source).sort(), name)
      for (const [key, text] of Object.entries(own))
        assert.deepEqual(names(text), names(source[key]), `${name}: ${key}`)
    }
  })

  test('read in the language, its base, and English; a theme’s own words win', () => {
    assert.equal(accountText('fr')('customer.login.title'), 'Se connecter')
    assert.equal(accountText('fr-CA')('customer.login.title'), 'Se connecter')
    assert.equal(accountText('ja')('customer.login.title'), 'Sign in')
    assert.equal(accountText('fr', { 'customer.login.title': 'Bienvenue' })('customer.login.title'), 'Bienvenue')
    assert.equal(accountText('fr', { 'customer.login.title': 'Bienvenue' })('customer.login.email'), 'E-mail')
  })
})

describe('the account pages', () => {
  const say = accountText('fr')

  test('the sign-in forms speak the language and still escape what they show', () => {
    const email = loginEmailForm({ next: '/account', error: 'customer.errors.invalidEmail' }, say)
    assert.match(email, /<h1>Se connecter<\/h1>/)
    assert.match(email, /Recevoir un code par e-mail/)
    assert.match(email, /Saisissez une adresse e-mail valide\./)
    const code = loginCodeForm({ email: '<b>a@b.c</b>', next: '/account' }, say)
    assert.match(code, /à <strong>&#60;b&#62;a@b\.c&#60;\/b&#62;<\/strong>\./)
    assert.ok(!code.includes('\u0001'))
  })

  const order = {
    id: 'o1',
    orderNumber: 1001,
    createdAt: '2026-03-05T10:00:00Z',
    cancelledAt: null,
    financialStatus: 'paid',
    fulfillmentStatus: 'fulfilled',
    paymentInstructions: null,
    paymentMethod: null,
    fulfillments: [],
    lines: [],
    shippingAddress: null,
    subtotalPrice: { amountMinor: 1000, currencyCode: 'EUR' },
    totalDiscounts: { amountMinor: 0, currencyCode: 'EUR' },
    shippingPrice: { amountMinor: 0, currencyCode: 'EUR' },
    totalTax: { amountMinor: 0, currencyCode: 'EUR' },
    totalPrice: { amountMinor: 1000, currencyCode: 'EUR' },
  } as unknown as Parameters<typeof orderPage>[0]

  test('an order shows its status, date and totals in the language', () => {
    const html = orderPage(order, say, 'fr')
    assert.match(html, /Commande n° 1001/)
    assert.match(html, /Expédiée/)
    assert.match(html, /Passée le 5 mars 2026/)
    assert.match(html, /Sous-total/)
    assert.match(orderPage({ ...order, cancelledAt: '2026-03-06T10:00:00Z' }, say, 'fr'), /Annulée/)
    // A status no text exists for shows as it is
    assert.match(orderPage({ ...order, financialStatus: 'mystery' } as never, say, 'fr'), />mystery</)
  })

  test('the account page lists orders and says what happened', () => {
    const html = accountPage(
      {
        customer: { email: 'a@b.c', name: 'Ana', phone: null } as never,
        orders: [order as never],
        nextCursor: 'x',
        notice: 'customer.account.saved',
      },
      say,
      'fr',
    )
    for (const text of [
      'Votre compte',
      'Vos informations ont été enregistrées.',
      'Commandes plus anciennes',
      'Connecté en tant que a@b.c',
      'Enregistrer',
    ])
      assert.ok(html.includes(text), text)
  })
})

describe('the password account pages', () => {
  const say = accountText('bn')

  test('read in Bangla', () => {
    assert.equal(say('customer.login.title'), 'সাইন ইন')
    assert.equal(say('customer.status.delivered'), 'ডেলিভারি হয়েছে')
  })

  test('sign-in offers the password, a code, a reset and registration', () => {
    const html = loginEmailForm({ next: '/account' }, accountText('en'))
    assert.match(html, /name="step" value="password"/)
    assert.match(html, /type="password"/)
    assert.match(html, /href="\/account\/forgot"/)
    assert.match(html, /href="\/account\/register"/)
    assert.match(html, /name="step" value="email"/)
  })

  test('the verification link only shows a button (mail scanners open links)', () => {
    const html = verifyForm({ token: 'tok"en' }, accountText('en'))
    assert.match(html, /method="post" action="\/account\/verify"/)
    assert.match(html, /value="tok&#34;en"/)
    assert.doesNotMatch(verifyForm({ token: 't', error: 'customer.errors.invalidToken' }, accountText('en')), /<form/)
  })

  test('an expired reset link offers a new one instead of the form', () => {
    assert.match(resetForm({ token: 't' }, accountText('en')), /autocomplete="new-password"/)
    const expired = resetForm({ token: 't', error: 'customer.errors.invalidToken' }, accountText('en'))
    assert.doesNotMatch(expired, /<form/)
    assert.match(expired, /href="\/account\/forgot"/)
  })

  test('“we sent an email” escapes the address', () => {
    const html = sentPage('customer.code.title', 'customer.forgot.sent', '<x>@y.z', accountText('en'))
    assert.match(html, /<strong>&#60;x&#62;@y\.z<\/strong>/)
  })

  test('addresses: the first is the default and others can become it', () => {
    const a = {
      id: 'a1',
      firstName: 'Rahim',
      lastName: null,
      company: null,
      address1: 'House 1, Road 2',
      address2: null,
      city: 'Dhaka',
      province: null,
      zip: '1207',
      countryCode: 'BD',
      phone: null,
    }
    const html = addressesPage({ addresses: [a, { ...a, id: 'a2', city: '<Khulna>' }] }, accountText('en'))
    assert.equal(html.match(/>Default</g)?.length, 1)
    assert.equal(html.match(/Make default/g)?.length, 1)
    assert.match(html, /&#60;Khulna&#62;/)
    assert.match(addressesPage({ addresses: [] }, accountText('en')), /no saved addresses/)
  })

  test('an order marked delivered says so', () => {
    const money = { amountMinor: 1000, currencyCode: 'BDT' }
    const delivered = {
      id: 'o1',
      orderNumber: 1001,
      createdAt: '2026-03-05T10:00:00Z',
      cancelledAt: null,
      financialStatus: 'paid',
      fulfillmentStatus: 'fulfilled',
      fulfillments: [{ deliveredAt: '2026-03-07T10:00:00Z' }],
      lines: [],
      shippingAddress: null,
      subtotalPrice: money,
      totalDiscounts: { ...money, amountMinor: 0 },
      shippingPrice: money,
      totalTax: { ...money, amountMinor: 0 },
      totalPrice: money,
    } as never
    assert.match(orderPage(delivered, accountText('en'), 'en'), /Delivered/)
  })
})
