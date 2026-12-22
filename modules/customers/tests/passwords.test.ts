// Password accounts: registering, the emailed confirmation link, signing in with the password, and resetting it. What is
// tested beyond "it works": nothing says whether an address has an account, links are single-use and expire, a
// registration can never put a password on someone else's account, and a reset signs every other device out.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { shops } from '@shopnex/core/schema'
import { customerSessions, customerTokens, customers } from '../src/customers.schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET ??= 'passwords-test-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { accountService, AccountError } = await import('../src')
const { rateLimits } = await import('@shopnex/auth/schema')
const { and, eq, like } = await import('drizzle-orm')

const SHOP = 'default'
const OTHER_SHOP = 'other-shop'
let counter = 0
const address = () => `pw-${Date.now().toString(36)}${(++counter).toString(36)}@example.test`
const refused = (code: string) => (e: unknown) => e instanceof AccountError && e.code === code

type Mail = { kind: 'verify' | 'reset' | 'welcome'; to: string; token?: string }
const mail: Mail[] = []
const mailer = {
  verify: async (to: string, token: string) => void mail.push({ kind: 'verify', to, token }),
  reset: async (to: string, token: string) => void mail.push({ kind: 'reset', to, token }),
  welcome: async (c: { email: string }) => void mail.push({ kind: 'welcome', to: c.email }),
}
// Emails go out in the background: give them a moment
const settle = () => sleep(20)
const last = (kind: Mail['kind'], to: string) => mail.filter((m) => m.kind === kind && m.to === to).at(-1)

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({ id: OTHER_SHOP, name: 'Other', slug: OTHER_SHOP }).onConflictDoNothing()
})
beforeEach(async () => {
  mail.length = 0
  await db.delete(rateLimits).where(like(rateLimits.key, 'login-%'))
  await db.delete(rateLimits).where(like(rateLimits.key, 'account-%'))
})
after(() => setImmediate(() => process.exit()))

async function registered(email = address(), password = 'correct horse') {
  await accountService.register(SHOP, { email, password, name: 'Rahim Uddin' }, mailer, db)
  await settle()
  const signedIn = await accountService.verifyEmail(SHOP, last('verify', email)!.token!, mailer, db)
  return { email, password, ...signedIn }
}

describe('registering', () => {
  test('sends a confirmation link; the password only works once the link is opened, which signs in and welcomes', async () => {
    const email = address()
    const answer = await accountService.register(SHOP, { email, password: 'correct horse' }, mailer, db)
    assert.deepEqual(answer, { ok: true })
    await settle()
    const link = last('verify', email)
    assert.ok(link?.token && link.token.length >= 40)
    await assert.rejects(accountService.login(SHOP, email, 'correct horse', db), refused('INVALID_CREDENTIALS'))

    const { token, customer } = await accountService.verifyEmail(SHOP, link.token!, mailer, db)
    assert.ok(token)
    assert.ok(customer.emailVerifiedAt)
    assert.match(customer.passwordHash!, /^scrypt\$/)
    assert.ok(!customer.passwordHash!.includes('correct horse'))
    assert.equal(last('welcome', email)?.to, email)
    assert.equal((await accountService.fromToken(SHOP, token, db))?.id, customer.id)
    await accountService.login(SHOP, email, 'correct horse', db)
  })

  test('the link works once, only in its shop, and not after it expires', async () => {
    const email = address()
    await accountService.register(SHOP, { email, password: 'correct horse' }, mailer, db)
    await settle()
    const token = last('verify', email)!.token!
    await assert.rejects(accountService.verifyEmail(OTHER_SHOP, token, mailer, db), refused('INVALID_TOKEN'))
    await accountService.verifyEmail(SHOP, token, mailer, db)
    await assert.rejects(accountService.verifyEmail(SHOP, token, mailer, db), refused('INVALID_TOKEN'))

    const other = address()
    await accountService.register(SHOP, { email: other, password: 'correct horse' }, mailer, db)
    await settle()
    const stale = last('verify', other)!.token!
    await db
      .update(customerTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(customerTokens.purpose, 'verify'))
    await assert.rejects(accountService.verifyEmail(SHOP, stale, mailer, db), refused('INVALID_TOKEN'))
  })

  test('an address that already has a password gets a reset link instead, and its password is unchanged', async () => {
    const { email } = await registered()
    mail.length = 0
    const answer = await accountService.register(SHOP, { email, password: 'attacker pass' }, mailer, db)
    assert.deepEqual(answer, { ok: true })
    await settle()
    assert.equal(last('verify', email), undefined)
    assert.ok(last('reset', email))
    await assert.rejects(accountService.login(SHOP, email, 'attacker pass', db), refused('INVALID_CREDENTIALS'))
    await accountService.login(SHOP, email, 'correct horse', db)
  })

  test('a short password is refused before anything is sent', async () => {
    await assert.rejects(
      accountService.register(SHOP, { email: address(), password: 'short' }, mailer, db),
      refused('WEAK_PASSWORD'),
    )
    await settle()
    assert.deepEqual(mail, [])
  })

  test('three registrations per address in the window, then TOO_MANY_REQUESTS', async () => {
    const email = address()
    for (let i = 0; i < 3; i++) await accountService.register(SHOP, { email, password: 'correct horse' }, mailer, db)
    await assert.rejects(
      accountService.register(SHOP, { email, password: 'correct horse' }, mailer, db),
      refused('TOO_MANY_REQUESTS'),
    )
  })

  test('only the newest confirmation link works', async () => {
    const email = address()
    await accountService.register(SHOP, { email, password: 'first password' }, mailer, db)
    await accountService.register(SHOP, { email, password: 'second password' }, mailer, db)
    await settle()
    const [first, second] = mail.filter((m) => m.kind === 'verify' && m.to === email)
    await assert.rejects(accountService.verifyEmail(SHOP, first!.token!, mailer, db), refused('INVALID_TOKEN'))
    await accountService.verifyEmail(SHOP, second!.token!, mailer, db)
    await accountService.login(SHOP, email, 'second password', db)
  })
})

describe('signing in with a password', () => {
  test('a wrong password, an unknown address and an account without a password are the same error', async () => {
    const { email } = await registered()
    await assert.rejects(accountService.login(SHOP, email, 'wrong password', db), refused('INVALID_CREDENTIALS'))
    await assert.rejects(accountService.login(SHOP, address(), 'correct horse', db), refused('INVALID_CREDENTIALS'))
    // A guest who ordered but never set a password
    const guest = address()
    await db.insert(customers).values({ shopId: SHOP, email: guest })
    await assert.rejects(accountService.login(SHOP, guest, '', db), refused('INVALID_CREDENTIALS'))
    // The same account in another shop is another account
    await assert.rejects(accountService.login(OTHER_SHOP, email, 'correct horse', db), refused('INVALID_CREDENTIALS'))
  })

  test('the address is matched in lower case and trimmed', async () => {
    const { email } = await registered()
    await accountService.login(SHOP, `  ${email.toUpperCase()} `, 'correct horse', db)
  })

  test('ten attempts per address in the window, then TOO_MANY_REQUESTS even with the right password', async () => {
    const { email } = await registered()
    for (let i = 0; i < 10; i++)
      await assert.rejects(accountService.login(SHOP, email, 'nope nope', db), refused('INVALID_CREDENTIALS'))
    await assert.rejects(accountService.login(SHOP, email, 'correct horse', db), refused('TOO_MANY_REQUESTS'))
  })

  test('thirty attempts per visitor address across accounts', async () => {
    const visitor = { ip: '198.51.100.9' }
    for (let i = 0; i < 30; i++)
      await assert.rejects(accountService.login(SHOP, address(), 'x', db, visitor), refused('INVALID_CREDENTIALS'))
    await assert.rejects(accountService.login(SHOP, address(), 'x', db, visitor), refused('TOO_MANY_REQUESTS'))
  })
})

describe('resetting the password', () => {
  test('the same answer for any address; a link goes only to a customer of this shop', async () => {
    const { email } = await registered()
    mail.length = 0
    assert.deepEqual(await accountService.requestPasswordReset(SHOP, email, mailer, db), { ok: true })
    const stranger = address()
    assert.deepEqual(await accountService.requestPasswordReset(SHOP, stranger, mailer, db), { ok: true })
    await settle()
    assert.equal(mail.length, 1)
    assert.equal(mail[0]!.to, email)
    assert.equal(mail[0]!.kind, 'reset')
  })

  test('sets the new password, signs every other device out, and the link is spent', async () => {
    const { email, token: oldSession } = await registered()
    const second = await accountService.login(SHOP, email, 'correct horse', db)
    await accountService.requestPasswordReset(SHOP, email, mailer, db)
    await settle()
    const link = last('reset', email)!.token!

    await assert.rejects(accountService.resetPassword(SHOP, link, 'short', db), refused('WEAK_PASSWORD'))
    const { token } = await accountService.resetPassword(SHOP, link, 'a brand new one', db)
    assert.equal(await accountService.fromToken(SHOP, oldSession, db), null)
    assert.equal(await accountService.fromToken(SHOP, second.token, db), null)
    assert.ok(await accountService.fromToken(SHOP, token, db))
    await assert.rejects(accountService.login(SHOP, email, 'correct horse', db), refused('INVALID_CREDENTIALS'))
    await accountService.login(SHOP, email, 'a brand new one', db)
    await assert.rejects(accountService.resetPassword(SHOP, link, 'another new one', db), refused('INVALID_TOKEN'))
  })

  test('a link expires after its time and works in its own shop only', async () => {
    const { email } = await registered()
    await accountService.requestPasswordReset(SHOP, email, mailer, db)
    await settle()
    const link = last('reset', email)!.token!
    await assert.rejects(accountService.resetPassword(OTHER_SHOP, link, 'a brand new one', db), refused('INVALID_TOKEN'))
    await db
      .update(customerTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(customerTokens.purpose, 'reset'))
    await assert.rejects(accountService.resetPassword(SHOP, link, 'a brand new one', db), refused('INVALID_TOKEN'))
  })

  test('asking again makes the earlier link stop working', async () => {
    const { email } = await registered()
    await accountService.requestPasswordReset(SHOP, email, mailer, db)
    await accountService.requestPasswordReset(SHOP, email, mailer, db)
    await settle()
    const [first, second] = mail.filter((m) => m.kind === 'reset' && m.to === email)
    await assert.rejects(accountService.resetPassword(SHOP, first!.token!, 'a brand new one', db), refused('INVALID_TOKEN'))
    await accountService.resetPassword(SHOP, second!.token!, 'a brand new one', db)
  })

  test('a guest who ordered without an account can set a password from the link', async () => {
    const guest = address()
    await db.insert(customers).values({ shopId: SHOP, email: guest })
    await accountService.requestPasswordReset(SHOP, guest, mailer, db)
    await settle()
    const { customer } = await accountService.resetPassword(SHOP, last('reset', guest)!.token!, 'guest password', db)
    assert.ok(customer.emailVerifiedAt)
    await accountService.login(SHOP, guest, 'guest password', db)
  })

  test('three links per address in the window, then TOO_MANY_REQUESTS', async () => {
    const email = address()
    for (let i = 0; i < 3; i++) await accountService.requestPasswordReset(SHOP, email, mailer, db)
    await assert.rejects(accountService.requestPasswordReset(SHOP, email, mailer, db), refused('TOO_MANY_REQUESTS'))
  })

  test('links are stored hashed', async () => {
    const { email, customer } = await registered()
    await accountService.requestPasswordReset(SHOP, email, mailer, db)
    await settle()
    const link = last('reset', email)!.token!
    const rows = await db
      .select()
      .from(customerTokens)
      .where(and(eq(customerTokens.customerId, customer.id), eq(customerTokens.purpose, 'reset')))
    assert.ok(rows.length > 0)
    for (const row of rows) assert.notEqual(row.tokenHash, link)
  })
})

describe('changing the password while signed in', () => {
  test('needs the current one when there is one', async () => {
    const { customer } = await registered()
    await assert.rejects(
      accountService.changePassword(SHOP, customer, { current: 'wrong', password: 'next password' }, db),
      refused('INVALID_CREDENTIALS'),
    )
    await accountService.changePassword(SHOP, customer, { current: 'correct horse', password: 'next password' }, db)
    await accountService.login(SHOP, customer.email, 'next password', db)
  })
})

describe('saved addresses', () => {
  const home = {
    firstName: 'Rahim',
    lastName: 'Uddin',
    company: null,
    address1: 'House 12, Road 5',
    address2: null,
    city: 'Dhaka',
    province: 'Dhaka',
    zip: '1207',
    countryCode: 'bd',
    phone: '+8801700000000',
  }
  const fresh = async (email: string) => (await db.select().from(customers).where(eq(customers.email, email)))[0]!

  test('add, make another the default, edit and delete', async () => {
    const { email } = await registered()
    let list = await accountService.addAddress(SHOP, await fresh(email), home, db)
    assert.equal(list.length, 1)
    assert.equal(list[0]!.countryCode, 'BD')
    list = await accountService.addAddress(SHOP, await fresh(email), { ...home, city: 'Chattogram' }, db)
    assert.deepEqual(
      list.map((a) => a.city),
      ['Dhaka', 'Chattogram'],
    )
    list = await accountService.updateAddress(SHOP, await fresh(email), list[1]!.id, { ...home, city: 'Chattogram', isDefault: true }, db)
    assert.deepEqual(
      list.map((a) => a.city),
      ['Chattogram', 'Dhaka'],
    )
    list = await accountService.removeAddress(SHOP, await fresh(email), list[0]!.id, db)
    assert.deepEqual(
      list.map((a) => a.city),
      ['Dhaka'],
    )
  })

  test('an incomplete address, an unknown one, and more than ten are refused', async () => {
    const { email } = await registered()
    await assert.rejects(
      accountService.addAddress(SHOP, await fresh(email), { ...home, city: ' ' }, db),
      refused('INVALID_ADDRESS'),
    )
    await assert.rejects(accountService.removeAddress(SHOP, await fresh(email), 'nope', db), refused('NOT_FOUND'))
    for (let i = 0; i < 10; i++) await accountService.addAddress(SHOP, await fresh(email), home, db)
    await assert.rejects(accountService.addAddress(SHOP, await fresh(email), home, db), refused('INVALID_ADDRESS'))
  })
})

describe('signing in with a code', () => {
  test('marks the address verified and says when it created the account', async () => {
    const email = address()
    let code = ''
    await accountService.requestLoginCode(SHOP, email, async (_to, c) => void (code = c), db)
    const first = await accountService.verifyLoginCode(SHOP, email, code, db)
    assert.equal(first.created, true)
    assert.ok(first.customer.emailVerifiedAt)
    await accountService.requestLoginCode(SHOP, email, async (_to, c) => void (code = c), db)
    assert.equal((await accountService.verifyLoginCode(SHOP, email, code, db)).created, false)
    const sessions = await db.select().from(customerSessions).where(eq(customerSessions.customerId, first.customer.id))
    assert.equal(sessions.length, 2)
  })
})
