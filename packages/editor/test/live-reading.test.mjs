import assert from 'node:assert/strict'
import { test } from 'node:test'
import katex from 'katex'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { buildPreview, CheckboxWidget, ImageWidget, livePreview, setFocusEffect } from '../src/live-preview.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { scanDecorations, livePreviewClasses } from '../src/live-preview-scan.ts'
import { linkAtOffset, wikilinkMarkers } from '../src/live-preview-plan.ts'
import { scanMermaidBlocks, renderCellHtml } from '../src/live-preview-blocks.ts'
import { fakeDocument } from './fake-dom.mjs'

test('parsed link destinations and references agree with Reading', () => {
  const text =
    '[one](https://example.org/a(b)c) [two](<https://example.org/a(b)>) https://example.org/end?field=1. [Docs][ref] [ref][] [ref]\n\n[ref]: https://example.org/ref'
  const hrefs = [...renderMarkdown(text).html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
  assert.equal(hrefs.length, 6)
  assert.deepEqual(
    ['one', 'two', '/end', 'Docs', '[ref][]', '[ref]\n'].map(
      (part) => linkAtOffset(text, text.indexOf(part) + 2)?.href
    ),
    hrefs
  )
  for (const literal of ['`[[Code]]`', '\\[[Escaped]]']) {
    assert.doesNotMatch(renderMarkdown(literal).html, /data-wikilink/)
    assert.equal(linkAtOffset(literal, 4), null)
  }
})

test('only literal task markers in the first list paragraph become checkboxes', () => {
  const text = '3. [x] One\n\n- \\[x]\n- [x]**tight**\n- # [x] Heading'
  const count = (renderMarkdown(text).html.match(/type="checkbox"/g) ?? []).length
  assert.equal(count, 1)
  assert.equal(scanDecorations(text).filter((item) => item.class === livePreviewClasses.taskBox).length, count)
})

test('nested callouts keep title and body text in Reading and appear in Live', () => {
  const text = '> >\n> > [!tip] &amp; \\*\n> > Body &amp; \\*'
  const { html } = renderMarkdown(text)
  assert.match(html, /class="callout callout-tip"/)
  assert.match(html, /&amp; \*<\/p>/)
  assert.match(html, /Body &amp; \*/)
  assert.equal(scanDecorations(text).filter((item) => item.class === livePreviewClasses.calloutMarker).length, 1)
})

test('invalid fences and HTML leave Markdown visible, and real code stays literal', () => {
  const ticks = '`'.repeat(3)
  const text = [
    ticks + 'js`oops',
    '',
    '<div>',
    '# Heading',
    '',
    '    [[hidden]] ==hidden== **hidden**',
    '',
    '> ' + ticks,
    '> [[hidden]] ==hidden== **hidden**',
    '> ' + ticks,
    '',
    '- ' + ticks,
    '  [[hidden]] ==hidden== **hidden**',
    '  ' + ticks
  ].join('\n')
  const { html } = renderMarkdown(text)
  assert.match(html, /&lt;div&gt;/)
  assert.match(html, /<h1>Heading<\/h1>/)
  assert.doesNotMatch(html, /data-wikilink|<mark>|<strong>/)
  const spans = scanDecorations(text)
  assert.ok(spans.some((s) => s.class === livePreviewClasses.heading1))
  assert.ok(spans.every((s) => s.to <= text.indexOf('    [[')))
})

test('table cells use Reading inline syntax', () => {
  const cells = ['\\*literal\\*', '``a`b``', '[link](https://example.org/a__b__c)', '![image](img.png)', '== spaced ==']
  for (const cell of cells) {
    const reading = renderMarkdown('| a |\n| - |\n| ' + cell + ' |').html.match(/<td>(.*?)<\/td>/)?.[1]
    assert.equal(renderCellHtml(cell).replace(' rel="noopener noreferrer"', ''), reading)
  }
})

test('wikilink labels and nested and multiline highlight agree with Reading', () => {
  const text = '**see [[Page| ]] [[Page#Part]] ==marked==**\n\n==two\nlines== and \\==escaped=='
  const { html } = renderMarkdown(text)
  const marks = [...html.matchAll(/<mark>([^<]+)<\/mark>/g)].map((m) => m[1])
  const scan = scanDecorations(text)
  assert.deepEqual(
    scan.filter((s) => s.class === livePreviewClasses.highlight).map((s) => text.slice(s.from + 2, s.to - 2)),
    marks
  )
  assert.deepEqual(
    scan
      .filter((s) => s.class === livePreviewClasses.wikilink)
      .map((s) => {
        const src = text.slice(s.from, s.to)
        const hidden = wikilinkMarkers(src, 0)
        return [...src].filter((_, i) => !hidden.some(({ from, to }) => from <= i && i < to)).join('')
      }),
    [...html.matchAll(/data-wikilink="[^"]+"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1])
  )
})

test('nested headings and tags after quote markers and nonbreaking spaces agree with Reading', () => {
  const text = '> # Quote\n> #tag and #next\n\n- ## List'
  const { html } = renderMarkdown(text)
  for (const n of [1, 2]) assert.match(html, new RegExp('<h' + n + '>'))
  assert.equal(scanDecorations(text).filter((s) => /peernotes-h[12]/.test(s.class)).length, 2)
  assert.equal(
    scanDecorations(text).filter((s) => s.class === livePreviewClasses.tag).length,
    [...html.matchAll(/data-tag=/g)].length
  )
})

test('only closed Mermaid fences become diagrams in Live', () => {
  const f = '`'.repeat(3)
  const text = [
    '> ' + f + 'mermaid',
    '> graph TD',
    '> ' + f,
    '',
    '- item',
    '  - ' + f + 'mermaid',
    '    graph LR',
    '    ' + f,
    '',
    f + '`text',
    f + 'mermaid',
    'graph XX',
    f,
    f + '`'
  ].join('\n')
  const diagrams = [...renderMarkdown(text).html.matchAll(/<div class="mermaid">([^<]*)<\/div>/g)].map((m) => m[1])
  assert.equal(diagrams.length, 2)
  assert.deepEqual(
    scanMermaidBlocks(text).map((b) => b.source),
    diagrams
  )
  assert.ok(scanDecorations(f + 'mermaid\nunfinished\n\n# After').some((s) => s.class === livePreviewClasses.heading1))
})

function editorState(doc, selection = { anchor: 0 }) {
  return EditorState.create({ doc, selection, extensions: [markdown({ base: markdownLanguage }), livePreview()] })
}

function inlineDecorations(state, hasFocus = false, visibleRanges = [{ from: 0, to: state.doc.length }]) {
  return buildPreview({ state, hasFocus, visibleRanges })
}

function ranges(set, state) {
  const result = []
  set.between(0, state.doc.length, (from, to, value) => result.push({ from, to, ...value.spec }))
  return result
}

test('Live draws a task checkbox and styles parsed link labels', () => {
  const text = '3. [x] One\n\n[Docs][ref]\n\n[ref]: <https://example.org/a(b)>'
  const state = editorState(text)
  const decorations = ranges(inlineDecorations(state).decorations, state)
  assert.match(renderMarkdown(text).html, /type="checkbox"[^>]* checked/)
  assert.ok(decorations.some((d) => d.widget instanceof CheckboxWidget && d.widget.checked))
  assert.match(renderMarkdown(text).html, /href="https:\/\/example\.org\/a\(b\)">Docs/)
  assert.ok(decorations.some((d) => d.class === 'peernotes-link' && text.slice(d.from, d.to) === 'Docs'))
})

test('quoted tables have the same cells and row boundaries as Reading', () => {
  const text = '> | a | b |\r\n> | - | -: |\r\n> | *c* | d |'
  const state = editorState(text)
  const widgets = state
    .facet(EditorView.decorations)
    .flatMap((set) => (typeof set === 'function' ? [] : ranges(set, state)))
  const table = widgets.find((d) => d.widget?.table)?.widget.table
  const reading = renderMarkdown(text).html
  assert.match(reading, /<blockquote>\n<table>/)
  assert.deepEqual(
    table?.header.map((c) => c.text),
    [...reading.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1])
  )
  assert.deepEqual(
    table?.rows[0].map((c) => renderCellHtml(c.text)),
    [...reading.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1])
  )
})

test('single-column tables keep Reading boundaries in quotes and before indented code', () => {
  for (const text of ['> | a |\n> ---', '| a |\n---\n    code']) {
    const state = editorState(text)
    const widgets = state
      .facet(EditorView.decorations)
      .flatMap((set) => (typeof set === 'function' ? [] : ranges(set, state)))
    const table = widgets.find((d) => d.widget?.table)?.widget.table
    const { html } = renderMarkdown(text)
    assert.match(html, /<table>[\s\S]*<th>a<\/th>/)
    assert.deepEqual(
      table?.header.map((c) => c.text),
      ['a']
    )
    assert.deepEqual(table?.rows, [])
    if (text.endsWith('code')) assert.match(html, /<pre><code>code/)
  }
})

test('Live image widgets use Reading destinations, alt text and size', () => {
  const text = '![Alt|120](url\\(b\\).png)\n\n![Alt|**120**](image.png)'
  const state = editorState(text)
  const images = ranges(inlineDecorations(state).decorations, state).flatMap((d) =>
    d.widget instanceof ImageWidget ? [[d.widget.src, d.widget.alt, String(d.widget.size?.width)]] : []
  )
  const reading = [...renderMarkdown(text).html.matchAll(/<img src="([^"]*)" alt="([^"]*)" style="width:(\d+)px/g)]
  assert.equal(reading.length, 2)
  assert.deepEqual(
    images,
    reading.map((m) => m.slice(1))
  )
})

test('Live hides backslash breaks and decodes entities off the cursor line', () => {
  const text = '<div>\n# Heading\n\nA &amp; B\\\r\nSecond'
  const state = editorState(text, { anchor: text.indexOf('&') })
  const offLine = ranges(inlineDecorations(state).atomic, state)
  const onLine = ranges(inlineDecorations(state, true).atomic, state)
  assert.match(renderMarkdown(text).html, /&lt;div&gt;[\s\S]*<h1>Heading<\/h1>[\s\S]*A &amp; B<br>\nSecond/)
  assert.ok(offLine.some((d) => text.slice(d.from, d.to) === '&amp;' && d.widget?.text === '&'))
  assert.ok(offLine.some((d) => text.slice(d.from, d.to) === '\\'))
  assert.ok(onLine.every((d) => text.slice(d.from, d.to) !== '\\' && text.slice(d.from, d.to) !== '&amp;'))
})

test('a keystroke updates visible Live decorations on a 100 KB note in under 50 ms', (t) => {
  const paragraph = '[[Page]] ==x== **b** *i* #tag `c`\n\n'
  const text = paragraph.repeat(Math.ceil(102400 / paragraph.length))
  let state = editorState(text)
  const visible = [{ from: 0, to: 1500 }]
  const times = []
  for (let i = 0; i < 12; i++) {
    const started = performance.now()
    state = state.update({ changes: { from: 15, insert: 'x' } }).state
    state.facet(EditorView.decorations)
    const built = inlineDecorations(state, true, visible)
    const elapsed = performance.now() - started
    assert.ok(built.atomic.size > 0)
    if (i >= 3) times.push(elapsed)
  }
  const median = times.sort((a, b) => a - b)[Math.floor(times.length / 2)]
  t.diagnostic(`Median decoration update: ${median.toFixed(2)} ms`)
  assert.ok(median < 50, `Median decoration update was ${median.toFixed(2)} ms`)
})

function mathWidgets(state, hasFocus = false, visibleRanges) {
  return [...state.facet(EditorView.decorations), inlineDecorations(state, hasFocus, visibleRanges).decorations]
    .flatMap((set) => (typeof set === 'function' ? [] : ranges(set, state)))
    .filter((d) => d.widget?.constructor.name === 'MathWidget')
}

test('Live previews inline math off the caret and uses Reading delimiter rules', () => {
  const text = 'Prices $5 and $10.\n\n$AAPL/$MSFT\n\n`$x$` and \\$x.\n\nmath $2+2$ and $\\alpha$.'
  const state = editorState(text, { anchor: text.indexOf('2+2') })
  assert.deepEqual(
    mathWidgets(state).map((d) => state.sliceDoc(d.from, d.to)),
    ['$2+2$', '$\\alpha$']
  )
  assert.deepEqual(
    mathWidgets(state, true).map((d) => state.sliceDoc(d.from, d.to)),
    ['$\\alpha$']
  )
  assert.deepEqual(mathWidgets(state, false, [{ from: 0, to: text.indexOf('math') }]), [])

  const adjacent = editorState('Math $$x$$$y$')
  assert.deepEqual(
    mathWidgets(adjacent).map((d) => adjacent.sliceDoc(d.from, d.to)),
    ['$$x$$', '$y$']
  )
})

test('Live replaces display math and previews changes below the visible source while editing', () => {
  const text = 'Intro\n$$\nx^2\n$$\n\n- $$y^2$$\n\n> $$\n> z^2\n> $$'
  let state = editorState(text, { anchor: text.indexOf('x^2') })
  const [first, list, quote] = mathWidgets(state)
  assert.equal(first.block, true)
  assert.equal(state.sliceDoc(first.from, first.to), '$$\nx^2\n$$')
  assert.equal(state.sliceDoc(list.from, list.to), '$$y^2$$')
  assert.equal(quote.widget.formula.source, 'z^2')

  state = state.update({ effects: setFocusEffect.of(true) }).state
  const [preview] = mathWidgets(state, true)
  assert.equal(preview.from, first.to)
  assert.equal(preview.to, first.to)
  assert.equal(preview.side, 1)
  assert.equal(preview.widget.formula.source, 'x^2')
  state = state.update({ changes: { from: text.indexOf('2'), to: text.indexOf('2') + 1, insert: '3' } }).state
  assert.equal(mathWidgets(state, true)[0].widget.formula.source, 'x^3')
})

test('Live math can be disabled and stays rendered in a focused read-only note', () => {
  const text = '$2+2$\n\n$$x^2$$'
  const selection = { anchor: 2 }
  let state = EditorState.create({ doc: text, selection, extensions: [livePreview({ math: false })] })
  assert.deepEqual(mathWidgets(state, true), [])
  state = EditorState.create({ doc: text, selection, extensions: [EditorState.readOnly.of(true), livePreview()] })
  state = state.update({ effects: setFocusEffect.of(true) }).state
  assert.equal(mathWidgets(state, true).length, 2)
})

test('Live math renders on mount, caches output and opens editable source', (t) => {
  const render = t.mock.method(katex, 'renderToString')
  const state = editorState('$x+1$ then $x+1$\n\n$$x^{\n$$')
  const [error, first, repeat] = mathWidgets(state)
  assert.equal(render.mock.callCount(), 0)

  let anchor
  let focused = false
  const view = {
    state,
    dom: { ownerDocument: fakeDocument },
    posAtDOM: () => first.from + 2,
    dispatch: (spec) => {
      anchor = spec.selection.anchor
    },
    focus: () => {
      focused = true
    }
  }
  const button = first.widget.toDOM(view).querySelector('button')
  assert.equal(button.type, 'button')
  assert.equal(button.getAttribute('aria-label'), 'Edit equation x+1')
  assert.match(button.innerHTML, /class="katex-mathml"/)
  assert.equal(repeat.widget.toDOM(view).querySelector('button').innerHTML, button.innerHTML)
  assert.equal(render.mock.callCount(), 1)
  button.listeners.click[0]()
  assert.equal(anchor, first.from + 3)
  assert.equal(focused, true)
  assert.match(error.widget.toDOM(view).querySelector('button').innerHTML, /class="katex-error"/)

  const readOnly = EditorState.create({ doc: '$x+1$', extensions: [EditorState.readOnly.of(true), livePreview()] })
  const rendered = mathWidgets(readOnly)[0].widget.toDOM({ ...view, state: readOnly })
  assert.match(rendered.innerHTML, /class="katex-mathml"/)
  assert.equal(rendered.querySelector('button'), null)
})

test('Live display math ignores front matter and recovers when a closing delimiter is added', () => {
  const prefix = '---\nexample: |\n  $$\n---\n\n'
  const text = prefix + '$$\nx^2\n\n' + 'text\n\n'.repeat(500) + '# After'
  let state = editorState(text)
  assert.deepEqual(mathWidgets(state), [])
  assert.ok(ranges(inlineDecorations(state).decorations, state).some((d) => d.class === 'peernotes-h1'))
  state = state.update({ changes: { from: state.doc.length, insert: '\n$$' } }).state
  assert.equal(mathWidgets(state).length, 1)
  assert.equal(mathWidgets(state)[0].from, prefix.length)

  const closed = editorState(prefix + '$$y^2$$')
  assert.equal(mathWidgets(closed)[0].widget.formula.source, 'y^2')
})
