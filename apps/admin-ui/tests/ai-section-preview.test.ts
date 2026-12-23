// The "Generate a section" preview: only the text a buyer reads, never select values like "center" or "page".
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ThemeSectionDefinition } from '@shopnex/storefront-sdk/theme'
import { previewTexts } from '../src/screens/online-store/themes/ai-section-preview'

const def = ThemeSectionDefinition.parse({
  name: 'Rich text',
  settings: [
    { id: 'heading', label: 'Heading', type: 'text' },
    { id: 'text', label: 'Text', type: 'textarea' },
    { id: 'align', label: 'Alignment', type: 'select', options: [{ value: 'center', label: 'Center' }] },
    { id: 'width', label: 'Width', type: 'select', options: [{ value: 'page', label: 'Page' }] },
    { id: 'link', label: 'Link', type: 'url' },
    { id: 'bg', label: 'Background', type: 'color' },
    { id: 'pad', label: 'Padding', type: 'range', min: 0, max: 100 },
  ],
})

test('select, colour, number and link values are not shown as content', () => {
  const settings = [
    { id: 'align', value: 'center' },
    { id: 'width', value: 'page' },
    { id: 'heading', value: 'Free delivery' },
    { id: 'bg', value: '#111111' },
    { id: 'pad', value: '48' },
    { id: 'link', value: '/collections/all' },
    { id: 'text', value: 'On every order over ৳1000' },
  ]
  assert.deepEqual(
    previewTexts(def, settings).map((s) => s.value),
    ['Free delivery', 'On every order over ৳1000'],
  )
})

test('blank text and unknown sections show nothing', () => {
  assert.deepEqual(previewTexts(def, [{ id: 'heading', value: '  ' }]), [])
  assert.deepEqual(previewTexts(undefined, [{ id: 'heading', value: 'Hi' }]), [])
})
