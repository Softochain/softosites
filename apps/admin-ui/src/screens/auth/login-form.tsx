import { Link, useNavigate, useRouter } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { authClient } from '@shopnex/auth/client'
import type { SocialProvider } from '@shopnex/auth/providers'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { clearAdminContext } from '@/lib/admin-context'
import { oauthErrorMessage } from './oauth-errors'
import { SocialButtons } from '@/components/auth/social-buttons'

// Only same-app admin paths, so ?next= can't be used to send people elsewhere
const safeNext = (next?: string) => (next?.startsWith('/admin/') && !next.startsWith('//') ? next : '/admin')

export function LoginForm({
  providers,
  error,
  next,
  defaults,
  openSignup,
  twoFactor,
}: {
  providers: SocialProvider[]
  error?: string
  next?: string
  defaults?: { email: string; password: string } | null
  openSignup?: boolean
  /** Start on the second step (?step=two-factor: a password sign-in elsewhere needs the code) */
  twoFactor?: boolean
}) {
  const destination = safeNext(next)
  const navigate = useNavigate()
  const router = useRouter()
  const [pending, setPending] = useState(false)
  // After the password, an account with two-factor sign-in asks for the authenticator code (or a recovery code)
  const [step, setStep] = useState<'password' | 'two-factor'>(twoFactor ? 'two-factor' : 'password')
  // Until the page is interactive a click on Login would submit the form natively: a GET that puts the
  // password in the URL and reloads the page, losing what was typed
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])

  // OAuth failures come back as /admin/login?error=...
  useEffect(() => {
    if (error) toast.error(oauthErrorMessage(error))
  }, [error])

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setPending(true)
    const { data, error } = await authClient.signIn.email({
      email: String(form.get('email')),
      password: String(form.get('password')),
    })
    if (error) {
      setPending(false)
      toast.error(error.message ?? 'Could not sign in')
      return
    }
    if (data && 'twoFactorRedirect' in data && data.twoFactorRedirect) {
      setPending(false)
      setStep('two-factor')
      return
    }
    await enterAdmin()
  }

  async function enterAdmin() {
    // Stay on "Logging in…" until the admin is on screen, so the form can't be submitted twice or look like it failed
    clearAdminContext(router)
    await navigate({ href: destination, replace: true })
    await router.invalidate()
  }

  if (step === 'two-factor') {
    return (
      <TwoFactorStep
        ready={ready}
        onVerified={enterAdmin}
        onRestart={() => setStep('password')}
      />
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Login to your account</CardTitle>
        <CardDescription>Enter your email below to login to your account</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="m@example.com"
                defaultValue={defaults?.email}
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                defaultValue={defaults?.password}
                required
              />
            </Field>
            <Field>
              <Button data-ph-capture="login" type="submit" disabled={pending || !ready}>
                {pending ? 'Logging in…' : 'Login'}
              </Button>
            </Field>
            <SocialButtons providers={providers} intent="login" callbackURL={destination} />
            <Field>
              <FieldDescription className="text-center">
                {openSignup ? (
                  <>
                    New here? <Link to="/admin/signup">Start your store</Link>
                  </>
                ) : (
                  'New here? Ask a shop owner to invite you.'
                )}
              </FieldDescription>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}

/** The second step of a sign-in: a 6-digit code from the authenticator app, or one of the recovery codes */
function TwoFactorStep({
  ready,
  onVerified,
  onRestart,
}: {
  ready: boolean
  onVerified: () => Promise<void>
  onRestart: () => void
}) {
  const [recovery, setRecovery] = useState(false)
  const [pending, setPending] = useState(false)

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const code = String(form.get('code') ?? '').trim()
    const trustDevice = form.get('trust') === 'on'
    setPending(true)
    const { error } = recovery
      ? await authClient.twoFactor.verifyBackupCode({ code, trustDevice })
      : await authClient.twoFactor.verifyTotp({ code: code.replace(/\s+/g, ''), trustDevice })
    if (error) {
      setPending(false)
      // The pending sign-in lasts a few minutes: once it is gone, the password is needed again
      if (error.status === 401 && /cookie|session|expired/i.test(error.message ?? '')) {
        toast.error('This sign-in has expired. Enter your password again.')
        onRestart()
        return
      }
      toast.error(error.message ?? 'That code did not work')
      return
    }
    await onVerified()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Two-step verification</CardTitle>
        <CardDescription>
          {recovery
            ? 'Enter one of the recovery codes you saved when you turned on two-step verification. Each works once.'
            : 'Enter the 6-digit code from your authenticator app.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="code">{recovery ? 'Recovery code' : 'Code'}</FieldLabel>
              <Input
                key={recovery ? 'recovery' : 'totp'}
                id="code"
                name="code"
                autoComplete="one-time-code"
                autoFocus
                required
                {...(recovery
                  ? { placeholder: 'xxxxx-xxxxx', spellCheck: false, autoCapitalize: 'off' }
                  : { inputMode: 'numeric' as const, pattern: '[0-9 ]{6,7}', maxLength: 7, placeholder: '123456' })}
              />
            </Field>
            <Field orientation="horizontal">
              <input id="trust" name="trust" type="checkbox" className="size-4 accent-primary" />
              <FieldLabel htmlFor="trust" className="font-normal">
                Trust this device for 30 days
              </FieldLabel>
            </Field>
            <Field>
              <Button type="submit" disabled={pending || !ready}>
                {pending ? 'Verifying…' : 'Verify'}
              </Button>
            </Field>
            <Field>
              <FieldDescription className="text-center">
                <button type="button" className="underline underline-offset-4" onClick={() => setRecovery(!recovery)}>
                  {recovery ? 'Use the authenticator app instead' : 'Lost your device? Use a recovery code'}
                </button>
                {' · '}
                <button type="button" className="underline underline-offset-4" onClick={onRestart}>
                  Back to sign in
                </button>
              </FieldDescription>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
