import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { ViewPlugin } from '@codemirror/view'
import { yCollab } from 'y-codemirror.next'
import * as Y from 'yjs'
import { Editor } from '../src/editor.ts'
import { findMarks, markTableCellMatches, NoteFind } from '../src/note-find.ts'
import { FakeElement } from './fake-dom.mjs'

function fixture(t, body, { readOnly = false, title, pane = new FakeElement('div'), reading = false } = {}) {
  const doc = new Y.Doc()
  const text = doc.getText('md')
  text.insert(0, body)
  const undo = new Y.UndoManager(text)
  const collab = yCollab(text, null, { undoManager: undo })
  const plugins = new Map()
  const view = {
    state: EditorState.create({
      doc: body,
      extensions: [EditorState.lineSeparator.of('\n'), findMarks, collab, EditorState.readOnly.of(readOnly)]
    }),
    plugin(key) {
      return plugins.get(key) ?? null
    },
    dispatch(spec) {
      const tr = this.state.update(spec)
      this.state = tr.state
      const update = {
        view: this,
        startState: tr.startState,
        state: tr.state,
        changes: tr.changes,
        transactions: [tr],
        docChanged: tr.docChanged,
        selectionSet: Boolean(tr.selection)
      }
      for (const plugin of plugins.values()) plugin.update?.(update)
    }
  }
  for (const extension of collab.flat(Infinity)) {
    if (extension instanceof ViewPlugin) plugins.set(extension, extension.create(view))
  }
  t.after(() => {
    for (const plugin of plugins.values()) plugin.destroy?.()
    undo.destroy()
    doc.destroy()
  })
  const reports = []
  const find = new NoteFind(
    view,
    pane,
    () => reading,
    (result) => reports.push(result),
    () => title,
    undo
  )
  return { find, text, undo, view, reports }
}

test('Mode switches restore the note position before revealing an active find match', () => {
  const calls = []
  const frames = []
  const editor = Object.assign(Object.create(Editor.prototype), {
    mode: 'live',
    mobile: true,
    positionRestore: 0,
    parent: { classList: { toggle() {} } },
    getPosition: () => ({ line: 2, anchor: 0, head: 0 }),
    enterReading() {},
    exitReading() {},
    liveOptions: () => ({}),
    modeCompartment: { reconfigure() {} },
    updateTypographyExtensions() {},
    view: {
      state: EditorState.create({ doc: 'first\nsecond' }),
      dom: { ownerDocument: { defaultView: { requestAnimationFrame: (callback) => frames.push(callback) } } },
      dispatch(transaction) {
        if (transaction.selection) calls.push('restore selection')
      }
    },
    scrollReadingToLine: (line) => calls.push('restore line ' + line),
    noteFind: { refresh: (reveal) => calls.push(reveal ? 'reveal match' : 'refresh matches') }
  })

  editor.setMode('reading')
  assert.deepEqual(calls, ['restore selection'])
  frames.shift()()
  assert.deepEqual(calls, ['restore selection', 'restore line 2', 'reveal match'])

  calls.length = 0
  editor.setMode('source')
  assert.deepEqual(calls, ['restore selection', 'reveal match'])
})

test('Find includes and focuses title matches before body matches', (t) => {
  const title = new FakeElement('input')
  title.scrollIntoView = () => {}
  let focused = false
  let selected
  title.focus = () => {
    focused = true
  }
  title.setSelectionRange = (from, to) => {
    selected = [from, to]
  }
  const { find, reports, view } = fixture(t, 'ferry', { title })
  find.search('ferry', 'none', {}, 'The Ferry')
  assert.deepEqual(reports.at(-1), { count: 2, index: 1, inTitle: true, bodyCount: 1 })
  assert.equal(view.state.field(findMarks).size, 1)
  assert.equal(focused, false)
  find.search('ferry', 'next', {}, 'The Ferry')
  assert.deepEqual(reports.at(-1), { count: 2, index: 2, bodyCount: 1 })
  find.search('ferry', 'prev', {}, 'The Ferry')
  assert.equal(focused, true)
  assert.deepEqual(selected, [4, 9])
  find.close(true)
  assert.equal(title.classList.contains('pn-find-match'), false)
})

test('Replace all expands regex groups and undoes separately from nearby typing', (t) => {
  const { find, text, undo, view, reports } = fixture(t, 'Alpha   Beta; Alpha Beta')
  view.dispatch({ changes: { from: 0, insert: 'Before: ' } })
  find.search('(Alpha) +(Beta)', 'none', { regex: true })
  assert.deepEqual(reports.at(-1), { count: 2, index: 1 })
  find.replace('$2 $1', true)
  assert.equal(text.toString(), 'Before: Beta Alpha; Beta Alpha')
  view.dispatch({ changes: { from: view.state.doc.length, insert: '.' } })
  undo.undo()
  assert.equal(text.toString(), 'Before: Beta Alpha; Beta Alpha')
  undo.undo()
  assert.equal(text.toString(), 'Before: Alpha   Beta; Alpha Beta')
  undo.undo()
  assert.equal(text.toString(), 'Alpha   Beta; Alpha Beta')
})

test('Reading highlights rendered fragments across whitespace and blocks replacement', async (t) => {
  globalThis.NodeFilter = { SHOW_TEXT: 4 }
  t.after(() => delete globalThis.NodeFilter)
  const pane = new FakeElement('div')
  const paragraph = pane.appendChild(new FakeElement('p'))
  const emphasis = new FakeElement('strong')
  const block = (selector) => (selector.startsWith('p,li,') ? paragraph : null)
  paragraph.closest = emphasis.closest = block
  paragraph.normalize = emphasis.normalize = () => {}

  const renderedText = (value) => {
    const node = new FakeElement('#text')
    node.textContent = value
    Object.defineProperties(node, {
      data: { get: () => node.textContent },
      length: { get: () => node.textContent.length }
    })
    node.splitText = (offset) => {
      const parent = node.parentNode
      const tail = renderedText(node.data.slice(offset))
      node.textContent = node.data.slice(0, offset)
      tail.parentNode = parent
      parent.childNodes.splice(parent.childNodes.indexOf(node) + 1, 0, tail)
      return tail
    }
    return node
  }

  paragraph.appendChild(renderedText('Alpha   '))
  paragraph.appendChild(emphasis)
  emphasis.appendChild(renderedText('Beta'))
  function* walk(element) {
    if (element.tagName === '#TEXT') yield element
    for (const child of element.childNodes) yield* walk(child)
  }
  pane.ownerDocument = {
    createTreeWalker: (root) => {
      const entries = walk(root)
      return { nextNode: () => entries.next().value }
    },
    createElement: (tag) => {
      const el = new FakeElement(tag)
      el.scrollIntoView = () => {}
      return el
    }
  }
  const { find, text, reports } = fixture(t, 'Alpha   **Beta**', { pane, reading: true })
  find.search('Alpha Beta', 'none')
  assert.deepEqual(reports.at(-1), { count: 1, index: 1 })
  assert.equal(paragraph.querySelector('.pn-find-current').textContent, 'Alpha   ')
  assert.equal(emphasis.querySelector('.pn-find-current').textContent, 'Beta')
  find.replace('Gamma', true)
  assert.equal(text.toString(), 'Alpha   **Beta**')
  find.close()
  assert.equal(paragraph.querySelector('.pn-find-match'), null)
  assert.equal(paragraph.textContent, 'Alpha   Beta')

  await t.test('Live table Find marks the active occurrence within formatted cell text', () => {
    const cell = new FakeElement('td')
    cell.ownerDocument = pane.ownerDocument
    const strong = cell.appendChild(new FakeElement('strong'))
    strong.appendChild(renderedText('needle'))
    cell.appendChild(renderedText(' and needle'))
    markTableCellMatches(cell, '**needle** and needle', [
      { from: 2, to: 8, active: false },
      { from: 15, to: 21, active: true }
    ])
    assert.equal(strong.querySelector('.pn-find-match').textContent, 'needle')
    assert.equal(strong.querySelector('.pn-find-current'), null)
    assert.equal(cell.querySelector('.pn-find-current').textContent, 'needle')
    assert.equal(cell.classList.contains('pn-find-match'), false)
  })
})

test('Replace all accepts zero-width regex anchors and preserves CRLF', (t) => {
  const { find, text, reports } = fixture(t, 'One\r\nTwo\nThree')
  find.search('^', 'none', { regex: true })
  assert.deepEqual(reports.at(-1), { count: 3, index: 1 })
  find.replace('> ', true)
  assert.equal(text.toString(), '> One\r\n> Two\n> Three')
})

test('Replace edits a single source match and advances, while read-only find blocks edits', (t) => {
  const { find, text, reports } = fixture(t, 'Alpha   Beta; Alpha Beta; Alpha Beta')
  find.search('Alpha Beta', 'none')
  find.replace('Gamma', false)
  assert.equal(text.toString(), 'Gamma; Alpha Beta; Alpha Beta')
  assert.deepEqual(reports.at(-1), { count: 2, index: 1 })
  const locked = fixture(t, 'Alpha Beta', { readOnly: true })
  locked.find.search('Alpha Beta', 'none')
  locked.find.replace('Gamma', true)
  assert.equal(locked.text.toString(), 'Alpha Beta')
})
