// Online store → Blog: the shop's articles, newest first. Storefronts show published ones at /blog/{handle}; scheduled
// ones appear on their publish date.
import { useQuery } from '@tanstack/react-query'
import { FolderTreeIcon, NewspaperIcon, PlusIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/lib/format'
import { client, orpc, type Outputs } from '@/lib/orpc'
import { POST_STATUS_LABELS, postStatus, type PostStatus } from './post-status'

type Post = Outputs['admin']['blogPosts']['list'][number]

const STATUS_VARIANT: Record<PostStatus, 'outline' | 'secondary' | 'default'> = {
  draft: 'outline',
  scheduled: 'secondary',
  published: 'default',
}

export function PostList() {
  const { data, error, isPending } = useQuery(orpc.admin.blogPosts.list.queryOptions())
  const { data: categories } = useQuery(orpc.admin.blogCategories.list.queryOptions())
  const categoryTitle = new Map((categories ?? []).map((c) => [c.id, c.title]))

  const col = columnHelper<Post>()
  const columns = [
    col.accessor('title', {
      header: 'Title',
      cell: ({ row: { original: p } }) => (
        <Link to="/admin/online-store/blog/$id" params={{ id: p.id }} className="font-medium hover:underline">
          {p.title}
        </Link>
      ),
    }),
    col.accessor('publishedAt', {
      id: 'status',
      header: 'Status',
      cell: ({ getValue }) => {
        const status = postStatus(getValue())
        return <Badge variant={STATUS_VARIANT[status]}>{POST_STATUS_LABELS[status]}</Badge>
      },
    }),
    col.accessor('categoryId', {
      header: 'Category',
      cell: ({ getValue }) => {
        const id = getValue()
        return id ? (categoryTitle.get(id) ?? '') : <span className="text-muted-foreground">None</span>
      },
    }),
    col.accessor((p) => p.publishedAt ?? p.updatedAt, {
      id: 'date',
      header: 'Date',
      cell: ({ getValue }) => formatDate(getValue()),
      meta: { className: 'text-right' },
    }),
  ]

  const addButton = (
    <Button nativeButton={false} render={<Link to="/admin/online-store/blog/$id" params={{ id: 'new' }} />}>
      <PlusIcon />
      Add post
    </Button>
  )
  const actions = (
    <>
      <Button variant="outline" nativeButton={false} render={<Link to="/admin/online-store/blog/categories" />}>
        <FolderTreeIcon />
        Categories
      </Button>
      {addButton}
    </>
  )

  return (
    <div className="space-y-4">
      <PageHeader title="Blog" actions={actions} />
      <DataTable
        countKey="blogPosts"
        columns={columns}
        data={data}
        getRowId={(p) => p.id}
        isPending={isPending}
        error={error}
        blank={
          <EmptyState icon={NewspaperIcon} title="Write your first blog post" action={addButton}>
            News, guides and stories for your customers. Group posts into categories and tag them.
          </EmptyState>
        }
        bulkDelete={{
          entity: 'blog post',
          remove: (ids) => client.admin.blogPosts.deleteMany({ ids }),
          invalidate: orpc.admin.blogPosts.key(),
        }}
      />
    </div>
  )
}
