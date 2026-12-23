// Shopify "Edit order": change quantities, add items, replace shipping. The server works the totals out again.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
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
import { orderName } from '@/lib/format'
import { formatMinorInput, formatMoney, toMinor } from '@/lib/money'
import { orpc } from '@/lib/orpc'
import { ProductPicker } from '../new/new-order'
import { TAP, WIDE_DIALOG, editFloor, itemLabel, type Order } from './lifecycle'

type Added = { variantId: string; label: string; priceCents: number; quantity: number }
type Totals = Pick<Order, 'subtotalCents' | 'shippingCents' | 'discountCents' | 'taxCents' | 'totalCents'>

export function EditOrderButton({ order }: { order: Order }) {
  const queryClient = useQueryClient()
  const edit = useMutation(orpc.admin.orders.edit.mutationOptions())
  const money = (cents: number) => formatMoney(cents, order.currency)
  const shippingLine = order.shippingLines[0]

  const [open, setOpen] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [added, setAdded] = useState<Added[]>([])
  const [changeShipping, setChangeShipping] = useState(false)
  const [shippingTitle, setShippingTitle] = useState('')
  const [shippingPrice, setShippingPrice] = useState('')
  const [restock, setRestock] = useState(true)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  // After saving: the totals before and after, until the dialog is closed
  const [result, setResult] = useState<{ before: Totals; after: Totals } | null>(null)

  const reset = () => {
    setQuantities(Object.fromEntries(order.items.map((i) => [i.id, i.quantity])))
    setAdded([])
    setChangeShipping(false)
    setShippingTitle(shippingLine?.title ?? 'Shipping')
    setShippingPrice(formatMinorInput(order.shippingCents, order.currency))
    setRestock(true)
    setReason('')
    setError(null)
    setResult(null)
  }

  const changed = order.items.filter((i) => quantities[i.id] !== undefined && quantities[i.id] !== i.quantity)
  const shippingCents = changeShipping ? toMinor(shippingPrice, order.currency) : null
  const shippingInvalid =
    changeShipping &&
    (!shippingTitle.trim() || shippingCents === null || Number.isNaN(shippingCents) || shippingCents < 0)
  const quantityInvalid =
    order.items.some((i) => {
      const q = quantities[i.id]
      return q !== undefined && (!Number.isInteger(q) || q < editFloor(i) || q > 9999)
    }) || added.some((a) => !Number.isInteger(a.quantity) || a.quantity < 1 || a.quantity > 999)
  const nothing = changed.length === 0 && added.length === 0 && !changeShipping
  const reduced = changed.some((i) => quantities[i.id]! < i.quantity)

  const submit = async () => {
    if (nothing || quantityInvalid || shippingInvalid) return
    setError(null)
    const before: Totals = { ...order }
    try {
      const saved = await edit.mutateAsync({
        id: order.id,
        quantities: changed.length
          ? changed.map((i) => ({ orderItemId: i.id, quantity: quantities[i.id]! }))
          : undefined,
        add: added.length ? added.map(({ variantId, quantity }) => ({ variantId, quantity })) : undefined,
        shipping: changeShipping ? { title: shippingTitle.trim(), priceCents: shippingCents! } : undefined,
        restock: reduced ? restock : undefined,
        reason: reason.trim() || undefined,
      })
      queryClient.setQueryData(orpc.admin.orders.get.queryKey({ input: { id: order.id } }), saved)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.orders.list.key() })
      toast.success('Order updated')
      setResult({ before, after: saved })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not edit the order')
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) reset()
      }}
    >
      <DialogTrigger render={<Button variant="outline" className={TAP} />}>Edit order</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Edit {orderName(order.orderNumber)}</DialogTitle>
          <DialogDescription>
            Shipped or refunded units can&apos;t be taken off. The customer is not charged or refunded automatically
            for the difference.
          </DialogDescription>
        </DialogHeader>
        {result ? (
          <>
            <TotalsDiff before={result.before} after={result.after} money={money} />
            <DialogFooter>
              <DialogClose render={<Button className={TAP} />}>Done</DialogClose>
            </DialogFooter>
          </>
        ) : (
          <>
            <FieldGroup>
              <ul className="divide-y rounded-lg border">
                {order.items.map((item) => {
                  const floor = editFloor(item)
                  const id = `edit-qty-${item.id}`
                  return (
                    <li key={item.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                      <label htmlFor={id} className="min-w-0 flex-1 text-sm">
                        <span className="block font-medium break-words">{itemLabel(item)}</span>
                        <span className="block text-xs text-muted-foreground">
                          {money(item.unitPriceCents)} each{floor > 0 ? ` · at least ${floor}` : ''}
                        </span>
                      </label>
                      <Input
                        id={id}
                        type="number"
                        inputMode="numeric"
                        min={floor}
                        max={9999}
                        className={`w-24 tabular-nums ${TAP}`}
                        aria-invalid={
                          quantities[item.id] !== undefined &&
                          (!Number.isInteger(quantities[item.id]) || quantities[item.id]! < floor)
                            ? true
                            : undefined
                        }
                        value={Number.isNaN(quantities[item.id]) ? '' : (quantities[item.id] ?? item.quantity)}
                        onChange={(e) => setQuantities((q) => ({ ...q, [item.id]: e.target.valueAsNumber }))}
                      />
                    </li>
                  )
                })}
                {added.map((line) => (
                  <li key={line.variantId} className="flex items-center gap-2 p-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium break-words">{line.label}</span>
                      <span className="block text-xs text-muted-foreground">New · {money(line.priceCents)} each</span>
                    </span>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={999}
                      aria-label={`Quantity of ${line.label}`}
                      className={`w-20 tabular-nums ${TAP}`}
                      value={Number.isNaN(line.quantity) ? '' : line.quantity}
                      onChange={(e) =>
                        setAdded((all) => all.map((a) => (a === line ? { ...a, quantity: e.target.valueAsNumber } : a)))
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="max-sm:size-10"
                      aria-label={`Remove ${line.label}`}
                      onClick={() => setAdded((all) => all.filter((a) => a !== line))}
                    >
                      <Trash2Icon />
                    </Button>
                  </li>
                ))}
              </ul>
              <Field>
                <FieldLabel>Add items</FieldLabel>
                <ProductPicker
                  currency={order.currency}
                  onPick={(product, variant) =>
                    setAdded((all) => {
                      const existing = all.find((a) => a.variantId === variant.id)
                      if (existing)
                        return all.map((a) => (a === existing ? { ...a, quantity: Math.min(999, a.quantity + 1) } : a))
                      return [
                        ...all,
                        {
                          variantId: variant.id,
                          label: product.options.length ? `${product.title} (${variant.title})` : product.title,
                          priceCents: variant.priceCents,
                          quantity: 1,
                        },
                      ]
                    })
                  }
                />
              </Field>
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={changeShipping}
                  onChange={(e) => setChangeShipping(e.target.checked)}
                  className="size-4 cursor-pointer accent-primary"
                />
                Change shipping (now {shippingLine ? `${shippingLine.title}, ` : ''}
                {money(order.shippingCents)})
              </label>
              {changeShipping && (
                <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
                  <Field>
                    <FieldLabel htmlFor="edit-shipping-title">Shipping name</FieldLabel>
                    <Input
                      id="edit-shipping-title"
                      value={shippingTitle}
                      maxLength={200}
                      className={TAP}
                      onChange={(e) => setShippingTitle(e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="edit-shipping-price">Price ({order.currency})</FieldLabel>
                    <Input
                      id="edit-shipping-price"
                      inputMode="decimal"
                      value={shippingPrice}
                      className={TAP}
                      aria-invalid={shippingInvalid || undefined}
                      onChange={(e) => setShippingPrice(e.target.value)}
                    />
                  </Field>
                </div>
              )}
              {reduced && (
                <label className="flex min-h-10 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={restock}
                    onChange={(e) => setRestock(e.target.checked)}
                    className="size-4 cursor-pointer accent-primary"
                  />
                  Put removed units back into stock
                </label>
              )}
              <Field>
                <FieldLabel htmlFor="edit-reason">Reason (optional)</FieldLabel>
                <Input
                  id="edit-reason"
                  value={reason}
                  maxLength={500}
                  placeholder="Customer asked by phone…"
                  className={TAP}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </FieldGroup>
            <DialogFooter>
              <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
              <Button
                className={TAP}
                disabled={edit.isPending || nothing || quantityInvalid || shippingInvalid}
                onClick={() => void submit()}
              >
                {edit.isPending ? 'Saving…' : 'Save changes'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function TotalsDiff({ before, after, money }: { before: Totals; after: Totals; money: (cents: number) => string }) {
  const rows: [string, keyof Totals][] = [
    ['Subtotal', 'subtotalCents'],
    ['Shipping', 'shippingCents'],
    ['Discount', 'discountCents'],
    ['Tax', 'taxCents'],
    ['Total', 'totalCents'],
  ]
  const difference = after.totalCents - before.totalCents
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">Saved. The new totals:</p>
      <table className="w-full tabular-nums">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="text-left font-normal">
              <span className="sr-only">Line</span>
            </th>
            <th scope="col" className="text-right font-normal">
              Before
            </th>
            <th scope="col" className="text-right font-normal">
              After
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, key]) => (
            <tr key={key} className={key === 'totalCents' ? 'font-semibold' : undefined}>
              <th scope="row" className={`py-0.5 text-left ${key === 'totalCents' ? '' : 'font-normal text-muted-foreground'}`}>
                {label}
              </th>
              <td className="py-0.5 text-right text-muted-foreground">{money(before[key])}</td>
              <td className="py-0.5 text-right">{money(after[key])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {difference !== 0 && (
        <p className="text-muted-foreground">
          {difference > 0
            ? `The customer owes ${money(difference)} more. Collect it, then mark the payment.`
            : `The order is ${money(-difference)} less. Refund the difference if they already paid.`}
        </p>
      )}
    </div>
  )
}
