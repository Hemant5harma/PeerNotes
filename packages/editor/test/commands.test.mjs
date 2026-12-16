// New editor commands (src/commands.ts) run directly in Node. The commands are
// pure planners (text + selection in, changes + selection out), so text and
// selection are checked without a DOM, and "one undo step" is checked with a
// real Yjs UndoManager: the plan is applied as ONE transaction and one undo()
// must restore the original (mirroring y-codemirror's one-transaction-per-dispatch).

import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { planCommand, runFormatCommand, runTableOp, setImageSize } from '../src/commands.ts'
import { applyFormat } from '../src/format.ts'
import { applyImageSize } from '../src/live-preview.ts'
import { clamp } from '../src/image-size.ts'

/** Apply a plan's changes to `doc` (changes are in document order). */
function applyText(doc, plan) {
  let text = doc
  for (const c of [...plan.changes].sort((a, b) => b.from - a.from)) {
    text = text.slice(0, c.from) + c.insert + text.slice(c.to)
  }
  return text
}

/** Run a command against a Yjs doc, returning { text, selected, undone }. */
function run(doc, sel, name, arg) {
  const plan = planCommand(doc, sel, name, arg)
  assert.ok(plan, `plan for ${name}`)

  const text = applyText(doc, plan)
  const selected = text.slice(plan.selection.anchor, plan.selection.head)

  // Undo check: apply the same changes to a Y.Text as one transaction.
  const ydoc = new Y.Doc()
  const ytext = ydoc.getText('md')
  ytext.insert(0, doc)
  const undo = new Y.UndoManager(ytext)
  ydoc.transact(() => {
    for (const c of [...plan.changes].sort((a, b) => b.from - a.from)) {
      if (c.to > c.from) ytext.delete(c.from, c.to - c.from)
      if (c.insert.length) ytext.insert(c.from, c.insert)
    }
  })
  undo.undo()
  assert.equal(ytext.toString(), doc, `${name} undoes to the original in one step`)

  return { text, selected, plan }
}

const caret = (n) => ({ from: n, to: n })
const range = (a, b) => ({ from: a, to: b })

// --- indent -----------------------------------------------------------------
assert.equal(run('- a\n- b', range(0, 7), 'indent').text, '  - a\n  - b')
assert.equal(run('- item', caret(2), 'indent').text, '  - item')
{
  const r = run('- item', caret(2), 'indent')
  assert.equal(r.plan.selection.anchor, 4, 'caret stays on the word after indent')
  assert.equal(r.plan.selection.anchor, r.plan.selection.head)
}

// --- outdent ----------------------------------------------------------------
assert.equal(run('  - nested', caret(4), 'outdent').text, '- nested')
assert.equal(run('- item', caret(2), 'outdent').text, 'item', 'level 0 outdent strips the marker')
assert.equal(run('1. item', caret(3), 'outdent').text, 'item')
assert.equal(run('  - a\n  - b', range(0, 11), 'outdent').text, '- a\n- b')

// --- numbered ---------------------------------------------------------------
assert.equal(run('- a\n- b', range(0, 7), 'numbered').text, '1. a\n2. b', 'bullet -> numbered')
assert.equal(run('1. a\n2. b', range(0, 9), 'numbered').text, 'a\nb', 'numbered -> plain (toggle off)')
assert.equal(run('1. a\n- b', range(0, 9), 'numbered').text, '1. a\n2. b', 'mixed -> renumbered')
assert.equal(run('- [ ] todo', caret(8), 'numbered').text, '1. todo', 'task -> numbered')

// --- strike (reuses format.ts planFormat) -----------------------------------
assert.equal(run('gone', range(0, 4), 'strike').text, '~~gone~~')
assert.equal(run('~~gone~~', range(2, 6), 'strike').text, 'gone')

// --- highlight --------------------------------------------------------------
assert.equal(run('mark', range(0, 4), 'highlight').text, '==mark==')
assert.equal(run('==mark==', range(2, 6), 'highlight').text, 'mark')

// --- quote ------------------------------------------------------------------
assert.equal(run('\nnext', caret(0), 'quote').text, '> \nnext', 'quote formats a blank first line')
assert.equal(run('\nnext', caret(0), 'numbered').text, '1. \nnext', 'numbered list formats a blank first line')
assert.equal(run('quote', caret(0), 'quote').text, '> quote')
assert.equal(run('> quote', caret(2), 'quote').text, 'quote')
assert.equal(run('a\nb', range(0, 3), 'quote').text, '> a\n> b')

// --- divider ----------------------------------------------------------------
assert.equal(run('', caret(0), 'divider').text, '---\n')
assert.equal(
  run('hello', caret(5), 'divider').text,
  'hello\n\n---\n',
  'mid-line divider cannot become a setext heading'
)
{
  const r = run('hello\n', caret(6), 'divider')
  assert.equal(r.text, 'hello\n\n---\n', 'a rule under text is not a setext heading')
}

// --- date -------------------------------------------------------------------
{
  const r = run('', caret(0), 'date')
  assert.match(r.text, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(r.plan.selection.anchor, 10)
}

// --- table ------------------------------------------------------------------
{
  const r = run('', caret(0), 'table')
  assert.equal(r.text.split('\n').length, 4)
  assert.equal(r.text.slice(0, r.plan.selection.anchor), '| ')
}

// --- codeblock --------------------------------------------------------------
{
  const r = run('', caret(0), 'codeblock')
  assert.equal(r.text, '```\n\n```')
  assert.equal(r.plan.selection.anchor, 4)
}

// --- callout ----------------------------------------------------------------
assert.equal(run('', caret(0), 'callout').text, '> [!note] ')
assert.equal(run('hello', caret(5), 'callout').text, 'hello\n> [!note] ')

// --- linkNote ---------------------------------------------------------------
{
  const r = run('x', caret(1), 'linkNote')
  assert.equal(r.text, 'x[[', 'caret inserts [[')
  assert.equal(r.plan.selection.anchor, 3)
}
assert.equal(run('word', range(0, 4), 'linkNote').text, '[[', 'replaces the selection')

// --- insertText -------------------------------------------------------------
assert.equal(run('abc', range(1, 2), 'insertText', 'X').text, 'aXc', 'replaces the selection with arg')
assert.equal(run('abc', range(1, 2), 'insertText', undefined).text, 'ac', 'no arg deletes the selection')
assert.equal(run('abc', caret(3), 'insertText', '!').text, 'abc!', 'caret insert')

// --- unknown / view-only commands have no text plan -------------------------
assert.equal(planCommand('doc', caret(0), 'undo'), null)
assert.equal(planCommand('doc', caret(0), 'redo'), null)
assert.equal(planCommand('doc', caret(0), 'bold'), null, 'bold stays view-based')

// --- image size transactions -------------------------------------------------
const h64 = 'a'.repeat(64)
const imageDoc = `![name](attachment:${h64})`

function makeState(doc) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] })
  ensureSyntaxTree(state, state.doc.length, 5000)
  return state
}

function applySize(doc, pos, size, anchor) {
  const state = makeState(doc)
  const tr = applyImageSize(state, pos, size, anchor)
  if (!tr) return null
  return state.update(tr).state.doc.toString()
}

function applyAndUndo(doc, pos, size) {
  const state = makeState(doc)
  const tr = applyImageSize(state, pos, size)
  assert.ok(tr, 'applyImageSize produces a transaction')
  const ydoc = new Y.Doc()
  const ytext = ydoc.getText('md')
  ytext.insert(0, doc)
  const undo = new Y.UndoManager(ytext)
  // applyImageSize always returns a single change.
  const c = tr.changes
  const from = c.from
  const to = c.to
  const insert = c.insert
  ydoc.transact(() => {
    if (to > from) ytext.delete(from, to - from)
    if (typeof insert === 'string' && insert.length > 0) ytext.insert(from, insert)
  })
  const changed = ytext.toString()
  undo.undo()
  assert.equal(ytext.toString(), doc, 'one undo restores the original text')
  return changed
}

// Corner drag keeps ratio -> writes |W.
assert.equal(applyAndUndo(imageDoc, 2, { width: 400 }), `![name|400](attachment:${h64})`)

// Edge/box drag -> writes |WxH.
assert.equal(applyAndUndo(imageDoc, 2, { width: 400, height: 300 }), `![name|400x300](attachment:${h64})`)

// Reset removes the suffix.
assert.equal(applyAndUndo(`![name|400](attachment:${h64})`, 2, null), imageDoc)
assert.equal(applyAndUndo(`![name|400x300](attachment:${h64})`, 2, null), imageDoc)

// Non-size pipe is preserved and size appended.
assert.equal(applyAndUndo(`![a|b](attachment:${h64})`, 2, { width: 320 }), `![a|b|320](attachment:${h64})`)

// The transaction carries the resize userEvent.
{
  const tr = applyImageSize(makeState(imageDoc), 2, { width: 200 })
  assert.ok(tr)
  assert.equal(tr.userEvent, 'input.resize')
}

// Regression: a real drag passes the widget START (view.posAtDOM(wrap)), i.e.
// the Image node's `from`, often right after a previous line. That position
// must resolve to the image, not to the text that ends there.
{
  const doc = `Intro line\n\n![pic](attachment:${h64})\n\nAfter`
  const from = doc.indexOf('![pic')
  assert.equal(
    applySize(doc, from, { width: 200 }),
    doc.replace('![pic]', '![pic|200]'),
    'image start position resolves'
  )
  assert.equal(applySize(imageDoc, 0, { width: 200 }), `![name|200](attachment:${h64})`, 'doc-start image resolves')
  assert.equal(applySize('plain text only', 3, { width: 200 }), null, 'no image → no transaction')
}

// --- clamp helper -----------------------------------------------------------
assert.equal(clamp(10, 32, 1000), 32)
assert.equal(clamp(500, 32, 1000), 500)
assert.equal(clamp(2000, 32, 1000), 1000)

// Regression: adjacent images must not affect one another when the resize is
// anchored at the end of the first image or the start of the second.
{
  const h1 = 'a'.repeat(64)
  const h2 = 'b'.repeat(64)
  const doc = `![a](attachment:${h1})![b](attachment:${h2})`
  const firstEnd = doc.indexOf('![a]') + `![a](attachment:${h1})`.length
  const secondStart = doc.indexOf('![b]')
  assert.equal(
    applySize(doc, firstEnd, { width: 200 }, 'end'),
    `![a|200](attachment:${h1})![b](attachment:${h2})`,
    'end-anchored position of first image changes the first image only'
  )
  assert.equal(
    applySize(doc, secondStart, { width: 300 }, 'start'),
    `![a](attachment:${h1})![b|300](attachment:${h2})`,
    'start-anchored position of second image changes the second image only'
  )
}

{
  const first = `![first](attachment:${h64})`
  const second = `![second|200](attachment:${h64})`
  const doc = `${first}\n${second}\nAfter`
  const pos = doc.indexOf(second)
  const sel = { from: 0, to: 0 }
  const view = {
    state: makeState(doc),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  runFormatCommand(view, 'removeImage', h64, pos - 1)
  assert.equal(view.state.doc.toString(), doc, 'a stale offset removes nothing')
  runFormatCommand(view, 'removeImage', 'c'.repeat(64), pos)
  assert.equal(view.state.doc.toString(), doc, 'the attachment hash must still match')
  runFormatCommand(view, 'removeImage', h64, pos)
  assert.equal(view.state.doc.toString(), first + '\n\nAfter', 'only the selected image is removed')
  const literal = '~~~\n' + second + '\n~~~'
  view.state = makeState(literal)
  runFormatCommand(view, 'removeImage', h64, 4)
  assert.equal(view.state.doc.toString(), literal, 'a Markdown example is not an attachment widget')
  assert.equal(planCommand(doc, sel, 'removeImage', h64).changes.length, 2, 'desktop can still remove all occurrences')
}

// Regression: EditorState.readOnly only blocks typing, so commands must refuse
// to edit a read-only note themselves (viewers in a shared space).
{
  const doc = `- [ ] task\n\n![pic|200](attachment:${h64})\n\n| a | b |\n| - | - |\n| 1 | 2 |`
  const view = {
    state: EditorState.create({
      doc,
      selection: { anchor: 2 },
      extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(true)]
    }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  ensureSyntaxTree(view.state, view.state.doc.length, 5000)
  for (const name of ['bold', 'heading', 'checklist', 'indent', 'table', 'undo', 'insertText', 'tableAddRow']) {
    runFormatCommand(view, name, 'x')
    assert.equal(view.state.doc.toString(), doc, `${name} does not edit a read-only note`)
  }
  runFormatCommand(view, 'removeImage', h64, doc.indexOf('!['))
  applyFormat(view, 'bold')
  setImageSize(view, doc.indexOf('!['), null)
  assert.equal(runTableOp(view, 'addRow', doc.indexOf('| 1')), false)
  assert.equal(view.state.doc.toString(), doc, 'image, format and table ops do not edit a read-only note')
  runFormatCommand(view, 'scrollToLine', '3')
  assert.equal(view.state.selection.main.head, view.state.doc.line(3).from, 'scrolling still works')
}

// Regression: toolbar buttons use the same planner as Ctrl+B / Ctrl+I.
{
  const view = (doc, anchor, head = anchor) => ({
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage })] }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  })
  for (const [name, marker] of [
    ['heading', '# '],
    ['list', '- '],
    ['checklist', '- [ ] ']
  ]) {
    const blank = view('\nnext', 0)
    runFormatCommand(blank, name)
    assert.equal(blank.state.doc.toString(), marker + '\nnext', name + ' formats the blank first line')
  }
  const word = view('make this bold', 7)
  runFormatCommand(word, 'bold')
  assert.equal(word.state.doc.toString(), 'make **this** bold', 'caret in a word bolds the word')
  const bold = view('**bold**', 2, 6)
  runFormatCommand(bold, 'italic')
  assert.equal(bold.state.doc.toString(), '***bold***', 'italic on bold text adds italic, never strips bold')
  const code = view('a\nb', 0, 3)
  runFormatCommand(code, 'code')
  runFormatCommand(code, 'code')
  assert.equal(code.state.doc.toString(), 'a\nb', 'the code button removes the fences it added')
}

console.log('PASS commands.test.mjs')
