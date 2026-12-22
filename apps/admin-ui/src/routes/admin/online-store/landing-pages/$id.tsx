import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { LandingEditor } from '@/screens/online-store/landing-pages/landing-editor'

export const Route = createFileRoute('/admin/online-store/landing-pages/$id')({ component: LandingEditorRoute })

function LandingEditorRoute() {
  const { id } = Route.useParams()
  const { access } = Route.useRouteContext()
  return (
    <Page width="wide">
      <LandingEditor
        id={id}
        currency={access.tenant?.shop.currency ?? 'BDT'}
        storefrontUrl={access.tenant?.shop.storefrontUrl ?? null}
      />
    </Page>
  )
}
