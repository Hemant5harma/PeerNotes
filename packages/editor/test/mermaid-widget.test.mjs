// Mermaid diagram rendering in Live mode: mermaid fences become diagrams, other fences stay code.
// Builds the live-preview state in Node and reads the block decorations.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { fakeDocument, FakeElement, install, uninstall } from './fake-dom.mjs'
import { MermaidWidget, livePreview, setFocusEffect } from '../src/live-preview.ts'
import { renderDiagram, setDiagramEngine } from '../src/mermaid-render.ts'

install()

const F = '`'.repeat(3)
const DIAGRAM = `${F}mermaid\ngraph TD\n  A-->B\n${F}`
const CODE = `${F}js\nconst a = 1\n${F}`
const doc = `# Note\n\n${DIAGRAM}\n\n${CODE}\n`
const diagramFrom = doc.indexOf(DIAGRAM)
const diagramTo = diagramFrom + DIAGRAM.length

/** Widgets in the state's decorations, with their ranges. */
function widgets(state) {
  const out = []
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === 'function') continue
    source.between(0, state.doc.length, (from, to, deco) => {
      if (deco.spec.widget) out.push({ from, to, widget: deco.spec.widget })
    })
  }
  return out
}

function stateAt(anchor, focused, extensions = []) {
  let state = EditorState.create({
    doc,
    selection: { anchor },
    extensions: [markdown({ base: markdownLanguage }), livePreview(), ...extensions]
  })
  if (focused) state = state.update({ effects: setFocusEffect.of(true) }).state
  return state
}

// Caret outside: the whole mermaid fence becomes one diagram widget; the js fence does not.
{
  const found = widgets(stateAt(0, true)).filter((w) => w.widget instanceof MermaidWidget)
  assert.equal(found.length, 1)
  assert.equal(found[0].from, diagramFrom)
  assert.equal(found[0].to, diagramTo)
  assert.equal(found[0].widget.block.source, 'graph TD\n  A-->B')
}

// Caret inside the fence: show the raw fence followed by its preview.
{
  const inside = doc.indexOf('A-->B')
  const [preview] = widgets(stateAt(inside, true)).filter((w) => w.widget instanceof MermaidWidget)
  assert.equal(preview.from, diagramTo)
  assert.equal(preview.to, diagramTo)
}

// An unfocused editor reveals nothing: the diagram shows even with the caret in it.
{
  const inside = doc.indexOf('A-->B')
  assert.equal(widgets(stateAt(inside, false)).filter((w) => w.widget instanceof MermaidWidget).length, 1)
}

// Editing the source gives a widget that is not equal (so it redraws); same source is equal.
{
  const a = widgets(stateAt(0, true)).find((w) => w.widget instanceof MermaidWidget).widget
  const b = widgets(stateAt(0, true)).find((w) => w.widget instanceof MermaidWidget).widget
  assert.ok(a.eq(b))
  const edited = stateAt(0, true).update({
    changes: { from: doc.indexOf('B\n'), to: doc.indexOf('B\n') + 1, insert: 'C' }
  }).state
  const c = widgets(edited).find((w) => w.widget instanceof MermaidWidget).widget
  assert.ok(!a.eq(c))
  assert.equal(c.block.source, 'graph TD\n  A-->C')
}

await test('Live Mermaid Edit and desktop diagram clicks reveal the source with its preview', async () => {
  setDiagramEngine({
    async render(_id, source) {
      return `<svg data-src="${source}"></svg>`
    }
  })
  let state = stateAt(0, true)
  const widget = widgets(state).find((w) => w.widget instanceof MermaidWidget).widget
  let focused = false
  const view = {
    dom: fakeDocument.body.appendChild(new FakeElement('div')),
    plugin: () => null,
    get state() {
      return state
    },
    dispatch(spec) {
      state = state.update(spec).state
    },
    focus() {
      focused = true
    },
    posAtDOM() {
      return diagramFrom
    },
    requestMeasure() {}
  }
  const dom = view.dom.appendChild(widget.toDOM(view))
  const diagram = dom.firstChild
  assert.ok(diagram.classList.contains('peernotes-mermaid-pending'), 'source shown while drawing')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(diagram.className, 'peernotes-mermaid')
  assert.equal(diagram.innerHTML, '<svg data-src="graph TD\n  A-->B"></svg>')

  // A second widget for the same source fills from the cache once attached.
  const again = view.dom.appendChild(widget.toDOM(view))
  await Promise.resolve()
  assert.equal(again.firstChild.className, 'peernotes-mermaid')

  const edit = dom.querySelector('button')
  assert.equal(edit.textContent, 'Edit')
  assert.equal(edit.getAttribute('aria-label'), 'Edit diagram')
  edit.listeners.click[0]()
  assert.ok(focused)
  assert.equal(state.selection.main.head, doc.indexOf('graph TD'))
  const opened = widgets(state).find((w) => w.widget instanceof MermaidWidget)
  assert.equal(opened.from, diagramTo, 'preview follows the revealed fence')
  assert.equal(opened.to, diagramTo)
  view.posAtDOM = () => diagramTo
  const preview = view.dom.appendChild(opened.widget.toDOM(view))
  assert.equal(preview.querySelector('button'), null, 'the editing preview needs no Edit button')
  opened.widget.destroy(preview)
  preview.remove()

  state = stateAt(0, true)
  focused = false
  view.posAtDOM = () => diagramFrom
  diagram.listeners.click[0]()
  assert.ok(focused)
  assert.equal(state.selection.main.head, doc.indexOf('graph TD'))
  state = state.update({ selection: { anchor: doc.length } }).state
  const collapsed = widgets(state).find((w) => w.widget instanceof MermaidWidget)
  assert.equal(collapsed.from, diagramFrom, 'leaving the fence hides its source again')
  assert.equal(collapsed.to, diagramTo)
  assert.equal(widget.ignoreEvent(), true)
  widget.destroy(dom)
  widget.destroy(again)
  view.dom.remove()
})

await test('Android Live diagrams require Edit, and read-only diagrams have no Edit action', () => {
  const permissions = new Compartment()
  let state = stateAt(0, true, [permissions.of(EditorState.readOnly.of(false))])
  const host = fakeDocument.body.appendChild(new FakeElement('div'))
  const view = {
    dom: host.appendChild(new FakeElement('div')),
    get state() {
      return state
    },
    plugin: () => null,
    posAtDOM: () => diagramFrom,
    dispatch(spec) {
      state = state.update(spec).state
    },
    focus() {}
  }
  try {
    const diagram = () => widgets(state).find((entry) => entry.widget instanceof MermaidWidget).widget
    host.classList.add('pn-mobile-editor')
    const editable = diagram()
    const mobile = view.dom.appendChild(editable.toDOM(view))
    for (const listener of [...(mobile.firstChild.listeners.click ?? []), ...(mobile.listeners.click ?? [])]) {
      listener()
    }
    assert.equal(state.selection.main.head, 0, 'a diagram tap leaves the Android caret alone')
    mobile.querySelector('button').listeners.click[0]()
    assert.equal(state.selection.main.head, doc.indexOf('graph TD'))
    editable.destroy(mobile)

    state = state.update({ selection: { anchor: 0 } }).state
    host.classList.remove('pn-mobile-editor')
    const before = diagram()
    state = state.update({ effects: permissions.reconfigure(EditorState.readOnly.of(true)) }).state
    const after = diagram()
    assert.ok(!before.eq(after), 'changing permissions refreshes the mounted widget')
    const readOnly = view.dom.appendChild(after.toDOM(view))
    assert.equal(readOnly.querySelector('button'), null)
    for (const listener of [...(readOnly.firstChild.listeners.click ?? []), ...(readOnly.listeners.click ?? [])]) {
      listener()
    }
    assert.equal(state.selection.main.head, 0, 'a click leaves the read-only caret alone')
    after.destroy(readOnly)
  } finally {
    host.remove()
  }
})

await test('Live Mermaid debounces source edits and keeps its last valid diagram through errors and theme changes', async (t) => {
  const calls = []
  let dark = false
  let notify
  globalThis.getComputedStyle = () => ({ backgroundColor: dark ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)' })
  globalThis.MutationObserver = class {
    constructor(callback) {
      notify = callback
    }
    observe() {}
    disconnect() {}
  }
  try {
    setDiagramEngine({
      async render(_id, source, theme) {
        calls.push({ source, theme })
        if (source.includes('BAD')) throw new Error('Parse error on line 2:\nBAD\n---^')
        return `<svg data-theme="${theme}"></svg>`
      }
    })
    let state = stateAt(0, true)
    const widget = widgets(state).find((entry) => entry.widget instanceof MermaidWidget).widget
    const history = MermaidWidget.history.create()
    const view = {
      dom: fakeDocument.body.appendChild(new FakeElement('div')),
      get state() {
        return state
      },
      plugin: () => history,
      posAtDOM: () => diagramFrom,
      requestMeasure() {}
    }
    const initial = view.dom.appendChild(widget.toDOM(view))
    await new Promise((resolve) => setTimeout(resolve, 0))
    dark = true
    notify()
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.deepEqual(
      calls.map(({ theme }) => theme),
      ['default', 'dark'],
      'mounted Live diagram redraws on theme change'
    )
    assert.equal(initial.firstChild.innerHTML, '<svg data-theme="dark"></svg>')

    widget.destroy(initial)
    initial.remove()
    const from = doc.indexOf('A-->B')
    const transaction = state.update({
      changes: [
        { from: 0, insert: 'Introduction\n' },
        { from, to: from + 5, insert: 'BAD' }
      ],
      selection: { anchor: from + 'Introduction\n'.length }
    })
    state = transaction.state
    history.update(transaction)
    const preview = widgets(state).find((entry) => entry.widget instanceof MermaidWidget)
    assert.equal(preview.from, preview.widget.block.to, 'the editing preview is after the visible source')
    view.posAtDOM = () => preview.from
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const edited = view.dom.appendChild(preview.widget.toDOM(view))
    const diagram = edited.firstChild
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls.length, 2, 'editing does not immediately render the new source')
    assert.equal(diagram.innerHTML, '<svg data-theme="dark"></svg>', 'the last render stays during the delay')
    t.mock.timers.tick(299)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls.length, 2)
    t.mock.timers.tick(1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(calls.length, 3)
    t.mock.timers.reset()
    assert.equal(
      diagram.innerHTML,
      '<svg data-theme="dark"></svg>',
      'the same fence keeps its last good SVG after edits above it'
    )
    assert.ok(diagram.classList.contains('peernotes-mermaid-stale'), 'the previous SVG is dimmed')
    assert.equal(
      diagram.querySelector('.peernotes-mermaid-error').textContent,
      'Diagram has an error on line 2: Parse error'
    )
    dark = false
    notify()
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(
      diagram.innerHTML,
      '<svg data-theme="default"></svg>',
      'the last valid SVG follows the theme even with a syntax error'
    )
    preview.widget.destroy(edited)
    view.dom.remove()
  } finally {
    delete globalThis.getComputedStyle
    delete globalThis.MutationObserver
  }
})

// Removing a Live widget cancels its queued render.
{
  let started
  let unblock
  const entered = new Promise((resolve) => {
    started = resolve
  })
  const sources = []
  setDiagramEngine({
    async render(_id, source) {
      sources.push(source)
      if (source === 'first') {
        await new Promise((resolve) => {
          unblock = resolve
          started()
        })
      }
      return '<svg></svg>'
    }
  })
  const first = renderDiagram('first', 'default')
  await entered
  const state = stateAt(0, true)
  const widget = widgets(state).find((entry) => entry.widget instanceof MermaidWidget).widget
  const view = {
    state,
    dom: fakeDocument.body.appendChild(new FakeElement('div')),
    plugin: () => null
  }
  const el = view.dom.appendChild(widget.toDOM(view))
  await Promise.resolve()
  widget.destroy(el)
  view.dom.remove()
  unblock()
  await first
  await renderDiagram('next note', 'default')
  assert.deepEqual(sources, ['first', 'next note'], 'destroyed Live widgets are skipped by the queue')
}

setDiagramEngine(null)
uninstall()
console.log('PASS mermaid-widget.test.mjs')
