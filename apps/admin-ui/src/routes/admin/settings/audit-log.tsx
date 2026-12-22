import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { AuditLogCard } from '@/screens/settings/audit-log-card'

export const Route = createFileRoute('/admin/settings/audit-log')({ component: AuditLogPage })
function AuditLogPage() {
  return (
    <>
      <PageHeader title="Audit log" />
      <AuditLogCard />
    </>
  )
}
