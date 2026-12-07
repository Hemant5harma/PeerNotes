import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { writingFocusRange } from '../src/mobile-typography.ts'
import { createWritingStatistics, writingStatisticsReporting } from '../src/writing-statistics.ts'

test('writing statistics count Markdown labels and code while skipping syntax, front matter and URLs', () => {
  const markdown = [
    '---',
    'title: Hidden metadata',
    '---',
    '# Café &amp; tea ###',
    '> 12. [x] Read [this link](https://example.com/a_(b) "Hidden title").',
    'Visit <https://example.org> or www.example.net.',
    'See [the reference][unused-id] and [[Target page|its alias]].',
    '',
    '[unused-id]: https://example.com "More metadata"',
    '',
    '~~~typescript',
    'return two words',
    '~~~',
    '',
    '    indented code'
  ].join('\r\n')
  assert.equal(createWritingStatistics(markdown).total.words, 18)
  assert.deepEqual(createWritingStatistics('**Café** &amp; tea').total, { words: 2, characters: 10 })
})

test('selection statistics use the full document Markdown context', () => {
  const markdown = '---\ntitle: Metadata\n---\nRead [a useful label](https://example.com).\n\n```js\nconst value\n```'
  const stats = createWritingStatistics(markdown)
  const select = (text) => {
    const from = markdown.indexOf(text)
    return stats.selection(from, from + text.length)
  }
  assert.deepEqual(select('useful label'), { words: 2, characters: 12 })
  assert.deepEqual(select('example'), { words: 0, characters: 0 })
  assert.deepEqual(select('Metadata'), { words: 0, characters: 0 })
  assert.deepEqual(select('const value'), { words: 2, characters: 11 })
})

test('writing focus follows either the paragraph or the sentence at the caret', () => {
  const doc = 'First sentence. Second sentence\nwraps here. Third sentence.\n\nOther paragraph.'
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.indexOf('wraps') + 2 },
    extensions: [markdown({ base: markdownLanguage })]
  })
  const focused = (unit) => {
    const { from, to } = writingFocusRange(state, unit)
    return state.sliceDoc(from, to).trimEnd()
  }
  assert.equal(focused('paragraph'), 'First sentence. Second sentence\nwraps here. Third sentence.')
  assert.equal(focused('sentence'), 'Second sentence\nwraps here.')
})

test('hard breaks separate words and URLs are omitted from literal code', () => {
  const markdown = 'First\\\nsecond `https://inline.test`\n\n```js\nfetch("https://code.test")\n```'
  assert.equal(createWritingStatistics(markdown).total.words, 3)
})

test('statistics coalesce edits and count every selected range without reporting caret moves', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reports = []
  const view = {
    state: EditorState.create({ doc: 'one two three', extensions: [EditorState.allowMultipleSelections.of(true)] })
  }
  const plugin = writingStatisticsReporting((stats) => reports.push(stats)).create(view)
  t.after(() => plugin.destroy())
  const update = (spec) => {
    const tr = view.state.update(spec)
    view.state = tr.state
    plugin.update({ view, docChanged: tr.docChanged, selectionSet: Boolean(tr.selection) })
  }

  t.mock.timers.tick(0)
  update({ selection: { anchor: 3 } })
  t.mock.timers.tick(0)
  assert.equal(reports.length, 1)

  update({ changes: { from: 3, insert: ' more' } })
  update({ changes: { from: 8, insert: ' words' } })
  t.mock.timers.tick(159)
  assert.equal(reports.length, 1)
  t.mock.timers.tick(1)
  assert.equal(reports.at(-1).total.words, 5)

  update({ selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(9, 14)]) })
  t.mock.timers.tick(0)
  assert.deepEqual(reports.at(-1).selection, { words: 2, characters: 8 })
})
