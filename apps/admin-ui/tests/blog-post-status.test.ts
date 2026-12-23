// A blog post's Draft / Scheduled / Published badge (src/screens/online-store/blog/post-status.ts)
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { postStatus } from '../src/screens/online-store/blog/post-status'

const now = new Date('2026-06-01T12:00:00Z')

describe('postStatus', () => {
  test('no publish date is a draft', () => {
    assert.equal(postStatus(null, now), 'draft')
  })
  test('a date later than now is scheduled', () => {
    assert.equal(postStatus(new Date('2026-06-01T12:00:01Z'), now), 'scheduled')
    assert.equal(postStatus('2027-01-01T00:00:00Z', now), 'scheduled')
  })
  test('now or earlier is published', () => {
    assert.equal(postStatus(now, now), 'published')
    assert.equal(postStatus('2025-12-31T23:59:59Z', now), 'published')
  })
})
