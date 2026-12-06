// Regression test: adding a row or column while a cell had focus threw
// "Cannot read properties of undefined (reading 'dom')". The view removes the
// focused cell while it redraws the table, the browser fires focusout during that
// update, and the handler asked the view where the old table was (posAtDOM),
// which throws mid-update. currentTable must report "no table" instead.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { bindTableChrome, currentTable, layoutTableOverlay, livePreview } from '../src/live-preview.ts'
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

console.log('table-redraw tests passed')
