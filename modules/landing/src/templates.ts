// The ready-made landing page templates. Each one is a starting document (sections in a proven order, starter copy in
// Bangla or English) that the shop edits in the admin; product data (titles, prices, images, variants, stock) is never
// copied in: it is read live when the page renders. No server code here: the admin UI lists these too.
//
// Starter copy only claims what is true of any shop using it. Reviews are examples and ship switched off: a shop turns
// them on after replacing them with real ones.
import { landingDocument, type LandingDocument, type LandingSection } from './landing.contract'

export type TemplateLanguage = 'bn' | 'en'

export interface LandingTemplate {
  id: string
  name: string
  description: string
  /** How many products the page is built around */
  products: { min: number; max: number }
  /** For the template picker: what the page is best at */
  bestFor: string
  build: (input: { language: TemplateLanguage; productTitle: string }) => LandingDocument
}

const copy = {
  bn: {
    order: 'অর্ডার করুন',
    confirm: 'অর্ডার কনফার্ম করুন',
    preorder: 'প্রি-অর্ডার কনফার্ম করুন',
    cod: 'পণ্য হাতে পেয়ে টাকা দিন',
    trust: ['ক্যাশ অন ডেলিভারি', 'সারা দেশে ডেলিভারি', 'পণ্য দেখে নেওয়ার সুযোগ'],
    orderTitle: 'অর্ডার করতে নিচের ফর্মটি পূরণ করুন',
    orderSub: 'নাম, মোবাইল নম্বর ও ঠিকানা দিন। আমরা ফোন করে অর্ডার কনফার্ম করব।',
    successTitle: 'ধন্যবাদ! আপনার অর্ডার নেওয়া হয়েছে',
    successText: 'আমাদের প্রতিনিধি শীঘ্রই আপনাকে ফোন করে অর্ডার কনফার্ম করবেন।',
    benefits: 'কেন এটি নেবেন',
    gallery: 'ছবিতে দেখুন',
    video: 'ভিডিওতে দেখুন',
    details: 'পণ্যের বিস্তারিত',
    reviews: 'ক্রেতাদের মতামত',
    guaranteeTitle: 'আমাদের প্রতিশ্রুতি',
    guaranteeText: 'পণ্য হাতে পেয়ে দেখে নিন। ছবির সাথে না মিললে ডেলিভারি ম্যানের কাছেই ফেরত দিতে পারবেন।',
    faq: 'সাধারণ প্রশ্ন',
    faqItems: [
      { q: 'কিভাবে অর্ডার করব?', a: 'এই পেজের ফর্মে নাম, মোবাইল নম্বর ও ঠিকানা দিয়ে "অর্ডার কনফার্ম করুন" চাপুন।' },
      { q: 'ডেলিভারি কতদিনে পাব?', a: 'ঢাকার ভিতরে সাধারণত ১–২ দিন, ঢাকার বাইরে ২–৪ দিন।' },
      { q: 'টাকা কিভাবে দেব?', a: 'পণ্য হাতে পেয়ে ডেলিভারি ম্যানকে টাকা দিন (ক্যাশ অন ডেলিভারি)।' },
    ],
    benefitItems: [
      { title: 'মানসম্মত পণ্য', text: 'প্রতিটি পণ্য পাঠানোর আগে যাচাই করা হয়।' },
      { title: 'দ্রুত ডেলিভারি', text: 'অর্ডার কনফার্মের পর দ্রুত পাঠানো হয়।' },
      { title: 'সহজ পেমেন্ট', text: 'পণ্য হাতে পেয়ে টাকা দিন।' },
    ],
    steps: 'কিভাবে অর্ডার করবেন',
    stepItems: [
      { title: 'পণ্য বেছে নিন', text: 'পছন্দের পণ্য ও পরিমাণ ঠিক করুন।' },
      { title: 'ফর্ম পূরণ করুন', text: 'নাম, মোবাইল নম্বর ও ঠিকানা দিন।' },
      { title: 'হাতে পেয়ে টাকা দিন', text: 'আমরা ফোন করে কনফার্ম করে পাঠিয়ে দেব।' },
    ],
    reviewItems: [
      { name: 'উদাহরণ: রাহিম', location: 'ঢাকা', rating: 5, text: 'এখানে একজন আসল ক্রেতার মতামত লিখুন।' },
      { name: 'উদাহরণ: সুমি', location: 'চট্টগ্রাম', rating: 5, text: 'এখানে আরেকজন আসল ক্রেতার মতামত লিখুন।' },
    ],
    combo: 'কম্বো প্যাকেজ',
    comboSave: 'একসাথে নিলে সাশ্রয়',
    catalog: 'পছন্দের পণ্য বেছে নিন',
    catalogSub: 'পরিমাণ বাড়াতে + চাপুন',
    flashBadge: 'সীমিত সময়ের অফার',
    countdown: 'অফার শেষ হতে বাকি',
    ended: 'অফারটি শেষ হয়েছে',
    preBadge: 'প্রি-অর্ডার চলছে',
    preSub: 'স্টক আসার সাথে সাথে আপনার কাছে পাঠানো হবে।',
    preNote: 'প্রি-অর্ডার: স্টক এলে আমরা ফোন করে পাঠাব।',
    offerBadge: 'বিশেষ অফার',
  },
  en: {
    order: 'Order now',
    confirm: 'Confirm order',
    preorder: 'Confirm pre-order',
    cod: 'Pay when you receive the parcel',
    trust: ['Cash on delivery', 'Nationwide delivery', 'Check before you pay'],
    orderTitle: 'Fill in the form to order',
    orderSub: 'Your name, phone number and address. We call to confirm your order.',
    successTitle: 'Thank you! Your order is in',
    successText: 'We will call you shortly to confirm it.',
    benefits: 'Why you will love it',
    gallery: 'See it up close',
    video: 'Watch it in action',
    details: 'Product details',
    reviews: 'What buyers say',
    guaranteeTitle: 'Our promise',
    guaranteeText: 'Check the product when it arrives. If it does not match the photos, hand it back to the courier.',
    faq: 'Questions',
    faqItems: [
      { q: 'How do I order?', a: 'Fill in your name, phone number and address in the form on this page and tap "Confirm order".' },
      { q: 'How long does delivery take?', a: 'Usually 1–2 days in the city and 2–4 days elsewhere.' },
      { q: 'How do I pay?', a: 'Pay the courier when the parcel arrives (cash on delivery).' },
    ],
    benefitItems: [
      { title: 'Checked quality', text: 'Every item is checked before it ships.' },
      { title: 'Fast delivery', text: 'Sent out as soon as your order is confirmed.' },
      { title: 'Easy payment', text: 'Pay when it arrives.' },
    ],
    steps: 'How to order',
    stepItems: [
      { title: 'Pick your products', text: 'Choose what you want and how many.' },
      { title: 'Fill in the form', text: 'Name, phone number and address.' },
      { title: 'Pay on delivery', text: 'We call to confirm, then ship it.' },
    ],
    reviewItems: [
      { name: 'Example: Rahim', location: 'Dhaka', rating: 5, text: 'Write a real customer review here.' },
      { name: 'Example: Sumi', location: 'Chattogram', rating: 5, text: 'Write another real customer review here.' },
    ],
    combo: 'The combo',
    comboSave: 'Save when you buy them together',
    catalog: 'Pick your products',
    catalogSub: 'Tap + to add',
    flashBadge: 'Limited-time offer',
    countdown: 'Offer ends in',
    ended: 'This offer has ended',
    preBadge: 'Pre-order now open',
    preSub: 'Reserve yours now; it ships as soon as stock arrives.',
    preNote: 'Pre-order: we call you when it ships.',
    offerBadge: 'Special offer',
  },
} as const

type Copy = (typeof copy)['bn' | 'en']

let counter = 0
const sid = (type: string) => `${type}-${(++counter).toString(36)}`

// Sections with their defaults filled in (the document schema supplies them)
type Draft = { type: LandingSection['type'] } & Record<string, unknown>
const doc = (sections: Draft[], settings: Record<string, unknown>, language: TemplateLanguage): LandingDocument => {
  counter = 0
  return landingDocument.parse({
    sections: sections.map((s) => ({ id: sid(s.type), enabled: true, ...s })),
    // The sticky button speaks the page's language
    settings: { language, stickyLabel: copy[language].order, ...settings },
  })
}

const order = (c: Copy, extra: Record<string, unknown> = {}): Draft => ({
  type: 'order',
  title: c.orderTitle,
  subtitle: c.orderSub,
  buttonLabel: c.confirm,
  note: c.cod,
  successTitle: c.successTitle,
  successText: c.successText,
  ...extra,
})
const trust = (c: Copy): Draft => ({ type: 'trust', items: [...c.trust] })
const faq = (c: Copy, n = 3): Draft => ({ type: 'faq', title: c.faq, items: c.faqItems.slice(0, n) })
const benefits = (c: Copy): Draft => ({ type: 'benefits', title: c.benefits, items: [...c.benefitItems] })
// Example reviews, off until the shop writes real ones
const reviews = (c: Copy): Draft => ({ type: 'testimonials', title: c.reviews, items: [...c.reviewItems], enabled: false })

export const LANDING_TEMPLATES: LandingTemplate[] = [
  {
    id: 'single-long',
    name: 'Single product · Full story',
    description: 'Hero, photos, benefits, video, details, reviews, promise, questions, then the order form.',
    bestFor: 'Cold traffic that needs convincing: a new or higher-priced product',
    products: { min: 1, max: 1 },
    build: ({ language, productTitle }) => {
      const c = copy[language]
      return doc(
        [
          { type: 'hero', headline: productTitle, ctaLabel: c.order },
          trust(c),
          { type: 'gallery', title: c.gallery },
          benefits(c),
          { type: 'video', title: c.video },
          { type: 'description', title: c.details },
          reviews(c),
          { type: 'guarantee', title: c.guaranteeTitle, text: c.guaranteeText },
          faq(c),
          order(c),
        ],
        {},
        language,
      )
    },
  },
  {
    id: 'single-offer',
    name: 'Single product · Quick offer',
    description: 'A short page: offer, three reasons, the order form. Fast to read on a phone.',
    bestFor: 'Retargeting and warm audiences who already know the product',
    products: { min: 1, max: 1 },
    build: ({ language, productTitle }) => {
      const c = copy[language]
      return doc(
        [
          { type: 'hero', badge: c.offerBadge, headline: productTitle, ctaLabel: c.order },
          trust(c),
          benefits(c),
          order(c),
          faq(c, 3),
        ],
        { accent: '#ea580c' },
        language,
      )
    },
  },
  {
    id: 'bundle',
    name: 'Multiple products · Combo',
    description: 'Sells several products together as one package: one form orders all of them.',
    bestFor: 'Raising order value with a combo or gift set',
    products: { min: 2, max: 6 },
    build: ({ language, productTitle }) => {
      const c = copy[language]
      return doc(
        [
          { type: 'hero', badge: c.combo, headline: productTitle, ctaLabel: c.order },
          trust(c),
          { type: 'bundle', title: c.combo, saveText: c.comboSave },
          benefits(c),
          reviews(c),
          faq(c),
          order(c),
        ],
        { accent: '#7c3aed' },
        language,
      )
    },
  },
  {
    id: 'catalog',
    name: 'Multiple products · Pick and order',
    description: 'A grid of products with quantity buttons; the buyer picks any mix and orders in one form.',
    bestFor: 'A collection ad (carousel) with several items',
    products: { min: 2, max: 24 },
    build: ({ language, productTitle }) => {
      const c = copy[language]
      return doc(
        [
          { type: 'hero', headline: productTitle, ctaLabel: c.order, showPrice: false },
          trust(c),
          { type: 'products', title: c.catalog, subtitle: c.catalogSub },
          { type: 'steps', title: c.steps, items: [...c.stepItems] },
          faq(c),
          order(c),
        ],
        { accent: '#0d9488' },
        language,
      )
    },
  },
  {
    id: 'flash-sale',
    name: 'Flash sale · Countdown',
    description: 'A countdown to the end of the offer above one or more products and the order form.',
    bestFor: 'Time-limited discounts, campaign days (11.11, Eid)',
    products: { min: 1, max: 12 },
    build: ({ language, productTitle }) => {
      const c = copy[language]
      return doc(
        [
          { type: 'hero', badge: c.flashBadge, headline: productTitle, ctaLabel: c.order },
          { type: 'countdown', title: c.countdown, minutes: 180, endedText: c.ended },
          { type: 'products', title: c.catalog, subtitle: c.catalogSub },
          trust(c),
          benefits(c),
          order(c),
          faq(c),
        ],
        { accent: '#dc2626' },
        language,
      )
    },
  },
  {
    id: 'preorder',
    name: 'Pre-order · Reserve now',
    description: 'Takes orders before stock arrives: each order is marked as a pre-order for the team.',
    bestFor: 'New arrivals, imports and limited drops',
    products: { min: 1, max: 1 },
    build: ({ language, productTitle }) => {
      const c = copy[language]
      return doc(
        [
          { type: 'hero', badge: c.preBadge, headline: productTitle, subheadline: c.preSub, ctaLabel: c.order },
          benefits(c),
          { type: 'video', title: c.video },
          { type: 'steps', title: c.steps, items: [...c.stepItems] },
          faq(c),
          order(c, { mode: 'preorder', buttonLabel: c.preorder, note: c.preNote }),
        ],
        { accent: '#2563eb' },
        language,
      )
    },
  },
]

export const templateById = (id: string) => LANDING_TEMPLATES.find((t) => t.id === id) ?? null
