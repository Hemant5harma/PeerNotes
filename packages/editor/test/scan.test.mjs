// Live-preview scanner tests.
//
// Runs the CodeMirror-free pure scanner (src/live-preview-scan.ts) directly
// in Node — Node ≥ 23.6 strips the TypeScript types natively, so there is no
// build step, no jsdom and no CodeMirror import in this process.
//
//   node packages/editor/test/scan.test.mjs   → prints PASS, exit 0

import assert from 'node:assert/strict'
import { calloutTypeClass, livePreviewClasses, scanDecorations } from '../src/live-preview-scan.ts'

const calloutNoteClass = `${livePreviewClasses.callout} ${calloutTypeClass('note')}`
const taskDoneClass = `${livePreviewClasses.task} ${livePreviewClasses.taskChecked}`

// Fixture note: every decorated construct plus the traps (front matter,
// fenced code, quote continuation, single brackets, URL fragments).
const fixture = [
  '---',
  'title: Fixture note',
  'tags: #fm-tag',
  '---',
  '',
  '# Heading',
  '',
  '###### Six levels deep',
  '',
  '## Sub *heading* with [[Wiki Link|alias]] and #tag/todo',
  '',
  'Plain **bold**, *italic*, _under_, __dunder__, `code`, ==marked==.',
  '',
  '> [!note] Callout title',
  '> Callout body continues on the second quote line',
  '',
  '- [ ] open task',
  '- [x] done task',
  '',
  '```js',
  'const notDecorated = "#tag" // **no** ==decoration== here',
  '```',
  '',
  'Tail: ![[embedded.png]] [not a wikilink](https://x#y) $5 * 3',
  ''
].join('\n')

const spans = scanDecorations(fixture)

// --- sanity: in document order, well-formed, and never inside front matter --
const froms = spans.map((s) => s.from)
assert.deepEqual(
  froms,
  [...froms].sort((a, b) => a - b),
  'spans are in document order'
)
assert.ok(
  spans.every((s) => Number.isInteger(s.from) && Number.isInteger(s.to) && s.from < s.to),
  'spans have well-formed offsets'
)
const bodyStart = fixture.indexOf('# Heading')
assert.ok(
  spans.every((s) => s.from >= bodyStart),
  'nothing inside the front-matter block is decorated (incl. "#fm-tag")'
)

// --- snapshot: class + covered text + kind, in order -------------------------
const expected = [
  [livePreviewClasses.heading1, '# Heading', 'line'],
  [livePreviewClasses.heading6, '###### Six levels deep', 'line'],
  [livePreviewClasses.heading2, '## Sub *heading* with [[Wiki Link|alias]] and #tag/todo', 'line'],
  [livePreviewClasses.em, '*heading*', 'mark'],
  [livePreviewClasses.wikilink, '[[Wiki Link|alias]]', 'mark'],
  [livePreviewClasses.tag, '#tag/todo', 'mark'],
  [livePreviewClasses.strong, '**bold**', 'mark'],
  [livePreviewClasses.em, '*italic*', 'mark'],
  [livePreviewClasses.em, '_under_', 'mark'],
  [livePreviewClasses.strong, '__dunder__', 'mark'],
  [livePreviewClasses.code, '`code`', 'mark'],
  [livePreviewClasses.highlight, '==marked==', 'mark'],
  [calloutNoteClass, '> [!note] Callout title', 'line'],
  [livePreviewClasses.calloutMarker, '[!note]', 'mark'],
  [livePreviewClasses.task, '- [ ] open task', 'line'],
  [livePreviewClasses.taskBox, '[ ]', 'mark'],
  [taskDoneClass, '- [x] done task', 'line'],
  [livePreviewClasses.taskBox, '[x]', 'mark'],
  [livePreviewClasses.embed, '![[embedded.png]]', 'mark']
]

assert.equal(spans.length, expected.length, 'expected exactly the snapshot spans')
assert.deepEqual(
  spans.map((s) => [s.class, fixture.slice(s.from, s.to), s.type]),
  expected,
  'snapshot of (class, covered text, type)'
)

// --- exact offsets for one line + one mark (guards against off-by-ones) ----
const h1 = spans[0]
assert.equal(h1.from, bodyStart)
assert.equal(h1.to, bodyStart + '# Heading'.length)

// --- traps: constructs that must NOT be decorated ---------------------------
const covered = (text) => spans.some((s) => fixture.slice(s.from, s.to) === text)

const fenceOpen = fixture.indexOf('```js')
const fenceCloseEnd = fixture.indexOf('```', fenceOpen + 3) + 3
assert.ok(
  spans.every((s) => s.to <= fenceOpen || s.from >= fenceCloseEnd),
  'nothing inside the fenced code block is decorated'
)
assert.ok(!covered('#fm-tag'), 'front-matter tags are not decorated')
assert.ok(!covered('Callout body continues'), 'a callout continuation line is not a callout')
assert.ok(!covered('[not a wikilink]'), 'single-bracket links are not wikilinks')
assert.ok(!covered('#y'), 'URL fragments are not tags')
assert.ok(!covered('* 3'), 'a lone spaced * is not emphasis')

// A mermaid fence is code too: nothing inside it is decorated (it is replaced
// whole by the diagram widget instead; see test/mermaid-widget.test.mjs).
{
  const mermaidNote = 'Before **b**\n\n```mermaid\ngraph TD\n  A["**x** #tag [[Link]]"]-->B\n```\n\nAfter #tag\n'
  const open = mermaidNote.indexOf('```mermaid')
  const close = mermaidNote.indexOf('```', open + 3) + 3
  const mermaidSpans = scanDecorations(mermaidNote)
  assert.ok(
    mermaidSpans.every((s) => s.to <= open || s.from >= close),
    'nothing inside a mermaid fence is decorated'
  )
  assert.ok(
    mermaidSpans.some((s) => s.from >= close),
    'text after the fence is still decorated'
  )
}

console.log(`PASS — ${spans.length}/${expected.length} live-preview spans match on the fixture note`)
