// Pure-format tests for selected-space.json (change mobile-remember-space):
// the remembered id survives a serialize/parse round trip, and a broken file —
// wrong JSON, wrong types, an empty or oversized id — parses to null, so Home
// falls back to the personal space instead of crashing.
import assert from 'node:assert/strict'
import { parseSelectedSpace, serializeSelectedSpace } from '../src/selectedSpaceFormat.ts'

// Round trip: serialize then parse gives the id back, whatever its shape.
assert.equal(parseSelectedSpace(serializeSelectedSpace('abc123')), 'abc123')

// The size limit is inclusive: a 256-char id round trips.
{
  const id = 'a'.repeat(256)
  assert.equal(parseSelectedSpace(serializeSelectedSpace(id)), id)
}

// null serializes to the on-disk shape and parses back to null.
assert.equal(serializeSelectedSpace(null), '{"spaceId":null}')
assert.equal(parseSelectedSpace('{"spaceId":null}'), null)

// Empty or malformed text → null.
assert.equal(parseSelectedSpace(''), null)
assert.equal(parseSelectedSpace('not json'), null)

// Wrong types → null: a number instead of a string, a JSON array, and JSON
// null itself.
assert.equal(parseSelectedSpace('{"spaceId":5}'), null)
assert.equal(parseSelectedSpace('[]'), null)
assert.equal(parseSelectedSpace('null'), null)

// An empty id string is not a selection.
assert.equal(parseSelectedSpace('{"spaceId":""}'), null)

// Oversized id (300 chars) → null, so a corrupted file cannot wedge the app.
assert.equal(parseSelectedSpace(serializeSelectedSpace('a'.repeat(300))), null)

console.log('selected-space.test: ok')
