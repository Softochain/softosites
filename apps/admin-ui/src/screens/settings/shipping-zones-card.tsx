// SoftoChain: Bangladesh shipping zones (inside Dhaka / sub-area / outside Dhaka, per-district overrides,
// weight tiers, free-shipping threshold, delivery estimate). Zones price BD addresses before flat rates.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MapPinIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useController, useFieldArray, type Control } from 'react-hook-form'
import { toast } from 'sonner'
import { bdDistrict, bdDistricts, bdThana, bdThanas, searchBd } from '@shopnex/cart/bd'
import { shippingZoneInput } from '@shopnex/cart/contract'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { DialogDeleteButton } from '@/components/admin/dialog-delete-button'
import { EmptyState } from '@/components/admin/empty-state'
import {
  CheckboxField,
  FormError,
  IntegerField,
  MoneyField,
  TextField,
  setServerError,
  useZodForm,
} from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'

type Zone = Outputs['admin']['shippingZones']['list'][number]
type ZoneForm = {
  name: string
  districtIds: string[]
  thanaIds: string[]
  fallback: boolean
  priceCents: number
  weightTiers: { upToGrams: number; priceCents: number }[]
  extraPerKgCents: number
  freeAboveCents: number | null
  minDays: number | null
  maxDays: number | null
  estimateText: string | null
  active: boolean
  position: number
}

/** Where a zone applies, in words: "Dhaka · 3 thanas", "Every other BD address" */
export function zoneCoverage(z: Pick<Zone, 'districtIds' | 'thanaIds' | 'fallback'>) {
  if (z.fallback) return 'Every other Bangladesh address'
  const parts = [
    ...z.districtIds.map((id) => bdDistrict(id)?.name ?? id),
    ...(z.thanaIds.length ? [`${z.thanaIds.length} thana${z.thanaIds.length === 1 ? '' : 's'}`] : []),
  ]
  return parts.join(', ') || 'Nowhere yet'
}

export function ShippingZonesCard({ currency }: { currency: string }) {
  const queryClient = useQueryClient()
  const { data, error, isPending } = useQuery(orpc.admin.shippingZones.list.queryOptions())
  const defaults = useMutation(orpc.admin.shippingZones.createDefaults.mutationOptions())
  const [editing, setEditing] = useState<Zone | null>(null)
  const money = (cents: number) => formatMoney(cents, currency)

  async function addDefaults() {
    try {
      await defaults.mutateAsync()
      await queryClient.invalidateQueries({ queryKey: orpc.admin.shippingZones.key() })
      toast.success('Bangladesh zones added')
    } catch {
      toast.error('Could not add the zones')
    }
  }

  const col = columnHelper<Zone>()
  const columns = [
    col.accessor('name', {
      header: 'Zone',
      cell: ({ row: { original: z } }) => (
        <span className="flex flex-col gap-0.5">
          <span className="flex items-center gap-2">
            {z.name}
            {!z.active && <Badge variant="outline">Inactive</Badge>}
          </span>
          <span className="text-xs text-muted-foreground">{zoneCoverage(z)}</span>
        </span>
      ),
    }),
    col.accessor('priceCents', {
      header: 'Price',
      cell: ({ row: { original: z } }) =>
        `${money(z.priceCents)}${z.weightTiers.length ? ` · ${z.weightTiers.length} weight tiers` : ''}${
          z.freeAboveCents != null ? ` · free from ${money(z.freeAboveCents)}` : ''
        }`,
      meta: { className: 'tabular-nums' },
    }),
    col.accessor('estimateText', {
      header: 'Delivery',
      cell: ({ row: { original: z } }) =>
        z.estimateText || (z.minDays != null && z.maxDays != null ? `${z.minDays}–${z.maxDays} days` : '—'),
    }),
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>Bangladesh zones</CardTitle>
        <CardDescription>
          Price Bangladesh addresses by district and thana: inside Dhaka, sub-areas, outside Dhaka. A matching zone is
          offered before the rates above.
        </CardDescription>
        <CardAction>
          <ZoneDialog currency={currency} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          columns={columns}
          data={data}
          getRowId={(z) => z.id}
          selectable={false}
          onRowClick={setEditing}
          isPending={isPending}
          error={error}
          empty="No zones — Bangladesh addresses use the rates above."
          blank={
            <EmptyState
              icon={MapPinIcon}
              title="Add Bangladesh zones"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button onClick={addDefaults} disabled={defaults.isPending}>
                    {defaults.isPending ? 'Adding…' : 'Add Bangladesh defaults'}
                  </Button>
                  <ZoneDialog currency={currency} size="default" />
                </div>
              }
            >
              Inside Dhaka ৳60, Dhaka sub-areas ৳100 and outside Dhaka ৳120, with delivery estimates. Change any of them
              after.
            </EmptyState>
          }
        />
        {editing && <ZoneDialog key={editing.id} zone={editing} currency={currency} onClose={() => setEditing(null)} />}
      </CardContent>
    </Card>
  )
}

const blank: ZoneForm = {
  name: '',
  districtIds: [],
  thanaIds: [],
  fallback: false,
  priceCents: 0,
  weightTiers: [],
  extraPerKgCents: 0,
  freeAboveCents: null,
  minDays: null,
  maxDays: null,
  estimateText: null,
  active: true,
  position: 0,
}

const toForm = (z?: Zone): ZoneForm =>
  z
    ? {
        name: z.name,
        districtIds: z.districtIds,
        thanaIds: z.thanaIds,
        fallback: z.fallback,
        priceCents: z.priceCents,
        weightTiers: z.weightTiers,
        extraPerKgCents: z.extraPerKgCents,
        freeAboveCents: z.freeAboveCents,
        minDays: z.minDays,
        maxDays: z.maxDays,
        estimateText: z.estimateText,
        active: z.active,
        position: z.position,
      }
    : blank

function ZoneDialog({
  zone,
  currency,
  size = 'sm',
  onClose,
}: {
  zone?: Zone
  currency: string
  size?: 'sm' | 'default'
  onClose?: () => void
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const editing = Boolean(zone)
  const close = () => (editing ? onClose?.() : setOpen(false))
  const form = useZodForm(shippingZoneInput, { defaultValues: toForm(zone) })
  const create = useMutation(orpc.admin.shippingZones.create.mutationOptions())
  const update = useMutation(orpc.admin.shippingZones.update.mutationOptions())
  const remove = useMutation(orpc.admin.shippingZones.delete.mutationOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.shippingZones.key() })
  const control = form.control as unknown as Control<ZoneForm>
  const tiers = useFieldArray({ control, name: 'weightTiers' })
  const fallback = useController({ control, name: 'fallback' }).field.value

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const tiersSorted = [...(values.weightTiers ?? [])].sort((a, b) => a.upToGrams - b.upToGrams)
      const input = { ...values, weightTiers: tiersSorted }
      if (zone) await update.mutateAsync({ id: zone.id, ...input })
      else await create.mutateAsync(input)
      await refresh()
      toast.success(zone ? 'Zone saved' : 'Zone added')
      close()
    } catch (error) {
      setServerError(form, error)
    }
  })

  async function onDelete() {
    try {
      await remove.mutateAsync({ id: zone!.id })
      await refresh()
      toast.success('Zone deleted')
      close()
    } catch (error) {
      setServerError(form, error)
    }
  }

  return (
    <Dialog
      open={editing || open}
      onOpenChange={(next) => {
        if (editing) {
          if (!next) onClose?.()
          return
        }
        setOpen(next)
        if (next) form.reset(toForm())
      }}
    >
      {!zone && (
        <DialogTrigger render={<Button variant="outline" size={size} />}>
          <PlusIcon />
          Add zone
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{zone ? 'Edit zone' : 'Add zone'}</DialogTitle>
          <DialogDescription>
            A thana match beats a district match, which beats the fallback zone. Buyers see the name, price and
            estimate.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <TextField control={form.control} name="name" label="Name" placeholder="Inside Dhaka" autoComplete="off" />
            <CheckboxField
              control={form.control}
              name="fallback"
              label="Fallback: every Bangladesh address no other zone covers"
            />
            {!fallback && (
              <>
                <PlacesField
                  control={control}
                  name="districtIds"
                  label="Districts"
                  items={bdDistricts}
                  nameOf={(id) => bdDistrict(id)?.name ?? id}
                  description="Every thana in these districts."
                />
                <PlacesField
                  control={control}
                  name="thanaIds"
                  label="Thanas / upazilas"
                  items={bdThanas}
                  nameOf={(id) => {
                    const t = bdThana(id)
                    return t ? `${t.name} (${bdDistrict(t.districtId)?.name ?? ''})` : id
                  }}
                  description="Overrides a district zone for just these areas, e.g. Dhaka city thanas."
                />
              </>
            )}
            <MoneyField
              control={form.control}
              name="priceCents"
              label="Price"
              currency={currency}
              description="Charged when no weight tier applies."
            />
            <Field>
              <FieldLabel>Weight tiers (optional)</FieldLabel>
              {tiers.fields.map((t, i) => (
                <div key={t.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                  <IntegerField control={control} name={`weightTiers.${i}.upToGrams`} label="Up to (grams)" min={1} />
                  <MoneyField control={control} name={`weightTiers.${i}.priceCents`} label="Price" currency={currency} />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove tier"
                    onClick={() => tiers.remove(i)}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    tiers.append({
                      upToGrams: (tiers.fields.at(-1)?.upToGrams ?? 0) + 1000,
                      priceCents: form.getValues('priceCents') ?? 0,
                    })
                  }
                >
                  <PlusIcon />
                  Add tier
                </Button>
              </div>
              <FieldDescription>Parcel weight comes from each variant's weight.</FieldDescription>
            </Field>
            <MoneyField
              control={form.control}
              name="extraPerKgCents"
              label="Each extra kg above the last tier"
              currency={currency}
            />
            <MoneyField
              control={form.control}
              name="freeAboveCents"
              label="Free from (optional)"
              currency={currency}
              nullable
              description="Orders with at least this subtotal ship free here."
            />
            <div className="grid grid-cols-2 gap-3">
              <IntegerField control={form.control} name="minDays" label="Min days" nullable min={0} />
              <IntegerField control={form.control} name="maxDays" label="Max days" nullable min={0} />
            </div>
            <TextField
              control={form.control}
              name="estimateText"
              label="Delivery text (optional)"
              placeholder="Delivery in 1–2 days"
              nullable
              description="Shown at checkout instead of the days above."
            />
            <CheckboxField control={form.control} name="active" label="Offer at checkout" />
            <FormError form={form} />
            <Field orientation="horizontal" className="justify-between">
              {zone ? <DialogDeleteButton onDelete={onDelete} pending={remove.isPending} /> : <span />}
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? 'Saving…' : zone ? 'Save' : 'Add zone'}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Searchable multi-select of districts or thanas (English or Bangla), shown as removable chips */
function PlacesField({
  control,
  name,
  label,
  description,
  items,
  nameOf,
}: {
  control: Control<ZoneForm>
  name: 'districtIds' | 'thanaIds'
  label: string
  description: string
  items: { id: string; name: string; nameBn?: string }[]
  nameOf: (id: string) => string
}) {
  const { field } = useController({ control, name })
  const value = (field.value ?? []) as string[]
  const [query, setQuery] = useState('')
  const matches = useMemo(
    () => (query.trim() ? searchBd(items, query, 8).filter((i) => !value.includes(i.id)) : []),
    [items, query, value],
  )
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <Badge key={id} variant="secondary" className="gap-1">
              {nameOf(id)}
              <button
                type="button"
                aria-label={`Remove ${nameOf(id)}`}
                onClick={() => field.onChange(value.filter((v) => v !== id))}
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
      <Input
        value={query}
        placeholder="Search…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (matches[0]) {
              field.onChange([...value, matches[0].id])
              setQuery('')
            }
          }
        }}
      />
      {matches.length > 0 && (
        <ul className="rounded-md border text-sm">
          {matches.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left hover:bg-accent"
                onClick={() => {
                  field.onChange([...value, m.id])
                  setQuery('')
                }}
              >
                {nameOf(m.id)} {m.nameBn && <span className="text-muted-foreground">· {m.nameBn}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <FieldDescription>{description}</FieldDescription>
    </Field>
  )
}
