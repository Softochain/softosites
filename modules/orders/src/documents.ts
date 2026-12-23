// Printable order documents: the invoice the buyer keeps and the packing slip that goes in the parcel, as PDF, one order or
// many at once (bulk print: one page set per order in a single file). Drawn server-side with pdfkit, whose fontkit shaping
// handles Bangla conjuncts and vowel signs. Text is split into script runs: Bengali-block characters use Noto Sans Bengali
// (which has no Latin letters or digits), everything else Noto Sans. Both fonts (OFL) ship in ../assets/fonts.
//
// Who issues the document comes from the shop record (brandingFor): legal name (or shop name), business address, the tax id
// (shown as the VAT registration number) and the logo URL. The shops table has no BIN, phone or email, so those are read
// from the shop's metadata JSON when present (keys bin, vatRegNo, phone, email) and can always be passed as overrides.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'
import { eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { shops } from '@shopnex/core/schema'
import type { getById } from './orders'
import type { MailingAddress } from './orders.schema'

export type OrderDetail = NonNullable<Awaited<ReturnType<typeof getById>>>

export type DocumentBranding = {
  shopName: string
  /** Postal address, one line per entry */
  address?: string[]
  phone?: string
  email?: string
  /** PNG or JPEG bytes */
  logo?: Uint8Array
  /** Bangladesh Business Identification Number */
  bin?: string
  vatRegNo?: string
  /** ISO 4217, used when an order has none */
  currency: string
  locale?: 'en' | 'bn'
  /** IANA zone the dates are shown in; default Asia/Dhaka for BDT shops, UTC otherwise */
  timeZone?: string
}

export type DocumentKind = 'invoice' | 'packing_slip'

// ── fonts ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const FONT_FILES = {
  latin: 'NotoSans-Regular.ttf',
  latinBold: 'NotoSans-Bold.ttf',
  bengali: 'NotoSansBengali-Regular.ttf',
  bengaliBold: 'NotoSansBengali-Bold.ttf',
} as const
type FontName = keyof typeof FONT_FILES

// Where the fonts are: next to this file when run from source, but the admin server bundles this module into
// dist/server/assets, where '../assets/fonts' does not exist. Then the module's own folder is found by walking up
// from the bundle (or the working directory) to the workspace root, which has modules/orders/assets/fonts.
function fontDir(): string {
  const tail = join('modules', 'orders', 'assets', 'fonts')
  const candidates = [process.env.SHOPNEX_PDF_FONTS_DIR, fileURLToPath(new URL('../assets/fonts/', import.meta.url))]
  for (const start of [dirname(fileURLToPath(import.meta.url)), process.cwd()]) {
    for (let dir = start, up = 0; up < 8; up++, dir = dirname(dir)) candidates.push(join(dir, tail))
  }
  const found = candidates.find((dir) => dir && existsSync(join(dir, FONT_FILES.latin)))
  if (!found) throw new Error(`PDF fonts not found (looked for ${FONT_FILES.latin} in ${candidates.filter(Boolean).length} places)`)
  return found
}

let fontCache: Record<FontName, Buffer> | null = null
function fonts() {
  if (!fontCache) {
    const dir = fontDir()
    fontCache = Object.fromEntries(
      Object.entries(FONT_FILES).map(([name, file]) => [name, readFileSync(join(dir, file))]),
    ) as Record<FontName, Buffer>
  }
  return fontCache
}

// Bengali block, plus the danda / double danda (Devanagari block, used in Bangla) and the joiners that steer conjuncts
const isBengali = (cp: number) => (cp >= 0x0980 && cp <= 0x09ff) || cp === 0x0964 || cp === 0x0965 || cp === 0x200c || cp === 0x200d
const isSpace = (ch: string) => ch === ' ' || ch === '\u00a0'

type Run = { text: string; font: FontName }

/** Splits text into runs of one font each; spaces stay with the run they follow */
function runsOf(text: string, bold: boolean): Run[] {
  const runs: Run[] = []
  for (const ch of text) {
    const bn = isBengali(ch.codePointAt(0)!)
    const font: FontName = bn ? (bold ? 'bengaliBold' : 'bengali') : bold ? 'latinBold' : 'latin'
    const last = runs[runs.length - 1]
    if (last && (last.font === font || isSpace(ch))) last.text += ch
    else runs.push({ text: ch, font })
  }
  return runs
}

// ── text layout ──────────────────────────────────────────────────────────────────────────────────────────────────────

type TextStyle = { size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' | 'center' }
const LINE = 1.45 // line height, in font sizes: room for Latin accents above and Bangla vowel signs below
const BASE = 0.98 // baseline below the line's top, in font sizes
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

class Canvas {
  constructor(readonly doc: PDFKit.PDFDocument) {}

  width(text: string, size: number, bold = false) {
    let w = 0
    for (const r of runsOf(text, bold)) w += this.doc.font(r.font).fontSize(size).widthOfString(r.text)
    return w
  }

  /** Breaks text into lines no wider than `width` (explicit newlines kept; an over-long word is cut between graphemes) */
  lines(text: string, width: number, size: number, bold = false): string[] {
    const out: string[] = []
    for (const para of text.split(/\r?\n/)) {
      let line = ''
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word
        if (this.width(next, size, bold) <= width) {
          line = next
          continue
        }
        if (line) out.push(line)
        line = ''
        if (this.width(word, size, bold) <= width) {
          line = word
          continue
        }
        for (const { segment } of graphemes.segment(word)) {
          if (line && this.width(line + segment, size, bold) > width) {
            out.push(line)
            line = ''
          }
          line += segment
        }
      }
      out.push(line)
    }
    return out
  }

  /** Draws one line at (x, top) without wrapping; returns its width */
  line(text: string, x: number, top: number, style: TextStyle & { width?: number } = {}) {
    const size = style.size ?? 9
    const bold = style.bold ?? false
    const w = this.width(text, size, bold)
    let cx = x
    if (style.width !== undefined && style.align === 'right') cx = x + style.width - w
    if (style.width !== undefined && style.align === 'center') cx = x + (style.width - w) / 2
    this.doc.fillColor(style.color ?? '#111111')
    for (const r of runsOf(text, bold)) {
      this.doc
        .font(r.font)
        .fontSize(size)
        .text(r.text, cx, top + size * BASE, { lineBreak: false, baseline: 'alphabetic' })
      cx += this.doc.widthOfString(r.text)
    }
    return w
  }

  /** Draws wrapped text in a box `width` wide; returns the height used */
  text(text: string, x: number, top: number, width: number, style: TextStyle = {}) {
    const size = style.size ?? 9
    const lines = this.lines(text, width, size, style.bold)
    lines.forEach((l, i) => this.line(l, x, top + i * size * LINE, { ...style, width }))
    return lines.length * size * LINE
  }

  height(text: string, width: number, style: TextStyle = {}) {
    const size = style.size ?? 9
    return this.lines(text, width, size, style.bold).length * size * LINE
  }

  rule(x1: number, x2: number, y: number, color = '#d4d4d4', width = 0.6) {
    this.doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(width).strokeColor(color).stroke().restore()
  }
}

// ── labels, money, dates ─────────────────────────────────────────────────────────────────────────────────────────────

const LABELS = {
  en: {
    invoice: 'INVOICE',
    packingSlip: 'PACKING SLIP',
    invoiceNo: 'Invoice no.',
    order: 'Order',
    date: 'Date',
    billTo: 'Bill to',
    shipTo: 'Ship to',
    item: 'Item',
    sku: 'SKU',
    qty: 'Qty',
    unitPrice: 'Unit price',
    lineTotal: 'Total',
    subtotal: 'Subtotal',
    discount: 'Discount',
    shipping: 'Shipping',
    tax: 'Tax',
    included: 'included',
    total: 'Total',
    paid: 'Paid',
    refunded: 'Refunded',
    amountDue: 'Amount due',
    paymentMethod: 'Payment method',
    shippingMethod: 'Shipping method',
    pickupAt: 'Pickup point',
    note: 'Note',
    phone: 'Phone',
    email: 'Email',
    bin: 'BIN',
    vatRegNo: 'VAT Reg. No.',
    totalItems: 'Total items',
    cod: 'COLLECT ON DELIVERY',
    cancelled: 'CANCELLED',
    thanks: 'Thank you for your order.',
    page: (n: number, of: number) => `Page ${n} of ${of}`,
  },
  bn: {
    invoice: 'ইনভয়েস',
    packingSlip: 'প্যাকিং স্লিপ',
    invoiceNo: 'ইনভয়েস নং',
    order: 'অর্ডার',
    date: 'তারিখ',
    billTo: 'বিল প্রাপক',
    shipTo: 'ডেলিভারি ঠিকানা',
    item: 'পণ্য',
    sku: 'SKU',
    qty: 'পরিমাণ',
    unitPrice: 'একক মূল্য',
    lineTotal: 'মোট',
    subtotal: 'উপমোট',
    discount: 'ছাড়',
    shipping: 'ডেলিভারি চার্জ',
    tax: 'ভ্যাট',
    included: 'অন্তর্ভুক্ত',
    total: 'সর্বমোট',
    paid: 'পরিশোধিত',
    refunded: 'ফেরত',
    amountDue: 'বকেয়া',
    paymentMethod: 'পেমেন্ট পদ্ধতি',
    shippingMethod: 'ডেলিভারি পদ্ধতি',
    pickupAt: 'পিকআপ পয়েন্ট',
    note: 'নোট',
    phone: 'ফোন',
    email: 'ইমেইল',
    bin: 'BIN',
    vatRegNo: 'ভ্যাট নিবন্ধন নং',
    totalItems: 'মোট পণ্য',
    cod: 'ক্যাশ অন ডেলিভারি — আদায় করুন',
    cancelled: 'বাতিল',
    thanks: 'আপনার অর্ডারের জন্য ধন্যবাদ।',
    page: (n: number, of: number) => `পৃষ্ঠা ${n} / ${of}`,
  },
} as const
type Labels = (typeof LABELS)['en' | 'bn']

const digitsOf = (currency: string) => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

/** ৳1,23,456.50 for taka (lakh grouping, as read in Bangladesh); other currencies with their narrow symbol */
export function formatMoney(cents: number, currency: string) {
  const d = digitsOf(currency)
  const major = cents / 10 ** d
  if (currency === 'BDT') {
    const s = Math.abs(major).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })
    return `${major < 0 ? '-' : ''}৳${s}`
  }
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(major)
  } catch {
    return `${major.toFixed(d)} ${currency}`
  }
}

function formatDate(date: Date, b: DocumentBranding) {
  const timeZone = b.timeZone ?? (b.currency === 'BDT' ? 'Asia/Dhaka' : 'UTC')
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', timeZone }
  try {
    return new Intl.DateTimeFormat(b.locale === 'bn' ? 'bn-BD' : 'en-GB', opts).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })
const countryName = (code: string) => {
  try {
    return regionNames.of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

const personName = (a: MailingAddress | null | undefined) => [a?.firstName, a?.lastName].filter(Boolean).join(' ')

function addressLines(a: MailingAddress | null | undefined): string[] {
  if (!a) return []
  return [
    personName(a),
    a.company,
    a.address1,
    a.address2,
    [a.city, a.province, a.zip].filter(Boolean).join(', '),
    a.countryCode ? countryName(a.countryCode) : null,
  ].filter((l): l is string => !!l && l.trim() !== '')
}

/** What the order took, gave back and still waits for (as moneyOf/amountDue in ./orders, from the loaded transactions) */
export function orderMoney(order: OrderDetail) {
  const sum = (kinds: string[]) =>
    order.transactions
      .filter((t) => kinds.includes(t.kind) && t.status === 'success')
      .reduce((n, t) => n + t.amountCents, 0)
  const paid = sum(['sale', 'capture'])
  const refunded = sum(['refund'])
  const due = order.cancelledAt ? 0 : Math.max(0, order.totalCents - paid)
  return { paid, refunded, due }
}

export const orderName = (order: OrderDetail) => `#${order.orderNumber}`

// ── page furniture ───────────────────────────────────────────────────────────────────────────────────────────────────

const A4 = { width: 595.28, height: 841.89 }
const M = 40 // page margin
const RIGHT = A4.width - M
const BOTTOM = A4.height - M - 20 // keep the footer line free
const GREY = '#6b6b6b'

type Ctx = { c: Canvas; b: DocumentBranding; t: Labels; order: OrderDetail; currency: string }

/** Logo, issuer block and the document title; returns the y below it */
function header(ctx: Ctx, title: string, meta: [string, string][]) {
  const { c, b, t } = ctx
  let x = M
  let logoBottom = M
  if (b.logo?.length) {
    try {
      c.doc.image(Buffer.from(b.logo.buffer, b.logo.byteOffset, b.logo.byteLength), M, M, { fit: [110, 56] })
      x = M + 122
      logoBottom = M + 56
    } catch {
      // not a PNG/JPEG pdfkit can read: leave it out rather than fail the document
    }
  }
  const issuerWidth = 250
  let y = M
  y += c.text(b.shopName, x, y, issuerWidth, { size: 14, bold: true })
  for (const l of b.address ?? []) y += c.text(l, x, y, issuerWidth, { size: 8.5, color: GREY })
  const contact = [b.phone && `${t.phone}: ${b.phone}`, b.email].filter(Boolean).join('  ·  ')
  if (contact) y += c.text(contact, x, y, issuerWidth, { size: 8.5, color: GREY })
  if (b.bin) y += c.text(`${t.bin}: ${b.bin}`, x, y, issuerWidth, { size: 8.5, color: GREY })
  if (b.vatRegNo) y += c.text(`${t.vatRegNo}: ${b.vatRegNo}`, x, y, issuerWidth, { size: 8.5, color: GREY })

  const boxW = 170
  let ry = M
  c.line(title, RIGHT - boxW, ry, { size: 18, bold: true, align: 'right', width: boxW })
  ry += 18 * LINE
  if (ctx.order.cancelledAt) {
    c.line(t.cancelled, RIGHT - boxW, ry, { size: 10, bold: true, color: '#b42318', align: 'right', width: boxW })
    ry += 10 * LINE
  }
  for (const [k, v] of meta) {
    c.line(k, RIGHT - boxW, ry, { size: 9, color: GREY })
    c.line(v, RIGHT - boxW, ry, { size: 9, bold: true, align: 'right', width: boxW })
    ry += 9 * LINE
  }
  const bottom = Math.max(y, ry, logoBottom) + 12
  c.rule(M, RIGHT, bottom)
  return bottom + 12
}

/** Labelled address columns; returns the y below the tallest */
function addressColumns(ctx: Ctx, y: number, cols: { label: string; lines: string[]; size?: number }[]) {
  const { c } = ctx
  const gap = 20
  const w = (RIGHT - M - gap * (cols.length - 1)) / cols.length
  let bottom = y
  cols.forEach((col, i) => {
    const x = M + i * (w + gap)
    let cy = y
    c.line(col.label.toUpperCase(), x, cy, { size: 8, bold: true, color: GREY })
    cy += 8 * LINE + 2
    col.lines.forEach((l, j) => {
      cy += c.text(l, x, cy, w, { size: col.size ?? 9.5, bold: j === 0 })
    })
    bottom = Math.max(bottom, cy)
  })
  return bottom + 14
}

type Column = { label: string; width: number; align?: 'left' | 'right' | 'center' }

/** A table with a repeated header on each page; `cells` gives each row's texts (first cell may carry a second, grey line) */
function table(ctx: Ctx, y: number, columns: Column[], rows: { cells: string[]; sub?: string }[], newPage: () => number) {
  const { c } = ctx
  const pad = 4
  const drawHead = (top: number) => {
    c.doc.save().rect(M, top, RIGHT - M, 18).fill('#f2f2f2').restore()
    let x = M
    for (const col of columns) {
      c.line(col.label, x + pad, top + 4, { size: 8, bold: true, color: '#333333', align: col.align, width: col.width - 2 * pad })
      x += col.width
    }
    return top + 22
  }
  y = drawHead(y)
  for (const row of rows) {
    const first = columns[0]!.width - 2 * pad
    const h =
      Math.max(
        c.height(row.cells[0] ?? '', first, { size: 9 }) + (row.sub ? c.height(row.sub, first, { size: 8 }) : 0),
        ...row.cells.slice(1).map((s, i) => c.height(s, columns[i + 1]!.width - 2 * pad, { size: 9 })),
      ) + 6
    if (y + h > BOTTOM) y = drawHead(newPage())
    let x = M
    row.cells.forEach((cell, i) => {
      const col = columns[i]!
      const used = c.text(cell, x + pad, y, col.width - 2 * pad, { size: 9, align: col.align })
      if (i === 0 && row.sub) c.text(row.sub, x + pad, y + used, col.width - 2 * pad, { size: 8, color: GREY })
      x += col.width
    })
    y += h
    c.rule(M, RIGHT, y - 3, '#e5e5e5')
  }
  return y + 6
}

/** Keeps a block of `h` points on the page, starting a new one when it would not fit */
const ensure = (y: number, h: number, newPage: () => number) => (y + h > BOTTOM ? newPage() : y)

// ── the documents ────────────────────────────────────────────────────────────────────────────────────────────────────

function drawInvoice(ctx: Ctx, newPage: () => number) {
  const { c, t, order, currency } = ctx
  const money = (cents: number) => formatMoney(cents, currency)
  const m = orderMoney(order)
  let y = header(ctx, t.invoice, [
    [t.invoiceNo, orderName(order)],
    [t.date, formatDate(new Date(order.createdAt), ctx.b)],
  ])

  const customerName = (order.customer as { name?: string | null } | null)?.name ?? ''
  const bill = addressLines(order.billingAddress ?? order.shippingAddress)
  if (!bill.length && customerName) bill.push(customerName)
  bill.push(...[order.email, order.phone ?? order.billingAddress?.phone].filter((l): l is string => !!l))
  const ship = addressLines(order.shippingAddress)
  const shipPhone = order.shippingAddress?.phone
  if (shipPhone) ship.push(`${t.phone}: ${shipPhone}`)
  y = addressColumns(ctx, y, [
    { label: t.billTo, lines: bill },
    ...(ship.length ? [{ label: t.shipTo, lines: ship }] : []),
  ])

  const columns: Column[] = [
    { label: t.item, width: 205 },
    { label: t.sku, width: 90 },
    { label: t.qty, width: 40, align: 'center' },
    { label: t.unitPrice, width: 90, align: 'right' },
    { label: t.lineTotal, width: RIGHT - M - 425, align: 'right' },
  ]
  y = table(
    ctx,
    y,
    columns,
    order.items.map((i) => ({
      cells: [i.title, i.sku ?? '', String(i.quantity), money(i.unitPriceCents), money(i.unitPriceCents * i.quantity)],
      sub: i.variantTitle ?? undefined,
    })),
    newPage,
  )

  // Totals, right column
  const rows: { label: string; value: string; bold?: boolean }[] = [{ label: t.subtotal, value: money(order.subtotalCents) }]
  if (order.discountCents > 0) {
    const codes = order.discountCodes.length ? ` (${order.discountCodes.join(', ')})` : ''
    rows.push({ label: `${t.discount}${codes}`, value: `-${money(order.discountCents)}` })
  }
  if (order.shippingCents > 0 || order.shippingLines.length) {
    const title = order.shippingLines.map((s) => s.title).join(', ')
    rows.push({ label: title ? `${t.shipping} (${title})` : t.shipping, value: money(order.shippingCents) })
  }
  const included = order.taxesIncluded ? ` — ${t.included}` : ''
  const taxLines = order.taxLines.length
    ? order.taxLines
    : order.taxCents > 0
      ? [{ title: t.tax, ratePercent: NaN, amountCents: order.taxCents }]
      : []
  for (const tl of taxLines) {
    const rate = Number.isFinite(tl.ratePercent) ? ` ${tl.ratePercent}%` : ''
    rows.push({ label: `${tl.title}${rate}${included}`, value: money(tl.amountCents) })
  }
  rows.push({ label: t.total, value: money(order.totalCents), bold: true })
  rows.push({ label: t.paid, value: money(m.paid) })
  if (m.refunded > 0) rows.push({ label: t.refunded, value: `-${money(m.refunded)}` })
  rows.push({ label: t.amountDue, value: money(m.due), bold: true })

  const labelX = RIGHT - 250
  y = ensure(y, rows.length * 9.5 * LINE + 10, newPage)
  for (const r of rows) {
    if (r.label === t.total) {
      y += 4
      c.rule(labelX, RIGHT, y - 2, '#999999')
      y += 2
    }
    const size = r.bold ? 10.5 : 9.5
    c.line(r.label, labelX, y, { size, bold: r.bold, width: 160 })
    c.line(r.value, RIGHT - 90, y, { size, bold: r.bold, align: 'right', width: 90 })
    y += size * LINE
  }
  y += 12

  const method = order.paymentMethodName ?? order.paymentGateway
  if (method) {
    y = ensure(y, 30, newPage)
    c.line(t.paymentMethod.toUpperCase(), M, y, { size: 8, bold: true, color: GREY })
    y += 8 * LINE + 2
    y += c.text(method, M, y, RIGHT - M, { size: 9.5 })
    y += 8
  }
  if (order.note) {
    const h = c.height(order.note, RIGHT - M, { size: 9.5 })
    y = ensure(y, h + 20, newPage)
    c.line(t.note.toUpperCase(), M, y, { size: 8, bold: true, color: GREY })
    y += 8 * LINE + 2
    y += c.text(order.note, M, y, RIGHT - M, { size: 9.5 })
    y += 8
  }
  y = ensure(y, 20, newPage)
  c.text(t.thanks, M, y + 6, RIGHT - M, { size: 9, color: GREY })
}

function drawPackingSlip(ctx: Ctx, newPage: () => number) {
  const { c, t, order, currency } = ctx
  const m = orderMoney(order)
  let y = header(ctx, t.packingSlip, [
    [t.order, orderName(order)],
    [t.date, formatDate(new Date(order.createdAt), ctx.b)],
  ])

  const ship = addressLines(order.shippingAddress ?? order.billingAddress)
  if (!ship.length) {
    const name = (order.customer as { name?: string | null } | null)?.name
    if (name) ship.push(name)
  }
  const phone = order.shippingAddress?.phone ?? order.phone ?? order.billingAddress?.phone
  if (phone) ship.push(`${t.phone}: ${phone}`)
  const method: string[] = []
  for (const s of order.shippingLines) {
    method.push(s.title)
    if (s.pickupPoint) {
      const p = s.pickupPoint
      method.push(`${t.pickupAt}: ${p.name}`, [p.address1, p.address2, p.zip, p.city].filter(Boolean).join(', '))
    }
  }
  y = addressColumns(ctx, y, [
    { label: t.shipTo, lines: ship, size: 11 },
    ...(method.length ? [{ label: t.shippingMethod, lines: method }] : []),
  ])

  // Cash to collect, before the items so the courier sees it first
  if (m.due > 0) {
    const text = `${t.cod}: ${formatMoney(m.due, currency)}`
    const h = 34
    y = ensure(y, h + 10, newPage)
    c.doc.save().roundedRect(M, y, RIGHT - M, h, 4).lineWidth(1.5).strokeColor('#111111').stroke().restore()
    c.line(text, M, y + (h - 14 * LINE) / 2 + 1, { size: 14, bold: true, align: 'center', width: RIGHT - M })
    y += h + 14
  }

  const columns: Column[] = [
    { label: t.item, width: 335 },
    { label: t.sku, width: 120 },
    { label: t.qty, width: RIGHT - M - 455, align: 'center' },
  ]
  y = table(
    ctx,
    y,
    columns,
    order.items.map((i) => ({ cells: [i.title, i.sku ?? '', String(i.quantity)], sub: i.variantTitle ?? undefined })),
    newPage,
  )
  const count = order.items.reduce((n, i) => n + i.quantity, 0)
  c.line(t.totalItems, RIGHT - 200, y, { size: 10, bold: true, width: 120 })
  c.line(String(count), RIGHT - 65, y, { size: 10, bold: true, align: 'center', width: 65 })
  y += 10 * LINE + 12

  if (order.note) {
    const h = c.height(order.note, RIGHT - M - 16, { size: 10 })
    y = ensure(y, h + 30, newPage)
    c.line(t.note.toUpperCase(), M, y, { size: 8, bold: true, color: GREY })
    y += 8 * LINE + 2
    c.doc.save().rect(M, y, RIGHT - M, h + 12).fill('#f6f6f6').restore()
    c.text(order.note, M + 8, y + 6, RIGHT - M - 16, { size: 10 })
  }
}

// ── rendering ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One PDF with a page set per order, in the order given (bulk print); each set numbered "Page n of m" on its own */
export function renderDocumentsPdf(
  kind: DocumentKind,
  orders: OrderDetail[],
  branding: DocumentBranding,
): Promise<Uint8Array> {
  const t = LABELS[branding.locale ?? 'en']
  const f = fonts()
  const doc = new PDFDocument({
    // Our own font from the start: pdfkit's default (Helvetica) is read from __dirname, which a bundled ES module
    // doesn't have, and every PDF failed with "ReferenceError: __dirname is not defined"
    font: f.latin as unknown as string,
    size: 'A4',
    margin: 0,
    autoFirstPage: false,
    bufferPages: true,
    info: {
      Title: `${kind === 'invoice' ? 'Invoice' : 'Packing slip'} ${orders.map(orderName).join(', ')}`.slice(0, 200),
      Author: branding.shopName,
      Creator: 'SoftoSites by SoftoChain',
    },
  })
  for (const name of Object.keys(FONT_FILES) as FontName[]) doc.registerFont(name, f[name])
  const c = new Canvas(doc)

  const done = new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    doc.on('error', reject)
  })

  try {
    const sets: { first: number; count: number }[] = []
    for (const order of orders) {
      const first = doc.bufferedPageRange().count
      const newPage = () => {
        doc.addPage({ size: 'A4', margin: 0 })
        return M
      }
      newPage()
      const ctx: Ctx = { c, b: branding, t, order, currency: order.currency || branding.currency }
      if (kind === 'invoice') drawInvoice(ctx, newPage)
      else drawPackingSlip(ctx, newPage)
      sets.push({ first, count: doc.bufferedPageRange().count - first })
    }
    if (!orders.length) doc.addPage({ size: 'A4', margin: 0 })
    // The platform line in the footer's middle (PLATFORM_POWERED_BY; empty or "off" hides it)
    const rawPlatform = process.env.PLATFORM_POWERED_BY
    const platform = (rawPlatform === undefined ? 'SoftoSites by SoftoChain' : rawPlatform.trim().slice(0, 80)).replace(/^off$/i, '')
    for (const set of sets) {
      for (let i = 0; i < set.count; i++) {
        doc.switchToPage(set.first + i)
        c.rule(M, RIGHT, A4.height - M - 8, '#e5e5e5')
        c.line(t.page(i + 1, set.count), M, A4.height - M - 4, { size: 7.5, color: GREY, align: 'right', width: RIGHT - M })
        c.line(branding.shopName, M, A4.height - M - 4, { size: 7.5, color: GREY })
        if (platform) c.line(platform, M, A4.height - M - 4, { size: 7.5, color: GREY, align: 'center', width: RIGHT - M })
      }
    }
    doc.end()
  } catch (e) {
    doc.end()
    return done.then(() => Promise.reject(e))
  }
  return done
}

export const renderInvoicePdf = (order: OrderDetail, branding: DocumentBranding) =>
  renderDocumentsPdf('invoice', [order], branding)

export const renderPackingSlipPdf = (order: OrderDetail, branding: DocumentBranding) =>
  renderDocumentsPdf('packing_slip', [order], branding)

// ── branding from the shop record ────────────────────────────────────────────────────────────────────────────────────

export type BrandingOptions = {
  /** Fetch shops.logo when it is an https URL (data: URLs are always read). Default true. */
  fetchLogo?: boolean
  /** Anything given here wins over what the shop record says */
  overrides?: Partial<DocumentBranding>
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024
const isPngOrJpeg = (b: Uint8Array) =>
  (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)

// Refuses hosts that point inside: localhost, private and link-local literals. (A public name resolving inside is not caught.)
const privateHost = (host: string) =>
  /^(localhost|.*\.localhost|.*\.internal|0\.0\.0\.0|\[?::1?\]?)$/i.test(host) ||
  /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
  /^\[?(fc|fd|fe80)/i.test(host)

/** The logo as bytes when it is a PNG/JPEG data: URL or https URL; anything else, or any failure, is no logo */
export async function loadLogo(src: string | null | undefined, fetchRemote = true): Promise<Uint8Array | undefined> {
  if (!src) return undefined
  try {
    const data = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(src.trim())
    if (data) {
      const bytes = new Uint8Array(Buffer.from(data[2]!, 'base64'))
      return bytes.length <= MAX_LOGO_BYTES && isPngOrJpeg(bytes) ? bytes : undefined
    }
    if (!fetchRemote) return undefined
    const url = new URL(src)
    if (url.protocol !== 'https:' || privateHost(url.hostname)) return undefined
    const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'follow' })
    if (!res.ok) return undefined
    if (Number(res.headers.get('content-length') ?? 0) > MAX_LOGO_BYTES) return undefined
    const bytes = new Uint8Array(await res.arrayBuffer())
    return bytes.length <= MAX_LOGO_BYTES && isPngOrJpeg(bytes) ? bytes : undefined
  } catch {
    return undefined
  }
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * Who issues the documents, from the shop: legal name (else shop name), business address (one line per row), tax id as the
 * VAT registration number, currency, language (bn* → Bangla labels) and logo. BIN, phone and email have no column on shops:
 * they come from the shop's metadata JSON ({ "bin", "vatRegNo", "phone", "email" }) or from `overrides`.
 * An unknown shop gets a branding with its id as the name, so a document can still be printed.
 */
export async function brandingFor(shopId: string, conn: Conn, options: BrandingOptions = {}): Promise<DocumentBranding> {
  const [shop] = await conn.select().from(shops).where(eq(shops.id, shopId))
  let meta: Record<string, unknown> = {}
  try {
    const parsed: unknown = shop?.metadata ? JSON.parse(shop.metadata) : {}
    if (parsed && typeof parsed === 'object') meta = parsed as Record<string, unknown>
  } catch {
    // metadata is free text for Better Auth; not JSON means nothing for us
  }
  const address = (shop?.businessAddress ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const base: DocumentBranding = {
    shopName: str(shop?.legalName) ?? shop?.name ?? shopId,
    address: address.length ? address : undefined,
    phone: str(meta.phone),
    email: str(meta.email),
    bin: str(meta.bin),
    vatRegNo: str(meta.vatRegNo) ?? str(shop?.taxId),
    currency: shop?.currency ?? 'USD',
    locale: shop?.language?.toLowerCase().startsWith('bn') ? 'bn' : 'en',
  }
  const overrides = options.overrides ?? {}
  const logo = overrides.logo ?? (await loadLogo(shop?.logo, options.fetchLogo ?? true))
  const merged: DocumentBranding = { ...base, ...stripUndefined(overrides) }
  if (logo) merged.logo = logo
  return merged
}

const stripUndefined = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>
