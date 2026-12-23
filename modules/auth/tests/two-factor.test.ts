// Two-factor sign-in for staff (TOTP apps and recovery codes), on the embedded database with the real Better Auth: turn
// it on with the password, prove it with a code from the authenticator (computed here, RFC 6238), and from then on a
// password alone no longer signs in. The codes are computed with node:crypto, as any authenticator app would.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { after, before, describe, test } from 'node:test'

// Set before the modules load: they read these when first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.OPEN_SIGNUP = 'true'
process.env.SHOPNEX_SECRET ??= 'two-factor-test-secret-0123456789abcdef'
process.env.APP_URL = 'http://localhost:3000'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth, TWO_FACTOR_ISSUER } = await import('../src')
const { user } = await import('@shopnex/core/schema')
const { staffSecurityEvent } = await import('@shopnex/tenancy')
const { eq } = await import('drizzle-orm')

const PASSWORD = 'correct-horse-battery'

/** The base32 secret of an otpauth:// URI, as bytes */
function secretOf(uri: string) {
  const url = new URL(uri)
  const encoded = (url.searchParams.get('secret') ?? '').replace(/=+$/, '').toUpperCase()
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of encoded) bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

/** RFC 6238: HMAC-SHA1 over the 30-second counter, dynamic truncation, 6 digits */
function totp(secret: Buffer, at = Date.now()) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const mac = createHmac('sha1', secret).update(counter).digest()
  const offset = mac[mac.length - 1]! & 0x0f
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return value.toString().padStart(6, '0')
}

/** The cookies a response set, as a Cookie header for the next call */
const cookiesOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .join('; ')

const events: { userId: string; action: string }[] = []
staffSecurityEvent.on('test.two-factor', (_conn, { userId, action }) => {
  events.push({ userId, action })
})
// Security events are written once Better Auth's own work is done (setImmediate): give them a turn
const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

before(prepareDatabase)
after(() => {
  // The embedded database keeps the process alive
  setImmediate(() => process.exit())
})

describe('two-factor sign-in', () => {
  test('the plugin is on, named for SoftoSites, with the routes the admin uses', () => {
    assert.equal(TWO_FACTOR_ISSUER, 'SoftoSites')
    // Google, ID-token and One Tap sign-ins ask for the code too (tests/two-factor-social.test.ts)
    const ids = (auth.options.plugins ?? []).map((plugin) => plugin.id)
    assert.ok(ids.indexOf('shopnex-two-factor-all-sign-ins') > ids.indexOf('two-factor'), ids.join(','))
    assert.ok(ids.includes('two-factor'))
    for (const route of [
      'enableTwoFactor',
      'disableTwoFactor',
      'verifyTOTP',
      'verifyBackupCode',
      'generateBackupCodes',
      'getTOTPURI',
    ] as const) {
      assert.equal(typeof auth.api[route], 'function', route)
    }
  })

  test(
    'enable with the password, verify a code, then a password alone asks for the second step',
    { timeout: 60_000 },
    async () => {
      const email = 'two-factor@example.com'
      const signedUp = await auth.api.signUpEmail({
        body: { name: 'Tia Two', email, password: PASSWORD },
        returnHeaders: true,
      })
      const userId = signedUp.response.user.id
      let session = new Headers({ cookie: cookiesOf(signedUp.headers) })

      // A wrong password does not start it
      await assert.rejects(auth.api.enableTwoFactor({ body: { password: 'wrong-password-123' }, headers: session }))

      const { totpURI, backupCodes } = await auth.api.enableTwoFactor({
        body: { password: PASSWORD },
        headers: session,
      })
      assert.equal(backupCodes.length, 10)
      const uri = new URL(totpURI)
      assert.equal(uri.protocol, 'otpauth:')
      assert.equal(uri.searchParams.get('issuer'), 'SoftoSites')
      // Not on until a code proves the authenticator has the secret
      let [account] = await db.select({ on: user.twoFactorEnabled }).from(user).where(eq(user.id, userId))
      assert.notEqual(account!.on, true)

      const secret = secretOf(totpURI)
      await assert.rejects(
        auth.api.verifyTOTP({ body: { code: '000000' === totp(secret) ? '111111' : '000000' }, headers: session }),
      )
      const enabled = await auth.api.verifyTOTP({ body: { code: totp(secret) }, headers: session, returnHeaders: true })
      // Turning it on replaces the session with a verified one
      session = new Headers({ cookie: cookiesOf(enabled.headers) })
      ;[account] = await db.select({ on: user.twoFactorEnabled }).from(user).where(eq(user.id, userId))
      assert.equal(account!.on, true)
      await settle()
      assert.deepEqual(
        events.filter((e) => e.userId === userId).map((e) => e.action),
        ['two_factor.enabled'],
      )

      // The password is no longer enough
      const signIn = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
      const answer = signIn.response as { twoFactorRedirect?: boolean; token?: string }
      assert.equal(answer.twoFactorRedirect, true)
      assert.equal(answer.token, undefined)

      // The second step: a code from the app finishes the sign-in
      const pending = new Headers({ cookie: cookiesOf(signIn.headers) })
      const verified = await auth.api.verifyTOTP({
        body: { code: totp(secret) },
        headers: pending,
        returnHeaders: true,
      })
      assert.equal((verified.response as { user?: { id: string } }).user?.id, userId)
      assert.match(cookiesOf(verified.headers), /session_token=/)

      // Or a recovery code, once each
      const again = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
      const pendingAgain = new Headers({ cookie: cookiesOf(again.headers) })
      const recovered = await auth.api.verifyBackupCode({ body: { code: backupCodes[0]! }, headers: pendingAgain })
      assert.equal((recovered as { user?: { id: string } }).user?.id, userId)
      const third = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
      await assert.rejects(
        auth.api.verifyBackupCode({
          body: { code: backupCodes[0]! },
          headers: new Headers({ cookie: cookiesOf(third.headers) }),
        }),
      )

      // New recovery codes, then off again with the password: both are security events
      const fresh = await auth.api.generateBackupCodes({ body: { password: PASSWORD }, headers: session })
      assert.equal(fresh.backupCodes.length, 10)
      await auth.api.disableTwoFactor({ body: { password: PASSWORD }, headers: session })
      ;[account] = await db.select({ on: user.twoFactorEnabled }).from(user).where(eq(user.id, userId))
      assert.equal(account!.on, false)
      await settle()
      assert.deepEqual(
        events.filter((e) => e.userId === userId).map((e) => e.action),
        ['two_factor.enabled', 'two_factor.recovery_codes_regenerated', 'two_factor.disabled'],
      )
      const plain = await auth.api.signInEmail({ body: { email, password: PASSWORD } })
      assert.equal((plain as { twoFactorRedirect?: boolean }).twoFactorRedirect, undefined)
    },
  )
})
