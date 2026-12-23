import { useQuery } from '@tanstack/react-query'
import { AlertTriangleIcon } from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { orpc } from '@/lib/orpc'

const PAGE = 20

// Variants at or below their low-stock level, fewest units first
export function LowStockDialog() {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const { data, isPending, error } = useQuery({
    ...orpc.admin.products.lowStock.queryOptions({ input: { limit: PAGE, offset: (page - 1) * PAGE } }),
    enabled: open,
  })
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE))
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setPage(1)
      }}
    >
      <DialogTrigger render={<Button variant="outline" />}>
        <AlertTriangleIcon />
        Low stock
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Low stock</DialogTitle>
          <DialogDescription>Variants at or below their low-stock level. Set the level per variant in the bulk editor.</DialogDescription>
        </DialogHeader>
        {isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : error ? (
          <p className="text-sm text-destructive">Could not load the list.</p>
        ) : data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing is running low.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1">Product</th>
                <th>SKU</th>
                <th className="text-right">In stock</th>
                <th className="text-right">Alert at</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.variantId} className="border-t">
                  <td className="py-1">
                    {i.productTitle}
                    {i.variantTitle && i.variantTitle !== 'Default' ? ` · ${i.variantTitle}` : ''}
                    {i.soldOut && (
                      <Badge variant="outline" className="ml-2">
                        Sold out
                      </Badge>
                    )}
                  </td>
                  <td className="font-mono text-xs">{i.sku ?? '—'}</td>
                  <td className="text-right tabular-nums">{i.inventoryQuantity}</td>
                  <td className="text-right tabular-nums">{i.threshold}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && data.total > PAGE && (
          <div className="flex items-center justify-between text-sm">
            <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span>
              {page} / {pages}
            </span>
            <Button variant="ghost" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
