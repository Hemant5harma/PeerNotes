// Mermaid diagram rendering in Live mode: mermaid fences become diagrams, other fences stay code.
// Builds the live-preview state in Node and reads the block decorations.

import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { FakeElement, install, uninstall } from './fake-dom.mjs'
import { MermaidWidget, livePreview, setFocusEffect } from '../src/live-preview.ts'
import { setDiagramEngine } from '../src/mermaid-render.ts'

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

function stateAt(anchor, focused) {
  let state = EditorState.create({
    doc,
    selection: { anchor },
    extensions: [markdown({ base: markdownLanguage }), livePreview()]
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

// Caret inside the fence: no widget, the raw fence shows for editing.
{
  const inside = doc.indexOf('A-->B')
  assert.equal(widgets(stateAt(inside, true)).filter((w) => w.widget instanceof MermaidWidget).length, 0)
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

// toDOM draws through the renderer; a mousedown puts the caret on the first source line.
{
  setDiagramEngine({
    async render(_id, source) {
      return `<svg data-src="${source}"></svg>`
    }
  })
  let state = stateAt(0, true)
  const widget = widgets(state).find((w) => w.widget instanceof MermaidWidget).widget
  let focused = false
  const view = {
    dom: new FakeElement('div'),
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
  const dom = widget.toDOM(view)
  assert.ok(dom.classList.contains('peernotes-mermaid-pending'), 'source shown while drawing')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(dom.className, 'peernotes-mermaid')
  assert.equal(dom.innerHTML, '<svg data-src="graph TD\n  A-->B"></svg>')

  // A second widget for the same source fills at once from the cache.
  const again = widget.toDOM(view)
  assert.equal(again.className, 'peernotes-mermaid')

  let prevented = false
  for (const fn of dom.listeners.mousedown)
    fn({
      preventDefault() {
        prevented = true
      }
    })
  assert.ok(prevented)
  assert.ok(focused)
  assert.equal(state.selection.main.head, doc.indexOf('graph TD'))
  assert.equal(
    widgets(state).filter((w) => w.widget instanceof MermaidWidget).length,
    0,
    'fence revealed after the click'
  )
  assert.equal(widget.ignoreEvent(), true)
}

setDiagramEngine(null)
uninstall()
console.log('PASS mermaid-widget.test.mjs')
