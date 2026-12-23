import { createFileRoute } from '@tanstack/react-router'
import { CategoryEditor } from '@/screens/online-store/blog/categories/[id]/category-editor'

export const Route = createFileRoute('/admin/online-store/blog/categories/$id')({ component: CategoryEditorRoute })
function CategoryEditorRoute() {
  const { id } = Route.useParams()
  return (
    <div className="mx-auto max-w-5xl">
      <CategoryEditor id={id === 'new' ? null : id} />
    </div>
  )
}
