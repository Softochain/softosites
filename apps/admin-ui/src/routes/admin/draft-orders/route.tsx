import { createFileRoute, Outlet, useLocation } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { DraftList } from '@/screens/draft-orders/draft-list'

export const Route = createFileRoute('/admin/draft-orders')({ component: DraftOrdersRoute })

function DraftOrdersRoute() {
  const pathname = useLocation({ select: (location) => location.pathname })
  return pathname === '/admin/draft-orders' ? (
    <Page>
      <DraftList />
    </Page>
  ) : (
    <Outlet />
  )
}
