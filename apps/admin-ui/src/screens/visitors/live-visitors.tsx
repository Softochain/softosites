import { useEffect, useState } from 'react'
import { MonitorIcon, SmartphoneIcon, TabletIcon } from 'lucide-react'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { client, type Outputs } from '@/lib/orpc'
import { BarList, VisitorsTabs, countryLabel, duration, flag, number } from './shared'

type Snapshot = Outputs['admin']['visitors']['liveSnapshot']
type Visitor = Snapshot['visitors'][number]
type Status = 'connecting' | 'live' | 'reconnecting'

/** Follows the live stream (server-sent events), reconnecting with backoff when it drops */
function useLiveVisitors() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [status, setStatus] = useState<Status>('connecting')
  useEffect(() => {
    const abort = new AbortController()
    let attempt = 0
    ;(async () => {
      while (!abort.signal.aborted) {
        try {
          const it = await client.admin.visitors.live(undefined, { signal: abort.signal })
          for await (const s of it) {
            attempt = 0
            setStatus('live')
            setSnap(s)
          }
        } catch {
          if (abort.signal.aborted) return
        }
        setStatus('reconnecting')
        attempt++
        await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5))))
      }
    })()
    return () => abort.abort()
  }, [])
  return { snap, status }
}

/** Re-renders every second so "time on site" keeps counting between updates */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

export function LiveVisitors() {
  const { snap, status } = useLiveVisitors()
  const now = useNow()
  // the server clock decides time on site; the offset keeps it ticking locally
  const skew = snap ? snap.at - Date.now() : 0
  const serverNow = now + skew

  return (
    <div className="space-y-4">
      <PageHeader title="Visitors" description="People on your site right now, from your own first-party tracking." />
      <VisitorsTabs active="live" />

      <div className="grid gap-4 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <span
                className={
                  status === 'live'
                    ? 'size-2.5 animate-pulse rounded-full bg-emerald-500'
                    : 'size-2.5 rounded-full bg-amber-500'
                }
                aria-hidden
              />
              {status === 'live' ? 'Live now' : status === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {snap ? (
              <>
                <p className="text-5xl font-semibold tabular-nums" aria-live="polite">
                  {number(snap.count)}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {snap.count === 1 ? 'visitor' : 'visitors'} active in the last 5 minutes
                </p>
                <div className="mt-4 space-y-1 text-sm">
                  {snap.devices.map((d) => (
                    <div key={d.device} className="flex items-center justify-between">
                      <span className="flex items-center gap-2 capitalize">
                        <DeviceIcon device={d.device} /> {d.device}
                      </span>
                      <span className="tabular-nums text-muted-foreground">{d.count}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <Skeleton className="h-24 w-full" />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Where they are</CardTitle>
          </CardHeader>
          <CardContent>
            {snap ? <WorldDots visitors={snap.visitors} /> : <Skeleton className="aspect-[2/1] w-full" />}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Countries</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList
              items={(snap?.countries ?? []).map((c) => ({
                key: c.country,
                value: c.count,
                label: (
                  <>
                    {flag(c.country)} {countryLabel(c.country === 'Unknown' ? null : c.country)}
                  </>
                ),
              }))}
              empty="No one right now."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Pages</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList items={(snap?.pages ?? []).map((p) => ({ key: p.path, value: p.count }))} empty="No one right now." />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Sources</CardTitle>
          </CardHeader>
          <CardContent>
            <BarList
              items={(snap?.sources ?? []).map((s) => ({ key: s.source, value: s.count }))}
              empty="No one right now."
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Active visitors</CardTitle>
        </CardHeader>
        <CardContent>
          {!snap ? (
            <Skeleton className="h-40 w-full" />
          ) : snap.visitors.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No one is on your site right now. Visits appear here within a second or two.
            </p>
          ) : (
            <>
              {/* Phones: one card per visitor */}
              <ul className="space-y-2 md:hidden">
                {snap.visitors.map((v) => (
                  <li key={v.visitorId} className="rounded-lg border p-3 text-sm">
                    <VisitorCard v={v} now={serverNow} />
                  </li>
                ))}
              </ul>
              {/* Wider screens: a table */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Visitor</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead>Device</TableHead>
                      <TableHead>Current page</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead className="text-right">On site</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snap.visitors.map((v) => (
                      <TableRow key={v.visitorId}>
                        <TableCell className="font-mono text-xs">{v.ip ?? '—'}</TableCell>
                        <TableCell>
                          <span className="mr-1">{flag(v.country)}</span>
                          {[v.city, v.region, v.country ? countryLabel(v.country) : null].filter(Boolean).join(', ') ||
                            'Unknown'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <DeviceIcon device={v.device} />
                            {[v.browser, v.os].filter(Boolean).join(' · ') || 'Unknown'}
                          </span>
                        </TableCell>
                        <TableCell className="max-w-64">
                          <div className="truncate font-medium" title={v.path}>
                            {v.title || v.path}
                          </div>
                          {v.title && <div className="truncate text-xs text-muted-foreground">{v.path}</div>}
                        </TableCell>
                        <TableCell>
                          <SourceCell v={v} />
                        </TableCell>
                        <TableCell className="text-right tabular-nums whitespace-nowrap">
                          {duration(serverNow - v.sessionStart)}
                          <div className="text-xs text-muted-foreground">
                            {v.pageviews} {v.pageviews === 1 ? 'page' : 'pages'}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {snap.count > snap.visitors.length && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Showing the {snap.visitors.length} most recent of {number(snap.count)}.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function VisitorCard({ v, now }: { v: Visitor; now: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate">
          {flag(v.country)} {[v.city, v.country ? countryLabel(v.country) : null].filter(Boolean).join(', ') || 'Unknown'}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">{duration(now - v.sessionStart)}</span>
      </div>
      <div className="truncate font-medium">{v.title || v.path}</div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <DeviceIcon device={v.device} /> {[v.browser, v.os].filter(Boolean).join(' · ') || 'Unknown'}
        </span>
        <SourceCell v={v} />
        <span className="font-mono">{v.ip ?? '—'}</span>
      </div>
    </div>
  )
}

function SourceCell({ v }: { v: Visitor }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge variant="secondary">{v.source}</Badge>
      {v.campaign && <span className="text-xs text-muted-foreground">{v.campaign}</span>}
      {!v.campaign && v.refHost && v.refHost !== v.source && (
        <span className="text-xs text-muted-foreground">{v.refHost}</span>
      )}
    </span>
  )
}

function DeviceIcon({ device }: { device: string | null }) {
  const Icon = device === 'mobile' ? SmartphoneIcon : device === 'tablet' ? TabletIcon : MonitorIcon
  return <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
}

/** An equirectangular dot map: one dot per located visitor, on a light graticule (no map tiles, nothing third-party) */
function WorldDots({ visitors }: { visitors: Visitor[] }) {
  const located = visitors.filter((v) => v.lat != null && v.lon != null)
  return (
    <div className="space-y-2">
      <svg viewBox="0 0 360 180" className="aspect-[2/1] w-full rounded-md bg-muted/50" role="img" aria-label="Visitor locations">
        {[-60, -30, 0, 30, 60].map((lat) => (
          <line key={lat} x1={0} x2={360} y1={90 - lat} y2={90 - lat} className="stroke-border" strokeWidth={0.4} />
        ))}
        {[-120, -60, 0, 60, 120].map((lon) => (
          <line key={lon} y1={0} y2={180} x1={180 + lon} x2={180 + lon} className="stroke-border" strokeWidth={0.4} />
        ))}
        {located.map((v) => (
          <g key={v.visitorId}>
            <circle cx={180 + v.lon!} cy={90 - v.lat!} r={4} className="fill-primary/20" />
            <circle cx={180 + v.lon!} cy={90 - v.lat!} r={1.8} className="fill-primary">
              <title>{[v.city, v.region, v.country].filter(Boolean).join(', ')}</title>
            </circle>
          </g>
        ))}
      </svg>
      <p className="text-xs text-muted-foreground">
        {located.length} of {visitors.length} located by the server&apos;s own GeoIP database.
      </p>
    </div>
  )
}
