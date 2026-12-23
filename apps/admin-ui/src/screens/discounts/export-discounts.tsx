import { useState } from 'react'
import { ExportDialog, FormatSelect, platformOptions } from '@/components/admin/import-dialog'
import { client } from '@/lib/orpc'
import { discountsCsv, type DiscountSource } from './discount-formats'

const formats = platformOptions<DiscountSource>(['shopify', 'woocommerce', 'shopnex'], 'Discounts CSV')

export function ExportDiscountsDialog({ currency }: { currency: string }) {
  const [source, setSource] = useState<DiscountSource>('shopify')

  async function build() {
    // The other platforms' sheets hold code discounts of the three basic types; automatic and buy-X-get-Y ones have no row there
    const discounts = (await client.admin.discounts.list()).filter(
      (d): d is typeof d & { code: string; type: Exclude<typeof d.type, 'buy_x_get_y'> } =>
        d.method === 'code' && d.code != null && d.type !== 'buy_x_get_y',
    )
    return { csv: discountsCsv(source, discounts, currency), count: discounts.length }
  }

  return (
    <ExportDialog
      title="Export discounts"
      noun="discounts"
      filename={`shopnex-discounts-${source}`}
      build={build}
      description="Download your discount codes as a CSV formatted for another commerce platform."
    >
      <FormatSelect label="Export format" value={source} options={formats} onChange={setSource} />
    </ExportDialog>
  )
}
