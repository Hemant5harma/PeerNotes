import { register } from 'node:module'
import assert from 'node:assert/strict'
register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())
const { createCoreToolDispatcher } = await import('../src/core-tools.ts')
const { createMcpServer } = await import('../src/server.ts')
let called = 0
const dispatcher = createCoreToolDispatcher({
  assistant: async () => {
    called++
    throw new Error('sensitive internal error')
  }
})
const context = { permissions: () => ({ spaces: { s: 'write' } }) }
for (const name of [
  'create_folder',
  'move_folder',
  'move_note',
  'delete_note',
  'list_versions',
  'read_attachment_text',
  'privacy.set',
  '__proto__'
]) {
  const result = await dispatcher.handle(name, { spaceId: 's' }, context)
  assert.equal(result.ok, false)
}
assert.equal((await dispatcher.handle('create_note', { spaceId: 's' })).ok, false, 'missing context fails closed')
assert.equal(called, 0)
const server = createMcpServer({ dispatcher })
const result = await server.handle('append_to_note', { spaceId: 's', noteId: 'x' })
assert.equal(called, 1)
assert.deepEqual(result, { ok: false, error: { code: 'NOT_FOUND', message: 'Item unavailable' } })
console.log('PASS')
