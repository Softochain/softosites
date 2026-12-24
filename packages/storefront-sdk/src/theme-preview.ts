// The theme editor's preview protocol, between the ShopNex admin and a storefront in its iframe.
// Dependency-free (no zod/oRPC), so the storefront's preview script stays small in any framework.
//
//   1. The editor loads the storefront with ?shopnex_preview=<token>; the theme passes the token to
//      `storefront.theme.get`, which returns the draft (`preview: true`).
//   2. In preview, the page calls `connectThemePreview`, which tells the editor it is ready.
//   3. A click on a section (or a block) in the preview posts `select` back to the editor, which opens its settings.
//      The preview is for editing, not shopping: links, "add to cart" and cart-quantity buttons, submit buttons and
//      form submits do nothing in it (see `PREVIEW_BLOCKED_SELECTOR`). Carousel arrows, tabs and menu toggles still work.
//   4. The editor then posts `reload` after each saved draft and `select` when a section (or one of its blocks)
//      is picked. Sections are found by their `data-section-id` attribute (the section's id in the document), blocks
//      by `data-block-id` inside the section (what `{{ block.shopify_attributes }}` prints).
//   5. `labels` tells the page what each section is called and which ones belong to the page being edited: hovering a
//      section outlines it with its name, and a page section gets "+" buttons on its top and bottom edges that post
//      `add` (insert a section before/after it). Hovering also posts `hover`, so the editor can mark the sidebar row.
//   6. `reload` updates in place: the page fetches itself again (still server-rendered, with the draft) and swaps only
//      the sections whose HTML changed, firing `shopnex:section:unload` / `shopnex:section:load` on them so theme
//      scripts can tear down and set up again (Shopify's `shopify:section:load`). When anything outside the sections
//      changed (stylesheets, theme settings, the set or order of sections) it reloads the page, keeping the scroll.
//   7. A double-click on a piece of text (a heading, a paragraph, a button label…) edits it in place, when the editor turned
//      that on (`inline-edit` with `enabled: true`, sent after `ready`): the text turns editable,
//      a Save / Cancel pill appears, and Save posts `inline-edit` with the text as it was and as it is now. The editor decides
//      whether that text lives in the document (and changes it) and then sends `reload`; the page puts the old text back
//      first, so an edit the editor could not apply never stays on screen.
//
// An editor that never hears `ready` reloads the whole iframe after a save instead.

/** Query parameter carrying the editor's preview token; the theme passes it to `theme.get` */
export const THEME_PREVIEW_PARAM = 'shopnex_preview'
/** Attribute marking a rendered section with its ThemeSection id */
export const THEME_SECTION_ATTRIBUTE = 'data-section-id'
/** Attribute marking a rendered block with its ThemeBlock id (`{{ block.shopify_attributes }}` prints it) */
export const THEME_BLOCK_ATTRIBUTE = 'data-block-id'

export const THEME_EDITOR_SOURCE = 'shopnex-theme-editor'
export const THEME_PREVIEW_SOURCE = 'shopnex-theme-preview'

/** What the editor tells the page about one section: its name, and whether sections can be added around it */
export type ThemePreviewLabel = { id: string; name: string; addable: boolean }

/** Editor → storefront */
export type ThemeEditorMessage =
  | { source: typeof THEME_EDITOR_SOURCE; type: 'reload' }
  | { source: typeof THEME_EDITOR_SOURCE; type: 'select'; sectionId: string; blockId?: string }
  | { source: typeof THEME_EDITOR_SOURCE; type: 'labels'; sections: ThemePreviewLabel[] }
  /** Turns double-click text editing on or off (off until an editor that can save it turns it on) */
  | { source: typeof THEME_EDITOR_SOURCE; type: 'inline-edit'; enabled: boolean }

export type ThemeAddPosition = 'before' | 'after'

/**
 * Storefront → editor: the page is ready, the merchant clicked a section (and the block under the click, if any),
 * hovered one (null: left it), or pressed "+" to add a section before or after one
 */
export type ThemePreviewMessage =
  | { source: typeof THEME_PREVIEW_SOURCE; type: 'ready' }
  | { source: typeof THEME_PREVIEW_SOURCE; type: 'select'; sectionId: string; blockId?: string }
  | { source: typeof THEME_PREVIEW_SOURCE; type: 'hover'; sectionId: string | null }
  | { source: typeof THEME_PREVIEW_SOURCE; type: 'add'; sectionId: string; position: ThemeAddPosition }
  | {
      source: typeof THEME_PREVIEW_SOURCE
      type: 'inline-edit'
      sectionId: string
      blockId?: string
      originalText: string
      newText: string
    }

const isRecord = (data: unknown): data is Record<string, unknown> => typeof data === 'object' && data !== null
const isSelect = (data: Record<string, unknown>) =>
  data.type === 'select' &&
  typeof data.sectionId === 'string' &&
  (data.blockId === undefined || typeof data.blockId === 'string')
const isLabel = (data: unknown): data is ThemePreviewLabel =>
  isRecord(data) && typeof data.id === 'string' && typeof data.name === 'string' && typeof data.addable === 'boolean'

export function isThemeEditorMessage(data: unknown): data is ThemeEditorMessage {
  if (!isRecord(data) || data.source !== THEME_EDITOR_SOURCE) return false
  return (
    data.type === 'reload' ||
    (data.type === 'inline-edit' && typeof data.enabled === 'boolean') ||
    isSelect(data) ||
    (data.type === 'labels' && Array.isArray(data.sections) && data.sections.length <= 500 && data.sections.every(isLabel))
  )
}

/** The longest text an inline edit carries, either way */
export const INLINE_EDIT_MAX = 2000
const isInlineEdit = (data: Record<string, unknown>) =>
  data.type === 'inline-edit' &&
  typeof data.sectionId === 'string' &&
  (data.blockId === undefined || typeof data.blockId === 'string') &&
  typeof data.originalText === 'string' &&
  data.originalText.length > 0 &&
  data.originalText.length <= INLINE_EDIT_MAX &&
  typeof data.newText === 'string' &&
  data.newText.length <= INLINE_EDIT_MAX

export function isThemePreviewMessage(data: unknown): data is ThemePreviewMessage {
  if (!isRecord(data) || data.source !== THEME_PREVIEW_SOURCE) return false
  return (
    data.type === 'ready' ||
    isSelect(data) ||
    (data.type === 'hover' && (data.sectionId === null || typeof data.sectionId === 'string')) ||
    (data.type === 'add' &&
      typeof data.sectionId === 'string' &&
      (data.position === 'before' || data.position === 'after')) ||
    isInlineEdit(data)
  )
}

/** A server-rendered page, reduced to what decides how a new render can replace the shown one */
export type PreviewPageShape = {
  /** The head's stylesheets, inline styles and theme meta: when these change, sections alone can't be swapped */
  head: string
  /** The body with every section replaced by a placeholder: the layout around the sections */
  frame: string
  /** Each section's id and HTML, in page order */
  sections: [id: string, html: string][]
}

export type PreviewUpdatePlan = { kind: 'reload' } | { kind: 'swap'; sectionIds: string[] }

/**
 * How to move the preview from one render to the next: swap just the sections that changed, or reload the page when
 * anything else did (head, layout, which sections there are or their order). Nothing changed: an empty swap.
 */
export function planPreviewUpdate(current: PreviewPageShape, next: PreviewPageShape): PreviewUpdatePlan {
  if (current.head !== next.head || current.frame !== next.frame) return { kind: 'reload' }
  if (current.sections.length !== next.sections.length) return { kind: 'reload' }
  const sectionIds: string[] = []
  for (let i = 0; i < next.sections.length; i++) {
    const [id, html] = next.sections[i]!
    const [currentId, currentHtml] = current.sections[i]!
    if (id !== currentId) return { kind: 'reload' }
    if (html !== currentHtml) sectionIds.push(id)
  }
  return { kind: 'swap', sectionIds }
}

/** Fired on a section's element before the preview removes it, and on the new one after it is in the page */
export const THEME_SECTION_UNLOAD_EVENT = 'shopnex:section:unload'
export const THEME_SECTION_LOAD_EVENT = 'shopnex:section:load'

export interface ConnectThemePreviewOptions {
  /** Origin of the ShopNex admin; messages from anywhere else are ignored */
  adminOrigin: string
  /** Replaces the default reload (a full page reload that keeps the scroll position) */
  onReload?: () => void
  /**
   * Replaces the default highlight (outline the section, or the block when one is picked, and scroll it into view);
   * `element` is the block's when it is on the page, else the section's, null when not on this page
   */
  onSelect?: (sectionId: string, element: HTMLElement | null, blockId?: string) => void
}

const SECTION_SELECTOR = `[${THEME_SECTION_ATTRIBUTE}]`
const OVERLAY_HOST = 'shopnex-editor-overlay'
/** Elements whose own text a double-click edits (when no element inside them carries text of its own) */
const EDITABLE_TEXT_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, span, a, button, li, label, dt, dd, blockquote'
const MULTILINE_TAGS = new Set(['P', 'BLOCKQUOTE', 'DD'])

/** Reads a parsed page into its shape (see `planPreviewUpdate`); the outermost sections only */
export function previewPageShape(doc: Document): PreviewPageShape {
  const head = [...doc.head.querySelectorAll('link[rel="stylesheet"], style, meta[name^="shopnex"]')]
    .map((el) => el.outerHTML)
    .join('\n')
  const body = doc.body.cloneNode(true) as HTMLElement
  body.querySelector(OVERLAY_HOST)?.remove()
  const sections: [string, string][] = []
  for (const el of [...body.querySelectorAll<HTMLElement>(SECTION_SELECTOR)]) {
    if (el.parentElement?.closest(SECTION_SELECTOR)) continue
    sections.push([el.getAttribute(THEME_SECTION_ATTRIBUTE)!, el.outerHTML])
    el.replaceWith(doc.createComment('section'))
  }
  // Scripts that write into the page (analytics, nonces) don't count as layout
  for (const script of [...body.querySelectorAll('script')]) script.remove()
  return { head, frame: body.innerHTML, sections }
}

/** Elements parsed from a fetched page don't run their scripts: recreate them so they do */
function revive(root: HTMLElement) {
  for (const old of [...root.querySelectorAll('script')]) {
    const script = document.createElement('script')
    for (const { name, value } of [...old.attributes]) script.setAttribute(name, value)
    script.textContent = old.textContent
    old.replaceWith(script)
  }
}

const SCROLL_KEY = 'shopnex-preview-scroll'

/**
 * What a click does nothing on in the preview: links (the page being edited stays put), the cart buttons themes mark
 * with `data-add-to-cart` / `data-line-qty` (the merchant must not fill real carts), and anything that submits a form
 * (search, newsletter, sign-in). Clicks elsewhere still reach the page, so carousels, tabs and menus can be tried.
 */
export const PREVIEW_BLOCKED_SELECTOR =
  'a, [data-add-to-cart], [data-line-qty], button:not([type="button"]):not([type="reset"]), input[type="submit"], input[type="image"]'

/**
 * Connects a storefront page to the theme editor. Call it in the browser, only when `theme.get`
 * returned `preview: true`. Returns a function that disconnects.
 */
export function connectThemePreview({ adminOrigin, onReload, onSelect }: ConnectThemePreviewOptions): () => void {
  const origin = new URL(adminOrigin).origin
  const saved = sessionStorage.getItem(SCROLL_KEY)
  if (saved) {
    sessionStorage.removeItem(SCROLL_KEY)
    const restore = () => window.scrollTo(0, Number(saved))
    if (document.readyState === 'complete') restore()
    else window.addEventListener('load', restore, { once: true })
  }

  const post = (message: DistributiveOmit<ThemePreviewMessage, 'source'>) =>
    window.parent.postMessage({ source: THEME_PREVIEW_SOURCE, ...message }, origin)
  const sectionElement = (id: string) =>
    document.querySelector<HTMLElement>(`[${THEME_SECTION_ATTRIBUTE}="${CSS.escape(id)}"]`)

  let outlined: HTMLElement | null = null
  let selectedId: string | null = null
  let selectedBlockId: string | undefined
  let pickedHere: string | null = null
  function highlight(element: HTMLElement | null, scroll = true) {
    if (outlined) outlined.style.outline = ''
    outlined = element
    if (!element) return
    element.style.outline = '2px solid #2563eb'
    element.style.outlineOffset = '-2px'
    if (scroll) element.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  function select(sectionId: string, blockId: string | undefined, scroll = true) {
    selectedId = sectionId
    selectedBlockId = blockId
    const section = sectionElement(sectionId)
    // A block that is not shown (hidden, or a slide that is not the current one) falls back to its section
    const block = blockId
      ? section?.querySelector<HTMLElement>(`[${THEME_BLOCK_ATTRIBUTE}="${CSS.escape(blockId)}"]`)
      : null
    const element = block ?? section ?? null
    if (onSelect) onSelect(sectionId, element, blockId)
    else highlight(element, scroll)
  }

  // ── hover outline with the section's name, and "+" to add a section before/after a page section ──
  const labels = new Map<string, ThemePreviewLabel>()
  let overlay: ReturnType<typeof createOverlay> | null = null
  let hovered: HTMLElement | null = null

  function createOverlay() {
    const host = document.createElement(OVERLAY_HOST)
    // Its own shadow root: the theme's CSS can't reach it, and it never takes a click meant for the page
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646'
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>
      .box{position:fixed;border:1px dashed #2563eb;pointer-events:none;display:none;box-sizing:border-box}
      .label{position:absolute;top:0;left:0;background:#2563eb;color:#fff;font:500 12px/1 system-ui,sans-serif;
        padding:4px 8px;border-radius:0 0 4px 0;white-space:nowrap;max-width:60%;overflow:hidden;text-overflow:ellipsis}
      .add{position:absolute;left:50%;transform:translate(-50%,-50%);pointer-events:auto;cursor:pointer;
        display:flex;align-items:center;gap:4px;border:0;border-radius:999px;background:#2563eb;color:#fff;
        font:500 12px/1 system-ui,sans-serif;padding:6px 10px;box-shadow:0 1px 4px rgba(0,0,0,.25)}
      .add:hover,.add:focus-visible{background:#1d4ed8;outline:2px solid #fff;outline-offset:1px}
      .add[hidden]{display:none}
      .before{top:0}.after{top:100%}
      .pill{position:fixed;display:none;gap:4px;pointer-events:auto;background:#111827;border-radius:999px;padding:3px;
        box-shadow:0 2px 8px rgba(0,0,0,.3);font:500 12px/1 system-ui,sans-serif}
      .pill button{border:0;border-radius:999px;padding:6px 12px;cursor:pointer;font:inherit;color:#fff;background:transparent}
      .pill .save{background:#2563eb}
      .pill button:hover,.pill button:focus-visible{outline:2px solid #fff;outline-offset:1px}
    </style>
    <div class="box"><span class="label"></span>
      <button type="button" class="add before" data-position="before" aria-label="Add section above">+ Add section</button>
      <button type="button" class="add after" data-position="after" aria-label="Add section below">+ Add section</button>
    </div>
    <div class="pill" role="group" aria-label="Edit text">
      <button type="button" class="save">Save</button><button type="button" class="cancel">Cancel</button>
    </div>`
    const box = root.querySelector<HTMLElement>('.box')!
    const pill = root.querySelector<HTMLElement>('.pill')!
    const saveButton = root.querySelector<HTMLButtonElement>('.save')!
    const cancelButton = root.querySelector<HTMLButtonElement>('.cancel')!
    // Pressing a button must not take the caret out of the text being edited
    pill.addEventListener('mousedown', (event) => event.preventDefault())
    saveButton.addEventListener('click', () => endEdit(true))
    cancelButton.addEventListener('click', () => endEdit(false))
    const label = root.querySelector<HTMLElement>('.label')!
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.add')]
    for (const button of buttons) {
      button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        const sectionId = hovered?.getAttribute(THEME_SECTION_ATTRIBUTE)
        if (sectionId) post({ type: 'add', sectionId, position: button.dataset.position as ThemeAddPosition })
      })
    }
    document.documentElement.append(host)
    return { host, box, label, buttons, pill, saveButton }
  }

  function place() {
    if (!overlay) return
    const { box, label, buttons, pill } = overlay
    if (editing?.element.isConnected) {
      const rect = editing.element.getBoundingClientRect()
      pill.style.display = 'flex'
      pill.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 40))}px`
      pill.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 160))}px`
    } else {
      pill.style.display = 'none'
    }
    if (!hovered || !hovered.isConnected) {
      box.style.display = 'none'
      return
    }
    const rect = hovered.getBoundingClientRect()
    const id = hovered.getAttribute(THEME_SECTION_ATTRIBUTE) ?? ''
    const info = labels.get(id)
    Object.assign(box.style, {
      display: 'block',
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    })
    label.textContent = info?.name ?? ''
    label.hidden = !info
    for (const button of buttons) button.hidden = !info?.addable
  }

  function hover(element: HTMLElement | null) {
    if (element === hovered) return
    hovered = element
    overlay ??= createOverlay()
    place()
    post({ type: 'hover', sectionId: element?.getAttribute(THEME_SECTION_ATTRIBUTE) ?? null })
  }

  function onPointerOver(event: Event) {
    const target = event.target instanceof Element ? event.target : null
    // Over the overlay's own buttons: keep the section they belong to
    if (target?.localName === OVERLAY_HOST) return
    hover(target?.closest<HTMLElement>(SECTION_SELECTOR) ?? null)
  }
  const onPointerLeave = (event: MouseEvent) => {
    if (!event.relatedTarget) hover(null)
  }
  const onViewportChange = () => place()

  // ── double-click a text to edit it in place; Save tells the editor, which decides if the text is in the document ──
  type Editing = {
    element: HTMLElement
    sectionId: string
    blockId?: string
    originalText: string
    originalHtml: string
    contentEditable: string | null
    outline: string
    outlineOffset: string
    multiline: boolean
  }
  let editing: Editing | null = null
  let inlineEditing = false
  // Texts changed on screen and sent: put back when the editor answers (`reload`), the new render then replaces them
  const unconfirmed: { element: HTMLElement; html: string }[] = []
  const revertUnconfirmed = () => {
    for (const { element, html } of unconfirmed.splice(0)) if (element.isConnected) element.innerHTML = html
  }

  /** The element a double-click edits: the nearest text element on the target's path that holds the text itself */
  function textLeaf(target: Element): HTMLElement | null {
    let element = target.closest<HTMLElement>(EDITABLE_TEXT_SELECTOR)
    while (element) {
      const own = [...element.children].every((child) => !child.textContent?.trim())
      if (own && element.textContent?.trim() && element.closest(SECTION_SELECTOR)) return element
      element = element.parentElement?.closest<HTMLElement>(EDITABLE_TEXT_SELECTOR) ?? null
    }
    return null
  }

  function startEdit(element: HTMLElement) {
    if (editing) endEdit(false)
    const sectionId = element.closest<HTMLElement>(SECTION_SELECTOR)?.getAttribute(THEME_SECTION_ATTRIBUTE)
    if (!sectionId) return
    const blockId = element.closest<HTMLElement>(`[${THEME_BLOCK_ATTRIBUTE}]`)?.getAttribute(THEME_BLOCK_ATTRIBUTE)
    const originalText = element.textContent ?? ''
    editing = {
      element,
      sectionId,
      ...(blockId && { blockId }),
      originalText,
      originalHtml: element.innerHTML,
      contentEditable: element.getAttribute('contenteditable'),
      outline: element.style.outline,
      outlineOffset: element.style.outlineOffset,
      multiline: MULTILINE_TAGS.has(element.tagName) || originalText.includes('\n'),
    }
    try {
      element.contentEditable = 'plaintext-only'
    } catch {
      element.contentEditable = 'true'
    }
    element.style.outline = '2px solid #2563eb'
    element.style.outlineOffset = '2px'
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    overlay ??= createOverlay()
    place()
  }

  /** Leaves editing: with `save` (and a changed text) the new text goes to the editor; otherwise the old text is put back */
  function endEdit(save: boolean) {
    const edit = editing
    if (!edit) return
    const text = (edit.element.textContent ?? '').trim()
    if (save && text.length > INLINE_EDIT_MAX) {
      if (overlay) overlay.saveButton.textContent = `Too long (max ${INLINE_EDIT_MAX})`
      return
    }
    editing = null
    const { element } = edit
    if (edit.contentEditable === null) element.removeAttribute('contenteditable')
    else element.setAttribute('contenteditable', edit.contentEditable)
    element.style.outline = edit.outline
    element.style.outlineOffset = edit.outlineOffset
    window.getSelection()?.removeAllRanges()
    if (overlay) overlay.saveButton.textContent = 'Save'
    if (save && text !== edit.originalText.trim()) {
      unconfirmed.push({ element, html: edit.originalHtml })
      post({
        type: 'inline-edit',
        sectionId: edit.sectionId,
        ...(edit.blockId && { blockId: edit.blockId }),
        originalText: edit.originalText,
        newText: text,
      })
    } else {
      element.innerHTML = edit.originalHtml
    }
    place()
  }

  function onDoubleClick(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null
    if (!inlineEditing || !target || target.localName === OVERLAY_HOST || editing?.element.contains(target)) return
    const element = textLeaf(target)
    if (!element) return
    event.preventDefault()
    event.stopImmediatePropagation()
    startEdit(element)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!editing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      return endEdit(false)
    }
    if (!(event.target instanceof Node) || !editing.element.contains(event.target)) return
    // The theme's own key handlers (shortcuts, menus) must not see what is typed into a text
    event.stopPropagation()
    if (event.key === 'Enter' && !event.isComposing && (!editing.multiline || event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      endEdit(true)
    }
  }

  // ── reload in place: swap the sections that changed ──
  // What the server sent for the page on show. Not read from the live page: theme scripts change it (sliders, counters)
  let shown: Promise<PreviewPageShape | null> | null = null
  let reloads = 0
  const render = async () => {
    const response = await fetch(location.href, { cache: 'no-store', credentials: 'same-origin' })
    if (!response.ok) throw new Error(`Preview render failed (${response.status})`)
    return new DOMParser().parseFromString(await response.text(), 'text/html')
  }
  const baseline = () => (shown ??= render().then(previewPageShape, () => null))
  function fullReload() {
    sessionStorage.setItem(SCROLL_KEY, String(window.scrollY))
    location.reload()
  }
  async function reload() {
    const ticket = ++reloads
    try {
      const [current, next] = await Promise.all([baseline(), render()])
      // A newer save started meanwhile: its render wins
      if (ticket !== reloads) return
      const nextShape = previewPageShape(next)
      const plan = planPreviewUpdate(current ?? previewPageShape(document), nextShape)
      if (plan.kind === 'reload') return fullReload()
      for (const id of plan.sectionIds) {
        const current = sectionElement(id)
        const incoming = next.querySelector<HTMLElement>(`[${THEME_SECTION_ATTRIBUTE}="${CSS.escape(id)}"]`)
        if (!current || !incoming) return fullReload()
        current.dispatchEvent(new CustomEvent(THEME_SECTION_UNLOAD_EVENT, { bubbles: true, detail: { sectionId: id } }))
        const replacement = document.importNode(incoming, true)
        revive(replacement)
        current.replaceWith(replacement)
        if (hovered === current) hovered = replacement
        replacement.dispatchEvent(new CustomEvent(THEME_SECTION_LOAD_EVENT, { bubbles: true, detail: { sectionId: id } }))
      }
      shown = Promise.resolve(nextShape)
      if (selectedId) select(selectedId, selectedBlockId, false)
      place()
    } catch {
      fullReload()
    }
  }

  function onMessage(event: MessageEvent) {
    if (event.origin !== origin || !isThemeEditorMessage(event.data)) return
    const data = event.data
    if (data.type === 'reload') {
      revertUnconfirmed()
      if (onReload) return onReload()
      void reload()
    } else if (data.type === 'inline-edit') {
      inlineEditing = data.enabled
      if (!inlineEditing) endEdit(false)
    } else if (data.type === 'labels') {
      labels.clear()
      for (const label of data.sections) labels.set(label.id, label)
      place()
    } else {
      // The editor answers a click here with the same `select`: the page is already looking at it, no scrolling
      const echo = pickedHere === `${data.sectionId}|${data.blockId ?? ''}`
      pickedHere = null
      select(data.sectionId, data.blockId, !echo)
    }
  }

  // A click in a section picks it in the editor; whatever the click was on, the blocked ones (above) do nothing
  function onClick(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null
    // Clicking inside the text being edited moves the caret: nothing else happens
    if (target && editing?.element.contains(target)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (target?.closest(PREVIEW_BLOCKED_SELECTOR)) {
      event.preventDefault()
      // The theme's own click handlers (add to cart…) are on the page or its elements, after this capture listener
      event.stopImmediatePropagation()
    }
    const section = target?.closest<HTMLElement>(SECTION_SELECTOR)
    const sectionId = section?.getAttribute(THEME_SECTION_ATTRIBUTE)
    if (!section || !sectionId) return
    const blockId = target?.closest<HTMLElement>(`[${THEME_BLOCK_ATTRIBUTE}]`)?.getAttribute(THEME_BLOCK_ATTRIBUTE)
    post({ type: 'select', sectionId, ...(blockId && { blockId }) })
    pickedHere = `${sectionId}|${blockId ?? ''}`
  }

  // Enter in a search box, a newsletter form: nothing is sent from the preview
  function onSubmit(event: SubmitEvent) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  window.addEventListener('message', onMessage)
  document.addEventListener('click', onClick, true)
  document.addEventListener('submit', onSubmit, true)
  document.addEventListener('dblclick', onDoubleClick, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('pointerover', onPointerOver, true)
  document.addEventListener('mouseleave', onPointerLeave)
  window.addEventListener('scroll', onViewportChange, { passive: true })
  window.addEventListener('resize', onViewportChange, { passive: true })
  post({ type: 'ready' })
  // The render the next save is compared with, fetched while the merchant looks at the page
  if (!onReload && typeof fetch === 'function' && typeof DOMParser === 'function') {
    if (document.readyState === 'complete') void baseline()
    else window.addEventListener('load', () => void baseline(), { once: true })
  }
  return () => {
    window.removeEventListener('message', onMessage)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('submit', onSubmit, true)
    document.removeEventListener('dblclick', onDoubleClick, true)
    document.removeEventListener('keydown', onKeyDown, true)
    endEdit(false)
    revertUnconfirmed()
    document.removeEventListener('pointerover', onPointerOver, true)
    document.removeEventListener('mouseleave', onPointerLeave)
    window.removeEventListener('scroll', onViewportChange)
    window.removeEventListener('resize', onViewportChange)
    overlay?.host.remove()
  }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never
