// "Generate section from a prompt": what the AI is offered, and the check on what it answers
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ThemeDefinition, generatableSections, validateGeneratedSection, withSectionLibrary } from '../src/theme'

const definition = withSectionLibrary(
  ThemeDefinition.parse({ id: 'acme', name: 'Acme', sections: { banner: { name: 'Banner' } }, pages: {} }),
)
let n = 0
const newId = (kind: 'section' | 'block') => `${kind}-${++n}`

describe('generatableSections', () => {
  test("offers the library's sections, never custom HTML or the theme's own, without image or code settings", () => {
    const offered = generatableSections(definition)
    const types = offered.map((s) => s.type)
    assert.ok(types.includes('lib-custom-layout') && types.includes('lib-faq'))
    assert.equal(types.includes('lib-custom-html'), false)
    assert.equal(types.includes('banner'), false)
    for (const s of offered) {
      for (const f of [...s.settings, ...s.blocks.flatMap((b) => b.settings)]) {
        assert.ok(['text', 'textarea', 'url', 'color', 'range', 'select', 'checkbox'].includes(f.type), `${s.type}.${f.id}`)
      }
    }
    const layout = offered.find((s) => s.type === 'lib-custom-layout')!
    assert.deepEqual(layout.settings.find((f) => f.id === 'columns_desktop'), {
      id: 'columns_desktop', label: 'Columns on desktop', type: 'range', min: 1, max: 6,
    })
    assert.equal(layout.maxBlocks, 12)
    assert.ok(layout.settings.find((f) => f.id === 'vertical_align')!.options!.includes('center'))
  })
})

describe('validateGeneratedSection', () => {
  test('keeps allowed values, falls back to defaults for the rest, and gives new ids', () => {
    const result = validateGeneratedSection(
      definition,
      {
        type: 'lib-custom-layout',
        name: '  Why us  ',
        settings: [
          { id: 'heading', value: 'Why shop with us' },
          { id: 'columns_desktop', value: '4' },
          { id: 'columns_tablet', value: '9' }, // out of range
          { id: 'gap', value: '27' }, // snapped to the step
          { id: 'vertical_align', value: 'middle' }, // not an option
          { id: 'unknown', value: 'x' },
        ],
        blocks: [
          {
            type: 'column',
            settings: [
              { id: 'heading', value: '<b>Fast</b>' },
              { id: 'button_link', value: 'javascript:alert(1)' },
              { id: 'background', value: '#ABCDEF' },
              { id: 'text_color', value: 'red' },
            ],
          },
          { type: 'nope', settings: [] },
        ],
      },
      newId,
    )
    assert.ok(result.ok)
    const { section, name } = result
    assert.equal(name, 'Why us')
    assert.match(section.id, /^section-/)
    assert.equal(section.type, 'lib-custom-layout')
    assert.equal(section.settings.heading, 'Why shop with us')
    assert.equal(section.settings.columns_desktop, 4)
    assert.equal(section.settings.columns_tablet, 2)
    assert.equal(section.settings.gap, 28)
    assert.equal(section.settings.vertical_align, 'stretch')
    assert.equal('unknown' in section.settings, false)
    assert.equal(section.blocks!.length, 1)
    const column = section.blocks![0]!
    assert.match(column.id, /^block-/)
    // Text stays text: the template escapes it
    assert.equal(column.settings.heading, '<b>Fast</b>')
    assert.equal(column.settings.background, '#abcdef')
    assert.equal(column.settings.text_color, '#111827')
  })

  test('keeps links on the shop', () => {
    const def = definition.sections['lib-custom-layout']!
    const urlField = def.blocks.column!.settings.find((f) => f.type === 'url')
    if (!urlField) return
    const link = (value: string) =>
      validateGeneratedSection(
        definition,
        { type: 'lib-custom-layout', name: 'x', settings: [], blocks: [{ type: 'column', settings: [{ id: urlField.id, value }] }] },
        newId,
      )
    const kept = (value: string) => {
      const r = link(value)
      assert.ok(r.ok)
      return r.section.blocks![0]!.settings[urlField.id]
    }
    assert.equal(kept('/collections/all'), '/collections/all')
    assert.equal(kept('#faq'), '#faq')
    assert.notEqual(kept('//evil.example'), '//evil.example')
    assert.notEqual(kept('https://evil.example'), 'https://evil.example')
    assert.notEqual(kept('javascript:alert(1)'), 'javascript:alert(1)')
  })

  test('caps blocks at the section limit', () => {
    const blocks = Array.from({ length: 20 }, () => ({ type: 'column', settings: [] }))
    const result = validateGeneratedSection(definition, { type: 'lib-custom-layout', name: 'x', settings: [], blocks }, newId)
    assert.ok(result.ok)
    assert.equal(result.section.blocks!.length, 12)
  })

  test("refuses custom HTML, the theme's own sections and unknown types", () => {
    for (const type of ['lib-custom-html', 'banner', 'lib-nope', 'main-product']) {
      const result = validateGeneratedSection(definition, { type, name: 'x', settings: [], blocks: [] }, newId)
      assert.equal(result.ok, false, type)
    }
  })
})
