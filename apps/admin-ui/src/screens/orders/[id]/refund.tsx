// Refund items (with or without putting them back into stock) or just an amount
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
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
import { orderName } from '@/lib/format'
import { formatMinorInput, formatMoney, toMinor } from '@/lib/money'
import { orpc } from '@/lib/orpc'
import { TAP, WIDE_DIALOG, refundableCents, refundableUnits, toShip, type Order } from './lifecycle'
import { QuantityLines } from './shipping'
import { useOrderAction } from './use-order-action'

/** Shown while there is money to give back or an item that could still leave the order */
export function canRefund(order: Order) {
  if (refundableCents(order) > 0) return true
  return !order.cancelledAt && order.items.some((i) => refundableUnits(i) > 0)
}

export function RefundButton({ order }: { order: Order }) {
  const run = useOrderAction()
  const refund = useMutation(orpc.admin.orders.refund.mutationOptions())
  const money = (cents: number) => formatMoney(cents, order.currency)
  const refundable = refundableCents(order)
  // A cancelled order only gives money back; its items are already off it
  const lines = order.cancelledAt ? [] : order.items.filter((i) => refundableUnits(i) > 0)

  const [open, setOpen] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [restock, setRestock] = useState<Record<string, boolean>>({})
  const [custom, setCustom] = useState(false)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')

  const chosen = Object.entries(quantities).filter(([, q]) => q > 0)
  const cents = custom || chosen.length === 0 ? toMinor(amount, order.currency) : undefined
  // With items the amount may be 0 (the items leave the order, no money back); alone it must be above 0
  const amountInvalid =
    cents !== undefined &&
    (cents === null || Number.isNaN(cents) || cents < 0 || cents > refundable || (chosen.length === 0 && cents === 0))
  const invalid = amountInvalid || (chosen.length === 0 && cents === undefined)
  const manual = (order.paymentGateway ?? 'manual') === 'manual'

  const reset = () => {
    setQuantities({})
    // Units that never shipped are still on the shelf: putting them back is the usual choice
    setRestock(Object.fromEntries(lines.map((i) => [i.id, true])))
    setCustom(false)
    setAmount(lines.length ? '' : formatMinorInput(refundable, order.currency))
    setNote('')
  }

  const submit = async () => {
    if (invalid) return
    const done = await run(
      refund.mutateAsync({
        id: order.id,
        ...(cents !== undefined && cents !== null ? { amountCents: cents } : {}),
        ...(chosen.length
          ? {
              lines: chosen.map(([orderItemId, quantity]) => ({
                orderItemId,
                quantity,
                restock: restock[orderItemId] ?? false,
              })),
            }
          : {}),
        note: note.trim() || undefined,
      }),
      cents ? `Refunded ${money(cents)}` : 'Refund recorded',
    )
    if (done) setOpen(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) reset()
      }}
    >
      <DialogTrigger render={<Button variant="outline" className={TAP} />}>Refund</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Refund {orderName(order.orderNumber)}</DialogTitle>
          <DialogDescription>
            {manual
              ? 'The refund is recorded here. Send the money back to the customer the way they paid.'
              : `The refund is sent to ${order.paymentMethodName ?? order.paymentGateway}; the order shows it once it confirms.`}{' '}
            Unshipped items you refund are cancelled.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          {lines.length > 0 && (
            <QuantityLines
              order={order}
              idPrefix="refund"
              rows={lines.map((i) => ({
                itemId: i.id,
                max: refundableUnits(i),
                hint: `${refundableUnits(i)} refundable${toShip(i) > 0 ? ` · ${toShip(i)} not shipped` : ''}`,
              }))}
              values={quantities}
              onChange={(itemId, quantity) => setQuantities((q) => ({ ...q, [itemId]: quantity }))}
              extra={(itemId) => (
                <label className="flex min-h-10 items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={restock[itemId] ?? false}
                    onChange={(e) => setRestock((r) => ({ ...r, [itemId]: e.target.checked }))}
                    className="size-4 cursor-pointer accent-primary"
                  />
                  Restock
                </label>
              )}
            />
          )}
          {lines.length > 0 && chosen.length > 0 && (
            <label className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={custom}
                onChange={(e) => {
                  setCustom(e.target.checked)
                  if (e.target.checked && !amount) setAmount(formatMinorInput(0, order.currency))
                }}
                className="size-4 cursor-pointer accent-primary"
              />
              Refund a different amount than the items are worth
            </label>
          )}
          {(custom || chosen.length === 0) && (
            <Field>
              <FieldLabel htmlFor="refund-amount">Amount ({order.currency})</FieldLabel>
              <Input
                id="refund-amount"
                inputMode="decimal"
                value={amount}
                className={TAP}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={amountInvalid || undefined}
              />
              <p className="text-sm text-muted-foreground">
                Up to {money(refundable)} can be refunded.
                {chosen.length > 0 ? ' 0 takes the items off the order without money back.' : ''}
              </p>
            </Field>
          )}
          {chosen.length > 0 && !custom && (
            <p className="text-sm text-muted-foreground">
              The refund is the value of the chosen items (after discounts, with tax), at most {money(refundable)}.
            </p>
          )}
          <Field>
            <FieldLabel htmlFor="refund-note">Note (optional)</FieldLabel>
            <Textarea id="refund-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button className={TAP} disabled={refund.isPending || invalid} onClick={() => void submit()}>
            {refund.isPending ? 'Refunding…' : cents ? `Refund ${money(cents)}` : 'Refund'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
