import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlusIcon, TicketPercentIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { discountCreateInput } from '@shopnex/pricing/contract'
import { type DiscountType } from '@shopnex/pricing/schema'
import { describeDiscount } from '@shopnex/pricing/calculate'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import {
  CheckboxField,
  DateTimeField,
  FormError,
  IntegerField,
  MoneyField,
  SelectField,
  TagsField,
  TextField,
  setServerError,
  useZodForm,
} from '@/components/admin/form'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup } from '@/components/ui/field'
import { formatDate } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { useOpenOnNew } from '@/hooks/use-open-on-new'
import { orpc, type Outputs } from '@/lib/orpc'
import { client } from '@/lib/orpc'
import { ImportDiscountsDialog } from './import-discounts'
import { ExportDiscountsDialog } from './export-discounts'
import { ScopePicker } from './discount-scope'

type Discount = Outputs['admin']['discounts']['list'][number]

const typeOptions: { value: DiscountType; label: string }[] = [
  { value: 'percentage', label: 'Percentage off the order' },
  { value: 'fixed_amount', label: 'Fixed amount off the order' },
  { value: 'free_shipping', label: 'Free shipping' },
  { value: 'buy_x_get_y', label: 'Buy X get Y' },
]

const methodOptions = [
  { value: 'code', label: 'Discount code' },
  { value: 'automatic', label: 'Automatic (applied without a code)' },
]

const scopeOptions = [
  { value: 'all', label: 'Everything' },
  { value: 'products', label: 'Specific products' },
  { value: 'collections', label: 'Specific collections' },
]

// Shopify-style status, derived from the switch, the dates and usage
function status(d: Discount): { label: string; variant: 'default' | 'secondary' | 'outline' } {
  const now = new Date()
  if (!d.active) return { label: 'Inactive', variant: 'outline' }
  if (d.endsAt && new Date(d.endsAt) <= now) return { label: 'Expired', variant: 'outline' }
  if (d.usageLimit != null && d.usageCount >= d.usageLimit) return { label: 'Used up', variant: 'outline' }
  if (d.startsAt && new Date(d.startsAt) > now) return { label: 'Scheduled', variant: 'secondary' }
  return { label: 'Active', variant: 'default' }
}

export function DiscountList({ currency }: { currency: string }) {
  const { data, error, isPending } = useQuery(orpc.admin.discounts.list.queryOptions())
  const money = (cents: number) => formatMoney(cents, currency)

  const col = columnHelper<Discount>()
  const columns = [
    col.accessor('code', {
      header: 'Code',
      cell: ({ row: { original: d } }) => {
        const s = status(d)
        return (
          <span className="flex items-center gap-2">
            <span className={d.code ? 'font-mono font-medium' : 'font-medium'}>{d.code ?? d.title}</span>
            <Badge variant={s.variant}>{s.label}</Badge>
          </span>
        )
      },
    }),
    col.display({
      id: 'summary',
      header: 'Discount',
      cell: ({ row: { original: d } }) =>
        [
          d.method === 'automatic' && 'automatic',
          describeDiscount(d, money),
          d.appliesTo !== 'all' && `on ${d.appliesTo}`,
          d.minQuantity != null && `from ${d.minQuantity} items`,
          d.minSubtotalCents != null && `orders from ${money(d.minSubtotalCents)}`,
          d.oncePerCustomer && 'once per customer',
          d.endsAt && `until ${formatDate(d.endsAt)}`,
        ]
          .filter(Boolean)
          .join(' · '),
    }),
    col.accessor('usageCount', {
      header: 'Used',
      cell: ({ row: { original: d } }) => (d.usageLimit != null ? `${d.usageCount} / ${d.usageLimit}` : d.usageCount),
      meta: { className: 'text-right tabular-nums' },
    }),
    col.display({
      id: 'actions',
      cell: ({ row: { original: d } }) => <DiscountDialog discount={d} currency={currency} />,
      meta: { className: 'text-right' },
    }),
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        title="Discounts"
        actions={
          <div className="flex gap-2">
            <ImportDiscountsDialog currency={currency} />
            <ExportDiscountsDialog currency={currency} />
            <DiscountDialog currency={currency} />
          </div>
        }
      />
      <DataTable
        countKey="discounts"
        columns={columns}
        data={data}
        getRowId={(d) => d.id}
        isPending={isPending}
        error={error}
        blank={
          <EmptyState
            icon={TicketPercentIcon}
            title="Create your first discount"
            action={<DiscountDialog currency={currency} />}
          >
            Codes that buyers enter at checkout, one code per order.
          </EmptyState>
        }
        bulkDelete={{
          entity: 'discount',
          remove: (ids) => client.admin.discounts.deleteMany({ ids }),
          invalidate: orpc.admin.discounts.key(),
        }}
      />
    </div>
  )
}

const emptyBuyXGetY = { buyQuantity: 1, getQuantity: 1, getPercent: 100 }

const empty = {
  code: '' as string | null,
  method: 'code' as 'code' | 'automatic',
  title: '',
  type: 'percentage' as DiscountType,
  value: 10,
  appliesTo: 'all' as 'all' | 'products' | 'collections',
  productIds: [] as string[],
  collectionIds: [] as string[],
  minSubtotalCents: null,
  minQuantity: null,
  buyXGetY: null as typeof emptyBuyXGetY | null,
  countryCodes: [] as string[],
  usageLimit: null,
  usageLimitPerCustomer: null,
  oncePerCustomer: false,
  combinesWithProduct: false,
  combinesWithOrder: false,
  combinesWithShipping: true,
  active: true,
  startsAt: null,
  endsAt: null,
}

// Create when `discount` is omitted, otherwise edit (or delete) it
function DiscountDialog({ discount, currency }: { discount?: Discount; currency: string }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  // Only the create dialog; the empty form needs no reset on open
  useOpenOnNew(() => setOpen(true), !discount)
  const toValues = () =>
    discount
      ? {
          code: discount.code,
          method: discount.method,
          title: discount.title,
          type: discount.type,
          value: discount.value,
          appliesTo: discount.appliesTo,
          productIds: discount.productIds,
          collectionIds: discount.collectionIds,
          minSubtotalCents: discount.minSubtotalCents,
          minQuantity: discount.minQuantity,
          buyXGetY: discount.buyXGetY,
          countryCodes: discount.countryCodes,
          usageLimit: discount.usageLimit,
          usageLimitPerCustomer: discount.usageLimitPerCustomer,
          oncePerCustomer: discount.oncePerCustomer,
          combinesWithProduct: discount.combinesWithProduct,
          combinesWithOrder: discount.combinesWithOrder,
          combinesWithShipping: discount.combinesWithShipping,
          active: discount.active,
          startsAt: discount.startsAt,
          endsAt: discount.endsAt,
        }
      : empty
  const form = useZodForm(discountCreateInput, { defaultValues: toValues() })
  const create = useMutation(orpc.admin.discounts.create.mutationOptions())
  const update = useMutation(orpc.admin.discounts.update.mutationOptions())
  const remove = useMutation(orpc.admin.discounts.delete.mutationOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.discounts.key() })

  // The value means something else for each type: start over when the type changes
  const type = form.watch('type')
  const method = form.watch('method')
  const appliesTo = form.watch('appliesTo')
  const previousType = useRef(type)
  useEffect(() => {
    if (previousType.current === type) return
    previousType.current = type
    form.setValue('value', type === 'free_shipping' || type === 'buy_x_get_y' ? 0 : (undefined as unknown as number))
    form.setValue('buyXGetY', type === 'buy_x_get_y' ? emptyBuyXGetY : null)
  }, [type, form])

  // An automatic discount has no code: the hidden, empty Code field would otherwise fail validation with no visible
  // error, and the dialog would silently refuse to save
  const previousMethod = useRef(method)
  useEffect(() => {
    if (previousMethod.current === method) return
    previousMethod.current = method
    form.setValue('code', method === 'automatic' ? null : '')
    form.clearErrors('code')
  }, [method, form])

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      if (discount) await update.mutateAsync({ id: discount.id, ...values })
      else await create.mutateAsync(values)
      await refresh()
      toast.success(discount ? 'Discount saved' : 'Discount created')
      setOpen(false)
    } catch (error) {
      setServerError(form, error, { CONFLICT: 'code' })
    }
  })

  async function onDelete() {
    try {
      await remove.mutateAsync({ id: discount!.id })
      await refresh()
      toast.success('Discount deleted')
      setOpen(false)
    } catch (error) {
      setServerError(form, error)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          form.reset(toValues())
          previousType.current = toValues().type
        }
      }}
    >
      <DialogTrigger render={<Button variant={discount ? 'ghost' : 'default'} size={discount ? 'sm' : 'default'} />}>
        {discount ? (
          'Edit'
        ) : (
          <>
            <PlusIcon />
            Create discount
          </>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{discount ? 'Edit discount' : 'Create discount'}</DialogTitle>
          <DialogDescription>
            {discount && discount.usageCount > 0
              ? `Used ${discount.usageCount} time${discount.usageCount === 1 ? '' : 's'}. Orders already placed keep their discount.`
              : 'Buyers enter the code at checkout.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <SelectField control={form.control} name="method" label="Method" options={methodOptions} />
            {method === 'automatic' ? (
              <TextField
                control={form.control}
                name="title"
                label="Title"
                placeholder="Summer sale"
                description="Shown to buyers on the product and in the cart."
              />
            ) : (
              <TextField
                control={form.control}
                name="code"
                label="Code"
                placeholder="SUMMER20"
                autoComplete="off"
                description="Not case-sensitive."
              />
            )}
            <SelectField control={form.control} name="type" label="Type" options={typeOptions} />
            {type === 'percentage' && (
              <IntegerField control={form.control} name="value" label="Percentage" min={1} placeholder="10" />
            )}
            {type === 'fixed_amount' && (
              <MoneyField control={form.control} name="value" label="Amount" currency={currency} />
            )}
            {type === 'buy_x_get_y' && (
              <div className="grid gap-4 sm:grid-cols-3">
                <IntegerField control={form.control} name="buyXGetY.buyQuantity" label="Buy" min={1} />
                <IntegerField control={form.control} name="buyXGetY.getQuantity" label="Get" min={1} />
                <IntegerField control={form.control} name="buyXGetY.getPercent" label="% off the get items" min={1} />
              </div>
            )}
            {type === 'free_shipping' && (
              <TagsField
                control={form.control}
                name="countryCodes"
                label="Countries (optional)"
                description="Two-letter codes, e.g. US, BD. Empty means everywhere."
              />
            )}
            {type !== 'free_shipping' && (
              <>
                <SelectField control={form.control} name="appliesTo" label="Applies to" options={scopeOptions} />
                {appliesTo !== 'all' && (
                  <ScopePicker
                    kind={appliesTo}
                    value={form.watch(appliesTo === 'products' ? 'productIds' : 'collectionIds') ?? []}
                    onChange={(ids) => form.setValue(appliesTo === 'products' ? 'productIds' : 'collectionIds', ids)}
                  />
                )}
              </>
            )}
            <MoneyField
              control={form.control}
              name="minSubtotalCents"
              label="Minimum subtotal (optional)"
              currency={currency}
              nullable
            />
            <IntegerField control={form.control} name="minQuantity" label="Minimum quantity (optional)" min={1} nullable />
            <IntegerField
              control={form.control}
              name="usageLimit"
              label="Total usage limit (optional)"
              min={1}
              nullable
              description="How many orders can use this code in total."
            />
            <IntegerField
              control={form.control}
              name="usageLimitPerCustomer"
              label="Uses per customer (optional)"
              min={1}
              nullable
            />
            <CheckboxField control={form.control} name="oncePerCustomer" label="Limit to one use per customer" />
            <CheckboxField control={form.control} name="combinesWithProduct" label="Combines with product discounts" />
            <CheckboxField control={form.control} name="combinesWithOrder" label="Combines with order discounts" />
            <CheckboxField control={form.control} name="combinesWithShipping" label="Combines with shipping discounts" />
            <div className="grid gap-4 sm:grid-cols-2">
              <DateTimeField control={form.control} name="startsAt" label="Starts (optional)" />
              <DateTimeField control={form.control} name="endsAt" label="Ends (optional)" />
            </div>
            <CheckboxField control={form.control} name="active" label="Active" />
            <FormError form={form} />
            <Field orientation="horizontal" className="justify-between">
              {discount ? (
                <Button type="button" variant="ghost" onClick={onDelete} disabled={remove.isPending}>
                  Delete
                </Button>
              ) : (
                <span />
              )}
              <Button data-ph-capture="save-discount" type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? 'Saving…' : discount ? 'Save' : 'Create discount'}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}
