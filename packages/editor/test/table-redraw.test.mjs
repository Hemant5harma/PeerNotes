// Regression test: adding a row or column while a cell had focus threw
// "Cannot read properties of undefined (reading 'dom')". The view removes the
// focused cell while it redraws the table, the browser fires focusout during that
// update, and the handler asked the view where the old table was (posAtDOM),
// which throws mid-update. currentTable must report "no table" instead.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { ySync } from 'y-codemirror.next'
import { Editor } from '../src/editor.ts'
import { planSetCell } from '../src/table-edit.ts'
import { readFileSync } from 'node:fs'
import { EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { bindTableChrome, currentTable, layoutTableOverlay, livePreview, MermaidWidget } from '../src/live-preview.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { chromeTheme, liveTheme } from '../src/live-preview-theme.ts'
import { fakeDocument, install, uninstall } from './fake-dom.mjs'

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

install()
try {
  const mobile = fakeDocument.createElement('div')
  mobile.className = 'pn-mobile-table'
  mobile.isConnected = true
  const tableEl = fakeDocument.createElement('table')
  const cells = [0, 48].map((offsetLeft) => ({
    offsetLeft,
    offsetWidth: 48,
    getBoundingClientRect: () => ({ width: 48 })
  }))
  Object.assign(tableEl, {
    isConnected: true,
    offsetLeft: 48,
    offsetTop: 96,
    offsetHeight: 96,
    rows: [{ cells }, { offsetTop: 48, offsetHeight: 48 }]
  })
  const overlay = fakeDocument.createElement('div')
  overlay.className = 'peernotes-table-overlay'
  mobile.appendChild(tableEl)
  mobile.appendChild(overlay)
  layoutTableOverlay(mobile)
  const [resize, column, secondResize, secondColumn, row] = overlay.children
  for (const grip of overlay.children) {
    assert.equal(grip.tagName, 'BUTTON', 'uses the native button role and tab stop')
    assert.equal(grip.type, 'button')
    assert.equal(grip.getAttribute('aria-haspopup'), 'menu')
    assert.equal(grip.style.width, '48px')
    assert.equal(grip.style.height, '48px')
  }
  assert.equal(resize.getAttribute('aria-label'), 'Resize column 1')
  assert.equal(resize.getAttribute('aria-keyshortcuts'), 'ArrowLeft ArrowRight')
  assert.equal(column.getAttribute('aria-label'), 'Column 1 options')
  assert.equal(row.getAttribute('aria-label'), 'Row 1 options')
  assert.equal(column.style.top, '0px')
  assert.equal(resize.style.top, '48px')
  assert.equal(row.style.left, '0px')
  assert.equal(row.style.top, '144px')
  assert.equal(secondColumn.style.left, '96px')
  assert.equal(secondResize.style.left, '96px')
  layoutTableOverlay(mobile)
  assert.equal(overlay.children[0], resize, 'layout preserves focus and pointer capture')

  const view = {
    ...settled,
    dispatch(spec) {
      this.state = this.state.update(spec).state
    }
  }
  bindTableChrome(mobile, view)
  mobile.listeners.keydown[0]({ target: resize, key: 'ArrowRight', preventDefault() {}, stopPropagation() {} })
  assert.deepEqual(currentTable(mobile, view).meta.widths, [56, 48])

  const savedWindow = globalThis.window
  globalThis.window = { innerWidth: 360, innerHeight: 800, addEventListener() {}, removeEventListener() {} }
  const createElement = fakeDocument.createElement
  fakeDocument.createElement = (tag) => {
    const el = createElement(tag)
    el.getBoundingClientRect = () => ({ width: 200, height: 300 })
    el.focus = () => {}
    el.remove = () => el.parentNode.removeChild(el)
    return el
  }
  try {
    view.dom = fakeDocument.createElement('div')
    view.scrollDOM = new EventTarget()
    let focusedGrip
    cells[0].getBoundingClientRect = () => ({ width: 56 })
    for (const grip of [row, column, resize]) {
      grip.getBoundingClientRect = () => ({ right: 48, bottom: 96 })
      grip.focus = () => {
        focusedGrip = grip
      }
    }
    for (const [grip, label] of [
      [row, 'Insert row above'],
      [column, 'Insert column left'],
      [resize, 'Widen column']
    ]) {
      mobile.listeners.click[0]({ target: grip, detail: 0 })
      const menu = view.dom.querySelector('.peernotes-table-menu')
      assert.equal(menu.getAttribute('role'), 'menu')
      assert.ok(menu.querySelectorAll('button').some((item) => item.textContent === label))
    }
    view.dom
      .querySelectorAll('button')
      .find((item) => item.textContent === 'Widen column')
      .listeners.click[0]()
    assert.deepEqual(currentTable(mobile, view).meta.widths, [64, 48])
    assert.equal(focusedGrip, resize, 'activating a resize menu item restores button focus')
  } finally {
    fakeDocument.createElement = createElement
    if (savedWindow === undefined) delete globalThis.window
    else globalThis.window = savedWindow
  }

  mobile.className = ''
  layoutTableOverlay(mobile)
  assert.deepEqual([resize.style.width, column.style.height, row.style.width], ['8px', '9px', '9px'])
  while (overlay.firstChild) overlay.removeChild(overlay.firstChild)
  layoutTableOverlay(mobile)
  assert.deepEqual(
    overlay.children.map((grip) => [
      grip.tagName,
      grip.className,
      grip.getAttribute('aria-label'),
      grip.getAttribute('aria-haspopup'),
      grip.title,
      grip.style.left,
      grip.style.top,
      grip.style.width,
      grip.style.height
    ]),
    [
      [
        'DIV',
        'peernotes-col-resize',
        null,
        null,
        'Drag to resize the column. Double-click to reset widths.',
        '92px',
        '96px',
        '8px',
        '96px'
      ],
      [
        'DIV',
        'peernotes-col-handle',
        null,
        null,
        'Drag to move the column. Click for options.',
        '60px',
        '85px',
        '24px',
        '9px'
      ],
      [
        'DIV',
        'peernotes-col-resize',
        null,
        null,
        'Drag to resize the column. Double-click to reset widths.',
        '136px',
        '96px',
        '8px',
        '96px'
      ],
      [
        'DIV',
        'peernotes-col-handle',
        null,
        null,
        'Drag to move the column. Click for options.',
        '108px',
        '85px',
        '24px',
        '9px'
      ],
      [
        'DIV',
        'peernotes-row-handle',
        null,
        null,
        'Drag to move the row. Click for options.',
        '36px',
        '156px',
        '9px',
        '24px'
      ]
    ],
    'desktop grips retain main’s inert markup, tooltips and geometry'
  )
} finally {
  uninstall()
}

const styles = EditorState.create({ extensions: [chromeTheme, liveTheme] })
  .facet(EditorView.styleModule)
  .flatMap((module) => module.rules)
  .join('\n')
for (const [kind, token] of [
  ['tip', 'success'],
  ['success', 'success'],
  ['warning', 'warning'],
  ['danger', 'danger'],
  ['question', 'accent']
]) {
  assert.match(styles, new RegExp(`\\.peernotes-callout-${kind}\\s*\\{[^}]*--co:\\s*var\\(--pn-${token},`))
}
assert.match(styles, /\.peernotes-checkbox-checked\s*\{[^}]*color:\s*var\(--pn-on-accent,/)
assert.match(styles, /\.peernotes-highlight\s*\{[^}]*background-color:\s*var\(--pn-warning-soft,/)
assert.doesNotMatch(styles, /#[0-9a-f]{3,8}\b|\brgba?\(/i)

const desktopStyles = EditorState.create({ extensions: [livePreview()] })
  .facet(EditorView.styleModule)
  .flatMap((module) => module.rules)
  .join('\n')
for (const [kind, color] of [
  ['note', 'var(--pn-accent, var(--accent, #0a84ff))'],
  ['info', 'var(--pn-accent, var(--accent, #0a84ff))'],
  ['tip', '#2da44e'],
  ['success', '#2da44e'],
  ['warning', '#d29922'],
  ['danger', '#f85149'],
  ['question', '#a371f7'],
  ['quote', 'var(--pn-muted, var(--text-tertiary, #888))']
]) {
  assert.ok(desktopStyles.includes(`.peernotes-callout-${kind} {--co: ${color};}`), kind)
}
assert.doesNotMatch(desktopStyles, /\.peernotes-col-resize:focus-visible/)

const mobileStyles = readFileSync(new URL('../src/mobile-editor.css', import.meta.url), 'utf8')
assert.match(
  mobileStyles,
  /\.pn-mobile-editor \.cm-editor \.peernotes-img-handle\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px;/
)
assert.match(mobileStyles, /\.peernotes-img-handle::before\s*\{[^}]*inset:\s*19px;/)
assert.match(
  mobileStyles,
  /\.pn-reading-task-target,\s*\.peernotes-checkbox-target\)\s*\{[^}]*padding:\s*14px calc\(28px - var\(--pn-task-start-padding\)\) 14px var\(--pn-task-start-padding\);[^}]*margin:\s*-14px/
)
assert.match(mobileStyles, /\.task-list-item-checkbox\s*\{[^}]*width:\s*20px;[^}]*height:\s*20px;/)
assert.match(mobileStyles, /\.peernotes-checkbox\s*\{[^}]*width:\s*20px;[^}]*height:\s*20px;/)

function bindEditorState(context, doc) {
  // Capture the real Editor's initial state before EditorView needs a browser.
  const create = EditorState.create
  const stop = new Error('Editor state captured')
  const stateCapture = context.mock.method(EditorState, 'create', (config) => {
    state = create(config)
    throw stop
  })
  let state
  try {
    assert.throws(
      () => new Editor({ parent: {}, doc }),
      (err) => err === stop
    )
  } finally {
    stateCapture.mock.restore()
  }
  const view = {
    get state() {
      return state
    },
    dispatch(spec) {
      const tr = state.update(spec)
      state = tr.state
      sync.update({ changes: tr.changes, docChanged: tr.docChanged, transactions: [tr] })
    }
  }
  const sync = ySync.create(view)
  context.after(() => {
    sync.destroy()
    doc.destroy()
  })
  return view
}

for (const load of ['before binding', 'after binding']) {
  test('Live cell edits preserve CRLF loaded ' + load, (context) => {
    const text = '<!-- table cols=80,90 full -->\r\n| A | B |\r\n| --- | --- |\r\n| x | y |'
    const local = new Y.Doc()
    const peer = new Y.Doc()
    context.after(() => peer.destroy())
    peer.getText('md').insert(0, text)
    const initialUpdate = Y.encodeStateAsUpdate(peer)
    if (load === 'before binding') Y.applyUpdate(local, initialUpdate)
    const view = bindEditorState(context, local)
    if (load === 'after binding') Y.applyUpdate(local, initialUpdate)
    const doc = view.state.doc.toString()
    const plan = planSetCell(doc, 0, 1, 0, 'EDIT')
    assert.ok(plan)
    view.dispatch({ changes: plan.changes })
    const expected = text.replace('| x |', '| EDIT |')
    assert.equal(local.getText('md').toString(), expected)
    assert.equal(view.state.doc.toString(), expected)
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(local, Y.encodeStateVector(peer)))
    assert.equal(peer.getText('md').toString(), expected)
  })
}

function editorDecorations(view) {
  const viewport = { from: 0, to: view.state.doc.length }
  const plugins = new Map()
  Object.assign(view, {
    dom: fakeDocument.createElement('div'),
    viewport,
    visibleRanges: [viewport],
    hasFocus: false,
    plugin(plugin) {
      if (!plugins.has(plugin)) plugins.set(plugin, plugin.create(view))
      return plugins.get(plugin)
    }
  })
  const ranges = []
  for (const source of view.state.facet(EditorView.decorations)) {
    const decorations = typeof source === 'function' ? source(view) : source
    decorations.between(0, viewport.to, (from, to, deco) => ranges.push({ from, to, deco }))
  }
  return ranges
}

test('a peer edit maps the active table cell caret and preserves a backward selection', (context) => {
  const markdown = 'abcdef | B\n--- | ---\nx | y'
  const peer = new Y.Doc()
  const local = new Y.Doc()
  context.after(() => peer.destroy())
  const text = peer.getText('md')
  text.insert(0, markdown)
  Y.applyUpdate(local, Y.encodeStateAsUpdate(peer))
  const view = bindEditorState(context, local)
  install()
  try {
    const widget = () => editorDecorations(view).find(({ deco }) => deco.spec.widget?.table).deco.spec.widget
    const cell = fakeDocument.createElement('th')
    const selection = {
      select: [3, 3],
      removeAllRanges() {},
      addRange(range) {
        this.select = [range.endOffset, range.endOffset]
      },
      setBaseAndExtent(anchor, anchorOffset, focus, focusOffset) {
        this.anchorNode = anchor
        this.focusNode = focus
        this.select = [anchorOffset, focusOffset]
      },
      get anchorOffset() {
        return this.select[0]
      },
      get focusOffset() {
        return this.select[1]
      }
    }
    const owner = {
      activeElement: cell,
      getSelection: () => selection,
      createRange: () => ({
        selectNodeContents: () => {},
        collapse() {
          this.endOffset = cell.textContent.length
        },
        setEnd(_node, offset) {
          this.endOffset = offset
        },
        toString() {
          return cell.textContent.slice(0, this.endOffset)
        }
      })
    }
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(cell), 'textContent')
    Object.defineProperty(cell, 'textContent', {
      get: () => descriptor.get.call(cell),
      set(value) {
        descriptor.set.call(cell, value)
        Object.defineProperty(cell, 'firstChild', {
          configurable: true,
          value: value ? { textContent: value, contains: () => false } : null
        })
      }
    })
    cell.ownerDocument = owner
    cell.contains = (node) => node === cell || node === cell.firstChild
    cell.textContent = 'abcdef'
    selection.anchorNode = selection.focusNode = cell.firstChild
    const wrap = fakeDocument.createElement('div')
    wrap.dataset.editable = 'true'
    const table = fakeDocument.createElement('table')
    table.appendChild(fakeDocument.createElement('colgroup'))
    table.rows = [
      { cells: [cell, fakeDocument.createElement('th')] },
      { cells: [fakeDocument.createElement('td'), fakeDocument.createElement('td')] }
    ]
    wrap.appendChild(table)

    const previous = widget()
    const start = markdown.indexOf('abcdef')
    peer.transact(() => {
      text.insert(start + 5, 'Z')
      text.insert(start, 'XY')
    })
    Y.applyUpdate(local, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(local)))
    const next = widget()
    assert.equal(next.updateDOM(wrap, view, previous), true)
    assert.equal(cell.textContent, 'XYabcdeZf')
    assert.deepEqual(selection.select, [5, 5])

    selection.select = [6, 3]
    const before = text.toString()
    text.delete(before.indexOf('XYabcdeZf') + 3, 1)
    Y.applyUpdate(local, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(local)))
    assert.equal(widget().updateDOM(wrap, view, next), true)
    assert.equal(cell.textContent, 'XYacdeZf')
    assert.deepEqual(selection.select, [5, 3])
  } finally {
    uninstall()
  }
})

test('CRLF line endings have no special-character markers', (context) => {
  const doc = new Y.Doc()
  const text = 'one\r\ntwo\u0007\r'
  doc.getText('md').insert(0, text)
  const before = Y.encodeStateVector(doc)
  const view = bindEditorState(context, doc)

  install()
  try {
    const markers = editorDecorations(view).filter(
      ({ from, deco }) => ['\r', '\u0007'].includes(text[from]) && deco.spec.widget
    )
    const visible = markers.filter(({ deco }) => deco.spec.widget.toDOM(view).classList.contains('cm-specialChar'))
    assert.deepEqual(
      visible.map(({ from }) => text[from]),
      ['\u0007']
    )
  } finally {
    uninstall()
  }
  assert.equal(doc.getText('md').toString(), text)
  assert.deepEqual(Y.encodeStateVector(doc), before)
})

const markdownLines = ['# Title', '', '- [ ] task', '', '**bold**', '', '```mermaid', 'graph TD', '  A-->B', '```']
const windowsMarkdown = markdownLines.join('\r\n') + '\r'

test('Live previews CRLF headings, tasks, bold text and Mermaid fences', (context) => {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, windowsMarkdown)
  const view = bindEditorState(context, doc)

  install()
  try {
    const ranges = editorDecorations(view)
    const hidden = ranges
      .filter(({ from, to, deco }) => from < to && !deco.spec.widget && !deco.spec.class)
      .map(({ from, to }) => windowsMarkdown.slice(from, to))
    assert.ok(hidden.includes('# '), 'heading marker is hidden')
    assert.ok(
      ranges.some(({ from, to, deco }) => from === 0 && to === 0 && deco.spec.class === 'peernotes-h1'),
      'heading is styled'
    )
    assert.equal(hidden.filter((text) => text === '**').length, 2)

    const checkbox = ranges.find(
      ({ from, to, deco }) => windowsMarkdown.slice(from, to) === '- [ ]' && deco.spec.widget
    )
    assert.ok(checkbox?.deco.spec.widget.toDOM(view).classList.contains('peernotes-checkbox'))
    const diagram = ranges.find(({ deco }) => deco.spec.widget instanceof MermaidWidget)
    assert.ok(diagram)
    assert.equal(windowsMarkdown.slice(diagram.from, diagram.to), '```mermaid\r\ngraph TD\r\n  A-->B\r\n```\r')
    assert.equal(diagram.deco.spec.widget.block.source, 'graph TD\n  A-->B')
  } finally {
    uninstall()
  }
})

test('Reading renders CRLF Markdown the same as LF Markdown', () => {
  const options = { mobileReading: true, editableTasks: true }
  assert.deepEqual(renderMarkdown(windowsMarkdown, options), renderMarkdown(markdownLines.join('\n'), options))
})

test('Enter continues a CRLF task with LF and leaves mixed-ending tables editable', (context) => {
  const text = '- [x] task\r\n\r\n| A | B |\r\n| --- | --- |\n| x | y |\r\n'
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  const view = bindEditorState(context, doc)
  const end = text.indexOf('\r')
  view.dispatch({ selection: { anchor: end } })
  assert.equal(runScopeHandlers(view, { key: 'Enter', keyCode: 13 }, 'editor'), true)

  const continued = text.replace('- [x] task', '- [x] task\n- [ ] ')
  assert.equal(doc.getText('md').toString(), continued)
  assert.equal(view.state.doc.toString(), continued)
  assert.equal(view.state.selection.main.head, end + '\n- [ ] '.length)

  const plan = planSetCell(continued, continued.indexOf('| A'), 1, 0, 'EDIT')
  assert.ok(plan)
  view.dispatch({ changes: plan.changes })
  assert.equal(doc.getText('md').toString(), continued.replace('| x |', '| EDIT |'))
})

console.log('table-redraw tests passed')
