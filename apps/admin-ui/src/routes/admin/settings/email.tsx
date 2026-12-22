import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { EmailCard } from '@/screens/settings/email-card'
import { SenderCard } from '@/screens/settings/sender-card'

export const Route = createFileRoute('/admin/settings/email')({ component: EmailSettingsPage })
function EmailSettingsPage() {
  return (
    <>
      <PageHeader title="Email" />
      <EmailCard />
      <SenderCard />
    </>
  )
}
