// Pure formatting plans (src/format.ts) run directly in Node: no DOM, no CodeMirror.
//
//   node packages/editor/test/format.test.mjs   -> prints PASS, exit 0
import assert from 'node:assert/strict'
import { planFormat, headingLine, taskLine } from '../src/format.ts'

/** Apply a plan to `doc` and return { text, selected }. */
function run(doc, from, to, kind) {
  const plan = planFormat(doc, { from, to }, kind)
  // Changes are expressed against the ORIGINAL doc; apply from the end.
  let text = doc
  for (const c of [...plan.changes].sort((a, b) => b.from - a.from)) {
    text = text.slice(0, c.from) + c.insert + text.slice(c.to)
  }
  return { text, selected: text.slice(plan.selection.anchor, plan.selection.head) }
}

// bold: wrap, keep selection on the word
assert.deepEqual(run('hello world', 0, 5, 'bold'), { text: '**hello** world', selected: 'hello' })
// bold again with the inside selected -> unwrap
assert.deepEqual(run('**hello** world', 2, 7, 'bold'), { text: 'hello world', selected: 'hello' })
// bold with the markers selected -> unwrap
assert.deepEqual(run('**hello** world', 0, 9, 'bold'), { text: 'hello world', selected: 'hello' })
// caret inside a word wraps the word
assert.deepEqual(run('hello world', 8, 8, 'bold'), { text: 'hello **world**', selected: 'world' })
// caret in empty space inserts a pair with the caret between
{
  const r = run('a  b', 2, 2, 'bold')
  assert.equal(r.text, 'a **** b')
}
// italic does not unwrap bold, and vice versa
assert.equal(run('**hi**', 2, 4, 'italic').text, '***hi***')
assert.equal(run('*hi*', 1, 3, 'italic').text, 'hi')
assert.equal(run('***hi***', 3, 5, 'italic').text, '**hi**')
assert.equal(run('***hi***', 3, 5, 'bold').text, '*hi*')
assert.equal(run('*hi*', 1, 3, 'bold').text, '***hi***')
// whole marked text selected (select-all after formatting) toggles too
assert.equal(run('*hi*', 0, 4, 'italic').text, 'hi')
assert.equal(run('**hi**', 0, 6, 'bold').text, 'hi')
assert.equal(run('**hi**', 0, 6, 'italic').text, '***hi***')
assert.equal(run('***hi***', 0, 8, 'italic').text, '**hi**')
assert.equal(run('~~gone~~', 0, 8, 'strike').text, 'gone')
// strike, highlight, inline code
assert.equal(run('gone', 0, 4, 'strike').text, '~~gone~~')
assert.equal(run('~~gone~~', 2, 6, 'strike').text, 'gone')
assert.equal(run('mark', 0, 4, 'highlight').text, '==mark==')
assert.equal(run('==mark==', 2, 6, 'highlight').text, 'mark')
assert.equal(run('x = 1', 0, 5, 'code').text, '`x = 1`')
assert.equal(run('`x`', 1, 2, 'code').text, 'x')
assert.deepEqual(
  run('a ` b', 0, 5, 'code'),
  { text: '`` a ` b ``', selected: 'a ` b' },
  'inline code uses a longer fence'
)
assert.deepEqual(
  run('`` a ` b ``', 3, 8, 'code'),
  { text: 'a ` b', selected: 'a ` b' },
  'inline code toggles a longer fence off'
)
assert.equal(run('a `` b', 0, 6, 'code').text, '``` a `` b ```', 'inline code exceeds the longest backtick run')
assert.equal(run('`edge', 0, 5, 'code').text, '`` `edge ``', 'inline code separates a backtick at the edge')
// multi-line code -> fenced block, and back
assert.equal(run('a\nb', 0, 3, 'code').text, '```\na\nb\n```')
assert.equal(run('```\na\nb\n```', 0, 11, 'code').text, 'a\nb')
// multi-byte / unicode word under the caret
assert.equal(run('नमस्ते दुनिया', 0, 0, 'bold').text, '**नमस्ते** दुनिया')

// headings: set, switch level, toggle off
assert.equal(headingLine('Title', 1), '# Title')
assert.equal(headingLine('# Title', 2), '## Title')
assert.equal(headingLine('## Title', 2), 'Title')
assert.equal(headingLine('###### Deep', 3), '### Deep')
assert.equal(run('one\ntwo', 0, 7, 'h2').text, '## one\n## two')
assert.equal(run('## one', 3, 3, 'h2').text, 'one')

// task: plain -> unchecked -> checked -> plain; bullets keep indentation
assert.equal(taskLine('buy milk'), '- [ ] buy milk')
assert.equal(taskLine('- [ ] buy milk'), '- [x] buy milk')
assert.equal(taskLine('- [x] buy milk'), 'buy milk')
assert.equal(taskLine('- buy milk'), '- [ ] buy milk')
assert.equal(taskLine('  * [X] nested'), '  nested')
assert.equal(taskLine('  - nested'), '  - [ ] nested')
assert.equal(run('a\nb', 0, 3, 'task').text, '- [ ] a\n- [ ] b')
// the caret stays on the same word after the line prefix is added
assert.equal(run('a\nb', 2, 2, 'task').text, 'a\n- [ ] b')

assert.equal(run('\nnext', 0, 0, 'h2').text, '## \nnext', 'heading formats a blank first line')
assert.equal(run('\nnext', 0, 0, 'task').text, '- [ ] \nnext', 'task formats a blank first line')

// empty doc is safe
assert.equal(run('', 0, 0, 'task').text, '- [ ] ')
assert.equal(run('', 0, 0, 'h1').text, '# ')

// Regression: across paragraphs, blank lines stay blank (no stray `- [ ] ` / `# `).
assert.equal(run('one\n\ntwo', 0, 8, 'task').text, '- [ ] one\n\n- [ ] two')
assert.equal(run('one\n\ntwo', 0, 8, 'h2').text, '## one\n\n## two')
assert.deepEqual(run('one\n\ntwo', 0, 8, 'task').selected, '- [ ] one\n\n- [ ] two'.slice(6))

// Regression: Code on lines just inside a fenced block removes the fences.
assert.deepEqual(run('```\na\nb\n```', 4, 7, 'code'), { text: 'a\nb', selected: 'a\nb' })

console.log('PASS format.test.mjs')
