import assert from 'node:assert/strict'
import { barFor, cleanKeyboardTools, DESKTOP_TOOLBAR } from '../src/format-toolbar.ts'
import { COMMANDS } from '../src/commands.ts'

function ctx(overrides = {}) {
  return {
    hasSelection: false,
    list: null,
    listDepth: 0,
    heading: 0,
    inCode: false,
    canUndo: true,
    canRedo: false,
    ...overrides
  }
}

// Bar state: copied from the former mobile keyboard-bar test.
assert.deepStrictEqual(barFor(ctx()), ['plus', 'checklist', 'bullet', 'heading', 'photo', 'undo', 'hide'])
assert.deepStrictEqual(barFor(ctx({ hasSelection: true })), ['bold', 'italic', 'highlight', 'link', 'strike', 'hide'])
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
  barFor(ctx({ hasSelection: true, inCode: true })),
  ['undo', 'hide'],
  'inCode overrides selection'
)
assert.deepStrictEqual(
  barFor(ctx({ hasSelection: true, list: 'bullet' })),
  ['bold', 'italic', 'highlight', 'link', 'strike', 'hide'],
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

// Tooltip shortcuts must match the registry shortcuts of the matching fmt.* command.
const FMT_FOR_TOOLBAR = {
  bold: 'fmt.bold',
  italic: 'fmt.italic',
  strike: 'fmt.strike',
  highlight: 'fmt.highlight',
  code: 'fmt.code'
}
for (const item of DESKTOP_TOOLBAR) {
  const fmtId = FMT_FOR_TOOLBAR[item.id]
  if (!fmtId) continue
  const command = COMMANDS.find((c) => c.id === fmtId)
  assert.ok(command, `${fmtId} must exist in commands.ts`)
  assert.equal(item.shortcut, command.shortcut, `toolbar shortcut for ${item.id} must match ${fmtId}`)
}
// Any toolbar item with a shortcut that has no fmt.* mapping must be a known exception (history keys).
for (const item of DESKTOP_TOOLBAR) {
  if (item.shortcut && !FMT_FOR_TOOLBAR[item.id]) {
    assert.ok(
      ['undo', 'redo'].includes(item.id),
      `toolbar item ${item.id} has a shortcut but no fmt.* command to check it against`
    )
  }
}

console.log('PASS format-toolbar.test.mjs')

// Customised plain bar: + first, Hide last, unknown and repeated ids dropped.
assert.deepStrictEqual(barFor(ctx(), ['bold', 'heading', 'nope', 'bold']), ['plus', 'bold', 'heading', 'hide'])
assert.deepStrictEqual(barFor(ctx(), []), ['plus', 'hide'])
assert.deepStrictEqual(barFor(ctx({ hasSelection: true }), ['bold'])[0], 'bold')
assert.deepStrictEqual(cleanKeyboardTools(['hide', 'plus', 'undo']), ['undo'])
