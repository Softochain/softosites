// Online store → Landing pages: ad pages for one product or several, each with its own order form. Shows the orders
// and revenue each page brought in.
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { MegaphoneIcon, PlusIcon } from 'lucide-react'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { client, orpc, type Outputs } from '@/lib/orpc'

type Landing = Outputs['admin']['landingPages']['list'][number]

export function LandingList({ currency }: { currency: string }) {
  const { data, error, isPending } = useQuery(orpc.admin.landingPages.list.queryOptions())
  const { data: templates } = useQuery(orpc.admin.landingPages.templates.queryOptions())
  const templateName = (id: string) => templates?.find((t) => t.id === id)?.name ?? id

  const col = columnHelper<Landing>()
  const columns = [
    col.accessor('title', {
      header: 'Page',
      cell: ({ row: { original: p } }) => (
        <span className="flex items-center gap-2">
          <Link
            to="/admin/online-store/landing-pages/$id"
            params={{ id: p.id }}
            className="font-medium hover:underline"
          >
            {p.title}
          </Link>
          {p.status === 'draft' && <Badge variant="outline">Draft</Badge>}
        </span>
      ),
    }),
    col.accessor('slug', {
      header: 'URL',
      cell: ({ getValue }) => <span className="font-mono text-sm text-muted-foreground">/lp/{getValue()}</span>,
    }),
    col.accessor('template', {
      header: 'Template',
      cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{templateName(getValue())}</span>,
    }),
    col.accessor('orders', { header: 'Orders', meta: { className: 'text-right tabular-nums' } }),
    col.accessor('revenueCents', {
      header: 'Revenue',
      cell: ({ getValue }) => formatMoney(getValue(), currency),
      meta: { className: 'text-right tabular-nums' },
    }),
    col.accessor('updatedAt', {
      header: 'Updated',
      cell: ({ getValue }) => formatDate(getValue()),
      meta: { className: 'text-right' },
    }),
  ]

  const addButton = (
    <Button nativeButton={false} render={<Link to="/admin/online-store/landing-pages/new" />}>
      <PlusIcon />
      Create landing page
    </Button>
  )

  return (
    <div className="space-y-4">
      <PageHeader
        title="Landing pages"
        description="One page per ad: a ready-made layout filled with your product, and an order form on the page."
        actions={addButton}
      />
      <DataTable
        columns={columns}
        data={data}
        getRowId={(p) => p.id}
        isPending={isPending}
        error={error}
        blank={
          <EmptyState icon={MegaphoneIcon} title="Make a page for your next ad" action={addButton}>
            Pick a template, choose one product or several, and share the link in your Facebook or TikTok ad. Buyers
            order on the page with cash on delivery.
          </EmptyState>
        }
        bulkDelete={{
          entity: 'landing page',
          remove: async (ids) => {
            for (const id of ids) await client.admin.landingPages.delete({ id })
          },
          invalidate: orpc.admin.landingPages.key(),
        }}
      />
    </div>
  )
}
