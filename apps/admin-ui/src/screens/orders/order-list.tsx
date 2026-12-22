import { Link } from '@tanstack/react-router'
import { PlusIcon, ShoppingCartIcon, TruckIcon, XIcon } from 'lucide-react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { RISK_LEVELS } from '@shopnex/orders/schema'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { useListParams } from '@/components/admin/list-params'
import { FinancialStatusBadge, FulfillmentStatusBadge } from '@/components/admin/order-status'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { SearchInput } from '@/components/admin/search-input'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatDate, orderName } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { client, orpc, type Inputs, type Outputs } from '@/lib/orpc'
import { ExportOrdersDialog } from './export-orders'
import { useOrderDocuments } from './documents'
import { ImportOrdersDialog } from './import-orders'
import { RiskBadges } from './[id]/order-meta'

type Order = Outputs['admin']['orders']['list']['items'][number]

const col = columnHelper<Order>()
// The channel column only appears once the shop has more than one
const columnsFor = (channels: { id: string; name: string }[] | undefined) => [
  col.accessor('orderNumber', { header: 'Order', cell: (c) => orderName(c.getValue()) }),
  col.accessor('createdAt', {
    header: 'Date',
    cell: (c) => formatDate(c.getValue()),
    meta: { className: 'tabular-nums' },
  }),
  col.accessor('email', {
    header: 'Customer',
    cell: ({ row: { original: o } }) => o.customerName ?? o.email,
  }),
  ...(channels && channels.length > 1
    ? [
        col.accessor('channelId', {
          header: 'Channel',
          cell: ({ row: { original: o } }) => channels.find((c) => c.id === o.channelId)?.name ?? '—',
        }),
      ]
    : []),
  col.accessor('financialStatus', {
    header: 'Payment',
    cell: ({ row: { original: o } }) => <FinancialStatusBadge status={o.financialStatus} />,
  }),
  col.accessor('fulfillmentStatus', {
    header: 'Fulfillment',
    cell: ({ row: { original: o } }) =>
      o.cancelledAt ? (
        <Badge variant="destructive">Cancelled</Badge>
      ) : (
        <FulfillmentStatusBadge status={o.fulfillmentStatus} />
      ),
  }),
  col.accessor('riskLevel', {
    header: 'Risk',
    cell: ({ row: { original: o } }) => <RiskBadges order={o} />,
  }),
  col.accessor('totalCents', {
    header: 'Total',
    cell: (c) => formatMoney(c.getValue(), c.row.original.currency),
    meta: { className: 'text-right tabular-nums' },
  }),
]

type ListFilters = Omit<Inputs['admin']['orders']['list'], 'limit' | 'offset' | 'search' | 'customerId'>

// Shopify's default order views
const VIEWS: { key: string; label: string; filters: ListFilters; empty: string }[] = [
  { key: '', label: 'All', filters: {}, empty: 'No orders yet. Orders placed at checkout show up here.' },
  {
    key: 'unpaid',
    label: 'Unpaid',
    filters: { financialStatus: 'pending', cancelled: false },
    empty: 'No unpaid orders.',
  },
  {
    key: 'unfulfilled',
    label: 'Unfulfilled',
    filters: { fulfillmentStatus: 'unfulfilled', cancelled: false },
    empty: 'Nothing to ship.',
  },
  { key: 'cancelled', label: 'Cancelled', filters: { cancelled: true }, empty: 'No cancelled orders.' },
]

type RiskLevel = (typeof RISK_LEVELS)[number]
const isRisk = (value: string): value is RiskLevel => (RISK_LEVELS as readonly string[]).includes(value)
const SELECT = 'h-10 rounded-md border bg-background px-2 text-sm sm:h-8'

export function OrderList() {
  const { page, pageSize, search, range, setPage, setSearch, filter, setFilter } = useListParams()
  const channels = useQuery(orpc.admin.channels.list.queryOptions())
  const columns = useMemo(() => columnsFor(channels.data), [channels.data])
  const view = VIEWS.find((v) => v.key === filter('view')) ?? VIEWS[0]!
  const tag = filter('tag')
  const risk = filter('risk')
  const cod = filter('cod')
  const extra: ListFilters = {
    tag: tag || undefined,
    riskLevel: isRisk(risk) ? risk : undefined,
    cod: cod === 'cod' ? true : cod === 'prepaid' ? false : undefined,
  }
  const filtered = Boolean(search || view.key || tag || risk || cod)
  const { data, error, isPending } = useQuery({
    ...orpc.admin.orders.list.queryOptions({
      input: { ...range, ...view.filters, ...extra, search: search || undefined },
    }),
    // Keep the current page visible while the next one loads
    placeholderData: keepPreviousData,
  })

  return (
    <div className="space-y-4">
      <PageHeader
        title="Orders"
        actions={
          <div className="flex items-center gap-2">
            <ImportOrdersDialog />
            <ExportOrdersDialog />
            <Button render={<Link to="/admin/orders/new" />}>
              <PlusIcon /> Create order
            </Button>
          </div>
        }
      />
      <div className="flex flex-wrap gap-1" role="group" aria-label="Order views">
        {VIEWS.map((v) => (
          <Button
            key={v.key || 'all'}
            size="sm"
            variant={v === view ? 'secondary' : 'ghost'}
            aria-pressed={v === view}
            onClick={() => setFilter('view', v.key)}
          >
            {v.label}
          </Button>
        ))}
      </div>
      <SearchInput value={search} onSearch={setSearch} placeholder="Search by order number, email or customer" />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
        <TagFilter value={tag} onChange={(value) => setFilter('tag', value)} />
        <select
          aria-label="Risk"
          className={SELECT}
          value={isRisk(risk) ? risk : ''}
          onChange={(e) => setFilter('risk', e.target.value)}
        >
          <option value="">Any risk</option>
          {RISK_LEVELS.map((level) => (
            <option key={level} value={level}>
              {level[0]!.toUpperCase() + level.slice(1)} risk
            </option>
          ))}
        </select>
        <select
          aria-label="Payment method"
          className={SELECT}
          value={cod === 'cod' || cod === 'prepaid' ? cod : ''}
          onChange={(e) => setFilter('cod', e.target.value)}
        >
          <option value="">COD and prepaid</option>
          <option value="cod">Cash on delivery</option>
          <option value="prepaid">Prepaid</option>
        </select>
        {(tag || risk || cod) && (
          <Button
            variant="ghost"
            className="max-sm:h-10"
            onClick={() => {
              setFilter('tag', '')
              setFilter('risk', '')
              setFilter('cod', '')
            }}
          >
            <XIcon /> Clear filters
          </Button>
        )}
      </div>
      <DataTable
        countKey={filtered ? undefined : 'orders'}
        columns={columns}
        data={data?.items}
        getRowId={(o) => o.id}
        rowLink={(o) => ({ to: '/admin/orders/$id', params: { id: o.id } })}
        isPending={isPending}
        error={error}
        empty={search ? `No orders match “${search}”.` : filtered ? 'No orders match these filters.' : view.empty}
        blank={
          filtered ? undefined : (
            <EmptyState icon={ShoppingCartIcon} title="Your orders will show up here">
              When a customer checks out, the order appears in this list.
            </EmptyState>
          )
        }
        pagination={{ page, pageSize, total: data?.total, onPageChange: setPage }}
        selectionActions={(ids, clear) => <BulkActions ids={ids} clear={clear} orders={data?.items ?? []} />}
        bulkDelete={{
          entity: 'order',
          remove: (ids) => client.admin.orders.deleteMany({ ids }),
          invalidate: orpc.admin.orders.key(),
        }}
      />
    </div>
  )
}

/** Tag filter: applied on Enter or blur so each keystroke does not reload the list */
function TagFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const apply = () => {
    const next = text.trim()
    if (next !== value) onChange(next)
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        apply()
      }}
    >
      <Input
        aria-label="Tag"
        placeholder="Tag"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        className="w-36 max-sm:h-10"
      />
    </form>
  )
}

function BulkActions({ ids, clear, orders }: { ids: string[]; clear: () => void; orders: Order[] }) {
  const documents = useOrderDocuments()
  const queryClient = useQueryClient()
  const bulkFulfill = useMutation({ mutationFn: (input: { ids: string[] }) => client.admin.orders.bulkFulfill(input) })
  const label = (id: string) => {
    const order = orders.find((o) => o.id === id)
    return order ? orderName(order.orderNumber) : 'An order'
  }

  const fulfill = async () => {
    try {
      const { fulfilled, failed } = await bulkFulfill.mutateAsync({ ids })
      if (fulfilled.length) toast.success(`${fulfilled.length} ${fulfilled.length === 1 ? 'order' : 'orders'} marked fulfilled`)
      if (failed.length) {
        toast.error(`${failed.length} could not be fulfilled`, {
          description: failed.map((f) => `${label(f.id)}: ${f.message}`).join('\n'),
          duration: 15_000,
        })
      }
      if (!failed.length) clear()
      await queryClient.invalidateQueries({ queryKey: orpc.admin.orders.key() })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not fulfil the orders')
    }
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="max-sm:h-10"
        disabled={documents.pending}
        onClick={() => void documents.get('packing_slip', ids, 'print')}
      >
        {documents.pending && documents.kind === 'packing_slip' ? 'Preparing…' : 'Print packing slips'}
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="max-sm:h-10"
        disabled={documents.pending}
        onClick={() => void documents.get('invoice', ids, 'print')}
      >
        {documents.pending && documents.kind === 'invoice' ? 'Preparing…' : 'Print invoices'}
      </Button>
      <Button size="sm" variant="outline" className="max-sm:h-10" disabled={bulkFulfill.isPending} onClick={fulfill}>
        <TruckIcon /> {bulkFulfill.isPending ? 'Fulfilling…' : 'Mark fulfilled'}
      </Button>
    </>
  )
}
