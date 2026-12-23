// Saved sections: a section the merchant set up once (its settings and blocks) and keeps, to add again on any page of
// any copy of the theme. "Save section" in the section's settings keeps it; the Add section dialog lists them.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkPlusIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { ThemeDefinition, ThemeSection } from '@shopnex/storefront-sdk/theme'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { client } from '@/lib/orpc'
import { cn } from '@/lib/utils'

const savedKey = (themeId: string) => ['theme-saved-sections', themeId]

/** The saved sections of the theme, under the Add section dialog's list. Unknown types (a section the theme dropped) are left out. */
export function SavedSectionList({
  themeId,
  definition,
  onPick,
}: {
  themeId: string
  definition: ThemeDefinition
  onPick: (section: ThemeSection) => void
}) {
  const queryClient = useQueryClient()
  const saved = useQuery({
    queryKey: savedKey(themeId),
    queryFn: () => client.admin.themes.savedSections({ themeId }),
  })
  const remove = useMutation({
    mutationFn: (id: string) => client.admin.themes.deleteSavedSection({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: savedKey(themeId) }),
    onError: (error) => toast.error(error.message),
  })
  const list = (saved.data ?? []).filter((s) => s.section.type in definition.sections)
  if (saved.isPending || list.length === 0) return null

  return (
    <section className="space-y-1">
      <h3 className="px-1 text-xs font-medium text-muted-foreground">Saved sections</h3>
      <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
        {list.map((s) => (
          <li key={s.id} className="flex items-stretch gap-1">
            <button
              type="button"
              onClick={() => onPick(s.section)}
              className={cn(
                'flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-md border px-3 py-2 text-left text-sm',
                'hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              )}
            >
              <span className="truncate">{s.name}</span>
              <span className="truncate text-xs text-muted-foreground">{definition.sections[s.section.type]!.name}</span>
            </button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="self-center"
              disabled={remove.isPending}
              onClick={() => remove.mutate(s.id)}
              aria-label={`Delete saved section ${s.name}`}
              title="Delete saved section"
            >
              <Trash2Icon />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** "Save section": keeps the selected section, with a name the merchant picks */
export function SaveSectionButton({
  themeId,
  section,
  defaultName,
}: {
  themeId: string
  section: ThemeSection
  defaultName: string
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(defaultName)
  const save = useMutation({
    mutationFn: () => client.admin.themes.saveSection({ themeId, name: name.trim(), section }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: savedKey(themeId) })
      setOpen(false)
      toast.success('Section saved. Add it from "Add section" on any page.')
    },
    onError: (error) => toast.error(error.message),
  })

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => {
          setName(defaultName)
          setOpen(true)
        }}
        aria-label="Save section"
        title="Save section to reuse it"
      >
        <BookmarkPlusIcon />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim()) save.mutate()
            }}
          >
            <DialogHeader>
              <DialogTitle>Save section</DialogTitle>
              <DialogDescription>
                Keeps its settings and blocks, so you can add it again on any page of this theme.
              </DialogDescription>
            </DialogHeader>
            <label className="block space-y-1 text-sm">
              <span className="font-medium">Name</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus required />
            </label>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={save.isPending || !name.trim()}>
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
