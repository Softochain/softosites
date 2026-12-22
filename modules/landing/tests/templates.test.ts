import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LANDING_TEMPLATES, templateById } from '../src/templates'
import { landingDocument, landingOrderInput } from '../src/landing.contract'

test('six templates, each building a valid document in Bangla and English', () => {
  assert.deepEqual(
    LANDING_TEMPLATES.map((t) => t.id),
    ['single-long', 'single-offer', 'bundle', 'catalog', 'flash-sale', 'preorder'],
  )
  for (const t of LANDING_TEMPLATES) {
    for (const language of ['bn', 'en'] as const) {
      const doc = t.build({ language, productTitle: 'Demo Panjabi' })
      assert.doesNotThrow(() => landingDocument.parse(doc), `${t.id} ${language}`)
      assert.equal(doc.settings.language, language)
      assert.equal(doc.settings.stickyLabel, language === 'bn' ? 'অর্ডার করুন' : 'Order now', `${t.id} sticky button in ${language}`)
      const types = doc.sections.map((s) => s.type)
      assert.ok(types.includes('hero'), `${t.id} has a hero`)
      assert.equal(types.filter((x) => x === 'order').length, 1, `${t.id} has one order form`)
      assert.equal(new Set(doc.sections.map((s) => s.id)).size, doc.sections.length, `${t.id} section ids are unique`)
    }
  }
})

test('templates carry their product limits and modes', () => {
  assert.equal(templateById('single-long')?.products.max, 1)
  assert.equal(templateById('bundle')?.products.min, 2)
  assert.equal(templateById('catalog')?.products.max, 24)
  const pre = templateById('preorder')!.build({ language: 'en', productTitle: 'X' })
  const order = pre.sections.find((s) => s.type === 'order')
  assert.equal(order?.type === 'order' && order.mode, 'preorder')
  const flash = templateById('flash-sale')!.build({ language: 'en', productTitle: 'X' })
  assert.ok(flash.sections.some((s) => s.type === 'countdown'))
  assert.equal(templateById('nope'), null)
})

test('sample testimonials ship switched off, so no invented reviews go live', () => {
  for (const t of LANDING_TEMPLATES) {
    const doc = t.build({ language: 'bn', productTitle: 'X' })
    for (const s of doc.sections) if (s.type === 'testimonials') assert.equal(s.enabled, false, t.id)
  }
})

test('document refuses javascript: links and bad colours', () => {
  const doc = templateById('single-offer')!.build({ language: 'en', productTitle: 'X' })
  const hero = doc.sections.find((s) => s.type === 'hero')!
  assert.throws(() => landingDocument.parse({ ...doc, sections: [{ ...hero, image: 'javascript:alert(1)' }] }))
  assert.throws(() => landingDocument.parse({ ...doc, settings: { ...doc.settings, accent: 'red' } }))
})

test('order form input: needs name, phone, address and a line', () => {
  const ok = {
    name: 'Demo Buyer',
    phone: '01712345678',
    address: 'Dhanmondi, Dhaka',
    lines: [{ variantId: '00000000-0000-4000-8000-000000000000', quantity: 2 }],
  }
  assert.doesNotThrow(() => landingOrderInput.parse(ok))
  assert.throws(() => landingOrderInput.parse({ ...ok, lines: [] }))
  assert.throws(() => landingOrderInput.parse({ ...ok, name: 'A' }))
  assert.throws(() => landingOrderInput.parse({ ...ok, lines: [{ ...ok.lines[0], quantity: 51 }] }))
  assert.throws(() => landingOrderInput.parse({ ...ok, eventId: 'bad id with spaces' }))
})

test('each template colour reads on white (WCAG AA 4.5:1), for buttons and prices alike', () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  for (const t of LANDING_TEMPLATES) {
    const accent = t.build({ language: 'en', productTitle: 'Demo' }).settings.accent
    if (!accent) continue
    const ratio = 1.05 / (lum(accent) + 0.05)
    assert.ok(ratio >= 4.5, `${t.id} accent ${accent} contrast ${ratio.toFixed(2)}`)
  }
})
