// Returns: the customer sends shipped items back. requested → approved → received → refunded | exchanged (or rejected)
import { useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import type { ReturnStatus } from '@shopnex/orders/schema'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { formatDate } from '@/lib/format'
import { formatMoney, toMinor } from '@/lib/money'
import { orpc } from '@/lib/orpc'
import { ProductPicker } from '../new/new-order'
import { TAP, WIDE_DIALOG, itemLabel, returnableUnits, type Order, type OrderReturn } from './lifecycle'
import { QuantityLines } from './shipping'
import { useOrderAction } from './use-order-action'

const statusLabel: Record<ReturnStatus, string> = {
  requested: 'Requested',
  approved: 'Approved',
  rejected: 'Rejected',
  received: 'Received',
  refunded: 'Refunded',
  exchanged: 'Exchanged',
  cancelled: 'Cancelled',
}
const statusVariant: Record<ReturnStatus, 'default' | 'secondary' | 'outline' | 'destructive'> = {
  requested: 'secondary',
  approved: 'secondary',
  rejected: 'destructive',
  received: 'default',
  refunded: 'outline',
  exchanged: 'outline',
  cancelled: 'outline',
}

export function ReturnsCard({ order }: { order: Order }) {
  const returnable = order.cancelledAt ? [] : order.items.filter((i) => returnableUnits(order, i) > 0)
  if (!order.returns.length && !returnable.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Returns</CardTitle>
        {returnable.length > 0 && (
          <CardAction>
            <RequestReturnButton order={order} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {order.returns.length === 0 ? (
          <p className="text-sm text-muted-foreground">No returns. Shipped items can be returned.</p>
        ) : (
          <ul className="divide-y">
            {order.returns.map((r) => (
              <ReturnRow key={r.id} order={order} ret={r} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function ReturnRow({ order, ret }: { order: Order; ret: OrderReturn }) {
  const run = useOrderAction()
  const approve = useMutation(orpc.admin.orders.approveReturn.mutationOptions())
  const busy = approve.isPending
  return (
    <li className="space-y-2 py-3 text-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={statusVariant[ret.status]}>{statusLabel[ret.status]}</Badge>
        <span className="text-muted-foreground">
          Requested {formatDate(ret.createdAt)}
          {ret.restocked ? ' · restocked' : ''}
        </span>
      </div>
      <ul>
        {ret.lines.map((line) => {
          const item = order.items.find((i) => i.id === line.orderItemId)
          return (
            <li key={line.orderItemId}>
              {line.quantity} × {item ? itemLabel(item) : 'Removed item'}
            </li>
          )
        })}
      </ul>
      {ret.reason && <p className="text-muted-foreground">Reason: {ret.reason}</p>}
      {ret.note && <p className="whitespace-pre-wrap text-muted-foreground">{ret.note}</p>}
      {ret.exchangeOrderId && (
        <p>
          <Link to="/admin/orders/$id" params={{ id: ret.exchangeOrderId }} className="underline">
            Replacement order
          </Link>
        </p>
      )}
      {!order.cancelledAt && (
        <div className="flex flex-wrap gap-2">
          {ret.status === 'requested' && (
            <Button
              size="sm"
              className={TAP}
              disabled={busy}
              onClick={() => run(approve.mutateAsync({ id: order.id, returnId: ret.id }), 'Return approved')}
            >
              Approve
            </Button>
          )}
          {ret.status === 'approved' && <ReceiveReturnButton order={order} ret={ret} />}
          {ret.status === 'received' && <ResolveReturnButton order={order} ret={ret} />}
          {(ret.status === 'requested' || ret.status === 'approved') && <RejectReturnButton order={order} ret={ret} />}
        </div>
      )}
    </li>
  )
}

function RequestReturnButton({ order }: { order: Order }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const request = useMutation(orpc.admin.orders.requestReturn.mutationOptions())
  const items = order.items.filter((i) => returnableUnits(order, i) > 0)
  const lines = Object.entries(quantities)
    .filter(([, q]) => q > 0)
    .map(([orderItemId, quantity]) => ({ orderItemId, quantity }))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuantities({})
          setReason('')
          setNote('')
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" className={TAP} />}>Request return</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Request a return</DialogTitle>
          <DialogDescription>Only shipped items that were not refunded can be returned.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <QuantityLines
            order={order}
            idPrefix="return"
            rows={items.map((i) => ({
              itemId: i.id,
              max: returnableUnits(order, i),
              hint: `${returnableUnits(order, i)} can be returned`,
            }))}
            values={quantities}
            onChange={(itemId, quantity) => setQuantities((q) => ({ ...q, [itemId]: quantity }))}
          />
          <Field>
            <FieldLabel htmlFor="return-reason">Reason (optional)</FieldLabel>
            <Input
              id="return-reason"
              value={reason}
              maxLength={500}
              placeholder="Wrong size, damaged…"
              className={TAP}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="return-note">Note (optional)</FieldLabel>
            <Textarea id="return-note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button
            className={TAP}
            disabled={request.isPending || lines.length === 0}
            onClick={async () => {
              const done = await run(
                request.mutateAsync({
                  id: order.id,
                  lines,
                  reason: reason.trim() || undefined,
                  note: note.trim() || undefined,
                }),
                'Return requested',
              )
              if (done) setOpen(false)
            }}
          >
            Request return
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RejectReturnButton({ order, ret }: { order: Order; ret: OrderReturn }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const reject = useMutation(orpc.admin.orders.rejectReturn.mutationOptions())
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setNote('')
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="sm" className={TAP} />}>Reject</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Reject this return?</DialogTitle>
          <DialogDescription>The items stay with the customer and nothing is refunded.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor={`reject-note-${ret.id}`}>Note (optional)</FieldLabel>
          <Textarea
            id={`reject-note-${ret.id}`}
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button
            variant="destructive"
            className={TAP}
            disabled={reject.isPending}
            onClick={async () => {
              const done = await run(
                reject.mutateAsync({ id: order.id, returnId: ret.id, note: note.trim() || undefined }),
                'Return rejected',
              )
              if (done) setOpen(false)
            }}
          >
            Reject return
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ReceiveReturnButton({ order, ret }: { order: Order; ret: OrderReturn }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [restock, setRestock] = useState(true)
  const receive = useMutation(orpc.admin.orders.receiveReturn.mutationOptions())
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setRestock(true)
      }}
    >
      <DialogTrigger render={<Button size="sm" className={TAP} />}>Receive</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Items received?</DialogTitle>
          <DialogDescription>Confirm the parcel is back at the shop. Refund or exchange it next.</DialogDescription>
        </DialogHeader>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={restock}
            onChange={(e) => setRestock(e.target.checked)}
            className="size-4 cursor-pointer accent-primary"
          />
          Put the items back into stock
        </label>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button
            className={TAP}
            disabled={receive.isPending}
            onClick={async () => {
              const done = await run(
                receive.mutateAsync({ id: order.id, returnId: ret.id, restock }),
                restock ? 'Return received and restocked' : 'Return received',
              )
              if (done) setOpen(false)
            }}
          >
            Mark received
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type Replacement = { variantId: string; label: string; quantity: number }

function ResolveReturnButton({ order, ret }: { order: Order; ret: OrderReturn }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'refund' | 'exchange'>('refund')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [items, setItems] = useState<Replacement[]>([])
  const resolve = useMutation(orpc.admin.orders.resolveReturn.mutationOptions())
  const cents = amount.trim() ? toMinor(amount, order.currency) : undefined
  const amountInvalid = cents !== undefined && (cents === null || Number.isNaN(cents) || cents < 0)
  const ready =
    mode === 'refund' ? !amountInvalid : items.length > 0 && items.every((i) => i.quantity >= 1 && i.quantity <= 999)

  const submit = async () => {
    if (!ready) return
    const resolution =
      mode === 'refund'
        ? {
            resolution: 'refund' as const,
            ...(typeof cents === 'number' ? { amountCents: cents } : {}),
            note: note.trim() || undefined,
          }
        : {
            resolution: 'exchange' as const,
            items: items.map(({ variantId, quantity }) => ({ variantId, quantity })),
            note: note.trim() || undefined,
          }
    const done = await run(
      resolve.mutateAsync({ id: order.id, returnId: ret.id, resolution }),
      mode === 'refund' ? 'Return refunded' : 'Exchange order created',
    )
    if (done) setOpen(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setMode('refund')
          setAmount('')
          setNote('')
          setItems([])
        }
      }}
    >
      <DialogTrigger render={<Button size="sm" className={TAP} />}>Refund or exchange</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Resolve the return</DialogTitle>
          <DialogDescription>
            Give the money back, or send replacement items in a new order paid by the returned items&apos; value.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Resolution">
            {(['refund', 'exchange'] as const).map((m) => (
              <Button
                key={m}
                role="radio"
                aria-checked={mode === m}
                variant={mode === m ? 'secondary' : 'outline'}
                className={TAP}
                onClick={() => setMode(m)}
              >
                {m === 'refund' ? 'Refund' : 'Exchange'}
              </Button>
            ))}
          </div>
          {mode === 'refund' ? (
            <Field>
              <FieldLabel htmlFor={`resolve-amount-${ret.id}`}>Amount ({order.currency}, optional)</FieldLabel>
              <Input
                id={`resolve-amount-${ret.id}`}
                inputMode="decimal"
                value={amount}
                placeholder="Value of the returned items"
                className={TAP}
                aria-invalid={amountInvalid || undefined}
                onChange={(e) => setAmount(e.target.value)}
              />
              <p className="text-sm text-muted-foreground">
                Leave empty to refund what the returned items are worth.
                {(order.paymentGateway ?? 'manual') !== 'manual'
                  ? ' For orders paid through a payments app, this records the refund but does not send it: use Refund for that.'
                  : ''}
              </p>
            </Field>
          ) : (
            <div className="space-y-3">
              <ProductPicker
                currency={order.currency}
                onPick={(product, variant) =>
                  setItems((all) => {
                    const existing = all.find((i) => i.variantId === variant.id)
                    if (existing) return all.map((i) => (i === existing ? { ...i, quantity: i.quantity + 1 } : i))
                    const label = product.options.length ? `${product.title} (${variant.title})` : product.title
                    return [...all, { variantId: variant.id, label, quantity: 1 }]
                  })
                }
              />
              {items.length > 0 && (
                <ul className="divide-y rounded-lg border">
                  {items.map((item) => (
                    <li key={item.variantId} className="flex items-center gap-2 p-2 text-sm">
                      <span className="min-w-0 flex-1 break-words">{item.label}</span>
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={999}
                        aria-label={`Quantity of ${item.label}`}
                        className={`w-20 tabular-nums ${TAP}`}
                        value={Number.isNaN(item.quantity) ? '' : item.quantity}
                        onChange={(e) =>
                          setItems((all) =>
                            all.map((i) => (i === item ? { ...i, quantity: e.target.valueAsNumber } : i)),
                          )
                        }
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="max-sm:size-10"
                        aria-label={`Remove ${item.label}`}
                        onClick={() => setItems((all) => all.filter((i) => i !== item))}
                      >
                        <Trash2Icon />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <Field>
            <FieldLabel htmlFor={`resolve-note-${ret.id}`}>Note (optional)</FieldLabel>
            <Textarea
              id={`resolve-note-${ret.id}`}
              value={note}
              maxLength={1000}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button className={TAP} disabled={resolve.isPending || !ready} onClick={() => void submit()}>
            {mode === 'refund'
              ? typeof cents === 'number' && !amountInvalid
                ? `Refund ${formatMoney(cents, order.currency)}`
                : 'Refund'
              : 'Create exchange'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
