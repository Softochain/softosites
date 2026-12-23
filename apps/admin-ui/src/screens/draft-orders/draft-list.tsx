import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FileTextIcon, PlusIcon } from 'lucide-react'
import { DRAFT_ORDER_STATUSES } from '@shopnex/orders/schema'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { useListParams } from '@/components/admin/list-params'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'

type Draft = Outputs['admin']['draftOrders']['list']['items'][number]
type DraftStatus = (typeof DRAFT_ORDER_STATUSES)[number]

const STATUS: Record<DraftStatus, { label: string; variant: 'secondary' | 'outline' | 'default' }> = {
  open: { label: 'Open', variant: 'outline' },
  invoice_sent: { label: 'Invoice sent', variant: 'secondary' },
  completed: { label: 'Completed', variant: 'default' },
}

export function DraftStatusBadge({ status }: { status: DraftStatus }) {
  const s = STATUS[status]
  return <Badge variant={s.variant}>{s.label}</Badge>
}

const col = columnHelper<Draft>()
const columns = [
  col.accessor('createdAt', {
    header: 'Created',
    cell: (c) => formatDate(c.getValue()),
    meta: { className: 'tabular-nums' },
  }),
  col.accessor('email', {
    header: 'Customer',
    cell: ({ row: { original: d } }) => d.name || d.email || d.phone || <span className="text-muted-foreground">No customer</span>,
  }),
  col.accessor('lines', {
    header: 'Items',
    cell: (c) => {
      const units = c.getValue().reduce((n, l) => n + l.quantity, 0)
      return `${units} ${units === 1 ? 'item' : 'items'}`
    },
    meta: { className: 'tabular-nums' },
  }),
  col.accessor('cod', {
    header: 'Payment',
    cell: (c) => (c.getValue() ? 'Cash on delivery' : 'Prepaid'),
  }),
  col.accessor('status', {
    header: 'Status',
    cell: (c) => <DraftStatusBadge status={c.getValue()} />,
  }),
]

const VIEWS: { key: '' | DraftStatus; label: string; empty: string }[] = [
  { key: '', label: 'All', empty: 'No draft orders yet.' },
  { key: 'open', label: 'Open', empty: 'No open drafts.' },
  { key: 'invoice_sent', label: 'Invoice sent', empty: 'No invoices waiting for the buyer.' },
  { key: 'completed', label: 'Completed', empty: 'No completed drafts.' },
]

export function DraftList() {
  const { page, pageSize, range, setPage, filter, setFilter } = useListParams()
  const view = VIEWS.find((v) => v.key === filter('status')) ?? VIEWS[0]!
  const { data, error, isPending } = useQuery({
    ...orpc.admin.draftOrders.list.queryOptions({ input: { ...range, status: view.key || undefined } }),
    placeholderData: keepPreviousData,
  })

  return (
    <div className="space-y-4">
      <PageHeader
        title="Draft orders"
        actions={
          <Button render={<Link to="/admin/draft-orders/new" />}>
            <PlusIcon /> Create draft
          </Button>
        }
      />
      <div className="flex flex-wrap gap-1" role="group" aria-label="Draft views">
        {VIEWS.map((v) => (
          <Button
            key={v.key || 'all'}
            size="sm"
            variant={v === view ? 'secondary' : 'ghost'}
            aria-pressed={v === view}
            className="max-sm:h-10"
            onClick={() => setFilter('status', v.key)}
          >
            {v.label}
          </Button>
        ))}
      </div>
      <DataTable
        columns={columns}
        data={data?.items}
        getRowId={(d) => d.id}
        rowLink={(d) => ({ to: '/admin/draft-orders/$id', params: { id: d.id } })}
        selectable={false}
        isPending={isPending}
        error={error}
        empty={view.empty}
        blank={
          view.key ? undefined : (
            <EmptyState icon={FileTextIcon} title="Build an order for a customer">
              Add products, send the buyer an invoice link to confirm, or complete it yourself.
            </EmptyState>
          )
        }
        pagination={{ page, pageSize, total: data?.total, onPageChange: setPage }}
      />
    </div>
  )
}
