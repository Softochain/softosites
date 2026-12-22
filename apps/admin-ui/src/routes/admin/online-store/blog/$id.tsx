import { createFileRoute } from '@tanstack/react-router'
import { PostEditor } from '@/screens/online-store/blog/[id]/post-editor'

export const Route = createFileRoute('/admin/online-store/blog/$id')({ component: PostEditorRoute })
function PostEditorRoute() {
  const { id } = Route.useParams()
  return (
    <div className="mx-auto max-w-5xl">
      <PostEditor id={id === 'new' ? null : id} />
    </div>
  )
}
