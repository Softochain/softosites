import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { countryOptions } from '@/lib/countries'

/** The mailing address the orders API takes: every key present, the optional ones null */
export type MailingAddressInput = {
  firstName: string | null
  lastName: string | null
  company: string | null
  address1: string
  address2: string | null
  city: string
  province: string | null
  countryCode: string
  zip: string | null
  phone: string | null
}

export type AddressForm = Record<keyof MailingAddressInput, string>

export const emptyAddress = (countryCode = 'BD'): AddressForm => ({
  firstName: '',
  lastName: '',
  company: '',
  address1: '',
  address2: '',
  city: '',
  province: '',
  countryCode,
  zip: '',
  phone: '',
})

export const addressForm = (address: MailingAddressInput | null | undefined, countryCode = 'BD'): AddressForm =>
  address
    ? Object.fromEntries(
        Object.entries({ ...emptyAddress(countryCode), ...address }).map(([k, v]) => [k, v ?? '']),
      ) as AddressForm
    : emptyAddress(countryCode)

export const isAddressBlank = (form: AddressForm) =>
  Object.entries(form).every(([key, value]) => key === 'countryCode' || !value.trim())

/** null when the form is blank (check addressComplete before sending a started one) */
export function addressInput(form: AddressForm): MailingAddressInput | null {
  if (isAddressBlank(form)) return null
  const opt = (value: string) => value.trim() || null
  return {
    firstName: opt(form.firstName),
    lastName: opt(form.lastName),
    company: opt(form.company),
    address1: form.address1.trim(),
    address2: opt(form.address2),
    city: form.city.trim(),
    province: opt(form.province),
    countryCode: form.countryCode,
    zip: opt(form.zip),
    phone: opt(form.phone),
  }
}

export const addressComplete = (form: AddressForm) =>
  Boolean(form.address1.trim() && form.city.trim() && /^[A-Z]{2}$/.test(form.countryCode))

const FIELDS: { key: keyof AddressForm; label: string; autoComplete: string; wide?: boolean; required?: boolean }[] = [
  { key: 'firstName', label: 'First name', autoComplete: 'given-name' },
  { key: 'lastName', label: 'Last name', autoComplete: 'family-name' },
  { key: 'address1', label: 'Address', autoComplete: 'address-line1', wide: true, required: true },
  { key: 'address2', label: 'Apartment, suite, etc. (optional)', autoComplete: 'address-line2', wide: true },
  { key: 'city', label: 'City', autoComplete: 'address-level2', required: true },
  { key: 'province', label: 'District / state', autoComplete: 'address-level1' },
  { key: 'zip', label: 'Postal code', autoComplete: 'postal-code' },
  { key: 'phone', label: 'Phone', autoComplete: 'tel' },
]

/** Address inputs in two columns that stack on phones */
export function AddressFields({
  value,
  onChange,
  idPrefix,
  disabled,
}: {
  value: AddressForm
  onChange: (next: AddressForm) => void
  idPrefix: string
  disabled?: boolean
}) {
  const set = (key: keyof AddressForm, v: string) => onChange({ ...value, [key]: v })
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field className="sm:col-span-2">
        <FieldLabel htmlFor={`${idPrefix}-country`}>Country</FieldLabel>
        <select
          id={`${idPrefix}-country`}
          className="h-10 w-full rounded-md border bg-background px-2 text-sm sm:h-8"
          value={value.countryCode}
          disabled={disabled}
          autoComplete="country"
          onChange={(e) => set('countryCode', e.target.value)}
        >
          {countryOptions.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {FIELDS.map((f) => (
        <Field key={f.key} className={f.wide ? 'sm:col-span-2' : undefined}>
          <FieldLabel htmlFor={`${idPrefix}-${f.key}`}>{f.label}</FieldLabel>
          <Input
            id={`${idPrefix}-${f.key}`}
            value={value[f.key]}
            disabled={disabled}
            required={f.required}
            autoComplete={f.autoComplete}
            type={f.key === 'phone' ? 'tel' : 'text'}
            className="max-sm:h-10"
            onChange={(e) => set(f.key, e.target.value)}
          />
        </Field>
      ))}
    </div>
  )
}
