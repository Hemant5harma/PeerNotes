import assert from 'node:assert/strict'
import { toggleMode, rememberEditing } from '../src/shell/mode.ts'

// Editing → Reading.
assert.equal(toggleMode('live', 'live'), 'reading')
assert.equal(toggleMode('source', 'source'), 'reading')

// Reading → the last editing view.
assert.equal(toggleMode('reading', 'live'), 'live')
assert.equal(toggleMode('reading', 'source'), 'source')

// rememberEditing keeps the most recent editing view.
assert.equal(rememberEditing('live', 'source'), 'live')
assert.equal(rememberEditing('source', 'live'), 'source')
assert.equal(rememberEditing('reading', 'live'), 'live')
assert.equal(rememberEditing('reading', 'source'), 'source')

console.log('PASS mode.test.mjs')
