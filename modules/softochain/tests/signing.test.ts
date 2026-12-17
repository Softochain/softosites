// A5 task 5.1: the contract's test vector (docs/softochain/contracts/provisioning-api.md §1) must reproduce exactly
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { canonicalString, safeEqualHex, sha256Hex, sign } from '../src/signing'

const vector = {
  timestamp: '1760000000',
  nonce: '00112233445566778899aabbccddeeff',
  method: 'POST',
  path: '/api/softochain/shops',
  body: '{"a":1}',
}

describe('request signing', () => {
  test('the body hash of the contract vector', () => {
    assert.equal(sha256Hex(vector.body), '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862')
  })

  test('the signature of the contract vector', () => {
    assert.equal(sign('test-secret', vector), '014c74e9620b3a3f182da8bf99deca9f7310b0ba8d267a47cc462ecf30b43406')
  })

  test('the empty body hashes to the well-known empty sha256', () => {
    assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })

  test('canonical string joins five parts with newlines and upper-cases the method', () => {
    const lines = canonicalString({ ...vector, method: 'post' }).split('\n')
    assert.equal(lines.length, 5)
    assert.deepEqual(lines.slice(0, 4), [vector.timestamp, vector.nonce, 'POST', vector.path])
  })

  test('a changed byte in any part changes the signature', () => {
    const good = sign('test-secret', vector)
    for (const patch of [{ body: '{"a":2}' }, { path: '/api/softochain/shops/x' }, { method: 'GET' }, { nonce: '0'.repeat(32) }, { timestamp: '1760000001' }]) {
      assert.notEqual(sign('test-secret', { ...vector, ...patch }), good, JSON.stringify(patch))
    }
    assert.notEqual(sign('other-secret', vector), good)
  })

  test('safeEqualHex: equal, different and different lengths', () => {
    assert.equal(safeEqualHex('abc', 'abc'), true)
    assert.equal(safeEqualHex('abc', 'abd'), false)
    assert.equal(safeEqualHex('abc', 'abcd'), false)
  })
})
