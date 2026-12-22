// The QR encoder of the two-step verification setup (src/lib/qr.ts): the Reed-Solomon codes and format bits against
// the standard's published values, and every code read back (format, mask, zigzag, blocks) to the text it encodes.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { encodeQrDetailed, formatBits, qrSvgPath, rsDivisor, rsRemainder } from '../src/lib/qr'

/** Reads a code back the way a scanner does once it has found the grid */
function decode({ modules, isFunction }: ReturnType<typeof encodeQrDetailed>) {
  const size = modules.length
  const version = (size - 17) / 4
  // Format bits (first copy, around the top left finder), unmasked
  let f = 0
  const at = (x: number, y: number) => (modules[y]![x] ? 1 : 0)
  for (let i = 0; i <= 5; i++) f |= at(8, i) << i
  f |= at(8, 7) << 6
  f |= at(8, 8) << 7
  f |= at(7, 8) << 8
  for (let i = 9; i < 15; i++) f |= at(14 - i, 8) << i
  // The second copy says the same
  let g = 0
  for (let i = 0; i < 8; i++) g |= at(size - 1 - i, 8) << i
  for (let i = 8; i < 15; i++) g |= at(8, size - 15 + i) << i
  assert.equal(f, g, 'both copies of the format bits agree')
  const ecl = (f ^ 0x5412) >>> 13
  const mask = ((f ^ 0x5412) >>> 10) & 7
  assert.equal(formatBits(ecl, mask), f, 'the format bits are a valid BCH code word')
  assert.equal(ecl, 0, 'level M')

  const masks = [
    (x: number, y: number) => (x + y) % 2 === 0,
    (_x: number, y: number) => y % 2 === 0,
    (x: number) => x % 3 === 0,
    (x: number, y: number) => (x + y) % 3 === 0,
    (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ]
  const bits: number[] = []
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert
        if (isFunction[y]![x]) continue
        bits.push((modules[y]![x] !== masks[mask]!(x, y)) ? 1 : 0)
      }
    }
  }
  const codewords: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2))

  // Level M, versions 1-10
  const eccPerBlock = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26][version]!
  const numBlocks = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5][version]!
  const numShort = numBlocks - (codewords.length % numBlocks)
  const shortLen = Math.floor(codewords.length / numBlocks)
  const blocks: number[][] = Array.from({ length: numBlocks }, () => [])
  let k = 0
  for (let i = 0; i < shortLen + 1; i++) {
    for (let j = 0; j < numBlocks; j++) {
      if (i === shortLen - eccPerBlock && j < numShort) continue
      blocks[j]!.push(codewords[k++]!)
    }
  }
  assert.equal(k, codewords.length)
  const data: number[] = []
  for (const block of blocks) {
    const dataPart = block.slice(0, block.length - eccPerBlock)
    assert.deepEqual(rsRemainder(dataPart, rsDivisor(eccPerBlock)), block.slice(dataPart.length), 'error correction')
    data.push(...dataPart)
  }
  // Byte mode: 0100, the length, the bytes
  const stream = data.map((b) => b.toString(2).padStart(8, '0')).join('')
  assert.equal(stream.slice(0, 4), '0100')
  const lengthBits = version <= 9 ? 8 : 16
  const length = parseInt(stream.slice(4, 4 + lengthBits), 2)
  const bytes: number[] = []
  for (let i = 0; i < length; i++) bytes.push(parseInt(stream.slice(4 + lengthBits + i * 8, 12 + lengthBits + i * 8), 2))
  return new TextDecoder().decode(new Uint8Array(bytes))
}

describe('the QR encoder', () => {
  test('Reed-Solomon: the standard’s worked example (1-M HELLO WORLD)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]
    assert.deepEqual(rsRemainder(data, rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23])
  })

  test('format bits match the standard’s table', () => {
    assert.equal(formatBits(0, 0).toString(2).padStart(15, '0'), '101010000010010') // M, mask 0
    assert.equal(formatBits(1, 4).toString(2).padStart(15, '0'), '110011000101111') // L, mask 4
    assert.equal(formatBits(3, 6).toString(2).padStart(15, '0'), '010111011011010') // Q, mask 6
  })

  test('every length up to version 10 reads back to its text, with the finder patterns in place', () => {
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
    const texts = [
      'a',
      'HELLO WORLD',
      `otpauth://totp/SoftoSites:owner%40example.com?secret=${secret}&issuer=SoftoSites&digits=6&period=30`,
      `otpauth://totp/SoftoSites:${'a-long-staff-address'.repeat(3)}%40example.com?secret=${secret}${secret}&issuer=SoftoSites&digits=6&period=30`,
      'é'.repeat(40),
    ]
    for (let n = 1; n <= 213; n += 7) texts.push('x'.repeat(n))
    const versions = new Set<number>()
    for (const text of texts) {
      const qr = encodeQrDetailed(text)
      versions.add(qr.version)
      assert.equal(qr.modules.length, qr.version * 4 + 17)
      assert.equal(decode(qr), text)
      // Top left finder: dark ring, light ring, dark 3x3 centre
      const m = qr.modules
      assert.ok(m[0]!.slice(0, 7).every(Boolean) && m[1]![1] === false && m[3]![3] === true)
    }
    assert.ok(versions.size >= 9, `covers versions ${[...versions].sort((a, b) => a - b).join(',')}`)
    assert.throws(() => encodeQrDetailed('x'.repeat(300)), /Too long/)
  })

  test('version 7 carries its version bits and alignment patterns where the standard puts them', () => {
    const qr = encodeQrDetailed('v'.repeat(115))
    assert.equal(qr.version, 7)
    const size = qr.modules.length
    let v = 0
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      assert.equal(qr.modules[b]![a], qr.modules[a]![b], 'both copies of the version bits agree')
      if (qr.modules[b]![a]) v |= 1 << i
    }
    assert.equal(v, 0x07c94)
    // Alignment patterns centred on 6, 22 and 38: a dark centre in a light ring
    for (const [x, y] of [
      [22, 22],
      [38, 38],
      [22, 6],
      [6, 22],
      [38, 22],
    ] as const) {
      assert.equal(qr.modules[y]![x], true, `centre ${x},${y}`)
      assert.equal(qr.modules[y]![x + 1], false, `ring ${x},${y}`)
      assert.equal(qr.modules[y]![x + 2], true, `edge ${x},${y}`)
    }
  })

  test('the SVG has a quiet zone and one square per dark module', () => {
    const qr = encodeQrDetailed('hello')
    const { d, size } = qrSvgPath(qr.modules)
    assert.equal(size, qr.modules.length + 8)
    assert.equal(d.split('M').length - 1, qr.modules.flat().filter(Boolean).length)
  })
})
