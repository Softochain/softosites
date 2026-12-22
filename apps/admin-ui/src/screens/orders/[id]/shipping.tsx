// Shipping an order in one or more parcels, and what happened to each parcel (delivered, or back undelivered: RTO)
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { fulfillOrderInput } from '@shopnex/orders/contract'
import { FormError, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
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
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { formatDate, orderName } from '@/lib/format'
import { orpc } from '@/lib/orpc'
import { TAP, WIDE_DIALOG, clampQty, itemLabel, toShip, type Order } from './lifecycle'
import { useOrderAction } from './use-order-action'

type Shipment = Order['fulfillments'][number]

/** One row per line, with a quantity input from 0 to `max` */
export function QuantityLines({
  order,
  rows,
  values,
  onChange,
  idPrefix,
  extra,
}: {
  order: Order
  rows: { itemId: string; max: number; hint?: string }[]
  values: Record<string, number>
  onChange: (itemId: string, quantity: number) => void
  idPrefix: string
  /** Something more for a row (a restock checkbox) */
  extra?: (itemId: string) => ReactNode
}) {
  return (
    <ul className="divide-y rounded-lg border">
      {rows.map(({ itemId, max, hint }) => {
        const item = order.items.find((i) => i.id === itemId)!
        const id = `${idPrefix}-${itemId}`
        return (
          <li key={itemId} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
            <label htmlFor={id} className="min-w-0 flex-1 text-sm">
              <span className="block font-medium break-words">{itemLabel(item)}</span>
              <span className="block text-xs text-muted-foreground">{hint ?? `Up to ${max}`}</span>
            </label>
            <div className="flex items-center gap-3">
              {extra?.(itemId)}
              <Input
                id={id}
                type="number"
                inputMode="numeric"
                min={0}
                max={max}
                className={`w-20 tabular-nums ${TAP}`}
                value={values[itemId] ?? 0}
                onChange={(e) => onChange(itemId, clampQty(e.target.valueAsNumber, max))}
              />
              <span className="text-sm text-muted-foreground tabular-nums">/ {max}</span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function FulfillButton({ order }: { order: Order }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const shippable = order.items.filter((i) => toShip(i) > 0)
  const all = () => Object.fromEntries(shippable.map((i) => [i.id, toShip(i)]))
  const [quantities, setQuantities] = useState<Record<string, number>>(all)
  const form = useZodForm(fulfillOrderInput, {
    defaultValues: { trackingCompany: '', trackingNumber: '', trackingUrl: '' },
  })
  const fulfill = useMutation(orpc.admin.orders.fulfill.mutationOptions())
  const units = Object.values(quantities).reduce((sum, q) => sum + q, 0)
  const everything = shippable.every((i) => quantities[i.id] === toShip(i))

  const onSubmit = form.handleSubmit(async (values) => {
    if (units === 0) return
    try {
      const lines = Object.entries(quantities)
        .filter(([, quantity]) => quantity > 0)
        .map(([orderItemId, quantity]) => ({ orderItemId, quantity }))
      await fulfill.mutateAsync({ id: order.id, ...values, lines })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.orders.key() })
      toast.success(everything ? 'Items fulfilled' : `${units} item${units === 1 ? '' : 's'} fulfilled`)
      setOpen(false)
    } catch (error) {
      setServerError(form, error)
    }
  })

  if (!shippable.length) return null
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuantities(all())
          form.reset()
        }
      }}
    >
      <DialogTrigger render={<Button className={TAP} />}>Fulfill items</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Fulfill {orderName(order.orderNumber)}</DialogTitle>
          <DialogDescription>
            Choose what goes in this parcel; the rest can ship later.
            {order.financialStatus === 'pending' && !order.cod ? ' The order is not paid yet.' : ''} Tracking is
            optional.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <QuantityLines
              order={order}
              idPrefix="ship"
              rows={shippable.map((i) => ({ itemId: i.id, max: toShip(i), hint: `${toShip(i)} still to ship` }))}
              values={quantities}
              onChange={(itemId, quantity) => setQuantities((q) => ({ ...q, [itemId]: quantity }))}
            />
            <TextField control={form.control} name="trackingNumber" label="Tracking number" autoComplete="off" />
            <TextField
              control={form.control}
              name="trackingCompany"
              label="Shipping carrier"
              placeholder="Pathao, Steadfast, RedX…"
              autoComplete="off"
            />
            <TextField control={form.control} name="trackingUrl" label="Tracking URL" type="url" autoComplete="off" />
            <FormError form={form} />
            <Field orientation="horizontal" className="justify-end">
              <Button type="submit" className={TAP} disabled={form.formState.isSubmitting || units === 0}>
                {form.formState.isSubmitting
                  ? 'Fulfilling…'
                  : units === 0
                    ? 'Choose items'
                    : `Fulfill ${units} item${units === 1 ? '' : 's'}`}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ShipmentsCard({ order }: { order: Order }) {
  const shipments = order.fulfillments
  if (!shipments.length) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Shipments</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {shipments.map((f, i) => (
            <ShipmentRow key={f.id} order={order} shipment={f} index={i + 1} />
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function ShipmentRow({ order, shipment: f, index }: { order: Order; shipment: Shipment; index: number }) {
  const run = useOrderAction()
  const markDelivered = useMutation(orpc.admin.orders.markDelivered.mutationOptions())
  const open = f.status === 'success' && !f.deliveredAt && !f.returnedAt && !order.cancelledAt

  return (
    <li className="space-y-2 py-3 text-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Parcel {index}</span>
        <span className="text-muted-foreground">Shipped {formatDate(f.createdAt)}</span>
        {f.status === 'cancelled' ? (
          <Badge variant="outline">Cancelled</Badge>
        ) : f.returnedAt ? (
          <Badge variant="destructive">Returned {formatDate(f.returnedAt)}</Badge>
        ) : f.deliveredAt ? (
          <Badge variant="secondary">Delivered {formatDate(f.deliveredAt)}</Badge>
        ) : (
          <Badge variant="outline">In transit</Badge>
        )}
      </div>
      {f.lines.length > 0 && (
        <ul className="text-muted-foreground">
          {f.lines.map((line) => {
            const item = order.items.find((it) => it.id === line.orderItemId)
            return (
              <li key={line.orderItemId}>
                {line.quantity} × {item ? itemLabel(item) : 'Removed item'}
              </li>
            )
          })}
        </ul>
      )}
      {(f.trackingNumber || f.trackingCompany) && (
        <div className="text-muted-foreground">
          {[f.trackingCompany, f.trackingNumber].filter(Boolean).join(' · ')}
          {f.trackingUrl && (
            <>
              {' · '}
              <a href={f.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline">
                Track
              </a>
            </>
          )}
        </div>
      )}
      {open && (
        <div className="flex flex-wrap gap-2">
          {/* Tells the customer (the "Order delivered" email) once the parcel reached them */}
          <Button
            variant="outline"
            size="sm"
            className={TAP}
            disabled={markDelivered.isPending}
            onClick={() =>
              run(markDelivered.mutateAsync({ id: order.id, fulfillmentId: f.id }), `Parcel ${index} marked as delivered`)
            }
          >
            Mark delivered
          </Button>
          <MarkReturnedButton order={order} shipment={f} index={index} />
        </div>
      )}
    </li>
  )
}

function MarkReturnedButton({ order, shipment, index }: { order: Order; shipment: Shipment; index: number }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [restock, setRestock] = useState(true)
  const [reason, setReason] = useState('')
  const markReturned = useMutation(orpc.admin.orders.markReturned.mutationOptions())

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setRestock(true)
          setReason('')
        }
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="sm" className={TAP} />}>Mark returned (RTO)</DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Parcel {index} came back?</DialogTitle>
          <DialogDescription>
            For a parcel the courier could not deliver. Its items count as not shipped again. For a parcel the customer
            sends back after delivery, create a return instead.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`rto-reason-${shipment.id}`}>Reason (optional)</FieldLabel>
            <Input
              id={`rto-reason-${shipment.id}`}
              value={reason}
              maxLength={500}
              placeholder="Customer refused, unreachable…"
              className={TAP}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={restock}
              onChange={(e) => setRestock(e.target.checked)}
              className="size-4 cursor-pointer accent-primary"
            />
            Put the items back into stock
          </label>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button
            variant="destructive"
            className={TAP}
            disabled={markReturned.isPending}
            onClick={async () => {
              const done = await run(
                markReturned.mutateAsync({
                  id: order.id,
                  fulfillmentId: shipment.id,
                  restock,
                  reason: reason.trim() || undefined,
                }),
                `Parcel ${index} marked as returned`,
              )
              if (done) setOpen(false)
            }}
          >
            Mark returned
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
