import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { Reports } from '@/screens/analytics/reports'

export const Route = createFileRoute('/admin/analytics/reports')({ component: ReportsPage })

function ReportsPage() {
  const { access } = Route.useRouteContext()
  return (
    <Page>
      <Reports currency={access.tenant?.shop.currency ?? 'USD'} />
    </Page>
  )
}
