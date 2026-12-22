// Images (lazy below the fold, priority for the LCP candidate, srcset for the shop's files) and link prefetching
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  NO_PREFETCH,
  filesSrcset,
  navigationTags,
  optimizeImages,
  speculationRules,
  stickyAddToCartTags,
} from '../src/core/html-perf'

describe('optimizeImages', () => {
  const html = (body: string) =>
    `<html><body><header><img src="/logo.png"></header><main>${body}</main><footer><img src="/f.png"></footer></body></html>`
  test('first image in <main> gets fetchpriority=high, later ones are lazy; the header logo stays eager', () => {
    const out = optimizeImages(html('<img src="/hero.jpg" alt=""><img src="/b.jpg">'))
    assert.match(out, /<img src="\/logo.png" decoding="async">/)
    assert.match(out, /<img src="\/hero.jpg" alt="" fetchpriority="high">/)
    assert.match(out, /<img src="\/b.jpg" loading="lazy" decoding="async">/)
    assert.match(out, /<img src="\/f.png" loading="lazy" decoding="async">/)
  })
  test('a theme’s own loading / fetchpriority / decoding / srcset are kept', () => {
    const tag = '<img src="/a.jpg" loading="eager" decoding="sync" srcset="/a.jpg 1x">'
    assert.equal(optimizeImages(html(`<p></p>${tag}`)).includes(tag), true)
    const lazyFirst = '<img src="/x.jpg" loading="lazy">'
    assert.ok(!optimizeImages(html(lazyFirst)).includes('fetchpriority'))
  })
  test('self-closing tags stay valid', () => {
    assert.match(
      optimizeImages(html('<img src="/a.jpg"/><img src="/b.jpg" />')),
      /<img src="\/b.jpg" loading="lazy" decoding="async" \/>/,
    )
  })
  test('the shop’s files get a srcset up to the width the theme asked for', () => {
    const out = optimizeImages(html('<img src="https://s.test/api/files/p.jpg?width=800&amp;v=1">'))
    assert.match(
      out,
      /srcset="https:\/\/s.test\/api\/files\/p.jpg\?width=360&amp;v=1 360w, .*720w, https:\/\/s.test\/api\/files\/p.jpg\?width=800&amp;v=1 800w"/,
    )
    assert.match(out, /sizes="\(max-width: 800px\) 100vw, 800px"/)
  })
})

describe('filesSrcset', () => {
  test('nothing for other hosts’ paths, no width, or a width below the smallest step', () => {
    assert.equal(filesSrcset('https://cdn.test/p.jpg?width=800'), null)
    assert.equal(filesSrcset('/api/files/p.jpg'), null)
    assert.equal(filesSrcset('/api/files/p.jpg?width=200'), null)
  })
  test('relative URLs stay relative', () => {
    assert.match(
      filesSrcset('/api/files/p.jpg?width=600')!.srcset,
      /^\/api\/files\/p.jpg\?width=360 360w, \/api\/files\/p.jpg\?width=540 540w, \/api\/files\/p.jpg\?width=600 600w$/,
    )
  })
})

describe('navigation', () => {
  test('speculation rules prefetch pages, never personal paths or the API', () => {
    const rules = speculationRules()
    const json = JSON.stringify(rules)
    for (const path of ['/account*', '/cart*', '/checkout*', '/api/*', '/admin*'])
      assert.ok(NO_PREFETCH.includes(path) && json.includes(path), path)
    assert.equal(rules.prefetch[0]!.eagerness, 'moderate')
  })
  test('tags: rules, view transitions that respect reduced motion, and a fallback', () => {
    const [rules, style, script] = navigationTags()
    assert.match(rules!, /^<script type="speculationrules">\{.*\}<\/script>$/)
    JSON.parse(rules!.slice('<script type="speculationrules">'.length, -'</script>'.length))
    assert.match(style!, /@view-transition\{navigation:auto\}/)
    assert.match(style!, /prefers-reduced-motion/)
    assert.match(script!, /supports\('speculationrules'\)/)
    assert.ok(!script!.includes('</script', 8) || script!.endsWith('</script>'))
  })
})

describe('inline scripts', () => {
  const body = (tag: string) => tag.replace(/^<script>/, '').replace(/<\/script>$/, '')
  test('the prefetch fallback and the sticky Add to cart are valid JavaScript', () => {
    assert.doesNotThrow(() => new Function(body(navigationTags()[2]!)))
    const [style, script] = stickyAddToCartTags()
    assert.match(style!, /@media \(min-width:768px\)\{\.snx-sticky-atc\{display:none\}\}/)
    assert.doesNotThrow(() => new Function(body(script!)))
    // Clicks the theme's own button, so the theme's cart code runs
    assert.match(script!, /o\.click\(\)/)
    assert.match(script!, /data-add-to-cart.*data-add-to-bag/)
  })
})
