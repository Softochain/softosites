import { createFileRoute } from '@tanstack/react-router'
import { DraftEditor } from '@/screens/draft-orders/draft-editor'

export const Route = createFileRoute('/admin/draft-orders/new')({ component: NewDraftPage })
function NewDraftPage() {
  const { access } = Route.useRouteContext()
  return (
    <div className="mx-auto max-w-5xl">
      <DraftEditor currency={access.tenant?.shop.currency ?? 'USD'} />
    </div>
  )
}
