// "Add section": the sidebar's button and the preview's "+" between sections open this. Pick a type, it goes where the
// merchant asked (before/after a section, or after the selected one).
import { SearchIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export type AddableSection = {
  type: string
  name: string
  /** Where it comes from: the theme's own sections, or the shared library every theme gets */
  source: 'theme' | 'library'
  /** No more of it fits on the page (the type's limit) */
  full: boolean
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  sections: AddableSection[]
  /** Default "Add section" */
  title?: string
  onPick: (type: string) => void
  /** Extra tabs' content (saved sections, AI), shown under the list */
  children?: React.ReactNode
}

export function AddSectionDialog({ open, onOpenChange, sections, title, onPick, children }: Props) {
  const [query, setQuery] = useState('')
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? sections.filter((s) => s.name.toLowerCase().includes(q) || s.type.includes(q)) : sections
  }, [query, sections])
  const groups = [
    { title: 'Theme sections', items: shown.filter((s) => s.source === 'theme') },
    { title: 'Section library', items: shown.filter((s) => s.source === 'library') },
  ].filter((g) => g.items.length > 0)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery('')
        onOpenChange(next)
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title ?? 'Add section'}</DialogTitle>
          <DialogDescription>Pick a section. It shows in the preview right away; buyers see it once you publish.</DialogDescription>
        </DialogHeader>
        <label className="relative block">
          <span className="sr-only">Search sections</span>
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sections…"
            className="pl-8"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        {groups.map((group) => (
          <section key={group.title} className="space-y-1">
            <h3 className="px-1 text-xs font-medium text-muted-foreground">{group.title}</h3>
            <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {group.items.map((s) => (
                <li key={`${s.source}:${s.type}`}>
                  <button
                    type="button"
                    disabled={s.full}
                    onClick={() => {
                      onPick(s.type)
                      setQuery('')
                    }}
                    className={cn(
                      'flex min-h-11 w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm',
                      'hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      'disabled:cursor-not-allowed disabled:opacity-50',
                    )}
                  >
                    <span className="truncate">{s.name}</span>
                    {s.full && <span className="shrink-0 text-xs text-muted-foreground">Added</span>}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {groups.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">No section matches “{query}”.</p>
        )}
        {children}
      </DialogContent>
    </Dialog>
  )
}
