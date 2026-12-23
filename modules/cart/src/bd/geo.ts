// SoftoChain: Bangladesh address lookups over the bundled dataset (bd-geo.data.ts, MIT, nuhil/bangladesh-geocode).
// Pure and dependency-free so the hosted checkout, the landing-page order form and the server share one copy.
// An address picks division → district → upazila/thana → area (post office) and then a free-text full address.
import { AREAS, DISTRICTS, DIVISIONS, THANAS } from './bd-geo.data'

export interface BdDivision {
  id: string
  name: string
  nameBn: string
}
export interface BdDistrict extends BdDivision {
  divisionId: string
}
export interface BdThana extends BdDivision {
  districtId: string
  /** A Dhaka/Chattogram/… city corporation thana */
  metro: boolean
}
export interface BdArea {
  thanaId: string
  name: string
  postcode: string
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name)

export const bdDivisions: BdDivision[] = DIVISIONS.map(([id, name, nameBn]) => ({ id, name, nameBn })).sort(byName)
export const bdDistricts: BdDistrict[] = DISTRICTS.map(([id, divisionId, name, nameBn]) => ({
  id,
  divisionId,
  name,
  nameBn,
})).sort(byName)
export const bdThanas: BdThana[] = THANAS.map(([id, districtId, name, nameBn, metro]) => ({
  id,
  districtId,
  name,
  nameBn,
  metro: metro === 1,
})).sort(byName)
export const bdAreas: BdArea[] = AREAS.map(([thanaId, name, postcode]) => ({ thanaId, name, postcode })).sort(byName)

const divisionById = new Map(bdDivisions.map((d) => [d.id, d]))
const districtById = new Map(bdDistricts.map((d) => [d.id, d]))
const thanaById = new Map(bdThanas.map((t) => [t.id, t]))

export const bdDivision = (id: string | null | undefined) => (id ? divisionById.get(id) : undefined)
export const bdDistrict = (id: string | null | undefined) => (id ? districtById.get(id) : undefined)
export const bdThana = (id: string | null | undefined) => (id ? thanaById.get(id) : undefined)

export const districtsOf = (divisionId: string) => bdDistricts.filter((d) => d.divisionId === divisionId)
export const thanasOf = (districtId: string) => bdThanas.filter((t) => t.districtId === districtId)
export const areasOf = (thanaId: string) => bdAreas.filter((a) => a.thanaId === thanaId)

/** Well-known ids the default zones use */
export const DHAKA_DISTRICT_ID = '47'
export const DHAKA_SUBURB_DISTRICT_IDS = ['41', '43'] // Gazipur, Narayanganj

/** Case- and accent-insensitive match on English or Bangla names, prefix matches first */
export function searchBd<T extends { name: string; nameBn?: string }>(items: T[], query: string, limit = 20): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return items.slice(0, limit)
  const starts: T[] = []
  const contains: T[] = []
  for (const item of items) {
    const name = item.name.toLowerCase()
    const bn = item.nameBn ?? ''
    if (name.startsWith(q) || bn.startsWith(q)) starts.push(item)
    else if (name.includes(q) || bn.includes(q)) contains.push(item)
    if (starts.length >= limit) break
  }
  return [...starts, ...contains].slice(0, limit)
}

/**
 * The structured part of a Bangladeshi address, kept on the order's MailingAddress (`bd`) next to the usual fields:
 * province = division name, city = district name, address2 = "area, thana", zip = area postcode.
 */
export interface BdAddressParts {
  divisionId: string
  districtId: string
  thanaId?: string | null
  area?: string | null
}

export interface BdAddressError {
  field: 'division' | 'district' | 'thana'
  message: string
}

/** Checks the ids belong together; returns null when they do */
export function checkBdAddress(parts: BdAddressParts): BdAddressError | null {
  const district = bdDistrict(parts.districtId)
  if (!bdDivision(parts.divisionId)) return { field: 'division', message: 'Choose a division' }
  if (!district || district.divisionId !== parts.divisionId) return { field: 'district', message: 'Choose a district' }
  if (parts.thanaId) {
    const thana = bdThana(parts.thanaId)
    if (!thana || thana.districtId !== district.id) return { field: 'thana', message: 'Choose an upazila or thana' }
  }
  return null
}

/** Fills the plain address fields from the structured parts, so couriers and emails read it without knowing `bd` */
export function bdAddressFields(parts: BdAddressParts) {
  const division = bdDivision(parts.divisionId)
  const district = bdDistrict(parts.districtId)
  const thana = bdThana(parts.thanaId)
  const area = parts.area?.trim() || null
  const postcode = area && thana ? (areasOf(thana.id).find((a) => a.name === area)?.postcode ?? '') : ''
  return {
    countryCode: 'BD',
    province: division?.name ?? null,
    city: district?.name ?? null,
    address2: [area, thana?.name].filter(Boolean).join(', ') || null,
    zip: postcode || null,
  }
}
