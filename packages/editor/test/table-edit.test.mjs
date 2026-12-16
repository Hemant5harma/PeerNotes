// Table editing planners (src/table-edit.ts): add/delete rows and columns,
// cell navigation and column alignment, run as pure text transforms.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { history, undoDepth } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import * as Y from 'yjs'
import { planMoveColumn, planMoveRow, planSetCell, planSetWidths, planTableOp, tableAt } from '../src/table-edit.ts'
import { formatTableMeta, parseTableMeta, scanTables } from '../src/live-preview-blocks.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { planCommand, tableKeymap } from '../src/commands.ts'

function apply(doc, plan) {
  let text = doc
  for (const c of [...plan.changes].sort((a, b) => b.from - a.from))
    text = text.slice(0, c.from) + c.insert + text.slice(c.to)
  return { text, caret: plan.selection.head }
}

/** Run `op` with the caret at the `^` marker; return the new text with `^` at the new caret. */
function run(marked, op) {
  const pos = marked.indexOf('^')
  const doc = marked.replace('^', '')
  const plan = planTableOp(doc, pos, op)
  if (!plan) return null
  const { text, caret } = apply(doc, plan)
  return text.slice(0, caret) + '^' + text.slice(caret)
}

// The table from the bug report: ragged source, caret in the second body row.
const ragged = '| Email | Profile |\n| --- | --- |\n|  a@b.c|  010|\n|  ^|  |'

assert.equal(
  run(ragged, 'format'),
  '| Email | Profile |\n| ----- | ------- |\n| a@b.c | 010     |\n| ^      |         |',
  'format pads every column to the same width'
)

assert.equal(
  run(ragged, 'addColumn'),
  '| Email | Column 3 | Profile |\n| --- | --- | --- |\n|  a@b.c|  |  010|\n|  | ^ |  |',
  'addColumn inserts after the caret column, with a header'
)

assert.equal(
  run(ragged, 'addColumnEnd'),
  '| Email | Profile | Column 3 |\n| --- | --- | --- |\n|  a@b.c|  010|  |\n|  |  | ^ |',
  'addColumnEnd appends a column'
)

assert.equal(
  run('| A | B |\n| --- | --- |\n| 1^ | 2 |', 'addRow'),
  '| A | B |\n| --- | --- |\n| 1 | 2 |\n| ^ |  |',
  'addRow inserts a row below, caret in the same column'
)

assert.equal(
  run('| A^ | B |\n| --- | --- |\n| 1 | 2 |', 'addRow'),
  '| A | B |\n| --- | --- |\n| ^ |  |\n| 1 | 2 |',
  'addRow from the header adds the first body row'
)

assert.equal(
  run('| A | B |\n| --- | --- |\n| 1^ | 2 |\n| 3 | 4 |', 'deleteRow'),
  '| A | B |\n| --- | --- |\n| 3^ | 4 |',
  'deleteRow removes the caret row'
)
assert.equal(run('| A^ | B |\n| --- | --- |\n| 1 | 2 |', 'deleteRow'), null, 'the header row cannot be deleted')

assert.equal(
  run('| A | B^ | C |\n| :-- | :-: | --: |\n| 1 | 2 | 3 |', 'deleteColumn'),
  '| A | C^ |\n| :-- | --: |\n| 1 | 3 |',
  'deleteColumn keeps the other columns and their alignment'
)
assert.equal(run('| A^ |\n| --- |\n| 1 |', 'deleteColumn'), null, 'the last column cannot be deleted')

// Tab navigation.
assert.equal(run('| A^ | B |\n| --- | --- |\n| 1 | 2 |', 'nextCell'), '| A | B^ |\n| --- | --- |\n| 1 | 2 |')
assert.equal(run('| A | B^ |\n| --- | --- |\n| 1 | 2 |', 'nextCell'), '| A | B |\n| --- | --- |\n| 1^ | 2 |')
assert.equal(
  run('| A | B |\n| --- | --- |\n| 1 | 2^ |', 'nextCell'),
  '| A | B |\n| --- | --- |\n| 1 | 2 |^',
  'Tab in the last cell moves past the table'
)
assert.equal(run('| A | B |\n| --- | --- |\n| 1^ | 2 |', 'prevCell'), '| A | B^ |\n| --- | --- |\n| 1 | 2 |')
assert.equal(run('| A^ | B |\n| --- | --- |', 'prevCell'), null, 'Shift-Tab in the first cell falls through')

// Enter adds a row; Enter on an empty last row leaves the table.
assert.equal(
  run('| A | B |\n| --- | --- |\n| 1 | 2^ |\nafter', 'enter'),
  '| A | B |\n| --- | --- |\n| 1 | 2 |\n|  | ^ |\nafter'
)
assert.equal(run('| A | B |\n| --- | --- |\n| 1 | 2 |\n| ^ |  |', 'enter'), '| A | B |\n| --- | --- |\n| 1 | 2 |\n^')

// Rows with missing cells are padded; escaped pipes stay inside a cell.
assert.equal(
  run('| A | B |\n| --- | --- |\n| x \\| y^ |', 'format'),
  '| A      | B   |\n| ------ | --- |\n| x \\| y^ |     |'
)

// Outside a table every op is a no-op, so Tab/Enter keep their usual meaning.
assert.equal(run('plain ^text', 'nextCell'), null)
assert.equal(run('plain ^text', 'enter'), null)

// The bridge / toolbar commands reach the same planner.
{
  const doc = '| A | B |\n| --- | --- |\n| 1 | 2 |'
  const plan = planCommand(doc, { from: 2, to: 2 }, 'tableAddColumn')
  assert.ok(plan)
  assert.equal(apply(doc, plan).text.split('\n')[0], '| A | Column 3 | B |')
  assert.equal(planCommand('no table', { from: 0, to: 0 }, 'tableAddRow'), null)
}

// In-place cell editing (the rendered table writes one cell at a time).
{
  const set = (doc, row, col, text) => {
    const plan = planSetCell(doc, 0, row, col, text)
    return plan ? apply(doc, plan).text : null
  }
  const doc = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n|  |  |'
  assert.equal(
    set(doc, 0, 0, 'Email'),
    '| Email | Column 2 |\n| --- | --- |\n|  |  |\n|  |  |',
    'header cell replaced in place'
  )
  assert.equal(
    set(doc, 1, 0, 'a@b.c'),
    '| Column 1 | Column 2 |\n| --- | --- |\n| a@b.c |  |\n|  |  |',
    'empty body cell filled'
  )
  assert.equal(
    set(doc, 2, 1, 'x'),
    '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n|  | x |',
    'last cell of the last row'
  )
  assert.equal(
    set(doc, 1, 1, 'a | b'),
    '| Column 1 | Column 2 |\n| --- | --- |\n|  | a \\| b |\n|  |  |',
    'a typed pipe is escaped'
  )
  assert.equal(
    set(doc, 1, 1, 'two\nlines'),
    '| Column 1 | Column 2 |\n| --- | --- |\n|  | two lines |\n|  |  |',
    'a pasted newline stays on the row'
  )
  assert.equal(
    set('| A | B |\n| --- | --- |\n| 1 | 2 |', 1, 0, ''),
    '| A | B |\n| --- | --- |\n|  | 2 |',
    'clearing a cell keeps the row'
  )
  assert.equal(
    set('| A | B |\n| --- | --- |\n| 1 |', 1, 1, 'new'),
    '| A | B |\n| --- | --- |\n| 1 | new |',
    'a missing cell is added'
  )
  assert.equal(set('| A | B |\n| --- | --- |\n| 1 | 2 |', 1, 0, '1'), null, 'no change, no plan')
  assert.equal(set('| A | B |\n| --- | --- |\n| 1 | 2 |', 5, 0, 'x'), null, 'no such row')
  assert.equal(set('no table here', 0, 0, 'x'), null)
  // Typing one character after another keeps building the same cell.
  let d = doc
  for (const s of ['h', 'he', 'he ', 'he y']) d = set(d, 1, 0, s) ?? d
  assert.equal(d.split('\n')[2], '| he y |  |')
}

// Ops can name the cell directly (the widget knows row and column).
assert.equal(
  run('^| A | B |\n| --- | --- |\n| 1 | 2 |', 'addRow') !== null &&
    apply(
      '| A | B |\n| --- | --- |\n| 1 | 2 |',
      planTableOp('| A | B |\n| --- | --- |\n| 1 | 2 |', 0, 'addRow', { row: 1, col: 1 })
    ).text,
  '| A | B |\n| --- | --- |\n| 1 | 2 |\n|  |  |'
)

// ---------------------------------------------------------------------------
// Table settings: column widths and full width, kept in a comment line.
// ---------------------------------------------------------------------------

assert.deepEqual(parseTableMeta('<!-- table cols=120,auto,240 full -->'), { widths: [120, null, 240], full: true })
assert.deepEqual(parseTableMeta('  <!--table full-->'), { widths: [], full: true })
assert.equal(parseTableMeta('<!-- a comment -->'), null)
assert.equal(parseTableMeta('<!-- tables are nice -->'), null)
assert.equal(formatTableMeta({ widths: [null, null], full: false }), null, 'defaults need no comment')
assert.equal(formatTableMeta({ widths: [120, null], full: true }), '<!-- table cols=120,auto full -->')

{
  const doc = 'Intro\n<!-- table cols=100,200 -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<!-- note -->\n| C |\n| --- |'
  const [t1, t2] = scanTables(doc)
  assert.equal(t1.blockFrom, doc.indexOf('<!-- table'), 'the settings line belongs to the table')
  assert.equal(t1.from, doc.indexOf('| A'))
  assert.deepEqual(t1.meta, { widths: [100, 200], full: false })
  assert.ok(t1.source.startsWith('<!-- table'))
  assert.equal(t2.blockFrom, t2.from, 'any other comment is not a settings line')
  assert.deepEqual(t2.meta, { widths: [], full: false })
}

const sized = '<!-- table cols=100,200 -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
const at = (row, col) => ({ row, col })
const op = (doc, name, cell) => {
  const plan = planTableOp(doc, 0, name, cell)
  return plan ? apply(doc, plan).text : null
}

assert.equal(
  op(sized, 'toggleFull', at(0, 0)),
  '<!-- table cols=100,200 full -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |',
  'full width is saved with the widths'
)
assert.equal(
  op(op(sized, 'toggleFull', at(0, 0)), 'toggleFull', at(0, 0)),
  '<!-- table cols=100,200 -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
)
assert.equal(
  op(sized, 'resetWidths', at(0, 0)),
  '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |',
  'resetting the widths drops the comment line'
)
assert.equal(op('| A |\n| --- |', 'resetWidths', at(0, 0)), null, 'nothing to reset')
assert.equal(
  op(sized, 'addColumn', at(1, 0)).split('\n')[0],
  '<!-- table cols=100,120,200 -->',
  'a new column gets a width when all the others have one'
)
assert.equal(
  op('<!-- table cols=100,auto -->\n| A | B |\n| --- | --- |', 'insertColumnLeft', at(0, 0)).split('\n')[0],
  '<!-- table cols=auto,100,auto -->',
  'otherwise it is automatic'
)
assert.equal(
  op(sized, 'deleteColumn', at(1, 0)).split('\n')[0],
  '<!-- table cols=200 -->',
  'a deleted column takes its width with it'
)
assert.equal(
  op(sized, 'moveColumnRight', at(1, 0)),
  '<!-- table cols=200,100 -->\n| B | A |\n| --- | --- |\n| 2 | 1 |\n| 4 | 3 |',
  'a moved column keeps its width and alignment'
)
assert.equal(op(sized, 'moveColumnLeft', at(1, 0)), null, 'the first column cannot move left')

// Rows.
assert.equal(op(sized, 'moveRowDown', at(1, 0)).split('\n').slice(3).join('|'), '| 3 | 4 ||| 1 | 2 |')
assert.equal(op(sized, 'moveRowUp', at(2, 0)).split('\n').slice(3).join('|'), '| 3 | 4 ||| 1 | 2 |')
assert.equal(op(sized, 'moveRowUp', at(1, 0)), null, 'the first body row cannot go above the header')
assert.equal(op(sized, 'moveRowDown', at(0, 0)), null, 'the header does not move')
assert.equal(op(sized, 'insertRowAbove', at(2, 0)).split('\n').slice(3).join('|'), '| 1 | 2 |||  |  ||| 3 | 4 |')
assert.equal(op(sized, 'insertRowAbove', at(0, 1)).split('\n')[3], '|  |  |', 'above the header = first body row')

// Alignment.
assert.equal(op(sized, 'alignCenter', at(2, 1)).split('\n')[2], '| --- | :-: |')
assert.equal(op(sized, 'alignRight', at(0, 0)).split('\n')[2], '| --: | --- |')
assert.equal(op('| A |\n| :-: |', 'alignNone', at(0, 0)), '| A |\n| --- |')
assert.equal(op('| A |\n| :-: |', 'alignCenter', at(0, 0)), null, 'already centered')

// Drag-and-drop moves and dragged widths.
assert.equal(
  apply(sized, planMoveRow(sized, 0, 2, 1))
    .text.split('\n')
    .slice(3)
    .join('|'),
  '| 3 | 4 ||| 1 | 2 |'
)
assert.equal(planMoveRow(sized, 0, 0, 2), null, 'the header cannot be dragged')
assert.equal(planMoveRow(sized, 0, 1, 1), null)
assert.equal(
  apply(sized, planMoveRow(sized, 0, 1, 99)).text.split('\n')[4],
  '| 1 | 2 |',
  'a drop past the end lands last'
)
assert.equal(apply(sized, planMoveColumn(sized, 0, 1, 0)).text.split('\n')[1], '| B | A |')
assert.equal(planMoveColumn(sized, 0, 0, 0), null)
assert.equal(
  apply(sized, planSetWidths(sized, 0, [150.4, 10])).text.split('\n')[0],
  '<!-- table cols=150,40 -->',
  'widths are rounded and kept above the minimum'
)
assert.equal(
  apply('| A | B |\n| --- | --- |', planSetWidths('| A | B |\n| --- | --- |', 0, [90, 90])).text.split('\n')[0],
  '<!-- table cols=90,90 -->',
  'the first resize adds the comment line'
)
assert.equal(planSetWidths(sized, 0, [100, 200]), null, 'unchanged widths, no plan')

// A caret on the settings line still finds its table, and cell edits keep the line.
assert.equal(tableAt(sized, 3)?.from, sized.indexOf('| A'))
assert.equal(apply(sized, planSetCell(sized, 0, 1, 0, 'x')).text.split('\n')[0], '<!-- table cols=100,200 -->')

// Reading view: the comment is hidden and its settings reach the <table>.
{
  const html = renderMarkdown(
    '<!-- table cols=100,200 full -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<!-- table cols=50,auto -->\n| X | Y |\n| --- | --- |\n\n<!-- other -->'
  ).html
  assert.ok(!html.includes('cols='), 'settings comments are not shown')
  assert.ok(html.includes('<table class="table-full" style="table-layout:fixed;width:100%">'), html)
  assert.ok(html.includes('<colgroup><col style="width:100px"><col style="width:200px"></colgroup>'), html)
  assert.ok(html.includes('<table>\n<colgroup><col style="width:50px"><col></colgroup>'), 'partial widths: auto layout')
  assert.ok(html.includes('&lt;!-- other --&gt;'), 'other comments render as before')
  assert.ok(!renderMarkdown('| A |\n| --- |').html.includes('colgroup'), 'a plain table is unchanged')
}

const simpleTable = '| A | B |\n| --- | --- |\n| x | y |'

for (const [description, suffix] of [
  ['heading', '# Status | next'],
  ['bullet list', '- a | b'],
  ['ordered list', '2. a | b'],
  ['blockquote', '> a | b'],
  ['fence', '~~~ a | b\ncode\n~~~'],
  ['indented code', '    a | b'],
  ['tab-indented code', '\ta | b'],
  ['thematic break', '---'],
  ['HTML block', '<div title="a | b">\n</div>']
]) {
  test('table stops before a following ' + description, () => {
    const doc = simpleTable + '\n' + suffix
    const table = tableAt(doc, 0)
    assert.equal(table.to, simpleTable.length)
    assert.equal(table.rows.length, 1)
    assert.equal(planMoveRow(doc, 0, 1, 2), null)
    const result = op(doc, 'deleteRow', at(1, 0))
    assert.ok(result.endsWith('\n' + suffix))
    if (description !== 'HTML block') {
      const tableHtml = renderMarkdown(doc).html.split('</table>')[0]
      assert.equal((tableHtml.match(/<tr>/g) ?? []).length, 2)
    }
  })
}

test('pipe-less body text remains a row as in Reading mode', () => {
  const doc = simpleTable + '\nsolo\n| z | w |\n\nTail'
  assert.match(renderMarkdown(doc).html, /<td>solo<\/td>\s*<td><\/td>/)
  const table = tableAt(doc, 0)
  assert.deepEqual(
    table.rows.map((row) => row.map((cell) => cell.text)),
    [['x', 'y'], ['solo'], ['z', 'w']]
  )
  assert.equal(op(doc, 'deleteRow', at(2, 0)).includes('solo'), false)
})

for (const [description, row, expected] of [
  ['header', 0, '|  | B\n--- | ---\nx | y'],
  ['body', 1, 'A | B\n--- | ---\n|  | y'],
  ['pipe-less body row', 2, 'A | B\n--- | ---\nx | y\n|  |']
]) {
  test('clearing a first cell preserves its column in the ' + description, () => {
    const doc = 'A | B\n--- | ---\nx | y' + (row === 2 ? '\nsolo' : '')
    const result = apply(doc, planSetCell(doc, 0, row, 0, '')).text
    assert.equal(result, expected)
    const table = tableAt(result, 0)
    assert.deepEqual(
      (row === 0 ? table.header : table.rows[row - 1]).map((cell) => cell.text),
      row === 2 ? [''] : ['', row === 0 ? 'B' : 'y']
    )
  })
}

function mergeTableEdits(doc, planA, planB) {
  const a = new Y.Doc()
  const b = new Y.Doc()
  try {
    const aText = a.getText('md')
    const bText = b.getText('md')
    aText.insert(0, doc)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    for (const [replica, text, plan] of [
      [a, aText, planA],
      [b, bText, planB]
    ]) {
      replica.transact(() => {
        for (const { from, to, insert } of [...plan.changes].reverse()) {
          if (to > from) text.delete(from, to - from)
          if (insert) text.insert(from, insert)
        }
      })
    }
    const updateA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
    const updateB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
    Y.applyUpdate(a, updateB)
    Y.applyUpdate(b, updateA)
    assert.equal(aText.toString(), bText.toString())
    return aText.toString()
  } finally {
    a.destroy()
    b.destroy()
  }
}

const collabTable = simpleTable.replace('| x |', '| abc |')

test('concurrent edits to opposite ends of a cell merge without duplication', () => {
  assert.equal(
    mergeTableEdits(collabTable, planSetCell(collabTable, 0, 1, 0, 'abcX'), planSetCell(collabTable, 0, 1, 0, 'Yabc')),
    collabTable.replace('abc', 'YabcX')
  )
})

test('cell diffs keep whole Unicode characters in Yjs', () => {
  for (const value of ['\u{1f642}', '\u{1fa01}']) {
    const doc = simpleTable.replace('x', '\u{1f601}')
    const plan = planSetCell(doc, 0, 1, 0, value)
    assert.equal(mergeTableEdits(doc, plan, { changes: [] }), simpleTable.replace('x', value))
  }
})

test('row insertion preserves CRLF and the following block', () => {
  const doc = (simpleTable + '\n# Status | next').replaceAll('\n', '\r\n')
  const result = op(doc, 'addRowEnd', at(1, 0))
  assert.equal(result, doc.replace('\r\n# Status', '\r\n|  |  |\r\n# Status'))
})

test('concurrent row insertion leaves a peer edit in its original cell', () => {
  const doc = collabTable + '\n# Status | next'
  for (const [name, row, index] of [
    ['addRowEnd', 1, 1],
    ['addRow', 1, 1],
    ['insertRowAbove', 1, 0],
    ['enter', 1, 1]
  ]) {
    const plan = planTableOp(doc, 0, name, at(row, 1))
    const merged = mergeTableEdits(doc, plan, planSetCell(doc, 0, 1, 0, 'abcX'))
    const table = tableAt(merged, 0)
    assert.equal(table.header[0].text, 'A', name)
    assert.equal(table.rows.length, 2, name)
    assert.deepEqual(
      table.rows[index].map((cell) => cell.text),
      ['', ''],
      name
    )
    assert.deepEqual(
      table.rows[1 - index].map((cell) => cell.text),
      ['abcX', 'y'],
      name
    )
    assert.ok(merged.endsWith('\n# Status | next'), name)
  }
})

test('a cell append stays above the inserted row when there is no trailing pipe', () => {
  const doc = '| A | B |\n| --- | --- |\nx | abc\n# Status | next'
  const plan = planTableOp(doc, 0, 'addRowEnd', at(1, 0))
  const result = mergeTableEdits(doc, plan, planSetCell(doc, 0, 1, 1, 'abcX'))
  assert.equal(result, '| A | B |\n| --- | --- |\nx | abcX\n|  |  |\n# Status | next')
})

test('deleting and moving rows preserve a collaborator edit in a different row', () => {
  const doc = simpleTable + '\n| first | 1 |\n| middle | 2 |\n| last | 3 |'
  const peer = planSetCell(doc, 0, 3, 0, 'middXle')
  for (const [plan, expected] of [
    [planTableOp(doc, 0, 'deleteRow', at(2, 0)), simpleTable + '\n| middXle | 2 |\n| last | 3 |'],
    [planMoveRow(doc, 0, 2, 4), simpleTable + '\n| middXle | 2 |\n| last | 3 |\n| first | 1 |']
  ]) {
    assert.equal(mergeTableEdits(doc, plan, peer), expected)
  }
})

test('column insertion, deletion, movement and alignment preserve peer edits in other cells', () => {
  const doc = '| A | B | C | D |\n| --- | --- | --- | --- |\n| x | y | peer | z |'
  const peer = planSetCell(doc, 0, 1, 2, 'peXer')
  for (const [plan, expected] of [
    [planTableOp(doc, 0, 'addColumn', at(1, 0)), '| x |  | y | peXer | z |'],
    [planTableOp(doc, 0, 'deleteColumn', at(1, 0)), '| y | peXer | z |'],
    [planMoveColumn(doc, 0, 0, 3), '| y | peXer | z | x |'],
    [planTableOp(doc, 0, 'alignRight', at(1, 0)), '| x | y | peXer | z |']
  ]) {
    assert.equal(mergeTableEdits(doc, plan, peer).split('\n')[2], expected)
  }
})

test('adding a row beside a long cell inserts only an unpadded row', () => {
  const doc = simpleTable.replace('x', 'x'.repeat(10000)) + '\n| a | b |'.repeat(200)
  const plan = planTableOp(doc, 0, 'addRowEnd', at(1, 0))
  assert.deepEqual(plan.changes, [{ from: doc.length, to: doc.length, insert: '\n|  |  |' }])
})

test('width changes and column moves leave surplus cells hidden and untouched', () => {
  const doc = simpleTable.replace('| x | y |', '| x | y |   hidden   |')
  const resized = apply(doc, planSetWidths(doc, 0, [100, 200])).text
  assert.equal(resized, '<!-- table cols=100,200 -->\n' + doc)
  const moved = apply(resized, planMoveColumn(resized, 0, 0, 1)).text
  assert.equal(moved.split('\n').at(-1), '| y | x |   hidden   |')
  assert.equal(tableAt(moved, 0).header.length, 2)
  assert.doesNotMatch(renderMarkdown(moved).html, /hidden/)
})

test('width changes, formatting and column moves preserve code spans with escaped pipes', () => {
  for (const slash of ['\\', '\\\\']) {
    const code = '\u0060a' + slash + '|b\u0060'
    const doc = simpleTable.replace('x | y', code + ' | keep')
    const resized = apply(doc, planSetWidths(doc, 0, [100, 200])).text
    assert.equal(resized, '<!-- table cols=100,200 -->\n' + doc)
    const moved = apply(resized, planMoveColumn(resized, 0, 0, 1)).text
    const formatted = op(moved, 'format', at(1, 1))
    assert.deepEqual(
      tableAt(formatted, 0).rows[0].map((cell) => cell.text),
      ['keep', code]
    )
    assert.ok(renderMarkdown(formatted).html.includes('<code>a' + slash.slice(1) + '|b</code>'))
  }
})

test('list-item tables are recognised in Live and keep their indentation through edits', () => {
  const list = '12. Item\n\n'
  const doc =
    list +
    (simpleTable + '\n| more | cells |')
      .split('\n')
      .map((line) => '    ' + line)
      .join('\n')
  const pos = doc.indexOf('| A')
  assert.match(renderMarkdown(doc).html.split('</li>')[0], /<li>[\s\S]*<table\b/)
  assert.equal(tableAt(doc, pos)?.header.length, 2)
  const plans = [
    ...[
      'addRow',
      'deleteRow',
      'moveRowDown',
      'addColumn',
      'deleteColumn',
      'moveColumnRight',
      'alignRight',
      'format'
    ].map((name) => planTableOp(doc, pos, name, at(1, 0))),
    planSetWidths(doc, pos, [100, 200])
  ]
  for (const plan of plans) {
    const result = apply(doc, plan).text
    assert.ok(result.startsWith(list))
    assert.ok(
      result
        .slice(list.length)
        .split('\n')
        .every((line) => line.startsWith('    ')),
      result
    )
    assert.match(renderMarkdown(result).html.split('</li>')[0], /<li>[\s\S]*<table\b/)
    assert.ok(tableAt(result, result.indexOf('|', list.length)))
  }
})

test('Source Tab and Shift-Tab move the caret without editing or adding an undo step', () => {
  const doc = simpleTable
  for (const [key, from, to] of [
    ['Tab', 'A', 'B'],
    ['Shift-Tab', 'x', 'B'],
    ['Tab', 'y', null]
  ]) {
    const view = {
      state: EditorState.create({ doc, selection: { anchor: doc.indexOf(from) + 1 }, extensions: [history()] }),
      dispatch(spec) {
        this.state = this.state.update(spec).state
      }
    }
    assert.equal(tableKeymap.find((binding) => binding.key === key).run(view), true)
    assert.equal(view.state.doc.toString(), doc)
    assert.equal(view.state.selection.main.head, to ? doc.indexOf(to) + 1 : doc.length)
    assert.equal(undoDepth(view.state), 0)
  }
})
test('Tab on a short row inserts only the missing cell', () => {
  const doc = simpleTable.replace('| x | y |', '| x |')
  const plan = planTableOp(doc, doc.length, 'nextCell')
  assert.deepEqual(plan.changes, [{ from: doc.length, to: doc.length, insert: '  |' }])
  assert.equal(apply(doc, plan).text, doc + '  |')
  assert.equal(plan.selection.head, doc.length + 1)
})

test('Format Table aligns display widths for wide, joined emoji and combining characters', () => {
  const doc = '| 界 | 👩‍💻 | e\u0301 |\n| --- | --- | --- |\n| abc | abc | abc |'
  assert.equal(op(doc, 'format', at(0, 0)).split('\n')[0], '| 界  | 👩‍💻  | e\u0301   |')
})

test('Format Table bounds padding when a cell is very long', () => {
  const long = 'x'.repeat(10000)
  const doc = simpleTable.replace('x', long)
  const lines = op(doc, 'format', at(1, 0)).split('\n')
  assert.ok(lines[0].indexOf('|', 1) <= 44, lines[0])
  assert.ok(lines[1].split('|')[1].trim().length <= 43)
  assert.equal(lines[2].slice(0, long.length + 4), '| ' + long + ' |')
})

test('table settings cross blank lines like Reading but stop at another block', () => {
  const meta = '<!-- table cols=80,100 -->'
  const doc = meta + '\n\n \t\n' + simpleTable
  assert.match(renderMarkdown(doc).html, /width:80px/)
  assert.deepEqual(tableAt(doc, doc.indexOf('| A')).meta.widths, [80, 100])
  assert.equal(apply(doc, planSetWidths(doc, 0, [90, 100])).text, doc.replace('80', '90'))
  const separated = meta + '\n\n# Heading\n\n' + simpleTable
  assert.deepEqual(tableAt(separated, separated.indexOf('| A')).meta.widths, [])
  assert.doesNotMatch(renderMarkdown(separated).html, /width:80px/)
})

console.log('table-edit tests passed')

test('table commands leave display math delimiters and body untouched', () => {
  const table = '| A | B |\n| --- | --- |\n| x | y |'
  const math = '$$\n' + table + '\n$$'
  const doc = math + '\n\n' + table
  for (const pos of [doc.indexOf('| A'), doc.indexOf('| x'), math.length - 2]) {
    assert.equal(tableAt(doc, pos), null)
    assert.equal(planTableOp(doc, pos, 'deleteRow'), null)
  }
  assert.deepEqual(
    scanTables(doc).map(({ source }) => source),
    [table]
  )
})
