// Note-list preview (src/preview.ts).
// Regression: stripMarkdownLine's link regexes are quadratic on a line of "[["
// with no closing bracket, so a shared note with one long line froze the UI.
import assert from 'node:assert/strict'
import { notePreview } from '../src/preview.ts'

const evil = '[['.repeat(100000)
const started = Date.now()
notePreview(`# Title\n${evil}\n`, 'Title')
const ms = Date.now() - started
assert.ok(ms < 1000, `a 200k-character "[[" line must stay fast, took ${ms} ms`)

assert.equal(
  notePreview('# Title\nSee [[Other|the other]] and [a link](https://x.io).', 'Title'),
  'See the other and a link.'
)
assert.equal(notePreview('# Title\n' + 'word '.repeat(100), 'Title').length, 160)
const longIndent = ' '.repeat(2001)
assert.equal(notePreview(`${longIndent}Hello`, 'Title'), 'Hello')
assert.equal(notePreview(`First\n${longIndent}second`, 'Title'), 'First second')
assert.equal(notePreview('   - A list item', 'Title'), 'A list item')
assert.match(
  notePreview('---\n# Title\n\nKeep this.\n\n---\nTail', 'Title'),
  /^Keep this\./,
  'preview keeps text between horizontal rules'
)
assert.equal(
  notePreview('---\ntitle: Example\n---\nKeep this.', 'Title'),
  'Keep this.',
  'preview skips valid front matter'
)
assert.equal(notePreview(`${longIndent}- Indented text`, 'Title'), '- Indented text')

console.log('preview tests OK')
