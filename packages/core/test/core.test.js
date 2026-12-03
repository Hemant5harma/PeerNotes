const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')

function yjsUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('spaces core: personal space, folder, note body, close + reopen', async function (t) {
  t.timeout(60000)
  const dir = await tmp(t)

  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()

  const personal = await core.ensurePersonalSpace()
  t.ok(personal.id, 'personal space created')
  const spaceId = personal.id

  const { folderId } = await core.folderCreate({ spaceId, name: 'Work', order: 'a0' })
  const { noteId } = await core.noteCreate({
    spaceId,
    folderId,
    name: 'Ideas',
    order: 'a0',
    update: yjsUpdate('Hello from PeerNotes')
  })

  const note = await core.noteGet({ spaceId, noteId })
  t.is(note.body, 'Hello from PeerNotes')
  t.is(note.folderId, folderId)
  t.is(note.name, 'Ideas')

  const list = await core.listSpaces()
  t.is(list.length, 1)
  t.is(list[0].kind, 'personal')
  t.ok(list[0].person.length === 64, 'person id is 64 hex')

  const notes = await core.notesList({ spaceId, folderId })
  t.is(notes.length, 1)

  await core.close()

  // reopen and verify persistence + identity stability
  const core2 = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core2.open()
  t.teardown(() => core2.close())

  t.is(core2.personId, core.personId, 'person identity stable across reopen')

  const personal2 = await core2.ensurePersonalSpace()
  t.is(personal2.id, spaceId, 'same personal space id')

  const note2 = await core2.noteGet({ spaceId, noteId })
  t.is(note2.body, 'Hello from PeerNotes', 'note body persisted')

  await core2.close()
})

test('spaces core: second note update appends (merge on read)', async function (t) {
  t.timeout(60000)
  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id
  const { folderId } = await core.folderCreate({ spaceId, name: 'F', order: 'a0' })

  // Same Y.Doc across both updates, so the CRDT merges cleanly.
  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'Hello')
  const u1 = b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
  const { noteId } = await core.noteCreate({ spaceId, folderId, name: 'N', order: 'a0', update: u1 })

  doc.getText('md').insert(5, ' world')
  const u2 = b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
  await core.noteUpdate({ spaceId, noteId, update: u2 })
  await core.notesClose({ spaceId, noteId })

  const note = await core.noteGet({ spaceId, noteId })
  t.is(note.body, 'Hello world')
})
