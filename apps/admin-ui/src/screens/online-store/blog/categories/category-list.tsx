// Online store → Blog → Categories: groups of posts, shown at /blog/category/{handle}. Deleting one keeps its posts.
import { useQuery } from '@tanstack/react-query'
import { FolderTreeIcon, PlusIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'

type Category = Outputs['admin']['blogCategories']['list'][number]

const back = { to: '/admin/online-store/blog', label: 'Blog' } as const

export function CategoryList() {
  const { data, error, isPending } = useQuery(orpc.admin.blogCategories.list.queryOptions())

  const col = columnHelper<Category>()
  const columns = [
    col.accessor('title', {
      header: 'Title',
      cell: ({ row: { original: c } }) => (
        <Link
          to="/admin/online-store/blog/categories/$id"
          params={{ id: c.id }}
          className="font-medium hover:underline"
        >
          {c.title}
        </Link>
      ),
    }),
    col.accessor('handle', {
      header: 'URL',
      cell: ({ getValue }) => (
        <span className="font-mono text-sm text-muted-foreground">/blog/category/{getValue()}</span>
      ),
    }),
    col.accessor('updatedAt', {
      header: 'Updated',
      cell: ({ getValue }) => formatDate(getValue()),
      meta: { className: 'text-right' },
    }),
  ]

  const addButton = (
    <Button nativeButton={false} render={<Link to="/admin/online-store/blog/categories/$id" params={{ id: 'new' }} />}>
      <PlusIcon />
      Add category
    </Button>
  )

  return (
    <div className="space-y-4">
      <PageHeader back={back} title="Blog categories" actions={addButton} />
      <DataTable
        countKey="blogCategories"
        columns={columns}
        data={data}
        getRowId={(c) => c.id}
        isPending={isPending}
        error={error}
        blank={
          <EmptyState icon={FolderTreeIcon} title="Add your first category" action={addButton}>
            Categories group your blog posts, like News, Guides or Recipes. Each has its own page on the storefront.
          </EmptyState>
        }
      />
    </div>
  )
}
