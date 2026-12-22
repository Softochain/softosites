import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { orpc } from '@/lib/orpc'

type Code = 'shop_suspended' | 'shop_expired' | 'shop_deleted'
// blocked: the server refused the admin outright (a deleted shop). A super admin still gets in, and sees the banner instead.
type Standing = { code: Code; readOnly: boolean; blocked: boolean; message: string; billingUrl?: string }

const TITLE: Record<Code, string> = {
  shop_suspended: 'This site is suspended',
  shop_expired: 'This preview has ended',
  shop_deleted: 'This site has been deleted',
}

/** The shop's standing (H4): read from features.get, or from its 403 when the shop is deleted and every route refuses */
export function useShopStanding(): Standing | null {
  const { data, error } = useQuery({ ...orpc.admin.features.get.queryOptions(), retry: false })
  if (data?.standing) return { ...data.standing, blocked: false }
  const refused = (error as { data?: { code?: string; billingUrl?: string } } | null)?.data
  if (refused?.code === 'shop_deleted') {
    return { code: 'shop_deleted', readOnly: false, blocked: true, message: (error as Error).message, billingUrl: refused.billingUrl }
  }
  return null
}

/** A banner over every admin page while the shop is read-only (suspended, preview ended), or deleted for a super admin */
export function ShopStandingBanner({ standing }: { standing: Standing }) {
  return (
    <div role="status" className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
      <strong>{TITLE[standing.code]}.</strong> {standing.message}
      {standing.billingUrl && (
        <a className="ml-2 font-medium underline" href={standing.billingUrl} target="_blank" rel="noopener">
          Go to billing
        </a>
      )}
    </div>
  )
}

/** Shown instead of any admin page once the shop is deleted: the server refuses all of its routes */
export function ShopDeleted({ standing }: { standing: Standing }) {
  return (
    <Card className="mx-auto max-w-xl">
      <CardHeader>
        <CardTitle>{TITLE.shop_deleted}</CardTitle>
        <CardDescription>{standing.message}</CardDescription>
      </CardHeader>
      {standing.billingUrl && (
        <CardContent>
          <Button render={<a href={standing.billingUrl} target="_blank" rel="noopener" />}>Contact billing</Button>
        </CardContent>
      )}
    </Card>
  )
}
