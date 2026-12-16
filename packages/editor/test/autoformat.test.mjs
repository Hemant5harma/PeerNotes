// Automatic writing behaviour (src/autoformat.ts) run directly in Node.
//
// Covers the built-in Markdown commands, the shared list keymap, the automatic
// input rules and their Yjs undo history, and smart paste alongside list editing.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { EditorSelection, EditorState, Prec, Transaction } from '@codemirror/state'
import { EditorView, keymap, runScopeHandlers, ViewPlugin } from '@codemirror/view'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import { listEditing } from '../src/editor.ts'
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkup,
  markdown,
  markdownLanguage
} from '@codemirror/lang-markdown'
import * as Y from 'yjs'
import { autoformat, autoformatChange, autoformatLine } from '../src/autoformat.ts'
import { toggledTaskBox } from '../src/live-preview-plan.ts'
import { smartPaste } from '../src/paste.ts'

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
  assert.equal(undoOnce('[]', [c]), '[]')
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

function editingView(doc, selection) {
  const ydoc = new Y.Doc()
  const ytext = ydoc.getText('md')
  ytext.insert(0, doc)
  const undoManager = new Y.UndoManager(ytext)
  const collab = yCollab(ytext, null, { undoManager })
  const pasteExtensions = smartPaste(undoManager)
  const view = {
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        listEditing(),
        EditorState.lineSeparator.of('\n'),
        markdown({ base: markdownLanguage, pasteURLAsLink: false }),
        autoformat(undoManager),
        Prec.high(pasteExtensions),
        EditorState.allowMultipleSelections.of(true),
        keymap.of([...yUndoManagerKeymap, ...defaultKeymap, indentWithTab]),
        collab
      ]
    }),
    dispatch(spec, ...rest) {
      const tr = spec instanceof Transaction ? spec : view.state.update(spec, ...rest)
      view.state = tr.state
      const update = {
        transactions: [tr],
        docChanged: tr.docChanged,
        changes: tr.changes,
        selectionSet: tr.selection !== undefined
      }
      for (const plugin of plugins) plugin.update?.(update)
      for (const listener of view.state.facet(EditorView.updateListener)) listener(update)
    }
  }
  const plugins = collab.filter((extension) => extension instanceof ViewPlugin).map((plugin) => plugin.create(view))
  const press = (key) =>
    runScopeHandlers(
      view,
      {
        key: key.replace(/^Shift-/, ''),
        shiftKey: key.startsWith('Shift-'),
        preventDefault() {}
      },
      'editor'
    )
  const type = (text) => {
    const { from, to } = view.state.selection.main
    const insert = () => view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' })
    if (!view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, text, insert))) {
      view.dispatch(insert())
    }
  }
  const paste = (text) => {
    const event = { clipboardData: { getData: (type) => (type === 'text/plain' ? text : '') } }
    const handled = pasteExtensions.some((extension) => extension.domEventHandlers?.paste?.(event, view))
    if (!handled && text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' })
  }
  return {
    view,
    press,
    type,
    paste,
    undo: () => yUndoManagerKeymap[0].run(view),
    text: () => view.state.doc.toString(),
    heads: () => view.state.selection.ranges.map((range) => range.head),
    close() {
      for (const plugin of plugins) plugin.destroy?.()
      undoManager.destroy()
      ydoc.destroy()
    }
  }
}

function withEditor(t, doc, selection = caret(doc.length)) {
  const editor = editingView(doc, selection)
  t.after(() => editor.close())
  return editor
}

test('Enter outdents an empty nested item and then exits the list cleanly', (t) => {
  const editor = withEditor(t, '- one\n- two\n  - nested\n  - ')
  assert.ok(editor.press('Enter'))
  assert.equal(editor.text(), '- one\n- two\n  - nested\n- ')
  assert.equal(editor.heads()[0], editor.text().length)
  assert.ok(editor.press('Enter'))
  assert.equal(editor.text(), '- one\n- two\n  - nested\n')
  assert.equal(editor.heads()[0], editor.text().length)
})

test('Bare and bulleted task shortcuts keep the checked state', (t) => {
  for (const [trigger, marker] of [
    ['[]', '- [ ] '],
    ['- []', '- [ ] '],
    ['[x]', '- [x] '],
    ['- [X]', '- [x] ']
  ]) {
    const editor = withEditor(t, trigger)
    editor.type(' ')
    assert.equal(editor.text(), marker, trigger)
    assert.deepEqual(editor.heads(), [marker.length])
  }
})

test('Enter continues checked ordered and unordered tasks with unchecked boxes', (t) => {
  for (const [doc, marker] of [
    ['1. [x] done', '2. [ ] '],
    ['- [x] done', '- [ ] ']
  ]) {
    const editor = withEditor(t, doc)
    assert.ok(editor.press('Enter'))
    assert.equal(editor.text(), doc + '\n' + marker)
    assert.deepEqual(editor.heads(), [editor.text().length])
  }
})

test('Tab nests an ordered item at the parent content column and Shift-Tab reverses it', (t) => {
  const doc = '9. parent\n10. child'
  const editor = withEditor(t, doc)
  assert.ok(editor.press('Tab'))
  assert.equal(editor.text(), '9. parent\n   1. child')
  assert.deepEqual(editor.heads(), [editor.text().length])
  assert.ok(editor.press('Shift-Tab'))
  assert.equal(editor.text(), doc)
  assert.deepEqual(editor.heads(), [doc.length])
})

test('Tab indents a quoted list after the quote marker', (t) => {
  const doc = '> - a'
  const editor = withEditor(t, doc)
  assert.ok(editor.press('Tab'))
  assert.equal(editor.text(), '>   - a')
  assert.ok(editor.press('Shift-Tab'))
  assert.equal(editor.text(), doc)

  const nested = withEditor(t, '> > - a')
  assert.ok(nested.press('Tab'))
  assert.equal(nested.text(), '> >   - a')
  assert.ok(nested.press('Shift-Tab'))
  assert.equal(nested.text(), '> > - a')
})

test('Undo restores the literal autoformat trigger and caret in one step', (t) => {
  const editor = withEditor(t, '')
  editor.type('*')
  editor.type(' ')
  assert.equal(editor.text(), '- ')
  assert.ok(editor.undo())
  assert.equal(editor.text(), '* ')
  assert.deepEqual(editor.heads(), [2])
  assert.ok(editor.undo())
  assert.equal(editor.text(), '')

  const middle = withEditor(t, '*\nnext', caret(1))
  middle.type(' ')
  assert.equal(middle.text(), '- \nnext')
  assert.ok(middle.undo())
  assert.equal(middle.text(), '* \nnext')
  assert.deepEqual(middle.heads(), [2])
})

test('Immediate Backspace undoes autoformat, then resumes ordinary deletion', (t) => {
  const editor = withEditor(t, '*')
  editor.type(' ')
  assert.equal(editor.text(), '- ')
  assert.ok(editor.press('Backspace'))
  assert.equal(editor.text(), '* ')
  assert.deepEqual(editor.heads(), [2])
  assert.ok(editor.press('Backspace'))
  assert.equal(editor.text(), '')
})

test('Autoformat preserves every cursor when typing with multiple selections', (t) => {
  const editor = withEditor(t, '*\n*', EditorSelection.create([caret(1), caret(3)], 1))
  editor.type(' ')
  assert.ok(['* \n* ', '- \n- '].includes(editor.text()))
  assert.deepEqual(editor.heads(), [2, 5])
  assert.equal(editor.view.state.selection.mainIndex, 1)
})

test('Entering or deleting an item keeps a sequential ordered list numbered', (t) => {
  const doc = '8. a\n9. b\n10. c\n11. d'
  const editor = withEditor(t, doc, caret(9))
  assert.ok(editor.press('Enter'))
  assert.equal(editor.text(), '8. a\n9. b\n10. \n11. c\n12. d')
  assert.ok(editor.press('Enter'))
  assert.equal(editor.text(), '8. a\n9. b\n\n10. c\n11. d')

  const deletion = withEditor(t, doc, EditorSelection.range(5, 10))
  deletion.view.dispatch(deletion.view.state.replaceSelection(''), { userEvent: 'delete.selection' })
  assert.equal(deletion.text(), '8. a\n9. c\n10. d')

  const unmark = withEditor(t, '1. a\n2. \n3. c', caret(8))
  assert.ok(unmark.press('Backspace'))
  assert.equal(unmark.text(), '1. a\n   \n2. c')

  const pasted = withEditor(t, doc, caret(5))
  pasted.paste('9. new\n')
  assert.equal(pasted.text(), '8. a\n9. new\n10. b\n11. c\n12. d')

  const nested = withEditor(t, '8. a\n9. b\n   - nested\n10. c', caret(4))
  assert.ok(nested.press('Enter'))
  assert.equal(nested.text(), '8. a\n9. \n10. b\n    - nested\n11. c')
})

test('Ordered lists with repeated or custom numbers keep their existing markers', (t) => {
  const repeated = withEditor(t, '1. a\n1. b\n1. c', caret(4))
  assert.ok(repeated.press('Enter'))
  assert.equal(repeated.text(), '1. a\n1. \n1. b\n1. c')

  const deletion = withEditor(t, '1. a\n1. b\n1. c', EditorSelection.range(5, 10))
  deletion.view.dispatch(deletion.view.state.replaceSelection(''), { userEvent: 'delete.selection' })
  assert.equal(deletion.text(), '1. a\n1. c')

  const custom = withEditor(t, '1. a\n4. b\n5. c\n6. d', caret(9))
  assert.ok(custom.press('Enter'))
  assert.equal(custom.text(), '1. a\n4. b\n5. \n5. c\n6. d')

  const separate = '1. a\n2. b\n\nbreak\n\n1. c\n1. d'
  const joined = withEditor(t, separate, EditorSelection.range(9, separate.indexOf('\n1. c')))
  joined.view.dispatch(joined.view.state.replaceSelection(''), { userEvent: 'delete.selection' })
  assert.equal(joined.text(), '1. a\n2. b\n1. c\n1. d')
})

test('URL paste links selected text in one undo step and falls through for other clipboard text', (t) => {
  for (const url of ['https://example.com', '  https://example.com\n']) {
    const editor = withEditor(t, 'word', EditorSelection.range(0, 4))
    editor.paste(url)
    assert.equal(editor.text(), '[word](https://example.com)')
    assert.ok(editor.undo())
    assert.equal(editor.text(), 'word')
  }

  const caretPaste = withEditor(t, 'word')
  caretPaste.paste('https://example.com')
  assert.equal(caretPaste.text(), 'wordhttps://example.com')

  for (const plain of ['https://example.com and more', 'www.example.com', 'mailto:a@b.c', 'see https://example.com']) {
    const editor = withEditor(t, 'word', EditorSelection.range(0, 4))
    editor.paste(plain)
    assert.equal(editor.text(), plain)
  }

  const empty = withEditor(t, 'word', EditorSelection.range(0, 4))
  empty.paste('')
  assert.equal(empty.text(), 'word')
})

test('Undo reverses a paste and its list renumbering before undoing autoformat', (t) => {
  const doc = '*\n\n8. a\n9. b'
  const editor = withEditor(t, doc, caret(1))
  editor.type(' ')
  const formatted = '- \n\n8. a\n9. b'
  assert.equal(editor.text(), formatted)

  editor.view.dispatch({ selection: caret(formatted.indexOf('9.')) })
  editor.paste('9. new\n')
  assert.equal(editor.text(), '- \n\n8. a\n9. new\n10. b')
  assert.ok(editor.undo())
  assert.equal(editor.text(), formatted)
  assert.ok(editor.undo())
  assert.equal(editor.text(), '* \n\n8. a\n9. b')
})

test('Autoformat at either side of CR keeps CRLF and undo restores the literal typing', (t) => {
  const doc = '[]\r\nnext line'
  for (const pos of [2, 3]) {
    const editor = withEditor(t, doc, caret(pos))
    editor.type(' ')
    assert.equal(editor.text(), '- [ ] \r\nnext line')
    assert.deepEqual(editor.heads(), [6])
    assert.ok(editor.undo())
    assert.equal(editor.text(), doc.slice(0, pos) + ' ' + doc.slice(pos))
    assert.deepEqual(editor.heads(), [pos + 1])
  }
})

console.log('PASS autoformat.test.mjs')
