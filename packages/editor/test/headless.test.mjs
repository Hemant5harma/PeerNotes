// Headless CodeMirror state tests (no DOM): the front-matter Lezer extension,
// the markdown reading renderer's web-image gate, and attachment resolution.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import { frontMatterExtension } from '../src/front-matter-parser.ts'
import { renderMarkdown } from '../src/markdown.ts'
import {
  AttachmentImageWidget,
  AttachmentResolverPlugin,
  attachmentCacheField,
  livePreview,
  nextRetryDelay,
  refreshAttachmentsEffect
} from '../src/live-preview.ts'
import { isPreviewableImageUrl } from '../src/live-preview-plan.ts'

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

  const html = renderMarkdown(
    'A[^1] and [[Note#Part|alias]] and ![[pic.png]] [^ x] [[a]] [^]\n\n[^1]: def [^2] ok'
  ).html
  assert.equal(
    html,
    '<p>A[^1] and <a class="wikilink" data-wikilink="Note#Part" data-wikilink-heading="Part">alias</a> and ' +
      '<span class="embed embed-image" data-embed="pic.png">pic.png</span> [^ x] ' +
      '<a class="wikilink" data-wikilink="a">a</a> [^]</p>\n<p>[^1]: def [^2] ok</p>\n',
    'footnote refs and wikilinks render as before'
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
