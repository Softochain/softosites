import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc } from '@/lib/orpc'

const CATEGORY_LABEL: Record<string, string> = {
  ecommerce: 'Online store',
  business: 'Business',
  portfolio: 'Portfolio',
  blog: 'Blog',
  restaurant: 'Restaurant',
  education: 'Education',
  nonprofit: 'Non-profit',
  other: 'Other',
}

/** Settings → Features: switch ecommerce on or off. Data is never deleted; the platform can lock the choice. */
export function FeaturesCard() {
  const queryClient = useQueryClient()
  const { data, error, isPending } = useQuery(orpc.admin.features.get.queryOptions())
  const set = useMutation(orpc.admin.features.set.mutationOptions())
  const ecommerce = data?.features.ecommerce

  function toggle(enabled: boolean) {
    set.mutate(
      { feature: 'ecommerce', enabled },
      {
        onSuccess: async () => {
          // The sidebar and every ecommerce page follow the feature state
          await queryClient.invalidateQueries({ queryKey: orpc.admin.features.key() })
          toast.success(enabled ? 'Ecommerce is on' : 'Ecommerce is off. Your products and orders are kept.')
        },
        onError: (e) => toast.error(e.message),
      },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ecommerce</CardTitle>
        <CardDescription>
          Products, collections, cart and checkout, orders, customers, payments, shipping, discounts and gift cards.
          Turning it off hides them and stops the shop from selling; nothing is deleted, and turning it on again brings
          everything back.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : !data.managed ? (
          <p className="text-sm text-muted-foreground">Ecommerce is always on for this shop.</p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 text-sm">
              <div className="flex items-center gap-2">
                <Badge variant={ecommerce!.enabled ? 'secondary' : 'outline'}>{ecommerce!.enabled ? 'On' : 'Off'}</Badge>
                <span className="text-muted-foreground">
                  Site type: {CATEGORY_LABEL[data.category ?? 'other'] ?? data.category}
                </span>
              </div>
              {ecommerce!.locked && (
                <p className="text-muted-foreground">Set by SoftoChain support. Contact support to change it.</p>
              )}
            </div>
            <Button
              variant={ecommerce!.enabled ? 'outline' : 'default'}
              disabled={ecommerce!.locked || set.isPending}
              onClick={() => toggle(!ecommerce!.enabled)}
            >
              {ecommerce!.enabled ? 'Turn off ecommerce' : 'Turn on ecommerce'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
