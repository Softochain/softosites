// Alternate templates (Shopify's `product.offer`): a product, collection or page can use its own arrangement of
// sections instead of the default one. Creating one copies the base page's sections; "Assigned to" picks the items
// that use it (shop-wide, saved at once: an item whose theme has no such template falls back to the default).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FilePlus2Icon, Trash2Icon } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import {
  THEME_TEMPLATE_BASES,
  ThemeTemplateSuffix,
  parseTemplatePageId,
  templatePageId,
  type ThemeTemplateBase,
} from '@shopnex/storefront-sdk/theme'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { client, orpc } from '@/lib/orpc'

const KIND_LABELS: Record<ThemeTemplateBase, string> = {
  product: 'Product',
  collection: 'Collection',
  page: 'Content page',
}
const KIND_PLURAL: Record<ThemeTemplateBase, string> = {
  product: 'products',
  collection: 'collections',
  page: 'pages',
}

type Props = {
  /** The page open in the editor */
  page: string
  /** Page ids the document already has (a new template's name must be free) */
  existing: string[]
  onCreate: (base: ThemeTemplateBase, id: string) => void
  onDelete: (id: string) => void
}

export function TemplatePanel({ page, existing, onCreate, onDelete }: Props) {
  const parsed = parseTemplatePageId(page)
  const [creating, setCreating] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  return (
    <div className="mb-3 space-y-2">
      {parsed?.suffix && (
        <div className="rounded-md border p-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Assigned to</h3>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Delete template"
              title="Delete template"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2Icon />
            </Button>
          </div>
          <Assignments base={parsed.base} template={page} />
        </div>
      )}
      <Button variant="outline" size="sm" className="w-full" onClick={() => setCreating(true)}>
        <FilePlus2Icon />
        Create template
      </Button>
      <CreateTemplateDialog
        open={creating}
        onOpenChange={setCreating}
        initialBase={parsed?.base ?? 'product'}
        existing={existing}
        onCreate={(base, id) => {
          onCreate(base, id)
          setCreating(false)
        }}
      />
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this template?</DialogTitle>
            <DialogDescription>
              Items assigned to it use the default template once you publish. You can undo this in the editor.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmDelete(false)
                onDelete(page)
              }}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function CreateTemplateDialog({
  open,
  onOpenChange,
  initialBase,
  existing,
  onCreate,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialBase: ThemeTemplateBase
  existing: string[]
  onCreate: (base: ThemeTemplateBase, id: string) => void
}) {
  const [base, setBase] = useState<ThemeTemplateBase>(initialBase)
  const [name, setName] = useState('')
  const inputId = useId()
  const suffix = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
  const id = templatePageId(base, suffix)
  const problem = !suffix
    ? null
    : !ThemeTemplateSuffix.safeParse(suffix).success
      ? 'Start with a letter or digit; use letters, digits, - and _'
      : existing.includes(id)
        ? 'There is already a template with this name'
        : null
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setBase(initialBase)
          setName('')
        }
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (suffix && !problem) onCreate(base, id)
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>Create template</DialogTitle>
            <DialogDescription>
              A different layout for some {KIND_PLURAL[base]}, like a landing-style offer page. It starts as a copy of
              the default.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label>For</Label>
            <Select
              items={THEME_TEMPLATE_BASES.map((value) => ({ value, label: KIND_LABELS[value] }))}
              value={base}
              onValueChange={(next) => next && setBase(next as ThemeTemplateBase)}
            >
              <SelectTrigger className="w-full" aria-label="Template for">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {THEME_TEMPLATE_BASES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {KIND_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={inputId}>Name</Label>
            <Input
              id={inputId}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="offer"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!problem}
            />
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {problem ?? (suffix ? `Saved as ${id}` : 'For example: offer, bundle, landing')}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!suffix || !!problem}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type Option = { id: string; title: string }

function useItems(base: ThemeTemplateBase, search: string) {
  const products = useQuery({
    ...orpc.admin.products.list.queryOptions({ input: { limit: 50, search: search || undefined } }),
    enabled: base === 'product',
  })
  const collections = useQuery({
    ...orpc.admin.collections.list.queryOptions({ input: { limit: 100, offset: 0 } }),
    enabled: base === 'collection',
  })
  const pages = useQuery({ ...orpc.admin.pages.list.queryOptions(), enabled: base === 'page' })
  const query = base === 'product' ? products : base === 'collection' ? collections : pages
  const raw: Option[] =
    base === 'product'
      ? (products.data?.items ?? [])
      : base === 'collection'
        ? (collections.data ?? [])
        : (pages.data ?? [])
  const needle = search.trim().toLowerCase()
  // Products are searched by the server; the short lists here
  const items = base === 'product' || !needle ? raw : raw.filter((i) => i.title.toLowerCase().includes(needle))
  return { items: items.map(({ id, title }) => ({ id, title })), isPending: query.isPending, error: query.error }
}

function Assignments({ base, template }: { base: ThemeTemplateBase; template: string }) {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const assignments = useQuery({
    queryKey: ['theme-template-assignments', base],
    queryFn: () => client.admin.themes.templateAssignments({ resourceType: base }),
    staleTime: 0,
  })
  const items = useItems(base, search)
  const usedBy = new Map((assignments.data ?? []).map((a) => [a.resourceId, a.template]))
  const assign = useMutation({
    mutationFn: (input: { resourceId: string; on: boolean }) =>
      client.admin.themes.assignTemplate({
        resourceType: base,
        resourceIds: [input.resourceId],
        template: input.on ? template : null,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['theme-template-assignments', base] }),
    onError: (error) => toast.error(error.message),
  })
  const count = [...usedBy.values()].filter((t) => t === template).length

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {count === 0 ? `No ${KIND_PLURAL[base]} use this template yet.` : `${count} ${KIND_PLURAL[base]} use it.`}{' '}
        Saved right away; buyers see the layout once the theme is published.
      </p>
      <Input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={`Search ${KIND_PLURAL[base]}`}
        aria-label={`Search ${KIND_PLURAL[base]}`}
        className="h-8"
      />
      {items.error ? (
        <p className="text-xs text-destructive">{items.error.message}</p>
      ) : items.isPending || assignments.isPending ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : items.items.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nothing found.</p>
      ) : (
        <ul className="max-h-56 space-y-0.5 overflow-y-auto">
          {items.items.map((item) => {
            const current = usedBy.get(item.id)
            const checked = current === template
            return (
              <li key={item.id}>
                <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-primary"
                    checked={checked}
                    disabled={assign.isPending}
                    onChange={(e) => assign.mutate({ resourceId: item.id, on: e.target.checked })}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.title}</span>
                    {current && !checked && (
                      <span className="block truncate text-xs text-muted-foreground">Uses {current}</span>
                    )}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
