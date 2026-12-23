// The receipt: an 80 mm thermal-friendly page (72 mm printable, monospace-free so Bangla prints well, no colours, no
// images), plus the plain text of the same receipt for email and SMS. Built from the ShopNex order of the sale.
import { raw } from 'hono/html'
import type { PosSettings } from './settings'

export type ReceiptOrder = {
  id: string
  orderNumber: number
  createdAt: string | Date
  currency?: string
  subtotalCents: number
  discountCents: number
  taxCents: number
  taxesIncluded?: boolean
  totalCents: number
  paymentMethodName?: string | null
  items: { title: string; variantTitle?: string | null; quantity: number; unitPriceCents: number; discountCents: number }[]
  customer?: { name?: string | null; phone?: string | null } | null
}

export type ReceiptExtras = {
  shopName: string
  register?: { name: string; location: string } | null
  cashier?: string | null
  tenders: { method: string; amountCents: number; reference?: string | null }[]
  changeCents: number
  dueCents: number
  language: 'en' | 'bn'
  /** A copy printed again later */
  reprint?: boolean
  stockConflict?: boolean
}

const LABELS = {
  en: {
    receipt: 'Receipt',
    order: 'Order',
    subtotal: 'Subtotal',
    discount: 'Discount',
    vatIncl: 'VAT (included)',
    vat: 'VAT',
    total: 'Total',
    change: 'Change',
    due: 'Due',
    cashier: 'Cashier',
    customer: 'Customer',
    reprint: 'REPRINT',
    vatNo: 'VAT/BIN',
    cash: 'Cash',
    card: 'Card',
    bkash: 'bKash',
  },
  bn: {
    receipt: 'রসিদ',
    order: 'অর্ডার',
    subtotal: 'সাবটোটাল',
    discount: 'ছাড়',
    vatIncl: 'ভ্যাট (অন্তর্ভুক্ত)',
    vat: 'ভ্যাট',
    total: 'মোট',
    change: 'ফেরত',
    due: 'বাকি',
    cashier: 'ক্যাশিয়ার',
    customer: 'গ্রাহক',
    reprint: 'পুনঃমুদ্রণ',
    vatNo: 'ভ্যাট/বিআইএন',
    cash: 'নগদ',
    card: 'কার্ড',
    bkash: 'বিকাশ',
  },
} as const

export function money(cents: number, currency = 'BDT', language: 'en' | 'bn' = 'en') {
  try {
    return new Intl.NumberFormat(language === 'bn' ? 'bn-BD' : 'en-BD', { style: 'currency', currency }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`
  }
}

const when = (d: string | Date) => {
  const date = new Date(d)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().replace('T', ' ').slice(0, 16)
}

const CSS = `
@page { size: 80mm auto; margin: 0 }
* { box-sizing: border-box }
body { margin: 0; font: 12px/1.35 system-ui, "Noto Sans Bengali", "Hind Siliguri", sans-serif; color: #000; background: #fff }
.r { width: 72mm; margin: 0 auto; padding: 3mm 0 }
.c { text-align: center } .b { font-weight: 700 } .s { font-size: 11px }
h1 { font-size: 15px; margin: 0 0 1mm; text-align: center }
hr { border: 0; border-top: 1px dashed #000; margin: 2mm 0 }
table { width: 100%; border-collapse: collapse } td { vertical-align: top; padding: .3mm 0 }
td.n { text-align: right; white-space: nowrap; padding-left: 2mm }
.tot td { font-size: 14px; font-weight: 700 }
.pre { white-space: pre-line }
@media screen { body { background: #f3f3f3 } .r { background: #fff; padding: 4mm; margin: 4mm auto; box-shadow: 0 1px 4px #0002 } }
`

export function Receipt({ order, extras, settings }: { order: ReceiptOrder; extras: ReceiptExtras; settings: PosSettings }) {
  const t = LABELS[extras.language]
  const cur = order.currency ?? 'BDT'
  const m = (c: number) => money(c, cur, extras.language)
  const method = (k: string) => (t as Record<string, string>)[k] ?? k
  return (
    <>
      {raw('<!doctype html>')}
      <html lang={extras.language}>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>
            {t.receipt} #{order.orderNumber}
          </title>
          <style>{raw(CSS)}</style>
        </head>
        <body>
          <div class="r">
            <h1>{extras.shopName}</h1>
            {settings.receiptHeader && <div class="c s pre">{settings.receiptHeader}</div>}
            {extras.register?.location && <div class="c s">{extras.register.location}</div>}
            {settings.taxNumber && (
              <div class="c s">
                {t.vatNo}: {settings.taxNumber}
              </div>
            )}
            {extras.reprint && <div class="c b">*** {t.reprint} ***</div>}
            <hr />
            <table class="s">
              <tr>
                <td>
                  {t.order} #{order.orderNumber}
                </td>
                <td class="n">{when(order.createdAt)}</td>
              </tr>
              {(extras.register || extras.cashier) && (
                <tr>
                  <td>{extras.register?.name ?? ''}</td>
                  <td class="n">{extras.cashier ? `${t.cashier}: ${extras.cashier}` : ''}</td>
                </tr>
              )}
              {order.customer?.name || order.customer?.phone ? (
                <tr>
                  <td colspan={2}>
                    {t.customer}: {[order.customer?.name, order.customer?.phone].filter(Boolean).join(' · ')}
                  </td>
                </tr>
              ) : null}
            </table>
            <hr />
            <table>
              {order.items.map((item) => (
                <>
                  <tr>
                    <td colspan={2}>
                      {item.title}
                      {item.variantTitle ? ` – ${item.variantTitle}` : ''}
                    </td>
                  </tr>
                  <tr class="s">
                    <td>
                      {item.quantity} × {m(item.unitPriceCents)}
                      {item.discountCents > 0 ? ` (−${m(item.discountCents)})` : ''}
                    </td>
                    <td class="n">{m(item.unitPriceCents * item.quantity - item.discountCents)}</td>
                  </tr>
                </>
              ))}
            </table>
            <hr />
            <table>
              <tr>
                <td>{t.subtotal}</td>
                <td class="n">{m(order.subtotalCents)}</td>
              </tr>
              {order.discountCents > 0 && (
                <tr>
                  <td>{t.discount}</td>
                  <td class="n">−{m(order.discountCents)}</td>
                </tr>
              )}
              {order.taxCents > 0 && (
                <tr>
                  <td>{order.taxesIncluded === false ? t.vat : t.vatIncl}</td>
                  <td class="n">{m(order.taxCents)}</td>
                </tr>
              )}
              <tr class="tot">
                <td>{t.total}</td>
                <td class="n">{m(order.totalCents)}</td>
              </tr>
              {extras.tenders.map((p) => (
                <tr class="s">
                  <td>
                    {method(p.method)}
                    {p.reference ? ` (${p.reference})` : ''}
                  </td>
                  <td class="n">{m(p.amountCents)}</td>
                </tr>
              ))}
              {extras.changeCents > 0 && (
                <tr>
                  <td>{t.change}</td>
                  <td class="n">{m(extras.changeCents)}</td>
                </tr>
              )}
              {extras.dueCents > 0 && (
                <tr class="b">
                  <td>{t.due}</td>
                  <td class="n">{m(extras.dueCents)}</td>
                </tr>
              )}
            </table>
            <hr />
            {settings.receiptFooter && <div class="c pre">{settings.receiptFooter}</div>}
          </div>
        </body>
      </html>
    </>
  )
}

/** The same receipt as plain text (email body, SMS) */
export function receiptText(order: ReceiptOrder, extras: ReceiptExtras, settings: PosSettings, opts: { short?: boolean } = {}) {
  const t = LABELS[extras.language]
  const m = (c: number) => money(c, order.currency ?? 'BDT', extras.language)
  if (opts.short) {
    const due = extras.dueCents > 0 ? `, ${t.due} ${m(extras.dueCents)}` : ''
    return `${extras.shopName}: ${t.order} #${order.orderNumber}, ${t.total} ${m(order.totalCents)}${due}. ${settings.receiptFooter}`.slice(0, 320)
  }
  const lines = [
    extras.shopName,
    settings.receiptHeader,
    `${t.order} #${order.orderNumber} · ${when(order.createdAt)}`,
    '',
    ...order.items.map(
      (i) => `${i.quantity} × ${i.title}${i.variantTitle ? ` – ${i.variantTitle}` : ''}  ${m(i.unitPriceCents * i.quantity - i.discountCents)}`,
    ),
    '',
    `${t.subtotal}: ${m(order.subtotalCents)}`,
    order.discountCents > 0 ? `${t.discount}: −${m(order.discountCents)}` : '',
    order.taxCents > 0 ? `${order.taxesIncluded === false ? t.vat : t.vatIncl}: ${m(order.taxCents)}` : '',
    `${t.total}: ${m(order.totalCents)}`,
    ...extras.tenders.map((p) => `${(t as Record<string, string>)[p.method] ?? p.method}: ${m(p.amountCents)}`),
    extras.changeCents > 0 ? `${t.change}: ${m(extras.changeCents)}` : '',
    extras.dueCents > 0 ? `${t.due}: ${m(extras.dueCents)}` : '',
    '',
    settings.receiptFooter,
  ]
  return lines.filter((l, i, all) => l !== '' || (all[i - 1] ?? '') !== '').join('\n').trim()
}
