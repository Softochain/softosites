// A tiny MaxMind DB writer for the tests: an IPv6 tree (record size 24) with IPv4 networks under ::/96, and a data
// section in the GeoIP2 City layout. Just enough of the format to check our reader against a file built from scratch.
import { ipBytes } from '../src/geoip'

type Value = string | number | boolean | Value[] | { [k: string]: Value }

function ctrl(type: number, size: number): number[] {
  const head: number[] = []
  let extra: number[] = []
  let s = size
  if (size >= 29 && size < 285) {
    s = 29
    extra = [size - 29]
  } else if (size >= 285) {
    s = 30
    const n = size - 285
    extra = [n >> 8, n & 255]
  }
  if (type <= 7) head.push((type << 5) | s)
  else head.push(s, type - 7)
  return [...head, ...extra]
}

export function encode(v: Value): number[] {
  if (typeof v === 'string') {
    const b = [...Buffer.from(v, 'utf8')]
    return [...ctrl(2, b.length), ...b]
  }
  if (typeof v === 'boolean') return ctrl(14, v ? 1 : 0)
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= 0 && v < 2 ** 32) {
      const bytes: number[] = []
      for (let n = v; n > 0; n = Math.floor(n / 256)) bytes.unshift(n & 255)
      return [...ctrl(6, bytes.length), ...bytes]
    }
    const b = Buffer.alloc(8)
    b.writeDoubleBE(v)
    return [...ctrl(3, 8), ...b]
  }
  if (Array.isArray(v)) return [...ctrl(11, v.length), ...v.flatMap(encode)]
  const entries = Object.entries(v)
  return [...ctrl(7, entries.length), ...entries.flatMap(([k, x]) => [...encode(k), ...encode(x)])]
}

/** networks: "1.2.3.0/24" or "2001:db8::/32" -> record */
export function buildMmdb(networks: Record<string, Value>, meta: Record<string, Value> = {}): Buffer {
  type Node = [number | Node | null, number | Node | null]
  const root: Node = [null, null]
  const data: number[] = []
  for (const [cidr, record] of Object.entries(networks)) {
    const [ip, lenText] = cidr.split('/') as [string, string]
    let bytes = ipBytes(ip)!
    let len = Number(lenText)
    if (bytes.length === 4) {
      bytes = [...Array(12).fill(0), ...bytes]
      len += 96
    }
    const offset = data.length
    data.push(...encode(record))
    let node = root
    for (let i = 0; i < len; i++) {
      const bit = (bytes[i >> 3]! >> (7 - (i & 7))) & 1
      if (i === len - 1) node[bit] = offset
      else {
        if (!Array.isArray(node[bit])) node[bit] = [null, null]
        node = node[bit] as Node
      }
    }
  }
  // number the nodes breadth-first
  const order: Node[] = []
  const ids = new Map<Node, number>()
  const queue = [root]
  while (queue.length) {
    const n = queue.shift()!
    ids.set(n, order.length)
    order.push(n)
    for (const c of n) if (Array.isArray(c)) queue.push(c)
  }
  const count = order.length
  const tree: number[] = []
  for (const n of order) {
    for (const c of n) {
      const v = c === null ? count : Array.isArray(c) ? ids.get(c)! : count + 16 + c
      tree.push((v >> 16) & 255, (v >> 8) & 255, v & 255)
    }
  }
  const metadata = encode({
    node_count: count,
    record_size: 24,
    ip_version: 6,
    database_type: 'Test-City',
    binary_format_major_version: 2,
    binary_format_minor_version: 0,
    build_epoch: 1766361600,
    languages: ['en'],
    description: { en: 'test database' },
    ...meta,
  })
  return Buffer.from([...tree, ...Array(16).fill(0), ...data, 0xab, 0xcd, 0xef, ...Buffer.from('MaxMind.com'), ...metadata])
}

export const city = (iso: string, country: string, region: string, cityName: string, lat: number, lon: number): Value => ({
  city: { names: { en: cityName } },
  country: { iso_code: iso, names: { en: country } },
  subdivisions: [{ iso_code: region.slice(0, 2).toUpperCase(), names: { en: region } }],
  location: { latitude: lat, longitude: lon },
})
