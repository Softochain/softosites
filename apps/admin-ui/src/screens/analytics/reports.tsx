import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { DownloadIcon } from 'lucide-react'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import { cn } from 'cn'
import { useListParams } from '@/components/admin/list-params'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatMoney } from '@/lib/money'
import { client, orpc, type Outputs } from '@/lib/orpc'

type SalesByDay = Outputs['admin']['analytics']['salesByDay']

const PRESETS = [
  { key: 'today', label: 'Today', days: 1 },
  { key: '7', label: '7 days', days: 7 },
  { key: '30', label: '30 days', days: 30 },
  { key: '90', label: '90 days', days: 90 },
  { key: 'custom', label: 'Custom', days: 0 },
] as const

const TABS = [
  { key: 'day', label: 'Sales by day' },
  { key: 'product', label: 'By product' },
  { key: 'collection', label: 'By collection' },
  { key: 'customers', label: 'Top customers' },
  { key: 'stock', label: 'Low stock' },
] as const
type Tab = (typeof TABS)[number]['key']

const PAGE_SIZE = 50
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const noSubscribe = () => () => {}
/**
 * The browser's time zone. The server renders (and hydrates) with UTC, then the client switches to its own zone right
 * after hydration, so the first client render matches the server HTML (React #418 otherwise: the server runs in UTC,
 * the shop owner usually does not).
 */
const useTimezone = () => useSyncExternalStore(noSubscribe, browserTimezone, () => 'UTC')

// en-CA formats as YYYY-MM-DD
const todayHere = (timezone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** The days the page shows: a preset ending today, or the custom from/to in the URL */
function useRange() {
  const { filter, setFilter } = useListParams()
  const timezone = useTimezone()
  const preset = PRESETS.find((p) => p.key === filter('range'))?.key ?? '30'
  const today = todayHere(timezone)
  const days = PRESETS.find((p) => p.key === preset)!.days
  let from = addDays(today, -(days - 1))
  let to = today
  if (preset === 'custom') {
    const f = filter('from')
    const t = filter('to')
    from = DAY_RE.test(f) ? f : addDays(today, -29)
    to = DAY_RE.test(t) ? t : today
    if (to < from) [from, to] = [to, from]
  }
  return { preset, from, to, timezone, filter, setFilter }
}

/** Saves text as a file in the browser (with a BOM so spreadsheets read it as UTF-8) */
function saveCsv(csv: string, filename: string) {
  const url = URL.createObjectURL(new Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function Reports({ currency }: { currency: string }) {
  const { preset, from, to, timezone, filter, setFilter } = useRange()
  const tab: Tab = TABS.find((t) => t.key === filter('report'))?.key ?? 'day'
  const money = (cents: number) => formatMoney(Math.round(cents), currency)
  const range = { from, to, timezone }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Reports"
        description="Sales, products, collections, customers and stock for a period. Cancelled, voided and fully refunded orders are not counted."
        actions={
          <div className="flex flex-wrap gap-1" role="group" aria-label="Date range">
            {PRESETS.map((p) => (
              <Button
                key={p.key}
                size="sm"
                variant={p.key === preset ? 'secondary' : 'ghost'}
                aria-pressed={p.key === preset}
                onClick={() =>
                  p.key === 'custom' ? setFilter('range', 'custom') : setFilter('range', p.key === '30' ? '' : p.key)
                }
              >
                {p.label}
              </Button>
            ))}
          </div>
        }
      />

      {preset === 'custom' && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">From</span>
            <Input type="date" value={from} max={to} onChange={(e) => setFilter('from', e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="text-muted-foreground">To</span>
            <Input type="date" value={to} min={from} onChange={(e) => setFilter('to', e.target.value)} />
          </label>
        </div>
      )}

      <nav className="flex gap-1 overflow-x-auto border-b" aria-label="Reports">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setFilter('report', t.key === 'day' ? '' : t.key)}
            className={cn(
              '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium',
              tab === t.key
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
            aria-pressed={tab === t.key}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {tab === 'day' && <SalesByDayReport range={range} money={money} />}
      {tab === 'product' && <SalesByProductReport range={range} money={money} />}
      {tab === 'collection' && <SalesByCollectionReport range={range} money={money} />}
      {tab === 'customers' && <TopCustomersReport range={range} money={money} />}
      {tab === 'stock' && <LowStockReport />}
    </div>
  )
}

type Range = { from: string; to: string; timezone: string }
type Money = (cents: number) => string

function ExportButton({ run }: { run: () => Promise<{ filename: string; csv: string }> }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          const { filename, csv } = await run()
          saveCsv(csv, filename)
        } catch (error) {
          toast.error(`Couldn’t export: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
          setBusy(false)
        }
      }}
    >
      <DownloadIcon className="size-4" />
      Export CSV
    </Button>
  )
}

function ReportCard({
  title,
  description,
  action,
  error,
  pending,
  children,
}: {
  title: string
  description: ReactNode
  action: ReactNode
  error: Error | null
  pending: boolean
  children: ReactNode
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
        {action}
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-destructive">Couldn’t load the report: {error.message}</p>
        ) : pending ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          children
        )}
      </CardContent>
    </Card>
  )
}

const periodText = (r: Range) => (r.from === r.to ? r.from : `${r.from} to ${r.to}`)
const num = (n: number) => n.toLocaleString('en')

function Pager({ total, page, onPage }: { total: number; page: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  if (pages === 1) return null
  return (
    <div className="mt-3 flex items-center justify-end gap-2 text-sm text-muted-foreground">
      <span>
        Page {page} of {pages}
      </span>
      <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  )
}

function usePage() {
  const { page, setPage } = useListParams({ pageSize: PAGE_SIZE })
  return { page, setPage, paging: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE } }
}

const Empty = ({ children }: { children: ReactNode }) => (
  <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>
)
const Num = ({ children, className }: { children: ReactNode; className?: string }) => (
  <TableCell className={cn('text-right tabular-nums', className)}>{children}</TableCell>
)
const NumHead = ({ children }: { children: ReactNode }) => <TableHead className="text-right">{children}</TableHead>

function SalesByDayReport({ range, money }: { range: Range; money: Money }) {
  const { data, error, isPending } = useQuery(orpc.admin.analytics.salesByDay.queryOptions({ input: range }))
  const columns: { label: string; value: (d: SalesByDay['totals']) => string }[] = [
    { label: 'Orders', value: (d) => num(d.orders) },
    { label: 'Gross sales', value: (d) => money(d.grossSalesCents) },
    { label: 'Discounts', value: (d) => money(-d.discountsCents) },
    { label: 'Refunds', value: (d) => money(-d.refundsCents) },
    { label: 'Net sales', value: (d) => money(d.netSalesCents) },
    { label: 'Shipping', value: (d) => money(d.shippingCents) },
    { label: 'Tax', value: (d) => money(d.taxCents) },
    { label: 'Total sales', value: (d) => money(d.totalSalesCents) },
  ]
  return (
    <div className="space-y-4">
      {data && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ['Total sales', money(data.totals.totalSalesCents)],
            ['Net sales', money(data.totals.netSalesCents)],
            ['Orders', num(data.totals.orders)],
            ['Average order value', money(data.totals.orders ? data.totals.totalSalesCents / data.totals.orders : 0)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl bg-card p-4 shadow-card">
              <div className="text-sm text-muted-foreground">{label}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
            </div>
          ))}
        </div>
      )}
      <ReportCard
        title="Sales by day"
        description={`${periodText(range)}, days in ${range.timezone}. Net sales are gross sales minus discounts and refunds.`}
        action={<ExportButton run={() => client.admin.analytics.reportCsv({ report: 'salesByDay', ...range })} />}
        error={error}
        pending={isPending}
      >
        {data && (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  {columns.map((c) => (
                    <NumHead key={c.label}>{c.label}</NumHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...data.days].reverse().map((d) => (
                  <TableRow key={d.date} className={d.orders === 0 ? 'text-muted-foreground' : undefined}>
                    <TableCell className="whitespace-nowrap">{d.date}</TableCell>
                    {columns.map((c) => (
                      <Num key={c.label}>{c.value(d)}</Num>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell className="font-medium">Total</TableCell>
                  {columns.map((c) => (
                    <Num key={c.label} className="font-medium">
                      {c.value(data.totals)}
                    </Num>
                  ))}
                </TableRow>
              </TableFooter>
            </Table>
          </div>
        )}
      </ReportCard>
    </div>
  )
}

function SalesByProductReport({ range, money }: { range: Range; money: Money }) {
  const { page, setPage, paging } = usePage()
  const { data, error, isPending } = useQuery(
    orpc.admin.analytics.salesByProduct.queryOptions({ input: { ...range, ...paging } }),
  )
  return (
    <ReportCard
      title="Sales by product"
      description={`${periodText(range)}. Sales are line prices times quantity, after discounts.`}
      action={<ExportButton run={() => client.admin.analytics.reportCsv({ report: 'salesByProduct', ...range })} />}
      error={error}
      pending={isPending}
    >
      {data?.items.length === 0 ? (
        <Empty>No sales in this period.</Empty>
      ) : (
        data && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <NumHead>Quantity</NumHead>
                  <NumHead>Orders</NumHead>
                  <NumHead>Sales</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((p) => (
                  <TableRow key={p.productId ?? `deleted:${p.title}`}>
                    <TableCell>
                      {p.productId ? (
                        <Link to="/admin/products/$id" params={{ id: p.productId }} className="hover:underline">
                          {p.title}
                        </Link>
                      ) : (
                        <span>
                          {p.title} <span className="text-muted-foreground">(deleted)</span>
                        </span>
                      )}
                    </TableCell>
                    <Num>{num(p.quantity)}</Num>
                    <Num>{num(p.orders)}</Num>
                    <Num>{money(p.salesCents)}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager total={data.total} page={page} onPage={setPage} />
          </>
        )
      )}
    </ReportCard>
  )
}

function SalesByCollectionReport({ range, money }: { range: Range; money: Money }) {
  const { page, setPage, paging } = usePage()
  const { data, error, isPending } = useQuery(
    orpc.admin.analytics.salesByCollection.queryOptions({ input: { ...range, ...paging } }),
  )
  return (
    <ReportCard
      title="Sales by collection"
      description={`${periodText(range)}. A product in several collections counts in each of them.`}
      action={<ExportButton run={() => client.admin.analytics.reportCsv({ report: 'salesByCollection', ...range })} />}
      error={error}
      pending={isPending}
    >
      {data?.items.length === 0 ? (
        <Empty>No sales from products in collections in this period.</Empty>
      ) : (
        data && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Collection</TableHead>
                  <NumHead>Quantity</NumHead>
                  <NumHead>Orders</NumHead>
                  <NumHead>Sales</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((c) => (
                  <TableRow key={c.collectionId}>
                    <TableCell>
                      <Link to="/admin/collections/$id" params={{ id: c.collectionId }} className="hover:underline">
                        {c.title}
                      </Link>
                    </TableCell>
                    <Num>{num(c.quantity)}</Num>
                    <Num>{num(c.orders)}</Num>
                    <Num>{money(c.salesCents)}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager total={data.total} page={page} onPage={setPage} />
          </>
        )
      )}
    </ReportCard>
  )
}

function TopCustomersReport({ range, money }: { range: Range; money: Money }) {
  const { page, setPage, paging } = usePage()
  const { data, error, isPending } = useQuery(
    orpc.admin.analytics.topCustomers.queryOptions({ input: { ...range, ...paging } }),
  )
  return (
    <ReportCard
      title="Top customers"
      description={`${periodText(range)}. Customers with an account, by what they spent; guest orders are not included.`}
      action={<ExportButton run={() => client.admin.analytics.reportCsv({ report: 'topCustomers', ...range })} />}
      error={error}
      pending={isPending}
    >
      {data?.items.length === 0 ? (
        <Empty>No orders from customers in this period.</Empty>
      ) : (
        data && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Customer</TableHead>
                  <NumHead>Orders</NumHead>
                  <NumHead>Spent</NumHead>
                  <TableHead className="text-right">Last order</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((c) => (
                  <TableRow key={c.customerId}>
                    <TableCell>
                      <Link to="/admin/customers/$id" params={{ id: c.customerId }} className="hover:underline">
                        {c.name || c.email}
                      </Link>
                      {c.name && <div className="text-xs text-muted-foreground">{c.email}</div>}
                    </TableCell>
                    <Num>{num(c.orders)}</Num>
                    <Num>{money(c.spentCents)}</Num>
                    <Num className="whitespace-nowrap">{c.lastOrderAt}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager total={data.total} page={page} onPage={setPage} />
          </>
        )
      )}
    </ReportCard>
  )
}

function LowStockReport() {
  const { filter, setFilter } = useListParams()
  const { page, setPage, paging } = usePage()
  const raw = Number(filter('threshold'))
  const threshold = filter('threshold') !== '' && Number.isInteger(raw) && raw >= 0 ? raw : 5
  const { data, error, isPending } = useQuery(
    orpc.admin.analytics.lowStock.queryOptions({ input: { threshold, ...paging } }),
  )
  return (
    <ReportCard
      title="Low stock"
      description={
        <span className="inline-flex flex-wrap items-center gap-2">
          Variants that track inventory with
          <Input
            type="number"
            min={0}
            className="h-7 w-20"
            aria-label="Threshold"
            value={threshold}
            onChange={(e) => setFilter('threshold', e.target.value === '5' ? '' : e.target.value)}
          />
          or fewer in stock, whatever the period. Archived products are left out.
        </span>
      }
      action={<ExportButton run={() => client.admin.analytics.lowStockCsv({ threshold })} />}
      error={error}
      pending={isPending}
    >
      {data?.items.length === 0 ? (
        <Empty>Nothing at or below {threshold} in stock.</Empty>
      ) : (
        data && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>SKU</TableHead>
                  <NumHead>Inventory</NumHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((v) => (
                  <TableRow key={v.variantId}>
                    <TableCell>
                      <Link to="/admin/products/$id" params={{ id: v.productId }} className="hover:underline">
                        {v.productTitle}
                      </Link>
                      {v.variantTitle && <div className="text-xs text-muted-foreground">{v.variantTitle}</div>}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{v.sku ?? '—'}</TableCell>
                    <Num className={v.quantity <= 0 ? 'text-destructive' : undefined}>{num(v.quantity)}</Num>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager total={data.total} page={page} onPage={setPage} />
          </>
        )
      )}
    </ReportCard>
  )
}
