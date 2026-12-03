// Table editing planners (src/table-edit.ts): add/delete rows and columns,
// cell navigation and column alignment, run as pure text transforms.

import assert from 'node:assert/strict'
import { planMoveColumn, planMoveRow, planSetCell, planSetWidths, planTableOp, tableAt } from '../src/table-edit.ts'
import { formatTableMeta, parseTableMeta, scanTables } from '../src/live-preview-blocks.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { planCommand } from '../src/commands.ts'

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
  '| Email | Column 3 | Profile |\n| ----- | -------- | ------- |\n| a@b.c |          | 010     |\n|       | ^         |         |',
  'addColumn inserts after the caret column, with a header'
)

assert.equal(
  run(ragged, 'addColumnEnd'),
  '| Email | Profile | Column 3 |\n| ----- | ------- | -------- |\n| a@b.c | 010     |          |\n|       |         | ^         |',
  'addColumnEnd appends a column'
)

assert.equal(
  run('| A | B |\n| --- | --- |\n| 1^ | 2 |', 'addRow'),
  '| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| ^    |     |',
  'addRow inserts a row below, caret in the same column'
)

assert.equal(
  run('| A^ | B |\n| --- | --- |\n| 1 | 2 |', 'addRow'),
  '| A   | B   |\n| --- | --- |\n| ^    |     |\n| 1   | 2   |',
  'addRow from the header adds the first body row'
)

assert.equal(
  run('| A | B |\n| --- | --- |\n| 1^ | 2 |\n| 3 | 4 |', 'deleteRow'),
  '| A   | B   |\n| --- | --- |\n| 3^   | 4   |',
  'deleteRow removes the caret row'
)
assert.equal(run('| A^ | B |\n| --- | --- |\n| 1 | 2 |', 'deleteRow'), null, 'the header row cannot be deleted')

assert.equal(
  run('| A | B^ | C |\n| :-- | :-: | --: |\n| 1 | 2 | 3 |', 'deleteColumn'),
  '| A   | C^   |\n| :-- | --: |\n| 1   | 3   |',
  'deleteColumn keeps the other columns and their alignment'
)
assert.equal(run('| A^ |\n| --- |\n| 1 |', 'deleteColumn'), null, 'the last column cannot be deleted')

// Tab navigation.
assert.equal(run('| A^ | B |\n| --- | --- |\n| 1 | 2 |', 'nextCell'), '| A   | B^   |\n| --- | --- |\n| 1   | 2   |')
assert.equal(run('| A | B^ |\n| --- | --- |\n| 1 | 2 |', 'nextCell'), '| A   | B   |\n| --- | --- |\n| 1^   | 2   |')
assert.equal(
  run('| A | B |\n| --- | --- |\n| 1 | 2^ |', 'nextCell'),
  '| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| ^    |     |',
  'Tab in the last cell adds a row'
)
assert.equal(run('| A | B |\n| --- | --- |\n| 1^ | 2 |', 'prevCell'), '| A   | B^   |\n| --- | --- |\n| 1   | 2   |')
assert.equal(run('| A^ | B |\n| --- | --- |', 'prevCell'), null, 'Shift-Tab in the first cell falls through')

// Enter adds a row; Enter on an empty last row leaves the table.
assert.equal(
  run('| A | B |\n| --- | --- |\n| 1 | 2^ |\nafter', 'enter'),
  '| A   | B   |\n| --- | --- |\n| 1   | 2   |\n|     | ^    |\nafter'
)
assert.equal(
  run('| A | B |\n| --- | --- |\n| 1 | 2 |\n| ^ |  |', 'enter'),
  '| A   | B   |\n| --- | --- |\n| 1   | 2   |\n^'
)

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
  assert.equal(apply(doc, plan).text.split('\n')[0], '| A   | Column 3 | B   |')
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
    '| A   | B   |\n| --- | --- |\n| 1   | new |',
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
  '| A   | B   |\n| --- | --- |\n| 1   | 2   |\n|     |     |'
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
  '<!-- table cols=100,200 full -->\n| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| 3   | 4   |',
  'full width is saved with the widths'
)
assert.equal(
  op(op(sized, 'toggleFull', at(0, 0)), 'toggleFull', at(0, 0)),
  '<!-- table cols=100,200 -->\n| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| 3   | 4   |'
)
assert.equal(
  op(sized, 'resetWidths', at(0, 0)),
  '| A   | B   |\n| --- | --- |\n| 1   | 2   |\n| 3   | 4   |',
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
  '<!-- table cols=200,100 -->\n| B   | A   |\n| --- | --- |\n| 2   | 1   |\n| 4   | 3   |',
  'a moved column keeps its width and alignment'
)
assert.equal(op(sized, 'moveColumnLeft', at(1, 0)), null, 'the first column cannot move left')

// Rows.
assert.equal(op(sized, 'moveRowDown', at(1, 0)).split('\n').slice(3).join('|'), '| 3   | 4   ||| 1   | 2   |')
assert.equal(op(sized, 'moveRowUp', at(2, 0)).split('\n').slice(3).join('|'), '| 3   | 4   ||| 1   | 2   |')
assert.equal(op(sized, 'moveRowUp', at(1, 0)), null, 'the first body row cannot go above the header')
assert.equal(op(sized, 'moveRowDown', at(0, 0)), null, 'the header does not move')
assert.equal(
  op(sized, 'insertRowAbove', at(2, 0)).split('\n').slice(3).join('|'),
  '| 1   | 2   |||     |     ||| 3   | 4   |'
)
assert.equal(op(sized, 'insertRowAbove', at(0, 1)).split('\n')[3], '|     |     |', 'above the header = first body row')

// Alignment.
assert.equal(op(sized, 'alignCenter', at(2, 1)).split('\n')[2], '| --- | :-: |')
assert.equal(op(sized, 'alignRight', at(0, 0)).split('\n')[2], '| --: | --- |')
assert.equal(op('| A |\n| :-: |', 'alignNone', at(0, 0)), '| A   |\n| --- |')
assert.equal(op('| A |\n| :-: |', 'alignCenter', at(0, 0)), null, 'already centered')

// Drag-and-drop moves and dragged widths.
assert.equal(
  apply(sized, planMoveRow(sized, 0, 2, 1))
    .text.split('\n')
    .slice(3)
    .join('|'),
  '| 3   | 4   ||| 1   | 2   |'
)
assert.equal(planMoveRow(sized, 0, 0, 2), null, 'the header cannot be dragged')
assert.equal(planMoveRow(sized, 0, 1, 1), null)
assert.equal(
  apply(sized, planMoveRow(sized, 0, 1, 99)).text.split('\n')[4],
  '| 1   | 2   |',
  'a drop past the end lands last'
)
assert.equal(apply(sized, planMoveColumn(sized, 0, 1, 0)).text.split('\n')[1], '| B   | A   |')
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

console.log('table-edit tests passed')
