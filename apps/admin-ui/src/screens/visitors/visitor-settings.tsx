import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { orpc } from '@/lib/orpc'
import { VisitorsTabs } from './shared'

const PRIVACY_TEXT = `Visitor statistics
We count visits to this site with our own analytics, which run on our servers. We do not use third-party analytics for this and set no cookies for it. For each page view we record the page address, the page that linked to it, campaign tags in the link, your IP address, the approximate location derived from it (country, region and city), your device type, browser and operating system, and your screen size. Your browser keeps a random identifier so repeat visits can be counted; you can clear it by clearing this site's data. Detailed records are deleted after {days} days; only daily totals that cannot identify you are kept. We use this information to understand how the site is used and which campaigns bring visitors and orders, and we do not sell or share it.`

export function VisitorSettings({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient()
  const { data, error, isPending } = useQuery(orpc.admin.visitors.settings.queryOptions())
  const save = useMutation(orpc.admin.visitors.updateSettings.mutationOptions())
  const [retention, setRetention] = useState('')
  const [timezone, setTimezone] = useState('')
  useEffect(() => {
    if (data) {
      setRetention(String(data.retentionDays))
      setTimezone(data.timezone)
    }
  }, [data])

  function update(input: { enabled?: boolean; maskIp?: boolean; retentionDays?: number; timezone?: string }) {
    save.mutate(input, {
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: orpc.admin.visitors.key() })
        toast.success('Saved')
      },
      onError: (e) => toast.error(e.message),
    })
  }

  const policy = PRIVACY_TEXT.replace('{days}', String(data?.retentionDays ?? 30))

  return (
    <div className="space-y-4">
      <PageHeader title="Visitors" description="How visits are recorded and how long the details are kept." />
      <VisitorsTabs active="settings" />
      {isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : error ? (
        <p className="text-sm text-destructive">{error.message}</p>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Tracking</CardTitle>
              <CardDescription>
                A {(data.trackerBytes / 1024).toFixed(1)} KB script on every storefront and landing page, loaded after the page,
                with no cookies.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={data.enabled}
                  disabled={!canManage || save.isPending}
                  onChange={(e) => update({ enabled: e.target.checked })}
                />
                <span>
                  <span className="font-medium">Record visits</span>
                  <span className="block text-muted-foreground">When off, visits are dropped as they arrive.</span>
                </span>
              </label>
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={data.maskIp}
                  disabled={!canManage || save.isPending}
                  onChange={(e) => update({ maskIp: e.target.checked })}
                />
                <span>
                  <span className="font-medium">Mask IP addresses</span>
                  <span className="block text-muted-foreground">
                    Store only the network part (the last block of an IPv4 address, the last 80 bits of IPv6), before anything is
                    saved. Location is still looked up from the full address first. Staff who are not owners or admins always see
                    masked addresses.
                  </span>
                </span>
              </label>
              <form
                className="grid gap-4 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  update({ retentionDays: Number(retention), timezone: timezone.trim() })
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="retention">Keep detailed visits for (days)</Label>
                  <Input
                    id="retention"
                    type="number"
                    min={2}
                    max={400}
                    value={retention}
                    disabled={!canManage}
                    onChange={(e) => setRetention(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">Daily totals are kept after this; IPs and per-visit rows are deleted.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="timezone">Days start and end in</Label>
                  <Input id="timezone" value={timezone} disabled={!canManage} onChange={(e) => setTimezone(e.target.value)} />
                  <p className="text-xs text-muted-foreground">A timezone name, such as Asia/Dhaka.</p>
                </div>
                {canManage && (
                  <div className="sm:col-span-2">
                    <Button type="submit" disabled={save.isPending}>
                      Save
                    </Button>
                  </div>
                )}
              </form>
              {!canManage && <p className="text-sm text-muted-foreground">Only the owner and admins can change these.</p>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Location database</CardTitle>
              <CardDescription>Countries and cities come from a database file on the server; no lookup leaves it.</CardDescription>
            </CardHeader>
            <CardContent className="text-sm">
              {data.geo.loaded ? (
                <p className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">Loaded</Badge>
                  {data.geo.type} {data.geo.builtAt && <>· built {data.geo.builtAt}</>}
                </p>
              ) : (
                <p className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">Not installed</Badge>
                  Visits are recorded without a location until the server administrator installs it.
                </p>
              )}
              <p className="mt-3 text-xs text-muted-foreground">
                IP geolocation by{' '}
                <a href="https://db-ip.com" className="underline" target="_blank" rel="noreferrer">
                  DB-IP
                </a>
                .
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Privacy policy</CardTitle>
              <CardDescription>Suggested text for your privacy policy page. Check it fits your shop and local law.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <Textarea readOnly rows={8} value={policy} />
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(policy)
                  toast.success('Copied')
                }}
              >
                Copy text
              </Button>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
