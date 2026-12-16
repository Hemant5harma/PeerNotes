// Cursor context (src/context.ts) run directly in Node: pure EditorState + the
// Lezer markdown tree, no DOM, no CodeMirror view.

import assert from 'node:assert/strict'
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { computeContext } from '../src/context.ts'

import { highlightSyntax } from '../src/live-preview-scan.ts'

const extensions = [markdown({ base: markdownLanguage, extensions: [highlightSyntax] })]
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
    formatting: { paragraph: true },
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
  assert.equal(ctx(doc, cur(0)).formatting.checklist, true, 'the task is active at its bullet marker')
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

const c = ctx('`x` prose', cur(5))
assert.equal(c.inCode, false, 'prose after leading inline code stays prose')
assert.equal(ctx('`x` prose', cur(3)).inCode, false, 'caret immediately after inline code stays prose')
assert.equal(ctx('    code', cur(6)).inCode, true, 'indented code is code')

for (const [source, word, mark] of [
  ['**bold** plain', 'bold', 'bold'],
  ['*italic* plain', 'italic', 'italic'],
  ['~~strike~~ plain', 'strike', 'strike'],
  ['==highlight== plain', 'highlight', 'highlight'],
  ['`code` plain', 'code', 'code'],
  ['[link](https://example.com) plain', 'link', 'link']
]) {
  const start = source.indexOf(word)
  assert.equal(ctx(source, cur(start)).formatting[mark], true, `${mark} at the caret`)
  assert.equal(
    ctx(source, range(start + word.length, start)).formatting[mark],
    true,
    `${mark} across the whole selection`
  )
  assert.equal(ctx(source, range(source.length, 0)).formatting[mark], 'mixed', `${mark} across a partial selection`)
}

assert.deepEqual(
  ctx('**a** plain **b**', range(2, 15)).formatting,
  { bold: 'mixed', paragraph: true },
  'matching marks at both edges do not hide unformatted text in the middle'
)
assert.deepEqual(
  ctx('**a *b* c**', range(2, 9)).formatting,
  { bold: true, italic: 'mixed', paragraph: true },
  'nested marks have independent coverage'
)
assert.deepEqual(
  ctx('## Top\n\nplain', range(0, 13)).formatting,
  { heading2: 'mixed', paragraph: 'mixed' },
  'heading and paragraph in one selection'
)
assert.deepEqual(
  ctx('- bullet\n- [ ] task', range(0, 19)).formatting,
  { bullet: 'mixed', checklist: 'mixed' },
  'bullet followed by task has both block types'
)
assert.deepEqual(ctx('> quote', cur(4)).formatting, { quote: true })
assert.deepEqual(ctx('    code', range(0, 8)).formatting, { codeblock: true })
assert.deepEqual(
  ctx('```\n**plain code**\n```', cur(7)).formatting,
  { codeblock: true },
  'fenced code does not activate inline marks'
)
assert.deepEqual(
  ctx('\\*escaped*', cur(4)).formatting,
  { paragraph: true },
  'escaped Markdown does not activate formatting'
)
assert.deepEqual(ctx('1. item\n2. next', range(0, 15)).formatting, { numbered: true })
assert.deepEqual(ctx('Title\n=====', cur(2)).formatting, { heading1: true })

console.log('PASS context.test.mjs')
