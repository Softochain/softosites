import { useMutation, useQueryClient } from '@tanstack/react-query'
import { DownloadIcon, UploadIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { downloadCsv } from '@/lib/csv'
import { client, orpc, type Outputs } from '@/lib/orpc'

type Status = 'all' | 'active' | 'draft' | 'archived'

export function ShopifyExportDialog() {
  const [status, setStatus] = useState<Status>('all')
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try {
      const { csv } = await client.admin.products.exportCsv(status === 'all' ? {} : { status })
      downloadCsv(csv, 'products-shopify')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Export failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        <DownloadIcon />
        Export (Shopify CSV)
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export products</DialogTitle>
          <DialogDescription>A Shopify product CSV, one row per variant. You can import it into Shopify or back here.</DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 text-sm">
          Products
          <select className="h-8 rounded-md border bg-background px-2" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            <option value="all">All</option>
            <option value="active">Active only</option>
            <option value="draft">Drafts only</option>
            <option value="archived">Archived only</option>
          </select>
        </label>
        <Button onClick={run} disabled={busy}>
          {busy ? 'Preparing…' : 'Download CSV'}
        </Button>
      </DialogContent>
    </Dialog>
  )
}

type Result = Outputs['admin']['products']['importCsv']

export function ShopifyImportDialog() {
  const queryClient = useQueryClient()
  const [csv, setCsv] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const run = useMutation(orpc.admin.products.importCsv.mutationOptions())

  async function onFile(file: File | undefined) {
    setResult(null)
    if (!file) return
    setName(file.name)
    setCsv(await file.text())
  }
  async function onImport() {
    if (!csv) return
    try {
      const out = await run.mutateAsync({ csv })
      setResult(out)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.key() })
      toast.success(`${out.created} created, ${out.updated} updated`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Import failed')
    }
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setCsv(null)
          setName('')
          setResult(null)
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" />}>
        <UploadIcon />
        Import (Shopify CSV)
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import products</DialogTitle>
          <DialogDescription>
            Products with a new handle are created; products whose handle exists are updated. Rows with problems are listed, the rest import.
          </DialogDescription>
        </DialogHeader>
        <input type="file" accept=".csv,text/csv" onChange={(e) => void onFile(e.target.files?.[0])} className="text-sm" />
        {result && (
          <div className="space-y-2 text-sm">
            <p>
              {result.created} created, {result.updated} updated, {result.problems.length} with problems.
            </p>
            {result.problems.length > 0 && (
              <ul className="max-h-48 space-y-1 overflow-y-auto text-destructive">
                {result.problems.map((p, i) => (
                  <li key={i}>
                    Line {p.line}
                    {p.handle ? ` (${p.handle})` : ''}: {p.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <Button onClick={onImport} disabled={!csv || run.isPending}>
          {run.isPending ? 'Importing…' : name ? `Import ${name}` : 'Choose a file'}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
