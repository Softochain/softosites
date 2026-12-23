import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { DownloadIcon, PrinterIcon } from 'lucide-react'
import { Fragment, useState } from 'react'
import { CANCEL_REASONS, type CancelReason } from '@shopnex/orders/schema'
import { AddressLines, PickupPointLines } from '@/components/admin/address'
import { CustomFieldsCard } from '@/components/admin/custom-fields-card'
import { OrderStatusBadges } from '@/components/admin/order-status'
import { ProductThumb } from '@/components/admin/product-thumb'
import { PageHeader } from '@/components/admin/page-header'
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
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDate, orderName } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'
import { useOrderDocuments } from '../documents'
import { EditOrderButton } from './edit-order'
import { TAP, anythingShipped, toShip } from './lifecycle'
import { RiskBadges, RiskCard, TagsCard, TimelineCard } from './order-meta'
import { RefundButton, canRefund } from './refund'
import { ReturnsCard } from './returns'
import { FulfillButton, ShipmentsCard } from './shipping'
import { useOrderAction } from './use-order-action'
import { WalletPaymentCard } from './wallet-payment'

type Order = Outputs['admin']['orders']['get']

const back = { to: '/admin/orders', label: 'Orders' } as const

const reasonLabel: Record<CancelReason, string> = {
  customer: 'Customer changed or canceled order',
  declined: 'Payment declined',
  fraud: 'Fraudulent order',
  inventory: 'Items unavailable',
  staff: 'Staff error',
  other: 'Other',
}

const kindLabel: Record<string, string> = {
  sale: 'Payment',
  authorization: 'Authorization',
  capture: 'Capture',
  refund: 'Refund',
  void: 'Void',
}

export function OrderDetail({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const order = useQuery(orpc.admin.orders.get.queryOptions({ input: { id } }))
  const channels = useQuery(orpc.admin.channels.list.queryOptions())
  const updateFields = useMutation(orpc.admin.orders.update.mutationOptions())

  if (order.isPending) {
    return (
      <div className="space-y-4">
        <PageHeader back={back} title={<Skeleton className="h-8 w-56" />} />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (order.error) return <LoadError error={order.error} noun="Order" back={back} />

  const o = order.data
  const money = (cents: number) => formatMoney(cents, o.currency)
  const paidCents = o.transactions
    .filter((t) => t.status === 'success')
    .reduce(
      (sum, t) =>
        sum + (t.kind === 'sale' || t.kind === 'capture' ? t.amountCents : t.kind === 'refund' ? -t.amountCents : 0),
      0,
    )
  const shippingLine = o.shippingLines[0]

  return (
    <div className="space-y-6">
      <PageHeader
        back={back}
        title={
          <span className="flex flex-wrap items-center gap-3">
            {orderName(o.orderNumber)}
            <OrderStatusBadges order={o} />
            <RiskBadges order={o} />
          </span>
        }
        description={`Placed ${formatDate(o.createdAt)}${o.cancelledAt ? ` · Cancelled ${formatDate(o.cancelledAt)}${o.cancelReason ? ` (${reasonLabel[o.cancelReason].toLowerCase()})` : ''}` : ''}`}
      />
      {/* In the page, not the top bar: a row that wraps keeps every action reachable on a phone */}
      <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Order actions">
        <OrderActions order={o} />
        <DocumentButtons order={o} />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {o.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0 sm:flex-nowrap">
                    <ProductThumb src={item.imageUrl} />
                    <div className="min-w-0 flex-1 text-sm">
                      {item.productId ? (
                        <Link
                          to="/admin/products/$id"
                          params={{ id: item.productId }}
                          className="font-medium hover:underline"
                        >
                          {item.title}
                        </Link>
                      ) : (
                        <span className="font-medium">{item.title}</span>
                      )}
                      <div className="text-xs text-muted-foreground">
                        {[item.variantTitle, item.sku && `SKU ${item.sku}`].filter(Boolean).join(' · ')}
                      </div>
                      <ItemProgress item={item} />
                    </div>
                    <div className="text-sm tabular-nums text-muted-foreground">
                      {money(item.unitPriceCents)} × {item.quantity}
                    </div>
                    <div className="w-24 text-right text-sm tabular-nums">
                      {item.discountCents > 0 ? (
                        <>
                          <div className="text-xs text-muted-foreground line-through">
                            {money(item.unitPriceCents * item.quantity)}
                          </div>
                          {money(item.unitPriceCents * item.quantity - item.discountCents)}
                        </>
                      ) : (
                        money(item.unitPriceCents * item.quantity)
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Payment</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 tabular-nums">
                <dt className="text-muted-foreground">Subtotal</dt>
                <dd className="text-right">{money(o.subtotalCents)}</dd>
                <dt className="text-muted-foreground">Shipping{shippingLine ? ` · ${shippingLine.title}` : ''}</dt>
                <dd className="text-right">
                  {o.shippingCents === 0 && shippingLine ? 'Free' : money(o.shippingCents)}
                </dd>
                {o.discountCents > 0 && (
                  <>
                    <dt className="text-muted-foreground">
                      Discount{o.discountCodes.length ? ` · ${o.discountCodes.join(', ')}` : ''}
                    </dt>
                    <dd className="text-right">−{money(o.discountCents)}</dd>
                  </>
                )}
                {o.taxLines.map((t) => (
                  <Fragment key={t.title}>
                    <dt className="text-muted-foreground">
                      {t.title} {t.ratePercent}%{o.taxesIncluded ? ' (included)' : ''}
                    </dt>
                    <dd className="text-right">{money(t.amountCents)}</dd>
                  </Fragment>
                ))}
                <dt className="font-semibold">Total</dt>
                <dd className="text-right font-semibold">{money(o.totalCents)}</dd>
                <dt className="text-muted-foreground">Paid by customer</dt>
                <dd className="text-right">{money(Math.max(paidCents, 0))}</dd>
              </dl>
              <p className="text-muted-foreground">
                {o.paymentMethodName ? `Payment method: ${o.paymentMethodName}` : 'No payment method chosen'}
                {o.paymentGateway === 'manual' && o.financialStatus === 'pending' && !o.cancelledAt
                  ? ' — mark the order as paid when you receive the money.'
                  : ''}
              </p>
              {o.transactions.length > 0 && (
                <ul className="space-y-1 border-t pt-3">
                  {o.transactions.map((t) => (
                    <li key={t.id} className="flex justify-between gap-4">
                      <span>
                        {kindLabel[t.kind] ?? t.kind} · {t.gateway}
                        {t.status === 'pending' && <span className="text-muted-foreground"> (pending)</span>}
                        {t.status !== 'success' && t.status !== 'pending' && (
                          <span className="text-destructive">
                            {' '}
                            ({t.status}
                            {t.errorMessage ? `: ${t.errorMessage}` : ''})
                          </span>
                        )}
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        {t.kind === 'refund' ? '−' : ''}
                        {money(t.amountCents)} · {formatDate(t.processedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <ShipmentsCard order={o} />
          <ReturnsCard order={o} />
          <TimelineCard order={o} />
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {o.customer ? (
                <Link to="/admin/customers/$id" params={{ id: o.customer.id }} className="font-medium hover:underline">
                  {o.customer.name ?? o.customer.email}
                </Link>
              ) : (
                <p className="text-muted-foreground">Customer record removed</p>
              )}
              {/* Contact details the order was placed with (the customer record may have changed since) */}
              <p className="text-muted-foreground">{o.email}</p>
              {o.phone && <p className="text-muted-foreground">{o.phone}</p>}
            </CardContent>
          </Card>
          <WalletPaymentCard order={o} />
          <TagsCard order={o} />
          <RiskCard order={o} />
          <Card>
            <CardHeader>
              <CardTitle>Sales channel</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {channels.data?.find((c) => c.id === o.channelId)?.name ?? '—'}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Shipping address</CardTitle>
            </CardHeader>
            <CardContent>
              {o.shippingAddress ? (
                <AddressLines address={o.shippingAddress} />
              ) : (
                <p className="text-sm text-muted-foreground">No shipping address</p>
              )}
            </CardContent>
          </Card>
          {shippingLine?.pickupPoint && (
            <Card>
              <CardHeader>
                <CardTitle>Pickup point</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1">
                <PickupPointLines point={shippingLine.pickupPoint} />
                <p className="text-xs text-muted-foreground">
                  {shippingLine.title} · ID {shippingLine.pickupPoint.id}
                </p>
              </CardContent>
            </Card>
          )}
          <CustomFieldsCard
            resource="order"
            values={o.customFields}
            save={async (customFields) => {
              const saved = await updateFields.mutateAsync({ id: o.id, customFields })
              queryClient.setQueryData(orpc.admin.orders.get.queryKey({ input: { id: o.id } }), saved)
              await queryClient.invalidateQueries({ queryKey: orpc.admin.orders.list.key() })
            }}
          />
          {o.note && (
            <Card>
              <CardHeader>
                <CardTitle>Note from customer</CardTitle>
              </CardHeader>
              <CardContent className="whitespace-pre-wrap text-sm">{o.note}</CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}

/** Shipped / refunded counts under a line, once anything happened to it */
function ItemProgress({ item }: { item: Order['items'][number] }) {
  const parts = [
    item.fulfilledQuantity > 0 && `Shipped ${item.fulfilledQuantity} of ${item.quantity - item.cancelledQuantity}`,
    item.fulfilledQuantity === 0 && toShip(item) > 0 && item.fulfilledQuantity + item.refundedQuantity > 0 && 'Not shipped',
    item.refundedQuantity > 0 && `Refunded ${item.refundedQuantity}`,
    item.cancelledQuantity > 0 && `Cancelled ${item.cancelledQuantity}`,
  ].filter(Boolean)
  if (!parts.length) return null
  return <div className="text-xs text-muted-foreground">{parts.join(' · ')}</div>
}

function OrderActions({ order }: { order: Order }) {
  const run = useOrderAction()
  const markAsPaid = useMutation(orpc.admin.orders.markAsPaid.mutationOptions())
  // A cancelled order can still hold money (a payment that arrived late): it is refunded the same way
  if (order.cancelledAt) return canRefund(order) ? <RefundButton order={order} /> : null

  const canPay = order.financialStatus === 'pending' || order.financialStatus === 'partially_paid'
  const canFulfill = order.items.some((i) => toShip(i) > 0)
  return (
    <>
      {canFulfill && <FulfillButton order={order} />}
      {canPay && (
        <Button
          variant={canFulfill ? 'outline' : 'default'}
          className={TAP}
          disabled={markAsPaid.isPending}
          onClick={() => run(markAsPaid.mutateAsync({ id: order.id }), 'Order marked as paid')}
        >
          Mark as paid
        </Button>
      )}
      {canRefund(order) && <RefundButton order={order} />}
      <EditOrderButton order={order} />
      {/* Once anything has shipped, refund the unshipped items or create a return instead */}
      {!anythingShipped(order) && <CancelButton order={order} />}
    </>
  )
}

function DocumentButtons({ order }: { order: Order }) {
  const documents = useOrderDocuments()
  return (
    <>
      <Button
        variant="outline"
        className={TAP}
        disabled={documents.pending}
        onClick={() => void documents.get('invoice', [order.id], 'download')}
      >
        <DownloadIcon /> {documents.pending && documents.kind === 'invoice' ? 'Preparing…' : 'Download invoice'}
      </Button>
      <Button
        variant="outline"
        className={TAP}
        disabled={documents.pending}
        onClick={() => void documents.get('packing_slip', [order.id], 'print')}
      >
        <PrinterIcon /> {documents.pending && documents.kind === 'packing_slip' ? 'Preparing…' : 'Packing slip'}
      </Button>
      <Button
        variant="ghost"
        className={TAP}
        render={<Link to="/admin/orders/$id/invoice" params={{ id: order.id }} target="_blank" />}
      >
        Print view
      </Button>
    </>
  )
}

function CancelButton({ order }: { order: Order }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<CancelReason>('customer')
  const [restock, setRestock] = useState(true)
  const cancel = useMutation(orpc.admin.orders.cancel.mutationOptions())
  const paid = order.financialStatus === 'paid' || order.financialStatus === 'partially_paid'

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" className={TAP} />}>Cancel order</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel {orderName(order.orderNumber)}?</DialogTitle>
          <DialogDescription>
            {!paid
              ? 'The pending payment is voided.'
              : (order.paymentGateway ?? 'manual') !== 'manual'
                ? `The payment is refunded through ${order.paymentMethodName ?? order.paymentGateway}.`
                : 'The payment is recorded as refunded. Send the money back to the customer the way they paid.'}{' '}
            This can&apos;t be undone.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="cancel-reason">Reason</FieldLabel>
            <select
              id="cancel-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value as CancelReason)}
              className="h-10 rounded-md border bg-background px-2 text-sm sm:h-8"
            >
              {CANCEL_REASONS.map((r) => (
                <option key={r} value={r}>
                  {reasonLabel[r]}
                </option>
              ))}
            </select>
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} />
            Restock items
          </label>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Keep order</DialogClose>
          <Button
            variant="destructive"
            disabled={cancel.isPending}
            onClick={async () => {
              if (await run(cancel.mutateAsync({ id: order.id, reason, restock }), 'Order cancelled')) setOpen(false)
            }}
          >
            Cancel order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
