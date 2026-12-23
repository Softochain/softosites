// Template pages the merchant arranges (`product-offer`): the `main` section stands for the template's own output and
// is written where the merchant put it, between the other sections.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { RENDER, createLiquid, type RenderData, type SectionObject } from '../src/core/liquid'

const dir = fileURLToPath(new URL('../themes/storeplate', import.meta.url))

const section = (id: string, type: string): SectionObject => ({ id, type, settings: {}, blocks: [], block_order: [] })

function render(template: string, data: Partial<RenderData>) {
  const liquid = createLiquid('storeplate', dir, { 'sections/promo.liquid': '<b>promo {{ section.id }}</b>' })
  const renderData: RenderData = { sections: () => [], section: () => null, ...data }
  return liquid.parseAndRender(template, {}, { globals: { [RENDER]: renderData } })
}

describe('the main section', () => {
  test("is the template's output, in the merchant's order", async () => {
    const html = await render("{% sections 'product-offer' %}", {
      sections: () => [section('top', 'promo'), section('main', 'main'), section('end', 'promo')],
      main: '<form>buy</form>',
    })
    assert.equal(
      html,
      '<div data-section-id="top"><b>promo top</b></div>' +
        '<div data-section-id="main"><form>buy</form></div>' +
        '<div data-section-id="end"><b>promo end</b></div>',
    )
  })

  test('writes nothing where there is no template output', async () => {
    const html = await render("{% sections 'home' %}", { sections: () => [section('main', 'main')] })
    assert.equal(html, '')
  })
})
