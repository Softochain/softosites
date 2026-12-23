// The shared section library every theme gets, and the theme-wide style variables library sections are styled with
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  LIBRARY_SECTION_PREFIX,
  SECTION_LIBRARY,
  ThemeDefinition,
  ThemeSection,
  ThemeSectionDefinition,
  sectionVisibilityClass,
  globalGroupSections,
  globalSectionGroup,
  isThemeGlobalSection,
  isLibrarySection,
  resolveSettings,
  themeStyleCss,
  themeStyleVariables,
  withSectionLibrary,
} from '../src/theme'

describe('the section library', () => {
  test('has the sections merchants expect, every one valid against the section schema', () => {
    for (const type of [
      'lib-hero',
      'lib-image-banner',
      'lib-product-grid',
      'lib-featured-collection',
      'lib-testimonials',
      'lib-faq',
      'lib-countdown',
      'lib-video',
      'lib-image-with-text',
      'lib-rich-text',
      'lib-newsletter',
      'lib-trust-badges',
      'lib-custom-html',
    ]) {
      assert.ok(type in SECTION_LIBRARY, type)
    }
    for (const [type, section] of Object.entries(SECTION_LIBRARY)) {
      assert.ok(type.startsWith(LIBRARY_SECTION_PREFIX) && isLibrarySection(type))
      const parsed = ThemeSectionDefinition.safeParse(section)
      assert.ok(parsed.success, `${type}: ${parsed.error?.message}`)
      assert.ok(section.category, `${type} has a category`)
      const ids = section.settings.map((s) => s.id)
      assert.equal(new Set(ids).size, ids.length, `${type} repeats a setting id`)
      // Defaults are valid values (resolveSettings keeps them)
      const resolved = resolveSettings(section.settings, {})
      for (const s of section.settings) if (s.default !== undefined) assert.equal(resolved[s.id], s.default, `${type}.${s.id}`)
    }
  })

  test("is added to a theme's sections, a theme's own section of the same type winning", () => {
    const own = { name: 'Our hero', settings: [], blocks: {} }
    const definition = ThemeDefinition.parse({
      id: 'acme',
      name: 'Acme',
      sections: { 'lib-hero': own, banner: { name: 'Banner' } },
      pages: {},
    })
    const merged = withSectionLibrary(definition)
    assert.equal(merged.sections['lib-hero']!.name, 'Our hero')
    assert.equal(merged.sections.banner!.name, 'Banner')
    assert.equal(merged.sections['lib-faq']!.name, 'FAQ')
    assert.deepEqual(Object.keys(merged.sections['lib-faq']!.blocks), ['question'])
    // The input is left alone, and the merged definition is still a valid theme
    assert.equal('lib-faq' in definition.sections, false)
    assert.ok(ThemeDefinition.safeParse(merged).success)
  })
})

describe('theme-wide style variables', () => {
  const definition = {
    checkout: { accent: 'color_primary', background: 'color_bg', text: 'color_text', headingFont: 'font_h', bodyFont: 'font_b' },
  }

  test("read the theme's colors and fonts through its checkout branding", () => {
    const vars = themeStyleVariables(definition, {
      color_primary: '#803f3b',
      color_bg: '#ffffff',
      color_text: '#111111',
      font_h: 'Playfair Display',
      font_b: 'Inter, sans-serif',
    })
    assert.deepEqual(vars, {
      '--sx-accent': '#803f3b',
      '--sx-background': '#ffffff',
      '--sx-text': '#111111',
      '--sx-heading-font': 'Playfair Display',
      '--sx-body-font': 'Inter, sans-serif',
    })
    assert.equal(
      themeStyleCss({ '--sx-accent': '#803f3b', '--sx-text': '#111111' }),
      ':root{--sx-accent:#803f3b;--sx-text:#111111}',
    )
  })

  test('let nothing through that could end the CSS rule', () => {
    const vars = themeStyleVariables(definition, {
      color_primary: 'red;}body{display:none',
      color_bg: '#fff',
      font_h: 'x;}</style><script>alert(1)</script>',
      font_b: 42,
    })
    assert.deepEqual(vars, {})
    assert.equal(themeStyleCss(vars), '')
    assert.deepEqual(themeStyleVariables({}, { color_primary: '#803f3b' }), {})
  })
})

describe('header and footer groups', () => {
  const definition = withSectionLibrary(
    ThemeDefinition.parse({
      id: 'acme',
      name: 'Acme',
      sections: {
        announcement: { name: 'Announcement' },
        header: { name: 'Header', group: 'header' },
        footer: { name: 'Footer', group: 'footer' },
      },
      pages: {
        static: {
          name: 'Header',
          sections: [
            { id: 'announcement', type: 'announcement', settings: {} },
            { id: 'header', type: 'header', settings: {} },
            { id: 'footer', type: 'footer', settings: {} },
          ],
        },
      },
    }),
  )
  const s = (id: string, type: string, group?: 'header' | 'footer') => ({ id, type, settings: {}, ...(group && { group }) })

  test("a merchant's section goes after the theme section above it in its group", () => {
    const global = [
      s('announcement', 'announcement'),
      s('promo', 'lib-countdown', 'header'),
      s('header', 'header'),
      s('badges', 'lib-trust-badges', 'header'),
      s('footer', 'footer'),
    ]
    assert.deepEqual(globalGroupSections(definition, global, global[0]!).after.map((x) => x.id), ['promo'])
    assert.deepEqual(globalGroupSections(definition, global, global[2]!).after.map((x) => x.id), ['badges'])
    assert.deepEqual(globalGroupSections(definition, global, global[4]!), { before: [], after: [] })
  })

  test('one above every theme section of its group goes before the first; groups stay apart', () => {
    const global = [
      s('announcement', 'announcement'),
      s('header', 'header'),
      s('news', 'lib-newsletter', 'footer'),
      s('footer', 'footer'),
    ]
    assert.equal(globalSectionGroup(definition, global[2]!), 'footer')
    assert.equal(isThemeGlobalSection(definition, global[2]!), false)
    assert.equal(isThemeGlobalSection(definition, global[0]!), true)
    assert.deepEqual(globalGroupSections(definition, global, global[1]!).after, [])
    assert.deepEqual(globalGroupSections(definition, global, global[3]!).before.map((x) => x.id), ['news'])
  })
})

describe('per-device visibility', () => {
  test('is optional on a section, desktop or mobile only', () => {
    const base = { id: 'a', type: 'hero', settings: {} }
    assert.ok(ThemeSection.safeParse(base).success)
    assert.ok(ThemeSection.safeParse({ ...base, visibility: 'mobile' }).success)
    assert.equal(ThemeSection.safeParse({ ...base, visibility: 'tv' }).success, false)
    assert.equal(sectionVisibilityClass('desktop'), 'shopnex-hide-mobile')
    assert.equal(sectionVisibilityClass('mobile'), 'shopnex-hide-desktop')
    assert.equal(sectionVisibilityClass(undefined), null)
  })
})
