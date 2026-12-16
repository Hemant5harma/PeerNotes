import assert from 'node:assert/strict'
import { test } from 'node:test'
import katex from 'katex'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import {
  buildPreview,
  AttachmentResolverPlugin,
  calloutFolds,
  CheckboxWidget,
  ImageWidget,
  livePreview,
  openAttachmentLink,
  setFocusEffect
} from '../src/live-preview.ts'
import { computeContext } from '../src/context.ts'
import { renderMarkdown, splitWikilinkTarget } from '../src/markdown.ts'
import { bindReadingFootnotes } from '../src/reading-footnotes.ts'
import { highlightSyntax, parseLiveMarkdown, scanDecorations, livePreviewClasses } from '../src/live-preview-scan.ts'
import { linkAtOffset, wikilinkMarkers } from '../src/live-preview-plan.ts'
import { scanFrontMatter, scanMermaidBlocks, renderCellHtml } from '../src/live-preview-blocks.ts'
import { fakeDocument, install, uninstall } from './fake-dom.mjs'

test('Wikilink preview renders only the selected heading section and at most twelve lines', async () => {
  const { buildWikilinkPreview } = await import('../src/wikilink-hover.ts')
  const body = [
    '---',
    'private: front matter',
    '---',
    '# Before',
    'Earlier text',
    '```md',
    '## Roadmap',
    'Fake heading',
    '```',
    '## Roadmap',
    '**First** item',
    '### Details',
    'More details',
    '## Later',
    'Later text'
  ].join('\n')
  const preview = buildWikilinkPreview({ title: 'Project', body }, 'roadmap')
  assert.equal(preview.title, 'Project')
  assert.match(preview.html, /<h2>Roadmap<\/h2>/)
  assert.match(preview.html, /<strong>First<\/strong>/)
  assert.match(preview.html, /More details/)
  assert.doesNotMatch(preview.html, /private|Earlier text|Fake heading|Later text/)
  const long = Array.from({ length: 13 }, (_, index) => `Line ${index + 1}.`).join('\n')
  assert.match(buildWikilinkPreview({ title: 'Long', body: long }, '').html, /Line 12\./)
  assert.doesNotMatch(buildWikilinkPreview({ title: 'Long', body: long }, '').html, /Line 13\./)
})

test('Wikilink previews use the same escaped targets in Reading and Live', async () => {
  const { buildWikilinkPreview } = await import('../src/wikilink-hover.ts')
  const source = String.raw`[[Project\#2#Week \#1|Status]]`
  const readingTarget = /data-wikilink="([^"]+)"/.exec(renderMarkdown(source).html)?.[1]
  const live = linkAtOffset(source, source.indexOf('Status'))
  assert.equal(live?.kind, 'wikilink')
  assert.equal(live.target, readingTarget)

  const { page, heading } = splitWikilinkTarget(live.target)
  assert.equal(page, 'Project#2')
  const preview = buildWikilinkPreview({ title: page, body: '# Before\nSkip\n# Week #1\nKeep\n# Next\nSkip' }, heading)
  assert.match(preview.html, /<h1>Week #1<\/h1>/)
  assert.match(preview.html, /Keep/)
  assert.doesNotMatch(preview.html, /Skip/)
})

test('Wikilink preview renders only already-resolved attachment images and escapes raw HTML', async () => {
  const { buildWikilinkPreview } = await import('../src/wikilink-hover.ts')
  const hash = 'a'.repeat(64)
  const body = [
    '<script>alert(1)</script>',
    '![Web](https://example.com/web.png) ![Relative](file.png) ![Data](data:image/png;base64,AAAA)',
    `![Resolved](attachment:${hash}) ![Pending](attachment:${'b'.repeat(64)}) ![[photo.png]]`
  ].join('\n\n')
  const { html } = buildWikilinkPreview({ title: 'Images', body }, '', {
    imageUrl: (id) => (id === hash ? 'data:image/png;base64,BBBB' : undefined),
    resolveAttachmentName: (name) => (name === 'photo.png' ? { hash, name, mime: 'image/png' } : undefined)
  })
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script|https:\/\/example|src="file.png"|AAAA/)
  assert.equal(html.match(/<img /g)?.length, 2)
  assert.equal(html.match(/src="data:image\/png;base64,BBBB"/g)?.length, 2)
})

test('Live link hint is shown at most three times across editor sessions', async () => {
  const { takeLiveLinkHint } = await import('../src/wikilink-hover.ts')
  const values = new Map()
  const storage = () => ({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  })
  assert.deepEqual(
    Array.from({ length: 5 }, () => takeLiveLinkHint(storage())),
    [true, true, true, false, false]
  )
  const key = values.keys().next().value
  values.set(key, 'invalid')
  assert.equal(takeLiveLinkHint(storage()), true)
  assert.equal(values.get(key), '1')
})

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
    renderCellHtml('![[Note#Roadmap]]', false, undefined, undefined, { resolveNoteTitle: embedTitle }),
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

test('Android Reading and Live send file links to the native attachment bridge', () => {
  const hash = 'b'.repeat(64)
  const doc = `[**Report**](attachment:${hash})`
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), livePreview({ mobile: true })]
  })
  const { decorations } = buildPreview({ state, visibleRanges: [{ from: 0, to: doc.length }], hasFocus: false })
  const widgets = []
  decorations.between(0, doc.length, (_from, _to, decoration) => widgets.push(decoration.spec.widget?.markup))
  const link = new RegExp(`<a href="attachment:${hash}"[^>]*><strong>Report</strong></a>`)
  assert.match(widgets.join(''), link)
  assert.match(renderMarkdown(doc, { mobileReading: true }).html, link)

  const anchor = fakeDocument.createElement('a')
  anchor.setAttribute('href', `attachment:${hash}`)
  anchor.closest = () => anchor
  let dispatched
  anchor.dispatchEvent = (event) => (dispatched = event)
  let prevented = false
  assert.equal(openAttachmentLink({ target: anchor, preventDefault: () => (prevented = true) }), true)
  assert.equal(prevented, true)
  assert.equal(dispatched.type, 'peernotes:open-attachment')
  assert.equal(dispatched.bubbles, true)
  assert.deepEqual(dispatched.detail, { hash })
})

test('Android Live renders a multiline attachment link without replacing a line break', () => {
  const hash = 'b'.repeat(64)
  const doc = `[Quarterly\nreport](attachment:${hash})`
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage }), livePreview({ mobile: true })]
  })
  const { decorations } = buildPreview({ state, visibleRanges: [{ from: 0, to: doc.length }], hasFocus: false })
  const anchors = []
  decorations.between(0, doc.length, (from, to, decoration) => {
    assert.ok(to <= state.doc.lineAt(from).to)
    const markup = decoration.spec.widget?.markup
    if (markup) anchors.push(markup)
  })
  assert.equal(anchors.length, 1)
  assert.match(anchors[0], new RegExp(`<a href="attachment:${hash}"[^>]*>Quarterly\\s+report</a>`))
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
    if (text.endsWith('code')) assert.match(html, /<pre tabindex="0"><code>code/)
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

function blockDecorations(state) {
  return state.facet(EditorView.decorations).flatMap((set) => (typeof set === 'function' ? [] : ranges(set, state)))
}

test('Reading numbers footnotes by first reference and links back to every occurrence', () => {
  const text = [
    'First[^note], second[^1], again[^note], missing[^missing], `[^note]`, and \\[^note].',
    '',
    '[^1]: Other',
    '[^note]: A **definition**.',
    '    Across two lines.',
    '',
    '    Another paragraph with <script>.',
    '',
    'Ordinary text outside the definition.'
  ].join('\n')
  for (const mobileReading of [false, true]) {
    const { html } = renderMarkdown(text, { mobileReading })
    assert.deepEqual(
      [...html.matchAll(/class="pn-footnote-ref"[^>]*>(\d+)<\/a>/g)].map((m) => m[1]),
      ['1', '2', '1']
    )
    assert.match(html, /missing\[\^missing\], <code>\[\^note\]<\/code>, and \[\^note\]/)
    assert.ok(html.indexOf('Ordinary text') < html.indexOf('class="pn-footnotes"'))
    assert.match(html, /<strong>definition<\/strong>\.\nAcross two lines\./)
    assert.match(html, /<p>Another paragraph with &lt;script&gt;\.<\/p>/)
    for (const id of ['1-1', '1-2', '2-1']) {
      assert.match(html, new RegExp('id="pn-fnref-' + id + '"'))
      assert.match(html, new RegExp('href="#pn-fnref-' + id + '"[^>]*>↩</a>'))
    }
  }
})

test('Live replaces resolved footnotes off the caret and leaves their definitions editable', () => {
  const text =
    'First[^note] and [^1], [^missing], `[^note]` and \\[^note]\n[^1]: Other\n[^note]: Definition\n    continuation'
  const state = editorState(text, { anchor: text.indexOf('[^note]') + 3 })
  const numbers = (focused) =>
    ranges(inlineDecorations(state, focused).atomic, state)
      .filter((d) => d.widget?.number !== undefined)
      .map((d) => [text.slice(d.from, d.to), d.widget.number])
  assert.deepEqual(numbers(false), [
    ['[^note]', 1],
    ['[^1]', 2]
  ])
  assert.deepEqual(numbers(true), [['[^1]', 2]])
  assert.deepEqual(
    ranges(inlineDecorations(state).decorations, state)
      .filter((d) => d.class === 'peernotes-footnote-definition')
      .map((d) => state.doc.lineAt(d.from).text),
    ['[^1]: Other', '[^note]: Definition', '    continuation']
  )
})

test('Live keeps footnote markers inside links literal while the editor reports highlights', () => {
  const doc = '==highlight== [See [^linked]](https://example.com) and text[^note].\n\n[^linked]: Linked\n[^note]: Note'
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('highlight') + 1 },
    extensions: [markdown({ base: markdownLanguage, extensions: [highlightSyntax] })]
  })
  assert.equal(computeContext(state, null).formatting.highlight, true)

  const { footnotes } = parseLiveMarkdown(doc)
  assert.equal(footnotes.get('linked')?.number, 0)
  assert.equal(footnotes.get('note')?.number, 1)
})

test('Reading renders nested foldable callouts with independent default states', () => {
  const text = '> [!tip]- Parent\n> Body\n>\n> > [!note]+ Child\n> > Nested body\n\n> [!info] Plain'
  const { html } = renderMarkdown(text)
  assert.match(
    html,
    /<details class="callout callout-tip"[^>]*>\n<summary class="callout-title" aria-expanded="false">Parent<\/summary>/
  )
  assert.match(
    html,
    /<details class="callout callout-note"[^>]* open[^>]*>\n<summary class="callout-title" aria-expanded="true">Child<\/summary>/
  )
  assert.match(html, /Nested body<\/p>\n<\/details>\n<\/details>/)
  assert.doesNotMatch(html, /<details class="callout callout-tip"[^>]* open/)
  assert.match(html, /<div class="callout callout-info"[^>]*>/)
})

test('Live callout buttons fold nested bodies independently without editing the note', () => {
  const text = '> [!tip]+ Parent\n> Body\n>\n> > [!note]- Child\n> > Nested body\n\nAfter'
  const mode = new Compartment()
  let state = EditorState.create({ doc: text, extensions: [calloutFolds, mode.of(livePreview())] })
  const view = {
    dom: { ownerDocument: fakeDocument },
    get state() {
      return state
    },
    posAtDOM(dom) {
      return dom.calloutPosition
    },
    dispatch(spec) {
      const tr = state.update(spec)
      assert.equal(tr.docChanged, false)
      state = tr.state
    }
  }
  function toggle(label, expanded) {
    const decoration = ranges(inlineDecorations(state).decorations, state).find((d) => d.widget?.title === label)
    assert.ok(decoration, label)
    const button = decoration.widget.toDOM(view)
    button.calloutPosition = decoration.from
    assert.equal(button.tagName, 'BUTTON')
    assert.equal(button.getAttribute('aria-expanded'), String(expanded))
    button.listeners.click[0]()
  }
  const hidden = () =>
    blockDecorations(state)
      .filter((d) => d.block !== true)
      .map((d) => text.slice(d.from, d.to))
  install()
  try {
    assert.deepEqual(hidden(), ['\n> > Nested body'])
    toggle('Child', false)
    assert.deepEqual(hidden(), [])
    toggle('Parent', true)
    assert.deepEqual(hidden(), ['\n> Body\n>\n> > [!note]- Child\n> > Nested body'])
    toggle('Parent', false)
    assert.deepEqual(hidden(), [], 'the child stays open')
    view.dispatch({ effects: mode.reconfigure([]) })
    view.dispatch({ effects: mode.reconfigure(livePreview()) })
    assert.deepEqual(hidden(), [], 'the note remembers folds across mode switches')
    assert.equal(state.doc.toString(), text)
  } finally {
    uninstall()
  }
})

test('Live footnote activation reveals its definition inside a closed callout', () => {
  const text = 'Reference[^note]\n\n> [!tip]- Parent\n> [^note]: Definition'
  const parent = fakeDocument.createElement('div')
  for (const activation of [{ ctrlKey: true }, { metaKey: true }, { detail: 0 }, { mobile: true }]) {
    let state = editorState(text)
    parent.classList.toggle('pn-mobile-editor', activation.mobile === true)
    const view = {
      dom: { ownerDocument: fakeDocument, parentElement: parent },
      get state() {
        return state
      },
      dispatch(spec) {
        const tr = state.update(spec)
        assert.equal(tr.docChanged, false)
        state = tr.state
      },
      focus() {}
    }
    assert.equal(blockDecorations(state).length, 1)
    const widget = ranges(inlineDecorations(state).atomic, state).find((d) => d.widget?.number === 1).widget
    const button = widget.toDOM(view)
    assert.equal(button.getAttribute('aria-label'), 'Go to footnote 1')
    button.listeners.click[0]({ detail: 1, ...activation })
    assert.equal(state.selection.main.head, text.indexOf('[^note]:'))
    assert.equal(blockDecorations(state).length, 0)
  }
})

test('Reading previews a footnote on hover or tap and follows its links with the keyboard', () => {
  for (const mobile of [false, true]) {
    const pane = fakeDocument.createElement('div')
    pane.ownerDocument = {
      documentElement: { clientWidth: 400, clientHeight: 800 },
      createElement(tag) {
        const element = fakeDocument.createElement(tag)
        element.getBoundingClientRect = () => ({ width: 160, height: 80 })
        return element
      }
    }
    const reference = fakeDocument.createElement('a')
    reference.className = 'pn-footnote-ref'
    reference.setAttribute('href', '#pn-fn-1')
    reference.hash = '#pn-fn-1'
    reference.matches = (selector) => selector === 'a.pn-footnote-ref'
    reference.closest = () => reference
    reference.getBoundingClientRect = () => ({ top: 100, bottom: 148, left: 100 })
    const definition = fakeDocument.createElement('li')
    const body = fakeDocument.createElement('div')
    body.className = 'pn-footnote-body'
    body.textContent = 'The definition'
    definition.append(body)
    const back = fakeDocument.createElement('a')
    back.setAttribute('href', '#pn-fnref-1-1')
    back.closest = () => back
    definition.append(back)
    pane.append(reference, definition)
    pane.querySelector = (selector) => (selector === '#pn-fn-1' ? definition : reference)
    let scrolledTo
    for (const element of [reference, definition])
      element.scrollIntoView = () => {
        scrolledTo = element
      }
    const footnotes = bindReadingFootnotes(pane, mobile)
    const click = (target, detail = 0) => footnotes.click({ target, detail, preventDefault() {} })
    if (mobile) click(reference, 1)
    else pane.listeners.pointerover[0]({ target: reference })
    const popup = pane.children.at(-1)
    assert.equal(popup.className, 'pn-footnote-popup')
    assert.match(popup.textContent, /^The definition/)
    if (mobile) assert.equal(fakeDocument.activeElement, popup.children[1])
    pane.listeners.keydown[0]({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    assert.equal(popup.parentElement, null)
    assert.equal(click(reference), true)
    assert.equal(fakeDocument.activeElement, definition)
    assert.equal(scrolledTo, definition)
    assert.equal(click(back), true)
    assert.equal(fakeDocument.activeElement, reference)
    assert.equal(scrolledTo, reference)
  }
})

test('Live footnotes in table cells use the same numbering as the note body', () => {
  const text =
    '| Heading[^first] |\n| --- |\n| Cell[^second] |\n\nParagraph[^first]\n\n[^first]: First\n[^second]: Second'
  const state = editorState(text)
  const widget = blockDecorations(state).find((decoration) => decoration.widget?.table).widget
  const { header, rows } = widget.table
  assert.match(renderCellHtml(header[0].text, false, {}, widget.footnotes), />1<\/button>/)
  assert.match(renderCellHtml(rows[0][0].text, false, {}, widget.footnotes), />2<\/button>/)
  assert.deepEqual(
    ranges(inlineDecorations(state).atomic, state)
      .map((d) => d.widget?.number)
      .filter(Boolean),
    [1]
  )
})

test('Live table cells keep numbered footnotes when a wiki image finishes loading', async () => {
  const doc = '| Heading |\n| --- |\n| Cell[^note] ![[photo.png\\|80x40]] |\n\n[^note]: Definition'
  const url = 'data:image/png;base64,AAAA'
  let state = EditorState.create({
    doc,
    extensions: [livePreview({ resolveAttachmentName: embedAttachment, resolveAttachment: async () => url })]
  })
  const cell = () => {
    const widget = blockDecorations(state).find((d) => d.widget?.table).widget
    return widget.cellHtml(widget.table.rows[0][0].text)
  }
  assert.match(cell(), /data-pn-live-footnote="note"[^>]*>1<\/button>/)
  assert.match(cell(), /data-peernotes-attachment="a{64}" data-w="80" data-h="40"/)

  const view = {
    visibleRanges: [{ from: 0, to: doc.length }],
    get state() {
      return state
    },
    dispatch(spec) {
      state = state.update(spec).state
    }
  }
  new AttachmentResolverPlugin().update({ state, view })
  await Promise.resolve()
  assert.match(cell(), /data-pn-live-footnote="note"[^>]*>1<\/button>/)
  assert.match(cell(), /<img src="data:image\/png;base64,AAAA"[^>]*width:80px/)
})

test('Reading and Live resolve escaped wiki image names and preserve their dimensions', async () => {
  const name = 'Route|[draft]#.png'
  const hash = 'c'.repeat(64)
  const url = 'data:image/png;base64,AAAA'
  const embed = String.raw`![[Route\|\[draft\]\#.png|80x40]]`
  const table = '| Heading |\n| --- |\n| ' + embed.replace(/\|/g, '\\|') + ' |'
  const doc = embed + '\n\n' + table
  const options = {
    resolveAttachmentName: (target) => (target === name ? { hash, name, mime: 'image/png' } : undefined)
  }
  const dimensions = /data-w="80" data-h="40"/g
  assert.equal([...renderMarkdown(doc, options).html.matchAll(dimensions)].length, 2)

  const requested = []
  let state = EditorState.create({
    doc,
    extensions: [
      livePreview({
        ...options,
        resolveAttachment: async (target) => {
          requested.push(target)
          return url
        }
      })
    ]
  })
  const view = {
    visibleRanges: [{ from: 0, to: doc.length }],
    get state() {
      return state
    },
    dispatch(spec) {
      state = state.update(spec).state
    }
  }
  const inline = () => ranges(inlineDecorations(state).atomic, state).find((d) => d.widget?.markup).widget.markup
  const cell = () => {
    const widget = blockDecorations(state).find((d) => d.widget?.table).widget
    return widget.cellHtml(widget.table.rows[0][0].text)
  }
  assert.match(inline(), /data-w="80" data-h="40"/)
  assert.match(cell(), /data-w="80" data-h="40"/)

  new AttachmentResolverPlugin().update({ state, view })
  await Promise.resolve()
  assert.deepEqual(requested, [hash])
  assert.match(inline(), /<img [^>]+width:80px/)
  assert.match(cell(), /<img [^>]+width:80px/)
})

test('Wiki embeds render next to math in a folded callout and its footnote definition', () => {
  const text = [
    'Reference[^note] and $y$![[Note]].',
    '',
    '> [!tip]- Details',
    '> ![[Report.pdf]]',
    '> [^note]: $x$![[Note#Roadmap]] and `![[literal]]`.',
    '>     Continued with ![[photo.png|80x40]].'
  ].join('\n')
  const options = { resolveAttachmentName: embedAttachment, resolveNoteTitle: embedTitle }
  const html = renderMarkdown(text, options).html
  assert.match(html, /<\/span><button[^>]+data-wikilink="Note"/)
  assert.match(html, /<details[^>]*>[\s\S]*data-pn-open-attachment="b{64}"[\s\S]*<\/details>/)
  assert.match(html, /class="pn-footnote-body"[\s\S]*<\/span><button[^>]+data-wikilink="Note#Roadmap"/)
  assert.match(html, /class="pn-footnote-body"[\s\S]*data-peernotes-attachment="a{64}" data-w="80" data-h="40"/)
  assert.match(html, /<code>!\[\[literal\]\]<\/code>/)

  let state = EditorState.create({ doc: text, extensions: [livePreview(options)] })
  const embeds = () =>
    ranges(inlineDecorations(state).atomic, state)
      .filter((d) => d.widget?.markup)
      .map((d) => state.sliceDoc(d.from, d.to))
  assert.deepEqual(embeds(), ['![[Note]]'])
  assert.deepEqual(
    mathWidgets(state).map((d) => d.widget.formula.source),
    ['y']
  )

  const reference = ranges(inlineDecorations(state).atomic, state).find((d) => d.widget?.number === 1)
  const button = reference.widget.toDOM({
    dom: { ownerDocument: fakeDocument },
    get state() {
      return state
    },
    dispatch(spec) {
      state = state.update(spec).state
    },
    focus() {}
  })
  button.listeners.click[0]({ detail: 0 })
  assert.deepEqual(embeds(), ['![[Note]]', '![[Report.pdf]]', '![[Note#Roadmap]]', '![[photo.png|80x40]]'])
  assert.deepEqual(
    mathWidgets(state).map((d) => d.widget.formula.source),
    ['y', 'x']
  )
})

test('Live footnote continuations stop at the boundary between quoted blocks', () => {
  const text = '> [!tip]- First\n> [^note]: Definition\n>\n>     Continued\n\n> [!note]+ Second\n> Body'
  const state = editorState(text)
  assert.deepEqual(
    blockDecorations(state).map((d) => text.slice(d.from, d.to)),
    ['\n> [^note]: Definition\n>\n>     Continued']
  )
  assert.deepEqual(
    ranges(inlineDecorations(state).decorations, state).flatMap((d) => d.widget?.title ?? []),
    ['First', 'Second']
  )
})

test('Live footnote navigation restores math widgets inside a folded callout', () => {
  const text = [
    'Reference[^note] and $y$.',
    '',
    '> [!tip]- Details',
    '> [^note]: Definition with **$x$** and `$literal$`.',
    '>     Continued with $z$ and $m+',
    '>     n$.',
    '>',
    '> $$',
    '> a^2',
    '> $$'
  ].join('\n')
  let state = editorState(text)
  const formulas = () =>
    mathWidgets(state)
      .map((d) => d.widget.formula.source)
      .sort()
  assert.deepEqual(formulas(), ['y'])
  const reference = ranges(inlineDecorations(state).atomic, state).find((d) => d.widget?.number === 1)
  assert.ok(reference)
  const button = reference.widget.toDOM({
    dom: { ownerDocument: fakeDocument, parentElement: fakeDocument.createElement('div') },
    get state() {
      return state
    },
    dispatch(spec) {
      state = state.update(spec).state
    },
    focus() {}
  })
  button.listeners.click[0]({ detail: 0 })
  assert.deepEqual(formulas(), ['a^2', 'm+\nn', 'x', 'y', 'z'])
  assert.ok(
    ranges(inlineDecorations(state).decorations, state).some((d) => d.class === 'peernotes-footnote-definition')
  )
  const html = renderMarkdown(text).html
  assert.match(html, /class="math-block"[^>]*>[\s\S]*a\^2/)
  assert.match(html, /class="pn-footnotes"[\s\S]*<annotation encoding="application\/x-tex">x<\/annotation>/)
})

test('Markdown attachment links reuse the file card in Reading and Live', () => {
  const doc = '[Report.pdf](attachment:' + 'b'.repeat(64) + ')'
  const card = /<button[^>]+class="pn-embed-card"[^>]+data-pn-open-attachment="b{64}"[^>]*>.*Report\.pdf<\/button>/
  assert.match(renderMarkdown(doc).html, card)
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview()] })
  const { decorations } = buildPreview({ state, visibleRanges: [{ from: 0, to: doc.length }], hasFocus: false })
  const widgets = []
  decorations.between(0, doc.length, (_from, _to, decoration) => widgets.push(decoration.spec.widget?.markup ?? ''))
  assert.match(widgets.join(''), card)
})

test('Reading outlines use the first visible heading or the section above the viewport', async () => {
  const { readingOutlineLine } = await import('../src/reading-scroll.ts')
  let top = 0
  const headings = [
    { line: 3, top: 20, bottom: 40 },
    { line: 8, top: 120, bottom: 140 },
    { line: 20, top: 300, bottom: 320 }
  ].map((heading) => ({
    dataset: { pnLine: String(heading.line) },
    getBoundingClientRect: () => ({ top: heading.top, bottom: heading.bottom })
  }))
  const pane = {
    getBoundingClientRect: () => ({ top, bottom: top + 100 }),
    querySelectorAll: () => headings
  }
  assert.equal(readingOutlineLine(pane), 3)
  top = 70
  assert.equal(readingOutlineLine(pane), 8)
  top = 160
  assert.equal(readingOutlineLine(pane), 8)
  top = 320
  assert.equal(readingOutlineLine(pane), 20)
})

function liveTables(state) {
  return state
    .facet(EditorView.decorations)
    .flatMap((set) => (typeof set === 'function' ? [] : ranges(set, state)))
    .flatMap(({ widget }) => (widget?.table ? [widget.table] : []))
}

test('Live creates no table widget inside display math', () => {
  const table = '| A | B |\n| --- | --- |\n| x | y |'
  const state = editorState('$$\n' + table + '\n$$\n\n' + table)
  assert.equal(mathWidgets(state).length, 1)
  assert.deepEqual(
    liveTables(state).map(({ source }) => source),
    [table]
  )
})

test('Live renders a standalone table with delimiter whitespace or CRLF', () => {
  for (const delimiter of ['| --- | --- | \n', '| --- | --- |\r\n']) {
    const newline = delimiter.endsWith('\r\n') ? '\r\n' : '\n'
    const doc = '| A | B |' + newline + delimiter + '| x | y |'
    const state = EditorState.create({ doc, extensions: [EditorState.lineSeparator.of('\n'), livePreview()] })
    assert.deepEqual(
      liveTables(state).map(({ source }) => source),
      [doc]
    )
  }
})

test('Live keeps the body rows of a quoted one-column table', () => {
  const doc = '> A |\n> ---\n> x |\n> y |\n\nAfter'
  const [table] = liveTables(editorState(doc))
  assert.equal(table.editable, false)
  assert.deepEqual(
    table.rows.map(([cell]) => cell.text),
    ['x', 'y']
  )
  assert.equal(table.to, doc.indexOf('\n\n'))
})

test('Live reuses and maps a table across prose edits in a 200 KiB note', (t) => {
  const paragraph = 'Regular prose with **bold**, $x$, and [[Links]].\n\n'
  const prose = paragraph.repeat(Math.ceil(204800 / paragraph.length))
  const table = '| A | B |\n| --- | --- |\n| x | y |'
  let state = editorState(table + '\n\n' + prose)
  const original = liveTables(state)[0]
  const endOfProse = table.length + paragraph.trimEnd().length + 2
  const visible = [{ from: 0, to: 1500 }]
  const times = []
  for (let i = 0; i < 12; i++) {
    const started = process.cpuUsage()
    state = state.update({ changes: { from: endOfProse + i, insert: i % 2 ? 'x' : ' ' } }).state
    const current = liveTables(state)[0]
    inlineDecorations(state, true, visible)
    const { user, system } = process.cpuUsage(started)
    if (i >= 3) times.push((user + system) / 1000)
    assert.equal(current, original)
  }
  const median = times.sort((a, b) => a - b)[Math.floor(times.length / 2)]
  t.diagnostic(`Median table note update CPU time: ${median.toFixed(2)} ms`)
  assert.ok(median < 100, `Median table note update CPU time was ${median.toFixed(2)} ms`)

  state = editorState(paragraph + table)
  state = state.update({ changes: { from: 2, insert: 'x' } }).state
  const [mapped] = liveTables(state)
  assert.equal(mapped.from, paragraph.length + 1)
  assert.equal(state.sliceDoc(mapped.rows[0][0].from, mapped.rows[0][0].to), 'x')
  state = state.update({ changes: { from: mapped.from, to: mapped.to, insert: 'No table' } }).state
  assert.deepEqual(liveTables(state), [])
})

test('Reading recovers the heading after an unfinished Mermaid fence', () => {
  for (const fence of ['```', '~~~']) {
    const text = fence + 'mermaid\nflowchart TD\n\n# After'
    const { html } = renderMarkdown(text, { lineAnchors: true })
    assert.match(html, /<h1 data-pn-line="4">After<\/h1>/)
    assert.ok(html.includes(fence + 'mermaid'))
    assert.doesNotMatch(html, /class="mermaid"/)
  }
})

test('Live hides BOM-prefixed front matter at its original offsets', () => {
  const text = '\uFEFF---\ntitle: Good\n---\n# Heading'
  const [front] = parseLiveMarkdown(text).blocks
  assert.equal(front.name, 'FrontMatter')
  assert.equal(front.from, 0)
  assert.equal(front.to, text.indexOf('\n# Heading'))
  assert.equal(scanFrontMatter(text)?.to, front.to)
  assert.deepEqual(renderMarkdown(text).frontMatter, { title: 'Good' })
})

test('Empty unordered and ordered tasks have checkboxes in Live and Reading', () => {
  for (const text of ['- [ ]', '10. [ ] ', '- [x]']) {
    const box = scanDecorations(text).find(({ class: cls }) => cls === livePreviewClasses.taskBox)
    assert.equal(text.slice(box?.from, box?.to), text.includes('[x]') ? '[x]' : '[ ]')
    const { html } = renderMarkdown(text, { mobileReading: true, editableTasks: true })
    assert.match(html, /aria-label="Task" data-pn-task="1:(2|4)"/)
    assert.match(
      renderMarkdown(text).html,
      /<input class="task-list-item-checkbox" type="checkbox" aria-label="Task" disabled/
    )
  }
})
