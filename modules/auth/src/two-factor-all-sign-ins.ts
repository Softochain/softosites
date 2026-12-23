// Two-step sign-in after EVERY way of signing in, not only the password.
//
// Better Auth's twoFactor plugin asks for the code after /sign-in/email, /sign-in/username and /sign-in/phone-number
// only. A staff member who turned 2FA on could still get a full session from Google: the OAuth redirect
// (/callback/google), an ID token (/sign-in/social with idToken) or One Tap (/one-tap/callback). This plugin closes
// that: when one of those sign-ins produced a session for a user with 2FA on, the session is deleted again and the
// browser gets the same pending-2FA cookie the twoFactor plugin uses, so /two-factor/verify-totp or
// /two-factor/verify-backup-code finishes the sign-in exactly as after a password.
//   - OAuth redirect: sent to the admin login's second step (/admin/login?step=two-factor&next=<where it was going>)
//   - ID token / One Tap (JSON): answers { twoFactorRedirect: true }, like /sign-in/email; the client shows the step
// A "trusted device" from an earlier code is deliberately not honoured here: a social sign-in always asks.
import { generateRandomString } from 'better-auth/crypto'
import { deleteSessionCookie } from 'better-auth/cookies'
import { createAuthMiddleware } from 'better-auth/api'
import type { BetterAuthPlugin } from 'better-auth'

/** Same name and lifetime as the twoFactor plugin (better-auth/plugins/two-factor: TWO_FACTOR_COOKIE_NAME, 600s) */
const TWO_FACTOR_COOKIE = 'two_factor'
const TWO_FACTOR_COOKIE_MAX_AGE = 600

/** The admin page with the code step (routes/admin/login.tsx reads ?step=two-factor and ?next=) */
export const TWO_FACTOR_LOGIN_PATH = '/admin/login'

const JSON_SIGN_INS = new Set(['/sign-in/social', '/one-tap/callback'])
const isRedirectSignIn = (path: string) => path === '/callback/:id' || path.startsWith('/callback/')

/** Sign-in routes the twoFactor plugin itself does not guard */
export function isUnguardedSignIn(path: string | undefined): boolean {
  return !!path && (JSON_SIGN_INS.has(path) || isRedirectSignIn(path))
}

/** Only a same-site path may be the next stop (never another origin) */
export function safeNext(location: string | null | undefined, baseURL: string): string {
  if (!location) return '/admin'
  try {
    const base = new URL(baseURL)
    const url = new URL(location, base)
    if (url.origin !== base.origin) return '/admin'
    return `${url.pathname}${url.search}${url.hash}` || '/admin'
  } catch {
    return '/admin'
  }
}

function locationOf(returned: unknown): string | null {
  const headers = (returned as { headers?: Headers | Record<string, string> } | null)?.headers
  if (!headers) return null
  if (headers instanceof Headers) return headers.get('location')
  return headers.location ?? headers.Location ?? null
}

export const twoFactorAllSignIns = () =>
  ({
    id: 'shopnex-two-factor-all-sign-ins',
    hooks: {
      after: [
        {
          matcher: (context) => isUnguardedSignIn(context.path),
          handler: createAuthMiddleware(async (ctx) => {
            const data = ctx.context.newSession
            if (!data?.user || !(data.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled) return

            // Undo the session the social sign-in just made (cookie and row)
            deleteSessionCookie(ctx, true)
            await ctx.context.internalAdapter.deleteSession(data.session.token)
            ctx.context.setNewSession(null)

            // The pending second step, as the twoFactor plugin records it after a password
            const identifier = `2fa-${generateRandomString(20)}`
            const expiresAt = new Date(Date.now() + TWO_FACTOR_COOKIE_MAX_AGE * 1000)
            await ctx.context.internalAdapter.createVerificationValue({ value: data.user.id, identifier, expiresAt })
            await ctx.context.internalAdapter.createVerificationValue({
              value: '0',
              identifier: `2fa-attempts-${identifier}`,
              expiresAt,
            })
            const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, { maxAge: TWO_FACTOR_COOKIE_MAX_AGE })
            await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes)

            if (isRedirectSignIn(ctx.path ?? '')) {
              const next = safeNext(locationOf(ctx.context.returned), ctx.context.baseURL)
              const target = `${TWO_FACTOR_LOGIN_PATH}?step=two-factor&next=${encodeURIComponent(next)}`
              throw ctx.redirect(target)
            }
            return ctx.json({ twoFactorRedirect: true, twoFactorMethods: ['totp'] })
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin
