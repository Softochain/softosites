import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useListParams } from '@/components/admin/list-params'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDateTime, orderName } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'
import { BarList, VisitorsTabs, countryLabel, flag, number, percent } from './shared'

type Overview = Outputs['admin']['visitors']['overview']
type Metric = 'visitors' | 'pageviews' | 'sessions'

const RANGES = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
]

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

export function VisitorHistory({ currency }: { currency: string }) {
  const { filter, setFilter } = useListParams()
  const days = RANGES.find((r) => String(r.days) === filter('range'))?.days ?? 30
  // the server cuts days in the shop's own timezone; from is only a lower bound here
  const range = { from: isoDay(new Date(Date.now() - (days - 1) * 86_400_000)) }
  const [metric, setMetric] = useState<Metric>('visitors')
  const overview = useQuery(orpc.admin.visitors.overview.queryOptions({ input: range }))
  const conversions = useQuery(orpc.admin.visitors.conversions.queryOptions({ input: range }))
  const money = (c: number) => formatMoney(c, currency)
  const t = overview.data?.totals

  return (
    <div className="space-y-4">
      <PageHeader
        title="Visitors"
        description="Visits per day, where they came from and which turned into orders."
        actions={
          <div className="flex gap-1" role="group" aria-label="Date range">
            {RANGES.map((r) => (
              <Button
                key={r.days}
                size="sm"
                variant={r.days === days ? 'secondary' : 'ghost'}
                aria-pressed={r.days === days}
                onClick={() => setFilter('range', r.days === 30 ? '' : String(r.days))}
              >
                {r.label}
              </Button>
            ))}
          </div>
        }
      />
      <VisitorsTabs active="history" />

      {overview.error ? (
        <p className="text-sm text-destructive">Couldn’t load visitors: {overview.error.message}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Visitors" value={t && number(t.visitors)} selected={metric === 'visitors'} onSelect={() => setMetric('visitors')} />
            <Tile label="Page views" value={t && number(t.pageviews)} selected={metric === 'pageviews'} onSelect={() => setMetric('pageviews')} />
            <Tile label="Sessions" value={t && number(t.sessions)} selected={metric === 'sessions'} onSelect={() => setMetric('sessions')} />
            <Tile label="Bounce rate" value={t && percent(t.bounceRate)} />
            <Tile label="Orders from visits" value={t && number(t.orders)} />
            <Tile label="Revenue from visits" value={t && money(t.revenueCents)} />
            <Tile label="Conversion rate" value={t && percent(t.conversionRate)} hint="Orders per session" />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{metric === 'pageviews' ? 'Page views' : metric === 'sessions' ? 'Sessions' : 'Visitors'} per day</CardTitle>
              {overview.data && (
                <CardDescription>
                  {overview.data.from} to {overview.data.to}, days in {overview.data.timezone}
                </CardDescription>
              )}
            </CardHeader>
            <CardContent>
              {overview.isPending ? <Skeleton className="h-56 w-full" /> : <DailyBars series={overview.data!.series} metric={metric} />}
            </CardContent>
          </Card>
        </>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Breakdown title="Top pages" dim="page" range={range} value="pageviews" unit="views" />
        <Breakdown title="Sources" dim="source" range={range} value="sessions" unit="sessions" />
        <Breakdown title="UTM campaigns" dim="campaign" range={range} value="sessions" unit="sessions" />
        <Breakdown title="Countries" dim="country" range={range} value="sessions" unit="sessions" />
        <Breakdown title="Devices" dim="device" range={range} value="sessions" unit="sessions" />
        <Breakdown title="Browsers" dim="browser" range={range} value="sessions" unit="sessions" />
        <Breakdown title="Events" dim="event" range={range} value="pageviews" unit="times" />
        <Breakdown title="Operating systems" dim="os" range={range} value="sessions" unit="sessions" />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Orders from visits</CardTitle>
          <CardDescription>Orders whose cart was started during a tracked visit, credited to the visit&apos;s first source.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {conversions.isPending ? (
            <Skeleton className="h-32 w-full" />
          ) : conversions.error ? (
            <p className="text-sm text-destructive">{conversions.error.message}</p>
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <h3 className="mb-2 text-sm font-medium">By source</h3>
                  <BarList
                    items={conversions.data.bySource.map((s) => ({
                      key: s.source,
                      value: s.orders,
                      extra: <span className="mr-2">{money(s.revenueCents)} ·</span>,
                    }))}
                    empty="No orders from tracked visits yet."
                  />
                </div>
                <div>
                  <h3 className="mb-2 text-sm font-medium">By campaign</h3>
                  <BarList
                    items={conversions.data.byCampaign.map((s) => ({
                      key: s.campaign,
                      value: s.orders,
                      extra: <span className="mr-2">{money(s.revenueCents)} ·</span>,
                    }))}
                    empty="No campaign orders yet."
                  />
                </div>
              </div>
              {conversions.data.recent.length > 0 && (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Order</TableHead>
                        <TableHead>Source</TableHead>
                        <TableHead className="hidden sm:table-cell">Campaign</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {conversions.data.recent.map((o) => (
                        <TableRow key={o.orderId}>
                          <TableCell>
                            <Link to="/admin/orders/$id" params={{ id: o.orderId }} className="font-medium hover:underline">
                              {o.orderNumber ? orderName(Number(o.orderNumber)) : 'Order'}
                            </Link>
                            <div className="text-xs text-muted-foreground">{formatDateTime(o.orderedAt)}</div>
                          </TableCell>
                          <TableCell>{o.source}</TableCell>
                          <TableCell className="hidden sm:table-cell">{o.campaign ?? '—'}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatMoney(o.totalCents, o.currency ?? currency)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function Tile({
  label,
  value,
  hint,
  selected,
  onSelect,
}: {
  label: string
  value: string | undefined
  hint?: string
  selected?: boolean
  onSelect?: () => void
}) {
  const body = (
    <>
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value ?? <Skeleton className="h-8 w-20" />}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </>
  )
  const cls = 'rounded-xl border bg-card p-4 text-left'
  return onSelect ? (
    <button type="button" onClick={onSelect} aria-pressed={selected} className={`${cls} ${selected ? 'ring-2 ring-primary' : 'hover:bg-muted/50'}`}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  )
}

/** One bar per day, scaled to the busiest day; hover shows the value */
function DailyBars({ series, metric }: { series: Overview['series']; metric: Metric }) {
  if (series.length === 0) return <p className="text-sm text-muted-foreground">No visits in this period yet.</p>
  const max = Math.max(...series.map((d) => d[metric]), 1)
  return (
    <div>
      <div className="flex h-56 items-end gap-px" role="img" aria-label="Daily chart">
        {series.map((d) => (
          <div key={d.day} className="group relative flex h-full flex-1 items-end" title={`${d.day}: ${number(d[metric])}`}>
            <div className="w-full rounded-t-sm bg-primary/80 group-hover:bg-primary" style={{ height: `${(d[metric] / max) * 100}%`, minHeight: d[metric] ? 2 : 0 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{series[0]!.day}</span>
        <span>max {number(max)}</span>
        <span>{series.at(-1)!.day}</span>
      </div>
    </div>
  )
}

function Breakdown({
  title,
  dim,
  range,
  value,
  unit,
}: {
  title: string
  dim: 'page' | 'source' | 'campaign' | 'country' | 'device' | 'browser' | 'os' | 'event'
  range: { from: string }
  value: 'pageviews' | 'sessions'
  unit: string
}) {
  const { data, error, isPending } = useQuery(orpc.admin.visitors.breakdown.queryOptions({ input: { ...range, dim, limit: 10 } }))
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <Skeleton className="h-32 w-full" />
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : (
          <BarList
            items={data.rows.map((r) => ({
              key: r.key || '(unknown)',
              value: r[value],
              label:
                dim === 'country' ? (
                  <>
                    {flag(r.key)} {countryLabel(r.key || null)}
                  </>
                ) : (
                  <span className={dim === 'device' ? 'capitalize' : undefined}>{r.key || 'Unknown'}</span>
                ),
            }))}
            render={(v) => `${number(v)} ${unit}`}
            empty="Nothing in this period."
          />
        )}
      </CardContent>
    </Card>
  )
}
