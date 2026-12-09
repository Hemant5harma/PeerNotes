// Regression test: adding a row or column while a cell had focus threw
// "Cannot read properties of undefined (reading 'dom')". The view removes the
// focused cell while it redraws the table, the browser fires focusout during that
// update, and the handler asked the view where the old table was (posAtDOM),
// which throws mid-update. currentTable must report "no table" instead.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { yCollab, ySync, ySyncFacet } from 'y-codemirror.next'
import { Editor } from '../src/editor.ts'
import { planSetCell } from '../src/table-edit.ts'
import { readFileSync } from 'node:fs'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { bindTableChrome, currentTable, layoutTableOverlay, livePreview, MermaidWidget } from '../src/live-preview.ts'
import { findMarks, NoteFind } from '../src/note-find.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { chromeTheme, liveTheme } from '../src/live-preview-theme.ts'
import { FakeElement, fakeDocument, install, uninstall } from './fake-dom.mjs'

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
  assert.deepEqual(
    overlay.children.map((grip) => [grip.tagName, grip.getAttribute('aria-label'), grip.getAttribute('aria-haspopup')]),
    [
      ['BUTTON', 'Resize column 1', 'menu'],
      ['BUTTON', 'Column 1 options', 'menu'],
      ['BUTTON', 'Resize column 2', 'menu'],
      ['BUTTON', 'Column 2 options', 'menu'],
      ['BUTTON', 'Row 1 options', 'menu']
    ],
    'desktop grips preserve compact geometry and are accessible as native buttons'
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
assert.match(desktopStyles, /\.peernotes-col-resize:focus-visible/)

const mobileStyles = readFileSync(new URL('../src/mobile-editor.css', import.meta.url), 'utf8')
assert.match(
  mobileStyles,
  /\.pn-mobile-editor \.cm-editor \.peernotes-img-handle\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px;/
)
assert.match(mobileStyles, /\.peernotes-img-handle::before\s*\{[^}]*inset:\s*19px;/)
assert.match(
  mobileStyles,
  /\.pn-reading-task-target,\s*\.peernotes-checkbox-target\)\s*\{[^}]*padding:\s*13px calc\(26px - var\(--pn-task-start-padding\)\) 13px var\(--pn-task-start-padding\);[^}]*margin:\s*-13px/
)
assert.match(mobileStyles, /\.task-list-item-checkbox\s*\{[^}]*width:\s*22px;[^}]*height:\s*22px;/)
assert.match(mobileStyles, /\.peernotes-checkbox\s*\{[^}]*width:\s*22px;[^}]*height:\s*22px;/)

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

test('mobile Live opens attachments in a quoted table and still tracks horizontal overflow', (context) => {
  const hash = 'b'.repeat(64)
  const doc = ['> | File |', '> | --- |', `> | [Report](attachment:${hash}) |`].join('\n')
  const view = { state: EditorState.create({ doc, extensions: [livePreview({ mobile: true })] }) }
  const { deco } = editorDecorations(view).find(({ deco }) => deco.spec.widget?.table)
  const widget = deco.spec.widget
  assert.equal(widget.table.editable, false)
  install()
  const previousFrame = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = () => 0
  const previousElement = globalThis.Element
  globalThis.Element = FakeElement
  context.after(() => {
    globalThis.Element = previousElement
    if (previousFrame) globalThis.requestAnimationFrame = previousFrame
    else delete globalThis.requestAnimationFrame
    uninstall()
  })
  const host = fakeDocument.createElement('div')
  host.className = 'pn-mobile-editor'
  host.appendChild(view.dom)
  const wrap = widget.toDOM(view)
  context.after(() => widget.destroy(wrap))
  const scroll = wrap.querySelector('.pn-table-scroll')
  Object.assign(scroll, { scrollLeft: 20, clientWidth: 200, scrollWidth: 250 })
  scroll.listeners.scroll[0]()
  assert.ok(wrap.classList.contains('pn-table-scroll-left'))
  assert.ok(wrap.classList.contains('pn-table-scroll-right'))

  const cell = wrap.querySelector('td')
  assert.match(cell.innerHTML, new RegExp(`<a href="attachment:${hash}"[^>]*>Report</a>`))
  const anchor = fakeDocument.createElement('a')
  anchor.setAttribute('href', `attachment:${hash}`)
  cell.appendChild(anchor)
  const events = []
  anchor.dispatchEvent = (event) => events.push(event)
  const tap = { target: anchor, preventDefault() {} }
  for (const click of wrap.listeners.click) click(tap)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'peernotes:open-attachment')
  assert.deepEqual(events[0].detail, { hash })
})

test('mobile Live tables scope controls to the active cell and scroll it into view', (context) => {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, '| Day | Place |\n| --- | --- |\n| Mon | Kyoto |\n')
  const view = bindEditorState(context, doc)
  install()
  const savedElement = globalThis.Element
  globalThis.Element = FakeElement
  const { deco } = editorDecorations(view).find(({ deco }) => deco.spec.widget?.table)
  const host = fakeDocument.createElement('div')
  host.className = 'pn-mobile-editor'
  fakeDocument.body.appendChild(host)
  host.appendChild(view.dom)
  view.posAtDOM = () => 0
  view.scrollDOM = new EventTarget()

  const viewport = new EventTarget()
  const window = Object.assign(new EventTarget(), { innerWidth: 375, innerHeight: 700, visualViewport: viewport })
  globalThis.window = window
  globalThis.requestAnimationFrame = () => 0
  let wrap
  context.after(() => {
    if (wrap) deco.spec.widget.destroy(wrap)
    host.remove()
    delete fakeDocument.activeElement
    delete globalThis.window
    delete globalThis.requestAnimationFrame
    globalThis.Element = savedElement
    uninstall()
  })
  wrap = deco.spec.widget.toDOM(view)
  view.dom.appendChild(wrap)
  const scroll = wrap.querySelector('.pn-table-scroll')
  const button = wrap.querySelector('.peernotes-table-action')
  const table = wrap.querySelector('table')
  const actions = wrap.querySelector('.peernotes-table-actions')
  assert.ok(scroll, 'the table has a dedicated horizontal scroller')
  assert.equal(table.parentElement, scroll)
  assert.equal(wrap.querySelector('.peernotes-table-overlay').parentElement, scroll)
  assert.equal(actions.children.length, 1)
  assert.equal(button.textContent, '⋯')
  assert.equal(button.getAttribute('aria-label'), 'Table options')
  assert.equal(button.getAttribute('aria-haspopup'), 'menu')
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.equal(wrap.classList.contains('pn-table-active'), false)

  const fire = (el, type, event) => {
    for (const fn of el.listeners[type] ?? []) fn(event)
  }
  const cell = table.rows[1].cells[1]
  Object.assign(scroll, { clientLeft: 0, clientWidth: 300, scrollLeft: 0, scrollWidth: 470 })
  scroll.getBoundingClientRect = () => ({ left: 0, right: 300 })
  cell.getBoundingClientRect = () => ({ left: 340 - scroll.scrollLeft, right: 470 - scroll.scrollLeft })
  fire(scroll, 'scroll')
  assert.equal(wrap.classList.contains('pn-table-scroll-right'), true)
  assert.equal(wrap.classList.contains('pn-table-scroll-left'), false)

  cell.textContent = 'Kyoto'
  cell.focus()
  fire(wrap, 'focusin', { target: cell })
  assert.equal(wrap.classList.contains('pn-table-active'), true)
  assert.equal(scroll.scrollLeft, 170)
  fire(scroll, 'scroll')
  assert.equal(wrap.classList.contains('pn-table-scroll-left'), true)
  assert.equal(wrap.classList.contains('pn-table-scroll-right'), false)

  scroll.scrollLeft = 30
  viewport.dispatchEvent(new Event('resize'))
  assert.equal(scroll.scrollLeft, 170, 'keyboard resize reveals the cell again')

  fire(wrap, 'click', { target: button, detail: 1 })
  const menu = view.dom.querySelector('.peernotes-table-menu')
  assert.equal(menu.getAttribute('role'), 'menu')
  assert.match(menu.getAttribute('aria-label'), /row 2, column 2/i)
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(fakeDocument.activeElement, menu.querySelector('button'))
  button.getBoundingClientRect = () => ({ left: 24, bottom: 120 })
  view.scrollDOM.dispatchEvent(new Event('scroll'))
  assert.equal(button.getAttribute('aria-expanded'), 'true', 'keyboard dismissal can scroll the editor')
  assert.equal(menu.style.left, '24px')
  assert.equal(menu.style.top, '120px')
  fire(wrap, 'focusout', { target: cell, relatedTarget: fakeDocument.activeElement })
  assert.equal(wrap.classList.contains('pn-table-active'), true)
  const items = menu.querySelectorAll('button')
  assert.ok(items.some(({ textContent }) => textContent === 'Insert row below'))
  assert.ok(items.some(({ textContent }) => textContent === 'Insert column right'))
  assert.ok(items.some(({ textContent }) => textContent === 'Full width'))
  const removeMenu = menu.remove.bind(menu)
  menu.remove = () => {
    removeMenu()
    fire(menu, 'focusout', { relatedTarget: null })
  }
  fire(wrap, 'click', { target: button, detail: 1 })
  assert.equal(fakeDocument.activeElement, button)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.equal(wrap.classList.contains('pn-table-active'), true, 'dismissing the menu restores the trigger')

  cell.focus()
  fire(wrap, 'focusin', { target: cell })
  let shortcutHandled = false
  fire(wrap, 'keydown', {
    target: cell,
    key: 'ArrowDown',
    altKey: true,
    preventDefault() {
      shortcutHandled = true
    },
    stopPropagation() {}
  })
  assert.equal(shortcutHandled, true)
  const keyboardMenu = view.dom.querySelector('.peernotes-table-menu')
  assert.ok(keyboardMenu)
  fire(wrap, 'focusout', { target: cell, relatedTarget: fakeDocument.activeElement })
  fire(keyboardMenu, 'focusout', { relatedTarget: view.dom })
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.equal(view.dom.querySelector('.peernotes-table-menu'), null)
  assert.equal(wrap.classList.contains('pn-table-active'), false, 'moving focus outside hides the controls')

  cell.focus()
  fire(wrap, 'focusin', { target: cell })
  fire(wrap, 'focusout', { target: cell, relatedTarget: view.dom })
  assert.equal(wrap.classList.contains('pn-table-active'), false, 'moving the caret to the note hides the controls')
  scroll.scrollLeft = 30
  viewport.dispatchEvent(new Event('resize'))
  assert.equal(scroll.scrollLeft, 30, 'an inactive table stays where the user scrolled it')

  host.className = ''
  const desktop = deco.spec.widget.toDOM(view)
  assert.equal(desktop.querySelector('table').parentElement, desktop)
  assert.deepEqual(
    desktop
      .querySelector('.peernotes-table-actions')
      .children.filter((btn) => !btn.hidden)
      .map((btn) => btn.textContent),
    ['+ Row', '+ Column', 'Full width']
  )
  deco.spec.widget.destroy(desktop)
})

test('mobile Live and Reading tables use bounded wrapping and independent overflow', () => {
  assert.match(
    mobileStyles,
    /\.pn-mobile-editor \.pn-table-scroll\s*\{[^}]*overflow-x:\s*auto;[^}]*overscroll-behavior-x:\s*contain;/
  )
  assert.match(
    mobileStyles,
    /:is\(\.peernotes-table, \.pn-table-scroll table\) :is\(th, td\)\s*\{[^}]*min-width:\s*max\(48px, 6ch\);[^}]*max-width:\s*24ch;[^}]*word-break:\s*normal;[^}]*overflow-wrap:\s*anywhere;/
  )
  assert.match(mobileStyles, /\.peernotes-reading \.pn-table-scroll table\s*\{[^}]*min-width:\s*max-content;/)
  assert.match(mobileStyles, /\.pn-table-active[^}]*\{[^}]*display:/)
  assert.match(
    mobileStyles,
    /\.peernotes-table-action, \.peernotes-table-menu-item\)\s*\{[^}]*min-height:\s*48px;[^}]*min-width:\s*48px;/
  )
})

console.log('table-redraw tests passed')

function tableFixture(text, { mobile = false, undoManager, extensions = [] } = {}) {
  install()
  const savedWindow = globalThis.window
  const savedFrame = globalThis.requestAnimationFrame
  const savedElement = globalThis.Element
  globalThis.Element = FakeElement
  globalThis.window = Object.assign(new EventTarget(), { innerWidth: 360, innerHeight: 800 })
  globalThis.requestAnimationFrame = () => 0
  const root = fakeDocument.createElement('div')
  root.className = mobile ? 'pn-mobile-editor' : ''
  root.isConnected = true
  const dom = root.appendChild(fakeDocument.createElement('div'))
  const contentDOM = dom.appendChild(fakeDocument.createElement('div'))
  const wraps = new Map()
  let sync
  const view = {
    dom,
    contentDOM,
    scrollDOM: new EventTarget(),
    state: EditorState.create({ doc: text, extensions: [livePreview({ mobile, undoManager }), ...extensions] }),
    dispatch(spec) {
      const tr = this.state.update(spec)
      this.state = tr.state
      if (tr.docChanged) this.changes.push(tr)
      if (sync) sync.update({ changes: tr.changes, docChanged: tr.docChanged, transactions: [tr] })
      draw()
    },
    changes: [],
    requestMeasure({ read, write }) {
      write(read(view))
    },
    posAtDOM: (wrap) => [...wraps].find(([, entry]) => entry.wrap === wrap)?.[0],
    focus: () => contentDOM.focus()
  }
  function draw() {
    const ranges = editorDecorations({
      ...view,
      plugin(plugin) {
        return plugin.create(view)
      }
    }).filter(({ deco }) => deco.spec.widget?.table)
    const old = new Map(wraps)
    wraps.clear()
    for (const { from, deco } of ranges) {
      const widget = deco.spec.widget
      const entry = old.get(from)
      old.delete(from)
      if (entry && (widget.eq(entry.widget) || widget.updateDOM(entry.wrap))) {
        wraps.set(from, { wrap: entry.wrap, widget })
      } else {
        entry?.widget.destroy(entry.wrap)
        entry?.wrap.remove()
        const wrap = contentDOM.appendChild(widget.toDOM(view))
        wraps.set(from, { wrap, widget })
        layoutTableOverlay(wrap)
      }
    }
    for (const { wrap, widget } of old.values()) {
      widget.destroy(wrap)
      wrap.remove()
    }
  }
  function close() {
    for (const { wrap, widget } of wraps.values()) widget.destroy(wrap)
    sync?.destroy()
    fakeDocument.activeElement = null
    fakeDocument.selection = null
    globalThis.window = savedWindow
    globalThis.requestAnimationFrame = savedFrame
    globalThis.Element = savedElement
    uninstall()
  }
  draw()
  return {
    view,
    close,
    connectSync() {
      sync = ySync.create(view)
    },
    get wrap() {
      return wraps.values().next().value?.wrap
    }
  }
}

function fire(node, type, target, props = {}) {
  const event = {
    type,
    target,
    button: 0,
    detail: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {},
    ...props
  }
  for (const fn of [...(node.listeners[type] ?? [])]) fn(event)
  return event
}

const tableText = '| A | B | C |\n| --- | --- | --- |\n| x | long wrapped words | z |\n| p | q | r |\n| s | t | u |'
const aroundTable = 'Before\n\n' + tableText + '\n\nAfter'
const tableStart = aroundTable.indexOf('| A')
const tableEnd = tableStart + tableText.length

test('desktop and Android table controls follow cell focus and inactive tables take no extra space', () => {
  for (const mobile of [false, true]) {
    const fixture = tableFixture(aroundTable + '\n\n' + tableText, { mobile })
    try {
      const { view, wrap } = fixture
      const other = view.contentDOM.querySelectorAll('.peernotes-table-wrap')[1]
      const cell = wrap.querySelector('table').rows[2].cells[1]
      const handle = wrap.querySelector('.peernotes-cell-handle')
      assert.ok(handle.hidden)
      fire(wrap, 'focusin', cell)
      assert.equal(handle.hidden, false)
      assert.match(handle.getAttribute('aria-label'), /row 3, column 2/i)
      assert.ok(other.querySelector('.peernotes-cell-handle').hidden)
      fire(wrap, 'focusout', cell, { relatedTarget: view.contentDOM })
      assert.ok(handle.hidden)
      const css = view.state
        .facet(EditorView.styleModule)
        .flatMap((module) => module.rules)
        .join('\n')
      assert.match(css, /\.peernotes-table-wrap\s*\{[^}]*margin:\s*0;[^}]*padding:\s*0;/)
      assert.match(css, /\.peernotes-table-actions\s*\{[^}]*display:\s*none;/)
      assert.doesNotMatch(css, /@media \(hover: none\)/)
      assert.match(
        css,
        /\.peernotes-table-wrap:is\(:focus-within,.*\[data-table-chrome\](?::not\(\.pn-mobile-table\))? \.peernotes-table-actions/
      )
      assert.equal(css.includes('.peernotes-table-wrap[data-table-chrome]:hover'), !mobile)
    } finally {
      fixture.close()
    }
  }
})

test('cell menu opens by context click and keyboard and returns focus on Escape', () => {
  const fixture = tableFixture(tableText)
  try {
    const { view, wrap } = fixture
    const cell = wrap.querySelector('table').rows[2].cells[1]
    assert.equal(fire(wrap, 'contextmenu', cell).defaultPrevented, true)
    const menu = view.dom.querySelector('.peernotes-table-menu')
    assert.deepEqual(
      menu
        .querySelectorAll('button')
        .map((item) => item.textContent)
        .filter((label) => label !== 'Full width'),
      [
        'Insert row above',
        'Insert row below',
        'Move row up',
        'Move row down',
        'Insert column left',
        'Insert column right',
        'Move column left',
        'Move column right',
        'Align left',
        'Align center',
        'Align right',
        'Format table',
        'Delete row',
        'Delete column'
      ]
    )
    const items = menu.querySelectorAll('button')
    assert.equal(fakeDocument.activeElement, items[0])
    fire(menu, 'keydown', items[0], { key: 'ArrowUp' })
    assert.equal(fakeDocument.activeElement, items.at(-1))
    fire(menu, 'keydown', items.at(-1), { key: 'ArrowDown' })
    assert.equal(fakeDocument.activeElement, items[0])
    fire(menu, 'keydown', items[0], { key: 'Escape' })
    assert.equal(fakeDocument.activeElement, cell)

    const handle = wrap.querySelector('.peernotes-cell-handle')
    fire(wrap, 'focusin', cell)
    fire(wrap, 'click', handle)
    assert.equal(handle.getAttribute('aria-expanded'), 'true')
    const keyboardMenu = view.dom.querySelector('.peernotes-table-menu')
    fire(keyboardMenu, 'keydown', keyboardMenu.querySelector('button'), { key: 'Escape' })
    assert.equal(fakeDocument.activeElement, handle)
    assert.equal(handle.getAttribute('aria-expanded'), 'false')
    assert.equal(fire(wrap, 'keydown', cell, { key: 'F10', shiftKey: true }).defaultPrevented, true)
    assert.ok(view.dom.querySelector('.peernotes-table-menu'))
  } finally {
    fixture.close()
  }
})

test('Android long-press opens the focused cell menu without committing an edit', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const fixture = tableFixture(tableText, { mobile: true })
  try {
    const { view, wrap } = fixture
    const cell = wrap.querySelector('table').rows[2].cells[1]
    fire(wrap, 'focusin', cell)
    const handles = [
      wrap.querySelector('.peernotes-cell-handle'),
      wrap.querySelectorAll('.peernotes-row-handle')[1],
      wrap.querySelectorAll('.peernotes-col-handle')[1]
    ]
    for (const handle of handles) {
      fire(wrap, 'pointerdown', handle, { pointerType: 'touch' })
      context.mock.timers.tick(600)
      const menu = view.dom.querySelector('.peernotes-table-menu')
      assert.ok(menu.querySelectorAll('button').some((item) => item.textContent === 'Format table'))
      fire(handle, 'pointerup', handle)
      fire(wrap, 'click', handle, { detail: 1 })
      assert.equal(view.dom.querySelector('.peernotes-table-menu'), menu)
      assert.equal(view.changes.length, 0)
      fire(menu, 'keydown', menu.querySelector('button'), { key: 'Escape' })
      assert.equal(fakeDocument.activeElement, handle)
    }

    const [options] = handles
    fire(wrap, 'pointerdown', options, { pointerType: 'touch' })
    fire(options, 'pointerup', options)
    fire(wrap, 'click', options, { detail: 1 })
    assert.ok(view.dom.querySelector('.peernotes-table-menu'))
    fire(wrap, 'pointerdown', options, { pointerType: 'touch' })
    fire(options, 'pointerup', options)
    fire(wrap, 'click', options, { detail: 1 })
    assert.equal(view.dom.querySelector('.peernotes-table-menu'), null, 'a fresh tap can dismiss the menu')
  } finally {
    fixture.close()
  }
})

test('table action buttons use native click instead of mutating on mouse press', () => {
  for (const [op, expected] of [
    ['addRowEnd', (table) => table.rows.length === 4],
    ['addColumnEnd', (table) => table.align.length === 4],
    ['toggleFull', (table) => table.meta.full]
  ]) {
    const fixture = tableFixture(tableText)
    try {
      const { view, wrap } = fixture
      const button = wrap.querySelectorAll('.peernotes-table-action').find((el) => el.dataset.op === op)
      fire(wrap, 'mousedown', button)
      assert.equal(view.changes.length, 0)
      fire(wrap, 'click', button)
      assert.equal(view.changes.length, 1)
      assert.ok(expected(currentTable(fixture.wrap, view)))
    } finally {
      fixture.close()
    }
  }
})

test('Up and Down stay within wrapped cell lines until the outer visual line', () => {
  const fixture = tableFixture(tableText)
  try {
    const { wrap } = fixture
    const table = wrap.querySelector('table')
    const cell = table.rows[1].cells[1]
    for (const [key, tops, row] of [
      ['ArrowUp', [20, 0], 0],
      ['ArrowDown', [0, 20], 2]
    ]) {
      cell.focus()
      for (const [i, top] of tops.entries()) {
        fakeDocument.selection = {
          rangeCount: 1,
          isCollapsed: true,
          removeAllRanges() {},
          addRange() {},
          getRangeAt: () => ({
            startContainer: cell,
            getClientRects: () => [{ top, bottom: top + 16 }]
          })
        }
        cell.rects = [
          { top: 0, bottom: 16 },
          { top: 20, bottom: 36 }
        ]
        const event = fire(wrap, 'keydown', cell, { key })
        assert.equal(Boolean(event.defaultPrevented), i === 1)
        assert.equal(fakeDocument.activeElement, i === 0 ? cell : table.rows[row].cells[1])
      }
    }
  } finally {
    fixture.close()
  }
})

test('resize clicks do not save, cancelled previews restore widths, and release saves once', () => {
  const auto = tableFixture(tableText)
  try {
    const grip = auto.wrap.querySelector('.peernotes-col-resize')
    fire(auto.wrap, 'pointerdown', grip)
    fire(grip, 'pointerup', grip)
    assert.equal(auto.view.state.doc.toString(), tableText)
    assert.equal(auto.view.changes.length, 0)
  } finally {
    auto.close()
  }

  const fixture = tableFixture('<!-- table cols=80,90,100 -->\n' + tableText)
  try {
    const { view, wrap } = fixture
    const grip = wrap.querySelector('.peernotes-col-resize')
    const table = wrap.querySelector('table')
    const width = () => table.querySelector('colgroup').children[0].style.width
    for (const outcome of ['click', 'cancel', 'release']) {
      fire(wrap, 'pointerdown', grip)
      if (outcome !== 'click') {
        fire(grip, 'pointermove', grip, { clientX: 20 })
        assert.equal(width(), '100px')
        assert.equal(view.changes.length, 0)
      }
      fire(grip, outcome === 'cancel' ? 'pointercancel' : 'pointerup', grip, { clientX: 20 })
      fire(grip, 'pointerup', grip, { clientX: 20 })
      assert.equal(view.changes.length, outcome === 'release' ? 1 : 0)
      assert.equal(width(), outcome === 'release' ? '100px' : '80px')
    }
  } finally {
    fixture.close()
  }
})

test('read-only transition cancels a resize and blocks resizing and cell row creation', () => {
  const readOnly = new Compartment()
  const fixture = tableFixture('<!-- table cols=80,90,100 -->\n' + tableText, {
    extensions: [readOnly.of(EditorState.readOnly.of(false))]
  })
  try {
    const { view, wrap } = fixture
    const grip = wrap.querySelector('.peernotes-col-resize')
    const table = wrap.querySelector('table')
    const width = () => table.querySelector('colgroup').children[0].style.width
    fire(wrap, 'pointerdown', grip)
    fire(grip, 'pointermove', grip, { clientX: 20 })
    assert.equal(width(), '100px')
    view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) })
    assert.equal(width(), '80px')
    assert.equal(wrap.classList.contains('peernotes-table-resizing'), false)
    fire(grip, 'pointerup', grip, { clientX: 20 })
    fire(wrap, 'pointerdown', grip)
    assert.equal(grip.listeners.pointermove.length, 0)
    const last = table.rows.at(-1).cells.at(-1)
    assert.equal(last.hasAttribute('contenteditable'), false)
    for (const key of ['Enter', 'Tab']) fire(wrap, 'keydown', last, { key })
    assert.equal(view.changes.length, 0)
  } finally {
    fixture.close()
  }
})

test('nearby typing, a table button and a menu command undo separately', () => {
  const doc = new Y.Doc()
  const text = doc.getText('md')
  text.insert(0, tableText)
  const undo = new Y.UndoManager(text)
  const fixture = tableFixture(tableText, {
    undoManager: undo,
    extensions: [yCollab(text, null, { undoManager: undo })]
  })
  try {
    const { view } = fixture
    undo.addTrackedOrigin(view.state.facet(ySyncFacet))
    fixture.connectSync()
    view.dispatch({ changes: { from: 2, insert: 'First ' }, userEvent: 'input.type' })
    const typed = text.toString()
    const fullButton = fixture.wrap.querySelectorAll('.peernotes-table-action').at(-1)
    fire(fixture.wrap, 'mousedown', fullButton)
    fire(fixture.wrap, 'click', fullButton)
    const full = text.toString()
    assert.notEqual(full, typed)
    const current = fixture.wrap
    fire(current, 'contextmenu', current.querySelector('table').rows[1].cells[1])
    const item = view.dom.querySelectorAll('.peernotes-table-menu-item').find((el) => el.textContent === 'Align center')
    fire(item, 'click', item)
    const aligned = text.toString()
    assert.notEqual(aligned, full)
    view.dispatch({ changes: { from: aligned.indexOf('| First ') + 2, insert: 'New ' }, userEvent: 'input.type' })
    for (const expected of [aligned, full, typed, tableText]) {
      undo.undo()
      assert.equal(text.toString(), expected)
    }
  } finally {
    fixture.close()
    undo.destroy()
    doc.destroy()
  }
})

test('Delete and Backspace select a visible whole table before deleting it', () => {
  for (const [key, anchor] of [
    ['Delete', tableStart - 1],
    ['Delete', tableStart],
    ['Backspace', tableEnd]
  ]) {
    const fixture = tableFixture(aroundTable)
    try {
      const { view } = fixture
      view.dispatch({ selection: { anchor } })
      assert.equal(runScopeHandlers(view, { key }, 'editor'), true)
      assert.equal(view.state.doc.toString(), aroundTable)
      assert.deepEqual([view.state.selection.main.from, view.state.selection.main.to], [tableStart, tableEnd])
      assert.ok(fixture.wrap.classList.contains('peernotes-table-selected'))
      assert.equal(runScopeHandlers(view, { key }, 'editor'), true)
      assert.equal(view.state.doc.toString(), 'Before\n\n\n\nAfter')
    } finally {
      fixture.close()
    }
  }
})

test('the table Delete handler leaves a mixed-document Select All to the normal editor keymap', () => {
  const fixture = tableFixture(aroundTable)
  try {
    const { view } = fixture
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
    for (const key of ['Delete', 'Backspace']) {
      assert.equal(runScopeHandlers(view, { key }, 'editor'), false)
      assert.equal(view.state.doc.toString(), aroundTable)
    }
  } finally {
    fixture.close()
  }
})

test('first-cell Backspace selects the table with desktop keys and Android beforeinput', () => {
  for (const mobile of [false, true]) {
    const fixture = tableFixture(tableText, { mobile })
    try {
      const { view, wrap } = fixture
      const first = wrap.querySelector('table').rows[0].cells[0]
      first.focus()
      first.textContent = 'A'
      fakeDocument.selection = {
        rangeCount: 1,
        isCollapsed: true,
        getRangeAt: () => ({ startContainer: first, startOffset: 0 })
      }
      const event = mobile
        ? fire(wrap, 'beforeinput', first, { inputType: 'deleteContentBackward' })
        : fire(wrap, 'keydown', first, { key: 'Backspace' })
      assert.equal(event.defaultPrevented, true)
      assert.equal(view.state.doc.toString(), tableText)
      assert.equal(fakeDocument.activeElement, view.contentDOM)
      assert.ok(fixture.wrap.classList.contains('peernotes-table-selected'))
    } finally {
      fixture.close()
    }
  }
})

test('Backspace at the start of the following line enters the last cell without joining lines', () => {
  const text = tableText + '\n# After'
  const fixture = tableFixture(text)
  try {
    const { view, wrap } = fixture
    const last = wrap.querySelector('table').rows.at(-1).cells.at(-1)
    view.dispatch({ selection: { anchor: tableText.length + 1 } })
    assert.equal(runScopeHandlers(view, { key: 'Backspace' }, 'editor'), true)
    assert.equal(fakeDocument.activeElement, last)
    assert.equal(view.state.doc.toString(), text)
  } finally {
    fixture.close()
  }
})

test('Live table shortcuts add a row below and a column right of the focused cell', (t) => {
  const fixture = tableFixture('| A | B |\n| --- | --- |\n| x | y |')
  t.after(fixture.close)
  let cell = fixture.wrap.querySelector('table').rows[1].cells[0]
  cell.focus()
  assert.equal(
    fire(fixture.wrap, 'keydown', cell, { key: 'ArrowDown', ctrlKey: true, altKey: true }).defaultPrevented,
    true
  )
  let rows = fixture.wrap.querySelector('table').rows
  assert.equal(rows.length, 3)
  cell = rows[2].cells[0]
  assert.equal(fakeDocument.activeElement, cell)
  assert.equal(
    fire(fixture.wrap, 'keydown', cell, { key: 'ArrowRight', metaKey: true, altKey: true }).defaultPrevented,
    true
  )
  rows = fixture.wrap.querySelector('table').rows
  assert.equal(rows[0].cells.length, 3)
  assert.equal(fakeDocument.activeElement, rows[2].cells[1])
})

test('Live table sizing keeps normal word widths and caps long cells', () => {
  const css = EditorState.create({ extensions: [liveTheme] })
    .facet(EditorView.styleModule)
    .flatMap((module) => module.rules)
    .join('\n')
  assert.match(
    css,
    /\.peernotes-table th,.*\.peernotes-table td\s*\{[^}]*max-width: 24ch;[^}]*overflow-wrap: break-word;/
  )
  assert.doesNotMatch(mobileStyles, /\.pn-mobile-editor \.pn-table-scroll table\s*\{[^}]*min-width: max-content;/)
  assert.match(mobileStyles, /\.peernotes-table :is\(th, td\)\s*\{[^}]*overflow-wrap: break-word;/)
})

test('Find highlights and reveals the active Live table cell', (t) => {
  const fixture = tableFixture('| A | B |\n| --- | --- |\n| needle | needle |', { extensions: [findMarks] })
  t.after(fixture.close)
  const { view } = fixture
  const [first, second] = fixture.wrap.querySelector('table').rows[1].cells
  const revealed = []
  first.scrollIntoView = (options) => revealed.push([first, options.inline])
  second.scrollIntoView = (options) => revealed.push([second, options.inline])
  const reports = []
  const find = new NoteFind(
    view,
    view.dom,
    () => false,
    (result) => reports.push(result)
  )
  find.search('needle', 'none', {})
  assert.equal(first.classList.contains('pn-find-current'), true)
  assert.equal(second.classList.contains('pn-find-match'), true)
  find.search('needle', 'next', {})
  assert.equal(first.classList.contains('pn-find-current'), false)
  assert.equal(second.classList.contains('pn-find-current'), true)
  assert.deepEqual(reports.at(-1), { count: 2, index: 2 })
  assert.deepEqual(revealed.at(-1), [second, 'nearest'])
  find.close()
  assert.equal(second.classList.contains('pn-find-match'), false)
})
