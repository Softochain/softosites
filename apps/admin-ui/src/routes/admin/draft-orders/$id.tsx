import { createFileRoute } from '@tanstack/react-router'
import { DraftEditor } from '@/screens/draft-orders/draft-editor'

export const Route = createFileRoute('/admin/draft-orders/$id')({ component: DraftPage })
function DraftPage() {
  const { id } = Route.useParams()
  const { access } = Route.useRouteContext()
  return (
    <div className="mx-auto max-w-5xl">
      <DraftEditor id={id} currency={access.tenant?.shop.currency ?? 'USD'} />
    </div>
  )
}
