import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { LandingNew } from '@/screens/online-store/landing-pages/landing-new'

export const Route = createFileRoute('/admin/online-store/landing-pages/new')({ component: NewLandingRoute })

function NewLandingRoute() {
  const { access } = Route.useRouteContext()
  return (
    <Page>
      <LandingNew currency={access.tenant?.shop.currency ?? 'BDT'} />
    </Page>
  )
}
