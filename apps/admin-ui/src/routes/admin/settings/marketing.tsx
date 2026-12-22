import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { MarketingSettings } from '@/screens/settings/marketing-card'

// SoftoChain: analytics, pixels, verification, custom code, SEO and redirects (modules/marketing)
export const Route = createFileRoute('/admin/settings/marketing')({ component: MarketingSettingsPage })
function MarketingSettingsPage() {
  return (
    <>
      <PageHeader title="Marketing and SEO" />
      <MarketingSettings />
    </>
  )
}
