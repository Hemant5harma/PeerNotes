import assert from 'node:assert'
import { NOTE_INFO_TABS, NOTE_INFO_TAB_LABELS, editorChromeLayer, noteInfoDefaultTab } from '../src/sheetState.ts'

// Verify the tab constants are stable and cover the UI labels.
assert.deepStrictEqual(NOTE_INFO_TABS, ['outline', 'links', 'history', 'info'])
assert.strictEqual(NOTE_INFO_TAB_LABELS.outline, 'Outline')
assert.strictEqual(NOTE_INFO_TAB_LABELS.links, 'Links')
assert.strictEqual(NOTE_INFO_TAB_LABELS.history, 'History')
assert.strictEqual(NOTE_INFO_TAB_LABELS.info, 'Info')

// Default tab should prefer the first tab that has content.
assert.strictEqual(noteInfoDefaultTab({ outline: 3, links: 2, history: 1, info: 1 }), 'outline')
assert.strictEqual(noteInfoDefaultTab({ outline: 0, links: 2, history: 1, info: 1 }), 'links')
assert.strictEqual(noteInfoDefaultTab({ outline: 0, links: 0, history: 5, info: 1 }), 'history')
assert.strictEqual(noteInfoDefaultTab({ outline: 0, links: 0, history: 0, info: 1 }), 'info')
assert.strictEqual(noteInfoDefaultTab({}), 'info')

// Back-handling priority: the sheet is visually above the menu.
assert.strictEqual(editorChromeLayer({ sheetOpen: true, menuOpen: false }), 'sheet')
assert.strictEqual(editorChromeLayer({ sheetOpen: true, menuOpen: true }), 'sheet')
assert.strictEqual(editorChromeLayer({ sheetOpen: false, menuOpen: true }), 'menu')
assert.strictEqual(editorChromeLayer({ sheetOpen: false, menuOpen: false }), 'none')

console.log('sheet-state test OK')

// Include update regressions in the existing mobile/root runner without a script change.
await import('./updates.test.mjs')
