// Headless CodeMirror state tests (no DOM): the front-matter Lezer extension,
// the markdown reading renderer's web-image gate, and attachment resolution.

import assert from 'node:assert/strict'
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

console.log('PASS headless.test.mjs')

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
