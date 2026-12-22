import { createFileRoute, Outlet, useLocation } from '@tanstack/react-router'
import { PostList } from '@/screens/online-store/blog/post-list'
import { Page } from '@/components/admin/page'

export const Route = createFileRoute('/admin/online-store/blog')({ component: BlogRoute })

function BlogRoute() {
  const pathname = useLocation({ select: (location) => location.pathname })
  return pathname === '/admin/online-store/blog' ? (
    <Page>
      <PostList />
    </Page>
  ) : (
    <Outlet />
  )
}
