// Automatic writing behaviour (src/autoformat.ts) run directly in Node.
//
// Covers list continuation via markdown()'s built-in Enter/Backspace
// commands (insertNewlineContinueMarkup / deleteMarkupBackward), the input
// rules (every rule, the code exclusion, start-of-line gating, and undo), and
// the paste-URL-over-a-selection rule (selection + single-URL gating, undo).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkup,
  markdown,
  markdownLanguage
} from '@codemirror/lang-markdown'
import * as Y from 'yjs'
import { autoformatChange, autoformatLine, autoformatPasteChange } from '../src/autoformat.ts'
import { toggledTaskBox } from '../src/live-preview-plan.ts'

const md = [markdown({ base: markdownLanguage })]
const caret = (n) => EditorSelection.cursor(n)

function stateWith(doc, selection) {
  return EditorState.create({ doc, selection, extensions: md })
}

/** Run a StateCommand ({ state, dispatch }) against a doc, capturing the result. */
function runCommand(doc, selection, cmd) {
  let tx = null
  const ok = cmd({
    state: stateWith(doc, selection),
    dispatch: (tr) => {
      tx = tr
    }
  })
  return ok ? tx : null
}

/** Apply a plan's changes to `doc` (changes are in document order). */
function applyChanges(doc, changes) {
  let text = doc
  for (const c of [...changes].sort((a, b) => b.from - a.from)) {
    text = text.slice(0, c.from) + c.insert + text.slice(c.to)
  }
  return text
}

/** Apply `changes` to a Yjs doc as ONE transaction; assert one undo() restores it. */
function undoOnce(doc, changes) {
  const ydoc = new Y.Doc()
  const ytext = ydoc.getText('md')
  ytext.insert(0, doc)
  const undo = new Y.UndoManager(ytext)
  ydoc.transact(() => {
    for (const c of [...changes].sort((a, b) => b.from - a.from)) {
      if (c.to > c.from) ytext.delete(c.from, c.to - c.from)
      if (c.insert.length) ytext.insert(c.from, c.insert)
    }
  })
  undo.undo()
  return ytext.toString()
}

// --- list continuation: markdown()'s built-in Enter/Backspace commands -------
{
  const tx = runCommand('- a', caret(3), insertNewlineContinueMarkup)
  assert.ok(tx, 'Enter continues a bullet')
  assert.equal(tx.state.doc.toString(), '- a\n- ')
  assert.equal(tx.state.selection.main.head, 6, 'caret sits after the new marker')
}

{
  const tx = runCommand('- ', caret(2), insertNewlineContinueMarkup)
  assert.ok(tx, 'Enter on an empty bullet line')
  assert.equal(tx.state.doc.toString(), '', 'the marker is removed on an empty item')
}

{
  const tx = runCommand('1. a', caret(4), insertNewlineContinueMarkup)
  assert.ok(tx, 'Enter continues an ordered list')
  assert.equal(tx.state.doc.toString(), '1. a\n2. ', 'the numbering increments')
}

{
  const tx = runCommand('- [ ] a', caret(7), insertNewlineContinueMarkup)
  assert.ok(tx, 'Enter continues a task list')
  assert.equal(tx.state.doc.toString(), '- [ ] a\n- [ ] ', 'the new item is unchecked')
}

{
  const tx = runCommand('- ', caret(2), deleteMarkupBackward)
  assert.ok(tx, 'Backspace after a bullet marker')
  assert.equal(tx.state.doc.toString(), '', 'the marker is deleted in one step')
}

// --- input rules: the pure line mapping -------------------------------------
assert.equal(autoformatLine('[] '), '- [ ] ')
assert.equal(autoformatLine('[ ] '), '- [ ] ')
assert.equal(autoformatLine('* '), '- ')
assert.equal(autoformatLine('1) '), '1. ')
assert.equal(autoformatLine('[]'), null, 'without the trailing space it does not fire')
assert.equal(autoformatLine('*'), null)
assert.equal(autoformatLine('1)'), null)
assert.equal(autoformatLine('  * '), null, 'indented is not the start of a line')
assert.equal(autoformatLine('- '), null, 'already a bullet')
assert.equal(autoformatLine('1. '), null, 'already numbered')
assert.equal(autoformatLine('hello'), null)

// --- input rules: autoformatChange ------------------------------------------
function change(doc, pos, text) {
  return autoformatChange(EditorState.create({ doc, extensions: md }), pos, pos, text)
}

{
  const c = change('[]', 2, ' ')
  assert.deepEqual(c, { from: 0, to: 2, insert: '- [ ] ' })
  assert.equal(applyChanges('[]', [c]), '- [ ] ')
  assert.equal(undoOnce('[]', [c]), '[]', 'one undo restores the typed `[]`')
}
{
  const c = change('[ ]', 3, ' ')
  assert.deepEqual(c, { from: 0, to: 3, insert: '- [ ] ' })
  assert.equal(applyChanges('[ ]', [c]), '- [ ] ')
  assert.equal(undoOnce('[ ]', [c]), '[ ]')
}
{
  const c = change('*', 1, ' ')
  assert.deepEqual(c, { from: 0, to: 1, insert: '- ' })
  assert.equal(applyChanges('*', [c]), '- ')
  assert.equal(undoOnce('*', [c]), '*')
}
{
  const c = change('1)', 2, ' ')
  assert.deepEqual(c, { from: 0, to: 2, insert: '1. ' })
  assert.equal(applyChanges('1)', [c]), '1. ')
  assert.equal(undoOnce('1)', [c]), '1)')
}
{
  // A whole chunk typed at once (autocomplete / dictation) still matches.
  const c = change('', 0, '[] ')
  assert.deepEqual(c, { from: 0, to: 0, insert: '- [ ] ' })
  assert.equal(applyChanges('', [c]), '- [ ] ')
}
{
  // Not at the start of a line: content before the pattern.
  assert.equal(change('x[]', 3, ' '), null)
}
{
  // Content after the caret means the whole line is not the rule.
  const st = EditorState.create({ doc: '* x', extensions: md })
  assert.equal(autoformatChange(st, 1, 1, ' '), null, 'does not fire with text after the caret')
}
{
  // A selection being replaced (from != to) never fires.
  const st = EditorState.create({ doc: '[]', extensions: md })
  assert.equal(autoformatChange(st, 0, 2, ' '), null)
}

test('Autoformat preserves the CRLF line ending', () => {
  const doc = '[]\r\nnext line'
  const state = EditorState.create({ doc, extensions: [EditorState.lineSeparator.of('\n'), ...md] })
  for (const pos of [2, 3]) {
    const change = autoformatChange(state, pos, pos, ' ')
    assert.deepEqual(change, { from: 0, to: 2, insert: '- [ ] ' })
    assert.equal(applyChanges(doc, [change]), '- [ ] \r\nnext line')
  }
})

// --- input rules: never inside code -----------------------------------------
// A fenced code block is the case that matters: a line inside it can be exactly
// `[] `, so the code exclusion is what prevents the rewrite.
{
  const fence = '```\n[]\n```'
  const pos = fence.indexOf(']') + 1
  assert.equal(change(fence, pos, ' '), null, 'inside a fenced code block')
}
{
  // A fence left open (no closing ```) still counts as code.
  const open = '```\n[]'
  const pos = open.indexOf(']') + 1
  assert.equal(change(open, pos, ' '), null, 'inside an unclosed fenced code block')
}

// --- paste a URL over a selection -------------------------------------------
{
  const plan = autoformatPasteChange(0, 4, 'https://example.com')
  assert.deepEqual(plan, [
    { from: 0, to: 0, insert: '[' },
    { from: 4, to: 4, insert: '](https://example.com)' }
  ])
  assert.equal(applyChanges('word', plan), '[word](https://example.com)')
  assert.equal(undoOnce('word', plan), 'word', 'one undo restores the selection')
}
assert.equal(autoformatPasteChange(0, 0, 'https://example.com'), null, 'empty selection falls through')
assert.equal(autoformatPasteChange(0, 4, 'https://example.com and more'), null, 'not a single URL')
assert.equal(autoformatPasteChange(0, 4, 'www.example.com'), null, 'www. is not http(s)')
assert.equal(autoformatPasteChange(0, 4, 'mailto:a@b.c'), null)
assert.equal(autoformatPasteChange(0, 4, 'see https://example.com'), null)
assert.equal(autoformatPasteChange(0, 4, ''), null)
assert.deepEqual(
  autoformatPasteChange(0, 4, '  https://example.com\n'),
  autoformatPasteChange(0, 4, 'https://example.com'),
  'surrounding whitespace is trimmed'
)

// --- tap-to-tick: the CheckboxWidget toggles `[ ]` <-> `[x]` in ONE step -----
{
  const doc = '- [ ] a'
  const boxAt = doc.indexOf('[')
  const change = { from: boxAt, to: boxAt + 3, insert: toggledTaskBox('[ ]') }
  assert.equal(change.insert, '[x]')
  assert.equal(applyChanges(doc, [change]), '- [x] a')
  assert.equal(undoOnce(doc, [change]), '- [ ] a')
}
{
  const doc = '- [x] a'
  const boxAt = doc.indexOf('[')
  const change = { from: boxAt, to: boxAt + 3, insert: toggledTaskBox('[x]') }
  assert.equal(change.insert, '[ ]')
  assert.equal(applyChanges(doc, [change]), '- [ ] a')
}

console.log('PASS autoformat.test.mjs')
