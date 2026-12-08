import assert from 'node:assert/strict'
import {
  barFor,
  cleanKeyboardTools,
  DESKTOP_TOOLBAR,
  formatPressed,
  keyboardOverflow,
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

// Eight primary actions, plus the controls for overflow and hiding the keyboard.
const defaults = ['plus', 'undo', 'redo', 'bold', 'italic', 'checklist', 'bullet', 'heading', 'more', 'hide']
assert.deepEqual(barFor(ctx()), defaults, 'Android toolbar starts with eight common actions')
assert.deepEqual(
  barFor(ctx({ hasSelection: true, list: 'task', inCode: true, formatting: { codeblock: true } })),
  defaults,
  'context never pushes preferred actions off the bar'
)
assert.deepEqual(
  barFor(ctx(), ['numbered', 'bold', 'heading', 'nope', 'bold', 'photo'], 4),
  ['plus', 'numbered', 'bold', 'more'],
  'a narrow toolbar honors saved order and sends the remaining items to overflow'
)
assert.deepEqual(barFor(ctx(), []), ['plus', 'more', 'hide'], 'hide all optional primary actions')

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
const overflow = keyboardOverflow(defaults, ctx({ list: 'bullet', formatting: { quote: true } }))
assert.deepEqual(overflow.slice(0, 2), ['outdent', 'indent'], 'list tools are first in overflow')
assert.ok(overflow.includes('quote') && overflow.includes('numbered'))
assert.ok(!overflow.some((id) => defaults.includes(id)), 'overflow excludes visible actions')
const formatting = readFormatState({ bold: 'mixed', heading6: true, code: true, link: 'true', undo: true })
assert.deepEqual(formatting, { bold: 'mixed', heading6: true, code: true })
assert.equal(textBlockStyle(formatting), 6)
assert.equal(formatPressed('bold', formatting), 'mixed')
assert.equal(formatPressed('heading', formatting), true)
assert.equal(formatPressed('undo', formatting), undefined)
assert.equal(formatPressed('heading', { paragraph: 'mixed', heading2: 'mixed' }), 'mixed')

console.log('PASS format-toolbar.test.mjs')

assert.deepEqual(cleanKeyboardTools(['hide', 'plus', 'undo', 'undo']), ['undo'])
