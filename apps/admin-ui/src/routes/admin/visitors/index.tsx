import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { LiveVisitors } from '@/screens/visitors/live-visitors'

export const Route = createFileRoute('/admin/visitors/')({ component: LiveVisitorsPage })

function LiveVisitorsPage() {
  return (
    <Page>
      <LiveVisitors />
    </Page>
  )
}
