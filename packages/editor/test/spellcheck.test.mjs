// Spell-check helpers tests (headless).
//
// Exercises the pure parts of `spellcheck.ts`: the content-attribute objects
// and the skip ranges for Markdown constructs. No DOM is required.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { spellCheckAttributes, spellCheckExtension, spellSkipRanges } from '../src/spellcheck.ts'
import { frontMatterExtension } from '../src/front-matter-parser.ts'

// --- Attributes --------------------------------------------------------------
assert.deepEqual(spellCheckAttributes(true), { spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' })
assert.deepEqual(spellCheckAttributes(false), { spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' })

// spellCheckExtension wraps content attributes and the skip plugin together.
assert.ok(Array.isArray(spellCheckExtension(false)), 'off returns an extension array')
assert.equal(spellCheckExtension(false).length, 1, 'off contains only content attributes')
assert.equal(spellCheckExtension(true).length, 2, 'on also includes the skip plugin')

// --- Skip-range helpers ------------------------------------------------------
function createState(doc) {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [frontMatterExtension] })]
  })
}

function coveredText(doc) {
  const state = createState(doc)
  return spellSkipRanges(state).map((r) => ({ text: state.doc.sliceString(r.from, r.to), from: r.from, to: r.to }))
}

function coveredStrings(doc) {
  return coveredText(doc).map((c) => c.text)
}

function assertNotCovered(doc, substring) {
  const index = doc.indexOf(substring)
  assert.notEqual(index, -1, `missing substring ${substring}`)
  const ranges = coveredStrings(doc)
  for (const text of ranges) {
    assert.ok(
      !text.includes(substring),
      `${JSON.stringify(substring)} should not be in a skip range; found in ${JSON.stringify(text)}`
    )
  }
}

function assertCoveredSubstring(doc, substring) {
  assert.ok(
    coveredStrings(doc).some((t) => t.includes(substring)),
    `expected ${JSON.stringify(substring)} to be covered`
  )
}

// Inline code: only the code span is skipped, the misspelled prose word is not.
assertCoveredSubstring('Recieve `coode` now', '`coode`')
assertNotCovered('Recieve `coode` now', 'Recieve')

// Fenced code block is skipped; trailing prose is not.
assertCoveredSubstring('```\ncoode\n```\nRecieve', 'coode')
assertCoveredSubstring('```\ncoode\n```\nRecieve', '```')
assertNotCovered('```\ncoode\n```\nRecieve', 'Recieve')

// Markdown link: only the URL is skipped, the label stays checked.
assertCoveredSubstring('[Recieve](https://example.com)', 'https://example.com')
assertNotCovered('[Recieve](https://example.com)', 'Recieve')

// Autolink is skipped, surrounding prose is not.
assertCoveredSubstring('Recieve <https://example.com> here', 'https://example.com')
assertNotCovered('Recieve <https://example.com> here', 'Recieve')

// Wikilink is skipped; prose on the same line is not.
assertCoveredSubstring('[[Target Page]] Recieve', '[[Target Page]]')
assertNotCovered('[[Target Page]] Recieve', 'Recieve')

// Embed is skipped the same way as a wikilink.
assertCoveredSubstring('![[diagram.png]] Recieve', '![[diagram.png]]')
assertNotCovered('![[diagram.png]] Recieve', 'Recieve')

// Tag is skipped; surrounding prose is not.
assertCoveredSubstring('#status Recieve', '#status')
assertNotCovered('#status Recieve', 'Recieve')

// Front matter is skipped; body prose is not.
assertCoveredSubstring('---\ntitle: x\n---\nRecieve', 'title: x')
assertNotCovered('---\ntitle: x\n---\nRecieve', 'Recieve')

// Inline math is skipped; surrounding prose is not.
assertCoveredSubstring('Recieve $x^2$ now', '$x^2$')
assertNotCovered('Recieve $x^2$ now', 'Recieve')

test('Spellcheck recognizes CRLF as whitespace after a math opener', () => {
  const state = EditorState.create({
    doc: '$\r\nRecieve$ and $x^2$\r',
    extensions: [EditorState.lineSeparator.of('\n')]
  })
  assert.deepEqual(
    spellSkipRanges(state).map(({ from, to }) => state.sliceDoc(from, to)),
    ['$x^2$']
  )
})

// Block math is skipped; following prose is not.
assertCoveredSubstring('$$\nx^2\n$$\nRecieve', 'x^2')
assertNotCovered('$$\nx^2\n$$\nRecieve', 'Recieve')

// Merged/sorted: multiple constructs on one line produce one ordered list of disjoint spans.
const mixedDoc = '`code` Recieve $x^2$ #tag'
const mixed = coveredText(mixedDoc)
assert.deepEqual(
  mixed.map((c) => c.text),
  ['`code`', '$x^2$', '#tag']
)
for (let i = 1; i < mixed.length; i++) {
  assert.ok(mixed[i].from >= mixed[i - 1].to, 'ranges are sorted and non-overlapping')
}

console.log('PASS spellcheck.test.mjs')

test('spellcheck skips numeric math and preserves literal dollar amounts', () => {
  assert.deepEqual(coveredStrings('Calculate $2+2$ now'), ['$2+2$'])
  assert.deepEqual(coveredStrings('Prices are $20 and $30'), [])
  assert.deepEqual(coveredStrings('Tickers $AAPL/$MSFT'), [])
})

test('spellcheck scans a large note of unmatched math delimiters within 500 ms', () => {
  const state = EditorState.create({ doc: ' $x'.repeat(40_000) })
  const start = performance.now()
  assert.deepEqual(spellSkipRanges(state), [])
  const duration = performance.now() - start
  assert.ok(duration < 500, `spellcheck scan took ${Math.round(duration)} ms`)
})
