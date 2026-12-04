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

console.log('preview tests OK')
