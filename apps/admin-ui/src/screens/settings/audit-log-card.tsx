import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { formatDateTime } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'

type Entry = Outputs['admin']['auditLog']['list']['items'][number]
type Area = 'orders' | 'products' | 'customers' | 'marketing' | 'reports' | 'settings' | 'pos'

const PAGE_SIZE = 50
const AREAS: { value: Area; label: string }[] = [
  { value: 'orders', label: 'Orders' },
  { value: 'products', label: 'Products' },
  { value: 'customers', label: 'Customers' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'reports', label: 'Reports' },
  { value: 'settings', label: 'Settings' },
  { value: 'pos', label: 'Point of sale' },
]
const areaLabel = (value: string) => AREAS.find((a) => a.value === value)?.label ?? value

/** "products.update" → "Products · update" */
const actionLabel = (action: string) => {
  const [first = '', ...rest] = action.split('.')
  const subject = first.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)}${rest.length ? ` · ${rest.join(' · ')}` : ''}`
}

const detailsText = (details: Entry['details']) =>
  details
    ? Object.entries(details)
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
        .join(' · ')
    : ''

const col = columnHelper<Entry>()
const columns = [
  col.accessor('createdAt', {
    header: 'When',
    cell: (c) => <span className="whitespace-nowrap tabular-nums">{formatDateTime(c.getValue())}</span>,
  }),
  col.accessor('actorName', {
    header: 'Who',
    cell: ({ row: { original: e } }) => (
      <div className="min-w-32">
        <div className="font-medium">
          {e.actorName || e.actorEmail || 'Deleted account'}
          {e.actorType === 'superadmin' && (
            <Badge variant="outline" className="ml-1.5">
              Support
            </Badge>
          )}
          {e.actorType === 'token' && (
            <Badge variant="outline" className="ml-1.5">
              API
            </Badge>
          )}
        </div>
        {e.actorName && e.actorEmail && <div className="text-xs text-muted-foreground">{e.actorEmail}</div>}
      </div>
    ),
  }),
  col.accessor('action', {
    header: 'What',
    cell: ({ row: { original: e } }) => (
      <div className="max-w-md">
        <div>
          <Badge variant="secondary" className="mr-1.5">
            {areaLabel(e.area)}
          </Badge>
          {actionLabel(e.action)}
        </div>
        {(e.resourceId || e.details) && (
          <div className="truncate text-xs text-muted-foreground" title={detailsText(e.details)}>
            {e.resourceId && <span className="font-mono">{e.resourceId}</span>}
            {e.resourceId && e.details && ' · '}
            {detailsText(e.details)}
          </div>
        )}
      </div>
    ),
  }),
  col.accessor('ip', {
    header: 'IP',
    cell: (c) => <span className="font-mono text-xs">{c.getValue() ?? '—'}</span>,
    meta: { className: 'text-right' },
  }),
]

const selectClass = 'h-8 rounded-md border bg-background px-2 text-sm'
/** A yyyy-mm-dd date as the start or the end of that day, in the browser's time zone */
const dayBound = (day: string, end: boolean) =>
  day ? new Date(`${day}T${end ? '23:59:59.999' : '00:00:00'}`) : undefined

/** Settings → Audit log: what staff and API tokens changed in the shop, newest first */
export function AuditLogCard() {
  const [page, setPage] = useState(1)
  const [userId, setUserId] = useState('')
  const [area, setArea] = useState<Area | ''>('')
  const [action, setAction] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const filter =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value)
      setPage(1)
    }

  const { data, error, isPending } = useQuery({
    ...orpc.admin.auditLog.list.queryOptions({
      input: {
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
        userId: userId || undefined,
        area: area || undefined,
        action: action.trim() || undefined,
        from: dayBound(from, false),
        to: dayBound(to, true),
      },
    }),
    placeholderData: keepPreviousData,
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit log</CardTitle>
        <CardDescription>
          Every change made in this shop&apos;s admin or through the API: who made it, when and from where. Views are
          not recorded, and passwords, keys and codes never are.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <select
            aria-label="Person"
            className={selectClass}
            value={userId}
            onChange={(e) => filter(setUserId)(e.target.value)}
          >
            <option value="">Everyone</option>
            {data?.actors.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name || a.email || a.userId}
              </option>
            ))}
          </select>
          <select
            aria-label="Area"
            className={selectClass}
            value={area}
            onChange={(e) => filter(setArea)(e.target.value as Area | '')}
          >
            <option value="">All areas</option>
            {AREAS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
          <Input
            aria-label="Action"
            placeholder="Action, e.g. refund"
            className="h-8 w-44"
            value={action}
            onChange={(e) => filter(setAction)(e.target.value)}
          />
          <label className="flex items-center gap-1 text-sm text-muted-foreground">
            From
            <Input
              type="date"
              className="h-8 w-36"
              value={from}
              max={to || undefined}
              onChange={(e) => filter(setFrom)(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-1 text-sm text-muted-foreground">
            To
            <Input
              type="date"
              className="h-8 w-36"
              value={to}
              min={from || undefined}
              onChange={(e) => filter(setTo)(e.target.value)}
            />
          </label>
        </div>
        <DataTable
          columns={columns}
          data={data?.items}
          getRowId={(e) => e.id}
          isPending={isPending}
          error={error}
          selectable={false}
          empty={
            userId || area || action || from || to
              ? 'Nothing matches these filters.'
              : 'Nothing recorded yet. Changes made from now on appear here.'
          }
          pagination={{ page, pageSize: PAGE_SIZE, total: data?.total, onPageChange: setPage }}
        />
      </CardContent>
    </Card>
  )
}
