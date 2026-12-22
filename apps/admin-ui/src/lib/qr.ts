// A small QR code encoder (byte mode, error correction level M, versions 1-10: up to 213 bytes), enough for the
// otpauth:// link an authenticator app scans when two-step verification is turned on. Follows ISO/IEC 18004 the way
// Project Nayuki's reference encoder does; the admin has no QR library and this keeps it that way. Returns the grid
// of dark (true) and light modules, without the quiet zone.

const MAX_VERSION = 10
// Error correction level M, per version (index 0 unused)
const ECC_CODEWORDS_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26]
const NUM_ECC_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5]
/** The two format bits of level M (L is 1, Q is 3, H is 2) */
const ECL_M = 0

/** Multiplication in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1 */
function gfMultiply(x: number, y: number) {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z & 0xff
}

/** The Reed-Solomon generator polynomial of a degree (coefficients from highest to lowest, the leading 1 left out) */
export function rsDivisor(degree: number) {
  const result = new Array<number>(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j]!, root)
      if (j + 1 < result.length) result[j]! ^= result[j + 1]!
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

/** The error correction codewords of a block of data */
export function rsRemainder(data: readonly number[], divisor: readonly number[]) {
  const result = divisor.map(() => 0)
  for (const b of data) {
    const factor = b ^ result.shift()!
    result.push(0)
    divisor.forEach((coef, i) => {
      result[i]! ^= gfMultiply(coef, factor)
    })
  }
  return result
}

/** The 15 format bits (level and mask, BCH protected and masked) */
export function formatBits(ecl: number, mask: number) {
  const data = (ecl << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

const rawDataModules = (ver: number) => {
  let result = (16 * ver + 128) * ver + 64
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (ver >= 7) result -= 36
  }
  return result
}
const dataCodewords = (ver: number) =>
  Math.floor(rawDataModules(ver) / 8) - ECC_CODEWORDS_PER_BLOCK[ver]! * NUM_ECC_BLOCKS[ver]!

const alignmentPositions = (ver: number, size: number) => {
  if (ver === 1) return []
  const numAlign = Math.floor(ver / 7) + 2
  const step = Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2
  const result = [6]
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos)
  return result
}

const bit = (x: number, i: number) => ((x >>> i) & 1) !== 0

/** Encodes text (as UTF-8) into a QR code */
export function encodeQr(text: string): boolean[][] {
  return encodeQrDetailed(text).modules
}

/** The QR code with what a reader needs to check it: which modules are patterns, the version and the mask */
export function encodeQrDetailed(text: string) {
  const bytes = [...new TextEncoder().encode(text)]
  // The smallest version that holds it: mode (4 bits), length (8 bits up to version 9, then 16), the bytes
  let ver = 1
  for (; ; ver++) {
    if (ver > MAX_VERSION) throw new Error('Too long for a QR code here')
    const lengthBits = ver <= 9 ? 8 : 16
    if (4 + lengthBits + bytes.length * 8 <= dataCodewords(ver) * 8) break
  }
  const capacityBits = dataCodewords(ver) * 8

  // The data bits, then the terminator, padding to a byte, and the pad bytes
  const bits: number[] = []
  const append = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  append(0b0100, 4)
  append(bytes.length, ver <= 9 ? 8 : 16)
  for (const b of bytes) append(b, 8)
  append(0, Math.min(4, capacityBits - bits.length))
  append(0, (8 - (bits.length % 8)) % 8)
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) append(pad, 8)
  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2))

  // Split into blocks, add each block's error correction, interleave
  const numBlocks = NUM_ECC_BLOCKS[ver]!
  const eccLen = ECC_CODEWORDS_PER_BLOCK[ver]!
  const rawCodewords = Math.floor(rawDataModules(ver) / 8)
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks)
  const shortBlockLen = Math.floor(rawCodewords / numBlocks)
  const divisor = rsDivisor(eccLen)
  const blocks: number[][] = []
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const block = data.slice(k, k + shortBlockLen - eccLen + (i < numShortBlocks ? 0 : 1))
    k += block.length
    const ecc = rsRemainder(block, divisor)
    if (i < numShortBlocks) block.push(0)
    blocks.push([...block, ...ecc])
  }
  const codewords: number[] = []
  for (let i = 0; i < blocks[0]!.length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLen - eccLen || j >= numShortBlocks) codewords.push(block[i]!)
    })
  }

  const size = ver * 4 + 17
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const setFunction = (x: number, y: number, dark: boolean) => {
    modules[y]![x] = dark
    isFunction[y]![x] = true
  }

  // Timing patterns, finder patterns (with their separators), alignment patterns
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0)
    setFunction(i, 6, i % 2 === 0)
  }
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        const x = cx + dx
        const y = cy + dy
        if (x >= 0 && x < size && y >= 0 && y < size) setFunction(x, y, dist !== 2 && dist !== 4)
      }
    }
  }
  const align = alignmentPositions(ver, size)
  align.forEach((ay, i) =>
    align.forEach((ax, j) => {
      // Not over the finder patterns
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) return
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) setFunction(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
      }
    }),
  )

  const drawFormat = (mask: number) => {
    const f = formatBits(ECL_M, mask)
    for (let i = 0; i <= 5; i++) setFunction(8, i, bit(f, i))
    setFunction(8, 7, bit(f, 6))
    setFunction(8, 8, bit(f, 7))
    setFunction(7, 8, bit(f, 8))
    for (let i = 9; i < 15; i++) setFunction(14 - i, 8, bit(f, i))
    for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, bit(f, i))
    for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, bit(f, i))
    setFunction(8, size - 8, true)
  }
  // Reserve the format areas now (overwritten once the mask is chosen), then the version blocks (version 7 and up)
  drawFormat(0)
  if (ver >= 7) {
    let rem = ver
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const v = (ver << 12) | rem
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunction(a, b, bit(v, i))
      setFunction(b, a, bit(v, i))
    }
  }

  // The codewords, in the zigzag of two-module columns from the bottom right
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (!isFunction[y]![x] && i < codewords.length * 8) {
          modules[y]![x] = bit(codewords[i >>> 3]!, 7 - (i & 7))
          i++
        }
      }
    }
  }

  const applyMask = (mask: number) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (isFunction[y]![x]) continue
        const invert = [
          (x + y) % 2 === 0,
          y % 2 === 0,
          x % 3 === 0,
          (x + y) % 3 === 0,
          (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
          ((x * y) % 2) + ((x * y) % 3) === 0,
          (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
          (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
        ][mask]
        if (invert) modules[y]![x] = !modules[y]![x]
      }
    }
  }

  // Any mask scans; the one with the fewest long runs, 2x2 blocks and the most even balance scans best
  const penalty = () => {
    let score = 0
    for (let a = 0; a < size; a++) {
      for (const horizontal of [true, false]) {
        let run = 1
        for (let b = 1; b <= size; b++) {
          const same =
            b < size &&
            (horizontal ? modules[a]![b] === modules[a]![b - 1] : modules[b]![a] === modules[b - 1]![a])
          if (same) run++
          else {
            if (run >= 5) score += run - 2
            run = 1
          }
        }
      }
    }
    for (let y = 0; y + 1 < size; y++) {
      for (let x = 0; x + 1 < size; x++) {
        const c = modules[y]![x]
        if (c === modules[y]![x + 1] && c === modules[y + 1]![x] && c === modules[y + 1]![x + 1]) score += 3
      }
    }
    const dark = modules.reduce((sum, row) => sum + row.filter(Boolean).length, 0)
    score += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10
    return score
  }
  let best = 0
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask)
    drawFormat(mask)
    const score = penalty()
    if (score < bestScore) {
      best = mask
      bestScore = score
    }
    applyMask(mask) // undo
  }
  applyMask(best)
  drawFormat(best)
  return { modules, isFunction, version: ver, mask: best }
}

/** The QR code as one SVG path (one unit per module, a 4-module quiet zone) */
export function qrSvgPath(modules: boolean[][]) {
  let d = ''
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + 4} ${y + 4}h1v1h-1z`
    }),
  )
  return { d, size: modules.length + 8 }
}
