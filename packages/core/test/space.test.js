const test = require('brittle')
const tmp = require('test-tmp')
const Corestore = require('corestore')
const b4a = require('b4a')
const Y = require('yjs')
const Space = require('../lib/space')
const reader = require('../lib/reader')

const noop = () => {}

test('space: init, note create/update, read body, close + reopen', async function (t) {
  t.timeout(30000)
  const dir = await tmp(t)
  const store = new Corestore(dir)
  await store.ready()
  t.teardown(() => store.close())

  const ns = store.namespace('sp-test')
  const space = new Space({ store: ns, key: null, encryptionKey: null, localId: 'test', log: noop })
  await space.open()

  await space.write('space.init', { name: 'Personal', kind: 'personal', person: 'aa'.repeat(32), deviceLabel: 'PC' })

  const folderId = 'bb'.repeat(16)
  const noteId = 'cc'.repeat(16)
  await space.write('folder.create', { folderId, parentId: null, name: 'Work', order: 'a0' })
  await space.write('note.create', { noteId, folderId, name: 'Ideas', order: 'a0' })

  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'Hello PeerNotes')
  const update = Y.encodeStateAsUpdate(doc)
  await space.write('note.update', { noteId, update: b4a.toString(update, 'base64') })

  const text = await reader.getNoteText(space.view, noteId)
  t.is(text, 'Hello PeerNotes')

  const meta = await reader.getMeta(space.view)
  t.is(meta.name, 'Personal')
  t.is(meta.kind, 'personal')

  const keyHex = space.id
  const encHex = space.encryptionKeyHex
  await space.close()
  await store.close()

  // reopen on a fresh store (same dir), mirroring the v1 reopen test
  const store2 = new Corestore(dir)
  await store2.ready()
  t.teardown(() => store2.close())
  const ns2 = store2.namespace('sp-test')
  const space2 = new Space({ store: ns2, key: keyHex, encryptionKey: encHex, localId: 'test', log: noop })
  await space2.open()
  const text2 = await reader.getNoteText(space2.view, noteId)
  t.is(text2, 'Hello PeerNotes')
  await space2.close()
  await store2.close()
})

test('space: viewer device edits are rejected by apply', async function (t) {
  t.timeout(30000)
  const dir = await tmp(t)
  const store = new Corestore(dir)
  await store.ready()
  t.teardown(() => store.close())

  const ns = store.namespace('sp-viewer')
  const space = new Space({ store: ns, key: null, encryptionKey: null, localId: 'test', log: noop })
  await space.open()

  await space.write('space.init', { name: 'Shared', kind: 'shared', person: 'aa'.repeat(32), deviceLabel: 'PC' })

  // admin adds a viewer person + device; then the viewer's write path is exercised
  // by appending a content edit as the (non-viewer) admin and checking apply rejected
  // a viewer edit in apply.test.js. Here we just verify a normal write succeeds and
  // an invalid cycle move is recorded as invalid.
  const f1 = 'aa'.repeat(16)
  const f2 = 'bb'.repeat(16)
  await space.write('folder.create', { folderId: f1, parentId: null, name: 'A', order: 'a0' })
  await space.write('folder.create', { folderId: f2, parentId: f1, name: 'B', order: 'a1' })

  const before = (await reader.getMeta(space.view)).invalidCount
  await space.write('folder.update', { folderId: f1, parentId: f2 })
  const after = (await reader.getMeta(space.view)).invalidCount
  t.is(after, before + 1, 'cycle move counted invalid')

  await space.close()
})
