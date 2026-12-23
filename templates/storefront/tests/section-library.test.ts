// The shared section library renders in every theme: each section with its defaults, styled once per page, and a
// theme's own section file of the same name wins.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { SECTION_LIBRARY, resolveSettings, type ThemeSettingField } from '@shopnex/storefront-sdk/theme'

process.env.SHOPNEX_LIBRARY_DIR = fileURLToPath(new URL('../library', import.meta.url))
const { SafeHtml, settingsObject } = await import('../src/core/drops')
const { RENDER, createLiquid } = await import('../src/core/liquid')
type RenderData = import('../src/core/liquid').RenderData
type SectionObject = import('../src/core/liquid').SectionObject

const dir = fileURLToPath(new URL('../themes/storeplate', import.meta.url))

const demoProducts = [
  { title: 'Linen shirt', url: '/products/linen-shirt', price: 129900, compare_at_price: 0, featured_image: null },
  { title: 'Canvas tote', url: '/products/canvas-tote', price: 59900, compare_at_price: 79900, featured_image: null },
]

function sectionOf(type: string, id = type): SectionObject {
  const def = SECTION_LIBRARY[type]!
  const blocks = Object.entries(def.blocks ?? {}).map(([blockType, b], i) => ({
    id: `${id}-b${i}`,
    type: blockType,
    shopify_attributes: new SafeHtml(`data-block-id="${id}-b${i}"`),
    settings: settingsObject(b.settings, resolveSettings(b.settings, {}), {} as never),
  }))
  return {
    id,
    type,
    settings: settingsObject(def.settings as ThemeSettingField[], resolveSettings(def.settings, {}), {} as never, {
      dynamic: true,
    }),
    blocks,
    block_order: blocks.map((b) => b.id),
  }
}

function render(sections: SectionObject[], files: Record<string, string> = {}, globals: Record<string, unknown> = {}) {
  const liquid = createLiquid('storeplate', dir, files)
  const renderData: RenderData = { sections: () => sections, section: () => null }
  return liquid.parseAndRender("{% sections 'home' %}", {}, {
    globals: {
      shop: { name: 'Demo Store', currency: 'BDT', language: 'en' },
      collections: { all: { title: 'All products', url: '/collections/all', products: demoProducts } },
      request: { design_mode: true, origin: 'https://demo.example.test' },
      ...globals,
      [RENDER]: renderData,
    },
  })
}

describe('the section library', () => {
  for (const type of Object.keys(SECTION_LIBRARY)) {
    test(`${type} renders with its defaults`, async () => {
      const html = await render([sectionOf(type)])
      assert.match(html, new RegExp(`^<style data-shopnex-library>[\\s\\S]+</style><div data-section-id="${type}">`))
      assert.match(html, /class="sx[ "]/)
      assert.doesNotMatch(html, /Liquid|undefined|\[object Object\]/)
    })
  }

  test('a product grid lists the products, with prices', async () => {
    const html = await render([sectionOf('lib-product-grid')])
    assert.match(html, /href="\/products\/linen-shirt"/)
    assert.match(html, /Canvas tote/)
    assert.match(html, /<s>/)
  })

  test('styles are written once a page, before the first library section', async () => {
    const html = await render([sectionOf('lib-faq', 'a'), sectionOf('lib-rich-text', 'b')])
    assert.equal(html.match(/<style data-shopnex-library>/g)?.length, 1)
    assert.ok(html.indexOf('<style data-shopnex-library>') < html.indexOf('data-section-id="a"'))
  })

  test("a theme's own file of the same name wins", async () => {
    const html = await render([sectionOf('lib-faq')], { 'sections/lib-faq.liquid': '<p>our faq</p>' })
    assert.match(html, /<div data-section-id="lib-faq"><p>our faq<\/p><\/div>/)
  })

  test('blocks render with their attributes for the editor', async () => {
    const html = await render([sectionOf('lib-testimonials', 't')])
    assert.match(html, /data-block-id="t-b0"/)
    assert.match(html, /★★★★★/)
  })

  test('the newsletter shows only in the editor until it has a form address', async () => {
    const live = await render([sectionOf('lib-newsletter')], {}, { request: { design_mode: false } })
    assert.doesNotMatch(live, /<form/)
    const editor = await render([sectionOf('lib-newsletter')])
    assert.match(editor, /<form/)
  })

  test('a countdown without an end date renders nothing on the live shop, only in the editor', async () => {
    const live = await render([sectionOf('lib-countdown')], {}, { request: { design_mode: false } })
    assert.doesNotMatch(live, /class="sx sx-count/)
    const editor = await render([sectionOf('lib-countdown')])
    assert.match(editor, /sx-count__clock/)
    const dated = sectionOf('lib-countdown')
    dated.settings = settingsObject(
      SECTION_LIBRARY['lib-countdown']!.settings as ThemeSettingField[],
      resolveSettings(SECTION_LIBRARY['lib-countdown']!.settings, { ends_at: '2027-01-31T23:59' }),
      {} as never,
    )
    const withDate = await render([dated], {}, { request: { design_mode: false } })
    assert.match(withDate, /data-sx-countdown="2027-01-31T23:59">/)
  })
})

describe('header and footer groups', () => {
  test("{% section %} writes the merchant's group sections around the theme's global section", async () => {
    const liquid = createLiquid('storeplate', dir, { 'sections/bar.liquid': '<p>bar</p>' })
    const bar: SectionObject = { id: 'bar', type: 'bar', settings: {} as never, blocks: [], block_order: [] }
    const renderData: RenderData = {
      sections: () => [],
      section: (name) => (name === 'bar' ? bar : null),
      sectionGroup: () => ({ before: [sectionOf('lib-rich-text', 'top')], after: [sectionOf('lib-trust-badges', 'below')] }),
    }
    const html = await liquid.parseAndRender("{% section 'bar' %}", {}, {
      globals: { shop: { name: 'Demo Store' }, request: { design_mode: false }, [RENDER]: renderData },
    })
    const top = html.indexOf('data-section-id="top"')
    const own = html.indexOf('data-section-id="bar"')
    const below = html.indexOf('data-section-id="below"')
    assert.ok(top !== -1 && top < own && own < below, html)
  })
})

describe('per-device visibility', () => {
  test('a section shown only on desktop or mobile gets its class, and the rules once a page', async () => {
    const html = await render([
      { ...sectionOf('lib-rich-text', 'd'), visibility: 'desktop' },
      { ...sectionOf('lib-faq', 'm'), visibility: 'mobile' },
      sectionOf('lib-video', 'all'),
    ])
    assert.match(html, /<div data-section-id="d" class="shopnex-hide-mobile">/)
    assert.match(html, /<div data-section-id="m" class="shopnex-hide-desktop">/)
    assert.match(html, /<div data-section-id="all">/)
    assert.equal(html.match(/<style data-shopnex-visibility>/g)?.length, 1)
    assert.match(html, /max-width:749px\)\{\.shopnex-hide-mobile\{display:none!important\}/)
  })

  test('a page with no device-only section writes no rules', async () => {
    assert.doesNotMatch(await render([sectionOf('lib-faq')]), /data-shopnex-visibility/)
  })
})
