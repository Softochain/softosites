import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { isShopManager } from '@/lib/admin-access'
import { VisitorSettings } from '@/screens/visitors/visitor-settings'

export const Route = createFileRoute('/admin/visitors/settings')({ component: VisitorSettingsPage })

function VisitorSettingsPage() {
  const { access } = Route.useRouteContext()
  return (
    <Page width="narrow">
      <VisitorSettings canManage={isShopManager(access.tenant)} />
    </Page>
  )
}
