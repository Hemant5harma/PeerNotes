// Headless CodeMirror state tests (no DOM): the front-matter Lezer extension,
// the markdown reading renderer's web-image gate, and attachment resolution.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { ySyncAnnotation } from 'y-codemirror.next'
import { bodyClearFilter } from '../src/editor.ts'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import { frontMatterExtension } from '../src/front-matter-parser.ts'
import { buildEditorHtml } from '../build-html.mjs'
import { renderMarkdown } from '../src/markdown.ts'
import {
  AttachmentImageWidget,
  AttachmentResolverPlugin,
  attachmentCacheField,
  livePreview,
  nextRetryDelay,
  scanBlocks,
  refreshAttachmentsEffect
} from '../src/live-preview.ts'
import { isPreviewableImageUrl } from '../src/live-preview-plan.ts'

test('whole-body deletion requires an explicit focused edit or an applied Yjs update', () => {
  let focused = false
  const state = EditorState.create({
    doc: 'Keep this note',
    selection: { anchor: 0, head: 14 },
    extensions: bodyClearFilter((transaction) => focused && transaction.isUserEvent('delete'))
  })
  const changes = { from: 0, to: state.doc.length }
  assert.equal(state.update({ changes, userEvent: 'delete.selection' }).newDoc.toString(), 'Keep this note')
  focused = true
  assert.equal(state.update({ changes }).newDoc.toString(), 'Keep this note')
  assert.equal(state.update({ changes, userEvent: 'delete.selection' }).newDoc.length, 0)
  focused = false
  assert.equal(state.update({ changes: { from: 0, to: 5 } }).newDoc.toString(), 'this note')
  assert.equal(state.update({ changes, annotations: ySyncAnnotation.of({}) }).newDoc.length, 0)
})

function names(doc, extensions) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions })] })
  const tree = ensureSyntaxTree(state, state.doc.length, 5000) ?? syntaxTree(state)
  const out = []
  tree.iterate({ enter: (n) => void out.push(n.name) })
  return out
}

const doc = '---\ntitle: x\ntags: a\n---\n# Heading\n\nbody\n---\n'
const before = names(doc, [])
assert.ok(before.includes('SetextHeading2'), 'sanity: without the extension Lezer sees a setext heading')
const after = names(doc, [frontMatterExtension])
assert.ok(after.includes('FrontMatter'))
assert.ok(
  !after.slice(0, after.indexOf('ATXHeading1')).includes('SetextHeading2'),
  'no setext heading in the front matter'
)
assert.ok(after.includes('ATXHeading1'), 'the body after the front matter still parses')

// A real setext heading in the body is unaffected.
assert.ok(names('---\na: b\n---\nTitle\n=====\n', [frontMatterExtension]).includes('SetextHeading1'))

// An unclosed leading --- is a plain rule, and the rest parses normally.
const unclosed = names('---\n\n# H\n', [frontMatterExtension])
assert.ok(!unclosed.includes('FrontMatter'))
assert.ok(unclosed.includes('HorizontalRule') && unclosed.includes('ATXHeading1'))

// Not at the top: a --- block is not front matter.
assert.ok(!names('hello\n\n---\na: b\n---\n', [frontMatterExtension]).includes('FrontMatter'))

const ruledNote = '---\n# Title\n\nKeep this.\n\n---\nTail'

test('the Live syntax tree keeps the heading between horizontal rules', () => {
  const nodes = names(ruledNote, [frontMatterExtension])
  assert.ok(!nodes.includes('FrontMatter'))
  assert.ok(nodes.includes('ATXHeading1'))
})

test('Reading keeps the body between horizontal rules', () => {
  const { frontMatter, html } = renderMarkdown(ruledNote)
  assert.equal(frontMatter, null)
  assert.match(html, /<h1[^>]*>Title<\/h1>/)
  assert.match(html, /<p>Keep this\.<\/p>/)
  assert.match(html, /<p>Tail<\/p>/)
})

test('Reading still parses regular and empty front matter', () => {
  const { frontMatter, html } = renderMarkdown('---\r\n# comment\r\ntitle: Example\r\ntags: [a, b]\r\n---\r\n# After')
  assert.deepEqual(frontMatter, { title: 'Example', tags: ['a', 'b'] })
  assert.match(html, /<h1[^>]*>After<\/h1>/)
  assert.deepEqual(renderMarkdown('---\n---\n# After').frontMatter, {})
})

test('Reading preserves deeply nested front matter as a string and renders the body', () => {
  const items = '['.repeat(5000) + 'value' + ']'.repeat(5000)
  const { frontMatter, html } = renderMarkdown('---\nitems: ' + items + '\n---\n# After')
  assert.equal(frontMatter?.items, items)
  assert.match(html, /<h1[^>]*>After<\/h1>/)
})

// --- Reading mode: remote images are blocked unless allowed ------------------
const md = '![alt](https://tracker.example.com/p.png) ![d](data:image/png;base64,AAAA)'
const blocked = renderMarkdown(md).html
assert.ok(!blocked.includes('tracker.example.com/p.png'), 'remote src dropped by default')
assert.ok(blocked.includes('Image from tracker.example.com'), 'placeholder names the host')
assert.ok(blocked.includes('<img'), 'data: image still renders')
const allowed = renderMarkdown(md, { webImages: true }).html
assert.ok(allowed.includes('src="https://tracker.example.com/p.png"'))
assert.ok(!renderMarkdown('![x](https://a.b/"><script>)').html.includes('<script>'))

// --- Attachment references in reading mode render placeholders ---------
const hash = 'a'.repeat(64)
const attachmentMd = `![photo](attachment:${hash})`
assert.ok(isPreviewableImageUrl(`attachment:${hash}`), 'attachment URL is previewable')
const rendered = renderMarkdown(attachmentMd).html
assert.ok(rendered.includes('data-peernotes-attachment'), 'rendered attachment gets a data attribute')
assert.ok(rendered.includes('Image not available yet'), 'attachment placeholder text is rendered')

// --- Live-preview extension accepts an async resolver ------------------
let resolveCount = 0
const resolver = async (h) => {
  resolveCount++
  return `data:image/png;base64,${h.slice(0, 2)}`
}
// Creating the state confirms the resolver is wired (actual async resolution is
// tested via the bridge and manual viewer paths; here we exercise the wiring).
EditorState.create({
  doc: attachmentMd,
  extensions: [markdown({ base: markdownLanguage }), livePreview({ resolveAttachment: resolver })]
})
assert.equal(resolveCount, 0, 'resolver is not called synchronously during state creation')
assert.equal(typeof refreshAttachmentsEffect, 'object', 'refresh effect is exported')

// --- nextRetryDelay (bounded automatic retry schedule) ------------------
assert.equal(nextRetryDelay(0), 1000)
assert.equal(nextRetryDelay(1), 3000)
assert.equal(nextRetryDelay(2), 10000)
assert.equal(nextRetryDelay(3), null)
assert.equal(nextRetryDelay(4), null)
assert.equal(nextRetryDelay(-1), null)

// --- Regression: a settled lookup is retried after refreshAttachments() ---
// CodeMirror's ViewPlugin cannot run without a DOM, so this drives the real
// AttachmentResolverPlugin against a real EditorState (markdown language) and a
// minimal fake view. "Renders the image" is represented headless by the
// attachment cache holding a data URL — the exact value AttachmentImageWidget
// reads to draw the <img>. Before the fix the hash stayed in `pending` forever,
// so the second lookup (below) never happened.
function resolverHarness(hash, resolver) {
  let state = EditorState.create({
    doc: `![photo](attachment:${hash})`,
    extensions: [markdown({ base: markdownLanguage }), livePreview({ resolveAttachment: resolver })]
  })
  // Force the Lezer markdown tree into the state so syntaxTree(state) is
  // non-empty without a view driving the parser.
  ensureSyntaxTree(state, state.doc.length, 5000)
  state = state.update({}).state
  const view = {
    destroyed: false,
    get state() {
      return state
    },
    visibleRanges: [{ from: 0, to: state.doc.length }],
    dispatch(spec) {
      state = state.update(spec).state
    }
  }
  const plugin = new AttachmentResolverPlugin()
  return {
    plugin,
    view,
    step: () => plugin.update({ state, view }),
    cache: () => state.field(attachmentCacheField)
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// Null first, data URL second.
{
  const hash = 'a'.repeat(64)
  const url = 'data:image/png;base64,AAAA'
  let calls = 0
  const resolver = async () => (calls++ === 0 ? null : url)
  const h = resolverHarness(hash, resolver)

  h.step()
  await flush()
  assert.equal(calls, 1, 'first lookup happened')
  assert.equal(h.cache().get(hash).url, null, 'missing lookup cached as null')

  // The host notices sync may have delivered the bytes.
  h.view.dispatch({ effects: refreshAttachmentsEffect.of() })
  assert.equal(h.cache().has(hash), false, 'refresh drops the null entry')

  h.step()
  await flush()
  assert.equal(calls, 2, 'settled lookup retried after refresh (pending was cleared)')
  assert.equal(h.cache().get(hash).url, url, 'image URL is now cached')

  h.plugin.destroy() // clear any automatic-retry timers
}

// Rejection first, data URL second (the failure callback path).
{
  const hash = 'b'.repeat(64)
  const url = 'data:image/png;base64,BBBB'
  let calls = 0
  const resolver = async () => {
    calls++
    if (calls === 1) throw new Error('boom')
    return url
  }
  const h = resolverHarness(hash, resolver)

  h.step()
  await flush()
  assert.equal(calls, 1)
  h.view.dispatch({ effects: refreshAttachmentsEffect.of() })
  h.step()
  await flush()
  assert.equal(calls, 2, 'a rejected lookup is also retried after refresh')
  assert.equal(h.cache().get(hash).url, url)
  h.plugin.destroy()
}

// --- Image alt strips inline markup and size suffixes in reading mode -------
const inlineAlt = renderMarkdown('![**bold** text|120](https://example.com/x.png)', { webImages: true }).html
assert.ok(inlineAlt.includes('alt="bold text"'), 'image alt renders inline markup as text before stripping size')
assert.ok(!inlineAlt.includes('alt="**bold** text|120"'), 'raw inline-markup alt is not emitted')

// Fenced code supplies a line anchor after front matter, only on mobile.
{
  const fenced = '---\nfoo: bar\n---\n\nIntro\n\n```js\nconst next = 1\n```\n\nNext'
  assert.match(renderMarkdown(fenced, { mobileReading: true }).html, /<pre data-pn-line="7" tabindex="0"><code/)
  assert.match(renderMarkdown(fenced).html, /<pre tabindex="0"><code/)
}

test('Reading attaches the exact fence source to a Copy button and skips diagrams', () => {
  const source = '  const text = "<&>";\n\tconsole.log(text)  \n\n'
  for (const lang of ['js', 'unknown', '']) {
    const html = renderMarkdown('```' + lang + '\n' + source + '```').html
    const data = /<button type="button" class="pn-code-copy" aria-label="Copy code" data-pn-copy-code="([^"]*)"/.exec(
      html
    )?.[1]
    assert.ok(data, lang)
    const entities = { '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&#39;': "'" }
    assert.equal(JSON.parse(data.replace(/&(?:quot|amp|lt|gt|#39);/g, (entity) => entities[entity])), source)
    if (lang === 'js') assert.match(html, /hljs-keyword/)
  }
  assert.match(renderMarkdown('```\n```').html, /data-pn-copy-code="&quot;&quot;"/)
  assert.doesNotMatch(renderMarkdown('```mermaid\ngraph TD\n```').html, /pn-code-copy/)
})

test('Desktop Reading offers Copy on indented code and preserves the source', () => {
  const { html } = renderMarkdown('    <example>\n    second line', { lineAnchors: true })
  assert.match(html, /<pre data-pn-line="1" tabindex="0"><code>&lt;example&gt;\nsecond line/)
  assert.match(html, /aria-label="Copy code" data-pn-copy-code="&quot;&lt;example&gt;\\nsecond line\\n&quot;"/)
  assert.doesNotMatch(html, /pn-code-wrap/)
})

// --- Image size in reading mode --------------------------------------------
const h64 = 'a'.repeat(64)
const sizedReading = renderMarkdown(`![diagram|320x180](attachment:${h64})`).html
assert.ok(sizedReading.includes('width:320px'), 'fixed-box width is applied')
assert.ok(sizedReading.includes('aspect-ratio:320/180'), 'fixed-box aspect ratio is applied')
assert.ok(sizedReading.includes(`data-peernotes-attachment="${h64}"`), 'attachment placeholder is rendered')
assert.ok(!sizedReading.includes('diagram|320x180'), 'size suffix is stripped from reading-mode alt')

const ratioReading = renderMarkdown('![logo|64](https://example.com/p.png)', { webImages: true }).html
assert.ok(ratioReading.includes('width:64px'), 'ratio-kept width is applied')
assert.ok(ratioReading.includes('alt="logo"'), 'ratio-kept alt is stripped')
assert.ok(!ratioReading.includes('logo|64'), 'ratio suffix is not shown')

const nonSizeReading = renderMarkdown('![a|b](https://example.com/x.png)', { webImages: true }).html
assert.ok(nonSizeReading.includes('alt="a|b"'), 'non-size pipe is kept in alt')
assert.ok(!nonSizeReading.includes('width:'), 'non-size alt emits no style')

// A malicious alt with quotes and a valid size suffix is escaped and turned into
// an integer-only style; it cannot break out of the alt attribute.
const maliciousReading = renderMarkdown('![x" onerror=|1](https://example.com/y.png)', { webImages: true }).html
const maliciousTag = maliciousReading.match(/<img[^>]*>/)?.[0] ?? ''
const withoutAlt = maliciousTag.replace(/alt="[^"]*"/, '')
assert.ok(!withoutAlt.includes('onerror='), 'malicious alt cannot inject an event handler')
assert.ok(maliciousReading.includes('alt="x&quot; onerror="'), 'malicious alt text is escaped')
assert.ok(/width:\d+px/.test(maliciousReading), 'style is built only from the parsed integer')

// --- Widget eq includes size ------------------------------------------------
const baseWidget = new AttachmentImageWidget(h64, 'pic', null)
const sameWidget = new AttachmentImageWidget(h64, 'pic', null)
const sizedWidget = new AttachmentImageWidget(h64, 'pic|200', null)
assert.equal(baseWidget.eq(sameWidget), true, 'same widget is equal')
assert.equal(baseWidget.eq(sizedWidget), false, 'widget with different size is not equal')
assert.equal(sizedWidget.eq(new AttachmentImageWidget(h64, 'pic|200', null)), true, 'same size is equal')

// --- Regression: a resolved attachment must replace the placeholder ----------
// CodeMirror keeps a widget's DOM when eq() is true, so the resolved URL must be
// part of eq(); otherwise "Image not available yet" stays after the lookup lands.
{
  const h = 'a'.repeat(64)
  const missing = new AttachmentImageWidget(h, 'pic', null)
  const resolved = new AttachmentImageWidget(h, 'pic', 'data:image/png;base64,AAAA')
  assert.equal(missing.eq(resolved), false, 'placeholder widget must not equal the resolved one')
  assert.equal(resolved.eq(new AttachmentImageWidget(h, 'pic', 'data:image/png;base64,AAAA')), true)
  assert.equal(missing.eq(new AttachmentImageWidget(h, 'pic')), true)
}

// --- Regression: runs of unclosed footnotes and wikilinks stay linear -------
// Notes sync from other members, so long runs of opening brackets are untrusted.
// Count work as well as elapsed time to catch repeated suffix searches and slices.
{
  const n = 200_000
  const indexOf = String.prototype.indexOf
  const slice = String.prototype.slice
  const footnotes = '[^'.repeat(n / 2)
  const wikilinks = '[['.repeat(n / 2)
  let scanned = 0
  let sliced = 0
  const times = []
  String.prototype.indexOf = function (needle, from = 0) {
    const at = indexOf.call(this, needle, from)
    if (needle === ']') scanned += (at === -1 ? this.length : at) - from
    return at
  }
  String.prototype.slice = function (from, to) {
    if (this === wikilinks && to === undefined && from > 0) sliced += n - from
    return slice.call(this, from, to)
  }
  try {
    for (const input of [footnotes, wikilinks]) {
      const start = performance.now()
      renderMarkdown(input)
      times.push(Math.round(performance.now() - start))
    }
  } finally {
    String.prototype.indexOf = indexOf
    String.prototype.slice = slice
  }
  assert.ok(
    scanned < 10 * n && sliced < 10 * n,
    `unclosed [^ scanned ${scanned} chars and [[ sliced ${sliced} chars (each must be < ${10 * n})`
  )
  assert.ok(
    times.every((ms) => ms < 1000),
    `200 KB renders took ${times.join(' / ')} ms ([^ / [[)`
  )
  assert.equal(
    renderMarkdown('A[note *emphasis* and ![[missing').html,
    '<p>A[note <em>emphasis</em> and ![[missing</p>\n'
  )

  const html = renderMarkdown('A[^1] and [[Note#Part|alias]] and ![[pic.png]] [^ x] [[a]] [^]').html
  assert.equal(
    html,
    '<p>A[^1] and <a class="wikilink" data-wikilink="Note#Part" data-wikilink-heading="Part">alias</a> and ' +
      '<span class="pn-embed-card">Not found: pic.png</span> [^ x] ' +
      '<a class="wikilink" data-wikilink="a">a</a> [^]</p>\n',
    'unresolved footnotes stay literal alongside wikilinks'
  )
  console.log(`PASS 200 KB unclosed footnote and wikilink runs (${times.join(' / ')} ms)`)
}

console.log('PASS headless.test.mjs')

// --- Regression: custom syntax inside a link label must not throw ------------
// markdown-it skips link labels in silent mode; a rule that matches there must
// still advance state.pos, or the whole render throws.
for (const s of [
  '[see [^1] here](https://x.y)',
  '[a [[Note]] b](https://x.y)',
  '[![[img.png]]](https://x.y)',
  '[#tag x](https://x.y)',
  '[$x$ y](https://x.y)',
  '[$$x$$ y](https://x.y)',
  '[==hi== y](https://x.y)'
]) {
  assert.doesNotThrow(() => renderMarkdown(s), s)
}
assert.equal(renderMarkdown('[==hi== y](https://x.y)').html, '<p><a href="https://x.y"><mark>hi</mark> y</a></p>\n')
console.log('PASS custom inline syntax inside link labels')

test('Desktop Reading keeps source anchors and wraps tables in a focusable scroll region', () => {
  const body = '---\na: 1\n---\n# Title\n\n![pic](x.png)\n\n| a |\n| ---: |\n| 1 |'
  const html = renderMarkdown(body, { lineAnchors: true }).html
  assert.match(html, /<h1 data-pn-line="4">Title<\/h1>/)
  assert.match(html, /<p data-pn-line="6">/)
  assert.doesNotMatch(html, /<figure/)
  assert.match(
    html,
    /<div class="pn-table-scroll" tabindex="0" role="region" aria-label="Horizontally scrollable table">\s*<table data-pn-line="8">/
  )
  assert.match(html, /<td style="text-align:right">1<\/td>/)
  assert.doesNotMatch(renderMarkdown(body).html, /data-pn-line|pn-table-scroll/)
})

test('Reading applies inline math delimiter rules to equations, prices, and ticker symbols', () => {
  const html = renderMarkdown('$2+2$ and $x$th').html
  assert.equal((html.match(/class="katex-mathml"/g) ?? []).length, 2)
  assert.equal((html.match(/class="katex-html" aria-hidden="true"/g) ?? []).length, 2)

  for (const literal of ['$5 and $10', '$AAPL/$MSFT', '$ x$', '$x $', '$x$2']) {
    assert.equal(renderMarkdown(literal).html, '<p>' + literal + '</p>\n')
  }
  assert.equal(renderMarkdown(String.raw`\$5 and \$x$`).html, '<p>$5 and $x$</p>\n')
  assert.equal(renderMarkdown(String.raw`$x\$`).html, '<p>$x$</p>\n')
})

test('Reading display math interrupts paragraphs at the current list indentation', () => {
  assert.match(renderMarkdown('Intro\n$$\nx^2\n$$').html, /<p>Intro<\/p>\n<div class="math-block">/)
  const html = renderMarkdown('- Intro\n  $$\n  x^2\n  $$\n- Next').html
  assert.match(html, /<li>Intro\s*<div class="math-block">/)
  assert.match(html, /<\/div>\s*<\/li>\s*<li>Next<\/li>/)
})

test('Reading keeps unclosed display math inside its list item or quote', () => {
  const list = renderMarkdown('- $$\n  x^2\n- Next\n  $$\n  y^2\n  $$').html
  assert.match(list, /<li>\$\$\nx\^2<\/li>\s*<li>Next\s*<div class="math-block">/)
  assert.equal((list.match(/class="math-block"/g) ?? []).length, 1)

  const quote = renderMarkdown('> $$\n> x^2\n$$\n\nafter').html
  assert.doesNotMatch(quote, /class="math-block"/)
  assert.match(quote, /\$\$\nx\^2\n\$\$<\/p>/)
  assert.match(quote, /<p>after<\/p>/)

  const dedented = renderMarkdown('- $$\n  x^2\n$$\n\nAfter').html
  assert.doesNotMatch(dedented, /class="math-block"/)
  assert.match(dedented, /<p>After<\/p>/)
})

test('Reading display math preserves an escaped dollar next to its closing delimiter', () => {
  for (const markdown of [String.raw`$$x\$$$`, String.raw`Before $$x\$$$ after`]) {
    const html = renderMarkdown(markdown).html
    assert.match(html, /class="katex-mathml"/)
    assert.match(html, /application\/x-tex">x\\\$<\/annotation>/)
    assert.doesNotMatch(html, /katex-error/)
  }
  const unclosed = renderMarkdown(String.raw`$$x\$$`).html
  assert.equal(unclosed, '<p>$$x$$</p>\n')
})

test('Reading display math anchors point to the opening source line', () => {
  const markdown = '---\ntitle: Example\n---\n\n$$ x^2 $$'
  for (const options of [{ lineAnchors: true }, { mobileReading: true }]) {
    assert.match(renderMarkdown(markdown, options).html, /<div class="math-block" data-pn-line="5">/)
    assert.match(renderMarkdown(markdown, { ...options, math: false }).html, /<pre data-pn-line="5"><code/)
  }
  assert.doesNotMatch(renderMarkdown(markdown).html, /data-pn-line/)
})

test('Reading shows the source of invalid equations with KaTeX error styling', () => {
  const html = renderMarkdown('$x^{$\n\n$$\nx^{\n$$\n\nAfter').html
  assert.equal((html.match(/class="katex-error"[^>]*style="color:[^"]+"[^>]*>x\^\{<\/span>/g) ?? []).length, 2)
  assert.match(html, /<p>After<\/p>/)
})

test('Android WebView bundles the KaTeX MathML hiding rule and only WOFF2 fonts', () => {
  const html = buildEditorHtml('')
  const css = Array.from(html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n')
  assert.ok(/\.katex \.katex-mathml\s*\{[^}]*clip-path:\s*inset\(50%\)[^}]*position:\s*absolute/.test(css))
  const fonts = css.match(/@font-face\s*\{[^}]*font-family:\s*KaTeX_[^}]*\}/g) ?? []
  assert.ok(fonts.length > 1)
  for (const font of fonts) {
    const sources = [...font.matchAll(/url\(([^)]+)\)/g)]
    assert.equal(sources.length, 1, font.slice(0, font.indexOf('src:')))
    assert.match(sources[0][1], /^"data:font\/woff2;base64,d09GMg[A-Za-z0-9+/=]*"$/)
  }
})

test('typing in headings and lists reuses unaffected table rows', () => {
  const state = EditorState.create({
    doc: '| Name |\n| --- |\n| Alice |\n\n## Heading\n\n- [ ] Task with **bold** text\n'
  })
  const scan = scanBlocks(state.doc)
  assert.equal(scan.scannedTables.length, 1)
  for (const word of ['Heading', 'Task']) {
    const from = state.sliceDoc().indexOf(word) + 2
    for (const insert of ['x', ' ']) {
      const { newDoc, changes } = state.update({ changes: { from, insert } })
      const updated = scanBlocks(newDoc, { scan, doc: state.doc, changes })
      assert.equal(updated.scannedTables[0], scan.scannedTables[0])
    }
  }
})

test('a distant closing delimiter can turn the leading rule into front matter', () => {
  const state = EditorState.create({ doc: '---\ntitle: Example\n' + '# comment\n'.repeat(200) })
  const scan = scanBlocks(state.doc)
  assert.equal(scan.frontMatter, null)
  const { newDoc, changes } = state.update({ changes: { from: state.doc.length, insert: '---\nBody' } })
  const updated = scanBlocks(newDoc, { scan, doc: state.doc, changes })
  assert.deepEqual(updated.frontMatter, scanBlocks(newDoc).frontMatter)
  assert.equal(updated.syntax.tree.topNode.firstChild.name, 'FrontMatter')
})

test('incremental Live blocks and syntax match a full scan through seeded edits', () => {
  const blocks = [
    '## Heading with *emphasis* and [a reference][ref]',
    'Ordinary prose with **bold** and `code`.\nAnother line.',
    '- [ ] Task with ![[photo.png]]\n  - Nested item\n\n    | a | b |\n    | - | - |\n    | x | y |',
    '> [!note]- Fold this\n> Text with $$x$$\n>\n> | Heading |\n> ---\n> | row |',
    '<!-- table cols=120,auto full -->\n\n| a | b |\n| :- | -: |\n| 1 | 2 |',
    '````js\n| outside? |\n| --- |\n````',
    '```mermaid\ngraph TD\n  A --> B\n```',
    '$$\nx + y\n$$',
    '<div>\n\n| a |\n| - |\n\n</div>',
    '[ref]: https://example.test\n\nA footnote[^1].\n\n[^1]: Footnote content',
    'A title\n-------'
  ]
  let seed = 0x73c064ae
  const rand = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * max)
  }
  const snapshot = ({ syntax, ...scan }) => {
    delete scan.tablesReused
    const { tree, references, footnotes, mathBlocks, unclosedMermaidMarks } = syntax
    const nodes = []
    tree.iterate({ enter: ({ name, from, to }) => void nodes.push([name, from, to]) })
    return {
      ...scan,
      nodes,
      references,
      footnotes,
      mathBlocks,
      unclosedMermaidMarks: unclosedMermaidMarks.map(({ from, to }) => ({ from, to }))
    }
  }
  for (const ending of ['', '\n\n```unclosed\nCode\n', '\n\n```mermaid\nUnfinished\n']) {
    for (const separator of ['\n', '\r\n']) {
      const prefixes = [
        '---\ntitle: A note\n---\n\n',
        '---\ntitle: A note\n# comment\n',
        '\uFEFF---\ntitle: A note\n---\n\n',
        ''
      ]
      for (const prefix of prefixes) {
        const doc = (prefix + blocks.join('\n\n') + ending).replaceAll('\n', separator)
        let state = EditorState.create({ doc, extensions: EditorState.lineSeparator.of('\n') })
        let scan = scanBlocks(state.doc)
        for (let i = 0; i < 125; i++) {
          const from = rand(state.doc.length + 1)
          const to = Math.min(from + (i % 4 === 0 ? rand(60) : rand(5)), state.doc.length)
          const insert = ['', 'word', ' ', '\n', '\r\n', '\n---\n', '\n```\n', '\n$$\n', '|', '> ', '\t', '\u00e9'][
            rand(12)
          ]
          const first = { from, to, insert }
          const second = i % 9 === 0 && to < state.doc.length ? { from: to + 1, insert: 'a' } : []
          const tr = state.update({ changes: [first, second] })
          const updated = scanBlocks(tr.newDoc, { scan, doc: state.doc, changes: tr.changes })
          assert.deepEqual(
            snapshot(updated),
            snapshot(scanBlocks(tr.newDoc)),
            `edit ${i} at ${from} (seed ${seed}) in ${JSON.stringify(state.sliceDoc())}`
          )
          scan = updated
          state = tr.state
        }
      }
    }
  }
})
