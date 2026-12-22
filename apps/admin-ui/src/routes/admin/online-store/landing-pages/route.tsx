import { createFileRoute, Outlet, useLocation } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { LandingList } from '@/screens/online-store/landing-pages/landing-list'

export const Route = createFileRoute('/admin/online-store/landing-pages')({ component: LandingPagesRoute })

function LandingPagesRoute() {
  const { access } = Route.useRouteContext()
  const pathname = useLocation({ select: (location) => location.pathname })
  return pathname.replace(/\/$/, '') === '/admin/online-store/landing-pages' ? (
    <Page>
      <LandingList currency={access.tenant?.shop.currency ?? 'BDT'} />
    </Page>
  ) : (
    <Outlet />
  )
}
