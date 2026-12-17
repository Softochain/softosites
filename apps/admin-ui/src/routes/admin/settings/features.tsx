import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { FeaturesCard } from '@/screens/settings/features-card'

export const Route = createFileRoute('/admin/settings/features')({ component: FeaturesSettingsPage })
function FeaturesSettingsPage() {
  return (
    <>
      <PageHeader title="Features" />
      <FeaturesCard />
    </>
  )
}
