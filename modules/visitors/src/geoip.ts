// Country, region and city of an IP from a LOCAL MaxMind-format database (.mmdb), read by our own reader: no network
// lookup, no npm package. Works with DB-IP "IP to City Lite" (free, CC BY 4.0: credit "IP geolocation by DB-IP" where
// the data is shown) and MaxMind GeoLite2-City (free licence key). How to download and update: modules/visitors/README.md.
//
// The file is VISITORS_GEOIP_DB, else data/geoip/dbip-city-lite.mmdb under the working directory. Without a file every
// lookup answers null and the dashboard shows "Unknown": the ingest never fails because of geo.
//
// Format: https://maxmind.github.io/MaxMind-DB/ — a binary search tree over the address bits, then a data section of
// typed values (maps, strings, numbers, pointers). We decode the record a lookup lands on and keep only the names.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isIP } from 'node:net'
import { resolve } from 'node:path'

export type Geo = { country: string | null; countryName: string | null; region: string | null; city: string | null; lat: number | null; lon: number | null }

const MARKER = Buffer.from([0xab, 0xcd, 0xef, ...Buffer.from('MaxMind.com')])

type Metadata = { node_count: number; record_size: number; ip_version: number; database_type?: string; build_epoch?: number }

export class MmdbReader {
  private readonly buf: Buffer
  readonly metadata: Metadata
  private readonly nodeCount: number
  private readonly recordSize: number
  private readonly nodeBytes: number
  private readonly dataStart: number
  private ipv4Start = -1
  private readonly cache = new Map<number, unknown>()

  constructor(buf: Buffer) {
    this.buf = buf
    const at = buf.lastIndexOf(MARKER)
    if (at < 0) throw new Error('Not a MaxMind DB file (metadata marker missing)')
    const metaStart = at + MARKER.length
    this.metadata = new Decoder(buf, metaStart).decode(metaStart).value as Metadata
    this.nodeCount = this.metadata.node_count
    this.recordSize = this.metadata.record_size
    if (![24, 28, 32].includes(this.recordSize)) throw new Error(`Unsupported record size ${this.recordSize}`)
    this.nodeBytes = (this.recordSize * 2) / 8
    this.dataStart = this.nodeCount * this.nodeBytes + 16
  }

  private record(node: number, bit: 0 | 1): number {
    const b = this.buf
    const o = node * this.nodeBytes
    switch (this.recordSize) {
      case 24:
        return bit === 0 ? b.readUIntBE(o, 3) : b.readUIntBE(o + 3, 3)
      case 28:
        return bit === 0 ? ((b[o + 3]! & 0xf0) << 20) | b.readUIntBE(o, 3) : ((b[o + 3]! & 0x0f) << 24) | b.readUIntBE(o + 4, 3)
      default:
        return b.readUInt32BE(o + bit * 4)
    }
  }

  /** IPv4 addresses sit under ::/96 in an IPv6 tree: the node after 96 zero bits */
  private v4Start(): number {
    if (this.ipv4Start >= 0) return this.ipv4Start
    let node = 0
    if (this.metadata.ip_version === 6) {
      for (let i = 0; i < 96 && node < this.nodeCount; i++) node = this.record(node, 0)
    }
    return (this.ipv4Start = node)
  }

  /** The decoded record for an address, or null when the database has none */
  lookup(ip: string): unknown {
    const bytes = ipBytes(ip)
    if (!bytes) return null
    if (bytes.length === 16 && this.metadata.ip_version === 4) return null
    let node = bytes.length === 4 ? this.v4Start() : 0
    const bits = bytes.length * 8
    for (let i = 0; i < bits && node < this.nodeCount; i++) {
      const bit = ((bytes[i >> 3]! >> (7 - (i & 7))) & 1) as 0 | 1
      node = this.record(node, bit)
    }
    if (node <= this.nodeCount) return null
    const offset = node - this.nodeCount - 16
    const hit = this.cache.get(offset)
    if (hit !== undefined) return hit
    const value = new Decoder(this.buf, this.dataStart).decode(this.dataStart + offset).value
    if (this.cache.size > 20_000) this.cache.clear()
    this.cache.set(offset, value)
    return value
  }
}

class Decoder {
  constructor(
    private readonly buf: Buffer,
    /** Where pointers count from: the data section (or the metadata start, for the metadata) */
    private readonly base: number,
  ) {}

  decode(offset: number): { value: unknown; next: number } {
    const b = this.buf
    const ctrl = b[offset++]!
    let type = ctrl >> 5
    if (type === 1) {
      const ss = (ctrl >> 3) & 3
      const v = ctrl & 7
      let p: number
      if (ss === 0) p = (v << 8) | b[offset]!
      else if (ss === 1) p = ((v << 16) | b.readUInt16BE(offset)) + 2048
      else if (ss === 2) p = ((v << 24) | b.readUIntBE(offset, 3)) + 526336
      else p = b.readUInt32BE(offset)
      const value = this.decode(this.base + p).value
      return { value, next: offset + ss + 1 }
    }
    if (type === 0) type = 7 + b[offset++]!
    let size = ctrl & 0x1f
    if (size === 29) size = 29 + b[offset++]!
    else if (size === 30) {
      size = 285 + b.readUInt16BE(offset)
      offset += 2
    } else if (size === 31) {
      size = 65821 + b.readUIntBE(offset, 3)
      offset += 3
    }
    switch (type) {
      case 2:
        return { value: b.toString('utf8', offset, offset + size), next: offset + size }
      case 3:
        return { value: b.readDoubleBE(offset), next: offset + 8 }
      case 4:
        return { value: b.subarray(offset, offset + size), next: offset + size }
      case 5:
      case 6:
      case 9:
      case 10: {
        let n = 0
        for (let i = 0; i < size; i++) n = n * 256 + b[offset + i]!
        return { value: n, next: offset + size }
      }
      case 7: {
        const map: Record<string, unknown> = {}
        for (let i = 0; i < size; i++) {
          const k = this.decode(offset)
          const v = this.decode(k.next)
          map[String(k.value)] = v.value
          offset = v.next
        }
        return { value: map, next: offset }
      }
      case 8: {
        let n = 0
        for (let i = 0; i < size; i++) n = n * 256 + b[offset + i]!
        if (size === 4 && n >= 0x80000000) n -= 0x100000000
        return { value: n, next: offset + size }
      }
      case 11: {
        const list: unknown[] = []
        for (let i = 0; i < size; i++) {
          const v = this.decode(offset)
          list.push(v.value)
          offset = v.next
        }
        return { value: list, next: offset }
      }
      case 14:
        return { value: size !== 0, next: offset }
      case 15:
        return { value: b.readFloatBE(offset), next: offset + 4 }
      default:
        throw new Error(`Unsupported MaxMind DB data type ${type}`)
    }
  }
}

/** The address as 4 or 16 bytes; IPv4-mapped IPv6 (::ffff:1.2.3.4) becomes the 4 IPv4 bytes */
export function ipBytes(ip: string): number[] | null {
  const kind = isIP(ip)
  if (kind === 4) return ip.split('.').map(Number)
  if (kind !== 6) return null
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) return ipBytes(mapped[1]!)
  let [head, tail] = ip.split('::') as [string, string | undefined]
  const part = (s: string | undefined) => (s ? s.split(':') : [])
  let left = part(head)
  let right = part(tail)
  // An embedded IPv4 tail (64:ff9b::1.2.3.4)
  const last = (tail === undefined ? left : right).at(-1)
  if (last?.includes('.')) {
    const v4 = last.split('.').map(Number)
    const words = [((v4[0]! << 8) | v4[1]!).toString(16), ((v4[2]! << 8) | v4[3]!).toString(16)]
    if (tail === undefined) left = [...left.slice(0, -1), ...words]
    else right = [...right.slice(0, -1), ...words]
  }
  const fill = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0')
  const words = [...left, ...fill, ...right]
  if (words.length !== 8) return null
  const out: number[] = []
  for (const w of words) {
    const n = parseInt(w || '0', 16)
    out.push(n >> 8, n & 255)
  }
  return out
}

type Names = { names?: Record<string, string>; iso_code?: string }
type CityRecord = { country?: Names; registered_country?: Names; subdivisions?: Names[]; city?: Names; location?: { latitude?: number; longitude?: number } }

const UNKNOWN: Geo = { country: null, countryName: null, region: null, city: null, lat: null, lon: null }

/** The GeoIP2 / DB-IP city layout, reduced to what the dashboard shows */
export function toGeo(record: unknown): Geo {
  if (!record || typeof record !== 'object') return UNKNOWN
  const r = record as CityRecord
  const country = r.country ?? r.registered_country
  const region = r.subdivisions?.[0]
  return {
    country: country?.iso_code?.toUpperCase().slice(0, 2) ?? null,
    countryName: country?.names?.en ?? null,
    region: region?.names?.en ?? region?.iso_code ?? null,
    city: r.city?.names?.en ?? null,
    lat: typeof r.location?.latitude === 'number' ? r.location.latitude : null,
    lon: typeof r.location?.longitude === 'number' ? r.location.longitude : null,
  }
}

// ── the process-wide database: loaded on first use, reloaded when the file changes (the monthly update) ─────────────
let loaded: { path: string; mtime: number; reader: MmdbReader } | null = null
let checkedAt = 0
const answers = new Map<string, Geo>()

export const geoDbPath = () => resolve(process.env.VISITORS_GEOIP_DB || 'data/geoip/dbip-city-lite.mmdb')

function reader(): MmdbReader | null {
  const now = Date.now()
  // Look at the file at most once a minute
  if (loaded && now - checkedAt < 60_000) return loaded.reader
  checkedAt = now
  const path = geoDbPath()
  if (!existsSync(path)) {
    loaded = null
    return null
  }
  const mtime = statSync(path).mtimeMs
  if (loaded && loaded.path === path && loaded.mtime === mtime) return loaded.reader
  try {
    loaded = { path, mtime, reader: new MmdbReader(readFileSync(path)) }
    answers.clear()
  } catch {
    loaded = null
  }
  return loaded?.reader ?? null
}

/** Country, region and city of an address; all null without a database or for a private address */
export function lookupGeo(ip: string | null): Geo {
  if (!ip) return UNKNOWN
  const hit = answers.get(ip)
  if (hit) return hit
  const db = reader()
  if (!db) return UNKNOWN
  let geo = UNKNOWN
  try {
    geo = toGeo(db.lookup(ip))
  } catch {
    geo = UNKNOWN
  }
  if (answers.size > 50_000) answers.clear()
  answers.set(ip, geo)
  return geo
}

/** Which database is loaded, for the dashboard footer and the health line */
export function geoInfo(): { loaded: boolean; type: string | null; builtAt: string | null } {
  const db = reader()
  if (!db) return { loaded: false, type: null, builtAt: null }
  const epoch = db.metadata.build_epoch
  return { loaded: true, type: db.metadata.database_type ?? null, builtAt: epoch ? new Date(epoch * 1000).toISOString().slice(0, 10) : null }
}

/** Tests: forget the loaded database so a new VISITORS_GEOIP_DB is read */
export function resetGeo() {
  loaded = null
  checkedAt = 0
  answers.clear()
}
