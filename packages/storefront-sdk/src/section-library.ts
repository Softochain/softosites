// The shared section library: sections every theme gets on top of its own (hero, banner, product grid, FAQ…), as
// Shopify's section library. The storefront renders them from its own library folder (sections/lib-*.liquid), styled
// with the theme-wide style variables (themeStyleVariables), so they pick up each theme's colors and fonts.
// A theme that ships a section of the same type keeps its own.
import type { ThemeDefinition, ThemeSectionDefinition, ThemeSettingField, ThemeSettings } from './theme'

/** Library section types start with this, so they never clash with a theme's own */
export const LIBRARY_SECTION_PREFIX = 'lib-'
export const isLibrarySection = (type: string) => type.startsWith(LIBRARY_SECTION_PREFIX)

const heading = (fallback: string): ThemeSettingField => ({ id: 'heading', label: 'Heading', type: 'text', default: fallback })
const align: ThemeSettingField = {
  id: 'align',
  label: 'Alignment',
  type: 'select',
  options: [
    { value: 'left', label: 'Left' },
    { value: 'center', label: 'Center' },
  ],
  default: 'center',
}
const scheme: ThemeSettingField = {
  id: 'scheme',
  label: 'Colors',
  type: 'select',
  options: [
    { value: 'page', label: 'Page' },
    { value: 'soft', label: 'Soft' },
    { value: 'accent', label: 'Accent' },
    { value: 'dark', label: 'Dark' },
  ],
  default: 'page',
}
const padding: ThemeSettingField = {
  id: 'padding',
  label: 'Space above and below',
  type: 'range',
  min: 0,
  max: 120,
  step: 4,
  unit: 'px',
  default: 48,
}
const button = (label = 'Shop now'): ThemeSettingField[] => [
  { id: 'button_label', label: 'Button label', type: 'text', default: label },
  { id: 'button_link', label: 'Button link', type: 'url', default: '/collections/all' },
]

type LibrarySection = Omit<ThemeSectionDefinition, 'blocks' | 'settings'> & {
  settings: ThemeSettingField[]
  blocks?: ThemeSectionDefinition['blocks']
}

export const SECTION_LIBRARY: Record<string, LibrarySection> = {
  'lib-hero': {
    name: 'Hero',
    category: 'Banners',
    settings: [
      { id: 'image', label: 'Background image', type: 'image' },
      heading('Made for everyday'),
      { id: 'text', label: 'Text', type: 'textarea', default: 'New arrivals, fresh every week.' },
      ...button(),
      { id: 'overlay', label: 'Image overlay', type: 'range', min: 0, max: 90, step: 5, unit: '%', default: 35 },
      {
        id: 'height',
        label: 'Height',
        type: 'select',
        options: [
          { value: 'small', label: 'Small' },
          { value: 'medium', label: 'Medium' },
          { value: 'large', label: 'Large' },
        ],
        default: 'medium',
      },
      align,
    ],
  },
  'lib-image-banner': {
    name: 'Image banner',
    category: 'Banners',
    settings: [
      { id: 'image', label: 'Image', type: 'image' },
      { id: 'mobile_image', label: 'Mobile image', type: 'image', info: 'Optional: shown on phones instead' },
      { id: 'link', label: 'Link', type: 'url' },
      { id: 'alt', label: 'Image description', type: 'text', default: '' },
    ],
  },
  'lib-product-grid': {
    name: 'Product grid',
    category: 'Products',
    settings: [
      heading('Shop the collection'),
      { id: 'collection', label: 'Collection', type: 'collection' },
      { id: 'limit', label: 'Products to show', type: 'range', min: 2, max: 24, step: 1, default: 8 },
      { id: 'columns', label: 'Columns on desktop', type: 'range', min: 2, max: 5, step: 1, default: 4 },
      { id: 'show_price', label: 'Show prices', type: 'checkbox', default: true },
      padding,
    ],
  },
  'lib-featured-collection': {
    name: 'Featured collection',
    category: 'Products',
    settings: [
      { id: 'collection', label: 'Collection', type: 'collection' },
      { id: 'text', label: 'Text', type: 'textarea', info: "Leave empty to show the collection's description" },
      { id: 'limit', label: 'Products to show', type: 'range', min: 2, max: 12, step: 1, default: 4 },
      ...button('View all'),
      scheme,
    ],
  },
  'lib-testimonials': {
    name: 'Testimonials',
    category: 'Trust',
    settings: [heading('What customers say'), scheme, padding],
    blocks: {
      quote: {
        name: 'Testimonial',
        settings: [
          { id: 'quote', label: 'Quote', type: 'textarea', default: 'Fast delivery and the quality is great.' },
          { id: 'author', label: 'Name', type: 'text', default: 'A happy customer' },
          { id: 'rating', label: 'Stars', type: 'range', min: 0, max: 5, step: 1, default: 5 },
        ],
      },
    },
    max_blocks: 12,
  },
  'lib-faq': {
    name: 'FAQ',
    category: 'Text',
    settings: [heading('Questions'), padding],
    blocks: {
      question: {
        name: 'Question',
        settings: [
          { id: 'question', label: 'Question', type: 'text', default: 'How long does delivery take?' },
          { id: 'answer', label: 'Answer', type: 'textarea', default: 'Usually 2–4 days.' },
        ],
      },
    },
    max_blocks: 30,
  },
  'lib-countdown': {
    name: 'Countdown',
    category: 'Promotions',
    settings: [
      heading('Sale ends in'),
      {
        id: 'ends_at',
        label: 'Ends at',
        type: 'text',
        placeholder: '2027-01-31T23:59',
        info: 'Date and time, like 2027-01-31T23:59 (shop visitors see it in their own time zone)',
      },
      { id: 'ended_text', label: 'Text after it ends', type: 'text', default: 'This offer has ended' },
      ...button(),
      scheme,
    ],
  },
  'lib-video': {
    name: 'Video',
    category: 'Media',
    settings: [
      heading(''),
      {
        id: 'url',
        label: 'Video link',
        type: 'url',
        info: 'A YouTube or Vimeo link, or a link to an .mp4 file',
      },
      { id: 'cover', label: 'Cover image', type: 'image' },
      padding,
    ],
  },
  'lib-image-with-text': {
    name: 'Image with text',
    category: 'Media',
    settings: [
      { id: 'image', label: 'Image', type: 'image' },
      heading('Our story'),
      { id: 'text', label: 'Text', type: 'textarea', default: 'Tell customers what makes your shop different.' },
      ...button('Learn more'),
      {
        id: 'image_side',
        label: 'Image on',
        type: 'select',
        options: [
          { value: 'left', label: 'Left' },
          { value: 'right', label: 'Right' },
        ],
        default: 'left',
      },
      scheme,
    ],
  },
  'lib-rich-text': {
    name: 'Rich text',
    category: 'Text',
    settings: [
      heading('Talk about your brand'),
      { id: 'text', label: 'Text', type: 'textarea', default: 'Share what your shop stands for.' },
      ...button(''),
      align,
      scheme,
      padding,
    ],
  },
  'lib-newsletter': {
    name: 'Newsletter',
    category: 'Promotions',
    settings: [
      heading('Get 10% off your first order'),
      { id: 'text', label: 'Text', type: 'textarea', default: 'Join our list for new arrivals and offers.' },
      {
        id: 'action',
        label: 'Sign-up form address',
        type: 'url',
        info: 'Where the form posts (your email service’s form URL). Without it the form shows only in the editor.',
      },
      { id: 'field', label: 'Email field name', type: 'text', default: 'email' },
      { id: 'button_label', label: 'Button label', type: 'text', default: 'Subscribe' },
      scheme,
    ],
  },
  'lib-trust-badges': {
    name: 'Trust badges',
    category: 'Trust',
    settings: [scheme, padding],
    blocks: {
      badge: {
        name: 'Badge',
        settings: [
          {
            id: 'icon',
            label: 'Icon',
            type: 'select',
            options: [
              { value: 'truck', label: 'Delivery' },
              { value: 'shield', label: 'Secure payment' },
              { value: 'return', label: 'Returns' },
              { value: 'cash', label: 'Cash on delivery' },
              { value: 'chat', label: 'Support' },
              { value: 'star', label: 'Quality' },
            ],
            default: 'truck',
          },
          { id: 'title', label: 'Title', type: 'text', default: 'Fast delivery' },
          { id: 'text', label: 'Text', type: 'text', default: 'All over the country' },
        ],
      },
    },
    max_blocks: 6,
  },
  // Free-form: a grid of columns the merchant composes (or AI drafts), each with its own content and look
  'lib-custom-layout': {
    name: 'Custom layout',
    category: 'Advanced',
    settings: [
      heading(''),
      { id: 'text', label: 'Intro text', type: 'textarea', default: '' },
      { id: 'columns_desktop', label: 'Columns on desktop', type: 'range', min: 1, max: 6, step: 1, default: 3 },
      { id: 'columns_tablet', label: 'Columns on tablet', type: 'range', min: 1, max: 4, step: 1, default: 2 },
      { id: 'columns_mobile', label: 'Columns on mobile', type: 'range', min: 1, max: 2, step: 1, default: 1 },
      { id: 'gap', label: 'Space between columns', type: 'range', min: 0, max: 64, step: 4, unit: 'px', default: 24 },
      {
        id: 'vertical_align',
        label: 'Align columns',
        type: 'select',
        options: [
          { value: 'start', label: 'Top' },
          { value: 'center', label: 'Middle' },
          { value: 'stretch', label: 'Same height' },
        ],
        default: 'stretch',
      },
      align,
      scheme,
      padding,
    ],
    blocks: {
      column: {
        name: 'Column',
        settings: [
          { id: 'image', label: 'Image', type: 'image' },
          {
            id: 'image_ratio',
            label: 'Image shape',
            type: 'select',
            options: [
              { value: '1/1', label: 'Square' },
              { value: '4/3', label: 'Landscape' },
              { value: '3/4', label: 'Portrait' },
              { value: '16/9', label: 'Wide' },
            ],
            default: '4/3',
          },
          heading('Column heading'),
          { id: 'text', label: 'Text', type: 'textarea', default: 'Describe a feature, a promise or a product.' },
          ...button(''),
          { id: 'background', label: 'Background', type: 'color', default: '#f4f4f5' },
          { id: 'text_color', label: 'Text color', type: 'color', default: '#111827' },
          { id: 'padding', label: 'Inner space', type: 'range', min: 0, max: 48, step: 4, unit: 'px', default: 24 },
          {
            id: 'align',
            label: 'Text alignment',
            type: 'select',
            options: [
              { value: 'left', label: 'Left' },
              { value: 'center', label: 'Center' },
            ],
            default: 'left',
          },
        ],
      },
    },
    max_blocks: 12,
  },
  'lib-custom-html': {
    name: 'Custom HTML',
    category: 'Advanced',
    settings: [
      {
        id: 'html',
        label: 'HTML',
        type: 'code',
        language: 'html',
        info: 'Shown as is: scripts run on your storefront, so only paste code you trust.',
      },
      padding,
    ],
  },
}

/**
 * The theme's definition with the library's sections added (a theme's own section of the same type wins). The library
 * sections can go on any page and in the header or footer group.
 */
export function withSectionLibrary<T extends Pick<ThemeDefinition, 'sections'>>(definition: T): T {
  const sections: ThemeDefinition['sections'] = { ...definition.sections }
  for (const [type, section] of Object.entries(SECTION_LIBRARY)) {
    if (!(type in sections)) sections[type] = { ...section, blocks: section.blocks ?? {} }
  }
  return { ...definition, sections }
}

// ── theme-wide styles ─────────────────────────────────────────────────────────

const HEX = /^#[0-9a-fA-F]{6}$/
// A font family as a select value: letters, digits, spaces, commas, quotes and dashes, nothing that ends the rule
const FONT = /^[A-Za-z0-9 ,'"_-]{1,80}$/

/**
 * The theme's colors and fonts as CSS variables (`--sx-accent`, `--sx-background`, `--sx-text`, `--sx-heading-font`,
 * `--sx-body-font`), read through its checkout branding mapping (which setting is the accent color, which the font).
 * Library sections are styled with these, so they match whichever theme they're in. Only valid values get through.
 */
export function themeStyleVariables(
  definition: Pick<ThemeDefinition, 'checkout'>,
  settings: ThemeSettings,
): Record<string, string> {
  const branding = definition.checkout ?? {}
  const out: Record<string, string> = {}
  const color = (name: string, id: string | undefined) => {
    const value = id ? settings[id] : undefined
    if (typeof value === 'string' && HEX.test(value)) out[name] = value
  }
  const font = (name: string, id: string | undefined) => {
    const value = id ? settings[id] : undefined
    if (typeof value === 'string' && FONT.test(value)) out[name] = value
  }
  color('--sx-accent', branding.accent)
  color('--sx-background', branding.background)
  color('--sx-text', branding.text)
  font('--sx-heading-font', branding.headingFont)
  font('--sx-body-font', branding.bodyFont)
  return out
}

/** The variables as a `:root` rule; empty when the theme maps none */
export function themeStyleCss(variables: Record<string, string>): string {
  const entries = Object.entries(variables)
  return entries.length ? `:root{${entries.map(([k, v]) => `${k}:${v}`).join(';')}}` : ''
}
