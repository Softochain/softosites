// The theme editor's undo/redo: steps, merged rapid edits of one field, the limit, and the shortcuts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  canRedo,
  canUndo,
  createHistory,
  historyShortcut,
  record,
  redo,
  undo,
} from '../src/screens/online-store/themes/editor-history'

describe('undo and redo', () => {
  test('undo goes back a step, redo forward again', () => {
    let h = createHistory('a')
    h = record(h, 'b', { at: 0 })
    h = record(h, 'c', { at: 5000 })
    assert.equal(canUndo(h), true)
    h = undo(h)
    assert.equal(h.present, 'b')
    h = undo(h)
    assert.equal(h.present, 'a')
    assert.equal(canUndo(h), false)
    assert.equal(undo(h), h, 'nothing left to undo')
    h = redo(h)
    assert.equal(h.present, 'b')
    assert.equal(canRedo(h), true)
  })

  test('a new edit after undo drops what could be redone', () => {
    let h = record(record(createHistory(1), 2, { at: 0 }), 3, { at: 5000 })
    h = record(undo(h), 9, { at: 9000 })
    assert.equal(canRedo(h), false)
    assert.deepEqual(h.past, [1, 2])
  })

  test('typing in one field is one step', () => {
    let h = createHistory('')
    for (const [i, text] of ['H', 'He', 'Hel', 'Hello'].entries()) {
      h = record(h, text, { key: 's1:heading', at: i * 200 })
    }
    assert.deepEqual(h.past, [''])
    assert.equal(undo(h).present, '')
  })

  test('edits of another field, or after a pause, are their own step', () => {
    let h = record(createHistory('a'), 'b', { key: 'x', at: 0 })
    h = record(h, 'c', { key: 'y', at: 100 })
    h = record(h, 'd', { key: 'y', at: 5000 })
    assert.deepEqual(h.past, ['a', 'b', 'c'])
  })

  test('the oldest steps go past the limit', () => {
    let h = createHistory(0)
    for (let i = 1; i <= 10; i++) h = record(h, i, { limit: 3, at: i * 5000 })
    assert.deepEqual(h.past, [7, 8, 9])
  })

  test('the same document again is not a step', () => {
    const h = createHistory({ a: 1 })
    assert.equal(record(h, h.present), h)
  })
})

describe('shortcuts', () => {
  const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  })
  test('Ctrl/⌘+Z undoes, with Shift (or Ctrl+Y) redoes', () => {
    assert.equal(historyShortcut(key('z', { ctrlKey: true })), 'undo')
    assert.equal(historyShortcut(key('z', { metaKey: true })), 'undo')
    assert.equal(historyShortcut(key('Z', { ctrlKey: true, shiftKey: true })), 'redo')
    assert.equal(historyShortcut(key('y', { ctrlKey: true })), 'redo')
  })
  test('anything else is not a shortcut', () => {
    assert.equal(historyShortcut(key('z')), null)
    assert.equal(historyShortcut(key('z', { ctrlKey: true, altKey: true })), null)
    assert.equal(historyShortcut(key('s', { ctrlKey: true })), null)
  })
})
