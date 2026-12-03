// Cursor context (src/context.ts) run directly in Node: pure EditorState + the
// Lezer markdown tree, no DOM, no CodeMirror view.

import assert from 'node:assert/strict'
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { computeContext } from '../src/context.ts'

const extensions = [markdown({ base: markdownLanguage })]
const cur = (pos) => EditorSelection.cursor(pos)
const range = (from, to) => EditorSelection.range(from, to)

function ctx(doc, selection) {
  const state = EditorState.create({ doc, selection, extensions })
  return computeContext(state, null)
}

// --- plain line -------------------------------------------------------------
assert.deepEqual(
  ctx('plain text', cur(0)),
  {
    hasSelection: false,
    list: null,
    listDepth: 0,
    heading: 0,
    inCode: false,
    canUndo: false,
    canRedo: false
  },
  'plain line'
)

// --- bullet -----------------------------------------------------------------
{
  const doc = '- item'
  const c = ctx(doc, cur(doc.indexOf('item')))
  assert.equal(c.list, 'bullet')
  assert.equal(c.listDepth, 1)
  assert.equal(c.heading, 0)
  assert.equal(c.inCode, false)
}

// --- nested bullet ----------------------------------------------------------
{
  const doc = '- a\n  - nested'
  const c = ctx(doc, cur(doc.indexOf('nested')))
  assert.equal(c.list, 'bullet')
  assert.equal(c.listDepth, 2)
}

// --- task -------------------------------------------------------------------
{
  const doc = '- [ ] task'
  const c = ctx(doc, cur(doc.indexOf('task')))
  assert.equal(c.list, 'task')
  assert.equal(c.listDepth, 1)
}

// --- task, caret on the checkbox marker still counts -------------------------
{
  const doc = '- [ ] task'
  const c = ctx(doc, cur(doc.indexOf('[')))
  assert.equal(c.list, 'task')
  assert.equal(c.listDepth, 1)
}

// --- ordered item -----------------------------------------------------------
{
  const doc = '1. item'
  const c = ctx(doc, cur(doc.indexOf('item')))
  assert.equal(c.list, 'ordered')
  assert.equal(c.listDepth, 1)
}

// --- heading 2 --------------------------------------------------------------
{
  const doc = '## Heading'
  const c = ctx(doc, cur(doc.indexOf('Heading')))
  assert.equal(c.heading, 2)
  assert.equal(c.list, null)
  assert.equal(c.listDepth, 0)
}

// --- heading 6 --------------------------------------------------------------
{
  const doc = '###### deep'
  const c = ctx(doc, cur(doc.indexOf('deep')))
  assert.equal(c.heading, 6)
}

// --- code fence -------------------------------------------------------------
{
  const doc = '```\ncode\n```'
  const c = ctx(doc, cur(doc.indexOf('code')))
  assert.equal(c.inCode, true)
  assert.equal(c.list, null)
}

// --- inline code ------------------------------------------------------------
{
  const doc = 'a `code` b'
  const c = ctx(doc, cur(doc.indexOf('code')))
  assert.equal(c.inCode, true)
}

// --- selection --------------------------------------------------------------
{
  const doc = 'hello world'
  const c = ctx(doc, range(0, 5))
  assert.equal(c.hasSelection, true)
  assert.equal(c.list, null)
}

// --- nested item: caret in the leading indentation still reports the list ----
{
  const doc = '- a\n  - nested'
  const c = ctx(doc, cur(doc.indexOf('  - nested')))
  assert.equal(c.list, 'bullet')
  assert.equal(c.listDepth, 2)
}

console.log('PASS context.test.mjs')
