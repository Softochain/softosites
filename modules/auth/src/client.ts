import { createAuthClient } from 'better-auth/react'
import { adminClient, oneTapClient, organizationClient, twoFactorClient } from 'better-auth/client/plugins'

/** The admin login's second step: asks for the authenticator code (or a recovery code) after a password sign-in */
export const TWO_FACTOR_PAGE = '/admin/login?step=two-factor'

// Same origin as the admin app, so no baseURL needed. A sign-in that needs the second step goes to TWO_FACTOR_PAGE
// (keeping `next`); the login form also handles `twoFactorRedirect` itself, without reloading the page.
export const authClient = createAuthClient({
  plugins: [
    organizationClient(),
    adminClient(),
    twoFactorClient({
      onTwoFactorRedirect: () => {
        if (typeof window === 'undefined') return
        const search = new URLSearchParams(window.location.search)
        if (window.location.pathname === '/admin/login' && search.get('step') === 'two-factor') return
        const next = search.get('next')
        window.location.href = `${TWO_FACTOR_PAGE}${next ? `&next=${encodeURIComponent(next)}` : ''}`
      },
    }),
  ],
})

/** A client that can show Google One Tap. Separate because the Google client id is only known at run time. */
export const createOneTapClient = (clientId: string) =>
  createAuthClient({ plugins: [oneTapClient({ clientId, context: 'signin' })] })
