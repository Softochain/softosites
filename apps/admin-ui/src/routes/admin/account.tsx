import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { AccountSecurity } from '@/screens/account/account-security'

// The signed-in person's own account (every staff member, not only shop managers: so not under Settings)
export const Route = createFileRoute('/admin/account')({ component: AccountPage })
function AccountPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Account security" />
      <AccountSecurity />
    </div>
  )
}
