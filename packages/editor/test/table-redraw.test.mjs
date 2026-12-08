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

test('mobile Live tables scope controls to the active cell and scroll it into view', (context) => {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, '| Day | Place |\n| --- | --- |\n| Mon | Kyoto |\n')
  const view = bindEditorState(context, doc)
  install()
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
  const createElement = fakeDocument.createElement
  context.mock.method(fakeDocument, 'createElement', (tag) => {
    const el = createElement(tag)
    el.getBoundingClientRect = () => ({ left: 0, right: 48, bottom: 48, width: 48, height: 48 })
    el.insertBefore = (child) => el.appendChild(child)
    if (tag === 'table') {
      el.rows = []
      const section = () => ({
        insertRow() {
          const row = createElement('tr')
          row.rowIndex = el.rows.length
          row.cells = row.children
          const append = row.appendChild.bind(row)
          row.appendChild = (cell) => {
            cell.cellIndex = row.cells.length
            cell.closest = (selector) => (selector === 'th,td' ? cell : null)
            return append(cell)
          }
          el.rows.push(row)
          el.appendChild(row)
          return row
        }
      })
      el.createTHead = el.createTBody = section
    }
    return el
  })

  let wrap
  context.after(() => {
    if (wrap) deco.spec.widget.destroy(wrap)
    host.remove()
    delete fakeDocument.activeElement
    delete globalThis.window
    delete globalThis.requestAnimationFrame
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

  fire(button, 'click', { detail: 1 })
  const menu = view.dom.querySelector('.peernotes-table-menu')
  assert.equal(menu.getAttribute('role'), 'menu')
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
  fire(button, 'click', { detail: 1 })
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
    desktop.querySelector('.peernotes-table-actions').children.map((btn) => btn.textContent),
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
  assert.match(mobileStyles, /\.pn-mobile-editor \.pn-table-scroll table\s*\{[^}]*min-width:\s*max-content;/)
  assert.match(mobileStyles, /\.pn-table-active[^}]*\{[^}]*display:/)
  assert.match(
    mobileStyles,
    /\.peernotes-table-action, \.peernotes-table-menu-item\)\s*\{[^}]*min-height:\s*48px;[^}]*min-width:\s*48px;/
  )
})

console.log('table-redraw tests passed')
