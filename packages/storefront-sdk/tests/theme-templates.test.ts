// Alternate templates: page ids like `product-offer`, which one renders an item, and what a new one starts with.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  THEME_MAIN_SECTION,
  ThemeDefinition,
  ThemeDocument,
  activeTemplate,
  alternateTemplates,
  defaultTemplateSections,
  parseTemplatePageId,
  templatePageId,
} from '../src/theme'

const doc = (pages: string[]) =>
  ThemeDocument.parse({ settings: {}, pages: Object.fromEntries(pages.map((p) => [p, { sections: [] }])) })

describe('template page ids', () => {
  test('round-trip base and alternates', () => {
    assert.equal(templatePageId('product'), 'product')
    assert.equal(templatePageId('product', 'offer'), 'product-offer')
    assert.deepEqual(parseTemplatePageId('product'), { base: 'product', suffix: null })
    assert.deepEqual(parseTemplatePageId('product-offer'), { base: 'product', suffix: 'offer' })
    assert.deepEqual(parseTemplatePageId('collection-sale-2'), { base: 'collection', suffix: 'sale-2' })
    assert.deepEqual(parseTemplatePageId('page-about_us'), { base: 'page', suffix: 'about_us' })
  })

  test('other pages are not templates', () => {
    for (const id of ['home', 'static', 'products', 'product-', 'product-Offer', 'productoffer', 'cart', 'blog-news'])
      assert.equal(parseTemplatePageId(id), null, id)
  })

  test('a document lists its alternates per base, sorted', () => {
    const d = doc(['home', 'product', 'product-offer', 'product-bundle', 'collection-sale', 'page-faq'])
    assert.deepEqual(alternateTemplates(d, 'product'), ['product-bundle', 'product-offer'])
    assert.deepEqual(alternateTemplates(d, 'collection'), ['collection-sale'])
    assert.deepEqual(alternateTemplates(d, 'page'), ['page-faq'])
  })
})

describe('activeTemplate', () => {
  const d = doc(['product', 'product-offer', 'collection-sale'])
  test('uses the assigned template when the document has it', () => {
    assert.equal(activeTemplate(d, 'product', 'product-offer'), 'product-offer')
  })
  test('falls back to the base', () => {
    assert.equal(activeTemplate(d, 'product', null), 'product')
    assert.equal(activeTemplate(d, 'product', undefined), 'product')
    // deleted template
    assert.equal(activeTemplate(d, 'product', 'product-gone'), 'product')
    // another base's template is never used
    assert.equal(activeTemplate(d, 'product', 'collection-sale'), 'product')
    assert.equal(activeTemplate(d, 'product', 'home'), 'product')
  })
})

describe('defaultTemplateSections', () => {
  const definition = ThemeDefinition.parse({
    id: 't',
    name: 'T',
    sections: { hero: { name: 'Hero' } },
    pages: {
      home: { name: 'Home', sections: [] },
      collection: { name: 'Collection', sections: [{ id: 'grid', type: 'hero', settings: {} }] },
    },
  })
  test("the theme's own sections for a base it declares", () => {
    assert.deepEqual(
      defaultTemplateSections(definition, 'collection').map((s) => s.id),
      ['grid'],
    )
  })
  test('else only the template content', () => {
    assert.deepEqual(defaultTemplateSections(definition, 'product'), [
      { id: THEME_MAIN_SECTION, type: THEME_MAIN_SECTION, settings: {} },
    ])
  })
})
