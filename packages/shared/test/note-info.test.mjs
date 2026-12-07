import assertStrict from 'node:assert/strict'
import test from 'node:test'
import {
  extractHeadings,
  extractWikilinks,
  extractAttachmentRefs,
  headingLineFor,
  wordCount
} from '../src/note-info.ts'

const assert = (cond, msg) => {
  if (!cond) {
    console.error('FAIL: ' + msg)
    process.exit(1)
  }
}

// extractHeadings
{
  const md = '# One\n## Two\nplain\n### Three #\n```\n# In code\n```\n#### Four still here\n'
  const h = extractHeadings(md)
  assert(h.length === 4, 'headings length')
  assert(h[0].level === 1 && h[0].text === 'One' && h[0].line === 1, 'h1')
  assert(h[1].level === 2 && h[1].text === 'Two' && h[1].line === 2, 'h2')
  assert(h[2].level === 3 && h[2].text === 'Three' && h[2].line === 4, 'h3 with trailing hashes')
  assert(h[3].level === 4 && h[3].text === 'Four still here' && h[3].line === 8, 'h4 after fence')
}

// extractWikilinks
assert(
  JSON.stringify(extractWikilinks('[[A\\|B|Label]] [[A\\#B#Heading]] [[A\\]B]] [[A\\[B]]')) ===
    JSON.stringify(['A|B', 'A#B', 'A]B', 'A[B']),
  'backlinks use the original title when delimiters are escaped'
)
{
  const md = 'See [[Project plan]] and [[Project plan#roadmap]].\nAlso [[Team|the team]] and ![[Photo]].\n'
  const links = extractWikilinks(md)
  assert(links.length === 3, 'unique wikilinks')
  assert(links[0] === 'Project plan', 'simple')
  assert(links[1] === 'Team', 'alias removed')
  assert(links[2] === 'Photo', 'embed')
}

// extractAttachmentRefs
{
  const md =
    '![a](attachment:' +
    'a'.repeat(64) +
    ') and ![b](attachment:' +
    'b'.repeat(64) +
    ')\n![a again](attachment:' +
    'a'.repeat(64) +
    ')'
  const refs = extractAttachmentRefs(md)
  assert(refs.length === 2, 'attachment dedupe')
  assert(refs[0] === 'a'.repeat(64), 'first hash')
  assert(refs[1] === 'b'.repeat(64), 'second hash')
}

// wordCount
{
  assert(wordCount('hello world') === 2, 'two words')
  assert(wordCount('# Heading\nparagraph with **bold**.') === 4, 'heading + bold')
  assert(wordCount('- list item\n- another item') === 4, 'list')
  assert(wordCount('```\nignored code here\n```\nvisible text') === 2, 'code fence ignored')
  assert(wordCount('[label](https://x.com)') === 1, 'markdown link text counted')
  assert(wordCount('[[Target|alias]]') === 1, 'wikilink alias counted')
  assert(wordCount('Café résumé naïve') === 3, 'unicode words')
}

// Regression: `\s+#+` backtracked over long runs of spaces, so a shared note
// with "# a" + 100k spaces froze the note-info panel (75 s in Node).
{
  const evil = '# a' + ' '.repeat(100000) + 'b\n' + 'x' + ' '.repeat(100000) + 'y\n'
  const started = Date.now()
  const headings = extractHeadings(evil)
  const words = wordCount(evil)
  const ms = Date.now() - started
  assert(ms < 1000, `long space runs must stay fast, took ${ms} ms`)
  assert(headings.length === 1 && headings[0].text.endsWith('b'), 'long-space heading text kept')
  assert(words === 4, `long-space word count, got ${words}`)
  const closed = extractHeadings('## Closed   ###   \n')
  assert(closed.length === 1 && closed[0].text === 'Closed', 'closing hashes after several spaces still stripped')
  assert(wordCount('## Closed   ###\n') === 1, 'closing hashes not counted as words')
}
test('a heading with a long prefix and a lone carriage return stays fast', () => {
  const line = '# ' + ' '.repeat(20000) + 'first\r' + 'a'.repeat(80000)
  const started = performance.now()
  const headings = extractHeadings(line)
  const ms = performance.now() - started
  assertStrict.ok(ms < 1000, `heading processing took ${ms.toFixed(1)} ms`)
  assertStrict.deepEqual(headings, [])
})

test('word count stays fast on a long run of unclosed brackets', () => {
  const line = '['.repeat(100000) + 'two words'
  const started = performance.now()
  const words = wordCount(line)
  const ms = performance.now() - started
  assertStrict.ok(ms < 1000, `word count took ${ms.toFixed(1)} ms`)
  assertStrict.equal(words, 2)
})

// headingLineFor: [[Note#Section]] jumps to the section's line.
{
  const md = '# Intro\ntext\n```\n## Setup\n```\n## Setup\n## setup again'
  assertStrict.equal(headingLineFor(md, 'setup'), 6, 'case-insensitive, skips fenced code')
  assertStrict.equal(headingLineFor(md, ' Intro '), 1)
  assertStrict.equal(headingLineFor(md, 'Missing'), null)
  assertStrict.equal(headingLineFor(md, ''), null)
}

console.log('note-info tests OK')
