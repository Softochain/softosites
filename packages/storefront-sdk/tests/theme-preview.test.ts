// The messages between the theme editor and a storefront's preview: what each side accepts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  THEME_EDITOR_SOURCE,
  PREVIEW_BLOCKED_SELECTOR,
  THEME_PREVIEW_SOURCE,
  connectThemePreview,
  isThemeEditorMessage,
  isThemePreviewMessage,
  planPreviewUpdate,
  type PreviewPageShape,
} from '../src/theme-preview'

describe('editor → storefront', () => {
  test('select names a section, and optionally one of its blocks', () => {
    assert.equal(isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'select', sectionId: 's1' }), true)
    assert.equal(
      isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'select', sectionId: 's1', blockId: 'b1' }),
      true,
    )
    assert.equal(
      isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'select', sectionId: 's1', blockId: 4 }),
      false,
    )
    assert.equal(isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'select' }), false)
  })

  test('only the editor’s own messages count', () => {
    assert.equal(isThemeEditorMessage({ source: 'someone-else', type: 'reload' }), false)
    assert.equal(isThemeEditorMessage(null), false)
  })
})

describe('storefront → editor', () => {
  test('ready, and a click on a section (or a block)', () => {
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'ready' }), true)
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'select', sectionId: 's1' }), true)
    assert.equal(
      isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'select', sectionId: 's1', blockId: 'b1' }),
      true,
    )
  })

  test('refuses a click without a section, or with a block that is not a string', () => {
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'select' }), false)
    assert.equal(
      isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'select', sectionId: 's', blockId: {} }),
      false,
    )
    assert.equal(isThemePreviewMessage({ source: 'someone-else', type: 'ready' }), false)
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'other' }), false)
  })
})

describe('labels, hover and add between sections', () => {
  test('labels name sections and say which can have sections added around them', () => {
    const labels = { source: THEME_EDITOR_SOURCE, type: 'labels', sections: [{ id: 's1', name: 'Hero', addable: true }] }
    assert.equal(isThemeEditorMessage(labels), true)
    assert.equal(isThemeEditorMessage({ ...labels, sections: [{ id: 's1', name: 'Hero' }] }), false)
    assert.equal(isThemeEditorMessage({ ...labels, sections: 'nope' }), false)
  })

  test('hover names a section, or null when the pointer left them', () => {
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'hover', sectionId: 's1' }), true)
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'hover', sectionId: null }), true)
    assert.equal(isThemePreviewMessage({ source: THEME_PREVIEW_SOURCE, type: 'hover' }), false)
  })

  test('add goes before or after a section, nowhere else', () => {
    const add = { source: THEME_PREVIEW_SOURCE, type: 'add', sectionId: 's1' }
    assert.equal(isThemePreviewMessage({ ...add, position: 'before' }), true)
    assert.equal(isThemePreviewMessage({ ...add, position: 'after' }), true)
    assert.equal(isThemePreviewMessage({ ...add, position: 'inside' }), false)
    assert.equal(isThemePreviewMessage({ ...add, sectionId: 3, position: 'after' }), false)
  })
})

describe('reloading the preview in place', () => {
  const page = (sections: [string, string][], head = '<style>:root{--a:red}</style>', frame = '<header></header><!--section--><!--section-->'): PreviewPageShape => ({
    head,
    frame,
    sections,
  })
  const before = page([
    ['s1', '<div data-section-id="s1">Hero</div>'],
    ['s2', '<div data-section-id="s2">Grid</div>'],
  ])

  test('swaps only the sections whose HTML changed', () => {
    const after = page([
      ['s1', '<div data-section-id="s1">New hero</div>'],
      ['s2', '<div data-section-id="s2">Grid</div>'],
    ])
    assert.deepEqual(planPreviewUpdate(before, after), { kind: 'swap', sectionIds: ['s1'] })
  })

  test('nothing changed: nothing to swap', () => {
    assert.deepEqual(planPreviewUpdate(before, before), { kind: 'swap', sectionIds: [] })
  })

  test('reloads when sections were added, removed or reordered', () => {
    assert.deepEqual(planPreviewUpdate(before, page([before.sections[0]!])), { kind: 'reload' })
    assert.deepEqual(planPreviewUpdate(before, page([before.sections[1]!, before.sections[0]!])), { kind: 'reload' })
  })

  test('reloads when theme styles or the layout around the sections changed', () => {
    assert.deepEqual(planPreviewUpdate(before, page(before.sections, '<style>:root{--a:blue}</style>')), {
      kind: 'reload',
    })
    assert.deepEqual(planPreviewUpdate(before, page(before.sections, before.head, '<!--section--><!--section-->')), {
      kind: 'reload',
    })
  })
})

describe('the preview is for editing, not shopping', () => {
  type Handler = (event: unknown) => void
  const listeners: Record<string, Handler> = {}
  const posted: unknown[] = []
  Object.assign(globalThis, {
    Element: class {},
    sessionStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    document: {
      readyState: 'complete',
      addEventListener: (type: string, fn: Handler) => (listeners[type] = fn),
      removeEventListener() {},
      querySelector: () => null,
    },
    window: {
      addEventListener() {},
      removeEventListener() {},
      scrollTo() {},
      parent: { postMessage: (message: unknown) => posted.push(message) },
    },
  })
  connectThemePreview({ adminOrigin: 'http://admin.test' })

  // A target that is inside a section, and matches (or not) the blocked selector
  const click = (blocked: boolean) => {
    const calls = { prevented: false, stopped: false }
    const section = { getAttribute: () => 's1' }
    const target = Object.assign(Object.create(Element.prototype), {
      closest: (selector: string) =>
        selector === PREVIEW_BLOCKED_SELECTOR ? (blocked ? {} : null) : selector.includes('section') ? section : null,
    })
    listeners.click!({
      target,
      preventDefault: () => (calls.prevented = true),
      stopImmediatePropagation: () => (calls.stopped = true),
    })
    return calls
  }

  test('a blocked click (link, add to cart…) does nothing, but still picks the section', () => {
    posted.length = 0
    assert.deepEqual(click(true), { prevented: true, stopped: true })
    assert.equal(posted.length, 1)
  })

  test('another click (carousel arrow, tab) reaches the page', () => {
    assert.deepEqual(click(false), { prevented: false, stopped: false })
  })

  test('a form submit is stopped', () => {
    const calls = { prevented: false, stopped: false }
    listeners.submit!({
      preventDefault: () => (calls.prevented = true),
      stopImmediatePropagation: () => (calls.stopped = true),
    })
    assert.deepEqual(calls, { prevented: true, stopped: true })
  })

  test('the blocked selector names links, the cart buttons and submit buttons', () => {
    for (const part of ['a', '[data-add-to-cart]', '[data-line-qty]', 'input[type="submit"]']) {
      assert.ok(PREVIEW_BLOCKED_SELECTOR.split(', ').includes(part), part)
    }
  })
})

describe('inline edit: a double-clicked text saved from the preview', () => {
  const edit = { source: THEME_PREVIEW_SOURCE, type: 'inline-edit', sectionId: 's1', originalText: 'Hello', newText: 'Hi' }

  test('carries the section, optionally a block, and the text before and after', () => {
    assert.equal(isThemePreviewMessage(edit), true)
    assert.equal(isThemePreviewMessage({ ...edit, blockId: 'b1' }), true)
    assert.equal(isThemePreviewMessage({ ...edit, newText: '' }), true)
  })

  test('refuses a missing section, a block that is not a string, and texts that are missing or too long', () => {
    assert.equal(isThemePreviewMessage({ ...edit, sectionId: undefined }), false)
    assert.equal(isThemePreviewMessage({ ...edit, blockId: 4 }), false)
    assert.equal(isThemePreviewMessage({ ...edit, originalText: '' }), false)
    assert.equal(isThemePreviewMessage({ ...edit, originalText: undefined }), false)
    assert.equal(isThemePreviewMessage({ ...edit, newText: 7 }), false)
    assert.equal(isThemePreviewMessage({ ...edit, newText: 'x'.repeat(2001) }), false)
    assert.equal(isThemePreviewMessage({ ...edit, originalText: 'x'.repeat(2001) }), false)
    assert.equal(isThemePreviewMessage({ ...edit, source: 'someone-else' }), false)
  })

  test('the editor never receives an inline-edit as one of its own messages, only the on/off toggle', () => {
    assert.equal(isThemeEditorMessage({ ...edit, source: THEME_EDITOR_SOURCE }), false)
    assert.equal(isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'inline-edit', enabled: true }), true)
    assert.equal(isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'inline-edit', enabled: false }), true)
    assert.equal(isThemeEditorMessage({ source: THEME_EDITOR_SOURCE, type: 'inline-edit', enabled: 'yes' }), false)
  })
})
