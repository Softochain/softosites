// What the editor shows for each kind of section: its fields, in order. The page's own shape (and its limits) is the
// landing contract; this only says how to edit it.
import type { SectionType } from '@shopnex/landing/contract'

export type FieldSpec =
  | { key: string; label: string; kind: 'text' | 'textarea' | 'url' | 'image'; hint?: string }
  | { key: string; label: string; kind: 'bool'; hint?: string }
  | { key: string; label: string; kind: 'number'; min: number; max: number; hint?: string }
  | { key: string; label: string; kind: 'datetime'; hint?: string }
  | { key: string; label: string; kind: 'select'; options: { value: string; label: string }[]; hint?: string }
  | { key: string; label: string; kind: 'strings'; max: number; hint?: string }
  | { key: string; label: string; kind: 'items'; max: number; item: ItemField[]; blank: Record<string, unknown> }

export type ItemField = { key: string; label: string; kind: 'text' | 'textarea' | 'rating' }

export const SECTION_LABELS: Record<SectionType, string> = {
  hero: 'Hero (top of the page)',
  trust: 'Trust badges',
  countdown: 'Countdown timer',
  benefits: 'Benefits',
  gallery: 'Photo gallery',
  video: 'Video',
  description: 'Product description',
  products: 'Product grid',
  bundle: 'Combo (bundle) box',
  steps: 'How to order',
  testimonials: 'Customer reviews',
  guarantee: 'Guarantee',
  faq: 'Questions and answers',
  order: 'Order form',
}

const title = { key: 'title', label: 'Heading', kind: 'text' } as const

export const SECTION_FIELDS: Record<SectionType, FieldSpec[]> = {
  hero: [
    { key: 'badge', label: 'Badge', kind: 'text', hint: 'A short label above the headline, like "Eid offer"' },
    { key: 'headline', label: 'Headline', kind: 'text' },
    { key: 'subheadline', label: 'Sub-headline', kind: 'textarea' },
    { key: 'ctaLabel', label: 'Button', kind: 'text' },
    { key: 'image', label: 'Image', kind: 'image', hint: "Empty: the product's first photo" },
    { key: 'showPrice', label: 'Show the price', kind: 'bool' },
    { key: 'proof', label: 'Proof under the button', kind: 'text', hint: 'Only what you can back up' },
  ],
  trust: [{ key: 'items', label: 'Badges', kind: 'strings', max: 6 }],
  countdown: [
    title,
    {
      key: 'endsAt',
      label: 'Ends at',
      kind: 'datetime',
      hint: 'Empty: each visitor gets the minutes below from their first visit',
    },
    { key: 'minutes', label: 'Minutes per visitor', kind: 'number', min: 5, max: 10080 },
    { key: 'endedText', label: 'Text once it has ended', kind: 'text' },
  ],
  benefits: [
    title,
    {
      key: 'items',
      label: 'Benefits',
      kind: 'items',
      max: 8,
      item: [
        { key: 'title', label: 'Benefit', kind: 'text' },
        { key: 'text', label: 'Detail', kind: 'textarea' },
      ],
      blank: { title: '', text: '' },
    },
  ],
  gallery: [title],
  video: [
    title,
    { key: 'url', label: 'Video link', kind: 'url', hint: 'YouTube, Facebook or an .mp4 link' },
    { key: 'poster', label: 'Cover image', kind: 'image' },
  ],
  description: [title],
  products: [title, { key: 'subtitle', label: 'Sub-heading', kind: 'text' }],
  bundle: [title, { key: 'saveText', label: 'Saving line', kind: 'text', hint: 'Like "Save ৳300 with the combo"' }],
  steps: [
    title,
    {
      key: 'items',
      label: 'Steps',
      kind: 'items',
      max: 6,
      item: [
        { key: 'title', label: 'Step', kind: 'text' },
        { key: 'text', label: 'Detail', kind: 'textarea' },
      ],
      blank: { title: '', text: '' },
    },
  ],
  testimonials: [
    title,
    {
      key: 'items',
      label: 'Reviews',
      kind: 'items',
      max: 12,
      item: [
        { key: 'name', label: 'Name', kind: 'text' },
        { key: 'location', label: 'Area', kind: 'text' },
        { key: 'rating', label: 'Stars', kind: 'rating' },
        { key: 'text', label: 'Review', kind: 'textarea' },
      ],
      blank: { name: '', location: '', rating: 5, text: '' },
    },
  ],
  guarantee: [title, { key: 'text', label: 'Text', kind: 'textarea' }],
  faq: [
    title,
    {
      key: 'items',
      label: 'Questions',
      kind: 'items',
      max: 15,
      item: [
        { key: 'q', label: 'Question', kind: 'text' },
        { key: 'a', label: 'Answer', kind: 'textarea' },
      ],
      blank: { q: '', a: '' },
    },
  ],
  order: [
    title,
    { key: 'subtitle', label: 'Sub-heading', kind: 'text' },
    { key: 'buttonLabel', label: 'Button', kind: 'text' },
    {
      key: 'mode',
      label: 'Kind of order',
      kind: 'select',
      options: [
        { value: 'order', label: 'Order now' },
        { value: 'preorder', label: 'Pre-order (marked on the order)' },
      ],
    },
    { key: 'askEmail', label: 'Ask for an email address', kind: 'bool' },
    { key: 'askNote', label: 'Ask for a note', kind: 'bool' },
    { key: 'note', label: 'Line under the button', kind: 'text', hint: 'Like "Pay when the parcel arrives"' },
    { key: 'successTitle', label: 'Thank-you heading', kind: 'text' },
    { key: 'successText', label: 'Thank-you text', kind: 'textarea' },
  ],
}
