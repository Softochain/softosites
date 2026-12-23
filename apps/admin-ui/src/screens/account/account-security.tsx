import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CopyIcon, DownloadIcon, ShieldCheckIcon, ShieldOffIcon } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { authClient } from '@shopnex/auth/client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { orpc } from '@/lib/orpc'
import { encodeQr, qrSvgPath } from '@/lib/qr'

/** Setting up: the password was right, the app has to prove it has the secret before it is on */
type Setup = { totpURI: string; backupCodes: string[] }

const secretOf = (uri: string) => {
  try {
    return new URL(uri).searchParams.get('secret') ?? ''
  } catch {
    return ''
  }
}
/** The secret in groups of four, as authenticator apps show it */
const grouped = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim()

/** Account → Security: two-step verification with an authenticator app, and its recovery codes */
export function AccountSecurity() {
  const queryClient = useQueryClient()
  const me = useQuery(orpc.admin.staff.me.queryOptions())
  const enabled = me.data?.twoFactorEnabled ?? false
  // A Google-only account has no password: then 2FA is turned on and off without one (the server checks the same)
  const accounts = useQuery({
    queryKey: ['auth', 'accounts'],
    queryFn: async () => (await authClient.listAccounts()).data ?? null,
  })
  const hasPassword = accounts.data ? accounts.data.some((a) => a.providerId === 'credential') : true
  const [setup, setSetup] = useState<Setup | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [asking, setAsking] = useState<'enable' | 'disable' | 'regenerate' | null>(null)

  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.staff.key() })

  async function withPassword(typed: string) {
    const password = hasPassword ? typed : undefined
    if (asking === 'enable') {
      const { data, error } = await authClient.twoFactor.enable({ password })
      if (error || !data || !('totpURI' in data)) return error?.message ?? 'Could not start the setup'
      setSetup({ totpURI: data.totpURI, backupCodes: data.backupCodes })
    } else if (asking === 'disable') {
      const { error } = await authClient.twoFactor.disable({ password })
      if (error) return error.message ?? 'Could not turn it off'
      toast.success('Two-step verification is off')
      await refresh()
    } else if (asking === 'regenerate') {
      const { data, error } = await authClient.twoFactor.generateBackupCodes({ password })
      if (error || !data) return error?.message ?? 'Could not make new codes'
      setCodes(data.backupCodes)
      toast.success('New recovery codes made: the old ones no longer work')
    }
    setAsking(null)
    return null
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Two-step verification</CardTitle>
          <CardDescription>
            Sign in with your password and a code from an authenticator app (Google Authenticator, Microsoft
            Authenticator, 1Password, Authy…), so a stolen password alone can&apos;t open your shop.
          </CardDescription>
          <CardAction>
            {me.isPending ? null : enabled ? (
              <Badge variant="secondary">
                <ShieldCheckIcon />
                On
              </Badge>
            ) : (
              <Badge variant="outline">
                <ShieldOffIcon />
                Off
              </Badge>
            )}
          </CardAction>
        </CardHeader>
        <CardContent>
          {setup ? (
            <SetupSteps
              setup={setup}
              onDone={async (backupCodes) => {
                setSetup(null)
                setCodes(backupCodes)
                await refresh()
              }}
              onCancel={() => setSetup(null)}
            />
          ) : enabled ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setAsking('regenerate')}>
                New recovery codes
              </Button>
              <Button variant="destructive" onClick={() => setAsking('disable')}>
                Turn off
              </Button>
            </div>
          ) : (
            <Button onClick={() => setAsking('enable')} disabled={me.isPending}>
              Turn on
            </Button>
          )}
        </CardContent>
      </Card>

      {codes && <RecoveryCodes codes={codes} onClose={() => setCodes(null)} />}

      <PasswordDialog
        open={asking !== null}
        title={
          asking === 'enable'
            ? 'Turn on two-step verification'
            : asking === 'disable'
              ? 'Turn off two-step verification'
              : 'Make new recovery codes'
        }
        description={
          asking === 'disable'
            ? hasPassword
              ? 'Your password alone will sign you in again.'
              : 'Signing in with Google will no longer ask for a code.'
            : asking === 'regenerate'
              ? 'The codes you have now stop working.'
              : hasPassword
                ? 'Enter your password to start.'
                : 'You sign in with Google, so no password is needed.'
        }
        needsPassword={hasPassword}
        confirm={asking === 'disable' ? 'Turn off' : 'Continue'}
        destructive={asking === 'disable'}
        onSubmit={withPassword}
        onClose={() => setAsking(null)}
      />
    </>
  )
}

/** Scan (or type) the secret, then prove it with a code from the app */
function SetupSteps({
  setup,
  onDone,
  onCancel,
}: {
  setup: Setup
  onDone: (backupCodes: string[]) => Promise<void>
  onCancel: () => void
}) {
  const [pending, setPending] = useState(false)
  const secret = secretOf(setup.totpURI)
  const qr = useMemo(() => {
    try {
      return qrSvgPath(encodeQr(setup.totpURI))
    } catch {
      return null
    }
  }, [setup.totpURI])

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const code = String(new FormData(e.currentTarget).get('code') ?? '').replace(/\s+/g, '')
    setPending(true)
    const { error } = await authClient.twoFactor.verifyTotp({ code })
    setPending(false)
    if (error) {
      toast.error(error.message ?? 'That code did not work. Check the time on your phone and try again.')
      return
    }
    toast.success('Two-step verification is on')
    await onDone(setup.backupCodes)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
        {qr && (
          <svg
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            className="size-48 shrink-0 rounded-md bg-white"
            shapeRendering="crispEdges"
            role="img"
            aria-label="QR code to scan with your authenticator app"
          >
            <path d={qr.d} fill="#000" />
          </svg>
        )}
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li>Open your authenticator app and add an account.</li>
          <li>
            Scan the QR code, or type this key:
            <div className="mt-1 flex items-center gap-2">
              <code className="rounded bg-muted px-2 py-1 font-mono text-xs break-all">{grouped(secret)}</code>
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(secret)
                  toast.success('Key copied')
                }}
              >
                <CopyIcon />
                Copy
              </Button>
            </div>
            <a href={setup.totpURI} className="mt-1 inline-block text-xs underline underline-offset-4">
              On this phone? Open it in the app
            </a>
          </li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
      </div>
      <form onSubmit={onSubmit}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="setup-code">Code</FieldLabel>
            <Input
              id="setup-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              placeholder="123456"
              className="max-w-40"
              required
              autoFocus
            />
          </Field>
          <Field orientation="horizontal">
            <Button type="submit" disabled={pending}>
              {pending ? 'Checking…' : 'Turn on'}
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </Field>
        </FieldGroup>
      </form>
    </div>
  )
}

/** The recovery codes, shown once: copy or download them */
function RecoveryCodes({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const text = `SoftoSites recovery codes\nEach code signs you in once if you lose your authenticator app.\n\n${codes.join('\n')}\n`
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your recovery codes</CardTitle>
        <CardDescription>
          Keep them somewhere safe, like a password manager. Each one signs you in once if you lose your phone. They
          won&apos;t be shown again.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="grid grid-cols-2 gap-2 rounded-md border bg-muted/50 p-4 font-mono text-sm">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(codes.join('\n'))
              toast.success('Codes copied')
            }}
          >
            <CopyIcon />
            Copy
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
              const a = document.createElement('a')
              a.href = url
              a.download = 'softosites-recovery-codes.txt'
              a.click()
              URL.revokeObjectURL(url)
            }}
          >
            <DownloadIcon />
            Download
          </Button>
          <Button variant="ghost" onClick={onClose}>
            I saved them
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function PasswordDialog({
  open,
  title,
  description,
  confirm,
  destructive,
  needsPassword = true,
  onSubmit,
  onClose,
}: {
  open: boolean
  title: string
  description: string
  confirm: string
  destructive?: boolean
  /** false for an account without a password (Google only): no password field */
  needsPassword?: boolean
  /** Returns an error message, or null when done */
  onSubmit: (password: string) => Promise<string | null>
  onClose: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending(true)
    setError(null)
    const message = await onSubmit(String(new FormData(e.currentTarget).get('password') ?? ''))
    setPending(false)
    if (message) setError(message)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setError(null)
          onClose()
        }
      }}
    >
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <FieldGroup className="my-4">
            {needsPassword ? (
              <Field>
                <FieldLabel htmlFor="confirm-password">Password</FieldLabel>
                <Input
                  id="confirm-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  autoFocus
                />
                {error && <FieldDescription className="text-destructive">{error}</FieldDescription>}
              </Field>
            ) : (
              error && <FieldDescription className="text-destructive">{error}</FieldDescription>
            )}
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" />}>Cancel</DialogClose>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={pending}>
              {pending ? 'Checking…' : confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
