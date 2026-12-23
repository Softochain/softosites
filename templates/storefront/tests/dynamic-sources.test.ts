// Dynamic sources: a section or block setting connected to the page's data (`{{ product.title }}`) shows the live value
// where the section renders, in the editor's preview as on the storefront.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { Drop } from 'liquidjs'
import type { ThemeSettingField } from '@shopnex/storefront-sdk/theme'

process.env.SHOPNEX_PUBLIC_URL = 'https://api.example.test/'
const { DynamicSourceRef, ImageDrop, MoneyDrop, SafeHtml, settingsObject } = await import('../src/core/drops')
const { RENDER, createLiquid } = await import('../src/core/liquid')
type RenderData = import('../src/core/liquid').RenderData
type SectionObject = import('../src/core/liquid').SectionObject

const dir = fileURLToPath(new URL('../themes/storeplate', import.meta.url))

const fields: ThemeSettingField[] = [
  { id: 'heading', label: 'Heading', type: 'text' },
  { id: 'image', label: 'Image', type: 'image' },
  { id: 'link', label: 'Link', type: 'url' },
  { id: 'color', label: 'Color', type: 'color' },
]

/** A product whose title comes in later, as the storefront's lazy lookups do */
class SlowProduct extends Drop {
  get title() {
    return Promise.resolve('Linen <shirt>')
  }
  get price() {
    return new MoneyDrop({ amountMinor: 129900, currencyCode: 'BDT' })
  }
  get featured_image() {
    return new ImageDrop({ id: 'i1', url: 'https://cdn.example.test/shirt.jpg', altText: null, width: 10, height: 10 } as never)
  }
  get url() {
    return '/products/linen-shirt'
  }
  get custom_fields() {
    return { material: 'Linen' }
  }
}

function render(section: SectionObject, globals: Record<string, unknown>) {
  const liquid = createLiquid('storeplate', dir, {
    'sections/promo.liquid':
      '<h2>{{ section.settings.heading }}</h2><img src="{{ section.settings.image }}"><a href="{{ section.settings.link }}">x</a>' +
      '{% for block in section.blocks %}<i>{{ block.settings.heading }}</i>{% endfor %}',
  })
  const renderData: RenderData = { sections: () => [section], section: () => null }
  return liquid.parseAndRender("{% sections 'product' %}", {}, { globals: { ...globals, [RENDER]: renderData } })
}

const values = (v: Record<string, string>) =>
  settingsObject(fields, v, {} as never, { dynamic: true }) as Record<string, unknown>

describe('settings connected to a dynamic source', () => {
  test('become references only in sections and blocks, and only for text, link and image fields', () => {
    const s = values({ heading: '{{ product.title }}', image: '{{ product.featured_image }}', color: '{{ product.title }}' })
    assert.ok(s.heading instanceof DynamicSourceRef)
    assert.ok(s.image instanceof DynamicSourceRef)
    assert.equal(s.color, '{{ product.title }}')
    // Theme-wide settings are not connected: the value stays as typed (an image one is not a URL, so it's dropped)
    const theme = settingsObject(fields, { heading: '{{ product.title }}', image: '{{ product.featured_image }}' }, {} as never)
    assert.equal(theme.heading, '{{ product.title }}')
    assert.equal(theme.image, '')
  })

  test("render the page's live values, escaped", async () => {
    const section: SectionObject = {
      id: 's1',
      type: 'promo',
      settings: values({
        heading: '{{ product.title }}',
        image: '{{ product.featured_image }}',
        link: '{{ product.url }}',
      }),
      blocks: [{ id: 'b1', type: 'row', shopify_attributes: new SafeHtml(''), settings: values({ heading: '{{ product.custom_fields.material }}' }) }],
      block_order: ['b1'],
    }
    const html = await render(section, { product: new SlowProduct() })
    assert.equal(
      html,
      '<div data-section-id="s1"><h2>Linen &lt;shirt&gt;</h2><img src="https://cdn.example.test/shirt.jpg">' +
        '<a href="/products/linen-shirt">x</a><i>Linen</i></div>',
    )
  })

  test('a price reads as the formatted price, the shop name from the shop', async () => {
    const section: SectionObject = {
      id: 's2',
      type: 'promo',
      settings: values({ heading: '{{ product.price }}' }),
      blocks: [{ id: 'b1', type: 'row', shopify_attributes: new SafeHtml(''), settings: values({ heading: '{{ shop.name }}' }) }],
      block_order: ['b1'],
    }
    const html = await render(section, { product: new SlowProduct(), shop: { name: 'Demo Store', language: 'en' } })
    // Taka is written the Bangladeshi way (storefront-sdk formatTaka): ৳ first, no paisa on a whole amount
    assert.match(html, /<h2>৳1,299<\/h2>/)
    assert.match(html, /<i>Demo Store<\/i>/)
  })

  test('is empty where the page has no such item, and an unsafe link is dropped', async () => {
    const section: SectionObject = {
      id: 's3',
      type: 'promo',
      settings: values({ heading: '{{ collection.title }}', link: '{{ product.url }}' }),
      blocks: [],
      block_order: [],
    }
    const html = await render(section, { product: { url: 'javascript:alert(1)' } })
    assert.equal(html, '<div data-section-id="s3"><h2></h2><img src=""><a href="">x</a></div>')
  })
})
