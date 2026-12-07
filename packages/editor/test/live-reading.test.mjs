import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { buildPreview, CheckboxWidget, ImageWidget, livePreview } from '../src/live-preview.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { scanDecorations, livePreviewClasses } from '../src/live-preview-scan.ts'
import { linkAtOffset, wikilinkMarkers } from '../src/live-preview-plan.ts'
import { scanMermaidBlocks, renderCellHtml } from '../src/live-preview-blocks.ts'

const embedAttachment = (name) =>
  ({
    'photo.png': { hash: 'a'.repeat(64), name: 'photo.png', mime: 'image/png' },
    'Report.pdf': { hash: 'b'.repeat(64), name: 'Report.pdf', mime: 'application/pdf', size: 2048 }
  })[name]
const embedTitle = (name) => (name === 'Note' ? 'Note' : undefined)

test('Reading renders wiki embed images, file cards, note actions and missing targets', () => {
  const { html } = renderMarkdown(
    '![[photo.png|240]] ![[photo.png|80x40]] ![[Report.pdf]] ![[Note]] ![[Note#Roadmap]] ![[<missing>]]',
    { resolveAttachmentName: embedAttachment, resolveNoteTitle: embedTitle }
  )
  assert.match(html, /data-peernotes-attachment="a{64}" data-w="240"/)
  assert.match(html, /data-peernotes-attachment="a{64}" data-w="80" data-h="40"/)
  assert.match(html, /<button[^>]+data-pn-open-attachment="b{64}"[^>]*>.*Report\.pdf.*2\.0 KB/)
  assert.match(html, /<button[^>]+data-wikilink="Note"[^>]*>.*Open/)
  assert.match(html, /<button[^>]+data-wikilink="Note#Roadmap"[^>]*>.*Roadmap.*Open/)
  assert.match(html, /Not found: &lt;missing&gt;/)
  const image = renderMarkdown('![[photo.png|240]]', {
    resolveAttachmentName: embedAttachment,
    imageUrl: () => 'data:image/png;base64,AAAA'
  }).html
  assert.match(image, /<img src="data:image\/png;base64,AAAA" alt="photo\.png"[^>]+width:240px/)
  assert.match(
    renderCellHtml('![[Note#Roadmap]]', false, undefined, { resolveNoteTitle: embedTitle }),
    /data-wikilink="Note#Roadmap"/
  )
})

test('Live replaces wiki embeds with the Reading widgets when the caret leaves', () => {
  const doc = '![[photo.png|80x40]] ![[Report.pdf]] ![[Note#Roadmap]] ![[missing]]'
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('photo') },
    extensions: [
      markdown({ base: markdownLanguage }),
      livePreview({ resolveAttachmentName: embedAttachment, resolveNoteTitle: embedTitle })
    ]
  })
  const widgets = (hasFocus) => {
    const { decorations } = buildPreview({ state, visibleRanges: [{ from: 0, to: doc.length }], hasFocus })
    const found = []
    decorations.between(0, doc.length, (_from, _to, decoration) => {
      if (decoration.spec.widget?.markup) found.push(decoration.spec.widget.markup)
    })
    return found.join('')
  }
  assert.doesNotMatch(widgets(true), /data-peernotes-attachment/)
  assert.match(widgets(false), /data-peernotes-attachment="a{64}" data-w="80" data-h="40"/)
  assert.match(widgets(true), /data-pn-open-attachment="b{64}"/)
  assert.match(widgets(true), /data-wikilink="Note#Roadmap"/)
  assert.match(widgets(true), /Not found: missing/)
})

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
