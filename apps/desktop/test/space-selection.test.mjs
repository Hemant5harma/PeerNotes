// A selected space that disappears is replaced.
import assert from 'node:assert/strict'
import { spaceToSelect } from '../src/spaceSelection.ts'

const personal = { spaceId: 'p-new', kind: 'personal' }
const team = { spaceId: 'team', kind: 'shared' }
const other = { spaceId: 'other', kind: 'shared' }

assert.equal(spaceToSelect([], null), null, 'empty list: nothing to select')
assert.equal(spaceToSelect([], 'p-old'), null, 'empty list mid-link keeps the selection')
assert.equal(spaceToSelect([team, personal], null), 'p-new', 'nothing selected: Personal first')
assert.equal(spaceToSelect([team, other], null), 'team', 'no Personal: first space')
assert.equal(spaceToSelect([personal, team], 'team'), null, 'selected space still there: keep it')
// The bug: linking replaced the old Personal space; the old id must not stick.
assert.equal(spaceToSelect([personal], 'p-old'), 'p-new', 'linked device switches to the account Personal space')
assert.equal(spaceToSelect([personal, other], 'team'), 'p-new', 'removed shared space falls back to Personal')
assert.equal(spaceToSelect([other], 'team'), 'other', 'no Personal: first remaining space')
console.log('space-selection tests passed')
