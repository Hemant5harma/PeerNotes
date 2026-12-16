// `/` menu + `[[` autocomplete pure logic (src/slash.ts, src/wikilink-complete.ts).

import assert from 'node:assert/strict'
import { SLASH_ITEMS, filterSlash, pushRecent, slashInsertion, todayIso } from '../src/slash.ts'
import { hasExactTitle, normalizeTitle, rankTitles, titleScore, wikilinkInsertion } from '../src/wikilink-complete.ts'

// --- slash: required items -------------------------------------------------
const ids = SLASH_ITEMS.map((i) => i.id)
for (const id of [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'bullet',
  'numbered',
  'task',
  'table',
  'code',
  'quote',
  'callout',
  'divider',
  'date',
  'image',
  'attachment',
  'linkNote',
  'math',
  'mermaid',
  'footnote'
]) {
  assert.ok(ids.includes(id), `slash item ${id}`)
}

// --- slash: filtering + recents --------------------------------------------
assert.equal(filterSlash('').length, SLASH_ITEMS.length)
assert.deepEqual(
  filterSlash('head').map((i) => i.id),
  ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']
)
assert.equal(filterSlash('h2')[0].id, 'h2')
assert.equal(filterSlash('zzz').length, 0)
assert.equal(filterSlash('ta')[0].id, 'table', 'label prefix beats keyword/substring hits')
assert.equal(filterSlash('', ['date', 'quote'])[0].id, 'date', 'recents first')
assert.equal(filterSlash('', ['date', 'quote'])[1].id, 'quote')
assert.equal(filterSlash('head', ['h3'])[0].id, 'h3', 'recents order ties within a score')
assert.deepEqual(pushRecent(['a', 'b'], 'b'), ['b', 'a'])
assert.equal(pushRecent(['1', '2', '3'], 'x', 3).length, 3)

// --- slash: insertion templates --------------------------------------------
const at = { atLineStart: true, prevBlank: true }
assert.deepEqual(slashInsertion('h1', at), { text: '# ', cursor: 2 })
assert.deepEqual(slashInsertion('h3', at), { text: '### ', cursor: 4 })
assert.deepEqual(slashInsertion('task', at), { text: '- [ ] ', cursor: 6 })
assert.deepEqual(
  slashInsertion('bullet', { atLineStart: false, prevBlank: false }),
  { text: '\n- ', cursor: 3 },
  'block item mid-line starts a new line'
)
assert.deepEqual(
  slashInsertion('date', { atLineStart: false, prevBlank: false, today: '2026-11-01' }),
  { text: '2026-11-01', cursor: 10 },
  'inline item stays inline'
)
assert.equal(slashInsertion('image', at), null)
assert.equal(slashInsertion('attachment', at), null)
assert.equal(slashInsertion('divider', { atLineStart: false, prevBlank: true }).text, '\n\n---\n')
for (const level of [4, 5, 6]) assert.equal(slashInsertion('h' + level, at).text, '#'.repeat(level) + ' ')
assert.equal(slashInsertion('math', at).text, '$$\n\n$$')
assert.match(slashInsertion('mermaid', at).text, /^```mermaid\nflowchart TD\n.*-->.*\n```$/)
assert.equal(filterSlash('todo')[0].id, 'task')
assert.equal(filterSlash('code')[0].id, 'code')
const table = slashInsertion('table', at)
assert.equal(table.text.split('\n').length, 4)
assert.equal(table.text.slice(0, table.cursor), '| ')
const code = slashInsertion('code', at)
assert.equal(code.text, '```\n\n```')
assert.equal(code.text.slice(0, code.cursor), '```\n')
const callout = slashInsertion('callout', at)
assert.equal(callout.text, '> [!note] Title\n> ')
assert.equal(callout.text.slice(callout.cursor - 5, callout.cursor), 'Title')
assert.equal(slashInsertion('divider', at).text, '---\n')
assert.equal(
  slashInsertion('divider', { atLineStart: true, prevBlank: false }).text,
  '\n---\n',
  'a rule under text must not become a setext heading'
)
assert.equal(slashInsertion('nope', at), null)
assert.match(todayIso(new Date(2026, 0, 5)), /^2026-01-05$/)

// --- wikilink: normalisation + ranking -------------------------------------
assert.equal(normalizeTitle('Café Résumé'), 'cafe resume')
const titles = ['Project plan', 'Meeting notes', 'Café ideas', 'Resume', 'résumé draft', 'Plan B', 'Zebra']
assert.equal(rankTitles('cafe', titles)[0], 'Café ideas', 'accent-insensitive')
assert.equal(rankTitles('RESUME', titles)[0], 'Resume', 'exact first, case-insensitive')
assert.ok(rankTitles('resume', titles).includes('résumé draft'))
assert.equal(rankTitles('plan', titles)[0], 'Plan B', 'prefix beats later substring')
assert.deepEqual(rankTitles('plan', titles).slice(0, 2), ['Plan B', 'Project plan'])
assert.ok(rankTitles('prjpln', titles).includes('Project plan'), 'fuzzy subsequence')
assert.deepEqual(rankTitles('qqq', titles), [])
assert.equal(rankTitles('', titles).length, titles.length)
assert.equal(rankTitles('', ['a', 'a', '']).length, 1, 'dedupes and drops empty')
assert.ok(titleScore('x', 'abc') < 0)
assert.equal(hasExactTitle('RÉSUMÉ', ['Resume']), true)
assert.equal(hasExactTitle('Res', ['Resume']), false)

// --- wikilink: insertion ---------------------------------------------------
assert.deepEqual(wikilinkInsertion('Foo', ']]'), { insert: 'Foo]]', extraTo: 2, cursor: 5 }, 'swallows auto-closed ]]')
assert.deepEqual(wikilinkInsertion('Foo', ' tail'), { insert: 'Foo]]', extraTo: 0, cursor: 5 })

console.log('PASS slash.test.mjs')
