// C10 regression: the Note info panel reloads only on backend events that
// can change what it shows — remote updates of this note, changes inside this
// space, and space-list changes. Everything else (presence, other notes,
// other spaces) must not trigger a reload.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { isNoteInfoEvent } from '../src/components/noteinfo/noteInfoEvents.ts'

const S = 'sp1'
const N = 'note1'

// Remote update of this note → reload.
assert.equal(isNoteInfoEvent('note.remoteUpdate', { spaceId: S, noteId: N, update: 'x' }, S, N), true)
// A payload without a spaceId still matches on the note id (defensive).
assert.equal(isNoteInfoEvent('note.remoteUpdate', { noteId: N, update: 'x' }, S, N), true)
// Remote update of another note, or of this note in another space → no reload.
assert.equal(isNoteInfoEvent('note.remoteUpdate', { spaceId: S, noteId: 'other', update: 'x' }, S, N), false)
assert.equal(isNoteInfoEvent('note.remoteUpdate', { spaceId: 'sp2', noteId: N, update: 'x' }, S, N), false)
// A malformed payload never matches.
assert.equal(isNoteInfoEvent('note.remoteUpdate', undefined, S, N), false)
assert.equal(isNoteInfoEvent('note.remoteUpdate', {}, S, N), false)

// Any change inside this space (history, attachments, members) → reload.
assert.equal(isNoteInfoEvent('space.changed', { spaceId: S }, S, N), true)
// A change in another space → no reload.
assert.equal(isNoteInfoEvent('space.changed', { spaceId: 'sp2' }, S, N), false)
assert.equal(isNoteInfoEvent('space.changed', undefined, S, N), false)

// Space-list changes (role change, rename, space left) → reload.
assert.equal(isNoteInfoEvent('spaces.changed', {}, S, N), true)
assert.equal(isNoteInfoEvent('spaces.changed', undefined, S, N), true)

// Everything else is ignored.
assert.equal(isNoteInfoEvent('presence.update', { spaceId: S, noteId: N, update: 'x' }, S, N), false)
assert.equal(isNoteInfoEvent('account.changed', { reason: 'x' }, S, N), false)
assert.equal(isNoteInfoEvent('backend-unhealthy', undefined, S, N), false)
assert.equal(isNoteInfoEvent('', undefined, S, N), false)

console.log('note-info-events.test: ok')

// Recreated WebViews must receive the person's name and the device label again.
{
  const source = fs.readFileSync(new URL('../src/screens/Editor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('  // Live cursors: announce the local user')
  const end = source.indexOf('  useEffect(() => {\n    if (!webReady) return', start)
  assert.ok(start >= 0 && end > start, 'presence effect boundaries exist')
  const code = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const messages = []
  const ctx = {
    webReady: true,
    account: { personId: 'person', displayName: 'Sam', deviceName: 'Phone' },
    useEffect: (fn) => fn(),
    postToWebRef: { current: (...args) => messages.push(args) }
  }
  vm.runInNewContext(code, ctx)
  ctx.webReady = false
  vm.runInNewContext(code, ctx)
  assert.equal(messages.length, 1)
  ctx.webReady = true
  vm.runInNewContext(code, ctx)
  assert.equal(messages.length, 2)
  for (const [type, payload] of messages) {
    assert.equal(type, 'command')
    assert.equal(payload.name, 'setPresenceUser')
    assert.deepEqual(JSON.parse(payload.arg), { name: 'Sam (Phone)', personId: 'person' })
  }
}
console.log('mobile presence labels survive WebView reload')
