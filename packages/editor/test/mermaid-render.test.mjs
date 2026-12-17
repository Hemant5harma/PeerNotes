// Mermaid diagram rendering.
// Orchestration around Mermaid (src/mermaid-render.ts) with a fake engine:
// Node has no layout, so the real drawing is checked by hand (test matrix U-3).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { bundleEditor } from '../build-html.mjs'
import { fakeDocument, FakeElement, install, uninstall } from './fake-dom.mjs'
import {
  CACHE_SIZE,
  MAX_ERROR_LENGTH,
  cachedDiagram,
  colorLuminance,
  errorMessage,
  fillDiagram,
  mermaidConfig,
  mountReadingDiagrams,
  observeDiagramTheme,
  pickTheme,
  renderDiagram,
  renderDiagrams,
  setDiagramEngine
} from '../src/mermaid-render.ts'
install()

test('the Android page leaves out the diagram library and asks the host for it', async () => {
  const { html, mermaid } = await bundleEditor()
  assert.ok(mermaid.includes('__pnMermaidLoaded') && mermaid.includes('flowchart'))
  assert.ok(html.includes('loadMermaid'))
  assert.ok(!html.includes('flowchart-v2'), 'the library is absent from the page')
  assert.ok(mermaid.includes('flowchart-v2'), 'the marker above identifies the library')
})

/** Engine that records calls and draws `<svg>` + source, or throws for `BAD`. */
function fakeEngine() {
  const calls = []
  let active = 0
  let maxActive = 0
  return {
    calls,
    get maxActive() {
      return maxActive
    },
    async render(id, source, theme, width) {
      calls.push({ id, source, theme, width })
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active--
      if (source.startsWith('BAD')) throw new Error(source.slice(3) || 'Parse error')
      return `<svg data-src="${source}"></svg>`
    }
  }
}

/** A reading pane holding the placeholders renderMarkdown emits. */
function placeholders(...sources) {
  const root = new FakeElement('div')
  for (const s of sources) {
    const div = new FakeElement('div')
    div.className = 'mermaid'
    div.textContent = s // what the browser yields for the escaped placeholder text
    root.appendChild(div)
  }
  return root
}

function pane(...sources) {
  return fakeDocument.body.appendChild(placeholders(...sources))
}

// --- Hardening config --------------------------------------------------------
for (const theme of ['default', 'dark']) {
  const c = mermaidConfig(theme)
  assert.equal(c.securityLevel, 'strict')
  assert.equal(c.startOnLoad, false)
  assert.equal(c.htmlLabels, false)
  assert.equal(c.flowchart.htmlLabels, false)
  assert.equal(c.suppressErrorRendering, true)
  assert.equal(c.theme, theme === 'dark' ? 'dark' : 'neutral')
  assert.ok(c.maxTextSize > 0 && c.maxEdges > 0)
  for (const k of ['securityLevel', 'theme', 'htmlLabels', 'flowchart', 'maxTextSize', 'maxEdges', 'secure']) {
    assert.ok(c.secure.includes(k), `secure locks ${k}`)
  }
}

test('Live centres the Mermaid Edit button below the diagram', () => {
  const source = readFileSync(new URL('../src/live-preview-theme.ts', import.meta.url), 'utf8')
  assert.match(source, /\.peernotes-mermaid-edit': \{[^}]*display: 'block'[^}]*marginInline: 'auto'/)
})

// --- Theme detection -----------------------------------------------------------
assert.equal(colorLuminance('rgba(0, 0, 0, 0)'), null, 'transparent is skipped')
assert.equal(colorLuminance('transparent'), null)
assert.ok(colorLuminance('rgb(30, 30, 30)') < 0.5)
assert.ok(colorLuminance('rgb(255, 255, 255)') > 0.5)
{
  const outer = { bg: 'rgb(20, 20, 20)', parentElement: null }
  const inner = { bg: 'rgba(0, 0, 0, 0)', parentElement: outer }
  const style = (el) => ({ backgroundColor: el.bg })
  assert.equal(pickTheme(inner, style), 'dark', 'dark ancestor')
  outer.bg = 'rgb(250, 250, 250)'
  assert.equal(pickTheme(inner, style), 'default', 'light ancestor')
  outer.bg = 'rgba(0, 0, 0, 0)'
  assert.equal(pickTheme(inner, style), 'default', 'transparent chain falls back to light')
  assert.equal(pickTheme(null, style), 'default')
}

// --- Error text ------------------------------------------------------------------
assert.equal(
  errorMessage(new Error('Parse error on line 2:\nA -->\n-----^\nExpecting a node')),
  'Diagram has an error on line 2: Parse error',
  'syntax errors show the source line without the Mermaid parser dump'
)
assert.equal(errorMessage('x'.repeat(500)).length, MAX_ERROR_LENGTH)
assert.equal(errorMessage(undefined), 'Diagram could not be drawn: Unknown error')

// --- No placeholders: the engine is never asked ---------------------------------
{
  const engine = fakeEngine()
  setDiagramEngine(engine)
  await renderDiagrams(pane())
  assert.equal(engine.calls.length, 0)
}

// --- Placeholders are drawn; the cache serves repeats -----------------------------
{
  const engine = fakeEngine()
  setDiagramEngine(engine)
  const root = pane('graph TD; A-->B', 'graph TD; C-->D')
  await renderDiagrams(root)
  const [a, b] = root.childNodes
  assert.equal(a.className, 'peernotes-mermaid')
  assert.equal(a.innerHTML, '<svg data-src="graph TD; A-->B"></svg>')
  assert.equal(b.innerHTML, '<svg data-src="graph TD; C-->D"></svg>')
  assert.equal(engine.calls.length, 2)
  assert.equal(engine.maxActive, 1, 'renders run one at a time')
  assert.notEqual(engine.calls[0].id, engine.calls[1].id, 'unique element ids')

  // A re-render after an unrelated edit: drawn at once from the cache.
  const again = pane('graph TD; A-->B', 'graph TD; C-->D')
  const pending = renderDiagrams(again)
  assert.equal(again.childNodes[0].className, 'peernotes-mermaid', 'filled synchronously')
  await pending
  assert.equal(engine.calls.length, 2, 'unchanged diagrams are not redrawn')

  // One edited diagram: exactly one engine call.
  await renderDiagrams(pane('graph TD; A-->B', 'graph TD; C-->E'))
  assert.equal(engine.calls.length, 3)

  // The same source under the other theme is a separate drawing.
  assert.equal(cachedDiagram('graph TD; A-->B', 'dark'), undefined)
}

// --- Concurrent requests for one diagram share one render --------------------------
{
  const engine = fakeEngine()
  setDiagramEngine(engine)
  const [r1, r2] = await Promise.all([renderDiagram('graph LR; X', 'default'), renderDiagram('graph LR; X', 'default')])
  assert.deepEqual(r1, r2)
  assert.equal(engine.calls.length, 1)
}

// --- While drawing, the source shows (never a blank) -------------------------------
{
  setDiagramEngine(fakeEngine())
  const root = pane('graph TD; P-->Q')
  const done = renderDiagrams(root)
  const el = root.childNodes[0]
  assert.ok(el.classList.contains('peernotes-mermaid-pending'))
  assert.equal(el.textContent, 'graph TD; P-->Q')
  await done
}

// --- Invalid diagram falls back to its source + an error line -----------------------
{
  setDiagramEngine(fakeEngine())
  const root = pane('BAD<img src=x onerror=alert(1)>', 'graph TD; ok')
  await renderDiagrams(root)
  const [bad, good] = root.childNodes
  assert.ok(bad.classList.contains('peernotes-mermaid-failed'))
  const pre = bad.querySelector('pre')
  assert.equal(pre.querySelector('code').textContent, 'BAD<img src=x onerror=alert(1)>', 'source shown as text')
  const line = bad.querySelector('.peernotes-mermaid-error')
  assert.equal(line.textContent, 'Diagram could not be drawn: <img src=x onerror=alert(1)>', 'message shown as text')
  assert.equal(bad.innerHTML, undefined, 'no HTML is parsed for a failed diagram')
  assert.equal(good.className, 'peernotes-mermaid', 'the rest of the note still renders')
}

// --- Untrusted source reaches the engine only as text --------------------------------
{
  const engine = fakeEngine()
  setDiagramEngine(engine)
  const hostile = 'graph TD\n  A["<script>alert(1)</script>"]\n  click A call alert()\n  click A "javascript:alert(1)"'
  const root = pane(hostile)
  const done = renderDiagrams(root)
  const el = root.childNodes[0]
  assert.equal(el.querySelector('code').textContent, hostile, 'pending state holds the source as text')
  assert.equal(el.innerHTML, undefined, 'no HTML set before the engine answers')
  await done
  assert.equal(engine.calls[0].source, hostile, 'the engine gets the exact source')
}

// --- Late results are dropped when the pane moved on ----------------------------------
{
  setDiagramEngine(fakeEngine())
  const root = pane('graph TD; late')
  const done = renderDiagrams(root)
  root.remove()
  await done
  assert.ok(root.childNodes[0].classList.contains('peernotes-mermaid-pending'), 'stale result not applied')
}

test('two copies of one diagram do not share ids, so both keep their arrowheads', () => {
  const svg = '<svg id="peernotes-mmd-1"><path marker-end="url(#peernotes-mmd-1_point)"></path></svg>'
  const written = [0, 1].map(() => {
    const container = new FakeElement('div')
    let html = ''
    Object.defineProperty(container, 'innerHTML', {
      set(value) {
        html = value
      }
    })
    fillDiagram(container, 'graph TD; a-->b', { svg })
    return html
  })
  const ids = written.map((html) => html.match(/svg id="([^"]+)"/)[1])
  assert.notEqual(ids[0], ids[1])
  written.forEach((html, i) => assert.ok(html.includes(`url(#${ids[i]}_point)`)))
})

// --- fillDiagram keeps a wide SVG at its natural width ---------------------------------
{
  const container = new FakeElement('div')
  const svg = new FakeElement('svg')
  svg.style.maxWidth = '900px'
  svg.setAttribute('width', '100%')
  // Stand in for innerHTML parsing: the setter is a plain property here.
  container.parseSvg = () => svg
  fillDiagram(container, 'graph LR; wide', { svg: '<svg></svg>' })
  const graphic = container.querySelector('.peernotes-mermaid-graphic')
  assert.equal(graphic.style.width, '900px', 'natural width belongs to the local scroll track')
  assert.equal(svg.style.width, '100%')
  assert.equal(svg.style.maxWidth, '100%')
  assert.equal(svg.style.height, 'auto')
  assert.equal(svg.style.maxHeight, '360px', 'inline diagrams have a height limit')
  assert.equal(svg.getAttribute('width'), null)
}

// --- A detached pane is skipped, even when the next pane needs a queued source ---
{
  let release
  const started = []
  setDiagramEngine({
    async render(_id, source) {
      started.push(source)
      if (source === 'active')
        await new Promise((resolve) => {
          release = resolve
        })
      return '<svg></svg>'
    }
  })
  const old = pane('active', 'stale', 'shared')
  const oldDone = renderDiagrams(old)
  while (!release) await Promise.resolve()
  old.remove()
  const next = pane('new', 'shared')
  const nextDone = renderDiagrams(next)
  release()
  await Promise.all([oldDone, nextDone])
  assert.deepEqual(started, ['active', 'new', 'shared'], 'detached work does not block the new pane')
}

// --- A Reading refresh preserves mounted diagrams beyond the cache limit ---
{
  const engine = fakeEngine()
  setDiagramEngine(engine)
  const sources = Array.from({ length: CACHE_SIZE + 2 }, (_, i) => 'graph TD; d' + i)
  const root = pane(...sources)
  await renderDiagrams(root)
  assert.equal(cachedDiagram(sources[0], 'default'), undefined)
  const diagrams = [...root.children]
  const next = placeholders('new diagram', ...sources)
  next.children[1].setAttribute('data-pn-line', '10')
  mountReadingDiagrams(root, next)
  const done = renderDiagrams(root)
  assert.ok(
    diagrams.every((diagram, i) => diagram === root.children[i + 1]),
    'unchanged diagrams retain their DOM'
  )
  assert.equal(diagrams[0].getAttribute('data-pn-line'), '10', 'reused diagrams follow the new line anchors')
  assert.equal(root.children[1].className, 'peernotes-mermaid', 'no flash of raw source')
  await done
  assert.equal(engine.calls.length, sources.length + 1)
}

// --- Desktop theme attributes and Android inline tokens redraw mounted diagrams ---
{
  const engine = fakeEngine()
  setDiagramEngine(engine)
  const root = pane('gantt', 'graph TD; theme')
  root.children[0].clientWidth = 326
  let dark = false
  let notify
  let filter
  globalThis.getComputedStyle = () => ({ backgroundColor: dark ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)' })
  globalThis.MutationObserver = class {
    constructor(callback) {
      notify = callback
    }
    observe(_root, options) {
      filter = options.attributeFilter
    }
    disconnect() {}
  }
  try {
    await renderDiagrams(root)
    let redraw
    const stop = observeDiagramTheme(root, () => {
      redraw = renderDiagrams(root)
    })
    assert.ok(filter.includes('data-mode') && filter.includes('data-theme') && filter.includes('style'))
    dark = true
    notify()
    await redraw
    dark = false
    notify()
    await redraw
    assert.deepEqual(
      engine.calls.map(({ source, theme, width }) => [source, theme, width]),
      [
        ['gantt', 'default', 326],
        ['graph TD; theme', 'default', 0],
        ['gantt', 'dark', 326],
        ['graph TD; theme', 'dark', 0]
      ],
      'mounted diagrams redraw by theme and gantt gets the column width'
    )
    stop()
  } finally {
    delete globalThis.getComputedStyle
    delete globalThis.MutationObserver
  }
}

// --- Android Reading opens the SVG in a keyboard-accessible pan and zoom dialog ---
{
  const root = pane('graph LR; wide')
  const container = root.firstChild
  const svg = new FakeElement('svg')
  svg.style.maxWidth = '900px'
  container.parseSvg = () => svg
  const makeElement = fakeDocument.createElement
  fakeDocument.createElement = (tag) => {
    const el = makeElement(tag)
    el.clientWidth = 320
    return el
  }
  try {
    fillDiagram(container, 'graph LR; wide', { svg: '<svg></svg>' }, undefined, true)
    const button = container.querySelector('button')
    assert.equal(button.getAttribute('aria-label'), 'Open diagram full screen')
    button.listeners.click[0]()
    const dialog = container.querySelector('dialog')
    assert.ok(dialog.open)
    const close = dialog.querySelector('button')
    assert.equal(fakeDocument.activeElement, close, 'opening focuses the close button')
    const viewport = dialog.querySelector('.peernotes-mermaid-viewer-scroll')
    const image = viewport.querySelector('img')
    assert.match(image.src, /^data:image\/svg\+xml/)
    assert.equal(image.style.width, '100%')
    assert.equal(image.style.maxWidth, '900px')
    const touches = (distance) => ({
      touches: [
        { clientX: 0, clientY: 0 },
        { clientX: distance, clientY: 0 }
      ]
    })
    viewport.listeners.touchstart[0](touches(100))
    viewport.listeners.touchmove[0](touches(200))
    assert.equal(image.style.width, '200%', 'pinching enlarges the diagram within its scroll area')
    close.listeners.click[0]()
    assert.equal(container.querySelector('dialog'), null)
    assert.equal(fakeDocument.activeElement, button, 'closing restores focus')
  } finally {
    fakeDocument.createElement = makeElement
  }
}

// --- The cache is bounded --------------------------------------------------------------
{
  setDiagramEngine(fakeEngine())
  for (let i = 0; i <= CACHE_SIZE; i++) await renderDiagram(`graph TD; n${i}`, 'default')
  assert.equal(cachedDiagram('graph TD; n0', 'default'), undefined, 'oldest entry evicted')
  assert.ok(cachedDiagram(`graph TD; n${CACHE_SIZE}`, 'default'))
}

setDiagramEngine(null)
uninstall()
console.log('PASS mermaid-render.test.mjs')
