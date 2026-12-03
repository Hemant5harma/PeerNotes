// Pure-logic tests for the typed-name confirmation used by Delete space.
import assert from 'node:assert/strict'
import './account-sharing.test.mjs'
import './logout.test.mjs'
import './folders.test.mjs'
import { deleteConfirmMatches, deleteConfirmTarget } from '../src/spaceActions.ts'

assert.equal(deleteConfirmMatches('Team Notes', 'Team Notes'), true)
assert.equal(deleteConfirmMatches('  team notes  ', 'Team Notes'), true)
assert.equal(deleteConfirmMatches('Team', 'Team Notes'), false)
assert.equal(deleteConfirmMatches('', 'Team Notes'), false)
assert.equal(deleteConfirmMatches('  Team Notes ', '  Team Notes '), true)

// Empty name: the word "delete" is required.
assert.equal(deleteConfirmTarget('   '), 'delete')
assert.equal(deleteConfirmMatches('delete', ''), true)
assert.equal(deleteConfirmMatches('DELETE', '  '), true)
assert.equal(deleteConfirmMatches('', ''), false)
assert.equal(deleteConfirmMatches('nope', ''), false)

console.log('space-actions.test: ok')
