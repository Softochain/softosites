// SoftoChain: bKash Personal (Send Money). What the buyer entered at checkout (their number and the TrxID), for staff to
// check in their bKash app. Verify marks the order paid (the paid email goes out); reject leaves it unpaid.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { formatDate } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'
import { TAP } from './lifecycle'
import { useOrderAction } from './use-order-action'

type Order = Outputs['admin']['orders']['get']

const STATUS: Record<string, { label: string; variant: 'outline' | 'secondary' | 'destructive' }> = {
  pending: { label: 'Pending verification', variant: 'outline' },
  verified: { label: 'Verified', variant: 'secondary' },
  rejected: { label: 'Rejected', variant: 'destructive' },
}

export function WalletPaymentCard({ order }: { order: Order }) {
  const queryClient = useQueryClient()
  const run = useOrderAction()
  const { data: proof } = useQuery(orpc.admin.orders.walletPayment.queryOptions({ input: { id: order.id } }))
  const verify = useMutation(orpc.admin.orders.verifyWalletPayment.mutationOptions())
  const reject = useMutation(orpc.admin.orders.rejectWalletPayment.mutationOptions())
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  if (!proof) return null
  const status = STATUS[proof.status] ?? STATUS.pending!
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.orders.walletPayment.key() })
  const busy = verify.isPending || reject.isPending
  return (
    <Card data-testid="wallet-payment">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          bKash Personal payment
          <Badge variant={status.variant}>{status.label}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">TrxID</dt>
          <dd className="font-mono font-semibold break-all" data-testid="wallet-trx">
            {proof.trxId}
          </dd>
          <dt className="text-muted-foreground">Sent from</dt>
          <dd className="font-mono">{proof.senderNumber}</dd>
          <dt className="text-muted-foreground">Sent to</dt>
          <dd className="font-mono">{proof.walletNumber}</dd>
          <dt className="text-muted-foreground">Amount</dt>
          <dd>{formatMoney(proof.amountCents, proof.currency)}</dd>
          {proof.reviewedAt && (
            <>
              <dt className="text-muted-foreground">Reviewed</dt>
              <dd>
                {formatDate(proof.reviewedAt)}
                {proof.reviewedBy ? ` · ${proof.reviewedBy}` : ''}
              </dd>
            </>
          )}
          {proof.rejectReason && (
            <>
              <dt className="text-muted-foreground">Reason</dt>
              <dd>{proof.rejectReason}</dd>
            </>
          )}
        </dl>
        {proof.status === 'pending' && (
          <>
            <p className="text-muted-foreground">
              Check your bKash app for a Send Money of this amount with this TrxID before verifying.
            </p>
            {rejecting ? (
              <div className="space-y-2">
                <Input
                  aria-label="Reason (optional)"
                  placeholder="Reason (optional)"
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="destructive"
                    className={TAP}
                    disabled={busy}
                    onClick={async () => {
                      if (await run(reject.mutateAsync({ id: order.id, reason: reason || undefined }), 'Payment rejected')) {
                        setRejecting(false)
                        await refresh()
                      }
                    }}
                  >
                    Confirm reject
                  </Button>
                  <Button variant="ghost" className={TAP} onClick={() => setRejecting(false)}>
                    Back
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  className={TAP}
                  disabled={busy}
                  onClick={async () => {
                    if (await run(verify.mutateAsync({ id: order.id }), 'Payment verified, order marked as paid'))
                      await refresh()
                  }}
                >
                  Verify payment
                </Button>
                <Button variant="outline" className={TAP} disabled={busy} onClick={() => setRejecting(true)}>
                  Reject
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
