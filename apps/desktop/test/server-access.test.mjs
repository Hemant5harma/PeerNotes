import assert from 'node:assert/strict'
import { toUiState, toValue } from '../src/serverAccess.ts'

const spaces = [{ spaceId: 'a' }, { spaceId: 'b' }]
const OFF = { enabled: false, levels: { a: 'off', b: 'off' } }

// invalid or missing values -> everything off and disabled
for (const bad of [
  undefined,
  null,
  'x',
  5,
  [],
  {},
  { enabled: true },
  { enabled: true, spaces: [] },
  { enabled: 'yes', spaces: {} }
]) {
  assert.deepEqual(toUiState(bad, spaces), OFF, JSON.stringify(bad))
}

// valid value: levels mapped, missing -> off, unknown levels -> off, unknown spaces dropped
{
  const ui = toUiState({ v: 1, enabled: true, spaces: { a: 'write', z: 'read', b: 'admin' } }, spaces)
  assert.deepEqual(ui, { enabled: true, levels: { a: 'write', b: 'off' } })
}

// disabled value keeps the toggle off and levels off
assert.deepEqual(toUiState({ enabled: false, spaces: { a: 'read' } }, spaces), OFF)

// toValue always writes v1 and askBeforeEachWrite false
assert.deepEqual(toValue({ enabled: true, levels: { a: 'read', b: 'off' } }), {
  v: 1,
  enabled: true,
  spaces: { a: 'read', b: 'off' },
  askBeforeEachWrite: false
})
assert.deepEqual(toValue(OFF), { v: 1, enabled: false, spaces: { a: 'off', b: 'off' }, askBeforeEachWrite: false })

// round trip
{
  const ui = { enabled: true, levels: { a: 'write', b: 'read' } }
  assert.deepEqual(toUiState(toValue(ui), spaces), ui)
}

console.log('server-access tests passed')
