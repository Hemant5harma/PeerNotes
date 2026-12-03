// Regression test: adding a row or column while a cell had focus threw
// "Cannot read properties of undefined (reading 'dom')". The view removes the
// focused cell while it redraws the table, the browser fires focusout during that
// update, and the handler asked the view where the old table was (posAtDOM),
// which throws mid-update. currentTable must report "no table" instead.

import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { currentTable } from '../src/live-preview.ts'

const state = EditorState.create({ doc: '| Day | Place |\n| --- | --- |\n| Mon | Kyoto |\n' })
const wrap = { isConnected: true }

const redrawing = {
  state,
  posAtDOM() {
    throw new TypeError("Cannot read properties of undefined (reading 'dom')")
  }
}
assert.equal(currentTable(wrap, redrawing), null, 'a table being redrawn is reported as no table')

const settled = { state, posAtDOM: () => 0 }
const table = currentTable(wrap, settled)
assert.ok(table, 'a settled table is found')
assert.deepEqual(
  table.header.map((c) => c.text),
  ['Day', 'Place']
)
assert.equal(table.rows.length, 1)

assert.equal(currentTable({ isConnected: false }, settled), null, 'a removed widget is reported as no table')

console.log('table-redraw tests passed')
