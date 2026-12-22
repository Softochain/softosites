// Undo/redo for the theme editor: a stack of documents. Pure, so it is tested without React.
// Rapid edits of one field (typing a heading, dragging a range) become one step: an edit with the same `key` as the last
// one, within `coalesceMs`, replaces that step instead of adding one.

export type History<T> = {
  past: T[]
  present: T
  future: T[]
  /** The last edit's key and time, to merge the next one into it */
  lastKey?: string
  lastAt?: number
}

export type RecordOptions = {
  /** What was edited, e.g. "s12ab:heading"; edits without a key are never merged */
  key?: string
  /** When (ms); defaults to now */
  at?: number
  /** How close two edits of the same key must be to merge (default 1000 ms) */
  coalesceMs?: number
  /** Most steps kept (default 100); the oldest go first */
  limit?: number
}

export const createHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] })

export function record<T>(history: History<T>, next: T, options: RecordOptions = {}): History<T> {
  if (Object.is(next, history.present)) return history
  const { key, at = Date.now(), coalesceMs = 1000, limit = 100 } = options
  const merge =
    key !== undefined &&
    key === history.lastKey &&
    history.lastAt !== undefined &&
    at - history.lastAt <= coalesceMs &&
    history.future.length === 0
  const past = merge ? history.past : [...history.past, history.present].slice(-limit)
  return { past, present: next, future: [], lastKey: key, lastAt: at }
}

export function undo<T>(history: History<T>): History<T> {
  const previous = history.past.at(-1)
  if (previous === undefined) return history
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] }
}

export function redo<T>(history: History<T>): History<T> {
  const [next, ...future] = history.future
  if (next === undefined) return history
  return { past: [...history.past, history.present], present: next, future }
}

/** Replaces the whole history (a discard, a restored version): nothing to undo into */
export const resetHistory = createHistory

export const canUndo = (history: History<unknown>) => history.past.length > 0
export const canRedo = (history: History<unknown>) => history.future.length > 0

/** Which shortcut a key press is: Ctrl/⌘+Z undo, Ctrl/⌘+Shift+Z or Ctrl+Y redo; null for anything else */
export function historyShortcut(event: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}): 'undo' | 'redo' | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null
  const key = event.key.toLowerCase()
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
  if (key === 'y' && !event.shiftKey) return 'redo'
  return null
}
