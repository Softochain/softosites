import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { CheckIcon, CopyIcon, ExternalLinkIcon, SendIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { PageHeader } from '@/components/admin/page-header'
import { ProductThumb } from '@/components/admin/product-thumb'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { LoadError } from '@/components/not-found'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime } from '@/lib/format'
import { formatMinorInput, formatMoney, toMinor } from '@/lib/money'
import { orpc, type Inputs, type Outputs } from '@/lib/orpc'
import { ProductPicker } from '../orders/new/new-order'
import {
  AddressFields,
  addressComplete,
  addressForm,
  addressInput,
  type AddressForm,
} from './address-fields'
import { DraftStatusBadge } from './draft-list'

type Draft = Outputs['admin']['draftOrders']['get']
type Product = Outputs['admin']['products']['list']['items'][number]
type DraftInput = Inputs['admin']['draftOrders']['create']

const back = { to: '/admin/draft-orders', label: 'Draft orders' } as const
const TAP = 'max-sm:h-10'

type Line = {
  variantId: string
  title: string
  variantTitle: string | null
  imageUrl: string | null
  priceCents: number
  quantity: number
  // null = stock is not tracked
  stock: number | null
}

type Form = {
  lines: Line[]
  email: string
  name: string
  phone: string
  withAddress: boolean
  address: AddressForm
  withShipping: boolean
  shippingTitle: string
  shippingPrice: string
  discountCode: string
  note: string
  tags: string
  cod: boolean
}

function formFor(draft: Draft | null, currency: string): Form {
  return {
    lines:
      draft?.items.map((i) => ({
        variantId: i.variantId,
        title: i.title,
        variantTitle: i.variantTitle,
        imageUrl: i.imageUrl,
        priceCents: i.unitPriceCents,
        quantity: i.quantity,
        stock: i.available,
      })) ?? [],
    email: draft?.email ?? '',
    name: draft?.name ?? '',
    phone: draft?.phone ?? '',
    withAddress: Boolean(draft?.shippingAddress),
    address: addressForm(draft?.shippingAddress),
    withShipping: Boolean(draft?.shipping),
    shippingTitle: draft?.shipping?.title ?? 'Shipping',
    shippingPrice: draft?.shipping ? formatMinorInput(draft.shipping.priceCents, currency) : '',
    discountCode: draft?.discountCode ?? '',
    note: draft?.note ?? '',
    tags: draft?.tags.join(', ') ?? '',
    // Drafts default to cash on delivery, as the server does
    cod: draft?.cod ?? true,
  }
}

const tagList = (text: string) => [...new Set(text.split(',').map((t) => t.trim()).filter(Boolean))]

/** What the API takes, or the first thing to fix */
function toInput(form: Form, currency: string): { input: DraftInput; error?: undefined } | { error: string } {
  const bad = form.lines.find((l) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 999)
  if (bad) return { error: `Enter a quantity between 1 and 999 for ${bad.title}` }
  const email = form.email.trim()
  if (email && !/^\S+@\S+\.\S+$/.test(email)) return { error: 'Enter a valid email address' }
  if (form.withAddress && !addressComplete(form.address)) return { error: 'The address needs a street and a city' }
  let shipping: DraftInput['shipping'] = null
  if (form.withShipping) {
    const price = toMinor(form.shippingPrice, currency)
    if (!form.shippingTitle.trim()) return { error: 'Name the shipping rate' }
    if (price === null || Number.isNaN(price) || price < 0) return { error: 'Enter the shipping price' }
    shipping = { title: form.shippingTitle.trim(), priceCents: price }
  }
  const tags = tagList(form.tags)
  const longTag = tags.find((t) => t.length > 40)
  if (longTag) return { error: `Tags can be at most 40 characters (“${longTag.slice(0, 20)}…”)` }
  return {
    input: {
      lines: form.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
      email: email || null,
      name: form.name.trim() || null,
      phone: form.phone.trim() || null,
      shippingAddress: form.withAddress ? addressInput(form.address) : null,
      shipping,
      discountCode: form.discountCode.trim() || null,
      note: form.note.trim() || null,
      tags,
      cod: form.cod,
    },
  }
}

// Comparable shape of the form, so unchanged text after a save does not count as a change
const snapshot = (form: Form) =>
  JSON.stringify({
    ...form,
    address: form.withAddress ? form.address : null,
    shippingTitle: form.withShipping ? form.shippingTitle.trim() : null,
    shippingPrice: form.withShipping ? form.shippingPrice.trim() : null,
    tags: tagList(form.tags),
    lines: form.lines.map((l) => [l.variantId, l.quantity]),
  })

export function DraftEditor({ id, currency }: { id?: string; currency: string }) {
  const draft = useQuery({ ...orpc.admin.draftOrders.get.queryOptions({ input: { id: id ?? '' } }), enabled: !!id })
  if (!id) return <DraftForm draft={null} currency={currency} />
  if (draft.isPending) {
    return (
      <div className="space-y-4">
        <PageHeader back={back} title={<Skeleton className="h-8 w-56" />} />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (draft.error) return <LoadError error={draft.error} noun="Draft order" back={back} />
  // Keyed on the id: opening another draft starts a fresh form
  return <DraftForm key={draft.data.id} draft={draft.data} currency={draft.data.currency} />
}

function DraftForm({ draft, currency }: { draft: Draft | null; currency: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [form, setForm] = useState(() => formFor(draft, currency))
  const [baseline, setBaseline] = useState(() => snapshot(formFor(draft, currency)))
  const [error, setError] = useState<string | null>(null)
  const create = useMutation(orpc.admin.draftOrders.create.mutationOptions())
  const update = useMutation(orpc.admin.draftOrders.update.mutationOptions())

  const readOnly = draft?.status === 'completed'
  const dirty = !readOnly && snapshot(form) !== baseline
  const money = (cents: number) => formatMoney(cents, currency)
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setError(null)
    setForm((f) => ({ ...f, [key]: value }))
  }

  const addLine = (product: Product, variant: Product['variants'][number]) =>
    set(
      'lines',
      form.lines.some((l) => l.variantId === variant.id)
        ? form.lines.map((l) => (l.variantId === variant.id ? { ...l, quantity: Math.min(999, l.quantity + 1) } : l))
        : [
            ...form.lines,
            {
              variantId: variant.id,
              title: product.title,
              variantTitle: product.options.length ? variant.title : null,
              imageUrl: variant.imageUrl ?? product.images[0]?.url ?? null,
              priceCents: variant.priceCents,
              quantity: 1,
              stock: variant.inventoryQuantity,
            },
          ],
    )

  const save = async () => {
    const result = toInput(form, currency)
    if (result.error !== undefined) return setError(result.error)
    setError(null)
    try {
      if (draft) {
        await update.mutateAsync({ id: draft.id, ...result.input })
        setBaseline(snapshot(form))
        await queryClient.invalidateQueries({ queryKey: orpc.admin.draftOrders.key() })
        toast.success('Draft saved')
      } else {
        const created = await create.mutateAsync(result.input)
        await queryClient.invalidateQueries({ queryKey: orpc.admin.draftOrders.key() })
        toast.success('Draft created')
        navigate({ to: '/admin/draft-orders/$id', params: { id: created.id }, replace: true })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the draft')
    }
  }

  const subtotal = form.lines.reduce((n, l) => n + l.priceCents * (Number.isFinite(l.quantity) ? l.quantity : 0), 0)

  return (
    <div className="space-y-6">
      <PageHeader
        back={back}
        title={
          <span className="flex flex-wrap items-center gap-3">
            {draft ? 'Draft order' : 'Create draft order'}
            {draft && <DraftStatusBadge status={draft.status} />}
          </span>
        }
        description={draft ? `Last changed ${formatDateTime(draft.updatedAt)}` : undefined}
      />
      <UnsavedBar
        dirty={dirty || (!draft && form.lines.length > 0)}
        saving={create.isPending || update.isPending}
        message={draft ? 'Unsaved changes' : 'New draft'}
        saveLabel={draft ? 'Save' : 'Save draft'}
        onDiscard={() => (draft ? setForm(formFor(draft, currency)) : navigate({ to: '/admin/draft-orders' }))}
        onSave={save}
      />
      {draft && !readOnly && <DraftActions draft={draft} dirty={dirty} hasCustomer={Boolean(form.email.trim() || draft.customerId)} />}
      {readOnly && (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm">
          This draft is now an order.{' '}
          {draft?.orderId && (
            <Link to="/admin/orders/$id" params={{ id: draft.orderId }} className="font-medium underline">
              Open the order
            </Link>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <fieldset disabled={readOnly} className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Products</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {!readOnly && <ProductPicker onPick={addLine} currency={currency} />}
              {form.lines.length > 0 ? (
                <ul className="divide-y rounded-lg border">
                  {form.lines.map((line) => (
                    <li key={line.variantId} className="flex flex-wrap items-center gap-3 p-3 sm:flex-nowrap">
                      <ProductThumb src={line.imageUrl} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{line.title}</p>
                        {line.variantTitle && <p className="text-sm text-muted-foreground">{line.variantTitle}</p>}
                        <p className="text-sm text-muted-foreground tabular-nums">{money(line.priceCents)} each</p>
                        {line.stock != null && line.quantity > line.stock && (
                          <p className="text-sm text-destructive">Only {line.stock} in stock</p>
                        )}
                      </div>
                      <div className="flex w-full items-center gap-3 sm:w-auto">
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={999}
                          aria-label={`Quantity of ${line.title}${line.variantTitle ? `, ${line.variantTitle}` : ''}`}
                          className="w-20 tabular-nums max-sm:h-10"
                          value={Number.isNaN(line.quantity) ? '' : line.quantity}
                          onChange={(e) =>
                            set(
                              'lines',
                              form.lines.map((l) => (l === line ? { ...l, quantity: e.target.valueAsNumber } : l)),
                            )
                          }
                        />
                        <span className="flex-1 text-right text-sm font-medium tabular-nums sm:w-24 sm:flex-none">
                          {Number.isFinite(line.quantity) ? money(line.priceCents * line.quantity) : '—'}
                        </span>
                        {!readOnly && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="max-sm:size-10"
                            aria-label={`Remove ${line.title}`}
                            onClick={() => set('lines', form.lines.filter((l) => l !== line))}
                          >
                            <Trash2Icon />
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Search for products to add them.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Shipping</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex min-h-10 items-center gap-2 text-sm sm:min-h-0">
                <input
                  type="checkbox"
                  checked={form.withShipping}
                  onChange={(e) => set('withShipping', e.target.checked)}
                  className="size-4 cursor-pointer accent-primary"
                />
                Charge for shipping
              </label>
              {form.withShipping && (
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
                  <Field>
                    <FieldLabel htmlFor="draft-shipping-title">Rate name</FieldLabel>
                    <Input
                      id="draft-shipping-title"
                      value={form.shippingTitle}
                      maxLength={200}
                      className={TAP}
                      onChange={(e) => set('shippingTitle', e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="draft-shipping-price">Price</FieldLabel>
                    <Input
                      id="draft-shipping-price"
                      inputMode="decimal"
                      value={form.shippingPrice}
                      placeholder="0"
                      className={`tabular-nums ${TAP}`}
                      onChange={(e) => set('shippingPrice', e.target.value)}
                    />
                  </Field>
                </div>
              )}
              <label className="flex min-h-10 items-center gap-2 text-sm sm:min-h-0">
                <input
                  type="checkbox"
                  checked={form.withAddress}
                  onChange={(e) => set('withAddress', e.target.checked)}
                  className="size-4 cursor-pointer accent-primary"
                />
                Add a shipping address
              </label>
              {form.withAddress ? (
                <AddressFields
                  idPrefix="draft-address"
                  value={form.address}
                  disabled={readOnly}
                  onChange={(address) => set('address', address)}
                />
              ) : (
                !readOnly && (
                  <p className="text-sm text-muted-foreground">
                    Without one, the buyer enters it on the invoice page.
                  </p>
                )
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <Row label="Subtotal" value={money(subtotal)} />
              {draft && !dirty && (
                <>
                  <Row label="Shipping" value={money(draft.shippingCents)} />
                  <Row label="Estimated total" value={money(draft.estimatedTotalCents)} strong />
                </>
              )}
              <p className="pt-2 text-muted-foreground">
                {dirty || !draft
                  ? 'Save to see the shipping and total.'
                  : 'Discounts and tax are applied when the order is completed.'}
              </p>
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field>
                <FieldLabel htmlFor="draft-email">Email</FieldLabel>
                <Input
                  id="draft-email"
                  type="email"
                  autoComplete="off"
                  value={form.email}
                  className={TAP}
                  onChange={(e) => set('email', e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="draft-name">Name</FieldLabel>
                <Input
                  id="draft-name"
                  autoComplete="off"
                  maxLength={200}
                  value={form.name}
                  className={TAP}
                  onChange={(e) => set('name', e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="draft-phone">Phone</FieldLabel>
                <Input
                  id="draft-phone"
                  type="tel"
                  autoComplete="off"
                  maxLength={50}
                  value={form.phone}
                  className={TAP}
                  onChange={(e) => set('phone', e.target.value)}
                />
              </Field>
              {!readOnly && (
                <p className="text-sm text-muted-foreground">
                  Leave them empty to let the buyer fill them in from the invoice link.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Payment</CardTitle>
            </CardHeader>
            <CardContent>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.cod}
                  onChange={(e) => set('cod', e.target.checked)}
                  className="mt-0.5 size-4 cursor-pointer accent-primary"
                />
                <span>
                  Cash on delivery
                  <span className="block text-muted-foreground">Off: the buyer pays in advance (manual payment).</span>
                </span>
              </label>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field>
                <FieldLabel htmlFor="draft-discount">Discount code</FieldLabel>
                <Input
                  id="draft-discount"
                  autoComplete="off"
                  maxLength={100}
                  value={form.discountCode}
                  className={TAP}
                  onChange={(e) => set('discountCode', e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="draft-tags">Tags</FieldLabel>
                <Input
                  id="draft-tags"
                  autoComplete="off"
                  placeholder="vip, phone order"
                  value={form.tags}
                  className={TAP}
                  onChange={(e) => set('tags', e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="draft-note">Note</FieldLabel>
                <Textarea
                  id="draft-note"
                  maxLength={5000}
                  value={form.note}
                  onChange={(e) => set('note', e.target.value)}
                />
              </Field>
            </CardContent>
          </Card>
        </div>
      </fieldset>
    </div>
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? 'font-medium' : ''}`}>
      <span className={strong ? undefined : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}

function DraftActions({ draft, dirty, hasCustomer }: { draft: Draft; dirty: boolean; hasCustomer: boolean }) {
  const empty = draft.lines.length === 0
  const hint = dirty ? 'Save your changes first.' : empty ? 'Add products and save first.' : null
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Draft actions">
        <SendInvoiceButton draft={draft} disabled={dirty || empty} />
        <CompleteButton draft={draft} disabled={dirty || empty} hasCustomer={hasCustomer} />
        <DeleteButton draft={draft} />
      </div>
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  )
}

function SendInvoiceButton({ draft, disabled }: { draft: Draft; disabled: boolean }) {
  const queryClient = useQueryClient()
  const [link, setLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const send = useMutation(orpc.admin.draftOrders.sendInvoice.mutationOptions())

  const open = async () => {
    try {
      const { token } = await send.mutateAsync({ id: draft.id })
      setCopied(false)
      setLink(`${window.location.origin}/invoice/${token}`)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.draftOrders.key() })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not make the invoice link')
    }
  }
  const copy = async () => {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      toast.error('Copy failed: select the link and copy it')
    }
  }

  return (
    <>
      <Button className={TAP} disabled={disabled || send.isPending} onClick={open}>
        <SendIcon /> {send.isPending ? 'Preparing…' : draft.invoiceToken ? 'Invoice link' : 'Send invoice'}
      </Button>
      <Dialog open={link !== null} onOpenChange={(next) => !next && setLink(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Invoice link</DialogTitle>
            <DialogDescription>
              Send this link to the buyer (SMS, WhatsApp or email). They can check the order, add their address and
              confirm it. The link stays the same until the order is placed.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              readOnly
              aria-label="Invoice link"
              value={link ?? ''}
              className={`font-mono text-xs ${TAP}`}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button className={TAP} variant="outline" onClick={copy}>
              {copied ? <CheckIcon /> : <CopyIcon />} {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              className={TAP}
              render={<a href={link ?? undefined} target="_blank" rel="noreferrer" />}
            >
              <ExternalLinkIcon /> Open
            </Button>
            <DialogClose render={<Button className={TAP} />}>Done</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function CompleteButton({ draft, disabled, hasCustomer }: { draft: Draft; disabled: boolean; hasCustomer: boolean }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [paid, setPaid] = useState(false)
  const complete = useMutation(orpc.admin.draftOrders.complete.mutationOptions())

  const submit = async () => {
    try {
      const { order } = await complete.mutateAsync({ id: draft.id, markAsPaid: paid })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.admin.draftOrders.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.admin.orders.key() }),
      ])
      toast.success('Order created')
      setOpen(false)
      navigate({ to: '/admin/orders/$id', params: { id: order.id } })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not complete the draft')
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" className={TAP} disabled={disabled} onClick={() => setOpen(true)}>
        Complete order
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Complete this draft?</DialogTitle>
          <DialogDescription>
            It becomes an order: stock is taken, the discount and tax are applied and the usual emails are sent.
          </DialogDescription>
        </DialogHeader>
        {!hasCustomer && (
          <p role="alert" className="text-sm text-destructive">
            Add the customer's email first, or send the invoice so the buyer can confirm it.
          </p>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={paid}
            onChange={(e) => setPaid(e.target.checked)}
            className="mt-0.5 size-4 cursor-pointer accent-primary"
          />
          <span>
            Mark as paid
            <span className="block text-muted-foreground">You have already received the money.</span>
          </span>
        </label>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" className={TAP} />}>Cancel</DialogClose>
          <Button className={TAP} disabled={!hasCustomer || complete.isPending} onClick={submit}>
            {complete.isPending ? 'Creating…' : 'Create order'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteButton({ draft }: { draft: Draft }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const remove = useMutation(orpc.admin.draftOrders.delete.mutationOptions())

  const submit = async () => {
    try {
      await remove.mutateAsync({ id: draft.id })
      setOpen(false)
      toast.success('Draft deleted')
      navigate({ to: '/admin/draft-orders' })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.draftOrders.key() })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete the draft')
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="ghost" className={`text-destructive ${TAP}`} onClick={() => setOpen(true)}>
        <Trash2Icon /> Delete
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this draft?</DialogTitle>
          <DialogDescription>
            {draft.invoiceToken ? 'The invoice link stops working. ' : ''}This cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" className={TAP} />}>Cancel</DialogClose>
          <Button variant="destructive" className={TAP} disabled={remove.isPending} onClick={submit}>
            {remove.isPending ? 'Deleting…' : 'Delete draft'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
