import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PENDING_ID,
  STARTERS,
  initialState,
  interrupted,
  published,
  reduce,
  remaining,
  restored,
  send,
  versions,
  type BuilderEvent,
  type Credits,
  type Turn,
} from '../src/screens/builder/chat-model'

const credits = (builds = 0, edits = 0): Credits => ({ builds: { used: builds, limit: 5 }, edits: { used: edits, limit: 20 } })
const turn = (over: Partial<Turn> = {}): Turn => ({
  id: 't1',
  role: 'assistant',
  text: 'I built "Shop".',
  status: 'ok',
  kind: 'build',
  attachments: [],
  createdAt: '2026-12-24T04:00:00Z',
  canRestore: true,
  ...over,
})
const empty = () => initialState({ turns: [], credits: credits(), themeCopyId: null, unpublished: false })
const play = (events: BuilderEvent[], start = send(empty(), 'A sari shop')) => events.reduce(reduce, start)

test('an empty chat: not built yet, so the next message spends a build', () => {
  const s = empty()
  assert.equal(s.built, false)
  assert.deepEqual(remaining(s.credits, s.built), { left: 5, limit: 5, kind: 'build' })
})

test('after the A4 job built the preview, the chat counts the next message as an edit', () => {
  const s = initialState({ turns: [], credits: credits(1), themeCopyId: 'c1', unpublished: false, build: { status: 'succeeded' } })
  assert.equal(s.built, true)
  assert.equal(remaining(s.credits, s.built).kind, 'edit')
})

test('send shows the message at once and a pending answer with all steps pending', () => {
  const s = send(empty(), 'A sari shop', ['https://x/logo.png'])
  assert.equal(s.busy, true)
  assert.equal(s.messages.length, 2)
  assert.equal(s.messages[0]!.role, 'user')
  assert.deepEqual(s.messages[0]!.attachments, ['https://x/logo.png'])
  assert.equal(s.messages[1]!.id, PENDING_ID)
  assert.deepEqual(Object.values(s.messages[1]!.steps!), ['pending', 'pending', 'pending', 'pending'])
})

test('a full stream: server turn replaces the local one, steps advance, deltas build the reply, done settles it', () => {
  const user = turn({ id: 'u1', role: 'user', text: 'A sari shop', kind: null, canRestore: false })
  let s = play([{ type: 'turn', turn: user }, { type: 'step', step: 'read', state: 'active' }])
  assert.equal(s.messages[0]!.id, 'u1')
  assert.equal(s.messages[1]!.steps!.read, 'active')
  s = play([{ type: 'step', step: 'read', state: 'done' }, { type: 'step', step: 'design', state: 'active' }, { type: 'delta', text: 'I built ' }, { type: 'delta', text: '"Shop".' }], s)
  assert.equal(s.messages[1]!.text, 'I built "Shop".')
  assert.equal(s.messages[1]!.steps!.design, 'active')
  s = reduce(s, { type: 'done', turn: turn({ id: 'a1' }), credits: credits(1), themeCopyId: 'copy-1' })
  assert.equal(s.busy, false)
  assert.equal(s.built, true)
  assert.equal(s.themeCopyId, 'copy-1')
  assert.equal(s.reloadKey, 1, 'the preview reloads')
  assert.equal(s.unpublished, false, 'a build is published at once')
  assert.equal(s.messages[1]!.id, 'a1')
  assert.equal(s.messages[1]!.streaming, undefined)
  assert.equal(remaining(s.credits, s.built).kind, 'edit')
})

test('an edit leaves unpublished changes until Publish', () => {
  let s = play([{ type: 'done', turn: turn({ id: 'a2', kind: 'edit' }), credits: credits(1, 1), themeCopyId: 'copy-1' }])
  assert.equal(s.unpublished, true)
  s = published(s)
  assert.equal(s.unpublished, false)
  assert.equal(s.reloadKey, 2)
})

test('an error ends the pending answer as a failed message and updates credits; nothing reloads', () => {
  const s = play([{ type: 'error', code: 'limit', message: 'Daily limit used up', credits: credits(5) }])
  assert.equal(s.busy, false)
  const last = s.messages.at(-1)!
  assert.equal(last.status, 'failed')
  assert.equal(last.text, 'Daily limit used up')
  assert.notEqual(last.id, PENDING_ID, 'the next answer gets a fresh pending slot')
  assert.equal(s.reloadKey, 0)
  assert.equal(remaining(s.credits, s.built).left, 0)
})

test('a dropped connection ends the answer; nothing happens when not busy', () => {
  const s = interrupted(send(empty(), 'x'), 'Connection dropped')
  assert.equal(s.busy, false)
  assert.equal(s.messages.at(-1)!.status, 'failed')
  const idle = empty()
  assert.equal(interrupted(idle, 'x'), idle)
})

test('restore adds its step, reloads the preview and marks the draft unpublished; versions are newest first', () => {
  let s = initialState({ turns: [turn({ id: 'a1' }), turn({ id: 'a2', kind: 'edit', createdAt: '2026-12-24T05:00:00Z' })], credits: credits(1, 1), themeCopyId: 'c', unpublished: false })
  s = restored(s, turn({ id: 'r1', kind: null, text: 'Restored', createdAt: '2026-12-24T06:00:00Z' }))
  assert.equal(s.reloadKey, 1)
  assert.equal(s.unpublished, true)
  assert.deepEqual(versions(s.messages).map((m) => m.id), ['r1', 'a2', 'a1'])
})

test('unlimited plans show no count; starter prompts cover Bangla and English', () => {
  assert.equal(remaining({ builds: { used: 3, limit: null }, edits: { used: 0, limit: null } }, false).left, null)
  assert.ok(STARTERS.some((s) => /[\u0980-\u09FF]/.test(s.prompt)))
  assert.ok(STARTERS.some((s) => /^[A-Za-z]/.test(s.prompt)))
})

test('opened right after the public page: the order prompt shows with a running build, then the site appears', async () => {
  const { startFromPrompt, promptBuildFinished } = await import('../src/screens/builder/chat-model')
  let s = startFromPrompt(empty(), 'আমি শাড়ি বিক্রি করি', 'running')
  assert.equal(s.busy, true)
  assert.deepEqual(s.messages.map((m) => m.role), ['user', 'assistant'])
  assert.equal(s.messages[0]!.text, 'আমি শাড়ি বিক্রি করি')
  assert.equal(s.messages[1]!.steps!.design, 'active')
  s = promptBuildFinished(s, { status: 'succeeded', themeCopyId: 'c1', credits: credits(1) }, 'bn')
  assert.equal(s.busy, false)
  assert.equal(s.built, true)
  assert.equal(s.themeCopyId, 'c1')
  assert.equal(s.reloadKey, 1)
  assert.match(s.messages[1]!.text, /তৈরি হয়ে গেছে/)
  // a failed job says so and leaves the composer free
  const f = promptBuildFinished(startFromPrompt(empty(), 'x shop', 'queued'), { status: 'failed', themeCopyId: null, credits: credits() }, 'en')
  assert.equal(f.messages[1]!.status, 'failed')
  assert.equal(f.built, false)
  // an existing conversation or no prompt: nothing changes
  const withTurns = initialState({ turns: [turn()], credits: credits(1), themeCopyId: 'c', unpublished: false })
  assert.equal(startFromPrompt(withTurns, 'p', 'running'), withTurns)
  assert.equal(startFromPrompt(empty(), null, 'running').messages.length, 0)
})
