// Geo lookup against a small .mmdb built by the test itself (tests/mmdb-writer.ts): IPv4, IPv6, mapped IPv4, misses,
// no database at all, and the reload when the file is replaced (the monthly update).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { MmdbReader, geoInfo, lookupGeo, resetGeo, toGeo } from '../src/geoip'
import { buildMmdb, city } from './mmdb-writer'

const dhaka = city('BD', 'Bangladesh', 'Dhaka Division', 'Dhaka', 23.7104, 90.4074)
const ctg = city('BD', 'Bangladesh', 'Chittagong', 'Chattogram', 22.3384, 91.8317)
const db = buildMmdb({
  '103.4.144.0/22': dhaka,
  '27.147.128.0/17': ctg,
  '2400:c600::/32': dhaka,
  '8.8.8.0/24': { country: { iso_code: 'US', names: { en: 'United States' } } },
})

const dir = mkdtempSync(join(tmpdir(), 'visitors-geo-'))
after(() => rmSync(dir, { recursive: true, force: true }))

describe('mmdb reader', () => {
  const r = new MmdbReader(db)
  test('metadata', () => {
    assert.equal(r.metadata.ip_version, 6)
    assert.equal(r.metadata.record_size, 24)
    assert.equal(r.metadata.database_type, 'Test-City')
  })
  test('ipv4 inside a network', () => {
    assert.deepEqual(toGeo(r.lookup('103.4.145.2')), {
      country: 'BD',
      countryName: 'Bangladesh',
      region: 'Dhaka Division',
      city: 'Dhaka',
      lat: 23.7104,
      lon: 90.4074,
    })
    assert.equal(toGeo(r.lookup('27.147.200.9')).city, 'Chattogram')
  })
  test('ipv6, mapped ipv4, country-only records', () => {
    assert.equal(toGeo(r.lookup('2400:c600:1234::7')).city, 'Dhaka')
    assert.equal(toGeo(r.lookup('::ffff:103.4.147.255')).city, 'Dhaka')
    const us = toGeo(r.lookup('8.8.8.8'))
    assert.deepEqual([us.country, us.city, us.region], ['US', null, null])
  })
  test('misses and junk', () => {
    assert.equal(r.lookup('103.4.148.1'), null)
    assert.equal(r.lookup('1.1.1.1'), null)
    assert.equal(r.lookup('2001:db8::1'), null)
    assert.equal(r.lookup('nonsense'), null)
  })
  test('not a database', () => assert.throws(() => new MmdbReader(Buffer.from('hello'))))
})

describe('process-wide lookup', () => {
  test('no file: everything unknown, nothing throws', () => {
    process.env.VISITORS_GEOIP_DB = join(dir, 'missing.mmdb')
    resetGeo()
    assert.equal(lookupGeo('103.4.145.2').country, null)
    assert.equal(geoInfo().loaded, false)
  })
  test('loads the file and reloads it when replaced', () => {
    const file = join(dir, 'city.mmdb')
    writeFileSync(file, db)
    process.env.VISITORS_GEOIP_DB = file
    resetGeo()
    assert.equal(lookupGeo('103.4.145.2').city, 'Dhaka')
    assert.deepEqual(geoInfo(), { loaded: true, type: 'Test-City', builtAt: '2025-12-22' })
    assert.equal(lookupGeo(null).country, null)

    writeFileSync(file, buildMmdb({ '103.4.144.0/22': ctg }, { database_type: 'Test-City-2' }))
    const later = new Date(Date.now() + 5000)
    utimesSync(file, later, later)
    // the file is looked at again after a minute; resetGeo stands in for the wait
    resetGeo()
    assert.equal(lookupGeo('103.4.145.2').city, 'Chattogram')
    assert.equal(geoInfo().type, 'Test-City-2')
  })
})
