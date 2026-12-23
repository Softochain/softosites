import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2Icon } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { ProductThumb } from '@/components/admin/product-thumb'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { orderName } from '@/lib/format'
import { isMissing } from '@/lib/not-found'
import { formatMoney } from '@/lib/money'
import { orpc } from '@/lib/orpc'
import {
  AddressFields,
  addressComplete,
  addressInput,
  emptyAddress,
} from '@/screens/draft-orders/address-fields'

/** The page behind a draft order's invoice link: the buyer checks the order, adds what is missing and confirms it */
export function PublicInvoice({ token }: { token: string }) {
  const invoice = useQuery({ ...orpc.invoices.get.queryOptions({ input: { token } }), retry: false })
  const confirm = useMutation(orpc.invoices.confirm.mutationOptions())
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [address, setAddress] = useState(() => emptyAddress())
  const [error, setError] = useState<string | null>(null)

  if (invoice.isPending) {
    return (
      <Shell>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-48 w-full" />
      </Shell>
    )
  }
  if (invoice.error) {
    return (
      <Shell>
        <p className="text-center">
          {isMissing(invoice.error)
            ? 'This invoice link is not valid. Please ask the shop for a new one.'
            : 'The invoice could not be loaded. Please try again.'}
        </p>
      </Shell>
    )
  }

  const d = invoice.data
  const money = (cents: number) => formatMoney(cents, d.currency)

  if (confirm.data) {
    return (
      <Shell title={d.shopName}>
        <div className="space-y-3 text-center" role="status">
          <CheckCircle2Icon className="mx-auto size-10 text-emerald-600" aria-hidden />
          <h2 className="text-lg font-semibold">Thank you! Your order is confirmed.</h2>
          <p>
            Order number <strong className="tabular-nums">{orderName(confirm.data.orderNumber)}</strong>
          </p>
          <p className="text-muted-foreground">
            Total {formatMoney(confirm.data.totalCents, confirm.data.currency)}
            {d.cod ? ', to pay on delivery.' : '.'}
          </p>
        </div>
      </Shell>
    )
  }

  if (d.status === 'completed') {
    return (
      <Shell title={d.shopName}>
        <p className="text-center">This order was already confirmed. Thank you!</p>
      </Shell>
    )
  }

  const needName = !d.name
  const needPhone = !d.phone
  const needEmail = !d.email && !d.customerId
  const needAddress = !d.shippingAddress
  const needsAnything = needName || needPhone || needEmail || needAddress

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (needEmail && !/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter your email address.')
    if (needAddress && !addressComplete(address)) return setError('Enter your address and city.')
    try {
      await confirm.mutateAsync({
        token,
        buyer: needsAnything
          ? {
              name: needName ? name.trim() || undefined : undefined,
              phone: needPhone ? phone.trim() || undefined : undefined,
              email: needEmail ? email.trim() : undefined,
              shippingAddress: needAddress ? (addressInput(address) ?? undefined) : undefined,
            }
          : undefined,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The order could not be confirmed. Please try again.')
      void invoice.refetch()
    }
  }

  return (
    <Shell title={d.shopName}>
      <section aria-labelledby="invoice-items" className="space-y-3">
        <h2 id="invoice-items" className="font-medium">
          Your order
        </h2>
        <ul className="divide-y rounded-lg border">
          {d.items.map((item) => (
            <li key={item.variantId} className="flex items-center gap-3 p-3">
              <ProductThumb src={item.imageUrl} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{item.title}</p>
                {item.variantTitle && <p className="text-sm text-muted-foreground">{item.variantTitle}</p>}
                <p className="text-sm text-muted-foreground tabular-nums">
                  {item.quantity} × {money(item.unitPriceCents)}
                </p>
              </div>
              <span className="text-sm font-medium tabular-nums">{money(item.unitPriceCents * item.quantity)}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd className="tabular-nums">{money(d.subtotalCents)}</dd>
          </div>
          {d.shipping && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{d.shipping.title}</dt>
              <dd className="tabular-nums">{d.shippingCents ? money(d.shippingCents) : 'Free'}</dd>
            </div>
          )}
          <div className="flex justify-between border-t pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd className="tabular-nums">{money(d.estimatedTotalCents)}</dd>
          </div>
        </dl>
        <p className="text-sm text-muted-foreground">
          {d.discountCode ? `Discount code ${d.discountCode} is applied when you confirm. ` : ''}
          {d.cod ? 'Pay in cash when the order is delivered.' : 'The shop will tell you how to pay.'}
        </p>
      </section>

      <form onSubmit={submit} className="space-y-4" noValidate>
        {needsAnything && (
          <section aria-labelledby="invoice-details" className="space-y-3">
            <h2 id="invoice-details" className="font-medium">
              Your details
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {needName && (
                <Field>
                  <FieldLabel htmlFor="buyer-name">Name</FieldLabel>
                  <Input
                    id="buyer-name"
                    autoComplete="name"
                    maxLength={200}
                    value={name}
                    className="h-10"
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
              )}
              {needPhone && (
                <Field>
                  <FieldLabel htmlFor="buyer-phone">Phone</FieldLabel>
                  <Input
                    id="buyer-phone"
                    type="tel"
                    autoComplete="tel"
                    maxLength={50}
                    value={phone}
                    className="h-10"
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </Field>
              )}
              {needEmail && (
                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="buyer-email">Email</FieldLabel>
                  <Input
                    id="buyer-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    className="h-10"
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </Field>
              )}
            </div>
            {needAddress && (
              <>
                <h3 className="pt-2 text-sm font-medium">Delivery address</h3>
                <AddressFields idPrefix="buyer-address" value={address} onChange={setAddress} />
              </>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="h-11 w-full text-base" disabled={confirm.isPending || !d.items.length}>
          {confirm.isPending ? 'Confirming…' : `Confirm order · ${money(d.estimatedTotalCents)}`}
        </Button>
      </form>
    </Shell>
  )
}

function Shell({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-xl space-y-6 px-4 py-8 sm:py-12">
      {title && <h1 className="text-center text-xl font-semibold">{title}</h1>}
      {children}
    </main>
  )
}
