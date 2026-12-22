import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { VisitorHistory } from '@/screens/visitors/visitor-history'

export const Route = createFileRoute('/admin/visitors/history')({ component: VisitorHistoryPage })

function VisitorHistoryPage() {
  const { access } = Route.useRouteContext()
  return (
    <Page>
      <VisitorHistory currency={access.tenant?.shop.currency ?? 'USD'} />
    </Page>
  )
}
