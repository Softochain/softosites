// Two-step sign-in after Google too, not only after a password. Better Auth's twoFactor plugin only guards the password
// sign-ins; twoFactorAllSignIns() makes the Google redirect (/callback/google), an ID token (/sign-in/social) and One Tap
// ask for the code as well. Runs a small Better Auth with the same two plugins on the in-memory adapter, with Google
// stubbed (ID token check, profile and the token endpoint), and checks:
//   - a Google-only account can turn 2FA on without a password; a password account still needs its password
//   - with 2FA on, a Google ID-token sign-in gives no session, only the pending step, and the code finishes it
//   - with 2FA on, the Google redirect sign-in goes to /admin/login?step=two-factor&next=<where it was going>
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, test } from 'node:test'
import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { twoFactor } from 'better-auth/plugins'
import { isUnguardedSignIn, safeNext, twoFactorAllSignIns } from '../src/two-factor-all-sign-ins'

const BASE = 'http://localhost:3000'
const PASSWORD = 'correct-horse-battery'
const GOOGLE_USER = { id: 'google-sub-1', email: 'gina@example.com', name: 'Gina Google', emailVerified: true }

function secretOf(uri: string) {
  const encoded = (new URL(uri).searchParams.get('secret') ?? '').replace(/=+$/, '').toUpperCase()
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const char of encoded) bits += alphabet.indexOf(char).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

function totp(secret: Buffer, at = Date.now()) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const mac = createHmac('sha1', secret).update(counter).digest()
  const offset = mac[mac.length - 1]! & 0x0f
  return ((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0')
}

/** A Google-shaped ID token (the signature is not checked: verifyIdToken is stubbed) */
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const ID_TOKEN = [
  b64({ alg: 'RS256', typ: 'JWT' }),
  b64({
    iss: 'https://accounts.google.com',
    aud: 'test-client',
    sub: GOOGLE_USER.id,
    email: GOOGLE_USER.email,
    email_verified: true,
    name: GOOGLE_USER.name,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  }),
  'stub-signature',
].join('.')

const cookiesOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .filter((c) => !c.endsWith('='))
    .join('; ')

const sessionCookieSet = (headers: Headers) =>
  headers.getSetCookie().some((c) => /session_token=[^;]+/.test(c) && !/session_token=;/.test(c))

const store: Record<string, unknown[]> = { user: [], session: [], account: [], verification: [], twoFactor: [] }
const auth = betterAuth({
  baseURL: BASE,
  secret: 'two-factor-social-test-secret-0123456789',
  database: memoryAdapter(store as never),
  emailAndPassword: { enabled: true },
  socialProviders: {
    google: {
      clientId: 'test-client',
      clientSecret: 'test-secret',
      verifyIdToken: async () => true,
    },
  },
  plugins: [twoFactor({ issuer: 'SoftoSites', allowPasswordless: true }), twoFactorAllSignIns()],
})

const googleIdTokenSignIn = () =>
  auth.api.signInSocial({
    body: { provider: 'google', idToken: { token: ID_TOKEN }, callbackURL: '/admin' },
    returnHeaders: true,
  })

describe('two-step sign-in after Google', () => {
  test('only the routes the twoFactor plugin leaves open are matched', () => {
    for (const path of ['/sign-in/social', '/one-tap/callback', '/callback/:id', '/callback/google'])
      assert.equal(isUnguardedSignIn(path), true, path)
    for (const path of ['/sign-in/email', '/two-factor/verify-totp', '/get-session', undefined])
      assert.equal(isUnguardedSignIn(path), false, String(path))
  })

  test('the next stop stays on this site', () => {
    assert.equal(safeNext('/admin/orders?x=1', BASE), '/admin/orders?x=1')
    assert.equal(safeNext(`${BASE}/admin/blog`, BASE), '/admin/blog')
    assert.equal(safeNext('https://evil.example/admin', BASE), '/admin')
    assert.equal(safeNext('//evil.example/admin', BASE), '/admin')
    assert.equal(safeNext(null, BASE), '/admin')
  })

  let secret: Buffer
  test('a Google-only account turns 2FA on without a password', async () => {
    const first = await googleIdTokenSignIn()
    assert.ok((first.response as { token?: string }).token, 'no 2FA yet: a normal session')
    const session = new Headers({ cookie: cookiesOf(first.headers) })

    const { totpURI } = await auth.api.enableTwoFactor({ body: {}, headers: session })
    secret = secretOf(totpURI)
    await auth.api.verifyTOTP({ body: { code: totp(secret) }, headers: session })
    const row = store.user.find((u) => (u as { email: string }).email === GOOGLE_USER.email) as {
      twoFactorEnabled?: boolean
    }
    assert.equal(row.twoFactorEnabled, true)
  })

  test('a password account still needs its password to turn 2FA on', async () => {
    const signedUp = await auth.api.signUpEmail({
      body: { name: 'Pat Password', email: 'pat@example.com', password: PASSWORD },
      returnHeaders: true,
    })
    const session = new Headers({ cookie: cookiesOf(signedUp.headers) })
    await assert.rejects(auth.api.enableTwoFactor({ body: {}, headers: session }))
    await assert.rejects(auth.api.enableTwoFactor({ body: { password: 'wrong-password-123' }, headers: session }))
    const { totpURI } = await auth.api.enableTwoFactor({ body: { password: PASSWORD }, headers: session })
    assert.match(totpURI, /^otpauth:/)
  })

  test('with 2FA on, a Google ID-token sign-in asks for the code and makes no session', async () => {
    const sessionsBefore = store.session.length
    const signIn = await googleIdTokenSignIn()
    const answer = signIn.response as { twoFactorRedirect?: boolean; token?: string }
    assert.equal(answer.twoFactorRedirect, true)
    assert.equal(answer.token, undefined)
    assert.equal(sessionCookieSet(signIn.headers), false, 'no session cookie')
    assert.equal(store.session.length, sessionsBefore, 'the session it made was removed')
    assert.ok(
      signIn.headers.getSetCookie().some((c) => c.includes('two_factor=')),
      'the pending-step cookie',
    )

    const pending = new Headers({ cookie: cookiesOf(signIn.headers) })
    await assert.rejects(
      auth.api.verifyTOTP({ body: { code: totp(secret) === '000000' ? '111111' : '000000' }, headers: pending }),
    )
    const verified = await auth.api.verifyTOTP({ body: { code: totp(secret) }, headers: pending, returnHeaders: true })
    assert.equal(sessionCookieSet(verified.headers), true, 'the code finishes the sign-in')
    const me = await auth.api.getSession({ headers: new Headers({ cookie: cookiesOf(verified.headers) }) })
    assert.equal(me?.user.email, GOOGLE_USER.email)
  })

  test('with 2FA on, the Google redirect sign-in goes to the code step, not into the admin', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://oauth2.googleapis.com/token'))
        return Response.json({
          access_token: 'stub-access',
          id_token: ID_TOKEN,
          token_type: 'Bearer',
          expires_in: 3600,
        })
      return realFetch(input, init)
    }) as typeof fetch
    try {
      const start = await auth.handler(
        new Request(`${BASE}/api/auth/sign-in/social`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: BASE },
          body: JSON.stringify({ provider: 'google', callbackURL: '/admin/orders' }),
        }),
      )
      const { url } = (await start.json()) as { url: string }
      const state = new URL(url).searchParams.get('state')!
      const sessionsBefore = store.session.length

      const callback = await auth.handler(
        new Request(`${BASE}/api/auth/callback/google?code=stub-code&state=${encodeURIComponent(state)}`, {
          headers: { cookie: cookiesOf(start.headers) },
        }),
      )
      assert.equal(callback.status, 302)
      assert.equal(callback.headers.get('location'), '/admin/login?step=two-factor&next=%2Fadmin%2Forders')
      assert.equal(sessionCookieSet(callback.headers), false, 'no session cookie')
      assert.equal(store.session.length, sessionsBefore, 'the session it made was removed')
      assert.ok(
        callback.headers.getSetCookie().some((c) => c.includes('two_factor=')),
        'the pending-step cookie',
      )

      const verified = await auth.api.verifyTOTP({
        body: { code: totp(secret) },
        headers: new Headers({ cookie: cookiesOf(callback.headers) }),
        returnHeaders: true,
      })
      assert.equal(sessionCookieSet(verified.headers), true)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})
