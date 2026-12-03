// Pure-logic tests for resolveCurrentSpace (bug audit C9): Home keeps only
// the selected space's id in state and derives the space it shows from the
// latest spaces list — renames and role changes resolve to the fresh object,
// and a left/removed space falls back to the personal space, then the first
// space, then the empty state.
import assert from 'node:assert/strict'
import { resolveCurrentSpace } from '../src/currentSpace.ts'

const space = (spaceId, name, kind, writable = false, role = 'viewer') => ({
  spaceId,
  name,
  kind,
  person: null,
  writable,
  role
})

// The selected space is returned as-is (identity), whatever its position.
const alpha = space('a', 'Alpha', 'personal')
const beta = space('b', 'Beta', 'shared')
assert.equal(resolveCurrentSpace([alpha, beta], 'b'), beta)
assert.equal(resolveCurrentSpace([alpha, beta], 'a'), alpha)

// A space renamed on another device resolves to the fresh object, so the new
// name is visible on the next refresh — no stale copy is kept around.
{
  const renamed = space('a', 'New name', 'shared')
  assert.equal(resolveCurrentSpace([renamed], 'a')?.name, 'New name')
}

// A writable/role change resolves to the fresh flags — Home shows the new
// role as soon as the list refreshes, not the stale one.
{
  const demoted = space('a', 'Alpha', 'shared', false, 'viewer')
  const resolved = resolveCurrentSpace([demoted], 'a')
  assert.equal(resolved?.writable, false)
  assert.equal(resolved?.role, 'viewer')
}

// Selected space missing (left or removed elsewhere) → the personal space,
// even when it is not first in the list.
{
  const shared = space('a', 'Alpha', 'shared')
  const personal = space('p', 'Personal', 'personal')
  assert.equal(resolveCurrentSpace([shared, personal], 'gone'), personal)
}

// Selected space missing and no personal space → the first available space.
{
  const a = space('a', 'Alpha', 'shared')
  const b = space('b', 'Beta', 'shared')
  assert.equal(resolveCurrentSpace([a, b], 'gone'), a)
}

// Null selection (first load) → the personal space is preferred, else the
// first one.
{
  const shared = space('a', 'Alpha', 'shared')
  const personal = space('p', 'Personal', 'personal')
  assert.equal(resolveCurrentSpace([shared, personal], null), personal)
  assert.equal(resolveCurrentSpace([shared], null), shared)
}

// Empty list → the empty state, for both a selected id and a null one.
{
  assert.equal(resolveCurrentSpace([], 'a'), null)
  assert.equal(resolveCurrentSpace([], null), null)
}

console.log('current-space.test: ok')
