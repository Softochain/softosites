// HMAC-SHA256 request signing, as in docs/softochain/contracts/provisioning-api.md §1. Pure functions.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export const sha256Hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

/** timestamp \n nonce \n METHOD \n path(with query) \n sha256_hex(body) */
export function canonicalString(input: { timestamp: string; nonce: string; method: string; path: string; body: string }) {
  return [input.timestamp, input.nonce, input.method.toUpperCase(), input.path, sha256Hex(input.body)].join('\n')
}

/** `key` is the derived API key (keys.ts) or, for modules from before L2, the raw shared secret */
export function sign(key: string | Buffer, input: Parameters<typeof canonicalString>[0]) {
  return createHmac('sha256', key).update(canonicalString(input)).digest('hex')
}

/** Constant-time comparison of two hex signatures (different lengths are simply not equal) */
export function safeEqualHex(a: string, b: string) {
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

export const base64url = (data: string | Uint8Array) => Buffer.from(data).toString('base64url')
export const fromBase64url = (text: string) => Buffer.from(text, 'base64url')
