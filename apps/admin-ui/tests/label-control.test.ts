// Settings rows (Settings → Marketing): every field is named by its row's label and described by its hint.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { labelControl } from '../src/lib/label-control'

const CONTROLS = ['input', 'select', 'textarea']
const html = (children: Parameters<typeof labelControl>[0], describedBy?: string) =>
  renderToStaticMarkup(h('div', null, labelControl(children, CONTROLS, 'f1', describedBy)))

test('a bare field gets the label’s id and the hint', () => {
  const out = html(h('input', { name: 'ga4' }), 'f1-hint')
  assert.match(out, /<input [^>]*id="f1"/)
  assert.match(out, /aria-describedby="f1-hint"/)
})

test('a field inside a wrapper (token field with a Remove button) is found; only the first field is labelled', () => {
  const out = html([
    h('div', { key: 'a', className: 'flex' }, h('select', null, h('option', null, 'A')), h('button', null, 'Remove')),
    h('textarea', { key: 'b' }),
  ])
  assert.match(out, /<select id="f1">/)
  assert.doesNotMatch(out, /<textarea id=/)
})

test('an id the caller set is kept, and rows without a field are left alone', () => {
  assert.match(html(h('input', { id: 'own' })), /<input id="own"\/>/)
  assert.equal(html(h('p', null, 'text')), '<div><p>text</p></div>')
})
