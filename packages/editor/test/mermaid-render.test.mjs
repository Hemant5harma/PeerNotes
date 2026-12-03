// Mermaid diagram rendering.
// Orchestration around Mermaid (src/mermaid-render.ts) with a fake engine:
// Node has no layout, so the real drawing is checked by hand (test matrix U-3).

import assert from 'node:assert/strict'
import { FakeElement, install, uninstall } from './fake-dom.mjs'
import {
  CACHE_SIZE,
  MAX_ERROR_LENGTH,
  cachedDiagram,
  colorLuminance,
  errorMessage,
  fillDiagram,
  mermaidConfig,
  pickTheme,
  renderDiagram,
  renderDiagrams,
  setDiagramEngine
} from '../src/mermaid-render.ts'

install()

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
    async render(id, source, theme) {
      calls.push({ id, source, theme })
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
function pane(...sources) {
  const root = new FakeElement('div')
  for (const s of sources) {
    const div = new FakeElement('div')
    div.className = 'mermaid'
    div.textContent = s // what the browser yields for the escaped placeholder text
    root.appendChild(div)
  }
  return root
}

// --- Hardening config --------------------------------------------------------
for (const theme of ['default', 'dark']) {
  const c = mermaidConfig(theme)
  assert.equal(c.securityLevel, 'strict')
  assert.equal(c.startOnLoad, false)
  assert.equal(c.htmlLabels, false)
  assert.equal(c.flowchart.htmlLabels, false)
  assert.equal(c.suppressErrorRendering, true)
  assert.equal(c.theme, theme)
  assert.ok(c.maxTextSize > 0 && c.maxEdges > 0)
  for (const k of ['securityLevel', 'htmlLabels', 'flowchart', 'maxTextSize', 'maxEdges', 'secure']) {
    assert.ok(c.secure.includes(k), `secure locks ${k}`)
  }
}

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
assert.equal(errorMessage(new Error('Parse error\n  on line 2')), 'Parse error on line 2')
assert.equal(errorMessage('x'.repeat(500)).length, MAX_ERROR_LENGTH)
assert.equal(errorMessage(undefined), 'Unknown error')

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
  let current = true
  const done = renderDiagrams(root, () => current)
  current = false
  await done
  assert.ok(root.childNodes[0].classList.contains('peernotes-mermaid-pending'), 'stale result not applied')
}

// --- fillDiagram keeps a wide SVG at its natural width ---------------------------------
{
  const container = new FakeElement('div')
  const svg = new FakeElement('svg')
  svg.style.maxWidth = '900px'
  svg.setAttribute('width', '100%')
  // Stand in for innerHTML parsing: the setter is a plain property here.
  container.querySelector = () => svg
  fillDiagram(container, 'graph LR; wide', { svg: '<svg></svg>' })
  assert.equal(svg.style.width, '900px')
  assert.equal(svg.style.maxWidth, 'none')
  assert.equal(svg.getAttribute('width'), null)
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
