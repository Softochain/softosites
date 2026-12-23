import { useMutation, useQueryClient } from '@tanstack/react-query'
import { TableIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { formatMinorInput, toMinor } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'

type Product = Outputs['admin']['products']['list']['items'][number]
type Policy = 'deny' | 'continue'
type Status = 'draft' | 'active' | 'archived'

interface Row {
  variantId: string
  productId: string
  label: string
  price: string
  compareAt: string
  stock: string
  policy: Policy
  threshold: string
  status: Status
  first: boolean
}

const toRows = (products: Product[], currency: string): Row[] =>
  products.flatMap((p) =>
    p.variants.map((v, i) => ({
      variantId: v.id,
      productId: p.id,
      label: v.title && v.title !== 'Default' ? `${p.title} · ${v.title}` : p.title,
      price: formatMinorInput(v.priceCents, currency),
      compareAt: formatMinorInput(v.compareAtPriceCents, currency),
      stock: v.inventoryQuantity == null ? '' : String(v.inventoryQuantity),
      policy: (v.inventoryPolicy ?? 'deny') as Policy,
      threshold: v.lowStockThreshold == null ? '' : String(v.lowStockThreshold),
      status: p.status as Status,
      first: i === 0,
    })),
  )

/** Builds the rows the server should change: only the cells that differ from what was loaded */
export function changedRows(before: Row[], after: Row[], currency: string) {
  const out: Record<string, unknown>[] = []
  const wholeOrNull = (text: string) => (text.trim() === '' ? null : Number(text))
  for (const [i, row] of after.entries()) {
    const was = before[i]!
    const patch: Record<string, unknown> = {}
    if (row.price !== was.price) patch.priceCents = toMinor(row.price, currency)
    if (row.compareAt !== was.compareAt) patch.compareAtPriceCents = toMinor(row.compareAt, currency)
    if (row.stock !== was.stock) patch.inventoryQuantity = wholeOrNull(row.stock)
    if (row.policy !== was.policy) patch.inventoryPolicy = row.policy
    if (row.threshold !== was.threshold) patch.lowStockThreshold = wholeOrNull(row.threshold)
    if (row.status !== was.status) patch.status = row.status
    if (Object.keys(patch).length) out.push({ variantId: row.variantId, ...patch })
  }
  return out
}

// A spreadsheet over the products on the page: edit cells, one save applies all or nothing
export function BulkEditorDialog({ products, currency }: { products: Product[]; currency: string }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [before, setBefore] = useState<Row[]>([])
  const [rows, setRows] = useState<Row[]>([])
  const save = useMutation(orpc.admin.products.bulkUpdate.mutationOptions())
  const patch = (i: number, change: Partial<Row>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...change } : r)))
  const changes = changedRows(before, rows, currency)

  async function onSave() {
    const bad = changes.find((c) => ('priceCents' in c && Number.isNaN(c.priceCents)) || ('compareAtPriceCents' in c && Number.isNaN(c.compareAtPriceCents)))
    if (bad) return toast.error('A price is not a valid amount')
    try {
      await save.mutateAsync({ rows: changes as never })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.key() })
      toast.success(`${changes.length} variant${changes.length === 1 ? '' : 's'} updated`)
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save, nothing was changed')
    }
  }

  const cell = 'h-8 w-24 text-right tabular-nums'
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          const loaded = toRows(products, currency)
          setBefore(loaded)
          setRows(loaded)
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" />}>
        <TableIcon />
        Bulk edit
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] max-w-6xl overflow-y-auto sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>Bulk edit</DialogTitle>
          <DialogDescription>
            Edit price, stock and status for the products on this page. Everything saves together, or nothing does.
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-2">Variant</th>
                <th>Price</th>
                <th>Compare-at</th>
                <th>Stock</th>
                <th>When sold out</th>
                <th>Low stock at</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.variantId} className="border-t">
                  <td className="max-w-64 truncate py-1 pr-2" title={r.label}>
                    {r.label}
                  </td>
                  <td>
                    <Input className={cell} value={r.price} onChange={(e) => patch(i, { price: e.target.value })} />
                  </td>
                  <td>
                    <Input className={cell} value={r.compareAt} onChange={(e) => patch(i, { compareAt: e.target.value })} />
                  </td>
                  <td>
                    <Input
                      className={cell}
                      inputMode="numeric"
                      placeholder="Not tracked"
                      value={r.stock}
                      onChange={(e) => patch(i, { stock: e.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      className="h-8 rounded-md border bg-background px-2"
                      value={r.policy}
                      onChange={(e) => patch(i, { policy: e.target.value as Policy })}
                    >
                      <option value="deny">Stop selling</option>
                      <option value="continue">Keep selling</option>
                    </select>
                  </td>
                  <td>
                    <Input className={cell} inputMode="numeric" value={r.threshold} onChange={(e) => patch(i, { threshold: e.target.value })} />
                  </td>
                  <td>
                    {r.first && (
                      <select
                        className="h-8 rounded-md border bg-background px-2"
                        value={r.status}
                        onChange={(e) => patch(i, { status: e.target.value as Status })}
                      >
                        <option value="active">Active</option>
                        <option value="draft">Draft</option>
                        <option value="archived">Archived</option>
                      </select>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">{changes.length} changed</span>
          <Button onClick={onSave} disabled={changes.length === 0 || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
