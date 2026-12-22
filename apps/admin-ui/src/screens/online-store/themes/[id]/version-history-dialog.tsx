// Version history: what went live at each publish. Restoring one makes it the draft (the preview shows it, buyers see
// it once it's published again), and it can be undone like any edit.
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { ThemeDocument } from '@shopnex/storefront-sdk/theme'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatDateTime } from '@/lib/format'
import { client } from '@/lib/orpc'

type Props = {
  copyId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The restored document, already saved as the draft */
  onRestored: (draft: ThemeDocument) => void
}

export function VersionHistoryDialog({ copyId, open, onOpenChange, onRestored }: Props) {
  const versions = useQuery({
    queryKey: ['theme-versions', copyId],
    queryFn: () => client.admin.themes.versions({ id: copyId }),
    enabled: open,
    staleTime: 0,
  })
  const restore = useMutation({
    mutationFn: (versionId: string) => client.admin.themes.restoreVersion({ id: copyId, versionId }),
    onSuccess: ({ draft }) => {
      onRestored(draft)
      onOpenChange(false)
      toast.success('Version restored to your draft. Publish to make it live.')
    },
    onError: (error) => toast.error(error.message),
  })
  const list = versions.data ?? []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>
            Every publish is kept (the newest 30). Restoring one puts it in your draft; nothing changes for buyers until
            you publish.
          </DialogDescription>
        </DialogHeader>
        {versions.isPending ? (
          <p className="py-4 text-sm text-muted-foreground" aria-live="polite">
            Loading…
          </p>
        ) : versions.isError ? (
          <p className="py-4 text-sm text-destructive">Couldn’t load the history: {versions.error.message}</p>
        ) : list.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">No published versions yet. Each publish adds one.</p>
        ) : (
          <ol className="divide-y rounded-md border">
            {list.map((v, i) => (
              <li key={v.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block tabular-nums">{formatDateTime(v.publishedAt)}</span>
                  {i === 0 && <span className="text-xs text-muted-foreground">Latest publish</span>}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate(v.id)}
                >
                  {restore.isPending && restore.variables === v.id ? 'Restoring…' : 'Restore'}
                </Button>
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  )
}
