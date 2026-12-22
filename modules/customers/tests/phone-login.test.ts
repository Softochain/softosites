// Signing in with a texted code (SoftoChain, Bangladesh): off until an SMS gateway is plugged in, the code works once,
// for one shop and one number, the first sign-in makes the customer, and texting is rate limited (SMS costs money).
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops } from '@shopnex/core/schema'
import { customers } from '../src/customers.schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET ??= 'phone-login-test-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { phoneLoginService, accountService, AccountError, setOtpSender } = await import('../src')
const { rateLimits } = await import('@shopnex/auth/schema')
const { eq, like } = await import('drizzle-orm')

const SHOP = 'default'
const OTHER_SHOP = 'phone-other-shop'
const texts: { to: string; code: string; shopId: string }[] = []
const gateway = {
  name: 'test',
  send: async (m: { to: string; code: string; shopId: string }) => {
    texts.push(m)
  },
}
const refused = (code: string) => (e: unknown) => e instanceof AccountError && e.code === code
let n = 0
// A fresh number per test, so the per-phone limits don't carry over
const phone = () => `0171${String(1_000_000 + ++n).slice(-7)}`

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({ id: OTHER_SHOP, name: 'Other', slug: OTHER_SHOP }).onConflictDoNothing()
})
beforeEach(async () => {
  texts.length = 0
  setOtpSender(gateway)
  await db.delete(rateLimits).where(like(rateLimits.key, 'sms-%'))
})
after(() => {
  setOtpSender(null)
  setImmediate(() => process.exit())
})

describe('phone sign-in', () => {
  test('off with no gateway plugged in (the shipped default)', async () => {
    setOtpSender(null)
    assert.equal(phoneLoginService.phoneLoginEnabled(), false)
    await assert.rejects(phoneLoginService.requestPhoneCode(SHOP, phone(), db), refused('SMS_OFF'))
  })

  test('a wrong number is refused before anything is sent', async () => {
    await assert.rejects(phoneLoginService.requestPhoneCode(SHOP, '0291234567', db), refused('INVALID_PHONE'))
    assert.equal(texts.length, 0)
  })

  test('the texted code signs in once and makes the customer', async () => {
    const p = phone()
    await phoneLoginService.requestPhoneCode(SHOP, p, db)
    assert.equal(texts.length, 1)
    assert.equal(texts[0]!.to, `+88${p}`)
    const { token, customer } = await phoneLoginService.verifyPhoneCode(SHOP, p, texts[0]!.code, db)
    assert.equal(customer.phone, p)
    assert.equal((await accountService.fromToken(SHOP, token, db))?.id, customer.id)
    // Single use
    await assert.rejects(phoneLoginService.verifyPhoneCode(SHOP, p, texts[0]!.code, db), refused('INVALID_CODE'))
    const rows = await db.select().from(customers).where(eq(customers.phone, p))
    assert.equal(rows.length, 1)
  })

  test('a wrong code is refused; the number typed another way still matches', async () => {
    const p = phone()
    await phoneLoginService.requestPhoneCode(SHOP, `+88 ${p}`, db)
    const code = texts[0]!.code
    const wrong = code === '000000' ? '111111' : '000000'
    await assert.rejects(phoneLoginService.verifyPhoneCode(SHOP, p, wrong, db), refused('INVALID_CODE'))
    await phoneLoginService.verifyPhoneCode(SHOP, `880${p.slice(1)}`, code, db)
  })

  test('a code works only in the shop that sent it', async () => {
    const p = phone()
    await phoneLoginService.requestPhoneCode(SHOP, p, db)
    await assert.rejects(phoneLoginService.verifyPhoneCode(OTHER_SHOP, p, texts[0]!.code, db), refused('INVALID_CODE'))
  })

  test('three texts per number per 15 minutes', async () => {
    const p = phone()
    for (let i = 0; i < 3; i++) await phoneLoginService.requestPhoneCode(SHOP, p, db)
    await assert.rejects(phoneLoginService.requestPhoneCode(SHOP, p, db), refused('TOO_MANY_REQUESTS'))
    assert.equal(texts.length, 3)
  })

  test('when the gateway fails the code is dropped', async () => {
    const p = phone()
    setOtpSender({
      name: 'down',
      send: async () => {
        throw new Error('gateway down')
      },
    })
    await assert.rejects(phoneLoginService.requestPhoneCode(SHOP, p, db), /gateway down/)
    await assert.rejects(phoneLoginService.verifyPhoneCode(SHOP, p, '123456', db), refused('INVALID_CODE'))
  })
})
