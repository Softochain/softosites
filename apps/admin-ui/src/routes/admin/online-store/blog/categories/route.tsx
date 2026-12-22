import { createFileRoute, Outlet, useLocation } from '@tanstack/react-router'
import { CategoryList } from '@/screens/online-store/blog/categories/category-list'
import { Page } from '@/components/admin/page'

export const Route = createFileRoute('/admin/online-store/blog/categories')({ component: BlogCategoriesRoute })

function BlogCategoriesRoute() {
  const pathname = useLocation({ select: (location) => location.pathname })
  return pathname === '/admin/online-store/blog/categories' ? (
    <Page>
      <CategoryList />
    </Page>
  ) : (
    <Outlet />
  )
}
