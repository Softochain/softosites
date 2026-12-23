// A landing page as one HTML document: inline CSS, a small inline script, no web fonts, no framework. Served by the
// storefront at /lp/{slug} and shown in the admin's live preview, so both always look the same.
//
// Speed on a mid-range phone on 4G is the point: one request for the document, the hero image preloaded at the size the
// phone needs, everything below it lazy, no layout shift (every image and the countdown reserve their space), and the
// script only wires up the order form, the countdown, the sticky button and the event bus.
//
// Events: the page calls window.softoTrack(event, data) (defined here when no other script has) for ViewContent,
// AddToCart, InitiateCheckout and Purchase, each with an event_id. docs/softochain/TRACKING-EVENTS.md is the contract.
import type { LandingDocument, LandingSection, SectionOf } from './landing.contract'
import type { LandingProductView, LandingView } from './landing'
import { poweredByHtml } from './powered-by'

export interface RenderOptions {
  /** The shop's public origin (https://shop.example.com): canonical URL and absolute image URLs */
  origin: string
  /** Where the browser posts the order (same origin as the page behind the shop's proxy) */
  orderUrl: string
  /** Sent with the order when the storefront uses a publishable key */
  publishableKey?: string | null
  /** The admin's preview: no events, the form doesn't submit, and a banner says so */
  preview?: boolean
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]!)

// Links and images: http(s) or a path on the shop. Never javascript:, data: or protocol-relative URLs
const safeUrl = (u: string | null | undefined) => (u && /^(https?:\/\/|\/(?!\/))/i.test(u.trim()) ? u.trim() : '')

const digitsOf = (currency: string) => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

/** ৳1,250 (lakh grouping for taka, as buyers in Bangladesh read it); other currencies the usual way */
export function formatMoney(cents: number, currency: string) {
  const d = digitsOf(currency)
  const major = cents / 10 ** d
  const whole = Number.isInteger(major)
  if (currency === 'BDT') {
    return `৳${major.toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`
  }
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
      minimumFractionDigits: whole ? 0 : d,
      maximumFractionDigits: d,
    }).format(major)
  } catch {
    return `${major.toFixed(d)} ${currency}`
  }
}

// Local files are resized on request (/api/files/<key>?width=); other hosts are served as they are. Uploads are
// stored as absolute URLs (<origin>/api/files/<key>), so the origin is optional here
const isLocalFile = (u: string) => /^(?:https?:\/\/[^/?#]+)?\/api\/files\/[^?#]+$/.test(u)
const sized = (u: string, w: number) => (isLocalFile(u) ? `${u}${u.includes('?') ? '&' : '?'}width=${String(w)}` : u)
function img(
  url: string,
  alt: string,
  opts: { w: number; h: number; sizes?: string; eager?: boolean; cls?: string; widths?: number[] },
) {
  const u = safeUrl(url)
  if (!u) return ''
  const widths = opts.widths ?? [360, 540, 720, 1080]
  const srcset = isLocalFile(u) ? ` srcset="${widths.map((w) => `${esc(sized(u, w))} ${String(w)}w`).join(', ')}"` : ''
  return `<img src="${esc(sized(u, widths[1] ?? 540))}"${srcset}${srcset ? ` sizes="${opts.sizes ?? '(max-width: 600px) 100vw, 600px'}"` : ''} alt="${esc(alt)}" width="${String(opts.w)}" height="${String(opts.h)}"${opts.eager ? ' fetchpriority="high"' : ' loading="lazy" decoding="async"'}${opts.cls ? ` class="${opts.cls}"` : ''}>`
}

const icon = {
  check:
    '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1z"/></svg>',
  wa: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-1.7-.1a15 15 0 0 1-5.6-4.9c-.7-1-1.1-2-1.1-3 0-1 .5-1.6.8-1.9.2-.2.5-.3.6-.3h.5c.1 0 .4 0 .6.4l.8 2c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.1.3.7 1.2 1.6 2 1.1 1 2 1.3 2.3 1.4.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.9.9c.3.1.4.2.5.3.1.2.1.7-.1 1.2z"/></svg>',
  star: '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="m10 1.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8L1.5 7.7l5.9-.9z"/></svg>',
  shield:
    '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path fill="currentColor" d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5zm-1.2 14.2-3.5-3.5 1.4-1.4 2.1 2.1 4.6-4.6 1.4 1.4z"/></svg>',
  play: '<svg viewBox="0 0 68 48" width="68" height="48" aria-hidden="true"><path fill="#f00" d="M66.5 7.7A8.5 8.5 0 0 0 60.5 1.6C55.2.2 34 .2 34 .2S12.8.2 7.5 1.6a8.5 8.5 0 0 0-6 6.1C0 13 0 24 0 24s0 11 1.5 16.3a8.5 8.5 0 0 0 6 6.1C12.8 47.8 34 47.8 34 47.8s21.2 0 26.5-1.4a8.5 8.5 0 0 0 6-6.1C68 35 68 24 68 24s0-11-1.5-16.3z"/><path fill="#fff" d="M45 24 27 14v20z"/></svg>',
}

// Interface words the shop doesn't write (labels, errors)
const UI = {
  bn: {
    name: 'আপনার নাম',
    phone: 'মোবাইল নম্বর',
    address: 'সম্পূর্ণ ঠিকানা (বাসা, রোড, এলাকা, জেলা)',
    email: 'ইমেইল (ঐচ্ছিক)',
    note: 'অতিরিক্ত কিছু বলতে চাইলে (ঐচ্ছিক)',
    qty: 'পরিমাণ',
    shipping: 'ডেলিভারি',
    payment: 'পেমেন্ট',
    subtotal: 'পণ্যের দাম',
    total: 'সর্বমোট',
    free: 'ফ্রি',
    choose: 'পণ্য বেছে নিন',
    none: 'কোনো পণ্য বাছাই করা হয়নি',
    outOfStock: 'স্টক শেষ',
    left: 'টি বাকি',
    call: 'কল করুন',
    sending: 'অর্ডার পাঠানো হচ্ছে…',
    failed: 'অর্ডার পাঠানো যায়নি। আবার চেষ্টা করুন বা আমাদের কল করুন।',
    orderNo: 'অর্ডার নম্বর',
    preview: 'প্রিভিউ: এই পেজ থেকে অর্ডার নেওয়া হবে না',
    save: 'সাশ্রয়',
    ended: 'অফার শেষ',
    days: 'দিন',
    hours: 'ঘণ্টা',
    minutes: 'মিনিট',
    seconds: 'সেকেন্ড',
    combo: 'কম্বো মূল্য',
    play: 'ভিডিও চালান',
    required: 'এই ঘরটি পূরণ করুন',
    badPhone: 'সঠিক মোবাইল নম্বর দিন (01XXXXXXXXX)',
    paying: 'পেমেন্ট পেজে নিয়ে যাওয়া হচ্ছে…',
  },
  en: {
    name: 'Your name',
    phone: 'Mobile number',
    address: 'Full address (house, road, area, district)',
    email: 'Email (optional)',
    note: 'Anything else? (optional)',
    qty: 'Quantity',
    shipping: 'Delivery',
    payment: 'Payment',
    subtotal: 'Products',
    total: 'Total',
    free: 'Free',
    choose: 'Choose products',
    none: 'No product chosen yet',
    outOfStock: 'Out of stock',
    left: 'left',
    call: 'Call',
    sending: 'Placing your order…',
    failed: 'We could not place the order. Try again or call us.',
    orderNo: 'Order number',
    preview: 'Preview: this page does not take orders',
    save: 'Save',
    ended: 'Offer ended',
    days: 'days',
    hours: 'hrs',
    minutes: 'min',
    seconds: 'sec',
    combo: 'Combo price',
    play: 'Play video',
    required: 'Fill in this field',
    badPhone: 'Enter a valid mobile number',
    paying: 'Taking you to payment…',
  },
}
type Ui = (typeof UI)['bn' | 'en']

// ── page model ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** How the buyer picks: one product with its options, a fixed combo, or any mix from a grid */
type Mode = 'single' | 'bundle' | 'pick'
const modeOf = (view: LandingView): Mode =>
  view.page.template === 'bundle' && view.products.length > 1 ? 'bundle' : view.products.length > 1 ? 'pick' : 'single'

interface Ctx {
  view: LandingView
  doc: LandingDocument
  ui: Ui
  money: (c: number) => string
  mode: Mode
  opts: RenderOptions
  lcpDone: boolean
}

const priceHtml = (ctx: Ctx, cents: number, compare: number | null, pid?: string) => {
  const save = compare && compare > cents ? Math.round(((compare - cents) / compare) * 100) : 0
  return `<span class="pr"${pid ? ` data-price="${pid}"` : ''}><b>${ctx.money(cents)}</b>${compare && compare > cents ? ` <s>${ctx.money(compare)}</s> <em>-${String(save)}%</em>` : ''}</span>`
}

/** What the first screen shows as the price: the product's, the combo's sum, or "from" the lowest */
function headlinePrice(ctx: Ctx) {
  const ps = ctx.view.products
  if (ps.length === 0) return ''
  if (ctx.mode === 'single') return priceHtml(ctx, ps[0]!.priceCents, ps[0]!.compareAtPriceCents, ps[0]!.id)
  if (ctx.mode === 'bundle') {
    const sum = ps.reduce((a, p) => a + p.priceCents, 0)
    const cmp = ps.reduce((a, p) => a + (p.compareAtPriceCents ?? p.priceCents), 0)
    return priceHtml(ctx, sum, cmp > sum ? cmp : null)
  }
  const lowest = Math.min(...ps.map((p) => p.priceCents))
  return `<span class="pr"><b>${ctx.money(lowest)}</b>+</span>`
}

const heroImage = (ctx: Ctx, s: SectionOf<'hero'>) => s.image || ctx.view.products[0]?.images[0]?.url || ''

// ── sections ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function hero(ctx: Ctx, s: SectionOf<'hero'>) {
  const image = heroImage(ctx, s)
  const eager = !ctx.lcpDone
  ctx.lcpDone = true
  const { phone } = ctx.doc.settings
  return `<section class="hero">
${image ? `<div class="hi">${img(image, s.headline, { w: 600, h: 600, eager })}</div>` : ''}
<div class="hb">
${s.badge ? `<span class="badge">${esc(s.badge)}</span>` : ''}
<h1>${esc(s.headline)}</h1>
${s.subheadline ? `<p class="sub">${esc(s.subheadline)}</p>` : ''}
${s.showPrice ? `<div class="hp">${headlinePrice(ctx)}</div>` : ''}
<a class="btn" href="#order" data-cta>${esc(s.ctaLabel)}</a>
${phone ? `<a class="btn ghost" href="tel:${esc(phone.replace(/[^+0-9]/g, ''))}">${icon.phone} ${esc(ctx.ui.call)}: ${esc(phone)}</a>` : ''}
${s.proof ? `<p class="proof">${esc(s.proof)}</p>` : ''}
</div>
</section>`
}

const trust = (_: Ctx, s: SectionOf<'trust'>) =>
  s.items.length
    ? `<section class="trust"><ul>${s.items.map((t) => `<li>${icon.check}<span>${esc(t)}</span></li>`).join('')}</ul></section>`
    : ''

function countdown(ctx: Ctx, s: SectionOf<'countdown'>) {
  const cell = (k: string, label: string) => `<span><b data-cd-${k}>--</b><i>${label}</i></span>`
  return `<section class="cd" data-countdown data-ends="${esc(s.endsAt)}" data-minutes="${String(s.minutes)}" data-page="${esc(ctx.view.page.id)}">
${s.title ? `<h2>${esc(s.title)}</h2>` : ''}
<div class="cdt">${cell('d', ctx.ui.days)}${cell('h', ctx.ui.hours)}${cell('m', ctx.ui.minutes)}${cell('s', ctx.ui.seconds)}</div>
<p class="cde" hidden>${esc(s.endedText || ctx.ui.ended)}</p>
</section>`
}

const titled = (title: string) => (title ? `<h2>${esc(title)}</h2>` : '')

const benefits = (_: Ctx, s: SectionOf<'benefits'>) =>
  s.items.length
    ? `<section class="sec">${titled(s.title)}<ul class="ben">${s.items
        .map((b) => `<li>${icon.check}<div><b>${esc(b.title)}</b>${b.text ? `<p>${esc(b.text)}</p>` : ''}</div></li>`)
        .join('')}</ul></section>`
    : ''

function gallery(ctx: Ctx, s: SectionOf<'gallery'>) {
  const images = ctx.view.products.flatMap((p) => p.images).slice(0, 10)
  if (images.length === 0) return ''
  return `<section class="sec">${titled(s.title)}<div class="gal">${images
    .map((i) => `<figure>${img(i.url, i.alt, { w: 480, h: 480, sizes: '80vw', widths: [360, 540, 720] })}</figure>`)
    .join('')}</div></section>`
}

function youtubeId(u: string) {
  const m = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(u)
  return m ? m[1]! : null
}

function video(ctx: Ctx, s: SectionOf<'video'>) {
  const url = safeUrl(s.url)
  if (!url) return ctx.opts.preview ? `<section class="sec">${titled(s.title)}<div class="vid ph">Video link</div></section>` : ''
  const yt = youtubeId(url)
  const src = yt
    ? `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0&playsinline=1`
    : /facebook\.com|fb\.watch/.test(url)
      ? `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&autoplay=1&show_text=false`
      : ''
  const poster = safeUrl(s.poster) || (yt ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : '')
  return `<section class="sec">${titled(s.title)}<div class="vid"><button type="button" data-video="${esc(src || url)}" data-kind="${src ? 'iframe' : 'file'}" aria-label="${esc(ctx.ui.play)}">${poster ? `<img src="${esc(poster)}" alt="" width="480" height="270" loading="lazy" decoding="async">` : ''}${icon.play}</button></div></section>`
}

function description(ctx: Ctx, s: SectionOf<'description'>) {
  const ps = ctx.view.products.filter((p) => p.descriptionHtml)
  if (ps.length === 0) return ''
  return `<section class="sec desc">${titled(s.title)}${ps
    .map((p) => `${ctx.view.products.length > 1 ? `<h3>${esc(p.title)}</h3>` : ''}<div class="rt">${p.descriptionHtml}</div>`)
    .join('')}</section>`
}

const stock = (ctx: Ctx, p: LandingProductView) => {
  const v = p.variants.find((x) => x.id === p.defaultVariantId)
  if (!p.available) return `<span class="oos">${esc(ctx.ui.outOfStock)}</span>`
  return v?.lowStock ? `<span class="low">${String(v.lowStock)} ${esc(ctx.ui.left)}</span>` : ''
}

const variantSelect = (ctx: Ctx, p: LandingProductView) =>
  p.variants.length > 1
    ? `<select data-variant="${p.id}" aria-label="${esc(p.title)}">${p.variants
        .map(
          (v) =>
            `<option value="${v.id}"${v.id === p.defaultVariantId ? ' selected' : ''}${v.available ? '' : ' disabled'}>${esc(v.title)} · ${ctx.money(v.priceCents)}${v.available ? '' : ` (${esc(ctx.ui.outOfStock)})`}</option>`,
        )
        .join('')}</select>`
    : ''

const stepper = (key: string, value: number, label: string, min = 0) =>
  `<div class="qty" role="group" aria-label="${esc(label)}"><button type="button" data-step="-1" data-q="${key}" aria-label="−">−</button><output data-qv="${key}">${String(value)}</output><button type="button" data-step="1" data-q="${key}" aria-label="+">+</button><input type="hidden" data-qi="${key}" data-min="${String(min)}" value="${String(value)}"></div>`

function productCard(ctx: Ctx, p: LandingProductView, initialQty: number) {
  return `<article class="card${p.available ? '' : ' na'}">
<div class="ci">${p.images[0] ? img(p.images[0].url, p.images[0].alt, { w: 300, h: 300, sizes: '45vw', widths: [180, 360, 540] }) : ''}${p.highlight ? `<span class="hl">${esc(p.highlight)}</span>` : ''}</div>
<div class="cb"><h3>${esc(p.title)}</h3>${priceHtml(ctx, p.priceCents, p.compareAtPriceCents, p.id)}${stock(ctx, p)}
${variantSelect(ctx, p)}
${p.available ? stepper(p.id, initialQty, `${ctx.ui.qty}: ${p.title}`) : ''}</div>
</article>`
}

const initialQty = (ctx: Ctx, p: LandingProductView) => (ctx.view.products.length === 1 && p.available ? 1 : 0)

// The grid where buyers pick any mix (pick mode). In other modes the order form has its own choices.
function products(ctx: Ctx, s: SectionOf<'products'>) {
  if (ctx.view.products.length === 0) return ''
  if (ctx.mode !== 'pick') {
    return `<section class="sec">${titled(s.title)}<div class="grid">${ctx.view.products
      .map(
        (p) =>
          `<article class="card"><div class="ci">${p.images[0] ? img(p.images[0].url, p.images[0].alt, { w: 300, h: 300, sizes: '45vw', widths: [180, 360, 540] }) : ''}</div><div class="cb"><h3>${esc(p.title)}</h3>${priceHtml(ctx, p.priceCents, p.compareAtPriceCents, p.id)}</div></article>`,
      )
      .join('')}</div></section>`
  }
  return `<section class="sec" id="pick">${titled(s.title)}${s.subtitle ? `<p class="lead">${esc(s.subtitle)}</p>` : ''}<div class="grid">${ctx.view.products
    .map((p) => productCard(ctx, p, initialQty(ctx, p)))
    .join('')}</div></section>`
}

function bundle(ctx: Ctx, s: SectionOf<'bundle'>) {
  const ps = ctx.view.products
  if (ps.length === 0) return ''
  const sum = ps.reduce((a, p) => a + p.priceCents, 0)
  const cmp = ps.reduce((a, p) => a + (p.compareAtPriceCents ?? p.priceCents), 0)
  return `<section class="sec bun">${titled(s.title)}<ul>${ps
    .map(
      (p, i) =>
        `<li>${p.images[0] ? img(p.images[0].url, p.images[0].alt, { w: 72, h: 72, sizes: '72px', widths: [180] }) : ''}<div><b>${esc(p.title)}</b>${priceHtml(ctx, p.priceCents, p.compareAtPriceCents, p.id)}</div>${i < ps.length - 1 ? '<span class="plus">+</span>' : ''}</li>`,
    )
    .join('')}</ul><div class="bt"><span>${esc(ctx.ui.combo)}</span>${priceHtml(ctx, sum, cmp > sum ? cmp : null)}</div>${s.saveText ? `<p class="save">${esc(s.saveText)}</p>` : ''}</section>`
}

const steps = (_: Ctx, s: SectionOf<'steps'>) =>
  s.items.length
    ? `<section class="sec">${titled(s.title)}<ol class="steps">${s.items
        .map((t, i) => `<li><span>${String(i + 1)}</span><div><b>${esc(t.title)}</b>${t.text ? `<p>${esc(t.text)}</p>` : ''}</div></li>`)
        .join('')}</ol></section>`
    : ''

const testimonials = (_: Ctx, s: SectionOf<'testimonials'>) =>
  s.items.length
    ? `<section class="sec">${titled(s.title)}<div class="revs">${s.items
        .map(
          (r) =>
            `<blockquote><div class="stars" aria-label="${String(r.rating)}/5">${icon.star.repeat(r.rating)}</div><p>${esc(r.text)}</p><footer>${esc(r.name)}${r.location ? ` · ${esc(r.location)}` : ''}</footer></blockquote>`,
        )
        .join('')}</div></section>`
    : ''

const guarantee = (_: Ctx, s: SectionOf<'guarantee'>) =>
  s.title || s.text
    ? `<section class="sec"><div class="gu">${icon.shield}<div>${s.title ? `<b>${esc(s.title)}</b>` : ''}${s.text ? `<p>${esc(s.text)}</p>` : ''}</div></div></section>`
    : ''

const faq = (_: Ctx, s: SectionOf<'faq'>) =>
  s.items.length
    ? `<section class="sec">${titled(s.title)}<div class="faq">${s.items
        .map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`)
        .join('')}</div></section>`
    : ''

// Option buttons for one product (size, colour): radios, so they work with a keyboard and a screen reader
function optionPicker(ctx: Ctx, p: LandingProductView) {
  if (p.options.length === 0) return variantSelect(ctx, p)
  const current = p.variants.find((v) => v.id === p.defaultVariantId)?.options ?? {}
  return p.options
    .map(
      (o, oi) =>
        `<fieldset class="opt"><legend>${esc(o.name)}</legend>${o.values
          .map(
            (val) =>
              `<label><input type="radio" name="o_${p.id.slice(0, 8)}_${String(oi)}" value="${esc(val)}" data-opt="${p.id}" data-oname="${esc(o.name)}"${current[o.name] === val ? ' checked' : ''}><span>${esc(val)}</span></label>`,
          )
          .join('')}</fieldset>`,
    )
    .join('')
}

function choices(ctx: Ctx) {
  const ps = ctx.view.products
  if (ps.length === 0) return ''
  if (ctx.mode === 'single') {
    const p = ps[0]!
    return `<div class="choose"><div class="row">${p.images[0] ? img(p.images[0].url, p.images[0].alt, { w: 64, h: 64, sizes: '64px', widths: [180] }) : ''}<div><b>${esc(p.title)}</b>${priceHtml(ctx, p.priceCents, p.compareAtPriceCents, p.id)}${stock(ctx, p)}</div></div>${optionPicker(ctx, p)}<div class="ql"><span>${esc(ctx.ui.qty)}</span>${stepper(p.id, 1, ctx.ui.qty, 1)}</div></div>`
  }
  if (ctx.mode === 'bundle') {
    return `<div class="choose">${ps
      .map((p) => (p.variants.length > 1 ? `<div class="bv"><b>${esc(p.title)}</b>${variantSelect(ctx, p)}</div>` : ''))
      .join('')}<div class="ql"><span>${esc(ctx.ui.qty)}</span>${stepper('bundle', 1, ctx.ui.qty, 1)}</div></div>`
  }
  // pick: the grid lives in the products section; when the page has none, the form shows it
  const hasGrid = ctx.doc.sections.some((s) => s.type === 'products' && s.enabled)
  return hasGrid
    ? ''
    : `<div class="grid" id="pick">${ps.map((p) => productCard(ctx, p, initialQty(ctx, p))).join('')}</div>`
}

function order(ctx: Ctx, s: SectionOf<'order'>) {
  const { ui, view } = ctx
  const ship = view.shipping
  const pay = view.payments
  const field = (name: string, label: string, input: string) =>
    `<label class="f"><span>${esc(label)}</span>${input}<small class="fe" data-err="${name}" hidden></small></label>`
  return `<section class="sec ord" id="order">
${titled(s.title)}${s.subtitle ? `<p class="lead">${esc(s.subtitle)}</p>` : ''}
<form novalidate data-form>
${choices(ctx)}
${ctx.mode === 'pick' ? `<ul class="sum" data-summary><li class="muted">${esc(ui.none)}</li></ul>` : ''}
${field('name', ui.name, `<input name="name" autocomplete="name" required minlength="2" maxlength="120">`)}
${field('phone', ui.phone, `<input name="phone" type="tel" inputmode="tel" autocomplete="tel" required maxlength="24" placeholder="01XXXXXXXXX">`)}
${field('address', ui.address, `<textarea name="address" rows="2" autocomplete="street-address" required minlength="5" maxlength="500"></textarea>`)}
${s.askEmail ? field('email', ui.email, `<input name="email" type="email" inputmode="email" autocomplete="email" maxlength="200">`) : ''}
${s.askNote ? field('note', ui.note, `<textarea name="note" rows="2" maxlength="1000"></textarea>`) : ''}
<div class="hpot" aria-hidden="true"><input name="website" tabindex="-1" autocomplete="off"></div>
${
  ship.length > 1
    ? `<fieldset class="radios"><legend>${esc(ui.shipping)}</legend>${ship
        .map(
          (r, i) =>
            `<label><input type="radio" name="ship" value="${esc(r.id)}"${i === 0 ? ' checked' : ''}><span>${esc(r.title)}</span><b data-ship-price="${esc(r.id)}">${r.priceCents ? ctx.money(r.priceCents) : esc(ui.free)}</b></label>`,
        )
        .join('')}</fieldset>`
    : ship.length === 1
      ? `<input type="hidden" name="ship" value="${esc(ship[0]!.id)}">`
      : ''
}
${
  pay.length > 1
    ? `<fieldset class="radios"><legend>${esc(ui.payment)}</legend>${pay
        .map((m, i) => `<label><input type="radio" name="pay" value="${esc(m.id)}"${i === 0 ? ' checked' : ''}><span>${esc(m.name)}</span></label>`)
        .join('')}</fieldset>`
    : pay.length === 1
      ? `<input type="hidden" name="pay" value="${esc(pay[0]!.id)}">`
      : ''
}
<dl class="tot"><div><dt>${esc(ui.subtotal)}</dt><dd data-subtotal>—</dd></div>${ship.length ? `<div><dt>${esc(ui.shipping)}</dt><dd data-shipping>—</dd></div>` : ''}<div class="gt"><dt>${esc(ui.total)}</dt><dd data-total>—</dd></div></dl>
<p class="err" data-error role="alert" hidden></p>
<button class="btn big" type="submit" data-submit>${esc(s.buttonLabel)} <span data-total-btn></span></button>
${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}
${ctx.opts.preview ? `<p class="note">${esc(ui.preview)}</p>` : ''}
</form>
<div class="done" data-done hidden tabindex="-1">${icon.check}<h2>${esc(s.successTitle || ui.orderNo)}</h2><p>${esc(ui.orderNo)}: <b data-order-no></b></p>${s.successText ? `<p>${esc(s.successText)}</p>` : ''}</div>
<noscript><p class="err">${ctx.doc.settings.phone ? `${esc(ui.call)}: ${esc(ctx.doc.settings.phone)}` : 'JavaScript is needed to order.'}</p></noscript>
</section>`
}

const RENDERERS: { [K in LandingSection['type']]: (ctx: Ctx, s: SectionOf<K>) => string } = {
  hero,
  trust,
  countdown,
  benefits,
  gallery,
  video,
  description,
  products,
  bundle,
  steps,
  testimonials,
  guarantee,
  faq,
  order,
}
const section = (ctx: Ctx, s: LandingSection) => (RENDERERS[s.type] as (c: Ctx, s: LandingSection) => string)(ctx, s)

// ── styles ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const CSS = `
*,::before,::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#f1f1f3;color:#16161a;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Bengali","Hind Siliguri",sans-serif;padding-bottom:calc(76px + env(safe-area-inset-bottom))}
img{display:block;max-width:100%;height:auto}
h1,h2,h3{line-height:1.25;margin:0 0 .5em;letter-spacing:-.01em}
h1{font-size:1.75rem;font-weight:800}
h2{font-size:1.35rem;font-weight:800;text-align:center}
h3{font-size:1rem;font-weight:700}
p{margin:0 0 .75em}
.w{max-width:600px;margin:0 auto;background:#fff;min-height:100vh}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;border-bottom:1px solid #eee;min-height:52px}
.top img{height:32px;width:auto}
.top .nm{font-weight:800;font-size:1.05rem}
.top a{color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:.9rem}
.pv{background:#fef3c7;color:#92400e;text-align:center;font-size:.85rem;padding:6px}
.hero .hi{aspect-ratio:1/1;background:#f4f4f5;overflow:hidden}
.hero .hi img{width:100%;height:100%;object-fit:cover}
.hb{padding:18px 16px 20px;text-align:center}
.badge{display:inline-block;background:var(--a);color:#fff;font-size:.8rem;font-weight:700;padding:4px 12px;border-radius:99px;margin-bottom:10px}
.sub{color:#52525b;font-size:1.05rem}
.hp{margin:6px 0 14px;font-size:1.5rem}
.pr b{color:var(--a);font-weight:800}
.pr s{color:#71717a;font-size:.8em;margin-left:4px}
.pr em{font-style:normal;background:#fee2e2;color:#b91c1c;font-size:.7em;font-weight:700;padding:2px 6px;border-radius:6px;margin-left:4px;vertical-align:middle}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:52px;padding:12px 20px;border:0;border-radius:12px;background:var(--a);color:#fff;font:inherit;font-weight:800;font-size:1.1rem;text-decoration:none;cursor:pointer;box-shadow:0 6px 16px -6px var(--a);touch-action:manipulation}
.btn:active{transform:translateY(1px)}
.btn.ghost{background:#fff;color:#16161a;border:2px solid #e4e4e7;box-shadow:none;margin-top:10px;font-size:1rem}
.btn.big{min-height:58px;font-size:1.2rem;margin-top:8px}
.btn[disabled]{opacity:.6;cursor:wait}
.proof{margin-top:10px;font-size:.9rem;color:#52525b}
.trust{background:#fafafa;border-block:1px solid #f0f0f0;padding:12px 16px}
.trust ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:8px 12px}
.trust li{display:flex;align-items:center;gap:6px;font-size:.9rem;font-weight:600}
.trust svg,.ben svg{color:#16a34a;flex:none}
.sec{padding:28px 16px;border-bottom:8px solid #f4f4f5;content-visibility:auto;contain-intrinsic-size:auto 500px}
.lead{text-align:center;color:#52525b}
.ben{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.ben li{display:flex;gap:10px;align-items:flex-start;background:#fafafa;border-radius:12px;padding:12px}
.ben p{margin:2px 0 0;color:#52525b;font-size:.95rem}
.gal{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;margin:0 -16px;padding:0 16px;scrollbar-width:none}
.gal figure{flex:0 0 80%;margin:0;scroll-snap-align:center;aspect-ratio:1/1;border-radius:12px;overflow:hidden;background:#f4f4f5}
.gal img{width:100%;height:100%;object-fit:cover}
.vid{position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:#000}
.vid.ph{display:grid;place-items:center;color:#a1a1aa;background:#f4f4f5}
.vid button{all:unset;position:absolute;inset:0;cursor:pointer;display:grid;place-items:center}
.vid button img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.vid button svg{position:relative}
.vid iframe,.vid video{position:absolute;inset:0;width:100%;height:100%;border:0}
.rt{color:#3f3f46}.rt img{border-radius:8px;margin:8px 0}.desc h3{margin-top:12px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.card{border:1px solid #ececef;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;background:#fff}
.card.na{opacity:.6}
.ci{position:relative;aspect-ratio:1/1;background:#f4f4f5}
.ci img{width:100%;height:100%;object-fit:cover}
.hl{position:absolute;top:8px;left:8px;background:var(--a);color:#fff;font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:99px}
.cb{padding:10px;display:flex;flex-direction:column;gap:6px;flex:1}
.cb h3{font-size:.92rem;margin:0}
.cb .pr{font-size:.95rem}
select{width:100%;min-height:44px;border:1px solid #d4d4d8;border-radius:10px;padding:0 10px;font:inherit;font-size:.9rem;background:#fff}
.qty{display:flex;align-items:center;border:1px solid #d4d4d8;border-radius:10px;overflow:hidden;width:max-content;margin-top:auto}
.qty button{width:44px;height:44px;border:0;background:#f4f4f5;font-size:1.3rem;font-weight:700;cursor:pointer;touch-action:manipulation;color:inherit}
.qty output{min-width:40px;text-align:center;font-weight:700;font-variant-numeric:tabular-nums}
.oos{color:#b91c1c;font-size:.8rem;font-weight:700}
.low{color:#c2410c;font-size:.8rem;font-weight:700}
.bun ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.bun li{position:relative;display:flex;gap:12px;align-items:center;border:1px solid #ececef;border-radius:12px;padding:8px}.bun li b{display:block}
.bun li img{width:72px;height:72px;object-fit:cover;border-radius:8px}
.plus{position:absolute;left:50%;bottom:-17px;transform:translateX(-50%);z-index:1;background:var(--a);color:#fff;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:800}
.bt{display:flex;justify-content:space-between;align-items:center;margin-top:14px;padding:12px;border-radius:12px;background:#fafafa;font-weight:700;font-size:1.1rem}
.save{text-align:center;color:#15803d;font-weight:700;margin-top:10px}
.steps{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.steps li{display:flex;gap:12px;align-items:flex-start}
.steps li>span{flex:none;width:34px;height:34px;border-radius:50%;background:var(--a);color:#fff;display:grid;place-items:center;font-weight:800}
.steps p{margin:2px 0 0;color:#52525b;font-size:.95rem}
.revs{display:grid;gap:12px}
.revs blockquote{margin:0;border:1px solid #ececef;border-radius:12px;padding:14px}
.stars{color:#f59e0b;display:flex;gap:2px;margin-bottom:6px}
.revs footer{font-size:.85rem;color:#71717a;font-weight:600}
.gu{display:flex;gap:12px;align-items:flex-start;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:14px;color:#14532d}
.gu svg{color:#16a34a;flex:none}.gu p{margin:4px 0 0}
.faq details{border:1px solid #ececef;border-radius:12px;margin-bottom:8px}
.faq summary{padding:14px;font-weight:700;cursor:pointer;list-style:none;display:flex;justify-content:space-between;gap:8px}
.faq summary::after{content:"+";font-weight:800;color:var(--a)}
.faq details[open] summary::after{content:"−"}
.faq summary::-webkit-details-marker{display:none}
.faq p{padding:0 14px 14px;margin:0;color:#52525b}
.cd{padding:18px 16px;background:#18181b;color:#fff;text-align:center}
.cd h2{color:#fff;font-size:1.05rem;margin-bottom:10px}
.cdt{display:flex;justify-content:center;gap:8px}
.cdt span{display:flex;flex-direction:column;align-items:center;min-width:62px;background:var(--a);border-radius:10px;padding:6px 4px}
.cdt b{font-size:1.6rem;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.2}
.cdt i{font-style:normal;font-size:.7rem;opacity:.85;text-transform:uppercase}
.cde{margin:8px 0 0;font-weight:700}
.ord{background:linear-gradient(#fff,#fff) padding-box,linear-gradient(135deg,var(--a),#f59e0b) border-box;border:3px solid transparent;border-radius:16px;margin:16px 8px;padding:22px 14px}
.choose{border:1px solid #ececef;border-radius:12px;padding:12px;margin-bottom:14px;display:grid;gap:10px}
.choose .row{display:flex;gap:10px;align-items:center}
.choose .row img{width:64px;height:64px;object-fit:cover;border-radius:8px}
.choose .row div{display:flex;flex-direction:column;gap:2px}
.ql{display:flex;justify-content:space-between;align-items:center;font-weight:700}
.bv{display:grid;gap:6px}
.opt{border:0;margin:0;padding:0}
.opt legend{font-weight:700;font-size:.9rem;margin-bottom:6px}
.opt label{display:inline-block;margin:0 6px 6px 0}
.opt input,.radios input[type=radio]{position:absolute;opacity:0;pointer-events:none}
.opt span{display:inline-block;min-width:44px;min-height:40px;padding:8px 14px;border:2px solid #e4e4e7;border-radius:10px;font-weight:600;text-align:center}
.opt input:checked+span{border-color:var(--a);color:var(--a);background:#fff5f7}
.opt input:focus-visible+span,.radios input:focus-visible+span{outline:2px solid var(--a);outline-offset:2px}
.sum{list-style:none;margin:0 0 14px;padding:10px 12px;border-radius:12px;background:#fafafa;display:grid;gap:4px;font-size:.92rem}
.sum li{display:flex;justify-content:space-between;gap:8px}.muted{color:#71717a}
.f{display:block;margin-bottom:12px}
.f span{display:block;font-weight:700;font-size:.92rem;margin-bottom:4px}
.f input,.f textarea{width:100%;min-height:50px;border:1.5px solid #d4d4d8;border-radius:10px;padding:12px;font:inherit;font-size:16px;background:#fff;color:inherit}
.f textarea{resize:vertical}
.f input:focus,.f textarea:focus,select:focus{outline:2px solid var(--a);outline-offset:1px;border-color:transparent}
.f [aria-invalid=true]{border-color:#dc2626}
.fe{display:block;color:#b91c1c;font-size:.85rem;margin-top:4px}
.hpot{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.radios{border:0;margin:0 0 12px;padding:0;display:grid;gap:8px}
.radios legend{font-weight:700;font-size:.92rem;margin-bottom:6px}
.radios label{position:relative;display:block}
.radios label span{display:flex;align-items:center;min-height:50px;padding:10px 12px 10px 42px;border:1.5px solid #d4d4d8;border-radius:10px;font-weight:600}
.radios label span::before{content:"";position:absolute;left:14px;top:50%;width:18px;height:18px;margin-top:-9px;border:2px solid #a1a1aa;border-radius:50%}
.radios input:checked+span{border-color:var(--a);background:#fff5f7}
.radios input:checked+span::before{border:6px solid var(--a)}
.radios label b{position:absolute;right:12px;top:50%;transform:translateY(-50%)}
.tot{margin:6px 0 10px;padding:12px;border-radius:12px;background:#fafafa}
.tot div{display:flex;justify-content:space-between;margin:2px 0}.tot dd{margin:0;font-weight:700;font-variant-numeric:tabular-nums}
.tot .gt{border-top:1px dashed #d4d4d8;margin-top:6px;padding-top:6px;font-size:1.1rem}.tot .gt dd{color:var(--a)}
.err{background:#fef2f2;color:#b91c1c;border-radius:10px;padding:10px 12px;font-weight:600}
.note{text-align:center;color:#52525b;font-size:.9rem;margin:10px 0 0}
.done{text-align:center;padding:12px 0}
.done svg{width:56px;height:56px;color:#fff;background:#16a34a;border-radius:50%;padding:12px;margin:0 auto 10px}
.foot{padding:22px 16px 30px;text-align:center;color:#71717a;font-size:.85rem}
.sticky{position:fixed;left:0;right:0;bottom:0;z-index:20;display:flex;gap:10px;align-items:center;max-width:600px;margin:0 auto;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:#fff;box-shadow:0 -6px 20px rgba(0,0,0,.08);transition:transform .25s}
.sticky.off{transform:translateY(110%)}
.sticky .pr{font-size:1.05rem;white-space:nowrap}
.sticky .btn{flex:1;min-height:48px;font-size:1.05rem}
.sticky .wa{flex:none;width:48px;height:48px;border-radius:12px;background:#22c55e;color:#fff;display:grid;place-items:center}
@media (min-width:601px){body{padding-bottom:0}.sticky{display:none}.w{box-shadow:0 0 0 1px #e4e4e7}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.sticky{transition:none}}
`

// ── script ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// Plain ES2017, no build step. Reads the page's data from #lp-data. Kept small: it is parsed on the buyer's phone.

const JS = `(function(){
var w=window,d=document,D=JSON.parse(d.getElementById('lp-data').textContent),U=D.ui;
// the event bus (another script may have defined it first: then that one is used)
if(!w.softoTrack){var q=w.softoTrackQueue=w.softoTrackQueue||[];w.softoTrack=function(e,p){p=p||{};if(!p.event_id)p.event_id=uid();var ev={event:e,data:p,ts:Date.now()};q.push(ev);try{w.dispatchEvent(new CustomEvent('softo:track',{detail:ev}))}catch(_){}return p.event_id}}
function uid(){try{return crypto.randomUUID()}catch(_){return Date.now().toString(36)+Math.random().toString(36).slice(2,10)}}
function $(s,r){return (r||d).querySelector(s)}function $$(s,r){return [].slice.call((r||d).querySelectorAll(s))}
function money(c){var m=c/Math.pow(10,D.digits),o={minimumFractionDigits:m%1?2:0,maximumFractionDigits:2};return D.currency==='BDT'?'\\u09F3'+m.toLocaleString('en-IN',o):new Intl.NumberFormat('en',{style:'currency',currency:D.currency,minimumFractionDigits:o.minimumFractionDigits,maximumFractionDigits:D.digits}).format(m)}
// attribution: the ad click that brought the buyer (kept for 7 days on this device)
var A={},K='softo_lp_attr',sp=new URLSearchParams(location.search),keys={utm_source:'utmSource',utm_medium:'utmMedium',utm_campaign:'utmCampaign',utm_content:'utmContent',utm_term:'utmTerm',fbclid:'fbclid',ttclid:'ttclid',gclid:'gclid'};
try{var old=JSON.parse(localStorage.getItem(K)||'null');if(old&&old.t>Date.now()-6048e5)A=old.a}catch(_){}
var fresh=false;for(var k in keys)if(sp.get(k)){if(!fresh){A={};fresh=true}A[keys[k]]=sp.get(k).slice(0,500)}
if(fresh||!A.referrer){if(d.referrer&&d.referrer.indexOf(location.host)<0)A.referrer=d.referrer.slice(0,500)}
function ck(n){var m=d.cookie.match('(?:^|; )'+n+'=([^;]*)');return m?decodeURIComponent(m[1]):null}
if(A.fbclid&&!ck('_fbc'))d.cookie='_fbc=fb.1.'+Date.now()+'.'+A.fbclid+';path=/;max-age=7776000;SameSite=Lax';
try{localStorage.setItem(K,JSON.stringify({t:Date.now(),a:A}))}catch(_){}
// state: the variant chosen per product and how many
var P={},sel={},qty={};D.products.forEach(function(p){P[p.id]=p;sel[p.id]=p.d;qty[p.id]=D.mode==='bundle'?0:(D.mode==='single'?1:(D.products.length===1&&p.d?1:0))});var bq=1;
function vr(pid){var p=P[pid];for(var i=0;i<p.v.length;i++)if(p.v[i].id===sel[pid])return p.v[i];return null}
function lines(){var out=[];D.products.forEach(function(p){var v=vr(p.id),n=D.mode==='bundle'?bq:qty[p.id];if(v&&n>0)out.push({p:p,v:v,n:n})});return out}
function subtotal(){return lines().reduce(function(a,l){return a+l.v.p*l.n},0)}
function shipRate(){var r=$('input[name=ship]:checked')||$('input[name=ship]');if(!r)return null;for(var i=0;i<D.shipping.length;i++)if(D.shipping[i].id===r.value)return D.shipping[i];return null}
function shipCost(s){var r=shipRate();if(!r)return 0;return r.f!=null&&s>=r.f?0:r.p}
function payload(extra){var ls=lines(),s=subtotal();var o={currency:D.currency,value:s/Math.pow(10,D.digits),content_type:'product',content_ids:ls.map(function(l){return l.p.id}),contents:ls.map(function(l){return{id:l.p.id,variant_id:l.v.id,quantity:l.n,item_price:l.v.p/Math.pow(10,D.digits)}}),items:ls.map(function(l){return{item_id:l.p.id,item_name:l.p.t,item_variant:l.v.t,price:l.v.p/Math.pow(10,D.digits),quantity:l.n}}),num_items:ls.reduce(function(a,l){return a+l.n},0),landing_page:{id:D.page.id,slug:D.page.slug,template:D.page.template},attribution:A};for(var k in extra)o[k]=extra[k];return o}
function track(e,p){if(!D.preview)return w.softoTrack(e,p)}
var fired={};function once(e){if(fired[e])return;if(e==='InitiateCheckout')once('AddToCart');fired[e]=1;if(e==='AddToCart'&&!lines().length){fired[e]=0;return}track(e,payload())}
// prices and totals on the page
// Writes only what changed: the page arrives already filled in, and rewriting equal text re-lays out the whole page
function H(el,h){if(el.innerHTML!==h)el.innerHTML=h}function T(el,t){t=String(t);if(el.textContent!==t)el.textContent=t}
function paint(){
D.products.forEach(function(p){var v=vr(p.id);if(!v)return;$$('[data-price="'+p.id+'"]').forEach(function(el){H(el,'<b>'+money(v.p)+'</b>'+(v.c&&v.c>v.p?' <s>'+money(v.c)+'</s> <em>-'+Math.round((v.c-v.p)/v.c*100)+'%</em>':''))})});
var s=subtotal(),sh=shipCost(s),t=s+sh;
D.shipping.forEach(function(r){var el=$('[data-ship-price="'+r.id+'"]');if(el)T(el,r.f!=null&&s>=r.f||!r.p?U.free:money(r.p))});
var e;if(e=$('[data-subtotal]'))T(e,money(s));if(e=$('[data-shipping]'))T(e,sh?money(sh):U.free);if(e=$('[data-total]'))T(e,money(t));
if(e=$('[data-total-btn]'))T(e,s?'\\u00B7 '+money(t):'');if(e=$('[data-sticky-price]'))T(e,money(s||(D.products[0]&&vr(D.products[0].id)?vr(D.products[0].id).p:0)));
var sum=$('[data-summary]');if(sum){var ls=lines();H(sum,ls.length?ls.map(function(l){return '<li><span>'+esc(l.p.t)+(l.p.v.length>1?' ('+esc(l.v.t)+')':'')+' \\u00D7 '+l.n+'</span><b>'+money(l.v.p*l.n)+'</b></li>'}).join(''):'<li class="muted">'+esc(U.none)+'</li>')}}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return '&#'+c.charCodeAt(0)+';'})}
function setQ(key,n){var inp=$('[data-qi="'+key+'"]');var min=inp?+inp.getAttribute('data-min'):0;n=Math.max(min,Math.min(50,n));if(key==='bundle')bq=n;else qty[key]=n;$$('[data-qv="'+key+'"]').forEach(function(o){o.textContent=n});$$('[data-qi="'+key+'"]').forEach(function(i){i.value=n});paint()}
d.addEventListener('click',function(ev){var b=ev.target.closest&&ev.target.closest('[data-step]');if(b){var k=b.getAttribute('data-q');var cur=k==='bundle'?bq:qty[k];if(k!=='bundle'&&!vr(k))return;setQ(k,cur+(+b.getAttribute('data-step')));if(+b.getAttribute('data-step')>0)once('AddToCart');return}
var c=ev.target.closest&&ev.target.closest('[data-cta]');if(c){once('AddToCart');if(D.mode==='pick'&&!lines().length&&$('#pick')){ev.preventDefault();$('#pick').scrollIntoView()}return}
var v=ev.target.closest&&ev.target.closest('[data-video]');if(v){var src=v.getAttribute('data-video'),box=v.parentNode,el;if(v.getAttribute('data-kind')==='iframe'){el=d.createElement('iframe');el.allow='autoplay; encrypted-media; picture-in-picture';el.allowFullscreen=true}else{el=d.createElement('video');el.controls=true;el.autoplay=true;el.playsInline=true}el.src=src;box.innerHTML='';box.appendChild(el)}});
d.addEventListener('change',function(ev){var t=ev.target;if(t.hasAttribute('data-variant')){sel[t.getAttribute('data-variant')]=t.value;paint();once('AddToCart')}
else if(t.hasAttribute('data-opt')){var pid=t.getAttribute('data-opt'),p=P[pid],want={};$$('input[data-opt="'+pid+'"]:checked').forEach(function(r){want[r.getAttribute('data-oname')]=r.value});var hit=null;p.v.forEach(function(v){var ok=true;for(var k in want)if(v.o[k]!==want[k])ok=false;if(ok&&(!hit||v.a&&!hit.a))hit=v});if(hit){sel[pid]=hit.id;var btn=$('[data-submit]');if(btn)btn.disabled=!hit.a;showErr(hit.a?'':U.oos)}paint();once('AddToCart')}
else if(t.name==='ship')paint()});
var form=$('[data-form]');
if(form){form.addEventListener('input',function(ev){if(/^(name|phone|address|email|note)$/.test(ev.target.name))once('InitiateCheckout')});form.addEventListener('submit',submit)}
function showErr(m){var e=$('[data-error]');if(!e)return;e.textContent=m;e.hidden=!m}
function fieldErr(n,m){var i=form.elements[n],e=$('[data-err="'+n+'"]');if(i)i.setAttribute('aria-invalid',m?'true':'false');if(e){e.textContent=m;e.hidden=!m}return !m}
function digits(s){return s.replace(/[\\u09E6-\\u09EF]/g,function(c){return c.charCodeAt(0)-0x09E6})}
var busy=false,eventId=null;
function submit(ev){ev.preventDefault();if(busy)return;showErr('');var f=form.elements,ok=true;
if(f.phone)f.phone.value=digits(f.phone.value);
ok=fieldErr('name',f.name.value.trim().length<2?U.required:'')&&ok;
var ph=f.phone.value.replace(/[\\s()-]/g,'');ok=fieldErr('phone',!ph?U.required:(D.country==='BD'&&!/^(?:\\+?88)?01[3-9]\\d{8}$/.test(ph)?U.badPhone:''))&&ok;
ok=fieldErr('address',f.address.value.trim().length<5?U.required:'')&&ok;
var ls=lines();if(!ls.length){showErr(U.none);var pk=$('#pick');if(pk)pk.scrollIntoView();return}
if(!ok){var bad=form.querySelector('[aria-invalid=true]');if(bad)bad.focus();return}
if(D.preview){showErr(U.preview);return}
once('InitiateCheckout');eventId=eventId||uid();busy=true;var btn=$('[data-submit]'),label=btn.innerHTML;btn.disabled=true;btn.textContent=U.sending;
var pay=$('input[name=pay]:checked')||$('input[name=pay]'),r=shipRate();
var body={name:f.name.value.trim(),phone:ph,address:f.address.value.trim(),email:f.email?f.email.value.trim():'',note:f.note?f.note.value.trim():undefined,lines:ls.map(function(l){return{variantId:l.v.id,quantity:l.n}}),shippingRateId:r?r.id:undefined,paymentMethodId:pay?pay.value:undefined,eventId:eventId,attribution:Object.assign({fbp:ck('_fbp'),fbc:ck('_fbc')},A),website:f.website.value};
var h={'content-type':'application/json'};if(D.key)h['x-shopnex-key']=D.key;
fetch(D.orderUrl,{method:'POST',headers:h,body:JSON.stringify(body)}).then(function(res){return res.json().catch(function(){return{}}).then(function(j){if(!res.ok)throw new Error(j.message||U.failed);return j})}).then(function(o){
var done=function(){if(o.paymentUrl){btn.textContent=U.paying;location.href=o.paymentUrl;return}form.hidden=true;var dn=$('[data-done]');$('[data-order-no]',dn).textContent='#'+o.orderNumber;dn.hidden=false;dn.focus();dn.scrollIntoView({block:'center'});var st=$('.sticky');if(st)st.remove()};
hashUser(ph,body.email).then(function(u){track('Purchase',payload({event_id:o.eventId||eventId,order_id:o.orderId,order_number:o.orderNumber,value:o.totalCents/Math.pow(10,D.digits),currency:o.currency,user_data:u}));setTimeout(done,o.paymentUrl?400:0)})
}).catch(function(e){busy=false;btn.disabled=false;btn.innerHTML=label;showErr(e&&e.message||U.failed)})}
// Meta and TikTok match buyers by hashed phone and email (SHA-256): the raw values never reach the bus
function sha(s){if(!s||!w.crypto||!crypto.subtle)return Promise.resolve(null);return crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)).then(function(b){return [].map.call(new Uint8Array(b),function(x){return('0'+x.toString(16)).slice(-2)}).join('')})}
function hashUser(ph,em){var n=ph.replace(/\\D/g,'');if(D.country==='BD'&&/^01/.test(n))n='88'+n;return Promise.all([sha(n),sha(em&&em.toLowerCase())]).then(function(r){return{ph:r[0],em:r[1]}}).catch(function(){return{}})}
// countdown
$$('[data-countdown]').forEach(function(el){var end=Date.parse(el.getAttribute('data-ends'));if(isNaN(end)){var key='softo_cd_'+el.getAttribute('data-page'),st=0;try{st=+localStorage.getItem(key)||0}catch(_){}if(!st){st=Date.now();try{localStorage.setItem(key,st)}catch(_){}}end=st+(+el.getAttribute('data-minutes'))*6e4}
var p=function(n){return(n<10?'0':'')+n},cells={d:$('[data-cd-d]',el),h:$('[data-cd-h]',el),m:$('[data-cd-m]',el),s:$('[data-cd-s]',el)};
function tick(){var l=Math.max(0,end-Date.now()),s=Math.floor(l/1e3);cells.d.textContent=p(Math.floor(s/86400));cells.h.textContent=p(Math.floor(s%86400/3600));cells.m.textContent=p(Math.floor(s%3600/60));cells.s.textContent=p(s%60);if(!l){$('.cde',el).hidden=false;clearInterval(t)}}var t=setInterval(tick,1e3);tick()});
// the sticky button hides while the order form is on screen
var st=$('.sticky'),ord=$('#order');if(st&&ord&&w.IntersectionObserver)new IntersectionObserver(function(es){st.classList.toggle('off',es[0].isIntersecting)}).observe(ord);
paint();if(D.products.length)track('ViewContent',payload(lines().length?{}:{value:D.products[0].v.length?vr(D.products[0].id).p/Math.pow(10,D.digits):0,content_ids:D.products.map(function(p){return p.id})}));
})()`

// ── document ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** JSON for a <script type="application/json">: `<` escaped so no string can close the tag */
const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')

export function renderLandingPage(view: LandingView, opts: RenderOptions) {
  const doc = view.document
  const lang = doc.settings.language
  const ui = UI[lang]
  const currency = view.shop.currency
  const ctx: Ctx = {
    view,
    doc,
    ui,
    money: (c) => formatMoney(c, currency),
    mode: modeOf(view),
    opts,
    lcpDone: false,
  }
  const sections = doc.sections.filter((s) => s.enabled)
  const body = sections.map((s) => section(ctx, s)).join('\n')
  const hasOrder = sections.some((s) => s.type === 'order')
  const heroSection = sections.find((s) => s.type === 'hero') as SectionOf<'hero'> | undefined
  const first = view.products[0]

  const origin = opts.origin.replace(/\/$/, '')
  const canonical = `${origin}/lp/${view.page.slug}`
  const title = view.page.seoTitle || heroSection?.headline || view.page.title
  const plain = (h: string | null | undefined) =>
    (h ?? '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim()
  const clip = (t: string) => (t.length > 160 ? `${t.slice(0, 157).replace(/\s+\S*$/, '')}…` : t)
  // Ads and link previews need a description even when the owner left SEO blank
  const description = view.page.seoDescription || clip(heroSection?.subheadline || plain(first?.descriptionHtml))
  const ogRaw = safeUrl(view.page.ogImage) || (heroSection ? safeUrl(heroImage(ctx, heroSection)) : '')
  const og = ogRaw.startsWith('/') ? `${origin}${sized(ogRaw, 1080)}` : ogRaw
  const lcp = heroSection ? safeUrl(heroImage(ctx, heroSection)) : ''
  const preload = lcp
    ? isLocalFile(lcp)
      ? `<link rel="preload" as="image" href="${esc(sized(lcp, 540))}" imagesrcset="${[360, 540, 720, 1080].map((w) => `${esc(sized(lcp, w))} ${String(w)}w`).join(', ')}" imagesizes="(max-width: 600px) 100vw, 600px" fetchpriority="high">`
      : `<link rel="preload" as="image" href="${esc(lcp)}" fetchpriority="high">`
    : ''
  const robots = opts.preview || view.page.noindex || view.page.status !== 'published' ? 'noindex, nofollow' : 'index, follow'

  const data = {
    mode: ctx.mode,
    currency,
    digits: digitsOf(currency),
    country: doc.settings.country,
    preview: Boolean(opts.preview),
    orderUrl: opts.orderUrl,
    key: opts.publishableKey ?? null,
    page: { id: view.page.id, slug: view.page.slug, template: view.page.template },
    shipping: view.shipping.map((r) => ({ id: r.id, p: r.priceCents, f: r.freeAboveCents })),
    products: view.products.map((p) => ({
      id: p.id,
      t: p.title,
      d: p.defaultVariantId,
      v: p.variants.map((v) => ({ id: v.id, t: v.title, p: v.priceCents, c: v.compareAtPriceCents, a: v.available, o: v.options })),
    })),
    ui: {
      free: ui.free,
      none: ui.none,
      required: ui.required,
      badPhone: ui.badPhone,
      sending: ui.sending,
      failed: ui.failed,
      preview: ui.preview,
      paying: ui.paying,
      oos: ui.outOfStock,
    },
  }

  const ld =
    first && ctx.mode === 'single' && !view.page.noindex
      ? `<script type="application/ld+json">${jsonForScript({
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: first.title,
          image: first.images.slice(0, 3).map((i) => (i.url.startsWith('/') ? `${origin}${i.url}` : i.url)),
          offers: {
            '@type': 'Offer',
            price: (first.priceCents / 10 ** digitsOf(currency)).toFixed(digitsOf(currency)),
            priceCurrency: currency,
            availability: first.available ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
            url: canonical,
          },
        })}</script>`
      : ''

  const { settings } = doc
  const tel = settings.phone.replace(/[^+0-9]/g, '')
  const wa = settings.whatsapp.replace(/\D/g, '')
  const header = settings.showHeader
    ? `<header class="top">${view.shop.logo && safeUrl(view.shop.logo) ? `<img src="${esc(safeUrl(view.shop.logo))}" alt="${esc(view.shop.name)}" width="120" height="32">` : `<span class="nm">${esc(view.shop.name)}</span>`}${tel ? `<a href="tel:${esc(tel)}">${icon.phone}${esc(settings.phone)}</a>` : ''}</header>`
    : ''
  const sticky =
    settings.stickyCta && hasOrder && view.products.length
      ? `<div class="sticky">${ctx.mode !== 'pick' ? `<span class="pr"><b data-sticky-price>${ctx.money(first ? (ctx.mode === 'bundle' ? view.products.reduce((a, p) => a + p.priceCents, 0) : first.priceCents) : 0)}</b></span>` : ''}${wa ? `<a class="wa" href="https://wa.me/${esc(wa)}" aria-label="WhatsApp">${icon.wa}</a>` : ''}<a class="btn" href="#order" data-cta>${esc(settings.stickyLabel || heroSection?.ctaLabel || 'Order now')}</a></div>`
      : ''

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
<meta name="robots" content="${robots}">
<link rel="canonical" href="${esc(canonical)}">
<meta name="theme-color" content="${esc(settings.accent)}">
<meta property="og:type" content="product">
<meta property="og:title" content="${esc(title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
<meta property="og:url" content="${esc(canonical)}">
${og ? `<meta property="og:image" content="${esc(og)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
${preload}
<style>:root{--a:${settings.accent}}${CSS.replace(/\n/g, '')}</style>
${ld}
</head>
<body>
<div class="w">
${opts.preview ? `<div class="pv">${esc(ui.preview)}</div>` : ''}
${header}
<main>
${body}
</main>
<footer class="foot">${esc(settings.footerText || `© ${String(new Date().getFullYear())} ${view.shop.name}`)}${poweredByHtml()}</footer>
</div>
${sticky}
<script type="application/json" id="lp-data">${jsonForScript(data)}</script>
<script>${JS}</script>
</body>
</html>`
}
