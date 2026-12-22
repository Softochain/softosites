// The order's own bookkeeping: timeline with staff notes, tags, and the fraud / cash-on-delivery risk
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PencilIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { RISK_LEVELS, type OrderEventKind, type RiskLevel } from '@shopnex/orders/schema'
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
import { formatDateTime } from '@/lib/format'
import { orpc } from '@/lib/orpc'
import { TAP, WIDE_DIALOG, type Order } from './lifecycle'
import { useOrderAction } from './use-order-action'

const eventLabel: Record<OrderEventKind, string> = {
  note: 'Note',
  edited: 'Edited',
  paid: 'Payment',
  fulfilled: 'Shipped',
  delivered: 'Delivered',
  returned: 'Came back',
  cancelled: 'Cancelled',
  refunded: 'Refund',
  return: 'Return',
  tags: 'Tags',
  risk: 'Risk',
}

const riskLabel: Record<RiskLevel, string> = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' }
const riskVariant: Record<RiskLevel, 'secondary' | 'outline' | 'destructive'> = {
  low: 'secondary',
  medium: 'outline',
  high: 'destructive',
}

/** Risk level and COD, shown next to the order's status */
export function RiskBadges({ order }: { order: Pick<Order, 'riskLevel' | 'cod'> }) {
  if (!order.riskLevel && !order.cod) return null
  return (
    <span className="inline-flex flex-wrap gap-1">
      {order.riskLevel && (
        <Badge
          variant={riskVariant[order.riskLevel]}
          className={order.riskLevel === 'medium' ? 'border-amber-500/50 text-amber-700 dark:text-amber-400' : undefined}
        >
          {riskLabel[order.riskLevel]}
        </Badge>
      )}
      {order.cod && <Badge variant="outline">COD</Badge>}
    </span>
  )
}

export function TimelineCard({ order }: { order: Order }) {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState('')
  const addNote = useMutation(orpc.admin.orders.addNote.mutationOptions())
  // Stored oldest first; the newest is what staff look for
  const events = [...order.events].reverse()

  const submit = async () => {
    const text = message.trim()
    if (!text) return
    try {
      const saved = await addNote.mutateAsync({ id: order.id, message: text })
      queryClient.setQueryData(orpc.admin.orders.get.queryKey({ input: { id: order.id } }), saved)
      setMessage('')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not add the note')
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Timeline</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label htmlFor="order-note" className="sr-only">
            Add a note
          </label>
          <Textarea
            id="order-note"
            placeholder="Add a note for your team…"
            value={message}
            maxLength={5000}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <div className="flex justify-end">
            <Button type="submit" variant="outline" className={TAP} disabled={!message.trim() || addNote.isPending}>
              {addNote.isPending ? 'Adding…' : 'Add note'}
            </Button>
          </div>
        </form>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing has happened on this order yet.</p>
        ) : (
          <ol className="relative space-y-4 border-l pl-4">
            {events.map((event) => (
              <li key={event.id} className="relative text-sm">
                <span
                  aria-hidden
                  className={`absolute top-1.5 -left-[1.3rem] size-2 rounded-full ${event.kind === 'note' ? 'bg-primary' : 'bg-muted-foreground/40'}`}
                />
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="font-medium">{eventLabel[event.kind] ?? event.kind}</span>
                  <time dateTime={new Date(event.createdAt).toISOString()} className="text-xs text-muted-foreground">
                    {formatDateTime(event.createdAt)}
                  </time>
                </div>
                <p className="break-words whitespace-pre-wrap">{event.message}</p>
                {event.author && <p className="text-xs text-muted-foreground">by {event.author}</p>}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}

export function TagsCard({ order }: { order: Order }) {
  const run = useOrderAction()
  const [text, setText] = useState('')
  const setTags = useMutation(orpc.admin.orders.setTags.mutationOptions())
  const save = (tags: string[], success: string) => run(setTags.mutateAsync({ id: order.id, tags }), success)

  const add = async () => {
    // "a, b" adds both
    const next = text
      .split(',')
      .map((t) => t.trim().slice(0, 40))
      .filter((t) => t && !order.tags.includes(t))
    if (!next.length) return setText('')
    if (await save([...order.tags, ...new Set(next)], next.length === 1 ? 'Tag added' : 'Tags added')) setText('')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tags</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {order.tags.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Tags">
            {order.tags.map((tag) => (
              <li key={tag}>
                <span className="inline-flex items-center gap-0.5 rounded-full bg-secondary py-0.5 pr-0.5 pl-2.5 text-sm">
                  {tag}
                  <button
                    type="button"
                    aria-label={`Remove tag ${tag}`}
                    disabled={setTags.isPending}
                    onClick={() =>
                      save(
                        order.tags.filter((t) => t !== tag),
                        'Tag removed',
                      )
                    }
                    className="inline-flex size-7 items-center justify-center rounded-full hover:bg-muted disabled:opacity-50 max-sm:size-9"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <Input
            aria-label="New tag"
            placeholder="Add tags, e.g. vip, wholesale"
            value={text}
            maxLength={200}
            autoComplete="off"
            className={TAP}
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" variant="outline" className={TAP} disabled={!text.trim() || setTags.isPending}>
            Add
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}

export function RiskCard({ order }: { order: Order }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Risk</CardTitle>
        <CardAction>
          <RiskDialog order={order} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {order.riskLevel ? <RiskBadges order={{ riskLevel: order.riskLevel, cod: false }} /> : 'Not assessed'}
          <span className="text-muted-foreground">·</span>
          <span>{order.cod ? 'Cash on delivery' : 'Prepaid'}</span>
        </div>
        {order.riskReasons.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
            {order.riskReasons.map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function RiskDialog({ order }: { order: Order }) {
  const run = useOrderAction()
  const [open, setOpen] = useState(false)
  const [level, setLevel] = useState<RiskLevel | ''>(order.riskLevel ?? '')
  const [reasons, setReasons] = useState(order.riskReasons.join('\n'))
  const [cod, setCod] = useState(order.cod)
  const setRisk = useMutation(orpc.admin.orders.setRisk.mutationOptions())

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setLevel(order.riskLevel ?? '')
          setReasons(order.riskReasons.join('\n'))
          setCod(order.cod)
        }
      }}
    >
      <DialogTrigger render={<Button variant="ghost" size="icon" className="max-sm:size-10" aria-label="Edit risk" />}>
        <PencilIcon />
      </DialogTrigger>
      <DialogContent className={WIDE_DIALOG}>
        <DialogHeader>
          <DialogTitle>Risk and payment</DialogTitle>
          <DialogDescription>Overrides what the risk check found. The change shows in the timeline.</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="risk-level">Risk level</FieldLabel>
            <select
              id="risk-level"
              value={level}
              onChange={(e) => setLevel(e.target.value as RiskLevel | '')}
              className="h-10 rounded-md border bg-background px-2 text-sm sm:h-8"
            >
              <option value="">Not assessed</option>
              {RISK_LEVELS.map((r) => (
                <option key={r} value={r}>
                  {riskLabel[r]}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="risk-reasons">Reasons (one per line)</FieldLabel>
            <Textarea id="risk-reasons" value={reasons} onChange={(e) => setReasons(e.target.value)} />
          </Field>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={cod}
              onChange={(e) => setCod(e.target.checked)}
              className="size-4 cursor-pointer accent-primary"
            />
            Cash on delivery
          </label>
        </FieldGroup>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" className={TAP} />}>Close</DialogClose>
          <Button
            className={TAP}
            disabled={setRisk.isPending}
            onClick={async () => {
              const riskReasons = reasons
                .split('\n')
                .map((r) => r.trim().slice(0, 300))
                .filter(Boolean)
                .slice(0, 20)
              const saved = await run(
                setRisk.mutateAsync({ id: order.id, riskLevel: level || null, riskReasons, cod }),
                'Risk updated',
              )
              if (saved) setOpen(false)
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
