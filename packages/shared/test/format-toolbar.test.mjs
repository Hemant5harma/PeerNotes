import assert from 'node:assert/strict'
import {
  barFor,
  cleanKeyboardTools,
  DESKTOP_TOOLBAR,
  formatPressed,
  readFormatState,
  textBlockStyle
} from '../src/format-toolbar.ts'
import { COMMANDS } from '../src/commands.ts'

function ctx(overrides = {}) {
  return {
    hasSelection: false,
    list: null,
    listDepth: 0,
    heading: 0,
    inCode: false,
    formatting: {},
    canUndo: true,
    canRedo: false,
    ...overrides
  }
}

// Bar state: copied from the former mobile keyboard-bar test.
assert.deepStrictEqual(barFor(ctx()), ['plus', 'checklist', 'bullet', 'heading', 'photo', 'undo', 'hide'])
assert.deepStrictEqual(barFor(ctx({ hasSelection: true })), [
  'bold',
  'italic',
  'highlight',
  'link',
  'strike',
  'code',
  'hide'
])
assert.deepStrictEqual(barFor(ctx({ list: 'bullet', listDepth: 1 })), [
  'outdent',
  'indent',
  'checklist',
  'numbered',
  'undo',
  'hide'
])
assert.deepStrictEqual(barFor(ctx({ list: 'ordered', listDepth: 2 })), [
  'outdent',
  'indent',
  'checklist',
  'numbered',
  'undo',
  'hide'
])
assert.deepStrictEqual(barFor(ctx({ list: 'task' })), ['outdent', 'indent', 'checklist', 'numbered', 'undo', 'hide'])
assert.deepStrictEqual(barFor(ctx({ inCode: true })), ['undo', 'hide'])
assert.deepStrictEqual(
  barFor(ctx({ hasSelection: true, inCode: true, formatting: { codeblock: true } })),
  ['undo', 'codeblock', 'hide'],
  'a selection wholly inside a code block keeps the code block tools'
)
assert.deepStrictEqual(
  barFor(ctx({ hasSelection: true, list: 'bullet' })),
  ['bold', 'italic', 'highlight', 'link', 'strike', 'code', 'hide'],
  'selection overrides list'
)

// Selection state has ≤ 7 items.
assert.ok(barFor(ctx({ hasSelection: true })).length <= 7)
// List state has ≤ 7 items.
assert.ok(barFor(ctx({ list: 'bullet' })).length <= 7)
// Typing state has ≤ 7 items.
assert.ok(barFor(ctx()).length <= 7)

// Every desktop toolbar command (except the image picker) must be a known editor
// FormatCommand. The import is deliberately not guarded: if the editor package
// cannot be resolved, this test must fail loudly rather than check a stale copy.
const { FORMAT_COMMANDS } = await import('../../editor/src/commands.ts')
const valid = new Set(FORMAT_COMMANDS)
for (const item of DESKTOP_TOOLBAR) {
  if (item.id === 'image') continue
  assert.ok(valid.has(item.command), `toolbar command ${item.command} (${item.id}) must be a FormatCommand`)
}

// Toolbar ids are unique.
const ids = DESKTOP_TOOLBAR.map((item) => item.id)
assert.equal(new Set(ids).size, ids.length, 'toolbar ids are unique')

for (const item of DESKTOP_TOOLBAR) {
  if (item.shortcutId) {
    assert.equal(item.shortcutId, `fmt.${item.id}`)
    assert.ok(COMMANDS.find((command) => command.id === item.shortcutId)?.shortcut)
  }
  if (item.shortcut) assert.ok(['undo', 'redo'].includes(item.id))
}

assert.deepEqual(barFor(null), ['hide'], 'only Hide keyboard is available without body focus')
assert.deepEqual(
  barFor(ctx({ list: 'bullet', formatting: { bullet: true } })),
  ['outdent', 'indent', 'checklist', 'numbered', 'undo', 'bullet', 'hide'],
  'an active bullet list is visible on the contextual bar'
)
const formatting = readFormatState({ bold: 'mixed', heading6: true, code: true, link: 'true', undo: true })
assert.deepEqual(formatting, { bold: 'mixed', heading6: true, code: true })
assert.equal(textBlockStyle(formatting), 6)
assert.equal(formatPressed('bold', formatting), 'mixed')
assert.equal(formatPressed('heading', formatting), true)
assert.equal(formatPressed('undo', formatting), undefined)
assert.equal(formatPressed('heading', { paragraph: 'mixed', heading2: 'mixed' }), 'mixed')

console.log('PASS format-toolbar.test.mjs')

// Customised plain bar: + first, Hide last, unknown and repeated ids dropped.
assert.deepStrictEqual(barFor(ctx(), ['bold', 'heading', 'nope', 'bold']), ['plus', 'bold', 'heading', 'hide'])
assert.deepStrictEqual(barFor(ctx(), []), ['plus', 'hide'])
assert.deepStrictEqual(barFor(ctx({ hasSelection: true }), ['bold'])[0], 'bold')
assert.deepStrictEqual(cleanKeyboardTools(['hide', 'plus', 'undo']), ['undo'])
