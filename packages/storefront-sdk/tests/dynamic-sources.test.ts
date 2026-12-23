// Dynamic sources: a setting connected to the page's product, collection, page or shop, as `{{ product.title }}`
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  canConnectCustomFields,
  dynamicSourceLabel,
  dynamicSourceValue,
  dynamicSourcesFor,
  isDynamicSource,
  parseDynamicSource,
} from '../src/theme'

describe('parseDynamicSource', () => {
  test('reads a field of the product, collection, page or shop', () => {
    assert.deepEqual(parseDynamicSource('{{ product.title }}'), { root: 'product', path: ['title'] })
    assert.deepEqual(parseDynamicSource('{{collection.image}}'), { root: 'collection', path: ['image'] })
    assert.deepEqual(parseDynamicSource(' {{ shop.name }} '), { root: 'shop', path: ['name'] })
    assert.deepEqual(parseDynamicSource('{{ page.title }}'), { root: 'page', path: ['title'] })
  })

  test('reads a custom field (metafield) by its key', () => {
    assert.deepEqual(parseDynamicSource('{{ product.custom_fields.material }}'), {
      root: 'product',
      path: ['custom_fields', 'material'],
    })
    assert.equal(parseDynamicSource('{{ product.custom_fields }}'), null)
    assert.equal(parseDynamicSource('{{ product.custom_fields.a.b }}'), null)
  })

  test('leaves everything else a plain value', () => {
    for (const value of [
      'Free shipping',
      'Hi {{ product.title }}',
      '{{ product.title | upcase }}',
      '{{ customer.email }}',
      '{{ settings.logo }}',
      '{{ product }}',
      '{{ product.images.first.src }}',
      '{{ product["title"] }}',
      '{% if true %}x{% endif %}',
      42,
      null,
      undefined,
    ]) {
      assert.equal(parseDynamicSource(value), null, String(value))
      assert.equal(isDynamicSource(value), false)
    }
  })

  test('round-trips through dynamicSourceValue', () => {
    const source = { root: 'product' as const, path: ['custom_fields', 'care'] }
    assert.deepEqual(parseDynamicSource(dynamicSourceValue(source)), source)
    assert.equal(dynamicSourceValue({ root: 'shop', path: ['name'] }), '{{ shop.name }}')
  })
})

describe('dynamicSourcesFor', () => {
  test("offers the page's own item and the shop, for the field's type", () => {
    const keys = (type: string, base: Parameters<typeof dynamicSourcesFor>[1]) =>
      dynamicSourcesFor(type, base).map((o) => o.key)
    assert.ok(keys('text', 'product').includes('product.title'))
    assert.ok(keys('text', 'product').includes('shop.name'))
    assert.ok(!keys('text', 'product').includes('collection.title'))
    assert.deepEqual(keys('image', 'product'), ['product.featured_image'])
    assert.deepEqual(keys('image', 'collection'), ['collection.image'])
    assert.deepEqual(keys('url', 'page'), ['page.url'])
    assert.deepEqual(keys('text', null), ['shop.name'])
    assert.deepEqual(keys('color', 'product'), [])
    assert.deepEqual(keys('checkbox', 'product'), [])
  })

  test('custom fields only on product pages, for fields that hold text or links', () => {
    assert.equal(canConnectCustomFields('text', 'product'), true)
    assert.equal(canConnectCustomFields('image', 'product'), true)
    assert.equal(canConnectCustomFields('text', 'collection'), false)
    assert.equal(canConnectCustomFields('select', 'product'), false)
  })
})

test('dynamicSourceLabel names the connection', () => {
  assert.equal(dynamicSourceLabel({ root: 'product', path: ['title'] }), 'Product title')
  assert.equal(dynamicSourceLabel({ root: 'product', path: ['custom_fields', 'material'] }), 'Product · custom field material')
})
