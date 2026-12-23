// Theme editor (Shopify-style): sections on the left, the real storefront in the middle, the selected
// section's (or the theme's) settings on the right. Every change autosaves the draft and reloads the
// preview; Publish makes the draft what buyers see (for an unpublished copy: it becomes the live theme).
import { useMutation } from '@tanstack/react-query'
import {
  ChevronLeftIcon,
  HistoryIcon,
  MonitorIcon,
  PaletteIcon,
  Redo2Icon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
  Undo2Icon,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  MAX_SECTION_BLOCKS,
  THEME_MAIN_SECTION,
  THEME_STATIC_PAGE,
  applyPreset,
  defaultTemplateSections,
  globalSectionGroup,
  isLibrarySection,
  parseTemplatePageId,
  type ThemeTemplateBase,
  resolveDocument,
  resolveGlobalSections,
  resolveSettings,
  type ThemeBlock,
  type ThemeDefinition,
  type ThemeDocument,
  type ThemeSection,
  type ThemeSectionGroup,
  type ThemeSettingValue,
} from '@shopnex/storefront-sdk/theme'
import { Button } from '@/components/ui/button'
import { Workspace, WorkspaceBody } from '@/components/admin/workspace'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { client } from '@/lib/orpc'
import { cn } from '@/lib/utils'
import type { ThemeAddPosition, ThemePreviewLabel } from '@shopnex/storefront-sdk/theme-preview'
import { AddSectionDialog, type AddableSection } from './add-section-dialog'
import { VersionHistoryDialog } from './version-history-dialog'
import { SaveSectionButton, SavedSectionList } from './saved-sections'
import { GenerateSection, GenerateSectionButton } from './ai-section'
import {
  canRedo,
  canUndo,
  createHistory,
  historyShortcut,
  record,
  redo as redoStep,
  undo as undoStep,
  type History,
} from '../editor-history'
import { PreviewFrame } from './preview-frame'
import { ThemeHeader, ThemeSaveStatus, ViewControls, type SaveState } from './theme-header'
import { ItemList, SectionList, TEMPLATE_CONTENT_NAME } from './section-list'
import { TemplatePanel } from './template-panel'
import { SettingFields } from './setting-fields'
import { StylePicker } from './style-picker'
import { PreviewPageSelect } from '../preview-page-select'
import { pageLabel, previewPagePath, type PreviewCatalog } from '../preview-pages'

const HOME = 'home'
const AUTOSAVE_MS = 700

type Props = {
  definition: ThemeDefinition
  previewCatalog: PreviewCatalog
  storefrontUrl: string
  /** The library copy being edited */
  theme: { id: string; name: string; live: boolean }
  initialDraft: ThemeDocument
  initialPublished: ThemeDocument | null
}

// jsonb doesn't keep key order, so compare documents with sorted keys
const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )

type PreviewDevice = 'desktop' | 'tablet' | 'mobile'
const DEVICES = [
  { id: 'desktop', label: 'Desktop', Icon: MonitorIcon },
  { id: 'tablet', label: 'Tablet', Icon: TabletIcon },
  { id: 'mobile', label: 'Mobile', Icon: SmartphoneIcon },
] as const

type Pane = 'sections' | 'preview' | 'settings'

/** The pane switcher: all three panes on a phone; on a tablet the preview is always shown, so sections or settings */
function EditorTabs({ value, onChange }: { value: Pane; onChange: (pane: Pane) => void }) {
  const tabs: { id: Pane; label: string; phoneOnly?: boolean }[] = [
    { id: 'sections', label: 'Sections' },
    { id: 'preview', label: 'Preview', phoneOnly: true },
    { id: 'settings', label: 'Settings' },
  ]
  // On a tablet "preview" isn't a pane of its own: the sections pane shows beside it
  const current = value === 'preview' ? 'sections' : value
  return (
    <div role="tablist" className="flex shrink-0 border-b lg:hidden">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          onClick={() => onChange(tab.id)}
          className={cn(
            'min-h-11 flex-1 border-b-2 py-2 text-sm font-medium text-muted-foreground',
            value === tab.id ? 'border-primary text-foreground' : 'border-transparent',
            tab.phoneOnly && 'md:hidden',
            current === tab.id && 'md:border-primary md:text-foreground',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

/** Where the section shows: every device, or only desktop or mobile (narrower than 750px), as in Shopify */
function VisibilityControl({
  value,
  onChange,
}: {
  value: ThemeSection['visibility']
  onChange: (value: ThemeSection['visibility']) => void
}) {
  const options = [
    { value: undefined, label: 'All devices' },
    { value: 'desktop', label: 'Desktop only' },
    { value: 'mobile', label: 'Mobile only' },
  ] as const
  return (
    <div className="space-y-1.5">
      <h3 className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Show on</h3>
      <div role="radiogroup" aria-label="Show on" className="grid grid-cols-3 gap-1 rounded-md border p-0.5">
        {options.map((o) => (
          <button
            key={o.label}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              'min-h-9 rounded px-2 text-xs font-medium text-muted-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              value === o.value ? 'bg-secondary text-foreground' : 'hover:bg-accent',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

const newSectionId = () => `s${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
const newBlockId = () => `b${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`

export function ThemeEditor({
  definition,
  previewCatalog,
  storefrontUrl,
  theme,
  initialDraft,
  initialPublished,
}: Props) {
  const id = theme.id
  const [live, setLive] = useState(theme.live)
  // As the storefront reads them (sections saved before blocks get theirs, the theme's global sections are complete), and
  // both the same way, so an untouched theme isn't "changed". Nothing is saved until the merchant edits.
  const [draft, setDraft] = useState(() => resolveDocument(definition, initialDraft))
  const [published, setPublished] = useState(() => initialPublished && resolveDocument(definition, initialPublished))
  const [page, setPage] = useState(HOME in definition.pages ? HOME : (Object.keys(definition.pages)[0] ?? HOME))
  const [selected, setSelected] = useState<string | null>(null) // section id; null = theme settings
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null) // a block of the selected section
  const [device, setDevice] = useState<PreviewDevice>('desktop')
  // On a phone one pane is shown at a time; on a tablet the preview and one side pane (sections or settings); from lg up
  // all three
  const [pane, setPane] = useState<Pane>('sections')
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [reloadKey, setReloadKey] = useState(0)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [confirmPublish, setConfirmPublish] = useState(false)
  // The add-section picker, and where the picked section goes (index in the page's sections)
  // Where "Add section" puts the new one: a position on the page, or the end of the header / start of the footer group
  const [adding, setAdding] = useState<{ at: number; group?: ThemeSectionGroup } | null>(null)
  // The AI dialog replaces the add-section dialog (never on top of it) and remembers where the section goes
  const [generating, setGenerating] = useState<{ at: number; group?: ThemeSectionGroup } | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [showVersions, setShowVersions] = useState(false)

  // ── autosave: one request at a time, always the latest document ──
  const latest = useRef(draft)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const inFlight = useRef<Promise<void> | null>(null)
  const dirty = useRef(false)

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current)
    if (inFlight.current) await inFlight.current
    if (!dirty.current) return true
    dirty.current = false
    setSaveState('saving')
    let ok = true
    inFlight.current = client.admin.themes
      .saveDraft({ id, document: latest.current })
      .then(() => {
        setReloadKey((k) => k + 1)
      })
      .catch((error) => {
        ok = false
        dirty.current = true
        toast.error(error instanceof Error ? error.message : 'Could not save')
      })
      .finally(() => {
        inFlight.current = null
      })
    await inFlight.current
    // More edits may have arrived while saving
    if (ok && dirty.current) return flush()
    setSaveState(ok ? 'saved' : 'error')
    return ok
  }, [id])

  // Shows a document and autosaves it, without touching undo history (undo/redo themselves)
  const apply = useCallback(
    (next: ThemeDocument) => {
      latest.current = next
      dirty.current = true
      setDraft(next)
      setSaveState('pending')
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, AUTOSAVE_MS)
    },
    [flush],
  )

  // ── undo / redo ──
  const history = useRef<History<ThemeDocument>>(createHistory(draft))
  /** An edit: one undo step (edits of the same `key` in quick succession merge into one) */
  const update = useCallback(
    (next: ThemeDocument, key?: string) => {
      history.current = record(history.current, next, { key })
      apply(next)
    },
    [apply],
  )
  const undo = useCallback(() => {
    if (!canUndo(history.current)) return
    history.current = undoStep(history.current)
    apply(history.current.present)
  }, [apply])
  const redo = useCallback(() => {
    if (!canRedo(history.current)) return
    history.current = redoStep(history.current)
    apply(history.current.present)
  }, [apply])
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = historyShortcut(event)
      if (!shortcut) return
      // In a text field the browser's own undo edits the text
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return
      event.preventDefault()
      if (shortcut === 'undo') undo()
      else redo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [undo, redo])

  // Leaving with unsaved edits: let the browser ask
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current || inFlight.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  // ── document edits ──
  // A page the merchant hasn't edited yet shows the theme's default sections (as the storefront does)
  // A product, collection or page template the theme doesn't lay out starts as just its content (the `main` section)
  const pageSections = (id: string): ThemeSection[] => {
    const own = draft.pages[id]?.sections ?? definition.pages[id]?.sections
    if (own) return own
    const template = parseTemplatePageId(id)
    return template ? defaultTemplateSections(definition, template.base) : []
  }
  const setPageSections = (id: string, next: ThemeSection[], key?: string) =>
    update({ ...draft, pages: { ...draft.pages, [id]: { ...draft.pages[id], sections: next } } }, key)
  const sections = pageSections(page)
  const setSections = (next: ThemeSection[]) => setPageSections(page, next)
  // The theme's global sections ({% section %}), pinned above every page's own: a group the merchant can edit and
  // hide here, whichever page is open. Which sections it holds is the theme's to say.
  const groupDefinition = definition.pages[THEME_STATIC_PAGE]
  // Complete: a theme saved before it had a global section (the footer) still lists it, as the storefront shows it
  const group = groupDefinition ? resolveGlobalSections(definition, draft.pages[THEME_STATIC_PAGE]?.sections) : []
  // Which list a global section is in is its definition's to say (the footer group, else the header's)
  // (a section the merchant added to a group says which itself)
  const inFooter = (s: ThemeSection) => globalSectionGroup(definition, s) === 'footer'
  const headerGroup = group.filter((s) => !inFooter(s))
  const footerGroup = group.filter(inFooter)
  const setGroup = (header: ThemeSection[], footer: ThemeSection[]) =>
    setPageSections(THEME_STATIC_PAGE, [...header, ...footer])
  const pagePath = previewPagePath(page, definition, previewCatalog)
  const sectionNames: Record<string, string> = {
    ...Object.fromEntries(Object.entries(definition.sections).map(([type, def]) => [type, def.name])),
    [THEME_MAIN_SECTION]: TEMPLATE_CONTENT_NAME,
  }
  // Alternate templates: a new one copies its base page (with its content section where the theme doesn't lay it out)
  function createTemplate(base: ThemeTemplateBase, templateId: string) {
    const from = pageSections(base)
    const owned = base in definition.pages
    const copy =
      owned || from.some((s) => s.type === THEME_MAIN_SECTION)
        ? from
        : [...defaultTemplateSections(definition, base), ...from]
    update({ ...draft, pages: { ...draft.pages, [templateId]: { sections: structuredClone(copy) } } })
    setPage(templateId)
    setSelected(null)
    setSelectedBlockId(null)
  }
  // Undoing a template's creation (or restoring a version without it) leaves its base open
  const openTemplate = parseTemplatePageId(page)
  const templateGone = !!openTemplate?.suffix && !(page in draft.pages)
  useEffect(() => {
    if (templateGone && openTemplate) setPage(openTemplate.base)
  }, [templateGone, openTemplate])
  function deleteTemplate(templateId: string) {
    const { [templateId]: _removed, ...pages } = draft.pages
    update({ ...draft, pages })
    setPage(parseTemplatePageId(templateId)?.base ?? HOME)
    setSelected(null)
    setSelectedBlockId(null)
  }
  // What the preview shows when the pointer is over a section: its name, and "+" around the page's own sections
  const labelSource = JSON.stringify([sections.map((s) => [s.id, s.type]), group.map((s) => [s.id, s.type])])
  const previewLabels = useMemo<ThemePreviewLabel[]>(
    () => [
      ...sections.map((s) => ({ id: s.id, name: sectionNames[s.type] ?? s.type, addable: true })),
      ...group.map((s) => ({ id: s.id, name: sectionNames[s.type] ?? s.type, addable: false })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when ids or types change
    [labelSource],
  )
  // A group of global sections: fixed by the theme (no Add button), the merchant can reorder and hide them
  const groupList = (
    title: string | undefined,
    items: ThemeSection[],
    onChange: (next: ThemeSection[]) => void,
    className: string,
    groupName: ThemeSectionGroup,
  ) =>
    items.length > 0 && (
      <div className={className}>
        <h2 className="mb-2 px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
        <ItemList
          items={items}
          names={sectionNames}
          noun="section"
          addable={[]}
          onAddClick={() => setAdding({ at: 0, group: groupName })}
          selectedId={selected}
          onSelect={(id) => {
            setSelected(id)
            setSelectedBlockId(null)
            setPane('settings')
          }}
          onChange={onChange}
          onAdd={() => {}}
          hoveredId={hoveredId}
        />
      </div>
    )

  // After the selected section, else at the end
  const defaultInsertAt = () => {
    const index = sections.findIndex((s) => s.id === selected)
    return index === -1 ? sections.length : index + 1
  }

  function addSection(type: string, at = defaultInsertAt(), group?: ThemeSectionGroup) {
    insertSection({ id: newSectionId(), type, settings: resolveSettings(definition.sections[type]!.settings) }, at, group)
  }

  // A saved section goes in as a copy with ids of its own (it can be added more than once)
  function addSavedSection(saved: ThemeSection, at = defaultInsertAt(), group?: ThemeSectionGroup) {
    const { group: _group, disabled: _disabled, ...copy } = structuredClone(saved)
    insertSection({ ...copy, id: newSectionId(), blocks: copy.blocks?.map((b) => ({ ...b, id: newBlockId() })) }, at, group)
  }

  function insertSection(section: ThemeSection, at: number, group?: ThemeSectionGroup) {
    if (group === 'header') setGroup([...headerGroup, { ...section, group }], footerGroup)
    else if (group === 'footer') setGroup(headerGroup, [{ ...section, group }, ...footerGroup])
    else {
      const index = Math.max(0, Math.min(at, sections.length))
      setSections([...sections.slice(0, index), section, ...sections.slice(index)])
    }
    setSelected(section.id)
    setSelectedBlockId(null)
    setAdding(null)
    setPane('settings')
  }

  // "+ Add section" in the preview, above or below a section of the page
  function addFromPreview(sectionId: string, position: ThemeAddPosition) {
    const index = sections.findIndex((s) => s.id === sectionId)
    if (index === -1) return
    setAdding({ at: position === 'before' ? index : index + 1 })
  }

  const addableSections: AddableSection[] = Object.entries(definition.sections)
    // Global sections (header, footer) belong to their group, not to a page
    .filter(([type, def]) => !def.group && !groupDefinition?.sections.some((s) => s.type === type))
    // A header or footer group takes library sections: the theme's own may expect a page around them
    .filter(([type]) => !adding?.group || isLibrarySection(type))
    .map(([type, def]) => ({
      type,
      name: def.name,
      source: isLibrarySection(type) ? ('library' as const) : ('theme' as const),
      full:
        def.limit != null &&
        (adding?.group ? group : sections).filter((s) => s.type === type).length >= def.limit,
    }))

  function removeSection(id: string) {
    if (sections.some((s) => s.id === id)) setSections(sections.filter((s) => s.id !== id))
    // Only what the merchant added to a group can go; the theme's own global sections can only be hidden
    else setPageSections(THEME_STATIC_PAGE, group.filter((s) => s.id !== id || !s.group))
    setSelected(null)
    setSelectedBlockId(null)
    setPane('sections')
  }

  const inPage = sections.some((s) => s.id === selected)
  const selectedSection = (inPage ? sections : group).find((s) => s.id === selected) ?? null
  // A section of the group is saved on the global page, whichever page is open
  const isGlobal = !!selectedSection && !inPage
  const ownerSections = isGlobal ? group : sections
  const setOwnerSections = (next: ThemeSection[], key?: string) =>
    setPageSections(isGlobal ? THEME_STATIC_PAGE : page, next, key)
  // What section and block settings can connect to: the open template's item (a global section shows on every page,
  // so only the shop)
  const sources = { base: isGlobal ? null : (openTemplate?.base ?? null) }
  const selectedDefinition = selectedSection ? definition.sections[selectedSection.type] : undefined

  function setSectionVisibility(visibility: ThemeSection['visibility']) {
    if (!selectedSection) return
    setOwnerSections(
      ownerSections.map((s) => {
        if (s.id !== selectedSection.id) return s
        const { visibility: _old, ...rest } = s
        return visibility ? { ...rest, visibility } : rest
      }),
    )
  }

  function setSectionSetting(id: string, value: ThemeSettingValue) {
    if (!selectedSection || !selectedDefinition) return
    const settings = { ...resolveSettings(selectedDefinition.settings, selectedSection.settings), [id]: value }
    setOwnerSections(
      ownerSections.map((s) => (s.id === selectedSection.id ? { ...s, settings } : s)),
      `${selectedSection.id}:${id}`,
    )
  }

  // ── blocks of the selected section ──
  const blocks = selectedSection?.blocks ?? []
  const setBlocks = (next: ThemeBlock[], key?: string) => {
    if (!selectedSection) return
    setOwnerSections(
      ownerSections.map((s) => (s.id === selectedSection.id ? { ...s, blocks: next } : s)),
      key,
    )
  }
  const selectedBlock = blocks.find((b) => b.id === selectedBlockId) ?? null
  const blockDefinition = selectedBlock ? selectedDefinition?.blocks[selectedBlock.type] : undefined
  const blockTypes = Object.entries(selectedDefinition?.blocks ?? {})
  const blocksFull = blocks.length >= (selectedDefinition?.max_blocks ?? MAX_SECTION_BLOCKS)

  function addBlock(type: string) {
    const definitionOfType = selectedDefinition?.blocks[type]
    if (!definitionOfType) return
    const block: ThemeBlock = { id: newBlockId(), type, settings: resolveSettings(definitionOfType.settings) }
    setBlocks([...blocks, block])
    setSelectedBlockId(block.id)
  }

  // A click on a section (or one of its blocks) in the preview opens it here
  function pick(sectionId: string, blockId?: string) {
    if (!sections.some((s) => s.id === sectionId) && !group.some((s) => s.id === sectionId)) return
    setSelected(sectionId)
    setSelectedBlockId(blockId ?? null)
    setPane('settings')
  }

  function removeBlock(id: string) {
    setBlocks(blocks.filter((b) => b.id !== id))
    setSelectedBlockId(null)
  }

  function setBlockSetting(id: string, value: ThemeSettingValue) {
    if (!selectedBlock || !blockDefinition) return
    const settings = { ...resolveSettings(blockDefinition.settings, selectedBlock.settings), [id]: value }
    setBlocks(
      blocks.map((b) => (b.id === selectedBlock.id ? { ...b, settings } : b)),
      `${selectedBlock.id}:${id}`,
    )
  }

  function setThemeSetting(id: string, value: ThemeSettingValue) {
    update({ ...draft, settings: { ...resolveSettings(definition.settings, draft.settings), [id]: value } }, `theme:${id}`)
  }

  function setStyle(presetId: string | null) {
    update(applyPreset(definition, draft, presetId))
  }

  // ── publish / discard ──
  // An unpublished copy can always be published: that makes it the live theme
  const unpublished = !live || published === null || stable(draft) !== stable(published)

  const publish = useMutation({
    mutationFn: async () => {
      // Always save first: a shop that never edited has no draft on the server yet
      dirty.current = true
      if (!(await flush())) throw new Error('Save failed, so nothing was published')
      return client.admin.themes.publish({ id })
    },
    onSuccess: () => {
      setPublished(latest.current)
      setConfirmPublish(false)
      toast.success(
        live ? 'Published: your storefront shows these changes now' : `${theme.name} is now your live theme`,
      )
      setLive(true)
    },
    onError: (error) => toast.error(error.message),
  })

  const discard = useMutation({
    mutationFn: async () => {
      clearTimeout(timer.current)
      dirty.current = false
      if (inFlight.current) await inFlight.current
      return client.admin.themes.discardDraft({ id })
    },
    onSuccess: ({ draft: saved }) => {
      const restored = resolveDocument(definition, saved)
      latest.current = restored
      history.current = createHistory(restored)
      setDraft(restored)
      setSaveState('saved')
      setSelected(null)
      setSelectedBlockId(null)
      setConfirmDiscard(false)
      setReloadKey((k) => k + 1)
      toast.success('Changes discarded')
    },
    onError: (error) => toast.error(error.message),
  })

  return (
    // Fill the dashboard's content area edge to edge (its header is h-12, padding p-4 / md:p-6)
    <Workspace>
      {/* Title and actions go in the admin's top bar, like every other page */}
      <ThemeHeader
        id={id}
        mode="visual"
        name={`${theme.name} · ${pageLabel(page, definition)}`}
        live={live}
        actions={
          <>
            <ThemeSaveStatus state={saveState} live={live} unpublished={unpublished} />
            <ViewControls>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={undo}
                disabled={!canUndo(history.current)}
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
              >
                <Undo2Icon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={redo}
                disabled={!canRedo(history.current)}
                aria-label="Redo"
                title="Redo (Ctrl+Shift+Z)"
              >
                <Redo2Icon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setShowVersions(true)}
                aria-label="Version history"
                title="Version history"
              >
                <HistoryIcon />
              </Button>
            </ViewControls>
            <ViewControls className="max-md:hidden">
              {DEVICES.map(({ id: d, label, Icon }) => (
                <Button
                  key={d}
                  variant={device === d ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  onClick={() => setDevice(d)}
                  aria-label={`${label} preview`}
                  aria-pressed={device === d}
                  title={`${label} preview`}
                >
                  <Icon />
                </Button>
              ))}
            </ViewControls>
            {live && published && unpublished && (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDiscard(true)}>
                Discard
              </Button>
            )}
            <Button
              size="sm"
              disabled={!unpublished || publish.isPending}
              onClick={() => (live ? publish.mutate() : setConfirmPublish(true))}
            >
              {publish.isPending ? 'Publishing…' : 'Publish'}
            </Button>
          </>
        }
      />

      <EditorTabs value={pane} onChange={setPane} />

      <WorkspaceBody>
        <aside
          className={cn(
            'w-full shrink-0 space-y-4 overflow-y-auto border-r p-3 md:w-72 lg:w-64',
            pane !== 'sections' && 'max-md:hidden',
            pane === 'settings' && 'md:max-lg:hidden',
          )}
        >
          <div>
            {definition.pages && (
              <PreviewPageSelect
                definition={definition}
                catalog={previewCatalog}
                document={draft}
                value={page}
                onChange={(value) => {
                  setPage(value)
                  setSelected(null)
                  setSelectedBlockId(null)
                }}
                className="mb-3 w-full"
              />
            )}
            <TemplatePanel
              page={page}
              existing={Object.keys(draft.pages)}
              onCreate={createTemplate}
              onDelete={deleteTemplate}
            />
            {groupList(groupDefinition?.name, headerGroup, (next) => setGroup(next, footerGroup), 'mb-4', 'header')}
            <h2 className="mb-2 px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Sections</h2>
            <SectionList
              definition={definition}
              sections={sections}
              selectedId={selected}
              onSelect={(id) => {
                setSelected(id)
                setSelectedBlockId(null)
                setPane('settings')
              }}
              onChange={setSections}
              onAdd={addSection}
              onAddClick={() => setAdding({ at: defaultInsertAt() })}
              hoveredId={hoveredId}
            />
            {groupList('Footer', footerGroup, (next) => setGroup(headerGroup, next), 'mt-4', 'footer')}
          </div>
          <button
            type="button"
            onClick={() => {
              setSelected(null)
              setSelectedBlockId(null)
              setPane('settings')
            }}
            className={cn(
              'flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm font-medium',
              selected === null && 'border-primary ring-1 ring-primary',
            )}
          >
            <PaletteIcon className="size-4 text-muted-foreground" />
            Theme settings
          </button>
        </aside>

        <main className={cn('min-w-0 flex-1', pane !== 'preview' && 'max-md:hidden')}>
          <PreviewFrame
            storefrontUrl={storefrontUrl}
            copyId={id}
            reloadKey={reloadKey}
            selectedSectionId={selected}
            selectedBlockId={selectedBlockId}
            onPick={pick}
            labels={previewLabels}
            onHover={setHoveredId}
            onAdd={addFromPreview}
            path={pagePath}
            device={device}
          />
        </main>

        <aside
          className={cn(
            // On a tablet it takes the sections pane's place, left of the preview
            'w-full shrink-0 overflow-y-auto p-4 md:w-72 md:max-lg:order-first md:max-lg:border-r lg:w-80 lg:border-l',
            pane !== 'settings' && 'max-lg:hidden',
          )}
        >
          {selectedSection && selectedBlock ? (
            <div className="space-y-4">
              <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setSelectedBlockId(null)}>
                <ChevronLeftIcon />
                {selectedDefinition?.name ?? 'Section'}
              </Button>
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{blockDefinition?.name ?? `Unknown block (${selectedBlock.type})`}</h2>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => removeBlock(selectedBlock.id)}
                  aria-label="Remove block"
                  title="Remove block"
                >
                  <Trash2Icon />
                </Button>
              </div>
              {blockDefinition ? (
                <SettingFields
                  fields={blockDefinition.settings}
                  values={resolveSettings(blockDefinition.settings, selectedBlock.settings)}
                  onChange={setBlockSetting}
                  sources={sources}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  The theme no longer has this block, so the storefront skips it. You can remove it.
                </p>
              )}
            </div>
          ) : selectedSection ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">
                  {selectedDefinition?.name ?? sectionNames[selectedSection.type] ?? `Unknown section (${selectedSection.type})`}
                </h2>
                <div className="flex items-center gap-1">
                  {selectedDefinition && selectedSection.type !== THEME_MAIN_SECTION && (
                    <SaveSectionButton
                      themeId={definition.id}
                      section={selectedSection}
                      defaultName={selectedDefinition.name}
                    />
                  )}
                  {(!isGlobal || !!selectedSection.group) && selectedSection.type !== THEME_MAIN_SECTION && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => removeSection(selectedSection.id)}
                      aria-label="Remove section"
                      title="Remove section"
                    >
                      <Trash2Icon />
                    </Button>
                  )}
                </div>
              </div>
              {selectedDefinition ? (
                <>
                  {selectedDefinition.settings.length > 0 || blockTypes.length === 0 ? (
                    <SettingFields
                      fields={selectedDefinition.settings}
                      values={resolveSettings(selectedDefinition.settings, selectedSection.settings)}
                      onChange={setSectionSetting}
                      sources={sources}
                    />
                  ) : null}
                  <VisibilityControl value={selectedSection.visibility} onChange={setSectionVisibility} />
                  {blockTypes.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Blocks</h3>
                      <ItemList
                        items={blocks}
                        names={Object.fromEntries(blockTypes.map(([type, def]) => [type, def.name]))}
                        noun="block"
                        addable={blockTypes.map(([type, def]) => ({
                          type,
                          name: def.name,
                          full: def.limit != null && blocks.filter((b) => b.type === type).length >= def.limit,
                        }))}
                        disableAdd={blocksFull}
                        onRemove={removeBlock}
                        selectedId={selectedBlockId}
                        onSelect={setSelectedBlockId}
                        onChange={setBlocks}
                        onAdd={addBlock}
                      />
                    </div>
                  )}
                </>
              ) : selectedSection.type === THEME_MAIN_SECTION ? (
                <p className="text-sm text-muted-foreground">
                  What this page shows for the item (the product, the collection&apos;s products, the page&apos;s text).
                  Drag it to put sections above or below it.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  The theme no longer has this section, so the storefront skips it. You can remove it.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <h2 className="font-semibold">Theme settings</h2>
              <StylePicker definition={definition} current={draft.preset} onApply={setStyle} />
              <SettingFields
                fields={definition.settings}
                values={resolveSettings(definition.settings, draft.settings)}
                onChange={setThemeSetting}
              />
            </div>
          )}
        </aside>
      </WorkspaceBody>

      <VersionHistoryDialog
        copyId={id}
        open={showVersions}
        onOpenChange={setShowVersions}
        onRestored={(saved) => {
          // The server already saved it as the draft; one undo step back to what was being edited
          const restored = resolveDocument(definition, saved)
          history.current = record(history.current, restored)
          latest.current = restored
          setDraft(restored)
          setSaveState('saved')
          setReloadKey((k) => k + 1)
        }}
      />

      <AddSectionDialog
        open={adding !== null}
        onOpenChange={(open) => !open && setAdding(null)}
        title={adding?.group ? `Add to the ${adding.group === 'header' ? 'header' : 'footer'} group` : undefined}
        sections={addableSections}
        onPick={(type) => addSection(type, adding?.at, adding?.group)}
      >
        <SavedSectionList
          themeId={definition.id}
          definition={definition}
          onPick={(saved) => addSavedSection(saved, adding?.at, adding?.group)}
        />
        <GenerateSectionButton
          definition={definition}
          onOpen={() => {
            setGenerating(adding ?? { at: defaultInsertAt() })
            setAdding(null)
          }}
        />
      </AddSectionDialog>

      <GenerateSection
        definition={definition}
        open={generating !== null}
        onOpenChange={(open) => !open && setGenerating(null)}
        newId={(kind) => (kind === 'section' ? newSectionId() : newBlockId())}
        onUse={(section) => insertSection(section, generating?.at ?? defaultInsertAt(), generating?.group)}
      />

      <Dialog open={confirmPublish} onOpenChange={setConfirmPublish}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish {theme.name}?</DialogTitle>
            <DialogDescription>
              It replaces your current theme, so buyers see it right away. The theme it replaces stays in your library.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button disabled={publish.isPending} onClick={() => publish.mutate()}>
              {publish.isPending ? 'Publishing…' : 'Publish'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard unpublished changes?</DialogTitle>
            <DialogDescription>The editor goes back to what your storefront shows now.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Keep editing</DialogClose>
            <Button variant="destructive" disabled={discard.isPending} onClick={() => discard.mutate()}>
              Discard changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Workspace>
  )
}
