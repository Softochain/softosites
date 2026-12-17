import { createFileRoute } from '@tanstack/react-router'
import { HomeDashboard } from '@/screens/home/home-dashboard'
import { Page } from '@/components/admin/page'
import { SiteHome } from '@/screens/home/site-home'
import { useEcommerceEnabled } from '@/lib/features'

export const Route = createFileRoute('/admin/')({ component: HomePage })

function HomePage() {
  const { access } = Route.useRouteContext()
  const ecommerce = useEcommerceEnabled()
  if (!ecommerce) {
    return (
      <Page>
        <SiteHome />
      </Page>
    )
  }
  return (
    <Page>
      <HomeDashboard currency={access.tenant?.shop.currency ?? 'USD'} shopId={access.tenant?.shop.id ?? 'default'} />
    </Page>
  )
}
