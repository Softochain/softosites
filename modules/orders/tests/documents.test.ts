// Invoices and packing slips as PDF: a Bangla order renders, the Bangla font is embedded, bulk print gives one file, and the
// shop record feeds the branding.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { shops } from '@shopnex/core/schema'

const { db, eq, orderService, SHOP } = fx
const { brandingFor, formatMoney, orderMoney, renderDocumentsPdf, renderInvoicePdf, renderPackingSlipPdf } = await import(
  '../src/documents'
)

const bnAddress = {
  ...fx.address,
  firstName: 'রহিম',
  lastName: 'উদ্দিন',
  address1: 'বাড়ি ১২, রোড ৫, ধানমন্ডি',
  city: 'ঢাকা',
  countryCode: 'BD',
  zip: '1205',
  phone: '+8801700000000',
}

async function bnOrder() {
  await db.update(shops).set({ currency: 'BDT' }).where(eq(shops.id, SHOP))
  const p = await fx.product({
    title: 'জামদানি শাড়ি — হাতে বোনা',
    options: [{ name: 'রং', values: ['লাল'] }],
    variants: [{ options: { রং: 'লাল' }, priceCents: 350000, sku: `JAM-RED-${fx.unique()}` }],
  })
  const o = await orderService.create(
    SHOP,
    {
      email: `buyer-${fx.unique()}@example.test`,
      name: 'রহিম উদ্দিন',
      phone: '+8801700000000',
      items: [{ variantId: p.variants[0]!.id, quantity: 2 }],
      shippingAddress: bnAddress,
      shipping: { title: 'ঢাকার ভিতরে', code: null, priceCents: 6000, freeAboveCents: null },
      payment: { gateway: 'manual', name: 'Cash on delivery', instructions: null },
      note: 'সন্ধ্যার পরে ডেলিভারি দিন, please call first',
    },
    db,
  )
  return (await orderService.getById(SHOP, o.id, db))!
}

const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1')
const isPdf = (b: Uint8Array) => {
  assert.equal(latin1(b.subarray(0, 5)), '%PDF-')
  assert.ok(b.length > 1000, `only ${b.length} bytes`)
  assert.match(latin1(b.subarray(-1024)), /%%EOF/)
}

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

describe('order documents', () => {
  test('an invoice for a Bangla order is a PDF with the Bengali and Latin fonts embedded', async () => {
    const order = await bnOrder()
    assert.equal(order.currency, 'BDT')
    const branding = await brandingFor(SHOP, db, {
      fetchLogo: false,
      overrides: { bin: '000123456-0101', address: ['১২ গুলশান এভিনিউ', 'Dhaka 1212'] },
    })
    const pdf = await renderInvoicePdf(order, branding)
    isPdf(pdf)
    assert.match(latin1(pdf), /NotoSansBengali/)
    assert.match(latin1(pdf), /NotoSans-/)
    assert.equal(orderMoney(order).due, order.totalCents)
  })

  test('a packing slip (with the cash-on-delivery callout) and a bulk print of two orders', async () => {
    const a = await bnOrder()
    const b = await bnOrder()
    const branding = { shopName: 'দোকান Shop', currency: 'BDT', locale: 'bn' as const }
    const slip = await renderPackingSlipPdf(a, branding)
    isPdf(slip)
    assert.match(latin1(slip), /NotoSansBengali/)

    const one = await renderDocumentsPdf('invoice', [a], branding)
    const bulk = await renderDocumentsPdf('invoice', [a, b], branding)
    isPdf(bulk)
    const pages = (pdf: Uint8Array) => latin1(pdf).match(/\/Type \/Page\b/g)?.length ?? 0
    assert.equal(pages(bulk), 2 * pages(one))
    isPdf(await renderDocumentsPdf('packing_slip', [a, b], branding))
  })

  test('many lines run onto more pages', async () => {
    const order = await bnOrder()
    const many = { ...order, items: Array.from({ length: 60 }, (_, i) => ({ ...order.items[0]!, id: String(i) })) }
    const pdf = await renderInvoicePdf(many, { shopName: 'Shop', currency: 'BDT' })
    isPdf(pdf)
    assert.ok((latin1(pdf).match(/\/Type \/Page\b/g)?.length ?? 0) > 1)
  })

  test('branding comes from the shop: legal name, address lines, tax id, currency, language', async () => {
    await db
      .update(shops)
      .set({
        legalName: 'Acme Trading Ltd',
        businessAddress: 'House 1\nDhaka',
        taxId: 'VAT-42',
        currency: 'BDT',
        language: 'bn',
        metadata: JSON.stringify({ bin: 'BIN-7', phone: '+880' }),
      })
      .where(eq(shops.id, SHOP))
    try {
      const b = await brandingFor(SHOP, db, { fetchLogo: false })
      assert.deepEqual(
        [b.shopName, b.address, b.vatRegNo, b.bin, b.phone, b.currency, b.locale],
        ['Acme Trading Ltd', ['House 1', 'Dhaka'], 'VAT-42', 'BIN-7', '+880', 'BDT', 'bn'],
      )
    } finally {
      await db
        .update(shops)
        .set({ legalName: null, businessAddress: null, taxId: null, language: 'en', metadata: null })
        .where(eq(shops.id, SHOP))
    }
  })

  test('money is shown from cents with the currency symbol', () => {
    assert.equal(formatMoney(12345650, 'BDT'), '৳1,23,456.50')
    assert.equal(formatMoney(1999, 'USD'), '$19.99')
  })
})
