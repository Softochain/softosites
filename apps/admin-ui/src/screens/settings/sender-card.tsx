// Settings → Email → Sender: how the shop's email looks to customers (From name, Reply-To, brand colour) and, for shops
// sending through the platform, its own domain: the SPF, DKIM and DMARC records to publish, and a button that checks them.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, CopyIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Sender = Outputs['admin']['email']['sender']

const PURPOSE: Record<Sender['records'][number]['purpose'], string> = {
  spf: 'SPF: lets the platform send for your domain',
  dkim: 'DKIM: signs every email so it can’t be forged',
  dmarc: 'DMARC: tells inboxes what to do with mail that fails the checks',
}

export function SenderCard() {
  const { data, error } = useQuery(orpc.admin.email.sender.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sender and domain</CardTitle>
        <CardDescription>
          The name and reply address your customers see, the colour of your emails, and your own domain so emails come
          from your address instead of the platform’s.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {data ? (
          <SenderForm sender={data} />
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function SenderForm({ sender }: { sender: Sender }) {
  const queryClient = useQueryClient()
  const [fromName, setFromName] = useState(sender.fromName ?? '')
  const [replyTo, setReplyTo] = useState(sender.replyTo ?? '')
  const [accentColor, setAccentColor] = useState(sender.accentColor ?? '')
  const [domain, setDomain] = useState(sender.domain ?? '')
  const [fromLocalPart, setFromLocalPart] = useState(sender.fromLocalPart)
  const save = useMutation(orpc.admin.email.updateSender.mutationOptions())
  const verify = useMutation(orpc.admin.email.verifyDomain.mutationOptions())
  const refresh = (next: Sender) => queryClient.setQueryData(orpc.admin.email.sender.queryKey(), next)

  const onSave = async () => {
    try {
      refresh(
        await save.mutateAsync({
          fromName: fromName.trim() || null,
          replyTo: replyTo.trim() || null,
          accentColor: accentColor.trim() || null,
          domain: domain.trim() || null,
          fromLocalPart: fromLocalPart.trim() || 'orders',
        }),
      )
      toast.success('Saved')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save')
    }
  }
  const onVerify = async () => {
    try {
      const next = await verify.mutateAsync({})
      refresh(next)
      if (next.domainVerified) toast.success(`Emails now come from ${next.fromLocalPart}@${next.domain}`)
      else toast.error('Not all records were found yet. DNS changes can take up to a few hours.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not check the records')
    }
  }

  return (
    <div className="space-y-6">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="sender-name">From name</FieldLabel>
          <Input id="sender-name" value={fromName} maxLength={80} placeholder="Your shop’s name" onChange={(e) => setFromName(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="sender-reply">Reply-to address</FieldLabel>
          <Input id="sender-reply" type="email" value={replyTo} placeholder="support@yourshop.com" onChange={(e) => setReplyTo(e.target.value)} />
          <FieldDescription>Customers who reply to an order email reach this address.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="sender-colour">Brand colour</FieldLabel>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label="Pick a colour"
              value={/^#[0-9a-f]{6}$/i.test(accentColor) ? accentColor : '#18181b'}
              onChange={(e) => setAccentColor(e.target.value)}
              className="h-9 w-10 rounded border bg-background"
            />
            <Input id="sender-colour" value={accentColor} placeholder="#18181b" className="w-32" onChange={(e) => setAccentColor(e.target.value)} />
          </div>
          <FieldDescription>Used for buttons and the top border of every email. Your logo comes from the shop’s settings.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="sender-domain">Your domain (optional)</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <Input id="sender-local" value={fromLocalPart} className="w-32" aria-label="Address before the @" onChange={(e) => setFromLocalPart(e.target.value)} />
            <span>@</span>
            <Input id="sender-domain" value={domain} placeholder="yourshop.com" className="w-56" onChange={(e) => setDomain(e.target.value)} />
          </div>
          <FieldDescription>
            {sender.platformFrom
              ? `Until your domain is verified, emails come from ${sender.platformFrom} with your shop’s name.`
              : 'Only used when your shop sends through the platform (no SMTP server of its own).'}
          </FieldDescription>
        </Field>
      </FieldGroup>
      <Button onClick={() => void onSave()} disabled={save.isPending}>
        {save.isPending ? 'Saving…' : 'Save'}
      </Button>

      {sender.domain && sender.records.length > 0 && (
        <div className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium">
              DNS records for {sender.domain}
              {sender.domainVerified ? <Badge variant="secondary">Verified</Badge> : <Badge variant="outline">Not verified</Badge>}
            </div>
            <Button variant="outline" size="sm" onClick={() => void onVerify()} disabled={verify.isPending}>
              {verify.isPending ? 'Checking…' : 'Verify'}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Add these three TXT records where you manage your domain’s DNS (Cloudflare, Namecheap, your host), then press
            Verify. If your domain already has an SPF record, add the include to it instead of adding a second one.
          </p>
          <ul className="space-y-3">
            {sender.records.map((r) => (
              <li key={r.purpose} className="rounded-md border p-3 text-sm">
                <div className="mb-1 flex items-center gap-2 font-medium">
                  {r.ok === true ? (
                    <CheckIcon className="size-4 text-green-600" aria-label="Found" />
                  ) : r.ok === false ? (
                    <XIcon className="size-4 text-destructive" aria-label="Not found" />
                  ) : null}
                  {PURPOSE[r.purpose]}
                </div>
                <Copyable label="Type" value={r.type} />
                <Copyable label="Name" value={r.host} />
                <Copyable label="Value" value={r.value} />
                {r.ok === false && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {r.found ? `Found instead: ${r.found}` : 'Nothing found at this name yet.'}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-2 py-0.5">
      <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 break-all rounded bg-muted px-1.5 py-0.5 text-xs">{value}</code>
      <button
        type="button"
        aria-label={`Copy ${label.toLowerCase()}`}
        className="text-muted-foreground hover:text-foreground"
        onClick={() => void navigator.clipboard.writeText(value).then(() => toast.success('Copied'))}
      >
        <CopyIcon className="size-4" />
      </button>
    </div>
  )
}
